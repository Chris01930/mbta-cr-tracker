import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMemo } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { CONFIG } from '../config';
import { getConfig } from '../config/configStore';
import type { PredictionRow } from '../api/mbta';
import { plottableTrains } from '../api/frames';
import { presentTrainClasses, type ClassPresence } from '../lib/roster';
import type { DarkTrip } from '../lib/notTracking';
import type { VisibilityFilter } from '../lib/trains';
import type { DayFrames, Frame, HeartbeatState, Train } from '../types';
import {
  displayUnits,
  migrateDesignations,
  pairUnit,
  unitsOnCab,
  unpairUnit,
  type AssignedAt,
  type HeritagePairs,
  type LegacyConsistStore,
  type PairOutcome,
  type PairResolution,
  type PrimaryByCab,
} from '../lib/pairing';
import { useConfigStore } from '../config/configStore';
import type { UnitInfo } from '../config/schema';

export type AppMode = 'live' | 'playback';
export type { HeritagePairs };

/**
 * App state. The live-mode session model: seed once from today's frames file,
 * then the stream (or polls) are the source of truth. Frame snapshots are
 * committed ~1/min into a capped history for scrub/trails.
 *
 * Pairing is unit number -> cab label, persisted on-device (mirrors the web
 * app's localStorage key `crHeritage`). A cab may carry up to two units — two
 * entries pointing at the same cab. Assignment order and the chosen lead unit
 * live in a small sidecar so the pairing key itself keeps its original shape.
 */

const HERITAGE_STORAGE_KEY = 'crHeritage';
/** Pre-v6 sidecar (sandwich/doubleheader designations) — read once, migrated. */
const LEGACY_CONSISTS_KEY = 'crConsists.v1';
const PAIRING_META_KEY = 'crPairingMeta.v1';
const LAYER_PREFS_KEY = 'layerPrefs.v1';

/** Everything the pairing sidecar persists. */
interface PairingMeta {
  assignedAt: AssignedAt;
  primaryByCab: PrimaryByCab;
}

interface AppState {
  // Mode: live polling vs historical playback
  mode: AppMode;

  // Live data
  trains: Train[];
  frames: Frame[]; // capped session history, newest last (since app launch)
  lastFrameKey: string | null;
  // Today's archived frames (midnight -> last archive write), loaded once at
  // seed. Together with `frames` this gives the full current day in live mode
  // (archive covers before launch; session covers launch -> now).
  todayFrames: Frame[];

  // Playback (historical archive scrub)
  playbackDate: string | null;
  playbackDay: DayFrames | null;
  playbackIndex: number;
  playbackPlaying: boolean;
  playbackSpeed: number;
  playbackLoading: boolean;
  playbackError: string | null;

  // Heartbeat / freshness
  heartbeat: HeartbeatState;
  lastDataMs: number | null;
  seeded: boolean;

  // Scheduled trips running but absent from the live feed ("not tracking").
  // Recomputed on every live update; empty in playback.
  notTracking: DarkTrip[];

  // Selection + inspect tap cycle (0=none,1=chip,2=details,3=stops)
  selectedKey: string | null;
  inspectStage: number;

  // One-shot request to center the map (e.g. on a cab's last-seen position).
  // `seq` makes repeat requests for the same spot distinct.
  mapFocus: MapFocus | null;

  // Predictions (explicit refresh only)
  predictions: Record<string, PredictionRow[]>; // by tripId
  predictionsAsOf: number | null;
  predictionsLoading: boolean;

  // Pairing (unit -> cab; up to two units per cab), assignment order, and the
  // unit whose icon leads the marker on a two-unit cab.
  heritage: HeritagePairs;
  assignedAt: AssignedAt;
  primaryByCab: PrimaryByCab;

