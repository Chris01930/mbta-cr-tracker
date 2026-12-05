import type { RuntimeConfig, UnitInfo } from '../config/schema';
import { classify, type LabelKind } from './units';

/**
 * Cab picker rows, driven entirely by the config roster (`cab_cars.units`).
 *
 * The roster is a picker list, not a validity check: the live feed occasionally
 * carries labels outside it. So a typed label that isn't a rostered cab is
 * always offered as a manual entry — the escape hatch — classified with the
 * same cab / loco / unknown rules as everything else.
 */
export interface CabPickerRows {
  /** Roster cabs matching the search; in-service first, retired last. */
  rows: UnitInfo[];
  /** The typed label, when it isn't an exact roster cab. */
  manual: string | null;
  /**
   * What the typed label is. `unknown` is the genuine escape hatch (pairable
   * as-is). `loco` means the number is a locomotive: it can be looked up, but
   * a unit can't be paired TO a locomotive — a locomotive-registered consist is
   * paired from the locomotive to its cab.
   */
  manualKind: LabelKind | null;
}

type Rosters = Pick<RuntimeConfig, 'cabCars' | 'cabCarByLabel' | 'locoByUnit'>;

export function cabPickerRows(cfg: Rosters, search: string): CabPickerRows {
  const q = search.trim();
  if (!q) return { rows: cfg.cabCars, manual: null, manualKind: null };
  const needle = q.toLowerCase();
  const rows = cfg.cabCars.filter(
    (c) => c.unit.toLowerCase().includes(needle) || c.model.toLowerCase().includes(needle),
  );
  const kind = classify(q, cfg);
  if (kind === 'cab') return { rows, manual: null, manualKind: null };
  return { rows, manual: q, manualKind: kind };
}
