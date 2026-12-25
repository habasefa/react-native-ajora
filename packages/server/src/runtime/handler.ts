import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/client";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { concat, defaultIfEmpty, EMPTY, mergeMap, of } from "rxjs";
import { fromClient } from "../conversation/context";
import { MAX_PAGE_SIZE, type Thread } from "./agent-runner";
import { requireUser, type AjoraUser } from "./auth";
import {
  clientFormat,
  readClientInput,
  type ClientFormat,
} from "./client-format";
import { invalid, jsonResponse, RequestError, toErrorResponse } from "./errors";
import { transcribe } from "./handle-transcribe";
import { VERSION, type AjoraRuntime } from "./runtime";
import { observableToSseResponse } from "./sse-response";

export interface HandlerOptions {
  /** Where the server is mounted, e.g. `/api/ajora`. */
  basePath?: string;
  /**
   * Other full paths under which older apps call a route, for example
   * `{ '/v1/chats': '/threads' }`. What follows the path is kept.
   */
  aliases?: Record<string, string>;
  /**
   * Fields that installed apps send beside a thread's `title` instead of in
   * its `metadata`, where they are stored. Any other field is ignored.
   */
  threadDetails?: string[];
  /** Largest JSON request, 4 MB by default. */
  maxBodyBytes?: number;
}

/** A web-standard server: works wherever `Request` and `Response` do. */
export type AjoraHandler = (request: Request) => Promise<Response>;

const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024;
// Ids become keys in memory and in the database.
const MAX_ID_LENGTH = 256;
const MAX_TITLE_LENGTH = 500;
/** What react-native-ajora itself sends beside `metadata`. */
const THREAD_DETAILS = ["subject", "modelId", "agentId"];

interface Call {
  runtime: AjoraRuntime;
  user: AjoraUser;
  headers: Record<string, string>;
  request: Request;
  params: Record<string, unknown>;
  body: () => Promise<unknown>;
  threadDetails: string[];
}

type Method = keyof typeof METHODS;

