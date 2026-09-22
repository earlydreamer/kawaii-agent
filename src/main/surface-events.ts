import type { HarnessEvent } from "../shared/events";
import type { SurfaceEvent, SurfaceSnapshot } from "../shared/surface-state";
import type { AgentController } from "./controller";

/** One main-loop boundary for every window. No RPC or async work belongs here. */
export class SurfaceEvents {
  private revision = 0;

  constructor(private readonly controller: Pick<AgentController, "getSurfaceRuntime" | "getSurfaceState">) {}

  snapshot(): SurfaceSnapshot {
    return structuredClone({ revision: this.revision, ...this.controller.getSurfaceState() });
  }

  publish(event: HarnessEvent): SurfaceEvent {
    return structuredClone({ revision: ++this.revision, ...this.controller.getSurfaceRuntime(), event });
  }
}
