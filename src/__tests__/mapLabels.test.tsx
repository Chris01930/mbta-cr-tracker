/// <reference types="jest" />
import React from 'react';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import { SettingsSheet } from '../components/SettingsSheet';
import { mapLabelText, type MapLabelMode } from '../lib/mapLabels';
import { TrainMarkers } from '../map/TrainMarkers';
import { useSettingsStore } from '../state/settingsStore';
import { useStore } from '../state/store';
import type { Train } from '../types';

jest.mock('@maplibre/maplibre-react-native', () => ({
  Marker: ({ children }: { children: unknown }) => children,
}));

/** The Settings choice of what the badge under each map marker shows. */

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

const train = (cab: string | null, extra: Partial<Train> = {}): Train =>
  ({ cab, train: '100', route: 'CR-Lowell', lat: 42.4, lon: -71.1, brg: 0, ...extra }) as Train;

// 1700 is a cab; 1030, 2027 and 2028 are locomotives; 9999 is on neither roster.
const TRAINS = [
  train('1700'), // cab, paired to one unit
  train('1701', { lat: 42.5 }), // cab, paired to two units
  train('1702', { lat: 42.6 }), // cab, unpaired
  train('2028', { lat: 42.7 }), // registered under its locomotive, paired to cab 1703
  train('1001', { lat: 42.8 }), // registered under its locomotive, cab not known
  train('9999', { lat: 42.9 }), // unknown label
  train(null, { lat: 43.0, vid: 'G-55', isGhost: true }), // ghost
];
const HERITAGE = { '1030': ['1700'], '2027': ['1701'], '1029': ['1701'], '2028': ['1703'] };

const badges = (mode: MapLabelMode): string[] => {
  useSettingsStore.setState({ mapLabelMode: mode });
  return texts(render(<TrainMarkers onSelect={() => {}} />)).filter((t) => !t.startsWith('+'));
};

beforeEach(async () => {
  await AsyncStorage.clear();
  useConfigStore.setState({ config: DEFAULT_CONFIG });
  useSettingsStore.setState({ disabledRoutes: [], mapLabelMode: 'reported', hydrated: false });
  useStore.setState({
    mode: 'live', trains: TRAINS, heritage: HERITAGE, assignedAt: { '2027': 1, '1029': 2 }, primaryByCab: {},
    provenance: {}, lastImport: null, selectedKey: null, inspectStage: 0, notableOnly: false,
  });
});
afterEach(() => {
  act(() => mounted.splice(0).forEach((r) => r.unmount()));
});

describe('mapLabelText', () => {
  const none = { engines: [], pairedCabs: [] };
  test('reported: the registered label, untouched', () => {
    expect(mapLabelText('reported', '1700', 'cab', { engines: ['1030'], pairedCabs: [] }, '1700')).toBe('1700');
    expect(mapLabelText('reported', 'G-55', null, none, null)).toBe('G-55');
  });
  test('loco: every known locomotive, lead first; "?" when none is known', () => {
    expect(mapLabelText('loco', '1700', 'cab', { engines: ['1030'], pairedCabs: [] }, '1700')).toBe('1030');
    expect(mapLabelText('loco', '1701', 'cab', { engines: ['2027', '1029'], pairedCabs: [] }, '1701')).toBe('2027+1029');
    expect(mapLabelText('loco', '2028', 'loco', { engines: ['2028'], pairedCabs: [] }, '2028')).toBe('2028');
    expect(mapLabelText('loco', '1702', 'cab', none, '1702')).toBe('?');
    expect(mapLabelText('loco', 'G-55', null, none, null)).toBe('?');
  });
  test('cab: the cab itself, or the cab paired to a loco-registered train; "?" otherwise', () => {
    expect(mapLabelText('cab', '1700', 'cab', none, '1700')).toBe('1700');
    expect(mapLabelText('cab', '2028', 'loco', { engines: ['2028'], pairedCabs: ['1703'] }, '2028')).toBe('1703');
    expect(mapLabelText('cab', '2028', 'loco', { engines: ['2028'], pairedCabs: ['1703', '1704'] }, '2028')).toBe('1703/1704');
    expect(mapLabelText('cab', '2028', 'loco', { engines: ['2028'], pairedCabs: [] }, '2028')).toBe('?');
    expect(mapLabelText('cab', '9999', 'unknown', none, '9999')).toBe('?');
  });
});

describe('map markers follow the setting', () => {
  test('default: what the feed reports, exactly as before', () => {
    expect(badges('reported')).toEqual(['1001', '1700', '1701', '1702', '2028', '? 9999', 'G-55']);
  });
  test('locomotive: loco numbers, each one on a multi-unit train, "?" when unknown', () => {
    expect(badges('loco')).toEqual(['1001', '1030', '2027+1029', '?', '2028', '?', '?']);
  });
  test('cab car: differs from the default only where the feed reports a loco (or an unknown label)', () => {
    expect(badges('cab')).toEqual(['?', '1700', '1701', '1702', '1703', '?', '?']);
  });
  test('changing the setting repaints mounted markers', () => {
    const r = render(<TrainMarkers onSelect={() => {}} />);
    expect(texts(r)).toContain('1700');
    act(() => useSettingsStore.getState().setMapLabelMode('loco'));
    expect(texts(r)).toContain('1030');
    expect(texts(r)).not.toContain('1700');
  });
});

describe('the setting', () => {
  const pressId = (r: ReactTestRenderer, id: string) =>
    act(() => r.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function')[0].props.onPress());
  const selected = (r: ReactTestRenderer, id: string) =>
    r.root.findAll((n) => n.props.testID === id && n.props.accessibilityState)[0].props.accessibilityState.selected;

  test('Settings -> Map -> Train labels lists the three options, default selected', () => {
    const r = render(<SettingsSheet visible onClose={() => {}} />);
    expect(texts(r)).toEqual(expect.arrayContaining(['Map', 'Train labels', 'As reported', 'Locomotive', 'Cab car']));
    expect(selected(r, 'map-label-reported')).toBe(true);
    expect(selected(r, 'map-label-loco')).toBe(false);
  });

  test('picking an option selects it, persists it, and leaves route filters alone', async () => {
    useSettingsStore.getState().setRouteAlerts('CR-Lowell', false);
    const r = render(<SettingsSheet visible onClose={() => {}} />);
    pressId(r, 'map-label-loco');
    expect(selected(r, 'map-label-loco')).toBe(true);
    expect(selected(r, 'map-label-reported')).toBe(false);

    await act(async () => {
      useSettingsStore.setState({ disabledRoutes: [], mapLabelMode: 'reported', hydrated: false });
      await useSettingsStore.getState().hydrateSettings();
    });
    expect(useSettingsStore.getState().mapLabelMode).toBe('loco');
    expect(useSettingsStore.getState().disabledRoutes).toEqual(['CR-Lowell']);
  });

  test('settings saved before this option existed, or a bad value, load as the default', async () => {
    await AsyncStorage.setItem('settings.v1', JSON.stringify({ notifications: { disabledRoutes: ['CR-Lowell'] } }));
    await useSettingsStore.getState().hydrateSettings();
    expect(useSettingsStore.getState().mapLabelMode).toBe('reported');
    expect(useSettingsStore.getState().disabledRoutes).toEqual(['CR-Lowell']);
    await AsyncStorage.setItem('settings.v1', JSON.stringify({ map: { trainLabels: 'bogus' } }));
    await useSettingsStore.getState().hydrateSettings();
    expect(useSettingsStore.getState().mapLabelMode).toBe('reported');
  });
});
