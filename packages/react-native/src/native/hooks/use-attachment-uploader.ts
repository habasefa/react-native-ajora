import { useCallback, useEffect, useRef, useState } from "react";
import type { FileAttachment } from "../lib/fileSystem";
import {
  DEFAULT_ATTACHMENT_LIMITS,
  type AttachmentLimits,
  type UploadAttachmentFn,
} from "../lib/uploader";

export interface AttachmentRejection {
  file: FileAttachment;
  code: "too_many" | "too_large" | "type";
  /** For developers. */
  reason: string;
  /** The limit that was exceeded: a number of files, or of bytes. */
  limit?: number;
}

export interface AttachmentAddResult {
  accepted: FileAttachment[];
  rejected: AttachmentRejection[];
}

/** Attachments that are kept outside of the composer, e.g. for each thread. */
export interface AttachmentDraft {
  /** Another key replaces what is in the composer with `attachments`. */
  key: string;
  attachments: FileAttachment[];
  onChange: (attachments: FileAttachment[]) => void;
}

export interface UseAttachmentUploaderOptions {
  uploadAttachment?: UploadAttachmentFn;
  limits?: AttachmentLimits;
  draft?: AttachmentDraft;
}

export interface UseAttachmentUploaderResult {
  attachments: FileAttachment[];
  add: (files: FileAttachment[]) => AttachmentAddResult;
  remove: (id: string) => void;
  retry: (id: string) => void;
  clear: () => void;
  /** Puts already uploaded attachments back, e.g. after a failed send. */
  restore: (files: FileAttachment[]) => void;
  /** No attachments, or every attachment is terminal "uploaded". */
  allSettled: boolean;
  /** Any attachment currently uploading. Send button should be disabled. */
  isUploading: boolean;
  /** Any attachment in error state. User must retry or remove. */
  hasErrors: boolean;
}

const PROGRESS_THROTTLE_MS = 100;

function mimeAllowed(mime: string, allowed: readonly string[]): boolean {
  for (const pattern of allowed) {
    if (pattern === mime) return true;
    if (pattern.endsWith("/*") && mime.startsWith(pattern.slice(0, -1))) {
      return true;
    }
  }
  return false;
}

/** An upload ends with the composer that started it. */
const fromDraft = (draft?: AttachmentDraft): FileAttachment[] =>
  (draft?.attachments ?? []).map((file) =>
    file.uploadState === "uploading"
      ? {
          ...file,
          uploadState: "error",
          uploadProgress: 0,
          uploadError: { message: "Upload interrupted", retryable: true },
        }
      : file,
  );

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: string };
  return e.name === "AbortError" || e.code === "ABORT_ERR";
}

/**
 * Owns the lifecycle of in-progress attachment uploads for a single composer.
 *
 * Responsibilities:
 * - Validate files against {@link AttachmentLimits} before they enter state
 *   (rejected files are returned to the caller, never added to the list).
 * - Start an upload per accepted file with its own AbortController.
 * - Throttle progress updates to avoid re-render storms.
 * - Abort in-flight uploads on remove/clear/unmount and for another draft.
 * - Expose gating flags (`isUploading`, `hasErrors`, `allSettled`) so the UI
 *   can block send until every attachment is terminal.
 */
