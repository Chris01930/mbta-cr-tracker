import type { CabCarInfo } from '../config/schema';

/**
 * Cab picker rows, driven entirely by the config roster (`cab_cars`).
 *
 * The roster is a picker list, not a validity check: the live feed occasionally
 * carries labels outside it (locomotive-registered sets, notable units running
 * under their own number, one-off oddities). So a typed label that isn't on the
 * roster is always offered as a manual entry — the escape hatch.
 */
export interface CabPickerRows {
  /** Roster cabs matching the search; in-service first, retired last. */
  rows: CabCarInfo[];
  /** The typed label, when it isn't an exact roster label — pickable as-is. */
  manual: string | null;
}

export function cabPickerRows(cabCars: CabCarInfo[], search: string): CabPickerRows {
  const q = search.trim();
  if (!q) return { rows: cabCars, manual: null };
  const rows = cabCars.filter((c) => c.cab.includes(q));
  const exact = cabCars.some((c) => c.cab === q);
  return { rows, manual: exact ? null : q };
}
