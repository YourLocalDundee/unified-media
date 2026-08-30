# Android Auto — watch on the car display — implementation plan

Status: **PROPOSED — no code written. Researched 2026-08-29.**

Goal: while the phone is playing something from Unified Media, put it on the car's display via
Android Auto and watch it there. This is not officially supported by Android Auto today — see §0
before reading any further. This plan is written so a future session with no memory of this one
can execute it.

---

## 0. The constraint, up front

Android Auto (phone projection — the phone runs the app, the head unit is a display) supports
exactly **one** parked-app category today: games. That's not a paraphrase; it's the platform docs
verbatim: "Games are the only parked app category supported by Android Auto at this time."
Video-on-Android-Auto has been announced (Google blog, May 2026) but is not shipped — it's
rolling out "later in 2026," requires **Android 17 or higher on the phone**, and needs a
compatible vehicle. Android Automotive OS (AAOS, "Google built-in" — Android running in the car
itself, a different platform from Android Auto) supports video parked apps *today*, but only if
the car in question is AAOS, not Android Auto projection.

What that leaves for a sideloaded personal APK, right now:

- **Media (audio) apps** — fully supported, sideloadable, no waiting on anything. Android Auto
  gives it the standard driver-safe browse/playback UI. Audio only, no video surface.
- **Parked apps** — the sideload path exists (Android Auto's developer "Unknown sources" setting
  explicitly covers parked apps, just not Car App Library template apps), but the only documented
  supported category is games. Whether the car launcher actually lists a video-flavored parked
  app today is undocumented and untested — nobody has verified it either way.

So this plan splits into two tracks:

- **Track A — audio.** Ships today. Fully supported, well-documented, no gates beyond writing the
  code.
- **Track B — video on the car screen.** Experimental now, official later in 2026 (Android 17+
  phone side). Say plainly: **Track B is not done until it renders on a real head unit.** A
  green Gradle build and a working emulator prove nothing about whether Android Auto's car
  launcher will show it, run it, or reject it outright.

---

## 1. What exists today

### The native shell

`native/` is a Capacitor shell — a WebView pointed at the live site, not a bundled build.

| Fact | Where |
| --- | --- |
| App id / name | `dev.minijoe.unified` / "Unified Media" — `native/capacitor.config.ts` |
| WebView target | `server.url = 'https://minijoe.dev/unified'`, `cleartext: false` — `native/capacitor.config.ts` |
| `applicationId` / SDKs | `dev.minijoe.unified`, minSdk 24, compileSdk 36, targetSdk 36, versionCode 1 — `native/android/app/build.gradle`, `native/android/variables.gradle` |
| Only source file | `native/android/app/src/main/java/dev/minijoe/unified/MainActivity.java` |
| Manifest today | One Activity (`MainActivity`, MAIN/LAUNCHER, `singleTask`, `exported=true`), a `FileProvider`, `INTERNET` — `native/android/app/src/main/AndroidManifest.xml`. Nothing car-related exists yet. |
| Language | Java only. No Kotlin plugin anywhere in the project. |
| Toolchain (this machine) | Gradle 8.14.3, AGP 8.13.0, JDK 21.0.12+8 pinned via `org.gradle.java.home` in `~/.gradle/gradle.properties`, Android SDK at `~/Android/Sdk` (`platforms;android-36`, `build-tools;36.0.0`, `platform-tools`, emulator, `system-images;android-36;google_apis;x86_64`, AVD `unified_media_test`). **DHU is not installed.** |
| Build workflow | `.claude/skills/test-unified-android/SKILL.md` — `cap sync android` must run inside a node container first (no Node on the host; it regenerates the gitignored `capacitor-cordova-android-plugins/` module), then `./gradlew assembleDebug` from `native/android/`. Reference that skill rather than re-deriving the steps here. |
| Generated/gitignored | `native/node_modules/`, `native/android/.gradle/`, `native/android/build/`, `native/android/app/build/`, `native/android/capacitor-cordova-android-plugins/`, `app/src/main/assets/public`, `app/src/main/assets/capacitor.config.json`, `app/src/main/assets/capacitor.plugins.json`, `app/src/main/res/xml/config.xml` |
| `res/xml/` | Already exists in the app module (`file_paths.xml`, generated `config.xml`) |
| Web-side bridge | `app/src/components/native/NativeAppBridge.tsx`, mounted in `app/src/app/providers.tsx`. `@capacitor/core` and `@capacitor/app` are dependencies of `app/package.json`, not just `native/package.json` — in `server.url` mode the WebView runs the site's own bundle, so any native-shell behavior has to live in `app/`, not `native/`. |
| Phase history | `docs/features/native-apps.md`: 6-phase Capacitor plan. Phase 1 (Android phone wrapper) shipped, emulator-verified 2026-07-14. Phases 2–5 (iOS, `/tv` route, Android TV, Chromecast) not started. **Android Auto is a new track, not one of those six phases.** |

