# MBTA Commuter Rail Tracker — Mobile App Integration Guide

Context document for building an iOS/Android app against the existing
trains.chrisnewell.net infrastructure. The web app at that URL is the
reference implementation; this doc describes every interface the app needs.

## What this system is

A hobbyist MBTA Commuter Rail tracker with two data planes:

1. **Historical archive** — an AWS pipeline polls the MBTA v3 API every
   minute, archives raw vehicle snapshots to S3, and compacts them into
   per-day JSON "frames" files served via CloudFront. Enables playback of
   any past day.
2. **Live view** — clients talk to the MBTA v3 API directly (SSE streaming
   with an API key, REST polling as fallback) for true realtime positions.

A defining feature: **heritage unit tracking**. The MBTA API only ever
reports the cab car (control coach) number and train number — never the
locomotive's own number. Users manually pair heritage locomotives
(1030, 1036, 1071, 1129, 1130, 1776) to the cab car of their consist based
on spotting reports; the app then renders that train with the unit's icon.
This pairing is the product's core value.

## Infrastructure (read-only from the app's perspective)

| Piece | Detail |
|---|---|
| Public base URL | `https://trains.chrisnewell.net` (CloudFront, HTTPS, HTTP/2) |
| Day frames files | `https://trains.chrisnewell.net/frames/YYYY-MM-DD.json` |
| Web app | `https://trains.chrisnewell.net/` (single-file HTML reference impl) |
| AWS account | S3 bucket `chrisnewell-mbta` (us-east-1): `raw/` (private archive), `frames/` (served). Lambda `mbta-cr-poll` (1-min EventBridge schedule), `mbta-cr-compact` (5-min). **The app never writes to AWS** — it is a pure consumer of the CloudFront URLs. |
| Cache headers | Past days: `Cache-Control: public, max-age=31536000, immutable`. Today: `max-age=60`. Files are served gzip (`Content-Encoding: gzip`) — use an HTTP client that decompresses automatically, or sniff the `\x1f\x8b` magic and gunzip. |
| Availability | Frames exist from 2026-07-14 onward. Cadence: 5-minute polls 07-14 → 07-16 evening, 1-minute thereafter. Requesting a missing date returns S3's XML `AccessDenied` (403) — treat 403 on `/frames/*` as "no data for that date". |

## Remote config (source of truth for the route list)

```
GET https://trains.chrisnewell.net/config.json      (Cache-Control: max-age=300)
```

Fetch at app launch (and opportunistically thereafter); cache the last good
copy; fall back to baked-in defaults if unreachable. It carries:

- `routes[]` — the authoritative CR route list with display names, stable
  per-route hex colors, and flags (`seasonal`, `event_service`,
  `hidden_in_route_listing`). **Use this instead of hardcoding the route
  list** — the MBTA restructures routes occasionally (CR-Middleborough and
  CR-Stoughton were retired in the 2025 South Coast Rail changes; CapeFlyer
  is hidden from the default /routes listing), and config updates propagate
  in minutes instead of app-store review cycles. Render unknown route ids
  gracefully (fallback color + raw id as label).
- `endpoints` — frames base URL and MBTA API base.
- `live` / `trails` — the tuning constants described elsewhere in this doc,
  so behavior changes don't require app updates either.
- `cab_cars` (schema v6) — the authoritative control cab car roster as a
  `units[]` array of per-unit objects (97 cabs, curated fleet list verified
  against 140+ days of archive): `unit` (required; the API label), and
  optional `model`/`mfg` (CTC-4 Kawasaki 1700-1724, CTC-5 Hyundai Rotem
  1800-1870, plus 1634 — a Bombardier CTC-1B single-level control trailer
  reported retired mid-2025 but observed back in service Aug-Sep 2026),
  `scheme`, `category`, `icon`, `note`, `notable`, `retired` (gray out /
  sort last in pickers). A future cab may appear as just `{"unit":"1871"}`
  with attributes filled in later — treat every field but `unit` as
  optional. **Populate cab-car pickers from `cab_cars.units` instead of any
  static list**; keep free-text entry as the escape hatch for labels not
  yet rostered.