  // Map layer toggles (persisted)
  showTrails: boolean; // movement history lines
  showRoutes: boolean; // CR network line overlay (off = trails more visible)
  showStations: boolean; // CR station dots
  showGhosts: boolean; // ghost (no-cab) vehicles
  showRevenue: boolean; // in-service (revenue) trains
  showNonRevenue: boolean; // deadhead / non-revenue trains
  // Show ONLY trains carrying an assigned notable unit (hides everything else,
  // live and in history). Off by default.
  notableOnly: boolean;

  // Actions
  /** Load pairings + sidecar, migrating pre-v6 consist designations once. */
  hydratePairings: () => Promise<void>;
  // Playback
  enterPlayback: (date: string, day: DayFrames) => void;
  setPlaybackLoading: (date: string) => void;
  setPlaybackError: (date: string, message: string) => void;
  exitToLive: () => void;
  setPlaybackIndex: (index: number) => void;
  stepPlayback: (delta: number) => void;
  setPlaybackPlaying: (playing: boolean) => void;
  setPlaybackSpeed: (speed: number) => void;
  setTrains: (trains: Train[], source: 'stream' | 'poll') => void;
  seedFrom: (trains: Train[], frameKey: string) => void;
  setTodayFrames: (frames: Frame[]) => void;
  commitFrame: (frame: Frame) => void;
  markStale: () => void;
  selectKey: (key: string | null) => void;
  cycleInspect: (key: string) => void;
  /** Center the map on a coordinate and drop a labeled pin there. */
  focusMap: (lat: number, lon: number, label: string) => void;
  clearMapFocus: () => void;
  setPredictions: (rows: Record<string, PredictionRow[]>) => void;
  setPredictionsLoading: (loading: boolean) => void;
  setNotTracking: (rows: DarkTrip[]) => void;
  /**
   * Attach a unit to a cab. An occupied cab is a question, not a failure: with
   * no `resolution` the outcome says what to ask ("replace, or add as a second
   * locomotive?" / "which unit does it replace?") and nothing changes. The
   * store never owns that UI decision. Only 'ok' mutates state.
   */
  pairHeritage: (unit: string, cab: string, resolution?: PairResolution) => PairOutcome;
  /** Detach one unit; any other unit on the same cab stays. */
  unpairHeritage: (unit: string) => void;
  /** Choose which attached unit's icon leads the marker. */
  setPrimaryUnit: (cab: string, unit: string) => void;
  toggleTrails: () => void;
  toggleRoutes: () => void;
  toggleStations: () => void;
  toggleGhosts: () => void;
  toggleRevenue: () => void;
  toggleNonRevenue: () => void;
  toggleNotableOnly: () => void;
  hydrateLayerPrefs: () => Promise<void>;
}

export interface MapFocus {
  lat: number;
  lon: number;
  /** Short pin caption, e.g. "Cab 1704 · last seen". */
  label: string;
  seq: number;
}

type LayerPrefs = Pick<
  AppState,
  'showTrails' | 'showRoutes' | 'showStations' | 'showGhosts' | 'showRevenue' | 'showNonRevenue' | 'notableOnly'
>;

const DEFAULT_LAYER_PREFS: LayerPrefs = {
  showTrails: true,
  showRoutes: true,
  showStations: true,
  showGhosts: true,
  showRevenue: true,
  showNonRevenue: true,
  notableOnly: false,
};

function persistHeritage(heritage: HeritagePairs): void {
  void AsyncStorage.setItem(HERITAGE_STORAGE_KEY, JSON.stringify(heritage));
}

function persistMeta(s: Pick<AppState, 'assignedAt' | 'primaryByCab'>): void {
  const payload: PairingMeta = { assignedAt: s.assignedAt, primaryByCab: s.primaryByCab };
  void AsyncStorage.setItem(PAIRING_META_KEY, JSON.stringify(payload));
}

