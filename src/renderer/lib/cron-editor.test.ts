import { expect, it } from "vitest";
import { cronDraft, cronDraftInput } from "./cron-editor";
import type { CronJobSummary } from "../../shared/protocol";
const job: CronJobSummary = { id: "one", name: "one", prompt: "", enabled: true, state: "scheduled", noAgent: false, failureStreak: 0,
  profile: "p", isDefaultProfile: false, script: "old.py", model: "old-model", provider: "old-provider", skills: ["old-skill"],
  workdir: "/server/work", repeat: { times: 3, completed: 1 }, enabledToolsets: [], contextFrom: ["self"] };
it("edits only changed fields and preserves script, empty deny-list, skills, model and completed count", () => {
  expect(cronDraftInput({ ...cronDraft(job), name: "renamed" }, job)).toEqual({ name: "renamed" });
  expect(cronDraftInput({ ...cronDraft(job), repeat: "4" }, job)).toEqual({ repeat: 4 });
  expect(cronDraftInput({ ...cronDraft(job), repeat: "" }, job)).toEqual({ repeat: null });
});
it("keeps model/provider paired and distinguishes inherited from explicit toolsets", () => {
  expect(cronDraftInput({ ...cronDraft(job), modelChoice: "", enabledToolsets: null }, job)).toEqual({ model: null, provider: null, enabledToolsets: null });
});
it("creates official skills-only and finite repeat without a client schedule parser", () => {
  expect(cronDraftInput({ ...cronDraft(), schedule: "server syntax", skills: ["skill"], repeat: "2" })).toMatchObject({ schedule: "server syntax", skills: ["skill"], repeat: 2, prompt: "" });
  expect(() => cronDraftInput({ ...cronDraft(), repeat: "0" })).toThrow("1 이상");
});
