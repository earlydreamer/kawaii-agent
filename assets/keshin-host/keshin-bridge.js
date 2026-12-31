// Isolated bridge between Kawaii Agent renderer and vendored Keshin2D engines
// (Unlimited or upstream rotejin/Keshin2D for hands/twin packs).
// Installs storage isolation, WebGL context capture, and pause/FPS-throttled rAF
// before dynamically importing ./js/avatar.js.

const urlParams = new URLSearchParams(window.location.search);
const isTwinChild = urlParams.get("twin") === "child";

(function installIsolatedStorage() {
  const store = new Map();
  const memoryStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.has(String(key)) ? store.get(String(key)) : null;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key) {
      store.delete(String(key));
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
  };
  try {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: memoryStorage,
    });
  } catch {
    // Ignore if environment forbids overriding localStorage.
  }
})();

let capturedGl = null;
const contextLostTargets = new WeakSet();
const originalGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function wrappedGetContext(type, attributes) {
  const ctx = originalGetContext.call(this, type, attributes);
  if (type === "webgl2" && ctx && this.id === "view") {
    capturedGl = ctx;
    if (!contextLostTargets.has(this)) {
      contextLostTargets.add(this);
      this.addEventListener("webglcontextlost", (event) => {
        event.preventDefault();
        if (!disposed) {
          if (isTwinChild) {
            postToParent({ type: "kawaii:keshin:twin-child-error", message: "WebGL2 context lost" });
          } else {
            postError("WebGL2 context lost");
          }
          disposeEngine();
        }
      });
    }
  }
  return ctx;
};

let paused = false;
let disposed = false;
let fpsMode = "idle";
let currentAmbient = null;
let typingCaretRatio = 0.5;
let lastManualPointerAt = -Infinity;
let lastAmbientDispatchAt = 0;
let lastDispatchTime = 0;
let nextRafId = 1;
const pendingCallbacks = new Map();
let wakeHandle = 0;

const HAND_COOLDOWN_MS = 1500;
let lastStateKey = null;
let lastHandAt = -Infinity;
let pendingHands = null;
let pendingHandTimer = 0;
let pendingHandDeadline = 0;
let desiredTwinTarget = null;
let desiredTwinBusyDeadline = 0;
let twinChildFailed = false;
let twinChildErrorMessage = "";
let lastReportedTwinJson = "";
let twinWatchTimer = 0;

const nativeRaf = window.requestAnimationFrame.bind(window);
const nativeCancelRaf = window.cancelAnimationFrame.bind(window);

function frameIntervalMs() {
  return fpsMode === "active" ? 16 : 33;
}

function dispatchNormalizedPointer(nx, ny) {
  const clampedX = Math.max(-1, Math.min(1, nx));
  const clampedY = Math.max(-1, Math.min(1, ny));
  const clientX = ((clampedX + 1) / 2) * window.innerWidth;
  const clientY = ((clampedY + 1) / 2) * window.innerHeight;
  window.dispatchEvent(new PointerEvent("pointermove", { clientX, clientY }));
}

function computeAmbientPointer(ambient, tSec) {
  switch (ambient) {
    case "thinking":
      return {
        nx: Math.sin(tSec * 0.9) * 0.48,
        ny: -0.42 + Math.cos(tSec * 0.6) * 0.12,
      };
    case "working":
      return {
        nx: Math.sin(tSec * 1.7) * 0.55,
        ny: 0.24 + Math.sin(tSec * 0.8) * 0.08,
      };
    case "speaking":
      return {
        nx: Math.sin(tSec * 1.5) * 0.22,
        ny: -0.05 + Math.sin(tSec * 3.1) * 0.12,
      };
    case "celebrating":
      return {
        nx: Math.sin(tSec * 3.2) * 0.42,
        ny: -0.22 + Math.abs(Math.cos(tSec * 3.2)) * -0.1,
      };
    case "dragging":
      return {
        nx: Math.sin(tSec * 5.2) * 0.45,
        ny: -0.18 + Math.cos(tSec * 3.8) * 0.18,
      };
    case "typing":
      return {
        nx: (typingCaretRatio - 0.5) * 0.55,
        ny: 0.34,
      };
    case "alert":
      return { nx: 0, ny: -0.12 };
    case "sleepy":
      return {
        nx: Math.sin(tSec * 0.4) * 0.08,
        ny: 0.52,
      };
    case "gloom":
      return { nx: -0.18, ny: 0.42 };
    default:
      return null;
  }
}

