import type { Train } from '../types';
import { routeName } from '../constants/routes';
import { labelTitle } from './units';

/**
 * Stable tracking identity for a train: cab label when present, else the
 * vehicle id (`vid`) for ghosts. Two simultaneous live ghosts always differ
 * (distinct vids). Pre-2026-07-19 ghosts lack vid — fall back to a per-snapshot
 * position surrogate (distinct markers now; imperfect history, but never a
 * silent merge of live ghosts). Shared by dedupe, marker keys, and selection.
 */
export function trainKey(t: Train): string {
  if (t.cab) return `cab:${t.cab}`;
  if (t.vid) return `vid:${t.vid}`;
  return `pos:${t.lat},${t.lon}`;
}

/** Compact marker-badge label: cab number, else the ghost's vid, else "Ghost". */
export function trainLabel(t: Train): string {
  return t.cab ?? t.vid ?? 'Ghost';
}

/**
 * Full display title used in the inspect chip. The registered label is usually
 * a cab car but sometimes the locomotive itself, so the prefix follows its
 * classification: "Cab 1812 · Trn 58" / "Loco 1029 · Trn 3045" / "Unit 9999 · …".
 */
export function trainTitle(t: Train): string {
  if (t.cab) return `${labelTitle(t.cab)} · Trn ${t.train ?? '—'}`;
  return t.vid ? `Ghost ${t.vid}` : 'Ghost';
}

/**
 * The compact label chip (first tap): the title plus where the train is GOING,
 * "Cab 1801 · Trn 1041 → Rockport". The line name alone is ambiguous on a
 * branched line — "Newburyport/Rockport" doesn't say which branch — so the
 * destination leads. With no destination (a ghost or zombie trip) the route's
 * display name stands in.
 */
export function trainChipTitle(t: Train): string {
  const title = trainTitle(t);
  if (t.dest) return `${title} → ${t.dest}`;
  return t.route ? `${title} · ${routeName(t.route)}` : title;
}

/**
 * The expanded-screen header: destination primary ("… → Rockport"); the route
 * display name is shown separately beneath it, so it is not repeated here.
 */
export function trainHeaderTitle(t: Train): string {
  const title = trainTitle(t);
  return t.dest ? `${title} → ${t.dest}` : title;
}

/**
 * Which classes of train are currently visible. Ghost is orthogonal to revenue
 * status (a ghost may be revenue or non-revenue), so the flags compose: a train
 * shows only if its ghost state and its revenue state are both enabled.
 */
export interface VisibilityFilter {
  ghosts: boolean;
  revenue: boolean;
  nonRevenue: boolean;
  /**
   * "Notable only": when set, ONLY trains whose registered label is in this
   * set are visible (notable locomotives running under their own number, and
   * cabs paired to one) — every other train is hidden, on top of the class
   * flags above. Absent/null = off.
   */
  onlyCabs?: ReadonlySet<string> | null;
}

export const ALL_VISIBLE: VisibilityFilter = { ghosts: true, revenue: true, nonRevenue: true };

/** Whether a train passes the current visibility filter (markers + trails). */
export function trainVisible(t: Train, f: VisibilityFilter): boolean {
  if (f.onlyCabs && !(t.cab && f.onlyCabs.has(t.cab))) return false;
  if (t.isGhost && !f.ghosts) return false;
  return t.isNonRevenue ? f.nonRevenue : f.revenue;
}

/**
 * Collapse duplicate identities (a cab appearing twice in one poll — a feed
 * quirk, or a ghost sharing a label) to one entry, last occurrence winning
 * (freshest position). Also drops non-plottable rows. Callers memoize on the
 * source array so the store snapshot itself stays a stable reference.
 */
export function dedupeTrains(trains: Train[]): Train[] {
  const byKey = new Map<string, Train>();
  for (const t of trains) {
    if (typeof t.lat !== 'number' || typeof t.lon !== 'number') continue;
    byKey.set(trainKey(t), t);
  }
  return Array.from(byKey.values());
}