### The server API

Served at `https://minijoe.dev/unified`. `app/next.config.ts:22` sets `basePath: '/unified'`; the
comment at that line notes basePath covers pages/`<Link>`/router.push/assets but **not** raw
`fetch()` — Caddy rewrites `/api/*` → `/unified/api/*` at the edge instead, so routing lives in
two places. For a native client this doesn't matter: use
`https://minijoe.dev/unified/api/...` as the one canonical base and you never touch the edge
rewrite at all.

| Endpoint | Auth | Notes |
| --- | --- | --- |
| `GET /api/media/items` | none | `q`, `type`, `limit` (clamped 1–200, default 50), `offset`. No `q`/`type` → recently-added. `app/src/app/api/media/items/route.ts` |
| `GET /api/media/items/[id]` | none | Item detail |
| `GET /api/media/filters` | none | Filter facets |
| `GET /api/media/series/[id]/next-episode` | none | Autoplay-next lookup |
| `GET /api/media/stream/[id]` | none | Direct file stream, correct single-range byte-range handling, 206/416 per RFC 7233, MIME by extension |
| `GET /api/media/hls/[id]/a{N}/master.m3u8` + relative `seg#####.ts` | none | `a{N}` = audio-relative track index; optional `?hw=software` on the manifest request only |
| `GET /api/media/resume` | cookie session | Continue Watching list |
| `POST /api/media/progress` | cookie session | `{ mediaId, positionTicks, played? }` |
| `GET /api/media/seasons/[seasonId]/episodes` | cookie session | Episode listing |
| Subtitle search | cookie session | — |

Gotchas to design around, all real. Two come from reading the source; three more, numbered
continuously, come from the live checks in the next subsection.

1. **Episode listing needs a session, series/movie listing does not.** A logged-out car client
   can browse Movies and see a TV series exists, but cannot drill into its seasons/episodes
   without a cookie. Design the browse tree so a logged-out session degrades to "movies + flat
   browse" instead of erroring.
2. **HLS forward-seek returns 503.** The transcode is linear (`app/src/lib/media-server/hls`
   pipeline; documented at the top of `app/src/app/api/media/hls/[id]/[...slug]/route.ts`). A
   segment request ahead of the current transcode position polls for 10s then returns **503 with
   `X-Transcode-Status: segment-not-ready` and `Retry-After: 5`**. Seeking forward past the
   transcode head fails outright — the player has to treat this as "not ready yet," not as an
   error, and retry per `Retry-After`. Manifests are `no-cache`; segments are immutable, cached a
   year. Tier selection happens once, when the transcode starts, in `chooseTier()`
   (`app/src/lib/media-server/transcode.ts:133`) — there is currently no height/bitrate parameter
   on the HLS route (relevant to Track B, §6).

CSRF: `POST /api/media/progress` calls `verifyOrigin(req)` (`app/src/lib/csrf.ts:24`), which
returns true when the request carries **no `Origin` header at all** (`:27` — absent Origin means
same-origin or server-to-server, both allowed). A native OkHttp POST that simply doesn't set an
`Origin` header passes. Setting a *wrong* Origin fails closed with 403 — the check is an exact
match against `NEXT_PUBLIC_APP_URL` plus `ADDITIONAL_ALLOWED_ORIGINS`. So: never set an Origin
header from the car client.

Resume tracking: `getResumeItems()` (`app/src/lib/media-server/library.ts:233`) returns items with
`played = 0`, `position_ticks > 0`, type in `('movie','episode')`, ordered by `updated_at DESC` —
that's what feeds Continue Watching, and it's the server-side half of the handoff in §7. The web
player checkpoints progress on play start (`app/src/components/media/VideoPlayer.tsx:986`), on a
10s interval while playing (`:990`), on pause (`:1010`), and on stop/ended/unmount
(`reportStop()`, defined `:488`, called from several teardown paths including `:1034`).

