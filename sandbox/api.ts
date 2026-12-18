import type { Database, SqlParam } from "../deps/databases.ts";
import type { Files } from "../deps/files.ts";
import type { Server } from "../deps/server.ts";
import { canCreate, canEdit, identify, isAdmin, requireUser, seesAll, type Identity, type User } from "./auth.ts";
import { chancelaUrl, configProblems, ownOrigin, type Ctx } from "./chancela.ts";
import { bucketColumns, bucketJson, fileColumns, fileJson, searchJson, tagJson, tagVisible, visible, type BucketRow, type FileRow, type SearchRow, type TagRow } from "./db.ts";
import { cleanPath, contentType, imageKey, imageType, MAX_FILE_BYTES, MAX_IMAGE_BYTES, serveHeaders, sha256, storageKey } from "./files.ts";
import { ApiError, contains, fail, fold, instant, invalid, json, notFound, paged, paging, type Paging } from "./http.ts";

// The API, under /api/v1. Everything goes in the address: as part of the path
// or as a query parameter, in POST and PATCH too. The credential is the one
// exception (the Authorization header), and a body is only read by the PUT of
// a file, as the bytes of that file.

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 2000;
const MAX_TAGS = 50;
const MAX_SEARCH_NAME = 60;
const MAX_SEARCH_QUERY = 2000;
const MAX_SEARCHES = 50;
const MAX_SLUG = 60;
/** How many values one query may carry: file storage's database refuses more than 100. */
const MAX_MARKS = 90;
/** The parameters of GET /buckets that make a search: what a saved search keeps. */
const SEARCH_PARAMS = ["q", "tag", "tag_mode", "owner", "author", "vault", "visibility", "created_from", "created_to", "updated_from", "updated_to", "sort", "order"];

type Method = Parameters<Server["route"]>[0];

/** What a route receives: the request, already identified. */
type Call = {
  request: Request;
  /** The query parameters. */
  q: URLSearchParams;
  params: Record<string, string>;
  /** Who asks, or null for an anonymous request. */
  user: User | null;
  /** The research's own address, for the links in the answers. */
  origin: string;
  /** The person, for a route that changes something. Refuses anonymous and forged requests. */
  person: () => User;
};

