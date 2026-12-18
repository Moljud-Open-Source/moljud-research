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
let me = { authenticated: false, email: null, role: null, can: { create: false, manage_tags: false, see_all: false } };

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

const formatDate = (iso) => new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString("pt-BR", { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

/** The small picture of a bucket, or nothing when it has none. It only decorates: the title beside it says what the bucket is. */
const bucketImage = (bucket, size = "") => bucket.image_url && h("img", { class: `bucket-image ${size}`, src: bucket.image_url, alt: "", loading: "lazy" });

/** A picture chosen by the person, reduced to a small square-ish one before it is sent. */
async function smallImage(file, side = 256) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Não foi possível ler esta imagem. Use PNG, JPEG, WebP ou GIF.");
  }
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = h("canvas", { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // A browser that cannot write WebP answers with PNG, which the research accepts too.
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.85));
  if (!blob) throw new Error("Não foi possível preparar esta imagem.");
  // The preview goes as a data address: the panel's policy lets pictures come only from the research itself or from data.
  return { blob, preview: canvas.toDataURL("image/png") };
}

async function sendImage(bucketId, blob) {
  const response = await fetch(apiUrl(`/buckets/${bucketId}/image`), { method: "PUT", headers: { "X-Vault-Request": "1", "Content-Type": blob.type }, credentials: "same-origin", body: blob });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Não foi possível enviar a imagem.");
}

const plural = (count, one, many) => `${count.toLocaleString("pt-BR")} ${count === 1 ? one : many}`;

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
    throw Object.assign(new Error(`Sem conexão com o ${LABEL.name}. Verifique a internet e tente de novo.`), { status: 0 });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(data?.message ?? "Algo deu errado. Tente de novo."), { status: response.status, code: data?.error });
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

const loginHref = () => `/entrar?voltar=${encodeURIComponent(location.pathname + location.search)}`;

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
  // The old screen of "my buckets" is now a search like any other.
  if (path === "/meus") return navigate(me.can.see_all ? ALL : MINE, true);
  const bucket = /^\/b\/([^/]+)(\/editar)?$/.exec(path);
  let view;
  if (path === "/") view = location.search ? resultsView : homeView;
  else if (path === "/novo") view = () => formView(null);
  else if (path === "/tags") view = tagsView;
  else if (bucket) view = bucket[2] ? () => formView(decodeURIComponent(bucket[1])) : () => bucketView(decodeURIComponent(bucket[1]));
  else view = async () => messageView("Página não encontrada", `O endereço que você abriu não existe no ${LABEL.name}.`);

  let content;
  try {
    content = await view();
  } catch (error) {
    content = messageView("Não foi possível abrir esta página", error.message);
  }
  if (turn !== rendering) return; // the person already went somewhere else
  app.replaceChildren(headerBar(path === "/" && !location.search), content, footerBar());
  scrollTo(0, 0);
}

// ------------------------------------------------------------------- layout

function headerBar(home) {
  const query = new URLSearchParams(location.search).get("q") ?? "";
  return h("header", { class: "top" },
    link("/", { class: "brand", "aria-label": `${LABEL.name}, página inicial` }, logo(), LABEL.name),
    home ? h("span", { class: "grow" }) : searchForm(query, "compact"),
    h("nav", { "aria-label": "Principal" },
      searchesMenu(),
      me.can.manage_tags && link("/tags", { class: location.pathname === "/tags" ? "current" : "" }, "Tags"),
      me.can.create && link("/novo", { class: "button small" }, "Novo bucket"),
      me.authenticated
        ? h("span", { class: "who" }, h("span", { class: "email", title: `Perfil: ${me.role}` }, me.email), h("a", { href: "/sair" }, "Sair"))
        : h("a", { href: loginHref(), class: "button small quiet" }, "Entrar"),
    ),
  );
}

/** The menu of the bar: the searches the person saved, and the two every person starts with. */
function searchesMenu() {
  const here = location.pathname === "/" && location.search ? searchKey(location.search) : null;
  const item = (href, label) => link(href, { class: searchKey(href.slice(1)) === here ? "current" : "" }, label);
  return h("details", { class: "menu" },
    h("summary", null, "Buscas customizadas"),
    h("div", { class: "menu-list" },
      searches.map((search) => item(`/?${search.query}`, search.name)),
      searches.length === 0 && h("p", { class: "meta" }, me.authenticated
        ? "Você ainda não salvou nenhuma busca. Monte uma com os filtros e use “Salvar esta busca”."
        : ["Para salvar as suas buscas, ", h("a", { href: loginHref() }, "entre"), "."]),
      h("hr"),
      item(ALL, "Todos os buckets"),
      me.can.create && item(MINE, "Meus buckets"),
    ),
  );
}

