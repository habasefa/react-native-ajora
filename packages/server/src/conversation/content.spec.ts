import type { Message } from "@ag-ui/client";
import { expect, it } from "vitest";
import { readOlderContent, toOlderContent } from "./content";

it.each([
  { url: "https://files.example.com/a.pdf", id: "f1", filename: "a.pdf" },
  { data: "AAAA", id: "f1" },
  { id: "f1", filename: "a.pdf" },
  { url: "https://files.example.com/a.pdf" },
])("gives older apps a file as they sent it: %j", (file) => {
  const part = { type: "binary", mimeType: "application/pdf", ...file };
  const message = { id: "u", role: "user", content: [part] };
  const read = readOlderContent(message) as unknown as Message;
  expect(read.content).toMatchObject([{ type: "document" }]);
  expect(toOlderContent(read)).toEqual(message);
});
