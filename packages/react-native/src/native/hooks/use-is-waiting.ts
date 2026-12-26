import { useEffect, useState } from "react";
import type { Message } from "../../ag-ui";

/** Text that stands still for longer no longer shows that the agent works. */
const MAX_STILL_MS = 1_000;

/**
 * Whether a running agent has nothing to show for it, so that the chat has to
 * say that something is going on. Text that keeps coming says so itself, and so
 * does the card of a tool call.
 */
export function useIsWaiting(
  lastMessage: Message | undefined,
  isRunning: boolean,
): boolean {
  const answer = lastMessage?.role === "assistant" ? lastMessage : undefined;
  const text = (isRunning && answer?.content) || "";
  const [stillText, setStillText] = useState("");

  useEffect(() => {
    if (!text) {
      setStillText("");
      return;
    }
    const timer = setTimeout(() => setStillText(text), MAX_STILL_MS);
    return () => clearTimeout(timer);
  }, [text]);

  if (!isRunning || answer?.toolCalls?.length) return false;
  return !text || text === stillText;
}