function footerBar() {
  return h("footer", { class: "bottom" },
    LABEL.footer && h("span", null, LABEL.footer),
    me.authenticated ? `Você entrou como ${me.email} (${me.role}).` : "Você está vendo apenas o conteúdo público.",
    me.profile_url && h("a", { href: me.profile_url, target: "_blank", rel: "noopener" }, "Tokens de API no Chancela"),
  );
}

function searchForm(query, variant) {
  const input = h("input", { type: "search", name: "q", value: query, placeholder: "Pesquisar buckets e arquivos", "aria-label": "Pesquisar", autocomplete: "off" });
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
  }, input, h("button", { type: "submit", class: "button" }, "Pesquisar"));
}

function messageView(title, detail, ...extra) {
  document.title = `${title} · ${LABEL.name}`;
  return h("main", { class: "message" }, h("h1", null, title), h("p", null, detail), ...extra, h("p", null, link("/", null, "Voltar ao início")));
}

/** Beside the name of a private tag, for the team: the only people who get to see one. */
const privateMark = (tag) => tag?.visibility === "private" && h("span", { class: "badge", title: "Só a equipe (funcionários e administradores) vê esta tag" }, "Privada");

const tagChip = (name) => link(`/?tag=${encodeURIComponent(name)}`, { class: "chip" }, `#${name}`);

// --------------------------------------------------------------------- home

async function homeView() {
  document.title = LABEL.name;
  const tags = (await api("GET", "/tags", { sort: "count", order: "desc", page_size: 30 })).items.filter((tag) => tag.buckets > 0);
  return h("main", { class: "home" },
    h("h1", null, logo("big"), LABEL.name),
    LABEL.tagline && h("p", { class: "lead" }, LABEL.tagline),
    searchForm("", "hero"),
    searches.length > 0 && h("section", { class: "shortcuts", "aria-label": "Suas buscas customizadas" }, searches.map((search) => link(`/?${search.query}`, { class: "chip saved" }, search.name))),
    tags.length > 0 && h("section", { class: "shortcuts", "aria-label": "Temas" }, tags.map((tag) => tagChip(tag.name))),
    h("p", { class: "quiet" }, link(ALL, null, "Ver todos os buckets")),
  );
}

// ------------------------------------------------------------------ results

const SORTS = [
  ["updated_at:desc", "Atualizados recentemente"],
  ["updated_at:asc", "Atualizados há mais tempo"],
  ["created_at:desc", "Criados recentemente"],
  ["created_at:asc", "Mais antigos primeiro"],
  ["title:asc", "Título, de A a Z"],
  ["title:desc", "Título, de Z a A"],
  ["size:desc", "Maiores primeiro"],
  ["size:asc", "Menores primeiro"],
];

function bucketCard(bucket) {
  return h("article", { class: bucket.image_url ? "card with-image" : "card" },
    bucketImage(bucket),
    h("div", null,
      h("h2", null, link(`/b/${encodeURIComponent(bucket.slug)}`, null, bucket.title), bucket.visibility === "private" && h("span", { class: "badge" }, "Privado")),
      bucket.description && h("p", { class: "description" }, bucket.description),
      bucket.tags.length > 0 && h("p", { class: "chips" }, bucket.tags.map(tagChip)),
      h("p", { class: "meta" }, `${bucket.author_email} · atualizado em ${formatDate(bucket.updated_at)} · ${plural(bucket.files_total, "arquivo", "arquivos")}`),
    ),
  );
}

