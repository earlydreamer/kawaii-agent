import { useState } from 'react';
import { StyleSheet, TextInput, type TextInputProps } from 'react-native';
import { radii, typography } from '../theme';
import { useAppTheme } from '../theme-context';

interface Props extends TextInputProps {
  /** 컴포저·검색처럼 바깥 컨테이너가 면과 보더를 그릴 때 쓴다. 포커스 표시도 컨테이너가 맡는다. */
  bare?: boolean;
}

/** 모든 입력에 같은 글꼴·면·포커스·비활성 표시를 적용한다. */
export function ThemedInput({ style, onFocus, onBlur, bare = false, ...props }: Props) {
  const { palette } = useAppTheme();
  const [focused, setFocused] = useState(false);
  return <TextInput {...props}
    placeholderTextColor={props.placeholderTextColor ?? palette.ink3}
    cursorColor={props.cursorColor ?? palette.accent}
    selectionColor={props.selectionColor ?? palette.accent}
    underlineColorAndroid="transparent"
    onFocus={event => { setFocused(true); onFocus?.(event); }}
    onBlur={event => { setFocused(false); onBlur?.(event); }}
    style={[styles.input, { color: palette.ink1 }, !bare && [styles.framed, { backgroundColor: palette.surface1, borderColor: palette.hairline }],
      style, !bare && focused && { borderColor: palette.accent }, props.editable === false && styles.disabled]} />;
}

const styles = StyleSheet.create({
  // Android 한 줄 입력은 lineHeight를 주면 글자가 세로로 어긋나 크기와 글꼴만 본문에 맞춘다.
  input: { fontFamily: typography.body.fontFamily, fontSize: typography.body.fontSize, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10 },
  framed: { borderWidth: 1, borderRadius: radii.sm },
  disabled: { opacity: 0.55 },
});
