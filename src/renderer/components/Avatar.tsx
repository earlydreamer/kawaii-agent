import { characterStateLabel } from "../lib/format";

export function Avatar({ state }: { state: string }) {
  return (
    <section
      className={`avatar avatar-${state} drag-region`}
      aria-label={`캐릭터 상태: ${state}`}
    >
      <div className="avatar-glow" />
      <div className="avatar-face" aria-hidden="true">
        ✦
      </div>
      <span>{characterStateLabel(state)}</span>
    </section>
  );
}
