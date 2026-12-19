/// <reference types="jest" />
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  MAX_UNITS_PER_CAB,
  displayUnits,
  enginesForLabel,
  migrateDesignations,
  pairUnit,
  unitsOnCab,
  unpairUnit,
  type HeritagePairs,
} from '../lib/pairing';
import { useStore } from '../state/store';

/**
 * Pairing after schema v6: unit -> cab, up to two units per cab (which replaces
 * the sandwich/doubleheader designation), reverse lookup for locomotive-
 * registered consists, and migration of the old designations.
 */

describe('multi-loco pairing', () => {
  test('an empty cab just takes the unit', () => {
    const { outcome, heritage } = pairUnit({}, '1030', '1800');
    expect(outcome).toEqual({ status: 'ok' });
    expect(heritage).toEqual({ '1030': ['1800'] });
  });

  test('pairing onto an occupied cab prompts replace/add and changes nothing', () => {
    const before: HeritagePairs = { '1030': ['1800'] };
    const { outcome, heritage } = pairUnit(before, '1129', '1800');
    expect(outcome).toEqual({ status: 'occupied', cab: '1800', unit: '1129', occupant: '1030' });
    expect(heritage).toBe(before);
  });

  test('Replace removes the old entry', () => {
    const { outcome, heritage } = pairUnit({ '1030': ['1800'] }, '1129', '1800', { kind: 'replace', unit: '1030' });
    expect(outcome.status).toBe('ok');
    expect(heritage).toEqual({ '1129': ['1800'] });
  });

  test('Add keeps both — two entries pointing at the same cab', () => {
    const { outcome, heritage } = pairUnit({ '1030': ['1800'] }, '1129', '1800', { kind: 'add' });
    expect(outcome.status).toBe('ok');
    expect(heritage).toEqual({ '1030': ['1800'], '1129': ['1800'] });
    expect(unitsOnCab(heritage, '1800').sort()).toEqual(['1030', '1129']);
  });

  test('add caps at two: a third prompts for which unit it replaces', () => {
    const two: HeritagePairs = { '1030': ['1800'], '1129': ['1800'] };
    expect(MAX_UNITS_PER_CAB).toBe(2);

    const plain = pairUnit(two, '1071', '1800');
    expect(plain.outcome).toEqual({ status: 'full', cab: '1800', unit: '1071', occupants: ['1030', '1129'] });
    expect(plain.heritage).toBe(two);

    // "Add" cannot exceed the cap either.
    const add = pairUnit(two, '1071', '1800', { kind: 'add' });
    expect(add.outcome.status).toBe('full');
    expect(add.heritage).toBe(two);

    // Choosing one to replace resolves it.
    const replaced = pairUnit(two, '1071', '1800', { kind: 'replace', unit: '1129' });
    expect(replaced.outcome.status).toBe('ok');
    expect(replaced.heritage).toEqual({ '1030': ['1800'], '1071': ['1800'] });
  });

  test('unpair removes one unit at a time', () => {
    const two: HeritagePairs = { '1030': ['1800'], '1129': ['1800'] };
    const one = unpairUnit(two, '1030');
    expect(one).toEqual({ '1129': ['1800'] });
    expect(unpairUnit(one, '1129')).toEqual({});
    expect(unpairUnit(one, 'nope')).toBe(one);
  });

  test('re-pairing a unit to the cab it is already on is a no-op, never a prompt', () => {
    const two: HeritagePairs = { '1030': ['1800'], '1129': ['1800'] };
    expect(pairUnit(two, '1030', '1800').outcome.status).toBe('ok');
    expect(pairUnit({ '1030': ['1800'] }, '1030', '1800').outcome.status).toBe('ok');
  });

  test('moving a unit frees its previous cab', () => {
    const { heritage } = pairUnit({ '1030': ['1800'], '1129': ['1801'] }, '1030', '1802');
    expect(heritage).toEqual({ '1030': ['1802'], '1129': ['1801'] });
    expect(unitsOnCab(heritage, '1800')).toEqual([]);
  });

  test('replacing a unit that is not on the cab is ignored (still a question)', () => {
    const { outcome } = pairUnit({ '1030': ['1800'] }, '1129', '1800', { kind: 'replace', unit: '9999' });
    expect(outcome.status).toBe('occupied');
  });

  test('any locomotive is pairable — regular units and unknown labels included', () => {
    expect(pairUnit({}, '2027', '1800').heritage).toEqual({ '2027': ['1800'] }); // regular HSP46
    expect(pairUnit({}, '1030', '9999').heritage).toEqual({ '1030': ['9999'] }); // unknown target label
  });

  test('display order: chosen lead first, else assignment order', () => {
    const h: HeritagePairs = { '1129': ['1800'], '1030': ['1800'] };
    const at = { '1129': 10, '1030': 20 };
    expect(displayUnits(h, at, {}, '1800')).toEqual(['1129', '1030']);
    expect(displayUnits(h, at, { '1800': '1030' }, '1800')).toEqual(['1030', '1129']);
    // A lead that is no longer attached is ignored.
    expect(displayUnits(h, at, { '1800': '1071' }, '1800')).toEqual(['1129', '1030']);
  });
});

