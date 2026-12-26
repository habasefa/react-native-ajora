import type { UserMessage } from "../../ag-ui";

/** The text of a user message, without its attachments. */
export function getUserMessageText(content?: UserMessage["content"]): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

/** Turns the composer's mention markup, `{@}[Ada](user-1)`, into `@Ada`. */
export function toPlainMentions(text: string): string {
  return text.replace(/\{([^{}]*)\}\[([^[\]]*)\]\([^()]*\)/g, "$1$2");
}