function stepAmbientPointer(timestamp) {
  if (!currentAmbient || timestamp - lastAmbientDispatchAt < 50) return;
  const delayMs = currentAmbient === "dragging" ? 0 : currentAmbient === "typing" ? 600 : 1200;
  if (performance.now() - lastManualPointerAt < delayMs) return;
  const pt = computeAmbientPointer(currentAmbient, timestamp / 1000);
  if (!pt) return;
  lastAmbientDispatchAt = timestamp;
  dispatchNormalizedPointer(pt.nx, pt.ny);
}

function scheduleFlush() {
  if (disposed || paused || document.hidden || pendingCallbacks.size === 0 || wakeHandle !== 0) {
    return;
  }
  wakeHandle = nativeRaf((timestamp) => {
    wakeHandle = 0;
    if (disposed || paused || document.hidden) return;
    if (timestamp - lastDispatchTime < frameIntervalMs() - 2) {
      scheduleFlush();
      return;
    }
    lastDispatchTime = timestamp;
    stepAmbientPointer(timestamp);
    const batch = Array.from(pendingCallbacks.entries());
    pendingCallbacks.clear();
    for (const [, cb] of batch) {
      if (disposed) break;
      try {
        cb(timestamp);
      } catch (error) {
        postError(error instanceof Error ? error.message : String(error));
        disposeEngine();
        return;
      }
    }
    if (!disposed && !paused && !document.hidden && pendingCallbacks.size > 0) {
      scheduleFlush();
    }
  });
}

window.requestAnimationFrame = function throttledRaf(callback) {
  if (disposed) return 0;
  const id = nextRafId++;
  pendingCallbacks.set(id, callback);
  scheduleFlush();
  return id;
};

window.cancelAnimationFrame = function throttledCancelRaf(id) {
  pendingCallbacks.delete(id);
  if (pendingCallbacks.size === 0 && wakeHandle !== 0) {
    nativeCancelRaf(wakeHandle);
    wakeHandle = 0;
  }
};

function postToParent(payload) {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(payload, "*");
    }
  } catch {
    // Ignore detached parent.
  }
}

function postError(message) {
  postToParent({ type: "kawaii:keshin:error", message });
}

function getTwinFrameWindow() {
  try {
    return document.getElementById("twin")?.contentWindow ?? null;
  } catch {
    return null;
  }
}

function postToTwinChild(payload) {
  if (isTwinChild) return;
  try {
    getTwinFrameWindow()?.postMessage(payload, "*");
  } catch {
    // Ignore detached twin iframe.
  }
}

function clearBridgeTimers() {
  if (pendingHandTimer !== 0) {
    window.clearTimeout(pendingHandTimer);
    pendingHandTimer = 0;
  }
  pendingHands = null;
  desiredTwinTarget = null;
  desiredTwinBusyDeadline = 0;
  if (twinWatchTimer !== 0) {
    window.clearInterval(twinWatchTimer);
    twinWatchTimer = 0;
  }
}

function disposeEngine() {
  if (disposed) return;
  disposed = true;
  clearBridgeTimers();
  postToTwinChild({ type: "kawaii:keshin:dispose" });
  pendingCallbacks.clear();
  if (wakeHandle !== 0) {
    nativeCancelRaf(wakeHandle);
    wakeHandle = 0;
  }
  try {
    capturedGl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    // Ignore context loss errors during teardown.
  }
  capturedGl = null;
}