/** Drop sidecar entries that no longer describe a live pairing. */
function pruneMeta(
  heritage: HeritagePairs,
  assignedAt: AssignedAt,
  primaryByCab: PrimaryByCab,
): PairingMeta {
  const at: AssignedAt = {};
  for (const [unit, t] of Object.entries(assignedAt)) if (unit in heritage) at[unit] = t;
  const primary: PrimaryByCab = {};
  for (const [cab, unit] of Object.entries(primaryByCab)) if (heritage[unit] === cab) primary[cab] = unit;
  return { assignedAt: at, primaryByCab: primary };
}

function persistLayerPrefs(s: AppState): void {
  const prefs: LayerPrefs = {
    showTrails: s.showTrails,
    showRoutes: s.showRoutes,
    showStations: s.showStations,
    showGhosts: s.showGhosts,
    showRevenue: s.showRevenue,
    showNonRevenue: s.showNonRevenue,
    notableOnly: s.notableOnly,
  };
  void AsyncStorage.setItem(LAYER_PREFS_KEY, JSON.stringify(prefs));
}

export const useStore = create<AppState>((set, get) => ({
  mode: 'live',
  trains: [],
  frames: [],
  lastFrameKey: null,
  todayFrames: [],
  playbackDate: null,
  playbackDay: null,
  playbackIndex: 0,
  playbackPlaying: false,
  playbackSpeed: CONFIG.playbackSpeeds[1],
  playbackLoading: false,
  playbackError: null,
  heartbeat: 'idle',
  lastDataMs: null,
  seeded: false,
  selectedKey: null,
  inspectStage: 0,
  mapFocus: null,
  predictions: {},
  predictionsAsOf: null,
  predictionsLoading: false,
  notTracking: [],
  heritage: {},
  assignedAt: {},
  primaryByCab: {},
  ...DEFAULT_LAYER_PREFS,

  hydratePairings: async () => {
    let heritage: HeritagePairs = {};
    try {
      const raw = await AsyncStorage.getItem(HERITAGE_STORAGE_KEY);
      if (raw) heritage = JSON.parse(raw) as HeritagePairs;
    } catch {
      // ignore corrupt/missing storage
    }

    let meta: PairingMeta = { assignedAt: {}, primaryByCab: {} };
    try {
      const raw = await AsyncStorage.getItem(PAIRING_META_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PairingMeta>;
        meta = { assignedAt: parsed.assignedAt ?? {}, primaryByCab: parsed.primaryByCab ?? {} };
      } else {
        // First launch on this build: fold any stored sandwich/doubleheader
        // designations into plain dual pairings, then retire the old key.
        const legacyRaw = await AsyncStorage.getItem(LEGACY_CONSISTS_KEY);
        if (legacyRaw) {
          const migrated = migrateDesignations(heritage, JSON.parse(legacyRaw) as LegacyConsistStore);
          heritage = migrated.heritage;
          meta = { assignedAt: migrated.assignedAt, primaryByCab: migrated.primaryByCab };
          await AsyncStorage.setItem(HERITAGE_STORAGE_KEY, JSON.stringify(heritage));
          await AsyncStorage.setItem(PAIRING_META_KEY, JSON.stringify(meta));
          await AsyncStorage.removeItem(LEGACY_CONSISTS_KEY);
        }
      }
    } catch {
      // ignore corrupt sidecar — ordering/primary are advisory, never load-bearing
    }

    set({ heritage, ...pruneMeta(heritage, meta.assignedAt, meta.primaryByCab) });
  },

  setPlaybackLoading: (date) =>
    set({ mode: 'playback', playbackDate: date, playbackLoading: true, playbackError: null, playbackPlaying: false }),

  setPlaybackError: (date, message) =>
    set({ mode: 'playback', playbackDate: date, playbackLoading: false, playbackError: message, playbackDay: null }),

  enterPlayback: (date, day) => {
    // Start at the first frame that actually has trains (skip overnight empties).
    const firstWithTrains = day.frames.findIndex((f) => f.trains.length > 0);
    set({
      mode: 'playback',
      playbackDate: date,
      playbackDay: day,
      playbackIndex: firstWithTrains >= 0 ? firstWithTrains : 0,
      playbackPlaying: false,
      playbackLoading: false,
      playbackError: null,
      selectedKey: null,
      inspectStage: 0,
    });
  },

  exitToLive: () =>
    set({
      mode: 'live',
      playbackDay: null,
      playbackDate: null,
      playbackPlaying: false,
      playbackLoading: false,
      playbackError: null,
      selectedKey: null,
      inspectStage: 0,
    }),

  setPlaybackIndex: (index) =>
    set((s) => {
      const max = (s.playbackDay?.frames.length ?? 1) - 1;
      return { playbackIndex: Math.max(0, Math.min(max, Math.round(index))) };
    }),

  stepPlayback: (delta) =>
    set((s) => {
      const frames = s.playbackDay?.frames.length ?? 0;
      if (frames === 0) return s;
      const next = s.playbackIndex + delta;
      if (next >= frames - 1) return { playbackIndex: frames - 1, playbackPlaying: false }; // stop at end
      if (next <= 0) return { playbackIndex: 0 };
      return { playbackIndex: next };
    }),

  setPlaybackPlaying: (playing) =>
    set((s) => {
      // If starting playback from the last frame, rewind to the beginning.
      const atEnd = s.playbackIndex >= (s.playbackDay?.frames.length ?? 1) - 1;
      return { playbackPlaying: playing, playbackIndex: playing && atEnd ? 0 : s.playbackIndex };
    }),

  setPlaybackSpeed: (speed) => set({ playbackSpeed: speed }),

  setTrains: (trains, source) =>
    set({
      trains,
      heartbeat: source === 'stream' ? 'streaming' : 'polling',
      lastDataMs: Date.now(),
    }),

  seedFrom: (trains, frameKey) =>
    set((s) => ({
      trains: s.seeded ? s.trains : trains,
      lastFrameKey: frameKey,
      seeded: true,
    })),

  setTodayFrames: (frames) => set({ todayFrames: frames }),

  commitFrame: (frame) =>
    set((s) => {
      if (frame.key === s.lastFrameKey) return s;
      const frames = [...s.frames, frame];
      const cap = getConfig().live.maxSessionFrames;
      if (frames.length > cap) frames.splice(0, frames.length - cap);
      return { frames, lastFrameKey: frame.key };
    }),

  markStale: () => set({ heartbeat: 'stale' }),

  selectKey: (key) => set({ selectedKey: key, inspectStage: key ? 1 : 0 }),

  // Per-train tap cycle: chip -> details -> stops -> nothing.
  cycleInspect: (key) =>
    set((s) => {
      if (s.selectedKey !== key) return { selectedKey: key, inspectStage: 1 };
      const next = s.inspectStage + 1;
      if (next > 3) return { selectedKey: null, inspectStage: 0 };
      return { inspectStage: next };
    }),

  focusMap: (lat, lon, label) =>
    set((s) => ({ mapFocus: { lat, lon, label, seq: (s.mapFocus?.seq ?? 0) + 1 } })),
  clearMapFocus: () => set({ mapFocus: null }),

  setPredictions: (rows) => set({ predictions: rows, predictionsAsOf: Date.now(), predictionsLoading: false }),
  setPredictionsLoading: (loading) => set({ predictionsLoading: loading }),
  setNotTracking: (rows) => set({ notTracking: rows }),

  pairHeritage: (unit, cab, resolution) => {
    const s = get();
    const { outcome, heritage } = pairUnit(s.heritage, unit, cab, resolution);
    if (outcome.status !== 'ok') return outcome; // caller prompts; nothing changes

    const meta = pruneMeta(heritage, { ...s.assignedAt, [unit]: Date.now() }, s.primaryByCab);
    set({ heritage, ...meta });
    persistHeritage(heritage);
    persistMeta(meta);
    return outcome;
  },

  unpairHeritage: (unit) => {
    const s = get();
    const heritage = unpairUnit(s.heritage, unit);
    if (heritage === s.heritage) return;
    // A cab that loses its lead unit falls back to whoever remains.
    const meta = pruneMeta(heritage, s.assignedAt, s.primaryByCab);
    set({ heritage, ...meta });
    persistHeritage(heritage);
    persistMeta(meta);
  },

  setPrimaryUnit: (cab, unit) => {
    const s = get();
    if (!unitsOnCab(s.heritage, cab).includes(unit)) return;
    const primaryByCab = { ...s.primaryByCab, [cab]: unit };
    set({ primaryByCab });
    persistMeta({ assignedAt: s.assignedAt, primaryByCab });
  },

  toggleTrails: () => {
    set((s) => ({ showTrails: !s.showTrails }));
    persistLayerPrefs(get());
  },
  toggleRoutes: () => {
    set((s) => ({ showRoutes: !s.showRoutes }));
    persistLayerPrefs(get());
  },
  toggleStations: () => {
    set((s) => ({ showStations: !s.showStations }));
    persistLayerPrefs(get());
  },
  toggleGhosts: () => {
    set((s) => ({ showGhosts: !s.showGhosts }));
    persistLayerPrefs(get());
  },
  toggleRevenue: () => {
    set((s) => ({ showRevenue: !s.showRevenue }));
    persistLayerPrefs(get());
  },
  toggleNonRevenue: () => {
    set((s) => ({ showNonRevenue: !s.showNonRevenue }));
    persistLayerPrefs(get());
  },

  toggleNotableOnly: () => {
    set((s) => {
      const notableOnly = !s.notableOnly;
      // Turning it on hides every other train — don't leave the inspect card
      // open on one that just disappeared from the map.
      const selectedLabel = s.selectedKey?.startsWith('cab:') ? s.selectedKey.slice(4) : null;
      const visible = notableLabels(s.heritage, getConfig().locomotives);
      const hidesSelection = notableOnly && !!s.selectedKey && !(selectedLabel && visible.has(selectedLabel));
      return hidesSelection ? { notableOnly, selectedKey: null, inspectStage: 0 } : { notableOnly };
    });
    persistLayerPrefs(get());
  },

  hydrateLayerPrefs: async () => {
    try {
      const raw = await AsyncStorage.getItem(LAYER_PREFS_KEY);
      if (!raw) return;
      const p = JSON.parse(raw) as Partial<LayerPrefs>;
      set({
        showTrails: p.showTrails ?? DEFAULT_LAYER_PREFS.showTrails,
        showRoutes: p.showRoutes ?? DEFAULT_LAYER_PREFS.showRoutes,
        showStations: p.showStations ?? DEFAULT_LAYER_PREFS.showStations,
        showGhosts: p.showGhosts ?? DEFAULT_LAYER_PREFS.showGhosts,
        showRevenue: p.showRevenue ?? DEFAULT_LAYER_PREFS.showRevenue,
        showNonRevenue: p.showNonRevenue ?? DEFAULT_LAYER_PREFS.showNonRevenue,
        notableOnly: p.notableOnly ?? DEFAULT_LAYER_PREFS.notableOnly,
      });
    } catch {
      // ignore corrupt prefs — defaults stand
    }
  },
}));

