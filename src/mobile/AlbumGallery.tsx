import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image, type ImageSource } from 'expo-image';
import type { Decision, ViewFilter } from '../../shared/domain.ts';
import { colors } from './ui.tsx';

export function GalleryTabs({
  current,
  counts,
  onChange,
}: {
  current: ViewFilter;
  counts: { all: number; kept: number; maybe: number };
  onChange: (filter: ViewFilter) => void;
}) {
  const tabs = [
    { filter: 'All photos', label: 'All', count: counts.all },
    { filter: 'Shortlisted', label: 'Kept', count: counts.kept },
    { filter: 'Maybe', label: 'Maybe', count: counts.maybe },
  ] as const;
  return (
    <View style={gallery.tabs} accessibilityRole="tablist">
      {tabs.map((tab) => {
        const selected = current === tab.filter;
        return (
          <Pressable
            key={tab.filter}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(tab.filter)}
            style={({ pressed }) => [gallery.tab, selected && gallery.active, pressed && gallery.pressed]}
          >
            <Text style={[gallery.tabLabel, selected && gallery.activeLabel]}>{tab.label}</Text>
            <Text style={[gallery.count, selected && gallery.activeLabel]}>{tab.count}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const decisions = {
  yes: { label: 'Kept', symbol: '✓', tone: colors.green },
  maybe: { label: 'Maybe', symbol: '?', tone: colors.amber },
  skip: { label: 'Skipped', symbol: '×', tone: colors.red },
};

export function GalleryPhoto({
  id,
  name,
  decision,
  kept,
  source,
  width,
  open,
  toggle,
}: {
  id: string;
  name: string;
  decision: Decision;
  kept: boolean;
  source: ImageSource;
  width: number;
  open: () => void;
  toggle: () => void;
}) {
  const state = kept ? decisions.yes : decision ? decisions[decision] : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={'Review ' + name + (state ? ', ' + state.label : '')}
      accessibilityActions={[
        { name: 'toggleKeep', label: decision === 'yes' ? 'Remove your pick' : 'Keep photo' },
      ]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'toggleKeep') toggle();
      }}
      onPress={open}
      onLongPress={toggle}
      style={({ pressed }) => [gallery.thumbnail, { width }, pressed && gallery.pressed]}
    >
      <Image
        source={source}
        contentFit="cover"
        recyclingKey={id}
        style={StyleSheet.absoluteFill}
        accessible={false}
      />
      {state && (
        <View style={[gallery.badge, { backgroundColor: state.tone }]} pointerEvents="none">
          <Text style={gallery.symbol}>{state.symbol}</Text>
        </View>
      )}
    </Pressable>
  );
}

const gallery = StyleSheet.create({
  tabs: {
    backgroundColor: colors.rose,
    borderRadius: 13,
    padding: 3,
    flexDirection: 'row',
    gap: 3,
  },
  tab: {
    minHeight: 42,
    flex: 1,
    flexWrap: 'wrap',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 4,
    paddingVertical: 6,
    borderRadius: 10,
  },
  active: { backgroundColor: colors.surface },
  tabLabel: { color: colors.muted, fontSize: 14, fontWeight: '700' },
  activeLabel: { color: colors.accent },
  count: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  pressed: { opacity: 0.78 },
  thumbnail: {
    aspectRatio: 0.84,
    backgroundColor: colors.rose,
    borderRadius: 9,
    overflow: 'hidden',
  },
  badge: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    width: 25,
    height: 25,
    alignItems: 'center',
    justifyContent: 'center',
    borderColor: '#FFFFFF',
    borderRadius: 13,
    borderWidth: 1,
  },
  symbol: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
});
