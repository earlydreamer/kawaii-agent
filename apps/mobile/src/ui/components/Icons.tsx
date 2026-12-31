import { Fragment, type ReactNode } from 'react';
import { Animated, StyleSheet, View, type ViewStyle } from 'react-native';
import { useAppTheme } from '../theme-context';
import { useLoop } from './use-loop';

// SVG 패키지 없이 View 도형만으로 그리는 선 아이콘이다. 좌표는 모두 24×24 격자 기준이다.
// 뜻은 항상 옆의 글자나 버튼의 accessibilityLabel이 전하므로 아이콘은 접근성 트리에서 뺀다.
const GRID = 24;

export interface IconProps {
  color: string;
  size?: number;
  /** 24 격자 기준 선 두께. */
  strokeWidth?: number;
}

function pen({ color, size = 20, strokeWidth = 2 }: IconProps) {
  const k = size / GRID;
  const stroke = Math.max(1.5, strokeWidth * k);
  return {
    line(x1: number, y1: number, x2: number, y2: number, width = strokeWidth) {
      const stroke = Math.max(1.5, width * k);
      const length = Math.hypot(x2 - x1, y2 - y1) * k + stroke;
      return <View style={{
        position: 'absolute', left: ((x1 + x2) / 2) * k - length / 2, top: ((y1 + y2) / 2) * k - stroke / 2,
        width: length, height: stroke, borderRadius: stroke / 2, backgroundColor: color,
        transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
      }} />;
    },
    box(x: number, y: number, width: number, height: number, radius: number, style?: ViewStyle) {
      return <View style={[{
        position: 'absolute', left: x * k, top: y * k, width: width * k, height: height * k,
        borderRadius: radius * k, borderWidth: stroke, borderColor: color,
      }, style]} />;
    },
    /** 선의 중심이 지나는 좌표로 그리는 둥근 사각형. line과 이어 붙여도 두께만큼 어긋나지 않는다. */
    rect(x1: number, y1: number, x2: number, y2: number, radius: number, style?: ViewStyle) {
      return <View style={[{
        position: 'absolute', left: x1 * k - stroke / 2, top: y1 * k - stroke / 2, width: (x2 - x1) * k + stroke, height: (y2 - y1) * k + stroke,
        borderRadius: radius * k + stroke / 2, borderWidth: stroke, borderColor: color,
      }, style]} />;
    },
    /** 원의 아래쪽 90도만 남긴 호. 끝은 점으로 둥글게 마감한다. */
    smile(cx: number, cy: number, radius: number) {
      const end = radius * k * Math.SQRT1_2;
      const cap = (side: number) => <View style={{ position: 'absolute', left: cx * k + side * end - stroke / 2, top: cy * k + end - stroke / 2, width: stroke, height: stroke, borderRadius: stroke / 2, backgroundColor: color }} />;
      return <>
        <View style={{ position: 'absolute', left: (cx - radius) * k - stroke / 2, top: (cy - radius) * k - stroke / 2, width: radius * 2 * k + stroke, height: radius * 2 * k + stroke,
          borderRadius: radius * k + stroke / 2, borderWidth: stroke, borderColor: 'transparent', borderBottomColor: color }} />
        {cap(-1)}{cap(1)}
      </>;
    },
    dot(cx: number, cy: number, radius: number) {
      return <View style={{
        position: 'absolute', left: (cx - radius) * k, top: (cy - radius) * k, width: radius * 2 * k, height: radius * 2 * k,
        borderRadius: radius * k, backgroundColor: color,
      }} />;
    },
  };
}

function Frame({ size = 20, children }: { size?: number; children: ReactNode }) {
  return <View accessible={false} importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ width: size, height: size }}>
    {children}
  </View>;
}

export function CheckIcon(props: IconProps) {
  const { line } = pen(props);
  return <Frame size={props.size}>{line(5, 12.5, 10, 17.5)}{line(10, 17.5, 19, 7)}</Frame>;
}

export function CloseIcon(props: IconProps) {
  const { line } = pen(props);
  return <Frame size={props.size}>{line(6, 6, 18, 18)}{line(18, 6, 6, 18)}</Frame>;
}

export function PlusIcon(props: IconProps) {
  const { line } = pen(props);
  return <Frame size={props.size}>{line(12, 5, 12, 19)}{line(5, 12, 19, 12)}</Frame>;
}

export function ChevronIcon({ direction, size = 16, ...props }: IconProps & { direction: 'up' | 'down' | 'right' }) {
  const { line } = pen({ size, ...props });
  return <Frame size={size}>
    {direction === 'down' ? <>{line(6, 9, 12, 15)}{line(12, 15, 18, 9)}</>
      : direction === 'up' ? <>{line(6, 15, 12, 9)}{line(12, 9, 18, 15)}</>
        : <>{line(9, 6, 15, 12)}{line(15, 12, 9, 18)}</>}
  </Frame>;
}

export function SendIcon(props: IconProps) {
  const { line } = pen(props);
  return <Frame size={props.size}>{line(12, 19, 12, 5)}{line(5.5, 11.5, 12, 5)}{line(12, 5, 18.5, 11.5)}</Frame>;
}

export function StopIcon(props: IconProps) {
  const { box } = pen(props);
  return <Frame size={props.size}>{box(6, 6, 12, 12, 2.5, { backgroundColor: props.color })}</Frame>;
}

export function SearchIcon(props: IconProps) {
  const { box, line } = pen(props);
  return <Frame size={props.size}>{box(4, 4, 13, 13, 6.5)}{line(15.5, 15.5, 20, 20)}</Frame>;
}

