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
  EventType,
  verifyEvents,
  type AbstractAgent,
  type AgentSubscriber,
  type BaseEvent,
  type CustomEvent,
  type RunAgentInput,
  type RunErrorEvent,
} from "@ag-ui/client";
import type { Pool } from "pg";
import { from, lastValueFrom, toArray } from "rxjs";
import { AJORA_CONTEXT, type RunBinding } from "@ajora/server";
import type { RunnerHooks, RunOutcome } from "./hooks";
import { PostgresAgentRunner } from "./pg-runner";
import type { PostgresAgentRunnerOptions } from "./types";

const finishMock = vi.fn<(outcome: RunOutcome) => Promise<BaseEvent[]>>();
const beforeRunMock = vi.fn<NonNullable<RunnerHooks["beforeRun"]>>();
const usage = {
  type: EventType.CUSTOM,
  name: "USAGE",
  value: { marker: 1 },
} as BaseEvent;

const FALLBACK = "No answer this time.";
const THREAD = "thread-1";
const OWNER = "7";
const MINUTE = 60_000;

interface RunStateRow {
  is_running: boolean;
  current_run_id: string | null;
  updated_at: number;
  lease_expires_at: number | null;
  stopped_run_id?: string | null;
}

type Operation = "claim" | "renew" | "release" | "save" | "readState" | "other";

/** Enough of the tables to follow a run from claim to release. */
class FakeDb {
  readonly state = new Map<string, RunStateRow>();
  readonly threads = new Map<string, { userId: string; title: string }>();
  readonly runs: Array<{ runId: string; events: BaseEvent[] }> = [];
  readonly log: Operation[] = [];
  ended = false;
  /** Throw or wait here to simulate a database problem. */
  before: (operation: Operation) => Promise<void> | void = () => {};

  readonly pool = {
    query: (sql: string, params: unknown[] = []) => this.query(sql, params),
    connect: () => Promise.resolve({ ...this.pool, release: () => {} }),
    end: () => {
      this.ended = true;
      return Promise.resolve();
    },
  } as unknown as Pool;

  runState(threadId = THREAD) {
    return this.state.get(threadId);
  }

  private expired(row: RunStateRow) {
    return (row.lease_expires_at ?? 0) <= Date.now();
  }

  private operationOf(sql: string): Operation {
    if (sql.includes("INSERT INTO ajora_run_state")) return "claim";
    if (sql.includes("UPDATE ajora_run_state")) {
      return sql.includes("is_running = false") ? "release" : "renew";
    }
    if (sql.includes("FROM ajora_run_state")) return "readState";
    if (sql.includes("INSERT INTO ajora_agent_runs")) return "save";
    return "other";
  }

