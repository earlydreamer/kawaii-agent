import { useEffect, useState } from 'react';
import { Animated, Easing, Image, StyleSheet, View } from 'react-native';
import type { Face } from '../character';
import { faceImage } from '../character-images';
import { spacing, surfaces, type Palette } from '../theme';
import { useAppTheme } from '../theme-context';
import { faceTone, StatePill } from './Primitives';
import { useLoop, wave } from './use-loop';

const FLOAT_MS = 6000;
// 표정별 반복 동작의 주기. 없는 표정은 부양만 한다.
const ACT_MS: Partial<Record<Face, number>> = { thinking: 3400, speaking: 1200, working: 3000, awaiting: 2000 };
const isError = (face: Face) => face === 'error' || face === 'tool-error';
const isCheer = (face: Face) => face === 'done' || face === 'ok' || face === 'greeting';

function auraColors(palette: Palette, face: Face): { a: string; b: string; glow: string } {
  if (face === 'awaiting') return { a: palette.warnSoft, b: palette.warnSoft, glow: palette.warnSoft };
  if (isError(face)) return { a: palette.errorSoft, b: palette.errorSoft, glow: palette.errorSoft };
  return { a: palette.auraA, b: palette.auraB, glow: palette.accentGlow };
}

/** 표정이 바뀌어 들어올 때 한 번만 0 → 1로 재생한다. 양 끝 모두 정지 자세다. */
function useEntrance(face: Face, still: boolean): Animated.Value {
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (still || !(isError(face) || isCheer(face))) return undefined;
    const animation = Animated.timing(value, { toValue: 1, duration: isError(face) ? 600 : 700, easing: Easing.linear, useNativeDriver: true });
    animation.start();
    return () => { animation.stop(); value.setValue(0); };
  }, [face, still, value]);
  return value;
}

const SOFT_RINGS = Array.from({ length: 12 }, (_, index) => 1 - index * 0.07);

/** 방사형 그라데이션 대신 옅은 동심원을 겹쳐 가장자리를 흐린다. */
function SoftDisc({ size, color }: { size: number; color: string }) {
  return <View style={{ width: size, height: size }}>
    {SOFT_RINGS.map(ratio => {
      const diameter = size * ratio;
      return <View key={ratio} style={{ position: 'absolute', left: (size - diameter) / 2, top: (size - diameter) / 2,
        width: diameter, height: diameter, borderRadius: diameter / 2, backgroundColor: color, opacity: 0.16 }} />;
    })}
  </View>;
}

// 무대: 이중 오라와 글로우 위에 표정 PNG가 떠 있고, 상태별 움직임과 상태 필을 보인다. compact는 대화 화면 위쪽의 작은 가로 배치다.
export function CharacterStage({ face, line, compact }: { face: Face; line: string; compact?: boolean }) {
  return compact ? <CompactStage face={face} line={line} /> : <HeroStage face={face} line={line} />;
}

function CompactStage({ face, line }: { face: Face; line: string }) {
  const { palette } = useAppTheme();
  const aura = auraColors(palette, face);
  return <View style={styles.compactStage}>
    <View style={[styles.compactFrame, { backgroundColor: aura.a, borderColor: face === 'awaiting' ? palette.warn : palette.hairline },
      face === 'awaiting' && styles.compactAwaiting]}>
      <Image source={faceImage[face]} style={styles.compactImage} resizeMode="contain" />
    </View>
    <StatePill tone={faceTone(face)} label={line} style={styles.pill} />
  </View>;
}

