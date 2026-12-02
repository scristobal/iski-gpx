# iSki exporter to GPX

Download YOUR data from iSKI and save it to disk, raw and in GPX format, either
with a [Chrome extension](#chrome-extension) while you browse the iSKI sites or
with a [command-line script](#command-line). It covers both iSKI platforms, kept
strictly separate (nothing is merged or de-duplicated):

| Site                                                         | Output          |
| ------------------------------------------------------------ | --------------- |
| [iski.cc](https://iski.cc/en/community/tracks) (delphi API)  | `out/iski.cc/`  |
| [iski.app](https://www.iski.app/activity/list) (iSKI Tracks) | `out/iski.app/` |

```
iski.cc/tracks_list.json        the track list, as returned
iski.cc/raw/<id>.share.json     share geometry (~3 s), as returned
iski.cc/raw/<id>.details.json   track details (~500 points), as returned
iski.cc/gpx/<id>.gpx            built from raw/, best geometry per track

iski.app/activities.json        every activity of the list
iski.app/raw/<id>.json          full track view (stats, lifts/runs, pictures,
                                geometry ~2 s), as returned
iski.app/pictures/<id>/…        original photos
iski.app/gpx/<id>.gpx           built from raw/
```

The extension writes this into a folder you pick, the command line into `out/`.
Raw responses are only downloaded once; GPX files are rebuilt from them on every
run, so an interrupted export simply continues.

### Timestamps

iSKI stored the times of older tracks as the local clock time labelled UTC:
iski.cc's track start until early 2020, and the point times of both sites for
2018 to early 2020. The GPX files therefore don't trust those labels: times are
derived from the local clock readings plus the real time zone at the track
(looked up from its coordinates), so every GPX has true UTC times. Each GPX
`<desc>` says which source and interpretation was used.

### iski.cc share links

The best iski.cc geometry is only served for shared tracks. Tracks that were
never shared need a share link created first, which makes that track viewable by
anyone with the link. The extension only does that when you tick the option; the
command line does it unless you pass `--no-share`. Without a link, those tracks
fall back to the ~500-point details.

## Chrome extension

Works in desktop Chrome, Edge and other Chromium browsers (it needs the File
System Access API to save into a folder). It asks for no permissions: it only
adds a button to iski.cc and www.iski.app, and the export runs in that tab with
the login you already have there.

1. Download `iski-export-extension-<version>.zip` from the
   [latest release](https://github.com/scristobal/iski-gpx/releases/latest) and
   unzip it (or build it yourself: `deno task extension`, then use the
   `extension/` folder).
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and choose the unzipped folder.
3. Go to [iski.cc](https://iski.cc/en/community/tracks) or
   [iski.app](https://www.iski.app/activity/list) and log in.
4. Click **⬇ My iSKI data** (bottom right), then **Choose folder & download**.
   Pick the same folder for both sites; keep the tab open until it says Done.

### Releasing

GitHub Actions (`.github/workflows/extension.yml`) tests and builds the
extension on every push; the zip is attached to each run as an artifact. Pushing
a version tag publishes a GitHub release with the zip, using the tag as the
extension version:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

## Command line

### Setup

iski.cc requests are signed with OAuth 1.0a like the website does, which needs
the website's own OAuth consumer in a `.env` file (`cp .env.example .env`):

- `ISKI_CONSUMER_KEY` / `ISKI_CONSUMER_SECRET`: they ship in the site's
  JavaScript. Open `https://iski.cc/en/js/App.<hash>.js` (see the dev tools
  Sources tab) and search for `consumer:{key:`. The secret is right there, the
  key is the string assigned to the variable named as `key`.

Your logins are handled for you: when `.env` has no iski.cc token
(`ISKI_OAUTH_TOKEN*`) or iski.app session (`ISKI_APP_COOKIE`), or the stored one
has expired, the export opens Chrome (or Chromium) with a fresh temporary
profile on that site. Log in there; the script picks up the token or session
cookie, closes Chrome, deletes the profile, saves it to `.env` and carries on.

### Usage

```sh
deno task export              # both sites
deno task export cc           # iski.cc only
deno task export app          # iski.app only
deno task export --no-share   # never create iski.cc share links
deno task export --offline    # only rebuild GPX files from out/, no network
deno task test                # tests, plus a type check of the extension
deno task extension           # build the Chrome extension
```
