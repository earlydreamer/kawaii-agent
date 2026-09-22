import { useEffect, useState } from "react";
import type { ConnectionDraft, ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { profileDisplayName, serverProfileSuffix, toErrorMessage } from "../lib/format";
import { ProfilePicker } from "../components/ProfilePicker";
import { CredentialsPanel } from "../components/CredentialsPanel";
import { AccountsPanel } from "../components/AccountsPanel";
import { ScheduledJobsPanel } from "../components/ScheduledJobsPanel";
import { ToolsetsPanel } from "../components/ToolsetsPanel";
import { ProfileSkillsPanel } from "../components/ProfileSkillsPanel";
import { SkillsHubPanel } from "../components/SkillsHubPanel";
import { McpServersPanel } from "../components/McpServersPanel";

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
  const connected = connection.state === "connected";
  busy = Boolean(connection.managementBlockReason) || busy;
  const companionName = profileDisplayName(connection.profileId, connection.model);
  const targetKey = JSON.stringify([connection.baseUrl, connection.profileId, connection.generation]);

  useEffect(() => {
    setPendingProfile(undefined);
    setApplyError(undefined);
  }, [targetKey]);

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

  return (
    <main className="auxiliary-surface management-surface">
      <header className="auxiliary-header drag-region">
        <div>
          <p className="eyebrow">MANAGEMENT</p>
          <h1>관리</h1>
        </div>
        <button
          className="quiet-button no-drag"
          onClick={() => void window.agentClient.closeCurrentWindow()}
        >
          닫기
        </button>
      </header>
      <p className="connection-line">
        {connection.state} · {companionName + serverProfileSuffix(connection.profileId, connection.serverProfile)} · {connection.baseUrl ?? "주소 확인 중"}
        {busy ? " · 실행 중" : ""}
      </p>
      {connection.managementBlockReason ? <p className="muted" role="status">{connection.managementBlockReason} 목록 조회는 계속할 수 있어.</p> : null}
      <div className="management-body">
        <div className="management-card">
          <h3>프로필</h3>
          {connected ? (
            <ProfilePicker
              key={JSON.stringify(["profiles", connection.baseUrl, connection.profileId, connection.generation])}
              target={connection}
              value={pendingProfile ?? connection.profileId ?? ""}
              disabled={busy || applying}
              onSelect={setPendingProfile}
              selectionNote="선택한 프로필은 ‘전환’ 버튼으로 적용해요. profile ID 직접 입력은 연결 설정에 있어요."
            />
          ) : (
            <p className="muted">서버에 연결하면 프로필 목록을 불러올 수 있어.</p>
          )}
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
        <div className="management-card">
          {connected ? (
            <CredentialsPanel
              key={JSON.stringify(["credentials", connection.baseUrl, connection.profileId, connection.generation])}
              target={connection}
              disabled={busy}
            />
          ) : (
            <p className="muted">인증 · 환경 키는 서버에 연결한 뒤 조회할 수 있어.</p>
          )}
        </div>
        <div className="management-card">
          {connected ? (
            <AccountsPanel
              key={JSON.stringify(["accounts", connection.baseUrl, connection.profileId, connection.generation])}
              target={connection}
              disabled={busy}
            />
          ) : (
            <p className="muted">계정 로그인은 서버에 연결한 뒤 조회할 수 있어.</p>
          )}
        </div>
        <div className="management-card">
          {connected ? (
            <ScheduledJobsPanel
              key={JSON.stringify(["cron-jobs", connection.baseUrl, connection.profileId, connection.generation])}
              target={connection}
              disabled={!connection.profileId}
            />
          ) : (
            <p className="muted">예약 작업은 서버에 연결한 뒤 조회할 수 있어.</p>
          )}
        </div>
        <div className="management-card">
          {connected ? (
            <ToolsetsPanel
              key={JSON.stringify(["toolsets", connection.baseUrl, connection.profileId, connection.generation])}
              target={connection}
              disabled={busy}
            />
          ) : (
            <p className="muted">도구 구성은 서버에 연결한 뒤 조회할 수 있어.</p>
          )}
        </div>
        <div className="management-card">
          {connected ? (
            <ProfileSkillsPanel
              key={JSON.stringify(["profile-skills", connection.baseUrl, connection.profileId, connection.generation])}
              target={connection}
              disabled={busy}
            />
          ) : (
            <p className="muted">스킬 설정은 서버에 연결한 뒤 조회할 수 있어.</p>
          )}
        </div>
        <div className="management-card">
          {connected ? (
            <SkillsHubPanel
              key={JSON.stringify(["skills-hub", connection.baseUrl, connection.profileId, connection.generation])}
              target={connection}
              disabled={busy}
            />
          ) : (
            <p className="muted">Skills Hub는 서버에 연결한 뒤 조회할 수 있어.</p>
          )}
        </div>
        <div className="management-card">
          {connected ? (
            <McpServersPanel
              key={JSON.stringify(["mcp-servers", connection.baseUrl, connection.profileId, connection.generation])}
              target={connection}
              disabled={busy}
            />
          ) : (
            <p className="muted">MCP 서버는 서버에 연결한 뒤 조회할 수 있어.</p>
          )}
        </div>
      </div>
    </main>
  );
}
