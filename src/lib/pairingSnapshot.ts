import type {
  AssignedAt,
  HeritagePairs,
  PairingProvenance,
  PrimaryByCab,
  ProvenanceByUnit,
  SightingStatus,
} from './pairing';
import { formatShortTimestamp } from './time';

/**
 * Lightning Stripes community pairing snapshot.
 *
 * The endpoint returns `{ sightings: [...] }` — a raw sightings log, NOT a
 * pairing map — so importing means reducing it: newest sighting wins, per unit
 * and per cab. This is app-local: nothing here touches the tracker backend or
 * config.json, and it runs only when the user asks for it.
 */
export const LIGHTNING_STRIPES_SNAPSHOT_URL = 'https://lightning-stripes.vercel.app/api/snapshot';

/** One unit's pairing as claimed from a sighting. */
export interface ImportedPairing {
  unit: string;
  /** One cab, or two for a set with a cab coach at each end. */
  cabs: string[];
  status: SightingStatus;
  /** max(time, lastVerifiedAt) of the sighting it came from (ms). */
  sightingAt: number;
}

export interface SnapshotReduction {
  /** One entry per unit, newest sighting first. */
  pairings: ImportedPairing[];
  /** cab -> the sighting's `lead` unit, for two-locomotive consists. */
  primaryByCab: PrimaryByCab;
}

const label = (v: unknown): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).trim();
  return s ? s : null;
};

const ms = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** `cabNums` (array) and `cabNum` (string) are both in use; merge to one list. */
function cabList(entry: Record<string, unknown>): string[] {
  const out: string[] = [];
  const raw = [...(Array.isArray(entry.cabNums) ? entry.cabNums : []), entry.cabNum];
  for (const v of raw) {
    const cab = label(v);
    if (cab && !out.includes(cab)) out.push(cab);
  }
  return out;
}

interface Candidate {
  units: string[];
  cabs: string[];
  status: SightingStatus;
  at: number;
  lead: string | null;
}

/**
 * Sightings -> pairings.
 *
 *  1. Superseded entries (`replaced: true`) and location-only sightings (no cab
 *     data) are dropped.
 *  2. An entry's recency is max(time, lastVerifiedAt).
 *  3. Newest first, each entry claims unit -> cab for every unit and cab it
 *     names, unless that unit or that cab was already claimed by a NEWER entry.
 *     A two-locomotive entry puts both units on the same cab; a two-cab entry
 *     gives each unit both cabs.
 *
 * Labels are taken as-is — a number in neither config roster still imports, and
 * shows with the usual unknown treatment. Every field is optional and unknown
 * fields are ignored.
 */
export function reduceSightings(sightings: readonly unknown[]): SnapshotReduction {
  const candidates: Candidate[] = [];
  for (const raw of sightings) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const e = raw as Record<string, unknown>;
    if (e.replaced === true) continue;
    const cabs = cabList(e);
    if (cabs.length === 0) continue; // location-only sighting
    const units: string[] = [];
    for (const v of [e.locoNum, e.locoNum2]) {
      const unit = label(v);
      if (unit && !units.includes(unit)) units.push(unit);
    }
    if (units.length === 0) continue;
    candidates.push({
      units,
      cabs,
      status: typeof e.status === 'string' && e.status.trim().toLowerCase() === 'verified' ? 'verified' : 'unverified',
      at: Math.max(ms(e.time), ms(e.lastVerifiedAt)),
      lead: label(e.lead),
    });
  }

  // Newest first; ties keep the snapshot's own order (Array.sort is stable).
  candidates.sort((a, b) => b.at - a.at);

  const claimedUnits = new Set<string>();
  const claimedCabs = new Set<string>();
  const pairings: ImportedPairing[] = [];
  const primaryByCab: PrimaryByCab = {};

  for (const c of candidates) {
    // Checked against NEWER entries only, so one entry can still claim both of
    // its units and both of its cabs.
    const units = c.units.filter((u) => !claimedUnits.has(u));
    const cabs = c.cabs.filter((cab) => !claimedCabs.has(cab));
    if (units.length === 0 || cabs.length === 0) continue;
    for (const unit of units) {
      pairings.push({ unit, cabs, status: c.status, sightingAt: c.at });
      claimedUnits.add(unit);
    }
    for (const cab of cabs) {
      claimedCabs.add(cab);
      if (units.length > 1 && c.lead && units.includes(c.lead)) primaryByCab[cab] = c.lead;
    }
  }

  return { pairings, primaryByCab };
}

