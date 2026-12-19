/// <reference types="jest" />
import { DEFAULT_CONFIG } from '../config/defaults';
import {
  heritageMessage,
  heritageSightings,
  newHeritageArrivals,
  shouldAnnounce,
  sightingKey,
} from '../lib/heritageWatch';
import type { HeritagePairs } from '../lib/pairing';
import type { Train } from '../types';

function train(over: Partial<Train> = {}): Train {
  return {
    cab: '1800',
    train: null,
    dest: null,
    route: 'CR-Lowell',
    status: null,
    lat: 42.6,
    lon: -71.3,
    brg: null,
    upd: 't',
    isNonRevenue: false,
    isGhost: false,
    ...over,
  };
}

const CFG = DEFAULT_CONFIG;
// unit -> cab. 1030 and 1071 are notable; 2005 is a regular HSP46.
const HERITAGE: HeritagePairs = { '1030': ['1800'], '1071': ['1801'], '2005': ['1802'] };
const sightings = (trains: Train[], heritage: HeritagePairs = HERITAGE) => heritageSightings(trains, heritage, CFG);

describe('heritageSightings', () => {
  test('a cab yields the units paired to it; an unpaired cab yields nothing', () => {
    const s = sightings([
      train({ cab: '1800', dest: 'North Station' }),
      train({ cab: '1801', route: 'CR-Newburyport', dest: 'Newburyport' }),
      train({ cab: '1850' }), // not paired
      train({ cab: null, isGhost: true, vid: 'y1' }), // ghost, no label
    ]);
    expect(s).toHaveLength(2);
    expect(s.find((x) => x.cab === '1800')).toMatchObject({ unit: '1030', dest: 'North Station', notable: true, paired: true });
    expect(s.find((x) => x.cab === '1801')).toMatchObject({ unit: '1071', dest: 'Newburyport' });
  });

  test('a locomotive-registered consist is its own sighting — no pairing needed', () => {
    const s = sightings([train({ cab: '1029' }), train({ cab: '2027' })], {});
    expect(s).toEqual([
      expect.objectContaining({ cab: '1029', unit: '1029', notable: true, paired: false }),
      expect.objectContaining({ cab: '2027', unit: '2027', notable: false, paired: false }),
    ]);
  });

  test('an unknown label is never assumed to be a locomotive', () => {
    expect(sightings([train({ cab: '9999' })], {})).toEqual([]);
  });

  test('a repeated label is deduped, keeping the freshest fix', () => {
    const s = sightings([train({ dest: 'stale' }), train({ dest: 'North Station' })]);
    expect(s).toHaveLength(1);
    expect(s[0].dest).toBe('North Station');
  });

  test('a cab carrying two units yields one sighting per unit', () => {
    const s = sightings([train()], { ...HERITAGE, '1129': ['1800'] });
    expect(s.map((x) => x.unit).sort()).toEqual(['1030', '1129']);
  });
});

describe('what is worth a notification', () => {
  const [notablePaired] = sightings([train({ cab: '1800' })]);
  const [regularPaired] = sightings([train({ cab: '1802' })]);
  const [notableSelf] = sightings([train({ cab: '1029' })], {});
  const [regularSelf] = sightings([train({ cab: '2027' })], {});

  test('notable units always announce — paired or running under their own number', () => {
    for (const notableOnly of [false, true]) {
      expect(shouldAnnounce(notablePaired, notableOnly)).toBe(true);
      expect(shouldAnnounce(notableSelf, notableOnly)).toBe(true);
    }
  });

  test('a regular unit the user paired announces, unless Notable only is on', () => {
    expect(shouldAnnounce(regularPaired, false)).toBe(true);
    expect(shouldAnnounce(regularPaired, true)).toBe(false);
  });

  test('a regular locomotive merely self-registering never announces', () => {
    expect(shouldAnnounce(regularSelf, false)).toBe(false);
    expect(shouldAnnounce(regularSelf, true)).toBe(false);
  });
});

describe('newHeritageArrivals (session dedupe)', () => {
  test('only sightings not already seen are new', () => {
    const s = sightings([train({ cab: '1800' }), train({ cab: '1801' })]);
    const seen = new Set(s.filter((x) => x.cab === '1800').map(sightingKey));
    expect(newHeritageArrivals(s, seen).map((a) => a.cab)).toEqual(['1801']);
  });

  test('all seen -> nothing new', () => {
    const s = sightings([train()]);
    expect(newHeritageArrivals(s, new Set(s.map(sightingKey)))).toHaveLength(0);
  });

  test('a second unit on an already-announced cab is still new', () => {
    const s = sightings([train()], { ...HERITAGE, '1129': ['1800'] });
    expect(newHeritageArrivals(s, new Set(['1800:1030'])).map((a) => a.unit)).toEqual(['1129']);
  });
});

describe('heritageMessage', () => {
  test('title is the loco name; body is route + destination', () => {
    expect(heritageMessage('Boston & Maine 1030', 'Lowell Line', 'North Station')).toEqual({
      title: '🚂 Boston & Maine 1030',
      body: 'Lowell Line · to North Station',
    });
  });

  test('missing destination degrades to route only', () => {
    expect(heritageMessage('New Haven 1071', 'Newburyport Line', null).body).toBe('Newburyport Line');
  });
});