describe('engines on a train', () => {
  test('cab-registered: forward lookup — pairing is the only source of identity', () => {
    expect(enginesForLabel('1800', false, { '1030': ['1800'] })).toEqual({ engines: ['1030'], pairedCab: null, pairedCabs: [] });
    expect(enginesForLabel('1800', false, { '1030': ['1800'], '1129': ['1800'] }).engines.sort()).toEqual(['1030', '1129']);
  });

  test('an unpaired cab has NO engine (standard marker, never a generic icon)', () => {
    expect(enginesForLabel('1800', false, {})).toEqual({ engines: [], pairedCab: null, pairedCabs: [] });
    expect(enginesForLabel('1800', false, { '1030': ['1801'] }).engines).toEqual([]);
  });

  test('loco-registered without a pairing: the label is the engine, cab unknown', () => {
    expect(enginesForLabel('1029', true, {})).toEqual({ engines: ['1029'], pairedCab: null, pairedCabs: [] });
  });

  test('loco-registered with a pairing: reverse lookup names the cab', () => {
    expect(enginesForLabel('1029', true, { '1029': ['1812'] })).toEqual({ engines: ['1029'], pairedCab: '1812', pairedCabs: ['1812'] });
  });

  test('the paired cab carries a second unit: both engines are listed, registered one first', () => {
    const h: HeritagePairs = { '1030': ['1812'], '1029': ['1812'] };
    expect(enginesForLabel('1029', true, h, { '1030': 1, '1029': 2 })).toEqual({
      engines: ['1029', '1030'],
      pairedCab: '1812',
      pairedCabs: ['1812'],
    });
  });

  test('an unknown label gets no automatic identity, but honors a manual pairing', () => {
    expect(enginesForLabel('9999', false, {}).engines).toEqual([]);
    expect(enginesForLabel('9999', false, { '1030': ['9999'] }).engines).toEqual(['1030']);
  });
});

describe('legacy sandwich/doubleheader designations migrate to dual pairings', () => {
  const NOW = 1_800_000_000_000;

  test('two units already on a designated cab are simply kept as a dual pairing', () => {
    const m = migrateDesignations(
      { '1002': ['1704'], '1030': ['1704'] },
      {
        designations: { '1704': { cab: '1704', kind: 'sandwich', locos: ['1002', '1030'], primaryUnit: '1030' } },
        assignedAt: { '1002': 5, '1030': 9 },
      },
      NOW,
    );
    expect(m.heritage).toEqual({ '1002': ['1704'], '1030': ['1704'] });
    expect(m.assignedAt).toEqual({ '1002': 5, '1030': 9 });
    expect(m.primaryByCab).toEqual({ '1704': '1030' });
  });

  test('locomotives recorded only as freeform numbers become real pairings', () => {
    // The old example: cab 1704 is a sandwich of 1002 + 1139, but only 1002 was
    // assignable then. 1139 was a note; now it is a pairing.
    const m = migrateDesignations(
      { '1002': ['1704'] },
      { designations: { '1704': { cab: '1704', kind: 'sandwich', locos: ['1002', '1139'] } } },
      NOW,
    );
    expect(m.heritage).toEqual({ '1002': ['1704'], '1139': ['1704'] });
    expect(m.assignedAt['1139']).toBeGreaterThan(NOW); // ordered after the explicit one
  });

  test('a designation with no assigned units pairs both recorded locomotives', () => {
    const m = migrateDesignations(
      {},
      { designations: { '1850': { cab: '1850', kind: 'doubleheader', locos: ['2010', '2011'] } } },
      NOW,
    );
    expect(m.heritage).toEqual({ '2010': ['1850'], '2011': ['1850'] });
    expect(displayUnits(m.heritage, m.assignedAt, m.primaryByCab, '1850')).toEqual(['2010', '2011']);
  });

  test('never exceeds two units, and never steals a unit paired elsewhere', () => {
    const m = migrateDesignations(
      { '1030': ['1704'], '1129': ['1704'], '1071': ['1800'] },
      {
        designations: {
          '1704': { cab: '1704', kind: 'sandwich', locos: ['1139'] }, // cab already full
          '1801': { cab: '1801', kind: 'doubleheader', locos: ['1071', '2000'] }, // 1071 is on 1800
        },
      },
      NOW,
    );
    expect(unitsOnCab(m.heritage, '1704').sort()).toEqual(['1030', '1129']);
    expect(m.heritage['1071']).toEqual(['1800']);
    expect(m.heritage['2000']).toEqual(['1801']);
  });

  test('an empty designation, junk values and a stale primary are harmless', () => {
    const m = migrateDesignations(
      { '1030': ['1800'] },
      {
        designations: {
          '1704': { cab: '1704', kind: 'sandwich', locos: [] },
          '1705': { cab: '1705', kind: 'sandwich', locos: [null, '', '1705', 7] as unknown[], primaryUnit: '1999' },
        },
      },
      NOW,
    );
    expect(m.heritage).toEqual({ '1030': ['1800'], '7': ['1705'] });
    expect(m.primaryByCab).toEqual({});
  });

  test('no legacy data: pairings pass through untouched', () => {
    expect(migrateDesignations({ '1030': ['1800'] }, {}, NOW)).toEqual({
      heritage: { '1030': ['1800'] },
      assignedAt: {},
      primaryByCab: {},
    });
  });
});

