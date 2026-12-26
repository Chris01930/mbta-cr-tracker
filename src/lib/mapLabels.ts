import type { LabelKind } from './units';
import type { TrainEngines } from './pairing';

/**
 * What the badge under each map marker shows.
 *
 * - `reported`: whatever label the feed registered the train under — usually
 *   the cab car, occasionally the locomotive itself. The default.
 * - `loco`: the locomotive number(s) when known, else "?".
 * - `cab`: the cab car number when known, else "?". Differs from `reported`
 *   only for trains the feed registers under their locomotive (and for labels
 *   on neither roster).
 */
export type MapLabelMode = 'reported' | 'loco' | 'cab';

export const MAP_LABEL_MODES: readonly MapLabelMode[] = ['reported', 'loco', 'cab'];
export const DEFAULT_MAP_LABEL_MODE: MapLabelMode = 'reported';
export const UNKNOWN_MAP_LABEL = '?';

export const MAP_LABEL_OPTIONS: Record<MapLabelMode, { title: string; detail: string }> = {
  reported: { title: 'As reported', detail: 'The number the MBTA feed reports — usually the cab car, sometimes the locomotive.' },
  loco: { title: 'Locomotive', detail: 'The locomotive number when known (every one on a multi-unit train), otherwise “?”.' },
  cab: { title: 'Cab car', detail: 'The cab car number when known, otherwise “?”.' },
};

export function isMapLabelMode(v: unknown): v is MapLabelMode {
  return typeof v === 'string' && (MAP_LABEL_MODES as readonly string[]).includes(v);
}

/**
 * The marker badge text for one train.
 *
 * `reported` is the text the default mode shows (registered label, or a
 * ghost's id); `kind` classifies the registered label; `who` is the pairing
 * lookup for it (`enginesForLabel`). Locomotives come from the label itself
 * when it is a locomotive, plus pairings — lead first, joined with "+". Cabs
 * come from the label itself when it is a cab, else from the pairing of the
 * locomotive it is registered under (both, joined with "/", for a set with a
 * cab at each end).
 */
export function mapLabelText(
  mode: MapLabelMode,
  reported: string,
  kind: LabelKind | null,
  who: Pick<TrainEngines, 'engines' | 'pairedCabs'>,
  label: string | null | undefined,
): string {
  if (mode === 'loco') return who.engines.length ? who.engines.join('+') : UNKNOWN_MAP_LABEL;
  if (mode === 'cab') {
    if (kind === 'cab' && label) return label;
    if (kind === 'loco' && who.pairedCabs.length) return who.pairedCabs.join('/');
    return UNKNOWN_MAP_LABEL;
  }
  return reported;
}
