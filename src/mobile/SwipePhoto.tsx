import { useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, Text, View } from 'react-native';
import { Image, type ImageSource } from 'expo-image';
import type { Choice } from '../../shared/domain.ts';
import { Button, colors, styles } from './ui.tsx';
import { swipeChoice } from './swipe.ts';

const touchSurface = {
  ...StyleSheet.absoluteFillObject,
  ...(Platform.OS === 'web' ? { touchAction: 'none' } : {}),
};

const actions = [
  { choice: 'skip', label: '← Skip' },
  { choice: 'maybe', label: '↑ Maybe' },
  { choice: 'yes', label: 'Keep →' },
] as const;

export function SwipePhoto({
  source,
  description,
  decide,
}: {
  source: ImageSource | string;
  description: string;
  decide: (choice: Choice) => void;
}) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef(new Animated.ValueXY()).current;
  const [hint, setHint] = useState<Choice | null>(null);
  function reset() {
    start.current = null;
    drag.setValue({ x: 0, y: 0 });
    setHint(null);
  }
  return (
    <>
      <View style={card.frame}>
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { transform: drag.getTranslateTransform() }]}
        >
          <Image
            source={source}
            contentFit="contain"
            style={StyleSheet.absoluteFill}
            accessibilityLabel={description}
          />
        </Animated.View>
        {hint && (
          <Text pointerEvents="none" style={card.hint}>
            {actions.find((a) => a.choice === hint)?.label}
          </Text>
        )}
        <View
          collapsable={false}
          accessible={false}
          style={touchSurface}
          onStartShouldSetResponder={() => true}
          onResponderGrant={({ nativeEvent: e }) => {
            start.current = { x: e.pageX, y: e.pageY };
          }}
          onResponderMove={({ nativeEvent: e }) => {
            if (!start.current) return;
            if (e.touches.length > 1) {
              reset();
              return;
            }
            const dx = e.pageX - start.current.x,
              dy = e.pageY - start.current.y;
            drag.setValue({ x: dx * 0.35, y: dy * 0.35 });
            setHint(swipeChoice(dx, dy));
          }}
          onResponderTerminationRequest={() => false}
          onResponderTerminate={reset}
          onResponderRelease={({ nativeEvent: e }) => {
            const origin = start.current;
            reset();
            if (!origin) return;
            const choice = swipeChoice(e.pageX - origin.x, e.pageY - origin.y);
            if (choice) decide(choice);
          }}
        />
      </View>
      <Text style={[styles.meta, { textAlign: 'center' }]}>Swipe the photo or tap a choice</Text>
      <View style={styles.row}>
        {actions.map((a) => (
          <View key={a.choice} style={{ flex: 1 }}>
            <Button label={a.label} appearance={a.choice} onPress={() => decide(a.choice)} />
          </View>
        ))}
      </View>
    </>
  );
}

const card = StyleSheet.create({
  frame: { flex: 1, minHeight: 96, backgroundColor: '#30252a', borderRadius: 18, overflow: 'hidden' },
  hint: {
    position: 'absolute',
    top: 15,
    alignSelf: 'center',
    backgroundColor: colors.paper,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 18,
    fontWeight: '700',
    color: colors.ink,
  },
});
