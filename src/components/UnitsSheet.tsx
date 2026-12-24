import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { routeName, routeShort } from '../constants/routes';
import type { UnitInfo } from '../config/schema';
import { useConfigStore } from '../config/configStore';
import { downloadPairingSnapshot, useDisplayedTrains, useStore } from '../state/store';
import { cabPickerRows } from '../lib/cabCars';
import { markIconFailed, useUsableIconUrl } from '../lib/iconFallback';
import { liveTrainForCab } from '../lib/lastSeen';
import { UNKNOWN_ACCENT } from '../lib/markerStyle';
import {
  cabsOf,
  orderedUnitsOnCab,
  unitsOnCab,
  type HeritagePairs,
  type PairingProvenance,
  type ProvenanceByUnit,
} from '../lib/pairing';
import { importSummaryLine, provenanceLine } from '../lib/pairingSnapshot';
import { dedupeTrains, trainTitle } from '../lib/trains';
import {
  classify,
  groupUnitsByCategory,
  labelTitle,
  modelSchemeLine,
  notableUnits,
  rosterEntry,
  searchUnits,
  unitCategoryLine,
  unitIconUrl,
} from '../lib/units';
import { useEnsureLastSeen, useUnitStatus } from '../hooks/useLastSeen';
import { CabRosterRow, RETIRED_TEXT_COLOR } from './CabRosterRow';
import { CabLastReport, CabStatusLine, LiveLocationLine, UnitStatusLine } from './LastSeen';
import { NextMoveLine, UnitNextMoveLine } from './NextMove';
import { PairingBadge, PairingBadges } from './PairingBadge';

/**
 * The units manager: every locomotive, the notable ones, and every cab.
 *
 *   Units         — ALL locomotives (`locomotives.units`), searchable by number
 *                   or model, grouped by category, retired grayed and last.
 *                   Any of them can be paired to a cab.
 *   Notable Units — the same list filtered to `notable: true`, with the richer
 *                   presentation (livery icon, scheme name).
 *   Cabs          — the cab roster (`cab_cars.units`) with each cab's attached
 *                   unit(s) and live / last-seen state; free text looks up any
 *                   other label.
 *
 * "Download pairings from Lightning Stripes" replaces every pairing with the
 * community snapshot — only on an explicit tap, and only after a destructive
 * confirmation. Each paired row carries a source chip (yours vs "LS").
 *
 * Pairing is unit -> cab, and a cab can carry two units. Pairing onto a cab
 * that already has one asks "replace it, or add as a second locomotive?"; a
 * third asks which existing unit it replaces. That prompt IS the consist
 * feature now — there is no separate sandwich / doubleheader designation.
 *
 * Every label shown here is classified (Cab / Loco / Unit) and every row is
 * live-aware: live when reporting, otherwise its last report.
 */
type SheetView = 'units' | 'notable' | 'cabs';
type AssignTab = 'active' | 'all';

const VIEW_LABEL: Record<SheetView, string> = {
  units: 'Units',
  notable: 'Notable Units',
  cabs: 'Cabs',
};

/** The exact overwrite warning shown before every download. */
export const DOWNLOAD_CONFIRM_MESSAGE =
  'This will replace ALL pairings — including ones you set yourself — with the latest Lightning Stripes community snapshot. Continue?';

const NO_CABS: string[] = [];