- `locomotives` (schema v6) — the authoritative locomotive roster, SAME
  per-unit object shape, in `locomotives.units[]` (116 units: F40PH-3C
  1025-1036/1050-1075 with 1073 `retired`, RSTX lease units, GP40MC
  1115-1139 plus the renumbered GP40MC-3 1776, HSP46 2000-2039, MP36PH-3C
  010/011, work power 3247/3248/3249/9619). The former `heritage_units`
  section is **gone** — those entries are folded in here with their
  `scheme`, `category`, `icon` and `notable: true`. Also carries
  `locomotives.icons` — generic icon URLs keyed by `model`, plus
  `"default"` (see Classification & icons below). `unit_categories` gains
  `regular` (standard fleet; the default when `category` is absent) and
  `work`; `notable: true` is the explicit flag driving the app's
  notable-only filter — do not infer notability from category.
- `endpoints.lastseen` — URL of the last-seen feed below.
- `attribution` — required data/basemap credit strings; display in-app.

The comma-joined `filter[route]` value for API calls is simply
`routes[].id` joined with commas.

## Day frames file schema

```jsonc
{
  "date": "2026-07-16",                       // Eastern-time service day
  "updated": "2026-07-16T22:35:23-04:00",     // last compactor write
  "frames": [
    {
      "key": "222419",                        // HHMMSS Eastern, unique per day, sort key
      "time": "2026-07-16T22:24:19-04:00",    // newest vehicle update in the poll
      "trains": [
        {
          "cab":   "1713",          // vehicle label = cab car number (string, may be null)
          "train": "159",           // trip name = timetable train number (may be null)
          "dest":  "Newburyport",   // trip headsign (may be null)
          "route": "CR-Newburyport",
          "status":"IN_TRANSIT_TO", // IN_TRANSIT_TO | STOPPED_AT | INCOMING_AT
          "lat": 42.609, "lon": -70.87492,    // 5 decimal places
          "brg": 135,               // bearing degrees, may be null
          "upd": "2026-07-16T22:24:05-04:00", // per-vehicle updated_at
          "vid": "1934",            // present ONLY when cab is null ("ghost"
                                    // vehicles — no label/trip identity):
                                    // the API vehicle resource id, use it as
                                    // the tracking key for these. Added
                                    // 2026-07-19. Render ghosts distinctly
                                    // (web: dashed route-color ring); show
                                    // the ghosts toggle presence-conditionally
                                    // (see Feed behaviors: zero observed to
                                    // date — capability kept as insurance).
          "rev": "NON_REVENUE"      // present ONLY for non-revenue moves
                                    // (deadheads, equipment repositioning);
                                    // absent = revenue trip. Added 2026-07-19;
                                    // older frames never carry it. Render
                                    // non-revenue distinctly (web: hollow dot).
        }
      ]
    }
  ]
}
```

Notes:
- Frames are sorted by `key`. Empty polls (overnight) appear with
  `trains: []` and a `time` reconstructed from the key.
- Older frames (before 07-16) lack nothing structurally, but live-only
  fields (`tripId`, `spd` — see below) are **not** in archive files.
- A 1-minute full day is ~1,440 frames, ~500–800 KB gzipped. Load once per
  selected date; never poll archive files on a timer (today's file is only
  used to seed a live session).

## MBTA v3 API usage (the live plane)

Base: `https://api-v3.mbta.com`. All responses JSON:API. The CR routes (take the authoritative list from config.json — the list below
is the baked-in fallback; filtering by explicit route ids inherently excludes
`Shuttle-*` bus routes):

```
CR-Newburyport,CR-Fitchburg,CR-Lowell,CR-Haverhill,CR-Worcester,CR-Franklin,
CR-Needham,CR-Providence,CR-NewBedford,CR-Kingston,CR-Greenbush,CR-Fairmount,
CR-Foxboro,CapeFlyer
```
Notes on this list (verified against the live API 2026-07-19): CR-Middleborough
and CR-Stoughton no longer exist (South Coast Rail restructuring folded them
into CR-NewBedford and CR-Providence). CR-Foxboro is the dedicated event-service
route. CapeFlyer is type 2 but hidden from the default /routes listing — filter
for it explicitly; seasonal (summer weekends).

### Streaming (primary live source; API key REQUIRED)

```
GET /vehicles?filter[route]=<13 routes>&include=trip&api_key=<KEY>
Accept: text/event-stream
```

SSE events: `reset` (full array; trip resources are mixed into it — cache
them by id), then `add` / `update` / `remove` with single resources. Only
**vehicle** resources stream after reset — when a vehicle's trip changes to
one not in your cache, lazily `GET /trips/{id}` (keyless OK) for
name/headsign, and cache it.

