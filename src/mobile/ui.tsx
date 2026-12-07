import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import type { ReactNode } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { goalStatus } from '../../shared/domain.ts';

export const colors = {
  paper: '#FAF7F2',
  surface: '#FFFDF9',
  ink: '#2D202A',
  muted: '#6A5C65',
  accent: '#713B56',
  line: '#E5DAD9',
  rose: '#F2E6EC',
  red: '#A3253C',
  redWash: '#FBE6E7',
  green: '#236148',
  mint: '#E2EFE7',
  amber: '#7B4D16',
  gold: '#FAEDCF',
  photo: '#271F26',
};
export const serif = Platform.select({ ios: 'Georgia', android: 'serif', default: 'Georgia' });
export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 24, gap: 14 },
  brand: { fontFamily: serif, color: colors.accent, fontSize: 19 },
  h1: { color: colors.ink, fontFamily: serif, fontSize: 38, lineHeight: 44 },
  h2: { color: colors.ink, fontFamily: serif, fontSize: 26, lineHeight: 32 },
  title: { fontSize: 16, color: colors.ink, fontWeight: '700' },
  body: { fontSize: 15, lineHeight: 22, color: colors.muted },
  meta: { fontSize: 13, color: colors.muted, lineHeight: 19 },
  error: {
    color: colors.red,
    backgroundColor: colors.redWash,
    padding: 12,
    borderRadius: 12,
    fontSize: 14,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  panel: {
    borderColor: colors.line,
    borderWidth: 1,
    backgroundColor: colors.surface,
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
  input: {
    backgroundColor: '#fff',
    color: colors.ink,
    borderColor: colors.line,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 46,
    borderRadius: 12,
  },
  label: { color: colors.ink, fontSize: 13, fontWeight: '600', marginBottom: 4 },
  empty: {
    borderColor: colors.line,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 12,
    padding: 16,
  },
});

export function Page({ children }: { children: ReactNode }) {
  return (
    <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
      {children}
    </SafeAreaView>
  );
}

export function Button({
  label,
  accessibilityLabel,
  onPress,
  appearance = 'outline',
  disabled = false,
  selected = false,
}: {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  appearance?: 'outline' | 'primary' | 'quiet' | 'yes' | 'maybe' | 'skip';
  disabled?: boolean;
  selected?: boolean;
}) {
  const background =
    appearance === 'primary'
      ? colors.accent
      : appearance === 'yes'
        ? colors.mint
        : appearance === 'maybe'
          ? colors.gold
          : appearance === 'skip'
            ? colors.redWash
            : selected
              ? colors.rose
              : colors.surface;
  const ink =
    appearance === 'primary'
      ? '#fff'
      : appearance === 'yes'
        ? colors.green
        : appearance === 'maybe'
          ? colors.amber
          : appearance === 'skip'
            ? colors.red
            : colors.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 46,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: appearance === 'quiet' ? 7 : 12,
        paddingVertical: 7,
        opacity: disabled ? 0.45 : pressed ? 0.73 : 1,
        borderRadius: 12,
        borderWidth: 1,
        borderColor:
          selected || appearance === 'primary'
            ? colors.accent
            : appearance === 'quiet'
              ? 'transparent'
              : colors.line,
        backgroundColor: appearance === 'quiet' ? 'transparent' : background,
      })}
    >
      <Text style={{ color: ink, fontSize: 14, fontWeight: '600', textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        style={styles.input}
        {...props}
      />
    </View>
  );
}

export function GoalCard({ count, goal, name }: { count: number; goal: number; name?: string }) {
  const status = goalStatus(count, goal);
  const tone = status.over ? colors.red : colors.accent;
  return (
    <View
      style={[
        styles.panel,
        {
          flex: 1,
          paddingVertical: 11,
          gap: 7,
          backgroundColor: status.over ? colors.redWash : colors.rose,
        },
      ]}
    >
      {!!name && <Text style={styles.meta}>{name}</Text>}
      <View style={styles.between}>
        <Text
          style={{
            color: status.over ? colors.red : colors.ink,
            fontSize: 28,
            fontWeight: '700',
            flexShrink: 1,
          }}
        >
          {count} <Text style={{ fontSize: 15, fontWeight: '600' }}>of {goal} kept</Text>
        </Text>
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.meta, status.over && { color: colors.red }]}
        >
          {status.text}
        </Text>
      </View>
      <ProgressBar value={count} total={goal} color={tone} />
    </View>
  );
}

export function ProgressBar({
  value,
  total,
  color = colors.accent,
}: {
  value: number;
  total: number;
  color?: string;
}) {
  const bounded = Math.min(value, total);
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: total, now: bounded, text: `${value} of ${total}` }}
      style={{ height: 5, backgroundColor: colors.line, borderRadius: 8, overflow: 'hidden' }}
    >
      <View
        style={{
          height: '100%',
          width: `${total > 0 ? (bounded / total) * 100 : 0}%`,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function Loading({ text }: { text: string }) {
  return (
    <View style={{ flex: 1, gap: 12, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator color={colors.accent} />
      <Text style={styles.body}>{text}</Text>
    </View>
  );
}

export function Banner({ text }: { text: string }) {
  return text ? (
    <Text accessibilityRole="alert" style={styles.error}>
      {text}
    </Text>
  ) : null;
}