/**
 * Reverse lookup: cab label -> the units assigned to it. A designated cab may
 * hold two, so this returns a list; callers that render a single icon pick the
 * primary via primaryUnitForCab().
 */
export function unitsByCab(heritage: HeritagePairs): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [unit, cab] of Object.entries(heritage)) {
    const list = out[cab];
    if (list) list.push(unit);
    else out[cab] = [unit];
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.localeCompare(b));
  return out;
}

/**
 * The vehicle labels that count as "notable" right now — what the Notable-only
 * filter keeps. Driven strictly by `notable: true` on locomotive roster
 * entries; category is never consulted, and a pairing alone is not enough.
 *
 *   - every notable locomotive's own number (it may be the registered label)
 *   - every cab a notable locomotive is paired to
 *   - any other unit sharing such a cab (it may be the registered label of the
 *     same consist)
 */
export function notableLabels(heritage: HeritagePairs, locomotives: UnitInfo[]): Set<string> {
  const notable = new Set(locomotives.filter((u) => u.notable).map((u) => u.unit));
  const out = new Set(notable);
  for (const [unit, cab] of Object.entries(heritage)) {
    if (!notable.has(unit)) continue;
    out.add(cab);
    for (const other of unitsOnCab(heritage, cab)) out.add(other);
  }
  return out;
}

