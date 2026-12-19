# Claude Code prompt — Lightning Stripes pairing snapshot import

Paste everything below into Claude Code in the app repo (builds on the schema-v6
classification/pairing work already merged).

---

Add the ability to download a community pairing snapshot from Lightning Stripes
and import it as the app's pairings, with per-pairing provenance shown in the
units manager.

## 1. The snapshot endpoint

```
GET https://lightning-stripes.vercel.app/api/snapshot
```

Returns `{ "sightings": [ ... ] }` — a raw sightings array, NOT a clean
pairing map. Relevant entry fields (treat every field as optional and tolerate
unknown extras):

- `locoNum` (string) — locomotive number
- `locoNum2`, `lead`, `orient`, `sandwich` — present on two-locomotive consists
- `cabNum` (string) or `cabNums` (array of strings) — paired cab car number(s);
  a consist can list TWO cabs (cab coaches on both ends of the set). Handle
  both field spellings; normalize to a list.
- `time` — Unix timestamp in **milliseconds**
- `lastVerifiedAt` — most recent verification timestamp (ms)
- `status` — "verified" / "unverified", sometimes absent (treat absent as
  unverified)
- `replaced` — boolean; true marks a superseded entry
- other fields (id, reporterId, verifiedBy, comments, location, notes) —
  ignore for import

## 2. Reduction: sightings → pairings

1. Drop entries with `replaced == true`, and entries with no cab data
   (no `cabNum`/`cabNums`) — those are location-only sightings.
2. Effective timestamp of an entry = max(`time`, `lastVerifiedAt` or 0).
3. Sort remaining entries newest-first. Walk the list; for each entry, for each
   unit in [`locoNum`, `locoNum2`] (skip nil) and each cab in its cab list:
   claim the pairing unit → cab UNLESS that unit or that cab was already
   claimed by a newer entry. (Newest sighting wins per unit and per cab;
   a two-loco entry claims both units onto the same cab — that is the existing
   two-units-per-cab doubleheader representation.)
4. Labels are imported as-is even when they classify as unknown against the
   config rosters — pairings are label-keyed; show them with the normal
   unknown treatment.

## 3. Pairing store changes

- Widen the store: unit → **list of cab labels** (a set can carry cab coaches
  at both ends, e.g. 1001 ↔ [1701, 1705]). Manual pairing UI still assigns one
  cab at a time; map/classification lookup treats a cab as paired if it appears
  in any unit's list. Migrate existing single-cab entries to one-element lists.
- Add per-pairing provenance metadata:
  `source: .user | .lightningStripes`, `importedAt`/`setAt` (date), and for
  imported pairings the sighting `status` (verified/unverified) and sighting
  timestamp.
- Any manual edit to a pairing (assign, reassign, add second unit, unpair)
  sets that pairing's source to `.user`.

## 4. Download flow (UI)

- Add a "Download pairings from Lightning Stripes" action in the units manager
  (toolbar/menu — match the app's design language).
- Before fetching, confirm with a destructive-style prompt:
  **"This will replace ALL pairings — including ones you set yourself —
  with the latest Lightning Stripes community snapshot. Continue?"**
  (Replace/Cancel; Replace is the destructive action.)
- Import is atomic: fetch and parse the entire snapshot, run the reduction,
  and only then swap the store. Any network/parse failure = no change, show a
  plain error. On success show a summary: "Imported N pairings (M verified) ·
  snapshot downloaded 12/19 10:41am".
- No automatic/background refresh — download only on explicit user action.

## 5. Provenance in the UI

- **Units and Notable Units tabs**: each paired row shows a source badge —
  user-supplied vs Lightning Stripes-supplied (e.g. a small "LS" chip vs a
  person icon; include the sighting's verified/unverified state on LS
  pairings, e.g. "LS · verified"). Unpaired rows show nothing new.
- **Cabs tab**: attached-unit line carries the same badge.
- Detail screens that surface a pairing (reverse pairing line included) show
  the source, and for LS pairings the sighting age ("LS pairing · verified ·
  12/18 9:44pm"). Stale is fine to show — no auto-expiry.

## 6. Tests

- Reduction: replaced entries dropped; location-only entries dropped; newest
  wins per unit and per cab; two-loco entry → both units on one cab;
  `cabNum` (string) and `cabNums` (array) both parsed; ms timestamps;
  `lastVerifiedAt` newer than `time` wins recency; absent status =
  unverified.
- Store migration: single-cab → list; round-trips.
- Atomicity: parse failure leaves existing pairings untouched.
- Provenance: import marks `.lightningStripes`; manual edit flips to `.user`;
  overwrite prompt precedes every download; badges render for both sources.
- Fixture: vendor a trimmed real snapshot response as test data.

## Out of scope

No backend/config changes — this is app-local. The web app does not get this
feature for now. Classification, icons, and lastseen behavior are unchanged.