### Verified against production, 2026-08-29

Everything above was confirmed with live requests from outside the LAN, not read off the source.
Re-run these if the app changes; they are the assumptions the whole plan rests on.

```
GET  /unified/api/media/items?limit=1   → 200 application/json      (no cookie)
GET  /api/media/items?limit=1           → 200                        (Caddy rewrite form also works)
GET  /unified/api/media/stream/{id}     → 206, Accept-Ranges: bytes,
                                          Content-Range: bytes 0-1023/6672144706,
                                          Content-Type: video/x-matroska
GET  /unified/api/media/resume          → 307, Location: /
POST /unified/api/media/progress        → 307  (no Origin header sent → CSRF passed, auth redirected)
```

Three things fall out of that:

3. **Authed endpoints redirect, they do not 401.** `requireAuth()` sends a **307 to `/`**, so an
   OkHttp client with its default `followRedirects(true)` chases it and hands back the HTML home
   page with status **200**. A JSON parse then fails somewhere far from the cause. Build the car
   client with `followRedirects(false)` and treat any 3xx on `/api/media/resume` or
   `/api/media/progress` as "no session — degrade to public browse", never as an error to retry.
4. **The CSRF-passes-without-Origin behaviour is confirmed end to end,** not just read from
   `csrf.ts`: the `POST /api/media/progress` above reached `requireAuth()` and was redirected,
   which it could only do after `verifyOrigin()` returned true.
5. **Bitrate is a real problem, with a number on it.** The first item in the library is a
   **6.67 GB MKV** — roughly 6 Mbps, about 3 GB per hour. Direct-playing that over the phone's
   cellular connection in a car is not viable on any normal plan. This is what makes the capped
   HLS ladder in §6 a requirement.

---

## 2. Architecture

One APK, three faces:

1. **Existing Capacitor WebView on the phone** — unchanged.
2. **`MediaLibraryService`** for Android Auto's media surface (Track A, audio).
3. **A `CAR_LAUNCHER` Activity with media3 `PlayerView`** for parked video (Track B), sharing the
   same ExoPlayer / `MediaSession` as the service, so park→drive degrades to audio instead of the
   stream just stopping.

### Code location: new library module `native/android/car/`

