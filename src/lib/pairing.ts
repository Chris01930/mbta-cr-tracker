/**
 * Unit -> cab pairing rules (config schema v6).
 *
 * Storage is unchanged from the single-pairing era: `unit number -> label`,
 * local and user-editable. A cab may carry up to TWO attached units — two
 * entries pointing at the same cab. That IS how a doubleheader or sandwich is
 * represented; the separate consist designation is gone.
 *
 * Any rostered locomotive is pairable, not just notable ones.
 */

/** unit number -> cab label */
export type HeritagePairs = Record<string, string>;
/** unit number -> when it was assigned, for stable "first-assigned" ordering */
export type AssignedAt = Record<string, number>;
/** cab label -> the unit whose icon leads the marker when two are attached */
export type PrimaryByCab = Record<string, string>;

/** The most units one cab can carry. */
export const MAX_UNITS_PER_CAB = 2;

/** Units currently attached to a cab. */
export function unitsOnCab(heritage: HeritagePairs, cab: string): string[] {
  return Object.entries(heritage)
    .filter(([, c]) => c === cab)
    .map(([unit]) => unit);
}

/**
 * Units on a cab in assignment order, oldest first. Pairings made before
 * assignment times were recorded sort first (treated as timestamp 0) and tie-
 * break by road number, so the order is always deterministic.
 */
export function orderedUnitsOnCab(heritage: HeritagePairs, assignedAt: AssignedAt, cab: string): string[] {
  return unitsOnCab(heritage, cab).sort((a, b) => {
    const at = (assignedAt[a] ?? 0) - (assignedAt[b] ?? 0);
    return at !== 0 ? at : a.localeCompare(b);
  });
}

/**
 * Units on a cab for display: the user's chosen primary first (when it is
 * still attached), then the rest in assignment order.
 */
export function displayUnits(
  heritage: HeritagePairs,
  assignedAt: AssignedAt,
  primaryByCab: PrimaryByCab,
  cab: string,
): string[] {
  const ordered = orderedUnitsOnCab(heritage, assignedAt, cab);
  const chosen = primaryByCab[cab];
  if (!chosen || !ordered.includes(chosen)) return ordered;
  return [chosen, ...ordered.filter((u) => u !== chosen)];
}

// --- Pairing a unit ---------------------------------------------------------

/** How the user answered the "cab already has a unit" prompt. */
export type PairResolution =
  /** Keep what's there and attach this one as a second locomotive. */
  | { kind: 'add' }
  /** Detach `unit` from the cab and attach this one in its place. */
  | { kind: 'replace'; unit: string };

export type PairOutcome =
  /** Applied (or the unit was already on that cab). */
  | { status: 'ok' }
  /**
   * The cab already carries one unit: ask "Replace it, or add #### as a second
   * locomotive?". Nothing was changed.
   */
  | { status: 'occupied'; cab: string; unit: string; occupant: string }
  /**
   * The cab already carries two: ask which existing unit this one replaces.
   * Nothing was changed.
   */
  | { status: 'full'; cab: string; unit: string; occupants: string[] };

export interface PairResult {
  outcome: PairOutcome;
  /** The pairings after the attempt — the same object when nothing changed. */
  heritage: HeritagePairs;
}

/**
 * Attach `unit` to `cab`. A unit is on at most one cab, so a successful move
 * also frees its previous one. An occupied target is a QUESTION, not an error:
 * without a `resolution` the outcome says what to ask and nothing changes.
 */
export function pairUnit(
  heritage: HeritagePairs,
  unit: string,
  cab: string,
  resolution?: PairResolution,
): PairResult {
  // Already there: nothing to do, and certainly nothing to ask.
  if (heritage[unit] === cab) return { outcome: { status: 'ok' }, heritage };

  const occupants = unitsOnCab(heritage, cab).filter((u) => u !== unit);

  if (resolution?.kind === 'replace' && occupants.includes(resolution.unit)) {
    const next: HeritagePairs = { ...heritage, [unit]: cab };
    delete next[resolution.unit];
    return { outcome: { status: 'ok' }, heritage: next };
  }

  if (occupants.length === 0 || (resolution?.kind === 'add' && occupants.length < MAX_UNITS_PER_CAB)) {
    return { outcome: { status: 'ok' }, heritage: { ...heritage, [unit]: cab } };
  }

  if (occupants.length >= MAX_UNITS_PER_CAB) {
    return { outcome: { status: 'full', cab, unit, occupants: occupants.sort() }, heritage };
  }
  return { outcome: { status: 'occupied', cab, unit, occupant: occupants[0] }, heritage };
}

