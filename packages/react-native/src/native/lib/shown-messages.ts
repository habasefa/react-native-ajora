import type { AssistantMessage, Message, ReasoningMessage } from "../../ag-ui";
import type { AjoraAssistantMessage, ThinkingBlock } from "../types/thinking";

/**
 * A message arrives as two with the same id when a tool result comes between
 * its parts. The later one has only the tool calls that followed: text that
 * was sent before them, or is still being added, is in the earlier one.
 */
function joinParts(earlier: Message, latest: Message): Message {
  if (earlier.role !== "assistant" || latest.role !== "assistant") {
    return latest;
  }
  const latestCalls = latest.toolCalls ?? [];
  const missingCalls = (earlier.toolCalls ?? []).filter(
    ({ id }) => !latestCalls.some((call) => call.id === id),
  );
  const content = latest.content || earlier.content;
  const { thinking = (earlier as AjoraAssistantMessage).thinking } =
    latest as AjoraAssistantMessage;
  if (
    missingCalls.length === 0 &&
    content === latest.content &&
    thinking === (latest as AjoraAssistantMessage).thinking
  ) {
    return latest;
  }
  return {
    ...latest,
    content,
    ...(thinking ? { thinking } : {}),
    ...(missingCalls.length > 0
      ? { toolCalls: [...missingCalls, ...latestCalls] }
      : {}),
  };
}

export function toThinkingBlock(
  reasoning: readonly ReasoningMessage[],
): ThinkingBlock {
  const valueOf = (message: ReasoningMessage | undefined, name: string) =>
    message?.metadata?.[name];
  const title = reasoning
    .map((message) => valueOf(message, "title"))
    .filter((value) => typeof value === "string" && value !== "")
    .at(-1);
  const startedAt = valueOf(reasoning[0], "startedAt");
  const endedAt = valueOf(reasoning.at(-1), "endedAt");
  return {
    text: reasoning.map(({ content }) => content).join("\n\n"),
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof startedAt === "number" ? { startedAt } : {}),
    ...(typeof endedAt === "number" ? { endedAt } : {}),
  };
}

/** Keeps an answer the same object until it or its reasoning changes. */
const withThinking = new WeakMap<
  AssistantMessage,
  { reasoning: ReasoningMessage[]; shown: AjoraAssistantMessage }
>();

function addThinking(
  answer: AssistantMessage,
  reasoning: ReasoningMessage[],
): AjoraAssistantMessage {
  const known = withThinking.get(answer);
  if (
    known?.reasoning.length === reasoning.length &&
    known.reasoning.every((message, index) => message === reasoning[index])
  ) {
    return known.shown;
  }
  const shown = { ...answer, thinking: toThinkingBlock(reasoning) };
  withThinking.set(answer, { reasoning, shown });
  return shown;
}

/**
 * The messages as a chat shows them: one for each id, and what the agent
 * thought as part of the answer that followed. Left out are reasoning that no
 * answer followed yet, see `useLiveThinking`, and what subagents say: the
 * result of the tool call that started one tells what it came to.
 */
export function toShownMessages(messages: readonly Message[]): Message[] {
  const shown = new Map<string, Message>();
  let reasoning: ReasoningMessage[] = [];
  for (const message of messages) {
    if (message.subagentRunId) continue;
    if (message.role === "reasoning") {
      if (message.content) reasoning.push(message);
      continue;
    }
    let next = message;
    if (reasoning.length > 0) {
      if (message.role === "assistant") next = addThinking(message, reasoning);
      reasoning = [];
    }
    const earlier = shown.get(message.id);
    shown.set(message.id, earlier ? joinParts(earlier, next) : next);
  }
  return [...shown.values()];
}
