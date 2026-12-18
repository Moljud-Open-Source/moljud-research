# Signing in to Moljud Research with Chancela

Moljud Research keeps no users, passwords or sessions of its own: whoever signs in is identified by [Chancela](https://github.com/Moljud-Open-Source/Chancela), the organization's user directory. This document is for whoever publishes Moljud Research and whoever administers Chancela.

**Without this setup Moljud Research already works for public reading.** What depends on it is signing in, creating and editing buckets, and using API tokens.

Chancela has two kinds of power, and only one of them matters here:

- **Chancela's own root and administrators** run Chancela: users, props, apps. Being one gives **no** power in Moljud Research.
- **The props of each person** are free: your organization defines their format in Chancela (for example `role`, `department` or `backoffice.usertype`). Moljud Research reads them, never writes them, and two settings of the Worker say which props, or which e-mails, make someone an **editor** (creates buckets and edits their own) or a **manager** (sees, creates and edits any bucket, and keeps the tag catalog). Everyone else only reads public buckets.

The format of those two settings is in the [README](../README.md#who-may-do-what).

## The environment variables

| Name | Type | Required | What it is |
|---|---|---|---|
| `CHANCELA_URL` | Secret | yes | The address of Chancela, such as `https://chancela.example.com`. Only the address, no path. Must start with `https://` |
| `CHANCELA_API_KEY` | Secret | yes | This app's credential in Chancela. It starts with `chk_` and is shown **only once**, when the administrator creates the app there |
| `RESEARCH_EDITORS` | Text or Secret | no | Who are editors, such as `role=editor, role=reviewer`. Unset: nobody |
| `RESEARCH_MANAGERS` | Text or Secret | no | Who are managers, such as `email=ana@example.com`. Unset: nobody |
| `PUBLIC_ORIGIN` | Secret | no | The address people open in the browser, such as `https://research.example.com`. See [A domain that only forwards](#a-domain-that-only-forwards) |

The values of the two Chancela secrets never go into the repository, a commit, a chat or the command line: only into the places described in step 4. `RESEARCH_EDITORS` and `RESEARCH_MANAGERS` are not secret, but they are set in the same places.

## Step by step

### 1. Turn on R2 and publish the Worker

Moljud Research keeps the files in R2. In the Cloudflare account, open **R2** in the dashboard and finish turning it on (once). Without it, publishing fails.

Then publish, in one of two ways (the details are in [redoma/README.md](../redoma/README.md#5-publish-to-cloudflare)):

- **Through Git:** in the Cloudflare dashboard, under **Workers & Pages → Create application → GitHub**, pick this repository. For the project name, type `research` (the name in `wrangler.jsonc`). Leave the build command empty and set the deploy command to `npm run deploy`. From then on, every push to `main` publishes.
- **From a terminal:** `npm run deploy`, on your computer.

When it finishes, Cloudflare shows the address of the Worker, such as `https://research.YOUR-ACCOUNT.workers.dev`. A domain of your own is set up in the Cloudflare dashboard; if you use one, that is the address for step 3.

### 2. In Chancela, register Moljud Research as an app

Whoever administers Chancela, in its panel: **Apps → Create app**. Name it "Moljud Research".

The panel shows the **credential** (`chk_…`) only once: copy it and keep it somewhere safe until step 4. If it gets lost, use **Rotate credential** and redo step 4.

### 3. Give the app what it needs

On the app's page, in Chancela:

- **Sites of this app:** the address of Moljud Research, only the origin, no path (`https://research.YOUR-ACCOUNT.workers.dev`). Register every address it is opened at. To run it on your computer with `npm run dev`, also register `http://localhost:3000`.
- **Permissions per prop:** tick **read** on every prop that `RESEARCH_EDITORS` and `RESEARCH_MANAGERS` use. No write.
- **Allow personal API tokens for this app:** tick it. This is how the blog, scripts and AI agents use the API.
- **Extra powers** (list, create, deactivate and remove users): none.

### 4. Set the variables on the Worker

| Where Moljud Research runs | How to set them |
|---|---|
| Cloudflare, published through Git | In the dashboard: **Workers & Pages** → the Worker → **Settings** → **Variables and Secrets** → **Add** → type **Secret** → name and value → **Deploy**. Once for each variable |
| Cloudflare, published from a terminal | `npm run secret set CHANCELA_URL`, and the same for each of the others, in a terminal signed in to Cloudflare. The value is typed at a hidden prompt, and the command says where it went |
| On your computer (`npm run dev`) | The same commands. The value stays only in `.dev.vars`, which Git ignores |

What is set in the dashboard stays there on every new deploy.

#### A domain that only forwards

If people open Moljud Research through a domain that only **forwards** to the Worker, the Worker sees its own address as `…workers.dev`, and that is the one it would give Chancela: after signing in, the person would be sent back to the wrong address. In that case also set `PUBLIC_ORIGIN`, with the address shown in the browser (only the site, nothing after it). That is the address that must be in *Sites of this app*.

A domain attached directly to the Worker (**Settings → Domains & Routes**) does not need this.

### 5. Check

Open Moljud Research in a private window and click **Sign in**. What should happen:

1. you are taken to Chancela and sign in with the Google account;
2. you come back to the same page of Moljud Research, with your e-mail at the top;
3. the address is clean, without `chancela_code`;
4. if you meet `RESEARCH_EDITORS` or `RESEARCH_MANAGERS`, **New bucket** appears.

## API tokens

Each person creates their own in their Chancela profile (`/me`), for the Moljud Research app. The token (`cht_…`) goes in the header `Authorization: Bearer cht_…` and has the powers of its owner. When you are signed in, the footer of Moljud Research links to that page.

## One Worker calling another

Moljud Research and Chancela are two Workers, usually on the same Cloudflare account. By default, Cloudflare **blocks** a Worker from calling another Worker of the same account through its public address (error 1042).

That is why the Worker is published with the `global_fetch_strictly_public` flag. It is in `wrangler.jsonc`, under `compatibility_flags`, and what writes it there is `redoma/tools/config.ts`.

> [!WARNING]
> `npm run update` replaces the `redoma/` folder with the newest version of Redoma, which does not have this flag. After an update, check that `compatibility_flags` is still in `wrangler.jsonc`; if it is gone, put the lines back in `redoma/tools/config.ts` (`git diff` shows which) before publishing.

## Signing out and taking access away

- **Sign out:** the **Sign out** link ends access to Moljud Research in this browser. The session in Chancela stays open: on a shared computer, sign out there too.
- **Take someone's access away:** deactivate the person in Chancela, or change the props that make them an editor or manager. It applies on the next request: Moljud Research asks Chancela every time.
- **Change the credential:** with **Rotate credential**, in Chancela. The old one stops working at once; redo step 4 with the new one.

## When something does not work

| What you see | Cause | What to do |
|---|---|---|
| **Sign-in is not available**, with "Not configured yet: …" | The variable named does not exist on the Worker, or the value is not in the expected form (`CHANCELA_URL` without `https://`, a `CHANCELA_API_KEY` that does not start with `chk_`) | Step 4 |
| **Sign-in is not available**, with "Chancela refused this app" | The credential is wrong, was rotated or revoked; or the address of Moljud Research is not among the **Sites of this app** | Steps 3 and 4 |
| **Sign-in is not available**, with "Chancela did not answer" | Chancela is down, or Moljud Research cannot reach it | Open Chancela's address. If it opens and Moljud Research cannot talk to it, see [One Worker calling another](#one-worker-calling-another) |
| I signed in, but I do not see **New bucket** | You meet neither `RESEARCH_EDITORS` nor `RESEARCH_MANAGERS`; or they are not set, or cannot be read (the Worker's log says why); or the app has no read access to the props they use | Step 3 and step 4, or ask for your props to be changed |
| The API answers `401 invalid_token` | The token expired, was revoked, belongs to another app, or personal tokens are off for Moljud Research | Step 3; create another token in your Chancela profile |
| The API answers `503 auth_unavailable` | Moljud Research could not ask Chancela | The first three rows of this table |
| A Chancela page: "Too many sign-ins in a short time" | The browser is refusing cookies | Allow cookies for the address of Moljud Research |

The Worker's log (Cloudflare dashboard → the Worker → **Logs**) records the reason for every refusal from Chancela, and never records the credential.
