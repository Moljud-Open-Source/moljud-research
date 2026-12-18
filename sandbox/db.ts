import type { Database, Databases, SqlParam } from "../deps/databases.ts";
import { canCreate, isAdmin, type User } from "./auth.ts";
import { encodePath } from "./files.ts";
import { iso } from "./http.ts";

// The one central database. It keeps what describes the buckets (title, tags,
// owner) and the index of every file of every bucket, so a search is always a
// query here and never a listing of file storage. The content of the files is
// in file storage, under buckets/<id>/<path>.
//
// The research does not know what a blog or a post is: a blog is content kept in
// buckets, indexed here like any other.

export function openResearch(databases: Databases): Database {
  return databases.open("research", [
    `CREATE TABLE buckets (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
      owner_email TEXT NOT NULL,
      search TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX buckets_owner ON buckets (owner_email)",
    "CREATE INDEX buckets_created ON buckets (created_at)",
    "CREATE INDEX buckets_updated ON buckets (updated_at)",
    "CREATE INDEX buckets_visibility ON buckets (visibility, updated_at)",
    "CREATE TABLE tags (name TEXT PRIMARY KEY, created_by TEXT NOT NULL, created_at INTEGER NOT NULL)",
    "CREATE TABLE bucket_tags (bucket_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (bucket_id, tag)) WITHOUT ROWID",
    "CREATE INDEX bucket_tags_tag ON bucket_tags (tag, bucket_id)",
    `CREATE TABLE files (
      bucket_id TEXT NOT NULL,
      path TEXT NOT NULL,
      name TEXT NOT NULL,
      search TEXT NOT NULL,
      size INTEGER NOT NULL,
      content_type TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (bucket_id, path)
    ) WITHOUT ROWID`,
    "CREATE INDEX files_name ON files (name)",
    // Files of removed buckets, waiting for the job that deletes their content.
    "CREATE TABLE pending_deletes (key TEXT PRIMARY KEY) WITHOUT ROWID",
    // The optional small picture that identifies a bucket: its type here, its content in file storage.
    "ALTER TABLE buckets ADD COLUMN image_type TEXT",
    // The searches a person saved to run again: a name and the filters of GET /buckets, as a query string.
    `CREATE TABLE saved_searches (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE,
      query TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (owner_email, name)
    )`,
    // A tag is public (anyone sees it) or private (only the team does).
    "ALTER TABLE tags ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private'))",
    // The SHA-256 of the content of a file, in hex. Null for a file sent before this column: filled the first time it is asked.
    "ALTER TABLE files ADD COLUMN sha256 TEXT",
    // Who wrote what the bucket keeps, when it is not its owner. Null means the owner. Only an administrator names someone else.
    "ALTER TABLE buckets ADD COLUMN author_email TEXT",
    // The git vault a bucket is sent from (a name the vault gives itself), or null for a bucket made by hand.
    "ALTER TABLE buckets ADD COLUMN vault TEXT",
    "CREATE INDEX buckets_vault ON buckets (vault)",
    // The SHA-256 of the picture of a bucket, in hex, so a sender knows the picture it holds is the one already here.
    "ALTER TABLE buckets ADD COLUMN image_sha256 TEXT",
  ]);
}

/** The condition every listing, search and count carries: public, or one's own, or everything for an administrator. */
export function visible(user: User | null): { sql: string; params: SqlParam[] } {
  if (isAdmin(user)) return { sql: "1 = 1", params: [] };
  if (user) return { sql: "(b.visibility = 'public' OR b.owner_email = ?)", params: [user.email] };
  return { sql: "b.visibility = 'public'", params: [] };
}

/**
 * The condition every place that shows or matches a tag carries, on the row `t` of `tags`: a private tag exists only
 * for the team (who may create buckets). For anyone else it is not in the catalog, not on the buckets and matches no search.
 */
export function tagVisible(user: User | null): string {
  return canCreate(user) ? "1 = 1" : "t.visibility = 'public'";
}

export type BucketRow = {
  id: string; slug: string; title: string; description: string; visibility: "public" | "private";
  owner_email: string; author_email: string; vault: string | null; image_type: string | null; image_sha256: string | null; created_at: number; updated_at: number; tags: string | null; files_total: number; files_size: number;
};

/** The columns of a bucket as the API shows it to this person: only the tags they may see, and the vault only to the team. Tag names never contain a comma. */
export function bucketColumns(user: User | null): string {
  return `b.id, b.slug, b.title, b.description, b.visibility, b.owner_email, COALESCE(b.author_email, b.owner_email) AS author_email,
  ${canCreate(user) ? "b.vault" : "NULL"} AS vault, b.image_type, b.image_sha256, b.created_at, b.updated_at,
  (SELECT group_concat(tag) FROM (SELECT bt.tag FROM bucket_tags bt JOIN tags t ON t.name = bt.tag WHERE bt.bucket_id = b.id AND ${tagVisible(user)} ORDER BY bt.tag)) AS tags,
  (SELECT COUNT(*) FROM files WHERE bucket_id = b.id) AS files_total,
  (SELECT COALESCE(SUM(size), 0) FROM files WHERE bucket_id = b.id) AS files_size`;
}

export function bucketJson(row: BucketRow, origin: string, canEdit: boolean) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    visibility: row.visibility,
    owner_email: row.owner_email,
    // Who wrote it: the owner, unless an administrator named someone else. The owner is still who may edit.
    author_email: row.author_email,
    // The git vault that sends this bucket, shown to the team only. Null for a bucket made by hand, and for anyone else.
    vault: row.vault,
    tags: row.tags ? row.tags.split(",") : [],
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    files_total: row.files_total,
    files_size: row.files_size,
    url: `${origin}/b/${row.slug}`,
    // The time in the address makes a changed picture a new address, so no cache shows the old one.
    image_url: row.image_type ? `${origin}/api/v1/buckets/${row.id}/image?v=${row.updated_at}` : null,
    image_sha256: row.image_type ? row.image_sha256 : null,
    can_edit: canEdit,
  };
}

export type TagRow = { name: string; visibility: "public" | "private"; created_at: number; buckets: number };

export function tagJson(row: TagRow) {
  return { name: row.name, visibility: row.visibility, buckets: row.buckets, created_at: iso(row.created_at) };
}

export type SearchRow = { id: string; name: string; query: string; created_at: number; updated_at: number };

export function searchJson(row: SearchRow, origin: string) {
  return { id: row.id, name: row.name, query: row.query, url: `${origin}/?${row.query}`, created_at: iso(row.created_at), updated_at: iso(row.updated_at) };
}

export type FileRow = { bucket_id: string; path: string; name: string; size: number; content_type: string; created_at: number; sha256: string | null };

/** The columns of a file as the API shows it. */
export const fileColumns = "bucket_id, path, name, size, content_type, created_at, sha256";

export function fileJson(row: FileRow, origin: string) {
  return {
    path: row.path,
    name: row.name,
    size: row.size,
    content_type: row.content_type,
    created_at: iso(row.created_at),
    // What tells a sender that the file it holds is the one already here. Null until asked, for a file older than the column.
    sha256: row.sha256,
    url: `${origin}/api/v1/buckets/${row.bucket_id}/files/${encodePath(row.path)}`,
  };
}
