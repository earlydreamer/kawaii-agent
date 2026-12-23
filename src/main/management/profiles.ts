import type {
  ConnectionSummary,
  ProfileCreateResult,
  ProfileDeleteResult,
  ProfileRenameResult,
} from "../../shared/protocol";
import { GatewayAuthError } from "../transport/gateway-auth";
import type { ManagementContext } from "./context";

/** 서버 프로필 목록·생성·이름 변경·삭제. 현재 연결이 쓰는 프로필은 보호한다. */
export class ProfileManagement {
  constructor(private readonly ctx: ManagementContext) {}

  async listProfiles(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<string[]> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버를 확인하고 프로필 목록을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.listProfiles(); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 프로필 목록 조회를 지원하지 않아요. profile ID를 직접 입력해주세요.");
        if (error.status === 401 || error.status === 403) throw new Error("프로필 목록을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 프로필 목록을 불러오지 못했어요. 다시 시도하거나 profile ID를 직접 입력해주세요.");
    }
    if (!current()) throw new Error("목록을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const profiles = value && typeof value === "object" ? (value as { profiles?: unknown }).profiles : undefined;
    if (!Array.isArray(profiles) || profiles.some((profile) => !profile || typeof profile !== "object"
      || typeof profile.name !== "string" || !profile.name.trim())) throw new Error("프로필 목록 응답 형식을 확인하지 못했어요.");
    return [...new Set(profiles.map((profile) => profile.name as string))];
  }

  /**
   * 새 프로필을 만들거나 기존 프로필을 복제한다. 서버 전역 생성이며 현재 연결의
   * 활성 프로필은 바꾸지 않는다. cloneFrom은 서버가 config·skills·메모리·.env를
   * 함께 복사하므로 호출자가 사용자에게 고지한 뒤에만 전달한다.
   */
  async createProfile(
    name: string,
    opts: { cloneFrom?: string; description?: string },
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ProfileCreateResult> {
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim()) throw new Error("프로필 이름을 확인해주세요.");
    this.ctx.requireIdle();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 프로필 목록을 다시 불러와주세요.");
    this.ctx.locks.profileCreating = true; this.ctx.publish();
    try {
      let value: unknown;
      try {
        value = await gateway!.createProfile(name.trim(), {
          ...(opts.cloneFrom ? { cloneFrom: opts.cloneFrom } : {}),
          ...(opts.description?.trim() ? { description: opts.description.trim() } : {}),
        });
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404 || error.status === 405) throw new Error("이 서버는 프로필 생성을 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("프로필을 만들 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 프로필 생성을 거절했어요. 이름 규칙·중복 여부와 복제 원본을 확인해주세요.");
        }
        throw new Error("프로필 생성 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 프로필 목록을 다시 조회해 확인해주세요.");
      }
      if (!current()) throw new Error("프로필 생성 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      // 서버는 이름을 소문자 정규화한다 — 정본은 응답의 name이다.
      if (item.ok !== true || item.name !== name.trim().toLowerCase()) {
        throw new Error("프로필 생성 응답 형식을 확인하지 못했어요.");
      }
      const hubInstalls = Array.isArray(item.hub_installs)
        ? item.hub_installs
          .map((row) => {
            const h = row && typeof row === "object" ? row as Record<string, unknown> : {};
            return typeof h.identifier === "string" && h.identifier.trim()
              ? { identifier: h.identifier, ...(typeof h.pid === "number" ? { pid: h.pid } : {}) }
              : undefined;
          })
          .filter((h): h is { identifier: string; pid?: number } => Boolean(h))
        : [];
      return {
        ok: true,
        name: item.name as string,
        ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
        modelSet: item.model_set === true,
        mcpWritten: typeof item.mcp_written === "number" ? item.mcp_written : 0,
        skillsDisabled: typeof item.skills_disabled === "number" ? item.skills_disabled : 0,
        hubInstalls,
      };
    } finally { this.ctx.locks.profileCreating = false; this.ctx.publish(); }
  }

