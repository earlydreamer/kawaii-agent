import { expect, it } from "vitest";
import { approvalNamesNothing, approvalTarget, escapeMultilineWireText, normalizeApprovalInclude, parseApprovalJobs, parseApprovalKind, parseRawApprovalJobs } from "./approval-target";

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
