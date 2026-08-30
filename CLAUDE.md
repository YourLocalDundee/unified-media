# unified-frontend

A single-pane-of-glass web app for the minime home server media stack (v0.11.10 doc-tracked; see note
below). Replaces the old multi-tab workflow with one fully native interface for browsing, requesting,
watching, and monitoring downloads. The app runs its own media server, indexer aggregation, download
automation, and subtitle management — a fully self-contained media stack.

> **This file is the lean entry point.** Deep-dives, shipped-feature history, and the backlog now
> live under `docs/`. Start with `docs/README.md` for the index and conventions. Section pointers
> below link to the detail. Keep this file lean — when a feature ships, move its deep-dive to
> `docs/` and leave a pointer here.

---

## Status & docs map

- **Current version:** v0.11.11 is the latest doc-tracked feature-batch label (see
  `docs/complete/FEATURES.md`); `app/package.json` is still `0.11.2`, bumped only at an actual
  release cut, so the two numbers legitimately diverge between cuts. Deployed to production
  (`<app-host>`) as of 2026-07-11 — v0.11.11 (one grab per item) is **built but not yet
  deployed**, so the doc-tracked and deployed versions have diverged; re-check
  `docker inspect unified-frontend` before assuming anything about what is running.
- **Audit:** the 2026-06-13 21-agent audit is closed (all P0/P1 fixed). History +
  remediation: `docs/analysis/audit-2026-06-13-summary.md`; live tracker `docs/incomplete/open-issues.md`.
- **What's shipped:** `docs/complete/FEATURES.md`.
- **What's open / next:** `docs/incomplete/BACKLOG.md`.
- **Chronology:** `CHANGELOG.md`.

| Topic | Lives in this file | Deep-dive |
| ----- | ------------------ | --------- |
| Overview, architecture, services, env | §1–§5, §8 | — |
| Gotchas / "don't trip over this" | §7 | — |
| Video player (tools, quality, chrome, audio/subs) | pointer §9 | `docs/player/` |
| Torrent system internals (+ admin-only gating, piece map, create-torrent) | pointer §12 | `docs/features/torrent-system.md` |
| Two-mode request system | pointer §15 | `docs/features/request-system.md` |
| Party Play (watch together, incl. ready-check countdown) | pointer §16 | `docs/features/party-play.md` |
| Decision engine (gates + custom formats) | pointer §17 | `docs/features/decision-engine.md` |
| Independence build (native media stack) | pointer §14 | `docs/complete/FEATURES.md` |
| Grab confirmation flow | pointer §18 | `docs/features/grab-confirmation.md` |
| Mobile PWA + Web Push notifications | pointer §19 | `docs/features/pwa-notifications.md` |
| Native phone/TV apps (Capacitor) | pointer §20 | `docs/features/native-apps.md` |
| Scheduling: cron jobs, timers, background work | pointer §7 | `docs/features/scheduling.md` |
| Remote access (tailnet, subnet route, host keys) | — | `docs/remote-access.md` |

---

## 1. Project Overview

### What this is

A Next.js 16+ web app with a **fully native** media stack. Library browsing, playback, indexer
aggregation, download automation, request management, and subtitle management all run inside the
app. One external service is used at the edge:

- **UMT (Unified Media Torrent)** — the download client that feeds the library (via the native automation layer)

TMDB and OpenSubtitles are consumed as plain HTTP APIs (metadata and subtitles); everything else
is in-process. The end goal is a single URL that handles the complete workflow: discover →
request → watch, with download status visible inline.

> **Note:** the entire in-app experience is served by the native stack. See §14
> and `docs/complete/FEATURES.md`.

### What this is NOT

- Not dependent on any third-party automation, indexer-manager, request, or media-server apps —
  none are integrated, and none are needed. The native decision engine, quality profiles, request
  system, subtitle system, and `indexers` table (managed only at `/admin/indexers`, seeded from
  the built-in catalog in `catalog.ts`) cover all of it. Plain Torznab rows can be added by hand
  for any tracker without a native adapter.
- Not a torrent manager. The download client's own WebUI still exists separately for power use.
- Not a new backend in the cloud sense — all data is local.

---

## 2. Architecture

### Directory layout

```
/home/joe/unified-media/
  app/                  # The Next.js application (run npm run dev from here)
  docs/                 # Deep-dives, feature history, backlog (see docs/README.md)
  CLAUDE.md             # This file
```

### How it fits in the stack

```
LAN (<lan-subnet>) + tailnet — NOT the public internet
  └── Caddy (reverse proxy, TLS via Porkbun DNS-01)
        └── reverse_proxy → unified-frontend:3001  (this app — auth handled internally)
            (party-play WebSocket path → :3002, see docs/features/party-play.md)
```

**Nothing here is internet-exposed.** Caddy is the only thing at the edge. BunkerWeb was in this
chain on the pre-wipe server and is not in the rebuilt one — `<internal-hosts>` names resolve
only through Pi-hole, on the LAN and over the tailnet.

