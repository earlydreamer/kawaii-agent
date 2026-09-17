/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionSummary, OAuthProvider } from "../../shared/protocol";
import { AccountsPanel } from "./AccountsPanel";

const target = { baseUrl: "http://gw", profileId: "p1" } as ConnectionSummary;

const providers: OAuthProvider[] = [
  { id: "nous", name: "Nous", flow: "device_code", cliCommand: "hermes auth add nous", disconnectable: true,
    status: { loggedIn: false } },
  { id: "anthropic", name: "Anthropic", flow: "pkce", disconnectable: true,
    status: { loggedIn: true, sourceLabel: "PKCE 로그인", tokenPreview: "…zz", expiresAt: "2027-01-01" } },
  { id: "claude-code", name: "Claude Code", flow: "external", cliCommand: "claude setup-token",
    disconnectable: false, disconnectHint: "claude CLI 자격은 `claude /logout`으로 해제해줘",
    status: { loggedIn: true, sourceLabel: "claude CLI" } },
];

function mockClient(overrides: Record<string, unknown> = {}) {
  const client = {
    listOAuthProviders: vi.fn().mockResolvedValue(providers),
    startOAuthLogin: vi.fn(),
    submitOAuthCode: vi.fn(),
    pollOAuthSession: vi.fn(),
    cancelOAuthSession: vi.fn().mockResolvedValue({ ok: true, sessionId: "s1" }),
    disconnectOAuthProvider: vi.fn().mockResolvedValue({ ok: true, provider: "nous" }),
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

describe("AccountsPanel", () => {
  it("lists providers with status and shows external providers as CLI guidance without a login button", async () => {
    const client = mockClient();
    render(<AccountsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "계정 목록 불러오기" }));
    await waitFor(() => expect(client.listOAuthProviders).toHaveBeenCalledWith(target));
    expect(await screen.findByText("Nous")).toBeTruthy();
    expect(screen.getByText(/로그인 안 됨/)).toBeTruthy();
    expect(screen.getByText(/…zz/)).toBeTruthy();
    // external은 시작 버튼이 아니라 CLI 안내다.
    expect(screen.getByText(/claude setup-token/)).toBeTruthy();
    const claudeRow = screen.getByText("Claude Code").closest("li")!;
    expect(Array.from(claudeRow.querySelectorAll("button")).some((b) => /로그인/.test(b.textContent ?? ""))).toBe(false);
    // 해제 불가 provider는 버튼 대신 서버 안내 문구.
    expect(screen.getByText(/claude \/logout/)).toBeTruthy();
  });

  it("runs a device-code login: code display, verification link, polling, and cancel", async () => {
    vi.useFakeTimers();
    try {
      const client = mockClient();
      client.startOAuthLogin.mockResolvedValue({
        sessionId: "s1", flow: "device_code", userCode: "ABCD-1234",
        verificationUrl: "https://verify.example", pollInterval: 2,
      });
      client.pollOAuthSession.mockResolvedValue({ sessionId: "s1", status: "pending" });
      render(<AccountsPanel target={target} disabled={false} />);
      fireEvent.click(screen.getByRole("button", { name: "계정 목록 불러오기" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const nousRow = screen.getByText("Nous").closest("li")!;
      fireEvent.click(Array.from(nousRow.querySelectorAll("button")).find((b) => b.textContent === "로그인")!);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(client.startOAuthLogin).toHaveBeenCalledWith("nous", target);
      expect(screen.getByText("ABCD-1234")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "인증 페이지 열기" }));
      expect(client.openExternal).toHaveBeenCalledWith("https://verify.example");
      // 폴링이 서버 간격으로 돈다.
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
      expect(client.pollOAuthSession).toHaveBeenCalledWith("nous", "s1", target);
      // 취소 → 세션 취소 호출 + pending 해제.
      fireEvent.click(screen.getByRole("button", { name: "로그인 취소" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(client.cancelOAuthSession).toHaveBeenCalledWith("s1", target);
      expect(screen.queryByText("ABCD-1234")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a pkce login: opens the auth URL and submits the pasted code", async () => {
    const client = mockClient();
    client.startOAuthLogin.mockResolvedValue({
      sessionId: "s9", flow: "pkce", authUrl: "https://auth.example", expiresIn: 600,
    });
    client.submitOAuthCode.mockResolvedValue({ ok: true, status: "approved" });
    render(<AccountsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "계정 목록 불러오기" }));
    await screen.findByText("Anthropic");
    const row = screen.getByText("Anthropic").closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "다시 로그인")!);
    await waitFor(() => expect(client.startOAuthLogin).toHaveBeenCalledWith("anthropic", target));
    await waitFor(() => expect(client.openExternal).toHaveBeenCalledWith("https://auth.example"));
    fireEvent.change(screen.getByLabelText("인증 코드"), { target: { value: "code#state" } });
    fireEvent.click(screen.getByRole("button", { name: "코드 제출" }));
    await waitFor(() => expect(client.submitOAuthCode).toHaveBeenCalledWith("anthropic", "s9", "code#state", target));
    // 완료 안내는 진행 카드와 상단 알림 두 곳에 표시된다.
    expect((await screen.findAllByText(/로그인이 완료됐어/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(client.listOAuthProviders).toHaveBeenCalledTimes(2));
  });

  it("surfaces a start rejection (external/unsupported) as an error, not a fake session", async () => {
    const client = mockClient();
    client.startOAuthLogin.mockRejectedValue(new Error("이 provider는 앱에서 로그인을 시작할 수 없어"));
    render(<AccountsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "계정 목록 불러오기" }));
    await screen.findByText("Nous");
    const row = screen.getByText("Nous").closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "로그인")!);
    expect(await screen.findByText(/앱에서 로그인을 시작할 수 없어/)).toBeTruthy();
    expect(screen.queryByText(/인증 코드:/)).toBeNull();
  });

  it("disconnects a provider only after confirmation", async () => {
    const client = mockClient();
    render(<AccountsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "계정 목록 불러오기" }));
    await screen.findByText("Anthropic");
    const row = screen.getByText("Anthropic").closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "연결 해제")!);
    expect(client.disconnectOAuthProvider).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "해제 확인" }));
    await waitFor(() => expect(client.disconnectOAuthProvider).toHaveBeenCalledWith("anthropic", target));
    expect(await screen.findByText(/연결을 해제했어/)).toBeTruthy();
  });
});