  private async query(sql: string, params: unknown[]) {
    const operation = this.operationOf(sql);
    this.log.push(operation);
    await this.before(operation);
    const usesLease = sql.includes("lease_expires_at");
    const none = { rows: [] as unknown[], rowCount: 0 };
    const one = (row?: unknown) => ({ rows: row ? [row] : [], rowCount: 1 });
    const threadId = String(params[0]);
    const row = this.state.get(threadId);

    if (operation === "claim") {
      const isSetState = typeof params[1] === "boolean";
      const running = isSetState ? (params[1] as boolean) : true;
      const runId = (isSetState ? params[2] : params[1]) as string | null;
      const free = !row?.is_running || (usesLease && this.expired(row));
      if (!isSetState && !free) return none;
      this.state.set(threadId, {
        is_running: running,
        current_run_id: runId,
        updated_at: Date.now(),
        lease_expires_at: usesLease ? Date.now() + MINUTE : null,
      });
      return one();
    }
    if (operation === "release" || operation === "renew") {
      const ids = Array.isArray(params[0]) ? (params[0] as string[]) : null;
      const matches = [...this.state.values()].filter(
        (candidate) =>
          candidate.is_running &&
          (ids
            ? ids.includes(candidate.current_run_id ?? "")
            : candidate === row &&
              (params[1] === undefined ||
                candidate.current_run_id === params[1])),
      );
      const isStop = sql.includes("stopped_run_id = current_run_id");
      const rows = matches.map((match) => {
        if (isStop) match.stopped_run_id = match.current_run_id;
        return { stopped_run_id: match.stopped_run_id };
      });
      // The shutdown lets claims run out instead of releasing them.
      if (sql.includes("lease_expires_at = NOW(),")) {
        for (const match of matches) match.lease_expires_at = Date.now();
        return { rows, rowCount: rows.length };
      }
      for (const match of matches) {
        match.updated_at = Date.now();
        match.is_running = operation === "renew";
        match.lease_expires_at =
          operation === "renew" ? Date.now() + MINUTE : null;
      }
      return { rows, rowCount: matches.length };
    }
    if (operation === "readState" && Array.isArray(params[0])) {
      const rows = (params[0] as string[]).flatMap((id) => {
        const state = this.state.get(id);
        if (!state) return [];
        const { is_running, current_run_id, stopped_run_id } = state;
        const holder = is_running ? current_run_id : null;
        return [{ thread_id: id, holder, stopped_run_id }];
      });
      return { rows, rowCount: rows.length };
    }
    if (operation === "readState") {
      if (!row) return none;
      return one({
        is_running: row.is_running && !this.expired(row),
        is_abandoned: row.is_running && this.expired(row),
        current_run_id: row.current_run_id,
      });
    }
    if (operation === "save") {
      const [, , runId, , events] = params as string[];
      if (this.runs.some((run) => run.runId === runId)) {
        throw Object.assign(new Error("duplicate key"), { code: "23505" });
      }
      this.runs.push({ runId, events: JSON.parse(events) as BaseEvent[] });
      return one();
    }
    if (sql.includes("INSERT INTO ajora_threads")) {
      const userId = String(params[2]);
      const existing = this.threads.get(threadId);
      if (existing) return existing.userId === userId ? one() : none;
      this.threads.set(threadId, { title: String(params[1]), userId });
      return one();
    }
    if (sql.includes("UPDATE ajora_threads")) {
      const [title, , id, current] = params.map(String);
      const thread = this.threads.get(id);
      if (thread?.title !== current) return none;
      thread.title = title;
      return one();
    }
    if (sql.includes("FROM ajora_threads")) {
      const thread = this.threads.get(threadId);
      return thread
        ? one({ id: threadId, title: thread.title, user_id: thread.userId })
        : none;
    }
    return none;
  }
}

type Emit = (event: Record<string, unknown>) => void;
type Script = (emit: Emit, signal: AbortSignal) => Promise<void>;

const say = (emit: Emit, ...deltas: string[]) => {
  emit({
    type: EventType.TEXT_MESSAGE_START,
    messageId: "m",
    role: "assistant",
  });
  for (const delta of deltas) {
    emit({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta });
  }
  emit({ type: EventType.TEXT_MESSAGE_END, messageId: "m" });
};

const answer =
  (text = "Four."): Script =>
  (emit) => {
    say(emit, text);
    return Promise.resolve();
  };

/** Runs until aborted, like a model call that is still streaming. */
const untilAborted: Script = (_emit, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve());
  });

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function start(
  runner: PostgresAgentRunner,
  runId: string,
  script: Script,
  options: {
    userId?: string;
    stateless?: boolean;
    tools?: RunAgentInput["tools"];
  } = {},
) {
  const events: BaseEvent[] = [];
  const run: {
    events: BaseEvent[];
    done: Promise<void>;
    refused?: unknown;
    binding?: RunBinding;
  } = { events, done: Promise.resolve() };
  const agent = {
    setMessages: vi.fn(),
    abortRun: vi.fn(),
    bindRun: (binding: RunBinding) => {
      run.binding = binding;
    },
    runAgent: async (_input: unknown, subscriber?: AgentSubscriber) => {
      const emit: Emit = (event) =>
        void subscriber?.onEvent?.({ event } as unknown as Parameters<
          NonNullable<AgentSubscriber["onEvent"]>
        >[0]);
      emit({ type: EventType.RUN_STARTED, threadId: THREAD, runId });
      await script(emit, run.binding!.signal);
      return { result: null, newMessages: [] };
    },
  };
  run.done = runner
    .run({
      agentId: "default",
      threadId: THREAD,
      user: { id: options.userId ?? OWNER },
      agent: agent as unknown as AbstractAgent,
      input: {
        threadId: THREAD,
        runId,
        messages: [{ id: `u-${runId}`, role: "user", content: "What is 2+2?" }],
        tools: options.tools ?? [],
        context: [],
        forwardedProps: options.stateless ? { stateless: true } : {},
      },
    })
    .then(
      (stream) =>
        new Promise<void>((resolve, reject) => {
          stream.subscribe({
            next: (event) => events.push(event),
            error: reject,
            complete: resolve,
          });
        }),
      (error: unknown) => {
        run.refused = error;
      },
    );
  return run;
}

