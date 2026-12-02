# AGENTS.md

Exports a user's own iSKI ski tracks (raw API data, GPX files, photos) from the
two iSKI platforms: **iski.cc** (API at delphi.iski.cc) and **www.iski.app**
("iSKI Tracks"). Two front ends share one core: a Deno CLI and a Chrome
extension (MV3 content script). Both sites are exported strictly separately;
merging / de-duplication is out of scope (a later analysis step).

## Layout

Core — platform-neutral, used by both the CLI and the browser bundle. No
`Deno.*`, no DOM, no Node built-ins:

| File          | Role                                                                         |
| ------------- | ---------------------------------------------------------------------------- |
| `io.ts`       | `Store` (archive storage) and `Log` interfaces, `MemoryStore`, fetch helpers |
| `iski_cc.ts`  | iski.cc exporter: download raw → build GPX; iski.cc timestamp logic          |
| `iski_app.ts` | iski.app exporter (`AppApi` interface); iski.app timestamp logic             |
| `delphi.ts`   | OAuth-signed delphi.iski.cc client with token renewal                        |
| `oauth.ts`    | OAuth 1.0a HMAC-SHA1 signing (WebCrypto)                                     |
| `timezone.ts` | time zone from coordinates, wall clock ↔ UTC, `nearestStoredAs`              |
| `gpx.ts`      | hand-written GPX 1.1 writer (don't swap in an XML/GPX library)               |

CLI (Deno only): `main.ts` (entry, flags), `env.ts` (`.env`, `DenoStore`),
`chrome_login.ts` (logins in a throwaway Chrome profile via the DevTools
protocol), `iski_app_session.ts` (cookie-jar client for iski.app).

Extension: `extension/content.ts` (page button + panel + export wiring, runs in
the site's tab), `extension/background.ts` (toolbar icon), `extension/popup.ts`
/ `popup.html` (menu outside the iSKI sites), `extension/messages.ts`,
`extension/fs_store.ts` (File System Access `Store`), `extension/manifest.json`,
`extension/icons/`. CI and releases: `.github/workflows/extension.yml`.

Tests live next to the code (`*_test.ts`) and use real cases from the data.

## Commands

```sh
deno task test                                     # type-checks the extension, runs all tests
deno task export [cc] [app] [--no-share] [--offline]   # CLI export into out/
deno task extension                                # bundle extension/dist/content.js
deno fmt && deno lint                              # must be clean
```

The CLI needs `ISKI_CONSUMER_KEY` / `ISKI_CONSUMER_SECRET` in `.env` (see
`.env.example` and the `iski-apis` skill); user logins are obtained through
Chrome and stored in `.env` automatically.

## Invariants

- Raw responses are archived byte-for-byte, never re-serialized; downloads skip
  files that already exist; GPX files are always rebuilt from the archive
  (`--offline` needs no network).
- Never trust iSKI's time labels — see the `gpx-timestamps` skill. Changes to
  time handling must keep its cross-checks clean.
- The archive layout (`iski.cc/…`, `iski.app/…`) is shared by the CLI (`out/`)
  and the extension (a user-picked folder); keep it compatible.
- Core must stay browser-safe: no dependency that needs Node.js. CI fails if the
  bundle contains the bundler's `Dynamic require of` shim.
- Creating an iski.cc share link makes that track public. The CLI does it unless
  `--no-share`; the extension only when the user ticks the option.
- The extension requests no permissions and ships no credentials: it runs in the
  user's logged-in tab and reads iski.cc's OAuth consumer from the site's JS.
- Never commit `.env` (tokens, consumer secret, session cookie) or `out/`
  (personal data); both are gitignored. Don't print credentials, and don't put a
  user's personal data (ids, names, locations) in committed files.

## Verifying changes

1. `deno task test`, `deno fmt --check`, `deno lint`.
2. Exporter or GPX changes: copy `out/*/gpx`, run `deno task export --offline`,
   diff — output should be byte-identical unless the change is intended.
3. Time handling: the `gpx-timestamps` cross-check scripts.
4. Extension: `deno task extension`, then the `chrome-extension` skill's
   headless load test. A real export (folder picker, login) needs a human.

## Keeping these docs true

`AGENTS.md` and the skills are the project's only documentation. Whenever you
notice that one of them is outdated or wrong — a renamed file, a changed
command, an API that behaves differently, a quirk that turned out otherwise —
fix it right away, in the same change as the work that revealed it, even if the
task was about something else. When you change behaviour they describe, update
them alongside the code.

## Skills

In `.claude/skills/` (read the `SKILL.md` when the task matches):

- `iski-apis` — endpoints, auth, archive layout and data quirks of both sites
- `gpx-timestamps` — how iSKI labels times per era, how GPX times are derived,
  cross-check scripts
- `chrome-extension` — architecture and constraints, build, headless test,
  releases