/**
 * Parse a whole snapshot response. Throws when the document isn't a usable
 * snapshot — including one that reduces to no pairings at all, which would
 * otherwise silently wipe the store — so a bad download changes nothing.
 */
export function parseSnapshot(raw: unknown): SnapshotReduction {
  if (!raw || typeof raw !== 'object') throw new Error('snapshot: not an object');
  const sightings = (raw as { sightings?: unknown }).sightings;
  if (!Array.isArray(sightings)) throw new Error('snapshot: sightings missing');
  const reduction = reduceSightings(sightings);
  if (reduction.pairings.length === 0) throw new Error('snapshot: no pairings');
  return reduction;
}

/** Fetch and reduce the snapshot. Rejects on any network or parse failure. */
export async function fetchPairingSnapshot(url: string = LIGHTNING_STRIPES_SNAPSHOT_URL): Promise<SnapshotReduction> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`snapshot: HTTP ${res.status}`);
  return parseSnapshot(await res.json());
}

/** Everything the pairing store holds, built from a reduction. */
export interface ImportedStore {
  heritage: HeritagePairs;
  assignedAt: AssignedAt;
  primaryByCab: PrimaryByCab;
  provenance: ProvenanceByUnit;
}

export function storeFromReduction(reduction: SnapshotReduction, importedAt: number): ImportedStore {
  const heritage: HeritagePairs = {};
  const assignedAt: AssignedAt = {};
  const provenance: ProvenanceByUnit = {};
  for (const p of reduction.pairings) {
    heritage[p.unit] = [...p.cabs];
    assignedAt[p.unit] = p.sightingAt;
    provenance[p.unit] = { source: 'lightningStripes', importedAt, status: p.status, sightingAt: p.sightingAt };
  }
  return { heritage, assignedAt, primaryByCab: { ...reduction.primaryByCab }, provenance };
}

export interface ImportSummary {
  /** Units paired by the import. */
  pairings: number;
  verified: number;
  downloadedAt: number;
}

export function summarizeImport(reduction: SnapshotReduction, downloadedAt: number): ImportSummary {
  return {
    pairings: reduction.pairings.length,
    verified: reduction.pairings.filter((p) => p.status === 'verified').length,
    downloadedAt,
  };
}

/** "Imported 61 pairings (48 verified) · snapshot downloaded 12/19 10:41am" */
export function importSummaryLine(s: ImportSummary, nowMs: number = Date.now()): string {
  const n = `${s.pairings} pairing${s.pairings === 1 ? '' : 's'}`;
  return `Imported ${n} (${s.verified} verified) · snapshot downloaded ${formatShortTimestamp(s.downloadedAt, nowMs)}`;
}

// --- Provenance wording -----------------------------------------------------

/** Chip text: "You" for a hand-set pairing, "LS · verified" for an imported one. */
export function provenanceBadge(p: PairingProvenance): string {
  return p.source === 'user' ? 'You' : `LS · ${p.status}`;
}

/**
 * Detail line: "LS pairing · verified · 12/18 9:44pm" (the sighting's time —
 * shown however old it is; nothing expires), or "Your pairing · set 12/18
 * 9:44pm".
 */
export function provenanceLine(p: PairingProvenance, nowMs: number = Date.now()): string {
  if (p.source === 'user') {
    return p.setAt > 0 ? `Your pairing · set ${formatShortTimestamp(p.setAt, nowMs)}` : 'Your pairing';
  }
  const when = p.sightingAt > 0 ? ` · ${formatShortTimestamp(p.sightingAt, nowMs)}` : '';
  return `LS pairing · ${p.status}${when}`;
}