`native/android/app/` is Capacitor-generated territory — `cap sync` and `cap add android` rewrite
files there. A new **Android library module** keeps car code out of that blast radius: its
manifest merges its `<service>`/`<activity>` declarations into the app manifest at build time, so
only three lines of already-generated files change (see §4's exit criteria). Add it with:

```
// native/android/settings.gradle — add before "apply from: 'capacitor.settings.gradle'"
include ':car'
project(':car').projectDir = new File('./car/')
```

```
// native/android/app/build.gradle — add to dependencies {}
implementation project(':car')
```

**Alternative considered and rejected:** put everything directly in `:app`. Fewer moving files,
but every future `cap sync` / `cap add android` becomes a risk to car code sitting in
Capacitor-owned territory. The module boundary costs one `settings.gradle` include and buys
permanent insulation from that regeneration.

### Language: Kotlin, Views + media3 `PlayerView`, no Compose

Head units are typically 800×480 at 160dpi. `PlayerView` gives the surface and transport controls
for free at that resolution; adding the Compose toolchain to a Java Capacitor project buys nothing
here. This does mean adding Kotlin to a project that's Java-only today: the Kotlin Android plugin
goes in the root `build.gradle` `buildscript.dependencies` classpath (alongside the existing
`com.android.tools.build:gradle:8.13.0`) and gets applied in `app/build.gradle` and in the new
`:car` module's `build.gradle`. Flagged again as an open decision in §10 — it's a real toolchain
change, not a rubber stamp.

### Dependencies (all media3 **1.11.0**, latest stable, July 2026)

```
androidx.media3:media3-exoplayer:1.11.0
androidx.media3:media3-session:1.11.0
androidx.media3:media3-ui:1.11.0
androidx.media3:media3-exoplayer-hls:1.11.0
androidx.media3:media3-datasource-okhttp:1.11.0
```

**Hold off on `androidx.car.app:app`.** `CarConnection` (from that artifact) plus
`context.display?.displayId != DEFAULT_DISPLAY` is the documented way to detect that you're
running on Android Auto — but depending on `androidx.car.app` risks Android Auto classifying the
whole app as a Car App Library app, and Car App Library apps are explicitly excluded from the
unknown-sources sideload path (§0). Start with display-id detection only
(`context.display?.displayId != Display.DEFAULT_DISPLAY`, no car library dependency). Add
`CarConnection` later, and re-test that sideloading still works, only if display-id detection
turns out to be insufficient.

---

## 3. Phase 0 — gates

No code in this phase. Output is a decision: which track is live on the actual hardware being
used.

| Check | Command / action |
| --- | --- |
| Phone Android version | `adb shell getprop ro.build.version.release` — need ≥15 for parked apps at all, ≥17 for Google's official AA video track |
| Android Auto app version | `adb shell dumpsys package com.google.android.projection.gearhead \| grep versionName` |
| Enable AA developer mode | On the phone: Android Auto settings → About → tap the **Version** section 10 times → accept "Allow development settings?" |
| Enable Unknown sources | Android Auto overflow menu → Developer settings → **Unknown sources** (this is what allows a sideloaded, non-Play-reviewed APK to register as a media app or parked app at all) |
| Install DHU | `sdkmanager "extras;google;auto"` → lands at `SDK_LOCATION/extras/google/auto/desktop-head-unit` → `chmod +x desktop-head-unit`. Linux needs GLIBC 2.32+ and the apt packages `libc++1` `libc++abi1`. |
| Record car type | Is the target car Android Auto projection, or Google built-in (AAOS)? Different platform, different rules (§0, §9's fallback ladder). |

Already checked on the dev box, 2026-08-29 — do not re-derive:

- **DHU is not installed.** `sdkmanager --list` shows `extras;google;auto` version **2.0**
  available, so the install command above is known-good.
- **No phone is attached over adb** (`adb devices` is empty). Every phone-side check in the table
  needs the device plugged in and USB debugging on; none of them can be done from this box alone.

Two honest problems to flag before starting, not after:

- **Installing `libc++1`/`libc++abi1` needs sudo.** If this session doesn't have it, DHU install
  blocks here — say so rather than silently skipping ahead.
- **The DHU is a GUI application.** If this machine is being driven headlessly (true of the dev
  box as of this writing), the DHU needs a display: X/Wayland forwarding, or Xvfb plus VNC. Sort
  this out before Phase 5's DHU verification step, not during it.

DHU run sequence, once installed: enable AA dev mode on the phone, tap "Start head unit server" in
the AA developer menu, `adb forward tcp:5277 tcp:5277`, then run `./desktop-head-unit`. Config
lives at `~/.android/headunit.ini` (`resolution` one of `800x480` / `1280x720` / `1920x1080`,
`dpi` default 160, plus `marginwidth`/`marginheight`/`cropmargins`/`normalizedpi`/`framerate`/
`inputmode`). Runtime keys once it's running: `U` = `restrict none` (no driving restrictions, i.e.
parked), `Shift+U` = `restrict all` (simulates driving — this is how you test the motion-exit path
in §6 without a car), `dpad` for navigation, `day`/`night` for theme.

Canonical test configurations (from the parked-apps docs):

| Config | Resolution | dpi | Extra flags |
| --- | --- | --- | --- |
| Small Landscape (default, most common) | 800×480 | 160 | — |
| Wide Landscape | 1920×1080 | 160 | `marginheight 596 normalizedpi cropmargins` |
| Portrait | 1920×1080 | 160 | `marginwidth 878 normalizedpi cropmargins` |

Apps must not be significantly pillarboxed on landscape screens (quality guideline DO-2) — test
against all three, not just the default.

---

## 4. Phase 1 — native scaffolding

New library module `native/android/car/`:

| File | Purpose |
| --- | --- |
| `build.gradle` | Kotlin Android library module; the media3 1.11.0 dependency set from §2; `namespace "dev.minijoe.unified.car"` |
| `src/main/AndroidManifest.xml` | Declares the `<service>` and `<activity>` that Phases 2–3 add — starts near-empty, grows as those land |
| `api/UnifiedApi.kt` | OkHttp client, one `BASE_URL = "https://minijoe.dev/unified"` constant, thin wrappers for every endpoint in §1's table, parsed with `org.json` (no serialization library needed for this shape of response) |
| `api/CookieBridge.kt` | `CookieManager.getInstance().getCookie("https://minijoe.dev")` → forwarded as a `Cookie:` header, so the authed endpoints (`resume`, episode listing) work off the WebView's existing session. Must degrade cleanly to browse-only (movies + flat items, no resume, no episode drill-down) when there's no cookie — this is the logged-out path from §1's gotcha #1, not an error state. |
| `MediaSourceFactory.kt` | Builds a media3 `MediaSource`: direct-play `https://minijoe.dev/unified/api/media/stream/{id}` first, HLS (`.../hls/{id}/a0/master.m3u8`) as fallback |

Plus three edits to already-generated files:

- `native/android/settings.gradle` — add `include ':car'` (per §2)
- `native/android/app/build.gradle` — add `implementation project(':car')`
- `native/android/build.gradle` — add the Kotlin Android plugin classpath (per §2's Kotlin
  decision), alongside the existing `com.android.tools.build:gradle:8.13.0` line

**Exit criteria:** `cap sync android` (in the node container per the `test-unified-android` skill)
then `./gradlew assembleDebug` from `native/android/` is green, and the phone app still launches
on the emulator exactly as it did in the Phase 1 native-apps verification — this phase must not
regress the existing shipped wrapper. Confirm via the `test-unified-android` skill's normal
drive/screenshot flow.

---

## 5. Phase 2 — Track A, the media (audio) app

Fully supported, works with sideloading, no waiting on anything. This is the part of the plan that
should ship regardless of how Track B turns out.

- `PlaybackService : MediaLibraryService` in `:car` — owns an ExoPlayer instance and a
  `MediaLibrarySession`, built from the sources in `MediaSourceFactory.kt`.
- Manifest service declaration: `android:foregroundServiceType="mediaPlayback"`,
  `android:exported="true"`, intent-filters for both `androidx.media3.session.MediaLibraryService`
  (the modern one) and the legacy `android.media.browse.MediaBrowserService` action (Android Auto
  still probes for the legacy action on some paths — declare both).
- Permissions to add to the merged manifest: `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `POST_NOTIFICATIONS` (targetSdk is 36, so the notification
  permission needs a runtime request path — `MediaLibraryService` handles the media notification
  itself, but the app still has to have been granted the permission).
- `res/xml/automotive_app_desc.xml`:
  ```xml
  <automotiveApp>
      <uses name="media" />
  </automotiveApp>
  ```
  referenced from the manifest via
  `<meta-data android:name="com.google.android.gms.car.application" android:resource="@xml/automotive_app_desc"/>`.

**Browse tree:**

| Node | Backing call | Notes |
| --- | --- | --- |
| Continue Watching | `GET /api/media/resume` | Authed only — hidden/empty when logged out |
| Movies | `GET /api/media/items?type=movie` | Public |
| TV | `GET /api/media/items?type=series` → seasons → `GET /api/media/seasons/[seasonId]/episodes` | The episode leaf needs a session (§1 gotcha #1) — show series/seasons regardless, gate only the episode leaf on auth state |
| Recently Added | `GET /api/media/items` (no `q`/`type`) | Public |
| Search | `onSearch()` → `GET /api/media/items?q=...` | Public |

Artwork: use the TMDB poster URLs already present on the item objects — no new image pipeline
needed.

Progress write-back: `POST /api/media/progress` with `{ mediaId, positionTicks, played? }` on
pause/stop and on an interval while playing, mirroring the web player's cadence
(`VideoPlayer.tsx:990`/`:1010`/`:488`). Send with **no `Origin` header** so `verifyOrigin()`
(`csrf.ts:27`) passes.

---

## 6. Phase 3 — Track B, parked video

`CarVideoActivity` in `:car`:

- `<category android:name="android.intent.category.CAR_LAUNCHER" />` on a standard MAIN
  intent-filter — this is the actual parked-app declaration mechanism (not a template, not the Car
  App Library).
- `android:resizeableActivity="true"`.
- Adaptive landscape layout sized to avoid pillarboxing (quality guideline DO-2) — test at all
  three configurations in §3's table, not just the default.
- Touch targets sized for 800×480 @ 160dpi, since that's the most common configuration.

**The `appCategory` experiment.** Declare `android:appCategory="video"` on `<application>` first —
that's the honest declaration, and it's what Google will require once AA video actually ships. If
the car launcher doesn't list the app at all, try `android:appCategory="game"` as a pure
diagnostic, purely to learn whether the launcher filters on this attribute at runtime (the docs
don't say either way). Be explicit about what that diagnostic means: declaring `game` for a video
app is a misdeclaration, defensible only for a sideloaded personal APK that will never reach Play,
and it must never be used if this app is ever submitted to Play — Google's review process rejects
parked-app submissions that misuse the games category for non-game content.

**Playback continuity:** bind to the same `MediaSession` the `PlaybackService` from Phase 2 owns,
via `MediaController`, so switching between the audio surface and the video surface doesn't
restart the stream.

**Entry point**, resolved in this order:
1. Local handoff state from Phase 4 (exact, instant).
2. `/api/media/resume` first row (fresh to within one progress-checkpoint interval).
3. Browse grid (cold start, nothing to resume).

**Motion handling:** Android Auto closes parked apps outright when it detects vehicle motion. On
that transition: clear the video surface, keep the `MediaSession` playing audio through the
existing Phase 2 service, and write progress. Park to watch, drive to keep listening — the video
activity dying on motion is the platform's designed behavior; build around it instead of trying
to defeat it.

**Bandwidth:** the phone is on cellular in a moving car (even parked, assume no reliable wifi).
Direct-playing a remux (`/api/media/stream/{id}`) won't hold up — prefer the HLS ladder
(`/api/media/hls/{id}/a0/master.m3u8`) with a bitrate cap. This is the one place this plan may
require a **server-side** change: the HLS route has no height/bitrate parameter today (§1)
— tier selection is a one-time decision in `chooseTier()`
(`app/src/lib/media-server/transcode.ts:133`) made when the transcode starts, with no per-request
override. Adding one is in scope for this plan; see §10.

The forward-seek constraint from §1 is a playback-behavior requirement here, not only a server
fact: a 503 with `X-Transcode-Status: segment-not-ready` means "not ready yet, retry per
`Retry-After`". The car player has to treat it that way instead of surfacing a playback error.

---

## 7. Phase 4 — the handoff

Two mechanisms. Both are cheap; build both.

**Server path (no new API).** The web player already checkpoints progress
(`VideoPlayer.tsx:986`/`:990`/`:1010`/`:488`), so the car reads `GET /api/media/resume` and takes
the first row. Freshness is bounded by one progress-checkpoint interval (10s while playing). Works
for any authed device, no coordination needed, but not instant and not usable logged out.

**Local path (exact, instant, works logged out).** A small Capacitor plugin `CarBridgePlugin`
living in the `:car` module, exposing `setNowPlaying({ mediaId, positionTicks, title, posterUrl,
paused })`. Called from `app/src/components/native/NativeAppBridge.tsx` every time the web player
reports progress. Persisted to `SharedPreferences`, read by `CarVideoActivity` on launch. This
web-side call site lives in `app/`, not `native/`, for the same reason `@capacitor/core` and
`@capacitor/app` are `app/package.json` dependencies (§1): in `server.url` mode the WebView runs
the site's own bundle, so any behavior that needs to observe web player state has to live where
that state actually is.

**Reverse direction:** the car writes progress on stop (`POST /api/media/progress`, same call as
Phase 2/3) so the phone resumes at the right spot after the car session ends.

---

## 8. Phase 5 — verification matrix

| What's being proven | Headless on this machine | DHU | Real car |
| --- | --- | --- | --- |
| Gradle build stays green | Yes — `./gradlew assembleDebug` | — | — |
| Phone app still installs/launches | Yes — emulator via `test-unified-android` skill | — | — |
| Media browse tree is correct | Yes — drive it with a test `MediaBrowser`/`MediaController` client against the running service | — | — |
| Car launcher lists the app at all | No | Yes | Yes |
| Parked video activity actually renders | No | Yes | Yes (final proof) |
| Touch works at 800×480 | No | Yes | Yes |
| Motion-exit behavior (`restrict all`) | No | Yes (simulated via `Shift+U`) | Yes (real proof) |
| Audio routing through car speakers | No | Partial (DHU audio path is not identical to a real head unit) | Yes |
| Cellular bitrate behavior in a moving vehicle | No | No | Yes |

**Track B is not proven until it renders on a real head unit.** Everything above the DHU row can
be faked or simulated; nothing below it can.

---

## 9. Phase 6 — fallback ladder if Android Auto refuses

1. Submit the video-on-Android-Auto interest form
   (`https://forms.gle/VsXEdDEBidxw8q8u8`) and re-check once the phone reaches Android 17.
2. Ship Track A alone. Audio in the car, video stays on the phone screen. This is a complete,
   useful outcome on its own, not a consolation prize — it's fully supported today.
3. If the target car turns out to be Google built-in (AAOS) rather than Android Auto projection,
   the `:car` module is most of an AAOS video app already. Add `android:appCategory="video"`, add
   `<uses-feature android:name="com.android.car.background_audio_while_driving"
   android:required="false" />`, and distribute through an internal test track. AAOS supports
   video parked apps and Widevine L3 today — this path doesn't need to wait for anything.
4. **Explicitly out of scope:** HDMI input, screen-mirroring hacks, third-party Android Auto
   sideload wrappers. All three break on every Android Auto update and aren't worth building
   against a platform that can and does change out from under them.

---

## 10. Open decisions for the user

- **Bandwidth cap in the car:** add a height/bitrate query parameter to the HLS route (server
  change to `chooseTier()`), or accept direct play / unmodified HLS over cellular and see how it
  holds up.
- **`appCategory=video` vs running the `game` diagnostic:** whether it's worth the misdeclaration
  described in §6 just to learn whether the car launcher filters on this attribute.
- **Whether Track A is in scope at all,** or this plan should be treated as video-only (Track A
  ships almost for free once §4's scaffolding exists, but it's still scope someone has to want).
- **Whether adding Kotlin to the Capacitor project is acceptable** — it's been Java-only up to
  now, and this plan introduces the Kotlin Android plugin to build the car module.

---

## 11. Risks

| Risk | Note |
| --- | --- |
| Play's category-review rule isn't necessarily the runtime gate | Google Play's rejection-for-misuse rule is a *distribution* review rule. The actual runtime gate for a sideloaded APK is the unknown-sources toggle plus whatever the car launcher filters on internally — and that filtering behavior is undocumented and unverified either way. |
| DHU needs a GUI plus one sudo apt step | Flagged in §3 — resolve before Phase 5, not during it. |
| `cap sync` / `cap add android` regenerates app-module files | Mitigated by the `:car` library module boundary (§2) — car code isn't in the regenerated path. |
| `androidx.car.app` may reclassify the app | Could void the unknown-sources sideload path entirely (§2). Deferred, not adopted, until display-id detection proves insufficient. |
| Android Auto updates can change parked-app behavior with no notice | This is a platform the app doesn't control; expect re-verification after AA updates, not a one-time pass. |
| media3 1.11.0 against minSdk 24 | Fine — no incompatibility. targetSdk 36 does require the runtime `POST_NOTIFICATIONS` permission flow (Phase 2). |

---

## 12. Sources

- [Parked apps overview](https://developer.android.com/training/cars/parked) — category support table: Android Auto = games only, AAOS = video/games/browsers
- [Android Auto parked apps](https://developer.android.com/training/cars/parked/auto) — "games are the only parked app category supported by Android Auto at this time"
- [Video apps (parked)](https://developer.android.com/training/cars/parked/video) — `appCategory="video"`, background-audio-while-driving feature, DD-2 pause-on-restriction rule
- [Games apps (parked)](https://developer.android.com/training/cars/parked/games) — `appCategory="game"` declaration
- [Android Auto platform overview](https://developer.android.com/training/cars/platforms/android-auto) — phone-projection model vs AAOS
- [Testing on Android Auto](https://developer.android.com/training/cars/testing) — unknown-sources developer setting, what it does and doesn't cover
- [Desktop Head Unit](https://developer.android.com/training/cars/testing/dhu) — install, config, runtime commands, canonical test resolutions
- [Media apps for cars](https://developer.android.com/media/implement/surfaces/cars) — `MediaLibraryService`, `automotive_app_desc.xml`
- [media3 release notes](https://developer.android.com/jetpack/androidx/releases/media3) — 1.11.0 is current stable
- [What's new in Android for Cars, May 2026](https://developer.android.com/blog/posts/whats-new-in-android-for-cars-unifying-platforms-and-unlocking-premium-experiences) — video-on-Android-Auto announcement, Android 17+ requirement, interest form