/** Detach one unit. Other units on the same cab are untouched. */
export function unpairUnit(heritage: HeritagePairs, unit: string): HeritagePairs {
  if (!(unit in heritage)) return heritage;
  const next = { ...heritage };
  delete next[unit];
  return next;
}

// --- Engines on a train -----------------------------------------------------

export interface TrainEngines {
  /**
   * The locomotives known to be on this consist, the marker's lead icon first.
   * Empty for an unpaired cab or unknown label — which then shows the standard
   * marker, never a generic locomotive icon.
   */
  engines: string[];
  /**
   * For a locomotive-registered consist only: the cab riding the other end
   * (from the reverse pairing lookup), or null when no pairing names one.
   */
  pairedCab: string | null;
}

/**
 * Who is pulling the train registered under `label`.
 *
 * - Cab-registered (or unknown): forward lookup — the units paired to that
 *   label, nothing else. Pairing is the only source of engine identity.
 * - Locomotive-registered: the label IS an engine. Reverse-lookup the pairing
 *   store for the cab it is paired to; if that cab carries a second unit, both
 *   engines are listed.
 */
export function enginesForLabel(
  label: string,
  isLoco: boolean,
  heritage: HeritagePairs,
  assignedAt: AssignedAt = {},
  primaryByCab: PrimaryByCab = {},
): TrainEngines {
  if (!isLoco) {
    return { engines: displayUnits(heritage, assignedAt, primaryByCab, label), pairedCab: null };
  }
  const pairedCab = heritage[label] ?? null;
  if (!pairedCab) return { engines: [label], pairedCab: null };
  const others = orderedUnitsOnCab(heritage, assignedAt, pairedCab).filter((u) => u !== label);
  // The registered locomotive leads: it is the one the feed is reporting.
  return { engines: [label, ...others], pairedCab };
}

// --- Legacy migration -------------------------------------------------------

/**
 * A stored sandwich/doubleheader designation from before schema v6. Only the
 * fields the migration reads are typed; the rest (position tags, notes, the
 * marked-at time) had no successor and are dropped.
 */
export interface LegacyDesignation {
  cab?: string;
  kind?: string;
  /** 0-2 freeform road numbers the user recorded as the physical locomotives. */
  locos?: unknown;
  primaryUnit?: string;
}

export interface LegacyConsistStore {
  designations?: Record<string, LegacyDesignation>;
  assignedAt?: AssignedAt;
}

export interface MigratedPairings {
  heritage: HeritagePairs;
  assignedAt: AssignedAt;
  primaryByCab: PrimaryByCab;
}

/**
 * Turn stored designations into plain dual pairings.
 *
 * Units already assigned to a designated cab are simply kept — two entries
 * pointing at one cab is the new representation. The locomotives a designation
 * recorded only as freeform numbers become real pairings too, up to the cab's
 * two-unit limit, as long as the number isn't already paired somewhere else
 * (an explicit assignment always wins over a note). The chosen primary carries
 * over. Never drops an existing pairing.
 */
export function migrateDesignations(
  heritage: HeritagePairs,
  legacy: LegacyConsistStore,
  nowMs: number = Date.now(),
): MigratedPairings {
  const next: HeritagePairs = { ...heritage };
  const assignedAt: AssignedAt = { ...(legacy.assignedAt ?? {}) };
  const primaryByCab: PrimaryByCab = {};

  for (const [cab, d] of Object.entries(legacy.designations ?? {})) {
    const locos = Array.isArray(d?.locos) ? d.locos : [];
    for (const raw of locos) {
      const loco = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
      if (!loco || loco === cab || loco in next) continue;
      if (unitsOnCab(next, cab).length >= MAX_UNITS_PER_CAB) break;
      next[loco] = cab;
      // After anything explicitly assigned, in the order they were recorded.
      assignedAt[loco] = nowMs + Object.keys(next).length;
    }
    if (d?.primaryUnit && next[d.primaryUnit] === cab) primaryByCab[cab] = d.primaryUnit;
  }

  return { heritage: next, assignedAt, primaryByCab };
}
