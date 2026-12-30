// Isolated bridge between Kawaii Agent renderer and vendored Keshin2D-Unlimited.
// Installs storage isolation, WebGL context capture, and pause/FPS-throttled rAF
// before dynamically importing ./js/avatar.js.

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
const originalGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function wrappedGetContext(type, attributes) {
  const ctx = originalGetContext.call(this, type, attributes);
  if (type === "webgl2" && ctx && this.id === "view") {
    capturedGl = ctx;
  }
  return ctx;
};

let paused = false;
let disposed = false;
let fpsMode = "idle";
let lastDispatchTime = 0;
let nextRafId = 1;
const pendingCallbacks = new Map();
let wakeHandle = 0;

const nativeRaf = window.requestAnimationFrame.bind(window);
const nativeCancelRaf = window.cancelAnimationFrame.bind(window);

function frameIntervalMs() {
  return fpsMode === "active" ? 16 : 33;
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

function disposeEngine() {
  if (disposed) return;
  disposed = true;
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

function applyState(payload) {
  if (disposed) return;
  if (payload.fpsMode === "active" || payload.fpsMode === "idle") {
    fpsMode = payload.fpsMode;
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
}

function applyPointer(payload) {
  if (disposed || paused || document.hidden) return;
  const nx = Number(payload.nx);
  const ny = Number(payload.ny);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
  const clampedX = Math.max(-1, Math.min(1, nx));
  const clampedY = Math.max(-1, Math.min(1, ny));
  const clientX = ((clampedX + 1) / 2) * window.innerWidth;
  const clientY = ((clampedY + 1) / 2) * window.innerHeight;
  window.dispatchEvent(new PointerEvent("pointermove", { clientX, clientY }));
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!data || typeof data !== "object") return;
  switch (data.type) {
    case "kawaii:keshin:state":
      applyState(data);
      break;
    case "kawaii:keshin:pause":
      paused = data.paused === true;
      if (paused) {
        if (wakeHandle !== 0) {
          nativeCancelRaf(wakeHandle);
          wakeHandle = 0;
        }
      } else {
        scheduleFlush();
      }
      break;
    case "kawaii:keshin:pointer":
      applyPointer(data);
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
    postToParent({
      type: "kawaii:keshin:ready",
      expressions: listAvailableExpressions(),
    });
  } catch (error) {
    postError(error instanceof Error ? error.message : String(error));
  }
}

void boot();
