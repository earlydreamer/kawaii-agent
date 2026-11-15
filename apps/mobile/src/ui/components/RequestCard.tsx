import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native';
import { approvalLabel, type ApprovalChoice } from '../../core/requests/server-request';
import type { RequestView } from '../../core/sessions/session-registry';
import { toUserMessage } from '../error-message';
import { palettes, themeFor, typography } from '../theme';

const NO_COMMAND = '세부 명령은 Hermes가 제공하지 않았어.';
const STALE_TEXT = '다시 확인 중이야.';
const MORE_DESCRIPTION: Partial<Record<ApprovalChoice, string>> = {
  session: '같은 종류 명령은 이 세션에서 다시 묻지 않아',
  always: '프로필 설정에 저장돼 재시작 뒤에도 유지돼',
};

const labelOf = (choice: ApprovalChoice) => (choice === 'always' ? `${approvalLabel.always}…` : approvalLabel[choice]);

interface Props {
  request: RequestView;
  /** 부제에 쓰는 세션 이름. 모르면 `알 수 없는 세션`이다. */
  sessionName: string;
  respondApproval(wireId: string, choice: ApprovalChoice): Promise<void>;
  respondClarify(wireId: string, answers: Record<string, string>): Promise<void>;
}

// 허용·질문 요청 한 건. 선택한 답·전송 중·오류는 이 카드의 로컬 상태이며 wireId가 바뀌면 지운다.
export function RequestCard({ request, sessionName, respondApproval, respondClarify }: Props) {
  const palette = palettes[themeFor(useColorScheme())];
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);
  useEffect(() => { setAnswers({}); setBusy(false); setError(''); setMore(false); }, [request.wireId]);

  const locked = busy || request.sending || request.stale;
  const isApproval = request.kind === 'approval';

  const run = async (operation: () => Promise<void>) => {
    if (locked) return;
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (failure) { setError(toUserMessage(failure)); }
    finally { setBusy(false); }
  };

  const toggleChoice = (qid: string, choice: string, multi: boolean) => {
    setAnswers(previous => {
      if (!multi) return { ...previous, [qid]: choice };
      const lines = (previous[qid] ?? '').split('\n').filter(Boolean);
      const next = lines.includes(choice) ? lines.filter(line => line !== choice) : [...lines, choice];
      return { ...previous, [qid]: next.join('\n') };
    });
  };

  const button = (label: string, onPress: () => void, kind: 'primary' | 'quiet' | 'outline', extra?: { description?: string; expanded?: boolean }) =>
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: locked, ...(extra?.expanded !== undefined ? { expanded: extra.expanded } : {}) }}
      disabled={locked} onPress={onPress}
      style={[styles.button,
        kind === 'primary' ? { backgroundColor: palette.accentFill, borderColor: palette.accentFill } : { backgroundColor: palette.surface1, borderColor: palette.surface2 },
        locked && styles.disabled]}>
      <Text style={[typography.secondary, { color: kind === 'primary' ? palette.surface3 : kind === 'quiet' ? palette.ink2 : palette.accentText }]}>{label}</Text>
    </Pressable>;

  const choose = (choice: ApprovalChoice) => void run(() => respondApproval(request.wireId, choice));
  const has = (choice: ApprovalChoice) => request.choices.includes(choice);
  const extras = (['session', 'always'] as const).filter(has);

  return <View style={[styles.card, { backgroundColor: palette.surface3, borderColor: palette.surface2 }]}>
    {!!error && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{error}</Text>}
    <Text style={[typography.body, { color: palette.ink1 }]}>{isApproval ? '명령 실행을 허용할까?' : '질문에 답해줄래?'}</Text>
    <Text style={[typography.caption, { color: palette.ink3 }]}>{`'${sessionName}' 세션의 ${isApproval ? '명령' : '질문'}`}</Text>
    {request.stale && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.warn }]}>{STALE_TEXT}</Text>}

    {isApproval
      ? <>
        {request.command
          ? <View style={[styles.command, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
            <Text selectable style={[styles.mono, { color: palette.ink1 }]}>{request.command}</Text>
          </View>
          : <Text style={[typography.secondary, { color: palette.ink3 }]}>{NO_COMMAND}</Text>}
        {!!request.description && <Text style={[typography.secondary, { color: palette.ink2 }]}>{request.description}</Text>}
        {more && extras.map(choice => <View key={choice} style={styles.extra}>
          {button(labelOf(choice), () => choose(choice), 'outline')}
          <Text style={[typography.caption, { color: palette.ink3 }]}>{MORE_DESCRIPTION[choice]}</Text>
        </View>)}
        <View style={styles.row}>
          {has('deny') && button(approvalLabel.deny, () => choose('deny'), 'quiet')}
          <View style={styles.spacer} />
          {extras.length > 0 && button('다른 선택', () => setMore(value => !value), 'outline', { expanded: more })}
          {has('once') && button(approvalLabel.once, () => choose('once'), 'primary')}
        </View>
      </>
      : <>
        {request.questions.map(question => {
          const answer = answers[question.qid] ?? '';
          const picked = question.multiSelect ? answer.split('\n').filter(Boolean) : [answer];
          return <View key={question.qid} style={styles.question}>
            <Text style={[typography.body, { color: palette.ink1 }]}>{question.question}</Text>
            {question.answer !== undefined
              ? <Text style={[typography.secondary, { color: palette.ink2 }]}>{`확정된 답변: ${question.answer === null ? '건너뜀' : question.answer}`}</Text>
              : <>
                {question.choices.length > 0 && <View style={styles.chips}>
                  {question.choices.map(choice => {
                    const on = picked.includes(choice);
                    return <Pressable key={choice} accessibilityRole={question.multiSelect ? 'checkbox' : 'radio'} accessibilityLabel={choice}
                      accessibilityState={{ selected: on, checked: on, disabled: locked }} disabled={locked}
                      onPress={() => toggleChoice(question.qid, choice, question.multiSelect)}
                      style={[styles.chip, { backgroundColor: on ? palette.accentTint : palette.surface1, borderColor: on ? palette.accent : palette.surface2 }, locked && styles.disabled]}>
                      <Text style={[typography.secondary, { color: on ? palette.accentText : palette.ink1 }]}>{choice}</Text>
                    </Pressable>;
                  })}
                </View>}
                <TextInput accessibilityLabel={`${question.question} 답변 입력`} value={answer} editable={!locked}
                  multiline={question.multiSelect}
                  onChangeText={value => setAnswers(previous => ({ ...previous, [question.qid]: value }))}
                  placeholder="직접 입력" placeholderTextColor={palette.ink3}
                  style={[styles.input, { color: palette.ink1, backgroundColor: palette.canvas, borderColor: palette.surface2 }]} />
              </>}
          </View>;
        })}
        <View style={styles.row}>
          <View style={styles.spacer} />
          {button('답변 보내기', () => void run(() => respondClarify(request.wireId, answers)), 'primary')}
        </View>
      </>}
  </View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  command: { borderWidth: 1, borderRadius: 8, padding: 10 },
  mono: { fontFamily: Platform.select({ android: 'monospace', ios: 'Menlo' }), fontSize: 13, lineHeight: 19 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  spacer: { flexGrow: 1 },
  extra: { gap: 4, alignItems: 'flex-start' },
  button: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  question: { gap: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16, minHeight: 44, maxHeight: 120 },
  disabled: { opacity: 0.5 },
});
