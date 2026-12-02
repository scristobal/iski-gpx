# iSki exporter to GPX

Simple script to download YOUR data from iSKI and save it to disk, raw and in
GPX format. It covers both iSKI platforms, kept strictly separate (nothing is
merged or de-duplicated):

| Site                                                         | Output          |
| ------------------------------------------------------------ | --------------- |
| [iski.cc](https://iski.cc/en/community/tracks) (delphi API)  | `out/iski.cc/`  |
| [iski.app](https://www.iski.app/activity/list) (iSKI Tracks) | `out/iski.app/` |

```
out/iski.cc/tracks_list.json        the track list, as returned
out/iski.cc/raw/<id>.share.json     share geometry (~3 s), as returned
out/iski.cc/raw/<id>.details.json   track details (~500 points), as returned
out/iski.cc/gpx/<id>.gpx            built from raw/, best geometry per track

out/iski.app/activities.json        every activity of the list
out/iski.app/raw/<id>.json          full track view (stats, lifts/runs, pictures,
                                    geometry ~2 s), as returned
out/iski.app/pictures/<id>/…        original photos
out/iski.app/gpx/<id>.gpx           built from raw/
```

Raw responses are only downloaded once; GPX files are rebuilt from them on every
run.

### Timestamps

iSKI stored the times of older tracks as the local clock time labelled UTC:
iski.cc's track start until early 2020, and the point times of both sites for
2018 to early 2020. The GPX files therefore don't trust those labels: times are
derived from the local clock readings plus the real time zone at the track
(looked up from its coordinates), so every GPX has true UTC times. Each GPX
`<desc>` says which source and interpretation was used.

### iski.cc share links

The best iski.cc geometry is only served for shared tracks. Tracks that were
never shared get a share link created first, which makes that track viewable by
anyone with the link. Pass `--no-share` to skip that; those tracks then fall
back to the ~500-point details.

## Setup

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

## Usage

```sh
deno task export              # both sites
deno task export cc           # iski.cc only
deno task export app          # iski.app only
deno task export --no-share   # never create iski.cc share links
deno task export --offline    # only rebuild GPX files from out/, no network
deno task test
```
