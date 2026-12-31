import { useEffect, useRef } from "react";
import { keshinHostUrl, mapCharacterStateToKeshin } from "../../shared/keshin-compat";

const KESHIN_LOAD_TIMEOUT_MS = 12_000;

export interface KeshinTwinState {
  chibi: boolean;
  moving: boolean;
  ready: boolean;
  failed: boolean;
}

function clampUnit(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

export function KeshinAvatar({
  pack,
  state,
  paused,
  gazeHint,
  hidden = false,
  initialTwinChibi = false,
  twinChibi,
  onTwinStateChange,
  onReady,
  onError,
}: {
  pack: string;
  state: string;
  paused: boolean;
  gazeHint?: { nx: number; ny: number };
  hidden?: boolean;
  initialTwinChibi?: boolean;
  twinChibi?: boolean;
  onTwinStateChange?: (state: KeshinTwinState) => void;
  onReady?: () => void;
  onError: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const readyRef = useRef(false);
  const latestStateRef = useRef(state);
  const latestPausedRef = useRef(paused);
  const latestGazeHintRef = useRef(gazeHint);
  const latestTwinChibiRef = useRef(twinChibi);
  const onTwinStateChangeRef = useRef(onTwinStateChange);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  // Lock initial `?chibi=1` per pack so toggling twinChibi never reloads the iframe.
  const initialChibiByPackRef = useRef<{ pack: string; chibi: boolean }>({
    pack,
    chibi: initialTwinChibi,
  });
  if (initialChibiByPackRef.current.pack !== pack) {
    initialChibiByPackRef.current = { pack, chibi: initialTwinChibi };
  }
  const initialChibi = initialChibiByPackRef.current.chibi;

  latestStateRef.current = state;
  latestPausedRef.current = paused;
  latestGazeHintRef.current = gazeHint;
  latestTwinChibiRef.current = twinChibi;
  onTwinStateChangeRef.current = onTwinStateChange;
  onReadyRef.current = onReady;
  onErrorRef.current = onError;

  const post = (message: Record<string, unknown>) => {
    try {
      frameRef.current?.contentWindow?.postMessage(message, "*");
    } catch {
      // Ignore detached iframe window.
    }
  };

  useEffect(() => {
    readyRef.current = false;
    // React clears frameRef.current before running unmount cleanups, so keep the window reference locally.
    let frameWindow: Window | null = frameRef.current?.contentWindow ?? null;
    const timeout = window.setTimeout(() => {
      if (!readyRef.current) onErrorRef.current();
    }, KESHIN_LOAD_TIMEOUT_MS);

    const onMessage = (event: MessageEvent) => {
      const currentWindow = frameRef.current?.contentWindow;
      if (!currentWindow || event.source !== currentWindow) return;
      frameWindow = currentWindow;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "kawaii:keshin:ready") {
        window.clearTimeout(timeout);
        readyRef.current = true;
        onReadyRef.current?.();
        const directive = mapCharacterStateToKeshin(latestStateRef.current);
        post({ type: "kawaii:keshin:pause", paused: latestPausedRef.current });
        post({
          type: "kawaii:keshin:state",
          stateKey: latestStateRef.current,
          ...directive,
          ...(latestGazeHintRef.current ? { pointerHint: latestGazeHintRef.current } : {}),
        });
        if (latestTwinChibiRef.current !== undefined && latestTwinChibiRef.current !== initialChibiByPackRef.current.chibi) {
          post({ type: "kawaii:keshin:twin", chibi: latestTwinChibiRef.current });
        }
      } else if (data.type === "kawaii:keshin:twin-state") {
        onTwinStateChangeRef.current?.({
          chibi: data.chibi === true,
          moving: data.moving === true,
          ready: data.ready === true,
          failed: data.failed === true,
        });
      } else if (data.type === "kawaii:keshin:error") {
        window.clearTimeout(timeout);
        onErrorRef.current();
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      readyRef.current = false;
      try {
        (frameWindow ?? frameRef.current?.contentWindow)?.postMessage({ type: "kawaii:keshin:dispose" }, "*");
      } catch {
        // Ignore detached iframe window.
      }
    };
  }, [pack]);

  useEffect(() => {
    if (!readyRef.current) return;
    post({
      type: "kawaii:keshin:state",
      stateKey: state,
      ...mapCharacterStateToKeshin(state),
      ...(latestGazeHintRef.current ? { pointerHint: latestGazeHintRef.current } : {}),
    });
  }, [state]);

  useEffect(() => {
    if (!readyRef.current || twinChibi === undefined) return;
    post({ type: "kawaii:keshin:twin", chibi: twinChibi });
  }, [twinChibi]);

  useEffect(() => {
    if (!readyRef.current || !gazeHint) return;
    post({
      type: "kawaii:keshin:pointer",
      nx: clampUnit(gazeHint.nx),
      ny: clampUnit(gazeHint.ny),
      source: "hint",
    });
  }, [gazeHint?.nx, gazeHint?.ny]);

  useEffect(() => {
    if (!readyRef.current) return;
    post({ type: "kawaii:keshin:pause", paused });
  }, [paused]);

  useEffect(() => {
    if (paused) return;
    let rafId = 0;
    let pendingCoords: { clientX: number; clientY: number } | undefined;

    const onPointerMove = (event: PointerEvent) => {
      if (!readyRef.current) return;
      pendingCoords = { clientX: event.clientX, clientY: event.clientY };
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const coords = pendingCoords;
        pendingCoords = undefined;
        const frame = frameRef.current;
        if (!coords || !frame || !readyRef.current) return;
        const rect = frame.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = clampUnit(((coords.clientX - rect.left) / rect.width) * 2 - 1);
        const ny = clampUnit(((coords.clientY - rect.top) / rect.height) * 2 - 1);
        post({ type: "kawaii:keshin:pointer", nx, ny, source: "manual" });
      });
    };

    window.addEventListener("pointermove", onPointerMove);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [paused]);

  return (
    <iframe
      ref={frameRef}
      className={hidden ? "avatar-keshin-frame avatar-keshin-frame-loading" : "avatar-keshin-frame"}
      src={keshinHostUrl(pack, { chibi: initialChibi })}
      sandbox="allow-scripts allow-same-origin"
      title=""
      aria-hidden="true"
      tabIndex={-1}
    />
  );
}