describe('store: pairing actions and first-launch migration', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    useStore.setState({ heritage: {}, assignedAt: {}, primaryByCab: {}, provenance: {}, lastImport: null });
  });

  test('occupied cab returns the question and leaves state alone; resolutions apply', () => {
    const { pairHeritage } = useStore.getState();
    expect(pairHeritage('1030', '1800')).toEqual({ status: 'ok' });

    expect(pairHeritage('1129', '1800')).toMatchObject({ status: 'occupied', occupant: '1030' });
    expect(useStore.getState().heritage).toEqual({ '1030': ['1800'] });

    expect(pairHeritage('1129', '1800', { kind: 'add' })).toEqual({ status: 'ok' });
    expect(useStore.getState().heritage).toEqual({ '1030': ['1800'], '1129': ['1800'] });

    expect(pairHeritage('1071', '1800')).toMatchObject({ status: 'full', occupants: ['1030', '1129'] });
    expect(pairHeritage('1071', '1800', { kind: 'replace', unit: '1030' })).toEqual({ status: 'ok' });
    expect(useStore.getState().heritage).toEqual({ '1129': ['1800'], '1071': ['1800'] });
  });

  test('unpair removes one unit, and a lost lead falls back to the survivor', () => {
    const s = useStore.getState();
    s.pairHeritage('1030', '1800');
    s.pairHeritage('1129', '1800', { kind: 'add' });
    s.setPrimaryUnit('1800', '1129');
    expect(useStore.getState().primaryByCab).toEqual({ '1800': '1129' });

    s.unpairHeritage('1129');
    expect(useStore.getState().heritage).toEqual({ '1030': ['1800'] });
    expect(useStore.getState().primaryByCab).toEqual({});
  });

  test('pairings persist under the original crHeritage key', async () => {
    useStore.getState().pairHeritage('1030', '1800');
    expect(JSON.parse((await AsyncStorage.getItem('crHeritage'))!)).toEqual({ '1030': ['1800'] });
  });

  test('first launch migrates stored designations once, then retires the old key', async () => {
    await AsyncStorage.setItem('crHeritage', JSON.stringify({ '1002': ['1704'] }));
    await AsyncStorage.setItem(
      'crConsists.v1',
      JSON.stringify({
        designations: {
          '1704': { cab: '1704', kind: 'sandwich', locos: ['1002', '1139'], positions: { '1002': 'OB' }, markedAt: 1 },
        },
        assignedAt: { '1002': 5 },
      }),
    );

    await useStore.getState().hydratePairings();
    expect(useStore.getState().heritage).toEqual({ '1002': ['1704'], '1139': ['1704'] });
    expect(JSON.parse((await AsyncStorage.getItem('crHeritage'))!)).toEqual({ '1002': ['1704'], '1139': ['1704'] });
    expect(await AsyncStorage.getItem('crConsists.v1')).toBeNull();

    // A later launch does not re-run it (e.g. after the user unpairs 1139).
    useStore.getState().unpairHeritage('1139');
    await new Promise((r) => setTimeout(r, 0));
    await useStore.getState().hydratePairings();
    expect(useStore.getState().heritage).toEqual({ '1002': ['1704'] });
  });

  test('an install with no designations hydrates its pairings unchanged', async () => {
    await AsyncStorage.setItem('crHeritage', JSON.stringify({ '1030': ['1800'] }));
    await useStore.getState().hydratePairings();
    expect(useStore.getState()).toMatchObject({ heritage: { '1030': ['1800'] }, assignedAt: {}, primaryByCab: {} });
  });
});
