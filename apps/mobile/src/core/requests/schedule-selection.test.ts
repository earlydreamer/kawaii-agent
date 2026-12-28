import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalJob } from './approval-target';
import {
  clearMobileScheduleSelection,
  getMobileScheduleSelectionsSnapshot,
  readMobileScheduleSelection,
  resetMobileScheduleSelections,
  subscribeMobileScheduleSelections,
  toggleMobileScheduleJob,
} from './schedule-selection';

const jobs: ApprovalJob[] = [
  { index: 1, name: '아침 요약', summary: '매일 08:00' },
  { index: 2, name: '주간 보고', summary: '매주 월요일' },
  { index: 3, name: '백업 점검', summary: '매일 23:00' },
];

afterEach(() => {
  resetMobileScheduleSelections();
});

describe('mobile schedule-selection', () => {
  it('기본값으로 모든 작업을 선택하고 축소된 jobs에서 사라진 번호와 빈 jobs를 정리한다', () => {
    expect(readMobileScheduleSelection('wire-default', jobs)).toEqual([1, 2, 3]);
    expect(readMobileScheduleSelection('wire-empty', [])).toEqual([]);
    expect(readMobileScheduleSelection('wire-none', undefined)).toEqual([]);

    toggleMobileScheduleJob('wire-default', jobs, 2);
    expect(readMobileScheduleSelection('wire-default', jobs)).toEqual([1, 3]);

    const shrunk: ApprovalJob[] = [
      { index: 3, name: '백업 점검', summary: '매일 23:00' },
      { index: 4, name: '새 작업', summary: '매주 금요일' },
    ];
    expect(readMobileScheduleSelection('wire-default', shrunk)).toEqual([3]);
    expect(readMobileScheduleSelection('wire-default', [])).toEqual([]);
  });

  it('항목 해제와 재선택 시 원래 jobs 순서를 유지하고 0개 선택과 없는 번호 토글을 안전하게 처리한다', () => {
    toggleMobileScheduleJob('wire-order', jobs, 1);
    toggleMobileScheduleJob('wire-order', jobs, 3);
    expect(readMobileScheduleSelection('wire-order', jobs)).toEqual([2]);

    toggleMobileScheduleJob('wire-order', jobs, 1);
    expect(readMobileScheduleSelection('wire-order', jobs)).toEqual([1, 2]);

    toggleMobileScheduleJob('wire-order', jobs, 1);
    toggleMobileScheduleJob('wire-order', jobs, 2);
    expect(readMobileScheduleSelection('wire-order', jobs)).toEqual([]);

    toggleMobileScheduleJob('wire-order', jobs, 99);
    expect(readMobileScheduleSelection('wire-order', jobs)).toEqual([]);

    toggleMobileScheduleJob('wire-order', jobs, 3);
    toggleMobileScheduleJob('wire-order', jobs, 1);
    expect(readMobileScheduleSelection('wire-order', jobs)).toEqual([1, 3]);

    toggleMobileScheduleJob('wire-order', jobs, 99);
    expect(readMobileScheduleSelection('wire-order', jobs)).toEqual([1, 3]);
  });

  it('실제 변경 시에만 구독자에게 알리고 없는 키 clear와 빈 상태 reset은 알리지 않는다', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeMobileScheduleSelections(listener);

    clearMobileScheduleSelection('missing');
    resetMobileScheduleSelections();
    expect(listener).not.toHaveBeenCalled();

    toggleMobileScheduleJob('wire-sub', jobs, 2);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getMobileScheduleSelectionsSnapshot()).toEqual({ 'wire-sub': [1, 3] });

    clearMobileScheduleSelection('other');
    expect(listener).toHaveBeenCalledTimes(1);

    clearMobileScheduleSelection('wire-sub');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getMobileScheduleSelectionsSnapshot()).toEqual({});

    clearMobileScheduleSelection('wire-sub');
    resetMobileScheduleSelections();
    expect(listener).toHaveBeenCalledTimes(2);

    toggleMobileScheduleJob('wire-reset', jobs, 1);
    expect(listener).toHaveBeenCalledTimes(3);
    resetMobileScheduleSelections();
    expect(listener).toHaveBeenCalledTimes(4);
    expect(getMobileScheduleSelectionsSnapshot()).toEqual({});

    unsubscribe();
    toggleMobileScheduleJob('wire-after-unsub', jobs, 1);
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
