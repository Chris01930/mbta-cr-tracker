# Claude Code prompt — next-move predictions, settings & notification filters, destination-first labels

Paste everything below into Claude Code in the app repo (builds on schema v6 +
the Lightning Stripes snapshot import already merged).

---

Four changes: a "next move" feature driven by the MBTA predictions endpoint, a
new Settings section with per-route notification filtering, and two display
fixes on the train tap cycle.

## 1. Next move (predictions-based upcoming assignment)

MBTA's predictions carry a vehicle relationship, and empirically the vehicle
for a NOT-yet-departed trip is assigned about 90% of the time — it appears
when the consist is mid-cycle, exposing its next 1–2 trips roughly an hour
ahead (current-trip remainder + layover). There is no next-day data; the
horizon dies at end of service. Frame the feature as "where does this consist
go next", never as a schedule forecast.

### Fetch
```
GET /predictions?filter[route]=<all route ids joined>&include=vehicle,trip&page[limit]=600
```
- Route ids from config `routes[]`; use the existing mobile API key and base
  URL from config.
- One shared fetch, cached 60 s app-wide (same pattern as the lastseen
  cache). Fetch on demand when a screen that shows next-move appears; never
  poll in the background.

### Reduction
- Group predictions by trip. A trip's "departs" = earliest future
  departure_time among its predictions; its destination = the included trip's
  headsign; its train number = the trip name.
- A trip's vehicle label comes from the included vehicle resource's `label` —
  never assume the relationship id equals the label.
- Next moves for label L = trips whose vehicle label == L, whose first
  departure is in the future, and whose trip is not the vehicle's current
  trip. Sort by departure; keep the first two.

### Display
- Train detail (expanded tap-cycle screens): add a line
  "After this: Trn 6434 → Rockport · dep 10:15 PM" (second next move on the
  fullest screen only, if present).
- Unit detail / unit picker rows for a live unit (paired or self-registered):
  same line under the current-trip state.
- Absence is "No upcoming assignment yet" (only where a next-move row would
  have appeared; omit entirely on compact rows) — never imply the consist is
  done for the day.
- Assignments inherit AVL identity, so zombie wrongness passes through;
  display as data, no extra validation.
- Classification rules apply to the vehicle labels as usual (cab / loco /
  unknown).

## 2. Settings section

Add a Settings screen (gear entry point matching the app's design language).
First content: **Notifications → route filters**.

- config.json `routes[]` entries now carry `side: "north" | "south"`
  (additive change, live now; refresh the vendored fallback config from
  https://trains.chrisnewell.net/config.json).
- UI: two group toggles — North side, South side — each expandable to
  per-route switches (route display names from config, in config order;
  include event/seasonal routes). Group toggle flips all its routes; mixed
  state shown when routes within a side differ.
- Default: all routes enabled. Persist locally.
- Effect: every notification the app raises about feed activity (watched/
  notable unit appearances, and any future alert types) is suppressed when
  the triggering train's route is disabled. Filtering is at notification
  time only — the map, lists, and lastseen views are unaffected.
- A route id not present in config (new route in the feed) defaults to
  enabled.
- Build the section so future settings slot in cleanly (grouped list, not a
  one-off screen).

## 3. First tap shows destination, not line name

On the first tap-cycle state (the compact label chip), replace the line name
with the train's destination from the live feed, e.g.
"Cab 1801 · Trn 1041 → Rockport". Rationale: the line name is ambiguous on
branched lines — "Newburyport/Rockport" says nothing about which branch an
outbound train is taking. Destination is already carried per-train in the
feed; no new data needed. If destination is null (ghost/zombie), fall back to
the route display name.

## 4. Route name on the expanded screens

The larger tap-cycle screens (details, upcoming stops) and the full train
detail view should show the route display name (from config `routes[]`)
alongside the destination — e.g. header "→ Rockport", subline
"Newburyport/Rockport Line". Keep destination primary, route secondary.

## 5. Tests

- Next-move reduction: future-departure filtering; current trip excluded;
  vehicle label resolved from included resource; two-trip cap; ms-precision
  ordering; empty result renders the "yet" wording.
- Cache: one network call feeds multiple screens within 60 s.
- Route filters: group toggle flips children; mixed state; notification
  suppressed for disabled route and raised for enabled; unknown route id
  defaults enabled; persistence round-trip.
- Labels: first-tap chip uses destination, falls back to route name when
  dest is null; expanded screens show route display name.
- Fixture: vendor a trimmed real predictions response.

## Out of scope

No backend changes (config.json `side` is already deployed). Web app
unchanged for now. Streaming, lastseen, classification, pairing import all
untouched.