const rejoin = async (runner: PostgresAgentRunner, id = OWNER) =>
  lastValueFrom(
    (await runner.connect({ threadId: THREAD, user: { id } })).pipe(toArray()),
  );

const stop = (runner: PostgresAgentRunner) =>
  runner.stop({ threadId: THREAD, user: { id: OWNER } });

const BUSY = expect.objectContaining({
  status: 409,
  code: "THREAD_ALREADY_RUNNING",
}) as unknown;

const typesOf = (events: BaseEvent[]) => events.map((event) => event.type);
const textOf = (events: BaseEvent[]) =>
  events
    .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((event) => (event as unknown as { delta: string }).delta)
    .join("");
const named = (events: BaseEvent[], name: string) =>
  events.find(
    (event) =>
      event.type === EventType.CUSTOM && (event as CustomEvent).name === name,
  ) as CustomEvent | undefined;
/** Fails if an installed app would reject the sequence. */
const verified = (events: BaseEvent[]) =>
  lastValueFrom(from(events).pipe(verifyEvents(false), toArray()));

async function until(condition: () => boolean, what: string) {
  for (let i = 0; i < 400; i += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function setup(options: Partial<PostgresAgentRunnerOptions> = {}) {
  const db = new FakeDb();
  const makeRunner = () =>
    new PostgresAgentRunner({
      pool: db.pool,
      hooks: { beforeRun: beforeRunMock },
      fallbackMessage: () => FALLBACK,
      ...options,
    } as PostgresAgentRunnerOptions);
  return { db, runner: makeRunner() };
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeAll(() => process.on("unhandledRejection", onUnhandled));
afterAll(() => {
  process.off("unhandledRejection", onUnhandled);
});

beforeEach(() => {
  unhandled.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  finishMock.mockReset().mockResolvedValue([usage]);
  beforeRunMock
    .mockReset()
    .mockResolvedValue({ allowed: true, finish: finishMock });
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 10));
  vi.restoreAllMocks();
  expect(unhandled).toEqual([]);
});

describe("run lease", () => {
  const crashedRow = (overrides: Partial<RunStateRow>): RunStateRow => ({
    is_running: true,
    current_run_id: "crashed",
    updated_at: Date.now() - 5 * MINUTE,
    lease_expires_at: Date.now() - 1,
    ...overrides,
  });

  it("answers again after the process that held the thread died", async () => {
    const { db, runner } = setup();
    db.state.set(THREAD, crashedRow({}));

    const run = start(runner, "run-2", answer());
    await run.done;

    expect(textOf(run.events)).toBe("Four.");
    expect(db.runState()?.is_running).toBe(false);
  });

  it("refuses a second run while the lease is live", async () => {
    const { db, runner } = setup();
    db.state.set(THREAD, crashedRow({ lease_expires_at: Date.now() + 5_000 }));

    const run = start(runner, "run-2", answer());
    await run.done;

    expect(run.refused).toEqual(BUSY);
    expect(run.events).toEqual([]);
    expect(db.runState()?.current_run_id).toBe("crashed");
  });

  it("does not honour a claim that has no lease", async () => {
    const { db, runner } = setup();
    db.state.set(
      THREAD,
      crashedRow({ lease_expires_at: null, updated_at: Date.now() }),
    );
    expect(await runner.isRunning({ threadId: THREAD })).toBe(false);
    const run = start(runner, "run-2", answer());
    await run.done;
    expect(textOf(run.events)).toBe("Four.");
  });

  it("treats an expired lease as not running when reading or rejoining", async () => {
    const { db, runner } = setup();
    db.state.set(THREAD, crashedRow({}));

    expect(await runner.isRunning({ threadId: THREAD })).toBe(false);
    expect(await rejoin(runner)).toEqual([]);
  });

  it("keeps the lease while a long answer runs, through a database blip", async () => {
    vi.useFakeTimers();
    const { db, runner } = setup();
    const gate = deferred();
    const run = start(runner, "run-1", async (emit) => {
      await gate.promise;
      say(emit, "Done.");
    });
    await vi.advanceTimersByTimeAsync(20_000);

    db.before = (operation) => {
      if (operation === "renew") throw new Error("connection reset");
    };
    await vi.advanceTimersByTimeAsync(20_000);
    db.before = () => {};
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    const rival = start(runner, "run-2", answer());
    await vi.advanceTimersByTimeAsync(10);
    expect(rival.refused).toEqual(BUSY);
    expect(rival.events).toEqual([]);

    gate.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(textOf(run.events)).toBe("Done.");
    expect(db.runState()).toMatchObject({
      is_running: false,
      lease_expires_at: null,
    });
    const renewals = db.log.filter((entry) => entry === "renew").length;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(db.log.filter((entry) => entry === "renew")).toHaveLength(renewals);
  });

  it("aborts a run whose lease was taken over and leaves the new owner alone", async () => {
    vi.useFakeTimers();
    const { db, runner } = setup();
    const run = start(runner, "run-1", untilAborted);
    await vi.advanceTimersByTimeAsync(10);
    db.state.set(THREAD, {
      is_running: true,
      current_run_id: "other-process",
      updated_at: Date.now(),
      lease_expires_at: Date.now() + MINUTE,
    });

    await vi.advanceTimersByTimeAsync(16_000);
    await run.done;

    expect(run.events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(textOf(run.events)).toBe("");
    expect(db.runState()).toMatchObject({
      is_running: true,
      current_run_id: "other-process",
    });
  });
});

describe("end of a run", () => {
  const failSaves = (db: FakeDb, times: number) => {
    let left = times;
    db.before = (operation) => {
      if (operation === "save" && left-- > 0) throw new Error("db down");
    };
  };

  it("retries a save that fails once and does not repeat the answer", async () => {
    const { db, runner } = setup();
    failSaves(db, 1);

    const run = start(runner, "run-1", answer());
    await run.done;

    expect(typesOf(run.events)).not.toContain(EventType.RUN_ERROR);
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(db.runs).toHaveLength(1);
    expect(typesOf(db.runs[0].events)).toContain(EventType.RUN_FINISHED);
    expect(finishMock.mock.calls.map((call) => call[0].succeeded)).toEqual([
      true,
    ]);
  });

  it("accepts a retry that finds its first attempt was saved after all", async () => {
    const { db, runner } = setup();
    const original = db.pool.query.bind(db.pool) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    let lost = false;
    db.pool.query = (async (...args: unknown[]) => {
      const result = await original(...args);
      if (!lost && String(args[0]).includes("INTO ajora_agent_runs")) {
        lost = true;
        throw new Error("connection lost after commit");
      }
      return result;
    }) as never;

    const run = start(runner, "run-1", answer());
    await run.done;

    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(db.runs).toHaveLength(1);
  });

  it("ends the stream, unlocks the thread and does not charge when the answer cannot be saved", async () => {
    const { db, runner } = setup();
    failSaves(db, Infinity);

    const run = start(runner, "run-1", answer());
    await run.done;

    expect(run.events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(textOf(run.events)).toBe("Four.");
    await verified(run.events);
    expect(db.runState()?.is_running).toBe(false);
    expect(finishMock.mock.calls.map((call) => call[0].succeeded)).toEqual([
      false,
    ]);

    db.before = () => {};
    const next = start(runner, "run-2", answer("Again."));
    await next.done;
    expect(textOf(next.events)).toBe("Again.");
  }, 15_000);

  it("still ends the stream when the whole database is gone", async () => {
    const { db, runner } = setup();
    const run = start(runner, "run-1", (emit) => {
      db.before = () => {
        throw new Error("db gone");
      };
      say(emit, "Four.");
      return Promise.resolve();
    });
    await run.done;

    expect(run.events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    db.before = () => {};
    // The thread could not be freed either. Stop does it, as would its lease.
    expect(await stop(runner)).toBe(true);
    expect(await stop(runner)).toBe(false);
  }, 15_000);

  it("does not fail a saved answer because the finish hook fails", async () => {
    const { db, runner } = setup();
    finishMock.mockRejectedValue(new Error("api down"));

    const run = start(runner, "run-1", answer());
    await run.done;

    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(typesOf(run.events)).not.toContain(EventType.RUN_ERROR);
    expect(db.runs).toHaveLength(1);
  });

  it.each([
    ["fails", () => Promise.reject(new Error("key sk-1 refused by db:5432"))],
    ["says nothing", () => Promise.resolve()],
  ])(
    "reports a model that %s as an error, without the cause",
    async (_, script) => {
      const { db, runner } = setup({ fallbackMessage: undefined });
      const run = start(runner, "run-1", script);
      await run.done;

      expect(run.events.at(-1)).toEqual({
        type: EventType.RUN_ERROR,
        code: "agent_error",
        message: "The agent could not finish its answer.",
      });
      expect(textOf(run.events)).toBe("");
      await verified(run.events);
      expect(typesOf(db.runs[0].events).at(-1)).toBe(EventType.RUN_ERROR);
      expect(db.runState()?.is_running).toBe(false);
      expect(finishMock.mock.calls[0][0].succeeded).toBe(false);
    },
  );

  it("reports the error to an app that can show it", async () => {
    const fallbackMessage = vi.fn(() => undefined);
    const { runner } = setup({ fallbackMessage });
    const run = start(runner, "run-1", () => Promise.resolve());
    await run.done;

    expect(fallbackMessage).toHaveBeenCalledWith(
      expect.objectContaining({ runId: "run-1", headers: expect.any(Object) }),
    );
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    expect(textOf(run.events)).toBe("");
  });

  it("does not treat a fallback message as an answer", async () => {
    const onSave = vi.fn();
    const hooks = { beforeRun: beforeRunMock, onSave };
    const { runner, db } = setup({ hooks });
    const run = start(runner, "run-1", () => Promise.resolve());
    await run.done;
    expect(textOf(run.events)).toBe(FALLBACK);
    expect(db.runs).toHaveLength(1);
    expect(onSave).not.toHaveBeenCalled();
    expect(finishMock.mock.calls[0][0].succeeded).toBe(false);
  });

  it("reports a failure after the first words, and keeps the words", async () => {
    const { runner } = setup();
    const run = start(runner, "run-1", (emit) => {
      say(emit, "Half");
      return Promise.reject(new Error("cut off"));
    });
    await run.done;
    expect(textOf(run.events)).toBe("Half");
    expect(run.events.at(-1)).toMatchObject({ code: "agent_error" });
  });

  it("ends normally when the answer is a call of the app's own tool", async () => {
    const { runner } = setup();
    const tools = [{ name: "pickDate", description: "", parameters: {} }];
    const call = (toolCallName: string) => (emit: Emit) => {
      const toolCallId = "call-1";
      emit({ type: EventType.TOOL_CALL_START, toolCallId, toolCallName });
      emit({ type: EventType.TOOL_CALL_ARGS, toolCallId, delta: "{}" });
      emit({ type: EventType.TOOL_CALL_END, toolCallId });
      return Promise.resolve();
    };
    const run = start(runner, "run-1", call("pickDate"), { tools });
    await run.done;
    expect(textOf(run.events)).toBe("");
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(finishMock.mock.calls[0][0].succeeded).toBe(true);

    // Nobody will answer a server tool that never returned.
    const lost = start(runner, "run-2", call("search"), { tools });
    await lost.done;
    expect(textOf(lost.events)).toBe(FALLBACK);
  });

  it("gives a failed model call the fallback message where the app sets one", async () => {
    const { db, runner } = setup();
    const run = start(runner, "run-1", () =>
      Promise.reject(new Error("provider down")),
    );
    await run.done;

    expect(textOf(run.events)).toBe(FALLBACK);
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    await verified(run.events);
    expect(db.runState()?.is_running).toBe(false);
    expect(finishMock.mock.calls.map((call) => call[0].succeeded)).toEqual([
      false,
    ]);
  });

  it("ends the run if something unexpected throws after the claim", async () => {
    const { db, runner } = setup();
    // Not a decision, so reading it throws.
    beforeRunMock.mockResolvedValue({ allowed: false } as never);
    const run = start(runner, "run-1", answer());
    await run.done;

    expect(db.runState()?.is_running).toBe(false);
    expect(await stop(runner)).toBe(false);
  });

  it("unlocks the thread before telling a blocked user the run is over", async () => {
    const { db, runner } = setup();
    beforeRunMock.mockRejectedValue(new Error("api down"));
    let lockedAtEnd: boolean | undefined;
    const run = start(runner, "run-1", answer());
    const push = (event: BaseEvent) =>
      Array.prototype.push.call(run.events, event) as number;
    run.events.push = (event) => {
      if (event.type === EventType.RUN_ERROR) {
        lockedAtEnd = db.runState()?.is_running;
      }
      return push(event);
    };
    await run.done;

    expect((run.events.at(-1) as RunErrorEvent).code).toBe(
      "service_unavailable",
    );
    expect(lockedAtEnd).toBe(false);
  });
});

describe("stop, then send again", () => {
  /** The first run ignores the abort until `release` so the two overlap. */
  async function overlap() {
    const context = setup();
    const { runner } = context;
    const gate = deferred();
    const ready = deferred();
    const first = start(runner, "run-1", async () => {
      ready.resolve();
      await gate.promise;
    });
    await ready.promise;
    expect(await stop(runner)).toBe(true);

    const second = start(runner, "run-2", async (emit, signal) => {
      emit({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m",
        role: "assistant",
      });
      emit({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m",
        delta: "Second",
      });
      await untilAborted(emit, signal);
    });
    await until(() => textOf(second.events) === "Second", "the second answer");
    gate.resolve();
    await first.done;
    return { ...context, first, second };
  }

  it("leaves the new run locked, stoppable and joinable", async () => {
    const { db, runner, second } = await overlap();

    expect(db.runState()).toMatchObject({
      is_running: true,
      current_run_id: "run-2",
    });
    const third = start(runner, "run-3", answer());
    await third.done;
    expect(third.refused).toEqual(BUSY);
    expect(third.events).toEqual([]);

    const joined = rejoin(runner);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await stop(runner)).toBe(true);
    await second.done;
    const events = await joined;
    expect(textOf(events)).toBe("Second");
    expect(events.filter((e) => e.type === EventType.RUN_STARTED)).toEqual([
      expect.objectContaining({ runId: "run-2" }),
    ]);
    await verified(events);
    expect(db.runState()?.is_running).toBe(false);
  });

  it("never stores an apology for the stopped run", async () => {
    const { db, runner, first, second } = await overlap();

    expect(textOf(first.events)).toBe("");
    const stored = db.runs.find((run) => run.runId === "run-1");
    expect(stored).toBeDefined();
    expect(textOf(stored!.events)).toBe("");

    await stop(runner);
    await second.done;
    expect(finishMock.mock.calls.map((call) => call[0].succeeded)).toEqual([
      false,
      false,
    ]);
  });

  it("ends a stopped run even if the model never reacts to the abort", async () => {
    const { db, runner } = setup();
    const ready = deferred();
    const run = start(runner, "run-1", () => {
      ready.resolve();
      return new Promise(() => {});
    });
    await ready.promise;
    await stop(runner);
    await run.done;

    expect(run.events.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED,
      runId: "run-1",
      threadId: THREAD,
    });
    expect(textOf(run.events)).toBe("");
    expect(db.runs).toHaveLength(1);
  }, 10_000);

  it("does not let a suggestion run hide the answer being streamed", async () => {
    const { runner } = setup();
    const ready = deferred();
    const run = start(runner, "run-1", (emit, signal) => {
      ready.resolve();
      return untilAborted(emit, signal);
    });
    await ready.promise;
    await start(runner, "suggest", answer(), { stateless: true }).done;

    expect(await stop(runner)).toBe(true);
    await run.done;
  });
});

describe("rejoining a run", () => {
  it("refuses another user while the thread has no row", async () => {
    const { db, runner } = setup();
    const ready = deferred();
    const run = start(runner, "run-1", async (emit, signal) => {
      say(emit, "private");
      ready.resolve();
      await untilAborted(emit, signal);
    });
    await ready.promise;
    db.threads.clear();

    const outcome = await Promise.race([
      rejoin(runner, "8").then(
        () => "joined",
        (error: { status?: number }) => error.status,
      ),
      new Promise((resolve) => setTimeout(() => resolve("joined"), 100)),
    ]);
    expect(outcome).toBe(403);

    await stop(runner);
    await run.done;
  });

  it("replays a long answer from the start, without loss or repeats", async () => {
    const { runner } = setup();
    const gate = deferred();
    const ready = deferred();
    const deltas = Array.from({ length: 12_000 }, (_, i) => `${i} `);
    const run = start(runner, "run-1", async (emit) => {
      emit({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m",
        role: "assistant",
      });
      const content = (delta: string) =>
        emit({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m", delta });
      deltas.slice(0, 11_000).forEach(content);
      ready.resolve();
      await gate.promise;
      deltas.slice(11_000).forEach(content);
      emit({ type: EventType.TEXT_MESSAGE_END, messageId: "m" });
    });
    await ready.promise;
    const joined = rejoin(runner);
    await new Promise((resolve) => setTimeout(resolve, 20));
    gate.resolve();
    await run.done;

    const events = await joined;
    expect(events[0].type).toBe(EventType.RUN_STARTED);
    await verified(events);
    expect(textOf(events)).toBe(deltas.join(""));
    // The original reader still gets every delta as it was sent.
    expect(
      run.events.filter((e) => e.type === EventType.TEXT_MESSAGE_CONTENT),
    ).toHaveLength(12_000);
  });
});

describe("thread title", () => {
  const title = { title: "Adding Numbers", metadata: { icon: "plus" } };

  it("finishes without waiting for a slow title, then saves it", async () => {
    const pending = deferred<typeof title>();
    const { db, runner } = setup({ generateTitle: () => pending.promise });

    const run = start(runner, "run-1", answer());
    const finished = await Promise.race([
      run.done.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 500)),
    ]);
    pending.resolve(title);
    await run.done;

    expect(finished).toBe(true);
    expect(db.runState()?.is_running).toBe(false);
    await until(
      () => db.threads.get(THREAD)?.title === title.title,
      "the title to be saved",
    );
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(named(run.events, "THREAD_TITLE_END")).toBeUndefined();
  });

  it("writes the title beside the answer and sends it before the finish", async () => {
    const answered = deferred();
    const { db, runner } = setup({
      generateTitle: () => {
        answered.resolve();
        return Promise.resolve(title);
      },
    });
    const run = start(runner, "run-1", async (emit) => {
      // Only ends if the title was started without waiting for the answer.
      await answered.promise;
      await new Promise((resolve) => setTimeout(resolve, 5));
      say(emit, "Four.");
    });
    const inTime = await Promise.race([
      run.done.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 500)),
    ]);
    answered.resolve();
    await run.done;

    expect(inTime).toBe(true);
    expect(named(run.events, "THREAD_TITLE_CONTENT")?.value).toEqual({
      title: title.title,
    });
    expect(named(run.events, "THREAD_TITLE_END")?.value).toEqual({
      title: title.title,
      icon: "plus",
    });
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    await verified(run.events);
    expect(db.threads.get(THREAD)?.title).toBe(title.title);
  });

  it("sends the finish only once the run is saved and unlocked, after the usage", async () => {
    const { db, runner } = setup();
    let atFinish: unknown;
    const run = start(runner, "run-1", answer());
    const push = (event: BaseEvent) =>
      Array.prototype.push.call(run.events, event) as number;
    run.events.push = (event) => {
      if (event.type === EventType.RUN_FINISHED) {
        atFinish = {
          saved: db.runs.length,
          locked: db.runState()?.is_running,
          usage: named(run.events, "USAGE")?.value as unknown,
        };
      }
      return push(event);
    };
    await run.done;

    expect(atFinish).toEqual({ saved: 1, locked: false, usage: { marker: 1 } });
  });

  it("does not hold the finish for a slow finish hook", async () => {
    const { runner } = setup();
    finishMock.mockReturnValue(new Promise(() => {}));
    const run = start(runner, "run-1", answer());
    await run.done;
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  }, 4_000);
});

