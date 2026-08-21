import type { ConnectionSummary } from "../../shared/protocol";
import type { ActivityItem } from "../types";

export function ActivitySurface({
  activities,
  connection,
}: {
  activities: ActivityItem[];
  connection: ConnectionSummary;
}) {
  return (
    <main className="auxiliary-surface">
      <header className="auxiliary-header drag-region">
        <div>
          <p className="eyebrow">ACTIVITY</p>
          <h1>작업 활동</h1>
        </div>
        <button
          className="quiet-button no-drag"
          onClick={() => void window.agentClient.closeCurrentWindow()}
        >
          닫기
        </button>
      </header>
      <p className="connection-line">
        {connection.state} · {connection.profileId ?? "profile 확인 중"} ·{" "}
        {connection.executionHost ?? "server"}
      </p>
      <section className="activity-list">
        {activities.length === 0 ? <p className="empty-state">아직 받은 작업 활동이 없어.</p> : null}
        {activities.map((activity) => (
          <article
            className={`activity-row activity-${activity.kind}${activity.error ? " activity-error" : ""}`}
            key={activity.id}
          >
            <span className="activity-mark">
              {activity.error ? "✕" : activity.kind === "started" ? "●" : "✓"}
            </span>
            <div>
              <strong>{activity.tool}</strong>
              <p>{activity.kind === "started" ? activity.detail ?? "실행 중" : activity.error ? "실패" : "완료"}</p>
            </div>
            {activity.duration !== undefined ? (
              <time>{activity.duration.toFixed(1)}s</time>
            ) : null}
          </article>
        ))}
      </section>
    </main>
  );
}
