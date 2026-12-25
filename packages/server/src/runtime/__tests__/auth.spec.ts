import { generateKeyPairSync, randomBytes } from "node:crypto";
import { sign, type SignOptions } from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jwtAuth, requireUser, resolveAuthenticate } from "../auth";
import { AjoraRuntime } from "../runtime";

const secret = randomBytes(32).toString("hex");
const request = (authorization?: string) =>
  new Request("https://api.example.com", {
    headers: authorization ? { authorization } : {},
  });
const token = (payload: object, options: SignOptions = {}, key = secret) =>
  `Bearer ${sign(payload, key, { expiresIn: "1h", ...options })}`;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("starting without sign-in", () => {
  it("fails unless it is asked for", () => {
    expect(() => new AjoraRuntime({ agents: {} } as never)).toThrow(
      "Ajora needs `authenticate`",
    );
  });

  it.each(["production", "staging", ""])(
    'fails when NODE_ENV is "%s"',
    (env) => {
      vi.stubEnv("NODE_ENV", env);
      expect(() =>
        resolveAuthenticate({ allowAnonymousInDevelopment: true }),
      ).toThrow("NODE_ENV");
    },
  );

  it("works in development, with a warning", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const authenticate = resolveAuthenticate({
      allowAnonymousInDevelopment: true,
    });
    expect(await authenticate(request())).toEqual({ id: "anonymous" });
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("requireUser", () => {
  it.each([{}, { id: "" }, { id: 7 }])("rejects the user %o", async (user) => {
    await expect(requireUser(() => user as never, request())).rejects.toThrow(
      "string `id`",
    );
  });
});

describe("jwtAuth", () => {
  it.each(["", "  ", undefined])(
    "has no default for the secret %o",
    (value) => {
      expect(() => jwtAuth({ secret: value as string })).toThrow("no default");
    },
  );

  it("returns the subject of a valid token", async () => {
    const authenticate = jwtAuth({ secret });
    expect(await authenticate(request(token({ sub: "ada" })))).toEqual({
      id: "ada",
    });
  });

  it("refuses everything else", async () => {
    const authenticate = jwtAuth({ secret, issuer: "me" });
    const issuer = "me";
    const unsigned = `Bearer ${sign({ sub: "ada", iss: issuer }, "", { algorithm: "none" })}`;
    for (const header of [
      undefined,
      "Basic abc",
      "Bearer",
      "Bearer nonsense",
      unsigned,
      token({ sub: "ada" }),
      token({ sub: "ada" }, { issuer, expiresIn: -60 }),
      token({ sub: "ada" }, { issuer }, "other-secret"),
      token({ sub: "ada" }, { issuer, algorithm: "HS512" }),
      token({}, { issuer }),
    ]) {
      expect(await authenticate(request(header)), header).toBeNull();
    }
  });

  it("does not take a public key for an HMAC secret", async () => {
    const { publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const authenticate = jwtAuth({ secret: publicKey, algorithms: ["RS256"] });
    const [head, body] = [{ alg: "HS256", typ: "JWT" }, { sub: "ada" }].map(
      (part) => Buffer.from(JSON.stringify(part)).toString("base64url"),
    );
    const { createHmac } = await import("node:crypto");
    const mac = createHmac("sha256", publicKey)
      .update(`${head}.${body}`)
      .digest("base64url");
    expect(
      await authenticate(request(`Bearer ${head}.${body}.${mac}`)),
    ).toBeNull();
  });

  it("lets the app refuse a token, such as one for refreshing", async () => {
    const authenticate = jwtAuth({
      secret,
      getUserId: ({ type, uid }) =>
        type === "access" ? String(uid) : undefined,
    });
    expect(
      await authenticate(request(token({ type: "access", uid: 7 }))),
    ).toEqual({ id: "7" });
    expect(
      await authenticate(request(token({ type: "refresh", uid: 7 }))),
    ).toBeNull();
  });
});
