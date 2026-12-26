import React, { useCallback, useEffect, useMemo } from 'react';
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { loadPredictions, upcomingStops, type PredictionRow } from '../api/mbta';
import { routeColor, routeName } from '../constants/routes';
import { useDisplayedTrains, useStore } from '../state/store';
import { useConfigStore } from '../config/configStore';
import { enginesForLabel, type PairingProvenance } from '../lib/pairing';
import { provenanceLine } from '../lib/pairingSnapshot';
import { classify, labelTitle, locoInfo, modelSchemeLine, unitCategoryLine, unitIconUrl, unitName } from '../lib/units';
import { UNKNOWN_ACCENT } from '../lib/markerStyle';
import { markIconFailed, useUsableIconUrl } from '../lib/iconFallback';
import { findByKey, mphLabel, prettyStatus } from '../lib/format';
import { trainChipTitle, trainHeaderTitle, trainKey } from '../lib/trains';
import { formatClock } from '../lib/time';
import { CabLastReport } from './LastSeen';
import { NextMoveLine } from './NextMove';
import { PossibleNextRuns, PromotedNextMove, useTurnCandidates } from './TurnCandidates';

/**
 * Bottom inspect card driven by the per-train tap cycle:
 *   stage 1 -> label chip with the destination ("Cab ### · Trn ## → Rockport";
 *              the route name only when there is no destination)
 *   stage 2 -> details: destination header, route display name beneath it,
 *              status, mph, the locomotives on it, and its next move (or,
 *              with none assigned on a terminal-bound train, the scheduled
 *              "Possible next runs")
 *   stage 3 -> next stops (predictions, auto-loaded on entry) and up to two
 *              next moves
 *   (tap again dismisses)
 * Tapping the card advances the stage; the marker tap sets/advances too.
 *
 * The registered label is classified. A cab's engine comes only from pairing;
 * a locomotive-registered consist IS its engine, and the pairing is read in
 * reverse to name the cab on the other end; an unknown label is highlighted.
 */
