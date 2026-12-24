/// <reference types="jest" />
import React from 'react';
import { Alert, Text, TextInput } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import { InspectCard } from '../components/InspectCard';
import { DOWNLOAD_CONFIRM_MESSAGE, UnitsSheet } from '../components/UnitsSheet';
import { heritageSightings, shouldAnnounce } from '../lib/heritageWatch';
import { unitStatus } from '../lib/lastSeen';
import { enginesForLabel, normalizePairs, pairUnit, unitsOnCab, unpairUnit } from '../lib/pairing';
import {
  LIGHTNING_STRIPES_SNAPSHOT_URL,
  importSummaryLine,
  parseSnapshot,
  provenanceBadge,
  provenanceLine,
  reduceSightings,
} from '../lib/pairingSnapshot';
import { classify } from '../lib/units';
import { resetLastSeenStore, useLastSeenStore } from '../state/lastSeenStore';
import { useNextMoveStore } from '../state/nextMoveStore';
import { downloadPairingSnapshot, notableLabels, useStore } from '../state/store';
import type { Train } from '../types';
import snapshotFixture from './fixtures/lightningStripes.snapshot.json';

/**
 * Lightning Stripes pairing snapshot: the sightings -> pairings reduction, the
 * widened (unit -> cab list) store and its migration, the atomic import, and
 * per-pairing provenance in the units manager.
 */

const T = 1_797_000_000_000; // ms
const byUnit = (sightings: unknown[]) =>
  Object.fromEntries(reduceSightings(sightings).pairings.map((p) => [p.unit, p]));

