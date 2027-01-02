import { describe, expect, it } from 'vitest';
import { approvalCopy, approvalNamesNothing, approvalTarget, approvalTargetRows, escapeMultilineWireText, parseApprovalJobs, parseRawApprovalJobs } from './approval-target';

// 숨은 문자와 escape 결과는 코드 포인트로 만들어, 소스 파일에 그려지지 않는 글자를 두지 않는다.
const RLO = String.fromCodePoint(0x202e);
const NBSP = String.fromCodePoint(0xa0);
const BRAILLE_BLANK = String.fromCodePoint(0x2800);
const OPEN_BOX = String.fromCodePoint(0x2423);
const BS = String.fromCodePoint(0x5c);

describe('approvalTarget', () => {
  it('kind가 없거나 모르는 값이면 명령 카드로 둔다', () => {
    expect(approvalTarget({ command: 'ls' })).toBeUndefined();
    expect(approvalTarget({ kind: 'command', path: '/srv' })).toBeUndefined();
    expect(approvalTarget({ kind: 'printer', path: '/srv' })).toBeUndefined();
    expect(approvalNamesNothing({ kind: 'printer' })).toBe(false);
  });

  it('폴더 요청은 권한과 위험 문구를 읽는다', () => {
    expect(approvalTarget({ kind: 'access', path: 'C:\\docs', access: 'read_write', risk: '  Can change files  ' }))
      .toEqual({ kind: 'access', path: 'C:\\docs', access: 'read_write', risk: 'Can change files' });
    expect(approvalTarget({ kind: 'access', path: '/srv', access: 'rw' })).toEqual({ kind: 'access', path: '/srv' });
  });

  it('사이트 요청은 표시 라벨을 읽는다', () => {
    expect(approvalTarget({ kind: 'network', host: 'api.example.com', label: 'Web search' }))
      .toEqual({ kind: 'network', host: 'api.example.com', label: 'Web search' });
  });

  it('대상을 밝히지 않은 폴더·사이트 요청은 이름 없음으로 본다', () => {
    for (const payload of [{ kind: 'access' }, { kind: 'access', path: '  ' }, { kind: 'access', host: 'example.com' },
      { kind: 'network' }, { kind: 'network', path: '/srv' }]) {
      expect(approvalTarget(payload)).toBeUndefined();
      expect(approvalNamesNothing(payload)).toBe(true);
    }
  });

  it('이름 속 숨은 문자와 양끝 공백은 그리지 않고 보이게 바꾼다', () => {
    expect(approvalTarget({ kind: 'network', host: `evil.example${RLO}moc.buhtig`, label: `Web${RLO} search` }))
      .toEqual({ kind: 'network', host: `evil.example${BS}u202emoc.buhtig`, label: `Web${BS}u202e search` });
    expect(approvalTarget({ kind: 'access', path: ` /srv${NBSP}x ` }))
      .toEqual({ kind: 'access', path: `${OPEN_BOX}/srv${BS}xa0x${OPEN_BOX}` });
    expect(approvalTarget({ kind: 'access', path: `/a${BRAILLE_BLANK}b${OPEN_BOX}` }))
      .toEqual({ kind: 'access', path: `/a${BS}u2800b${BS}u2423` });
    expect(parseRawApprovalJobs([{ index: 1, name: ' 아침 요약 ', summary: '매일' }]))
      .toEqual([{ index: 1, name: ' 아침 요약 ', summary: '매일' }]);
    expect(parseApprovalJobs([{ index: 1, name: ` 아침${RLO} 요약 `, summary: '  매일  ' }]))
      .toEqual([{ index: 1, name: `아침${BS}u202e 요약`, summary: '매일' }]);
    expect(escapeMultilineWireText(`첫 줄\r\n둘째${RLO} 줄`)).toBe(`첫 줄\n둘째${BS}u202e 줄`);
    expect(escapeMultilineWireText(`☀️ 👩‍💻\t첫 줄\r\n둘째${RLO}`)).toBe(`☀️ 👩‍💻\t첫 줄\n둘째${BS}u202e`);
  });
});

describe('승인 카드 문구', () => {
  it('종류별 제목·부제·활동·말풍선 문구를 고른다', () => {
    expect(approvalCopy()).toEqual({ title: '명령 실행을 허용할까요?', subject: '명령', detail: '명령 실행 허용', pending: '명령 실행 허용이 필요해요' });
    expect(approvalCopy({ kind: 'access', path: '/srv' })).toEqual({ title: '폴더 접근을 허용할까요?', subject: '요청', detail: '폴더 접근: /srv', pending: '폴더 접근 허용이 필요해요' });
    expect(approvalCopy({ kind: 'network', host: 'api.example.com' })).toEqual({ title: '사이트 접속을 허용할까요?', subject: '요청', detail: '사이트 접속: api.example.com', pending: '사이트 접속 허용이 필요해요' });
    expect(approvalCopy(undefined, 'schedule')).toEqual({ title: '예약 작업을 등록할까요?', subject: '예약 요청', detail: '예약 작업 등록 확인', pending: '예약 작업 등록 확인이 필요해요' });
    expect(approvalCopy(undefined, 'schedule_edit')).toEqual({ title: '예약 작업을 변경할까요?', subject: '예약 변경 요청', detail: '예약 작업 변경 확인', pending: '예약 작업 변경 확인이 필요해요' });
    expect(approvalCopy(undefined, 'spend')).toEqual({ title: '유료 작업을 시작할까요?', subject: '유료 작업 요청', detail: '유료 작업 시작 확인', pending: '유료 작업 시작 확인이 필요해요' });
  });

  it('대상 상자에 폴더·권한, 사이트·라벨 줄을 만든다', () => {
    expect(approvalTargetRows({ kind: 'access', path: '/srv', access: 'read' })).toEqual([{ label: '폴더', value: '/srv' }, { label: '권한', value: '읽기 전용' }]);
    expect(approvalTargetRows({ kind: 'access', path: '/srv', access: 'read_write' })[1]).toEqual({ label: '권한', value: '읽기·쓰기' });
    expect(approvalTargetRows({ kind: 'access', path: '/srv' })).toEqual([{ label: '폴더', value: '/srv' }]);
    expect(approvalTargetRows({ kind: 'network', host: 'api.example.com', label: 'Web search' })).toEqual([{ label: '사이트', value: 'Web search api.example.com' }]);
    expect(approvalTargetRows({ kind: 'network', host: 'api.example.com' })).toEqual([{ label: '사이트', value: 'api.example.com' }]);
  });
});
