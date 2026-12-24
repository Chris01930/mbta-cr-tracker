/**
 * Runtime config: the remote config.json shape (raw) and the app's normalized
 * form (derived fields precomputed). Fetched from CloudFront at launch, cached,
 * with a vendored copy of config.json as the offline fallback. See
 * MOBILE_APP_INTEGRATION.md "Remote config".
 */

// --- Raw shape as served at https://trains.chrisnewell.net/config.json --------

export interface RawRoute {
  id: string;
  name: string;
  color: string;
  seasonal?: boolean;
  event_service?: boolean;
  hidden_in_route_listing?: boolean;
  /** Which Boston terminal the route works out of (additive; may be absent). */
  side?: string;
}

/**
 * One roster entry (schema v6) — the SAME shape for cab cars and locomotives.
 * Only `unit` is required: a future entry may be just `{"unit": "1871"}` with
 * its attributes filled in later.
 *
 * `category` is deliberately a plain string, not a union: labels live in the
 * top-level `unit_categories` map, so the server can introduce a new category
 * without an app update. Absent means `regular`.
 */
export interface RawUnit {
  unit: string; // road number — the API label / pairing key
  model?: string;
  mfg?: string;
  scheme?: string; // livery name
  category?: string; // key into unit_categories; absent = regular
  owner?: string; // reporting mark, e.g. RSTX (lease power)
  icon?: string; // hosted PNG URL — may be absent, and may 404
  note?: string;
  notable?: boolean; // drives the notable-only filter; absent = false
  retired?: boolean; // gray out / sort last
}

/** Control cab car roster (schema v6). */
export interface RawCabCars {
  units?: unknown;
}

/** Locomotive roster (schema v6): units plus generic icons keyed by model. */
export interface RawLocomotives {
  /** model -> generic icon URL, plus "default". */
  icons?: Record<string, unknown>;
  units?: unknown;
}

export interface RawConfig {
  schema_version: number;
  updated?: string;
  endpoints: { frames_base: string; mbta_api: string; icons_base?: string; lastseen?: string };
  routes: RawRoute[];
  live: {
    poll_interval_sec: number;
    stream_watchdog_sec: number;
    stale_after_sec: number;
    frame_commit_interval_sec: number;
    max_session_frames: number;
  };
  trails: {
    gap_break_min: number;
    max_implied_mph: number;
    max_hop_mi: number;
    break_on_route_change: boolean;
  };
  /** Control cab car roster. Labels found here classify as cab-registered. */
  cab_cars?: RawCabCars;
  /** Locomotive roster. Labels found here classify as locomotive-registered. */
  locomotives?: RawLocomotives;
  /** category id -> display label. */
  unit_categories?: Record<string, string>;
  /**
   * Per-app MBTA v3 streaming keys (one key per app, per MBTA policy). The app
   * reads ONLY `mobile_stream`; `web_stream` belongs to the web client. Empty or
   * absent = keyless polling. Rotation is a config redeploy, so keys are never
   * compiled into the binary.
   */
  mbta_keys?: { web_stream?: string; mobile_stream?: string };
  attribution: { data: string; map: string };
}

// --- Normalized form the app consumes ----------------------------------------

export interface RouteInfo {
  id: string;
  name: string;
  color: string;
  /** Short display label (name with a trailing " Line" stripped). */
  short: string;
  seasonal: boolean;
  eventService: boolean;
  hidden: boolean;
  /** North- or south-side route; null when config doesn't say. */
  side: RouteSide | null;
}

export type RouteSide = 'north' | 'south';

export type UnitKind = 'cab' | 'loco';

/** A normalized roster entry — a cab car or a locomotive. */
export interface UnitInfo {
  /** Road number / vehicle label, e.g. "1712". */
  unit: string;
  kind: UnitKind;
  /** Model designation, or '' when the config doesn't give one. */
  model: string;
  /** Manufacturer, or ''. */
  mfg: string;
  /** Livery name, or ''. */
  scheme: string;
  /** Category id; `regular` when the entry has none. */
  category: string;
  /** Human label from `unit_categories`, falling back to the raw id. */
  categoryLabel: string;
  /** Reporting mark, when the unit is owned by someone other than the MBTA. */
  owner?: string;
  /** The entry's OWN icon URL (not the model generic — see unitIconUrl). */
  icon?: string;
  note?: string;
  /** Explicit flag — the ONLY thing that makes a unit "notable". */
  notable: boolean;
  /** Grayed out and sorted last. */
  retired: boolean;
}

/** The category an entry belongs to when it names none. */
export const DEFAULT_CATEGORY = 'regular';

export type ConfigSource = 'default' | 'cached' | 'live';

export interface RuntimeConfig {
  schemaVersion: number;
  updated: string | null;
  source: ConfigSource;

