import { create } from 'zustand';
import { loadTerminalDepartures, loadTripSchedule } from '../api/mbta';
import { getConfig } from '../config/configStore';
import {
  TURN_CACHE_TTL_MS,
  reduceCandidates,
  scheduledArrival,
  serviceTime,
  terminalRouteIds,
  turnWindow,
  type Terminal,
  type TurnCandidate,
} from '../lib/turnCandidates';

/**
 * Fetch + cache for "possible next runs". Nothing here runs in the background:
 * the train detail asks via ensure() when it opens on a terminal-bound train
 * with no assigned next move.
 *
 * Two lookups per train — its scheduled terminal arrival, then the terminal's
 * outbound departures in the window after it. Departures are cached per
 * (terminal, window) for five minutes, so trains arriving in the same minute
 * share one request.
 */
export type TurnState = 'pending' | 'ready' | 'unavailable';

export interface TurnEntry {
  state: TurnState;
  /** The arrival the window was built from (ms). */
  arrivalMs: number | null;
  /** True when `arrivalMs` is the timetable's; false when the predicted arrival stood in. */
  arrivalScheduled: boolean;
  candidates: TurnCandidate[];
  /** When this entry was last resolved or last failed (ms). */
  at: number;
}

interface TurnStoreState {
  byTrip: Record<string, TurnEntry>;
  /** Resolve candidates for a train unless a fresh copy exists. Never throws. */
  ensure: (tripId: string, terminal: Terminal, fallbackArrivalMs?: number | null) => Promise<void>;
}

/** Don't hammer the API after a failure. */
const RETRY_AFTER_MS = 15_000;

const inFlight = new Map<string, Promise<void>>();
const arrivalCache = new Map<string, number>();
const windowCache = new Map<string, { candidates: TurnCandidate[]; at: number }>();

export const useTurnCandidatesStore = create<TurnStoreState>((set, get) => ({
  byTrip: {},

  ensure: (tripId, terminal, fallbackArrivalMs = null) => {
    const running = inFlight.get(tripId);
    if (running) return running;
    const now = Date.now();
    const have = get().byTrip[tripId];
    if (have?.state === 'ready' && now - have.at < TURN_CACHE_TTL_MS) return Promise.resolve();
    if (have?.state === 'unavailable' && now - have.at < RETRY_AFTER_MS) return Promise.resolve();

    const put = (e: TurnEntry) => set((s) => ({ byTrip: { ...s.byTrip, [tripId]: e } }));
    if (!have) put({ state: 'pending', arrivalMs: null, arrivalScheduled: false, candidates: [], at: now });

    const job = (async () => {
      try {
        // 1. Scheduled arrival at the terminal (a timetable fact: cached for good).
        let arrivalMs = arrivalCache.get(tripId) ?? null;
        let arrivalScheduled = arrivalMs != null;
        if (arrivalMs == null) {
          try {
            arrivalMs = scheduledArrival(await loadTripSchedule(tripId, serviceTime(Date.now()).date));
          } catch {
            arrivalMs = null;
          }
          if (arrivalMs != null) {
            arrivalCache.set(tripId, arrivalMs);
            arrivalScheduled = true;
          } else {
            arrivalMs = fallbackArrivalMs; // the current predicted arrival
          }
        }
        if (arrivalMs == null) throw new Error('no arrival time');

        // 2. Outbound departures in the window after it, shared per (terminal, window).
        const w = turnWindow(arrivalMs);
        const key = `${terminal.stopId}|${w.date}|${w.minTime}|${w.maxTime}`;
        let hit = windowCache.get(key);
        if (!hit || Date.now() - hit.at >= TURN_CACHE_TTL_MS) {
          const doc = await loadTerminalDepartures({
            stopId: terminal.stopId,
            ...w,
            routeIds: terminalRouteIds(terminal, getConfig().routes),
          });
          hit = { candidates: reduceCandidates(doc, arrivalMs), at: Date.now() };
          windowCache.set(key, hit);
        }
        put({ state: 'ready', arrivalMs, arrivalScheduled, candidates: hit.candidates, at: Date.now() });
      } catch {
        // Keep a previous good answer; otherwise the section simply doesn't show.
        const prev = get().byTrip[tripId];
        if (prev?.state !== 'ready') {
          put({ state: 'unavailable', arrivalMs: null, arrivalScheduled: false, candidates: [], at: Date.now() });
        }
      } finally {
        inFlight.delete(tripId);
      }
    })();
    inFlight.set(tripId, job);
    return job;
  },
}));

/** Test hook: drop every cache. */
export function resetTurnCandidatesStore(): void {
  inFlight.clear();
  arrivalCache.clear();
  windowCache.clear();
  useTurnCandidatesStore.setState({ byTrip: {} });
}