export function registerApi(server: Server, db: Database, files: Files, ctx: Ctx): void {
  function route(method: Method, path: string, handler: (call: Call) => Promise<Response>): void {
    server.route(method, `/api/v1${path}`, async (request, params) => {
      try {
        const identity: Identity = await identify(ctx, request);
        return await handler({
          request,
          q: new URL(request.url).searchParams,
          params,
          user: identity.user,
          origin: ownOrigin(ctx, request),
          person: () => requireUser(ctx, request, identity),
        });
      } catch (error) {
        if (error instanceof ApiError) return fail(error);
        throw error;
      }
    });
  }

  /** The bucket with this id or slug, if the person may see it. A private bucket of someone else does not exist. */
  async function findBucket(user: User | null, key: string): Promise<BucketRow> {
    const seen = visible(user);
    const [row] = await db.query<BucketRow>(
      `SELECT ${bucketColumns(user)} FROM buckets b WHERE (b.id = ? OR b.slug = ?) AND ${seen.sql} ORDER BY (b.id = ?) DESC LIMIT 1`,
      key, key, ...seen.params, key,
    );
    if (!row) throw notFound("Bucket not found.");
    return row;
  }

  /** The same, for a route that changes the bucket. */
  async function ownBucket(call: Call): Promise<{ user: User; bucket: BucketRow }> {
    const user = call.person();
    const bucket = await findBucket(user, call.params.id ?? "");
    if (!canEdit(user, bucket)) throw new ApiError(403, "forbidden", "You may not change this bucket.");
    return { user, bucket };
  }

  /** The `tag` parameters, checked against the catalog. Null when none was sent. */
  async function tagsOf(q: URLSearchParams): Promise<string[] | null> {
    if (!q.has("tag")) return null;
    const names = [...new Set(q.getAll("tag").filter((raw) => raw.trim() !== "").map((raw) => {
      const name = tagName(raw);
      if (!name) throw invalid("tag", `"${raw}" is not a valid tag name.`);
      return name;
    }))];
    if (names.length > MAX_TAGS) throw invalid("tag", `at most ${MAX_TAGS} tags per bucket.`);
    if (names.length === 0) return [];
    const known = await db.query<{ name: string }>(`SELECT name FROM tags WHERE name IN (${marks(names)})`, ...names);
    const missing = names.filter((name) => !known.some((tag) => tag.name === name));
    if (missing.length > 0) throw new ApiError(422, "unknown_tag", `Tag not in the catalog: ${missing.join(", ")}. Only administrators create tags.`);
    return names;
  }

  async function freeSlug(title: string): Promise<string> {
    const base = slugify(title);
    const taken = (await db.query<{ slug: string }>("SELECT slug FROM buckets WHERE slug = ? OR slug LIKE ? ESCAPE '\\'", base, `${base}-%`)).map((row) => row.slug);
    if (!taken.includes(base)) return base;
    for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
  }

  /** The `author` parameter: an e-mail, or `me`. Only an administrator names someone else. Empty means the owner. */
  function authorOf(user: User, raw: string): string | null {
    const author = raw.trim().toLowerCase();
    if (author === "" || author === "me") return author === "" ? null : user.email;
    if (author.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(author)) throw invalid("author", "use an e-mail address, or me.");
    if (author !== user.email && !isAdmin(user)) throw new ApiError(403, "forbidden", "Only administrators name an author other than themselves.");
    return author;
  }

  // ---------------------------------------------------------------- who am I

  route("GET", "/me", async ({ user }) => {
    const base = chancelaUrl(ctx);
    return json({
      authenticated: user !== null,
      email: user?.email ?? null,
      admin: user?.access.admin ?? false,
      can: { create: canCreate(user), manage_tags: isAdmin(user), see_all: seesAll(user) },
      login_configured: configProblems(ctx).length === 0,
      profile_url: user && base ? `${base}/me` : null,
    });
  });

  // ----------------------------------------------------------------- buckets

  route("GET", "/buckets", async ({ q, user, origin }) => {
    const { condition, args, p } = bucketSearch(q, user);
    const [rows, [count]] = (await db.batch([
      [`SELECT ${bucketColumns(user)} FROM buckets b WHERE ${condition} ORDER BY ${p.orderBy} LIMIT ? OFFSET ?`, ...args, p.limit, p.offset],
      [`SELECT COUNT(*) AS total FROM buckets b WHERE ${condition}`, ...args],
    ])) as unknown as [BucketRow[], [{ total: number }]];

    const items: (ReturnType<typeof bucketJson> & { files?: ReturnType<typeof fileJson>[] })[] = rows.map((row) => bucketJson(row, origin, canEdit(user, row)));

    // The first files of each bucket, in one query, so a blog lists posts without a call per bucket.
    if ((q.get("include") ?? "").split(",").includes("files") && rows.length > 0) {
      const raw = q.get("files_page_size");
      if (raw && (!/^\d{1,4}$/.test(raw) || Number(raw) < 1)) throw invalid("files_page_size", "must be a whole number from 1 up.");
      const perBucket = Math.min(Number(raw || 10), 100);
      const ids = rows.map((row) => row.id);
      const byBucket = new Map<string, ReturnType<typeof fileJson>[]>(ids.map((id) => [id, []]));
      // A few buckets per query: one query takes a limited number of values.
      for (let start = 0; start < ids.length; start += MAX_MARKS) {
        const some = ids.slice(start, start + MAX_MARKS);
        const found = await db.query<FileRow>(
          `SELECT ${fileColumns} FROM (
             SELECT f.*, ROW_NUMBER() OVER (PARTITION BY f.bucket_id ORDER BY f.path) AS position FROM files f WHERE f.bucket_id IN (${marks(some)})
           ) WHERE position <= ? ORDER BY bucket_id, path`,
          ...some, perBucket,
        );
        for (const file of found) byBucket.get(file.bucket_id)?.push(fileJson(file, origin));
      }
      for (const item of items) item.files = byBucket.get(item.id) ?? [];
    }

    return json(paged(items, count.total, p));
  });

  route("POST", "/buckets", async (call) => {
    const user = call.person();
    if (!canCreate(user)) throw new ApiError(403, "forbidden", "Creating buckets needs writeAll in Chancela, or being an administrator there.");
    const title = titleOf(call.q.get("title") ?? "");
    const description = descriptionOf(call.q.get("description") ?? "");
    const visibility = visibilityOf(call.q.get("visibility") ?? "private");
    const tags = (await tagsOf(call.q)) ?? [];
    const author = authorOf(user, call.q.get("author") ?? "");
    const vault = call.q.has("vault") ? vaultOf(call.q.get("vault") ?? "") : null;
    const asked = call.q.has("slug") ? slugOf(call.q.get("slug") ?? "") : null;

    const id = randomId();
    const now = Date.now();
    const created = instant(call.q, "created_at") ?? now;
    const insert = (slug: string) => db.batch([
      ["INSERT INTO buckets (id, slug, title, description, visibility, owner_email, author_email, vault, search, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, slug, title, description, visibility, user.email, author === user.email ? null : author, vault, fold(`${title} ${description}`), created, now],
      ...tags.map((tag): [string, ...SqlParam[]] => ["INSERT INTO bucket_tags (bucket_id, tag) VALUES (?, ?)", id, tag]),
    ]);
    if (asked !== null) {
      // A slug that was asked for is that one or none: it is how a sender finds its bucket again. Never a suffix.
      const taken = () => new ApiError(409, "slug_taken", `A bucket with the slug "${asked}" already exists. Choose another.`);
      // The id of another bucket is refused too: an address with it would open that other bucket.
      if ((await db.query("SELECT 1 FROM buckets WHERE slug = ? OR id = ? LIMIT 1", asked, asked)).length > 0) throw taken();
      await insert(asked).catch(() => {
        throw taken();
      });
    } else {
      const slug = await freeSlug(title);
      // Two buckets created at the same moment may want the same slug: the second one gets a suffix of its own.
      await insert(slug).catch(() => insert(`${slug}-${id.slice(0, 5)}`));
    }
    return json(bucketJson(await findBucket(user, id), call.origin, true), 201);
  });

  route("GET", "/buckets/:id", async ({ params, user, origin }) => {
    const bucket = await findBucket(user, params.id ?? "");
    return json(bucketJson(bucket, origin, canEdit(user, bucket)));
  });

  route("PATCH", "/buckets/:id", async (call) => {
    const { user, bucket } = await ownBucket(call);
    const q = call.q;
    const title = q.has("title") ? titleOf(q.get("title") ?? "") : bucket.title;
    const description = q.has("description") ? descriptionOf(q.get("description") ?? "") : bucket.description;
    const visibility = q.has("visibility") ? visibilityOf(q.get("visibility") ?? "") : bucket.visibility;
    const tags = await tagsOf(q);
    // The author as it is kept: null while it is the owner.
    const kept = bucket.author_email === bucket.owner_email ? null : bucket.author_email;
    const named = q.has("author") ? authorOf(user, q.get("author") ?? "") : kept;
    const author = named === bucket.owner_email ? null : named;
    const created = (q.has("created_at") ? instant(q, "created_at") : null) ?? bucket.created_at;
    const vault = q.has("vault") ? vaultOf(q.get("vault") ?? "") : bucket.vault;
    // Marking a bucket that exists says a vault may replace its files: an administrator's call. Its owner may only unmark it.
    if (vault !== null && vault !== bucket.vault && !isAdmin(user)) {
      throw new ApiError(403, "forbidden", "Only administrators link an existing bucket to a vault.");
    }
    await db.batch([
      ["UPDATE buckets SET title = ?, description = ?, visibility = ?, author_email = ?, vault = ?, search = ?, created_at = ?, updated_at = ? WHERE id = ?",
        title, description, visibility, author, vault, fold(`${title} ${description}`), created, Date.now(), bucket.id],
      ...(tags === null ? [] : [
        ["DELETE FROM bucket_tags WHERE bucket_id = ?", bucket.id] as [string, ...SqlParam[]],
        ...tags.map((tag): [string, ...SqlParam[]] => ["INSERT INTO bucket_tags (bucket_id, tag) VALUES (?, ?)", bucket.id, tag]),
      ]),
    ]);
    return json(bucketJson(await findBucket(user, bucket.id), call.origin, true));
  });

  route("DELETE", "/buckets/:id", async (call) => {
    const { bucket } = await ownBucket(call);
    // The rows go now; the content of the files is deleted by the job below, a few at a time.
    await db.batch([
      ["INSERT OR IGNORE INTO pending_deletes (key) SELECT 'buckets/' || bucket_id || '/' || path FROM files WHERE bucket_id = ?", bucket.id],
      ...(bucket.image_type ? [["INSERT OR IGNORE INTO pending_deletes (key) VALUES (?)", imageKey(bucket.id)] as [string, ...SqlParam[]]] : []),
      ["DELETE FROM files WHERE bucket_id = ?", bucket.id],
      ["DELETE FROM bucket_tags WHERE bucket_id = ?", bucket.id],
      ["DELETE FROM buckets WHERE id = ?", bucket.id],
    ]);
    return json({ deleted: true, id: bucket.id });
  });

  // ------------------------------------------------------------------- image

  // The optional small picture that identifies a bucket in the listings. It is
  // not one of the files of the bucket: it is not listed, searched or counted.

  route("GET", "/buckets/:id/image", async ({ request, params, user }) => {
    const bucket = await findBucket(user, params.id ?? "");
    const stored = bucket.image_type ? await files.get(imageKey(bucket.id)) : null;
    if (!bucket.image_type || !stored) throw notFound("This bucket has no image.");
    const etag = stored.headers.get("ETag");
    const headers = serveHeaders({ path: "imagem", content_type: bucket.image_type }, { download: false, publicBucket: bucket.visibility === "public", etag });
    if (etag && request.headers.get("If-None-Match") === etag) {
      await stored.body?.cancel();
      return new Response(null, { status: 304, headers });
    }
    return new Response(stored.body, { headers });
  });

  route("PUT", "/buckets/:id/image", async (call) => {
    const { user, bucket } = await ownBucket(call);
    const tooLarge = () => new ApiError(413, "file_too_large", `The image is over the limit of ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
    if (Number(call.request.headers.get("Content-Length") ?? 0) > MAX_IMAGE_BYTES) throw tooLarge();
    const body = await call.request.arrayBuffer();
    if (body.byteLength > MAX_IMAGE_BYTES) throw tooLarge();
    // The type comes from the bytes, never from what the upload says it is.
    const type = imageType(body);
    if (!type) throw new ApiError(415, "invalid_image", "The image of a bucket must be PNG, JPEG, WebP, GIF or AVIF.");
    const key = imageKey(bucket.id);
    const sha = await sha256(body);
    await files.put(key, body, type);
    await db.batch([
      ["UPDATE buckets SET image_type = ?, image_sha256 = ?, updated_at = ? WHERE id = ?", type, sha, Date.now(), bucket.id],
      ["DELETE FROM pending_deletes WHERE key = ?", key],
    ]);
    return json(bucketJson(await findBucket(user, bucket.id), call.origin, true));
  });

  route("DELETE", "/buckets/:id/image", async (call) => {
    const { user, bucket } = await ownBucket(call);
    if (!bucket.image_type) throw notFound("This bucket has no image.");
    await db.query("UPDATE buckets SET image_type = NULL, image_sha256 = NULL, updated_at = ? WHERE id = ?", Date.now(), bucket.id);
    await files.delete(imageKey(bucket.id));
    return json(bucketJson(await findBucket(user, bucket.id), call.origin, true));
  });

  // ------------------------------------------------------------------- files

  route("GET", "/buckets/:id/files", async ({ params, q, user, origin }) => {
    const bucket = await findBucket(user, params.id ?? "");
    const where = ["bucket_id = ?"];
    const args: SqlParam[] = [bucket.id];

    const text = q.get("q")?.trim();
    if (text) {
      where.push("search LIKE ? ESCAPE '\\'");
      args.push(contains(text));
    }
    const prefix = (q.get("prefix") ?? "").replace(/^\/+|\/+$/g, "");
    if (prefix) {
      where.push("path LIKE ? ESCAPE '\\'");
      args.push(`${escapeLike(prefix)}/%`);
    }
    const type = q.get("content_type")?.trim().toLowerCase();
    if (type) {
      where.push("content_type LIKE ? ESCAPE '\\'");
      args.push(`${escapeLike(type)}%`);
    }

    const p = paging(q, { path: "path", name: "name COLLATE NOCASE", title: "name COLLATE NOCASE", size: "size", created_at: "created_at", updated_at: "created_at" }, { sort: "path", order: "asc" }, "path");
    const condition = where.join(" AND ");
    const [rows, [count]] = (await db.batch([
      [`SELECT ${fileColumns} FROM files WHERE ${condition} ORDER BY ${p.orderBy} LIMIT ? OFFSET ?`, ...args, p.limit, p.offset],
      [`SELECT COUNT(*) AS total FROM files WHERE ${condition}`, ...args],
    ])) as unknown as [FileRow[], [{ total: number }]];
    return json(paged(rows.map((row) => fileJson(row, origin)), count.total, p));
  });

  route("GET", "/buckets/:id/files/*", async ({ request, params, q, user }) => {
    const bucket = await findBucket(user, params.id ?? "");
    const path = params["*"] ?? "";
    const [file] = await db.query<FileRow>(`SELECT ${fileColumns} FROM files WHERE bucket_id = ? AND path = ?`, bucket.id, path);
    const stored = file ? await files.get(storageKey(bucket.id, path)) : null;
    if (!file || !stored) throw notFound("File not found.");

    const etag = stored.headers.get("ETag");
    const download = ["1", "true"].includes(q.get("download") ?? "");
    const headers = serveHeaders(file, { download, publicBucket: bucket.visibility === "public", etag });
    if (etag && request.headers.get("If-None-Match") === etag) {
      await stored.body?.cancel();
      return new Response(null, { status: 304, headers });
    }
    return new Response(stored.body, { headers });
  });

  // The file without its content: what a sender of many files asks, to send only the ones that changed.
  route("GET", "/buckets/:id/sha/*", async ({ params, user, origin }) => {
    const bucket = await findBucket(user, params.id ?? "");
    const path = params["*"] ?? "";
    const [file] = await db.query<FileRow>(`SELECT ${fileColumns} FROM files WHERE bucket_id = ? AND path = ?`, bucket.id, path);
    if (!file) throw notFound("File not found.");
    if (file.sha256 === null) {
      // A file older than the column: its content is read once, and the answer is kept.
      const stored = await files.get(storageKey(bucket.id, path));
      if (!stored) throw notFound("File not found.");
      file.sha256 = await sha256(await stored.arrayBuffer());
      // The time of the upload is part of the condition, so a file replaced meanwhile does not get the SHA of the old content.
      await db.query("UPDATE files SET sha256 = ? WHERE bucket_id = ? AND path = ? AND created_at = ?", file.sha256, bucket.id, path, file.created_at);
    }
    return json(fileJson(file, origin));
  });

  route("PUT", "/buckets/:id/files/*", async (call) => {
    const { bucket } = await ownBucket(call);
    const path = cleanPath(call.params["*"] ?? "");
    if (!path) throw new ApiError(400, "invalid_path", "Invalid file path: use plain names separated by /, without \"..\", up to 512 characters.");
    const tooLarge = () => new ApiError(413, "file_too_large", `The file is over the limit of ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
    if (Number(call.request.headers.get("Content-Length") ?? 0) > MAX_FILE_BYTES) throw tooLarge();
    const body = await call.request.arrayBuffer();
    if (body.byteLength > MAX_FILE_BYTES) throw tooLarge();

    const type = contentType(call.request.headers.get("Content-Type"), path);
    const key = storageKey(bucket.id, path);
    const sha = await sha256(body);
    await files.put(key, body, type);
    const now = Date.now();
    const [before, [saved]] = (await db.batch([
      ["SELECT 1 AS found FROM files WHERE bucket_id = ? AND path = ?", bucket.id, path],
      [`INSERT OR REPLACE INTO files (bucket_id, path, name, search, size, content_type, created_at, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${fileColumns}`,
        bucket.id, path, path.slice(path.lastIndexOf("/") + 1), fold(path), body.byteLength, type, now, sha],
      ["UPDATE buckets SET updated_at = ? WHERE id = ?", now, bucket.id],
      ["DELETE FROM pending_deletes WHERE key = ?", key],
    ])) as unknown as [unknown[], [FileRow]];
    return json(fileJson(saved, call.origin), before.length > 0 ? 200 : 201);
  });

  route("DELETE", "/buckets/:id/files/*", async (call) => {
    const { bucket } = await ownBucket(call);
    const path = call.params["*"] ?? "";
    const [removed] = await db.batch([
      ["DELETE FROM files WHERE bucket_id = ? AND path = ? RETURNING path", bucket.id, path],
      ["UPDATE buckets SET updated_at = ? WHERE id = ?", Date.now(), bucket.id],
    ]);
    if (!removed || removed.length === 0) throw notFound("File not found.");
    await files.delete(storageKey(bucket.id, path));
    return json({ deleted: true, path });
  });

  // -------------------------------------------------------------------- tags

  // A tag is public or private. A private one exists only for the team (who may
  // create buckets): anyone else does not get it in the catalog or on a bucket,
  // and a search by it finds nothing, as if the tag did not exist.

  route("GET", "/tags", async ({ q, user }) => {
    const seen = visible(user);
    const where = [tagVisible(user)];
    const args: SqlParam[] = [];
    const text = q.get("q")?.trim().replace(/^#+/, "").toLowerCase();
    if (text) {
      where.push("t.name LIKE ? ESCAPE '\\'");
      args.push(`%${escapeLike(text)}%`);
    }
    const visibility = q.get("visibility");
    if (visibility) {
      where.push("t.visibility = ?");
      args.push(visibilityOf(visibility));
    }
    const p = paging(q, { name: "t.name", title: "t.name", created_at: "t.created_at", updated_at: "t.created_at", count: "buckets", size: "buckets" }, { sort: "name", order: "asc" }, "t.name");
    const condition = where.join(" AND ");
    const [rows, [count]] = (await db.batch([
      [`SELECT t.name, t.visibility, t.created_at,
          (SELECT COUNT(*) FROM bucket_tags bt JOIN buckets b ON b.id = bt.bucket_id WHERE bt.tag = t.name AND ${seen.sql}) AS buckets
        FROM tags t WHERE ${condition} ORDER BY ${p.orderBy} LIMIT ? OFFSET ?`, ...seen.params, ...args, p.limit, p.offset],
      [`SELECT COUNT(*) AS total FROM tags t WHERE ${condition}`, ...args],
    ])) as unknown as [TagRow[], [{ total: number }]];
    return json(paged(rows.map(tagJson), count.total, p));
  });

  function catalogKeeper(call: Call): { user: User; name: string } {
    const user = call.person();
    if (!isAdmin(user)) throw new ApiError(403, "forbidden", "Only administrators change the tag catalog.");
    const name = tagName(call.params.name ?? "");
    if (!name) throw invalid("name", "use letters, numbers, - _ . or +, up to 40 characters, no spaces.");
    return { user, name };
  }

  /** The tag as the catalog shows it to an administrator, who sees every bucket. */
  async function findTag(name: string): Promise<TagRow | undefined> {
    const [row] = await db.query<TagRow>("SELECT t.name, t.visibility, t.created_at, (SELECT COUNT(*) FROM bucket_tags bt WHERE bt.tag = t.name) AS buckets FROM tags t WHERE t.name = ?", name);
    return row;
  }

  route("POST", "/tags/:name", async (call) => {
    const { user, name } = catalogKeeper(call);
    const visibility = visibilityOf(call.q.get("visibility") || "public");
    // Creating a tag that exists changes nothing: PATCH is what changes who sees it.
    const created = await db.query("INSERT OR IGNORE INTO tags (name, created_by, created_at, visibility) VALUES (?, ?, ?, ?) RETURNING name", name, user.email, Date.now(), visibility);
    return json({ ...tagJson((await findTag(name))!), created: created.length > 0 }, created.length > 0 ? 201 : 200);
  });

  route("PATCH", "/tags/:name", async (call) => {
    const { name } = catalogKeeper(call);
    if (call.q.has("visibility")) await db.query("UPDATE tags SET visibility = ? WHERE name = ?", visibilityOf(call.q.get("visibility") ?? ""), name);
    const tag = await findTag(name);
    if (!tag) throw notFound("Tag not found.");
    return json(tagJson(tag));
  });

  route("DELETE", "/tags/:name", async (call) => {
    const { name } = catalogKeeper(call);
    const [, removed] = await db.batch([
      ["DELETE FROM bucket_tags WHERE tag = ?", name],
      ["DELETE FROM tags WHERE name = ? RETURNING name", name],
    ]);
    if (!removed || removed.length === 0) throw notFound("Tag not found.");
    return json({ deleted: true, name });
  });

  // ---------------------------------------------------------- saved searches

  // A search a person gave a name to, to run again: the filters of GET /buckets,
  // kept as they were asked. It keeps no result: running it is a new search, with
  // the visibility rule of whoever runs it. Each person sees only their own.

  route("GET", "/searches", async (call) => {
    const user = call.person();
    const p = paging(call.q, { name: "name", title: "name", created_at: "created_at", updated_at: "updated_at" }, { sort: "name", order: "asc" }, "id");
    const [rows, [count]] = (await db.batch([
      [`SELECT id, name, query, created_at, updated_at FROM saved_searches WHERE owner_email = ? ORDER BY ${p.orderBy} LIMIT ? OFFSET ?`, user.email, p.limit, p.offset],
      ["SELECT COUNT(*) AS total FROM saved_searches WHERE owner_email = ?", user.email],
    ])) as unknown as [SearchRow[], [{ total: number }]];
    return json(paged(rows.map((row) => searchJson(row, call.origin)), count.total, p));
  });

  route("POST", "/searches", async (call) => {
    const user = call.person();
    const name = (call.q.get("name") ?? "").trim().replace(/\s+/g, " ");
    if (name === "") throw invalid("name", "give the search a name.");
    if (name.length > MAX_SEARCH_NAME) throw invalid("name", `at most ${MAX_SEARCH_NAME} characters.`);

    const kept = new URLSearchParams();
    for (const key of SEARCH_PARAMS) for (const value of call.q.getAll(key)) if (value.trim() !== "") kept.append(key, value.trim());
    bucketSearch(kept, user); // refuses a search GET /buckets would refuse
    const query = kept.toString() || "sort=updated_at&order=desc";
    if (query.length > MAX_SEARCH_QUERY) throw new ApiError(400, "invalid_param", "This search has too many filters to be saved.");

    const [had] = await db.query<{ total: number; same: number | null }>("SELECT COUNT(*) AS total, SUM(name = ?) AS same FROM saved_searches WHERE owner_email = ?", name, user.email);
    if (had && !had.same && had.total >= MAX_SEARCHES) throw new ApiError(422, "too_many_searches", `You already have ${MAX_SEARCHES} saved searches. Remove one to save another.`);

    const id = randomId();
    const now = Date.now();
    // Saving with a name the person already used replaces that search.
    const [saved] = await db.query<SearchRow>(
      `INSERT INTO saved_searches (id, owner_email, name, query, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (owner_email, name) DO UPDATE SET name = excluded.name, query = excluded.query, updated_at = excluded.updated_at
       RETURNING id, name, query, created_at, updated_at`,
      id, user.email, name, query, now, now,
    );
    return json(searchJson(saved!, call.origin), saved!.id === id ? 201 : 200);
  });

  route("DELETE", "/searches/:id", async (call) => {
    const user = call.person();
    const removed = await db.query("DELETE FROM saved_searches WHERE id = ? AND owner_email = ? RETURNING id", call.params.id ?? "", user.email);
    if (removed.length === 0) throw notFound("Saved search not found.");
    return json({ deleted: true, id: call.params.id });
  });

  server.route("*", "/api/*",() => fail(new ApiError(404, "not_found", "This route does not exist. The API is under /api/v1.")));
}

/** Deletes from file storage the content of files whose bucket was removed. A few per run, to stay inside the limits of one run. */
export async function deletePending(db: Database, files: Files, limit = 40): Promise<number> {
  const rows = await db.query<{ key: string }>("SELECT key FROM pending_deletes ORDER BY key LIMIT ?", limit);
  if (rows.length === 0) return 0;
  await Promise.all(rows.map((row) => files.delete(row.key)));
  await db.query(`DELETE FROM pending_deletes WHERE key IN (${marks(rows)})`, ...rows.map((row) => row.key));
  return rows.length;
}

/** A search of buckets, read from the query parameters: the condition (visibility included), its values and the paging. Refuses what is not valid. */
function bucketSearch(q: URLSearchParams, user: User | null): { condition: string; args: SqlParam[]; p: Paging } {
  const seen = visible(user);
  const where = [seen.sql];
  const args: SqlParam[] = [...seen.params];

  const text = q.get("q")?.trim();
  if (text) {
    const pattern = contains(text);
    where.push("(b.search LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM files f WHERE f.bucket_id = b.id AND f.search LIKE ? ESCAPE '\\'))");
    args.push(pattern, pattern);
  }

  const tags = [...new Set(q.getAll("tag").map((raw) => tagName(raw)).filter((name): name is string => name !== null))];
  const mode = q.get("tag_mode") || "all";
  if (mode !== "all" && mode !== "any") throw invalid("tag_mode", "use all or any.");
  if (q.getAll("tag").some((raw) => raw.trim() !== "" && tagName(raw) === null)) where.push("0 = 1"); // a name no tag can have matches nothing
  // A tag the person may not see matches nothing, like a tag that does not exist.
  const tagged = (match: string) => `EXISTS (SELECT 1 FROM bucket_tags bt JOIN tags t ON t.name = bt.tag WHERE bt.bucket_id = b.id AND ${match} AND ${tagVisible(user)})`;
  if (tags.length > 0 && mode === "any") {
    where.push(tagged(`bt.tag IN (${marks(tags)})`));
    args.push(...tags);
  } else {
    for (const tag of tags) {
      where.push(tagged("bt.tag = ?"));
      args.push(tag);
    }
  }

  const owner = q.get("owner")?.trim().toLowerCase();
  if (owner) {
    where.push("b.owner_email = ?");
    args.push(owner === "me" ? (user?.email ?? "") : owner);
  }

  const author = q.get("author")?.trim().toLowerCase();
  if (author) {
    where.push("COALESCE(b.author_email, b.owner_email) = ?");
    args.push(author === "me" ? (user?.email ?? "") : author);
  }

  const vault = q.get("vault")?.trim().toLowerCase();
  if (vault) {
    // The vaults exist only for who sees all, like the private tags: for anyone else no bucket has one.
    if (seesAll(user)) {
      where.push("b.vault = ?");
      args.push(vault);
    } else where.push("0 = 1");
  }

  const visibility = q.get("visibility");
  if (visibility) {
    if (visibility !== "public" && visibility !== "private") throw invalid("visibility", "use public or private.");
    where.push("b.visibility = ?");
    args.push(visibility);
  }

  for (const [name, column, operator, end] of [
    ["created_from", "b.created_at", ">=", false], ["created_to", "b.created_at", "<=", true],
    ["updated_from", "b.updated_at", ">=", false], ["updated_to", "b.updated_at", "<=", true],
  ] as const) {
    const time = instant(q, name, end);
    if (time !== null) {
      where.push(`${column} ${operator} ?`);
      args.push(time);
    }
  }

  const p = paging(q, { created_at: "b.created_at", updated_at: "b.updated_at", title: "b.title COLLATE NOCASE", name: "b.title COLLATE NOCASE", size: "files_size" }, { sort: "updated_at", order: "desc" }, "b.id");
  return { condition: where.join(" AND "), args, p };
}

const marks = (values: unknown[]) => values.map(() => "?").join(", ");
const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/** A tag as the catalog keeps it: lowercase, without "#". Null when it cannot be a tag. */
export function tagName(raw: string): string | null {
  const name = raw.trim().replace(/^#+/, "").normalize("NFC").toLowerCase();
  return /^[\p{L}\p{N}][\p{L}\p{N}_.+-]{0,39}$/u.test(name) ? name : null;
}

function titleOf(raw: string): string {
  const title = raw.trim();
  if (title === "") throw invalid("title", "the title is required.");
  if (title.length > MAX_TITLE) throw invalid("title", `at most ${MAX_TITLE} characters.`);
  return title;
}

function descriptionOf(raw: string): string {
  const description = raw.trim();
  if (description.length > MAX_DESCRIPTION) throw invalid("description", `at most ${MAX_DESCRIPTION} characters.`);
  return description;
}

function visibilityOf(raw: string): "public" | "private" {
  if (raw !== "public" && raw !== "private") throw invalid("visibility", "use public or private.");
  return raw;
}

/** A slug that was asked for: lowercase letters and numbers, in words joined by "-". */
function slugOf(raw: string): string {
  if (raw.length > MAX_SLUG || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(raw)) throw invalid("slug", `use lowercase letters without accents and numbers, separated by "-", up to ${MAX_SLUG} characters.`);
  return raw;
}

/** The name of a git vault, as the vault gives it (`area/repositorio`). Null when empty: a bucket of no vault. */
function vaultOf(raw: string): string | null {
  const vault = raw.trim().toLowerCase();
  if (vault === "") return null;
  if (!/^[a-z0-9][a-z0-9._/-]{0,99}$/.test(vault)) throw invalid("vault", "use letters, numbers, - _ . or /, up to 100 characters.");
  return vault;
}

/** The title as part of an address: "Annual Report 2026!" becomes "annual-report-2026". */
export function slugify(title: string): string {
  return fold(title).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "bucket";
}

function randomId(): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => letters[byte % letters.length]).join("");
}