/** "Página 2 de 5", with the links around it. `hrefOf(page)` gives the address of a page. */
function pager(answer, hrefOf, onGo) {
  if (answer.total_pages <= 1) return null;
  const go = (page, label) => page < 1 || page > answer.total_pages
    ? h("span", { class: "button small quiet disabled", "aria-disabled": "true" }, label)
    : onGo
      ? h("button", { type: "button", class: "button small quiet", onclick: () => onGo(page) }, label)
      : link(hrefOf(page), { class: "button small quiet" }, label);
  return h("nav", { class: "pager", "aria-label": "Páginas" }, go(answer.page - 1, "Anterior"), h("span", null, `Página ${answer.page} de ${answer.total_pages}`), go(answer.page + 1, "Próxima"));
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
    known.has(name) && h("small", null, known.get(name).buckets.toLocaleString("pt-BR")))));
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
      h("input", { type: "date", name: from, value: params.get(from) ?? "", "aria-label": `${label} a partir de` }),
      h("input", { type: "date", name: to, value: params.get(to) ?? "", "aria-label": `${label} até` })));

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
    h("label", null, "Ordenar por", h("select", { name: "sort" }, SORTS.map(([value, label]) => h("option", { value, selected: value === `${params.get("sort")}:${params.get("order")}` }, label)))),
    h("fieldset", null, h("legend", null, "Temas"),
      themes.length === 0 && h("p", { class: "meta" }, "O catálogo de tags está vazio. ", me.can.manage_tags && link("/tags", null, "Criar tags")),
      themes.length > 12 && h("input", {
        type: "search", "data-local": true, value: themeFilter, placeholder: "Encontrar um tema", "aria-label": "Encontrar um tema", autocomplete: "off",
        oninput: (event) => {
          themeFilter = event.target.value;
          narrow();
        },
      }),
      checks,
      themes.length > 1 && h("label", { class: "inline" }, "Mostrar buckets com", h("select", { name: "tag_mode" },
        h("option", { value: "all", selected: params.get("tag_mode") !== "any" }, "todos os temas marcados"),
        h("option", { value: "any", selected: params.get("tag_mode") === "any" }, "qualquer um deles"))),
    ),
    me.can.create && h("label", null, "Quem pode ver", h("select", { name: "visibility" },
      h("option", { value: "", selected: !visibility }, "Públicos e privados"),
      h("option", { value: "public", selected: visibility === "public" }, "Só os públicos"),
      h("option", { value: "private", selected: visibility === "private" }, "Só os privados"))),
    h("fieldset", null, h("legend", null, "Autor"),
      me.can.create && h("label", { class: "check" }, h("input", { type: "checkbox", name: "mine", checked: mine }), "Só os meus buckets"),
      h("input", { type: "email", name: "owner", value: mine ? "" : owner, disabled: mine, placeholder: "nome@empresa.com", "aria-label": "E-mail do autor" })),
    dates("Criado entre", "created_from", "created_to", "Criado"),
    dates("Atualizado entre", "updated_from", "updated_to", "Atualizado"),
    link(ALL, { class: "quiet" }, "Limpar filtros"),
  );

  // What narrows this search, each with a way out.
  const day = (raw) => /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw.split("-").reverse().join("/") : raw;
  const active = [
    params.get("q") && [`“${params.get("q")}”`, { q: null }],
    ...selected.map((name) => [`#${name}`, { tag: selected.filter((other) => other !== name) }]),
    owner && [owner === "me" ? "Meus buckets" : `Autor: ${owner}`, { owner: null }],
    visibility && [visibility === "private" ? "Só os privados" : "Só os públicos", { visibility: null }],
    ...[["created_from", "Criado desde"], ["created_to", "Criado até"], ["updated_from", "Atualizado desde"], ["updated_to", "Atualizado até"]]
      .filter(([name]) => params.get(name)).map(([name, label]) => [`${label} ${day(params.get(name))}`, { [name]: null }]),
  ].filter(Boolean);

  return h("main", { class: "results" },
    h("details", { class: "filter-box", open: matchMedia("(min-width: 860px)").matches }, h("summary", null, "Filtros"), filters),
    h("section", { "aria-live": "polite" },
      h("div", { class: "results-head" },
        h("p", { class: "count" }, answer.total === 0 ? "Nenhum bucket encontrado" : plural(answer.total, "bucket encontrado", "buckets encontrados")),
        saveSearch(params)),
      active.length > 0 && h("p", { class: "chips active" }, active.map(([label, change]) =>
        link(hrefWith(change), { class: "chip", title: "Tirar este filtro", "aria-label": `Tirar o filtro ${label}` }, label, h("span", { "aria-hidden": "true" }, " ×")))),
      answer.total === 0 && h("div", { class: "empty" },
        h("p", null, "Tente outras palavras ou remova algum filtro."),
        !me.authenticated && h("p", null, "Buckets privados só aparecem para quem entra. ", h("a", { href: loginHref() }, "Entrar"))),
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
      h("span", { class: "badge" }, "Busca customizada"), h("strong", null, current.name),
      h("button", {
        type: "button", class: "button small danger",
        onclick: async () => {
          if (!confirm(`Remover a busca customizada "${current.name}"? Os buckets não são afetados.`)) return;
          try {
            await api("DELETE", `/searches/${current.id}`);
            await changed("Busca customizada removida.");
          } catch (error) {
            toast(error.message, "error");
          }
        },
      }, "Remover"));
  }

  const name = h("input", { type: "text", required: true, maxlength: 60, list: "search-names", value: params.get("q") ?? "", placeholder: "Nome da busca", "aria-label": "Nome da busca", autocomplete: "off" });
  const open = h("button", {
    type: "button", class: "button small quiet",
    onclick: () => {
      open.hidden = true;
      form.hidden = false;
      name.focus();
      name.select();
    },
  }, "Salvar esta busca");
  const form = h("form", {
    class: "save-search", hidden: true,
    onsubmit: async (event) => {
      event.preventDefault();
      const wanted = name.value.trim().replace(/\s+/g, " ");
      const same = searches.find((search) => search.name.toLowerCase() === wanted.toLowerCase());
      if (same && !confirm(`Você já tem uma busca chamada "${same.name}". Trocar pelos filtros de agora?`)) return;
      const query = { name: wanted };
      for (const param of new Set(params.keys())) query[param] = params.getAll(param);
      try {
        const saved = await api("POST", "/searches", query);
        await changed(`Busca "${saved.name}" salva. Ela fica no menu Buscas customizadas.`);
      } catch (error) {
        toast(error.message, "error");
      }
    },
  },
    name,
    // The names already used: choosing one replaces that search with the filters of now.
    h("datalist", { id: "search-names" }, searches.map((search) => h("option", { value: search.name }))),
    h("button", { type: "submit", class: "button small" }, "Salvar"),
    h("button", {
      type: "button", class: "button small quiet",
      onclick: () => {
        form.hidden = true;
        open.hidden = false;
      },
    }, "Cancelar"));
  return h("div", { class: "saved-search" }, open, form);
}

