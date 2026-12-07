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
  paper: '#fff9f5',
  surface: '#fffdfb',
  ink: '#2f232c',
  muted: '#685b63',
  accent: '#873d50',
  line: '#e9dcd9',
  rose: '#f8e7e8',
  red: '#a1273e',
  green: '#2f6555',
  mint: '#eaf2ec',
  amber: '#7b5325',
};
export const serif = Platform.select({ ios: 'Georgia', android: 'serif', default: 'Georgia' });
export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  scroll: { paddingHorizontal: 18, paddingTop: 9, paddingBottom: 24, gap: 15 },
  brand: { fontFamily: serif, color: colors.accent, fontSize: 19 },
  h1: { color: colors.ink, fontFamily: serif, fontSize: 40, lineHeight: 47 },
  h2: { color: colors.ink, fontFamily: serif, fontSize: 25, lineHeight: 30 },
  title: { fontSize: 16, color: colors.ink, fontWeight: '700' },
  body: { fontSize: 15, lineHeight: 22, color: colors.muted },
  meta: { fontSize: 13, color: colors.muted, lineHeight: 19 },
  error: { color: colors.red, backgroundColor: '#fff0ef', padding: 10, borderRadius: 8, fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  panel: {
    borderColor: colors.line,
    borderWidth: 1,
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: 14,
    gap: 10,
  },
  input: {
    backgroundColor: '#fff',
    color: colors.ink,
    borderColor: '#dacbce',
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 46,
    borderRadius: 8,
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
  onPress,
  appearance = 'outline',
  disabled = false,
  selected = false,
}: {
  label: string;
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
          ? '#fbefde'
          : appearance === 'skip'
            ? '#f0eaed'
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
          : colors.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 42,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: appearance === 'quiet' ? 7 : 12,
        paddingVertical: 7,
        opacity: disabled ? 0.45 : pressed ? 0.73 : 1,
        borderRadius: 8,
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
  return (
    <View
      style={[
        styles.panel,
        { flex: 1, paddingVertical: 9, gap: 2 },
        status.over && { backgroundColor: '#fff0ef' },
      ]}
    >
      {name && <Text style={styles.meta}>{name}</Text>}
      <Text style={{ color: status.over ? colors.red : colors.ink, fontSize: 24, fontWeight: '700' }}>
        {count} / {goal}
      </Text>
      <Text style={[styles.meta, status.over && { color: colors.red }]}>{status.text}</Text>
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
