import type { ComponentProps, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestView } from '../src/core/sessions/session-registry';
import { toggleMobileScheduleJob } from '../src/core/requests/schedule-selection';
import { requestIdentity, type AnswerDraft, type RequestIdentity } from '../src/ui/request-lifecycle';
import { palettes } from '../src/ui/theme';
import { mount, type Mounted } from './render-component';

vi.mock('react-native', () => ({
  Animated: { View: 'Animated.View' }, Easing: {}, Platform: { OS: 'android', select: (options: { android: unknown }) => options.android },
  Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} }, useWindowDimensions: () => ({ width: 360, height: 640, fontScale: 1 }),
}));
vi.mock('../src/ui/theme-context', () => ({ useAppTheme: () => ({ theme: 'light', palette: palettes.light, reduceMotion: true }) }));

const { RequestCard } = await import('../src/ui/components/RequestCard');
type Props = ComponentProps<typeof RequestCard>;

const scope = { baseUrl: 'https://a.example', profile: 'p' };
const clarify = (seq: number): RequestView => ({
  wireId: 'w', seq, kind: 'clarify', runtimeSessionId: 'r1', requestId: 'w', storedId: 's1', choices: [], receivedAt: 0, generation: 1, stale: false, sending: false,
  questions: [{ qid: 'q', question: '어디에 배포할까요?', choices: ['스테이징'], multiSelect: false }],
});
const approval: RequestView = { ...clarify(1), kind: 'approval', questions: [], command: 'npm test', choices: ['once', 'session', 'always', 'deny'] };

function setup(over: Partial<Props> = {}) {
  let reject: (reason: Error) => void = () => undefined;
  let resolve: () => void = () => undefined;
  const props: Props = {
    request: clarify(1), identity: requestIdentity(scope, 's1', clarify(1)), sessionName: '대화',
    respondApproval: () => Promise.resolve(),
    respondClarify: () => new Promise<void>((done, fail) => { resolve = done; reject = fail; }),
    ...over,
  };
  const card = mount(RequestCard as (props: Props) => ReactNode, props);
  // 새로 나타난 카드가 연속 탭을 무시하는 시간을 지난다.
  vi.advanceTimersByTime(1000);
  return { card, props, reject: (reason: Error) => reject(reason), resolve: () => resolve() };
}
const settle = async () => { for (let index = 0; index < 5; index++) await Promise.resolve(); };
const one = (card: Mounted<Props>, match: (props: Record<string, unknown>) => boolean) => {
  const found = card.find(match);
  expect(found).toHaveLength(1);
  return found[0].props;
};
const input = (card: Mounted<Props>) => one(card, props => props.accessibilityLabel === '어디에 배포할까요? 답변 입력');
const button = (card: Mounted<Props>, label: string) => one(card, props => props.label === label);
const press = (card: Mounted<Props>, label: string) => (button(card, label).onPress as () => void)();
const errors = (card: Mounted<Props>) => card.find(props => props.tone === 'error').map(element => element.props.message);

beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }); });
afterEach(() => { vi.useRealTimers(); });

