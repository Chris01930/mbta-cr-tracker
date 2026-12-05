# Claude Code prompt — adopt config schema v6 (unified rosters + label classification)

Paste everything below into Claude Code in the app repo.

---

The tracker's remote config (https://trains.chrisnewell.net/config.json) has moved to
**schema v6**, and the app's core assumption — that every API vehicle label is a cab
car number — is now wrong by design. Some consists register under the locomotive's
own number (e.g. 1029, CapeFLYER 1033, HSP46 20xx units, work loco 9619). Cab car and
locomotive numbers never overlap, so a label can be classified instantly. Implement
the following against the updated MOBILE_APP_INTEGRATION.md (authoritative; read its
"Remote config", "Classification, pairing & icons", and "Last-seen feed" sections
first).

## 1. Config model (breaking changes)

- `heritage_units` is GONE. Do not reference it anywhere.
- `cab_cars` is now `{ comment, units: [...] }` — an array of per-unit objects:
  `unit` (required, string), optional `model`, `mfg`, `scheme`, `category`, `icon`,
  `note`, `notable` (bool), `retired` (bool). 97 cabs today.
- `locomotives` is new: `{ comment, icons: {<model>: url, "default": url},
  units: [...] }` with the same per-unit object shape (116 units). The 19 former
  heritage/commemorative/lease entries are in here with `notable: true` and their
  existing `icon`/`scheme`/`category` intact.
- `unit_categories` gains `regular` (the default when `category` is absent) and
  `work`.
- Parse every per-unit field as optional except `unit`. A future entry may be just
  `{"unit": "1871"}`.
- Replace the vendored fallback config with the live v6 copy (blank the
  `mbta_keys` values in the vendored copy).

## 2. Label classification (new core utility)

```
classify(label) -> .cab | .loco | .unknown
  cab:     label ∈ cab_cars.units[].unit
  loco:    label ∈ locomotives.units[].unit
  unknown: neither
```

Use it everywhere a vehicle label is displayed or interpreted: map annotations,
detail screens, unit picker rows, lastseen lookups, log/search UIs. Display
prefixes: `Cab 1812` / `Loco 1029` / `Unit 9999` (unknown).

## 3. Pairing (direction now goes both ways, and a cab can carry two units)

- Store shape is unchanged: unit number → cab label, local, user-editable. A cab
  may now have up to TWO units attached (two entries pointing at the same cab) —
  this replaces the explicit sandwich/doubleheader designation (see section 5a).
- **Any locomotive in the roster is pairable** — regular units included, not just
  notable ones. A cab paired to a regular unit shows that unit's model-generic
  icon on the map.
- Cab-registered train (classify == cab): forward lookup exactly as today — pairing
  is the only source of engine identity. **An unpaired cab shows the standard
  marker. Never a generic locomotive icon.**
- Loco-registered train (classify == loco): the label IS the engine — identity is
  automatic, no pairing involved. For the detail screen, reverse-lookup the pairing
  store (find the unit entry whose unit == this label; its paired cab names the cab
  riding the other end). If no pairing exists, show "Cab unknown — locomotive-
  registered consist". If the paired cab also carries a second attached unit, list
  both engines.
- Unknown label: no auto-identity; allow pairing via the existing free-text path.

## 4. Icons

Resolution for an IDENTIFIED locomotive (paired, or self-registered):

```
unit.icon  →  locomotives.icons[unit.model]  →  locomotives.icons["default"]
```

- Any icon URL may 404 (generic PNGs are being created incrementally): on failure,
  fall back to the standard marker — never a broken image.
- Loco-registered trains get their icon automatically on the map (notable units show
  their livery icon; regular units show the model generic).
- Cache fetched icons keyed by URL (artwork revisions change the filename).

## 5. UI updates

### 5a. Units manager restructure (tabs)

Replace the current tab set with three tabs; the **Consists tab is retired** —
remove it and its explicit sandwich/doubleheader designation UI entirely:

- **Units** — ALL locomotives from `locomotives.units` (116 entries). Needs
  search/filter by number and model, grouped or captioned by `unit_categories`,
  `retired` grayed and sorted last. Every row supports pairing to a cab.
- **Notable Units** — the same list filtered to `notable: true` (today's 23); this
  is the successor of the old heritage list and keeps its richer presentation
  (livery icon, scheme name).
- **Cabs** — the cab roster from `cab_cars.units` (model/mfg secondary line,
  retired grayed/sorted last), each row showing its attached unit(s) and the
  live/last-seen state per the existing unit-picker behavior.

Multi-loco pairing flow (this replaces the consist designations): when the user
pairs a unit — from Units or Notable Units — to a cab that ALREADY has a unit
attached, prompt: **"Cab #### is already paired with unit ####. Replace it, or
add #### as a second locomotive?"** → Replace removes the old entry; Add keeps
both (max two units per cab — pairing a third prompts to choose which existing
unit it replaces). Unpairing removes one unit at a time. A cab with two attached
units renders with the existing dual-icon treatment from the consist feature
(reuse that rendering; only the designation UI is gone). Migrate any stored
sandwich/doubleheader designations into plain dual pairings on first launch.

### 5b. The rest

- **Cab pickers** (pairing UI and anywhere a cab is chosen): populate from
  `cab_cars.units` — show `model` as the secondary line, gray out and sort
  `retired: true` units last, keep the free-text escape hatch.
- **Notable-only filter** (existing iOS option): now driven strictly by
  `notable: true` on locomotive entries — never inferred from category. Work units
  (3247/3248/3249/9619) are notable but category `work`; group/caption by
  `unit_categories`.
- **Unknown labels**: highlight visibly (badge or accent color) on map, lists, and
  detail — a label outside both rosters is fleet news worth noticing, not an error
  to hide.
- **Unit picker / lastseen rows**: lookups must work for ALL labels — cab, loco, and
  unknown. Classify lastseen.json keys with the same rules; a loco-registered unit's
  last-seen row is first-class (that's the data's whole point for sets like 1029).
- Detail screens for loco-registered trains: title `Loco #### · Trn ####`, show
  `model · scheme` from the roster entry, the reverse-paired cab line, and the
  normal live/lastseen content.

## 6. Tests

- classify(): cab label, loco label, unknown label; config missing optional fields;
  entry with only `unit`.
- Icon chain: unit icon present / model generic / default / 404 fallback.
- Reverse pairing: loco-registered label with and without a pairing entry; paired
  cab that carries a second unit lists both.
- Multi-loco: pairing onto an occupied cab prompts replace/add; add caps at two;
  third prompts for which to replace; unpair removes one; legacy
  sandwich/doubleheader designations migrate to dual pairings.
- Pickers: retired sorting/graying; free-text label not in roster classified
  unknown.
- Notable filter: notable regular-category unit absent, notable work unit present,
  category never consulted.
- Parsing the live v6 config fixture end-to-end (vendor a copy as a test fixture).

## Out of scope

No backend or lastseen.json changes — the poller is label-agnostic and already
tracks every label. The web app has been updated separately with identical rules;
keep behavior consistent with MOBILE_APP_INTEGRATION.md if anything here conflicts.
