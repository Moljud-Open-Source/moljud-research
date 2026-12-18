// Answers of the API: JSON, one error format, one pagination format.

/** An error the API answers with: `{ "error": code, "message": ... }`. Throw it anywhere inside a route. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export function fail(error: ApiError): Response {
  return json({ error: error.code, message: error.message }, error.status);
}

export const notFound = (what = "Não encontrado.") => new ApiError(404, "not_found", what);
export const invalid = (param: string, why: string) => new ApiError(400, "invalid_param", `Parâmetro "${param}": ${why}`);

export type Paging = { page: number; pageSize: number; orderBy: string; limit: number; offset: number };

function positive(params: URLSearchParams, name: string, fallback: number, max: number): number {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  if (!/^\d{1,9}$/.test(raw) || Number(raw) < 1) throw invalid(name, "deve ser um número inteiro a partir de 1.");
  return Math.min(Number(raw), max);
}

/**
 * Reads `page`, `page_size`, `sort` and `order`. `sorts` maps each accepted
 * value of `sort` to its SQL expression; `tiebreak` keeps pages stable.
 */
export function paging(params: URLSearchParams, sorts: Record<string, string>, fallback: { sort: string; order: "asc" | "desc" }, tiebreak: string): Paging {
  const page = positive(params, "page", 1, 1_000_000);
  const pageSize = positive(params, "page_size", 20, 100);
  const sort = params.get("sort") || fallback.sort;
  if (!Object.hasOwn(sorts, sort)) throw invalid("sort", `use um de: ${Object.keys(sorts).join(", ")}.`);
  const order = (params.get("order") || (params.get("sort") ? "asc" : fallback.order)).toLowerCase();
  if (order !== "asc" && order !== "desc") throw invalid("order", "use asc ou desc.");
  return { page, pageSize, orderBy: `${sorts[sort]} ${order.toUpperCase()}, ${tiebreak}`, limit: pageSize, offset: (page - 1) * pageSize };
}

export function paged<T>(items: T[], total: number, p: Paging) {
  return { items, page: p.page, page_size: p.pageSize, total, total_pages: Math.ceil(total / p.pageSize) };
}

/** Lowercase and without accents, so "Relatório" is found by "relatorio". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** A `LIKE` pattern that finds `text` anywhere (use with `ESCAPE '\'`). */
export function contains(text: string): string {
  return `%${fold(text).replace(/[\\%_]/g, "\\$&")}%`;
}

/** A date filter: `2026-12-07`, a full ISO date, or milliseconds. `end` makes a plain day include all of it. */
export function instant(params: URLSearchParams, name: string, end = false): number | null {
  const raw = params.get(name);
  if (raw === null || raw === "") return null;
  if (/^\d{10,16}$/.test(raw)) return Number(raw);
  const time = Date.parse(raw);
  if (Number.isNaN(time)) throw invalid(name, "use uma data como 2026-12-31 ou 2026-12-31T15:00:00Z.");
  return end && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? time + 86_400_000 - 1 : time;
}

export const iso = (ms: number) => new Date(ms).toISOString();