describe('RequestCard 상태 전환', () => {
  it('같은 요청의 갱신에는 답을 지키고 전송 실패를 보인다', async () => {
    const { card, props, reject } = setup();
    press(card, '스테이징');
    card.update({ ...props, request: { ...clarify(1), stale: false } });
    expect(input(card).value).toBe('스테이징');
    press(card, '답변 보내기');
    expect(button(card, '답변 보내기').disabled).toBe(true);
    reject(new Error('fail'));
    await settle();
    expect(errors(card)).toHaveLength(1);
    expect(button(card, '답변 보내기').disabled).toBe(false);
  });

  const changes: [string, RequestView, RequestIdentity][] = [
    ['seq', clarify(2), requestIdentity(scope, 's1', clarify(2))],
    ['scope 객체', clarify(1), requestIdentity({ ...scope }, 's1', clarify(1))],
    ['storedId', clarify(1), requestIdentity(scope, 's2', clarify(1))],
  ];
  it.each(changes)('%s가 바뀌면 같은 인스턴스여도 첫 화면부터 이전 답과 늦은 오류가 없다', async (_name, request, identity) => {
    const { card, props, reject } = setup();
    press(card, '스테이징');
    press(card, '답변 보내기');
    const before = card.commits.length;
    card.update({ ...props, request, identity });
    // 버려진 렌더가 아니라 새 요청으로 처음 커밋한 화면이 이미 비어 있어야 한다.
    expect(card.commits).toHaveLength(before + 1);
    expect(input(card).value).toBe('');
    expect(button(card, '답변 보내기').disabled).toBe(false);
    reject(new Error('late'));
    await settle();
    expect(errors(card)).toEqual([]);
    expect(input(card).value).toBe('');
  });

  it('이미 보이던 오류도 다른 요청으로 넘어가지 않는다', async () => {
    const { card, props, reject } = setup();
    press(card, '답변 보내기');
    reject(new Error('fail'));
    await settle();
    expect(errors(card)).toHaveLength(1);
    card.update({ ...props, request: clarify(2), identity: requestIdentity(scope, 's1', clarify(2)) });
    expect(errors(card)).toEqual([]);
  });

  it('identity를 받지 않아도 요청의 seq와 대화로 구별한다', () => {
    const { card, props } = setup({ identity: undefined });
    press(card, '스테이징');
    card.update({ ...props, request: { ...clarify(1), storedId: 's2' } });
    expect(input(card).value).toBe('');
  });

  it('초안은 같은 요청의 다른 카드로만 이어진다', () => {
    const answerDraft: AnswerDraft = { current: null };
    const docked = setup({ answerDraft });
    press(docked.card, '스테이징');
    docked.card.unmount();
    expect(input(setup({ answerDraft }).card).value).toBe('스테이징');
    expect(input(setup({ answerDraft, request: clarify(2), identity: requestIdentity(scope, 's1', clarify(2)) }).card).value).toBe('');
  });

  const multi = (seq: number): RequestView => ({ ...clarify(seq), questions: [{ qid: 'q', question: '어디에 배포할까요?', choices: ['A', 'B'], multiSelect: true }] });

  it('한 갱신 묶음에서 연달아 고르고 바로 보내도 답이 빠지지 않는다', () => {
    const answerDraft: AnswerDraft = { current: null };
    const respondClarify = vi.fn(() => Promise.resolve());
    const { card } = setup({ request: multi(1), identity: requestIdentity(scope, 's1', multi(1)), answerDraft, respondClarify });
    const before = card.commits.length;
    card.batch(() => { press(card, 'A'); press(card, 'B'); press(card, '답변 보내기'); });
    expect(card.commits).toHaveLength(before + 1);
    expect(input(card).value).toBe('A\nB');
    expect(answerDraft.current?.answers).toEqual({ q: 'A\nB' });
    expect(respondClarify.mock.calls).toEqual([['w', { q: 'A\nB' }, requestIdentity(scope, 's1', multi(1))]]);
  });

  it('요청이 바뀐 뒤에는 이전 요청의 최신 답 위에 고르지 않는다', () => {
    const { card, props } = setup({ request: multi(1), identity: requestIdentity(scope, 's1', multi(1)) });
    press(card, 'A');
    card.update({ ...props, request: multi(2), identity: requestIdentity(scope, 's1', multi(2)) });
    press(card, 'B');
    expect(input(card).value).toBe('B');
  });

  it('응답이 끝나면 같은 로그인 범위의 카드만 잠근다', async () => {
    const lock = { current: 0, scope: scope as object };
    const same = setup({ lock });
    press(same.card, '답변 보내기');
    same.card.unmount();
    same.resolve();
    await settle();
    expect(lock.current).toBe(Date.now() + 600);

    const late = setup({ lock: Object.assign(lock, { current: 0 }) });
    press(late.card, '답변 보내기');
    lock.scope = { ...scope };
    late.card.unmount();
    late.resolve();
    await settle();
    expect(lock.current).toBe(0);
  });

  it('첫 탭 직후 응답 완료 전에도 공유 잠금을 걸어 다른 카드의 연속 승인을 막고, 같은 카드의 배칭 중복 탭도 차단한다', async () => {
    const lock = { current: 0, scope: scope as object };
    const respondA = vi.fn(() => new Promise<void>(() => undefined));
    const respondB = vi.fn(() => Promise.resolve());
    const reqA: RequestView = { ...approval, wireId: 'a', seq: 1 };
    const reqB: RequestView = { ...approval, wireId: 'b', seq: 2 };
    const cardA = setup({ lock, request: reqA, identity: requestIdentity(scope, 's1', reqA), respondApproval: respondA });
    const cardB = setup({ lock, request: reqB, identity: requestIdentity(scope, 's1', reqB), respondApproval: respondB });
    cardA.card.batch(() => {
      press(cardA.card, '이번 한 번 허용');
      press(cardA.card, '이번 한 번 허용');
    });
    expect(respondA).toHaveBeenCalledTimes(1);
    expect(respondA).toHaveBeenCalledWith('a', 'once', undefined, requestIdentity(scope, 's1', reqA));
    vi.advanceTimersByTime(100);
    press(cardB.card, '이번 한 번 허용');
    expect(respondB).not.toHaveBeenCalled();
  });

  it('이전 응답의 늦은 실패가 다른 카드의 최신 공유 잠금을 해제하지 않는다', async () => {
    const lock = { current: 0, scope: scope as object };
    let rejectA!: (reason: Error) => void;
    const respondA = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectA = reject; }));
    const respondB = vi.fn(() => new Promise<void>(() => undefined));
    const respondC = vi.fn(() => Promise.resolve());
    const reqA: RequestView = { ...approval, wireId: 'a', seq: 1 };
    const reqB: RequestView = { ...approval, wireId: 'b', seq: 2 };
    const reqC: RequestView = { ...approval, wireId: 'c', seq: 3 };
    const cardA = setup({ lock, request: reqA, identity: requestIdentity(scope, 's1', reqA), respondApproval: respondA });
    const cardB = setup({ lock, request: reqB, identity: requestIdentity(scope, 's1', reqB), respondApproval: respondB });
    const cardC = setup({ lock, request: reqC, identity: requestIdentity(scope, 's1', reqC), respondApproval: respondC });

    press(cardA.card, '이번 한 번 허용');
    expect(respondA).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(700);
    press(cardB.card, '이번 한 번 허용');
    expect(respondB).toHaveBeenCalledTimes(1);
    const lockByB = lock.current;

    rejectA(new Error('late A failure'));
    await settle();
    expect(lock.current).toBe(lockByB);

    vi.advanceTimersByTime(50);
    press(cardC.card, '이번 한 번 허용');
    expect(respondC).not.toHaveBeenCalled();
  });

  it('전송 대기 중 시트 카드가 언마운트된 뒤 실패해도 부모 공유 오류로 안내를 전달한다', async () => {
    const answerDraft: AnswerDraft = { current: null };
    const onErrorChange = vi.fn();
    const id = requestIdentity(scope, 's1', clarify(1));
    const sheet = setup({ answerDraft, onErrorChange });
    press(sheet.card, '스테이징');
    press(sheet.card, '답변 보내기');
    sheet.card.unmount();
    sheet.reject(new Error('network error'));
    await settle();
    const lastCall = onErrorChange.mock.calls.at(-1)!;
    expect(lastCall[0]).toEqual(id);
    expect(lastCall[1]).toBeTruthy();
    const docked = setup({ answerDraft, sharedError: lastCall[1] as string });
    expect(errors(docked.card)).toEqual([lastCall[1]]);
    expect(input(docked.card).value).toBe('스테이징');
  });

  it('외부 예약 선택 스토어가 바뀌면 마운트된 카드가 다시 렌더링된다', () => {
    const jobs = [
      { index: 1, name: '아침', summary: '매일' },
      { index: 2, name: '저녁', summary: '매일' },
    ];
    const req: RequestView = { ...approval, wireId: 'sched-sync', seq: 9, approvalKind: 'schedule', jobs };
    const { card } = setup({ request: req, identity: requestIdentity(scope, 's1', req) });
    const before = card.commits.length;
    toggleMobileScheduleJob('sched-sync', jobs, 2);
    expect(card.commits.length).toBeGreaterThan(before);
    card.unmount();
  });

  it('승인 요청에 확장 맥락이 있으면 실행 위치·환경·영향 행을 함께 표시한다', () => {
    const req: RequestView = {
      ...approval,
      wireId: 'ctx-1',
      seq: 10,
      runsOn: 'user device',
      boundary: {
        host: 'device',
        availability: 'verified',
        mounts: { scope: 'listed', source: 'configured', paths: ['/work'], hostAccess: false },
        network: { policy: 'off', source: 'verified' },
      },
      effect: {
        action: 'send',
        recipients: ['ops@example.com'],
        account: 'bot',
        reversible: null,
        unreadable: ['attachments'],
      },
    };
    const { card } = setup({ request: req, identity: requestIdentity(scope, 's1', req) });
    const texts = card.find(props => typeof props.children === 'string').map(element => String(element.props.children));
    expect(texts).toContain('실행 위치');
    expect(texts).toContain('user device');
    expect(texts).toContain('실행 환경');
    expect(texts).toContain('사용자 컴퓨터 (확인됨)');
    expect(texts).toContain('파일 범위');
    expect(texts).toContain('지정 경로만 (/work) · 호스트 접근 없음 · 설정 기준');
    expect(texts).toContain('네트워크');
    expect(texts).toContain('차단 · 확인됨');
    expect(texts).toContain('동작');
    expect(texts).toContain('전송');
    expect(texts).toContain('ops@example.com');
    expect(texts).toContain('bot');
    expect(texts).toContain('확인 불가');
    expect(texts).toContain('attachments');
    card.unmount();
  });

  it('spend 승인 카드는 설명을 보여 주고 자리표시자 명령과 다른 선택을 숨기며 description이 없으면 command로 폴백한다', () => {
    const respondApproval = vi.fn(() => Promise.resolve());
    const spendReq: RequestView = {
      ...approval,
      wireId: 'spend-1',
      seq: 11,
      approvalKind: 'spend',
      command: 'paid_video_placeholder',
      description: '5초 영상 생성 · 예상 비용 $0.40',
      choices: ['once', 'session', 'always', 'deny'],
    };
    const identity = requestIdentity(scope, 's1', spendReq);
    const { card, props } = setup({ request: spendReq, identity, respondApproval });
    const texts = card.find(p => typeof p.children === 'string').map(element => String(element.props.children));
    expect(texts).toContain('유료 작업을 시작할까요?');
    expect(texts).toContain('5초 영상 생성 · 예상 비용 $0.40');
    expect(texts).not.toContain('paid_video_placeholder');
    expect(card.find(p => p.label === '다른 선택' || p.accessibilityLabel === '다른 선택')).toHaveLength(0);
    press(card, '허용');
    expect(respondApproval).toHaveBeenCalledWith('spend-1', 'once', undefined, identity);

    const noDescReq: RequestView = { ...spendReq, wireId: 'spend-2', seq: 12, description: undefined };
    card.update({ ...props, request: noDescReq, identity: requestIdentity(scope, 's1', noDescReq) });
    const fallbackTexts = card.find(p => typeof p.children === 'string').map(element => String(element.props.children));
    expect(fallbackTexts).toContain('paid_video_placeholder');
    card.unmount();
  });
});