const METHODS = {
  info: ({ runtime }: Call) => {
    const agents = Object.entries(runtime.agents).map(([name, agent]) => [
      name,
      { name, description: agent.description },
    ]);
    return jsonResponse({
      version: VERSION,
      agents: Object.fromEntries(agents) as unknown,
      models: runtime.models,
      audioFileTranscriptionEnabled: Boolean(runtime.transcriptionService),
      extraData: runtime.extraData,
    });
  },

  "agent/run": async (call: Call) => {
    const { runtime, user, headers, request } = call;
    const agentId = readId(call.params.agentId, "agentId");
    if (!Object.hasOwn(runtime.agents, agentId)) {
      throw new RequestError(
        404,
        "AGENT_NOT_FOUND",
        `Agent '${agentId}' does not exist`,
      );
    }
    const { input, format } = await readRunInput(call);
    const agent = runtime.agents[agentId].clone();
    agent.threadId = input.threadId;
    agent.setMessages(input.messages);
    agent.setState(input.state as unknown);
    if (runtime.forwardHeadersToAgents && "headers" in agent) {
      Object.assign(agent, {
        headers: { ...(agent.headers as object), ...headers },
      });
    }
    const { threadId } = input;
    const events = await runtime.runner.run({
      agentId,
      threadId,
      user,
      agent,
      input,
      headers,
    });
    return observableToSseResponse(
      events.pipe(translate(format)),
      request.signal,
    );
  },

  "agent/connect": async (call: Call) => {
    const { runtime, user, headers, request } = call;
    const { input, format } = await readRunInput(call);
    const { threadId } = input;
    const events = await runtime.runner.connect({ threadId, user, headers });
    // AG-UI clients reject a stream without a run in it.
    const runId = `connect-${crypto.randomUUID()}`;
    const emptyRun = concat(
      of({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent),
      of({ type: EventType.RUN_FINISHED, threadId, runId } as BaseEvent),
    );
    return observableToSseResponse(
      events.pipe(
        defaultIfEmpty(null),
        mergeMap((event) => (event ? of(event) : emptyRun)),
        translate(format),
      ),
      request.signal,
    );
  },

  // The agent does not matter here: a thread has one run at a time.
  "agent/stop": async ({ runtime, user, headers, params }: Call) => {
    const threadId = readId(params.threadId, "threadId");
    const stopped = await runtime.runner.stop({ threadId, user, headers });
    return jsonResponse({ stopped });
  },

  "agent/history": async ({ runtime, user, headers, body }: Call) => {
    const { threadId, beforeMessageId, limit, protocolVersion } = asRecord(
      await body(),
    );
    const page = await runtime.runner.getHistory({
      threadId: readId(threadId, "threadId"),
      beforeMessageId:
        beforeMessageId === undefined
          ? undefined
          : readId(beforeMessageId, "beforeMessageId"),
      limit: readLimit(limit),
      user,
      headers,
    });
    const format = clientFormat(protocolVersion);
    return jsonResponse({ ...page, messages: format.messages(page.messages) });
  },

  "threads/list": async ({ runtime, user, headers, params }: Call) => {
    const { cursor, limit } = params;
    const { threads, nextCursor } = await runtime.runner.listThreads({
      user,
      headers,
      cursor: cursor ? readId(cursor, "cursor") : undefined,
      limit: readLimit(limit),
    });
    return jsonResponse({
      threads: threads.map((thread) => threadToWire(thread, user)),
      nextCursor,
      hasMore: nextCursor !== null,
    });
  },

  "threads/create": async (call: Call) => {
    const { runtime, user, headers, body } = call;
    const fields = asRecord((await body()) ?? {});
    const { id, title } = fields;
    const thread = await runtime.runner.createThread({
      user,
      headers,
      threadId: id === undefined ? crypto.randomUUID() : readId(id, "id"),
      title: readTitle(title),
      metadata: readMetadata(fields, call.threadDetails),
    });
    return jsonResponse(threadToWire(thread, user), 201);
  },

  "threads/get": async ({ runtime, user, headers, params }: Call) => {
    const threadId = readId(params.threadId, "threadId");
    const thread = await runtime.runner.getThread({ threadId, user, headers });
    return jsonResponse(threadToWire(thread, user));
  },

  "threads/update": async (call: Call) => {
    const { runtime, user, headers, params, body } = call;
    const fields = asRecord(await body());
    const thread = await runtime.runner.updateThread({
      threadId: readId(params.threadId, "threadId"),
      user,
      headers,
      title: readTitle(fields.title),
      metadata: readMetadata(fields, call.threadDetails),
    });
    return jsonResponse(threadToWire(thread, user));
  },

  "threads/delete": async ({ runtime, user, headers, params }: Call) => {
    const id = readId(params.threadId, "threadId");
    await runtime.runner.deleteThread({ threadId: id, user, headers });
    return jsonResponse({ status: "deleted", id });
  },

  transcribe: ({ runtime, request, body }: Call) =>
    transcribe(runtime.transcriptionService, request, body),
};

/** REST routes; the same methods are also reachable by POST to the base path. */
const ROUTES: Array<[verb: string, pattern: RegExp, method: Method]> = [
  ["GET", /^\/info$/, "info"],
  ["POST", /^\/transcribe$/, "transcribe"],
  ["POST", /^\/agent\/(?<agentId>[^/]+)\/run$/, "agent/run"],
  ["POST", /^\/agent\/(?<agentId>[^/]+)\/connect$/, "agent/connect"],
  ["POST", /^\/agent\/(?<agentId>[^/]+)\/history$/, "agent/history"],
  [
    "POST",
    /^\/agent\/(?<agentId>[^/]+)\/stop\/(?<threadId>[^/]+)$/,
    "agent/stop",
  ],
  ["GET", /^\/threads$/, "threads/list"],
  ["POST", /^\/threads$/, "threads/create"],
  ["GET", /^\/threads\/(?<threadId>[^/]+)$/, "threads/get"],
  ["PATCH", /^\/threads\/(?<threadId>[^/]+)$/, "threads/update"],
  ["DELETE", /^\/threads\/(?<threadId>[^/]+)$/, "threads/delete"],
];

export function createAjoraHandler(
  runtime: AjoraRuntime,
  {
    basePath = "/",
    aliases = {},
    threadDetails = [],
    maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  }: HandlerOptions = {},
): AjoraHandler {
  const base = cleanPath(basePath);
  const mounts: Array<[from: string, to: string]> = [
    ...Object.entries(aliases).map(([from, to]): [string, string] => [
      cleanPath(from),
      cleanPath(to),
    ]),
    [base, ""],
  ];

  return async (request) => {
    try {
      const { pathname, searchParams } = new URL(request.url);
      const mount = mounts.find(
        ([from]) => pathname === from || pathname.startsWith(`${from}/`),
      );
      if (!mount) throw notFound();
      const [from, to] = mount;
      const path = `${to}${pathname.slice(from.length)}`.replace(/\/$/, "");

      const query = Object.fromEntries(searchParams);
      const route = path ? matchRoute(request.method, path, query) : undefined;
      if (!path && request.method !== "POST") throw methodNotAllowed();

      // Before anything of the request is read.
      const user = await requireUser(runtime.authenticate, request);
      const readBody = () => readJson(request, maxBodyBytes);
      const call = route
        ? { ...route, body: readBody }
        : await readSingleRouteCall(request, readBody);
      return await METHODS[call.method]({
        runtime,
        user,
        request,
        headers: forwardableHeaders(request),
        params: call.params,
        body: call.body,
        threadDetails: [...THREAD_DETAILS, ...threadDetails],
      });
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}

const notFound = () => new RequestError(404, "NOT_FOUND", "Not found");
const methodNotAllowed = () =>
  new RequestError(405, "METHOD_NOT_ALLOWED", "Method not allowed");

const cleanPath = (path: string) =>
  `/${path}`.replace(/\/+/g, "/").replace(/\/$/, "");

function matchRoute(verb: string, path: string, query: Record<string, string>) {
  let pathExists = false;
  for (const [routeVerb, pattern, method] of ROUTES) {
    const match = pattern.exec(path);
    if (!match) continue;
    pathExists = true;
    if (routeVerb !== verb) continue;
    const params: Record<string, unknown> = { ...query };
    for (const [name, value] of Object.entries(match.groups ?? {})) {
      params[name] = decode(value);
    }
    return { method, params };
  }
  throw pathExists ? methodNotAllowed() : notFound();
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw invalid("The URL is not valid");
  }
}

async function readSingleRouteCall(
  request: Request,
  readBody: () => Promise<unknown>,
) {
  if (!request.headers.get("content-type")?.includes("application/json")) {
    throw new RequestError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Send application/json",
    );
  }
  const { method, params, body } = asRecord(await readBody());
  if (typeof method !== "string" || !Object.hasOwn(METHODS, method)) {
    throw invalid(`Unsupported method '${String(method)}'`);
  }
  return {
    method: method as Method,
    params: params === undefined ? {} : asRecord(params),
    body: () => Promise.resolve(body),
  };
}

/** Reads no more than allowed, whatever Content-Length says. */
async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > maxBytes) {
        throw new RequestError(
          413,
          "REQUEST_TOO_LARGE",
          "The request is too large.",
        );
      }
      chunks.push(chunk);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw invalid("The body must be valid JSON");
  }
}