/**
 * The shared train-visibility filter (markers, trails, counts): the class
 * toggles, plus the notable restriction when "Notable only" is on.
 */
export function useVisibilityFilter(): VisibilityFilter {
  const ghosts = useStore((s) => s.showGhosts);
  const revenue = useStore((s) => s.showRevenue);
  const nonRevenue = useStore((s) => s.showNonRevenue);
  const notableOnly = useStore((s) => s.notableOnly);
  const heritage = useStore((s) => s.heritage);
  const locomotives = useConfigStore((s) => s.config.locomotives);
  return useMemo(
    () => ({
      ghosts,
      revenue,
      nonRevenue,
      onlyCabs: notableOnly ? notableLabels(heritage, locomotives) : null,
    }),
    [ghosts, revenue, nonRevenue, notableOnly, heritage, locomotives],
  );
}

/** The units on a cab for display: chosen lead first, then assignment order. */
export function displayUnitsForCab(
  s: Pick<AppState, 'heritage' | 'assignedAt' | 'primaryByCab'>,
  cab: string,
): string[] {
  return displayUnits(s.heritage, s.assignedAt, s.primaryByCab, cab);
}

/** The frame currently shown in playback mode (or undefined). */
export function currentPlaybackFrame(s: AppState): Frame | undefined {
  if (s.mode !== 'playback' || !s.playbackDay) return undefined;
  return s.playbackDay.frames[s.playbackIndex];
}

