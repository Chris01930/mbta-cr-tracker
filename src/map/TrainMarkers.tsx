import React, { useMemo } from 'react';
import { Marker } from '@maplibre/maplibre-react-native';
import { routeColor } from '../constants/routes';
import { useDisplayedTrains, useStore } from '../state/store';
import { useConfigStore } from '../config/configStore';
import { enginesForLabel } from '../lib/pairing';
import { classify } from '../lib/units';
import { ALL_VISIBLE, dedupeTrains, trainKey, trainLabel, trainVisible, type VisibilityFilter } from '../lib/trains';
import { mapLabelText, UNKNOWN_MAP_LABEL } from '../lib/mapLabels';
import { useSettingsStore } from '../state/settingsStore';
import { TrainMarkerIcon } from '../components/TrainMarkerIcon';

/**
 * Renders one tappable Marker per plottable train (ghosts included, keyed by
 * their vehicle id). Each label is classified: a cab shows its paired unit's
 * icon (or the standard marker when unpaired), a locomotive-registered consist
 * shows that locomotive's icon automatically, and an unknown label is
 * highlighted. Markers repaint immediately when a pairing changes. Selection is by tracking key, so ghosts are tappable too. `filter`
 * drops train classes toggled off (ghost / revenue / non-revenue).
 */
export function TrainMarkers({
  onSelect,
  filter = ALL_VISIBLE,
}: {
  onSelect: (key: string) => void;
  filter?: VisibilityFilter;
}) {
  const trains = useDisplayedTrains();
  const heritage = useStore((s) => s.heritage);
  const assignedAt = useStore((s) => s.assignedAt);
  const primaryByCab = useStore((s) => s.primaryByCab);
  const selectedKey = useStore((s) => s.selectedKey);
  const config = useConfigStore((s) => s.config);
  const labelMode = useSettingsStore((s) => s.mapLabelMode);

  // Dedupe (by tracking key) and drop classes toggled off. Identified locos
  // must always draw above plain markers where they overlap; render/subview
  // order alone is unreliable (the feed reorders vehicles between polls, so
  // React reindexes marker subviews and the z-stacking churns). The real fix is
  // the explicit per-marker `zIndex` below (a hard native z), so ordering here
  // only needs to be stable/deterministic: sort by tracking key.
  const unique = useMemo(
    () =>
      dedupeTrains(trains)
        .filter((t) => trainVisible(t, filter))
        .sort((a, b) => trainKey(a).localeCompare(trainKey(b))),
    [trains, filter],
  );

  // Per train: what its label is, and which locomotives are known to be on it
  // (lead first). A two-unit consist shows the lead's icon with a "+1", never
  // two icons.
  const marks = useMemo(
    () =>
      unique.map((t) => {
        const kind = t.cab ? classify(t.cab, config) : 'unknown';
        const who = t.cab
          ? enginesForLabel(t.cab, kind === 'loco', heritage, assignedAt, primaryByCab)
          : { engines: [], pairedCabs: [] };
        const { engines } = who;
        const notable = engines.some((u) => config.locoByUnit[u]?.notable);
        // The badge text follows the Settings choice (as reported / loco / cab).
        const label = mapLabelText(labelMode, trainLabel(t), t.cab ? kind : null, who, t.cab);
        // An unknown registered label keeps its accent unless the chosen mode
        // resolved it to a real number through a pairing.
        const isUnknown =
          !!t.cab && kind === 'unknown' && (labelMode === 'reported' || label === UNKNOWN_MAP_LABEL);
        return { t, key: trainKey(t), engines, notable, label, isUnknown };
      }),
    [unique, config, heritage, assignedAt, primaryByCab, labelMode],
  );

  return (
    <>
      {marks.map(({ t, key, engines, notable, label, isUnknown }) => {
        // Explicit z: notable above other identified locos, above plain markers.
        const zIndex = notable ? 1000 : engines.length ? 500 : isUnknown ? 250 : 0;
        return (
          <Marker key={key} id={key} lngLat={[t.lon, t.lat]} onPress={() => onSelect(key)} style={{ zIndex }}>
            <TrainMarkerIcon
              color={routeColor(t.route)}
              bearing={t.brg}
              label={label}
              unit={engines[0]}
              extraUnits={engines.length - 1}
              selected={key === selectedKey}
              isNonRevenue={t.isNonRevenue}
              isGhost={t.isGhost}
              isUnknown={isUnknown}
            />
          </Marker>
        );
      })}
    </>
  );
}
