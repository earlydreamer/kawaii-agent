import idleArt from "../assets/char/idle.png";
import thinkingArt from "../assets/char/thinking.png";
import speakingArt from "../assets/char/speaking.png";
import workingArt from "../assets/char/working.png";
import awaitingArt from "../assets/char/awaiting.png";
import errorArt from "../assets/char/error.png";

const EMOTES: Record<string, string> = {
  idle: idleArt,
  thinking: thinkingArt,
  speaking: speakingArt,
  working: workingArt,
  "awaiting-action": awaitingArt,
  error: errorArt,
};

export function Avatar({ state }: { state: string }) {
  return (
    <section
      className={`avatar avatar-${state}`}
      aria-label={`캐릭터 상태: ${state}`}
    >
      <div className="avatar-aura" aria-hidden="true">
        <span className="aura-blob aura-blob-a" />
        <span className="aura-blob aura-blob-b" />
      </div>
      <div className="avatar-glow" aria-hidden="true" />
      <div className="avatar-image-frame" aria-hidden="true">
        <img
          className="avatar-image"
          src={EMOTES[state] ?? idleArt}
          alt=""
          draggable={false}
        />
      </div>
      <div className="avatar-orbit" aria-hidden="true">
        <span className="avatar-particle" />
        <span className="avatar-particle" />
        <span className="avatar-particle" />
      </div>
      <div className="avatar-ring" aria-hidden="true" />
      <div className="avatar-shadow" aria-hidden="true" />
    </section>
  );
}
