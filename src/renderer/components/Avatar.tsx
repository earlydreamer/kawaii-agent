import { characterStateLabel } from "../lib/format";

export function Avatar({ state }: { state: string }) {
  return (
    <section
      className={`avatar avatar-${state} drag-region`}
      aria-label={`캐릭터 상태: ${state}`}
    >
      <div className="avatar-orb" aria-hidden="true">
        <div className="avatar-glow" />
        <div className="avatar-orbit">
          <span className="avatar-particle" />
          <span className="avatar-particle" />
          <span className="avatar-particle" />
        </div>
        <div className="avatar-core">
          <div className="avatar-face">
            <div className="avatar-eyes">
              <span className="avatar-eye" />
              <span className="avatar-eye" />
            </div>
            <span className="avatar-mouth" />
          </div>
        </div>
        <div className="avatar-ring" />
      </div>
      <span className="avatar-label">{characterStateLabel(state)}</span>
    </section>
  );
}
