import type { ConnectionSummary } from "../../shared/protocol";
import type { GatewayConnection } from "../transport/gateway-connection";

type ManagementTarget = Pick<ConnectionSummary, "baseUrl" | "profileId">;

/** 관리 도메인이 대화 코어에서 읽는 최소 상태. 세션·재접속 내부는 노출하지 않는다. */
export interface ManagementHost {
  gateway(): GatewayConnection | undefined;
  generation(): number;
  summary(): ConnectionSummary;
  /** 설정 저장·세션 삭제 등 코어 쪽 진행 중 작업의 차단 사유. */
  coreOperationBlockReason(): string | undefined;
  /** 실행·재개 실패·불확실 세션이 있어 설정 변경을 막아야 하는지. */
  runBusyOrUncertain(): boolean;
  /** 현재 연결이 쓰는 세션 중 이 프로필을 쓰는 것이 있는지. */
  profileInUse(name: string): boolean;
  publish(): void;
}

/** 관리 설정 변경의 진행 상태. main과 renderer가 같은 차단 사유를 쓰도록 한곳에서 판정한다. */
export class ManagementLocks {
  toolsetChanging = false;
  profileSkillChanging = false;
  profileCreating = false;
  profileMutating = false;
  mcpServerChanging = false;
  mcpServerTesting = false;
  requestPending = false;

  operationBlockReason(): string | undefined {
    if (this.toolsetChanging) return "도구 구성 변경이 끝난 뒤 다시 시도해주세요.";
    if (this.profileSkillChanging) return "스킬 설정 변경이 끝난 뒤 다시 시도해주세요.";
    if (this.profileCreating) return "프로필 생성이 끝난 뒤 다시 시도해주세요.";
    if (this.profileMutating) return "프로필 변경이 끝난 뒤 다시 시도해주세요.";
    if (this.mcpServerChanging) return "MCP 서버 변경이 끝난 뒤 다시 시도해주세요.";
    if (this.requestPending) return "관리 설정 요청이 끝난 뒤 다시 시도해주세요.";
    return undefined;
  }
}

/** 관리 도메인 공통 context — 현재 대상·세대 확인, 잠금, 진행 상태 발행만 제공한다. */
export class ManagementContext {
  readonly locks = new ManagementLocks();

  constructor(private readonly host: ManagementHost) {}

  get summary(): ConnectionSummary { return this.host.summary(); }

  /** 대상 확인 없이 현재 Gateway만 필요한 정리 작업(진행 중 OAuth 흐름 취소)에 쓴다. */
  gateway(): GatewayConnection | undefined { return this.host.gateway(); }

  /**
   * 요청 시점의 Gateway·세대를 고정한다. `current()`는 응답 뒤에도 같은 연결·세대·대상인지
   * 확인해, 재연결이나 프로필 전환 뒤 도착한 늦은 응답을 새 대상에 적용하지 않게 한다.
   */
  capture(target: ManagementTarget): { gateway: GatewayConnection | undefined; current: () => boolean } {
    const gateway = this.host.gateway();
    const generation = this.host.generation();
    const current = () => generation === this.host.generation() && Boolean(gateway) && gateway === this.host.gateway()
      && this.summary.state === "connected" && target?.baseUrl === this.summary.baseUrl
      && target.profileId === this.summary.profileId;
    return { gateway, current };
  }

  operationBlockReason(): string | undefined {
    return this.host.coreOperationBlockReason() ?? this.locks.operationBlockReason();
  }

  blockReason(): string | undefined {
    return this.operationBlockReason()
      ?? (this.locks.mcpServerTesting ? "MCP 서버 연결 테스트가 끝난 뒤 다시 시도해주세요." : undefined)
      ?? (this.host.runBusyOrUncertain() ? "실행 상태를 확인한 뒤 관리 설정을 바꿔주세요." : undefined);
  }

  /** 다른 설정 변경이 진행 중이면 거부한다. */
  requireNoPendingChange(): void {
    const reason = this.operationBlockReason();
    if (reason) throw new Error(reason);
  }

  /** 설정 변경 전에 실행 상태까지 포함한 관리 잠금을 확인한다. 조회에는 쓰지 않는다. */
  requireIdle(): void {
    const reason = this.blockReason();
    if (reason) throw new Error(reason);
  }

  profileInUse(name: string): boolean { return this.host.profileInUse(name); }

  publish(): void { this.host.publish(); }

  /** 관리 설정 요청 동안 진행 상태를 발행하고 끝나면 해제한다. */
  async track<T>(run: () => Promise<T>): Promise<T> {
    this.locks.requestPending = true; this.publish();
    try { return await run(); } finally { this.locks.requestPending = false; this.publish(); }
  }
}
