import type { Message } from "@ag-ui/client";
import { ContentPartSchema } from "@ag-ui/core/schemas";

type ContentPart = Exclude<
  Extract<Message, { role: "user" }>["content"],
  string
>[number];

/** An image, audio, video or document. */
export type MediaPart = Exclude<ContentPart, { type: "text" }>;

/** How a file was sent before AG-UI 1.0, and is stored in older chats. */
export interface BinaryPart {
  type: "binary";
  mimeType: string;
  url?: string;
  data?: string;
  id?: string;
  filename?: string;
}

const MEDIA_KINDS = ["image", "audio", "video"] as const;

function isBinary(part: unknown): part is BinaryPart {
  const { type, mimeType, url, data, id } = (part ?? {}) as BinaryPart;
  return (
    type === "binary" &&
    typeof mimeType === "string" &&
    [url, data, id].some((value) => typeof value === "string")
  );
}

function fromBinary({
  mimeType: declared,
  url,
  data,
  id,
  filename,
}: BinaryPart): MediaPart {
  const kind = MEDIA_KINDS.find((each) => declared.startsWith(`${each}/`));
  // What `toBinary` writes for a file whose type nobody named.
  const mimeType = declared.endsWith("/*") ? undefined : declared;
  const type = mimeType ? { mimeType } : {};
  const metadata = {
    ...(filename ? { filename } : {}),
    // Its place is taken by the URL or the data, but older apps may use it.
    ...(id && (url || data) ? { id } : {}),
  };
  return {
    type: kind ?? "document",
    source: url
      ? { type: "url", value: url, ...type }
      : data
        ? { type: "data", value: data, mimeType: declared }
        : { type: "file", value: id!, ...type },
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
}

function toBinary({ type, source, metadata }: MediaPart): BinaryPart {
  const { filename, id } = (metadata ?? {}) as Record<string, unknown>;
  const field = { url: "url", data: "data", file: "id" }[source.type];
  const unnamed = type === "document" ? "application/*" : `${type}/*`;
  return {
    type: "binary",
    mimeType: source.mimeType ?? unnamed,
    ...(typeof id === "string" ? { id } : {}),
    [field]: source.value,
    ...(typeof filename === "string" ? { filename } : {}),
  };
}

const withContent = <T>(message: T, change: (part: unknown) => unknown): T => {
  const { content } = message as { content?: unknown };
  return Array.isArray(content)
    ? { ...message, content: content.map(change) }
    : message;
};

/** Also for messages that were not checked yet: the rest stays as it is. */
export const readOlderContent = <T>(message: T): T =>
  withContent(message, (part) => (isBinary(part) ? fromBinary(part) : part));

/** For clients before AG-UI 1.0. */
export const toOlderContent = (message: Message): Message =>
  withContent(message, (part) => {
    const media = part as ContentPart;
    return media.type === "text" ? media : toBinary(media);
  });

const MEDIA_NOTE = "[media that is not shown here]";

/** A tool result as text, which is all that models get of it. */
export function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content ?? "");
  return (content as ContentPart[])
    .map((part) => (part?.type === "text" ? part.text : MEDIA_NOTE))
    .join("\n");
}

/** Whether a tool returned an image or other media, as AG-UI content parts. */
export const isMediaResult = (result: unknown): result is ContentPart[] =>
  Array.isArray(result) &&
  result.length > 0 &&
  result.every((part) => ContentPartSchema.safeParse(part).success) &&
  result.some((part) => (part as ContentPart).type !== "text");
