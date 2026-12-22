// The panel of the research. It draws every screen from the address and talks to
// /api/v1 like any other client: the API is what allows or refuses, the panel
// only hides what the person cannot do.

const app = document.getElementById("app");

/** The brand of the installation, from sandbox/public/label/label.json: the server writes it on the page. */
const LABEL = {
  name: document.body.dataset.name || "Research",
  tagline: document.body.dataset.tagline || "",
  footer: document.body.dataset.footer || "",
  logo: document.body.dataset.logo || "/label/logo.svg",
};
const logo = (size = "") => h("img", { class: `mark ${size}`.trim(), src: LABEL.logo, alt: "", "aria-hidden": "true" });
const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Who is using the panel, as /api/v1/me says. */
let me = { authenticated: false, email: null, admin: false, can: { create: false, manage_tags: false, see_all: false } };
/** What the person may do here, in a word, from what the server reported. */
const accessLabel = () => me.admin ? "administrator" : me.can.create ? "writes everything" : me.can.see_all ? "reads everything" : "public content";

/** The searches the person saved, as /api/v1/searches lists them. */
let searches = [];

/** The search screen is where every listing of buckets happens: these are two of its addresses. */
const ALL = "/?sort=updated_at";
const MINE = "/?owner=me&sort=updated_at";

// ------------------------------------------------------------------ helpers

/** Builds an element. Text always goes in as text, never as HTML. */
function h(tag, attrs, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else if (key === "class") element.className = value;
    else if (key === "value") element.value = value;
    else if (key === "checked" || key === "disabled" || key === "selected" || key === "multiple" || key === "open") element[key] = true;
    else element.setAttribute(key, value === true ? "" : String(value));
  }
  element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** A link to another screen of the panel, opened without reloading the page. */
const link = (href, attrs, ...children) => h("a", { href, "data-link": true, ...attrs }, ...children);

const formatDate = (iso) => new Date(iso).toLocaleDateString("en-US", { day: "2-digit", month: "short", year: "numeric" });

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString("en-US", { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

/** The small picture of a bucket, or nothing when it has none. It only decorates: the title beside it says what the bucket is. */
const bucketImage = (bucket, size = "") => bucket.image_url && h("img", { class: `bucket-image ${size}`, src: bucket.image_url, alt: "", loading: "lazy" });

/** A picture chosen by the person, reduced to a small square-ish one before it is sent. */
async function smallImage(file, side = 256) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Could not read this image. Use PNG, JPEG, WebP or GIF.");
  }
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = h("canvas", { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // A browser that cannot write WebP answers with PNG, which the research accepts too.
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.85));
  if (!blob) throw new Error("Could not prepare this image.");
  // The preview goes as a data address: the panel's policy lets pictures come only from the research itself or from data.
  return { blob, preview: canvas.toDataURL("image/png") };
}

async function sendImage(bucketId, blob) {
  const response = await fetch(apiUrl(`/buckets/${bucketId}/image`), { method: "PUT", headers: { "X-Vault-Request": "1", "Content-Type": blob.type }, credentials: "same-origin", body: blob });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Could not upload the image.");
}

const plural = (count, one, many) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

function apiUrl(path, params = {}) {
  const url = new URL(`/api/v1${path}`, location.origin);
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== null && item !== undefined) url.searchParams.append(key, item);
    }
  }
  return url;
}

async function api(method, path, params) {
  let response;
  try {
    response = await fetch(apiUrl(path, params), { method, headers: { "X-Vault-Request": "1" }, credentials: "same-origin" });
  } catch {
    throw Object.assign(new Error(`No connection to ${LABEL.name}. Check your internet and try again.`), { status: 0 });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(data?.message ?? "Something went wrong. Try again."), { status: response.status, code: data?.error });
  return data;
}

/** Every item of a listing, page after page (the catalog of tags is small). */
async function all(path, params = {}) {
  const items = [];
  for (let page = 1; page <= 20; page++) {
    const answer = await api("GET", path, { ...params, page, page_size: 100 });
    items.push(...answer.items);
    if (page >= answer.total_pages) break;
  }
  return items;
}

let toastTimer;
function toast(message, kind = "ok") {
  document.querySelector(".toast")?.remove();
  const box = h("div", { class: `toast ${kind}`, role: "status" }, message);
  document.body.append(box);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.remove(), 6000);
}

/**
 * The search an address asks for, with what the panel assumes written out, so
 * the same search always reads the same. It is what a saved search keeps.
 */
const SEARCH_KEYS = ["q", "tag", "tag_mode", "owner", "visibility", "created_from", "created_to", "updated_from", "updated_to"];
function searchParams(search) {
  const given = new URLSearchParams(search);
  const params = new URLSearchParams();
  for (const key of SEARCH_KEYS) for (const value of given.getAll(key)) if (value.trim()) params.append(key, value.trim());
  const sort = given.get("sort") || "updated_at";
  params.set("sort", sort);
  params.set("order", given.get("order") || (sort === "updated_at" ? "desc" : "asc"));
  return params;
}
const searchKey = (search) => searchParams(search).toString();

