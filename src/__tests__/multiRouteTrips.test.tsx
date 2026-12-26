/// <reference types="jest" />
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { groupPredictionRows, upcomingStops, type JsonApiDoc } from '../api/mbta';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import { InspectCard } from '../components/InspectCard';
import { nextMovesFor, reducePredictions } from '../lib/nextMove';
import { resetLastSeenStore, useLastSeenStore } from '../state/lastSeenStore';
import { resetNextMoveStore, useNextMoveStore } from '../state/nextMoveStore';
import { useStore } from '../state/store';
import type { Train } from '../types';
import tripFixture from './fixtures/predictions.multiroute.trip.json';
import routeFixture from './fixtures/predictions.multiroute.route.json';

/**
 * Regression: multi-route trips. Trn 7515 → Forge Park/495 runs via the
 * Fairmount Line, so the MBTA lists it under BOTH CR-Franklin and
 * CR-Fairmount and returns every stop's prediction once per route (identical
 * times). The fixtures are that trip's real responses, captured 12/25/2026:
 * 10 stops, 20 prediction records. "Next stops" used to show each stop twice.
 */

const TRIP = 'FallWKNDBaseLstops-876455-7515';
const tripDoc = tripFixture as unknown as JsonApiDoc;
const routeDoc = routeFixture as unknown as JsonApiDoc;
const NOW = Date.parse('2026-12-25T20:20:00-05:00'); // before the first fixture stop

const mounted: ReactTestRenderer[] = [];
const flat = (n: ReactTestInstance | string): string =>
  typeof n === 'string' ? n : n.children.map(flat).join('');

beforeEach(async () => {
  await AsyncStorage.clear();
  useConfigStore.setState({ config: DEFAULT_CONFIG });
  resetLastSeenStore();
  useLastSeenStore.setState({ feed: { schemaVersion: 1, updated: null, cabs: {} }, fetchedAt: Date.now(), feedState: 'ready' });
  resetNextMoveStore();
  useNextMoveStore.setState({ trips: [], fetchedAt: Date.now(), state: 'ready' });
});
afterEach(() => {
  act(() => mounted.splice(0).forEach((r) => r.unmount()));
  jest.restoreAllMocks();
});

describe('multi-route trip: next stops', () => {
  test('the fixture really is duplicated: two records per stop, one per route', () => {
    const data = tripDoc.data as { relationships?: Record<string, { data?: { id: string } | null }> }[];
    expect(data).toHaveLength(20);
    const routes = new Set(data.map((p) => p.relationships?.route?.data?.id));
    expect([...routes].sort()).toEqual(['CR-Fairmount', 'CR-Franklin']);
  });

  test('each stop appears once, in stop order', () => {
    const rows = groupPredictionRows(tripDoc).get(TRIP)!;
    expect(rows).toHaveLength(10);
    expect(rows.map((r) => r.stopSequence)).toEqual([90, 100, 110, 120, 130, 140, 150, 160, 170, 180]);
    expect(new Set(rows.map((r) => r.stopName)).size).toBe(10);
    expect(rows[0].stopName).toBe('Endicott');
    expect(rows[9].stopName).toBe('Forge Park/495');
  });

  test('a stop visited twice at different points of a trip is still two rows', () => {
    const p = (seq: number, stop: string, route: string) => ({
      type: 'prediction',
      id: `p-${seq}-${route}`,
      attributes: { arrival_time: '2026-12-25T21:00:00-05:00', departure_time: null, stop_sequence: seq },
      relationships: { trip: { data: { id: 'T', type: 'trip' } }, stop: { data: { id: stop, type: 'stop' } }, route: { data: { id: route, type: 'route' } } },
    });
    const doc = { data: [p(1, 'A', 'R1'), p(1, 'A', 'R2'), p(2, 'B', 'R1'), p(3, 'A', 'R1')] } as unknown as JsonApiDoc;
    expect(groupPredictionRows(doc).get('T')!.map((r) => r.stopSequence)).toEqual([1, 2, 3]);
  });

  test('rows are keyed by stop_sequence: duplicates that reach the list still render once', () => {
    const rows = groupPredictionRows(tripDoc).get(TRIP)!;
    const shown = upcomingStops([...rows, ...rows], NOW);
    expect(shown).toHaveLength(10);
    expect(new Set(shown.map((r) => r.key)).size).toBe(10);
    // Past stops still drop off.
    expect(upcomingStops(rows, Date.parse('2026-12-25T20:50:00-05:00')).map((r) => r.stopSequence)).toEqual([160, 170, 180]);
  });

  test('the Next stops list on the train card shows 10 rows, not 20', () => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    const predictions = Object.fromEntries(groupPredictionRows(tripDoc));
    useStore.setState({
      mode: 'live',
      trains: [{ cab: '1814', train: '7515', dest: 'Forge Park/495', route: 'CR-Franklin', lat: 42.2, lon: -71.2, brg: 0, tripId: TRIP } as Train],
      heritage: {}, assignedAt: {}, primaryByCab: {}, provenance: {}, lastImport: null,
      selectedKey: 'cab:1814', inspectStage: 3, notableOnly: false,
      predictions, predictionsAsOf: NOW, predictionsLoading: false,
    });
    let card!: ReactTestRenderer;
    act(() => {
      card = create(<InspectCard />);
    });
    mounted.push(card);
    const rows = card.root.findAll((n) => n.props.testID === 'stop-row' && typeof n.type === 'string');
    expect(rows).toHaveLength(10);
    const names = rows.map((r) => flat(r));
    expect(new Set(names).size).toBe(10);
  });
});

describe('multi-route trip: next move', () => {
  test('the route-wide response lists the trip under both routes, yet it reduces to one trip', () => {
    expect((routeDoc.data as unknown[]).length).toBe(20);
    const trips = reducePredictions(routeDoc);
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ tripId: TRIP, train: '7515', dest: 'Forge Park/495', label: '1814' });
  });

  test('it cannot appear twice in "After this"', () => {
    // The same trip as an UPCOMING assignment: its vehicle is still on another trip.
    const doc = JSON.parse(JSON.stringify(routeDoc)) as JsonApiDoc;
    for (const inc of doc.included ?? []) {
      if (inc.type === 'vehicle') inc.relationships = { trip: { data: { id: 'some-earlier-trip', type: 'trip' } } };
    }
    const moves = nextMovesFor('1814', reducePredictions(doc), NOW);
    expect(moves).toHaveLength(1);
    expect(moves[0].train).toBe('7515');
  });
});