const translate = ({ event: toClient }: ClientFormat) =>
  mergeMap((event: BaseEvent) => {
    const translated = toClient(event);
    return translated ? of(translated) : EMPTY;
  });

async function readRunInput({
  body,
}: Call): Promise<{ input: RunAgentInput; format: ClientFormat }> {
  const sent = await body();
  const parsed = RunAgentInputSchema.safeParse(readClientInput(sent));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw invalid(`${issue.path.join(".") || "body"}: ${issue.message}`);
  }
  const input = parsed.data as RunAgentInput;
  readId(input.threadId, "threadId");
  readId(input.runId, "runId");
  // Instructions belong to the server, not to whoever holds the app.
  return {
    input: { ...input, messages: fromClient(input.messages) },
    format: clientFormat(
      (sent as { protocolVersion?: unknown }).protocolVersion,
    ),
  };
}

function readId(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw invalid(`'${name}' is required and must be a string`);
  }
  if (value.length > MAX_ID_LENGTH) {
    throw invalid(`'${name}' may have up to ${MAX_ID_LENGTH} characters`);
  }
  return value;
}

/** From a JSON body or, as text, from a query. */
function readLimit(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const limit = typeof value === "string" && value ? Number(value) : value;
  if (!Number.isInteger(limit) || (limit as number) < 1) {
    throw invalid(`'limit' must be an integer from 1 to ${MAX_PAGE_SIZE}`);
  }
  return limit as number;
}

/** An empty title means none. */
function readTitle(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalid(`'title' must be a string`);
  const title = value.trim();
  if (title.length > MAX_TITLE_LENGTH) {
    throw invalid(`'title' may have up to ${MAX_TITLE_LENGTH} characters`);
  }
  return title || undefined;
}

function readMetadata(
  fields: Record<string, unknown>,
  details: string[],
): Record<string, unknown> {
  const beside = details
    .filter((name) => fields[name] !== undefined)
    .map((name) => [name, fields[name]]);
  return {
    ...(Object.fromEntries(beside) as Record<string, unknown>),
    ...(fields.metadata === undefined ? {} : asRecord(fields.metadata)),
  };
}

/** The names are those that installed versions of react-native-ajora read. */
const threadToWire = (thread: Thread, user: AjoraUser) => ({
  id: thread.id,
  title: thread.title,
  resource_id: user.id,
  created_at: thread.createdAt,
  updated_at: thread.updatedAt,
  metadata: thread.metadata,
});

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid("Expected a JSON object");
  }
  return value as Record<string, unknown>;
}

function forwardableHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    if (name === "authorization" || name.startsWith("x-")) {
      headers[name] = value;
    }
  });
  return headers;
}
