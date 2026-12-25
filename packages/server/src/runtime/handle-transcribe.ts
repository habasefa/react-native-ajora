import { jsonResponse, RequestError } from "./errors";
import {
  TranscriptionErrorCode,
  TranscriptionErrors,
  type TranscriptionErrorResponse,
} from "./transcription-errors";
import type { TranscriptionService } from "./transcription-service";

const STATUS: Record<TranscriptionErrorCode, number> = {
  [TranscriptionErrorCode.SERVICE_NOT_CONFIGURED]: 503,
  [TranscriptionErrorCode.INVALID_AUDIO_FORMAT]: 400,
  [TranscriptionErrorCode.AUDIO_TOO_LONG]: 400,
  [TranscriptionErrorCode.AUDIO_TOO_SHORT]: 400,
  [TranscriptionErrorCode.RATE_LIMITED]: 429,
  // The server's key was refused, not the user's sign-in: a 401 would make
  // apps sign the user out.
  [TranscriptionErrorCode.AUTH_FAILED]: 500,
  [TranscriptionErrorCode.PROVIDER_ERROR]: 502,
  [TranscriptionErrorCode.NETWORK_ERROR]: 502,
  [TranscriptionErrorCode.INVALID_REQUEST]: 400,
};

const AUDIO_TYPES = [
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/wav",
  "audio/webm",
  "audio/ogg",
  "audio/flac",
  "audio/aac",
];
/** Recorders do not always know what they produced. */
const UNKNOWN_TYPES = ["", "application/octet-stream"];
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

/** Thrown by a `TranscriptionService` that knows what went wrong. */
export class TranscriptionError extends Error {
  constructor(readonly response: TranscriptionErrorResponse) {
    super(response.message);
    this.name = "TranscriptionError";
  }
}

const refuse = (response: TranscriptionErrorResponse) =>
  new TranscriptionError(response);

export async function transcribe(
  service: TranscriptionService | undefined,
  request: Request,
  readBody: () => Promise<unknown>,
): Promise<Response> {
  try {
    if (!service) throw refuse(TranscriptionErrors.serviceNotConfigured());
    const contentType = request.headers.get("content-type") ?? "";
    let file: File;
    if (contentType.includes("multipart/form-data")) {
      file = await fileFromForm(request);
    } else if (contentType.includes("application/json")) {
      file = fileFromJson(await readBody());
    } else {
      throw refuse(
        TranscriptionErrors.invalidRequest(
          "Send multipart/form-data, or application/json with base64 audio",
        ),
      );
    }
    const baseType = file.type.split(";")[0].trim();
    if (!AUDIO_TYPES.includes(baseType) && !UNKNOWN_TYPES.includes(baseType)) {
      throw refuse(
        TranscriptionErrors.invalidAudioFormat(file.type, AUDIO_TYPES),
      );
    }
    if (file.size > MAX_AUDIO_BYTES) {
      throw refuse(TranscriptionErrors.audioTooLong());
    }
    const text = await service.transcribeFile({
      audioFile: file,
      mimeType: file.type,
      size: file.size,
    });
    return jsonResponse({ text, size: file.size, type: file.type });
  } catch (error) {
    if (error instanceof RequestError) throw error;
    const response =
      error instanceof TranscriptionError
        ? error.response
        : fromProvider(error);
    return jsonResponse(response, STATUS[response.error]);
  }
}

/** Provider SDKs put the HTTP status on their errors; the text is not a code. */
function fromProvider(error: unknown): TranscriptionErrorResponse {
  console.error("[ajora] Transcription failed:", error);
  const { status, statusCode } = Object(error) as {
    status?: unknown;
    statusCode?: unknown;
  };
  switch (status ?? statusCode) {
    case 401:
    case 403:
      return TranscriptionErrors.authFailed();
    case 413:
      return TranscriptionErrors.audioTooLong();
    case 429:
      return TranscriptionErrors.rateLimited();
    default:
      return TranscriptionErrors.providerError(
        "The audio could not be transcribed.",
      );
  }
}

async function fileFromForm(request: Request): Promise<File> {
  // The form is read into memory at once, so check before.
  if (Number(request.headers.get("content-length")) > MAX_AUDIO_BYTES * 1.01) {
    throw refuse(TranscriptionErrors.audioTooLong());
  }
  let audio: unknown;
  try {
    audio = (await request.formData()).get("audio");
  } catch {
    throw refuse(TranscriptionErrors.invalidRequest("The form is not valid"));
  }
  if (audio instanceof File) return audio;
  throw refuse(
    TranscriptionErrors.invalidRequest("The form needs an 'audio' file"),
  );
}

function fileFromJson(body: unknown): File {
  const { audio, mimeType, filename } = Object(body) as Record<string, unknown>;
  if (typeof audio !== "string" || !audio) {
    throw refuse(
      TranscriptionErrors.invalidRequest("'audio' must be base64 audio"),
    );
  }
  if (typeof mimeType !== "string" || !mimeType) {
    throw refuse(TranscriptionErrors.invalidRequest("'mimeType' is required"));
  }
  const base64 = audio.replace(/^data:[^,]*,/, "");
  if (!/^[A-Za-z0-9+/\s]+={0,2}\s*$/.test(base64)) {
    throw refuse(TranscriptionErrors.invalidRequest("'audio' is not base64"));
  }
  const name =
    typeof filename === "string" && filename ? filename : "recording";
  return new File([Buffer.from(base64, "base64")], name, { type: mimeType });
}