Web app's key is embedded in the page (dedicated, rotatable key named for
the site). For the mobile app, **request a separate key per the MBTA's
one-key-per-app policy** at https://api-v3.mbta.com/portal (human approval,
may take days — build the polling path first).

Fallback watchdog (mirror the web app): if no stream data for >60 s, issue
one REST poll; check every 15 s. Surface a heartbeat UI: green =
streaming fresh, amber = polling fallback, red = no data >120 s, with a
"last data Xs ago" ticker.

### REST polling (fallback / keyless)

```
GET /vehicles?filter[route]=<13 routes>&include=trip        (no key needed)
```
Keyless rate limit is low (~20 req/min/IP) — one poll per 60 s per client is
the intended cadence. With a key: 1,000/min.

### Vehicle fields the app should carry (live)

From `attributes`: `label` (cab), `latitude`, `longitude`, `bearing`,
`speed` (**meters/second** — verified empirically; ×2.23694 for mph; often
null), `current_status`, `updated_at`. From `relationships`: `trip.data.id`
(keep it — needed for predictions), `route.data.id`. From included trip:
`name` (train #), `headsign`.

### Predictions (next stops per train)

One bulk request for all visible trains, on explicit user refresh only
(mirror the web app's "Load next stops" button; do NOT auto-poll):

```
GET /predictions?filter[trip]=<comma-separated trip ids>&include=stop
    &fields[prediction]=arrival_time,departure_time,stop_sequence
    &fields[stop]=name
```
Group by trip relationship, sort by `stop_sequence`, use
`arrival_time || departure_time`, drop rows with neither, filter past stops
client-side. Show a "as of <time>" stamp.

### Station schedules (today's timetable at a station)

Stations come from embedded MassGIS data (see below), not MBTA stop IDs.
Resolve by proximity, then query (both keyless):

```
GET /stops?filter[route_type]=2&filter[latitude]=<lat>&filter[longitude]=<lng>
    &filter[radius]=0.02&sort=distance&page[limit]=1
→ use relationships.parent_station.data.id (fallback: stop id), e.g. place-WML-0214

GET /schedules?filter[stop]=<place id>&filter[route]=<13 routes>
    &include=trip&fields[schedule]=arrival_time,departure_time
    &fields[trip]=name,headsign
```
Cache ~10 min per station. Stations with no nearby CR stop (rare) → "no
MBTA service" message. CapeFLYER stations resolve in summer.

## Static map data

The web app embeds two datasets extracted from MassGIS (the app can reuse
the same data — extract from the deployed page, or ask Chris for the source
GeoJSON):

- **Revenue network**: MBTA CR lines + 150 stations
  (source: MassGIS `MBTA_Commuter_Rail` FeatureServer at
  arcgisserver.digital.mass.gov, EPSG:4326).
- **Freight/non-revenue trackage**: 2,152 simplified arcs from the statewide
  MassGIS Trains layer (`TYPE=1 AND COMMRAIL IS NULL`), incl. the CSX
  Framingham Secondary, Grand Junction, yards. Rendered thin/dashed/gray as
  an independently toggleable layer — event-day equipment moves ride these
  tracks.

Brand color: MBTA Commuter Rail purple `#80276C`. Per-route colors in the
web app are assigned dynamically from a palette in first-seen order — the
app may define its own stable per-route palette instead.

## Behavior to replicate (hard-won details)

### Trail rendering (movement history lines)
Group fixes by cab identity (`cab:<label>`), break a trail into a new
segment when ANY of:
- route id changes (equipment reassignment — the strongest signal)
- gap between fixes > 15 min (`TRAIL_GAP_MS`)
- implied straight-line speed > 90 mph (`TRAIL_MAX_MPH`)
- single hop > 7 mi regardless of time (`TRAIL_MAX_HOP_MI`) — catches AVL
  dead zones that bridge at "plausible" speeds (e.g. Westborough→Framingham)
Color each segment by its own route.

### Classification, pairing & icons (schema v6)

Cab car and locomotive numbers never overlap, so classify every API vehicle
label in one step:

- in `cab_cars.units` → **cab-registered** (the normal case). Identity of
  the locomotive comes only from the user's manual pairing, exactly as
  before. Unpaired cab = standard map marker, never a generic loco icon.
- in `locomotives.units` → **locomotive-registered** (e.g. 1029, CapeFLYER
  1033, HSP46 20xx, 9619). The label IS the engine: show its icon
  automatically, no pairing needed. For the detail screen, reverse-lookup
  the pairing store (unit → cab) to name the cab riding the other end;
  if none, show "cab unknown". Display prefix `Loco ####`, not `Cab ####`.
- in neither → **unknown**: display prefix `Unit ####`, highlight it
  distinctly (this is a signal worth surfacing — a new label means fleet
  news), and allow pairing via free-text if the user wants.

Icon resolution for an IDENTIFIED locomotive (paired, or self-registered):
`unit.icon` → `locomotives.icons[model]` → `locomotives.icons.default`.
Handle a 404 on any icon URL by falling back to the standard marker —
generic icons may not exist yet when new models appear.

- Unit icon PNGs are hosted at the URLs in each entry's `icon` field —
  transparent-trimmed, 128 px tall, Cache-Control: max-age=86400. Fetch and
  cache at runtime keyed by URL; revised artwork gets a new filename so
  caches self-invalidate. Do not bundle icons in the app: new units appear
  by config update alone.
- Pairing is unit → cab label, stored locally on-device (web uses
  localStorage key `crHeritage`), user-editable, persists until changed.
  Pairing changes must repaint affected markers immediately. A cab may carry
  up to two attached units (two entries pointing at the same cab) — this is
  how doubleheaders/sandwiches are represented; there is no separate consist
  designation. Any rostered locomotive is pairable, not just notable ones.
- The old "never auto-match a label to a unit number" rule is **superseded
  by classification**: auto-match is exactly right for labels found in
  `locomotives.units`. What remains forbidden is guessing — a cab label
  never implies a locomotive without a pairing, and an unknown label is
  never assumed to be either kind.

### Cab identity & selection
- Track vehicles by cab label across train numbers (a cab runs many trains
  per day). Per-train tap cycle in the web app: 1) label chip
  `Cab ### · Trn ##` → 2) details (destination, prettified status, mph) →
  3) next stops (from the bulk prediction load) → 4) nothing.
