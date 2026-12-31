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
  BUILTIN_KESHIN_AVATAR_PACK,
  avatarAssetUrl,
  isKeshinAvatarManifest,
  resolveStateLayers,
  type AvatarPackManifest,
} from "../../shared/avatar-pack";
import { characterStateLabel } from "../lib/format";
import { KeshinAvatar, type KeshinTwinState } from "./KeshinAvatar";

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
  typing: greetingArt,
  dragging: awaitingArt,
  sleepy: sleepyArt,
};

/** 선택된 팩의 avatar.json을 IPC로 읽는다. 실패·미선택이면 undefined → 내장 PNG 폴백. */
export function useAvatarManifest(pack: string | undefined): AvatarPackManifest | undefined {
  const [manifest, setManifest] = useState<AvatarPackManifest>();
  useEffect(() => {
    setManifest(undefined);
    if (!pack || typeof window.agentClient?.getAvatarManifest !== "function") return;
    let stale = false;
    void Promise.resolve().then(() => window.agentClient.getAvatarManifest(pack))
      .then((value) => { if (!stale) setManifest(value); })
      .catch(() => { if (!stale) setManifest(undefined); });
    return () => { stale = true; };
  }, [pack]);
  return manifest;
}

/** 팩마다 별도 수명으로 레이어 조회와 실패를 보관한다. */
function AvatarArt({ state, pack, manifestProp, mini, paused, reducedMotion, gazeHint, initialTwinChibi, twinChibi, onTwinStateChange }: {
  state: string;
  pack?: string;
  manifestProp?: AvatarPackManifest;
  mini: boolean;
  paused: boolean;
  reducedMotion: boolean;
  gazeHint?: { nx: number; ny: number };
  initialTwinChibi?: boolean;
  twinChibi?: boolean;
  onTwinStateChange?: (state: KeshinTwinState) => void;
}) {
  const fetchedManifest = useAvatarManifest(manifestProp ? undefined : pack);
  const manifest = manifestProp ?? fetchedManifest;
  const [layerError, setLayerError] = useState(false);
  const [keshinReady, setKeshinReady] = useState(false);
  if (pack && manifest && !layerError && isKeshinAvatarManifest(manifest)) {
    if (mini) {
      const useEmotes = pack === BUILTIN_KESHIN_AVATAR_PACK || !manifest.preview;
      const src = useEmotes ? EMOTES[state] ?? idleArt : avatarAssetUrl(pack, manifest.preview!);
      return <img
        className="avatar-mini-image"
        src={src}
        alt=""
        draggable={false}
        onError={!useEmotes ? () => setLayerError(true) : undefined}
      />;
    }
    if (reducedMotion) {
      return <img className="avatar-image" src={EMOTES[state] ?? idleArt} alt="" draggable={false} />;
    }
    return (
      <>
        {!keshinReady ? <img className="avatar-image" src={EMOTES[state] ?? idleArt} alt="" draggable={false} /> : null}
        <KeshinAvatar
          pack={pack}
          state={state}
          paused={paused}
          gazeHint={gazeHint}
          hidden={!keshinReady}
          initialTwinChibi={initialTwinChibi}
          twinChibi={twinChibi}
          onTwinStateChange={onTwinStateChange}
          onReady={() => setKeshinReady(true)}
          onError={() => setLayerError(true)}
        />
      </>
    );
  }
  const layers = pack && manifest && !layerError && !isKeshinAvatarManifest(manifest)
    ? resolveStateLayers(manifest, state)
    : undefined;
  if (mini) {
    const src = layers && pack ? avatarAssetUrl(pack, layers[0]) : EMOTES[state] ?? idleArt;
    return <img
      className="avatar-mini-image"
      src={src}
      alt=""
      draggable={false}
      onError={layers ? () => setLayerError(true) : undefined}
    />;
  }
  return layers && pack
    ? layers.map((rel) => <img
      key={rel}
      className="avatar-layer"
      src={avatarAssetUrl(pack, rel)}
      alt=""
      draggable={false}
      onError={() => setLayerError(true)}
    />)
    : <img className="avatar-image" src={EMOTES[state] ?? idleArt} alt="" draggable={false} />;
}

export function Avatar({
  state,
  ariaState,
  pack,
  manifest,
  size,
  reaction,
  gazeHint,
  lifted,
  paused: pausedProp = false,
  initialTwinChibi,
  twinChibi,
  onTwinStateChange,
}: {
  state: string;
  ariaState?: string;
  pack?: string;
  manifest?: AvatarPackManifest;
  size?: "mini";
  reaction?: { name: string; seq: number };
  gazeHint?: { nx: number; ny: number };
  lifted?: boolean;
  paused?: boolean;
  initialTwinChibi?: boolean;
  twinChibi?: boolean;
  onTwinStateChange?: (state: KeshinTwinState) => void;
}) {
  // 한 번만 재생되는 몸 움직임 — seq가 바뀌면 속성을 비웠다 다시 채워 같은 반응도 재생한다.
  const [liveReaction, setLiveReaction] = useState<string>();
  useEffect(() => {
    if (!reaction) { setLiveReaction(undefined); return; }
    setLiveReaction(undefined);
    const frame = requestAnimationFrame(() => setLiveReaction(reaction.name));
    return () => cancelAnimationFrame(frame);
  }, [reaction?.name, reaction?.seq]);
  // 창이 숨겨지면 애니메이션을 멈춘다 — data-paused가 animation-play-state를 잠근다.
  const [docHidden, setDocHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const onVisibility = () => setDocHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const [reducedMotion, setReducedMotion] = useState(() => (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false
  ));
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches);
    update();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    mq.addListener?.(update);
    return () => mq.removeListener?.(update);
  }, []);
  const paused = docHidden || pausedProp;
  if (size === "mini") {
    return (
      <span className={`avatar-mini avatar-${state}`} aria-hidden="true">
        <span className="avatar-mini-clip">
          <AvatarArt key={pack ?? ""} state={state} pack={pack} manifestProp={manifest} mini paused={paused} reducedMotion={reducedMotion} />
        </span>
      </span>
    );
  }
  return (
    <section
      className={`avatar avatar-${state}`}
      aria-label={`캐릭터 상태: ${characterStateLabel(ariaState ?? state)}`}
      data-reaction={liveReaction}
      data-lifted={lifted || undefined}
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
        <AvatarArt
          key={pack ?? ""}
          state={state}
          pack={pack}
          manifestProp={manifest}
          mini={false}
          paused={paused}
          reducedMotion={reducedMotion}
          gazeHint={gazeHint}
          initialTwinChibi={initialTwinChibi}
          twinChibi={twinChibi}
          onTwinStateChange={onTwinStateChange}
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
