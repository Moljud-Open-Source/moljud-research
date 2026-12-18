// Names, types and headers of the files kept inside buckets.

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_PATH = 512;

/** The path of a file inside its bucket (`docs/a.pdf`), or null when it is not acceptable. */
export function cleanPath(raw: string): string | null {
  if (raw.length === 0 || raw.length > MAX_PATH) return null;
  const parts = raw.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === ".." || part !== part.trim() || /[\u0000-\u001f\u007f\\]/.test(part)) return null;
  }
  return parts.join("/");
}

/** Where the content of a file is kept in file storage. */
export const storageKey = (bucketId: string, path: string) => `buckets/${bucketId}/${path}`;

/** Where the picture of a bucket is kept: outside `buckets/`, so no file of a bucket can take its place. */
export const imageKey = (bucketId: string) => `images/${bucketId}`;

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** The type of a picture, read from its first bytes, or null when it is not one a bucket accepts. SVG is left out: it can carry script. */
export function imageType(body: ArrayBuffer): string | null {
  const bytes = new Uint8Array(body.slice(0, 12));
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  const text = (from: number, word: string) => [...word].every((letter, index) => bytes[from + index] === letter.charCodeAt(0));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (text(0, "GIF87a") || text(0, "GIF89a")) return "image/gif";
  if (text(0, "RIFF") && text(8, "WEBP")) return "image/webp";
  if (text(4, "ftypavif")) return "image/avif";
  return null;
}

/** The SHA-256 of a content, in hex: what `sha256sum` prints for the same bytes. */
export async function sha256(body: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The path as it goes in an address: each part encoded, the slashes kept. */
export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

const TYPES: Record<string, string> = {
  html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript",
  json: "application/json", map: "application/json", txt: "text/plain", md: "text/markdown", csv: "text/csv",
  xml: "application/xml", svg: "image/svg+xml", pdf: "application/pdf",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  ico: "image/x-icon", bmp: "image/bmp",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", wasm: "application/wasm",
  zip: "application/zip", gz: "application/gzip", tar: "application/x-tar", "7z": "application/x-7z-compressed",
  doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Types a browser sends when it does not know the file, or when the body was not meant as a file. */
const VAGUE = ["application/octet-stream", "application/x-www-form-urlencoded", "multipart/form-data", "binary/octet-stream"];

/** The type to keep for an upload: the one it declared, or the one its extension suggests. */
export function contentType(declared: string | null, path: string): string {
  const sent = (declared ?? "").trim().toLowerCase();
  const base = sent.split(";")[0]!.trim();
  const extension = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  const guessed = TYPES[extension];
  // "text/plain" is what a script sends for any text it did not name: a known extension says more.
  if (base === "text/plain" && guessed) return guessed;
  if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(base) && sent.length <= 200 && !VAGUE.includes(base)) return sent;
  return guessed ?? "application/octet-stream";
}

/**
 * The headers a file is served with. A file is shown in its own format, so
 * HTML uploaded by a user would run script on the research's address: types that
 * can carry script are confined by a sandbox, where they cannot act with the
 * session of whoever opens them.
 */
export function serveHeaders(file: { path: string; content_type: string }, options: { download: boolean; publicBucket: boolean; etag: string | null }): Headers {
  const base = file.content_type.split(";")[0]!.trim();
  const type = base.startsWith("text/") && !file.content_type.includes("charset") ? `${file.content_type}; charset=utf-8` : file.content_type;
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const headers = new Headers({
    "Content-Type": type,
    "Content-Disposition": `${options.download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": options.publicBucket ? "public, max-age=60" : "private, no-store",
  });
  if (/html|xml|svg/.test(base)) headers.set("Content-Security-Policy", "sandbox allow-scripts");
  // A sandboxed page has no origin of its own: this lets it load fonts and data of the same public bucket.
  if (options.publicBucket) headers.set("Access-Control-Allow-Origin", "*");
  if (options.etag) headers.set("ETag", options.etag);
  return headers;
}
