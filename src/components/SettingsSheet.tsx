import React, { useState } from 'react';
import { Modal, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { useConfigStore } from '../config/configStore';
import { MAP_LABEL_MODES, MAP_LABEL_OPTIONS } from '../lib/mapLabels';
import { groupState, routeGroups, type GroupState, type RouteGroup } from '../lib/routeFilters';
import { useSettingsStore } from '../state/settingsStore';

/**
 * Settings: a grouped list. Each top-level <Section> is one area of the app
 * ("Notifications"), each <Group> inside it one setting or cluster of
 * settings. Adding a setting means adding a Section or a Group here — nothing
 * about the screen is specific to the first thing that lives in it.
 */
export function SettingsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>Settings</Text>
            <TouchableOpacity onPress={onClose}>
              <Text style={styles.close}>Done</Text>
            </TouchableOpacity>
          </View>
          <ScrollView>
            <Section title="Map">
              <TrainLabels />
            </Section>
            <Section title="Notifications">
              <RouteFilters />
            </Section>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

/** A titled card inside a section, with an optional explanatory line. */
function Group({ title, caption, children }: { title: string; caption?: string; children: React.ReactNode }) {
  return (
    <View style={styles.group}>
      <Text style={styles.groupTitle}>{title}</Text>
      {!!caption && <Text style={styles.caption}>{caption}</Text>}
      <View style={styles.card}>{children}</View>
    </View>
  );
}

/**
 * Map -> train labels: one choice of what the badge under each marker shows.
 * Applies to live and history maps alike; icons, taps and lists are unaffected.
 */
function TrainLabels() {
  const mode = useSettingsStore((s) => s.mapLabelMode);
  const setMode = useSettingsStore((s) => s.setMapLabelMode);
  return (
    <Group title="Train labels" caption="The number shown under each train on the map.">
      {MAP_LABEL_MODES.map((m, i) => {
        const selected = m === mode;
        return (
          <TouchableOpacity
            key={m}
            testID={`map-label-${m}`}
            style={[styles.row, i > 0 && styles.divided]}
            onPress={() => setMode(m)}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
          >
            <View style={styles.routeText}>
              <Text style={styles.rowTitle}>{MAP_LABEL_OPTIONS[m].title}</Text>
              <Text style={styles.rowMeta}>{MAP_LABEL_OPTIONS[m].detail}</Text>
            </View>
            <Text style={styles.check}>{selected ? '✓' : ''}</Text>
          </TouchableOpacity>
        );
      })}
    </Group>
  );
}

/**
 * Notifications -> route filters: a toggle per side, each expandable to a
 * switch per route (config names, config order, event and seasonal routes
 * included). Alerts for a train on a switched-off route are not raised; the
 * map and lists are unaffected.
 */
function RouteFilters() {
  const routes = useConfigStore((s) => s.config.routes);
  const disabled = useSettingsStore((s) => s.disabledRoutes);
  const setRouteAlerts = useSettingsStore((s) => s.setRouteAlerts);
  const toggleRouteGroup = useSettingsStore((s) => s.toggleRouteGroup);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  return (
    <Group
      title="Route filters"
      caption="Alerts are raised only for trains on routes that are switched on. The map and train lists always show every route."
    >
      {routeGroups(routes).map((g, i) => (
        <SideGroup
          key={g.key}
          group={g}
          first={i === 0}
          state={groupState(g.routes.map((r) => r.id), disabled)}
          disabled={disabled}
          expanded={!!open[g.key]}
          onExpand={() => setOpen((o) => ({ ...o, [g.key]: !o[g.key] }))}
          onToggleGroup={() => toggleRouteGroup(g.routes.map((r) => r.id))}
          onToggleRoute={setRouteAlerts}
        />
      ))}
    </Group>
  );
}

const STATE_TEXT: Record<GroupState, string> = { on: 'All on', off: 'All off', mixed: 'Some on' };

function SideGroup({
  group,
  first,
  state,
  disabled,
  expanded,
  onExpand,
  onToggleGroup,
  onToggleRoute,
}: {
  group: RouteGroup;
  first: boolean;
  state: GroupState;
  disabled: string[];
  expanded: boolean;
  onExpand: () => void;
  onToggleGroup: () => void;
  onToggleRoute: (routeId: string, enabled: boolean) => void;
}) {
  const onCount = group.routes.filter((r) => !disabled.includes(r.id)).length;
  return (
    <View style={!first && styles.divided}>
      <View style={styles.row}>
        <TouchableOpacity
          testID={`route-group-expand-${group.key}`}
          style={styles.rowMain}
          onPress={onExpand}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
        >
          <Text style={styles.chevron}>{expanded ? '▾' : '▸'}</Text>
          <View style={{ flexShrink: 1 }}>
            <Text style={styles.rowTitle}>{group.title}</Text>
            <Text testID={`route-group-state-${group.key}`} style={[styles.rowMeta, state === 'mixed' && styles.mixed]}>
              {STATE_TEXT[state]} · {onCount} of {group.routes.length} routes
            </Text>
          </View>
        </TouchableOpacity>
        {/* The group switch: on only when every route is on. A mixed group
            shows amber and its next tap turns everything on. */}
        <Switch
          testID={`route-group-toggle-${group.key}`}
          value={state === 'on'}
          onValueChange={onToggleGroup}
          trackColor={{ false: state === 'mixed' ? '#8A6A1E' : '#3A3F48', true: '#2ECC71' }}
          ios_backgroundColor={state === 'mixed' ? '#8A6A1E' : '#3A3F48'}
          accessibilityLabel={`${group.title} alerts`}
          accessibilityState={{ checked: state === 'mixed' ? 'mixed' : state === 'on' }}
        />
      </View>
      {expanded &&
        group.routes.map((r) => {
          const on = !disabled.includes(r.id);
          return (
            <View key={r.id} style={[styles.row, styles.routeRow]}>
              <View style={[styles.swatch, { backgroundColor: r.color }]} />
              <View style={styles.routeText}>
                <Text style={[styles.routeName, !on && styles.routeOff]}>{r.name}</Text>
                {(r.eventService || r.seasonal) && (
                  <Text style={styles.rowMeta}>{r.eventService ? 'Event service' : 'Seasonal'}</Text>
                )}
              </View>
              <Switch
                testID={`route-toggle-${r.id}`}
                value={on}
                onValueChange={(v) => onToggleRoute(r.id, v)}
                trackColor={{ false: '#3A3F48', true: '#2ECC71' }}
                ios_backgroundColor="#3A3F48"
                accessibilityLabel={`${r.name} alerts`}
              />
            </View>
          );
        })}
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#16181D',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 28,
    maxHeight: '80%',
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  title: { color: '#fff', fontSize: 18, fontWeight: '800' },
  close: { color: '#F5C518', fontSize: 15, fontWeight: '700' },

  section: { marginTop: 14 },
  sectionTitle: {
    color: '#8A909B',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  group: { marginBottom: 14 },
  groupTitle: { color: '#fff', fontSize: 15, fontWeight: '700' },
  caption: { color: '#8A909B', fontSize: 12, lineHeight: 17, marginTop: 3 },
  card: {
    marginTop: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.06)',
    paddingHorizontal: 12,
  },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(255,255,255,0.14)' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10 },
  rowMain: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, flexGrow: 1, marginRight: 10 },
  chevron: { color: '#B9BEC7', fontSize: 14, width: 18 },
  rowTitle: { color: '#fff', fontSize: 14, fontWeight: '700' },
  rowMeta: { color: '#8A909B', fontSize: 12, marginTop: 1 },
  mixed: { color: '#F5A623' },
  check: { color: '#F5C518', fontSize: 17, fontWeight: '800', width: 20, textAlign: 'right' },
  routeRow: {
    paddingLeft: 18,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.08)',
  },
  swatch: { width: 10, height: 10, borderRadius: 5, marginRight: 9 },
  routeText: { flexShrink: 1, flexGrow: 1, marginRight: 10 },
  routeName: { color: '#E3E6EB', fontSize: 14 },
  routeOff: { color: '#6B717C' },
});
