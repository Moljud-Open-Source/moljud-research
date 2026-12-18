import { ChancelaError, ownOrigin, resolveSession, resolveToken, type Ctx, type Role } from "./chancela.ts";
import { ApiError } from "./http.ts";

// Who is making a request, and what they may do.
//
//   no credential                    anonymous: reads public buckets
//   Authorization: Bearer cht_…      a personal API token of Chancela (blog, agents, scripts)
//   cookie chancela_app_session      the panel, in a browser

/** The cookie Chancela's sign-in gives this app. Its name and attributes come from Chancela. */
export const SESSION_COOKIE = "chancela_app_session";
const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;

export type User = { email: string; role: Role; via: "token" | "cookie" };

/** `user` is null for an anonymous request. `trouble` is set when a cookie came but Chancela could not be asked. */
export type Identity = { user: User | null; trouble: boolean };

export function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

const unavailable = () => new ApiError(503, "auth_unavailable", "O login não está disponível agora: o Chancela não respondeu ou não está configurado.");

export async function identify(ctx: Ctx, request: Request): Promise<Identity> {
  const authorization = request.headers.get("Authorization");
  if (authorization !== null) {
    const token = /^Bearer\s+(\S+)$/i.exec(authorization.trim())?.[1];
    if (!token || !/^cht_[A-Za-z0-9_-]{10,200}$/.test(token)) throw new ApiError(401, "invalid_token", "Token inválido. Envie um token pessoal do Chancela em Authorization: Bearer cht_…");
    try {
      const holder = await resolveToken(ctx, token);
      if (!holder) throw new ApiError(401, "invalid_token", "Token inválido, expirado ou revogado.");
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
    return { user: answer.email ? { email: answer.email, role: answer.role, via: "cookie" } : null, trouble: false };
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
  if (!identity.user) throw new ApiError(401, "unauthorized", "Entre no research ou envie um token para fazer isto.");
  if (identity.user.via === "cookie") {
    // A browser on another site cannot add this header without permission the research never gives.
    const origin = request.headers.get("Origin");
    if (request.headers.get("X-Vault-Request") !== "1" || (origin !== null && origin !== ownOrigin(ctx, request))) {
      throw new ApiError(403, "csrf", "Requisição recusada: ela não partiu do painel do research.");
    }
  }
  return identity.user;
}

export const isAdmin = (user: User | null) => user?.role === "administrador";
export const canCreate = (user: User | null) => user?.role === "administrador" || user?.role === "funcionario";
export const canEdit = (user: User | null, bucket: { owner_email: string }) =>
  isAdmin(user) || (user?.role === "funcionario" && user.email === bucket.owner_email);
