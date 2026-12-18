import { ChancelaError, ownOrigin, resolveSession, resolveToken, type Ctx } from "./chancela.ts";
import { ApiError } from "./http.ts";
import { powersOf, type Powers } from "./permissions.ts";

// Who is making a request, and what they may do.
//
//   no credential                    anonymous: reads public buckets
//   Authorization: Bearer cht_…      a personal API token of Chancela (blog, agents, scripts)
//   cookie chancela_app_session      the panel, in a browser

/** The cookie Chancela's sign-in gives this app. Its name and attributes come from Chancela. */
export const SESSION_COOKIE = "chancela_app_session";
const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;

export type User = { email: string; via: "token" | "cookie" } & Powers;

/** `user` is null for an anonymous request. `trouble` is set when a cookie came but Chancela could not be asked. */
export type Identity = { user: User | null; trouble: boolean };

export function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

const unavailable = () => new ApiError(503, "auth_unavailable", "Sign-in is not available right now: Chancela did not answer or is not configured.");

export async function identify(ctx: Ctx, request: Request): Promise<Identity> {
  const authorization = request.headers.get("Authorization");
  if (authorization !== null) {
    const token = /^Bearer\s+(\S+)$/i.exec(authorization.trim())?.[1];
    if (!token || !/^cht_[A-Za-z0-9_-]{10,200}$/.test(token)) throw new ApiError(401, "invalid_token", "Invalid token. Send a personal Chancela token in Authorization: Bearer cht_…");
    try {
      const holder = await resolveToken(ctx, token);
      if (!holder) throw new ApiError(401, "invalid_token", "Invalid, expired or revoked token.");
      return { user: { email: holder.email, ...powersOf(ctx.secrets, holder), via: "token" }, trouble: false };
    } catch (error) {
      if (!(error instanceof ChancelaError)) throw error;
      console.error(error.message);
      throw unavailable();
    }
  }

  const session = cookie(request, SESSION_COOKIE);
  if (!session || !TOKEN.test(session)) return { user: null, trouble: false };
  try {
    const answer = await resolveSession(ctx, session, `${ownOrigin(ctx, request)}/`);
    return { user: answer.email ? { email: answer.email, ...powersOf(ctx.secrets, { email: answer.email, props: answer.props }), via: "cookie" } : null, trouble: false };
  } catch (error) {
    if (!(error instanceof ChancelaError)) throw error;
    console.error(error.message);
    // Public reading goes on without Chancela; only what needs a person fails.
    return { user: null, trouble: true };
  }
}

/** The person behind a request that changes something. Also where forged requests from other sites are refused. */
export function requireUser(ctx: Ctx, request: Request, identity: Identity): User {
  if (identity.trouble) throw unavailable();
  if (!identity.user) throw new ApiError(401, "unauthorized", "Sign in or send a token to do this.");
  if (identity.user.via === "cookie") {
    // A browser on another site cannot add this header without permission the research never gives.
    const origin = request.headers.get("Origin");
    if (request.headers.get("X-Vault-Request") !== "1" || (origin !== null && origin !== ownOrigin(ctx, request))) {
      throw new ApiError(403, "csrf", "Request refused: it did not come from the panel.");
    }
  }
  return identity.user;
}

/** Sees, creates and edits any bucket, and keeps the tag catalog (RESEARCH_MANAGERS). */
export const isManager = (user: User | null) => user?.manager === true;
/** Creates buckets and edits their own (RESEARCH_EDITORS). Managers are editors too. */
export const isEditor = (user: User | null) => user?.editor === true;
export const canEdit = (user: User | null, bucket: { owner_email: string }) =>
  isManager(user) || (isEditor(user) && user!.email === bucket.owner_email);
