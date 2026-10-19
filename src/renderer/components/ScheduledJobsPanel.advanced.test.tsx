/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScheduledJobsPanel } from "./ScheduledJobsPanel";
import type { CronJobSummary } from "../../shared/protocol";
afterEach(() => { cleanup(); Reflect.deleteProperty(window, "agentClient"); });
const target = { baseUrl: "http://fixture", profileId: "p" };
const job: CronJobSummary = { id: "one", name: "existing", prompt: "", skills: ["skill"], model: "m", provider: "p", script: "existing.py",
  repeat: { times: 3, completed: 1 }, enabledToolsets: [], contextFrom: ["self"], workdir: "/server", enabled: true, state: "scheduled", noAgent: false,
  failureStreak: 0, profile: "p", isDefaultProfile: false };
function setup(jobs: CronJobSummary[] = []) {
  const client = { getCronJobs: vi.fn(async () => jobs), getCronDeliveryTargets: vi.fn(async () => [{ id: "local", homeTargetSet: true }]),
    getCronEditorOptions: vi.fn(async () => ({ fields: ["model", "provider", "skills", "workdir", "repeat", "enabled_toolsets", "context_from"], models: [{ id: "m", provider: "p" }] })),
    getProfileSkills: vi.fn(async () => ({ skills: [{ name: "skill", enabled: true }], skipped: 0 })), getToolsets: vi.fn(async () => [{ name: "terminal", label: "Terminal" }]),
    createCronJob: vi.fn(async () => ({ ok: true })), updateCronJob: vi.fn(async () => ({ ok: true })), onManagementWindowHidden: () => () => {} };
  Object.defineProperty(window, "agentClient", { configurable: true, value: client }); render(<ScheduledJobsPanel target={target} disabled={false} />); return client;
}
it("offers actual scoped choices and creates skills-only with finite repeat and a server workdir", async () => {
  const client = setup(); await screen.findByText("등록된 예약 작업이 없어요."); fireEvent.click(screen.getByRole("button", { name: "새 예약 작업" }));
  await screen.findByLabelText("예약 실행 모델"); fireEvent.click(screen.getByText("고급 예약 설정"));
  fireEvent.change(screen.getByPlaceholderText(/every 1h/), { target: { value: "every 1h" } });
  fireEvent.change(screen.getByLabelText("예약 실행 모델"), { target: { value: JSON.stringify(["p", "m"]) } });
  fireEvent.click(screen.getByLabelText("skill")); fireEvent.change(screen.getByLabelText("반복 횟수"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("서버 작업 경로"), { target: { value: "/remote/work" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(client.createCronJob).toHaveBeenCalledWith(expect.objectContaining({ prompt: "", skills: ["skill"], repeat: 2, model: "m", provider: "p", workdir: "/remote/work" }), target));
});
it("closes an indeterminate create form and refreshes instead of inviting recreation", async () => {
  const client = setup(); client.createCronJob.mockResolvedValueOnce({ ok: false, outcomeUnknown: true, error: "재생성하지 말고 목록에서 확인해줘." } as never);
  await screen.findByText("등록된 예약 작업이 없어요."); fireEvent.click(screen.getByRole("button", { name: "새 예약 작업" }));
  fireEvent.change(screen.getByPlaceholderText(/every 1h/), { target: { value: "every 1h" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await screen.findByText("재생성하지 말고 목록에서 확인해줘.");
  expect(screen.queryByRole("button", { name: "저장" })).toBeNull();
  expect(client.createCronJob).toHaveBeenCalledOnce(); expect(client.getCronJobs.mock.calls.length).toBeGreaterThan(1);
});
it("edits only the chosen field while preserving existing advanced and script values", async () => {
  const client = setup([job]); await screen.findByText("existing"); fireEvent.click(screen.getByRole("button", { name: "수정" }));
  fireEvent.change(screen.getByDisplayValue("existing"), { target: { value: "renamed" } });
  fireEvent.click(screen.getByRole("button", { name: "수정 저장" }));
  await waitFor(() => expect(client.updateCronJob).toHaveBeenCalledWith("one", { name: "renamed" }, target));
});