The app calls backing services from **Next.js server components and API routes** — never directly
from the browser. This keeps API keys and UMT session cookies out of client code and avoids
CORS entirely.

### Auth strategy (v0.4.0+)

The app manages its own auth end-to-end. Caddy is a plain reverse proxy with **no external auth
gateway / `forward_auth`** in front of `<app-host>`. Auth is SQLite-backed (`better-sqlite3`) at
`$DB_PATH` (default `./unified.db`, production `/data/unified.db` via Docker volume `unified-db:/data`).

Key components:

| File | Purpose |
| ---- | ------- |
| `src/lib/db/index.ts` | Singleton DB, runs migrations + seed on first call |
| `src/lib/db/migrations.ts` | Schema for all tables (users, sessions, indexers, monitored_items, grab_*, media_*, watch_parties, …) |
| `src/lib/db/seed.ts` | Seeds admin from `ADMIN_USERNAME` + `ADMIN_PASSWORD` on first run |
| `src/lib/dal.ts` | `requireAuth()` / `requireAdmin()` / `createSession()` / `logEvent()` — server-only |
| `src/lib/password.ts` | `validatePassword()` / `hashPassword()` / `verifyPassword()` |
| `src/lib/csrf.ts` | `verifyOrigin()` on state-mutating routes |
| `src/lib/safe-redirect.ts` | `getSafeRedirectUrl()` — prevents open redirect via `?from=` |
| `src/lib/email.ts` | Nodemailer wrapper; falls back to console log if SMTP unset |
| `src/context/AuthContext.tsx` | Client context; fetches `/api/auth/me`, exposes `useAuth()` |

**DAL pattern (CVE-2025-29927):** auth is enforced in server components and route handlers via
`requireAuth()` / `requireAdmin()`. Middleware (`proxy.ts`) handles redirects for UX only — never a
security gate.

**Session model:** 30-day TTL cookie `unified-session` (`HttpOnly`, `Secure`, `SameSite=lax`), 24h
rotation, 90-day absolute max, 32-char cryptographically-random ID.

**Registration:** open enrollment; email verification optional via `EMAIL_VERIFICATION_REQUIRED`
(default false → instant activation). Two-step UI; rate-limited 10/15min/IP. Demographics
(`first_name`, `last_name`, `bio`, `location`) collected at signup, editable via
`PATCH /api/auth/profile/demographics`. Full profile/account API: see §11.

**Admin seeding:** on first `getDb()` with an empty users table, `seedAdmin()` reads
`ADMIN_USERNAME`/`ADMIN_PASSWORD`. If the password is absent or weak, a random one is generated,
printed to stderr (`docker logs unified-frontend`), and `force_pw_change=1` is set. Container starts
regardless. `ADMIN_USERNAME` defaults to `admin`.

---

## 3. Service Integrations

All service-to-service calls run from Next.js server code. Credentials live in env vars, never client-side.

| Service | Internal URL | Auth | Proxy route | Env |
| ------- | ------------ | ---- | ----------- | --- |
| UMT | `http://gluetun:8080` (`/api/v2`) | cookie session (SID), held server-side | `/api/qbit/[...path]` (**`qbit`** with an `i`) | `UMT_URL`, `UMT_USERNAME`, `UMT_PASSWORD` |

**Indexers are fully native:** `/admin/indexers` (the `indexers` table) is the only indexer admin
surface, seeded from the built-in catalog (`catalog.ts`) on boot — `INSERT OR IGNORE` protected by
the `idx_indexers_name` unique index in `migrations.ts` (dedup + `CREATE UNIQUE INDEX`), so
catalog re-seeds never double-insert and never touch rows an admin has disabled or edited.

**UMT layer:** the client abstraction is **UMT (Unified Media Torrent)**, configured
via `UMT_*`. Cookie session is obtained by POSTing creds to `/api/v2/auth/login`; on 403,
re-authenticate and retry once. See §7 for the v5 cookie-name gotcha and the `/api/qbit` vs `/api/qbt`
typo trap. Full endpoint catalogue: `docs/features/torrent-system.md`.

**Download client registry** (`src/lib/download-client/`): `qbittorrent.ts`, `transmission.ts`, and
`deluge.ts` are all implemented. Active client chosen by `DOWNLOAD_CLIENT` (default `umt`).

---

## 4. Tech Stack

| Concern | Choice |
| ------- | ------ |
| Framework | Next.js 16+ App Router (TypeScript) |
| Styling | Tailwind CSS v4 (no `tailwind.config.js`; `@tailwindcss/postcss`) + shadcn/ui |
| Server state | TanStack Query (React Query) |
| Client state | Zustand |
| UMT API | direct fetch via Next.js API routes |
| Lint | ESLint + Prettier; react-hooks rules at **error** (see §7) |