export function DocumentIcon(props: IconProps) {
  const { line, rect } = pen(props);
  // 접힌 오른쪽 위 모서리만 비우도록 왼쪽과 오른쪽 아래를 나눠 그린다.
  return <Frame size={props.size}>
    {rect(5.5, 3.5, 13.5, 20.5, 2, { borderRightWidth: 0, borderTopRightRadius: 0, borderBottomRightRadius: 0 })}
    {rect(12, 8.5, 18.5, 20.5, 2, { borderLeftWidth: 0, borderTopWidth: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0, borderBottomLeftRadius: 0 })}
    {line(13.5, 3.5, 18.5, 8.5)}{line(13.5, 3.5, 13.5, 8.5)}{line(13.5, 8.5, 18.5, 8.5)}
    {line(9, 13, 15, 13)}{line(9, 16.7, 13, 16.7)}
  </Frame>;
}

export function ImageIcon(props: IconProps) {
  const { box, dot, line } = pen(props);
  return <Frame size={props.size}>
    {box(3, 4, 18, 16, 3)}{dot(8.5, 9.5, 1.6)}
    {line(5, 18, 10, 13)}{line(10, 13, 14, 17)}{line(13, 16, 16, 13)}{line(16, 13, 20, 17)}
  </Frame>;
}

export function CameraIcon(props: IconProps) {
  const { rect, line } = pen(props);
  return <Frame size={props.size}>
    {rect(3, 7.5, 21, 19.5, 2.5)}{rect(8.7, 10.2, 15.3, 16.8, 3.3)}
    {line(8, 7.5, 9.5, 4.5)}{line(9.5, 4.5, 14.5, 4.5)}{line(14.5, 4.5, 16, 7.5)}
  </Frame>;
}

export function AlertIcon(props: IconProps) {
  const { box, dot, line } = pen(props);
  return <Frame size={props.size}>{box(2.5, 2.5, 19, 19, 9.5)}{line(12, 7.5, 12, 12.5)}{dot(12, 16.3, 1.3)}</Frame>;
}

export function PinIcon(props: IconProps) {
  const { line } = pen(props);
  return <Frame size={props.size}>
    {line(8, 4, 16, 4)}{line(9.5, 4, 9.5, 10)}{line(14.5, 4, 14.5, 10)}
    {line(9.5, 10, 7, 14.5)}{line(14.5, 10, 17, 14.5)}{line(7, 14.5, 17, 14.5)}{line(12, 14.5, 12, 21)}
  </Frame>;
}

/** 진행·성공·실패 어느 쪽도 아닌 상태의 점. */
export function DotIcon(props: IconProps) {
  const { dot } = pen(props);
  return <Frame size={props.size}>{dot(12, 12, 3.5)}</Frame>;
}

/** 진행 중. 동작 줄이기에서는 돌지 않는 링으로 남는다. */
export function SpinnerIcon(props: IconProps) {
  const { reduceMotion } = useAppTheme();
  const turn = useLoop(!reduceMotion, 900);
  const { box } = pen(props);
  return <Frame size={props.size}>
    {box(3, 3, 18, 18, 9, { opacity: 0.25 })}
    <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]}>
      {box(3, 3, 18, 18, 9, { borderColor: 'transparent', borderTopColor: props.color })}
    </Animated.View>
  </Frame>;
}

/** 머리핀을 꽂은 샬럿 얼굴. */
export function CharlotteIcon(props: IconProps) {
  const { rect, dot, line, smile } = pen(props);
  return <Frame size={props.size}>
    {rect(3.5, 3.5, 20.5, 20.5, 8.5)}{line(14, 7, 16.8, 8.6)}
    {dot(9, 11.5, 1.25)}{dot(15, 11.5, 1.25)}{smile(12, 12, 4)}
  </Frame>;
}

/** 대화함을 뜻하는 말풍선. */
export function InboxIcon(props: IconProps) {
  const { rect, line } = pen(props);
  return <Frame size={props.size}>
    {rect(3.5, 4, 20.5, 17, 4)}{line(8, 17, 8, 20.5)}{line(8, 20.5, 12, 17)}
    {line(8, 8.7, 16, 8.7)}{line(8, 12.3, 13, 12.3)}
  </Frame>;
}

export function ActivityIcon(props: IconProps) {
  const { line } = pen(props);
  return <Frame size={props.size}>
    {line(3, 12, 7, 12)}{line(7, 12, 10, 5)}{line(10, 5, 14, 19)}{line(14, 19, 17, 12)}{line(17, 12, 21, 12)}
  </Frame>;
}

const GEAR_TEETH = Array.from({ length: 8 }, (_, index) => index * Math.PI / 4);

/** 데스크톱 더보기 메뉴와 같은, 면을 채우고 가운데를 비운 톱니바퀴. */
export function SettingsIcon(props: IconProps) {
  const { box, line } = pen(props);
  const k = (props.size ?? 20) / GRID;
  return <Frame size={props.size}>
    {box(3.7, 3.7, 16.6, 16.6, 8.3, { borderWidth: 4.2 * k })}
    {GEAR_TEETH.map(angle => <Fragment key={angle}>
      {line(12 + 7 * Math.cos(angle), 12 + 7 * Math.sin(angle), 12 + 9 * Math.cos(angle), 12 + 9 * Math.sin(angle), 3.8)}
    </Fragment>)}
  </Frame>;
}