describe("shutdown", () => {
  it("ends live runs, saves what they said and frees their threads", async () => {
    const { db, runner } = setup();
    const ready = deferred();
    const run = start(runner, "run-1", async (emit, signal) => {
      emit({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m",
        role: "assistant",
      });
      emit({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m",
        delta: "Half an",
      });
      ready.resolve();
      await untilAborted(emit, signal);
    });
    await ready.promise;

    await runner.shutdown();
    await run.done;

    expect(run.events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    await verified(run.events);
    expect(textOf(db.runs[0].events)).toBe("Half an");
    expect(db.runState()?.is_running).toBe(false);
    expect(finishMock.mock.calls.map((call) => call[0].succeeded)).toEqual([
      false,
    ]);
    // The app opened this pool, so the app closes it.
    expect(db.ended).toBe(false);

    const late = start(runner, "run-2", answer());
    await late.done;
    expect(late.refused).toMatchObject({ status: 503 });
  });

  it("is bounded when saving hangs, and only frees its own threads", async () => {
    const { db, runner } = setup();
    db.state.set("elsewhere", {
      is_running: true,
      current_run_id: "other-process",
      updated_at: Date.now(),
      lease_expires_at: Date.now() + MINUTE,
    });
    const ready = deferred();
    const run = start(runner, "run-1", (emit, signal) => {
      ready.resolve();
      return untilAborted(emit, signal);
    });
    await ready.promise;
    db.before = (operation) =>
      operation === "save" ? new Promise(() => {}) : undefined;

    const startedAt = Date.now();
    await runner.shutdown();
    await run.done;

    expect(Date.now() - startedAt).toBeLessThan(8_000);
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_ERROR);
    // Free, and still marked for `recoverRun`.
    expect(await runner.isRunning({ threadId: THREAD })).toBe(false);
    expect(db.runState()?.is_running).toBe(true);
    expect(await runner.isRunning({ threadId: "elsewhere" })).toBe(true);
  }, 12_000);
});

