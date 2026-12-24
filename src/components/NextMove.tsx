import React, { useEffect, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useUnitStatus } from '../hooks/useLastSeen';
import { NO_NEXT_MOVE_TEXT, nextMoveLine, nextMovesFor } from '../lib/nextMove';
import { useNextMoveStore } from '../state/nextMoveStore';

/**
 * "After this: Trn 6434 → Rockport · dep 10:15pm" for the consist registered
 * under `label` — where it goes after its current trip.
 *
 * Mounting this is what asks for the data: the shared store fetches at most
 * once a minute however many of these are on screen, and nothing refreshes
 * while none are. `max` is 1 on most screens and 2 on the fullest one.
 *
 * `showAbsence` is for places with room for a next-move row: no assignment
 * reads "No upcoming assignment yet" — it may simply not be assigned yet, so
 * never "done for the day". Compact rows leave it off and render nothing.
 */
export function NextMoveLine({
  label,
  max = 1,
  showAbsence = false,
}: {
  label: string;
  max?: number;
  showAbsence?: boolean;
}) {
  const trips = useNextMoveStore((s) => s.trips);
  const state = useNextMoveStore((s) => s.state);
  const ensureFresh = useNextMoveStore((s) => s.ensureFresh);
  useEffect(() => {
    void ensureFresh();
  }, [label, ensureFresh]);

  const moves = useMemo(() => nextMovesFor(label, trips).slice(0, max), [label, trips, max]);

  if (moves.length > 0) {
    return (
      <View testID="next-move">
        {moves.map((m, i) => (
          <Text key={m.tripId} style={styles.line}>
            {nextMoveLine(m, i)}
          </Text>
        ))}
      </View>
    );
  }
  if (!showAbsence) return null;
  // Loaded and nothing assigned: say "yet". Not loaded: don't claim either way.
  return (
    <Text testID="next-move" style={styles.muted}>
      {state === 'ready'
        ? NO_NEXT_MOVE_TEXT
        : state === 'pending'
          ? 'Checking upcoming assignment…'
          : 'Upcoming assignment unavailable'}
    </Text>
  );
}

/**
 * The same line for a locomotive, shown only while it is live — reporting
 * under its own number or under a cab it is paired to. The next move belongs
 * to whichever label the feed is actually reporting.
 */
export function UnitNextMoveLine({
  unit,
  cabs,
  showAbsence = false,
}: {
  unit: string;
  cabs: readonly string[];
  showAbsence?: boolean;
}) {
  const status = useUnitStatus(unit, cabs.length ? cabs : undefined);
  if (status.kind !== 'live' || !status.train.cab) return null;
  return <NextMoveLine label={status.train.cab} showAbsence={showAbsence} />;
}

const styles = StyleSheet.create({
  line: { color: '#9AD0A8', fontSize: 12, fontWeight: '600', marginTop: 2 },
  muted: { color: '#6B717C', fontSize: 12, fontStyle: 'italic', marginTop: 2 },
});
