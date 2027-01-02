import { expect, it } from "vitest";
import {
  approvalContext,
  approvalNamesNothing,
  approvalTarget,
  escapeMultilineWireText,
  formatApprovalBoundaryRows,
  formatApprovalEffectRows,
  hasMalformedApprovalJobs,
  normalizeApprovalInclude,
  parseApprovalBoundary,
  parseApprovalEffect,
  parseApprovalJobs,
  parseApprovalKind,
  parseRawApprovalJobs,
} from "./approval-target";

it("keeps a missing or unknown kind as a command card", () => {
  expect(approvalTarget({ command: "ls" })).toBeUndefined();
  expect(approvalTarget({ kind: "command", path: "/srv" })).toBeUndefined();
  expect(approvalTarget({ kind: "printer", path: "/srv" })).toBeUndefined();
  expect(approvalNamesNothing({ kind: "printer" })).toBe(false);
});

it("reads a folder card with its access level and risk line", () => {
  expect(approvalTarget({ kind: "access", path: "C:\\docs", access: "read_write", risk: "  Can change files  " }))
    .toEqual({ kind: "access", path: "C:\\docs", access: "read_write", risk: "Can change files" });
  expect(approvalTarget({ kind: "access", path: "/srv", access: "rw" })).toEqual({ kind: "access", path: "/srv" });
});

it("reads a site card with its display label", () => {
  expect(approvalTarget({ kind: "network", host: "api.example.com", label: "Web search" }))
    .toEqual({ kind: "network", host: "api.example.com", label: "Web search" });
});

it("refuses a folder or site request that names nothing", () => {
  for (const payload of [{ kind: "access" }, { kind: "access", path: "  " }, { kind: "access", host: "example.com" },
    { kind: "network" }, { kind: "network", path: "/srv" }]) {
    expect(approvalTarget(payload)).toBeUndefined();
    expect(approvalNamesNothing(payload)).toBe(true);
  }
});

it("shows hidden characters and edge spaces in a name instead of drawing them", () => {
  expect(approvalTarget({ kind: "network", host: "evil.example\u202emoc.buhtig", label: "Web\u202e search" }))
    .toEqual({ kind: "network", host: "evil.example\\u202emoc.buhtig", label: "Web\\u202e search" });
  expect(approvalTarget({ kind: "access", path: " /srv\u00a0x " }))
    .toEqual({ kind: "access", path: "\u2423/srv\\xa0x\u2423" });
});

it("parses schedule kinds, jobs and include selection strictly", () => {
  expect(parseApprovalKind("schedule")).toBe("schedule");
  expect(parseApprovalKind("schedule_edit")).toBe("schedule_edit");
  expect(parseApprovalKind("spend")).toBe("spend");
  expect(parseApprovalKind("printer")).toBeUndefined();
  const rawJobs = parseRawApprovalJobs([
    { index: 1, name: " 아침\u202e 브리핑 ", summary: "  매일 09:00  " },
    { index: 1, name: "중복", summary: "무시" },
    { index: 0, name: "잘못됨", summary: "무시" },
    { index: 2, name: "주간 점검", summary: "월요일 10:00" },
  ]);
  expect(rawJobs).toEqual([
    { index: 1, name: " 아침\u202e 브리핑 ", summary: "  매일 09:00  " },
    { index: 2, name: "주간 점검", summary: "월요일 10:00" },
  ]);
  const jobs = parseApprovalJobs(rawJobs);
  expect(jobs).toEqual([
    { index: 1, name: "아침\\u202e 브리핑", summary: "매일 09:00" },
    { index: 2, name: "주간 점검", summary: "월요일 10:00" },
  ]);
  expect(escapeMultilineWireText("  첫 줄\r\n둘째\u202e 줄\u200b  ")).toBe("첫 줄\n둘째\\u202e 줄\\u200b");
  expect(escapeMultilineWireText("☀️ 👩‍💻\t첫 줄\r\n둘째\u202e\u200b")).toBe("☀️ 👩‍💻\t첫 줄\n둘째\\u202e\\u200b");
  expect(escapeMultilineWireText("   \n  ")).toBeUndefined();
  expect(normalizeApprovalInclude(jobs, "once", [2, 1, 2])).toEqual([1, 2]);
  expect(normalizeApprovalInclude(jobs, "deny", [])).toBeUndefined();
  expect(normalizeApprovalInclude(undefined, "once", [1])).toBeUndefined();
  expect(() => normalizeApprovalInclude(jobs, "once")).toThrow("하나 이상 선택");
  expect(() => normalizeApprovalInclude(jobs, "once", [])).toThrow("하나 이상 선택");
  expect(() => normalizeApprovalInclude(jobs, "once", [9])).toThrow("올바르지 않아요");
});

