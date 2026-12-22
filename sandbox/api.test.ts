import type { App, TestOptions, Tests } from "../deps/testing.ts";

// A made-up Chancela: who holds each token and each session cookie, whether they administer
// Chancela, and this app's props for them.
const PEOPLE: Record<string, { email: string; admin?: boolean; root?: unknown; props?: Record<string, unknown> }> = {
  admin: { email: "ana@moljud.test", admin: true },
  root: { email: "rosa@moljud.test", admin: false, root: true }, // the root alone counts, even with admin false
  fakeroot: { email: "tito@moljud.test", root: "true", props: { readAll: true } }, // only the boolean true counts
  staff: { email: "bia@moljud.test", props: { writeAll: true } },
  other: { email: "caio@moljud.test", props: { writeAll: true, readAll: true } },
  approver: { email: "davi@moljud.test", props: { readAll: true } },
  visitor: { email: "eva@moljud.test", props: { readAll: false, writeAll: false, role: "administrador", "research.readAll": true } },
  norole: { email: "fabio@moljud.test" },
};
let schemasSent: unknown[] = [];
const token = (who: string) => `cht_${who}_0123456789abcdef`;
const session = (who: string) => `sess_${who}_0123456789abcdef`;
const CODE = "code_0123456789abcdefghij";

let chancelaCalls = 0;

const chancela: TestOptions = {
  secrets: { CHANCELA_URL: "https://chancela.test", CHANCELA_API_KEY: "chk_0123456789abcdefghijklmn" },
  http: async (request) => {
    chancelaCalls++;
    if (request.headers.get("Authorization") !== "Bearer chk_0123456789abcdefghijklmn") return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
    const body = (await request.json()) as { token?: string | null; return_url?: string; properties?: Record<string, unknown> };
    if (request.url === "https://chancela.test/api/v1/schema" && request.method === "PUT") {
      schemasSent.push(body);
      return Response.json({ ok: true, keys: Object.keys(body.properties ?? {}).length, created: [], updated: [], unchanged: [], removed: [], dropped: 0 });
    }
    const who = Object.keys(PEOPLE).find((name) => body.token === token(name) || body.token === session(name));
    const person = who ? { valid: true, email: PEOPLE[who]!.email, expires_at: 1, admin: PEOPLE[who]!.admin === true, root: PEOPLE[who]!.root ?? false, props: PEOPLE[who]!.props ?? {} } : null;
    if (request.url === "https://chancela.test/api/v1/tokens/resolve") {
      return Response.json(person && body.token === token(who!) ? person : { valid: false });
    }
    if (request.url === "https://chancela.test/api/v1/sessions/resolve") {
      if (body.token === CODE) {
        return Response.json({ valid: true, email: PEOPLE.staff!.email, admin: false, root: false, props: { writeAll: true }, token: session("staff"), next: body.return_url, set_cookie: `chancela_app_session=${session("staff")}; Path=/; HttpOnly; SameSite=Lax` });
      }
      if (person && body.token === session(who!)) return Response.json({ ...person, next: null });
      return Response.json({ valid: false, next: `https://chancela.test/auth/app/start?return=${encodeURIComponent(body.return_url ?? "")}` });
    }
    return Response.json({ error: { code: "not_found" } }, { status: 404 });
  },
};

const as = (who: string) => ({ Authorization: `Bearer ${token(who)}` });
const browser = (who: string) => ({ Cookie: `chancela_app_session=${session(who)}`, "X-Vault-Request": "1" });

type Bucket = { id: string; slug: string; title: string; description: string; visibility: string; owner_email: string; author_email: string; vault: string | null; image_sha256: string | null; tags: string[]; files_total: number; files_size: number; can_edit: boolean; url: string; image_url: string | null; created_at: string; files?: FileItem[]; files_total_shown?: number };
type FileItem = { path: string; name: string; size: number; content_type: string; url: string; sha256: string | null };
type Search = { id: string; name: string; query: string; url: string };
type Page<T> = { items: T[]; page: number; page_size: number; total: number; total_pages: number };
type Problem = { error: string; message: string };