describe('reduction: sightings -> pairings', () => {
  test('replaced entries are dropped, even when they are the newest', () => {
    const r = byUnit([
      { locoNum: '1030', cabNum: '1800', time: T + 9, replaced: true },
      { locoNum: '1030', cabNum: '1801', time: T },
    ]);
    expect(r['1030'].cabs).toEqual(['1801']);
  });

  test('location-only entries (no cab data) are dropped', () => {
    const r = reduceSightings([
      { locoNum: '1129', location: 'Somewhere', time: T + 9 },
      { locoNum: '1129', cabNums: [], cabNum: '', time: T + 8 },
      { locoNum: '1129', cabNum: '1802', time: T },
    ]);
    expect(r.pairings).toEqual([{ unit: '1129', cabs: ['1802'], status: 'unverified', sightingAt: T }]);
  });

  test('newest wins per unit', () => {
    const r = byUnit([
      { locoNum: '1030', cabNum: '1800', time: T },
      { locoNum: '1030', cabNum: '1801', time: T + 5 },
    ]);
    expect(r['1030'].cabs).toEqual(['1801']);
  });

  test('newest wins per cab', () => {
    const r = byUnit([
      { locoNum: '1030', cabNum: '1800', time: T },
      { locoNum: '1129', cabNum: '1800', time: T + 5 },
    ]);
    expect(r['1129'].cabs).toEqual(['1800']);
    expect(r['1030']).toBeUndefined(); // its only cab went to the newer sighting
  });

  test('a two-loco entry puts both units on one cab, lead first', () => {
    const r = reduceSightings([
      { locoNum: '1001', locoNum2: '1031', lead: '1031', sandwich: false, orient: {}, cabNum: '1813', time: T },
    ]);
    expect(r.pairings.map((p) => [p.unit, p.cabs])).toEqual([
      ['1001', ['1813']],
      ['1031', ['1813']],
    ]);
    expect(r.primaryByCab).toEqual({ '1813': '1031' });
  });

  test('an older two-loco entry still claims the unit a newer entry did not', () => {
    const r = byUnit([
      { locoNum: '1001', cabNum: '1701', time: T + 5 },
      { locoNum: '1001', locoNum2: '1031', cabNum: '1813', time: T },
    ]);
    expect(r['1001'].cabs).toEqual(['1701']);
    expect(r['1031'].cabs).toEqual(['1813']);
  });

  test('cabNum (string) and cabNums (array) are both parsed, and merged', () => {
    const r = byUnit([
      { locoNum: '1', cabNum: '1800', time: T + 3 },
      { locoNum: '2', cabNums: ['1801', '1705'], time: T + 2 },
      { locoNum: '3', cabNum: '1802', cabNums: ['1802', '1712'], time: T + 1 },
    ]);
    expect(r['1'].cabs).toEqual(['1800']);
    expect(r['2'].cabs).toEqual(['1801', '1705']); // a cab coach at each end
    expect(r['3'].cabs).toEqual(['1802', '1712']); // no duplicate from the two spellings
  });

  test('a two-cab entry keeps only the cab a newer entry has not claimed', () => {
    const r = byUnit([
      { locoNum: '1', cabNum: '1801', time: T + 5 },
      { locoNum: '2', cabNums: ['1801', '1705'], time: T },
    ]);
    expect(r['2'].cabs).toEqual(['1705']);
  });

  test('timestamps are milliseconds, taken as-is', () => {
    const at = Date.UTC(2026, 11, 19, 2, 44); // 12/18 9:44pm Eastern
    const p = reduceSightings([{ locoNum: '1030', cabNum: '1800', time: at }]).pairings[0];
    expect(p.sightingAt).toBe(at);
    expect(new Date(p.sightingAt).getUTCFullYear()).toBe(2026);
  });

  test('lastVerifiedAt newer than time wins recency', () => {
    const r = byUnit([
      { locoNum: '1030', cabNum: '1800', time: T + 100 },
      { locoNum: '1030', cabNum: '1801', time: T, lastVerifiedAt: T + 500 },
    ]);
    expect(r['1030']).toMatchObject({ cabs: ['1801'], sightingAt: T + 500 });
    // ...and a null / missing lastVerifiedAt just falls back to time.
    expect(byUnit([{ locoNum: '9', cabNum: '1', time: T, lastVerifiedAt: null }])['9'].sightingAt).toBe(T);
  });

  test('absent status = unverified', () => {
    const r = byUnit([
      { locoNum: '1', cabNum: '1800', time: T, status: 'verified' },
      { locoNum: '2', cabNum: '1801', time: T, status: 'unverified' },
      { locoNum: '3', cabNum: '1802', time: T },
      { locoNum: '4', cabNum: '1803', time: T, status: 'something-new' },
    ]);
    expect([r['1'].status, r['2'].status, r['3'].status, r['4'].status]).toEqual([
      'verified', 'unverified', 'unverified', 'unverified',
    ]);
  });

  test('every field is optional; junk and unknown extras are tolerated', () => {
    const r = reduceSightings([
      null, 7, 'x', [], {},
      { cabNum: '1800', time: T }, // no locomotive
      { locoNum: 1030, cabNum: 1800, time: T, reporterId: 'r', comments: {}, someNewField: [1] },
    ]);
    expect(r.pairings).toEqual([{ unit: '1030', cabs: ['1800'], status: 'unverified', sightingAt: T }]);
  });

  test('labels import as-is even when they classify as unknown', () => {
    const r = byUnit([{ locoNum: '99999', cabNum: '88888', time: T }]);
    expect(classify('99999', DEFAULT_CONFIG)).toBe('unknown');
    expect(classify('88888', DEFAULT_CONFIG)).toBe('unknown');
    expect(r['99999'].cabs).toEqual(['88888']);
  });

  test('a document without a sightings array, or with no pairings, is rejected', () => {
    expect(() => parseSnapshot(null)).toThrow();
    expect(() => parseSnapshot({ error: 'rate limited' })).toThrow();
    expect(() => parseSnapshot({ sightings: 'nope' })).toThrow();
    expect(() => parseSnapshot({ sightings: [] })).toThrow();
    expect(() => parseSnapshot({ sightings: [{ locoNum: '1129', location: 'x' }] })).toThrow();
  });
});

