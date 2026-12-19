import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useCabStatus, useEnsureLastSeen, useUnitStatus } from '../hooks/useLastSeen';
import { NEVER_OBSERVED_TEXT, lastSeenDetail, type CabStatus } from '../lib/lastSeen';
import { nearestStation } from '../lib/stations';
import { labelTitle } from '../lib/units';
import { formatClock } from '../lib/time';
import type { Train } from '../types';

/**
 * Live-aware status rendering shared by the notable-units roster, the unit
 * detail view, the consist (cab) editor, the cab picker and the inspect card.
 *
 * One rule everywhere: a cab in the CURRENT live data renders live, exactly as
 * before; otherwise (not reporting, or browsing the archive) the cab's last
 * report from lastseen.json is shown instead.
 */

/** The live line: "◉ At North Station · 9:47pm". */
export function LiveLocationLine({ train }: { train: Train }) {
  const st = nearestStation(train.lat, train.lon);
  const place = st ? st.name : `${train.lat.toFixed(3)}, ${train.lon.toFixed(3)}`;
  const at = !!st && st.distMi < 0.35;
  return (
    <Text style={styles.locCurrent}>
      ◉ {at ? 'At' : 'Near'} {place} · {formatClock(Date.now())}
    </Text>
  );
}

/** The compact fallback line for a non-live cab. Renders nothing when live. */
export function LastSeenCompact({ status }: { status: CabStatus }) {
  switch (status.kind) {
    case 'live':
      return null;
    case 'lastSeen':
      return (
        <Text testID="last-seen-line" style={[styles.lastSeen, status.stale && styles.lastSeenStale]}>
          {status.line}
        </Text>
      );
    case 'neverObserved':
      return (
        <Text testID="last-seen-line" style={styles.muted}>
          {NEVER_OBSERVED_TEXT}
        </Text>
      );
    case 'pending':
      return <Text style={styles.muted}>Checking last seen…</Text>;
    default:
      return <Text style={styles.muted}>Last seen unavailable</Text>;
  }
}

/**
 * A locomotive's status line under its pairing: live when it is reporting
 * (under its own number, or under its paired cab), otherwise the most recent
 * last-seen line of the two. An unpaired unit with no report of its own
 * renders nothing here — its row already says "Not assigned".
 */
export function UnitStatusLine({ unit, cab }: { unit: string; cab: string | readonly string[] | undefined }) {
  const status = useUnitStatus(unit, cab);
  if (status.kind === 'unpaired') return null;
  if (status.kind === 'live') return <LiveLocationLine train={status.train} />;
  return <LastSeenCompact status={status} />;
}

/** A cab's one-line status: the live line while reporting, else last seen. */
export function CabStatusLine({ cab }: { cab: string }) {
  const status = useCabStatus(cab);
  if (status.kind === 'live') return <LiveLocationLine train={status.train} />;
  return <LastSeenCompact status={status} />;
}

/** Compact last-seen line for any label — rostered or not. Nothing when live. */
export function CabLastSeenLine({ cab }: { cab: string }) {
  const status = useCabStatus(cab);
  return <LastSeenCompact status={status} />;
}

/**
 * The fuller record for unit / cab detail views: when, where, route, train,
 * direction, and a tap to center the map on the stored position. Labeled as
 * the REGISTERED VEHICLE's last report (Cab / Loco / Unit ####) — time and
 * position are sensor truth for that physical vehicle even when a pairing or
 * the trip identity is stale. Renders nothing while it is live (the live view
 * is the truth then).
 */
export function CabLastReport({
  cab,
  onCenter,
}: {
  cab: string;
  /** Called with the stored position; omit to hide the action. */
  onCenter?: (lat: number, lon: number, label: string) => void;
}) {
  useEnsureLastSeen(true, cab);
  const status = useCabStatus(cab);
  const title = labelTitle(cab);
  if (status.kind === 'live') return null;

  if (status.kind !== 'lastSeen') {
    return (
      <View style={styles.report}>
        <Text style={styles.reportTitle}>{title.toUpperCase()} · LAST REPORT</Text>
        <Text style={styles.muted}>
          {status.kind === 'neverObserved'
            ? `${NEVER_OBSERVED_TEXT} — ${title} has not reported since the last-seen feed began.`
            : status.kind === 'pending'
              ? 'Checking last report…'
              : 'Last-seen feed unavailable.'}
        </Text>
      </View>
    );
  }

  const { entry } = status;
  const d = lastSeenDetail(entry);
  const trip = [
    d.route,
    d.train ? `Trn ${d.train}` : null,
    d.direction,
    d.dest ? `to ${d.dest}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={[styles.report, d.stale && styles.reportStale]}>
      <Text style={styles.reportTitle}>{title.toUpperCase()} · LAST REPORT</Text>
      <Text style={[styles.reportWhen, d.stale && styles.reportWhenStale]}>
        {d.when} <Text style={styles.reportAge}>· {d.age}</Text>
      </Text>
      {d.place && <Text style={[styles.reportPlace, d.stale && styles.reportTextStale]}>{d.place}</Text>}
      {!!trip && <Text style={[styles.reportTrip, d.stale && styles.reportTextStale]}>{trip}</Text>}
      <Text style={styles.reportCaveat}>
        Time and position are this vehicle's own report. Train, destination and direction can be stale.
      </Text>
      {onCenter && d.canCenter && (
        <TouchableOpacity
          style={styles.centerBtn}
          hitSlop={6}
          onPress={() => onCenter(entry.lat as number, entry.lon as number, `${title} · last seen`)}
        >
          <Text style={styles.centerText}>Center map on last position</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  locCurrent: { color: '#2ECC71', fontSize: 12, fontWeight: '600', marginTop: 2 },
  lastSeen: { color: '#B9BEC7', fontSize: 12, marginTop: 2 },
  // Older than 24h: still shown, visibly softened — a dark consist.
  lastSeenStale: { color: '#6B717C', fontStyle: 'italic' },
  muted: { color: '#6B717C', fontSize: 12, fontStyle: 'italic', marginTop: 2 },

  report: {
    marginTop: 10,
    padding: 10,
    borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  reportStale: { backgroundColor: 'rgba(255,255,255,0.03)', borderStyle: 'dashed' },
  reportTitle: { color: '#8A909B', fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  reportWhen: { color: '#fff', fontSize: 14, fontWeight: '700', marginTop: 4 },
  reportWhenStale: { color: '#B9BEC7' },
  reportAge: { color: '#F5C518', fontWeight: '700' },
  reportPlace: { color: '#E3E6EB', fontSize: 13, marginTop: 2 },
  reportTrip: { color: '#B9BEC7', fontSize: 12, marginTop: 2 },
  reportTextStale: { color: '#8A909B', fontStyle: 'italic' },
  reportCaveat: { color: '#6B717C', fontSize: 11, lineHeight: 15, marginTop: 6 },
  centerBtn: {
    marginTop: 8,
    alignSelf: 'flex-start',
    backgroundColor: '#80276C',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  centerText: { color: '#fff', fontSize: 12, fontWeight: '700' },
});
