import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { unitIconUrl } from '../lib/units';
import { markIconFailed, useUsableIconUrl } from '../lib/iconFallback';
import { UNKNOWN_ACCENT, heritageIconOpacity, puckAppearance } from '../lib/markerStyle';

/**
 * Visual for a single train marker.
 *
 * - Standard train: a route-colored chevron pointing along the vehicle's
 *   bearing.
 * - Consist with an IDENTIFIED locomotive (a unit paired to its cab, or a
 *   consist registered under the locomotive's own number): that unit's icon —
 *   its own livery art, else the generic for its model, else the default — a
 *   hosted PNG loaded by URL (React Native caches it by URI), upright.
 * - Identified, but the icon URL fails to load (generic art is still being
 *   drawn): the standard chevron. Never a broken image.
 * - Unpaired cab: the standard chevron. A cab label alone identifies no
 *   engine, so it never gets a generic locomotive icon.
 *
 * The badge below ALWAYS shows the registered label. A label in neither roster
 * gets an accent badge with a "?" — unknown labels are worth noticing.
 */

interface Props {
  color: string;
  bearing: number | null;
  label: string; // badge text: registered label / ghost id, or per the map-label setting
  unit?: string | null; // the LEAD identified locomotive, when there is one
  /** Identified locomotives beyond the lead; >0 draws a "+N" chip. */
  extraUnits?: number;
  selected?: boolean;
  isNonRevenue?: boolean; // deadhead / equipment move — render distinctly
  isGhost?: boolean; // no cab/trip — dashed ring
  isUnknown?: boolean; // label in neither roster — accent badge
}

export function TrainMarkerIcon({
  color,
  bearing,
  label,
  unit,
  extraUnits = 0,
  selected,
  isNonRevenue = false,
  isGhost = false,
  isUnknown = false,
}: Props) {
  const iconUrl = useUsableIconUrl(unitIconUrl(unit));
  const puck = puckAppearance(color, isNonRevenue, isGhost);

  return (
    <View style={styles.wrap} pointerEvents="none">
      {/* Two assigned units never draw two icons — the primary's icon carries
          the marker and a "+1" chip signals the rest. */}
      {extraUnits > 0 && (
        <View style={styles.extraChip}>
          <Text style={styles.extraChipText}>+{extraUnits}</Text>
        </View>
      )}
      {iconUrl ? (
        <View style={[styles.locoWrap, selected && styles.locoSelected]}>
          <Image
            source={{ uri: iconUrl }}
            style={[styles.loco, { opacity: heritageIconOpacity(isNonRevenue) }]}
            resizeMode="contain"
            onError={() => markIconFailed(iconUrl)}
          />
        </View>
      ) : (
        <View
          style={[
            styles.puck,
            {
              backgroundColor: puck.backgroundColor,
              borderColor: puck.borderColor,
              borderStyle: puck.dashed ? 'dashed' : 'solid',
            },
            selected && styles.puckSelected,
          ]}
        >
          <View style={[styles.arrow, { transform: [{ rotate: `${bearing ?? 0}deg` }] }]}>
            <View style={[styles.arrowHead, { borderBottomColor: puck.chevronColor }]} />
          </View>
        </View>
      )}
      <View style={[styles.badge, isUnknown && styles.badgeUnknown]}>
        <Text style={[styles.badgeText, isUnknown && styles.badgeTextUnknown]} numberOfLines={1}>
          {isUnknown && label !== '?' ? `? ${label}` : label}
        </Text>
      </View>
    </View>
  );
}

const LOCO_W = 40;
const LOCO_H = 54; // ~0.74 aspect of the source art

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', width: 72 },

  // Standard chevron puck
  puck: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  puckSelected: { borderColor: '#00E5FF', borderWidth: 3 },
  arrow: { position: 'absolute', width: 26, height: 26, alignItems: 'center' },
  arrowHead: {
    width: 0,
    height: 0,
    borderLeftWidth: 5,
    borderRightWidth: 5,
    borderBottomWidth: 8,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: '#ffffff',
    marginTop: -2,
  },

  // Heritage loco icon
  locoWrap: {
    width: LOCO_W,
    height: LOCO_H,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 6,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 2.5,
    shadowOffset: { width: 0, height: 1 },
    elevation: 4,
  },
  locoSelected: {
    borderWidth: 2,
    borderColor: '#00E5FF',
    backgroundColor: 'rgba(0,229,255,0.15)',
  },
  loco: { width: LOCO_W, height: LOCO_H },

  // "+N" chip for a consist carrying more than one assigned unit. Absolutely
  // positioned so adding it never shifts the icon off the vehicle's position.
  extraChip: {
    position: 'absolute',
    top: -2,
    right: 6,
    zIndex: 2,
    minWidth: 16,
    paddingHorizontal: 3,
    paddingVertical: 1,
    borderRadius: 8,
    backgroundColor: '#F5C518',
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
  },
  extraChipText: { color: '#0E0F12', fontSize: 9, fontWeight: '900' },

  // Cab-number badge (always shown)
  badge: {
    marginTop: 2,
    paddingHorizontal: 4,
    paddingVertical: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderRadius: 4,
  },
  badgeText: { color: '#fff', fontSize: 10, fontWeight: '700' },
  badgeUnknown: { backgroundColor: UNKNOWN_ACCENT, borderWidth: 1, borderColor: 'rgba(0,0,0,0.6)' },
  badgeTextUnknown: { color: '#0E0F12', fontWeight: '900' },
});