export function useAttachmentUploader(
  options: UseAttachmentUploaderOptions,
): UseAttachmentUploaderResult {
  const { uploadAttachment, limits, draft } = options;

  const [attachments, setAttachments] = useState<FileAttachment[]>(() =>
    fromDraft(draft),
  );
  const [draftKey, setDraftKey] = useState(draft?.key);
  if (draft?.key !== draftKey) {
    setDraftKey(draft?.key);
    setAttachments(fromDraft(draft));
  }
  const onDraftChange = draft?.onChange;
  useEffect(() => {
    onDraftChange?.(attachments);
  }, [attachments, onDraftChange]);
  // Lets retry() read the current list outside of a state updater: React may
  // defer updaters, so values assigned inside one are not available after it.
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const controllers = useRef<Map<string, AbortController>>(new Map());
  const lastProgressAt = useRef<Map<string, number>>(new Map());

  // Track the latest uploadAttachment so retry() always calls the current one
  // even if the provider swapped it between mount and retry.
  const uploadFnRef = useRef<UploadAttachmentFn | undefined>(uploadAttachment);
  uploadFnRef.current = uploadAttachment;

  // Consumer overrides can be partial.
  const { maxAttachments, maxFileSizeBytes, allowedMimeTypes } = {
    ...DEFAULT_ATTACHMENT_LIMITS,
    ...limits,
  };

  const startUpload = useCallback((file: FileAttachment) => {
    const uploader = uploadFnRef.current;
    if (!uploader) {
      setAttachments((prev) =>
        prev.map((a) =>
          a.id === file.id
            ? {
                ...a,
                uploadState: "error",
                uploadError: {
                  message: "Upload handler not configured",
                  retryable: false,
                },
              }
            : a,
        ),
      );
      return;
    }

    const controller = new AbortController();
    controllers.current.set(file.id, controller);
    lastProgressAt.current.set(file.id, 0);

    const onProgress = (progress: number) => {
      if (controller.signal.aborted) return;
      const clamped = Math.max(0, Math.min(100, progress));
      const now = Date.now();
      const last = lastProgressAt.current.get(file.id) ?? 0;
      // Always let terminal progress (100) through so the UI lands on a clean
      // full bar even when the uploader fires rapid 99→100 updates.
      if (clamped < 100 && now - last < PROGRESS_THROTTLE_MS) return;
      lastProgressAt.current.set(file.id, now);
      setAttachments((prev) =>
        prev.map((a) =>
          a.id === file.id ? { ...a, uploadProgress: clamped } : a,
        ),
      );
    };

    uploader(file, { signal: controller.signal, onProgress })
      .then((result) => {
        if (controller.signal.aborted) return;
        setAttachments((prev) =>
          prev.map((a) =>
            a.id === file.id
              ? {
                  ...a,
                  uploadState: "uploaded",
                  uploadProgress: 100,
                  remoteUrl: result.url,
                  remoteKey: result.key,
                  mimeType: result.mimeType ?? a.mimeType,
                  displayName: result.displayName ?? a.displayName,
                  uploadError: undefined,
                }
              : a,
          ),
        );
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        const message =
          err instanceof Error && err.message ? err.message : "Upload failed";
        setAttachments((prev) =>
          prev.map((a) =>
            a.id === file.id
              ? {
                  ...a,
                  uploadState: "error",
                  uploadError: { message, retryable: true },
                }
              : a,
          ),
        );
      })
      .finally(() => {
        // Only clear if this controller is still the active one — a retry()
        // between now and the .finally() may have installed a newer controller.
        if (controllers.current.get(file.id) === controller) {
          controllers.current.delete(file.id);
        }
      });
  }, []);

  const add = useCallback(
    (files: FileAttachment[]): AttachmentAddResult => {
      const accepted: FileAttachment[] = [];
      const rejected: AttachmentAddResult["rejected"] = [];

      const remainingCapacity = Math.max(
        0,
        maxAttachments - attachments.length,
      );

      for (const file of files) {
        if (accepted.length >= remainingCapacity) {
          rejected.push({
            file,
            code: "too_many",
            reason: `Attachment limit reached (${maxAttachments}).`,
            limit: maxAttachments,
          });
          continue;
        }
        if (file.size !== undefined && file.size > maxFileSizeBytes) {
          rejected.push({
            file,
            code: "too_large",
            reason: `File exceeds max size of ${maxFileSizeBytes} bytes.`,
            limit: maxFileSizeBytes,
          });
          continue;
        }
        if (!mimeAllowed(file.mimeType, allowedMimeTypes)) {
          rejected.push({
            file,
            code: "type",
            reason: `File type "${file.mimeType}" is not allowed.`,
          });
          continue;
        }
        accepted.push({
          ...file,
          uploadState: "uploading",
          uploadProgress: 0,
          uploadError: undefined,
          remoteUrl: undefined,
          remoteKey: undefined,
        });
      }

      if (accepted.length > 0) {
        setAttachments((prev) => [...prev, ...accepted]);
        accepted.forEach(startUpload);
      }

      return { accepted, rejected };
    },
    [
      attachments.length,
      maxAttachments,
      maxFileSizeBytes,
      allowedMimeTypes,
      startUpload,
    ],
  );

  const remove = useCallback((id: string) => {
    const controller = controllers.current.get(id);
    if (controller) {
      controller.abort();
      controllers.current.delete(id);
    }
    lastProgressAt.current.delete(id);
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const retry = useCallback(
    (id: string) => {
      const failed = attachmentsRef.current.find((a) => a.id === id);
      if (failed?.uploadState !== "error" || controllers.current.has(id)) {
        return;
      }
      const target: FileAttachment = {
        ...failed,
        uploadState: "uploading",
        uploadProgress: 0,
        uploadError: undefined,
      };
      setAttachments((prev) => prev.map((a) => (a.id === id ? target : a)));
      startUpload(target);
    },
    [startUpload],
  );

  const clear = useCallback(() => {
    for (const controller of controllers.current.values()) {
      controller.abort();
    }
    controllers.current.clear();
    lastProgressAt.current.clear();
    setAttachments([]);
  }, []);

  const restore = useCallback((files: FileAttachment[]) => {
    setAttachments((prev) => {
      const present = new Set(prev.map((a) => a.id));
      return [...files.filter((f) => !present.has(f.id)), ...prev];
    });
  }, []);

  useEffect(() => {
    const active = controllers.current;
    return () => {
      for (const controller of active.values()) {
        controller.abort();
      }
      active.clear();
    };
  }, [draftKey]);

  const isUploading = attachments.some((a) => a.uploadState === "uploading");
  const hasErrors = attachments.some((a) => a.uploadState === "error");
  const allSettled =
    attachments.length === 0 ||
    attachments.every((a) => a.uploadState === "uploaded");

  return {
    attachments,
    add,
    remove,
    retry,
    clear,
    restore,
    allSettled,
    isUploading,
    hasErrors,
  };
}
