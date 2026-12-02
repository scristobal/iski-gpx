# iSki exporter to GPX

Simple script to download YOUR data from iski and save it to disk in GPX format.

Every track is exported as `out/track_<id>.gpx` (duplicates included, nothing is
merged), together with the raw track list in `out/tracks_list.json`.

For each track it uses the best geometry available:

1. **Share geometry** (a point every ~3 s). Tracks that were never shared get a
   share link created first, which makes that track viewable by anyone with the
   link. Pass `--no-share` to skip creating links.
2. **Track details** (a point every ~20–30 s) as a fallback.

## Setup

Requests to iSki's API are signed with OAuth 1.0a, like the iski.cc website
does. That needs the website's own OAuth consumer in a `.env` file
(`cp .env.example .env`):

- `ISKI_CONSUMER_KEY` / `ISKI_CONSUMER_SECRET`: they ship in the site's
  JavaScript. Open `https://iski.cc/en/js/App.<hash>.js` (see the dev tools
  Sources tab) and search for `consumer:{key:`. The secret is right there, the
  key is the string assigned to the variable named as `key`.

Your own session token (`ISKI_OAUTH_TOKEN` / `ISKI_OAUTH_TOKEN_SECRET`) is
handled for you: when `.env` has none, or iSki rejects the stored one (expired),
the export opens Chrome (or Chromium) with a fresh temporary profile on iski.cc.
Log in there; as soon as the site has your session, the script reads the token
from that tab, closes Chrome, deletes the profile, saves the token to `.env` and
carries on. Later runs reuse it without opening Chrome until it expires.

## Usage

```sh
deno task export              # high-res where possible, creates share links if needed
deno task export --no-share   # never create share links, use low-res details instead
deno task test
```

Re-running keeps high-res files as they are and retries the share geometry for
low-res ones (e.g. after a `--no-share` run or a network hiccup), replacing them
when it succeeds.