async function loadSearches() {
  try {
    searches = me.authenticated ? await all("/searches", { sort: "name" }) : [];
  } catch { /* the menu stays as it was */ }
}

const loginHref = () => `/signin?return=${encodeURIComponent(location.pathname + location.search)}`;

// ------------------------------------------------------------------- router

function navigate(href, replace = false) {
  history[replace ? "replaceState" : "pushState"](null, "", href);
  render();
}

addEventListener("popstate", () => render());

document.addEventListener("click", (event) => {
  const anchor = event.target instanceof Element ? event.target.closest("a[data-link]") : null;
  if (!anchor || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(anchor.getAttribute("href"));
});

// A menu closes when the person clicks outside it or presses Esc.
document.addEventListener("click", (event) => {
  for (const menu of document.querySelectorAll("details.menu[open]")) if (!menu.contains(event.target)) menu.open = false;
});
addEventListener("keydown", (event) => {
  if (event.key === "Escape") for (const menu of document.querySelectorAll("details.menu[open]")) menu.open = false;
});

let rendering = 0;

async function render() {
  const turn = ++rendering;
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const bucket = /^\/b\/([^/]+)(\/edit)?$/.exec(path);
  let view;
  if (path === "/") view = location.search ? resultsView : homeView;
  else if (path === "/new") view = () => formView(null);
  else if (path === "/tags") view = tagsView;
  else if (bucket) view = bucket[2] ? () => formView(decodeURIComponent(bucket[1])) : () => bucketView(decodeURIComponent(bucket[1]));
  else view = async () => messageView("Page not found", `The address you opened does not exist on ${LABEL.name}.`);

  let content;
  try {
    content = await view();
  } catch (error) {
    content = messageView("Could not open this page", error.message);
  }
  if (turn !== rendering) return; // the person already went somewhere else
  app.replaceChildren(headerBar(path === "/" && !location.search), content, footerBar());
  scrollTo(0, 0);
}

// ------------------------------------------------------------------- layout

function headerBar(home) {
  const query = new URLSearchParams(location.search).get("q") ?? "";
  return h("header", { class: "top" },
    link("/", { class: "brand", "aria-label": `${LABEL.name}, home` }, logo(), LABEL.name),
    home ? h("span", { class: "grow" }) : searchForm(query, "compact"),
    h("nav", { "aria-label": "Main" },
      searchesMenu(),
      me.can.manage_tags && link("/tags", { class: location.pathname === "/tags" ? "current" : "" }, "Tags"),
      me.can.create && link("/new", { class: "button small" }, "New bucket"),
      me.authenticated
        ? h("span", { class: "who" }, h("span", { class: "email", title: `Access: ${accessLabel()}` }, me.email), h("a", { href: "/signout" }, "Sign out"))
        : h("a", { href: loginHref(), class: "button small quiet" }, "Sign in"),
    ),
  );
}

/** The menu of the bar: the searches the person saved, and the two every person starts with. */
function searchesMenu() {
  const here = location.pathname === "/" && location.search ? searchKey(location.search) : null;
  const item = (href, label) => link(href, { class: searchKey(href.slice(1)) === here ? "current" : "" }, label);
  return h("details", { class: "menu" },
    h("summary", null, "Saved searches"),
    h("div", { class: "menu-list" },
      searches.map((search) => item(`/?${search.query}`, search.name)),
      searches.length === 0 && h("p", { class: "meta" }, me.authenticated
        ? "You have not saved any search yet. Build one with the filters and use “Save this search”."
        : ["To save your searches, ", h("a", { href: loginHref() }, "sign in"), "."]),
      h("hr"),
      item(ALL, "All buckets"),
      me.can.create && item(MINE, "My buckets"),
    ),
  );
}

function footerBar() {
  return h("footer", { class: "bottom" },
    LABEL.footer && h("span", null, LABEL.footer),
    me.authenticated ? `Signed in as ${me.email} (${accessLabel()}).` : "You are seeing public content only.",
    me.profile_url && h("a", { href: me.profile_url, target: "_blank", rel: "noopener" }, "API tokens in Chancela"),
  );
}

function searchForm(query, variant) {
  const input = h("input", { type: "search", name: "q", value: query, placeholder: "Search buckets and files", "aria-label": "Search", autocomplete: "off" });
  return h("form", {
    class: `search ${variant}`, role: "search",
    onsubmit: (event) => {
      event.preventDefault();
      const params = new URLSearchParams(variant === "compact" ? location.search : "");
      params.delete("page");
      if (input.value.trim()) params.set("q", input.value.trim());
      else params.delete("q");
      navigate(params.toString() ? `/?${params}` : ALL);
    },
  }, input, h("button", { type: "submit", class: "button" }, "Search"));
}

function messageView(title, detail, ...extra) {
  document.title = `${title} · ${LABEL.name}`;
  return h("main", { class: "message" }, h("h1", null, title), h("p", null, detail), ...extra, h("p", null, link("/", null, "Back to home")));
}

/** Beside the name of a private tag, for the team: the only people who get to see one. */
const privateMark = (tag) => tag?.visibility === "private" && h("span", { class: "badge", title: "Only the team (staff and administrators) sees this tag" }, "Private");

const tagChip = (name) => link(`/?tag=${encodeURIComponent(name)}`, { class: "chip" }, `#${name}`);

// --------------------------------------------------------------------- home

async function homeView() {
  document.title = LABEL.name;
  const tags = (await api("GET", "/tags", { sort: "count", order: "desc", page_size: 30 })).items.filter((tag) => tag.buckets > 0);
  return h("main", { class: "home" },
    h("h1", null, logo("big"), LABEL.name),
    LABEL.tagline && h("p", { class: "lead" }, LABEL.tagline),
    searchForm("", "hero"),
    searches.length > 0 && h("section", { class: "shortcuts", "aria-label": "Your saved searches" }, searches.map((search) => link(`/?${search.query}`, { class: "chip saved" }, search.name))),
    tags.length > 0 && h("section", { class: "shortcuts", "aria-label": "Topics" }, tags.map((tag) => tagChip(tag.name))),
    h("p", { class: "quiet" }, link(ALL, null, "See all buckets")),
  );
}

// ------------------------------------------------------------------ results

const SORTS = [
  ["updated_at:desc", "Recently updated"],
  ["updated_at:asc", "Least recently updated"],
  ["created_at:desc", "Recently created"],
  ["created_at:asc", "Oldest first"],
  ["title:asc", "Title, A to Z"],
  ["title:desc", "Title, Z to A"],
  ["size:desc", "Largest first"],
  ["size:asc", "Smallest first"],
];

function bucketCard(bucket) {
  return h("article", { class: bucket.image_url ? "card with-image" : "card" },
    bucketImage(bucket),
    h("div", null,
      h("h2", null, link(`/b/${encodeURIComponent(bucket.slug)}`, null, bucket.title), bucket.visibility === "private" && h("span", { class: "badge" }, "Private")),
      bucket.description && h("p", { class: "description" }, bucket.description),
      bucket.tags.length > 0 && h("p", { class: "chips" }, bucket.tags.map(tagChip)),
      h("p", { class: "meta" }, `${bucket.author_email} · updated ${formatDate(bucket.updated_at)} · ${plural(bucket.files_total, "file", "files")}`),
    ),
  );
}

/** "Page 2 of 5", with the links around it. `hrefOf(page)` gives the address of a page. */
function pager(answer, hrefOf, onGo) {
  if (answer.total_pages <= 1) return null;
  const go = (page, label) => page < 1 || page > answer.total_pages
    ? h("span", { class: "button small quiet disabled", "aria-disabled": "true" }, label)
    : onGo
      ? h("button", { type: "button", class: "button small quiet", onclick: () => onGo(page) }, label)
      : link(hrefOf(page), { class: "button small quiet" }, label);
  return h("nav", { class: "pager", "aria-label": "Pages" }, go(answer.page - 1, "Previous"), h("span", null, `Page ${answer.page} of ${answer.total_pages}`), go(answer.page + 1, "Next"));
}

/** What the person typed to find a theme among many, kept while they mark themes. */
let themeFilter = "";

async function resultsView() {
  const params = searchParams(location.search);
  const selected = params.getAll("tag");
  const query = { page: new URLSearchParams(location.search).get("page"), page_size: 10 };
  for (const key of new Set(params.keys())) query[key] = params.getAll(key);
  const [answer, catalog] = await Promise.all([api("GET", "/buckets", query), all("/tags", { sort: "count", order: "desc" })]);
  document.title = `${params.get("q") || "Buckets"} · ${LABEL.name}`;

  /** The address of this search with some parameters changed. */
  const hrefWith = (changes) => {
    const next = new URLSearchParams(location.search);
    next.delete("page");
    for (const [key, value] of Object.entries(changes)) {
      next.delete(key);
      for (const item of Array.isArray(value) ? value : [value]) if (item) next.append(key, item);
    }
    return next.toString() ? `/?${next}` : ALL;
  };

  // Themes: every tag of the catalog the person may see, the marked ones first, then the ones with most buckets.
  const known = new Map(catalog.map((tag) => [tag.name, tag]));
  const themes = [...new Set([...selected, ...known.keys()])];
  const checks = h("div", { class: themes.length > 12 ? "checks scroll" : "checks" }, themes.map((name) => h("label", { class: "check" },
    h("input", { type: "checkbox", name: "tag", value: name, checked: selected.includes(name) }), `#${name}`, privateMark(known.get(name)),
    known.has(name) && h("small", null, known.get(name).buckets.toLocaleString("en-US")))));
  const narrow = () => {
    for (const label of checks.children) {
      const box = label.firstChild;
      label.hidden = !box.checked && !box.value.includes(themeFilter.trim().replace(/^#+/, "").toLowerCase());
    }
  };
  narrow();

  const owner = params.get("owner") ?? "";
  const mine = me.can.create && owner === "me";
  const visibility = params.get("visibility");
  const dates = (legend, from, to, label) => h("fieldset", null, h("legend", null, legend),
    h("div", { class: "dates" },
      h("input", { type: "date", name: from, value: params.get(from) ?? "", "aria-label": `${label} from` }),
      h("input", { type: "date", name: to, value: params.get(to) ?? "", "aria-label": `${label} to` })));

  const filters = h("form", {
    class: "filters",
    onsubmit: (event) => event.preventDefault(),
    onchange: (event) => {
      if (event.target.dataset.local !== undefined) return; // it only narrows the list of themes
      const data = new FormData(event.currentTarget);
      const [sort, order] = String(data.get("sort")).split(":");
      navigate(hrefWith({
        tag: data.getAll("tag"), tag_mode: data.get("tag_mode") === "any" ? "any" : null,
        owner: data.get("mine") ? "me" : String(data.get("owner") ?? "").trim(),
        visibility: me.can.create ? data.get("visibility") : visibility,
        created_from: data.get("created_from"), created_to: data.get("created_to"),
        updated_from: data.get("updated_from"), updated_to: data.get("updated_to"), sort, order,
      }));
    },
  },
    h("label", null, "Sort by", h("select", { name: "sort" }, SORTS.map(([value, label]) => h("option", { value, selected: value === `${params.get("sort")}:${params.get("order")}` }, label)))),
    h("fieldset", null, h("legend", null, "Topics"),
      themes.length === 0 && h("p", { class: "meta" }, "The tag catalog is empty. ", me.can.manage_tags && link("/tags", null, "Create tags")),
      themes.length > 12 && h("input", {
        type: "search", "data-local": true, value: themeFilter, placeholder: "Find a topic", "aria-label": "Find a topic", autocomplete: "off",
        oninput: (event) => {
          themeFilter = event.target.value;
          narrow();
        },
      }),
      checks,
      themes.length > 1 && h("label", { class: "inline" }, "Show buckets with", h("select", { name: "tag_mode" },
        h("option", { value: "all", selected: params.get("tag_mode") !== "any" }, "all checked topics"),
        h("option", { value: "any", selected: params.get("tag_mode") === "any" }, "any of them"))),
    ),
    me.can.create && h("label", null, "Who can see", h("select", { name: "visibility" },
      h("option", { value: "", selected: !visibility }, "Public and private"),
      h("option", { value: "public", selected: visibility === "public" }, "Public only"),
      h("option", { value: "private", selected: visibility === "private" }, "Private only"))),
    h("fieldset", null, h("legend", null, "Author"),
      me.can.create && h("label", { class: "check" }, h("input", { type: "checkbox", name: "mine", checked: mine }), "Only my buckets"),
      h("input", { type: "email", name: "owner", value: mine ? "" : owner, disabled: mine, placeholder: "name@company.com", "aria-label": "Author email" })),
    dates("Created between", "created_from", "created_to", "Created"),
    dates("Updated between", "updated_from", "updated_to", "Updated"),
    link(ALL, { class: "quiet" }, "Clear filters"),
  );

  // What narrows this search, each with a way out.
  const day = (raw) => /^\d{4}-\d{2}-\d{2}$/.test(raw) ? (([year, month, date]) => `${month}/${date}/${year}`)(raw.split("-")) : raw;
  const active = [
    params.get("q") && [`“${params.get("q")}”`, { q: null }],
    ...selected.map((name) => [`#${name}`, { tag: selected.filter((other) => other !== name) }]),
    owner && [owner === "me" ? "My buckets" : `Author: ${owner}`, { owner: null }],
    visibility && [visibility === "private" ? "Private only" : "Public only", { visibility: null }],
    ...[["created_from", "Created since"], ["created_to", "Created until"], ["updated_from", "Updated since"], ["updated_to", "Updated until"]]
      .filter(([name]) => params.get(name)).map(([name, label]) => [`${label} ${day(params.get(name))}`, { [name]: null }]),
  ].filter(Boolean);

  return h("main", { class: "results" },
    h("details", { class: "filter-box", open: matchMedia("(min-width: 860px)").matches }, h("summary", null, "Filters"), filters),
    h("section", { "aria-live": "polite" },
      h("div", { class: "results-head" },
        h("p", { class: "count" }, answer.total === 0 ? "No buckets found" : plural(answer.total, "bucket found", "buckets found")),
        saveSearch(params)),
      active.length > 0 && h("p", { class: "chips active" }, active.map(([label, change]) =>
        link(hrefWith(change), { class: "chip", title: "Remove this filter", "aria-label": `Remove the filter ${label}` }, label, h("span", { "aria-hidden": "true" }, " ×")))),
      answer.total === 0 && h("div", { class: "empty" },
        h("p", null, "Try other words or remove a filter."),
        !me.authenticated && h("p", null, "Private buckets only show up for people who sign in. ", h("a", { href: loginHref() }, "Sign in"))),
      answer.items.map(bucketCard),
      pager(answer, (page) => hrefWith({}).replace(/^\/\?/, `/?page=${page}&`)),
    ),
  );
}

/** Beside the count of a search: the name it was saved with and the way to remove it, or the way to save it. */
function saveSearch(params) {
  if (!me.authenticated) return null;
  const key = params.toString();
  const current = searches.find((search) => searchKey(search.query) === key);
  const changed = async (message) => {
    await loadSearches();
    toast(message);
    render();
  };

  if (current) {
    return h("div", { class: "saved-search" },
      h("span", { class: "badge" }, "Saved search"), h("strong", null, current.name),
      h("button", {
        type: "button", class: "button small danger",
        onclick: async () => {
          if (!confirm(`Remove the saved search "${current.name}"? Buckets are not affected.`)) return;
          try {
            await api("DELETE", `/searches/${current.id}`);
            await changed("Saved search removed.");
          } catch (error) {
            toast(error.message, "error");
          }
        },
      }, "Remove"));
  }

  const name = h("input", { type: "text", required: true, maxlength: 60, list: "search-names", value: params.get("q") ?? "", placeholder: "Search name", "aria-label": "Search name", autocomplete: "off" });
  const open = h("button", {
    type: "button", class: "button small quiet",
    onclick: () => {
      open.hidden = true;
      form.hidden = false;
      name.focus();
      name.select();
    },
  }, "Save this search");
  const form = h("form", {
    class: "save-search", hidden: true,
    onsubmit: async (event) => {
      event.preventDefault();
      const wanted = name.value.trim().replace(/\s+/g, " ");
      const same = searches.find((search) => search.name.toLowerCase() === wanted.toLowerCase());
      if (same && !confirm(`You already have a search named "${same.name}". Replace it with the current filters?`)) return;
      const query = { name: wanted };
      for (const param of new Set(params.keys())) query[param] = params.getAll(param);
      try {
        const saved = await api("POST", "/searches", query);
        await changed(`Search "${saved.name}" saved. It is in the Saved searches menu.`);
      } catch (error) {
        toast(error.message, "error");
      }
    },
  },
    name,
    // The names already used: choosing one replaces that search with the filters of now.
    h("datalist", { id: "search-names" }, searches.map((search) => h("option", { value: search.name }))),
    h("button", { type: "submit", class: "button small" }, "Save"),
    h("button", {
      type: "button", class: "button small quiet",
      onclick: () => {
        form.hidden = true;
        open.hidden = false;
      },
    }, "Cancel"));
  return h("div", { class: "saved-search" }, open, form);
}

function needsRole(title, detail) {
  return messageView(title, detail, !me.authenticated && h("p", null, h("a", { href: loginHref(), class: "button" }, "Sign in")));
}

// ------------------------------------------------------------------- bucket

async function bucketView(slug) {
  let bucket;
  try {
    bucket = await api("GET", `/buckets/${encodeURIComponent(slug)}`);
  } catch (error) {
    if (error.status !== 404) throw error;
    return messageView("Bucket not found", "It does not exist, was removed, or is private.",
      !me.authenticated && h("p", null, "If it is private and yours, sign in to see it. ", h("a", { href: loginHref() }, "Sign in")));
  }
  document.title = `${bucket.title} · ${LABEL.name}`;

  const filesBox = h("div", { class: "files" });
  const summary = h("span", null);
  const state = { page: 1, q: "", sort: "path:asc" };

  async function loadFiles() {
    const [sort, order] = state.sort.split(":");
    let answer;
    try {
      answer = await api("GET", `/buckets/${bucket.id}/files`, { page: state.page, page_size: 25, q: state.q || null, sort, order });
    } catch (error) {
      filesBox.replaceChildren(h("p", { class: "empty" }, error.message));
      return;
    }
    if (answer.items.length === 0 && state.page > 1) {
      state.page = answer.total_pages || 1;
      return loadFiles();
    }
    summary.textContent = state.q ? plural(answer.total, "file found", "files found") : plural(answer.total, "file", "files");
    filesBox.replaceChildren(
      answer.total === 0
        ? h("p", { class: "empty" }, state.q ? "No files with that name." : "This bucket has no files yet.")
        : h("ul", { class: "file-list" }, answer.items.map(fileRow)),
      pager(answer, null, (page) => {
        state.page = page;
        loadFiles();
      }) ?? "",
    );
  }

  function fileRow(file) {
    const folder = file.path.slice(0, file.path.length - file.name.length);
    return h("li", null,
      h("a", { class: "file-name", href: file.url, target: "_blank", rel: "noopener", title: "Open in a new tab" }, folder && h("span", { class: "folder" }, folder), file.name),
      h("span", { class: "meta" }, `${formatSize(file.size)} · ${formatDate(file.created_at)}`),
      h("span", { class: "actions" },
        h("a", { class: "button small quiet", href: `${file.url}?download=1` }, "Download"),
        bucket.can_edit && h("button", {
          type: "button", class: "button small danger",
          onclick: async () => {
            if (!confirm(`Remove the file "${file.path}"? This cannot be undone.`)) return;
            try {
              await api("DELETE", `/buckets/${bucket.id}/files/${file.path.split("/").map(encodeURIComponent).join("/")}`);
              toast("File removed.");
              loadFiles();
            } catch (error) {
              toast(error.message, "error");
            }
          },
        }, "Remove"),
      ),
    );
  }

  let typing;
  const controls = h("div", { class: "file-controls" },
    h("input", {
      type: "search", placeholder: "Filter by name", "aria-label": "Filter files by name",
      oninput: (event) => {
        clearTimeout(typing);
        typing = setTimeout(() => {
          state.q = event.target.value.trim();
          state.page = 1;
          loadFiles();
        }, 250);
      },
    }),
    h("select", {
      "aria-label": "Sort files",
      onchange: (event) => {
        state.sort = event.target.value;
        state.page = 1;
        loadFiles();
      },
    },
      h("option", { value: "path:asc" }, "By folder and name"),
      h("option", { value: "created_at:desc" }, "Newest"),
      h("option", { value: "size:desc" }, "Largest"),
      h("option", { value: "name:asc" }, "Name, A to Z")),
  );

  const facts = h("p", { class: "meta" });
  const describe = () => (facts.textContent = `By ${bucket.author_email} · created ${formatDate(bucket.created_at)} · updated ${formatDate(bucket.updated_at)} · ${formatSize(bucket.files_size)}`);
  describe();

  await loadFiles();
  return h("main", { class: "narrow bucket" },
    h("div", { class: "heading" },
      h("div", { class: "title-row" }, bucketImage(bucket, "large"), h("h1", null, bucket.title, bucket.visibility === "private" && h("span", { class: "badge" }, "Private"))),
      bucket.can_edit && link(`/b/${encodeURIComponent(bucket.slug)}/edit`, { class: "button quiet" }, "Edit"),
    ),
    bucket.description && h("p", { class: "description full" }, bucket.description),
    bucket.tags.length > 0 && h("p", { class: "chips" }, bucket.tags.map(tagChip)),
    facts,
    // A bucket sent from a git vault: what is changed here is replaced the next time the vault sends it.
    bucket.vault && h("p", { class: "meta" }, `Synced by the vault ${bucket.vault}: changes made here are replaced the next time the repository is sent.`),
    bucket.can_edit && uploader(bucket, async () => {
      await loadFiles();
      // The size and the date of the bucket changed with the upload.
      bucket = await api("GET", `/buckets/${bucket.id}`).catch(() => bucket);
      describe();
    }),
    h("section", null, h("div", { class: "heading sub" }, h("h2", null, "Files ", h("small", null, summary)), controls), filesBox),
  );
}

// ------------------------------------------------------------------- upload

/** The files of a drop, with folders opened: each with the path it had inside what was dropped. */
async function droppedFiles(dataTransfer) {
  const entries = [...dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length === 0) return [...dataTransfer.files].map((file) => ({ file, path: file.name }));
  const found = [];
  async function walk(entry, prefix) {
    if (entry.isFile) {
      found.push({ file: await new Promise((resolve, reject) => entry.file(resolve, reject)), path: prefix + entry.name });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (batch.length === 0) break;
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      }
    }
  }
  for (const entry of entries) await walk(entry, "");
  return found;
}

function uploader(bucket, onDone) {
  const folder = h("input", { type: "text", placeholder: "for example: images/2026", "aria-label": "Destination subfolder", maxlength: 200 });
  const picker = h("input", { type: "file", multiple: true, class: "visually-hidden", onchange: () => send([...picker.files].map((file) => ({ file, path: file.name }))) });
  const progress = h("ul", { class: "uploads", "aria-live": "polite" });
  let busy = false;

  function put(item, row) {
    return new Promise((resolve) => {
      const bar = h("progress", { max: 100, value: 0 });
      const status = h("span", { class: "meta" }, "uploading…");
      row.append(bar, status);
      const fail = (message) => {
        bar.remove();
        status.textContent = message;
        status.className = "meta error";
        resolve(false);
      };
      if (item.file.size > MAX_FILE_BYTES) return fail("over the 50 MB limit");
      const request = new XMLHttpRequest();
      request.open("PUT", `/api/v1/buckets/${bucket.id}/files/${item.path.split("/").map(encodeURIComponent).join("/")}`);
      request.setRequestHeader("X-Vault-Request", "1");
      request.setRequestHeader("Content-Type", item.file.type || "application/octet-stream");
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) bar.value = Math.round((event.loaded / event.total) * 100);
      };
      request.onerror = () => fail("connection failed");
      request.onload = () => {
        if (request.status < 300) {
          bar.remove();
          status.textContent = "uploaded";
          status.className = "meta done";
          resolve(true);
        } else {
          let message = "could not upload";
          try {
            message = JSON.parse(request.responseText).message ?? message;
          } catch { /* not JSON: keep the plain message */ }
          fail(message);
        }
      };
      request.send(item.file);
    });
  }

  async function send(items) {
    if (busy || items.length === 0) return;
    busy = true;
    zone.classList.add("busy");
    const base = folder.value.trim().replace(/^\/+|\/+$/g, "");
    const rows = items.map((item) => {
      const path = base ? `${base}/${item.path}` : item.path;
      const row = h("li", null, h("span", { class: "file-name" }, path));
      progress.append(row);
      return { item: { file: item.file, path }, row };
    });
    let sent = 0;
    for (const { item, row } of rows) if (await put(item, row)) sent++;
    busy = false;
    zone.classList.remove("busy");
    picker.value = "";
    toast(sent === rows.length ? `${plural(sent, "file uploaded", "files uploaded")}.` : `${sent} of ${rows.length} files uploaded. See the ones that failed in the list.`, sent === rows.length ? "ok" : "error");
    onDone();
  }

  const zone = h("section", {
    class: "dropzone", "aria-label": "Upload files",
    ondragover: (event) => {
      event.preventDefault();
      zone.classList.add("over");
    },
    ondragleave: () => zone.classList.remove("over"),
    ondrop: async (event) => {
      event.preventDefault();
      zone.classList.remove("over");
      send(await droppedFiles(event.dataTransfer));
    },
  },
    h("p", null, h("strong", null, "Drag files or folders here"), " or ", h("label", { class: "button small" }, "choose from your computer", picker)),
    h("label", { class: "inline" }, "Upload to subfolder (optional)", folder),
    h("p", { class: "meta" }, "Up to 50 MB per file. A file with the same name replaces the previous one."),
    progress,
  );
  return zone;
}

