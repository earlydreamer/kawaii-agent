import { useEffect, useState, type ReactNode } from "react";
import type { ConnectionDraft, ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { connectionStateLabel, profileDisplayName, serverProfileSuffix, toErrorMessage } from "../lib/format";
import { ProfilePicker } from "../components/ProfilePicker";
import { CredentialsPanel } from "../components/CredentialsPanel";
import { AccountsPanel } from "../components/AccountsPanel";
import { ScheduledJobsPanel } from "../components/ScheduledJobsPanel";
import { ToolsetsPanel } from "../components/ToolsetsPanel";
import { ProfileSkillsPanel } from "../components/ProfileSkillsPanel";
import { SkillsHubPanel } from "../components/SkillsHubPanel";
import { McpServersPanel } from "../components/McpServersPanel";

const AREA_STORAGE_KEY = "management-area";

type ManagementArea = "profiles" | "accounts" | "credentials" | "toolsets" | "skills" | "hub" | "mcp" | "cron";

const AREA_ICONS: Record<ManagementArea, ReactNode> = {
  profiles: <path d="M3 4.5h10M3 8h10M3 11.5h6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />,
  accounts: <path d="M6 2v3M10 2v3M4.5 5h7v2.5A3.5 3.5 0 018 11a3.5 3.5 0 01-3.5-3.5zM8 11v3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />,
  credentials: <path d="M10.4 3.3l2.3 2.3-6.9 6.9H3.5v-2.3z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" fill="none" />,
  toolsets: <>
    <rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.4" fill="none" />
    <path d="M5 6.5l2 1.5-2 1.5M8.5 10h2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </>,
  skills: <>
    <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="3" stroke="currentColor" strokeWidth="1.4" fill="none" />
    <path d="M9.6 5L6.4 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </>,
  hub: <>
    <circle cx="7" cy="7" r="4.3" stroke="currentColor" strokeWidth="1.4" fill="none" />
    <path d="M10.3 10.3L13.5 13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </>,
  mcp: <>
    <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.4" fill="none" />
    <rect x="9" y="2.5" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.4" fill="none" />
    <rect x="2.5" y="9" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.4" fill="none" />
    <rect x="9" y="9" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.4" fill="none" />
  </>,
  cron: <>
    <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.4" fill="none" />
    <path d="M8 5v3.2l2.1 1.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" fill="none" />
  </>,
};

const AREAS: ReadonlyArray<{ id: ManagementArea; label: string; disconnected: string }> = [
  { id: "profiles", label: "프로필", disconnected: "서버에 연결하면 프로필 목록을 불러올 수 있어." },
  { id: "accounts", label: "계정 로그인", disconnected: "계정 로그인은 서버에 연결한 뒤 조회할 수 있어." },
  { id: "credentials", label: "키 · 환경 변수", disconnected: "인증 · 환경 키는 서버에 연결한 뒤 조회할 수 있어." },
  { id: "toolsets", label: "도구", disconnected: "도구 구성은 서버에 연결한 뒤 조회할 수 있어." },
  { id: "skills", label: "프로필 스킬", disconnected: "스킬 설정은 서버에 연결한 뒤 조회할 수 있어." },
  { id: "hub", label: "Skills Hub", disconnected: "Skills Hub는 서버에 연결한 뒤 조회할 수 있어." },
  { id: "mcp", label: "MCP 서버", disconnected: "MCP 서버는 서버에 연결한 뒤 조회할 수 있어." },
  { id: "cron", label: "예약 작업", disconnected: "예약 작업은 서버에 연결한 뒤 조회할 수 있어." },
];

function initialArea(): ManagementArea {
  const stored = window.localStorage.getItem(AREA_STORAGE_KEY);
  return AREAS.some((area) => area.id === stored) ? (stored as ManagementArea) : "profiles";
}

export function ManagementSurface({
  connection,
  settings,
  busy = false,
}: {
  connection: ConnectionSummary;
  settings?: StoredSettings;
  busy?: boolean;
}) {
  const [pendingProfile, setPendingProfile] = useState<string>();
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string>();
  const [area, setArea] = useState<ManagementArea>(initialArea);
  const connected = connection.state === "connected";
  busy = Boolean(connection.managementBlockReason) || busy;
  const companionName = profileDisplayName(connection.profileId, connection.model);
  const targetKey = JSON.stringify([connection.baseUrl, connection.profileId, connection.generation]);

  useEffect(() => {
    setPendingProfile(undefined);
    setApplyError(undefined);
  }, [targetKey]);

  function selectArea(next: ManagementArea) {
    setArea(next);
    window.localStorage.setItem(AREA_STORAGE_KEY, next);
  }

  async function applyProfile(name: string) {
    if (!settings || busy || applying) return;
    setApplying(true);
    setApplyError(undefined);
    const draft: ConnectionDraft = {
      baseUrl: settings.connection.baseUrl,
      mode: settings.connection.mode,
      routing: "pinned",
      profileId: name,
      closeBehavior: settings.closeBehavior,
    };
    try {
      await window.agentClient.saveConnection(draft, undefined);
      await window.agentClient.connect();
      setPendingProfile(undefined);
    } catch (reason) {
      setApplyError(toErrorMessage(reason));
    } finally {
      setApplying(false);
    }
  }

  const selected = AREAS.find((item) => item.id === area) ?? AREAS[0];

  return (
    <main className="auxiliary-surface management-surface">
      <div className="m-wrap">
        <nav className="m-nav drag-region" aria-label="관리 메뉴">
          <div className="who">
            <b>{companionName + serverProfileSuffix(connection.profileId, connection.serverProfile)}</b>
            <small>{connectionStateLabel(connection.state)} · {connection.baseUrl ?? "주소 확인 중"}{busy ? " · 실행 중" : ""}</small>
          </div>
          {AREAS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="s-mi no-drag"
              aria-label={item.label}
              title={item.label}
              aria-current={item.id === area ? "true" : undefined}
              onClick={() => selectArea(item.id)}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">{AREA_ICONS[item.id]}</svg>
              <span className="lbl"><span>{item.label}</span></span>
            </button>
          ))}
          <span className="m-nav-grow" aria-hidden="true" />
          <button
            type="button"
            className="s-mi no-drag m-close"
            aria-label="닫기"
            title="닫기"
            onClick={() => void window.agentClient.closeCurrentWindow()}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <span className="lbl"><span>닫기</span></span>
          </button>
        </nav>
        <section className="m-main" aria-label={`${selected.label} 패널`}>
          <h1>{selected.label}</h1>
          {connection.managementBlockReason ? <p className="muted" role="status">{connection.managementBlockReason} 목록 조회는 계속할 수 있어.</p> : null}
          {!connected ? <p className="muted">{selected.disconnected}</p> : null}
          {connected && area === "profiles" ? (
            <div className="management-card">
              <ProfilePicker
                key={JSON.stringify(["profiles", connection.baseUrl, connection.profileId, connection.generation])}
                target={connection}
                value={pendingProfile ?? connection.profileId ?? ""}
                disabled={busy || applying}
                onSelect={setPendingProfile}
                selectionNote="선택한 프로필은 ‘전환’ 버튼으로 적용해요. profile ID 직접 입력은 연결 설정에 있어요."
              />
              {pendingProfile && pendingProfile !== connection.profileId ? (
                <div className="button-row">
                  <button
                    className="primary-button"
                    type="button"
                    disabled={!settings || busy || applying}
                    onClick={() => void applyProfile(pendingProfile)}
                  >
                    {applying ? "전환 중…" : `${pendingProfile} 프로필로 전환`}
                  </button>
                  <button
                    className="quiet-button"
                    type="button"
                    disabled={applying}
                    onClick={() => setPendingProfile(undefined)}
                  >
                    선택 취소
                  </button>
                </div>
              ) : null}
              {applyError ? <p className="error-banner" role="alert">{applyError}</p> : null}
              {busy ? <p className="muted">실행이 끝난 뒤 프로필을 바꿀 수 있어.</p> : null}
            </div>
          ) : null}
          {connected && area === "credentials" ? (
            <div className="management-card">
              <CredentialsPanel
                key={JSON.stringify(["credentials", connection.baseUrl, connection.profileId, connection.generation])}
                target={connection}
                disabled={busy}
              />
            </div>
          ) : null}
          {connected && area === "accounts" ? (
            <div className="management-card">
              <AccountsPanel
                key={JSON.stringify(["accounts", connection.baseUrl, connection.profileId, connection.generation])}
                target={connection}
                disabled={busy}
              />
            </div>
          ) : null}
          {connected && area === "cron" ? (
            <div className="management-card">
              <ScheduledJobsPanel
                key={JSON.stringify(["cron-jobs", connection.baseUrl, connection.profileId, connection.generation])}
                target={connection}
                disabled={!connection.profileId}
              />
            </div>
          ) : null}
          {connected && area === "toolsets" ? (
            <div className="management-card">
              <ToolsetsPanel
                key={JSON.stringify(["toolsets", connection.baseUrl, connection.profileId, connection.generation])}
                target={connection}
                disabled={busy}
              />
            </div>
          ) : null}
          {connected && area === "skills" ? (
            <div className="management-card">
              <ProfileSkillsPanel
                key={JSON.stringify(["profile-skills", connection.baseUrl, connection.profileId, connection.generation])}
                target={connection}
                disabled={busy}
              />
            </div>
          ) : null}
          {connected && area === "hub" ? (
            <div className="management-card">
              <SkillsHubPanel
                key={JSON.stringify(["skills-hub", connection.baseUrl, connection.profileId, connection.generation])}
                target={connection}
                disabled={busy}
              />
            </div>
          ) : null}
          {connected && area === "mcp" ? (
            <div className="management-card">
              <McpServersPanel
                key={JSON.stringify(["mcp-servers", connection.baseUrl, connection.profileId, connection.generation])}
                target={connection}
                disabled={busy}
              />
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}
