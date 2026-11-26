import { expect, it } from "vitest";
import { approvalNamesNothing, approvalTarget } from "./approval-target";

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
