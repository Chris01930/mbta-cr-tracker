/// <reference types="jest" />
import React from 'react';
import { Alert, Image, Text } from 'react-native';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import { InspectCard } from '../components/InspectCard';
import { TrainMarkerIcon } from '../components/TrainMarkerIcon';
import { UnitsSheet } from '../components/UnitsSheet';
import { markIconFailed, resetIconFailures } from '../lib/iconFallback';
import { unitIconUrl } from '../lib/units';
import { resetLastSeenStore, useLastSeenStore } from '../state/lastSeenStore';
import { useNextMoveStore } from '../state/nextMoveStore';
import { useStore } from '../state/store';
import type { Train } from '../types';

/**
 * Rendered behavior for schema v6: marker icons (chain + 404 fallback +
 * unknown highlight), the inspect card for locomotive-registered consists, and
 * the units manager (tabs, replace-or-add prompt).
 */

function train(cab: string, over: Partial<Train> = {}): Train {
  return {
    cab, train: '3045', dest: 'Lowell', route: 'CR-Lowell', status: 'IN_TRANSIT_TO',
    lat: 42.3655, lon: -71.0611, brg: 0, upd: null, isNonRevenue: false, isGhost: false,
    ...over,
  };
}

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
const images = (r: ReactTestRenderer): string[] =>
  r.root.findAllByType(Image).map((i) => (i.props.source as { uri: string }).uri);
/** Press the touchable whose flattened text is exactly `label`. */
function press(r: ReactTestRenderer, label: string, index = 0): void {
  const hits = r.root.findAll((n) => typeof n.props.onPress === 'function' && flat(n) === label);
  if (!hits[index]) throw new Error(`no pressable "${label}"`);
  act(() => hits[index].props.onPress());
}

beforeEach(() => {
  useConfigStore.setState({ config: DEFAULT_CONFIG });
  resetIconFailures();
  resetLastSeenStore();
  // Next-move predictions: an empty, fresh cache — these tests aren't about it.
  useNextMoveStore.setState({ trips: [], fetchedAt: Date.now(), state: 'ready' });
  useLastSeenStore.setState({ feed: { schemaVersion: 1, updated: null, cabs: {} }, fetchedAt: Date.now(), feedState: 'ready' });
  useStore.setState({
    mode: 'live', trains: [], heritage: {}, assignedAt: {}, primaryByCab: {}, provenance: {}, lastImport: null,
    selectedKey: null, inspectStage: 0, notableOnly: false,
  });
});

afterEach(() => {
  act(() => mounted.splice(0).forEach((r) => r.unmount()));
  jest.restoreAllMocks();
});

describe('map marker icon', () => {
  const marker = (props: Partial<React.ComponentProps<typeof TrainMarkerIcon>>) =>
    render(<TrainMarkerIcon color="#123456" bearing={0} label="1800" {...props} />);

  test('an unpaired cab is the standard marker — never a generic locomotive icon', () => {
    expect(images(marker({ unit: undefined }))).toEqual([]);
  });

  test('a notable unit shows its own livery icon', () => {
    expect(images(marker({ unit: '1030' }))).toEqual([DEFAULT_CONFIG.locoByUnit['1030'].icon]);
  });

  test('a regular unit shows the generic icon for its model', () => {
    expect(images(marker({ unit: '2027' }))).toEqual([DEFAULT_CONFIG.locoIcons.HSP46]);
  });

  test('a model with no generic shows the default icon', () => {
    expect(images(marker({ unit: '010' }))).toEqual([DEFAULT_CONFIG.locoIcons.default]);
  });

  test('a 404 falls back to the standard marker, not a broken image', () => {
    const r = marker({ unit: '2027' });
    expect(images(r)).toHaveLength(1);
    act(() => markIconFailed(unitIconUrl('2027')!)); // <Image onError>
    expect(images(r)).toEqual([]);
    // ...and stays that way for the next marker with the same artwork.
    expect(images(marker({ unit: '2028' }))).toEqual([]);
    // A unit with its own art is unaffected.
    expect(images(marker({ unit: '1030' }))).toHaveLength(1);
  });

  test('two engines: the lead icon plus a "+1", never two icons', () => {
    const r = marker({ unit: '1030', extraUnits: 1 });
    expect(images(r)).toHaveLength(1);
    expect(texts(r)).toContain('+1');
  });

  test('an unknown label is flagged on its badge', () => {
    expect(texts(marker({ label: '9999', isUnknown: true }))).toContain('? 9999');
    expect(texts(marker({ label: '1800' }))).toContain('1800');
  });
});

