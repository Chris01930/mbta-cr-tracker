import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { PairingProvenance } from '../lib/pairing';
import { provenanceBadge, provenanceLine } from '../lib/pairingSnapshot';

/**
 * Where a pairing came from, as a small chip: a person glyph for one set by
 * hand on this device, "LS · verified" / "LS · unverified" for one imported
 * from the Lightning Stripes community snapshot. Renders nothing without
 * provenance — an unpaired row shows no chip.
 */
export function PairingBadge({
  provenance,
  testID,
}: {
  provenance: PairingProvenance | undefined;
  testID?: string;
}) {
  if (!provenance) return null;
  const ls = provenance.source === 'lightningStripes';
  const dim = ls && provenance.status !== 'verified';
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={provenanceLine(provenance)}
      style={[styles.chip, ls ? styles.ls : styles.user, dim && styles.unverified]}
    >
      <Text style={[styles.text, dim && styles.unverifiedText]}>
        {ls ? provenanceBadge(provenance) : `👤 ${provenanceBadge(provenance)}`}
      </Text>
    </View>
  );
}

/** One chip per distinct source among a cab's attached units. */
export function PairingBadges({ items }: { items: (PairingProvenance | undefined)[] }) {
  const seen = new Set<string>();
  const unique = items.filter((p): p is PairingProvenance => {
    if (!p) return false;
    const key = provenanceBadge(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return (
    <>
      {unique.map((p) => (
        <PairingBadge key={provenanceBadge(p)} provenance={p} />
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  user: { backgroundColor: 'rgba(255,255,255,0.08)', borderColor: 'rgba(255,255,255,0.22)' },
  ls: { backgroundColor: 'rgba(93,173,226,0.2)', borderColor: 'rgba(93,173,226,0.55)' },
  unverified: { backgroundColor: 'transparent', borderStyle: 'dashed' },
  text: { color: '#E3E6EB', fontSize: 10, fontWeight: '800', letterSpacing: 0.3 },
  unverifiedText: { color: '#8FB8D6' },
});