**Installed versions (v0.9.1 baseline):** `next ^16.2.7`, `react ^19.0.0`, `typescript ^6.0.3`,
`tailwindcss ^4.3.0`, `@tanstack/react-query ^5.100.14`, `zustand ^5.0.14`.

---

## 5. Page / Feature Map

```
app/app/
  page.tsx                      # / → Home dashboard
  browse/page.tsx               # /browse → TMDB discovery (all tabs are discovery; v0.9.6+)
  browse/[id]/page.tsx          # acquisition detail (request controls)
  browse/discover/[mediaType]/[tmdbId]/  # detail for TMDB items not yet in library
  library/page.tsx              # /library → owned-media grid
  library/[id]/page.tsx         # play-only detail (+ admin delete)
  requests/page.tsx             # /requests → request list
  downloads/page.tsx            # /downloads → UMT queue (+ TorrentDetailPanel)
  search/page.tsx               # /search → unified search (Library + Discover tabs)
  play/[id]/                    # video player route (chrome-suppressed)
  admin/…                       # monitoring, users/[id], indexers, automation, subtitles, media-server, quality-profiles
  settings/…                    # profile, playback, torrent, display; admin link if role===admin
  api/…                         # media/qbit proxies, requests, admin, grab, party, subtitles
```

**Routing rule (ownership determines destination):**
- Owned movie/series → `/library/${id}` (play-only detail). Home Recently Added/Continue Watching
  still link movies straight to `/play/${id}`.
- Discoverable (TMDB, not owned) → `/browse/discover/${mediaType}/${tmdbId}`.
- Already-owned card reached *from discovery* → `/browse/${id}` (acquisition detail, intentional).
- **Never** link home/library-context cards to `/browse/[id]` for owned content — that drops the user
  into the acquisition UI for something they already have. See §7 for the series-container `/play`
  trap.

---

## 6. Build Phases & Independence Build → see `docs/complete/FEATURES.md`

The original five build phases (scaffolding → playback → requests → UMT → unified UX) and
the seven-phase **Independence Build** (native indexer aggregation, download automation, request
management, subtitle management, and media serving) are all shipped. The completed-phase tables,
admin nav order, and independence-build env vars now live in `docs/complete/FEATURES.md`. The env
vars an agent needs day-to-day are in §8 below.

---

## 7. Known Constraints and Gotchas

These are the live "don't trip over this" rules. Kept in full because they're load-bearing.

### UMT (download client)
- **Session auth (v5.2.1):** login returns `204` on success (code checks `res.ok`, fine). Cookie name
  changed `SID` → `QBT_SID_{port}`; both `session.ts` and `download-client/qbittorrent.ts` capture
  the pair via `/((?:QBT_SID_\d+|SID)=[^;]+)/`. On 403, re-auth + retry once. Flow stays server-side.
- **Upload fields are `up_*` not `ul_*` (Bug 6):** `/transfer/info` + `server_state` use
  `up_info_speed`/`up_info_data`/`up_rate_limit`. Reading `ul_*` returns `undefined` → "NaN
  undefined/s". Code reads `up_*` (with `ul_*` fallback); `formatBytes` is NaN/≤0-safe.
- **Add returns 409 on duplicate (v0.9.10):** several per-episode `wanted` items can resolve to the
  same pack; first add wins, rest 409. `addTorrent` swallows 409 as a no-op grab so the grabber
  doesn't retry forever.
- **Proxy is `/api/qbit/...` (with an `i`):** `/api/qbt/...` is not a route and returns 404 HTML with
  status 200 — looks like a garbage success to any caller checking only `res.ok`.

### Auth / Next.js 16
- **Self-managed auth (v0.4.0+):** `<app-host>` uses its own SQLite sessions. No external
  SSO / `forward_auth` gateway and no trusted-auth request headers — never reintroduce header-based
  auth. If `ADMIN_PASSWORD` is missing/weak, a random one is logged to stderr on first start.
  Never delete the `unified-db` volume without a backup.
- **Proxy file naming:** Next.js 16 replaced `middleware` with `proxy`. The guard must be `src/proxy.ts`
  exporting `export function proxy(...)`; the old names silently fail to register. UX-only, not a
  security boundary.
- **Stale session cookie loop:** `getSession()` must `cookieStore.delete(SESSION_COOKIE)` before every
  `return null` on a stale/expired session, or you get an infinite `/login ↔ /` redirect.
- **Cookie mutations throw in Server Component context:** `cookies().set()/delete()` throw during a
  Server Component render. All three mutation sites in `dal.ts` are wrapped in try/catch (no-op in SC
  context, succeed in Route Handler context). Without this, expired-session users get a 500 on every load.

### URL layout — basePath lives in two places
- **The app is served at `https://minijoe.dev/unified`.** `next.config.ts` sets
  `basePath: '/unified'`, which covers pages, `<Link>`, `router.push`, assets, the manifest and
  the service worker. It does **not** cover `fetch()`. The ~240 absolute `fetch('/api/...')` call
  sites across 45 files were deliberately left at the root, and **Caddy rewrites `/api/*` ->
  `/unified/api/*`** instead (`app/caddy.fragment`). Change `basePath` and you must change the
  Caddyfile in the same breath, or every API call 404s while the pages still render fine.
