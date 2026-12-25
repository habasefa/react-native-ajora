import type { Message } from "@ag-ui/client";
import { imageSize } from "image-size";
import { RequestError } from "../runtime/errors";
import type { MediaPart } from "./content";

export class ImageInputError extends RequestError {
  constructor(message: string) {
    super(400, "INVALID_IMAGE", message);
    this.name = "ImageInputError";
  }
}

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 2560;
export const MAX_CONTEXT_IMAGES = 4;
export const MAX_IMAGES_PER_MESSAGE = 2;

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

/**
 * Which image URLs the server may use. It downloads them itself, so accepting
 * any URL would let a user read other people's files and reach the server's
 * private network. Without a policy, image messages are refused.
 */
export interface ImagePolicy {
  /** Whether this user uploaded the image at `url`. Checked before the run. */
  isOwnImage: (url: URL, userId: string) => boolean;
  /**
   * Whether `url` points at the app's image storage. Checked again just before
   * the download, after `prepareMessages` may have replaced the URL.
   */
  isStorageUrl: (url: URL) => boolean;
}

/** The files of a user's message. Only images can be used so far. */
const filesOf = (message: Message): MediaPart[] =>
  message.role === "user" && Array.isArray(message.content)
    ? message.content.filter((part) => part.type !== "text")
    : [];

/** Why a part cannot be used, in words for the user. */
function problemWith(
  { type, source }: MediaPart,
  userId: string,
  policy?: ImagePolicy,
): string | undefined {
  // The bytes are checked too, so a missing type is no problem.
  const { mimeType = "image/jpeg" } = source;
  if (type !== "image" || !IMAGE_TYPES.includes(mimeType)) {
    return "Use a JPEG, PNG or WebP photo.";
  }
  if (source.type === "data") {
    return "Inline images are not accepted. Upload the photo first.";
  }
  const url = source.type === "url" ? parseUrl(source.value) : null;
  if (!url || !policy?.isOwnImage(url, userId)) {
    return "Upload the image to your own chat before sending it.";
  }
  return undefined;
}

/** Refuses a new message with images that the server may not use. */
export function assertNewImages(
  messages: Message[],
  userId: string,
  policy?: ImagePolicy,
): void {
  const newest = messages.findLast((message) => message.role === "user");
  const images = newest ? filesOf(newest) : [];
  if (images.length > MAX_IMAGES_PER_MESSAGE) {
    throw new ImageInputError(
      `Attach up to ${MAX_IMAGES_PER_MESSAGE} images per message.`,
    );
  }
  for (const image of images) {
    const problem = problemWith(image, userId, policy);
    if (problem) throw new ImageInputError(problem);
  }
}

const OMITTED = {
  type: "text" as const,
  text: "[Earlier image omitted. Ask the user to reattach it if its visual details are needed.]",
};

/**
 * Keeps the most recent images for follow-up questions. Older ones, and any
 * that may no longer be used, become a note, so they cannot block the chat.
 */
export function limitImages(
  messages: Message[],
  userId: string,
  policy?: ImagePolicy,
  max = MAX_CONTEXT_IMAGES,
): { messages: Message[]; imageCount: number } {
  let imageCount = 0;
  const keep = (part: MediaPart) => {
    if (imageCount >= max || problemWith(part, userId, policy)) return OMITTED;
    imageCount += 1;
    return part;
  };
  const limited = messages.toReversed().map((message) => {
    if (filesOf(message).length === 0) return message;
    const parts = message.content as Array<MediaPart | typeof OMITTED>;
    const content = parts
      .toReversed()
      .map((part) => (part.type === "text" ? part : keep(part)))
      .toReversed();
    return { ...message, content } as Message;
  });
  return { messages: limited.toReversed(), imageCount };
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Bounded download from the app's own storage, after the run was allowed. */
export async function loadImage(
  url: URL,
  policy?: Pick<ImagePolicy, "isStorageUrl">,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (url.protocol !== "https:" || !policy?.isStorageUrl(url))
    throw new ImageInputError(
      "Image access could not be refreshed. Please retry.",
    );
  const response = await fetch(url, {
    redirect: "error",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
  if (!response.ok || !response.body)
    throw new ImageInputError(
      "Could not read the image. Please upload it again.",
    );
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
    await response.body.cancel();
    throw new ImageInputError("Image must be under 4 MB.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_IMAGE_BYTES)
        throw new ImageInputError("Image must be under 4 MB.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = Buffer.concat(chunks);
  try {
    const dimensions = imageSize(bytes);
    if (
      !["jpg", "png", "webp"].includes(dimensions.type ?? "") ||
      !dimensions.width ||
      !dimensions.height ||
      Math.max(dimensions.width, dimensions.height) > MAX_IMAGE_DIMENSION
    )
      throw new Error("dimensions");
  } catch {
    throw new ImageInputError(
      "Use a JPEG, PNG or WebP photo up to 2560 pixels per side.",
    );
  }
  return bytes;
}