describe("hooks", () => {
  it("refuses a run with the events the app chose and never calls the model", async () => {
    const { db, runner } = setup();
    beforeRunMock.mockResolvedValue({
      allowed: false,
      events: [
        { type: EventType.CUSTOM, name: "LIMIT", value: { left: 0 } } as never,
      ],
    });
    const script = vi.fn(answer());
    const run = start(runner, "run-1", script);
    await run.done;

    expect(script).not.toHaveBeenCalled();
    expect(named(run.events, "LIMIT")?.value).toEqual({ left: 0 });
    expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(finishMock).not.toHaveBeenCalled();
    expect(db.runState()?.is_running).toBe(false);
  });

  it("tells the app whose run it is", async () => {
    const { runner } = setup();
    await start(runner, "run-1", answer()).done;

    expect(beforeRunMock.mock.calls[0][0]).toMatchObject({
      threadId: THREAD,
      runId: "run-1",
      user: { id: OWNER },
      agentId: "default",
      stateless: false,
      suggestionOnly: false,
      imageCount: 0,
    });
    expect(finishMock.mock.calls[0][0]).toMatchObject({
      succeeded: true,
      hasText: true,
      onlySuggestions: false,
    });
  });

  it("gives the model prepared messages", async () => {
    const prepareMessages = vi.fn().mockResolvedValue([]);
    const { runner } = setup({ hooks: { prepareMessages } });
    await start(runner, "run-1", answer()).done;

    expect(prepareMessages.mock.calls[0][1]).toMatchObject({
      user: { id: OWNER },
    });
  });

  it("answers without any hooks", async () => {
    const { runner } = setup({ hooks: undefined });
    const run = start(runner, "run-1", answer());
    await run.done;
    expect(textOf(run.events)).toBe("Four.");
  });

  it("gives tools the user and what beforeRun set", async () => {
    const { runner } = setup();
    beforeRunMock.mockImplementation((_run, context) => {
      context.set("plan", "gold");
      return Promise.resolve({ allowed: true });
    });
    const run = start(runner, "run-1", answer());
    await run.done;
    expect(run.binding?.context.get("plan")).toBe("gold");
    expect(run.binding?.context.get(AJORA_CONTEXT)).toMatchObject({
      user: { id: OWNER },
      threadId: THREAD,
      runId: "run-1",
    });
  });
});

describe("thread ownership", () => {
  it("gives a new thread to one of two users who send it at once", async () => {
    const { db, runner } = setup();
    const runs = ["7", "8"].map((userId) =>
      start(runner, `run-${userId}`, answer(), { userId }),
    );
    await Promise.all(runs.map((run) => run.done));
    expect(runs[0].refused).toBeUndefined();
    expect(runs[1].refused).toMatchObject({ status: 403 });
    expect(db.threads.get(THREAD)?.userId).toBe("7");
    expect(db.runs.map((run) => run.runId)).toEqual(["run-7"]);
  });

  it("refuses stateless runs on the thread of someone else", async () => {
    const { runner } = setup();
    await start(runner, "run-1", answer()).done;
    const other = start(runner, "x", answer(), {
      userId: "8",
      stateless: true,
    });
    await other.done;
    expect(other.refused).toMatchObject({ status: 403 });
  });
});