/**
 * Trains to render on the map: the scrubbed archive frame in playback mode,
 * otherwise the live poll. Everything (markers, inspect, heritage picker,
 * counts) reads through this so the two modes share one code path.
 */
export function selectDisplayedTrains(s: AppState): Train[] {
  if (s.mode === 'playback') return plottableTrains(currentPlaybackFrame(s));
  return s.trains;
}

/**
 * Hook for the displayed trains. In playback mode the selector builds a fresh
 * array each call, so we wrap it in `useShallow`: zustand then shallow-compares
 * and hands back the cached array reference when contents are unchanged. Without
 * this, `useSyncExternalStore` sees a new snapshot every render and loops
 * ("getSnapshot should be cached" -> "Maximum update depth exceeded").
 */
export function useDisplayedTrains(): Train[] {
  return useStore(useShallow(selectDisplayedTrains));
}

/**
 * Whether the dataset in view contains any non-revenue / ghost trains, so the
 * corresponding layer toggles can be shown only when they'd act on something.
 * The "dataset" is the whole live session (frames since launch + the current
 * poll) in live mode, or the loaded archive day in playback — mirroring what
 * the roster sheet treats as the day's data.
 */
export function selectClassPresence(s: AppState): ClassPresence {
  if (s.mode === 'playback') return presentTrainClasses(s.playbackDay?.frames ?? []);
  return presentTrainClasses(s.frames, s.trains);
}

/** Hook for class presence; useShallow so the derived object stays referentially stable. */
export function useClassPresence(): ClassPresence {
  return useStore(useShallow(selectClassPresence));
}
