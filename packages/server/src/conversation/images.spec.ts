import { afterEach, expect, it, vi } from "vitest";
import {
  assertNewImages,
  limitImages,
  loadImage,
  MAX_IMAGE_BYTES,
  type ImagePolicy,
} from "./images";
import type { Message } from "@ag-ui/client";
const url = "https://images.example.com/users/7/photo.png";
const isStorageUrl = (candidate: URL) =>
  candidate.hostname === "images.example.com";
const policy: ImagePolicy = {
  isStorageUrl,
  isOwnImage: (candidate, userId) =>
    isStorageUrl(candidate) &&
    candidate.pathname.startsWith(`/users/${userId}/`),
};
const urlSource = (value: string) =>
  ({ type: "url", value, mimeType: "image/png" }) as const;
const photo = (id: string, imageUrl = url): Message => ({
  id,
  role: "user",
  content: [{ type: "image", source: urlSource(imageUrl) }],
});
const fetchBefore = global.fetch;
afterEach(() => {
  global.fetch = fetchBefore;
});
const typeOf = ({ content }: Message) =>
  (content as Array<{ type: string }>)[0].type;

it("keeps four recent images and preserves original history", () => {
  const input = Array.from({ length: 6 }, (_, i) => photo(String(i)));
  const result = limitImages(input, "7", policy);
  expect(result.imageCount).toBe(4);
  expect(result.messages.map(typeOf)).toEqual([
    "text",
    "text",
    ...Array.from({ length: 4 }, () => "image"),
  ]);
  expect(typeOf(input[0])).toBe("image");
});
it("retains the image on a text-only follow-up and strips it for suggestions", () => {
  const input: Message[] = [
    photo("one"),
    { id: "two", role: "user", content: "Explain part B" },
  ];
  expect(limitImages(input, "7", policy).imageCount).toBe(1);
  expect(limitImages(input, "7", policy, 0).imageCount).toBe(0);
});
it.each([
  "https://example.com/photo.png",
  "http://localhost:5432/photo.png",
  "not a url",
  url.replace("/7/", "/8/"),
])("refuses unowned image %s, now and in the history", (imageUrl) => {
  const messages = [photo("one", imageUrl)];
  expect(() => assertNewImages(messages, "7", policy)).toThrow("own chat");
  // An old one must not block the chat for good, but is never used.
  const later: Message[] = [
    ...messages,
    { id: "two", role: "user", content: "And now?" },
  ];
  expect(() => assertNewImages(later, "7", policy)).not.toThrow();
  expect(limitImages(later, "7", policy).imageCount).toBe(0);
});
it("refuses inline images, other files and more than two images", () => {
  const withParts = (...content: unknown[]) =>
    [{ id: "one", role: "user", content }] as Message[];
  const check =
    (...parts: unknown[]) =>
    () =>
      assertNewImages(withParts(...parts), "7", policy);
  const source = urlSource(url);
  const image = { type: "image", source };
  expect(check(image, image)).not.toThrow();
  expect(check(image, image, image)).toThrow("up to 2 images");
  expect(
    check({ ...image, source: { ...source, type: "data", value: "AAAA" } }),
  ).toThrow("Inline");
  expect(check({ type: "document", source })).toThrow("JPEG");
  expect(check(image, image, image)).toThrow(
    expect.objectContaining({ status: 400, code: "INVALID_IMAGE" }),
  );
});
it("bounds downloads even without a content-length header", async () => {
  global.fetch = vi
    .fn()
    .mockResolvedValue(new Response(new Uint8Array(MAX_IMAGE_BYTES + 1)));
  await expect(loadImage(new URL(url), policy)).rejects.toThrow("4 MB");
});
it("does not fetch arbitrary hosts or accept invalid bytes", async () => {
  global.fetch = vi.fn().mockResolvedValue(new Response("not an image"));
  await expect(
    loadImage(new URL("https://localhost/users/7/p.png"), policy),
  ).rejects.toThrow("refreshed");
  expect(global.fetch).not.toHaveBeenCalled();
  await expect(loadImage(new URL(url), policy)).rejects.toThrow("2560");
});
it("accepts a real small PNG", async () => {
  const data = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1kAAAAASUVORK5CYII=",
    "base64",
  );
  global.fetch = vi.fn().mockResolvedValue(new Response(data));
  expect(await loadImage(new URL(url), policy)).toEqual(data);
  expect(global.fetch).toHaveBeenCalledWith(
    expect.any(URL),
    expect.objectContaining({ redirect: "error" }),
  );
});
it("refuses every image when the app has set no policy", async () => {
  global.fetch = vi.fn();
  expect(() => assertNewImages([photo("one")], "7")).toThrow("own chat");
  expect(limitImages([photo("one")], "7").imageCount).toBe(0);
  await expect(loadImage(new URL(url))).rejects.toThrow("refreshed");
  expect(global.fetch).not.toHaveBeenCalled();
});
