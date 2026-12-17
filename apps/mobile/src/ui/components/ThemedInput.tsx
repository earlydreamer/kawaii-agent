import { useState } from 'react';
import { TextInput, type TextInputProps } from 'react-native';
import { typography } from '../theme';
import { useAppTheme } from '../theme-context';

/** 모든 입력에 같은 글꼴과 포커스·커서 색을 적용한다. */
export function ThemedInput({ style, onFocus, onBlur, ...props }: TextInputProps) {
  const { palette } = useAppTheme();
  const [focused, setFocused] = useState(false);
  return <TextInput {...props}
    placeholderTextColor={props.placeholderTextColor ?? palette.ink2}
    cursorColor={props.cursorColor ?? palette.accent}
    selectionColor={props.selectionColor ?? palette.accent}
    underlineColorAndroid="transparent"
    onFocus={event => { setFocused(true); onFocus?.(event); }}
    onBlur={event => { setFocused(false); onBlur?.(event); }}
    style={[{ fontFamily: typography.body.fontFamily }, style, focused && { borderColor: palette.accent }]} />;
}