export default function ({ test, assert }: Tests) {
  const call = (app: App, method: string, path: string, who?: string, init: RequestInit = {}) =>
    app.fetch(`/api/v1${path}`, { method, ...init, headers: { ...(who ? as(who) : {}), ...(init.headers as Record<string, string> | undefined) } });
  const get = async <T>(app: App, path: string, who?: string) => (await (await call(app, "GET", path, who)).json()) as T;
  const error = async (response: Response) => ((await response.json()) as Problem).error;

  async function tag(app: App, ...names: string[]) {
    for (const name of names) assert.equal((await call(app, "POST", `/tags/${name}`, "admin")).status, 201);
  }
  async function create(app: App, who: string, query: string): Promise<Bucket> {
    const response = await call(app, "POST", `/buckets?${query}`, who);
    assert.equal(response.status, 201, `creates a bucket with ${query}`);
    return (await response.json()) as Bucket;
  }
  /** What `sha256sum` prints for this text. */
  const sha256 = async (text: string) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const upload = (app: App, who: string, bucket: string, path: string, body: string, type?: string) =>
    call(app, "PUT", `/buckets/${bucket}/files/${path}`, who, { body, headers: type ? { "Content-Type": type } : {} });

  test("anyone reads public buckets, and Chancela is never asked", chancela, async (app) => {
    await tag(app, "technology");
    const bucket = await create(app, "staff", "title=Annual%20R%C3%A9sum%C3%A9&description=Figures%20for%202026&visibility=public&tag=technology");
    assert.equal(bucket.slug, "annual-resume");
    assert.equal(bucket.owner_email, "bia@moljud.test");
    assert.equal(bucket.tags, ["technology"]);

    chancelaCalls = 0;
    const list = await get<Page<Bucket>>(app, "/buckets");
    assert.equal(list.total, 1);
    assert.equal(list.items[0]!.can_edit, false);
    assert.equal((await get<Bucket>(app, "/buckets/annual-resume")).id, bucket.id, "found by slug");
    assert.equal((await get<Bucket>(app, `/buckets/${bucket.id}`)).title, "Annual Résumé", "found by id");
    assert.equal(chancelaCalls, 0);
    assert.equal((await get<{ authenticated: boolean }>(app, "/me")).authenticated, false);
  });

  test("a private bucket does not exist for who does not read everything", chancela, async (app) => {
    const secret = await create(app, "staff", "title=Secret");
    assert.equal(secret.visibility, "private", "private unless said otherwise");
    await upload(app, "staff", secret.id, "note.txt", "hi");

    for (const who of [undefined, "visitor", "norole"]) {
      assert.equal((await call(app, "GET", `/buckets/${secret.id}`, who)).status, 404, `hidden from ${who}`);
      assert.equal((await call(app, "GET", `/buckets/${secret.id}/files`, who)).status, 404);
      assert.equal((await call(app, "GET", `/buckets/${secret.id}/files/note.txt`, who)).status, 404);
      assert.equal((await call(app, "GET", `/buckets/${secret.id}/sha/note.txt`, who)).status, 404);
      assert.equal((await get<Page<Bucket>>(app, "/buckets", who)).total, 0);
      assert.equal((await get<Page<Bucket>>(app, "/buckets?q=note", who)).total, 0, "not found through its files either");
    }
    assert.equal((await call(app, "PATCH", `/buckets/${secret.id}?title=Mine`, "visitor")).status, 404);
    assert.equal((await call(app, "DELETE", `/buckets/${secret.id}`, "visitor")).status, 404);

    assert.equal((await get<Page<Bucket>>(app, "/buckets", "staff")).total, 1, "its owner sees it");
    assert.equal((await get<Page<Bucket>>(app, "/buckets", "admin")).total, 1, "an administrator sees it");
    assert.equal((await get<Page<Bucket>>(app, "/buckets", "approver")).total, 1, "readAll sees it");
    assert.equal((await get<Page<Bucket>>(app, "/buckets?q=note", "other")).total, 1, "another writer sees it, through its files too");
    assert.equal((await get<Bucket>(app, `/buckets/${secret.id}`, "admin")).can_edit, true);
    assert.equal((await get<Bucket>(app, `/buckets/${secret.id}`, "other")).can_edit, true, "writeAll edits every bucket");
    assert.equal((await get<Bucket>(app, `/buckets/${secret.id}`, "approver")).can_edit, false, "readAll only reads");
  });

  test("only writeAll and administrators of Chancela create and edit, and they edit any bucket", chancela, async (app) => {
    for (const who of ["visitor", "approver", "norole"]) {
      assert.equal(await error(await call(app, "POST", "/buckets?title=X", who)), "forbidden", `${who} cannot create`);
    }
    assert.equal(await error(await call(app, "POST", "/buckets?title=X")), "unauthorized");

    const bucket = await create(app, "staff", "title=Open&visibility=public");
    for (const who of ["visitor", "approver", "norole"]) {
      assert.equal(await error(await call(app, "PATCH", `/buckets/${bucket.id}?title=Taken`, who)), "forbidden", `${who} cannot edit`);
      assert.equal(await error(await upload(app, who, bucket.id, "a.txt", "x")), "forbidden");
      assert.equal(await error(await call(app, "DELETE", `/buckets/${bucket.id}`, who)), "forbidden");
    }
    assert.equal((await call(app, "PATCH", `/buckets/${bucket.id}?title=Taken%20by%20Caio`, "other")).status, 200, "another writeAll edits it");
    assert.equal((await upload(app, "other", bucket.id, "a.txt", "x")).status, 201);

    const edited = await call(app, "PATCH", `/buckets/${bucket.id}?title=Edited%20by%20Ana&visibility=private`, "admin");
    assert.equal(edited.status, 200);
    const after = (await edited.json()) as Bucket;
    assert.equal([after.title, after.visibility, after.slug, after.owner_email], ["Edited by Ana", "private", "open", "bia@moljud.test"], "the slug and the owner stay");
  });

  test("checks what a bucket is made of", chancela, async (app) => {
    assert.equal(await error(await call(app, "POST", "/buckets", "staff")), "invalid_param");
    assert.equal(await error(await call(app, "POST", `/buckets?title=${"a".repeat(201)}`, "staff")), "invalid_param");
    assert.equal(await error(await call(app, "POST", `/buckets?title=A&description=${"a".repeat(2001)}`, "staff")), "invalid_param");
    assert.equal(await error(await call(app, "POST", "/buckets?title=A&visibility=secret", "staff")), "invalid_param");
    assert.equal(await error(await call(app, "POST", "/buckets?title=A&tag=nonexistent", "staff")), "unknown_tag");
    assert.equal((await create(app, "staff", "title=Same%20Name")).slug, "same-name");
    assert.equal((await create(app, "staff", "title=Same%20Name")).slug, "same-name-2");
    assert.equal((await create(app, "staff", "title=%21%21%21")).slug, "bucket");
  });

  test("searches by text, tags, owner and dates", chancela, async (app) => {
    await tag(app, "python", "technology", "legal");
    const a = await create(app, "staff", "title=Guide%20to%20Python&visibility=public&tag=python&tag=technology");
    const b = await create(app, "other", "title=Contracts&description=R%C3%A9sum%C3%A9%20templates&visibility=public&tag=legal");
    const c = await create(app, "staff", "title=Infra&visibility=public&tag=%23Technology");
    await upload(app, "other", b.id, "templates/Fa%C3%A7ade.pdf", "%PDF", "application/pdf");

    const titles = async (query: string, who?: string) => (await get<Page<Bucket>>(app, `/buckets?sort=title&${query}`, who)).items.map((item) => item.title);
    assert.equal(await titles("q=python"), ["Guide to Python"]);
    assert.equal(await titles("q=RESUME"), ["Contracts"], "ignores case and accents, in the description too");
    assert.equal(await titles("q=facade"), ["Contracts"], "finds a bucket by the name of a file");
    assert.equal(await titles("q=100%25"), [], "a % is text, not a wildcard");
    assert.equal(await titles("tag=technology"), ["Guide to Python", "Infra"]);
    assert.equal(await titles("tag=technology&tag=python"), ["Guide to Python"], "all the tags, by default");
    assert.equal(await titles("tag=legal&tag=python&tag_mode=any"), ["Contracts", "Guide to Python"]);
    assert.equal(await titles("tag=none"), []);
    assert.equal(await titles("owner=caio@moljud.test"), ["Contracts"]);
    assert.equal(await titles("owner=me", "staff"), ["Guide to Python", "Infra"]);
    assert.equal(await titles("created_from=2020-01-01&created_to=2999-01-01"), ["Contracts", "Guide to Python", "Infra"]);
    assert.equal(await titles("created_to=2020-01-01"), []);
    assert.equal(await titles(`updated_from=${encodeURIComponent(c.created_at)}`), ["Contracts", "Infra"], "the upload updated the bucket");
    assert.equal(await titles("visibility=private"), []);
    assert.equal(await titles("order=desc"), ["Infra", "Guide to Python", "Contracts"]);
    assert.equal(a.tags, ["python", "technology"]);

    assert.equal(await error(await call(app, "GET", "/buckets?sort=color")), "invalid_param");
    assert.equal(await error(await call(app, "GET", "/buckets?created_from=yesterday")), "invalid_param");
    assert.equal(await error(await call(app, "GET", "/buckets?page=0")), "invalid_param");
  });

  test("pages every listing the same way, and can bring the first files along", chancela, async (app) => {
    for (let i = 1; i <= 5; i++) {
      const bucket = await create(app, "staff", `title=Post%20${i}&visibility=public`);
      for (const name of ["c.txt", "a.txt", "b.txt"]) await upload(app, "staff", bucket.id, name, name);
    }
    const second = await get<Page<Bucket>>(app, "/buckets?sort=title&page=2&page_size=2");
    assert.equal([second.page, second.page_size, second.total, second.total_pages], [2, 2, 5, 3]);
    assert.equal(second.items.map((item) => item.title), ["Post 3", "Post 4"]);
    assert.equal((await get<Page<Bucket>>(app, "/buckets?page=9")).items, []);
    assert.equal((await get<Page<Bucket>>(app, "/buckets?page_size=1000")).page_size, 100, "at most 100 a page");

    const withFiles = await get<Page<Bucket>>(app, "/buckets?include=files&files_page_size=2&sort=title");
    assert.equal(withFiles.items.length, 5);
    for (const item of withFiles.items) {
      assert.equal(item.files!.map((file) => file.path), ["a.txt", "b.txt"]);
      assert.equal(item.files_total, 3);
    }
    assert.equal((await get<Page<Bucket>>(app, "/buckets")).items[0]!.files, undefined);
  });

  test("keeps files and serves each in its own format", chancela, async (app) => {
    const bucket = await create(app, "staff", "title=Site&visibility=public");
    const page = "<!doctype html><link rel=stylesheet href=css/site.css><h1>Café</h1>";
    const sent = await upload(app, "staff", bucket.id, "index.html", page, "text/html");
    assert.equal(sent.status, 201);
    const file = (await sent.json()) as FileItem;
    assert.equal([file.path, file.name, file.size, file.content_type], ["index.html", "index.html", new TextEncoder().encode(page).length, "text/html"]);
    assert(file.url.endsWith(`/api/v1/buckets/${bucket.id}/files/index.html`));
    assert.equal((await upload(app, "staff", bucket.id, "index.html", page, "text/html")).status, 200, "sending it again replaces it");

    await upload(app, "staff", bucket.id, "css/site.css", "h1{color:red}");
    await upload(app, "staff", bucket.id, "docs/Final%20R%C3%A9sum%C3%A9.pdf", "%PDF-1.7", "application/pdf");
    await upload(app, "staff", bucket.id, "data.bin", "\u0000\u0001", "application/octet-stream");

    const html = await call(app, "GET", `/buckets/${bucket.id}/files/index.html`);
    assert.equal(await html.text(), page);
    assert.equal(html.headers.get("Content-Type"), "text/html; charset=utf-8");
    assert.equal(html.headers.get("Content-Security-Policy"), "sandbox allow-scripts", "uploaded HTML cannot act with the session of who opens it");
    assert.equal(html.headers.get("X-Content-Type-Options"), "nosniff");
    assert(html.headers.get("Content-Disposition")!.startsWith("inline;"));
    assert.equal(html.headers.get("Access-Control-Allow-Origin"), "*");

    const css = await call(app, "GET", `/buckets/${bucket.slug}/files/css/site.css`);
    assert.equal(css.headers.get("Content-Type"), "text/css; charset=utf-8", "the extension gives the type when the upload did not");
    assert.equal(css.headers.get("Content-Security-Policy"), null);

    const pdf = await call(app, "GET", `/buckets/${bucket.id}/files/docs/Final%20R%C3%A9sum%C3%A9.pdf?download=1`);
    assert.equal(pdf.headers.get("Content-Type"), "application/pdf");
    assert.equal(pdf.headers.get("Content-Disposition"), "attachment; filename*=UTF-8''Final%20R%C3%A9sum%C3%A9.pdf");
    await pdf.arrayBuffer();

    const etag = css.headers.get("ETag");
    if (etag) assert.equal((await call(app, "GET", `/buckets/${bucket.id}/files/css/site.css`, undefined, { headers: { "If-None-Match": etag } })).status, 304);

    const paths = async (query: string) => (await get<Page<FileItem>>(app, `/buckets/${bucket.id}/files?${query}`)).items.map((item) => item.path);
    assert.equal(await paths(""), ["css/site.css", "data.bin", "docs/Final Résumé.pdf", "index.html"]);
    assert.equal(await paths("prefix=docs"), ["docs/Final Résumé.pdf"]);
    assert.equal(await paths("q=resume"), ["docs/Final Résumé.pdf"]);
    assert.equal(await paths("content_type=text/"), ["css/site.css", "index.html"]);
    assert.equal(await paths("sort=size&order=desc&page_size=1"), ["index.html"]);

    // The SHA of a file, without its content: what a sender of many files compares with its own.
    assert.equal(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "the test computes what sha256sum does");
    assert.equal(file.sha256, await sha256(page), "the upload answers with it");
    const asked = await call(app, "GET", `/buckets/${bucket.slug}/sha/css/site.css`);
    assert.equal(asked.headers.get("Content-Type"), "application/json");
    const sha = (await asked.json()) as FileItem;
    assert.equal([sha.path, sha.size, sha.sha256], ["css/site.css", 13, await sha256("h1{color:red}")]);
    assert.equal((await get<FileItem>(app, `/buckets/${bucket.id}/sha/docs/Final%20R%C3%A9sum%C3%A9.pdf`)).sha256, await sha256("%PDF-1.7"));
    const listed = (await get<Page<FileItem>>(app, `/buckets/${bucket.id}/files`)).items;
    assert.equal(listed.map((item) => item.sha256), await Promise.all(["h1{color:red}", "\u0000\u0001", "%PDF-1.7", page].map(sha256)), "the listing carries it, one call for the whole bucket");
    const included = (await get<Page<Bucket>>(app, `/buckets?include=files`)).items[0]!.files!;
    assert.equal(included.map((item) => item.sha256), listed.map((item) => item.sha256));
    assert.equal((await upload(app, "staff", bucket.id, "css/site.css", "h1{color:blue}")).status, 200);
    assert.equal((await get<FileItem>(app, `/buckets/${bucket.id}/sha/css/site.css`)).sha256, await sha256("h1{color:blue}"), "a new content is a new SHA");
    assert.equal((await upload(app, "staff", bucket.id, "css/site.css", "h1{color:red}")).status, 200);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/sha/nothing.txt`)).status, 404);

    const info = await get<Bucket>(app, `/buckets/${bucket.id}`);
    assert.equal(info.files_total, 4);
    assert.equal(info.files_size, new TextEncoder().encode(page).length + 13 + 8 + 2);

    for (const bad of ["a%2F..%2Fb", "..%2Fx", "a%5Cb", "%20a.txt"]) {
      assert.equal(await error(await upload(app, "staff", bucket.id, bad, "x")), "invalid_path", `refuses ${bad}`);
    }
    assert.equal((await call(app, "DELETE", `/buckets/${bucket.id}/files/data.bin`, "staff")).status, 200);
    assert.equal((await call(app, "DELETE", `/buckets/${bucket.id}/files/data.bin`, "staff")).status, 404);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/files/data.bin`)).status, 404);
  });

  test("files of a private bucket are not cached and not shared", chancela, async (app) => {
    const bucket = await create(app, "staff", "title=Private");
    await upload(app, "staff", bucket.id, "photo.png", "png", "image/png");
    const file = await call(app, "GET", `/buckets/${bucket.id}/files/photo.png`, "staff");
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("Cache-Control"), "private, no-store");
    assert.equal(file.headers.get("Access-Control-Allow-Origin"), null);
    await file.arrayBuffer();
  });

  test("the catalog of tags is changed by writeAll and administrators only", chancela, async (app) => {
    assert.equal(await error(await call(app, "POST", "/tags/python", "approver")), "forbidden");
    assert.equal(await error(await call(app, "POST", "/tags/python", "visitor")), "forbidden");
    assert.equal(await error(await call(app, "POST", "/tags/python")), "unauthorized");
    assert.equal((await call(app, "POST", "/tags/written", "staff")).status, 201, "writeAll adds a tag");
    assert.equal((await call(app, "PATCH", "/tags/written?visibility=private", "staff")).status, 200, "writeAll changes a tag");
    assert.equal((await call(app, "DELETE", "/tags/written", "staff")).status, 200, "writeAll removes a tag");
    assert.equal(await error(await call(app, "POST", "/tags/python", "fakeroot")), "forbidden");
    assert.equal((await call(app, "POST", "/tags/rooted", "root")).status, 201, "the root of Chancela administers here");
    assert.equal((await call(app, "DELETE", "/tags/rooted", "root")).status, 200);
    assert.equal(await error(await call(app, "POST", "/tags/two%20words", "admin")), "invalid_param");
    await tag(app, "%23Python", "technology");
    assert.equal((await call(app, "POST", "/tags/python", "admin")).status, 200, "creating it again changes nothing");

    await create(app, "staff", "title=Public&visibility=public&tag=python&tag=technology");
    const hidden = await create(app, "staff", "title=Private&tag=python");

    type Tag = { name: string; buckets: number };
    const counts = async (who?: string, query = "") => (await get<Page<Tag>>(app, `/tags?${query}`, who)).items.map((item) => `${item.name}:${item.buckets}`);
    assert.equal(await counts(), ["python:1", "technology:1"], "counts only what the person can see");
    assert.equal(await counts("staff"), ["python:2", "technology:1"]);
    assert.equal(await counts("other"), ["python:2", "technology:1"], "readAll and writeAll count every bucket");
    assert.equal(await counts("visitor"), ["python:1", "technology:1"]);
    assert.equal(await counts("admin", "q=tech"), ["technology:1"]);
    assert.equal(await counts("admin", "sort=count&order=desc&page_size=1"), ["python:2"]);

    assert.equal(await error(await call(app, "DELETE", "/tags/python", "approver")), "forbidden");
    assert.equal((await call(app, "DELETE", "/tags/python", "admin")).status, 200);
    assert.equal((await call(app, "DELETE", "/tags/python", "admin")).status, 404);
    assert.equal((await get<Bucket>(app, `/buckets/${hidden.id}`, "staff")).tags, [], "removing a tag takes it off every bucket");
    assert.equal(await counts("admin"), ["technology:1"]);

    const cleared = await call(app, "PATCH", `/buckets/${hidden.id}?tag=`, "staff");
    assert.equal(((await cleared.json()) as Bucket).tags, []);
  });

  test("a private tag exists only for the team", chancela, async (app) => {
    type Tag = { name: string; visibility: string; buckets: number; created?: boolean };
    await tag(app, "general");
    const made = await call(app, "POST", "/tags/internal?visibility=private", "admin");
    assert.equal(made.status, 201);
    assert.equal((await made.json()) as Tag, { name: "internal", visibility: "private", buckets: 0, created_at: ((await get<Page<Tag & { created_at: string }>>(app, "/tags?q=internal", "admin")).items[0])!.created_at, created: true });
    assert.equal(await error(await call(app, "POST", "/tags/other?visibility=secret", "admin")), "invalid_param");

    const bucket = await create(app, "staff", "title=Mixed&visibility=public&tag=general&tag=internal");
    assert.equal(bucket.tags, ["general", "internal"]);

    const names = async (who?: string, query = "") => (await get<Page<Tag>>(app, `/tags?${query}`, who)).items.map((item) => `${item.name}:${item.visibility}`);
    for (const who of ["admin", "staff", "other", "approver"]) assert.equal(await names(who), ["general:public", "internal:private"], `${who} sees everything`);
    for (const who of [undefined, "visitor", "norole"]) {
      assert.equal(await names(who), ["general:public"], `${who ?? "nobody"} does not get the private tag in the catalog`);
      assert.equal((await get<Page<Tag>>(app, "/tags?q=internal", who)).total, 0);
      assert.equal((await get<Page<Tag>>(app, "/tags?visibility=private", who)).total, 0);
      assert.equal((await get<Bucket>(app, `/buckets/${bucket.id}`, who)).tags, ["general"], "nor on a bucket");
      assert.equal((await get<Page<Bucket>>(app, "/buckets", who)).items.map((item) => item.tags), [["general"]]);
      assert.equal((await get<Page<Bucket>>(app, "/buckets?tag=internal", who)).total, 0, "and a search by it finds nothing");
      assert.equal((await get<Page<Bucket>>(app, "/buckets?tag=internal&tag=general&tag_mode=any", who)).total, 1);
    }
    assert.equal(await names("staff", "visibility=private"), ["internal:private"]);
    assert.equal((await get<Page<Bucket>>(app, "/buckets?tag=internal", "other")).total, 1);

    // Whoever only reads does not change who sees a tag.
    assert.equal(await error(await call(app, "PATCH", "/tags/internal?visibility=public", "approver")), "forbidden");
    assert.equal(await error(await call(app, "PATCH", "/tags/internal?visibility=public")), "unauthorized");
    assert.equal(await error(await call(app, "PATCH", "/tags/internal?visibility=nothing", "admin")), "invalid_param");
    assert.equal(await error(await call(app, "PATCH", "/tags/nonexistent?visibility=private", "admin")), "not_found");
    const again = await call(app, "POST", "/tags/internal?visibility=public", "admin");
    assert.equal([again.status, ((await again.json()) as Tag).visibility], [200, "private"], "creating it again changes nothing");

    const opened = await call(app, "PATCH", "/tags/internal?visibility=public", "admin");
    assert.equal(opened.status, 200);
    const shown = (await opened.json()) as Tag;
    assert.equal([shown.name, shown.visibility, shown.buckets], ["internal", "public", 1]);
    assert.equal(await names(), ["general:public", "internal:public"]);
    assert.equal((await get<Bucket>(app, `/buckets/${bucket.id}`)).tags, ["general", "internal"]);

    assert.equal((await call(app, "PATCH", "/tags/general?visibility=private", "admin")).status, 200);
    assert.equal((await get<Page<Bucket>>(app, "/buckets?tag=general")).total, 0);
    assert.equal((await get<Bucket>(app, `/buckets/${bucket.id}`)).tags, ["internal"]);
  });

  test("a bucket may have a small picture, kept apart from its files", chancela, async (app) => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const bucket = await create(app, "staff", "title=With%20Photo&visibility=private");
    assert.equal(bucket.image_url, null);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/image`, "staff")).status, 404);

    // Only who may edit the bucket, and only a real picture whatever the upload says it is.
    assert.equal((await call(app, "PUT", `/buckets/${bucket.id}/image`, "visitor", { body: png })).status, 404);
    assert.equal((await call(app, "PUT", `/buckets/${bucket.id}/image`, "approver", { body: png })).status, 403);
    assert.equal((await call(app, "PUT", `/buckets/${bucket.id}/image`, undefined, { body: png })).status, 401);
    const script = await call(app, "PUT", `/buckets/${bucket.id}/image`, "staff", { body: "<svg onload=alert(1)>", headers: { "Content-Type": "image/png" } });
    assert.equal(script.status, 415);
    assert.equal(await error(script), "invalid_image");
    assert.equal((await call(app, "PUT", `/buckets/${bucket.id}/image`, "staff", { body: new Uint8Array(2 * 1024 * 1024 + 1) })).status, 413);

    const saved = await call(app, "PUT", `/buckets/${bucket.id}/image`, "staff", { body: png, headers: { "Content-Type": "text/html" } });
    assert.equal(saved.status, 200);
    const withImage = (await saved.json()) as Bucket;
    assert(withImage.image_url?.includes(`/api/v1/buckets/${bucket.id}/image?v=`));
    assert.equal(withImage.image_sha256, Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", png)), (byte) => byte.toString(16).padStart(2, "0")).join(""), "what sha256sum prints for the picture");
    assert.equal(withImage.files_total, 0, "the picture is not a file of the bucket");
    assert.equal((await get<Page<Bucket>>(app, "/buckets", "staff")).items[0]!.image_url, withImage.image_url);

    const served = await call(app, "GET", `/buckets/${bucket.id}/image`, "staff");
    assert.equal(served.headers.get("Content-Type"), "image/png");
    assert.equal(served.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(served.headers.get("Cache-Control"), "private, no-store");
    assert.equal([...new Uint8Array(await served.arrayBuffer())], [...png]);
    // The picture of a private bucket follows the bucket: it does not exist for anyone else.
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/image`)).status, 404);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/image`, "visitor")).status, 404);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/image`, "approver")).status, 200, "readAll sees it");

    const removed = await call(app, "DELETE", `/buckets/${bucket.id}/image`, "staff");
    const without = (await removed.json()) as Bucket;
    assert.equal([without.image_url, without.image_sha256], [null, null]);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/image`, "staff")).status, 404);
    assert.equal((await call(app, "DELETE", `/buckets/${bucket.id}/image`, "staff")).status, 404);

    // Removing the bucket takes the picture along.
    await call(app, "PUT", `/buckets/${bucket.id}/image`, "staff", { body: png });
    assert.equal((await call(app, "DELETE", `/buckets/${bucket.id}`, "staff")).status, 200);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/image`, "staff")).status, 404);
  });

  test("a slug that is asked for is that one or none", chancela, async (app) => {
    const bucket = await create(app, "staff", "title=Micro%20Services%20Fa%C3%A7ade&slug=micro-services");
    assert.equal(bucket.slug, "micro-services");
    assert.equal((await get<Bucket>(app, "/buckets/micro-services", "staff")).id, bucket.id);

    const again = await call(app, "POST", "/buckets?title=Another&slug=micro-services", "other");
    assert.equal(again.status, 409, "taken, even by a private bucket of someone else");
    assert.equal(await error(again), "slug_taken");
    assert.equal(await error(await call(app, "POST", `/buckets?title=Another&slug=${bucket.id}`, "staff")), "slug_taken", "the id of a bucket is not a slug of another");
    assert.equal((await get<Page<Bucket>>(app, "/buckets", "admin")).total, 1, "nothing was created under another name");

    for (const bad of ["With-Capital", "with space", "-start", "end-", "two--dashes", "café", "a".repeat(61), ""]) {
      assert.equal(await error(await call(app, "POST", `/buckets?title=X&slug=${encodeURIComponent(bad)}`, "staff")), "invalid_param", `refuses "${bad}"`);
    }
    assert.equal((await create(app, "staff", `title=X&slug=${"a".repeat(60)}`)).slug.length, 60);
  });

  test("the author is the owner, unless someone else is named", chancela, async (app) => {
    const own = await create(app, "staff", "title=Mine&visibility=public");
    assert.equal(own.author_email, "bia@moljud.test", "the owner, when nothing is said");
    assert.equal((await create(app, "staff", "title=Mine%20Too&author=me")).author_email, "bia@moljud.test");
    assert.equal((await create(app, "staff", "title=With%20E-mail&author=BIA%40moljud.test")).author_email, "bia@moljud.test");
    assert.equal(await error(await call(app, "PATCH", `/buckets/${own.id}?author=caio%40moljud.test`, "approver")), "forbidden");
    assert.equal(await error(await call(app, "POST", "/buckets?title=X&author=nobody", "admin")), "invalid_param");

    const given = await create(app, "admin", "title=Article%20by%20Caio&visibility=public&author=caio%40moljud.test");
    assert.equal([given.owner_email, given.author_email], ["ana@moljud.test", "caio@moljud.test"]);
    assert.equal((await call(app, "PATCH", `/buckets/${given.id}?title=Taken`, "approver")).status, 403, "the author is a name: it gives no right to edit");

    const renamed = await call(app, "PATCH", `/buckets/${own.id}?author=caio%40moljud.test`, "staff");
    assert.equal(((await renamed.json()) as Bucket).author_email, "caio@moljud.test");
    const kept = await call(app, "PATCH", `/buckets/${own.id}?title=Another%20R%C3%A9sum%C3%A9`, "staff");
    assert.equal(((await kept.json()) as Bucket).author_email, "caio@moljud.test", "an edit of something else keeps the author");
    const back = await call(app, "PATCH", `/buckets/${own.id}?author=`, "staff");
    assert.equal(((await back.json()) as Bucket).author_email, "bia@moljud.test", "empty gives it back to the owner");

    assert.equal((await get<Page<Bucket>>(app, "/buckets?author=caio%40moljud.test")).items.map((item) => item.title), ["Article by Caio"]);
    assert.equal((await get<Page<Bucket>>(app, "/buckets?author=me&visibility=public", "staff")).items.map((item) => item.title), ["Another Résumé"]);
  });

  test("the date of creation can be said", chancela, async (app) => {
    const old = await create(app, "staff", "title=Old&visibility=public&created_at=2020-05-10");
    assert.equal(old.created_at, "2020-05-10T00:00:00.000Z");
    const recent = await create(app, "staff", "title=Recent&visibility=public");
    assert.equal((await get<Page<Bucket>>(app, "/buckets?sort=created_at&order=asc")).items.map((item) => item.title), ["Old", "Recent"]);
    assert.equal((await get<Page<Bucket>>(app, "/buckets?created_to=2021-01-01")).items.map((item) => item.title), ["Old"]);

    const moved = await call(app, "PATCH", `/buckets/${recent.id}?created_at=2019-01-02T12%3A00%3A00Z`, "staff");
    assert.equal(((await moved.json()) as Bucket).created_at, "2019-01-02T12:00:00.000Z");
    assert.equal((await get<Page<Bucket>>(app, "/buckets?sort=created_at&order=asc")).items.map((item) => item.title), ["Recent", "Old"]);
    const untouched = await call(app, "PATCH", `/buckets/${recent.id}?title=Recent%202`, "staff");
    assert.equal(((await untouched.json()) as Bucket).created_at, "2019-01-02T12:00:00.000Z", "an edit of something else keeps the date");
    assert.equal(await error(await call(app, "POST", "/buckets?title=X&created_at=yesterday", "staff")), "invalid_param");
  });

  test("a bucket may belong to a git vault, which only the team sees", chancela, async (app) => {
    const synced = await create(app, "staff", "title=From%20Vault&visibility=public&slug=from-vault&vault=Moljud%2FBlog");
    assert.equal(synced.vault, "moljud/blog");
    const manual = await create(app, "staff", "title=From%20Panel&visibility=public");
    assert.equal(manual.vault, null);
    await upload(app, "staff", synced.id, "index.html", "<p>hi</p>");

    const mine = await get<Page<Bucket>>(app, "/buckets?vault=moljud%2Fblog&include=files", "other");
    assert.equal(mine.items.map((item) => [item.slug, item.vault, item.files?.length]), [["from-vault", "moljud/blog", 1]]);
    assert.equal((await get<Page<Bucket>>(app, "/buckets?vault=other%2Frepo", "staff")).total, 0);

    assert.equal((await get<Bucket>(app, `/buckets/${synced.id}`, "approver")).vault, "moljud/blog", "readAll learns the name of the repository");
    for (const who of [undefined, "visitor", "norole"]) {
      assert.equal((await get<Bucket>(app, `/buckets/${synced.id}`, who)).vault, null, `${who} does not learn the name of the repository`);
      assert.equal((await get<Page<Bucket>>(app, "/buckets?vault=moljud%2Fblog", who)).total, 0, `${who} cannot search by it`);
    }

    // Marking a bucket that exists lets a vault replace its files.
    assert.equal(await error(await call(app, "PATCH", `/buckets/${manual.id}?vault=moljud%2Fblog`, "approver")), "forbidden");
    assert.equal(((await (await call(app, "PATCH", `/buckets/${manual.id}?vault=moljud%2Fblog`, "staff")).json()) as Bucket).vault, "moljud/blog");
    assert.equal(((await (await call(app, "PATCH", `/buckets/${manual.id}?title=Another`, "staff")).json()) as Bucket).vault, "moljud/blog", "an edit of something else keeps it");
    assert.equal(((await (await call(app, "PATCH", `/buckets/${manual.id}?vault=`, "staff")).json()) as Bucket).vault, null, "its owner may take it out");
    assert.equal(await error(await call(app, "POST", "/buckets?title=X&vault=with%20space", "staff")), "invalid_param");
  });

  test("the first files come along for many buckets at once", chancela, async (app) => {
    for (let n = 1; n <= 100; n++) await create(app, "staff", `title=Bucket%20${n}&slug=bucket-${n}&vault=moljud%2Fblog`);
    await upload(app, "staff", "bucket-100", "a.txt", "a");
    const page = await get<Page<Bucket>>(app, "/buckets?vault=moljud%2Fblog&include=files&files_page_size=100&page_size=100", "staff");
    assert.equal([page.items.length, page.total], [100, 100]);
    assert.equal(page.items.find((item) => item.slug === "bucket-100")?.files?.map((file) => file.path), ["a.txt"]);
    assert.equal(page.items.find((item) => item.slug === "bucket-1")?.files, []);
  });

  test("removing a bucket removes its files for good", chancela, async (app) => {
    const bucket = await create(app, "staff", "title=Temporary%20Caf%C3%A9&visibility=public");
    await upload(app, "staff", bucket.id, "a.txt", "a");
    await upload(app, "staff", bucket.id, "sub/b.txt", "b");
    assert.equal((await call(app, "DELETE", `/buckets/${bucket.id}`, "staff")).status, 200);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}`)).status, 404);
    assert.equal((await call(app, "GET", `/buckets/${bucket.id}/files/a.txt`)).status, 404);
    await app.runCron("2030-01-01T00:00:00Z");
    // A bucket created later with the same title starts empty.
    const again = await create(app, "staff", "title=Temporary%20Caf%C3%A9&visibility=public");
    assert.equal(again.slug, "temporary-cafe");
    assert.equal(again.files_total, 0);
  });

  test("the panel signs in with the cookie, and forged requests are refused", chancela, async (app) => {
    const me = await (await app.fetch("/api/v1/me", { headers: browser("staff") })).json();
    assert.equal(me, {
      authenticated: true, email: "bia@moljud.test", admin: false,
      can: { create: true, manage_tags: true, see_all: true }, login_configured: true, profile_url: "https://chancela.test/me",
    });
    const reader = await (await app.fetch("/api/v1/me", { headers: browser("approver") })).json() as { admin: boolean; can: Record<string, boolean> };
    assert.equal([reader.admin, reader.can], [false, { create: false, manage_tags: false, see_all: true }]);
    const boss = await (await app.fetch("/api/v1/me", { headers: browser("admin") })).json() as { admin: boolean; can: Record<string, boolean> };
    assert.equal([boss.admin, boss.can], [true, { create: true, manage_tags: true, see_all: true }]);
    assert(schemasSent.length > 0, "the app sent its schema before asking about anyone");
    const [schema] = schemasSent as { properties: Record<string, { type: string; default: unknown }> }[];
    assert.equal(Object.keys(schema!.properties).sort(), ["readAll", "writeAll"]);
    for (const key of ["readAll", "writeAll"]) assert.equal([schema!.properties[key]!.type, schema!.properties[key]!.default], ["boolean", false], key);

    const cookieOnly = { Cookie: `chancela_app_session=${session("staff")}` };
    assert.equal(await error(await app.fetch("/api/v1/buckets?title=X", { method: "POST", headers: cookieOnly })), "csrf");
    assert.equal(await error(await app.fetch("/api/v1/buckets?title=X", { method: "POST", headers: { ...browser("staff"), Origin: "https://evil.test" } })), "csrf");
    assert.equal((await app.fetch("/api/v1/buckets?title=X", { method: "POST", headers: browser("staff") })).status, 201);
    assert.equal((await ((await app.fetch("/api/v1/buckets", { headers: cookieOnly })).json() as Promise<Page<Bucket>>)).total, 1, "reading needs no extra header");

    const stale = { Cookie: "chancela_app_session=expired_0123456789abcdefgh", "X-Vault-Request": "1" };
    assert.equal(((await (await app.fetch("/api/v1/me", { headers: stale })).json()) as { authenticated: boolean }).authenticated, false, "a cookie that opens nothing is an anonymous visit");
    assert.equal(await error(await app.fetch("/api/v1/buckets?title=X", { method: "POST", headers: stale })), "unauthorized");
  });

  test("a token that opens nothing is refused", chancela, async (app) => {
    for (const bad of ["Bearer cht_unknown_0123456789abcdef", "Bearer chk_0123456789abcdefghijklmn", "Basic abc", `Bearer ${session("staff")}`]) {
      const response = await app.fetch("/api/v1/buckets", { headers: { Authorization: bad } });
      assert.equal(response.status, 401, bad);
      assert.equal(await error(response), "invalid_token");
    }
  });

  test("signs in through Chancela and comes back to the same page", chancela, async (app) => {
    const leaving = await app.fetch("/signin?return=/b/my-bucket%3Fx%3D1");
    assert.equal(leaving.status, 302);
    const state = /research_login=([^;]+)/.exec(leaving.headers.get("Set-Cookie") ?? "")?.[1];
    assert(state, "sets a state before leaving");
    const back = new URL(new URL(leaving.headers.get("Location")!).searchParams.get("return")!);
    assert.equal([back.pathname, back.searchParams.get("x"), back.searchParams.get("research_login")], ["/b/my-bucket", "1", state]);

    const returning = await app.fetch(`/b/my-bucket?x=1&research_login=${state}&chancela_code=${CODE}`, { headers: { Cookie: `research_login=${state}` } });
    assert.equal(returning.status, 302);
    assert(returning.headers.get("Location")!.endsWith("/b/my-bucket?x=1"), "the address is cleaned of the code");
    assert(returning.headers.get("Set-Cookie")!.includes(`chancela_app_session=${session("staff")}`));

    const forged = await app.fetch(`/?research_login=${state}&chancela_code=${CODE}`);
    assert.equal(forged.status, 302);
    assert(!(forged.headers.get("Set-Cookie") ?? "").includes("chancela_app_session=sess"), "a code is refused in a browser that did not ask for it");

    assert.equal(new URL((await app.fetch("/signin?return=https://evil.test/")).headers.get("Location")!).searchParams.get("return")!.startsWith("http://"), true);
    const out = await app.fetch("/signout", { headers: { Cookie: `chancela_app_session=${session("staff")}` } });
    assert(out.headers.get("Set-Cookie")!.startsWith("chancela_app_session=;"));
  });

  test("each person keeps their own saved searches", chancela, async (app) => {
    await tag(app, "technology");
    const saved = await call(app, "POST", "/searches?name=%20Recent%20%20technology%20&order=desc&sort=updated_at&tag=technology&q=python&page=3&nothing=1", "visitor");
    assert.equal(saved.status, 201, "anyone who signs in saves searches");
    const search = (await saved.json()) as Search;
    assert.equal([search.name, search.query], ["Recent technology", "q=python&tag=technology&sort=updated_at&order=desc"], "only the filters are kept");
    assert(search.url.endsWith("/?q=python&tag=technology&sort=updated_at&order=desc"));

    const again = await call(app, "POST", "/searches?name=recent%20TECHNOLOGY&owner=me", "visitor");
    assert.equal(again.status, 200, "the same name replaces the search");
    const replaced = (await again.json()) as Search;
    assert.equal([replaced.id, replaced.name, replaced.query], [search.id, "recent TECHNOLOGY", "owner=me"]);
    assert.equal(((await (await call(app, "POST", "/searches?name=Results", "visitor")).json()) as Search).query, "sort=updated_at&order=desc", "a search without filters is every bucket");

    const mine = await get<Page<Search>>(app, "/searches", "visitor");
    assert.equal(mine.items.map((item) => item.name), ["recent TECHNOLOGY", "Results"], "names sort without regard to case");
    assert.equal((await get<Page<Search>>(app, "/searches", "staff")).total, 0, "nobody sees the searches of someone else");
    assert.equal(await error(await call(app, "GET", "/searches")), "unauthorized");
    assert.equal(await error(await app.fetch("/api/v1/searches?name=X", { method: "POST", headers: { Cookie: browser("visitor").Cookie } })), "csrf");

    assert.equal(await error(await call(app, "POST", "/searches?q=python", "visitor")), "invalid_param", "needs a name");
    assert.equal(await error(await call(app, "POST", `/searches?name=${"x".repeat(61)}`, "visitor")), "invalid_param");
    assert.equal(await error(await call(app, "POST", "/searches?name=X&visibility=secret", "visitor")), "invalid_param", "refuses what the search itself refuses");
    assert.equal(await error(await call(app, "POST", "/searches?name=X&sort=nothing", "visitor")), "invalid_param");

    assert.equal((await call(app, "DELETE", `/searches/${search.id}`, "staff")).status, 404);
    assert.equal((await call(app, "DELETE", `/searches/${search.id}`, "visitor")).status, 200);
    assert.equal((await call(app, "DELETE", `/searches/${search.id}`, "visitor")).status, 404);
    assert.equal((await get<Page<Search>>(app, "/searches", "visitor")).total, 1);
  });

  test("serves the panel on every page, and JSON errors for unknown routes", chancela, async (app) => {
    for (const path of ["/", "/?q=python&tag=x", "/b/any", "/b/any/edit", "/new", "/tags"]) {
      const response = await app.fetch(path);
      assert.equal(response.status, 200, path);
      assert((await response.text()).includes('src="/app.js"'), path);
    }
    assert.equal((await app.fetch("/app.js")).status, 200);
    assert.equal((await app.fetch("/app.css")).status, 200);
    const unknown = await app.fetch("/api/v1/nothing");
    assert.equal(unknown.status, 404);
    assert.equal(await error(unknown), "not_found");
  });

  test("without Chancela configured, public reading goes on and the rest says why", async (app) => {
    assert.equal((await app.fetch("/api/v1/buckets")).status, 200);
    assert.equal((await app.fetch("/api/v1/tags")).status, 200);
    assert.equal(((await (await app.fetch("/api/v1/me")).json()) as { login_configured: boolean }).login_configured, false);
    assert.equal(await error(await app.fetch("/api/v1/buckets?title=X", { method: "POST", headers: as("staff") })), "auth_unavailable");
    assert.equal(await error(await app.fetch("/api/v1/buckets?title=X", { method: "POST", headers: browser("staff") })), "auth_unavailable");
    assert.equal((await app.fetch("/api/v1/buckets", { headers: browser("staff") })).status, 200, "a browser with an old cookie still reads");
    const missing = await app.fetch("/api/v1/buckets/some-bucket", { headers: browser("staff") });
    assert.equal(missing.status, 503, "someone with a sign-in is not told that a bucket is missing: it may only be private");
    assert.equal((await app.fetch("/api/v1/buckets/some-bucket")).status, 404);
    const login = await app.fetch("/signin");
    assert.equal(login.status, 503);
    const text = await login.text();
    assert(text.includes("CHANCELA_URL") && text.includes("CHANCELA_API_KEY"));
  });

  test("a refused credential is a setup problem, not the person's", { ...chancela, secrets: { CHANCELA_URL: "https://chancela.test", CHANCELA_API_KEY: "chk_wrongwrongwrongwrongwrong" } }, async (app) => {
    assert.equal(await error(await app.fetch("/api/v1/buckets", { headers: as("staff") })), "auth_unavailable");
    assert.equal((await app.fetch("/signin")).status, 503);
  });
}
