import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Camera, Map, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import { CONFIG } from '../config';
import { useStore, useVisibilityFilter } from '../state/store';
import { usePlayback } from '../hooks/usePlayback';
import { CrNetwork } from './CrNetwork';
import { Trails } from './Trails';
import { TrainMarkers } from './TrainMarkers';
import { HeartbeatBar } from '../components/HeartbeatBar';
import { LayerToggles } from '../components/LayerToggles';
import { InspectCard } from '../components/InspectCard';
import { PlaybackBar } from '../components/PlaybackBar';
import { UnitsSheet } from '../components/UnitsSheet';
import { DatePickerSheet } from '../components/DatePickerSheet';
import { StationSheet, type StationTarget } from '../components/StationSheet';
import { AboutSheet } from '../components/AboutSheet';
import { SettingsSheet } from '../components/SettingsSheet';
import { RosterSheet } from '../components/RosterSheet';
import { NotTrackingSheet } from '../components/NotTrackingSheet';

/**
 * The single map screen: MapLibre basemap + CR network overlay + train markers
 * (live or scrubbed), with the status bar on top and the inspect card /
 * playback transport at the bottom.
 */
export function MapScreen() {
  const cycleInspect = useStore((s) => s.cycleInspect);
  const selectKey = useStore((s) => s.selectKey);
  const mode = useStore((s) => s.mode);
  const showTrails = useStore((s) => s.showTrails);
  const showRoutes = useStore((s) => s.showRoutes);
  const showStations = useStore((s) => s.showStations);
  const [heritageOpen, setHeritageOpen] = useState(false);
  const [datesOpen, setDatesOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [darkOpen, setDarkOpen] = useState(false);
  const [station, setStation] = useState<StationTarget | null>(null);

  // One stable filter object for markers + trails (so their memos don't churn).
  // Includes the "Notable only" restriction when that toggle is on.
  const filter = useVisibilityFilter();

  // Tapping a marker also registers as a map tap on iOS; ignore that map tap
  // (which would otherwise deselect) briefly after a marker tap wins.
  const markerTapAt = useRef(0);

  // "Center map on last position": fly to the requested coordinate and pin it.
  // The pin stays until the next map tap so the spot is still findable after
  // the camera settles (there's no train marker there — the cab isn't live).
  const cameraRef = useRef<CameraRef>(null);
  const mapFocus = useStore((s) => s.mapFocus);
  const clearMapFocus = useStore((s) => s.clearMapFocus);
  useEffect(() => {
    if (!mapFocus) return;
    cameraRef.current?.flyTo({ center: [mapFocus.lon, mapFocus.lat], zoom: FOCUS_ZOOM, duration: 900 });
  }, [mapFocus]);

  const handleMarkerSelect = useCallback(
    (key: string) => {
      markerTapAt.current = Date.now();
      cycleInspect(key);
    },
    [cycleInspect],
  );

  const handleMapPress = useCallback(() => {
    // Marker taps also fire the map's onPress on iOS; ignore it briefly so the
    // selection a marker just made isn't immediately cleared.
    if (Date.now() - markerTapAt.current < 400) return;
    selectKey(null);
    clearMapFocus();
  }, [selectKey, clearMapFocus]);

  // Drives the playback timeline when playing (no-op in live mode).
  usePlayback();

  return (
    <View style={styles.root}>
      <Map
        style={styles.map}
        mapStyle={CONFIG.mapStyleUrl}
        logo
        attribution
        compass
        onPress={handleMapPress}
      >
        <Camera
          ref={cameraRef}
          initialViewState={{
            center: CONFIG.initialCenter,
            zoom: CONFIG.initialZoom,
          }}
        />
        <CrNetwork
          showLines={showRoutes}
          showStations={showStations}
          onStationPress={(name, lng, lat) => setStation({ name, lng, lat })}
        />
        {showTrails && <Trails filter={filter} />}
        <TrainMarkers onSelect={handleMarkerSelect} filter={filter} />
        {mapFocus && (
          <Marker
            id="last-seen-focus"
            lngLat={[mapFocus.lon, mapFocus.lat]}
            // Anchor the RING's center on the coordinate; the caption hangs below.
            anchor="top"
            offset={[0, -11]}
            style={{ zIndex: 2000 }}
          >
            <View style={styles.focusPin} pointerEvents="none">
              <View style={styles.focusRing} />
              <Text style={styles.focusLabel}>{mapFocus.label}</Text>
            </View>
          </Marker>
        )}
      </Map>

      {/* Ambient cue: amber frame around the map while viewing history. */}
      {mode === 'playback' && <View style={styles.playbackFrame} pointerEvents="none" />}

      {/* Overlays */}
      <SafeAreaView style={styles.overlay} pointerEvents="box-none" edges={['top', 'bottom']}>
        <View style={styles.topBar} pointerEvents="box-none">
          <HeartbeatBar
            onOpenHeritage={() => setHeritageOpen(true)}
            onOpenDates={() => setDatesOpen(true)}
            onOpenAbout={() => setAboutOpen(true)}
            onOpenRoster={() => setRosterOpen(true)}
            onOpenDark={() => setDarkOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          <View style={styles.layerRow} pointerEvents="box-none">
            <LayerToggles />
          </View>
        </View>
        <View style={styles.bottomBar} pointerEvents="box-none">
          <InspectCard />
          {mode === 'playback' && <PlaybackBar />}
        </View>
      </SafeAreaView>

      <RosterSheet visible={rosterOpen} onClose={() => setRosterOpen(false)} />
      <NotTrackingSheet visible={darkOpen} onClose={() => setDarkOpen(false)} />
      <UnitsSheet visible={heritageOpen} onClose={() => setHeritageOpen(false)} />
      <DatePickerSheet visible={datesOpen} onClose={() => setDatesOpen(false)} />
      <AboutSheet visible={aboutOpen} onClose={() => setAboutOpen(false)} />
      <SettingsSheet visible={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <StationSheet target={station} onClose={() => setStation(null)} />
    </View>
  );
}

/** Close enough to read the surrounding stations, wide enough for context. */
const FOCUS_ZOOM = 11.5;

const styles = StyleSheet.create({
  focusPin: { alignItems: 'center' },
  focusRing: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 3,
    borderColor: '#F5C518',
    borderStyle: 'dashed',
    backgroundColor: 'rgba(245,197,24,0.18)',
  },
  focusLabel: {
    marginTop: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    overflow: 'hidden',
    backgroundColor: 'rgba(20,20,24,0.92)',
    color: '#F5C518',
    fontSize: 11,
    fontWeight: '700',
  },
  root: { flex: 1 },
  map: { flex: 1 },
  overlay: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'space-between',
  },
  topBar: { paddingHorizontal: 12, paddingTop: 8 },
  layerRow: { alignItems: 'flex-end', marginTop: 8 },
  bottomBar: { paddingHorizontal: 12, paddingBottom: 8, gap: 8 },
  // Inset a few points so the rounded corners always clear the hardware corner
  // mask (device-agnostic — no need to match the exact display corner radius).
  playbackFrame: {
    position: 'absolute',
    top: 6,
    left: 6,
    right: 6,
    bottom: 6,
    borderWidth: 3,
    borderColor: '#F5A623',
    borderRadius: 50,
  },
});
