# Moljud Research

A web server that keeps **buckets** (folders with any files) classified by **topics** (tags from a catalog kept by the team). It is the backend of Moljud's research area and institutional blog: the blog reads the API, and Moljud Research has its own panel for searching and editing.

Moljud Research does not know what a "post" is. A blog is just content kept in buckets; the blog builds its pages by finding buckets through the API.

- **Sign-in:** through [Chancela](https://github.com/Moljud-Open-Source/Chancela). The setup is in **[docs/chancela.md](docs/chancela.md)**.
- **Base:** [Redoma](https://github.com/Moljud-Open-Source/Redoma), TypeScript with no runtime dependencies, published on Cloudflare Workers. The manual of the commands is in [redoma/README.md](redoma/README.md).
- **Brand:** the name, colors, logo and fonts are in [`sandbox/public/label/`](sandbox/public/label/), and are not under the MIT license: see [License](#license).

## Run it

Needs [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
```

```bash
npm run dev
```

```bash
npm run test
```

Without Chancela's secrets Moljud Research runs and serves public reading; to sign in and create buckets, follow [docs/chancela.md](docs/chancela.md).

## Who may do what

| Who | May |
|---|---|
| Not signed in, or signed in with neither prop | Read and search public buckets. Anyone signed in may also save their searches |
| `readAll` | The above, and see every bucket and every tag, the private ones and the vaults included |
| `writeAll` | Everything: the above, create buckets, edit any of them, name any author, link a bucket to a vault, and add, remove and make public or private the tags of the catalog |
| An administrator or the root of Chancela | Everything, whatever the props say |

There is no other level: nothing is only for administrators. The rule is the [Moljud Auth Standard](https://github.com/Moljud-Open-Source/Moljud-Auth-Specs).

**What is public**, for anyone, without signing in: reading the buckets marked `public` (data, image and files), the public tags, `GET /me` (which says nobody is signed in), the pages of the panel and its static files. Everything else needs a permission, and nothing public can be written.

`readAll` and `writeAll` are this app's two props in Chancela: Moljud Research defines them there by itself (it sends its schema the first time it asks Chancela about someone), and a Chancela administrator ticks them per user, under this app. Being an administrator or the root of Chancela is what makes someone an administrator here. "Who sees all" below means `readAll`, `writeAll` and administrators.

Every listing and search is filtered on the server. A private bucket of someone else answers `404`, as if it did not exist.

**Public and private tags.** A public tag shows up for anyone. A private tag exists only for the team: for anyone else it is not in the catalog, does not show on buckets (not even public ones), and a search for it finds nothing. Every tag is born public, unless it is created private.

## Panel

| Address | Screen |
|---|---|
| `/` | Home, in the style of a search engine. With `?q=`, `?tag=` and the other filters, it becomes the bucket search: it is the only screen that lists buckets. Filters by text, topics (every tag of the catalog the person may see), who may see, author ("My buckets") and dates |
| `/b/:slug` | The bucket: data, tags and files. For whoever may edit, upload by drag and drop |
| `/new`, `/b/:slug/edit` | Create, edit and remove a bucket, and choose the optional image that identifies it (the panel shrinks it before sending) |
| `/tags` | Tag catalog (`writeAll`): create, remove and make public or private |
| `/signin`, `/signout` | Sign in through Chancela and sign out |

**Saved searches.** Whoever is signed in can give a name to a search (the current text and filters) with **Save this search**. Saved searches are in the **Saved searches** menu, in the top bar, and on the home page; each person sees only their own. A saved search keeps the filters, not the results: opening it searches again. Saving with a name already used replaces the old search.

## API

Base: `/api/v1`. **Everything goes in the URL**, as part of the path or as a query parameter, including in `POST` and `PATCH`. The credential is the exception: it goes in a header, never in the URL. The body is only used in the `PUT` of a file, with the file's bytes.

### Credential

```bash
curl "https://YOUR-RESEARCH/api/v1/buckets?tag=blog" -H "Authorization: Bearer $RESEARCH_TOKEN"
```

The token is a personal Chancela token (`cht_…`), created in each person's profile, and is worth what its owner may do. Without a credential, the API answers only what is public. The panel, in the browser, uses the session cookie; that is why every write made with a cookie requires the header `X-Vault-Request: 1` (protection against CSRF). With a token this header is not needed.

The API does not answer CORS: the blog calls it from its own server. Images of public buckets work directly in an `<img src="…">` on any site.

### Routes

| Route | Does |
|---|---|
| `GET /buckets` | Bucket search. Filters: `q` (title, description and file name, ignoring case and accents), `tag` (repeatable; `tag_mode=all` or `any`), `owner` (e-mail, or `me`), `author` (e-mail, or `me`), `vault` (team only), `visibility`, `created_from`, `created_to`, `updated_from`, `updated_to` |
| `GET /buckets/:id` | One bucket. `:id` is the `id` or the `slug` |
| `POST /buckets` | Creates. Fields: `title` (required, up to 200), `description` (up to 2000), `visibility` (`public` or `private`; default `private`), `tag` (repeatable), `author` (e-mail, or `me`; default: whoever creates), `created_at` (default: now), `slug` (default: made from the title) and `vault`. With `slug`, the bucket is born with that slug or not at all: if it exists, it answers `409 slug_taken` |
| `PATCH /buckets/:id` | Edits the fields sent. Sending `tag` replaces all the tags; an empty `tag=` removes them all. An empty `author=` gives the authorship back to the owner; an empty `vault=` takes the bucket out of the vault. The `slug` does not change |
| `DELETE /buckets/:id` | Removes the bucket and its files, for good |
| `GET /buckets/:id/image` | Serves the bucket's image (the small picture that identifies it in listings). 404 if it has none |
| `PUT /buckets/:id/image` | Sets or replaces the image (body = bytes). PNG, JPEG, WebP, GIF or AVIF, up to 2 MB. It does not count as a file of the bucket |
| `DELETE /buckets/:id/image` | Removes the image |
| `GET /buckets/:id/files` | Files of the bucket. Filters: `q` (name), `prefix` (subfolder), `content_type` (`image/` matches every image) |
| `GET /buckets/:id/files/*path` | Serves the file in its own format. `?download=1` forces a download |
| `GET /buckets/:id/sha/*path` | The file's data, with the `sha256` of its content, without the content. For batch uploads: compare with the local SHA and send only what changed |
| `PUT /buckets/:id/files/*path` | Uploads the file (body = bytes, type in `Content-Type`). Up to 50 MB. Replaces it if it exists |
| `DELETE /buckets/:id/files/*path` | Removes the file |
| `GET /tags` | The catalog of tags the caller may see, each with `name`, `visibility` and `buckets` (the count of buckets visible to the caller); filters `q` and `visibility` |
| `POST /tags/:name` | Adds the tag (needs `writeAll`). `visibility`: `public` (default) or `private`. If the tag exists, nothing changes |
| `PATCH /tags/:name` | Changes the tag's `visibility` (needs `writeAll`) |
| `DELETE /tags/:name` | Removes the tag (needs `writeAll`) and takes it off every bucket |
| `GET /searches` | The caller's saved searches (requires a credential). Each has `id`, `name`, `query` (the filters, ready for `GET /buckets?…`) and `url` (the search in the panel) |
| `POST /searches` | Saves a search: `name` (required, up to 60) and the filters of `GET /buckets`, plus `sort` and `order`. With a name the person already used, it replaces that search (`200`); otherwise it creates one (`201`). Up to 50 per person |
| `DELETE /searches/:id` | Removes a saved search |
| `GET /me` | Who owns the credential and what they may do |

Dates in filters: `2026-12-31` or full ISO (`2026-12-31T15:00:00Z`).

### Pagination

The same in every listing.

- Parameters: `page` (from 1), `page_size` (default 20, at most 100), `sort` and `order` (`asc` or `desc`).
- `sort` accepts, for buckets: `created_at`, `updated_at`, `title`, `size`. For files: `path`, `name`, `size`, `created_at`. For tags: `name`, `count`, `created_at`.
- Answer: `{ "items": [...], "page", "page_size", "total", "total_pages" }`.
- `GET /buckets?include=files&files_page_size=N` returns, in each bucket, its first N files in `files` (the total is in `files_total`), to list posts without one call per bucket.

### Formats

```json
{
  "id": "k3x9ab7xq2mn", "slug": "annual-report", "title": "Annual Report", "description": "…",
  "visibility": "public", "owner_email": "ana@example.com", "author_email": "bia@example.com", "vault": null, "tags": ["finance"],
  "created_at": "2026-12-07T12:00:00.000Z", "updated_at": "2026-12-07T12:30:00.000Z",
  "files_total": 3, "files_size": 48213, "url": "https://YOUR-RESEARCH/b/annual-report",
  "image_url": "https://YOUR-RESEARCH/api/v1/buckets/k3x9ab7xq2mn/image?v=1796646600000",
  "image_sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "can_edit": false
}
```

- **`owner_email` and `author_email`.** The owner is who created the bucket and who may edit it. The author is only the name of who wrote the content: it is the owner, unless someone else is named with `author`.
- **`created_at`** is the creation date: the upload's, or the one given in `created_at` (`2026-12-31` or full ISO).
- **`image_sha256`** is the SHA-256 of the bucket's image, or `null` if it has no image.
- **`vault`** is explained in [Vaults](#vaults). Only the team sees it: for anyone else it is `null`.

```json
{ "path": "images/cover.png", "name": "cover.png", "size": 20480, "content_type": "image/png",
  "created_at": "2026-12-07T12:30:00.000Z", "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "url": "https://YOUR-RESEARCH/api/v1/buckets/k3x9ab7xq2mn/files/images/cover.png" }
```

`sha256` is the SHA-256 of the content, in hexadecimal: the same that `sha256sum file` prints. It comes in every file listing and in the answer to the `PUT`, so a batch upload checks a whole bucket with one call. Files uploaded before the field existed show `sha256: null` until someone asks for `GET /buckets/:id/sha/*path`, which computes and stores it.

```json
{ "name": "finance", "visibility": "public", "buckets": 4, "created_at": "2026-12-07T12:00:00.000Z" }
```

Errors: `{ "error": "code", "message": "…" }`. The codes: `invalid_param`, `invalid_path`, `invalid_image`, `unknown_tag`, `slug_taken`, `too_many_searches`, `unauthorized`, `invalid_token`, `forbidden`, `csrf`, `not_found`, `file_too_large`, `auth_unavailable`.

### Vaults

A **vault** is a git repository that keeps buckets in folders and sends them to Moljud Research on every push, sending only the files that changed. For Moljud Research, a vault is just a name the repository gives itself (`area/repository`), kept in the `vault` field of each bucket it sends. What a vault uses from the API:

- `POST /buckets?slug=…&vault=…`: the folder's name becomes the slug, and that is how the vault finds the bucket again.
- `GET /buckets?vault=…&include=files&files_page_size=100`: every bucket of the vault with the `sha256` of each file, in a few calls.
- The files' `sha256` and the bucket's `image_sha256`: what is the same as in the repository is not sent again.

Whoever creates a bucket may mark it with a `vault`. Marking a bucket that already exists says that repository may replace its files; an empty `vault=` unmarks it. A bucket made in the panel has `vault: null` and no vault touches it.

### Files served in their format

Each file is delivered with the `Content-Type` of the upload (the extension is the fallback): HTML opens as a site, PDF opens in the browser's viewer, images, audio and video are shown, and the rest is downloaded. Relative paths work: an HTML file can reference CSS, JS and images of the same bucket.

Since HTML uploaded by a user runs script, HTML, SVG and XML are served with `Content-Security-Policy: sandbox allow-scripts`, so they cannot act with the session of whoever opens them.

## Updating

New versions of Moljud Research are published in [its repository](https://github.com/Moljud-Open-Source/moljud-research). On a computer, in your repository's folder, with everything committed:

```bash
node sync/moljud-research.ts
```

It downloads the newest Moljud Research, lists every file that will change, asks you to confirm, applies it and checks that the app still passes. Then commit and push; if you publish through Git, the push publishes the new version. To have the update commit for you when the checks pass:

```bash
node sync/moljud-research.ts --commit
```

`sync/moljud-research.ts` is a short file in your copy, and it is the complete list of what the update writes. Open it to see what an update touches, and edit it to change that:

- **Kept:** your brand in `sandbox/public/label/` (when a new version adds a file there, it is only added if you do not have it), everything in `sync/`, the project's name and settings in `package.json`, `wrangler.jsonc`, and your settings in Cloudflare.
- **Replaced:** what the script lists under `replace`: the app, the engine (`redoma/`, `deps/`), the docs and the root files such as this README. A change you made there is overwritten. To protect a file or folder, add it to `never` in the script.
- **Where from:** Moljud Research's main branch. To follow another repository, branch, tag or commit, edit the address in `sync/sources.ts`.
- **Undo, before committing:** `git checkout HEAD -- . && git clean -fdq && npm install`.

Each Moljud Research version brings the version of [Redoma](https://github.com/Moljud-Open-Source/Redoma), the engine it runs on, that it was tested with. To move only the engine to the newest Redoma there is a separate script, `node sync/redoma.ts`; it is mainly for whoever maintains Moljud Research.

### Updating on GitHub, with a web request

Your copy has a workflow, `.github/workflows/sync.yml`, that runs the same update on GitHub and commits it when the app passes, so no one has to be at a terminal. In a fork, open the **Actions** tab once and enable workflows. Then start it in **Actions** → **Sync** → **Run workflow**, or from anywhere with a request:

```bash
curl -X POST https://api.github.com/repos/OWNER/REPOSITORY/dispatches \
  -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github+json" \
  -d '{"event_type":"sync"}'
```

`TOKEN` is a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with **Contents: Read and write** on your repository only. To get a pull request to review instead of a commit, send `{"event_type":"sync","client_payload":{"pull_request":true}}`. An update whose checks fail pushes nothing. The request runs `sync/moljud-research.ts`; `"script":"redoma"` in `client_payload` runs `sync/redoma.ts` instead. The options are in [redoma/README.md](redoma/README.md#updating-on-github).

A copy made before this workflow gets it by running `node sync/moljud-research.ts` once on a computer, after adding `".github/workflows/sync.yml"` to `addOnly` in that script (the update shows you the line).

## Where the data lives

- **One central database** (`research`, SQLite): the data of the buckets, the tags, the index of every file of every bucket and each person's saved searches. Every search is a query to this database.
- **File storage** (R2 on Cloudflare, `.data/` on a computer): the content, in `buckets/<id>/<path>`, and each bucket's image, in `images/<id>`.

## Known limitations

- **HTML in a private bucket** opens, but does not load relative CSS, JS and images: the isolation that protects the session of whoever opens it also stops the cookie from being sent. In a public bucket it works.
- **Video and audio** are delivered whole, with no support for jumping to a point of the file before it loads.
- **Removing a bucket** deletes its files for good; there is no trash and no versions. The content leaves storage within a few minutes (40 files a minute).
- **Public files** may stay up to 60 seconds in the browser's cache after they change or the bucket becomes private.
- **With Chancela down**, only public reading works: the rest answers `503`.
- There is no sharing of a private bucket with specific people, and no search inside the content of files.
- The app uses R2 (it must be turned on in the Cloudflare account) and one of the account's five Cron Triggers.

## The brand

Everything that makes the panel look like Moljud is in [`sandbox/public/label/`](sandbox/public/label/), and nowhere in the code:

- `label.json`: the name, the tagline on the home page and the footer;
- `theme.css`: the accent color and the fonts (the layout is in `sandbox/public/app.css`, with neutral colors);
- `logo.svg` and `favicon.svg`;
- `fonts/`: the fonts `theme.css` uses, with their licenses.

To publish your own copy under your own brand, replace those files.

## License

The code is open source, under the [MIT license](LICENSE).

The brand in `sandbox/public/label/` (name, tagline, footer, colors, logo and icon) belongs to Moljud and is not under the MIT license: see [LICENSE-BRAND.md](LICENSE-BRAND.md). To redistribute Moljud Research as your own product, proprietary or white-label, replace everything in that folder with your own brand. The fonts in `sandbox/public/label/fonts/` are under the SIL Open Font License, whose text is next to them.
