import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { DEFAULT_MAP_LABEL_MODE, isMapLabelMode, type MapLabelMode } from '../lib/mapLabels';
import { routeAlertsEnabled, toggleGroup, withRoutes } from '../lib/routeFilters';

/**
 * User settings, persisted on-device. One store and one storage key for the
 * whole Settings screen, namespaced by section so new settings slot in beside
 * the existing ones without a migration.
 */
const SETTINGS_KEY = 'settings.v1';

interface PersistedSettings {
  notifications?: { disabledRoutes?: unknown };
  map?: { trainLabels?: unknown };
}

interface SettingsState {
  /** Route ids whose alerts are switched off. Empty = every route on. */
  disabledRoutes: string[];
  /** What the badge under each map marker shows. */
  mapLabelMode: MapLabelMode;
  hydrated: boolean;
  hydrateSettings: () => Promise<void>;
  setRouteAlerts: (routeId: string, enabled: boolean) => void;
  /** Group toggle: all on -> all off; off or mixed -> all on. */
  toggleRouteGroup: (routeIds: string[]) => void;
  setMapLabelMode: (mode: MapLabelMode) => void;
}

function persist(s: Pick<SettingsState, 'disabledRoutes' | 'mapLabelMode'>): void {
  const payload: PersistedSettings = {
    notifications: { disabledRoutes: s.disabledRoutes },
    map: { trainLabels: s.mapLabelMode },
  };
  void AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(payload));
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  disabledRoutes: [],
  mapLabelMode: DEFAULT_MAP_LABEL_MODE,
  hydrated: false,

  hydrateSettings: async () => {
    let disabledRoutes: string[] = [];
    let mapLabelMode: MapLabelMode = DEFAULT_MAP_LABEL_MODE;
    try {
      const raw = await AsyncStorage.getItem(SETTINGS_KEY);
      const saved = raw ? (JSON.parse(raw) as PersistedSettings | null) : null;
      const stored = saved?.notifications?.disabledRoutes ?? [];
      if (Array.isArray(stored)) disabledRoutes = stored.filter((v): v is string => typeof v === 'string' && !!v);
      if (isMapLabelMode(saved?.map?.trainLabels)) mapLabelMode = saved.map.trainLabels;
    } catch {
      // corrupt settings — defaults stand (every route enabled, reported labels)
    }
    set({ disabledRoutes, mapLabelMode, hydrated: true });
  },

  setRouteAlerts: (routeId, enabled) => {
    const disabledRoutes = withRoutes(get().disabledRoutes, [routeId], enabled);
    set({ disabledRoutes });
    persist(get());
  },

  toggleRouteGroup: (routeIds) => {
    const disabledRoutes = toggleGroup(get().disabledRoutes, routeIds);
    set({ disabledRoutes });
    persist(get());
  },

  setMapLabelMode: (mapLabelMode) => {
    set({ mapLabelMode });
    persist(get());
  },
}));

/**
 * The single gate for alerts about feed activity: is the triggering train's
 * route switched on? Every alert type — today's unit arrivals and anything
 * added later — should ask this before notifying.
 */
export function feedAlertsEnabledFor(routeId: string | null | undefined): boolean {
  return routeAlertsEnabled(routeId, useSettingsStore.getState().disabledRoutes);
}
