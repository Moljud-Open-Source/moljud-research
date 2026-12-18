# research

This project is built with Redoma. Its rules for agents are in `.agents/redoma.md`: read and follow them before doing anything.

This file is yours: add your project's own instructions below. `npm run update` never touches it.

## What this is

The **Research**: a server that keeps buckets (folders with any files) classified by tags, with a search API under `/api/v1` and a panel. Sign-in is done by [Chancela](https://github.com/NEWMOLJUD/Chancela). `README.md` is the guide for people and the API reference; `docs/chancela.md` is the setup of the sign-in.

The panel, the API messages and the docs are in Brazilian Portuguese. Code and comments are in English. Keep both so.

## Map of `sandbox/`

| File | What it is |
|---|---|
| `main.ts` | Entry point: registers the API, the pages and the cron job |
| `api.ts` | Every route of `/api/v1` |
| `shell.ts` | The pages of the panel (one shell for all) and the sign-in (`/entrar`, `/sair`) |
| `auth.ts` | Who is asking (token, cookie or nobody), permissions, CSRF |
| `chancela.ts` | The only file that talks to Chancela |
| `db.ts` | The one central database: migrations, the visibility rule, rows to JSON |
| `files.ts` | File paths, content types, headers of served files |
| `http.ts` | JSON answers, the error format, pagination |
| `public/` | The panel in the browser: `app.js`, `app.css` (no dependencies, no build) |
| `api.test.ts` | Tests, with a made-up Chancela |

## Rules of this project

- **Visibility is one SQL condition**, `visible()` in `db.ts`. Every listing, search and count of buckets must carry it. A private bucket of someone else answers 404, never 403.
- **Everything goes in the URL**: path or query, in POST and PATCH too. Only the PUT of a file reads a body.
- **The research does not know what a blog or a post is.** Do not add blog tables: a blog is content in buckets.
- **Uploaded files are untrusted.** Keep the `sandbox` policy and `nosniff` in `serveHeaders` (`files.ts`).
- **Secrets** are `CHANCELA_URL`, `CHANCELA_API_KEY` and the optional `PUBLIC_ORIGIN`. Never read, set or print their values.
- The schema changes only by appending a migration in `db.ts`.

## The Redoma template

This project changed the template in one place, and **`npm run update` (the owner's command, never an agent's) undoes it**:

| Where | What this project changed | After an update |
|---|---|---|
| `engine/tools/config.ts` | `compatibility_flags: ["global_fetch_strictly_public"]` in `deployConfig`, so the Worker can call Chancela (another Worker on the same account). | Put the lines back, run `npm run test`, and check the flag is in `wrangler.jsonc`. |

Say so to the owner whenever an update comes up.
