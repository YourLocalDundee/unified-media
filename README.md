# Unified Media

A self-hosted media server I built and run on my home server. It lets me browse and play my own movie and TV library in a browser or on an Android phone, with live transcoding, subtitles and watch parties, and it handles requests and the download pipeline behind them. It replaced a stack of separate off-the-shelf apps with one app I wrote myself.

It runs at [minijoe.dev](https://minijoe.dev).

## What it does

- **Browse and play** the library from one place, with continue watching, series, seasons and episodes.
- **Live transcoding to HLS** with hardware acceleration (VAAPI), so a file plays on whatever device asks for it.
- **Subtitles** pulled out of the video file and converted to WebVTT, or fetched from OpenSubtitles.
- **Party play**, where a group watches the same thing in sync over WebSockets.
- **Requests and automation** that search across indexers, rank releases by quality, and grab, import and upgrade titles on a schedule.
- **Notifications** as an installable web app (PWA), plus an Android app built with Capacitor.
- **Its own sign-in** with sessions, CSRF protection and admin pages limited to my home network.

## Built with

| Part | Tools |
|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS |
| Data | SQLite through better-sqlite3 |
| Media | ffmpeg, HLS, VAAPI hardware transcoding |
| Mobile | Capacitor (Android) |
| Testing | Vitest |
| Hosting | Docker and Docker Compose behind a Caddy reverse proxy |

By the numbers, there are about 58,000 lines of TypeScript and TSX across 383 files, with 116 API routes and 45 pages.

## The Rust rewrite

I'm rewriting the whole app in Rust in [unified-media-rs](https://github.com/YourLocalDundee/unified-media-rs), about 72,500 lines of Rust so far. The goal is to replace this TypeScript app completely. Until the Rust version does everything this one does, this app keeps running and serves as the reference for how every route and job should behave.

Where the Rust version stands:

- **Done.** The indexer service (the same 24 indexers, with per-indexer timeouts, circuit breaking and Prometheus metrics), the automation service (all eight background jobs), and the media service (transcoding, HLS serving and subtitles, built so the path traversal problem from my security audit of the TypeScript version cannot happen).
- **Mostly done.** The API service, with sign-in and sessions, the public browsing routes, accounts, watch progress, downloads, watch parties, the full request and grab flow, and the admin pages, each checked against an OpenAPI contract of all 141 operations.
- **Still to come.** The rest of the API (media scan, subtitles and the deep health check), Web Push, a Leptos web frontend and Tauri mobile apps.

1,083 tests pass, plus a corpus of 56,408 release-name parsing and ranking cases captured from the TypeScript version.

## Repo layout

| Folder | What's in it |
|---|---|
| `app/` | The Next.js app, its Dockerfile and its Caddy config |
| `native/` | The Capacitor Android app |
| `docs/` | Feature write-ups, audits, plans and session notes |
| `scripts/` | Helper scripts |

## More docs

- [SETUP.md](SETUP.md) covers how to configure and deploy it.
- [FEATURE_STATUS.md](FEATURE_STATUS.md) tracks what's built.
- [CHANGELOG.md](CHANGELOG.md) lists changes over time.
- [docs/README.md](docs/README.md) is the index for everything in `docs/`.

## Author

Joseph Medeiros, [github.com/YourLocalDundee](https://github.com/YourLocalDundee)