- **`/api/party/ws*` must stay above the rewrite** in the Caddyfile. That path is served by the
  separate ws server on :3002, which is not Next and knows nothing about the basePath.
- **`NEXT_PUBLIC_APP_URL` is origin-only (`https://minijoe.dev`), never `.../unified`.**
  `verifyOrigin()` exact-matches it against the `Origin` header, which never carries a path. Put
  the path in and every mutating request returns 403 before auth runs — the failure mode already
  documented in `src/lib/csrf.ts`. Root-level links (password reset, party invites, push targets)
  still work because the apex `redir /unified{uri}` preserves path and query.
- **Anything that talks to the app directly must carry `/unified` itself.** The rewrite lives in
  Caddy, so a caller that skips Caddy skips the rewrite. This already caught three: the compose
  healthcheck (`localhost:3001/unified/api/health` — it went `unhealthy` after the move),
  `.claude/skills/run-unified-frontend/{api.sh,run.sh,drive.mjs}`, and
  `.claude/skills/unified-db-query/authed-request.cjs`. Browser traffic and the Android app go
  through Caddy and are unaffected.
- **`localhost:3000`/`localhost:3001` are no longer in the CSRF allowlist** (`src/lib/csrf.ts`).
  They were dev convenience and became a real hole once the app was public — a page on any dev
  server on the victim's own machine could send one as a genuine `Origin`. `api.sh` now sends no
  `Origin` at all, which `verifyOrigin()` allows for non-browser callers. Re-add via
  `ADDITIONAL_ALLOWED_ORIGINS` in a dev env only, never in the deployed one.
- **`<app-host>` still works** and follows the same rules. `<old-app-host>` was
  the pre-wipe public name and was deleted from Porkbun on 2026-08-08 (`rebuild-steps/STATUS.md`);
  it does not resolve and is not coming back.

### Admin access is network-gated
- Admin sign-in and every `requireAdmin()` call require the client IP to be in
  `ADMIN_ALLOWED_CIDRS` — by default the tailnet (`100.64.0.0/10`), the LAN (`<lan-subnet>`),
  the Docker bridges (`172.16.0.0/12`, which is how a browser on the mini box appears) and
  loopback. `src/lib/admin-network.ts`, tested in `admin-network.test.ts`.
- The check runs **after** the password check in the login route, so a guesser on the public
  internet cannot use the 403 to discover which accounts are admins.
- `requireAdmin()` re-checks per request, so an admin cookie minted on the tailnet stops working
  if it travels to the public internet. It redirects to `/` exactly like the role failure does.
- Regular accounts are unaffected. This is a perimeter, not an identity check: **any** device on
  the tailnet passes.

### Registration is closed
- `POST /api/auth/register` returns 403 and `/register` redirects to `/login`. Accounts are
  created by an admin through **`POST /api/admin/users`**, which validates the same way, issues no
  session, and sets `force_pw_change=1` so the admin's temporary password cannot stay in use.
- The `invite_codes` table, its admin UI and its routes were purged (both were empty). The
  vestigial `users.invite_used` column was left in place — dropping it needs a table rebuild, and
  the rebuild blocks in `migrations.ts` have a column-loss bug (see below).
- `verify-email`, `resend-verification` and `register-config` are now unreachable in practice.

### Placeholders — this repo is public
Real hostnames and addresses do not go in this repo. Docs and comments use placeholders, and the
real values live on the box (`/home/joe/docker/*/.env`, the Caddyfile, `pihole.toml`) or in env
vars: `<app-host>`, `<internal-domain>`, `<internal-hosts>`, `<downloads-host>`, `<jellyfin-host>`,
`<pihole-host>`, `<auth-host>`, `<lan-ip>`, `<lan-subnet>`. The public app URL is fine to name —
it is in public DNS. Anything that needs a real value at runtime reads it from an env var
(`APP_HOST`, `DRIVE_LAB_IP`, `NEXT_PUBLIC_APP_URL`, `ADMIN_ALLOWED_CIDRS`).

### Edge / infra
- **No WAF in the rebuilt stack.** BunkerWeb used to sit in front of Caddy and needed several
  features disabled per-domain (`USE_BAD_BEHAVIOR`, `USE_CROWDSEC`, `USE_DNSBL`, `USE_MODSECURITY`,
  `USE_BLACKLIST`) because RSC prefetch scoring, VPN/cellular-NAT false bans and password-field CRS
  rules all misfired on this app. None of that applies now — there is no WAF. If one is ever
  reintroduced, those same five will need disabling again.
- **The app IS internet-exposed** as of the move to `https://minijoe.dev/unified`. It is the
  only publicly reachable service here, it has no WAF in front of it, and its only gates are
  the app's own auth, the closed registration endpoint, and the admin network restriction
  above. Anything added to the public vhost inherits that exposure.