describe('vendored real snapshot (trimmed)', () => {
  const reduction = parseSnapshot(snapshotFixture);
  const r = Object.fromEntries(reduction.pairings.map((p) => [p.unit, p]));

  test('reduces end to end', () => {
    expect(snapshotFixture.sightings).toHaveLength(40);
    expect(reduction.pairings).toHaveLength(30);
    expect(reduction.pairings.filter((p) => p.status === 'verified')).toHaveLength(25);
  });

  test('the doubleheader 1001 + 1064 lands on both cabs of its set', () => {
    expect(r['1001']).toEqual({ unit: '1001', cabs: ['1701', '1705'], status: 'verified', sightingAt: 1797694624631 });
    expect(r['1064'].cabs).toEqual(['1701', '1705']);
    expect(reduction.primaryByCab).toMatchObject({ '1701': '1001', '1705': '1001' });
  });

  test('a single-loco set with a cab at each end, unverified', () => {
    expect(r['2036']).toEqual({ unit: '2036', cabs: ['1823', '1712'], status: 'unverified', sightingAt: 1797614134091 });
  });

  test('no cab is claimed by more than two units, and no unit twice', () => {
    const perCab: Record<string, number> = {};
    for (const p of reduction.pairings) for (const c of p.cabs) perCab[c] = (perCab[c] ?? 0) + 1;
    expect(Math.max(...Object.values(perCab))).toBeLessThanOrEqual(2);
    expect(new Set(reduction.pairings.map((p) => p.unit)).size).toBe(reduction.pairings.length);
  });
});

describe('multi-cab pairing rules', () => {
  const h = { '1001': ['1701', '1705'], '1064': ['1701', '1705'] };

  test('a cab is paired if it appears in any unit list', () => {
    expect(unitsOnCab(h, '1701').sort()).toEqual(['1001', '1064']);
    expect(unitsOnCab(h, '1705').sort()).toEqual(['1001', '1064']);
    expect(enginesForLabel('1705', false, h).engines.sort()).toEqual(['1001', '1064']);
    expect(enginesForLabel('1001', true, h)).toEqual({
      engines: ['1001', '1064'],
      pairedCab: '1701',
      pairedCabs: ['1701', '1705'],
    });
  });

  test('Notable-only keeps both cabs of a notable unit', () => {
    const labels = notableLabels({ '1030': ['1800', '1723'] }, DEFAULT_CONFIG.locomotives);
    expect(labels.has('1800') && labels.has('1723')).toBe(true);
  });

  test('a unit is live when either of its cabs is reporting', () => {
    const live = { cab: '1705', lat: 42.3, lon: -71.1 } as Train;
    const s = unitStatus('1001', ['1701', '1705'], { mode: 'live', liveTrains: [live], feed: null, feedState: 'pending' });
    expect(s).toMatchObject({ kind: 'live', train: { cab: '1705' } });
  });

  test('manual pairing assigns one cab: it replaces the whole list', () => {
    expect(pairUnit(h, '1001', '1800').heritage['1001']).toEqual(['1800']);
    // Picking one of its own cabs narrows to it — no "already paired" prompt.
    const narrowed = pairUnit(h, '1001', '1705');
    expect(narrowed.outcome).toEqual({ status: 'ok' });
    expect(narrowed.heritage['1001']).toEqual(['1705']);
  });

  test('unpair: everything, or one cab of two', () => {
    expect(unpairUnit(h, '1001')).toEqual({ '1064': ['1701', '1705'] });
    expect(unpairUnit(h, '1001', '1701')['1001']).toEqual(['1705']);
    expect(unpairUnit(h, '1001', '9999')).toBe(h);
  });
});