- The registered label is usually a cab car but occasionally the
  locomotive itself (classify per the rules above; prefix Cab/Loco/Unit
  accordingly); "ghost" vehicles (null label or trip) exist occasionally.

### Time
All display times US Eastern (`America/New_York`), format `M/D/YYYY h:mma`
for timestamps, `h:mma` for schedule times. Frame keys and archive paths
are Eastern. Handle DST via the platform tz database, never fixed offsets.

### Live-mode session model
Seed once from today's frames file → stream is then the source of truth →
in-memory frame snapshots committed ~1/min for scrub/trails (cap history,
web uses 600 frames) → archive never re-fetched unless the user explicitly
reloads/changes date.

## Last-seen feed (lastseen.json)

```
GET https://trains.chrisnewell.net/lastseen.json   (Cache-Control: max-age=60)
```

Maintained by the backend poller every minute: the last known report of
EVERY labeled vehicle in the feed — the config cab roster, plus
locomotive-registered sets and anything new that appears (so lookups for
unrostered labels work too — classify its keys with the same
cab/loco/unknown rules as live labels). Entries persist across
dark periods and overnight — that is the point: open the app and see
when/where a cab (and therefore its paired unit) was last observed, even
if it has been dark for days.

```jsonc
{
  "schema_version": 1,
  "updated": "2026-12-01T18:40:12-05:00",   // last file write (Eastern)
  "cabs": {
    "1704": {
      "time": "2026-12-01T18:39:58-05:00",  // vehicle updated_at (Eastern)
      "lat": 42.60952, "lon": -70.66151,
      "route": "CR-Newburyport",
      "train": "58", "dest": "North Station",   // may be null / stale (zombie)
      "direction": "inbound",       // from train-number parity, falling back
                                    // to direction_id; null if neither known
      "status": "IN_TRANSIT_TO",
      "prior_station": "Gloucester",  // the previous next_station, carried
                                      // over when next_station changes —
                                      // correct across terminal turns too
      "next_station": "West Gloucester"
    }
  }
}
```

Client guidance:
- Fetch on demand (unit/cab detail views, a "last seen" roster screen);
  honor the 60 s cache. A cab absent from `cabs` has never been observed
  since the feed began.
- Live-aware display rule (unit picker / notable-units roster and unit
  or cab detail views): when the entity's cab IS present in current live
  data, render the live state as usual — lastseen is the FALLBACK shown
  whenever the cab is not live (not reporting, or the app is in
  archive/browse mode). Roster rows use a compact line, timestamp in
  M/D/YYYY h:mma: "Last seen 12/1 9:47pm · between <prior_station> and
  <next_station>" (degrade to "near <next_station>" when prior is null;
  "never observed" when the cab has no entry; unpaired units keep the
  no-pairing state). Detail views show the fuller record — route, train,
  direction, both stations — with a tap to center the map on the stored
  lat/lon.