- **Editing the Caddyfile needs a container recreate, not a reload** — see the Caddy note in §8.
- **Pi-hole has no wildcard.** It serves a handful of explicit `<internal-hosts>` host
  records (listed in `pihole.toml` on the box, not here). Any other
  `*.minijoe.dev` name returns NXDOMAIN internally and resolves publicly only if it exists at
  Porkbun. An earlier version of this file claimed a wildcard; there is none, and assuming one
  costs an hour of debugging a name that simply does not exist. No
  `/etc/hosts` needed in the container.
- **Docker network:** the app's backing containers are reachable by container name or host IP;
  `.env.local` uses host IPs in dev, container names in prod.

### Data model / routing
- **Series containers have `file_path = NULL`:** scanner creates a parent series row as an FK target
  only; it has no playable file. Never generate `/play/${id}` for `type = 'series'`. `play/[id]/page.tsx`
  redirects series IDs to `/browse/${id}` as a safety net, but upstream links must not produce them.
- **Library vs Browse:** context determines destination (see §5).

### Images
- **TMDB images are protected by `next.config.ts` `images.remotePatterns`, not by any app route.**
  `next/image` already same-origins every poster fetch through `/_next/image` and constrains the
  upstream host/path via `remotePatterns` (`image.tmdb.org`, `www.themoviedb.org`, `/t/p/**`). Do not
  add an image-proxy route — a dead one (`/api/media/image`) was deleted for exactly this reason; see
  `docs/incomplete/open-issues.md` 2026-08-13.

### Automation scheduler
- **node-cron 4.x swallows task errors into its own logger** — a throwing tick can't escape as an
  `unhandledRejection`, so task bodies don't need defensive try/catch for survival, and `safeCron()`
  buys attribution, not crash protection. Full detail, plus the complete job catalogue (12 cron jobs
  across three schedulers) and every timer in the app: `docs/features/scheduling.md`.
- **A monitored item holds at most one live grab.** `grab_history.superseded_at` marks the losing
  rows when `resolveDuplicateGrabs()` resolves a duplicate before import — any new "latest grab for
  this item" query must filter `superseded_at IS NULL` or a deleted release still wins
  `MAX(grabbed_at)` and strands the item. Full mechanism: `docs/features/decision-engine.md`
  ("Duplicate-grab resolution before import"); the approve-time claim half is
  `docs/features/grab-confirmation.md` ("One grab per item").
- **`grabber.ts` exports functions consumed only within its own module** (`findSeasonPackCandidates`,
  `findArcPackCandidates` — called by `searchCandidatesForItem` in the same file). A cross-file-only
  reference search reports these as dead; they aren't. See `docs/incomplete/open-issues.md` 2026-08-15
  for the audit finding this caught before a real deletion shipped.

### Video player
- **`<video>` errors don't bubble as React events:** keep `onError={handleVideoError}` wired or a
  failure leaves `isLoading` stuck true forever.
- **MKV seek-before-loadedmetadata:** set `video.currentTime` only in the `loadedmetadata` handler;
  earlier causes silent stalls (container index not parsed yet). `resumeApplied` ref guards double-apply.
- **`screen.orientation.lock` needs active fullscreen (Android):** `await requestFullscreen()` first,
  then lock; wrap in try/catch (iOS/desktop throw).
- **Nav active-highlight:** use `pathname === href || pathname.startsWith(href + '/')` — the trailing
  slash matters or `/browse` falsely matches sibling routes.

### Lint — react-hooks at `error` (v0.10.1)
`eslint.config.mjs` keeps `set-state-in-effect`, `refs`, `purity`, `immutability` at **error** (a new
violation fails the build). Use the compliant patterns, not `eslint-disable`:
- **set-state-in-effect:** defer fetch/restore work a tick (`setTimeout(fn, 0)`); for reset-on-prop use
  the during-render adjust pattern; for localStorage hydration use `useSyncExternalStore` or a lazy
  `useState(() => …)`.
- **refs:** never read/write `ref.current` during render; keep "latest value" refs in an effect.
- **purity:** no `Date.now()`/`Math.random()` in render; route clock reads through `nowMs()`.
- **immutability:** use-before-declaration in mount-once listeners goes through a live ref; hoist pure
  helpers to module scope; `Array.from(...)` live DOM lists before mutating.

---

## 8. Development Workflow

### Commits

**Never put AI attribution in a commit.** No `Co-Authored-By:` trailer naming an assistant or a
model, no "Generated with" line, no vendor or model name anywhere in the message. Commits here are
authored by the repo owner; a tool used to write one is not a co-author and does not get a byline.
This holds for every repo in this project, and for docs as well as code.