export function UnitsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const heritage = useStore((s) => s.heritage);
  const assignedAt = useStore((s) => s.assignedAt);
  const provenance = useStore((s) => s.provenance);
  const lastImport = useStore((s) => s.lastImport);
  const [downloading, setDownloading] = useState(false);
  const pairHeritage = useStore((s) => s.pairHeritage);
  const unpairHeritage = useStore((s) => s.unpairHeritage);
  const selectKey = useStore((s) => s.selectKey);
  const focusMap = useStore((s) => s.focusMap);
  const mode = useStore((s) => s.mode);
  const liveTrains = useStore((s) => s.trains);
  const trains = useDisplayedTrains();

  const config = useConfigStore((s) => s.config);
  const { locomotives, unitCategories } = config;

  const [view, setView] = useState<SheetView>('notable');
  // When set, the cab picker is open to pair that unit.
  const [pickingUnit, setPickingUnit] = useState<string | null>(null);
  const [tab, setTab] = useState<AssignTab>('active');
  const [search, setSearch] = useState('');
  const [unitSearch, setUnitSearch] = useState('');
  const [cabSearch, setCabSearch] = useState('');
  // Detail views: a locomotive, or any other label (cab / unknown).
  const [detailUnit, setDetailUnit] = useState<string | null>(null);
  const [detailCab, setDetailCab] = useState<string | null>(null);

  // The last-seen feed is fetched on demand while the sheet is open, and
  // re-checked when a paired cab drops out of live data (that's when its
  // fallback line appears).
  const offlinePairedCabs = useMemo(
    () =>
      [...new Set(Object.values(heritage).flat())]
        .filter((cab) => !liveTrainForCab(cab, { mode, liveTrains }))
        .sort()
        .join(','),
    [heritage, mode, liveTrains],
  );
  useEnsureLastSeen(visible, `${view}|${offlinePairedCabs}`);

  const unitSections = useMemo(
    () =>
      groupUnitsByCategory(searchUnits(locomotives, unitSearch), unitCategories).map((g) => ({
        title: g.label,
        data: g.units,
      })),
    [locomotives, unitCategories, unitSearch],
  );
  const notableSections = useMemo(
    () =>
      groupUnitsByCategory(notableUnits(locomotives), unitCategories).map((g) => ({
        title: g.label,
        data: g.units,
      })),
    [locomotives, unitCategories],
  );

  // Labels in the displayed data that a unit could be paired TO: cabs and
  // unknown labels. A locomotive-registered label is the engine itself.
  const activeCabs = useMemo(
    () =>
      dedupeTrains(trains)
        .filter((t) => !!t.cab && classify(t.cab, config) !== 'loco')
        .map((t) => ({ cab: t.cab as string, train: t.train, route: t.route }))
        .sort((a, b) => a.cab.localeCompare(b.cab)),
    [trains, config],
  );
  const activeLabels = useMemo(() => new Set(activeCabs.map((c) => c.cab)), [activeCabs]);

  const picker = useMemo(() => cabPickerRows(config, search), [config, search]);
  const cabBrowse = useMemo(() => cabPickerRows(config, cabSearch), [config, cabSearch]);

  const openPicker = (unit: string) => {
    setPickingUnit(unit);
    setTab('active');
    setSearch('');
  };
  const closePicker = () => {
    setPickingUnit(null);
    setSearch('');
  };

  /**
   * Pair `unit` to `cab`. An occupied cab is a question for the user, never a
   * silent overwrite and never a refusal.
   */
  const assign = (unit: string, cab: string) => {
    const outcome = pairHeritage(unit, cab);
    if (outcome.status === 'ok') {
      closePicker();
      return;
    }
    const cabName = labelTitle(cab, config);
    const resolve = (replace?: string) => {
      const res = pairHeritage(unit, cab, replace ? { kind: 'replace', unit: replace } : { kind: 'add' });
      if (res.status === 'ok') closePicker();
    };

    if (outcome.status === 'occupied') {
      Alert.alert(
        `${cabName} is already paired`,
        `${cabName} is already paired with unit ${outcome.occupant}. Replace it, or add ${unit} as a second locomotive?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: `Replace ${outcome.occupant}`, style: 'destructive', onPress: () => resolve(outcome.occupant) },
          { text: `Add ${unit}`, onPress: () => resolve() },
        ],
      );
      return;
    }

    // Two units is the limit: a third takes the place of one of them.
    Alert.alert(
      `${cabName} already has two units`,
      `${cabName} carries units ${outcome.occupants.join(' and ')}. Which one should ${unit} replace?`,
      [
        { text: 'Cancel', style: 'cancel' },
        ...outcome.occupants.map((occupant) => ({
          text: `Replace ${occupant}`,
          style: 'destructive' as const,
          onPress: () => resolve(occupant),
        })),
      ],
    );
  };

  /**
   * Fetch, parse and reduce the whole snapshot, then swap the store in one
   * step. Any failure leaves the pairings exactly as they were.
   */
  const runDownload = async () => {
    setDownloading(true);
    try {
      const summary = await downloadPairingSnapshot();
      Alert.alert('Pairings imported', importSummaryLine(summary));
    } catch {
      Alert.alert(
        'Download failed',
        'Could not download the Lightning Stripes snapshot. Your pairings were not changed.',
      );
    } finally {
      setDownloading(false);
    }
  };

  /** Every download is preceded by the overwrite warning — no exceptions. */
  const confirmDownload = () => {
    if (downloading) return;
    Alert.alert('Replace all pairings?', DOWNLOAD_CONFIRM_MESSAGE, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Replace', style: 'destructive', onPress: () => void runDownload() },
    ]);
  };

  /** Center the map on a last reported position and get out of the way. */
  const centerOn = useCallback(
    (lat: number, lon: number, label: string) => {
      focusMap(lat, lon, label);
      onClose();
    },
    [focusMap, onClose],
  );

  /** Jump to a live train (by its registered label) on the map. */
  const showLive = useCallback(
    (label: string) => {
      selectKey(`cab:${label}`);
      onClose();
    },
    [selectKey, onClose],
  );

  /** Open the right detail for any label: locomotives get the unit detail. */
  const openLabel = (label: string) => {
    if (classify(label, config) === 'loco') setDetailUnit(label);
    else setDetailCab(label);
  };

  const inSubview = !!(pickingUnit || detailUnit || detailCab);
  const headerTitle = pickingUnit
    ? `Pair unit ${pickingUnit}`
    : detailUnit
      ? `Loco ${detailUnit}`
      : detailCab
        ? labelTitle(detailCab, config)
        : 'Units';

  const goBack = () => {
    if (pickingUnit) closePicker();
    else if (detailUnit) setDetailUnit(null);
    else if (detailCab) setDetailCab(null);
    else onClose();
  };

  const renderUnitRow = (item: UnitInfo, rich: boolean) => (
    <UnitRow
      unit={item}
      rich={rich}
      cabs={heritage[item.unit] ?? NO_CABS}
      partners={partnersOf(heritage, item.unit)}
      provenance={provenance[item.unit]}
      onOpen={() => setDetailUnit(item.unit)}
      onAssign={() => openPicker(item.unit)}
      onUnassign={() => unpairHeritage(item.unit)}
    />
  );

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>{headerTitle}</Text>
            <TouchableOpacity onPress={goBack}>
              <Text style={styles.close}>{inSubview ? 'Back' : 'Done'}</Text>
            </TouchableOpacity>
          </View>

          {!inSubview && (
            <View style={styles.segment}>
              {(['units', 'notable', 'cabs'] as SheetView[]).map((v) => {
                const active = view === v;
                return (
                  <TouchableOpacity
                    key={v}
                    style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                    onPress={() => setView(v)}
                  >
                    <Text style={[styles.segmentText, active && styles.segmentTextActive]} numberOfLines={1}>
                      {VIEW_LABEL[v]}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {!inSubview && (
            <View style={styles.downloadBlock}>
              <TouchableOpacity
                testID="ls-download"
                style={[styles.downloadBtn, downloading && styles.rowDisabled]}
                disabled={downloading}
                onPress={confirmDownload}
              >
                {downloading && <ActivityIndicator color="#5DADE2" size="small" style={styles.downloadSpinner} />}
                <Text style={styles.downloadText}>
                  {downloading ? 'Downloading…' : 'Download pairings from Lightning Stripes'}
                </Text>
              </TouchableOpacity>
              {lastImport && (
                <Text testID="ls-last-import" style={styles.downloadMeta}>
                  {importSummaryLine(lastImport)}
                </Text>
              )}
            </View>
          )}

          {pickingUnit ? (
            <>
              {/* Active / All tabs */}
              <View style={styles.segment}>
                {(['active', 'all'] as AssignTab[]).map((t) => {
                  const active = tab === t;
                  return (
                    <TouchableOpacity
                      key={t}
                      style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                      onPress={() => setTab(t)}
                    >
                      <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
                        {t === 'active' ? 'Active' : 'All cab cars'}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {tab === 'active' ? (
                <FlatList
                  data={activeCabs}
                  keyExtractor={(c) => c.cab}
                  keyboardShouldPersistTaps="handled"
                  ListEmptyComponent={<Text style={styles.note}>No active cabs to pair right now.</Text>}
                  renderItem={({ item }) => {
                    const entry = rosterEntry(item.cab, config);
                    const unknown = !entry;
                    const others = attachedLabel(heritage, assignedAt, item.cab, pickingUnit);
                    return (
                      <TouchableOpacity style={styles.cabRow} onPress={() => assign(pickingUnit, item.cab)}>
                        <View style={styles.cabRowInner}>
                          <View style={{ flexShrink: 1 }}>
                            <Text style={[styles.cabNum, unknown && styles.unknownText]}>
                              {labelTitle(item.cab, config)}
                            </Text>
                            <Text style={styles.cabMeta}>
                              {item.train ? `Trn ${item.train} · ` : ''}
                              {routeShort(item.route)}
                              {entry?.model ? ` · ${entry.model}` : ''}
                              {unknown ? ' · not in either roster' : ''}
                            </Text>
                          </View>
                          {!!others && (
                            <View style={[styles.badge, styles.badgePaired]}>
                              <Text style={styles.badgeText}>{others}</Text>
                            </View>
                          )}
                        </View>
                      </TouchableOpacity>
                    );
                  }}
                />
              ) : (
                <>
                  <TextInput
                    style={styles.search}
                    placeholder="Search or enter cab #"
                    placeholderTextColor="#6B717C"
                    keyboardType="numbers-and-punctuation"
                    autoCorrect={false}
                    value={search}
                    onChangeText={setSearch}
                    returnKeyType="done"
                  />
                  <FlatList
                    data={picker.rows}
                    keyExtractor={(c) => c.unit}
                    keyboardShouldPersistTaps="handled"
                    initialNumToRender={20}
                    // Escape hatch: a typed label that isn't a rostered cab. An
                    // unknown label is pairable as-is; a locomotive number is
                    // explained rather than offered.
                    ListHeaderComponent={
                      picker.manual ? (
                        <ManualRow
                          label={picker.manual}
                          isLoco={picker.manualKind === 'loco'}
                          active={activeLabels.has(picker.manual)}
                          onPress={
                            picker.manualKind === 'loco'
                              ? undefined
                              : () => assign(pickingUnit, picker.manual as string)
                          }
                        />
                      ) : null
                    }
                    ListEmptyComponent={
                      picker.manual ? null : (
                        <Text style={styles.note}>No cab roster available — type a cab number above.</Text>
                      )
                    }
                    renderItem={({ item }) => (
                      <CabRosterRow
                        car={item}
                        isActive={activeLabels.has(item.unit)}
                        pairedLabel={attachedLabel(heritage, assignedAt, item.unit, pickingUnit)}
                        onPress={() => assign(pickingUnit, item.unit)}
                      />
                    )}
                  />
                </>
              )}
            </>
          ) : detailUnit ? (
            <UnitDetail
              unit={detailUnit}
              info={config.locoByUnit[detailUnit]}
              cabs={heritage[detailUnit] ?? NO_CABS}
              partners={partnersOf(heritage, detailUnit)}
              provenance={provenance[detailUnit]}
              onAssign={() => openPicker(detailUnit)}
              onUnassign={() => unpairHeritage(detailUnit)}
              onShowLive={showLive}
              onCenter={centerOn}
            />
          ) : detailCab ? (
            <LabelDetail
              label={detailCab}
              units={orderedUnitsOnCab(heritage, assignedAt, detailCab)}
              provenance={provenance}
              // From a cab's own screen, unpairing detaches the unit from THIS
              // cab; a second cab on the same set keeps its pairing.
              onUnpair={(u) => unpairHeritage(u, detailCab)}
              onOpenUnit={(u) => {
                setDetailCab(null);
                setDetailUnit(u);
              }}
              onShowLive={showLive}
              onCenter={centerOn}
            />
          ) : view === 'cabs' ? (
            <>
              <TextInput
                style={styles.search}
                placeholder="Search cabs, or enter any label"
                placeholderTextColor="#6B717C"
                keyboardType="numbers-and-punctuation"
                autoCorrect={false}
                value={cabSearch}
                onChangeText={setCabSearch}
                returnKeyType="done"
              />
              <FlatList
                data={cabBrowse.rows}
                keyExtractor={(c) => c.unit}
                keyboardShouldPersistTaps="handled"
                initialNumToRender={15}
                // Any label can be looked up: the last-seen feed tracks every
                // labeled vehicle — cab, locomotive or unknown.
                ListHeaderComponent={
                  cabBrowse.manual ? (
                    <ManualRow
                      label={cabBrowse.manual}
                      isLoco={cabBrowse.manualKind === 'loco'}
                      lookup
                      active={false}
                      onPress={() => openLabel(cabBrowse.manual as string)}
                    />
                  ) : null
                }
                ListEmptyComponent={
                  cabBrowse.manual ? null : (
                    <Text style={styles.note}>No cab roster available — type a label above.</Text>
                  )
                }
                renderItem={({ item }) => (
                  <CabRosterRow
                    car={item}
                    pairedLabel={attachedLabel(heritage, assignedAt, item.unit)}
                    sourceBadges={
                      <PairingBadges items={unitsOnCab(heritage, item.unit).map((u) => provenance[u])} />
                    }
                    footer={<CabStatusLine cab={item.unit} />}
                    onPress={() => setDetailCab(item.unit)}
                  />
                )}
              />
            </>
          ) : view === 'units' ? (
            <>
              <TextInput
                style={styles.search}
                placeholder="Search number or model"
                placeholderTextColor="#6B717C"
                autoCapitalize="none"
                autoCorrect={false}
                value={unitSearch}
                onChangeText={setUnitSearch}
                returnKeyType="done"
              />
              <SectionList
                sections={unitSections}
                keyExtractor={(u) => u.unit}
                stickySectionHeadersEnabled={false}
                keyboardShouldPersistTaps="handled"
                initialNumToRender={14}
                renderSectionHeader={({ section }) => (
                  <Text style={styles.sectionHeader}>
                    {section.title} · {section.data.length}
                  </Text>
                )}
                renderItem={({ item }) => renderUnitRow(item, false)}
                ListEmptyComponent={<Text style={styles.note}>No locomotive matches “{unitSearch}”.</Text>}
              />
            </>
          ) : (
            <SectionList
              sections={notableSections}
              keyExtractor={(u) => u.unit}
              stickySectionHeadersEnabled={false}
              renderSectionHeader={({ section }) => <Text style={styles.sectionHeader}>{section.title}</Text>}
              renderItem={({ item }) => renderUnitRow(item, true)}
              ListEmptyComponent={<Text style={styles.note}>No notable units in the roster.</Text>}
              ListFooterComponent={
                <Text style={styles.note}>
                  A consist usually reports its cab car, so a locomotive is known only once it is
                  paired — by you, or from the Lightning Stripes community snapshot. Trains
                  registered under the locomotive's own number are identified automatically.
                  Pairings stay on this device.
                </Text>
              }
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

/** The other unit(s) sharing this unit's cab (a two-locomotive consist). */
function partnersOf(heritage: HeritagePairs, unit: string): string[] {
  const out = new Set<string>();
  for (const cab of cabsOf(heritage, unit)) {
    for (const u of unitsOnCab(heritage, cab)) if (u !== unit) out.add(u);
  }
  return [...out].sort();
}

/**
 * Badge text for the unit(s) attached to a cab: "Unit 1030" or "1030 + 1129".
 * `excluding` drops the unit being moved here (re-pairing to the same cab
 * isn't a conflict).
 */
function attachedLabel(
  heritage: HeritagePairs,
  assignedAt: Record<string, number>,
  cab: string,
  excluding?: string,
): string | undefined {
  const units = orderedUnitsOnCab(heritage, assignedAt, cab).filter((u) => u !== excluding);
  if (units.length === 0) return undefined;
  return units.length === 1 ? `Unit ${units[0]}` : units.join(' + ');
}

function pairingLine(cabs: string[], partners: string[]): string {
  if (cabs.length === 0) return 'Not assigned';
  // A set with a cab coach at each end names both: "Cab 1701 + Cab 1705".
  const to = cabs.map((c) => labelTitle(c)).join(' + ');
  return partners.length ? `Paired to ${to} · with ${partners.join(', ')}` : `Paired to ${to}`;
}

/**
 * The typed-label row: an unknown label (highlighted — it's in neither roster)
 * or a locomotive number. In a pairing picker a locomotive can't be the target.
 */
function ManualRow({
  label,
  isLoco,
  lookup = false,
  active,
  onPress,
}: {
  label: string;
  isLoco: boolean;
  /** Cabs-tab lookup (opens a detail) rather than a pairing target. */
  lookup?: boolean;
  active: boolean;
  onPress?: () => void;
}) {
  const title = labelTitle(label);
  const body = isLoco
    ? lookup
      ? 'A locomotive — opens its unit detail'
      : 'A locomotive, not a cab — pair this locomotive to its cab instead'
    : `Not in the cab or locomotive roster${active ? ' · active now' : ''}`;
  const content = (
    <>
      <Text style={[styles.cabNum, !isLoco && styles.unknownText]}>
        {lookup || isLoco ? title : `Use ${title}`}
      </Text>
      <Text style={styles.cabMeta}>{body}</Text>
      <CabStatusLine cab={label} />
    </>
  );
  if (!onPress) return <View style={[styles.cabRow, styles.rowDisabled]}>{content}</View>;
  return (
    <TouchableOpacity style={styles.cabRow} onPress={onPress}>
      {content}
    </TouchableOpacity>
  );
}

/** A locomotive's icon via the resolution chain, or a placeholder glyph. */
function UnitIcon({ unit }: { unit: string }) {
  const iconUrl = useUsableIconUrl(unitIconUrl(unit));
  return iconUrl ? (
    <Image
      source={{ uri: iconUrl }}
      style={styles.unitIcon}
      resizeMode="contain"
      onError={() => markIconFailed(iconUrl)}
    />
  ) : (
    <View style={[styles.unitIcon, styles.unitIconPlaceholder]}>
      <Text style={styles.unitIconGlyph}>🚂</Text>
    </View>
  );
}

/**
 * One locomotive. `rich` is the Notable presentation (livery icon, scheme as
 * the title); the compact form leads with the road number so 116 rows scan.
 * A retired unit is grayed out but stays pairable.
 */
function UnitRow({
  unit,
  rich,
  cabs,
  partners,
  provenance,
  onOpen,
  onAssign,
  onUnassign,
}: {
  unit: UnitInfo;
  rich: boolean;
  cabs: string[];
  partners: string[];
  provenance: PairingProvenance | undefined;
  onOpen: () => void;
  onAssign: () => void;
  onUnassign: () => void;
}) {
  const gray = unit.retired && styles.retiredText;
  const paired = cabs.length > 0;
  return (
    <View style={styles.row}>
      <TouchableOpacity
        testID={`unit-row-${unit.unit}`}
        style={styles.rowLeft}
        activeOpacity={0.7}
        onPress={onOpen}
      >
        {rich && <UnitIcon unit={unit.unit} />}
        <View style={styles.unitText}>
          {rich ? (
            <>
              <Text style={[styles.unitName, gray]}>
                {unit.scheme || unit.model || 'Loco'} {unit.unit}
              </Text>
              {!!unit.model && <Text style={[styles.unitModel, gray]}>{unit.model}</Text>}
              <Text style={[styles.unitCategory, gray]}>{unitCategoryLine(unit)}</Text>
            </>
          ) : (
            <>
              <Text testID={`unit-num-${unit.unit}`} style={[styles.unitName, gray]}>
                {unit.unit}
                {unit.notable ? <Text style={styles.notableStar}> ★</Text> : null}
                {unit.retired ? <Text style={styles.retiredTag}> · Retired</Text> : null}
              </Text>
              <Text style={[styles.unitModel, gray]}>{modelSchemeLine(unit) || 'Locomotive'}</Text>
            </>
          )}
          <View style={styles.pairingRow}>
            <Text style={styles.pairing}>{pairingLine(cabs, partners)}</Text>
            {/* Source chip on paired rows only: yours, or Lightning Stripes. */}
            {paired && <PairingBadge provenance={provenance} testID={`pairing-badge-${unit.unit}`} />}
          </View>
          {/* Live when reporting (own number or paired cab); else last seen. */}
          <UnitStatusLine unit={unit.unit} cab={paired ? cabs : undefined} />
          {/* While live: where it goes next. Nothing at all when unassigned —
              this is a compact row. */}
          <UnitNextMoveLine unit={unit.unit} cabs={cabs} />
        </View>
      </TouchableOpacity>
      <View style={styles.actions}>
        <TouchableOpacity style={styles.assignBtn} onPress={onAssign}>
          <Text style={styles.assignText}>{paired ? 'Reassign' : 'Assign'}</Text>
        </TouchableOpacity>
        {paired && (
          <TouchableOpacity style={styles.clearBtn} onPress={onUnassign}>
            <Text style={styles.clearText}>Unassign</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

/**
 * Locomotive detail: roster facts, the pairing, and where it is. It is live
 * when reporting under its own number (a locomotive-registered consist) or
 * under its paired cab; otherwise the most recent last report of the two.
 */
function UnitDetail({
  unit,
  info,
  cabs,
  partners,
  provenance,
  onAssign,
  onUnassign,
  onShowLive,
  onCenter,
}: {
  unit: string;
  info: UnitInfo | undefined;
  cabs: string[];
  partners: string[];
  provenance: PairingProvenance | undefined;
  onAssign: () => void;
  onUnassign: () => void;
  onShowLive: (label: string) => void;
  onCenter: (lat: number, lon: number, label: string) => void;
}) {
  const paired = cabs.length > 0;
  const status = useUnitStatus(unit, paired ? cabs : undefined);
  const liveLabel = status.kind === 'live' ? status.train.cab : null;

  return (
    <ScrollView>
      <View style={styles.detailHead}>
        <UnitIcon unit={unit} />
        <View style={styles.unitText}>
          <Text style={styles.unitName}>
            {info?.scheme || info?.model || 'Unit'} {unit}
          </Text>
          {!!info?.model && <Text style={styles.unitModel}>{info.model}</Text>}
          {info ? (
            <Text style={styles.unitCategory}>
              {unitCategoryLine(info)}
              {info.retired ? ' · Retired' : ''}
            </Text>
          ) : (
            <Text style={styles.unitCategory}>Not on the locomotive roster</Text>
          )}
        </View>
      </View>
      {!!info?.note && <Text style={styles.detailNote}>{info.note}</Text>}

      <Text style={styles.sectionHeader}>Pairing</Text>
      <Text style={styles.detailText}>{pairingLine(cabs, partners)}</Text>
      {/* Who set it — and for a community pairing, the sighting it came from. */}
      {paired && provenance && (
        <Text testID="pairing-source" style={styles.sourceLine}>
          {provenanceLine(provenance)}
        </Text>
      )}
      <View style={styles.detailActions}>
        <TouchableOpacity style={styles.assignBtn} onPress={onAssign}>
          <Text style={styles.assignText}>{paired ? 'Reassign' : 'Assign'}</Text>
        </TouchableOpacity>
        {paired && (
          <TouchableOpacity style={styles.clearBtn} onPress={onUnassign}>
            <Text style={styles.clearText}>Unassign</Text>
          </TouchableOpacity>
        )}
      </View>

      {status.kind === 'live' && liveLabel && (
        <>
          <Text style={styles.sectionHeader}>Live</Text>
          <LiveLocationLine train={status.train} />
          <Text style={styles.detailText}>
            {[trainTitle(status.train), status.train.dest ? `→ ${status.train.dest}` : null, routeName(status.train.route)]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          <NextMoveLine label={liveLabel} showAbsence />
          {liveLabel === unit && !paired && (
            <Text style={styles.detailText}>Cab unknown — locomotive-registered consist</Text>
          )}
          <View style={styles.detailActions}>
            <TouchableOpacity style={styles.assignBtn} onPress={() => onShowLive(liveLabel)}>
              <Text style={styles.assignText}>Show on map</Text>
            </TouchableOpacity>
          </View>
        </>
      )}

      {/* Not live: the last report — under its own number or its paired cab,
          whichever is more recent. */}
      {status.kind === 'lastSeen' && <CabLastReport cab={status.entry.cab} onCenter={onCenter} />}
      {status.kind !== 'live' && status.kind !== 'lastSeen' && paired && (
        <CabLastReport cab={cabs[0]} onCenter={onCenter} />
      )}

      {status.kind === 'unpaired' && (
        <Text style={styles.note}>
          No report under its own number. Pair this locomotive to a cab car to follow it, or to see
          where that cab last reported.
        </Text>
      )}
    </ScrollView>
  );
}

/**
 * Detail for a cab or an unknown label: what it is, the unit(s) attached to it
 * (each removable on its own), and where it is — live with a jump to the
 * train, otherwise its last report.
 */
function LabelDetail({
  label,
  units,
  provenance,
  onUnpair,
  onOpenUnit,
  onShowLive,
  onCenter,
}: {
  label: string;
  units: string[];
  provenance: ProvenanceByUnit;
  onUnpair: (unit: string) => void;
  onOpenUnit: (unit: string) => void;
  onShowLive: (label: string) => void;
  onCenter: (lat: number, lon: number, label: string) => void;
}) {
  const mode = useStore((s) => s.mode);
  const liveTrains = useStore((s) => s.trains);
  const config = useConfigStore((s) => s.config);
  const live = liveTrainForCab(label, { mode, liveTrains });
  const entry = rosterEntry(label, config);
  const facts = entry ? [entry.model, entry.mfg, entry.retired ? 'Retired' : null].filter(Boolean).join(' · ') : '';

  return (
    <ScrollView>
      {entry ? (
        <Text style={styles.detailText}>{facts || 'Cab car'}</Text>
      ) : (
        <View style={styles.unknownBanner}>
          <Text style={styles.unknownBannerText}>
            UNKNOWN LABEL · not in the cab or locomotive roster
          </Text>
        </View>
      )}
      {!!entry?.note && <Text style={styles.detailNote}>{entry.note}</Text>}

      <Text style={styles.sectionHeader}>
        {units.length ? `Attached unit${units.length > 1 ? 's' : ''}` : 'No unit attached'}
      </Text>
      {units.map((u) => {
        const info = config.locoByUnit[u];
        return (
          <View key={u} style={styles.attachedRow}>
            <TouchableOpacity style={{ flexShrink: 1 }} onPress={() => onOpenUnit(u)}>
              <Text style={styles.unitName}>
                {info?.scheme || info?.model || 'Unit'} {u}
              </Text>
              {!!info?.model && <Text style={styles.cabMeta}>{info.model}</Text>}
              {provenance[u] && <Text style={styles.sourceLine}>{provenanceLine(provenance[u])}</Text>}
            </TouchableOpacity>
            <TouchableOpacity style={styles.clearBtn} onPress={() => onUnpair(u)}>
              <Text style={styles.clearText}>Unpair</Text>
            </TouchableOpacity>
          </View>
        );
      })}
      {units.length === 0 && (
        <Text style={styles.detailText}>Pair a locomotive to it from the Units or Notable Units tab.</Text>
      )}

      {live ? (
        <>
          <Text style={styles.sectionHeader}>Live</Text>
          <LiveLocationLine train={live} />
          <Text style={styles.detailText}>
            {[live.train ? `Trn ${live.train}` : null, live.dest ? `→ ${live.dest}` : null, routeName(live.route)]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          <NextMoveLine label={label} showAbsence />
          <View style={styles.detailActions}>
            <TouchableOpacity style={styles.assignBtn} onPress={() => onShowLive(label)}>
              <Text style={styles.assignText}>Show on map</Text>
            </TouchableOpacity>
          </View>
        </>
      ) : (
        <CabLastReport cab={label} onCenter={onCenter} />
      )}
    </ScrollView>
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
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  title: { color: '#fff', fontSize: 18, fontWeight: '800' },
  close: { color: '#F5C518', fontSize: 15, fontWeight: '700' },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  sectionHeader: {
    color: '#8A909B',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: 14,
    marginBottom: 2,
  },
  rowLeft: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  unitIcon: { width: 48, height: 34, marginRight: 10 },
  unitIconPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
  unitIconGlyph: { fontSize: 17, opacity: 0.5 },
  unitText: { flexShrink: 1 },
  unitName: { color: '#fff', fontSize: 14, fontWeight: '600' },
  unitModel: { color: '#F5C518', fontSize: 12, fontWeight: '600', marginTop: 1 },
  unitCategory: { color: '#B9BEC7', fontSize: 12, marginTop: 1 },
  notableStar: { color: '#F5C518' },
  retiredText: { color: RETIRED_TEXT_COLOR },
  retiredTag: { color: '#95A5A6', fontSize: 11, fontWeight: '600' },
  pairing: { color: '#8A909B', fontSize: 12, flexShrink: 1 },
  pairingRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  sourceLine: { color: '#8FB8D6', fontSize: 12, marginTop: 3 },
  downloadBlock: { marginBottom: 8 },
  downloadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(93,173,226,0.55)',
    backgroundColor: 'rgba(93,173,226,0.12)',
  },
  downloadSpinner: { marginRight: 8 },
  downloadText: { color: '#5DADE2', fontSize: 13, fontWeight: '700' },
  downloadMeta: { color: '#6B717C', fontSize: 11, marginTop: 5, textAlign: 'center' },
  detailHead: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  detailText: { color: '#B9BEC7', fontSize: 13, marginTop: 4 },
  detailNote: { color: '#8A909B', fontSize: 12, fontStyle: 'italic', marginTop: 4 },
  detailActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  attachedRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
  },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  assignBtn: { backgroundColor: '#80276C', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8 },
  assignText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  clearBtn: { paddingHorizontal: 8, paddingVertical: 7 },
  clearText: { color: '#E74C3C', fontWeight: '700', fontSize: 12 },

  segment: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 9,
    padding: 3,
    marginBottom: 10,
  },
  segmentBtn: { flex: 1, paddingVertical: 7, paddingHorizontal: 2, borderRadius: 7, alignItems: 'center' },
  segmentBtnActive: { backgroundColor: '#80276C' },
  segmentText: { color: '#B9BEC7', fontSize: 13, fontWeight: '700' },
  segmentTextActive: { color: '#fff' },

  search: {
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#fff',
    fontSize: 15,
    marginBottom: 6,
  },

  cabRow: {
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.1)',
  },
  rowDisabled: { opacity: 0.6 },
  cabRowInner: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cabNum: { color: '#fff', fontSize: 15, fontWeight: '700' },
  cabMeta: { color: '#8A909B', fontSize: 12, marginTop: 2 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 5, marginLeft: 8 },
  badgePaired: { backgroundColor: 'rgba(245,197,24,0.2)' },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  note: { color: '#6B717C', fontSize: 12, marginTop: 16, lineHeight: 17 },

  // Unknown labels: highlighted, never hidden.
  unknownText: { color: UNKNOWN_ACCENT },
  unknownBanner: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,122,182,0.14)',
    borderColor: UNKNOWN_ACCENT,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 4,
  },
  unknownBannerText: { color: UNKNOWN_ACCENT, fontSize: 12, fontWeight: '800' },
});