  routes: RouteInfo[];
  routeIds: string[];
  /** Comma-joined route ids for MBTA filter[route]. */
  routeFilter: string;
  routeById: Record<string, RouteInfo>;

  framesBase: string;
  mbtaApi: string;
  iconsBase: string;
  /** Last-seen feed URL (`endpoints.lastseen`, schema v4); '' if unknown. */
  lastSeenUrl: string;
  /**
   * MBTA streaming key for THIS app (`mbta_keys.mobile_stream`), or '' when the
   * config doesn't supply one. Non-empty enables the SSE path; empty keeps the
   * keyless polling behavior. Config is its only source — never bundled.
   */
  mobileStreamKey: string;

  live: {
    pollIntervalMs: number;
    streamWatchdogMs: number;
    staleAfterMs: number;
    frameCommitIntervalMs: number;
    maxSessionFrames: number;
  };
  trails: {
    gapBreakMin: number;
    maxImpliedMph: number;
    maxHopMi: number;
    breakOnRouteChange: boolean;
  };
  /** category id -> label, in the server's declared order (drives grouping). */
  unitCategories: Record<string, string>;
  /**
   * Cab car roster, in the server's order with retired cabs moved to the end.
   * A label found here is cab-registered. The feed can carry labels outside
   * both rosters, so these are classification + picker lists — never a
   * validity check.
   */
  cabCars: UnitInfo[];
  cabCarByLabel: Record<string, UnitInfo>;
  /** Locomotive roster, retired last. A label found here IS the engine. */
  locomotives: UnitInfo[];
  locoByUnit: Record<string, UnitInfo>;
  /** Generic locomotive icons keyed by model, plus "default". */
  locoIcons: Record<string, string>;
  attribution: { data: string; map: string };
}

// --- Validation + normalization ----------------------------------------------

/**
 * Highest schema version this build understands.
 *
 * Newer versions are NOT rejected: validation checks only the fields the app
 * actually depends on and ignores everything else, so a v4 config that keeps
 * routes/endpoints intact still loads on this build. Hard-failing
 * on a version bump silently stranded every client on the vendored fallback when
 * the server moved to v3 — additive schema changes must never do that again.
 */
export const SUPPORTED_SCHEMA_VERSION = 6;

// Ultimate safety-net scalars, used only if a (malformed) config omits them and
// no fallback is supplied. Route/color/model/icon values NEVER come from here —
// those come only from the config (live or vendored default).
const ULTIMATE_LIVE = {
  pollIntervalMs: 60_000,
  streamWatchdogMs: 60_000,
  staleAfterMs: 120_000,
  frameCommitIntervalMs: 60_000,
  maxSessionFrames: 600,
};
const ULTIMATE_TRAILS = { gapBreakMin: 15, maxImpliedMph: 90, maxHopMi: 7, breakOnRouteChange: true };

function short(name: string): string {
  return name.replace(/\s+Line$/i, '').trim();
}

/**
 * Validate a parsed JSON value as a RawConfig. Returns it typed, or throws with
 * a reason. Strict on the fields the app cannot run without (routes,
 * endpoints), lenient on the rest — including both rosters, which fall back
 * rather than rejecting the whole config (per-field fallback in normalize()) and
 * forward-compatible on schema_version — see SUPPORTED_SCHEMA_VERSION.
 */
