import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { UnitInfo } from '../config/schema';

/**
 * One cab in a picker or the Cabs tab, rendered from `cab_cars.units`. A
 * retired cab is grayed out (and the roster sorts it last) but stays pickable:
 * a "retired" cab has come back into service before.
 */
export function CabRosterRow({
  car,
  isActive = false,
  consistLabel,
  pairedLabel,
  sourceBadges,
  footer,
  onPress,
}: {
  car: UnitInfo;
  /** In the current live feed. */
  isActive?: boolean;
  /** Extra badge text (unused by default). */
  consistLabel?: string;
  /** "Unit 1030" / "1030 + 1129" — the unit(s) attached to this cab. */
  pairedLabel?: string;
  /** Source chip(s) for those pairings (yours / Lightning Stripes). */
  sourceBadges?: React.ReactNode;
  /** Extra line(s) under the model, e.g. the cab's live / last-seen status. */
  footer?: React.ReactNode;
  onPress: () => void;
}) {
  const meta = [car.model, car.mfg].filter(Boolean).join(' · ');
  return (
    <TouchableOpacity testID={`cab-row-${car.unit}`} style={styles.row} onPress={onPress}>
      <View style={styles.inner}>
        <View style={{ flexShrink: 1 }}>
          <Text testID={`cab-num-${car.unit}`} style={[styles.num, car.retired && styles.retiredText]}>
            Cab {car.unit}
          </Text>
          {!!meta && <Text style={[styles.meta, car.retired && styles.retiredMeta]}>{meta}</Text>}
          {footer}
        </View>
        <View style={styles.badges}>
          {car.retired && (
            <View style={[styles.badge, styles.badgeRetired]}>
              <Text style={[styles.badgeText, styles.badgeRetiredText]}>Retired</Text>
            </View>
          )}
          {isActive && (
            <View style={[styles.badge, styles.badgeActive]}>
              <Text style={styles.badgeText}>Active</Text>
            </View>
          )}
          {!!consistLabel && (
            <View style={[styles.badge, styles.badgeConsist]}>
              <Text style={styles.badgeText}>{consistLabel}</Text>
            </View>
          )}
          {!!pairedLabel && (
            <View style={[styles.badge, styles.badgePaired]}>
              <Text style={styles.badgeText}>{pairedLabel}</Text>
            </View>
          )}
          {!!pairedLabel && sourceBadges}
        </View>
      </View>
    </TouchableOpacity>
  );
}

export const RETIRED_TEXT_COLOR = '#6B717C';

const styles = StyleSheet.create({
  row: {
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  inner: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  num: { color: '#fff', fontSize: 15, fontWeight: '700' },
  meta: { color: '#8A909B', fontSize: 12, marginTop: 2 },
  retiredText: { color: RETIRED_TEXT_COLOR, fontWeight: '600' },
  retiredMeta: { color: '#555A63' },
  badges: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    flexShrink: 1,
    gap: 6,
    marginLeft: 8,
  },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 5 },
  badgeActive: { backgroundColor: 'rgba(46,204,113,0.22)' },
  badgePaired: { backgroundColor: 'rgba(245,197,24,0.2)' },
  badgeConsist: { backgroundColor: 'rgba(93,173,226,0.22)' },
  badgeRetired: { backgroundColor: 'rgba(149,165,166,0.16)' },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  badgeRetiredText: { color: '#95A5A6' },
});
