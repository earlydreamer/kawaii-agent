import { useEffect, useState } from "react";
import idleArt from "../assets/char/idle.png";
import thinkingArt from "../assets/char/thinking.png";
import speakingArt from "../assets/char/speaking.png";
import workingArt from "../assets/char/working.png";
import awaitingArt from "../assets/char/awaiting.png";
import errorArt from "../assets/char/error.png";
import toolErrorArt from "../assets/char/tool-error.png";
import doneArt from "../assets/char/done.png";
import okArt from "../assets/char/ok.png";
import greetingArt from "../assets/char/greeting.png";
import sleepyArt from "../assets/char/sleepy.png";
import {
  avatarAssetUrl,
  resolveStateLayers,
  type AvatarPackManifest,
} from "../../shared/avatar-pack";

const EMOTES: Record<string, string> = {
  idle: idleArt,
  thinking: thinkingArt,
  speaking: speakingArt,
  working: workingArt,
  "awaiting-action": awaitingArt,
  error: errorArt,
  "tool-error": toolErrorArt,
  // 연결 오류 전용 아트는 없다 — 실행 실패와 구분하되 같은 error 아트를 쓴다.
  "connection-error": errorArt,
  done: doneArt,
  // run.completed가 보내는 기존 상태 키 — done과 같은 아트를 쓴다.
  celebrating: doneArt,
  ok: okArt,
  greeting: greetingArt,
  sleepy: sleepyArt,
};

/** 선택된 팩의 avatar.json을 IPC로 읽는다. 실패·미선택이면 undefined → 내장 PNG 폴백. */
function useAvatarManifest(pack: string | undefined): AvatarPackManifest | undefined {
  const [manifest, setManifest] = useState<AvatarPackManifest>();
  useEffect(() => {
    setManifest(undefined);
    if (!pack) return;
    let stale = false;
    void Promise.resolve().then(() => window.agentClient.getAvatarManifest(pack))
      .then((value) => { if (!stale) setManifest(value); })
      .catch(() => { if (!stale) setManifest(undefined); });
    return () => { stale = true; };
  }, [pack]);
  return manifest;
}

export function Avatar({ state, pack, size, reaction }: {
  state: string;
  pack?: string;
  size?: "mini";
  reaction?: { name: string; seq: number };
}) {
  const manifest = useAvatarManifest(pack);
  // 실행 중 레이어 파일이 삭제·손상되면 부분 렌더 대신 내장 PNG로 내린다.
  const [layerError, setLayerError] = useState(false);
  useEffect(() => { setLayerError(false); }, [pack, manifest]);
  // 한 번만 재생되는 몸 움직임 — seq가 바뀌면 속성을 비웠다 다시 채워 같은 반응도 재생한다.
  const [liveReaction, setLiveReaction] = useState<string>();
  useEffect(() => {
    if (!reaction) { setLiveReaction(undefined); return; }
    setLiveReaction(undefined);
    const frame = requestAnimationFrame(() => setLiveReaction(reaction.name));
    return () => cancelAnimationFrame(frame);
  }, [reaction?.name, reaction?.seq]);
  // 창이 숨겨지면 애니메이션을 멈춘다 — data-paused가 animation-play-state를 잠근다.
  const [paused, setPaused] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const onVisibility = () => setPaused(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const layers = pack && manifest && !layerError ? resolveStateLayers(manifest, state) : undefined;
  if (size === "mini") {
    const src = layers && pack ? avatarAssetUrl(pack, layers[0]) : EMOTES[state] ?? idleArt;
    return (
      <span className={`avatar-mini avatar-${state}`} aria-hidden="true">
        <span className="avatar-mini-clip">
          <img
            className="avatar-mini-image"
            src={src}
            alt=""
            draggable={false}
            onError={() => setLayerError(true)}
          />
        </span>
      </span>
    );
  }
  return (
    <section
      className={`avatar avatar-${state}`}
      aria-label={`캐릭터 상태: ${state}`}
      data-reaction={liveReaction}
      data-paused={paused || undefined}
      onAnimationEnd={(event) => {
        if (event.animationName.startsWith("avatar-react-")) setLiveReaction(undefined);
      }}
    >
      <div className="avatar-aura" aria-hidden="true">
        <span className="aura-blob aura-blob-a" />
        <span className="aura-blob aura-blob-b" />
      </div>
      <div className="avatar-glow" aria-hidden="true" />
      <div className="avatar-image-frame" aria-hidden="true">
        {layers && pack
          ? layers.map((rel) => (
            <img
              key={rel}
              className="avatar-layer"
              src={avatarAssetUrl(pack, rel)}
              alt=""
              draggable={false}
              onError={() => setLayerError(true)}
            />
          ))
          : (
            <img
              className="avatar-image"
              src={EMOTES[state] ?? idleArt}
              alt=""
              draggable={false}
            />
          )}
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
