import React, { useEffect, useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { nextMoveLine, nextMovesFor, type NextMove } from '../lib/nextMove';
import {
  TURN_HEADER,
  annotateCandidates,
  terminalForDest,
  tiesUpText,
  turnCandidateLine,
  turnSubline,
  type Terminal,
  type TurnRow,
} from '../lib/turnCandidates';
import { useNextMoveStore } from '../state/nextMoveStore';
import { useTurnCandidatesStore } from '../state/turnCandidatesStore';
import type { Train } from '../types';

/**
 * What the train detail should show in place of an absent "After this:".
 * - `promoted`: a candidate the feed has in fact assigned to this consist —
 *   shown as a confirmed "After this:" line, with no candidate section.
 * - `list`: the heuristic "Possible next runs" section.
 */
export type TurnDisplay =
  | { kind: 'promoted'; moves: NextMove[] }
  | { kind: 'list'; terminal: Terminal; rows: TurnRow[] };

/**
 * Decide whether the schedule-based fallback applies to `train`, and fetch it
 * if so. Returns null whenever the ordinary next-move line should stand:
 * disabled, no label or trip, not bound for North/South Station, a next move
 * IS assigned, predictions not loaded yet, or the schedule lookup has not
 * (or could not) come back.
 */
export function useTurnCandidates(
  train: Train | null | undefined,
  label: string | null,
  enabled: boolean,
): TurnDisplay | null {
  const trips = useNextMoveStore((s) => s.trips);
  const nextMoveState = useNextMoveStore((s) => s.state);
  const arrivals = useNextMoveStore((s) => s.arrivals);
  const ensureFresh = useNextMoveStore((s) => s.ensureFresh);
  const ensure = useTurnCandidatesStore((s) => s.ensure);

  const tripId = train?.tripId ?? null;
  const terminal = useMemo(() => terminalForDest(train?.dest), [train?.dest]);
  const hasNextMove = useMemo(() => nextMovesFor(label, trips).length > 0, [label, trips]);
  const eligible =
    enabled && !!label && !!tripId && !!terminal && nextMoveState === 'ready' && !hasNextMove;
  const predictedArrivalMs = tripId ? (arrivals[tripId] ?? null) : null;

  // Opening the detail is what asks for the data — never a background poll.
  useEffect(() => {
    if (enabled && label) void ensureFresh();
  }, [enabled, label, ensureFresh]);
  useEffect(() => {
    if (eligible && tripId && terminal) void ensure(tripId, terminal, predictedArrivalMs);
    // The fallback arrival only matters for the first resolve.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligible, tripId, terminal, ensure]);

  const entry = useTurnCandidatesStore((s) => (tripId ? s.byTrip[tripId] : undefined));

  return useMemo(() => {
    if (!eligible || !label || !terminal || entry?.state !== 'ready') return null;
    const view = annotateCandidates(entry.candidates, { label, trips, predictedArrivalMs });
    if (view.promoted.length) return { kind: 'promoted', moves: view.promoted };
    return { kind: 'list', terminal, rows: view.rows };
  }, [eligible, label, terminal, entry, trips, predictedArrivalMs]);
}

/** A promoted candidate: rendered exactly like a confirmed next move. */
export function PromotedNextMove({ moves, max = 1 }: { moves: NextMove[]; max?: number }) {
  return (
    <View testID="next-move">
      {moves.slice(0, max).map((m, i) => (
        <Text key={m.tripId} style={styles.confirmed}>
          {nextMoveLine(m, i)}
        </Text>
      ))}
    </View>
  );
}

/**
 * The "Possible next runs" section: a heuristic list, styled apart from the
 * green confirmed line. It scrolls, so it must sit outside any tappable
 * wrapper.
 */
export function PossibleNextRuns({ terminal, rows }: { terminal: Terminal; rows: TurnRow[] }) {
  return (
    <View testID="turn-candidates" style={styles.section}>
      <Text style={styles.header}>{TURN_HEADER}</Text>
      <Text style={styles.subline}>{turnSubline(terminal)}</Text>
      {rows.length === 0 ? (
        <Text testID="turn-empty" style={styles.empty}>
          {tiesUpText(terminal)}
        </Text>
      ) : (
        <ScrollView style={styles.scroll} nestedScrollEnabled showsVerticalScrollIndicator>
          {rows.map((r) => (
            <Text
              key={r.tripId}
              testID={r.dimmed ? 'turn-row-dimmed' : 'turn-row'}
              style={[styles.row, r.dimmed && styles.dimmed]}
            >
              {turnCandidateLine(r)}
            </Text>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  confirmed: { color: '#9AD0A8', fontSize: 12, fontWeight: '600', marginTop: 2 },
  section: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.14)',
  },
  header: { color: '#C9B458', fontSize: 12, fontWeight: '800', letterSpacing: 0.4, textTransform: 'uppercase' },
  subline: { color: '#8A909B', fontSize: 11, fontStyle: 'italic', marginTop: 1, marginBottom: 4 },
  scroll: { maxHeight: 132 },
  row: { color: '#D5D9E0', fontSize: 12, paddingVertical: 3 },
  dimmed: { color: '#6B717C' },
  empty: { color: '#B9BEC7', fontSize: 12, paddingVertical: 3 },
});