describe('store migration: single cab -> list', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    useStore.setState({ heritage: {}, assignedAt: {}, primaryByCab: {}, provenance: {}, lastImport: null });
  });

  test('normalizePairs reads both shapes and drops junk', () => {
    expect(normalizePairs({ '1030': '1800', '1001': ['1701', '1705', '1701'], x: null, y: '', z: [], n: 1800 })).toEqual({
      '1030': ['1800'],
      '1001': ['1701', '1705'],
      n: ['1800'],
    });
    expect(normalizePairs(null)).toEqual({});
    expect(normalizePairs(['1800'])).toEqual({});
  });

  test('an old single-cab store hydrates as lists and is rewritten once', async () => {
    await AsyncStorage.setItem('crHeritage', JSON.stringify({ '1030': '1800', '1129': '1800' }));
    await AsyncStorage.setItem('crPairingMeta.v1', JSON.stringify({ assignedAt: { '1030': 5 }, primaryByCab: { '1800': '1129' } }));

    await useStore.getState().hydratePairings();
    const s = useStore.getState();
    expect(s.heritage).toEqual({ '1030': ['1800'], '1129': ['1800'] });
    expect(s.primaryByCab).toEqual({ '1800': '1129' });
    // Existing pairings were set by hand, before provenance existed.
    expect(s.provenance).toEqual({ '1030': { source: 'user', setAt: 5 }, '1129': { source: 'user', setAt: 0 } });
    expect(JSON.parse((await AsyncStorage.getItem('crHeritage'))!)).toEqual({ '1030': ['1800'], '1129': ['1800'] });
  });

  test('round-trips: edit, persist, hydrate', async () => {
    useStore.getState().importPairings(
      reduceSightings([{ locoNum: '1001', locoNum2: '1064', lead: '1064', cabNums: ['1701', '1705'], status: 'verified', time: T }]),
      T + 1,
    );
    useStore.getState().pairHeritage('1030', '1800');
    await new Promise((r) => setTimeout(r, 0));
    const before = useStore.getState();

    useStore.setState({ heritage: {}, assignedAt: {}, primaryByCab: {}, provenance: {}, lastImport: null });
    await useStore.getState().hydratePairings();
    const after = useStore.getState();
    expect(after.heritage).toEqual({ '1001': ['1701', '1705'], '1064': ['1701', '1705'], '1030': ['1800'] });
    expect(after.heritage).toEqual(before.heritage);
    expect(after.provenance).toEqual(before.provenance);
    expect(after.primaryByCab).toEqual({ '1701': '1064', '1705': '1064' });
    expect(after.lastImport).toEqual({ pairings: 2, verified: 2, downloadedAt: T + 1 });
  });
});

