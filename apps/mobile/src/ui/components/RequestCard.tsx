import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import { approvalLabel, type ApprovalChoice } from '../../core/requests/server-request';
import { approvalCopy, approvalTargetRows, formatApprovalBoundaryRows, formatApprovalEffectRows } from '../../core/requests/approval-target';
import {
  getMobileScheduleSelectionsSnapshot,
  readMobileScheduleSelection,
  subscribeMobileScheduleSelections,
  toggleMobileScheduleJob,
} from '../../core/requests/schedule-selection';
import type { RequestView } from '../../core/sessions/session-registry';
import { toUserMessage } from '../error-message';
import { revealRangeScrollY } from '../composer-model';
import { requestIdentity, requestKey, requestOwner, savedAnswers, type AnswerDraft, type RequestIdentity } from '../request-lifecycle';
import { cardShadow, radii, spacing, surfaces, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { AlertIcon, CheckIcon, ChevronIcon } from './Icons';
import { AppButton, FilterChip, IconButton, mono, NoticeBanner } from './Primitives';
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
const SCHEDULE_ALWAYS_DESCRIPTION = 'Hermes가 제안하는 작업 중 나에게만 메시지를 보내는 새 예약은 앞으로 묻지 않고 저장해요. 다른 곳으로 게시하는 작업과 기존 예약 변경은 계속 물어요. 다시 확인을 받으려면 config.yaml의 command_allowlist에서 cron_create를 제거해주세요.';

// 첫 탭 직후 다음 요청이 같은 자리에 그려질 수 있어, 새로 나타난 카드는 잠깐 눌림을 무시해 연속 탭이 다음 요청에 닿지 않게 한다.
const DOUBLE_TAP_GUARD_MS = 600;
/** 같은 목록의 카드가 공유하는 잠금 시각(ms)과 시도 소유 토큰이다. */
export type TapLock = { current: number; scope: object | null; lockedScope?: object | null; token?: object | null };
/** 지금 로그인 범위를 잠금이 들고 있어, 범위가 바뀌어 사라진 카드의 늦은 응답이 새 범위의 카드를 잠그지 않는다. */
export function useTapLock(scope: object | null): TapLock {
  const lock = useRef<TapLock>({ current: 0, scope, lockedScope: null, token: null });
  if (lock.current.scope !== scope) {
    lock.current.current = 0;
    lock.current.lockedScope = null;
    lock.current.token = null;
    lock.current.scope = scope;
  }
  return lock.current;
}
const COMMAND_MAX_HEIGHT = 19 * 5 + 20;
// 글자 100%에서 이보다 좁은 카드는 '다른 선택'을 아이콘만 남겨 버튼이 한 줄에 들어가게 한다(DESIGN.md §7.5, §7.6).
const COMPACT_CARD_WIDTH = 330;
/** 본문과 버튼 행을 뺀 카드 높이: 보더 2 + 위아래 여백 24 + 본문과 버튼 사이 12. */
export const REQUEST_CARD_CHROME = 2 + spacing.md * 2 + spacing.md;

const labelOf = (choice: ApprovalChoice) => (choice === 'always' ? `${approvalLabel.always}…` : approvalLabel[choice]);

/** 카드 제목. 접힌 요청 바도 같은 말을 쓴다. */
export const requestTitle = (request: RequestView): string => request.kind === 'approval' ? approvalCopy(request.target, request.approvalKind).title : '질문에 답해주세요';

interface Props {
  request: RequestView;
  /** 부제에 쓰는 세션 이름. `sessionDisplayName`이 정한 값이다. */
  sessionName: string;
  respondApproval(wireId: string, choice: ApprovalChoice, include?: number[], identity?: RequestIdentity): Promise<void>;
  respondClarify(wireId: string, answers: Record<string, string>, identity?: RequestIdentity): Promise<void>;
  /** 있으면 본문만 이 높이까지 스크롤하고 버튼 행은 아래에 고정한다. */
  maxBodyHeight?: number;
  /** 버튼 행의 실제 높이. 글자 확대로 두 줄이 되면 부모가 본문 높이를 줄인다. */
  onFooterHeight?(height: number): void;
  /** 본문 높이를 제한하지 않을 때 카드를 감싼 스크롤을 움직인다. 범위는 카드 위쪽 기준이다. 있으면 제한이 켜지고 꺼져도 본문을 다시 마운트하지 않는다. */
  onBodyScroll?(target: 'top' | { top: number; height: number }): void;
  /** 화면이 보관하는 초안. identity와 같은 수명의 요청일 때만 읽고 쓴다. */
  answerDraft?: AnswerDraft;
  identity?: RequestIdentity;
  /** 시트와 도킹 카드가 교체돼도 같은 요청의 전송 실패 안내를 유지하기 위한 공유 오류 상태. */
  sharedError?: string;
  onErrorChange?(identity: RequestIdentity, message: string): void;
  /** 있으면 답변 입력칸을 눌렀을 때 키보드 대신 이 함수를 부른다. 좁은 도킹 자리 대신 시트에서 입력받으려는 것이다. */
  onAnswerInput?(qid: string): void;
  /** 마운트할 때 바로 입력할 질문. */
  autoFocusQid?: string;
  /** 같은 목록의 카드들이 함께 쓰는 잠금. 응답을 시작하는 즉시 걸어 다음 카드가 위로 올라와도 연속 탭이 닿지 않게 한다. */
  lock?: TapLock;
}

// 허용·질문 요청 한 건. 선택한 답·전송 중·오류는 이 카드의 로컬 상태이며 요청 수명(request-lifecycle)이 바뀌면 지운다.
export function RequestCard({ request, sessionName, respondApproval, respondClarify, maxBodyHeight, onFooterHeight, onBodyScroll, answerDraft, identity: givenIdentity, sharedError, onErrorChange, onAnswerInput, autoFocusQid, lock }: Props) {
  const { palette, theme } = useAppTheme();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [cardWidth, setCardWidth] = useState(windowWidth - spacing.md * 2);
  const identity = givenIdentity ?? requestIdentity(null, requestOwner(request), request);
  const key = requestKey(identity);
  const [answers, setAnswers] = useState<Record<string, string>>(() => savedAnswers(answerDraft?.current, identity));
  // 한 갱신 묶음에서 연달아 고르면 렌더가 아직이라 answers는 옛 값이다. 최신 답은 ref에서 읽고 쓴다.
  const answersRef = useRef({ key, value: answers });
  const latestAnswers = () => answersRef.current.key === key ? answersRef.current.value : savedAnswers(answerDraft?.current, identity);
  const updateAnswers = (update: (previous: Record<string, string>) => Record<string, string>) => {
    const next = update(latestAnswers());
    answersRef.current = { key, value: next };
    if (answerDraft) answerDraft.current = { ...identity, answers: next };
    setAnswers(next);
  };
  const [busy, setBusy] = useState(false);
  const busyRef = useRef({ key, active: false });
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);
  const [confirmAlways, setConfirmAlways] = useState(false);
  // 부모가 React key를 바꾸지 않아도 이전 요청의 답이나 오류가 한 프레임도 보이지 않게 렌더 중에 비운다.
  const [renderedKey, setRenderedKey] = useState(key);
  if (renderedKey !== key) {
    setRenderedKey(key);
    const reset = savedAnswers(answerDraft?.current, identity);
    answersRef.current = { key, value: reset };
    busyRef.current = { key, active: false };
    setAnswers(reset); setBusy(false); setError(''); setMore(false); setConfirmAlways(false);
  }
  const selectionSnapshot = useSyncExternalStore(subscribeMobileScheduleSelections, getMobileScheduleSelectionsSnapshot);
  const readyAt = useRef(Date.now() + DOUBLE_TAP_GUARD_MS);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const pendingRevealRef = useRef(false);
  const bodyTopRef = useRef(0);
  const bodyScrollYRef = useRef(0);
  const live = useRef({ mounted: true, key });
  live.current.key = key;
  useEffect(() => {
    live.current.mounted = true;
    return () => { live.current.mounted = false; };
  }, []);
  useEffect(() => {
    readyAt.current = Date.now() + DOUBLE_TAP_GUARD_MS;
    pendingRevealRef.current = false;
  }, [key]);

  const locked = busy || request.sending || request.stale;
  const isApproval = request.kind === 'approval';
  const target = isApproval ? request.target : undefined;
  const jobs = isApproval ? request.jobs : undefined;
  const hasJobs = Boolean(jobs?.length);
  const activeSelectedJobs = hasJobs ? readMobileScheduleSelection(request.wireId, jobs, selectionSnapshot) : [];
  const selectionKey = hasJobs ? activeSelectedJobs.join(',') : '';
  const prevSelectionRef = useRef({ key, selectionKey });
  // Close the always-allow confirmation when another mounted screen changes or clears selected jobs.
  useEffect(() => {
    if (
      (prevSelectionRef.current.key === key && prevSelectionRef.current.selectionKey !== selectionKey)
      || (hasJobs && activeSelectedJobs.length === 0)
    ) {
      setConfirmAlways(false);
    }
    prevSelectionRef.current = { key, selectionKey };
  }, [key, selectionKey, hasJobs, activeSelectedJobs.length]);
  const scrollToTop = () => {
    if (maxBodyHeight === undefined) onBodyScroll?.('top');
    else scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  // 펼친 선택지는 본문 끝에 있지만 시트 전체를 스크롤할 때는 그 아래에 버튼과 링크가 더 있다. 끝이 아니라 선택지 위치로 옮긴다.
  const revealExtras = ({ y, height }: { y: number; height: number }) => {
    if (!pendingRevealRef.current) return;
    pendingRevealRef.current = false;
    if (maxBodyHeight === undefined) onBodyScroll?.({ top: bodyTopRef.current + y, height });
    else scrollRef.current?.scrollTo({ y: revealRangeScrollY(bodyScrollYRef.current, maxBodyHeight, y, height), animated: false });
  };
  // Reset scroll to the top when entering the always-allow confirmation view.
  useEffect(() => {
    if (!confirmAlways) return;
    pendingRevealRef.current = false;
    scrollToTop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmAlways]);
  const allowLocked = locked || (hasJobs && activeSelectedJobs.length === 0);
  const isScheduleCard = isApproval && (request.approvalKind === 'schedule' || request.approvalKind === 'schedule_edit');
  const isSpendCard = isApproval && request.approvalKind === 'spend';
  const isDescriptionCard = isScheduleCard || isSpendCard;
  const contextRows = isApproval ? [
    ...(request.runsOn ? [{ label: '실행 위치', value: request.runsOn }] : []),
    ...(request.boundary ? formatApprovalBoundaryRows(request.boundary) : []),
    ...(request.effect ? formatApprovalEffectRows(request.effect) : []),
  ] : [];
  const copy = approvalCopy(target, request.approvalKind);
  const compactMore = cardWidth <= Math.ceil(COMPACT_CARD_WIDTH * fontScale);

  const run = async (operation: () => Promise<void>) => {
    const now = Date.now();
    const inFlight = busyRef.current.key === key && busyRef.current.active;
    const lockActive = !!lock && lock.scope === identity.scope
      && (lock.lockedScope === undefined || lock.lockedScope === identity.scope)
      && now < lock.current;
    if (locked || inFlight || now < readyAt.current || lockActive) return;
    const same = () => live.current.mounted && live.current.key === key;
    const attemptToken = {};
    busyRef.current = { key, active: true };
    if (lock && lock.scope === identity.scope) {
      lock.current = now + DOUBLE_TAP_GUARD_MS;
      lock.lockedScope = identity.scope;
      lock.token = attemptToken;
    }
    setBusy(true);
    setError('');
    onErrorChange?.(identity, '');
    try {
      await operation();
      if (lock && lock.scope === identity.scope) {
        const nextUntil = Date.now() + DOUBLE_TAP_GUARD_MS;
        if (nextUntil >= lock.current) {
          lock.current = nextUntil;
          lock.lockedScope = identity.scope;
          lock.token = attemptToken;
        }
      } else if (lock && lock.token === attemptToken) {
        lock.current = 0;
        lock.lockedScope = null;
        lock.token = null;
      }
      if (live.current.key === key) onErrorChange?.(identity, '');
    } catch (failure) {
      if (lock && lock.token === attemptToken && (lock.scope !== identity.scope || same())) {
        lock.current = 0;
        lock.lockedScope = null;
        lock.token = null;
      }
      const message = toUserMessage(failure);
      if (live.current.key === key) onErrorChange?.(identity, message);
      if (same()) setError(message);
    } finally {
      if (busyRef.current.key === key) busyRef.current.active = false;
      if (same()) setBusy(false);
    }
  };

  const toggleChoice = (qid: string, choice: string, multi: boolean) => {
    updateAnswers(previous => {
      if (!multi) return { ...previous, [qid]: choice };
      const lines = (previous[qid] ?? '').split('\n').filter(Boolean);
      const next = lines.includes(choice) ? lines.filter(line => line !== choice) : [...lines, choice];
      return { ...previous, [qid]: next.join('\n') };
    });
  };

  const button = (label: string, onPress: () => void, kind: 'primary' | 'quiet' | 'outline', extra?: { disabled?: boolean; raised?: boolean }) =>
    <AppButton key={label} label={label} onPress={onPress} disabled={extra?.disabled ?? locked}
      variant={kind === 'primary' ? 'primary' : 'quiet'} tone={kind === 'quiet' ? 'ink2' : 'ink1'} raised={extra?.raised} />;

  const toggleJob = (index: number) => {
    if (!jobs) return;
    toggleMobileScheduleJob(request.wireId, jobs, index);
  };
  const choose = (choice: ApprovalChoice) => {
    const latest = choice !== 'deny' && hasJobs ? readMobileScheduleSelection(request.wireId, jobs) : undefined;
    if (choice !== 'deny' && hasJobs && (!latest || latest.length === 0)) return;
    void run(async () => {
      await (choice !== 'deny' && hasJobs
        ? respondApproval(request.wireId, choice, latest, identity)
        : respondApproval(request.wireId, choice, undefined, identity));
      if (live.current.mounted && live.current.key === key) setConfirmAlways(false);
    });
  };
  const has = (choice: ApprovalChoice) => request.choices.includes(choice);
  const extras = isSpendCard ? [] : (['session', 'always'] as const).filter(has);

  const shownError = error || sharedError || '';
  const inset = { backgroundColor: surfaces[theme].codeBg, borderColor: palette.hairline };
  const head = <>
    {!!shownError && <NoticeBanner tone="error" alert message={shownError} />}
    <View style={styles.head}>
      <View style={styles.headIcon}><AlertIcon size={18} color={palette.warn} /></View>
      <View style={styles.headText}>
        <Text style={[typography.bodyStrong, { color: palette.ink1 }]}>{requestTitle(request)}</Text>
        <Text style={[typography.caption, { color: palette.ink3 }]}>{`'${sessionName}' 세션의 ${isApproval ? copy.subject : '질문'}`}</Text>
      </View>
    </View>
    {request.stale && <NoticeBanner tone="warn" alert message={STALE_TEXT} />}
  </>;

  const selectedSummary = hasJobs
    ? `선택한 예약 작업 ${activeSelectedJobs.length}개: ${jobs!.filter(job => activeSelectedJobs.includes(job.index)).map(job => job.name || `작업 ${job.index}`).join(', ')}`
    : '';
  const approvalBody = confirmAlways
    ? <View accessibilityRole="summary" accessibilityLiveRegion="polite" style={[styles.target, inset]}>
      <Text style={[typography.secondaryStrong, { color: palette.ink1 }]}>{SCHEDULE_ALWAYS_TITLE}</Text>
      <Text style={[typography.caption, { color: palette.ink2 }]}>{SCHEDULE_ALWAYS_DESCRIPTION}</Text>
      {!!selectedSummary && <Text style={[typography.caption, typography.tabularNums, { color: palette.ink1 }]}>{selectedSummary}</Text>}
    </View>
    : <>
    {target
      // 폴더·사이트 이름은 숨은 문자를 escape한 그대로 그린다.
      ? <View style={[styles.target, inset]}>
        {approvalTargetRows(target).map(row => <View key={row.label} style={styles.targetRow}>
          <Text style={[typography.caption, styles.targetLabel, { color: palette.ink3 }]}>{row.label}</Text>
          <Text selectable style={[mono, styles.targetValue, { color: palette.ink1 }]}>{row.value}</Text>
        </View>)}
        {!!target.risk && <Text style={[typography.secondary, { color: palette.warn }]}>{target.risk}</Text>}
      </View>
      : hasJobs
      ? <View style={styles.jobs}>
        {jobs!.map(job => {
          const checked = activeSelectedJobs.includes(job.index);
          const label = `${job.index}. ${job.name || `작업 ${job.index}`}${job.summary ? `, ${job.summary}` : ''}`;
          return <Pressable key={job.index} accessibilityRole="checkbox" accessibilityLabel={label}
            accessibilityState={{ checked, disabled: locked }} disabled={locked} onPress={() => toggleJob(job.index)}
            style={[styles.jobRow, { borderColor: checked ? palette.accent : palette.hairline, backgroundColor: checked ? palette.accentTint : palette.surface1 }, locked && styles.disabled]}>
            <View style={[styles.checkbox, { borderColor: checked ? palette.accentFill : palette.ink3, backgroundColor: checked ? palette.accentFill : palette.surface3 }]}>
              {checked && <CheckIcon size={14} strokeWidth={3} color={palette.onAccent} />}
            </View>
            <View style={styles.jobText}>
              <Text style={[typography.secondaryStrong, { color: palette.ink1 }]}>{job.name || `작업 ${job.index}`}</Text>
              {!!job.summary && <Text style={[typography.caption, { color: palette.ink2 }]}>{job.summary}</Text>}
            </View>
          </Pressable>;
        })}
      </View>
      : isDescriptionCard && request.description
      ? null
      : request.command
      ? <ScrollView nestedScrollEnabled style={[styles.command, inset]} contentContainerStyle={styles.commandContent}>
        <Text selectable style={[mono, { color: palette.ink1 }]}>{request.command}</Text>
      </ScrollView>
      : <Text style={[typography.secondary, { color: palette.ink3 }]}>{NO_COMMAND}</Text>}
    {!!request.description && <Text style={[typography.secondary, { color: palette.ink2 }]}>{request.description}</Text>}
    {!!request.why && <Text style={[typography.caption, { color: palette.ink2 }]}>{request.why}</Text>}
    {contextRows.length > 0 && <View style={[styles.target, inset]}>
      {contextRows.map(row => <View key={row.label} style={styles.targetRow}>
        <Text style={[typography.caption, styles.targetLabel, { color: palette.ink3 }]}>{row.label}</Text>
        <Text selectable style={[typography.caption, styles.targetValue, { color: palette.ink1 }]}>{row.value}</Text>
      </View>)}
    </View>}
    {request.optional && <Text style={[typography.caption, { color: palette.ink3 }]}>선택 제안이에요. 원하지 않으면 거부로 닫을 수 있어요.</Text>}
    {more && extras.length > 0 && <View onLayout={event => revealExtras(event.nativeEvent.layout)} style={[styles.extras, { backgroundColor: palette.surface1, borderColor: palette.hairline }]}>{extras.map(choice => <View key={choice} style={styles.extra}>
      {button(
        (isScheduleCard ? SCHEDULE_MORE_LABEL[choice] : undefined) ?? labelOf(choice),
        () => {
          if (isScheduleCard && choice === 'always') {
            readyAt.current = Date.now() + DOUBLE_TAP_GUARD_MS;
            pendingRevealRef.current = false;
            setMore(false);
            setConfirmAlways(true);
            return;
          }
          choose(choice);
        },
        'outline',
        { disabled: allowLocked, raised: true },
      )}
      <Text style={[typography.caption, { color: palette.ink3 }]}>{(target ? TARGET_MORE_DESCRIPTION : isScheduleCard ? SCHEDULE_MORE_DESCRIPTION : MORE_DESCRIPTION)[choice]}</Text>
    </View>)}</View>}
  </>;

  const clarifyBody = <>
    {request.questions.map(question => {
      const answer = answers[question.qid] ?? '';
      const picked = question.multiSelect ? answer.split('\n').filter(Boolean) : [answer];
      return <View key={question.qid} style={styles.question}>
        <Text style={[typography.bodyStrong, { color: palette.ink1 }]}>{question.question}</Text>
        {question.answer !== undefined
          ? <Text style={[typography.secondary, { color: palette.ink2 }]}>{`확정된 답변: ${question.answer === null ? '건너뜀' : question.answer}`}</Text>
          : <>
            {question.choices.length > 0 && <View style={styles.chips}>
              {question.choices.map(choice => {
                const on = picked.includes(choice);
                return <FilterChip key={choice} label={choice} selected={on} accessibilityRole={question.multiSelect ? 'checkbox' : 'radio'}
                  accessibilityState={{ selected: on, checked: on, disabled: locked }} disabled={locked}
                  onPress={() => toggleChoice(question.qid, choice, question.multiSelect)} />;
              })}
            </View>}
            <ThemedInput accessibilityLabel={`${question.question} 답변 입력`} value={answer} editable={!locked}
              multiline={question.multiSelect} autoFocus={autoFocusQid === question.qid}
              showSoftInputOnFocus={!onAnswerInput} onFocus={onAnswerInput && (() => onAnswerInput(question.qid))}
              onChangeText={value => updateAnswers(previous => ({ ...previous, [question.qid]: value }))}
              placeholder="직접 입력"
              style={styles.input} />
          </>}
      </View>;
    })}
  </>;

  const toggleMore = () => setMore(value => {
    const next = !value;
    pendingRevealRef.current = next;
    return next;
  });
  const moreIcon = (color: string) => <ChevronIcon direction={more ? 'up' : 'down'} size={14} color={color} />;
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
        {extras.length > 0 && (compactMore
          ? <IconButton accessibilityLabel="다른 선택" variant="quiet" expanded={more} disabled={allowLocked} onPress={toggleMore} icon={moreIcon} />
          : <AppButton label="다른 선택" expanded={more} disabled={allowLocked} onPress={toggleMore} trailing={moreIcon} />)}
        {has('once') && button(target || isDescriptionCard ? '허용' : approvalLabel.once, () => choose('once'), 'primary', { disabled: allowLocked })}
      </View>
    : <View style={styles.row}>
      <View style={styles.spacer} />
      {button('답변 보내기', () => void run(() => respondClarify(request.wireId, latestAnswers(), identity)), 'primary')}
    </View>;

  const body = <>{head}{isApproval ? approvalBody : clarifyBody}</>;
  return <View onLayout={event => setCardWidth(event.nativeEvent.layout.width)} style={[styles.card, cardShadow(theme), { backgroundColor: palette.surface3, borderColor: request.stale ? palette.hairline : surfaces[theme].warnBorder }]}>
    {maxBodyHeight !== undefined || onBodyScroll
      ? <ScrollView ref={scrollRef} scrollEnabled={maxBodyHeight !== undefined} scrollEventThrottle={16}
        onLayout={event => { bodyTopRef.current = event.nativeEvent.layout.y; }} onScroll={event => { bodyScrollYRef.current = event.nativeEvent.contentOffset.y; }}
        style={{ maxHeight: maxBodyHeight }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" nestedScrollEnabled>{body}</ScrollView>
      : <View style={styles.body}>{body}</View>}
    <View onLayout={event => onFooterHeight?.(event.nativeEvent.layout.height)}>{footer}</View>
  </View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radii.md, padding: spacing.md, gap: spacing.md },
  body: { gap: spacing.sm },
  head: { flexDirection: 'row', gap: spacing.sm },
  headIcon: { paddingTop: 3 },
  headText: { flex: 1, minWidth: 0 },
  command: { borderWidth: 1, borderRadius: radii.sm, maxHeight: COMMAND_MAX_HEIGHT },
  commandContent: { padding: 10 },
  target: { borderWidth: 1, borderRadius: radii.sm, padding: 10, gap: spacing.xs },
  targetRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'baseline' },
  targetLabel: { minWidth: 36 },
  targetValue: { flexShrink: 1 },
  jobs: { gap: spacing.sm },
  jobRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderWidth: 1, borderRadius: radii.sm, paddingHorizontal: spacing.md, paddingVertical: 10, minHeight: 44 },
  jobText: { flex: 1, gap: 2 },
  checkbox: { width: 20, height: 20, borderWidth: 1.5, borderRadius: radii.fold, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: spacing.sm },
  spacer: { flexGrow: 1 },
  extras: { borderWidth: 1, borderRadius: radii.sm, padding: spacing.md, gap: spacing.md },
  extra: { gap: spacing.xs, alignItems: 'flex-start' },
  question: { gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  input: { maxHeight: 120 },
  disabled: { opacity: 0.5 },
});
