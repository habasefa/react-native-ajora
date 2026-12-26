import { EventType, verifyEvents, type BaseEvent } from "@ag-ui/client";
import { AJORA_CONTEXT, UNTITLED, type AgentRunner } from "@ajora/server";
import { from, lastValueFrom, toArray } from "rxjs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  answer,
  asking,
  collect,
  say,
  start,
  talkUntilStopped,
  text,
  types,
  until,
} from "./scripted-agent";

export interface RunnerUnderTest {
  runner: AgentRunner;
  /** Another server on the same chats; the same one where that is all. */
  other: AgentRunner;
  close: () => Promise<void>;
}

const user = { id: "7" };
const stranger = { id: "8" };
const FORBIDDEN = { status: 403, code: "FORBIDDEN" };
const NOT_FOUND = { status: 404, code: "THREAD_NOT_FOUND" };

/** Fails if the AG-UI client would reject the sequence. */
const verify = (events: BaseEvent[]) =>
  lastValueFrom(from(events).pipe(verifyEvents(false), toArray()));

/** What every runner must do, whatever it keeps chats in. */
export function describeRunner(
  name: string,
  create: () => Promise<RunnerUnderTest>,
) {
  describe(name, () => {
    let runner: AgentRunner;
    let other: AgentRunner;
    let close: () => Promise<void>;
    let count = 0;
    let threadId: string;

    beforeAll(async () => {
      ({ runner, other, close } = await create());
    });
    afterAll(() => close());
    beforeEach(() => {
      threadId = `thread-${(count += 1)}`;
    });
    afterEach(() => vi.restoreAllMocks());

    const id = (runId: string) => `${threadId}-${runId}`;
    const turn = (runId: string, over = {}) => ({
      threadId,
      runId: id(runId),
      ...over,
    });
    const history = async (over = {}) =>
      runner.getHistory({ threadId, user, ...over });
    const idsOf = (messages: Array<{ id: string }>) =>
      messages.map((message) => message.id.replace(`${threadId}-`, ""));

    describe("a run", () => {
      it("starts, says what the agent says, and finishes", async () => {
        const run = await answer(runner, turn("1"), "Hello");
        expect(types(run.events)).toEqual([
          EventType.RUN_STARTED,
          EventType.TEXT_MESSAGE_START,
          EventType.TEXT_MESSAGE_CONTENT,
          EventType.TEXT_MESSAGE_END,
          EventType.RUN_FINISHED,
        ]);
        expect(run.events.at(-1)).toMatchObject({ threadId, runId: id("1") });
        await verify(run.events);
      });

      it("announces only the messages that are new to the thread", async () => {
        await answer(runner, turn("1"));
        const messages = [
          { id: `u-${id("1")}`, role: "user" as const, content: "Hi" },
          { id: "next", role: "user" as const, content: "And then?" },
        ];
        const { events } = await answer(runner, turn("2", { messages }));
        expect(events[0]).toMatchObject({
          type: EventType.RUN_STARTED,
          input: { messages: [messages[1]] },
        });
      });

      it("gives the model the stored chat when the app sends one turn", async () => {
        await answer(runner, turn("1"));
        const { agent } = await answer(other, turn("2"));
        expect(idsOf(agent.input!.messages)).toEqual(["u-1", "a-1", "u-2"]);
      });

      it("replaces an answer that is generated again", async () => {
        await answer(runner, turn("1"));
        await answer(runner, turn("2"));
        // Read in between, so that the old answer is already copied.
        expect(idsOf((await history()).messages)).toEqual([
          "u-1",
          "a-1",
          "u-2",
          "a-2",
        ]);
        const messages = [
          { id: `u-${id("2")}`, role: "user" as const, content: "Hi" },
        ];
        const { agent } = await answer(other, turn("3", { messages }));
        expect(idsOf(agent.input!.messages)).toEqual(["u-1", "a-1", "u-2"]);
        expect(idsOf((await history()).messages)).toEqual([
          "u-1",
          "a-1",
          "u-2",
          "a-3",
        ]);
      });

      it("lets tools read the user and the stored chat", async () => {
        await answer(runner, turn("1"));
        const { agent } = await answer(runner, turn("2"));
        const context = agent.binding!.context.get(AJORA_CONTEXT) as {
          loadMessages: () => Promise<Array<{ id: string }>>;
        };
        expect(context).toMatchObject({ user, threadId, runId: id("2") });
        expect(idsOf(await context.loadMessages()).slice(0, 2)).toEqual([
          "u-1",
          "a-1",
        ]);
      });

      it("holds its thread until it is over", async () => {
        const run = await start(runner, talkUntilStopped("…"), turn("1"));
        expect(await runner.isRunning({ threadId })).toBe(true);
        expect(await other.isRunning({ threadId })).toBe(true);
        for (const server of [runner, other]) {
          await expect(answer(server, turn("2"))).rejects.toMatchObject({
            status: 409,
            code: "THREAD_ALREADY_RUNNING",
          });
        }
        await runner.stop({ threadId, user });
        await run.done;
        expect(await other.isRunning({ threadId })).toBe(false);
      });

      it("has freed its thread when it says that it is over", async () => {
        const run = await start(
          runner,
          (emit) => say(emit, "a", "Done"),
          turn("1"),
        );
        await until(
          () => run.events.at(-1)?.type === EventType.RUN_FINISHED,
          "the finish",
        );
        await answer(other, turn("2"));
      });

      it("goes on when nobody listens", async () => {
        const run = await start(
          runner,
          async (emit) => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            say(emit, "late", "Still here");
          },
          turn("1"),
        );
        await run.done;
        expect(idsOf((await history()).messages)).toContain("late");
      });

      it.each([
        ["fails", () => Promise.reject(new Error("key sk-1 refused"))],
        ["says nothing", () => {}],
      ])("says so, but not why, when the agent %s", async (_name, script) => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const run = await start(runner, script, turn("1"));
        await run.done;
        expect(run.events.at(-1)).toEqual({
          type: EventType.RUN_ERROR,
          code: "agent_error",
          message: "The agent could not finish its answer.",
        });
        await verify(run.events);
        expect(idsOf((await history()).messages)).toEqual(["u-1"]);
      });

      it("closes what a failing agent left open", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const run = await start(
          runner,
          async (emit) => {
            emit({
              type: EventType.TOOL_CALL_START,
              toolCallId: "c",
              toolCallName: "search",
            });
            await new Promise((resolve) => setTimeout(resolve, 10));
            throw new Error("cut off");
          },
          turn("1"),
        );
        await run.done;
        await verify(run.events);
        expect(types(run.events)).toContain(EventType.TOOL_CALL_END);
      });

      it("finishes normally with a call of a tool of the app", async () => {
        const tools = [{ name: "pick", description: "", parameters: {} }];
        const run = await start(
          runner,
          (emit) => {
            const toolCallId = "c";
            emit({
              type: EventType.TOOL_CALL_START,
              toolCallId,
              toolCallName: "pick",
            });
            emit({ type: EventType.TOOL_CALL_END, toolCallId });
          },
          turn("1", { tools }),
        );
        await run.done;
        expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
      });
    });

    describe("a stateless run", () => {
      it("neither waits for the thread nor leaves anything in it", async () => {
        const run = await start(runner, talkUntilStopped("Long"), turn("1"));
        await until(() => text(run.events) === "Long", "the first words");
        await answer(runner, turn("2", { stateless: true }));
        await runner.stop({ threadId, user });
        await run.done;
        expect(idsOf((await history()).messages)).toEqual(["u-1", "a"]);
      });

      it("is refused on the thread of someone else", async () => {
        await answer(runner, turn("1"));
        await expect(
          answer(runner, turn("2", { stateless: true, userId: "8" })),
        ).rejects.toMatchObject(FORBIDDEN);
      });
    });

    describe("a question of the agent", () => {
      const question = { id: "q", reason: "tool_approval" };
      const yes = { interruptId: "q", status: "resolved" as const };
      const CLOSED = { status: 409, code: "INTERRUPT_NOT_OPEN" };
      const putQuestion = (interrupt: object = question) =>
        start(
          runner,
          () => asking({ ...question, ...interrupt }),
          turn("1"),
        ).then(({ done }) => done);

      it("stays open until it is answered, on any server", async () => {
        const asked = await putQuestion();
        expect(asked.at(-1)).toMatchObject(asking(question));
        expect((await other.getHistory({ threadId, user })).interrupts).toEqual(
          [question],
        );
        const script = (emit: Parameters<typeof say>[0]) =>
          say(emit, "a", "Ok");
        const reply = turn("2", { resume: [yes], messages: [] });
        const run = await start(other, script, reply);
        await run.done;
        expect(run.agent.input?.resume).toEqual([yes]);
        expect(await history()).not.toHaveProperty("interrupts");
        await expect(
          answer(runner, { ...reply, runId: "3" }),
        ).rejects.toMatchObject(CLOSED);
        // The refused answer does not hold the thread.
        await answer(runner, turn("4"));
      });

      it("is closed by another message", async () => {
        await putQuestion();
        await answer(runner, turn("2"));
        await expect(
          answer(runner, turn("3", { resume: [yes] })),
        ).rejects.toMatchObject(CLOSED);
      });

      it("cannot be answered late, by others, or from outside the chat", async () => {
        await putQuestion({
          expiresAt: new Date(Date.now() - 1).toISOString(),
        });
        const refused = (more: object) =>
          expect(answer(runner, turn("2", { resume: [yes], ...more }))).rejects;
        await refused({}).toMatchObject(CLOSED);
        await refused({ stateless: true }).toMatchObject(CLOSED);
        await refused({ userId: "8" }).toMatchObject(FORBIDDEN);
      });

      it("may be turned down without another word", async () => {
        await putQuestion();
        const no = { interruptId: "q", status: "cancelled" as const };
        const run = await start(runner, () => {}, turn("2", { resume: [no] }));
        expect(types(await run.done).at(-1)).toBe(EventType.RUN_FINISHED);
      });
    });

    describe("a subagent", () => {
      it("is kept apart from the answer", async () => {
        const of = (emit: Parameters<typeof say>[0]) =>
          ((event) => emit({ ...event, subagentRunId: "s" })) as typeof emit;
        const run = await start(
          runner,
          (emit) => {
            emit({
              type: EventType.SUBAGENT_STARTED,
              subagentRunId: "s",
              name: "helper",
            });
            say(of(emit), "s1", "Helper text");
            emit({ type: EventType.SUBAGENT_FINISHED, subagentRunId: "s" });
            say(emit, "a", "The answer");
          },
          turn("1"),
        );
        await verify(await run.done);
        const { messages } = await history();
        expect(
          messages.map(({ id, subagentRunId }) => [
            idsOf([{ id }])[0],
            subagentRunId,
          ]),
        ).toEqual([
          ["u-1", undefined],
          ["s1", "s"],
          ["a", undefined],
        ]);
        const next = await answer(runner, turn("2"));
        expect(JSON.stringify(next.agent.messages)).not.toContain("Helper");
      });

      it("is ended when the user stops the answer", async () => {
        const run = await start(
          runner,
          (emit, signal) => {
            const type = EventType.SUBAGENT_STARTED;
            emit({ type, subagentRunId: "s", name: "helper" });
            return talkUntilStopped("Half")(emit, signal);
          },
          turn("1"),
        );
        await until(() => text(run.events) === "Half", "the first words");
        await runner.stop({ threadId, user });
        const events = await run.done;
        await verify(events);
        expect(types(events)).toContain(EventType.SUBAGENT_ERROR);
      });

      it("does not count as an answer", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const run = await start(
          runner,
          (emit) =>
            say(
              ((event) =>
                emit({ ...event, subagentRunId: "s" })) as typeof emit,
              "s1",
              "Helper text",
            ),
          turn("1"),
        );
        expect(types(await run.done).at(-1)).toBe(EventType.RUN_ERROR);
      });
    });

    describe("stop", () => {
      it("ends the run from any server and keeps what it said", async () => {
        const run = await start(runner, talkUntilStopped("Half"), turn("1"));
        await until(() => text(run.events) === "Half", "the first words");
        expect(await other.stop({ threadId, user })).toBe(true);
        await run.done;
        expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
        await verify(run.events);
        expect((await history()).messages.at(-1)).toMatchObject({
          role: "assistant",
          content: "Half",
        });
      });

      it("frees the thread at once, and leaves the next run alone", async () => {
        const first = await start(runner, talkUntilStopped("One"), turn("1"));
        await other.stop({ threadId, user });
        const second = await start(other, talkUntilStopped("Two"), turn("2"));
        await first.done;
        expect(await runner.isRunning({ threadId })).toBe(true);
        expect(second.events.at(-1)?.type).not.toBe(EventType.RUN_FINISHED);
        expect(await runner.stop({ threadId, user })).toBe(true);
        await second.done;
        expect(second.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
      });

      it("says when nothing was running", async () => {
        expect(await runner.stop({ threadId, user })).toBe(false);
        await answer(runner, turn("1"));
        expect(await runner.stop({ threadId, user })).toBe(false);
      });
    });

    describe("connect", () => {
      it("gives everything so far and then the rest, from any server", async () => {
        let go!: () => void;
        const gate = new Promise<void>((resolve) => (go = resolve));
        const words = Array.from({ length: 3_000 }, (_, i) => `${i} `);
        const run = await start(
          runner,
          async (emit) => {
            say(emit, "first", ...words);
            await gate;
            say(emit, "second", "The end");
          },
          turn("1"),
        );
        const joined = await Promise.all(
          [runner, other, other].map(async (server) =>
            collect(await server.connect({ threadId, user })),
          ),
        );
        await until(
          () => joined.every(({ events }) => text(events) === words.join("")),
          "the first message",
        );
        go();
        await run.done;
        for (const { done } of joined) {
          const events = await done;
          expect(text(events)).toBe(`${words.join("")}The end`);
          expect(events[0]).toMatchObject({ runId: id("1") });
          expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
          await verify(events);
        }
      });

      it("sees a stop", async () => {
        const run = await start(runner, talkUntilStopped("Half"), turn("1"));
        const joined = collect(await other.connect({ threadId, user }));
        await until(() => text(joined.events) === "Half", "the first words");
        await other.stop({ threadId, user });
        await run.done;
        const events = await joined.done;
        expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
        await verify(events);
      });

      it("is empty when nothing is being answered", async () => {
        const empty = async () =>
          collect(await other.connect({ threadId, user })).done;
        expect(await empty()).toEqual([]);
        await answer(runner, turn("1"));
        expect(await empty()).toEqual([]);
      });
    });

    describe("history", () => {
      it("is empty for a thread that does not exist", async () => {
        expect(await history()).toEqual({
          messages: [],
          hasMore: false,
          oldestMessageId: null,
        });
      });

      it("comes page by page, each message once and in order", async () => {
        const all: string[] = [];
        for (let i = 1; i <= 7; i += 1) {
          await answer(i % 2 ? runner : other, turn(`${i}`));
          all.push(`u-${i}`, `a-${i}`);
        }
        const pages: string[][] = [];
        let before: string | undefined;
        do {
          const page = await history({ beforeMessageId: before, limit: 4 });
          pages.unshift(idsOf(page.messages));
          expect(page.oldestMessageId).toBe(page.messages[0].id);
          before = page.hasMore ? page.oldestMessageId! : undefined;
        } while (before);
        expect(pages.map((page) => page.length)).toEqual([2, 4, 4, 4]);
        expect(pages.flat()).toEqual(all);
      });

      it("takes no copy of a message from an app that sends the whole chat", async () => {
        await answer(runner, turn("1"), "The truth");
        const messages = [
          { id: `u-${id("1")}`, role: "user" as const, content: "Changed" },
          { id: `a-${id("1")}`, role: "assistant" as const, content: "Lie" },
          { id: "next", role: "user" as const, content: "And?" },
        ];
        // Read in between, so that the first run is not new any more.
        await history();
        await answer(runner, turn("2", { messages }));
        const { messages: stored } = await history();
        expect(idsOf(stored)).toEqual(["u-1", "a-1", "next", "a-2"]);
        expect(stored[0].content).toBe("Hi");
        expect(stored[1].content).toBe("The truth");
      });

      it("keeps tool calls and their results", async () => {
        await (
          await start(
            runner,
            (emit) => {
              const toolCallId = "c";
              emit({
                type: EventType.TOOL_CALL_START,
                toolCallId,
                toolCallName: "search",
              });
              emit({
                type: EventType.TOOL_CALL_ARGS,
                toolCallId,
                delta: '{"q":1}',
              });
              emit({ type: EventType.TOOL_CALL_END, toolCallId });
              emit({
                type: EventType.TOOL_CALL_RESULT,
                messageId: "r",
                toolCallId,
                content: "found",
              });
              say(emit, "a", "Here");
            },
            turn("1"),
          )
        ).done;
        const { messages } = await history();
        expect(messages.map(({ role }) => role)).toEqual([
          "user",
          "assistant",
          "tool",
          "assistant",
        ]);
        expect(messages[2]).toMatchObject({ content: "found" });
      });

      it("has nothing before a message that does not exist", async () => {
        await answer(runner, turn("1"));
        expect(await history({ beforeMessageId: "gone" })).toEqual({
          messages: [],
          hasMore: false,
          oldestMessageId: null,
        });
      });
    });

    describe("threads", () => {
      const listed = async (over = {}) =>
        (await runner.listThreads({ user, ...over })).threads.map(
          (thread) => thread.id,
        );

      it("appear once someone wrote in them", async () => {
        const before = Date.now();
        await runner.createThread({ threadId, user });
        expect(await listed()).not.toContain(threadId);
        const run = await start(runner, talkUntilStopped("…"), turn("1"));
        expect((await listed())[0]).toBe(threadId);
        await runner.stop({ threadId, user });
        await run.done;
        const [thread] = (await other.listThreads({ user })).threads;
        expect(thread).toMatchObject({
          id: threadId,
          title: UNTITLED,
          metadata: {},
        });
        expect(thread.updatedAt.getTime()).toBeGreaterThan(before - 5_000);
        expect(thread.createdAt).toBeInstanceOf(Date);
      });

      it("are created once, with a title and details", async () => {
        const request = {
          threadId,
          user,
          title: "Cells",
          metadata: { subject: "Biology" },
        };
        const created = await runner.createThread(request);
        expect(created).toMatchObject({
          id: threadId,
          title: "Cells",
          metadata: { subject: "Biology" },
        });
        // A repeat, for example after a lost reply, changes nothing.
        expect(await runner.createThread({ ...request, title: "X" })).toEqual(
          created,
        );
        expect(await other.getThread({ threadId, user })).toEqual(created);
        expect(await listed()).toContain(threadId);
      });

      it("take a new title and more details", async () => {
        await runner.createThread({
          threadId,
          user,
          title: "Cells",
          metadata: { subject: "Biology", pinned: true },
        });
        const change = { title: "Plant cells", metadata: { pinned: false } };
        const changed = await runner.updateThread({
          threadId,
          user,
          ...change,
        });
        expect(changed).toMatchObject({
          title: "Plant cells",
          metadata: { subject: "Biology", pinned: false },
        });
        expect(await runner.updateThread({ threadId, user })).toEqual(changed);
      });

      it("come page by page, last used first", async () => {
        const reader = { id: `${900 + count}` };
        const ids = Array.from({ length: 5 }, (_, i) => `${threadId}-${i}`);
        // Several in the same millisecond.
        await Promise.all(
          ids.map((each) =>
            runner.createThread({ threadId: each, user: reader, title: each }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 5));
        await answer(runner, {
          threadId: ids[2],
          runId: id("1"),
          userId: reader.id,
        });
        const seen: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await runner.listThreads({
            user: reader,
            limit: 2,
            cursor,
          });
          expect(page.threads.length).toBeLessThanOrEqual(2);
          seen.push(...page.threads.map((thread) => thread.id));
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        expect(seen[0]).toBe(ids[2]);
        expect(seen.toSorted()).toEqual(ids);
      });

      it("refuse a cursor that is not theirs", async () => {
        await expect(
          runner.listThreads({ user, cursor: "nonsense" }),
        ).rejects.toMatchObject({ status: 400 });
      });

      it("are deleted with everything in them, even while being answered", async () => {
        await answer(runner, turn("1"));
        await history();
        const run = await start(runner, talkUntilStopped("…"), turn("2"));
        await other.deleteThread({ threadId, user });
        await run.done;
        await expect(
          runner.getThread({ threadId, user }),
        ).rejects.toMatchObject(NOT_FOUND);
        expect((await history()).messages).toEqual([]);
        // The id is free again, and nothing comes back with it.
        await answer(runner, turn("3"));
        expect(idsOf((await history()).messages)).toEqual(["u-3", "a-3"]);
      });
    });

    describe("someone else", () => {
      it("cannot read, join, stop, change or even find a thread", async () => {
        const run = await start(runner, talkUntilStopped("Secret"), turn("1"));
        for (const server of [runner, other]) {
          const theirs = { threadId, user: stranger };
          await expect(server.getHistory(theirs)).rejects.toMatchObject(
            FORBIDDEN,
          );
          await expect(server.connect(theirs)).rejects.toMatchObject(FORBIDDEN);
          await expect(server.stop(theirs)).rejects.toMatchObject(FORBIDDEN);
          await expect(server.createThread(theirs)).rejects.toMatchObject(
            FORBIDDEN,
          );
          await expect(
            answer(server, turn("2", { userId: "8" })),
          ).rejects.toMatchObject(FORBIDDEN);
          await expect(server.getThread(theirs)).rejects.toMatchObject(
            NOT_FOUND,
          );
          await expect(server.updateThread(theirs)).rejects.toMatchObject(
            NOT_FOUND,
          );
          await expect(server.deleteThread(theirs)).rejects.toMatchObject(
            NOT_FOUND,
          );
          const { threads } = await server.listThreads({ user: stranger });
          expect(threads).toEqual([]);
        }
        expect(await runner.isRunning({ threadId })).toBe(true);
        await runner.stop({ threadId, user });
        await run.done;
      });
    });
  });
}