function needsRole(title, detail) {
  return messageView(title, detail, !me.authenticated && h("p", null, h("a", { href: loginHref(), class: "button" }, "Entrar")));
}

// ------------------------------------------------------------------- bucket

async function bucketView(slug) {
  let bucket;
  try {
    bucket = await api("GET", `/buckets/${encodeURIComponent(slug)}`);
  } catch (error) {
    if (error.status !== 404) throw error;
    return messageView("Bucket não encontrado", "Ele não existe, foi removido ou é privado.",
      !me.authenticated && h("p", null, "Se ele for privado e seu, entre para ver. ", h("a", { href: loginHref() }, "Entrar")));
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
    summary.textContent = state.q ? plural(answer.total, "arquivo encontrado", "arquivos encontrados") : plural(answer.total, "arquivo", "arquivos");
    filesBox.replaceChildren(
      answer.total === 0
        ? h("p", { class: "empty" }, state.q ? "Nenhum arquivo com esse nome." : "Este bucket ainda não tem arquivos.")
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
      h("a", { class: "file-name", href: file.url, target: "_blank", rel: "noopener", title: "Abrir em outra aba" }, folder && h("span", { class: "folder" }, folder), file.name),
      h("span", { class: "meta" }, `${formatSize(file.size)} · ${formatDate(file.created_at)}`),
      h("span", { class: "actions" },
        h("a", { class: "button small quiet", href: `${file.url}?download=1` }, "Baixar"),
        bucket.can_edit && h("button", {
          type: "button", class: "button small danger",
          onclick: async () => {
            if (!confirm(`Remover o arquivo "${file.path}"? Isto não pode ser desfeito.`)) return;
            try {
              await api("DELETE", `/buckets/${bucket.id}/files/${file.path.split("/").map(encodeURIComponent).join("/")}`);
              toast("Arquivo removido.");
              loadFiles();
            } catch (error) {
              toast(error.message, "error");
            }
          },
        }, "Remover"),
      ),
    );
  }

  let typing;
  const controls = h("div", { class: "file-controls" },
    h("input", {
      type: "search", placeholder: "Filtrar por nome", "aria-label": "Filtrar arquivos por nome",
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
      "aria-label": "Ordenar arquivos",
      onchange: (event) => {
        state.sort = event.target.value;
        state.page = 1;
        loadFiles();
      },
    },
      h("option", { value: "path:asc" }, "Por pasta e nome"),
      h("option", { value: "created_at:desc" }, "Mais recentes"),
      h("option", { value: "size:desc" }, "Maiores"),
      h("option", { value: "name:asc" }, "Nome, de A a Z")),
  );

  const facts = h("p", { class: "meta" });
  const describe = () => (facts.textContent = `Por ${bucket.author_email} · criado em ${formatDate(bucket.created_at)} · atualizado em ${formatDate(bucket.updated_at)} · ${formatSize(bucket.files_size)}`);
  describe();

  await loadFiles();
  return h("main", { class: "narrow bucket" },
    h("div", { class: "heading" },
      h("div", { class: "title-row" }, bucketImage(bucket, "large"), h("h1", null, bucket.title, bucket.visibility === "private" && h("span", { class: "badge" }, "Privado"))),
      bucket.can_edit && link(`/b/${encodeURIComponent(bucket.slug)}/editar`, { class: "button quiet" }, "Editar"),
    ),
    bucket.description && h("p", { class: "description full" }, bucket.description),
    bucket.tags.length > 0 && h("p", { class: "chips" }, bucket.tags.map(tagChip)),
    facts,
    // A bucket sent from a git vault: what is changed here is replaced the next time the vault sends it.
    bucket.vault && h("p", { class: "meta" }, `Sincronizado pelo vault ${bucket.vault}: o que for alterado aqui é substituído no próximo envio do repositório.`),
    bucket.can_edit && uploader(bucket, async () => {
      await loadFiles();
      // The size and the date of the bucket changed with the upload.
      bucket = await api("GET", `/buckets/${bucket.id}`).catch(() => bucket);
      describe();
    }),
    h("section", null, h("div", { class: "heading sub" }, h("h2", null, "Arquivos ", h("small", null, summary)), controls), filesBox),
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
  const folder = h("input", { type: "text", placeholder: "por exemplo: imagens/2026", "aria-label": "Subpasta de destino", maxlength: 200 });
  const picker = h("input", { type: "file", multiple: true, class: "visually-hidden", onchange: () => send([...picker.files].map((file) => ({ file, path: file.name }))) });
  const progress = h("ul", { class: "uploads", "aria-live": "polite" });
  let busy = false;

  function put(item, row) {
    return new Promise((resolve) => {
      const bar = h("progress", { max: 100, value: 0 });
      const status = h("span", { class: "meta" }, "enviando…");
      row.append(bar, status);
      const fail = (message) => {
        bar.remove();
        status.textContent = message;
        status.className = "meta error";
        resolve(false);
      };
      if (item.file.size > MAX_FILE_BYTES) return fail("passa do limite de 50 MB");
      const request = new XMLHttpRequest();
      request.open("PUT", `/api/v1/buckets/${bucket.id}/files/${item.path.split("/").map(encodeURIComponent).join("/")}`);
      request.setRequestHeader("X-Vault-Request", "1");
      request.setRequestHeader("Content-Type", item.file.type || "application/octet-stream");
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) bar.value = Math.round((event.loaded / event.total) * 100);
      };
      request.onerror = () => fail("falha de conexão");
      request.onload = () => {
        if (request.status < 300) {
          bar.remove();
          status.textContent = "enviado";
          status.className = "meta done";
          resolve(true);
        } else {
          let message = "não foi possível enviar";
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
    toast(sent === rows.length ? `${plural(sent, "arquivo enviado", "arquivos enviados")}.` : `${sent} de ${rows.length} arquivos enviados. Veja os que falharam na lista.`, sent === rows.length ? "ok" : "error");
    onDone();
  }

  const zone = h("section", {
    class: "dropzone", "aria-label": "Enviar arquivos",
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
    h("p", null, h("strong", null, "Arraste arquivos ou pastas para cá"), " ou ", h("label", { class: "button small" }, "escolha no computador", picker)),
    h("label", { class: "inline" }, "Enviar para a subpasta (opcional)", folder),
    h("p", { class: "meta" }, "Até 50 MB por arquivo. Um arquivo com o mesmo nome substitui o anterior."),
    progress,
  );
  return zone;
}

// --------------------------------------------------------- create and edit

async function formView(slug) {
  if (!me.can.create) return needsRole(slug ? "Editar bucket" : "Novo bucket", "Só funcionários e administradores criam e editam buckets.");
  const [bucket, catalog] = await Promise.all([slug ? api("GET", `/buckets/${encodeURIComponent(slug)}`) : null, all("/tags", { sort: "name" })]);
  if (bucket && !bucket.can_edit) return messageView("Editar bucket", "Você só pode editar os seus próprios buckets.");
  document.title = `${bucket ? `Editar ${bucket.title}` : "Novo bucket"} · ${LABEL.name}`;

  const title = h("input", { type: "text", name: "title", required: true, maxlength: 200, value: bucket?.title ?? "", autocomplete: "off" });
  const counter = h("span", { class: "meta" });
  const description = h("textarea", { name: "description", maxlength: 2000, rows: 5, oninput: () => count() }, bucket?.description ?? "");
  const count = () => (counter.textContent = `${description.value.length} de 2000`);
  count();
  const visibility = bucket?.visibility ?? "private";
  const save = h("button", { type: "submit", class: "button" }, bucket ? "Salvar alterações" : "Criar bucket");

  // The picture: what the bucket has now, a new one waiting to be sent, or the wish to take it away.
  const image = { current: bucket?.image_url ?? null, picked: null, remove: false };
  const preview = h("span", { class: "image-preview" });
  const removeImage = h("button", { type: "button", class: "button small quiet", onclick: () => {
    image.picked = null;
    image.remove = image.current !== null;
    drawImage();
  } }, "Tirar imagem");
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
    preview.replaceChildren(src ? h("img", { class: "bucket-image large", src, alt: "Imagem do bucket" }) : h("span", { class: "bucket-image large none", "aria-hidden": "true" }));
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
        let message = bucket ? "Alterações salvas." : "Bucket criado. Agora envie os arquivos.";
        let kind = "ok";
        try {
          if (image.picked) await sendImage(saved.id, image.picked.blob);
          else if (image.remove) await api("DELETE", `/buckets/${saved.id}/image`);
        } catch (error) {
          // The bucket itself was saved: say so, and what went wrong with the picture.
          message = `${bucket ? "Alterações salvas" : "Bucket criado"}, mas a imagem não: ${error.message}`;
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
    h("label", null, "Título", title),
    h("label", null, h("span", { class: "label-row" }, "Descrição", counter), description),
    h("fieldset", null, h("legend", null, "Imagem (opcional)"),
      h("div", { class: "image-field" }, preview,
        h("div", null,
          h("p", { class: "meta" }, "Uma imagem pequena para reconhecer o bucket nas listagens. PNG, JPEG, WebP ou GIF."),
          h("div", { class: "form-actions" }, h("button", { type: "button", class: "button small quiet", onclick: () => imagePicker.click() }, "Escolher imagem"), imagePicker, removeImage)))),
    h("fieldset", null, h("legend", null, "Temas"),
      catalog.length === 0
        ? h("p", { class: "meta" }, "O catálogo de tags está vazio. ", me.can.manage_tags ? link("/tags", null, "Criar tags") : "Peça a um administrador para criar.")
        : h("div", { class: "checks" }, catalog.map((tag) => h("label", { class: "check" }, h("input", { type: "checkbox", name: "tag", value: tag.name, checked: bucket?.tags.includes(tag.name) }), `#${tag.name}`, privateMark(tag)))),
      catalog.some((tag) => tag.visibility === "private") && h("p", { class: "meta" }, "Uma tag privada só aparece para a equipe, mesmo em um bucket público.")),
    h("fieldset", null, h("legend", null, "Quem pode ver"),
      h("label", { class: "radio" }, h("input", { type: "radio", name: "visibility", value: "private", checked: visibility === "private" }), h("span", null, h("strong", null, "Privado"), " Só você e os administradores.")),
      h("label", { class: "radio" }, h("input", { type: "radio", name: "visibility", value: "public", checked: visibility === "public" }), h("span", null, h("strong", null, "Público"), " Qualquer pessoa, mesmo sem entrar."))),
    h("div", { class: "form-actions" }, save, link(bucket ? `/b/${encodeURIComponent(bucket.slug)}` : MINE, { class: "button quiet" }, "Cancelar")),
  );

  return h("main", { class: "narrow" },
    h("h1", null, bucket ? "Editar bucket" : "Novo bucket"),
    form,
    bucket && h("section", { class: "danger-zone" },
      h("h2", null, "Remover bucket"),
      h("p", null, `Apaga o bucket e ${plural(bucket.files_total, "arquivo", "arquivos")} em definitivo. Não há lixeira.`),
      h("button", {
        type: "button", class: "button danger",
        onclick: async () => {
          if (!confirm(`Remover "${bucket.title}" e todos os seus arquivos? Isto não pode ser desfeito.`)) return;
          try {
            await api("DELETE", `/buckets/${bucket.id}`);
            toast("Bucket removido.");
            navigate(MINE);
          } catch (error) {
            toast(error.message, "error");
          }
        },
      }, "Remover este bucket")),
  );
}

// --------------------------------------------------------------------- tags

async function tagsView() {
  if (!me.can.manage_tags) return needsRole("Tags", "Só administradores mantêm o catálogo de tags.");
  const tags = await all("/tags", { sort: "name" });
  document.title = `Tags · ${LABEL.name}`;
  const input = h("input", { type: "text", name: "name", required: true, maxlength: 41, placeholder: "por exemplo: tecnologia", "aria-label": "Nome da nova tag", autocomplete: "off" });
  const visibility = h("select", { "aria-label": "Quem pode ver a nova tag" }, h("option", { value: "public" }, "Pública"), h("option", { value: "private" }, "Privada"));
  return h("main", { class: "narrow" },
    h("h1", null, "Catálogo de tags"),
    h("p", { class: "meta" }, "As tags classificam os buckets por tema. Use uma palavra, sem espaços: letras, números, hífen, ponto ou +."),
    h("p", { class: "meta" }, "Uma tag pública aparece para qualquer pessoa. Uma tag privada só aparece para a equipe (funcionários e administradores): quem é de fora não a vê no catálogo, nos filtros nem nos buckets."),
    h("form", {
      class: "add-tag",
      onsubmit: async (event) => {
        event.preventDefault();
        try {
          const answer = await api("POST", `/tags/${encodeURIComponent(input.value.trim())}`, { visibility: visibility.value });
          toast(answer.created ? `Tag #${answer.name} criada.` : `A tag #${answer.name} já existia.`);
          render();
        } catch (error) {
          toast(error.message, "error");
        }
      },
    }, input, visibility, h("button", { type: "submit", class: "button" }, "Adicionar tag")),
    tags.length === 0
      ? h("p", { class: "empty" }, "Nenhuma tag ainda. Crie a primeira acima.")
      : h("ul", { class: "file-list" }, tags.map((tag) => h("li", null,
        h("span", { class: "file-name" }, link(`/?tag=${encodeURIComponent(tag.name)}`, null, `#${tag.name}`), privateMark(tag)),
        h("span", { class: "meta" }, plural(tag.buckets, "bucket", "buckets")),
        h("span", { class: "actions" },
          h("button", {
            type: "button", class: "button small quiet",
            onclick: async () => {
              const next = tag.visibility === "private" ? "public" : "private";
              const used = tag.buckets > 0 ? ` Ela está em ${plural(tag.buckets, "bucket", "buckets")}.` : "";
              if (next === "public" && !confirm(`Tornar a tag #${tag.name} pública? Qualquer pessoa passa a vê-la.${used}`)) return;
              try {
                await api("PATCH", `/tags/${encodeURIComponent(tag.name)}`, { visibility: next });
                toast(next === "private" ? `A tag #${tag.name} agora é privada: só a equipe a vê.` : `A tag #${tag.name} agora é pública.`);
                render();
              } catch (error) {
                toast(error.message, "error");
              }
            },
          }, tag.visibility === "private" ? "Tornar pública" : "Tornar privada"),
          h("button", {
            type: "button", class: "button small danger",
            onclick: async () => {
              const warning = tag.buckets > 0 ? ` Ela será tirada de ${plural(tag.buckets, "bucket", "buckets")}.` : "";
              if (!confirm(`Remover a tag #${tag.name}?${warning}`)) return;
              try {
                await api("DELETE", `/tags/${encodeURIComponent(tag.name)}`);
                toast("Tag removida.");
                render();
              } catch (error) {
                toast(error.message, "error");
              }
            },
          }, "Remover"))))),
  );
}

// -------------------------------------------------------------------- start

try {
  me = await api("GET", "/me");
} catch { /* the panel still works for public reading */ }
await loadSearches();
render();