function listAvailableExpressions() {
  return Array.from(document.querySelectorAll("#exprs button[data-name]"))
    .map((button) => button.dataset.name)
    .filter((name) => typeof name === "string" && name.length > 0);
}

function emitTwinState(state) {
  const normalized = {
    chibi: Boolean(state.chibi),
    moving: Boolean(state.moving),
    ready: Boolean(state.ready),
    failed: Boolean(state.failed),
  };
  const json = JSON.stringify(normalized);
  if (json !== lastReportedTwinJson) {
    lastReportedTwinJson = json;
    postToParent({ type: "kawaii:keshin:twin-state", ...normalized });
  }
}

function reconcileTwin() {
  if (isTwinChild || disposed) return;
  const ctl = window.__twinCtl;
  if (!ctl || typeof ctl.state !== "function") return;
  let state;
  try {
    state = ctl.state();
  } catch {
    return;
  }
  if (!state || typeof state !== "object") return;
  if (state.failed) {
    desiredTwinTarget = null;
    desiredTwinBusyDeadline = 0;
    emitTwinState(state);
    return;
  }
  if (twinChildFailed) {
    if (state.moving) {
      desiredTwinBusyDeadline = 0;
      return;
    }
    if (state.chibi) {
      if (typeof ctl.set !== "function") {
        postError(twinChildErrorMessage || "Twin child WebGL2 failed");
        disposeEngine();
        return;
      }
      let ok = false;
      try {
        ok = Boolean(ctl.set(false));
      } catch {
        ok = false;
      }
      if (ok) {
        desiredTwinBusyDeadline = 0;
        return;
      }
      const now = performance.now();
      if (desiredTwinBusyDeadline === 0) {
        desiredTwinBusyDeadline = now + 5000;
        return;
      }
      if (now >= desiredTwinBusyDeadline) {
        postError(twinChildErrorMessage || "Twin child WebGL2 failed");
        disposeEngine();
      }
      return;
    }
    desiredTwinTarget = null;
    desiredTwinBusyDeadline = 0;
    emitTwinState({ chibi: false, moving: false, ready: false, failed: true });
    return;
  }
  if (desiredTwinTarget !== null) {
    if (!state.ready) {
      if (desiredTwinTarget === true && typeof ctl.set === "function") {
        try {
          ctl.set(true);
        } catch {
          // Keep desiredTwinTarget pending until ready or failed.
        }
      }
      return;
    }
    if (state.moving) {
      desiredTwinBusyDeadline = 0;
      emitTwinState(state);
      return;
    }
    if (Boolean(state.chibi) === desiredTwinTarget) {
      desiredTwinTarget = null;
      desiredTwinBusyDeadline = 0;
      emitTwinState(state);
      return;
    }
    let ok = false;
    if (typeof ctl.set === "function") {
      try {
        ok = Boolean(ctl.set(desiredTwinTarget));
      } catch {
        ok = false;
      }
    }
    if (ok) {
      desiredTwinBusyDeadline = 0;
      return;
    }
    const now = performance.now();
    if (desiredTwinBusyDeadline === 0) {
      desiredTwinBusyDeadline = now + 5000;
      return;
    }
    if (now >= desiredTwinBusyDeadline) {
      desiredTwinTarget = null;
      desiredTwinBusyDeadline = 0;
      emitTwinState(state);
    }
    return;
  }
  emitTwinState(state);
}

function ensureTwinWatcher() {
  if (isTwinChild || disposed || twinWatchTimer !== 0 || !window.__twinCtl) return;
  twinWatchTimer = window.setInterval(reconcileTwin, 150);
}

function tryPlayHands(candidates) {
  if (isTwinChild || disposed || !Array.isArray(candidates) || candidates.length === 0) return false;
  if (typeof window.__cue !== "function" || typeof window.__can !== "function") return false;
  try {
    if (window.__twinCtl?.locked?.()) return false;
    if (typeof window.__busy === "function" && window.__busy()) return false;
  } catch {
    return false;
  }
  if (performance.now() - lastHandAt < HAND_COOLDOWN_MS) return false;
  for (const name of candidates) {
    if (typeof name !== "string" || !name) continue;
    try {
      if (window.__can("hand", name) && window.__cue(`hand:${name}`)) {
        lastHandAt = performance.now();
        return true;
      }
    } catch {
      // Skip unsupported hand gesture entries.
    }
  }
  return false;
}

