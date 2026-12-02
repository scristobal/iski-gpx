---
name: iski-apis
description: Reference for the iSKI APIs this repo exports from (iski.cc / delphi.iski.cc and www.iski.app) — endpoints, authentication, the archive layout and known data quirks. Use when changing downloads, debugging API or auth errors, or adding data to the export.
---

# iSKI APIs

No iSKI site offers a GPX/KML export; this is reverse-engineered from the web
apps. `analytics.iski.cc` is ski-pass (lift gate) data only, not GPS.

## iski.cc — `https://delphi.iski.cc`

**Auth:** OAuth 1.0a, HMAC-SHA1, `Authorization` header; query parameters are
part of the signature (`oauth.ts` matches the `oauth-1.0a` library the site
uses). Every request needs its own nonce/timestamp — a header copied from dev
tools does not replay. HTTP 401
(`"To use the iSKI Community features, simply
login."`) means
missing/expired/invalid token.

- Consumer: the web app's own, shipped in `https://iski.cc/en/js/App.<hash>.js`
  as `consumer:{key:<var>,secret:"…"}` where `<var>` is assigned the key string
  nearby. The extension extracts it at runtime; the CLI takes it from `.env`.
- User token pair: `sessionStorage.oauth_token` / `oauth_token_secret` on
  iski.cc after login.
- CORS accepts the iski.cc origin (and an extension origin).

| Request                                                                                         | Returns                                                                                                                                       |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/tracks_list_v3.json?selected_season=all&lang=en`                                      | `_embedded.tracks[]`: `id` (number), `startdate` (ISO), `resort_name`, `values[]`, `_links.shared` or `_links.share`, `_embedded.trackimages` |
| `GET /api/tracks/<id>/details?lang=en`                                                          | stats + `track`: `"lng,lat,ele,epoch_s,segment …"`, capped at ~500 points                                                                     |
| `POST <_links.share.href>` (`/api/tracks/<id>/share.json`)                                      | `{ share_link }` — **creates a public link**; persistently HTTP 500 for some tracks                                                           |
| `GET https://share.iski.cc/shares/share_iski_analytics/tracks/<share-id>/geometry.json?lang=en` | public; `path: [{lat, lng, elevation, time}]`, `time` = ms since local midnight, ~3 s apart                                                   |

`<share-id>` is the last path segment of `_links.shared.href` or `share_link`.

## iski.app — `https://www.iski.app`

**Auth:** HttpOnly session cookie `SESSID_www` (Max-Age 1800, refreshed via
Set-Cookie). The CLI reads it through the DevTools protocol after a Chrome login
(`chrome_login.ts`); the extension just makes same-origin requests. Logged out:
`GET /api/user/whoami` → `{"user":null}`, list → 401, view → 403.

| Request                                                                                                 | Returns                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/activity/list` `{page, per_page (≤100 works), search:"", sort_by:"date", sort_order:"DESC"}` | `activities[]` (`type`, `source_id`, stats, times) + `pagination`                                                                                                                    |
| `GET /api/track/view/<source_id>`                                                                       | `track` (stats, `started_at_*`, `geom_wgs_simplified.coordinates: [lon, lat, ele, epoch_s]`, `pictures[]`), `events[]` (per lift/run segments), `region`, `region_objects` — ~400 KB |
| picture `original` URL (`storage.iski.app`)                                                             | public JPEG, no auth                                                                                                                                                                 |

Only the simplified geometry exists (~2 s while moving, thinned when stationary;
an optional second path segment on `view` is a share signature, not a
resolution). Ids differ from iski.cc (`source_id` vs iski.cc track id vs stat
id).

## Archive layout (`Store` paths)

```
iski.cc/tracks_list.json        list, as returned
iski.cc/raw/<id>.share.json     share geometry, as returned
iski.cc/raw/<id>.details.json   details, as returned
iski.cc/gpx/<id>.gpx            built: share geometry if any, else details
iski.app/activities.json        all list items
iski.app/raw/<source_id>.json   track view, as returned
iski.app/pictures/<source_id>/<picture id>.<ext>
iski.app/gpx/<source_id>.gpx    built from raw/
```

## Data quirks

- The iski.cc list can hold the same recording several times (same start, often
  identical stats); iski.app merges those into one activity. Keep both as-is.
- Some iski.cc tracks have no GPS points in either source; report, don't fail.
- Some iski.app tracks carry `started_at_*` fields copied from a different day
  than their points (sometimes weeks apart); those days may exist only on
  iski.app. `viewLabel` treats start fields > 3 h from the points as unrelated.
- Matching a day across sites: compare iski.cc `startdate` with any of iski.app
  `activity_time_epoch`, `activity_time_epoch_local`,
  `started_ended_range.start_epoch` (labels differ by era, see
  `gpx-timestamps`).
