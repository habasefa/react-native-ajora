import {
  AbstractAgent,
  EventType,
  type BaseEvent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import type { RunBinding, ServerAgent } from "@ajora/server";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Observable } from "rxjs";

type Send = (event: { type: EventType } & Record<string, unknown>) => void;

interface Turn {
  input: RunAgentInput;
  send: Send;
  signal: AbortSignal;
  /** Between two pieces of text. */
  pace: number;
}

/**
 * What the user can write, and what the agent does then. The first script
 * whose words are in the message answers.
 */
const SCRIPTS: {
  words: RegExp;
  title: string;
  play: (turn: Turn) => Promise<void>;
}[] = [
  {
    words: /\blong\b/i,
    title: "Give me a long answer",
    play: (turn) => say(turn, LONG),
  },
  {
    words: /\bthink\b/i,
    title: "Think before you answer",
    play: async (turn) => {
      await reason(
        turn,
        "The user wants to see reasoning. I weigh two options, then pick the shorter one.",
      );
      await say(
        turn,
        "I thought about it first. Open the line above to see how.",
      );
    },
  },
  {
    words: /\bweather\b/i,
    title: "Look up the weather",
    play: async (turn) => {
      const toolCallId = callTool(turn, "get_weather", { city: "Addis Ababa" });
      await sleep(turn.pace * 20, undefined, { signal: turn.signal });
      turn.send({
        type: EventType.TOOL_CALL_RESULT,
        toolCallId,
        messageId: randomUUID(),
        role: "tool",
        content: JSON.stringify({
          city: "Addis Ababa",
          celsius: 21,
          sky: "clear",
        }),
      });
      await say(turn, "It is **21 °C** and clear in Addis Ababa.");
    },
  },
  {
    words: /\bformat/i,
    title: "Show me formatting",
    play: (turn) => say(turn, FORMATTED),
  },
  {
    words: /\bfail\b/i,
    title: "Fail before you answer",
    play: async () => {
      throw new Error("The demo agent failed on purpose.");
    },
  },
  {
    words: /\bbreak\b/i,
    title: "Break halfway",
    play: async (turn) => {
      await say(turn, "This answer stops in the middle of a");
      throw new Error("The demo agent broke on purpose.");
    },
  },
];

/**
 * Answers without a model or a key, always the same way. Good for trying the
 * app and for testing what is hard to get from a real model on purpose: slow
 * answers, tool calls, reasoning and failures.
 *
 * It calls a tool of the app when the message has the tool's name in it.
 */
export class DemoAgent extends AbstractAgent implements ServerAgent {
  private readonly pace: number;
  private signal = new AbortController().signal;

  constructor({ pace = 40 }: { pace?: number } = {}) {
    super({ description: "Answers from a script" });
    this.pace = pace;
  }

  bindRun({ signal }: RunBinding): void {
    this.signal = signal;
  }

  override clone(): DemoAgent {
    return new DemoAgent({ pace: this.pace });
  }

  run(input: RunAgentInput): Observable<BaseEvent> {
    const { threadId, runId } = input;
    const { pace, signal } = this;
    return new Observable((subscriber) => {
      const send: Send = (event) => subscriber.next(event as BaseEvent);
      send({ type: EventType.RUN_STARTED, threadId, runId });
      answer({ input, send, signal, pace }).then(
        () => {
          send({ type: EventType.RUN_FINISHED, threadId, runId });
          subscriber.complete();
        },
        // A stopped answer is not a failure; the server ends the run itself.
        (error) =>
          signal.aborted ? subscriber.complete() : subscriber.error(error),
      );
    });
  }
}

async function answer(turn: Turn): Promise<void> {
  const { messages, tools } = turn.input;
  if (tools.some(({ name }) => name === "ajoraSuggest")) return suggest(turn);

  const last = messages.at(-1);
  if (last?.role === "tool") {
    return say(turn, `The app answered: ${textOf(last)}`);
  }
  const text = last ? textOf(last) : "";
  const tool = tools.find(({ name }) => text.includes(name));
  if (tool) {
    callTool(turn, tool.name, {});
    return;
  }
  const photos = last ? imagesOf(last) : 0;
  if (photos > 0) {
    return say(
      turn,
      `I got ${photos === 1 ? "your photo" : `${photos} photos`}.`,
    );
  }
  const script = SCRIPTS.find(({ words }) => words.test(text));
  if (script) return script.play(turn);
  await say(
    turn,
    `You said: "${text}". I answer from a script. Try one of these:\n\n` +
      SCRIPTS.map(({ title }) => `- ${title}`).join("\n"),
  );
}

async function say({ send, signal, pace }: Turn, text: string): Promise<void> {
  const messageId = randomUUID();
  send({ type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" });
  // Like a model, a few characters at a time.
  for (const delta of text.match(/\s*\S{1,6}/g) ?? []) {
    send({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta });
    await sleep(pace, undefined, { signal });
  }
  send({ type: EventType.TEXT_MESSAGE_END, messageId });
}

async function reason(
  { send, signal, pace }: Turn,
  text: string,
): Promise<void> {
  const messageId = randomUUID();
  send({ type: EventType.REASONING_START, messageId });
  send({
    type: EventType.REASONING_MESSAGE_START,
    messageId,
    role: "reasoning",
  });
  for (const delta of text.match(/\s*\S+/g) ?? []) {
    send({ type: EventType.REASONING_MESSAGE_CONTENT, messageId, delta });
    await sleep(pace * 2, undefined, { signal });
  }
  send({ type: EventType.REASONING_MESSAGE_END, messageId });
  send({ type: EventType.REASONING_END, messageId });
}

function callTool({ send }: Turn, toolCallName: string, args: object): string {
  const toolCallId = randomUUID();
  send({
    type: EventType.TOOL_CALL_START,
    toolCallId,
    toolCallName,
    parentMessageId: randomUUID(),
  });
  send({
    type: EventType.TOOL_CALL_ARGS,
    toolCallId,
    delta: JSON.stringify(args),
  });
  send({ type: EventType.TOOL_CALL_END, toolCallId });
  return toolCallId;
}

/** The library asks for suggestions with a tool that takes them. */
async function suggest(turn: Turn): Promise<void> {
  // The request itself is the last message.
  const asked = turn.input.messages.slice(0, -1).map(textOf);
  const suggestions = SCRIPTS.map(({ title }) => ({ title, message: title }))
    .filter(({ message }) => !asked.includes(message))
    .slice(0, 3);
  callTool(turn, "ajoraSuggest", { suggestions });
}

type Part = { type: string; text?: string };

const partsOf = ({ content }: Message): Part[] =>
  Array.isArray(content)
    ? (content as Part[])
    : [{ type: "text", text: String(content ?? "") }];

const textOf = (message: Message) =>
  partsOf(message)
    .map(({ text }) => text ?? "")
    .join("");
const imagesOf = (message: Message) =>
  partsOf(message).filter(({ type }) => type === "image").length;

const FORMATTED = `## Formatting

Some **bold**, some *italic* and \`code\`.

1. First
2. Second

| City | °C |
| --- | --- |
| Addis Ababa | 21 |
| Oslo | 3 |

\`\`\`ts
const answer = 42;
\`\`\`
`;

const LONG = Array.from(
  { length: 12 },
  (_, index) =>
    `**Part ${index + 1}.** A long answer shows whether the list follows the text, whether you can scroll up while it is being written, and what happens when you stop it or lose the connection.`,
).join("\n\n");