describe('inspect card', () => {
  const open = (t: Train, heritage: Record<string, string[]> = {}) => {
    useStore.setState({ trains: [t], heritage, selectedKey: `cab:${t.cab}`, inspectStage: 2 });
    return texts(render(<InspectCard />));
  };

  test('loco-registered, no pairing: Loco title, model · scheme, cab unknown', () => {
    const all = open(train('1029'));
    expect(all).toContain('Loco 1029 · Trn 3045 → Lowell');
    const info = DEFAULT_CONFIG.locoByUnit['1029'];
    expect(all).toContain(`${info.model} · ${info.scheme}`);
    expect(all).toContain('Cab unknown — locomotive-registered consist');
  });

  test('loco-registered with a pairing: the reverse lookup names the cab', () => {
    const all = open(train('1029'), { '1029': ['1812'] });
    expect(all).toContain('Cab 1812');
    expect(all).not.toContain('Cab unknown — locomotive-registered consist');
  });

  test('the paired cab carries a second unit: both engines are listed', () => {
    const all = open(train('1029'), { '1029': ['1812'], '1030': ['1812'] }).join(' | ');
    expect(all).toMatch(/1029/);
    expect(all).toMatch(/\| 1030/);
    expect(all).toContain('+1');
  });

  test('cab-registered and unpaired: Cab title, no locomotive claimed', () => {
    const all = open(train('1812'));
    expect(all).toContain('Cab 1812 · Trn 3045 → Lowell');
    expect(all.join(' ')).not.toMatch(/LOCOMOTIVE|Cab unknown/);
  });

  test('cab paired to a regular unit names it without calling it notable', () => {
    const all = open(train('1812'), { '2027': ['1812'] });
    expect(all).toContain('LOCOMOTIVE · HSP46 2027');
  });

  test('an unknown label is titled Unit and highlighted', () => {
    const all = open(train('9999'));
    expect(all).toContain('Unit 9999 · Trn 3045 → Lowell');
    expect(all.join(' ')).toMatch(/UNKNOWN LABEL/);
  });
});

describe('units manager', () => {
  test('three tabs — Units, Notable Units, Cabs — and no Consists', () => {
    const all = texts(render(<UnitsSheet visible onClose={() => {}} />));
    expect(all).toEqual(expect.arrayContaining(['Units', 'Notable Units', 'Cabs']));
    expect(all.join(' ')).not.toMatch(/Consists|Sandwich|Doubleheader/i);
  });

  test('Notable Units lists flagged units with their scheme names', () => {
    const all = texts(render(<UnitsSheet visible onClose={() => {}} />)).join(' | ');
    expect(all).toContain('Boston & Maine Minuteman 1030');
    expect(all).not.toContain('HSP46 2000');
  });

  test('pairing onto an occupied cab asks replace-or-add; Add keeps both', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    // Cab 1800 is live and already carries 1030; pair 1036 to it.
    useStore.setState({ trains: [train('1800')], heritage: { '1030': ['1800'] } });
    const r = render(<UnitsSheet visible onClose={() => {}} />);

    const assign = r.root.findAll((n) => typeof n.props.onPress === 'function' && flat(n) === 'Assign');
    // Rows are in roster order within the first (heritage) group: 1030, 1036, …
    act(() => assign[0].props.onPress());
    expect(texts(r)).toContain('Pair unit 1036');

    const cabRow = r.root.findAll(
      (n) => typeof n.props.onPress === 'function' && flat(n).startsWith('Cab 1800'),
    )[0];
    act(() => cabRow.props.onPress());

    expect(alert).toHaveBeenCalledTimes(1);
    const [, message, buttons] = alert.mock.calls[0];
    expect(message).toBe(
      'Cab 1800 is already paired with unit 1030. Replace it, or add 1036 as a second locomotive?',
    );
    expect(buttons!.map((b) => b.text)).toEqual(['Cancel', 'Replace 1030', 'Add 1036']);
    expect(useStore.getState().heritage).toEqual({ '1030': ['1800'] }); // nothing yet

    act(() => buttons![2].onPress!());
    expect(useStore.getState().heritage).toEqual({ '1030': ['1800'], '1036': ['1800'] });
  });

  test('a third unit asks which existing unit it replaces', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    useStore.setState({ trains: [train('1800')], heritage: { '1030': ['1800'], '1036': ['1800'] } });
    const r = render(<UnitsSheet visible onClose={() => {}} />);

    press(r, 'Assign'); // first unassigned notable unit: 1071
    expect(texts(r)).toContain('Pair unit 1071');
    const cabRow = r.root.findAll(
      (n) => typeof n.props.onPress === 'function' && flat(n).startsWith('Cab 1800'),
    )[0];
    act(() => cabRow.props.onPress());

    const [, message, buttons] = alert.mock.calls[0];
    expect(message).toBe('Cab 1800 carries units 1030 and 1036. Which one should 1071 replace?');
    expect(buttons!.map((b) => b.text)).toEqual(['Cancel', 'Replace 1030', 'Replace 1036']);

    act(() => buttons![2].onPress!());
    expect(useStore.getState().heritage).toEqual({ '1030': ['1800'], '1071': ['1800'] });
  });

  test('Unassign removes one unit at a time', () => {
    useStore.setState({ heritage: { '1030': ['1800'], '1036': ['1800'] } });
    const r = render(<UnitsSheet visible onClose={() => {}} />);
    press(r, 'Unassign');
    expect(useStore.getState().heritage).toEqual({ '1036': ['1800'] });
  });
});
