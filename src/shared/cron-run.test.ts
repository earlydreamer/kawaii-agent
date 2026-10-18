import { expect, it } from "vitest";
import { isCronRunSessionId, isResumableCronRun, isSyntheticCronOutput } from "./cron-run";

it("uses closure and scheduler ownership before the activity window", () => {
  expect(isResumableCronRun({ endedAt: 0, schedulerOwned: false })).toBe(true);
  expect(isResumableCronRun({ schedulerOwned: true, isActive: false, lastActive: 1 })).toBe(true);
  expect(isResumableCronRun({ schedulerOwned: false, isActive: true, lastActive: Date.now() / 1000 })).toBe(false);
  expect(isResumableCronRun({ isActive: true })).toBe(true);
  expect(isResumableCronRun({ isActive: false, lastActive: 1000 }, 1000001)).toBe(false);
  expect(isResumableCronRun({ lastActive: 1000 }, 1299999)).toBe(true);
  expect(isResumableCronRun({ lastActive: 1000 }, 1300000)).toBe(false);
  expect(isResumableCronRun({})).toBe(false);
});

it("distinguishes output records and canonical scheduler session IDs", () => {
  expect(isSyntheticCronOutput("cron_output:j:latest")).toBe(true);
  expect(isSyntheticCronOutput("  cron_output:j:latest ")).toBe(true);
  expect(isSyntheticCronOutput("opaque", "cron_output")).toBe(true);
  expect(isSyntheticCronOutput("cron_j_20261019_120000", "cron")).toBe(false);
  expect(isCronRunSessionId("cron_j_20261019_120000")).toBe(true);
  expect(isCronRunSessionId("cron_output:j:latest")).toBe(false);
  expect(isCronRunSessionId("normal")).toBe(false);
});
