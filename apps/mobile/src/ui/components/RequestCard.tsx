import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { approvalLabel, type ApprovalChoice } from '../../core/requests/server-request';
import { approvalCopy, approvalTargetRows } from '../../core/requests/approval-target';
import {
  getMobileScheduleSelectionsSnapshot,
  readMobileScheduleSelection,
  subscribeMobileScheduleSelections,
  toggleMobileScheduleJob,
} from '../../core/requests/schedule-selection';
import type { RequestView } from '../../core/sessions/session-registry';
import { toUserMessage } from '../error-message';
import { accentForeground, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { ThemedInput } from './ThemedInput';

const NO_COMMAND = '세부 명령은 Hermes가 제공하지 않았어요.';
const STALE_TEXT = '다시 확인 중이에요.';
const MORE_DESCRIPTION: Partial<Record<ApprovalChoice, string>> = {
  session: '같은 종류 명령은 이 세션에서 다시 묻지 않아요',
  always: '프로필 설정에 저장돼 재시작 뒤에도 유지돼요',
};
// 폴더·사이트 카드에서 once는 샌드박스를 끌 때까지, always는 규칙 저장이다(공식 v0.23.4 계약, 데스크톱 카드와 같은 문구).
const TARGET_MORE_DESCRIPTION: Partial<Record<ApprovalChoice, string>> = {
  session: '이 세션에서는 다시 묻지 않아요',
  always: '규칙으로 저장돼 샌드박스를 다시 켜도 유지돼요',
};
// 예약 카드의 session·always는 앞으로 Hermes가 제안하는 새 예약 생성 승인을 생략한다(공식 v1.1.2 계약, 데스크톱 카드와 같은 문구).
const SCHEDULE_MORE_LABEL: Partial<Record<ApprovalChoice, string>> = {
  session: '이 대화 동안 허용',
  always: '새 예약 항상 허용…',
};
const SCHEDULE_MORE_DESCRIPTION: Partial<Record<ApprovalChoice, string>> = {
  session: '이 대화에서는 Hermes가 제안하는 새 예약 작업을 다시 묻지 않고 저장해요',
  always: '나에게만 알리는 새 예약은 묻지 않고 저장해요. 외부 게시와 기존 예약 변경은 계속 물어요.',
};
const SCHEDULE_ALWAYS_TITLE = '새 예약 작업을 항상 허용할까요?';
const SCHEDULE_ALWAYS_DESCRIPTION = 'Hermes가 제안하는 작업 중 나에게만 메시지를 보내는 새 예약은 앞으로 묻지 않고 저장해요. 다른 곳으로 게시하는 작업과 기존 예약 변경은 계속 물어요. 다시 확인을 받으려면 config.yaml의 command_allowlist에서 cron_create를 제거하세요.';

// 첫 탭 직후 다음 요청이 같은 자리에 그려질 수 있어, 새로 나타난 카드는 잠깐 눌림을 무시해 연속 탭이 다음 요청에 닿지 않게 한다.
const DOUBLE_TAP_GUARD_MS = 600;
/** 같은 목록의 카드가 공유하는 잠금 시각(ms)이다. 한 카드가 응답을 보내면 목록 전체가 잠깐 눌림을 무시한다. */
export type TapLock = { current: number };
export function useTapLock(): TapLock { return useRef(0); }
const COMMAND_MAX_HEIGHT = 19 * 5 + 20;

const labelOf = (choice: ApprovalChoice) => (choice === 'always' ? `${approvalLabel.always}…` : approvalLabel[choice]);

interface Props {
  request: RequestView;
  /** 부제에 쓰는 세션 이름. `sessionDisplayName`이 정한 값이다. */
  sessionName: string;
  respondApproval(wireId: string, choice: ApprovalChoice, include?: number[]): Promise<void>;
  respondClarify(wireId: string, answers: Record<string, string>): Promise<void>;
  /** 있으면 본문만 이 높이까지 스크롤하고 버튼 행은 아래에 고정한다. */
  maxBodyHeight?: number;
  /** 같은 목록의 카드들이 함께 쓰는 잠금. 응답이 성공하면 이 카드가 걸고, 다음 카드가 위로 올라와도 연속 탭이 닿지 않게 한다. */
  lock?: TapLock;
}

// 허용·질문 요청 한 건. 선택한 답·전송 중·오류는 이 카드의 로컬 상태이며 wireId가 바뀌면 지운다.
export function RequestCard({ request, sessionName, respondApproval, respondClarify, maxBodyHeight, lock }: Props) {
  const { palette, theme } = useAppTheme();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);
  const [confirmAlways, setConfirmAlways] = useState(false);
  const selectionSnapshot = useSyncExternalStore(subscribeMobileScheduleSelections, getMobileScheduleSelectionsSnapshot);
  const readyAt = useRef(Date.now() + DOUBLE_TAP_GUARD_MS);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const pendingScrollToEndRef = useRef(false);
  const live = useRef({ mounted: true, wireId: request.wireId });
  live.current.wireId = request.wireId;
  useEffect(() => {
    live.current.mounted = true;
    return () => { live.current.mounted = false; };
  }, []);
  useEffect(() => {
    readyAt.current = Date.now() + DOUBLE_TAP_GUARD_MS;
    pendingScrollToEndRef.current = false;
    setAnswers({}); setBusy(false); setError(''); setMore(false); setConfirmAlways(false);
  }, [request.wireId]);

  const locked = busy || request.sending || request.stale;
  const isApproval = request.kind === 'approval';
  const target = isApproval ? request.target : undefined;
  const jobs = isApproval ? request.jobs : undefined;
  const hasJobs = Boolean(jobs?.length);
  const activeSelectedJobs = hasJobs ? readMobileScheduleSelection(request.wireId, jobs, selectionSnapshot) : [];
  const selectionKey = hasJobs ? activeSelectedJobs.join(',') : '';
  const prevSelectionRef = useRef({ wireId: request.wireId, selectionKey });
  // Close the always-allow confirmation when another mounted screen changes or clears selected jobs.
  useEffect(() => {
    if (
      (prevSelectionRef.current.wireId === request.wireId && prevSelectionRef.current.selectionKey !== selectionKey)
      || (hasJobs && activeSelectedJobs.length === 0)
    ) {
      setConfirmAlways(false);
    }
    prevSelectionRef.current = { wireId: request.wireId, selectionKey };
  }, [request.wireId, selectionKey, hasJobs, activeSelectedJobs.length]);
  // Reset scroll to the top when entering the always-allow confirmation view.
  useEffect(() => {
    if (!confirmAlways) return;
    pendingScrollToEndRef.current = false;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [confirmAlways]);
  const allowLocked = locked || (hasJobs && activeSelectedJobs.length === 0);
  const isScheduleCard = isApproval && (request.approvalKind === 'schedule' || request.approvalKind === 'schedule_edit');
  const copy = approvalCopy(target, request.approvalKind);

  const run = async (operation: () => Promise<void>) => {
    if (locked || Date.now() < readyAt.current || (lock && Date.now() < lock.current)) return;
    const wireId = request.wireId;
    const same = () => live.current.mounted && live.current.wireId === wireId;
    setBusy(true);
    setError('');
    try { await operation(); if (lock) lock.current = Date.now() + DOUBLE_TAP_GUARD_MS; }
    catch (failure) { if (same()) setError(toUserMessage(failure)); }
    finally { if (same()) setBusy(false); }
  };

  const toggleChoice = (qid: string, choice: string, multi: boolean) => {
    setAnswers(previous => {
      if (!multi) return { ...previous, [qid]: choice };
      const lines = (previous[qid] ?? '').split('\n').filter(Boolean);
      const next = lines.includes(choice) ? lines.filter(line => line !== choice) : [...lines, choice];
      return { ...previous, [qid]: next.join('\n') };
    });
  };

  const button = (label: string, onPress: () => void, kind: 'primary' | 'quiet' | 'outline', extra?: { description?: string; expanded?: boolean; disabled?: boolean }) => {
    const isDisabled = extra?.disabled ?? locked;
    return <Pressable key={label} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: isDisabled, ...(extra?.expanded !== undefined ? { expanded: extra.expanded } : {}) }}
      disabled={isDisabled} onPress={onPress}
      style={[styles.button,
        kind === 'primary' ? { backgroundColor: palette.accentFill, borderColor: palette.accentFill } : { backgroundColor: palette.surface1, borderColor: palette.surface2 },
        isDisabled && styles.disabled]}>
      <Text style={[typography.secondary, { color: kind === 'primary' ? accentForeground(theme) : kind === 'quiet' ? palette.ink2 : palette.accentText }]}>{label}</Text>
    </Pressable>;
  };

  const toggleJob = (index: number) => {
    if (!jobs) return;
    toggleMobileScheduleJob(request.wireId, jobs, index);
  };
  const choose = (choice: ApprovalChoice) => {
    const latest = choice !== 'deny' && hasJobs ? readMobileScheduleSelection(request.wireId, jobs) : undefined;
    if (choice !== 'deny' && hasJobs && (!latest || latest.length === 0)) return;
    void run(async () => {
      await (choice !== 'deny' && hasJobs
        ? respondApproval(request.wireId, choice, latest)
        : respondApproval(request.wireId, choice));
      if (live.current.mounted && live.current.wireId === request.wireId) setConfirmAlways(false);
    });
  };
  const has = (choice: ApprovalChoice) => request.choices.includes(choice);
  const extras = (['session', 'always'] as const).filter(has);

  const head = <>
    {!!error && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{error}</Text>}
    <Text style={[typography.body, { color: palette.ink1 }]}>{isApproval ? copy.title : '질문에 답해주세요'}</Text>
    <Text style={[typography.caption, { color: palette.ink3 }]}>{`'${sessionName}' 세션의 ${isApproval ? copy.subject : '질문'}`}</Text>
    {request.stale && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.warn }]}>{STALE_TEXT}</Text>}
  </>;

  const selectedSummary = hasJobs
    ? `선택한 예약 작업 ${activeSelectedJobs.length}개: ${jobs!.filter(job => activeSelectedJobs.includes(job.index)).map(job => job.name || `작업 ${job.index}`).join(', ')}`
    : '';
  const approvalBody = confirmAlways
    ? <View accessibilityRole="summary" accessibilityLiveRegion="polite" style={[styles.target, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
      <Text style={[typography.secondary, { color: palette.ink1 }]}>{SCHEDULE_ALWAYS_TITLE}</Text>
      <Text style={[typography.caption, { color: palette.ink2 }]}>{SCHEDULE_ALWAYS_DESCRIPTION}</Text>
      {!!selectedSummary && <Text style={[typography.caption, { color: palette.ink1 }]}>{selectedSummary}</Text>}
    </View>
    : <>
    {target
      // 폴더·사이트 이름은 숨은 문자를 escape한 그대로 그린다.
      ? <View style={[styles.target, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
        {approvalTargetRows(target).map(row => <View key={row.label} style={styles.targetRow}>
          <Text style={[typography.caption, styles.targetLabel, { color: palette.ink3 }]}>{row.label}</Text>
          <Text selectable style={[styles.mono, styles.targetValue, { color: palette.ink1 }]}>{row.value}</Text>
        </View>)}
        {!!target.risk && <Text style={[typography.secondary, { color: palette.warn }]}>{target.risk}</Text>}
      </View>
      : hasJobs
      ? <View style={[styles.target, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
        {jobs!.map(job => {
          const checked = activeSelectedJobs.includes(job.index);
          const label = `${job.index}. ${job.name || `작업 ${job.index}`}${job.summary ? `, ${job.summary}` : ''}`;
          return <Pressable key={job.index} accessibilityRole="checkbox" accessibilityLabel={label}
            accessibilityState={{ checked, disabled: locked }} disabled={locked} onPress={() => toggleJob(job.index)}
            style={[styles.jobRow, { borderColor: checked ? palette.accent : palette.surface2, backgroundColor: checked ? palette.accentTint : palette.canvas }, locked && styles.disabled]}>
            <Text style={[typography.secondary, { color: checked ? palette.accentText : palette.ink3 }]}>{checked ? '☑' : '☐'}</Text>
            <View style={styles.jobText}>
              <Text style={[typography.secondary, { color: palette.ink1 }]}>{job.name || `작업 ${job.index}`}</Text>
              {!!job.summary && <Text style={[typography.caption, { color: palette.ink2 }]}>{job.summary}</Text>}
            </View>
          </Pressable>;
        })}
      </View>
      : isScheduleCard && request.description
      ? null
      : request.command
      ? <ScrollView nestedScrollEnabled style={[styles.command, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
        <Text selectable style={[styles.mono, { color: palette.ink1 }]}>{request.command}</Text>
      </ScrollView>
      : <Text style={[typography.secondary, { color: palette.ink3 }]}>{NO_COMMAND}</Text>}
    {!!request.description && <Text style={[typography.secondary, { color: palette.ink2 }]}>{request.description}</Text>}
    {!!request.why && <Text style={[typography.caption, { color: palette.ink2 }]}>{request.why}</Text>}
    {request.optional && <Text style={[typography.caption, { color: palette.ink3 }]}>선택 제안이에요. 원하지 않으면 거부로 닫을 수 있어요.</Text>}
    {more && extras.map(choice => <View key={choice} style={styles.extra}>
      {button(
        (isScheduleCard ? SCHEDULE_MORE_LABEL[choice] : undefined) ?? labelOf(choice),
        () => {
          if (isScheduleCard && choice === 'always') {
            readyAt.current = Date.now() + DOUBLE_TAP_GUARD_MS;
            pendingScrollToEndRef.current = false;
            setMore(false);
            setConfirmAlways(true);
            return;
          }
          choose(choice);
        },
        'outline',
        { disabled: allowLocked },
      )}
      <Text style={[typography.caption, { color: palette.ink3 }]}>{(target ? TARGET_MORE_DESCRIPTION : isScheduleCard ? SCHEDULE_MORE_DESCRIPTION : MORE_DESCRIPTION)[choice]}</Text>
    </View>)}
  </>;

  const clarifyBody = <>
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
            <ThemedInput accessibilityLabel={`${question.question} 답변 입력`} value={answer} editable={!locked}
              multiline={question.multiSelect}
              onChangeText={value => setAnswers(previous => ({ ...previous, [question.qid]: value }))}
              placeholder="직접 입력"
              style={[styles.input, { color: palette.ink1, backgroundColor: palette.canvas, borderColor: palette.surface2 }]} />
          </>}
      </View>;
    })}
  </>;

  const footer = isApproval
    ? confirmAlways
      ? <View style={styles.row}>
        {button('취소', () => setConfirmAlways(false), 'quiet')}
        <View style={styles.spacer} />
        {button('항상 허용', () => choose('always'), 'primary', { disabled: allowLocked })}
      </View>
      : <View style={styles.row}>
        {has('deny') && button(approvalLabel.deny, () => choose('deny'), 'quiet')}
        <View style={styles.spacer} />
        {extras.length > 0 && button('다른 선택', () => setMore(value => {
          const next = !value;
          pendingScrollToEndRef.current = next;
          return next;
        }), 'outline', { expanded: more, disabled: allowLocked })}
        {has('once') && button(target || isScheduleCard ? '허용' : approvalLabel.once, () => choose('once'), 'primary', { disabled: allowLocked })}
      </View>
    : <View style={styles.row}>
      <View style={styles.spacer} />
      {button('답변 보내기', () => void run(() => respondClarify(request.wireId, answers)), 'primary')}
    </View>;

  const body = <>{head}{isApproval ? approvalBody : clarifyBody}</>;
  return <View style={[styles.card, { backgroundColor: palette.surface3, borderColor: palette.surface2 }]}>
    {maxBodyHeight
      ? <ScrollView ref={scrollRef} onContentSizeChange={() => {
        if (!pendingScrollToEndRef.current) return;
        pendingScrollToEndRef.current = false;
        scrollRef.current?.scrollToEnd({ animated: false });
      }} style={{ maxHeight: maxBodyHeight }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" nestedScrollEnabled>{body}</ScrollView>
      : <View style={styles.body}>{body}</View>}
    {footer}
  </View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  body: { gap: 8 },
  command: { borderWidth: 1, borderRadius: 8, padding: 10, maxHeight: COMMAND_MAX_HEIGHT },
  mono: { fontFamily: Platform.select({ android: 'monospace', ios: 'Menlo' }), fontSize: 13, lineHeight: 19 },
  target: { borderWidth: 1, borderRadius: 8, padding: 10, gap: 4 },
  targetRow: { flexDirection: 'row', gap: 8, alignItems: 'baseline' },
  targetLabel: { minWidth: 36 },
  targetValue: { flexShrink: 1 },
  jobRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, minHeight: 44 },
  jobText: { flex: 1, gap: 2 },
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