describe('import: atomic, with provenance', () => {
  // A pairing the snapshot knows nothing about, so its fate is unambiguous.
  const USER = { '7777': ['8888'] };
  const USER_PROV = { '7777': { source: 'user' as const, setAt: 42 } };
  const respond = (body: unknown, ok = true, status = 200) =>
    jest.fn().mockResolvedValue({ ok, status, json: async () => body });
  const realFetch = globalThis.fetch;

  beforeEach(async () => {
    await AsyncStorage.clear();
    useStore.setState({ heritage: USER, assignedAt: { '7777': 42 }, primaryByCab: {}, provenance: USER_PROV, lastImport: null });
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const expectUntouched = async () => {
    const s = useStore.getState();
    expect(s.heritage).toBe(USER);
    expect(s.provenance).toBe(USER_PROV);
    expect(s.lastImport).toBeNull();
    expect(await AsyncStorage.getItem('crHeritage')).toBeNull(); // nothing written either
  };

  test('a successful download replaces ALL pairings and marks them Lightning Stripes', async () => {
    const fetchMock = respond(snapshotFixture);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const summary = await downloadPairingSnapshot();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(LIGHTNING_STRIPES_SNAPSHOT_URL);

    const s = useStore.getState();
    expect(Object.keys(s.heritage)).toHaveLength(30);
    expect(s.heritage['7777']).toBeUndefined(); // the user's own pairing is gone too
    expect(s.provenance['7777']).toBeUndefined();
    expect(s.heritage['1001']).toEqual(['1701', '1705']);
    expect(Object.values(s.provenance).every((p) => p.source === 'lightningStripes')).toBe(true);
    expect(s.provenance['1001']).toEqual({
      source: 'lightningStripes',
      importedAt: summary.downloadedAt,
      status: 'verified',
      sightingAt: 1797694624631,
    });
    expect(s.provenance['2036']).toMatchObject({ status: 'unverified' });
    expect(summary).toMatchObject({ pairings: 30, verified: 25 });
    expect(s.lastImport).toEqual(summary);
    expect(JSON.parse((await AsyncStorage.getItem('crHeritage'))!)['1001']).toEqual(['1701', '1705']);
  });

  test('parse failure leaves existing pairings untouched', async () => {
    globalThis.fetch = respond({ error: 'unexpected shape' }) as unknown as typeof fetch;
    await expect(downloadPairingSnapshot()).rejects.toThrow();
    await expectUntouched();

    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    }) as unknown as typeof fetch;
    await expect(downloadPairingSnapshot()).rejects.toThrow();
    await expectUntouched();
  });

  test('a snapshot with no pairings does not wipe the store', async () => {
    globalThis.fetch = respond({ sightings: [] }) as unknown as typeof fetch;
    await expect(downloadPairingSnapshot()).rejects.toThrow();
    await expectUntouched();
  });

  test('network and HTTP failures leave existing pairings untouched', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
    await expect(downloadPairingSnapshot()).rejects.toThrow();
    await expectUntouched();

    globalThis.fetch = respond(snapshotFixture, false, 503) as unknown as typeof fetch;
    await expect(downloadPairingSnapshot()).rejects.toThrow();
    await expectUntouched();
  });

  describe('a manual edit flips that pairing to the user', () => {
    const NOW = T + 1000;
    beforeEach(() => {
      jest.spyOn(Date, 'now').mockReturnValue(NOW);
      useStore.getState().importPairings(
        reduceSightings([
          { locoNum: '1001', locoNum2: '1064', cabNums: ['1701', '1705'], status: 'verified', time: T },
          { locoNum: '1006', cabNum: '1809', status: 'verified', time: T },
          { locoNum: '2036', cabNum: '1823', time: T },
        ]),
        T + 1,
      );
    });
    afterEach(() => jest.restoreAllMocks());
    const source = (unit: string) => useStore.getState().provenance[unit]?.source;
    const mine = { source: 'user', setAt: NOW };

    test('reassign', () => {
      useStore.getState().pairHeritage('1006', '1800');
      expect(useStore.getState().provenance['1006']).toEqual(mine);
      expect(source('2036')).toBe('lightningStripes'); // untouched pairings keep their source
    });

    test('assign a new unit; add it as a second unit', () => {
      const { pairHeritage } = useStore.getState();
      expect(pairHeritage('1030', '1809')).toMatchObject({ status: 'occupied', occupant: '1006' });
      expect(source('1030')).toBeUndefined(); // the question changed nothing
      pairHeritage('1030', '1809', { kind: 'add' });
      expect(useStore.getState().provenance['1030']).toEqual(mine);
      expect(source('1006')).toBe('lightningStripes'); // the unit already there was not edited
    });

    test('replace: the newcomer is the user\'s, the replaced unit is gone', () => {
      useStore.getState().pairHeritage('1030', '1809', { kind: 'replace', unit: '1006' });
      expect(source('1030')).toBe('user');
      expect(source('1006')).toBeUndefined();
      expect(useStore.getState().heritage['1006']).toBeUndefined();
    });

    test('unpair removes the pairing and its provenance', () => {
      useStore.getState().unpairHeritage('2036');
      expect(useStore.getState().heritage['2036']).toBeUndefined();
      expect(source('2036')).toBeUndefined();
    });

    test('unpairing one cab of two keeps the other, now as a user pairing', () => {
      useStore.getState().unpairHeritage('1001', '1701');
      expect(useStore.getState().heritage['1001']).toEqual(['1705']);
      expect(useStore.getState().provenance['1001']).toEqual(mine);
      expect(source('1064')).toBe('lightningStripes');
    });

    test('re-picking the cab a unit is already on is not an edit', () => {
      useStore.getState().pairHeritage('1006', '1809');
      expect(source('1006')).toBe('lightningStripes');
    });

    test('choosing the lead icon is not a pairing edit', () => {
      useStore.getState().setPrimaryUnit('1701', '1064');
      expect(source('1064')).toBe('lightningStripes');
    });
  });
});