describe('RequestCard 펼친 선택지 위치', () => {
  const layout = (y: number, height: number) => ({ nativeEvent: { layout: { x: 0, y, width: 300, height } } });
  const openMore = (card: Mounted<Props>) => {
    (one(card, props => props.accessibilityLabel === '다른 선택' || props.label === '다른 선택').onPress as () => void)();
    // 펼친 상자는 선택지 버튼 둘을 감싼 View 중 onLayout을 가진 가장 안쪽이다.
    const boxes = card.find(props => typeof props.onLayout === 'function');
    return boxes.at(-2)!.props.onLayout as (event: unknown) => void;
  };

  it('본문 높이 제한이 없으면 카드 기준 위치를 한 번 알린다', () => {
    const onBodyScroll = vi.fn();
    const { card } = setup({ request: approval, identity: requestIdentity(scope, 's1', approval), onBodyScroll });
    const body = one(card, props => props.scrollEventThrottle === 16);
    (body.onLayout as (event: unknown) => void)(layout(13, 200));
    const onExtras = openMore(card);
    onExtras(layout(110, 160));
    onExtras(layout(110, 170));
    expect(onBodyScroll.mock.calls).toEqual([[{ top: 123, height: 160 }]]);
  });

  it('본문을 고정하면 본문 스크롤을 선택지까지만 옮긴다', () => {
    const onBodyScroll = vi.fn();
    const scrollTo = vi.fn();
    const { card } = setup({ request: approval, identity: requestIdentity(scope, 's1', approval), maxBodyHeight: 200, onBodyScroll });
    const body = one(card, props => props.scrollEventThrottle === 16);
    (body.ref as { current: unknown }).current = { scrollTo };
    openMore(card)(layout(110, 160));
    expect(scrollTo.mock.calls).toEqual([[{ y: 70, animated: false }]]);
    expect(onBodyScroll).not.toHaveBeenCalled();
  });
});