  /**
   * 프로필 이름 변경. `default`와 현재 연결 대상 프로필은 보호한다 — 연결 대상을
   * 바꾸면 서버가 해당 gateway를 정지해 현재 세션·연결 상태가 깨진다.
   */
  async renameProfile(
    name: string,
    newName: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ProfileRenameResult> {
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim() || typeof newName !== "string" || !newName.trim()) {
      throw new Error("프로필 이름을 확인해주세요.");
    }
    const trimmed = name.trim();
    if (trimmed === "default") throw new Error("default 프로필은 이름을 바꿀 수 없어요.");
    if (!this.ctx.summary.profileId || trimmed === this.ctx.summary.profileId || trimmed === this.ctx.summary.serverProfile
      || this.ctx.profileInUse(trimmed)) {
      throw new Error("지금 연결에 쓰는 프로필은 이름을 바꿀 수 없어요. 다른 프로필로 전환한 뒤 바꿔주세요.");
    }
    this.ctx.requireIdle();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 프로필 목록을 다시 불러와주세요.");
    this.ctx.locks.profileMutating = true; this.ctx.publish();
    try {
      let value: unknown;
      try {
        value = await gateway!.renameProfile(trimmed, newName.trim());
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("서버에서 프로필을 찾지 못했어요. 목록을 다시 불러와주세요.");
          if (error.status === 405) throw new Error("이 서버는 프로필 이름 변경을 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("프로필을 바꿀 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이름 변경을 거절했어요. 이름 규칙·중복 여부를 확인해주세요.");
        }
        throw new Error("이름 변경 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 프로필 목록을 다시 조회해 확인해주세요.");
      }
      if (!current()) throw new Error("이름 변경 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || typeof item.name !== "string" || !item.name.trim()) {
        throw new Error("이름 변경 응답 형식을 확인하지 못했어요.");
      }
      return {
        ok: true,
        name: item.name,
        ...(typeof item.display_name === "string" && item.display_name.trim()
          ? { displayName: item.display_name } : {}),
        ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
      };
    } finally { this.ctx.locks.profileMutating = false; this.ctx.publish(); }
  }

  /**
   * 프로필 영구 삭제. `default`와 현재 연결 대상은 보호한다 — 연결 대상을 지우면
   * 서버가 해당 gateway를 정지해 현재 세션·연결 상태가 깨진다.
   */
  async deleteProfile(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ProfileDeleteResult> {
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim()) throw new Error("프로필 이름을 확인해주세요.");
    const trimmed = name.trim();
    if (trimmed === "default") throw new Error("default 프로필은 삭제할 수 없어요.");
    if (!this.ctx.summary.profileId || trimmed === this.ctx.summary.profileId || trimmed === this.ctx.summary.serverProfile
      || this.ctx.profileInUse(trimmed)) {
      throw new Error("지금 연결에 쓰는 프로필은 삭제할 수 없어요. 다른 프로필로 전환한 뒤 삭제해주세요.");
    }
    this.ctx.requireIdle();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 프로필 목록을 다시 불러와주세요.");
    this.ctx.locks.profileMutating = true; this.ctx.publish();
    try {
      let value: unknown;
      try {
        value = await gateway!.deleteProfile(trimmed);
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("서버에서 프로필을 찾지 못했어요. 목록을 다시 불러와주세요.");
          if (error.status === 405) throw new Error("이 서버는 프로필 삭제를 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("프로필을 삭제할 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 프로필 삭제를 거절했어요.");
        }
        throw new Error("프로필 삭제 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 프로필 목록을 다시 조회해 확인해주세요.");
      }
      if (!current()) throw new Error("프로필 삭제 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true) throw new Error("프로필 삭제 응답 형식을 확인하지 못했어요.");
      return {
        ok: true,
        ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
      };
    } finally { this.ctx.locks.profileMutating = false; this.ctx.publish(); }
  }
}
