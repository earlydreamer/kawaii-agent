/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionSummary, EnvVarRow } from "../../shared/protocol";
import { CredentialsPanel } from "./CredentialsPanel";

const target = { baseUrl: "http://gw", profileId: "p1" } as ConnectionSummary;

const envRows: EnvVarRow[] = [
  { key: "OPENAI_API_KEY", isSet: true, redactedValue: "sk-…xyz", description: "OpenAI 키", url: "https://openai", category: "model", isPassword: true, tools: ["chat"], advanced: false, channelManaged: false, provider: "openai", providerLabel: "OpenAI", custom: false },
  { key: "RARE_KEY", isSet: false, description: "", category: "misc", isPassword: false, tools: [], advanced: true, channelManaged: false, custom: false },
  { key: "TELEGRAM_BOT_TOKEN", isSet: true, description: "", category: "messaging", isPassword: true, tools: [], advanced: false, channelManaged: true, custom: false },
  { key: "MY_CUSTOM", isSet: true, redactedValue: "…9", description: "", category: "custom", isPassword: true, tools: [], advanced: false, channelManaged: false, custom: true },
];

function mockClient(overrides: Record<string, unknown> = {}) {
  const client = {
    getEnvVars: vi.fn().mockResolvedValue(envRows),
    setEnvVar: vi.fn().mockResolvedValue({ ok: true, key: "K", configUpdates: [] }),
    deleteEnvVar: vi.fn().mockResolvedValue({ ok: true, key: "K", removed: true, poolPruned: [], providers: [], configScrubbed: [] }),
    revealEnvVar: vi.fn().mockResolvedValue({ key: "OPENAI_API_KEY", value: "sk-plain" }),
    validateProviderCredential: vi.fn().mockResolvedValue({ ok: true, reachable: true, message: "" }),
    openExternal: vi.fn().mockResolvedValue(undefined),
    onManagementWindowHidden: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  };
  Object.defineProperty(window, "agentClient", { configurable: true, value: client });
  return client;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "agentClient");
});

describe("CredentialsPanel", () => {
  it("lists keys grouped by provider, hides channel-managed, and gates advanced behind a toggle", async () => {
    const client = mockClient();
    render(<CredentialsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "키 목록 불러오기" }));
    await waitFor(() => expect(client.getEnvVars).toHaveBeenCalledWith(target));
    expect(await screen.findByText("OPENAI_API_KEY")).toBeTruthy();
    expect(screen.getByText("MY_CUSTOM")).toBeTruthy();
    // channel_managed는 Channels 카드 소유 — Keys 표면에 나오지 않는다.
    expect(screen.queryByText("TELEGRAM_BOT_TOKEN")).toBeNull();
    // advanced·미설정 키는 기본 숨김이다.
    expect(screen.queryByText("RARE_KEY")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "고급 키도 보기" }));
    expect(await screen.findByText("RARE_KEY")).toBeTruthy();
  });

  it("validates then saves a draft, clears it on success, and keeps it on failure", async () => {
    const client = mockClient();
    render(<CredentialsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "키 목록 불러오기" }));
    await screen.findByText("OPENAI_API_KEY");

    const input = screen.getByLabelText("OPENAI_API_KEY 값");
    fireEvent.change(input, { target: { value: "sk-new" } });
    // 검증 → 확인됨 메시지.
    const row = input.closest("li")!;
    const validateButton = Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "검증")!;
    fireEvent.click(validateButton);
    await waitFor(() => expect(client.validateProviderCredential).toHaveBeenCalledWith("OPENAI_API_KEY", "sk-new", undefined, target));
    expect(await screen.findByText("키를 확인했어.")).toBeTruthy();

    // 저장 → draft 비움 + 서버 재조회.
    const saveButton = Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "저장")!;
    fireEvent.click(saveButton);
    await waitFor(() => expect(client.setEnvVar).toHaveBeenCalledWith("OPENAI_API_KEY", "sk-new", target));
    await waitFor(() => expect(client.getEnvVars).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));

    // 실패 시 draft 유지.
    client.setEnvVar.mockRejectedValueOnce(new Error("서버가 저장을 거부했어"));
    fireEvent.change(input, { target: { value: "sk-bad" } });
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "저장")!);
    expect(await screen.findByText(/서버가 저장을 거부했어/)).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe("sk-bad");
  });

  it("reveals a value on explicit click only and auto-hides it", async () => {
    vi.useFakeTimers();
    try {
      const client = mockClient();
      render(<CredentialsPanel target={target} disabled={false} />);
      fireEvent.click(screen.getByRole("button", { name: "키 목록 불러오기" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText("OPENAI_API_KEY")).toBeTruthy();
      // 평문은 사용자가 누르기 전까지 어디에도 없다.
      expect(screen.queryByText("sk-plain")).toBeNull();
      expect(client.revealEnvVar).not.toHaveBeenCalled();
      const input = screen.getByLabelText("OPENAI_API_KEY 값");
      const row = input.closest("li")!;
      fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "잠깐 보기")!);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(client.revealEnvVar).toHaveBeenCalledWith("OPENAI_API_KEY", target);
      expect(screen.getByText("sk-plain")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
      expect(screen.queryByText("sk-plain")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("deletes a key only after explicit confirmation and refreshes", async () => {
    const client = mockClient();
    render(<CredentialsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "키 목록 불러오기" }));
    await screen.findByText("OPENAI_API_KEY");
    const input = screen.getByLabelText("OPENAI_API_KEY 값");
    const row = input.closest("li")!;
    // 한 번 누르면 확인 버튼으로 바뀌고, 바로 삭제되지 않는다.
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "삭제")!);
    expect(client.deleteEnvVar).not.toHaveBeenCalled();
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "삭제 확인")!);
    await waitFor(() => expect(client.deleteEnvVar).toHaveBeenCalledWith("OPENAI_API_KEY", target));
    await waitFor(() => expect(client.getEnvVars).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/모든 저장소에서 삭제했어/)).toBeTruthy();
  });

  it("saves a custom key through the same path", async () => {
    const client = mockClient();
    render(<CredentialsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "키 목록 불러오기" }));
    await screen.findByText("키 직접 추가");
    fireEvent.change(screen.getByLabelText("새 키 이름"), { target: { value: "NEW_KEY" } });
    fireEvent.change(screen.getByLabelText("새 키 값"), { target: { value: "v1" } });
    fireEvent.click(screen.getByRole("button", { name: "추가" }));
    await waitFor(() => expect(client.setEnvVar).toHaveBeenCalledWith("NEW_KEY", "v1", target));
    await waitFor(() => expect((screen.getByLabelText("새 키 이름") as HTMLInputElement).value).toBe(""));
  });
});
