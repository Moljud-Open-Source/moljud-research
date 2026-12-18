import type { Http } from "../deps/http.ts";
import type { Secrets } from "../deps/secrets.ts";

// The only file that talks to Chancela, the organization's user directory.
// The research keeps no accounts, passwords or sessions of its own: it asks
// Chancela who is behind a cookie or a personal API token, and reads one prop
// of that person, `role`.
//
// Two secrets configure it (see docs/chancela.md):
//   CHANCELA_URL      the address of the Chancela installation
//   CHANCELA_API_KEY  the credential (chk_…) of this app, created in Chancela's panel
// And an optional one:
//   PUBLIC_ORIGIN     the address people open the research at, when it differs from the one the Worker sees

export type Ctx = { secrets: Secrets; http: Http };

/**
 * Why Chancela could not answer:
 * - NOT_CONFIGURED: a secret is missing or not in the expected form;
 * - REFUSED: Chancela does not accept the credential (wrong, rotated or revoked),
 *   or this address is not among the app's sites there;
 * - UNAVAILABLE: it did not answer, or answered something unexpected.
 */
export type Trouble = "NOT_CONFIGURED" | "REFUSED" | "UNAVAILABLE";

export class ChancelaError extends Error {
  readonly trouble: Trouble;
  constructor(trouble: Trouble, detail = "") {
    super(`Chancela: ${trouble}${detail ? ` (${detail})` : ""}`);
    this.trouble = trouble;
  }
}

/** The roles of the `role` prop. Anything else, or nothing, counts as `visitante`. */
export const ROLES = ["administrador", "funcionario", "aprovador", "visitante"] as const;
export type Role = (typeof ROLES)[number];

/** The address of Chancela (no trailing slash), or null while it is not configured. Never throws. */
export function chancelaUrl(ctx: Ctx): string | null {
  try {
    const url = new URL(ctx.secrets.get("CHANCELA_URL").trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return url.protocol === "https:" || (url.protocol === "http:" && local) ? url.origin : null;
  } catch {
    return null;
  }
}

function credential(ctx: Ctx): string | null {
  try {
    const key = ctx.secrets.get("CHANCELA_API_KEY").trim();
    return /^chk_[A-Za-z0-9_-]{20,100}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * Optional setting: the address people open the research at. It is for a research
 * reached through a domain that only forwards to the Worker.
 *
 * The public address when it is set and valid; undefined when it is not set;
 * null when it is set to something else than a site. Never throws.
 */
export function publicOrigin(ctx: Ctx): string | null | undefined {
  let value: string;
  try {
    value = ctx.secrets.get("PUBLIC_ORIGIN").trim();
  } catch {
    return undefined;
  }
  if (value === "") return undefined;
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    const allowed = url.protocol === "https:" || (url.protocol === "http:" && local);
    return allowed && (value === url.origin || value === `${url.origin}/`) ? url.origin : null;
  } catch {
    return null;
  }
}

/** The research's own address for a request: the public one when it is set, otherwise the one the request arrived at. */
export function ownOrigin(ctx: Ctx, request: Request): string {
  return publicOrigin(ctx) ?? new URL(request.url).origin;
}

/** The names of the secrets that are missing or not in the expected form (never a value). */
export function configProblems(ctx: Ctx): string[] {
  return [
    ...(chancelaUrl(ctx) ? [] : ["CHANCELA_URL"]),
    ...(credential(ctx) ? [] : ["CHANCELA_API_KEY"]),
    ...(publicOrigin(ctx) === null ? ["PUBLIC_ORIGIN"] : []),
  ];
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function roleOf(props: unknown): Role {
  const role = typeof props === "object" && props !== null ? (props as Record<string, unknown>).role : null;
  return (ROLES as readonly unknown[]).includes(role) ? (role as Role) : "visitante";
}

async function ask(ctx: Ctx, route: string, body: unknown): Promise<Record<string, unknown>> {
  const base = chancelaUrl(ctx);
  const key = credential(ctx);
  if (!base || !key) throw new ChancelaError("NOT_CONFIGURED");
  let response: Response;
  try {
    response = await ctx.http.fetch(`${base}/api/v1/${route}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ChancelaError("UNAVAILABLE", "no answer");
  }
  // 401 and 403 are always about this app's credential or permissions, never about the person's token.
  if (response.status === 401) throw new ChancelaError("REFUSED", "credential");
  if (response.status === 403) throw new ChancelaError("REFUSED", "not allowed");
  // 422: this address is not among the app's sites in Chancela. A setup problem too.
  if (response.status === 422) throw new ChancelaError("REFUSED", "site not registered");
  const data: unknown = await response.json().catch(() => null);
  if (response.status !== 200 || typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new ChancelaError("UNAVAILABLE", `status ${response.status}`);
  }
  return data as Record<string, unknown>;
}

/**
 * What Chancela says about a browser: who is signed in, or where to send them.
 * - `email` is the person, or null when the token opens nothing;
 * - `next` is the address to send the browser to (Chancela's sign-in), or null;
 * - `setCookie` comes when a one-time code was traded for this app's own token.
 */
export type Session = { email: string | null; role: Role; next: string | null; setCookie: string | null };

/**
 * The whole sign-in, in one call (docs/signin.md in Chancela). `token` is this app's
 * own cookie or the one-time code that just arrived; `returnUrl` is where the person is.
 */
export async function resolveSession(ctx: Ctx, token: string | null, returnUrl: string): Promise<Session> {
  const answer = await ask(ctx, "sessions/resolve", { token, return_url: returnUrl });
  const email = answer.valid === true ? text(answer.email) : null;
  if (answer.valid === true && !email) throw new ChancelaError("UNAVAILABLE", "answer without e-mail");
  return { email: email?.toLowerCase() ?? null, role: roleOf(answer.props), next: text(answer.next), setCookie: text(answer.set_cookie) };
}

/** Who holds a personal API token (cht_…) made for this app, or null when it opens nothing. */
export async function resolveToken(ctx: Ctx, token: string): Promise<{ email: string; role: Role } | null> {
  const answer = await ask(ctx, "tokens/resolve", { token });
  const email = answer.valid === true ? text(answer.email) : null;
  return email ? { email: email.toLowerCase(), role: roleOf(answer.props) } : null;
}
