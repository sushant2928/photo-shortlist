import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image, type ImageSource } from 'expo-image';
import type { Choice } from '../../shared/domain.ts';
import { colors } from './ui.tsx';
import { swipeChoice } from './swipe.ts';

const useNativeDriver = Platform.OS !== 'web';
const touchSurface = {
  ...StyleSheet.absoluteFillObject,
  ...(Platform.OS === 'web' ? { touchAction: 'none' } : {}),
};

const actions = [
  { choice: 'skip', name: 'Skip', label: '← Skip', ink: colors.red, fill: colors.redWash },
  { choice: 'maybe', name: 'Maybe', label: '↑ Maybe', ink: colors.amber, fill: colors.gold },
  { choice: 'yes', name: 'Keep', label: 'Keep →', ink: colors.green, fill: colors.mint },
] as const;

type Source = ImageSource | string;

export function SwipePhoto({
  source,
  nextSource,
  description,
  decision,
  decide,
}: {
  source: Source;
  nextSource?: Source;
  description: string;
  decision?: Choice | null;
  decide: (choice: Choice) => void | Promise<void>;
}) {
  const [drag] = useState(() => new Animated.ValueXY());
  const [opacity] = useState(() => new Animated.Value(1));
  const [reduceMotion, setReduceMotion] = useState(false);
  const [hint, setHint] = useState<Choice | null>(null);
  const [movingOut, setMovingOut] = useState(false);
  const mounted = useRef(true);
  const committing = useRef(false);
  const start = useRef<{ x: number; y: number; time: number } | null>(null);
  const distance = useRef({ x: 0, y: 0 });
  const size = useRef({ width: 400, height: 600 });

  useEffect(() => {
    mounted.current = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted.current) setReduceMotion(enabled);
      })
      .catch(() => {});
    const changes = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted.current = false;
      changes.remove();
      drag.stopAnimation();
      opacity.stopAnimation();
    };
  }, [drag, opacity]);

  function resetGesture() {
    start.current = null;
    setHint(null);
    if (reduceMotion) {
      drag.setValue({ x: 0, y: 0 });
      return;
    }
    Animated.spring(drag, {
      toValue: { x: 0, y: 0 },
      stiffness: 420,
      damping: 34,
      mass: 0.8,
      useNativeDriver,
      isInteraction: false,
    }).start();
  }

  function choose(choice: Choice) {
    if (committing.current) return;
    start.current = null;
    committing.current = true;
    setMovingOut(true);
    setHint(choice);
    const finish = async () => {
      try {
        await decide(choice);
      } finally {
        if (mounted.current) {
          drag.setValue({ x: 0, y: 0 });
          opacity.setValue(1);
          setHint(null);
          setMovingOut(false);
          committing.current = false;
        }
      }
    };
    if (reduceMotion) {
      void finish();
      return;
    }
    const toValue = {
      x:
        choice === 'maybe'
          ? distance.current.x * 0.35
          : size.current.width * (choice === 'yes' ? 1.3 : -1.3),
      y: choice === 'maybe' ? -size.current.height * 1.15 : distance.current.y * 0.4,
    };
    Animated.parallel([
      Animated.timing(drag, {
        toValue,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 205,
        easing: Easing.in(Easing.quad),
        useNativeDriver,
      }),
    ]).start(({ finished }) => {
      if (finished && mounted.current) void finish();
    });
  }

  const hintAction = actions.find(({ choice }) => choice === hint);
  const rotation = useMemo(
    () =>
      drag.x.interpolate({
        inputRange: [-280, 0, 280],
        outputRange: ['-10deg', '0deg', '10deg'],
        extrapolate: 'clamp',
      }),
    [drag],
  );

  return (
    <>
      <View
        style={sheet.stage}
        onLayout={({ nativeEvent }) => {
          size.current = nativeEvent.layout;
        }}
      >
        {nextSource && (
          <View pointerEvents="none" style={sheet.next}>
            <Image
              source={nextSource}
              contentFit="contain"
              style={StyleSheet.absoluteFill}
              accessible={false}
            />
          </View>
        )}
        <Animated.View
          pointerEvents="none"
          style={[
            sheet.photo,
            { opacity, transform: [...drag.getTranslateTransform(), { rotate: rotation }] },
          ]}
        >
          <Image
            source={source}
            blurRadius={24}
            contentFit="cover"
            accessible={false}
            style={[StyleSheet.absoluteFill, { opacity: 0.32 }]}
          />
          <Image
            source={source}
            contentFit="contain"
            style={StyleSheet.absoluteFill}
            accessibilityLabel={description}
          />
          {hintAction && (
            <View
              style={[sheet.stamp, { backgroundColor: hintAction.fill, borderColor: hintAction.ink }]}
            >
              <Text style={{ color: hintAction.ink, fontWeight: '800', fontSize: 17 }}>
                {hintAction.label}
              </Text>
            </View>
          )}
        </Animated.View>
        <View
          collapsable={false}
          accessible={false}
          style={touchSurface}
          onStartShouldSetResponder={() => !committing.current}
          onResponderGrant={({ nativeEvent: e }) => {
            drag.stopAnimation();
            drag.setValue({ x: 0, y: 0 });
            distance.current = { x: 0, y: 0 };
            start.current = { x: e.pageX, y: e.pageY, time: Date.now() };
          }}
          onResponderMove={({ nativeEvent: e }) => {
            if (!start.current) return;
            if (e.touches.length > 1) {
              resetGesture();
              return;
            }
            const x = e.pageX - start.current.x;
            const y = e.pageY - start.current.y;
            distance.current = { x, y };
            setHint(swipeChoice(x, y, Date.now() - start.current.time));
            if (!reduceMotion) drag.setValue({ x: x * 0.92, y: y < 0 ? y * 0.86 : y * 0.24 });
          }}
          onResponderTerminationRequest={() => false}
          onResponderTerminate={resetGesture}
          onResponderRelease={({ nativeEvent: e }) => {
            const origin = start.current;
            if (!origin) return;
            const x = Number.isFinite(e.pageX) ? e.pageX - origin.x : distance.current.x;
            const y = Number.isFinite(e.pageY) ? e.pageY - origin.y : distance.current.y;
            const choice = swipeChoice(x, y, Date.now() - origin.time);
            if (choice) choose(choice);
            else resetGesture();
          }}
        />
      </View>
      <View style={sheet.controls}>
        {actions.map((action) => {
          const emphasis = hint === action.choice || (!hint && decision === action.choice);
          return (
            <Pressable
              key={action.choice}
              accessibilityRole="button"
              accessibilityLabel={action.name}
              accessibilityState={{ selected: decision === action.choice, disabled: movingOut }}
              disabled={movingOut}
              onPress={() => {
                distance.current = { x: 0, y: 0 };
                choose(action.choice);
              }}
              style={({ pressed }) => [
                sheet.control,
                { backgroundColor: action.fill, borderColor: emphasis ? action.ink : action.fill },
                pressed && sheet.pressed,
              ]}
            >
              <Text style={[sheet.controlText, { color: action.ink }]}>{action.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

const sheet = StyleSheet.create({
  stage: { flex: 1, minHeight: 132, marginBottom: 8 },
  photo: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.photo,
    borderRadius: 22,
    overflow: 'hidden',
  },
  next: {
    position: 'absolute',
    top: 12,
    left: 8,
    right: 8,
    bottom: -7,
    overflow: 'hidden',
    borderRadius: 20,
    backgroundColor: colors.photo,
    opacity: 0.68,
  },
  stamp: {
    position: 'absolute',
    top: 19,
    left: 16,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
  },
  controls: { flexDirection: 'row', gap: 8 },
  control: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    paddingHorizontal: 4,
    minHeight: 56,
    borderRadius: 15,
    borderWidth: 1,
  },
  controlText: { fontSize: 15, fontWeight: '800', textAlign: 'center' },
  pressed: { opacity: 0.72, transform: [{ scale: 0.97 }] },
});
