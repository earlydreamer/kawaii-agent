import { useEffect, useState } from 'react';
import { Animated, Easing } from 'react-native';

/**
 * 0 → 1을 끝없이 반복하는 native driver 값. 멈추거나 언마운트하면 애니메이션을 정리하고 0으로 되돌린다.
 * 왕복 움직임은 `wave`로 만든다. sequence로 왕복하면 반복마다 JS를 거쳐 끊길 수 있다.
 */
export function useLoop(active: boolean, duration: number): Animated.Value {
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!active) return undefined;
    const animation = Animated.loop(Animated.timing(value, { toValue: 1, duration, easing: Easing.linear, useNativeDriver: true, isInteraction: false }));
    animation.start();
    return () => { animation.stop(); value.setValue(0); };
  }, [active, duration, value]);
  return value;
}

const WAVE_STEPS = Array.from({ length: 17 }, (_, index) => index / 16);

/** 반복 값 한 주기를 from → to → from의 부드러운 왕복으로 바꾼다. 멈춘 값(0)은 from이다. */
export function wave(value: Animated.Value, from: number, to: number): Animated.AnimatedInterpolation<number> {
  return value.interpolate({
    inputRange: WAVE_STEPS,
    outputRange: WAVE_STEPS.map(step => from + (to - from) * (1 - Math.cos(2 * Math.PI * step)) / 2),
  });
}