describe('provenance wording', () => {
  const NOW = Date.UTC(2026, 11, 19, 15, 41); // 12/19 10:41am Eastern
  const sightingAt = Date.UTC(2026, 11, 19, 2, 44); // 12/18 9:44pm Eastern

  test('badges and detail lines for both sources', () => {
    const ls = { source: 'lightningStripes' as const, importedAt: NOW, status: 'verified' as const, sightingAt };
    expect(provenanceBadge(ls)).toBe('LS · verified');
    expect(provenanceBadge({ ...ls, status: 'unverified' })).toBe('LS · unverified');
    expect(provenanceLine(ls, NOW)).toBe('LS pairing · verified · 12/18 9:44pm');
    expect(provenanceBadge({ source: 'user', setAt: sightingAt })).toBe('You');
    expect(provenanceLine({ source: 'user', setAt: sightingAt }, NOW)).toBe('Your pairing · set 12/18 9:44pm');
    expect(provenanceLine({ source: 'user', setAt: 0 }, NOW)).toBe('Your pairing');
  });

  test('a stale sighting is still shown, with its year once it is not this year', () => {
    const old = { source: 'lightningStripes' as const, importedAt: NOW, status: 'unverified' as const, sightingAt: Date.UTC(2025, 5, 1, 16) };
    expect(provenanceLine(old, NOW)).toBe('LS pairing · unverified · 6/1/2025 12:00pm');
  });

  test('import summary', () => {
    expect(importSummaryLine({ pairings: 61, verified: 48, downloadedAt: NOW }, NOW)).toBe(
      'Imported 61 pairings (48 verified) · snapshot downloaded 12/19 10:41am',
    );
    expect(importSummaryLine({ pairings: 1, verified: 0, downloadedAt: NOW }, NOW)).toMatch(/^Imported 1 pairing \(0 verified\)/);
  });
});

describe('notifications', () => {
  test('a regular unit paired by a bulk import does not alert; one paired by hand does', () => {
    const t = { cab: '1812', route: 'CR-Lowell', dest: 'Lowell' } as Train;
    const h = { '2027': ['1812'] };
    const imported = heritageSightings([t], h, DEFAULT_CONFIG, {
      '2027': { source: 'lightningStripes', importedAt: 1, status: 'verified', sightingAt: 1 },
    })[0];
    expect(shouldAnnounce(imported, false)).toBe(false);
    const byHand = heritageSightings([t], h, DEFAULT_CONFIG, { '2027': { source: 'user', setAt: 1 } })[0];
    expect(shouldAnnounce(byHand, false)).toBe(true);
    // A notable unit alerts whoever paired it.
    const notable = heritageSightings([t], { '1030': ['1812'] }, DEFAULT_CONFIG, {
      '1030': { source: 'lightningStripes', importedAt: 1, status: 'unverified', sightingAt: 1 },
    })[0];
    expect(shouldAnnounce(notable, true)).toBe(true);
  });
});

// --- UI ---------------------------------------------------------------------

const mounted: ReactTestRenderer[] = [];
function render(el: React.ReactElement): ReactTestRenderer {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(el);
  });
  mounted.push(r);
  return r;
}
const flat = (n: ReactTestInstance | string): string =>
  typeof n === 'string' ? n : n.children.map(flat).join('');
const texts = (r: ReactTestRenderer): string[] => r.root.findAllByType(Text).map(flat);
const byTestId = (r: ReactTestRenderer, id: string): ReactTestInstance[] =>
  r.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');
function press(r: ReactTestRenderer, label: string, index = 0): void {
  const hits = r.root.findAll((n) => typeof n.props.onPress === 'function' && flat(n) === label);
  if (!hits[index]) throw new Error(`no pressable "${label}"`);
  act(() => hits[index].props.onPress());
}
/** Type into the (single) search box on screen. */
const search = (r: ReactTestRenderer, q: string) =>
  act(() => r.root.findAllByType(TextInput)[0].props.onChangeText(q));