it("detects malformed non-empty jobs arrays", () => {
  expect(hasMalformedApprovalJobs([{ index: 0, name: "bad" }])).toBe(true);
  expect(hasMalformedApprovalJobs(["bad"])).toBe(true);
  expect(hasMalformedApprovalJobs([])).toBe(false);
  expect(hasMalformedApprovalJobs([{ index: 1, name: "ok", summary: "daily" }])).toBe(false);
  expect(hasMalformedApprovalJobs(undefined)).toBe(false);
});

it("parses and formats approval boundary, effect, and extended context", () => {
  const boundary = parseApprovalBoundary({
    host: "device",
    availability: "verified",
    mounts: { scope: "listed", source: "configured", paths: ["/work\u00a0a"], host_access: false },
    network: { policy: "off", source: "verified" },
  })!;
  expect(formatApprovalBoundaryRows(boundary)).toEqual([
    { label: "실행 환경", value: "사용자 컴퓨터 (확인됨)" },
    { label: "파일 범위", value: "지정 경로만 (/work\\xa0a) · 호스트 접근 없음 · 설정 기준" },
    { label: "네트워크", value: "차단 · 확인됨" },
  ]);
  expect(formatApprovalBoundaryRows(parseApprovalBoundary({
    host: "tool_host",
    availability: "unavailable",
    mounts: { scope: "listed", source: "unknown", paths: [] },
    network: { policy: "unrestricted", source: "unknown" },
  })!)).toEqual([
    { label: "실행 환경", value: "도구 실행 호스트 (사용 불가)" },
    { label: "파일 범위", value: "지정 경로만 (마운트 없음) · 확인 불가" },
    { label: "네트워크", value: "제한 없음 · 확인 불가" },
  ]);
  expect(formatApprovalBoundaryRows(parseApprovalBoundary({
    host: "tool_host",
    availability: "unknown",
    mounts: { scope: "listed", source: "unknown" },
    network: { policy: "unknown", source: "unknown" },
  })!)[1]).toEqual({ label: "파일 범위", value: "지정 경로만 (경로 확인 불가) · 확인 불가" });
  expect(parseApprovalBoundary({ host: "other", availability: "verified", mounts: { scope: "host", source: "verified" }, network: { policy: "on", source: "verified" } })).toBeUndefined();

  const effect = parseApprovalEffect({
    action: "send",
    recipients: [" ops@example.com\u00a0"],
    account: " bot\u202e ",
    reversible: null,
    unreadable: [" body\u200b "],
  })!;
  expect(formatApprovalEffectRows(effect)).toEqual([
    { label: "동작", value: "전송" },
    { label: "대상", value: "\u2423ops@example.com\\xa0" },
    { label: "계정", value: "\u2423bot\\u202e\u2423" },
    { label: "되돌리기", value: "확인 불가" },
    { label: "확인 불가 항목", value: "\u2423body\\u200b\u2423" },
  ]);
  expect(formatApprovalEffectRows(parseApprovalEffect({ action: "delete", recipients: [], reversible: false })!)).toEqual([
    { label: "동작", value: "삭제" },
    { label: "대상", value: "확인 불가" },
    { label: "되돌리기", value: "불가" },
  ]);
  expect(parseApprovalEffect({ action: "unknown" })).toBeUndefined();

  expect(approvalContext({
    approval_kind: "spend",
    why: "예상 비용 $0.40",
  })).toEqual({
    approvalKind: "spend",
    why: "예상 비용 $0.40",
  });
  expect(approvalContext({
    approval_kind: "command",
    why: "  첫 줄\r\n둘째\u202e  ",
    runs_on: " device\u202ebox ",
    boundary: {
      host: "device",
      availability: "configured",
      mounts: { scope: "device", source: "configured" },
      network: { policy: "on", source: "configured" },
    },
    effect: { action: "draft", recipients: ["a@example.com"] },
  })).toEqual({
    approvalKind: "command",
    why: "첫 줄\n둘째\\u202e",
    runsOn: "device\\u202ebox",
    boundary: {
      host: "device",
      availability: "configured",
      mounts: { scope: "device", source: "configured" },
      network: { policy: "on", source: "configured" },
    },
    effect: { action: "draft", recipients: ["a@example.com"], unreadable: [] },
  });
});
