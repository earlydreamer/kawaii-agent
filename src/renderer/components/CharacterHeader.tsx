import type { ConnectionSummary } from "../../shared/protocol";
import { Avatar } from "./Avatar";
import { MoreMenu } from "./MoreMenu";
import { SessionPill } from "./SessionPill";
import { UsageChip } from "./UsageChip";

export function CharacterHeader({
  connection,
  busy,
  sessionCreating,
  activities,
  activityWindowVisible,
  alwaysOnTop,
  clickThrough,
  companionDetached,
  twinAvailable,
  twinChibi,
  onToggleTwin,
  miniAvatar,
  onCreateSession,
  onOpenSettings,
  onCompress,
}: {
  connection: ConnectionSummary;
  busy: boolean;
  sessionCreating: boolean;
  activities: number;
  activityWindowVisible: boolean;
  alwaysOnTop?: boolean;
  clickThrough?: boolean;
  companionDetached?: boolean;
  twinAvailable?: boolean;
  twinChibi?: boolean;
  onToggleTwin?: () => void;
  miniAvatar?: { state: string; pack?: string };
  onCreateSession: () => void;
  onOpenSettings: () => void;
  onCompress?: () => void;
}) {
  return (
    <header className="surface-header drag-region">
      {miniAvatar ? <Avatar state={miniAvatar.state} pack={miniAvatar.pack} size="mini" /> : null}
      <SessionPill connection={connection} busy={busy} />
      <div className="header-actions no-drag">
        <button
          className="icon-button"
          onClick={onCreateSession}
          aria-label="새 세션"
          disabled={connection.state !== "connected" || sessionCreating}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        <UsageChip connection={connection} />
        <MoreMenu
          activities={activities}
          activityWindowVisible={activityWindowVisible}
          alwaysOnTop={alwaysOnTop}
          clickThrough={clickThrough}
          companionDetached={companionDetached}
          twinAvailable={twinAvailable}
          twinChibi={twinChibi}
          onToggleTwin={onToggleTwin}
          onOpenSettings={onOpenSettings}
          onCompress={onCompress}
        />
        <button
          className="icon-button close-button"
          onClick={() => void window.agentClient.closeCurrentWindow()}
          aria-label="창 닫기"
        >
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </header>
  );
}
