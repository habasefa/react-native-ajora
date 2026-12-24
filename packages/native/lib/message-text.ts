import type { UserMessage } from "@ag-ui/core";

/** The text of a user message, without its attachments. */
export function getUserMessageText(content?: UserMessage["content"]): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter((text) => text.length > 0)
    .join("\n");
}