function schedulePendingHandRetry() {
  if (pendingHandTimer !== 0 || disposed || !pendingHands) return;
  pendingHandTimer = window.setTimeout(() => {
    pendingHandTimer = 0;
    if (disposed || !pendingHands) return;
    if (window.__ready === true) {
      const candidates = pendingHands;
      pendingHands = null;
      tryPlayHands(candidates);
      return;
    }
    if (performance.now() >= pendingHandDeadline) {
      pendingHands = null;
      return;
    }
    schedulePendingHandRetry();
  }, 50);
}

function applyTwin(payload) {
  if (isTwinChild || disposed || typeof payload.chibi !== "boolean") return;
  const ctl = window.__twinCtl;
  if (!ctl || typeof ctl.set !== "function") return;
  if (twinChildFailed) {
    desiredTwinTarget = false;
    reconcileTwin();
    return;
  }
  desiredTwinTarget = payload.chibi;
  desiredTwinBusyDeadline = 0;
  reconcileTwin();
}

function applyState(payload) {
  if (disposed || isTwinChild) return;
  if (payload.fpsMode === "active" || payload.fpsMode === "idle") {
    if (fpsMode !== payload.fpsMode) {
      fpsMode = payload.fpsMode;
      postToTwinChild({ type: "kawaii:keshin:fps", fpsMode });
    }
  }
  const nextAmbient = typeof payload.ambient === "string" && payload.ambient.length > 0
    ? payload.ambient
    : null;
  const prevAmbient = currentAmbient;
  if (nextAmbient !== currentAmbient) {
    currentAmbient = nextAmbient;
    lastAmbientDispatchAt = 0;
  }
  if (Array.isArray(payload.expressions)) {
    const buttons = Array.from(document.querySelectorAll("#exprs button[data-name]"));
    for (const name of payload.expressions) {
      const target = buttons.find((button) => button.dataset.name === name);
      if (target) {
        target.click();
        break;
      }
    }
  }
  if (typeof payload.speaking === "boolean") {
    const talkButton = document.getElementById("talkdemo");
    if (talkButton) {
      const isOn = talkButton.classList.contains("on");
      if (isOn !== payload.speaking) {
        talkButton.click();
      }
    }
  }
  if (payload.pointerHint && typeof payload.pointerHint === "object") {
    const hx = Number(payload.pointerHint.nx);
    const hy = Number(payload.pointerHint.ny);
    if (Number.isFinite(hx) && Number.isFinite(hy)) {
      if (nextAmbient === "typing") {
        typingCaretRatio = Math.max(0, Math.min(1, hx / 0.55 + 0.5));
      }
      dispatchNormalizedPointer(hx, hy);
    }
  } else if (prevAmbient !== null && nextAmbient === null && performance.now() - lastManualPointerAt >= 1200) {
    dispatchNormalizedPointer(0, 0);
  }
  const nextStateKey = typeof payload.stateKey === "string" ? payload.stateKey : null;
  const stateChanged = nextStateKey !== null && nextStateKey !== lastStateKey;
  if (nextStateKey !== null) {
    lastStateKey = nextStateKey;
  }
  if (stateChanged && Array.isArray(payload.hands) && payload.hands.length > 0) {
    if (!tryPlayHands(payload.hands) && window.__ready !== true) {
      pendingHands = payload.hands;
      pendingHandDeadline = performance.now() + 3000;
      schedulePendingHandRetry();
    }
  }
}

