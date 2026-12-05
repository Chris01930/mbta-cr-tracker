import { getConfig } from '../config/configStore';
import type { RuntimeConfig, UnitInfo } from '../config/schema';

/**
 * Label classification and roster lookups (config schema v6).
 *
 * The MBTA feed reports ONE label per consist. It is usually the control cab
 * car, but some consists register under the locomotive's own number (1029,
 * CapeFLYER's 1033, HSP46 20xx, work loco 9619). Cab car and locomotive numbers
 * never overlap, so one lookup settles what a label is:
 *
 *   cab      in cab_cars.units    — the engine is known only through the user's
 *                                   manual pairing. Unpaired = standard marker.
 *   loco     in locomotives.units — the label IS the engine: identity and icon
 *                                   are automatic, no pairing involved.
 *   unknown  in neither           — fleet news worth highlighting. Never assumed
 *                                   to be either kind; pairable via free text.
 *
 * What stays forbidden is guessing: a cab label never implies a locomotive
 * without a pairing.
 */

export type LabelKind = 'cab' | 'loco' | 'unknown';

type Rosters = Pick<RuntimeConfig, 'cabCarByLabel' | 'locoByUnit'>;
type IconSource = Pick<RuntimeConfig, 'locoByUnit' | 'locoIcons'>;

const has = (map: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(map, key);

/** Classify a vehicle label (live feed, lastseen.json key, typed text). */
export function classify(label: string | null | undefined, cfg: Rosters = getConfig()): LabelKind {
  if (!label) return 'unknown';
  if (has(cfg.cabCarByLabel, label)) return 'cab';
  if (has(cfg.locoByUnit, label)) return 'loco';
  return 'unknown';
}

/** Display prefix for a label kind: Cab / Loco / Unit. */
export function kindPrefix(kind: LabelKind): string {
  return kind === 'cab' ? 'Cab' : kind === 'loco' ? 'Loco' : 'Unit';
}

/** "Cab 1812" / "Loco 1029" / "Unit 9999" (unknown). */
export function labelTitle(label: string, cfg: Rosters = getConfig()): string {
  return `${kindPrefix(classify(label, cfg))} ${label}`;
}

/** The roster entry behind a label, whichever roster it is in. */
export function rosterEntry(label: string | null | undefined, cfg: Rosters = getConfig()): UnitInfo | undefined {
  if (!label) return undefined;
  if (has(cfg.cabCarByLabel, label)) return cfg.cabCarByLabel[label];
  if (has(cfg.locoByUnit, label)) return cfg.locoByUnit[label];
  return undefined;
}

/** Locomotive roster entry, or undefined if the number isn't a rostered loco. */
export function locoInfo(unit: string | null | undefined, cfg: Pick<RuntimeConfig, 'locoByUnit'> = getConfig()): UnitInfo | undefined {
  if (!unit || !has(cfg.locoByUnit, unit)) return undefined;
  return cfg.locoByUnit[unit];
}

/**
 * Icon for an IDENTIFIED locomotive (paired to a cab, or self-registered):
 *
 *   unit.icon  ->  locomotives.icons[unit.model]  ->  locomotives.icons.default
 *
 * Any of these URLs may 404 (generic artwork is being created incrementally).
 * That is handled at render time by lib/iconFallback: a failed URL falls back
 * to the standard marker — never a broken image, and never the next link in
 * this chain (a missing livery must not masquerade as a generic unit).
 *
 * Never call this for an unpaired cab: a cab label alone identifies no engine.
 */
export function unitIconUrl(unit: string | null | undefined, cfg: IconSource = getConfig()): string | undefined {
  if (!unit) return undefined;
  const info = has(cfg.locoByUnit, unit) ? cfg.locoByUnit[unit] : undefined;
  if (info?.icon) return info.icon;
  if (info?.model && has(cfg.locoIcons, info.model)) return cfg.locoIcons[info.model];
  return has(cfg.locoIcons, 'default') ? cfg.locoIcons.default : undefined;
}

/**
 * Display name for a locomotive: "Boston & Maine Minuteman 1030" when it has a
 * livery, "HSP46 2027" when it only has a model, "Unit 4242" when unrostered.
 */
export function unitName(unit: string, cfg: Pick<RuntimeConfig, 'locoByUnit'> = getConfig()): string {
  const info = locoInfo(unit, cfg);
  if (!info) return `Unit ${unit}`;
  return `${info.scheme || info.model || 'Loco'} ${info.unit}`;
}

/** "F40PH-3C · Boston & Maine Minuteman" — model and scheme, whichever exist. */
export function modelSchemeLine(info: UnitInfo | undefined): string {
  if (!info) return '';
  return [info.model, info.scheme].filter(Boolean).join(' · ');
}

/**
 * "Lease power · RSTX" — the category label with the reporting mark appended
 * when the unit is owned by someone other than the MBTA.
 */
export function unitCategoryLine(info: UnitInfo): string {
  return info.owner ? `${info.categoryLabel} · ${info.owner}` : info.categoryLabel;
}

export interface UnitGroup {
  category: string;
  label: string;
  units: UnitInfo[];
}

/**
 * A roster grouped for display. Group order follows the server's declared key
 * order in `unit_categories`, so it is retunable without an app update;
 * categories absent from that map sort last, alphabetically, rather than
 * disappearing. Empty groups are dropped. Within a group the roster order is
 * kept, so retired units (already sorted last) stay last.
 */
export function groupUnitsByCategory(units: UnitInfo[], categories: Record<string, string>): UnitGroup[] {
  const byCategory = new Map<string, UnitInfo[]>();
  for (const u of units) {
    const list = byCategory.get(u.category);
    if (list) list.push(u);
    else byCategory.set(u.category, [u]);
  }

  const declared = Object.keys(categories);
  const extra = [...byCategory.keys()].filter((c) => !declared.includes(c)).sort();

  const out: UnitGroup[] = [];
  for (const category of [...declared, ...extra]) {
    const group = byCategory.get(category);
    if (!group?.length) continue;
    out.push({ category, label: categories[category] ?? category, units: group });
  }
  return out;
}

/** The notable roster: strictly `notable: true` — category is never consulted. */
export function notableUnits(units: UnitInfo[]): UnitInfo[] {
  return units.filter((u) => u.notable);
}

/**
 * Filter a roster by a search string: matches the road number or the model
 * (case-insensitive substring), so "20" finds the 20xx fleet and "hsp" finds
 * every HSP46.
 */
export function searchUnits(units: UnitInfo[], query: string): UnitInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return units;
  return units.filter(
    (u) =>
      u.unit.toLowerCase().includes(q) ||
      u.model.toLowerCase().includes(q) ||
      u.scheme.toLowerCase().includes(q),
  );
}