// --------------------------------------------------------- create and edit

async function formView(slug) {
  if (!me.can.create) return needsRole(slug ? "Edit bucket" : "New bucket", "Creating and editing buckets needs writeAll in Chancela, or being an administrator there.");
  const [bucket, catalog] = await Promise.all([slug ? api("GET", `/buckets/${encodeURIComponent(slug)}`) : null, all("/tags", { sort: "name" })]);
  if (bucket && !bucket.can_edit) return messageView("Edit bucket", "Editing buckets needs writeAll in Chancela, or being an administrator there.");
  document.title = `${bucket ? `Edit ${bucket.title}` : "New bucket"} · ${LABEL.name}`;

  const title = h("input", { type: "text", name: "title", required: true, maxlength: 200, value: bucket?.title ?? "", autocomplete: "off" });
  const counter = h("span", { class: "meta" });
  const description = h("textarea", { name: "description", maxlength: 2000, rows: 5, oninput: () => count() }, bucket?.description ?? "");
  const count = () => (counter.textContent = `${description.value.length} of 2000`);
  count();
  const visibility = bucket?.visibility ?? "private";
  const save = h("button", { type: "submit", class: "button" }, bucket ? "Save changes" : "Create bucket");

  // The picture: what the bucket has now, a new one waiting to be sent, or the wish to take it away.
  const image = { current: bucket?.image_url ?? null, picked: null, remove: false };
  const preview = h("span", { class: "image-preview" });
  const removeImage = h("button", { type: "button", class: "button small quiet", onclick: () => {
    image.picked = null;
    image.remove = image.current !== null;
    drawImage();
  } }, "Remove image");
  const imagePicker = h("input", {
    type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/avif", class: "visually-hidden",
    onchange: async () => {
      const [file] = imagePicker.files;
      imagePicker.value = "";
      if (!file) return;
      try {
        image.picked = await smallImage(file);
        image.remove = false;
        drawImage();
      } catch (error) {
        toast(error.message, "error");
      }
    },
  });
  function drawImage() {
    const src = image.picked ? image.picked.preview : image.remove ? null : image.current;
    preview.replaceChildren(src ? h("img", { class: "bucket-image large", src, alt: "Bucket image" }) : h("span", { class: "bucket-image large none", "aria-hidden": "true" }));
    removeImage.hidden = !src;
  }
  drawImage();

  const form = h("form", {
    class: "form",
    onsubmit: async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const tags = data.getAll("tag");
      save.disabled = true;
      try {
        const params = { title: title.value, description: description.value, visibility: data.get("visibility"), tag: tags.length > 0 ? tags : bucket ? [""] : [] };
        const saved = bucket ? await api("PATCH", `/buckets/${bucket.id}`, params) : await api("POST", "/buckets", params);
        let message = bucket ? "Changes saved." : "Bucket created. Now upload the files.";
        let kind = "ok";
        try {
          if (image.picked) await sendImage(saved.id, image.picked.blob);
          else if (image.remove) await api("DELETE", `/buckets/${saved.id}/image`);
        } catch (error) {
          // The bucket itself was saved: say so, and what went wrong with the picture.
          message = `${bucket ? "Changes saved" : "Bucket created"}, but the image was not: ${error.message}`;
          kind = "error";
        }
        toast(message, kind);
        navigate(`/b/${encodeURIComponent(saved.slug)}`);
      } catch (error) {
        save.disabled = false;
        toast(error.message, "error");
      }
    },
  },
    h("label", null, "Title", title),
    h("label", null, h("span", { class: "label-row" }, "Description", counter), description),
    h("fieldset", null, h("legend", null, "Image (optional)"),
      h("div", { class: "image-field" }, preview,
        h("div", null,
          h("p", { class: "meta" }, "A small image to recognize the bucket in listings. PNG, JPEG, WebP or GIF."),
          h("div", { class: "form-actions" }, h("button", { type: "button", class: "button small quiet", onclick: () => imagePicker.click() }, "Choose image"), imagePicker, removeImage)))),
    h("fieldset", null, h("legend", null, "Topics"),
      catalog.length === 0
        ? h("p", { class: "meta" }, "The tag catalog is empty. ", me.can.manage_tags ? link("/tags", null, "Create tags") : "Ask someone with writeAll to create some.")
        : h("div", { class: "checks" }, catalog.map((tag) => h("label", { class: "check" }, h("input", { type: "checkbox", name: "tag", value: tag.name, checked: bucket?.tags.includes(tag.name) }), `#${tag.name}`, privateMark(tag)))),
      catalog.some((tag) => tag.visibility === "private") && h("p", { class: "meta" }, "A private tag only shows up for the team, even on a public bucket.")),
    h("fieldset", null, h("legend", null, "Who can see"),
      h("label", { class: "radio" }, h("input", { type: "radio", name: "visibility", value: "private", checked: visibility === "private" }), h("span", null, h("strong", null, "Private"), " Only the team: whoever has readAll or writeAll, and the administrators.")),
      h("label", { class: "radio" }, h("input", { type: "radio", name: "visibility", value: "public", checked: visibility === "public" }), h("span", null, h("strong", null, "Public"), " Anyone, even without signing in."))),
    h("div", { class: "form-actions" }, save, link(bucket ? `/b/${encodeURIComponent(bucket.slug)}` : MINE, { class: "button quiet" }, "Cancel")),
  );

  return h("main", { class: "narrow" },
    h("h1", null, bucket ? "Edit bucket" : "New bucket"),
    form,
    bucket && h("section", { class: "danger-zone" },
      h("h2", null, "Remove bucket"),
      h("p", null, `Deletes the bucket and its ${plural(bucket.files_total, "file", "files")} for good. There is no trash.`),
      h("button", {
        type: "button", class: "button danger",
        onclick: async () => {
          if (!confirm(`Remove "${bucket.title}" and all its files? This cannot be undone.`)) return;
          try {
            await api("DELETE", `/buckets/${bucket.id}`);
            toast("Bucket removed.");
            navigate(MINE);
          } catch (error) {
            toast(error.message, "error");
          }
        },
      }, "Remove this bucket")),
  );
}