The words themselves are fine where they are the subject rather than a signature: `CLAUDE.md` is
this file's name, `.claude/skills/` is a real directory of working scripts, and `opus` is an audio
codec that appears all through the media code and the golden fixtures. Strip signatures, not
vocabulary — a blanket find-and-replace across this project corrupts codec handling.

### Running locally

⚠️ **There is no node, npm or npx on the rebuilt server.** Run everything through a container:

```
docker run --rm -v /home/joe/unified-media/app:/app -w /app node:24-slim \
  sh -c 'node_modules/.bin/tsc --noEmit'      # type-check
docker run --rm -v /home/joe/unified-media/app:/app -w /app node:24-slim \
  sh -c 'node_modules/.bin/vitest run'        # tests
```

There is no dev-server workflow on this host for the same reason. To drive the **deployed**
container in a browser, use `.claude/skills/run-unified-frontend/` (`./run.sh`), or `./api.sh`
for data-only checks — it is ~60x faster because it skips the browser entirely.
Auth in dev is the same SQLite session system as prod — no header injection.

### `.env.local` (core keys)
```
# UMT (download client)
UMT_URL=http://<lan-ip>:8080      UMT_USERNAME=<…>   UMT_PASSWORD=<…>
# App + auth
NEXT_PUBLIC_APP_URL=http://localhost:3001
ADMIN_USERNAME=<…>   ADMIN_PASSWORD=<strong>   DB_PATH=./unified.db
TRUSTED_PROXY_COUNT=2     # XFF depth (code default; see below). Drives getClientIp() (A1-005)
# SMTP (all optional; unset → codes print to docker logs)
SMTP_HOST= SMTP_PORT=587 SMTP_USER= SMTP_PASS= SMTP_FROM=
EMAIL_VERIFICATION_REQUIRED=          # 'true' to require email code; default false
# Web Push (all optional; unset → push is a logging no-op, mirrors SMTP above)
VAPID_PUBLIC_KEY= VAPID_PRIVATE_KEY= VAPID_SUBJECT=   # generate: npx web-push generate-vapid-keys
```

**`TRUSTED_PROXY_COUNT` in production is `1`, not the `2` shown above** — set in the deployment
`.env` (`/home/joe/docker/unified-media/.env`, outside this git repo, so grepping the repo only
finds `src/lib/client-ip.ts`) because only Caddy fronts the app today (BunkerWeb lands at rebuild
step 12). A wiring audit flagged the old assumed default of 2 as a HIGH-severity rate-limit bypass;
testing disproved it (Caddy replaces rather than appends `X-Forwarded-For`, so N=1 and N=2 both
resolved correctly) and `TRUSTED_PROXY_COUNT=1` was set anyway for accuracy, not as a fix. Raise it
to `2` when BunkerWeb goes back in front of Caddy. Full evidence:
`docs/incomplete/open-issues.md` ("XFF / rate-limit-bypass finding").

### Independence-build env (native stack)
`OPENSUBTITLES_API_KEY` (+ `OPENSUBTITLES_USERNAME`/`PASSWORD` for the VIP 1000/day quota),
`SUBTITLE_LANGUAGES`, `SUBTITLE_MEDIA_ROOT`, `TMDB_ACCESS_TOKEN`, `MEDIA_ROOTS` (colon-separated),
`TRANSCODE_CACHE`, `the retired webhook secret`. Full table + which phase needs which:
`docs/complete/FEATURES.md`.

### Deploy — always via compose, never bare `docker build`
Compose project is **`unified-media`**, so it tags the image **`unified-media-unified-frontend`**.
A bare `docker build -t unified-frontend` — or overriding the project with `-p compose` — produces
an image compose never uses, and the container keeps the old one. Run it from the compose file's
own directory so the project name and `.env` are picked up:
```
cd /home/joe/docker/unified-media
docker compose build --no-cache unified-frontend
docker compose up -d --force-recreate unified-frontend
```
Use `node:24-slim` (Debian, not Alpine) — `better-sqlite3` needs glibc; build stage needs
`python3 make g++`. `output: 'standalone'` in `next.config.ts`.

### Caddy
```
<app-host> {
  import lab_common
  encode zstd gzip

  handle /api/party/ws* {
    reverse_proxy unified-frontend:3002
  }
  handle {
    reverse_proxy unified-frontend:3001
  }
}
```
The `/api/party/ws*` route to `:3002` is **not optional** — the Next standalone server cannot take
the `upgrade` event, so dropping it makes party play fail silently. See
`docs/features/party-play.md`. `app/caddy.fragment` holds the same block as the copy-paste source.

⚠️ **The documented update flow is silently broken.** `python3 scripts/update-caddyfile.py`
followed by `docker exec caddy caddy reload` reports success and changes nothing. The Caddyfile is
a single-**file** bind mount and Docker binds single files by inode; any editor that writes a temp
file and renames it over the original swaps the inode and detaches the mount, so the container
keeps serving the original file forever. This was hit for real on 2026-08-11.

After editing, always confirm the container actually sees it:

```
docker exec caddy grep <something-new> /etc/caddy/Caddyfile
docker compose up -d caddy     # if stale — recreate, do not just reload
```

### Reference material
- `docs/analysis/` — stack audit + 21-domain audit reports.
- `docs/` — feature deep-dives + history.

---

## 9. Video Player → see `docs/player/`

The player is feature-complete (tools, quality/resolution, chrome/orientation, audio+subtitle tracks).
All component-level detail moved out of this file:
- `docs/player/player-tools.md` — the `src/components/player/*` tool components (speed, A/B loop, EQ,
  audio chain, bookmarks, chapters, snapshot, transform, …) + the Web Audio chain constraint.
- `docs/player/quality-resolution.md` — server-side quality option building, client switching, auto
  aspect ratio, screen-aware tier selection.
- `docs/player/chrome-orientation.md` — chrome suppression on player routes, fullscreen + orientation
  lock ordering, resume-seek timing, `<video>` error handling, series-container `/play` safety net.
- `docs/player/audio-subtitles.md` — embedded subtitle → WebVTT extraction, audio track switching
  (option B restart-and-seek), English language defaults, on-demand OpenSubtitles search + live
  `<track>` injection, the two-quota-bucket OpenSubtitles auth model.

Key load-bearing constraints from these are summarized in §7.

---

## 10. (moved) Player quality/chrome/audio → `docs/player/`

Former §10 / §10a / §10b are consolidated under `docs/player/` (see §9).

---

## 11. Profile and Account Settings (v0.5.2+)

`/settings/profile` is self-contained — no external identity provider. All mutations go through server routes
(`requireAuth()`), never client→DB.

| Route | Method | Purpose |
| ----- | ------ | ------- |
| `/api/auth/profile/display-name` | PATCH | Display name (≤64) |
| `/api/auth/profile/email` | PATCH | Email (unique, validated) |
| `/api/auth/profile/demographics` | PATCH | first/last/bio/location |
| `/api/auth/profile/change-password` | POST | Change pw; revokes other sessions; 5/15min/user |
| `/api/auth/profile/sessions` | GET | List active sessions |
| `/api/auth/profile/sessions/:id` | DELETE | Revoke one (not current) |
| `/api/auth/profile/sessions/revoke-others` | POST | Revoke all but current |

**Avatar:** initials-based; hue derived by hashing username (`h = h*31 + c` → `% 360`), stable per user.
**DB (v0.5.2/0.5.3):** additive `ALTER TABLE users ADD COLUMN display_name/first_name/last_name/bio/
location` (try/catch wrapped) + `pending_registrations` table (id, username, email, password_hash,
demographics, 6-digit code, attempts, 10-min `expires_at`). Expiry is enforced lazily at verification
time; the hourly prune deletes the rows a day later. Same for expired `sessions` rows, at 7 days. See
`docs/features/scheduling.md`.

**Session device labels:** `sessions.device_name` is written at `createSession()` from the
`User-Agent` via `deviceNameFromUserAgent()` (`src/lib/device-name.ts`) — "Chrome on Windows",
"Android app". Rows predating it fall back to deriving the same label on read. Never parse a UA
inline in a component; that's what the old five-line `inferDevice` in `ProfileClient.tsx` did, and it
labelled every phone "Mobile".

---

## 12. Unified Torrent System → see `docs/features/torrent-system.md`

The full UMT client UI (`/downloads` + `TorrentDetailPanel`), the `src/types/torrent.ts` type
catalogue (90-field `QbtPreferences`, `QbtFileInfo`, `QbtPeerInfo`, etc.), the proxy multipart/query/re-auth
fixes, the complete endpoint table (~40 ops), the 8-tab `/settings/torrent` page, the Files-tab piece
map, and the create-torrent dialog are documented in `docs/features/torrent-system.md`. Live-page note:
`src/app/downloads/components/*` is a **dead alternate UI** — the live UI is `page.tsx` +
`TorrentDetailPanel.tsx`. Proxy spelling is **`/api/qbit`**.

**Downloads are admin-only:** `/downloads`, `/api/qbit` (GET+POST), `/settings/torrent`, the dashboard
"Active Downloads" section, and the Downloads nav item are all gated to `role === 'admin'` — the GET
proxy carries the server-side UMT session cookie, so a regular authed user could otherwise
read the full queue/prefs via it. Detail: `docs/features/torrent-system.md`.

---

## 13. Backlog → see `docs/incomplete/BACKLOG.md`

Future ideas and remaining work live in `docs/incomplete/BACKLOG.md`. Items shipped since the original
§13 list (watch-party sync → v0.9.5, on-demand subtitle search → v0.9.11) are recorded in
`docs/complete/FEATURES.md`.

---

## 14. Independence Build → see `docs/complete/FEATURES.md`

Seven shipped phases of native TypeScript services (indexer aggregation, download automation,
request bridge, subtitle management, media server, native browse/watch, native request
management). Completed-phase table, admin nav order, and env vars are in
`docs/complete/FEATURES.md`.

