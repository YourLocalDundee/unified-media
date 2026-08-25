# Session handoff — public browsing + corner login widget (2026-08-25)

Replaced the forced `/login` wall with public browsing/streaming and an inline sign-in control in
the header. Commits `7775145` (unrelated pre-existing geo-lookup fix, split out separately — see
below) and `59a9c64` (this change) on `main`. Deployed: `docker compose build unified-frontend &&
docker compose up -d unified-frontend`, container healthy, smoke-tested.

## Why

Every page and every content API previously called `requireAuth()` (`src/lib/dal.ts`), which
`redirect('/login')`s on no session, and an edge-level `proxy.ts` bounced any cookie-less request
to `/login` before that even ran. Anyone reaching the site — even just to browse the library —
hit a full-page login wall first. Decision: browsing and streaming become fully public; only
actions tied to a personal account (settings, admin, requests, watch progress, party hosting,
push, torrent/subtitle search+grab) still require a session. Signing in moves from a dedicated
page to an inline control in the header, in the same corner slot the account menu occupies once
signed in.

## What changed

**`src/proxy.ts`** — removed the blanket "no `unified-session` cookie → redirect to `/login`"
branch and the `PUBLIC_PATHS`/`?from=` machinery it needed. Kept: static-asset passthrough, and
the existing `/play/*?party=` → `/join` guest-flow redirect (unrelated, untouched).

**`src/lib/dal.ts`** — `requireAuth()`'s `redirect('/login')` → `redirect('/')` (there is no
`/login` route left to send Bucket-B pages to; home is where the corner widget always lives).
`getSession()` (already `SessionData | null`, already non-throwing) is what everything below
switched to instead of `requireAuth()`.

**Public now (`getSession()` instead of `requireAuth()`), with a nullable `session?.userId`
threaded through and personalization degrading gracefully instead of erroring:**
- Pages: `/`, `/browse`, `/browse/[id]`, `/browse/discover/[mediaType]/[tmdbId]`, `/library`,
  `/library/[id]`, `/watch/[id]`, `/play/[id]`, `/search`.
- APIs: `api/media/items*`, `api/media/stream/[id]`, `api/media/hls/[id]/[...slug]`,
  `api/media/filters`, `api/media/subtitles/[id]/[streamIndex]`,
  `api/media/subtitles/embedded/[id]/[streamIndex]`, `api/media/series/[id]/next-episode`,
  `api/search`, `api/tmdb/*`.
- Data-layer helpers widened from `userId: string` to `userId: string | null`, short-circuiting
  (empty array / `undefined`, or in SQL a `user_id = NULL` bind that structurally can't match a
  row) rather than needing a caller-side branch: `getWatchState`, `getResumeItems`,
  `getSeriesResumeEpisode` (`src/lib/media-server/library.ts`), `getUserRequests`,
  `getRequestByTmdb` (`src/lib/requests/monitor.ts`), `getNativePlaybackData`
  (`src/lib/media-server/playback.ts` — this one already guarded `userId ?
  getWatchState(...) : undefined` internally, so the widen was a pure type change, no logic
  touched). An anonymous visitor gets the catalog and can play anything; no resume point, no watch
  state, no request-status badge, no admin controls.

**Unchanged — still `requireAuth()`/`requireAdmin()`, still hard-gated:** `/settings/*`,
`/admin/*`, `/downloads/*`, `/requests`, `api/auth/profile/*`, `api/auth/history`,
`api/media/progress`, `api/media/resume`, `api/requests/*`, `api/party/route.ts` (host-creates),
`api/party/[partyId]/leave`, `api/push/*`, `api/automation/profiles`, `api/torrent-search`,
`api/torznab/search`, `api/grab/*`, `api/media/subtitles/search|want|grab`,
`api/media/match-torrent`, `api/jobs/[id]`. (`api/party/guest-session`, `api/party/join`, `/join`
were already public/guest-only — the party guest-join flow is orthogonal to this change and
wasn't touched.)

**`src/components/layout/Header.tsx`** — added a `LoginWidget` component: when `useAuth()`'s
`user` is `null` and not `loading`, the header's account-menu slot renders a "Log In" button
instead of the avatar dropdown. Clicking it opens an inline popover with username/password
(mirrors the deleted login page's form, including the 429-vs-other-403 error-message split from
the geo-fix-adjacent diff that predates this session), `POST /api/auth/login`, then
`AuthContext.refresh()` and close — no navigation. `loading: true` (first client fetch in flight)
renders a neutral placeholder so there's no flash of either state.

**`src/context/AuthContext.tsx`** — `logout()`: `router.push('/login')` → `router.push('/')`.

**Removed:** `src/app/login/page.tsx` (the whole route) and `src/lib/safe-redirect.ts` (its only
consumer, used for the `?from=` open-redirect guard that no longer exists). Stray links repointed
at `/`: `src/app/forgot/page.tsx` ("Back to sign in" ×2 → "Back home"), `src/app/reset-password/page.tsx`
(post-reset button), `src/app/register/page.tsx` (dead redirect — registration's been closed since
before this session; it existed only so old bookmarks don't 404). `src/components/layout/ConditionalLayout.tsx`'s
`AUTH_PATHS` (pages that render chromeless, no header/sidebar) dropped `/login`.

## Verification

`docker build --target builder` (the exact stage the deploy `Dockerfile` uses — full `npm run
build`, which runs the TypeScript check) against the edited tree: **clean**, zero TS errors, all
57 routes compiled and pre-rendered, `/login` absent from the route list. Then the real deploy:
`docker compose build unified-frontend` (same result) → `docker compose up -d unified-frontend` →
container `(healthy)`. Smoke test against the live container with no session cookie: `/` → `200`
(after Next's usual trailing-slash 308), `/login` → `404`, `/api/health` → `200`.

Not done, deliberately: no manual click-through of the corner-widget login flow or of every
now-public page in a browser — verification was build/typecheck + curl smoke tests only. Worth a
real pass next time the site's open: log in from the corner widget, confirm continue-watching/
resume/request-status reappear for a signed-in user, confirm party creation and push subscribe
still gate correctly for an anonymous visitor.

## For the Rust port (`unified-media-rs`)

This is the reference-behavior change `unified-media-rs/docs/PLAN.md` §4 (`um-api`, "Auth comes
first in this area, not last") needs to build *toward*, not the old forced-login behavior it
would have seen if written before 2026-08-25. Summary for that port:
- No route requires a session just to read/stream (§4's future auth middleware/extractor should
  be optional-session by default, not reject-if-absent).
- A short, explicit list of routes stays hard-gated on a session (the "unchanged" list above) —
  port that list as the actual authorization matrix, not "everything needs auth."
  `contracts/openapi.yaml` should record which of the 118 routes are in which bucket once `um-api`
  defines them.
- There's no `/login` page/route in the reference anymore — auth is `POST /api/auth/login` (still
  exists, unchanged) called from a client-side widget, not a page navigation. `um-web` (Leptos,
  §5) needs the equivalent inline control, not a login route.
- Anonymous-safe personalization: routes/handlers that take a user id for personalization
  (watch state, resume, request status) need an optional-user-id code path that returns "no
  personalization" rather than a 401, mirroring the `userId: string | null` widening described
  above.

A note pointing back to this file was added to `unified-media-rs/docs/PLAN.md` §4.
