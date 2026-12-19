/**
 * Unit -> cab pairing rules (config schema v6).
 *
 * The store is `unit number -> list of cab labels`, local and user-editable. A
 * set can carry a cab coach at each end, so one unit may name two cabs
 * (1001 <-> [1701, 1705]); a train registered under EITHER label is that unit's
 * train. A cab may carry up to TWO attached units — two entries naming the
 * same cab. That IS how a doubleheader or sandwich is represented.
 *
 * Manual pairing assigns one cab at a time; multi-cab lists come from an
 * imported community snapshot (see pairingSnapshot.ts).
 *
 * Any rostered locomotive is pairable, not just notable ones.
 */

/** unit number -> the cab label(s) it is paired to (never empty) */
export type HeritagePairs = Record<string, string[]>;

/** Where a pairing came from. */
export type PairingSource = 'user' | 'lightningStripes';
export type SightingStatus = 'verified' | 'unverified';

/** Per-pairing provenance, keyed by unit like the pairing itself. */
export type PairingProvenance =
  /** Set (or edited) by hand on this device. `setAt` 0 = predates tracking. */
  | { source: 'user'; setAt: number }
  /** Imported from a Lightning Stripes community snapshot. */
  | {
      source: 'lightningStripes';
      importedAt: number;
      /** The sighting's state; absent in the snapshot means unverified. */
      status: SightingStatus;
      /** When the sighting was made or last verified (ms). */
      sightingAt: number;
    };
export type ProvenanceByUnit = Record<string, PairingProvenance>;

/** The cabs a unit is paired to; empty when unpaired. */
export function cabsOf(heritage: HeritagePairs, unit: string): string[] {
  return heritage[unit] ?? [];
}

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Read a stored pairing map in either shape: the original single-cab form
 * (`unit -> "1800"`) or the list form. Single cabs become one-element lists;
 * blanks, duplicates and anything unrecognizable are dropped.
 */
export function normalizePairs(raw: unknown): HeritagePairs {
  const out: HeritagePairs = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [unit, value] of Object.entries(raw as Record<string, unknown>)) {
    const cabs: string[] = [];
    for (const v of Array.isArray(value) ? value : [value]) {
      const cab = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
      if (cab && !cabs.includes(cab)) cabs.push(cab);
    }
    if (unit.trim() && cabs.length) out[unit] = cabs;
  }
  return out;
}
/** unit number -> when it was assigned, for stable "first-assigned" ordering */
export type AssignedAt = Record<string, number>;
/** cab label -> the unit whose icon leads the marker when two are attached */
export type PrimaryByCab = Record<string, string>;

/** The most units one cab can carry. */
export const MAX_UNITS_PER_CAB = 2;

/** Units currently attached to a cab. */
export function unitsOnCab(heritage: HeritagePairs, cab: string): string[] {
  return Object.entries(heritage)
    .filter(([, cabs]) => cabs.includes(cab))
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
 * Attach `unit` to `cab`. Manual pairing is one cab at a time, so a successful
 * move replaces the unit's whole cab list (freeing every previous cab). An
 * occupied target is a QUESTION, not an error: without a `resolution` the
 * outcome says what to ask and nothing changes.
 */
export function pairUnit(
  heritage: HeritagePairs,
  unit: string,
  cab: string,
  resolution?: PairResolution,
): PairResult {
  // Already there: nothing to ask. If it was one of two cabs, picking it
  // narrows the pairing to just this one.
  const current = cabsOf(heritage, unit);
  if (current.includes(cab)) {
    return {
      outcome: { status: 'ok' },
      heritage: current.length === 1 ? heritage : { ...heritage, [unit]: [cab] },
    };
  }

  const occupants = unitsOnCab(heritage, cab).filter((u) => u !== unit);

  if (resolution?.kind === 'replace' && occupants.includes(resolution.unit)) {
    // The replaced unit leaves THIS cab only; a second cab of its own stays.
    const next = unpairUnit(heritage, resolution.unit, cab);
    return { outcome: { status: 'ok' }, heritage: { ...next, [unit]: [cab] } };
  }

  if (occupants.length === 0 || (resolution?.kind === 'add' && occupants.length < MAX_UNITS_PER_CAB)) {
    return { outcome: { status: 'ok' }, heritage: { ...heritage, [unit]: [cab] } };
  }

  if (occupants.length >= MAX_UNITS_PER_CAB) {
    return { outcome: { status: 'full', cab, unit, occupants: occupants.sort() }, heritage };
  }
  return { outcome: { status: 'occupied', cab, unit, occupant: occupants[0] }, heritage };
}

/**
 * Detach one unit — from every cab, or from just `cab` when given (the rest of
 * its list stays). Other units on the same cab are untouched.
 */
export function unpairUnit(heritage: HeritagePairs, unit: string, cab?: string): HeritagePairs {
  const current = heritage[unit];
  if (!current) return heritage;
  if (cab !== undefined && !current.includes(cab)) return heritage;
  const next = { ...heritage };
  const rest = cab === undefined ? [] : current.filter((c) => c !== cab);
  if (rest.length) next[unit] = rest;
  else delete next[unit];
  return next;
}

/** Units whose cab list differs between two pairing maps (still paired in `next`). */
export function changedUnits(prev: HeritagePairs, next: HeritagePairs): string[] {
  return Object.keys(next).filter((unit) => !prev[unit] || !sameList(prev[unit], next[unit]));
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
  /** Every cab the pairing names for it — two for a set with a cab at each end. */
  pairedCabs: string[];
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
    return { engines: displayUnits(heritage, assignedAt, primaryByCab, label), pairedCab: null, pairedCabs: [] };
  }
  const pairedCabs = cabsOf(heritage, label);
  if (pairedCabs.length === 0) return { engines: [label], pairedCab: null, pairedCabs };
  const others: string[] = [];
  for (const cab of pairedCabs) {
    for (const u of orderedUnitsOnCab(heritage, assignedAt, cab)) {
      if (u !== label && !others.includes(u)) others.push(u);
    }
  }
  // The registered locomotive leads: it is the one the feed is reporting.
  return { engines: [label, ...others], pairedCab: pairedCabs[0], pairedCabs };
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
      next[loco] = [cab];
      // After anything explicitly assigned, in the order they were recorded.
      assignedAt[loco] = nowMs + Object.keys(next).length;
    }
    if (d?.primaryUnit && next[d.primaryUnit]?.includes(cab)) primaryByCab[cab] = d.primaryUnit;
  }

  return { heritage: next, assignedAt, primaryByCab };
}