---

## 15. Two-Mode Request System → see `docs/features/request-system.md`

Every request is **Quick** (old content, auto-approved, slot-limited 1 movie/2 TV per user, 48h
auto-delete after availability) or **Long-term** (any content, manual admin approval, never
auto-deleted, no slot limit) — `media_requests.request_type`. Full rules, the auto-approve gate
conditions, and key files: `docs/features/request-system.md`.

---

## 16. Party Play (Watch Together) → see `docs/features/party-play.md`

Native watch-together (v0.9.5; shared queue + auto-advance v0.10.0). Shared control (no host-only),
sync + presence + text chat + emoji reactions over one WebSocket on a **dedicated `ws` server on port
3002** (the Next standalone server can't take the `upgrade` event), same process as the route handlers
so the `globalThis`-pinned `PartyStateStore` is shared. Browser connects same-origin to
`wss://<app-host>/api/party/ws`; Caddy routes that path to 3002.

Full architecture (data model, the PartyStateStore scale seam, the server-authority command pipeline,
drift bands, readiness gate, resilience/grace, the three action-origin correctness rule, the shared
queue + idempotent auto-advance + navigation-race handling, creator-kick/control-lock, guest join, the
**ready-check + 5s start countdown lobby** (`userReady`, separate from the technical buffer-readiness
`ready` flag), the v0.9.5 audit remediation, and the **mandated off-tailnet cellular idle edge test**)
is in `docs/features/party-play.md`. The feature audit is `PARTY_PLAY_AUDIT.md` at repo root (all
findings fixed).

**Party play coordinates the existing player only** — it does not touch transcode/codec/audio/subtitle
behavior, and `position_ticks` remains the single source of truth for progress.

---

## 17. Decision Engine — Gate-Chain + Custom Formats → see `docs/features/decision-engine.md`

Two-stage release evaluation in the grabber: **hard gates** (blocklist /
seed-floor / sample / size-cap, editable at `/admin/automation` → "Grab Gates") decide what's
grabbable, then a **soft score** (custom formats incl. edition/HC/AKA-alternate-title fallback search)
ranks survivors. Auto-pick never grabs a gated release; the interactive admin picker lists gated
releases (with reasons) and can override-grab. Full gate table, custom-format types, flag catalogue,
and AKA fallback details: `docs/features/decision-engine.md`.

---

## 18. Grab Confirmation Flow → see `docs/features/grab-confirmation.md`

Every user-initiated auto-pick action shows the release it would grab and lets the user Grab it /
walk to the Next best / drop to the interactive picker / Cancel, instead of firing straight to the
download client. The background cron path is **untouched** — confirmation only applies where there's
a live user session to show a modal to (cadence and the rest of the scheduling picture:
`docs/features/scheduling.md`). Core split
(`searchAndScoreItem` → `grabSpecificRelease`), the tiered candidate API (`GET /api/grab/candidates`,
`POST /api/grab/confirm`), the shared `<GrabConfirmModal>` client, and the Vitest setup notes are in
`docs/features/grab-confirmation.md`.

---

## 19. Mobile PWA + Web Push Notifications → see `docs/features/pwa-notifications.md`

Installable PWA shell (manifest, service worker, offline fallback) plus VAPID Web Push notifications
on request-available, sent alongside the existing Discord/ntfy channels. The service worker's cache
boundary is load-bearing: it caches **only** static assets + `/offline`, **never** `/api/*` or any
personalized HTML — this app has no external auth gateway and Cache Storage isn't user-scoped, so
caching an authenticated response could leak across accounts on a shared device. VAPID env vars are
in §8. Full detail: `docs/features/pwa-notifications.md`.

---

## 20. Native Phone/TV Apps (Capacitor) → see `docs/features/native-apps.md`

6-phase plan to turn the app into a phone app (Android + iOS) and an Android TV/Fire TV/Google TV
app plus Chromecast casting. **Phase 1 (Android phone wrapper) shipped and emulator-verified
2026-07-14; phases 2-5 not started.** New `native/` directory (sibling to `app/`, outside the
Docker build context) holds the Capacitor project — `capacitor.config.ts` points its WebView at the
live `https://<app-host>` instead of a bundled build, so the existing cookie-session auth
and CSRF check work completely unmodified for the phone/TV wrappers themselves. Testing workflow is
`.claude/skills/test-unified-android/SKILL.md` (headless emulator, driven via adb). Full detail,
including the not-yet-started phases (`/tv` route, Android TV APK, Chromecast's signed-token
requirement): `docs/features/native-apps.md`.

**Android Auto is a separate track, not one of the six phases** — Android Auto allows only *games* as
parked apps today, so watching on the car display is unproven until it renders on a real head unit; the
media (audio) side is supported now and runs from a sideloaded APK. Full plan, gates and fallbacks:
`docs/incomplete/android-auto-plan.md`.