function applyPointer(payload) {
  if (disposed || paused || document.hidden || currentAmbient === "dragging") return;
  const nx = Number(payload.nx);
  const ny = Number(payload.ny);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
  if (payload.source === "hint") {
    if (currentAmbient === "typing") {
      typingCaretRatio = Math.max(0, Math.min(1, nx / 0.55 + 0.5));
    }
    dispatchNormalizedPointer(nx, ny);
    return;
  }
  lastManualPointerAt = performance.now();
  dispatchNormalizedPointer(nx, ny);
}

function setPaused(nextPaused) {
  paused = nextPaused === true;
  if (paused) {
    if (wakeHandle !== 0) {
      nativeCancelRaf(wakeHandle);
      wakeHandle = 0;
    }
  } else {
    scheduleFlush();
  }
  postToTwinChild({ type: "kawaii:keshin:pause", paused });
}

window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (isTwinChild) {
    if (event.source !== window.parent) return;
    switch (data.type) {
      case "kawaii:keshin:pause":
        setPaused(data.paused);
        break;
      case "kawaii:keshin:fps":
        if (data.fpsMode === "active" || data.fpsMode === "idle") {
          fpsMode = data.fpsMode;
        }
        break;
      case "kawaii:keshin:dispose":
        disposeEngine();
        break;
      default:
        break;
    }
    return;
  }

  const twinWindow = getTwinFrameWindow();
  if (twinWindow && event.source === twinWindow) {
    if (data.type === "kawaii:keshin:twin-child-ready") {
      postToTwinChild({ type: "kawaii:keshin:pause", paused });
      postToTwinChild({ type: "kawaii:keshin:fps", fpsMode });
    } else if (data.type === "kawaii:keshin:twin-child-error") {
      twinChildFailed = true;
      twinChildErrorMessage = typeof data.message === "string" && data.message
        ? data.message
        : "Twin child WebGL2 failed";
      desiredTwinTarget = false;
      desiredTwinBusyDeadline = 0;
      const ctl = window.__twinCtl;
      let readableState = null;
      try {
        readableState = ctl && typeof ctl.state === "function" ? ctl.state() : null;
      } catch {
        readableState = null;
      }
      if (!ctl || !readableState || typeof readableState !== "object") {
        postError(twinChildErrorMessage);
        disposeEngine();
        return;
      }
      reconcileTwin();
    }
    return;
  }

  if (event.source !== window.parent) return;
  switch (data.type) {
    case "kawaii:keshin:state":
      applyState(data);
      break;
    case "kawaii:keshin:pause":
      setPaused(data.paused);
      break;
    case "kawaii:keshin:pointer":
      applyPointer(data);
      break;
    case "kawaii:keshin:twin":
      applyTwin(data);
      break;
    case "kawaii:keshin:dispose":
      disposeEngine();
      break;
    default:
      break;
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (wakeHandle !== 0) {
      nativeCancelRaf(wakeHandle);
      wakeHandle = 0;
    }
  } else {
    scheduleFlush();
  }
});

window.addEventListener("pagehide", disposeEngine);
window.addEventListener("beforeunload", disposeEngine);

async function boot() {
  try {
    await import("./js/avatar.js?v=1");
    if (disposed) return;
    if (isTwinChild) {
      postToParent({ type: "kawaii:keshin:twin-child-ready" });
      return;
    }
    ensureTwinWatcher();
    const hasHands = typeof window.__hands === "function" && window.__hands() !== null;
    const hasTwin = Boolean(window.__twinCtl);
    const twinState = hasTwin && typeof window.__twinCtl.state === "function" ? window.__twinCtl.state() : null;
    postToParent({
      type: "kawaii:keshin:ready",
      expressions: listAvailableExpressions(),
      hasHands,
      hasTwin,
      chibi: Boolean(twinState?.chibi || urlParams.get("chibi") === "1"),
    });
    reconcileTwin();
  } catch (error) {
    if (isTwinChild) {
      postToParent({
        type: "kawaii:keshin:twin-child-error",
        message: error instanceof Error ? error.message : String(error),
      });
    } else {
      postError(error instanceof Error ? error.message : String(error));
    }
  }
}

void boot();
