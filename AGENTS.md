# Moljud Research

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything. The rules below are this project's and come on top of them.

This file is the project's.

## What this is

**Moljud Research** (repository `Moljud-Open-Source/moljud-research`): a server that keeps buckets (folders with any files) classified by tags, with a search API under `/api/v1` and a panel. Sign-in is done by [Chancela](https://github.com/Moljud-Open-Source/Chancela). `README.md` is the guide for people and the API reference; `docs/chancela.md` is the setup of the sign-in.

Everything is in English: code, comments, the panel, the API messages and the docs. Keep it so. Permissions come from Chancela: whether the person administers it, and this app's two props `readAll` and `writeAll`, defined by `SCHEMA` in `sandbox/chancela.ts` and sent to Chancela by the app itself.

The Worker, the database and the R2 bucket are named `research` (`package.json` → `name`, which `wrangler.jsonc` follows). Do not rename them: a new name publishes a new, empty app.

## Map of `sandbox/`

| File | What it is |
|---|---|
| `main.ts` | Entry point: registers the API, the pages and the cron job |
| `api.ts` | Every route of `/api/v1` |
| `shell.ts` | The pages of the panel (one shell for all) and the sign-in (`/signin`, `/signout`) |
| `auth.ts` | Who is asking (token, cookie or nobody), permissions, CSRF |
| `chancela.ts` | The only file that talks to Chancela |
| `db.ts` | The one central database: migrations, the visibility rule, rows to JSON |
| `files.ts` | File paths, content types, headers of served files |
| `http.ts` | JSON answers, the error format, pagination |
| `label.ts` | Reads the brand from `public/label/label.json` |
| `public/` | The panel in the browser: `app.js`, `app.css` (no dependencies, no build) |
| `public/label/` | The brand: `label.json`, `theme.css`, `logo.svg`, `favicon.svg`, `fonts/` |
| `api.test.ts` | Tests, with a made-up Chancela |

## Rules of this project

- **Visibility is one SQL condition**, `visible()` in `db.ts`. Every listing, search and count of buckets must carry it. A private bucket of someone else answers 404, never 403.
- **Everything goes in the URL**: path or query, in POST and PATCH too. Only the PUT of a file reads a body.
- **The research does not know what a blog or a post is.** Do not add blog tables: a blog is content in buckets.
- **Uploaded files are untrusted.** Keep the `sandbox` policy and `nosniff` in `serveHeaders` (`files.ts`).
- **The brand lives only in `sandbox/public/label/`.** It is Moljud's and not under the MIT license (`LICENSE-BRAND.md`): never copy its name, colors, logo or fonts into code, docs or anything outside that folder. Brand changes are made there, never in code.
- **Secrets** are `CHANCELA_URL`, `CHANCELA_API_KEY` and the optional `PUBLIC_ORIGIN`. Never read, set or print their values.
- The schema changes only by appending a migration in `db.ts`.

## The Redoma engine

Updates are the scripts in `sync/` (the owner's commands, never an agent's): `node sync/moljud-research.ts` brings a new version of this project to a copy of it, and `node sync/redoma.ts` brings the newest Redoma engine. Each script lists everything its update writes.

This project changed the engine in one place, and **`node sync/redoma.ts` undoes it** (`node sync/moljud-research.ts` does not: it brings this repository's engine, change included):

| Where | What this project changed | After an update |
|---|---|---|
| `redoma/tools/config.ts` | `compatibility_flags: ["global_fetch_strictly_public"]` in `deployConfig`, so the Worker can call Chancela (another Worker on the same account). | Put the lines back, run `npm run test`, and check the flag is in `wrangler.jsonc`. |

Say so to the owner whenever an update comes up.
