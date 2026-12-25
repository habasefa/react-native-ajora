import { verify, type Algorithm, type JwtPayload } from "jsonwebtoken";
import { RequestError } from "./errors";

export interface AjoraUser {
  /** Stable and unique. Chats are stored and guarded by it. */
  id: string;
}

/** Returns the signed-in user, or null when there is none. */
export type Authenticate = (
  request: Request,
) => Promise<AjoraUser | null> | AjoraUser | null;

/**
 * Sign-in is required. The only way around it is to say so, and a production
 * server refuses to start that way.
 */
export type AuthOptions =
  | { authenticate: Authenticate; allowAnonymousInDevelopment?: false }
  | { authenticate?: undefined; allowAnonymousInDevelopment: true };

const ANONYMOUS: AjoraUser = { id: "anonymous" };

export function resolveAuthenticate(options: AuthOptions): Authenticate {
  if (typeof options.authenticate === "function") return options.authenticate;
  if (options.allowAnonymousInDevelopment !== true) {
    throw new Error(
      "Ajora needs `authenticate`. To try it without sign-in, set `allowAnonymousInDevelopment: true`.",
    );
  }
  // An unset NODE_ENV is how many servers run in production.
  if (!["development", "test"].includes(process.env.NODE_ENV ?? "")) {
    throw new Error(
      '`allowAnonymousInDevelopment` only works when NODE_ENV is "development" or "test". Pass `authenticate` instead.',
    );
  }
  console.warn("[ajora] Sign-in is off: everyone shares the same chats.");
  return () => ANONYMOUS;
}

export async function requireUser(
  authenticate: Authenticate,
  request: Request,
): Promise<AjoraUser> {
  const user = await authenticate(request);
  if (!user) {
    throw new RequestError(401, "UNAUTHORIZED", "Please sign in.");
  }
  if (typeof user.id !== "string" || !user.id) {
    throw new Error("`authenticate` must return a user with a string `id`.");
  }
  return { ...user };
}

export interface JwtAuthOptions {
  /** The secret or public key that verifies your access tokens. */
  secret: string;
  algorithms?: Algorithm[];
  issuer?: string;
  audience?: string;
  /**
   * Reads the user id from a verified token; the default is `sub`. Return
   * nothing to refuse the token, for example when it is a refresh token.
   */
  getUserId?: (payload: JwtPayload) => string | undefined;
}

/** An `authenticate` for `Authorization: Bearer <JWT>`. */
export function jwtAuth({
  secret,
  algorithms = ["HS256"],
  issuer,
  audience,
  getUserId = (payload) => payload.sub,
}: JwtAuthOptions): Authenticate {
  if (!secret?.trim()) {
    throw new Error("jwtAuth needs a `secret`. There is no default.");
  }
  return (request) => {
    const header = request.headers.get("authorization") ?? "";
    const token = /^bearer +(\S+)$/i.exec(header)?.[1];
    if (!token) return null;
    let payload: string | JwtPayload;
    try {
      payload = verify(token, secret, {
        algorithms,
        issuer,
        audience,
        // The signer's clock may differ by a few seconds.
        clockTolerance: 5,
      });
    } catch {
      return null;
    }
    if (typeof payload === "string") return null;
    const id = getUserId(payload);
    return id ? { id } : null;
  };
}
