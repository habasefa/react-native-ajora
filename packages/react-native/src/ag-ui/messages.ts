import type { Message, UserMessage } from "@ag-ui/client";

type ContentPart = Exclude<UserMessage["content"], string>[number];
export type MediaPart = Exclude<ContentPart, { type: "text" }>;

/** How a file was sent before AG-UI 1.0. */
interface BinaryPart {
  type: "binary";
  mimeType: string;
  url?: string;
  data?: string;
  id?: string;
  filename?: string;
}

/** How our own servers sent reasoning before AG-UI 1.0. */
interface OlderThinking {
  title?: string;
  text: string;
  startedAt?: number;
  endedAt?: number;
}

const MEDIA_KINDS = ["image", "audio", "video"] as const;

/** A file as part of a message. The server gets `id` and `filename` as they are. */
export function mediaPart(
  source: MediaPart["source"],
  { id, filename }: { id?: string; filename?: string } = {},
): MediaPart {
  const { mimeType = "" } = source;
  const type =
    MEDIA_KINDS.find((kind) => mimeType.startsWith(`${kind}/`)) ?? "document";
  const metadata = { ...(id ? { id } : {}), ...(filename ? { filename } : {}) };
  return {
    type,
    source,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
}

/** Brings the messages of a server from before AG-UI 1.0 to the current form. */
export function readMessages(messages: readonly Message[]): Message[] {
  return messages.flatMap((message): Message[] => {
    const { thinking, ...rest } = message as Message & {
      thinking?: OlderThinking;
    };
    if (message.role === "assistant" && thinking) {
      const { text, ...metadata } = thinking;
      const id = `${message.id}-reasoning`;
      return [
        { id, role: "reasoning", content: text, metadata },
        rest as Message,
      ];
    }
    if (message.role === "user" && Array.isArray(message.content)) {
      return [{ ...message, content: message.content.map(readPart) }];
    }
    return [message];
  });
}

function readPart(part: ContentPart): ContentPart {
  if ((part.type as string) !== "binary") return part;
  const { url, data, id, filename, mimeType } = part as unknown as BinaryPart;
  if (url) {
    return mediaPart({ type: "url", value: url, mimeType }, { id, filename });
  }
  if (data) {
    return mediaPart({ type: "data", value: data, mimeType }, { id, filename });
  }
  return mediaPart({ type: "file", value: id ?? "", mimeType }, { filename });
}
