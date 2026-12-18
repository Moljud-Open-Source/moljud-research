import type { Deps } from "../deps/index.ts";
import { deletePending, registerApi } from "./api.ts";
import type { Ctx } from "./chancela.ts";
import { openResearch } from "./db.ts";
import { registerPages } from "./shell.ts";

/**
 * Moljud Research: a server that keeps buckets (folders with any files), classified
 * by tags of a catalog. It is the backend of the research area and of the
 * institutional blog: the blog reads the API, and the research has its own panel.
 *
 *   api.ts        the API, under /api/v1
 *   shell.ts      the pages of the panel and the sign-in
 *   auth.ts       who is asking, and what they may do
 *   chancela.ts   the only file that talks to Chancela, the user directory
 *   db.ts         the central database: buckets, tags and the index of every file
 *   files.ts      names, types and headers of the files
 *   http.ts       JSON answers, errors and pagination
 *   public/       the panel that runs in the browser
 *
 * Reading public buckets needs no sign-in and never asks Chancela anything.
 */
export default function main({ server, databases, files, secrets, http, cron }: Deps) {
  const ctx: Ctx = { secrets, http };
  const db = openResearch(databases);

  registerApi(server, db, files, ctx);
  registerPages(server, ctx);

  // Removing a bucket only queues the content of its files; this deletes it, a few files a minute.
  cron.schedule("* * * * *", async () => {
    await deletePending(db, files);
  });
}