export function validateRawConfig(value: unknown): RawConfig {
  if (!value || typeof value !== 'object') throw new Error('config not an object');
  const c = value as Partial<RawConfig>;
  if (typeof c.schema_version !== 'number') throw new Error('missing schema_version');
  if (!Array.isArray(c.routes) || c.routes.length === 0) throw new Error('routes missing/empty');
  for (const r of c.routes) {
    if (!r || typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.color !== 'string') {
      throw new Error('route entry missing id/name/color');
    }
  }
  if (!c.endpoints || typeof c.endpoints.frames_base !== 'string' || typeof c.endpoints.mbta_api !== 'string') {
    throw new Error('endpoints missing');
  }
  return c as RawConfig;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Normalize a roster's `units[]`. Lenient by design: a malformed block yields
 * null (caller falls back) instead of rejecting the whole config; an entry
 * without a usable `unit` is skipped; every other field is optional.
 */
function normalizeUnits(
  raw: unknown,
  kind: UnitKind,
  categories: Record<string, string>,
): UnitInfo[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const units: UnitInfo[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Partial<Record<keyof RawUnit, unknown>>;
    if (typeof e.unit !== 'string' && typeof e.unit !== 'number') continue;
    const unit = String(e.unit).trim();
    if (!unit || seen.has(unit)) continue;
    seen.add(unit);
    const category = text(e.category) || DEFAULT_CATEGORY;
    units.push({
      unit,
      kind,
      model: text(e.model),
      mfg: text(e.mfg),
      scheme: text(e.scheme),
      category,
      categoryLabel: categories[category] ?? category,
      owner: text(e.owner) || undefined,
      // Blank/whitespace icon is the same as no icon.
      icon: text(e.icon) || undefined,
      note: text(e.note) || undefined,
      notable: e.notable === true,
      retired: e.retired === true,
    });
  }
  // Stable partition: in-service units keep the server's order, retired go last.
  return [...units.filter((u) => !u.retired), ...units.filter((u) => u.retired)];
}

function byUnit(units: UnitInfo[]): Record<string, UnitInfo> {
  const out: Record<string, UnitInfo> = {};
  for (const u of units) out[u.unit] = u;
  return out;
}

/**
 * Convert a validated RawConfig into the normalized RuntimeConfig. `fallback`
 * (usually DEFAULT_CONFIG) fills soft-missing scalar sub-objects; omit it when
 * normalizing the vendored default itself (it's complete).
 */
export function normalizeConfig(raw: RawConfig, source: ConfigSource, fallback?: RuntimeConfig): RuntimeConfig {
  const routes: RouteInfo[] = raw.routes.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    short: short(r.name),
    seasonal: !!r.seasonal,
    eventService: !!r.event_service,
    hidden: !!r.hidden_in_route_listing,
    side: r.side === 'north' || r.side === 'south' ? r.side : null,
  }));
  const routeById: Record<string, RouteInfo> = {};
  for (const r of routes) routeById[r.id] = r;

  const unitCategories: Record<string, string> = raw.unit_categories ?? fallback?.unitCategories ?? {};

  // A config with no usable roster (an old cached copy, or a malformed block)
  // keeps the fallback's, so classification and pickers never go empty.
  const cabCars = normalizeUnits(raw.cab_cars?.units, 'cab', unitCategories) ?? fallback?.cabCars ?? [];
  const locomotives =
    normalizeUnits(raw.locomotives?.units, 'loco', unitCategories) ?? fallback?.locomotives ?? [];

  const rawIcons = raw.locomotives?.icons;
  let locoIcons: Record<string, string> = fallback?.locoIcons ?? {};
  if (rawIcons && typeof rawIcons === 'object') {
    locoIcons = {};
    for (const [model, url] of Object.entries(rawIcons)) {
      if (text(url)) locoIcons[model] = text(url);
    }
  }

  const live = raw.live ?? {};
  const trails = raw.trails ?? {};
  const sec = (v: number | undefined, def: number) => (typeof v === 'number' ? v * 1000 : def);
  const num = (v: number | undefined, def: number) => (typeof v === 'number' ? v : def);
  const fl = fallback?.live ?? ULTIMATE_LIVE;
  const ft = fallback?.trails ?? ULTIMATE_TRAILS;

  return {
    schemaVersion: raw.schema_version,
    updated: raw.updated ?? null,
    source,
    routes,
    routeIds: routes.map((r) => r.id),
    routeFilter: routes.map((r) => r.id).join(','),
    routeById,
    framesBase: raw.endpoints.frames_base,
    mbtaApi: raw.endpoints.mbta_api,
    iconsBase: raw.endpoints.icons_base ?? fallback?.iconsBase ?? '',
    lastSeenUrl:
      typeof raw.endpoints.lastseen === 'string' && raw.endpoints.lastseen.trim()
        ? raw.endpoints.lastseen
        : (fallback?.lastSeenUrl ?? ''),
    // No fallback chain: a config that omits the key is explicitly saying
    // "poll", and must be able to switch streaming back off remotely.
    mobileStreamKey: typeof raw.mbta_keys?.mobile_stream === 'string' ? raw.mbta_keys.mobile_stream.trim() : '',
    live: {
      pollIntervalMs: sec(live.poll_interval_sec, fl.pollIntervalMs),
      streamWatchdogMs: sec(live.stream_watchdog_sec, fl.streamWatchdogMs),
      staleAfterMs: sec(live.stale_after_sec, fl.staleAfterMs),
      frameCommitIntervalMs: sec(live.frame_commit_interval_sec, fl.frameCommitIntervalMs),
      maxSessionFrames: num(live.max_session_frames, fl.maxSessionFrames),
    },
    trails: {
      gapBreakMin: num(trails.gap_break_min, ft.gapBreakMin),
      maxImpliedMph: num(trails.max_implied_mph, ft.maxImpliedMph),
      maxHopMi: num(trails.max_hop_mi, ft.maxHopMi),
      breakOnRouteChange:
        typeof trails.break_on_route_change === 'boolean' ? trails.break_on_route_change : ft.breakOnRouteChange,
    },
    unitCategories,
    cabCars,
    cabCarByLabel: byUnit(cabCars),
    locomotives,
    locoByUnit: byUnit(locomotives),
    locoIcons,
    attribution: {
      data: raw.attribution?.data ?? fallback?.attribution.data ?? '',
      map: raw.attribution?.map ?? fallback?.attribution.map ?? '',
    },
  };
}