const pressId = (r: ReactTestRenderer, id: string) =>
  act(() => r.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function')[0].props.onPress());
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe('units manager: download flow and badges', () => {
  const realFetch = globalThis.fetch;
  const sightingAt = Date.UTC(2026, 11, 19, 2, 44);
  const LS = { source: 'lightningStripes' as const, importedAt: sightingAt + 1, status: 'verified' as const, sightingAt };

  beforeEach(async () => {
    await AsyncStorage.clear();
    useConfigStore.setState({ config: DEFAULT_CONFIG });
    resetLastSeenStore();
    // Next-move predictions: an empty, fresh cache — these tests aren't about it.
  useNextMoveStore.setState({ trips: [], fetchedAt: Date.now(), state: 'ready' });
    useLastSeenStore.setState({ feed: { schemaVersion: 1, updated: null, cabs: {} }, fetchedAt: Date.now(), feedState: 'ready' });
    useStore.setState({
      mode: 'live', trains: [], selectedKey: null, inspectStage: 0, notableOnly: false,
      heritage: { '1030': ['1800'], '1036': ['1801'], '1071': ['1802'] },
      assignedAt: {}, primaryByCab: {}, lastImport: null,
      provenance: {
        '1030': { source: 'user', setAt: sightingAt },
        '1036': LS,
        '1071': { ...LS, status: 'unverified' },
      },
    });
  });
  afterEach(() => {
    act(() => mounted.splice(0).forEach((r) => r.unmount()));
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  const pressDownload = (r: ReactTestRenderer) =>
    act(() => r.root.findAll((n) => n.props.testID === 'ls-download' && typeof n.props.onPress === 'function')[0].props.onPress());

  test('the action is in the manager, and nothing is fetched until the user asks', () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const r = render(<UnitsSheet visible onClose={() => {}} />);
    expect(texts(r)).toContain('Download pairings from Lightning Stripes');
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('lightning-stripes'))).toHaveLength(0);
  });

  test('the overwrite prompt precedes every download; Cancel changes nothing', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => snapshotFixture });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const snapshotCalls = () => fetchMock.mock.calls.filter((c) => c[0] === LIGHTNING_STRIPES_SNAPSHOT_URL).length;
    const r = render(<UnitsSheet visible onClose={() => {}} />);

    pressDownload(r);
    expect(alert).toHaveBeenCalledTimes(1);
    const [, message, buttons] = alert.mock.calls[0];
    expect(message).toBe(
      'This will replace ALL pairings — including ones you set yourself — with the latest Lightning Stripes community snapshot. Continue?',
    );
    expect(message).toBe(DOWNLOAD_CONFIRM_MESSAGE);
    expect(buttons!.map((b) => [b.text, b.style])).toEqual([['Cancel', 'cancel'], ['Replace', 'destructive']]);
    expect(snapshotCalls()).toBe(0); // confirmed first, fetched second
    expect(useStore.getState().heritage['1030']).toEqual(['1800']);

    // Replace -> one fetch, the store is swapped, and a summary is shown.
    await act(async () => {
      buttons![1].onPress!();
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(snapshotCalls()).toBe(1);
    expect(Object.keys(useStore.getState().heritage)).toHaveLength(30);
    expect(alert.mock.calls[1][1]).toMatch(/^Imported 30 pairings \(25 verified\) · snapshot downloaded \d+\/\d+ \d+:\d\d[ap]m$/);

    // A second download asks again — the confirmation is not remembered.
    pressDownload(r);
    expect(alert).toHaveBeenCalledTimes(3);
    expect(alert.mock.calls[2][1]).toBe(DOWNLOAD_CONFIRM_MESSAGE);
    expect(snapshotCalls()).toBe(1);
  });

  test('a failed download shows a plain error and keeps the pairings', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
    const before = useStore.getState().heritage;
    const r = render(<UnitsSheet visible onClose={() => {}} />);

    pressDownload(r);
    await act(async () => {
      alert.mock.calls[0][2]![1].onPress!();
      await new Promise((res) => setTimeout(res, 0));
    });
    expect(alert.mock.calls[1]).toEqual([
      'Download failed',
      'Could not download the Lightning Stripes snapshot. Your pairings were not changed.',
    ]);
    expect(useStore.getState().heritage).toBe(before);
  });

  test('Notable Units: a badge per paired row, for both sources; none on unpaired rows', () => {
    const r = render(<UnitsSheet visible onClose={() => {}} />);
    expect(flat(byTestId(r, 'pairing-badge-1030')[0])).toBe('👤 You');
    expect(flat(byTestId(r, 'pairing-badge-1036')[0])).toBe('LS · verified');
    expect(flat(byTestId(r, 'pairing-badge-1071')[0])).toBe('LS · unverified');
    expect(byTestId(r, 'pairing-badge-1129')).toHaveLength(0); // unpaired
  });

  test('Units tab rows carry the same badges', () => {
    const r = render(<UnitsSheet visible onClose={() => {}} />);
    press(r, 'Units');
    expect(flat(byTestId(r, 'pairing-badge-1030')[0])).toBe('👤 You');
    expect(flat(byTestId(r, 'pairing-badge-1036')[0])).toBe('LS · verified');
  });

  test('Cabs tab: the attached-unit badge carries the source', () => {
    const r = render(<UnitsSheet visible onClose={() => {}} />);
    press(r, 'Cabs');
    search(r, '180'); // bring cabs 1800-1809 into the rendered window
    const row = (cab: string) => flat(r.root.findAll((n) => n.props.testID === `cab-row-${cab}`)[0]);
    expect(row('1800')).toContain('Unit 1030');
    expect(row('1800')).toContain('👤 You');
    expect(row('1801')).toContain('LS · verified');
    expect(row('1803')).not.toMatch(/LS ·|You/); // nothing attached, nothing new
  });

  test('unit detail and cab detail show the source and the sighting time', () => {
    const r = render(<UnitsSheet visible onClose={() => {}} />);
    pressId(r, 'unit-row-1036');
    expect(texts(r)).toContain('LS pairing · verified · 12/18 9:44pm');
    press(r, 'Back');
    pressId(r, 'unit-row-1030');
    expect(texts(r)).toContain('Your pairing · set 12/18 9:44pm');
    press(r, 'Back');

    press(r, 'Cabs');
    search(r, '1801');
    pressId(r, 'cab-row-1801');
    expect(texts(r)).toContain('LS pairing · verified · 12/18 9:44pm');
  });

  test('a manual edit in the manager flips the badge to the user', () => {
    // 1036 is an LS pairing on cab 1801; move it to live cab 1805 by hand.
    useStore.setState({ trains: [{ cab: '1805', train: '1', dest: null, route: 'CR-Lowell', status: null, lat: 42.3, lon: -71.1, brg: 0, upd: null, isNonRevenue: false, isGhost: false } as unknown as Train] });
    const r = render(<UnitsSheet visible onClose={() => {}} />);
    pressId(r, 'unit-row-1036'); // its detail screen
    expect(texts(r)).toContain('LS pairing · verified · 12/18 9:44pm');
    press(r, 'Reassign');
    expect(texts(r)).toContain('Pair unit 1036');
    act(() => r.root.findAll((n) => typeof n.props.onPress === 'function' && flat(n).startsWith('Cab 1805'))[0].props.onPress());
    expect(useStore.getState().heritage['1036']).toEqual(['1805']);
    expect(texts(r).join(' | ')).toMatch(/Your pairing · set /);
    press(r, 'Back');
    expect(flat(byTestId(r, 'pairing-badge-1036')[0])).toBe('👤 You');
  });

  test('inspect card: reverse pairing line and engine lines show the source', async () => {
    const t = { cab: '1029', train: '3045', dest: 'Lowell', route: 'CR-Lowell', status: 'IN_TRANSIT_TO', lat: 42.36, lon: -71.06, brg: 0, upd: null, isNonRevenue: false, isGhost: false } as unknown as Train;
    useStore.setState({
      trains: [t], selectedKey: 'cab:1029', inspectStage: 2,
      heritage: { '1029': ['1812', '1705'] }, provenance: { '1029': LS },
    });
    const all = texts(render(<InspectCard />));
    await flush();
    expect(all).toContain('Cab 1812 + Cab 1705');
    expect(all.filter((x) => x === 'LS pairing · verified · 12/18 9:44pm').length).toBeGreaterThanOrEqual(1);
  });
});