export function InspectCard() {
  const trains = useDisplayedTrains();
  const mode = useStore((s) => s.mode);
  const selectedKey = useStore((s) => s.selectedKey);
  const stage = useStore((s) => s.inspectStage);
  const cycleInspect = useStore((s) => s.cycleInspect);
  const heritage = useStore((s) => s.heritage);
  const assignedAt = useStore((s) => s.assignedAt);
  const primaryByCab = useStore((s) => s.primaryByCab);
  const provenance = useStore((s) => s.provenance);
  const config = useConfigStore((s) => s.config);
  const setPrimaryUnit = useStore((s) => s.setPrimaryUnit);
  const focusMap = useStore((s) => s.focusMap);
  const predictions = useStore((s) => s.predictions);
  const predictionsAsOf = useStore((s) => s.predictionsAsOf);
  const loading = useStore((s) => s.predictionsLoading);
  const setPredictions = useStore((s) => s.setPredictions);
  const setPredictionsLoading = useStore((s) => s.setPredictionsLoading);

  const train = findByKey(trains, selectedKey);

  // What the label is, and which locomotives are known to be on the consist
  // (lead first). For a locomotive-registered train the label itself leads and
  // `pairedCab` is the cab on the other end, when a pairing names one.
  const label = train?.cab ?? null;
  const kind = label ? classify(label, config) : 'unknown';
  const { engines: units, pairedCabs } = useMemo(
    () =>
      label
        ? enginesForLabel(label, kind === 'loco', heritage, assignedAt, primaryByCab)
        : { engines: [] as string[], pairedCab: null, pairedCabs: [] as string[] },
    [label, kind, heritage, assignedAt, primaryByCab],
  );
  const primaryUnit = units[0];
  const unitInfo = locoInfo(primaryUnit, config);
  const selfInfo = kind === 'loco' && label ? locoInfo(label, config) : undefined;

  // With no assigned next move on a North/South Station-bound train, the
  // schedule-based "Possible next runs" stand in for the "After this:" line.
  const turn = useTurnCandidates(train, label, mode === 'live' && (stage ?? 0) >= 2);

  const onLoadStops = useCallback(async () => {
    // Bulk-load predictions for every visible trip once (cached by tripId), so
    // switching between trains is instant. Keyless is fine at user-action rate.
    const tripIds = Array.from(
      new Set(trains.map((t) => t.tripId).filter((id): id is string => !!id)),
    );
    if (tripIds.length === 0) return;
    setPredictionsLoading(true);
    try {
      const grouped = await loadPredictions(tripIds);
      const obj: Record<string, PredictionRow[]> = {};
      grouped.forEach((rows, id) => {
        obj[id] = rows;
      });
      setPredictions(obj);
    } catch {
      setPredictionsLoading(false);
    }
  }, [trains, setPredictions, setPredictionsLoading]);

  // Auto-load the first time the user reaches the stops stage for a live train.
  const needsStops =
    stage >= 3 && !!train?.tripId && predictionsAsOf == null && !loading;
  useEffect(() => {
    if (needsStops) void onLoadStops();
  }, [needsStops, onLoadStops]);

  if (!train || stage < 1) return null;

  const color = routeColor(train.route);

  const advance = () => cycleInspect(trainKey(train));

  // The next-stops list scrolls, so it can't live inside a tappable wrapper (the
  // tap responder would swallow the scroll gesture). The chip/details area and
  // the hint stay tappable to advance/dismiss the inspect stage.
  return (
    <View style={styles.card}>
      <TouchableOpacity activeOpacity={0.9} onPress={advance}>
        {/* Stage 1+: chip */}
        <View style={styles.chipRow}>
          <View style={[styles.routeDot, { backgroundColor: color }]} />
          <Text testID="inspect-title" style={styles.chip}>
            {stage === 1 ? trainChipTitle(train) : trainHeaderTitle(train)}
          </Text>
        </View>
        {/* Expanded: destination stays primary in the header, with the route's
            display name as the secondary line. */}
        {stage >= 2 && !!train.route && (
          <Text testID="inspect-route" style={styles.routeLine}>
            {routeName(train.route)}
          </Text>
        )}

        {/* Ghost tag (whenever selected) */}
        {train.isGhost && (
          <View style={styles.ghostTag}>
            <Text style={styles.ghostText}>GHOST (no trip/label)</Text>
          </View>
        )}

        {/* Unknown label (whenever selected): in neither roster — worth noticing. */}
        {!!label && kind === 'unknown' && (
          <View style={styles.unknownTag}>
            <Text style={styles.unknownText}>UNKNOWN LABEL · not in the cab or locomotive roster</Text>
          </View>
        )}

        {/* Locomotive tag (whenever one is identified, from stage 1). A notable
            unit leads with its category ("LEASE POWER · …"); a regular one is
            tagged plainly. With two engines it names the lead and counts the
            rest. */}
        {primaryUnit && (
          <View style={[styles.heritageTag, !unitInfo?.notable && styles.regularTag]}>
            <Text style={[styles.heritageText, !unitInfo?.notable && styles.regularText]}>
              {(unitInfo?.notable ? unitInfo.categoryLabel : 'Locomotive').toUpperCase()} · {unitName(primaryUnit, config)}
              {units.length > 1 ? ` +${units.length - 1}` : ''}
            </Text>
          </View>
        )}

        {/* Non-revenue tag (whenever selected) */}
        {train.isNonRevenue && (
          <View style={styles.nonRevTag}>
            <Text style={styles.nonRevText}>NON-REVENUE</Text>
          </View>
        )}

        {/* Stage 2+: details */}
        {stage >= 2 && (
          <View style={styles.details}>
            <Detail label="Status" value={prettyStatus(train.status)} />
            <Detail label="Speed" value={mphLabel(train.spd)} />
            {/* Where this consist goes next (live only — a past frame has no
                "next"). The fullest screen also shows the move after that. */}
            {mode === 'live' &&
              !!label &&
              (turn?.kind === 'promoted' ? (
                <PromotedNextMove moves={turn.moves} max={stage >= 3 ? 2 : 1} />
              ) : (
                // The candidate section (below) replaces this line entirely.
                !turn && <NextMoveLine label={label} max={stage >= 3 ? 2 : 1} showAbsence />
              ))}
            {/* Locomotive-registered: what the engine is, and the cab riding
                the other end (reverse pairing lookup). */}
            {kind === 'loco' && (
              <>
                {!!modelSchemeLine(selfInfo) && <Detail label="Locomotive" value={modelSchemeLine(selfInfo)} />}
                <Detail
                  label="Cab"
                  value={
                    pairedCabs.length
                      ? pairedCabs.map((c) => labelTitle(c, config)).join(' + ')
                      : 'Cab unknown — locomotive-registered consist'
                  }
                />
                {/* The reverse pairing line says where it came from. */}
                {pairedCabs.length > 0 && label && provenance[label] && (
                  <Detail label="Pairing" value={provenanceLine(provenance[label])} />
                )}
              </>
            )}
          </View>
        )}

        {/* Each identified locomotive gets its own line, lead first. */}
        {stage >= 2 && units.length > 0 && (
          <View style={styles.unitLines}>
            {units.map((u, i) => (
              <UnitLine
                key={u}
                unit={u}
                isPrimary={units.length > 1 && i === 0}
                // Choosing the lead only means anything when two paired units
                // compete for one cab's marker. On a locomotive-registered
                // consist the registered engine always leads.
                canSwap={kind !== 'loco' && units.length > 1 && i !== 0}
                onMakePrimary={() => label && setPrimaryUnit(label, u)}
                // Only a PAIRED engine has a source; a locomotive running under
                // its own number with no pairing has nothing to attribute.
                source={u in heritage ? provenance[u] : undefined}
              />
            ))}
          </View>
        )}
      </TouchableOpacity>

      {/* Browsing the archive, this card shows a past frame — so also say where
          the cab last reported for real. (Renders nothing in live mode: a cab
          on the live map is live by definition.) Outside the tappable area so
          its own button doesn't advance the card. */}
      {stage >= 2 && mode === 'playback' && train.cab && (
        <CabLastReport cab={train.cab} onCenter={focusMap} />
      )}

      {/* Heuristic turn candidates — never alongside "After this:". Outside the
          tappable area so the list can scroll. */}
      {stage >= 2 && turn?.kind === 'list' && <PossibleNextRuns terminal={turn.terminal} rows={turn.rows} />}

      {/* Stage 3: next stops (outside the tappable area so the list can scroll) */}
      {stage >= 3 && (
        <View style={styles.stops}>
          {train.isGhost ? (
            <Text style={styles.noStops}>No trip data — this is a ghost (unassigned) vehicle.</Text>
          ) : mode === 'playback' && !train.tripId ? (
            <Text style={styles.noStops}>Next stops are available in live mode only.</Text>
          ) : predictionsAsOf == null ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color="#F5C518" size="small" />
              <Text style={styles.loadingText}>Loading next stops…</Text>
            </View>
          ) : (
            <NextStops
              tripId={train.tripId ?? null}
              predictions={predictions}
              asOf={predictionsAsOf}
              loading={loading}
              onRefresh={onLoadStops}
            />
          )}
        </View>
      )}

      <TouchableOpacity activeOpacity={0.9} onPress={advance}>
        <Text style={styles.hint}>{stage < 3 ? 'Tap for more' : 'Tap to dismiss'}</Text>
      </TouchableOpacity>
    </View>
  );
}

