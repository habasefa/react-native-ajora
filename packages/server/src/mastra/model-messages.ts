import type { Message } from "@ag-ui/client";
import type { MediaPart } from "../conversation/content";
import { toolResultText } from "../conversation/content";

export type ModelPart =
  | { type: "text"; text: string }
  | { type: "image"; image: URL | string | Uint8Array; mediaType?: string }
  | { type: "file"; data: URL | string; mediaType: string; filename?: string };

export type ModelMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ModelPart[] }
  | { role: "assistant" | "tool"; content: Array<Record<string, unknown>> };

/** The conversation as Mastra takes it. */
export function toModelMessages(messages: Message[]): ModelMessage[] {
  const toolNames = new Map<string, string>();
  return messages.flatMap((message): ModelMessage[] => {
    switch (message.role) {
      case "system":
        return [{ role: "system", content: message.content }];
      case "user":
        return [{ role: "user", content: toUserContent(message.content) }];
      case "assistant": {
        const { content: text, toolCalls = [] } = message;
        const calls = toolCalls.map(
          ({ id, function: { name, arguments: a } }) => {
            toolNames.set(id, name);
            return {
              type: "tool-call",
              toolCallId: id,
              toolName: name,
              args: parseArguments(a),
            };
          },
        );
        const parts = text ? [{ type: "text", text }, ...calls] : calls;
        return [{ role: "assistant", content: parts }];
      }
      case "tool": {
        const { toolCallId, content } = message;
        const toolName = toolNames.get(toolCallId) ?? "unknown";
        const result = toolResultText(content);
        return [
          {
            role: "tool",
            content: [{ type: "tool-result", toolCallId, toolName, result }],
          },
        ];
      }
      default:
        return [];
    }
  });
}

/** A model can write broken JSON, and an answer can stop halfway through it. */
function parseArguments(text: string): unknown {
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { invalidArguments: text };
  }
}

type UserContent = Extract<Message, { role: "user" }>["content"];

function toUserContent(content: UserContent): string | ModelPart[] {
  if (typeof content === "string") return content;
  const parts = content.flatMap((part): ModelPart[] => {
    if (part.type !== "text") return toModelPart(part);
    const text = part.text.trim();
    return text ? [{ type: "text", text }] : [];
  });
  // Models without vision may only take plain text.
  return parts.every((part) => part.type === "text")
    ? parts.map(({ text }) => text).join("\n")
    : parts;
}

function toModelPart({ type, source, metadata }: MediaPart): ModelPart[] {
  // A file id means something to one provider only.
  if (source.type === "file") return [];
  const data = source.type === "url" ? parseUrl(source.value) : source.value;
  if (!data) return [];
  const { mimeType } = source;
  if (type === "image") {
    return [
      { type, image: data, ...(mimeType ? { mediaType: mimeType } : {}) },
    ];
  }
  const { filename } = (metadata ?? {}) as { filename?: string };
  return [
    {
      type: "file",
      data,
      mediaType: mimeType ?? "application/octet-stream",
      ...(filename ? { filename } : {}),
    },
  ];
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