// --------------------------------------------------------------------- tags

async function tagsView() {
  if (!me.can.manage_tags) return needsRole("Tags", "Changing the tag catalog needs writeAll in Chancela, or being an administrator there.");
  const tags = await all("/tags", { sort: "name" });
  document.title = `Tags · ${LABEL.name}`;
  const input = h("input", { type: "text", name: "name", required: true, maxlength: 41, placeholder: "for example: technology", "aria-label": "Name of the new tag", autocomplete: "off" });
  const visibility = h("select", { "aria-label": "Who can see the new tag" }, h("option", { value: "public" }, "Public"), h("option", { value: "private" }, "Private"));
  return h("main", { class: "narrow" },
    h("h1", null, "Tag catalog"),
    h("p", { class: "meta" }, "Tags classify buckets by topic. Use one word, without spaces: letters, numbers, hyphen, period or +."),
    h("p", { class: "meta" }, "A public tag shows up for anyone. A private tag only shows up for the team (staff and administrators): outsiders do not see it in the catalog, in the filters or on buckets."),
    h("form", {
      class: "add-tag",
      onsubmit: async (event) => {
        event.preventDefault();
        try {
          const answer = await api("POST", `/tags/${encodeURIComponent(input.value.trim())}`, { visibility: visibility.value });
          toast(answer.created ? `Tag #${answer.name} created.` : `The tag #${answer.name} already existed.`);
          render();
        } catch (error) {
          toast(error.message, "error");
        }
      },
    }, input, visibility, h("button", { type: "submit", class: "button" }, "Add tag")),
    tags.length === 0
      ? h("p", { class: "empty" }, "No tags yet. Create the first one above.")
      : h("ul", { class: "file-list" }, tags.map((tag) => h("li", null,
        h("span", { class: "file-name" }, link(`/?tag=${encodeURIComponent(tag.name)}`, null, `#${tag.name}`), privateMark(tag)),
        h("span", { class: "meta" }, plural(tag.buckets, "bucket", "buckets")),
        h("span", { class: "actions" },
          h("button", {
            type: "button", class: "button small quiet",
            onclick: async () => {
              const next = tag.visibility === "private" ? "public" : "private";
              const used = tag.buckets > 0 ? ` It is on ${plural(tag.buckets, "bucket", "buckets")}.` : "";
              if (next === "public" && !confirm(`Make the tag #${tag.name} public? Anyone will be able to see it.${used}`)) return;
              try {
                await api("PATCH", `/tags/${encodeURIComponent(tag.name)}`, { visibility: next });
                toast(next === "private" ? `The tag #${tag.name} is now private: only the team sees it.` : `The tag #${tag.name} is now public.`);
                render();
              } catch (error) {
                toast(error.message, "error");
              }
            },
          }, tag.visibility === "private" ? "Make public" : "Make private"),
          h("button", {
            type: "button", class: "button small danger",
            onclick: async () => {
              const warning = tag.buckets > 0 ? ` It will be removed from ${plural(tag.buckets, "bucket", "buckets")}.` : "";
              if (!confirm(`Remove the tag #${tag.name}?${warning}`)) return;
              try {
                await api("DELETE", `/tags/${encodeURIComponent(tag.name)}`);
                toast("Tag removed.");
                render();
              } catch (error) {
                toast(error.message, "error");
              }
            },
          }, "Remove"))))),
  );
}

// -------------------------------------------------------------------- start

try {
  me = await api("GET", "/me");
} catch { /* the panel still works for public reading */ }
await loadSearches();
render();