function HeroStage({ face, line }: { face: Face; line: string }) {
  const { palette, theme, reduceMotion } = useAppTheme();
  const float = useLoop(!reduceMotion, FLOAT_MS);
  const act = useLoop(!reduceMotion && ACT_MS[face] !== undefined, ACT_MS[face] ?? FLOAT_MS);
  const entrance = useEntrance(face, reduceMotion);
  const aura = auraColors(palette, face);
  const speaking = face === 'speaking';
  const body = [
    { translateY: speaking ? wave(act, 0, -6) : wave(float, 0, -5) },
    ...(isError(face) ? [{ translateX: entrance.interpolate({ inputRange: [0, 0.15, 0.35, 0.55, 0.75, 1], outputRange: [0, -7, 6, -4, 2, 0] }) }] : []),
    ...(isCheer(face) ? [
      { translateY: entrance.interpolate({ inputRange: [0, 0.4, 0.74, 0.88, 1], outputRange: [0, -14, 2, -2, 0] }) },
      { scale: entrance.interpolate({ inputRange: [0, 0.4, 0.74, 1], outputRange: [1, 1.05, 0.98, 1] }) },
    ] : []),
    ...(speaking ? [{ scale: wave(act, 1, 1.025) }] : []),
    ...(face === 'thinking' ? [{ rotate: act.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: ['-1.8deg', '0deg', '1.8deg', '0deg', '-1.8deg'] }) }] : []),
  ];

  return <View style={styles.stage}>
    <View style={styles.hero}>
      <Animated.View style={[styles.auraA, { transform: [{ scale: wave(float, 1, 1.05) }] }]}><SoftDisc size={AURA_A} color={aura.a} /></Animated.View>
      <Animated.View style={[styles.auraB, { transform: [{ scale: wave(float, 1.05, 1) }] }]}><SoftDisc size={AURA_B} color={aura.b} /></Animated.View>
      <View style={styles.glow}><SoftDisc size={GLOW} color={aura.glow} /></View>
      <Animated.View style={[styles.shadow, { opacity: wave(float, 1, 0.7), transform: [{ scaleX: wave(float, 1, 0.92) }, { scaleY: 0.13 }] }]}>
        <SoftDisc size={SHADOW} color={surfaces[theme].avatarShadow} />
      </Animated.View>
      <Animated.View style={[styles.imageFrame, { transform: body }]}>
        <Image source={faceImage[face]} style={styles.image} resizeMode="contain" />
      </Animated.View>
      {face === 'working' && <Animated.View pointerEvents="none"
        style={[styles.orbit, { transform: [{ rotate: act.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]}>
        {[0, 120, 240].map(angle => <View key={angle} style={[styles.particle, { backgroundColor: palette.accent, transform: [{ rotate: `${angle}deg` }, { translateY: -ORBIT / 2 }] }]} />)}
      </Animated.View>}
      {face === 'awaiting' && <Animated.View pointerEvents="none"
        style={[styles.ring, { borderColor: palette.warn, opacity: wave(act, 0.65, 0.2), transform: [{ scale: wave(act, 1, 1.07) }] }]} />}
    </View>
    <StatePill tone={faceTone(face)} label={line} style={styles.pill} />
  </View>;
}

const HERO_WIDTH = 256;
const HERO_HEIGHT = 224;
const AURA_A = 220;
const AURA_B = 184;
const GLOW = 160;
const ORBIT = 200;
const RING = 200;
const SHADOW = 136;
const IMAGE = 176;
/** 무대 가운데에서 (dx, dy)만큼 옮긴 정사각 영역의 위치. */
const centered = (size: number, dx = 0, dy = 0) => ({
  position: 'absolute' as const, width: size, height: size, left: (HERO_WIDTH - size) / 2 + dx, top: (HERO_HEIGHT - size) / 2 + dy,
});

const styles = StyleSheet.create({
  stage: { alignItems: 'center', gap: spacing.md },
  hero: { width: HERO_WIDTH, height: HERO_HEIGHT },
  auraA: centered(AURA_A, -8, -2),
  auraB: centered(AURA_B, 30, 16),
  glow: centered(GLOW),
  // 원을 납작하게 눌러 발밑 타원 그림자로 쓴다.
  shadow: centered(SHADOW, 0, 84),
  imageFrame: centered(IMAGE, 0, 2),
  image: { width: IMAGE, height: IMAGE },
  orbit: centered(ORBIT),
  particle: { position: 'absolute', left: ORBIT / 2 - 3.5, top: ORBIT / 2 - 3.5, width: 7, height: 7, borderRadius: 3.5 },
  ring: { ...centered(RING), borderWidth: 2, borderRadius: RING / 2 },
  pill: { alignSelf: 'center' },
  compactStage: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  compactFrame: { width: 48, height: 48, borderRadius: 24, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  compactAwaiting: { borderWidth: 2 },
  compactImage: { width: 40, height: 40 },
});
