import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { AbstractAgent } from "../../ag-ui";
import type { FileAttachment } from "../lib/fileSystem";
import { useAjora } from "../providers/AjoraProvider";

interface UseDraftProps {
  agent: AbstractAgent;
  agentId: string;
  threadId: string;
  /** All new chats share a draft: their ids may be made up on every start. */
  isNew: boolean;
  /** The history is loaded, and no answer is being written any more. */
  isUpToDate: boolean;
}

/**
 * The draft of a thread. A message that did not reach the server before the app
 * was closed returns to it.
 */
export function useDraft({
  agent,
  agentId,
  threadId,
  isNew,
  isUpToDate,
}: UseDraftProps) {
  const { ajora, drafts } = useAjora();
  const slot = isNew ? `new:${agentId}` : `thread:${threadId}`;
  const draft = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.get(slot),
    () => drafts.get(slot),
  );
  const isLoaded = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.isLoaded,
    () => drafts.isLoaded,
  );

  // Once, when the thread is opened. After that the chat itself shows what
  // becomes of a message.
  const checkedRef = useRef<object[]>([]);
  useEffect(() => {
    if (!isUpToDate || !isLoaded) return;
    const opened = [agent, drafts, threadId];
    if (opened.every((value, index) => value === checkedRef.current[index])) {
      return;
    }
    checkedRef.current = opened as object[];
    void (async () => {
      // The last one first: each goes before what is in the composer.
      for (const { id, threadId: sentTo } of drafts
        .getUncertain(slot)
        .reverse()) {
        // The transcript may show a message that the server never got.
        if (await ajora.hasMessage({ agent, threadId: sentTo, messageId: id })) {
          drafts.confirm(new Set([id]));
          continue;
        }
        drafts.takeBack(slot, id);
        if (agent.messages.some((message) => message.id === id)) {
          agent.setMessages(agent.messages.filter((m) => m.id !== id));
        }
      }
    })().catch(() => {
      // They stay where they are until the next time.
    });
  }, [agent, ajora, drafts, isLoaded, isUpToDate, slot, threadId]);

  const setText = useCallback(
    (text: string) => drafts.setText(slot, text),
    [drafts, slot],
  );
  const setAttachments = useCallback(
    (attachments: FileAttachment[]) => drafts.setAttachments(slot, attachments),
    [drafts, slot],
  );

  return { slot, draft, setText, setAttachments };
}
