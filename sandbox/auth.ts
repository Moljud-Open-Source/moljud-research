import { ChancelaError, ownOrigin, resolveSession, resolveToken, type Access, type Ctx } from "./chancela.ts";
import { ApiError } from "./http.ts";

// Who is making a request, and what they may do.
//
//   no credential                    anonymous: reads public buckets
//   Authorization: Bearer cht_…      a personal API token of Chancela (blog, agents, scripts)
//   cookie chancela_app_session      the panel, in a browser

/** The cookie Chancela's sign-in gives this app. Its name and attributes come from Chancela. */
export const SESSION_COOKIE = "chancela_app_session";
const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;

/** `access` is what Chancela says: an administrator there, and this app's props `readAll` and `writeAll`. */
export type User = { email: string; access: Access; via: "token" | "cookie" };

/** `user` is null for an anonymous request. `trouble` is set when a cookie came but Chancela could not be asked. */
export type Identity = { user: User | null; trouble: boolean };

export function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

export const unavailable = () => new ApiError(503, "auth_unavailable", "Sign-in is not available right now: Chancela did not answer or is not configured.");

export async function identify(ctx: Ctx, request: Request): Promise<Identity> {
  const authorization = request.headers.get("Authorization");
  if (authorization !== null) {
    const token = /^Bearer\s+(\S+)$/i.exec(authorization.trim())?.[1];
    if (!token || !/^cht_[A-Za-z0-9_-]{10,200}$/.test(token)) throw new ApiError(401, "invalid_token", "Invalid token. Send a personal Chancela token in Authorization: Bearer cht_…");
    try {
      const holder = await resolveToken(ctx, token);
      if (!holder) throw new ApiError(401, "invalid_token", "Invalid, expired or revoked token.");
      return { user: { ...holder, via: "token" }, trouble: false };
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
    return { user: answer.email ? { email: answer.email, access: answer.access, via: "cookie" } : null, trouble: false };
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

// What each one gives here (the server decides; the panel only hides buttons):
// - an administrator or the root of Chancela, and `writeAll`: everything (buckets, the tag catalog, authors, vaults);
// - `readAll`: see every bucket and every tag, the private ones included;
// - nobody: public buckets only, and saving one's own searches when signed in.
// There is no other level: https://github.com/Moljud-Open-Source/Moljud-Auth-Specs
const isAdmin = (user: User | null) => user?.access.admin === true;
export const canCreate = (user: User | null) => isAdmin(user) || user?.access.writeAll === true;
export const canEdit = (user: User | null, _bucket: { owner_email: string }) => canCreate(user);
/** Whether private buckets, private tags and vaults exist for this person. */
export const seesAll = (user: User | null) => canCreate(user) || user?.access.readAll === true;
