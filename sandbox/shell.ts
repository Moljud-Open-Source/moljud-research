import type { Server } from "../deps/server.ts";
import { cookie, SESSION_COOKIE } from "./auth.ts";
import { ChancelaError, configProblems, ownOrigin, resolveSession, type Ctx } from "./chancela.ts";
import { label } from "./label.ts";

// The pages of the panel and the sign-in.
//
// Every page is the same shell: the panel in public/app.js draws the screen
// from the address and talks to /api/v1 like any other client. The pages are
// routes, not files of public/, because any of them may be where a person
// lands coming back from Chancela, with a one-time code in the address.

/** Set before leaving for Chancela and expected back in the address, so a code only works in the browser that asked for it. */
const STATE_COOKIE = "research_login";
const STATE_PARAM = "research_login";
const CODE_PARAM = "chancela_code";
const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(label.name)}</title>
<meta name="theme-color" content="#0a0a0b">
<link rel="icon" href="${escapeHtml(label.favicon)}" type="image/svg+xml">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/label/theme.css">
<script type="module" src="/app.js"></script>
</head>
<body data-name="${escapeHtml(label.name)}" data-tagline="${escapeHtml(label.tagline)}" data-footer="${escapeHtml(label.footer)}" data-logo="${escapeHtml(label.logo)}">
<div id="app"><p class="loading">Loading…</p></div>
<noscript><p class="loading">${escapeHtml(label.name)} needs JavaScript to work.</p></noscript>
</body>
</html>
`;

export function registerPages(server: Server, ctx: Ctx): void {
  async function page(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const code = url.searchParams.get(CODE_PARAM);
    if (code === null && !url.searchParams.has(STATE_PARAM)) return new Response(SHELL, { headers: PAGE_HEADERS });

    // Back from Chancela. Where the person is, without what the sign-in added to the address.
    const origin = ownOrigin(ctx, request);
    const here = new URL(`${url.pathname}${url.search}`, origin);
    here.searchParams.delete(CODE_PARAM);
    here.searchParams.delete(STATE_PARAM);
    const cookies = [clearCookie(STATE_COOKIE, origin)];
    try {
      // A code is accepted only in the browser that asked for it: otherwise someone could hand
      // a victim a link that signs them in to the attacker's account.
      const state = cookie(request, STATE_COOKIE);
      if (code && TOKEN.test(code) && state && state.length >= 20 && safeEqual(state, url.searchParams.get(STATE_PARAM) ?? "")) {
        const traded = await resolveSession(ctx, code, here.href);
        if (traded.email && traded.setCookie?.startsWith(`${SESSION_COOKIE}=`)) cookies.push(traded.setCookie);
      }
    } catch (error) {
      if (!(error instanceof ChancelaError)) throw error;
      console.error(error.message);
    }
    return redirect(here.href, cookies);
  }

  for (const path of ["/", "/new", "/tags", "/b/:slug", "/b/:slug/edit"]) server.route("GET", path, page);

  // Sends the person to Chancela's sign-in, and back to where they were.
  server.route("GET", "/signin", async (request) => {
    const origin = ownOrigin(ctx, request);
    const problems = configProblems(ctx);
    if (problems.length > 0) return notice(origin, `Not configured yet: ${problems.join(", ")}.`);

    const wanted = new URL(request.url).searchParams.get("return") ?? "/";
    const back = new URL(wanted.startsWith("/") && !wanted.startsWith("//") && !wanted.includes("\\") ? wanted : "/", origin);
    back.searchParams.delete(CODE_PARAM);
    const state = randomToken();
    back.searchParams.set(STATE_PARAM, state);
    try {
      const { next } = await resolveSession(ctx, null, back.href);
      if (!next) return notice(origin, "Chancela has no site registered for this app.");
      const secure = origin.startsWith("https:") ? "; Secure" : "";
      return redirect(next, [`${STATE_COOKIE}=${state}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secure}`]);
    } catch (error) {
      if (!(error instanceof ChancelaError)) throw error;
      console.error(error.message);
      return notice(origin, error.trouble === "UNAVAILABLE"
        ? "Chancela did not answer. Try again in a moment."
        : "Chancela refused this app: the credential is wrong, or the address below is not among the app's sites.");
    }
  });

  // Signs out of the research only: the session at Chancela goes on.
  server.route("GET", "/signout", (request) => redirect(`${ownOrigin(ctx, request)}/`, [clearCookie(SESSION_COOKIE, ownOrigin(ctx, request))]));
}

/** The page shown instead of the sign-in when it cannot happen. It names what is missing, never a value. */
function notice(origin: string, problem: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign-in unavailable · ${escapeHtml(label.name)}</title>
<link rel="icon" href="${escapeHtml(label.favicon)}" type="image/svg+xml">
<link rel="stylesheet" href="/app.css">
<link rel="stylesheet" href="/label/theme.css">
</head>
<body>
<main class="notice">
<h1>Sign-in is not available</h1>
<p>${escapeHtml(problem)}</p>
<p>Public buckets can still be read. To enable sign-in, whoever publishes ${escapeHtml(label.name)} needs to finish setting up Chancela:</p>
<ol>
<li>register ${escapeHtml(label.name)} as an app in Chancela, with personal API tokens turned on (no power is needed: it sends its own schema, with the props <code>readAll</code> and <code>writeAll</code>);</li>
<li>under <em>Sites of this app</em>, add the address <code>${escapeHtml(origin)}</code>;</li>
<li>set the secrets <code>CHANCELA_URL</code> and <code>CHANCELA_API_KEY</code> on the Worker.</li>
</ol>
<p>The full steps are in <code>docs/chancela.md</code>, in the repository.</p>
<p><a href="/">Back to ${escapeHtml(label.name)}</a></p>
</main>
</body>
</html>
`;
  return new Response(html, { status: 503, headers: PAGE_HEADERS });
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const line of cookies) headers.append("Set-Cookie", line);
  return new Response(null, { status: 302, headers });
}

function clearCookie(name: string, origin: string): string {
  return `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${origin.startsWith("https:") ? "; Secure" : ""}`;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Compares without stopping at the first difference, so the time taken says nothing about the value. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}