- Display age prominently ("4 h ago", "6 d ago") — a stale time IS the
  information (dark consist).
- trust ordering: `time`/`lat`/`lon` are sensor truth keyed to the
  physical cab, accurate even when a unit pairing or the trip identity is
  stale; `train`/`dest`/`direction` inherit zombie-trip wrongness.
- `prior_station`/`next_station` are null until the backend has watched
  the cab move (prior needs one station-to-station transition).

## Feed behaviors & data-quality taxonomy (empirical, July 2026)

Findings from continuous 1-minute archiving; design clients around them.

- **Tracked** (normal): vehicle present, correct trip. The vehicle `label`
  is the consist's REGISTERED CONTROL CAR (cab) — it does not change when
  a locomotive physically leads (verified on a sandwich set).
- **Zombie**: real position, STALE trip identity — common right after
  terminal turnbacks (observed: a cab running inbound while logged onto
  its previous outbound trip, wrong headsign + predictions for the
  phantom trip). Vehicle `direction_id` is inherited from the stale trip,
  so it cannot detect this. Usually self-corrects mid-run.
- **Dark**: scheduled trip with NO vehicle in the feed at all — the
  consist's AVL is dead/unlogged. Observed persisting for 1+ week on one
  set. Undetectable from the vehicles feed by definition; the "Not
  tracking" feature (schedule cross-reference) is the mitigation.
- **Ghost** (`vid` field / null label): ZERO observed in 150K+ archived
  fixes; the API emits nothing rather than anonymous positions. Parsing
  and rendering are kept as insurance; UI is presence-conditional.
- **NON_REVENUE flag**: never set for CR in practice (always REVENUE).
  Same treatment: parse + render kept, UI presence-conditional. CR
  non-revenue moves manifest as zombies or dark trains instead.
- **Dead-end attributes for CR** (schema present, always empty — do not
  build on them): `block_id` (no equipment-cycle data), `carriages`,
  `occupancy_status`. Consist knowledge is human-sourced only.
- Route-less vehicles do not exist in the feed; a route-filtered poll
  misses nothing.

## Train-number structure (decoded from 800+ observed trains)

Train numbers (trip `name`) encode direction, line, and service day:

- **Parity**: even = inbound (toward Boston, including short-turns to
  Braintree / Readville / Forest Hills / East Taunton), odd = outbound.
  ~100% consistent.
- **Hundreds block = line/branch**: 0xx Rockport branch · 1xx Newburyport
  branch · 2xx Haverhill · 3xx Lowell · 4xx Fitchburg · 5xx Worcester ·
  6xx Needham · 7xx Franklin · 8xx Providence · 9xx Stoughton ·
  1000-1049 Kingston · 1050-1099 Greenbush · 16xx Fairmount ·
  19xx / 20xx New Bedford branches · 49xx CapeFLYER
  (weekday base — observed 99xx numbers are its weekend +5000 form).
- **Weekend = weekday number + 5000** (5xxx-7xxx bands map block-for-block).

Use for display enrichment (branch identification when headsign is
unavailable — e.g. dark-train rows) and sanity checks. Numbers are
timetable identities, not equipment identities: one consist wears many
numbers per day.

## Rate-limit & citizenship rules

- One streaming connection per client; reconnect with backoff.
- Predictions/schedules/trips keyless calls are fine at user-action
  frequency; never on tight timers.
- Attribution: data via MBTA / MassDOT (Developers License Agreement);
  basemap per whatever tile provider the app uses (web uses CARTO/OSM —
  a native app needs its own tile solution: MapLibre + a tile source,
  Apple MapKit, or Google Maps SDK).

## Out of scope for the app

- No writes to S3/AWS; no AWS credentials in the app.
- No shuttle buses (excluded at the route-filter level by design).
- No server component needed — the app is a static-data + MBTA-API client,
  same as the web page.

## Open items an app could improve on

- Web has no notion of push alerts; a native app could notify when a paired
  heritage unit goes active (its assigned cab appears in the live feed).
- Day files >07-16 are 1-minute; a native app could stream-parse the JSON
  for faster first paint on cellular.
- If the MBTA key for streaming is not yet approved, ship polling-only and
  hot-enable streaming later via remote config.
