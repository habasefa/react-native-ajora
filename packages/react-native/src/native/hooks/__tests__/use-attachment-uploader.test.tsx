/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAttachmentUploader } from "../use-attachment-uploader";

const file = (id: string) =>
  ({
    id,
    displayName: `${id}.png`,
    mimeType: "image/png",
    type: "image",
    uri: `file:///${id}.png`,
  }) as any;

afterEach(cleanup);

describe("useAttachmentUploader", () => {
  it("retries a failed upload even while another update is queued", async () => {
    const uploadAttachment = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async (f: any) => ({ url: `https://cdn/${f.id}` }));
    const { result } = renderHook(() => useAttachmentUploader({ uploadAttachment }));
    await act(async () => {
      result.current.add([file("a")]);
    });
    expect(result.current.hasErrors).toBe(true);

    await act(async () => {
      result.current.add([file("b")]);
      result.current.retry("a");
    });

    expect(uploadAttachment.mock.calls.map(([f]) => f.id)).toEqual(["a", "b", "a"]);
    expect(result.current.allSettled).toBe(true);
  });

  it("starts one upload when retry is pressed twice", async () => {
    const uploadAttachment = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useAttachmentUploader({ uploadAttachment }));
    await act(async () => {
      result.current.add([file("a")]);
    });

    await act(async () => {
      result.current.retry("a");
      result.current.retry("a");
    });

    expect(uploadAttachment).toHaveBeenCalledTimes(2);
  });
});