/**
 * One identified locomotive: icon chip (when its art loads), number, model,
 * scheme, category and owner — e.g.
 * "1002 · F40PH-3C · Rolling Stock Solutions · Lease power · RSTX".
 */
function UnitLine({
  unit,
  isPrimary,
  canSwap,
  onMakePrimary,
  source,
}: {
  unit: string;
  isPrimary: boolean;
  canSwap: boolean;
  onMakePrimary: () => void;
  source?: PairingProvenance;
}) {
  const info = locoInfo(unit);
  const iconUrl = useUsableIconUrl(unitIconUrl(unit));

  const detail = [info?.model, info?.scheme, info ? unitCategoryLine(info) : undefined]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={styles.unitLine}>
      {iconUrl ? (
        <Image
          source={{ uri: iconUrl }}
          style={styles.unitChip}
          resizeMode="contain"
          onError={() => markIconFailed(iconUrl)}
        />
      ) : (
        <View style={[styles.unitChip, styles.unitChipEmpty]} />
      )}
      <View style={styles.unitLineText}>
        <Text style={styles.unitLineNum}>
          {unit}
          {isPrimary && <Text style={styles.primaryTag}> · lead icon</Text>}
        </Text>
        <Text style={styles.unitLineMeta} numberOfLines={2}>
          {detail || 'Not on the locomotive roster'}
        </Text>
        {source && <Text style={styles.unitLineSource}>{provenanceLine(source)}</Text>}
      </View>
      {canSwap && (
        <TouchableOpacity onPress={onMakePrimary} hitSlop={8} style={styles.makePrimaryBtn}>
          <Text style={styles.makePrimaryText}>Make lead</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

function NextStops({
  tripId,
  predictions,
  asOf,
  loading,
  onRefresh,
}: {
  tripId: string | null;
  predictions: Record<string, PredictionRow[]>;
  asOf: number;
  loading: boolean;
  onRefresh: () => void;
}) {
  const future = upcomingStops(tripId ? predictions[tripId] : undefined);
  return (
    <View>
      <View style={styles.stopsHeader}>
        <Text style={styles.asOf}>Next stops · as of {formatClock(asOf)}</Text>
        <TouchableOpacity onPress={onRefresh} disabled={loading} hitSlop={8}>
          {loading ? (
            <ActivityIndicator color="#F5C518" size="small" />
          ) : (
            <Text style={styles.refresh}>Refresh</Text>
          )}
        </TouchableOpacity>
      </View>
      {future.length === 0 ? (
        <Text style={styles.noStops}>No upcoming stops for this trip.</Text>
      ) : (
        <ScrollView
          style={styles.stopScroll}
          nestedScrollEnabled
          showsVerticalScrollIndicator
          keyboardShouldPersistTaps="handled"
        >
          {future.map((r) => (
            <View key={r.key} testID="stop-row" style={styles.stopRow}>
              <Text style={styles.stopName} numberOfLines={1}>
                {r.stopName}
              </Text>
              <Text style={styles.stopTime}>{formatClock(r.time)}</Text>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'rgba(20,20,24,0.96)',
    borderRadius: 14,
    padding: 14,
  },
  chipRow: { flexDirection: 'row', alignItems: 'center' },
  routeDot: { width: 12, height: 12, borderRadius: 6, marginRight: 8 },
  chip: { color: '#fff', fontWeight: '800', fontSize: 15, flexShrink: 1 },
  routeLine: { color: '#B9BEC7', fontSize: 12, marginTop: 3, marginLeft: 20 },
  heritageTag: {
    marginTop: 8,
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(245,197,24,0.15)',
    borderColor: '#F5C518',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  heritageText: { color: '#F5C518', fontSize: 12, fontWeight: '700' },
  // A regular (non-notable) identified locomotive: same tag, quieter color.
  regularTag: { backgroundColor: 'rgba(93,173,226,0.15)', borderColor: '#5DADE2' },
  regularText: { color: '#5DADE2' },
  unknownTag: {
    marginTop: 8,
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,122,182,0.14)',
    borderColor: UNKNOWN_ACCENT,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  unknownText: { color: UNKNOWN_ACCENT, fontSize: 12, fontWeight: '800' },

  unitLines: { marginTop: 10, gap: 8 },
  unitLine: { flexDirection: 'row', alignItems: 'center' },
  unitChip: { width: 30, height: 22, marginRight: 8 },
  unitChipEmpty: {
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
  unitLineText: { flexShrink: 1, flexGrow: 1 },
  unitLineNum: { color: '#fff', fontSize: 13, fontWeight: '800' },
  primaryTag: { color: '#F5C518', fontSize: 11, fontWeight: '700' },
  unitLineMeta: { color: '#8A909B', fontSize: 11, marginTop: 1 },
  unitLineSource: { color: '#8FB8D6', fontSize: 11, marginTop: 1 },
  makePrimaryBtn: {
    marginLeft: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(245,197,24,0.16)',
  },
  makePrimaryText: { color: '#F5C518', fontSize: 11, fontWeight: '700' },
  nonRevTag: {
    marginTop: 8,
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(245,166,35,0.15)',
    borderColor: '#F5A623',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  nonRevText: { color: '#F5A623', fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
  ghostTag: {
    marginTop: 8,
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(149,165,166,0.18)',
    borderColor: '#95A5A6',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  ghostText: { color: '#C9CDD4', fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
  details: { marginTop: 10, gap: 4 },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between' },
  detailLabel: { color: '#8A909B', fontSize: 13 },
  detailValue: { color: '#fff', fontSize: 13, fontWeight: '600', flexShrink: 1, textAlign: 'right', marginLeft: 8 },
  stops: { marginTop: 12 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  loadingText: { color: '#B9BEC7', fontSize: 13 },
  stopsHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  asOf: { color: '#8A909B', fontSize: 11 },
  refresh: { color: '#F5C518', fontSize: 12, fontWeight: '700' },
  noStops: { color: '#B9BEC7', fontSize: 13 },
  stopScroll: { maxHeight: 240 },
  stopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 5,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  stopName: { color: '#fff', fontSize: 13, flexShrink: 1, marginRight: 8 },
  stopTime: { color: '#F5C518', fontSize: 13, fontWeight: '700' },
  hint: { color: '#5A606B', fontSize: 11, marginTop: 10, textAlign: 'center' },
});
