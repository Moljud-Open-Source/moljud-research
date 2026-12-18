import raw from "./public/label/label.json" with { type: "json" };

// The brand of the installation. An organization changes only the files in
// `sandbox/public/label/` (label.json, theme.css, logo.svg, favicon.svg, fonts/)
// and no code. The panel reads these values from the page the server sends.

const data: Record<string, unknown> = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
const text = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() !== "" ? value.trim() : fallback);
/** A local path such as "/label/logo.svg": never an address on another site. */
const path = (value: unknown, fallback: string) => (typeof value === "string" && /^\/[^/\\]/.test(value) ? value : fallback);

export const label = {
  name: text(data.name, "Research"),
  tagline: text(data.tagline, ""),
  footer: text(data.footer, ""),
  logo: path(data.logo, "/label/logo.svg"),
  favicon: path(data.favicon, "/label/favicon.svg"),
};
