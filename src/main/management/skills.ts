import type {
  ConnectionSummary,
  McpActionStatus,
  ProfileSkillList,
  SkillContent,
  SkillDeleteResult,
  SkillWriteResult,
  SkillHubAction,
  SkillHubInstallRef,
  SkillHubItem,
  SkillHubPreview,
  SkillHubScan,
  SkillHubScanFinding,
  SkillHubSearchResult,
  SkillHubSource,
  SkillHubSources,
  ProfileSkillSummary,
  SkillToggleResult,
} from "../../shared/protocol";
import { GatewayAuthError } from "../transport/gateway-auth";
import type { ManagementContext } from "./context";

/** 프로필 스킬 사용 설정·본문 편집과 Skills Hub 조회·검사·설치. */
export class SkillManagement {
  constructor(private readonly ctx: ManagementContext) {}

  async listProfileSkills(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ProfileSkillList> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 스킬 설정을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.listProfileSkills(this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 스킬 설정 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("스킬 설정을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 스킬 설정을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("스킬 설정을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    if (!Array.isArray(value)) throw new Error("스킬 설정 응답 형식을 확인하지 못했어요.");
    // 이름·설명은 사용자와 Hub가 쓴 SKILL.md frontmatter에서 그대로 나온다. 항목 하나가
    // 어긋났다고 목록 전체를 버리면 정상 스킬의 켜기·끄기까지 막힌다. 이름이나 활성화 상태를
    // 읽지 못한 항목만 건너뛰고 그 수를 알린다. 설명이 문자열이 아니면 행은 남기고 설명만
    // 비운다. 토글은 이름과 상태만 있으면 되므로 설명 때문에 행을 버리지 않는다.
    const seen = new Set<string>();
    const skills: ProfileSkillSummary[] = [];
    let skipped = 0;
    for (const row of value) {
      const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
      const skillPath = typeof item.path === "string" && item.path.trim() ? item.path.trim() : undefined;
      const dedupeKey = JSON.stringify([item.name, skillPath ?? ""]);
      if (typeof item.name !== "string" || !item.name.trim() || seen.has(dedupeKey)
        || typeof item.enabled !== "boolean") { ++skipped; continue; }
      seen.add(dedupeKey);
      const revoked = typeof item.revoked === "string" && item.revoked.trim() ? item.revoked.trim() : undefined;
      skills.push({ name: item.name, description: typeof item.description === "string" ? item.description : "",
        enabled: item.enabled,
        ...(typeof item.category === "string" && item.category.trim() ? { category: item.category } : {}),
        ...(typeof item.provenance === "string" && item.provenance.trim() ? { provenance: item.provenance } : {}),
        ...(skillPath ? { path: skillPath } : {}),
        ...(revoked ? { revoked } : {}) });
    }
    return { skills, skipped };
  }

  private normalizeSkillPath(path?: string): string | undefined {
    if (path === undefined) return undefined;
    if (typeof path !== "string" || !path.trim()) throw new Error("스킬 경로를 확인해주세요.");
    return path.trim();
  }

  async setProfileSkillEnabled(
    name: string,
    enabled: boolean,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
    path?: string,
  ): Promise<SkillToggleResult> {
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해주세요.");
    if (typeof enabled !== "boolean") throw new Error("스킬 활성화 상태를 확인해주세요.");
    const skillPath = this.normalizeSkillPath(path);
    this.ctx.requireIdle();
    this.ctx.locks.profileSkillChanging = true; this.ctx.publish();
    try {
      const { gateway, current } = this.ctx.capture(target);
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 스킬 설정을 다시 불러와주세요.");
      let value: unknown;
      try {
        value = skillPath
          ? await gateway!.setProfileSkillEnabled(name, enabled, target.profileId, skillPath)
          : await gateway!.setProfileSkillEnabled(name, enabled, target.profileId);
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404 || error.status === 405) throw new Error("이 서버는 스킬 설정 변경을 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("스킬 설정을 변경할 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 409) {
            throw new Error(error.detail
              ? `스킬 상태를 변경할 수 없어요: ${error.detail}`
              : "철회됐거나 같은 이름의 스킬이 여러 개 있어 상태를 변경할 수 없어요. 목록을 다시 불러와주세요.");
          }
          if (error.status === 400 || error.status === 422) throw new Error("스킬 이름이나 변경 형식을 서버가 거절했어요. 현재 서버의 스킬 목록을 다시 확인해주세요.");
        }
        throw new Error("스킬 설정 변경 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 스킬 설정 조회로 상태를 확인해주세요.");
      }
      if (!current()) throw new Error("스킬 설정 변경 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name || item.enabled !== enabled) {
        throw new Error("스킬 설정 변경 응답 형식을 확인하지 못했어요.");
      }
      return { ok: true, name, enabled };
    } finally { this.ctx.locks.profileSkillChanging = false; this.ctx.publish(); }
  }

  /**
   * 설치된 스킬의 SKILL.md 본문을 읽는다. 반환 `name`이 요청한 이름과 다르면
   * 다른 대상이 읽힌 것이므로 버린다. 본문은 표시용 데이터이며 실행하지 않는다.
   */
  async getSkillContent(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
    path?: string,
  ): Promise<SkillContent> {
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해주세요.");
    const skillPath = this.normalizeSkillPath(path);
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 스킬 본문을 다시 불러와주세요.");
    let value: unknown;
    try {
      value = skillPath
        ? await gateway!.getSkillContent(name, target.profileId, skillPath)
        : await gateway!.getSkillContent(name, target.profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("이 스킬이나 SKILL.md 파일을 서버에서 찾지 못했어요. 목록을 다시 불러와주세요.");
        if (error.status === 405) throw new Error("이 서버는 스킬 본문 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("스킬 본문을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 409) {
          throw new Error(error.detail
            ? `같은 이름의 스킬이 여러 개 있어 본문을 열지 못했어요: ${error.detail}`
            : "같은 이름의 스킬이 여러 개 있어 대상을 특정하지 못했어요. 목록을 다시 불러와주세요.");
        }
        if (error.status === 400 || error.status === 422) throw new Error("스킬 이름을 서버가 거절했어요. 현재 목록의 이름을 다시 확인해주세요.");
      }
      throw new Error("서버에서 스킬 본문을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("스킬 본문을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== name || typeof item.content !== "string") {
      throw new Error("스킬 본문 응답 형식을 확인하지 못했어요.");
    }
    return {
      name,
      content: item.content,
      ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
    };
  }

  /** 스킬 쓰기(생성·교체·삭제)의 공통 가드. 실행 중이면 상태와 어긋날 수 있어 거부한다. */
  private beginSkillWrite(target: Pick<ConnectionSummary, "baseUrl" | "profileId">) {
    this.ctx.requireNoPendingChange();
    this.ctx.requireIdle();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 스킬을 다시 불러와주세요.");
    this.ctx.locks.profileSkillChanging = true; this.ctx.publish();
    return { gateway: gateway!, current };
  }

  private mapSkillWriteResult(value: unknown, name: string): SkillWriteResult {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.success !== true || typeof item.message !== "string") {
      throw new Error("스킬 쓰기 응답 형식을 확인하지 못했어요.");
    }
    const lintWarnings = Array.isArray(item.lint_warnings)
      ? item.lint_warnings
        .map((w) => (w && typeof w === "object" && typeof (w as Record<string, unknown>).message === "string"
          ? (w as Record<string, unknown>).message as string : undefined))
        .filter((w): w is string => Boolean(w))
      : undefined;
    return {
      ok: true, name, message: item.message,
      ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
      ...(lintWarnings?.length ? { lintWarnings } : {}),
    };
  }

  /**
   * 새 스킬을 만든다. 이름·frontmatter·크기 검증과 보안 스캔·실패 롤백은 전부
   * 서버가 수행하며, 여기서는 대상 고정과 응답 형식만 확인한다.
   */
  async createProfileSkill(
    name: string, content: string, category: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillWriteResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해주세요.");
    if (typeof content !== "string" || !content.trim()) throw new Error("스킬 본문을 확인해주세요.");
    const { gateway, current } = this.beginSkillWrite(target);
    try {
      let value: unknown;
      try { value = await gateway.createSkill(name, content, category, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404 || error.status === 405) throw new Error("이 서버는 스킬 생성을 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("스킬을 만들 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 스킬 생성을 거절했어요. 이름·frontmatter·크기·보안 스캔 결과를 확인하고 다시 시도해주세요.");
        }
        throw new Error("스킬 생성 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 스킬 목록을 다시 조회해 확인해주세요.");
      }
      if (!current()) throw new Error("스킬 생성 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      return this.mapSkillWriteResult(value, name);
    } finally { this.ctx.locks.profileSkillChanging = false; this.ctx.publish(); }
  }

  /**
   * 기존 스킬의 SKILL.md를 전체 교체한다. hub·bundled 대상도 서버가 허용하면
   * 쓸 수 있지만 덮어쓰기 의미는 renderer가 미리 알린다. org-mirror·보호 대상은
   * 서버가 거부한다.
   */
  async updateProfileSkillContent(
    name: string, content: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
    path?: string,
  ): Promise<SkillWriteResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해주세요.");
    if (typeof content !== "string" || !content.trim()) throw new Error("스킬 본문을 확인해주세요.");
    const skillPath = this.normalizeSkillPath(path);
    const { gateway, current } = this.beginSkillWrite(target);
    try {
      let value: unknown;
      try {
        value = skillPath
          ? await gateway.updateSkillContent(name, content, target.profileId, skillPath)
          : await gateway.updateSkillContent(name, content, target.profileId);
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("이 스킬을 서버에서 찾지 못했어요. 목록을 다시 불러와주세요.");
          if (error.status === 405) throw new Error("이 서버는 스킬 편집을 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("스킬을 편집할 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 409) {
            throw new Error(error.detail
              ? `스킬을 저장할 수 없어요: ${error.detail}`
              : "철회됐거나 같은 이름의 스킬이 여러 개 있어 저장할 수 없어요. 목록을 다시 불러와주세요.");
          }
          if (error.status === 400 || error.status === 422) throw new Error("서버가 스킬 편집을 거절했어요. frontmatter·크기·보안 스캔 결과나 보호 대상 여부를 확인해주세요.");
        }
        throw new Error("스킬 편집 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 스킬 본문을 다시 불러와 확인해주세요.");
      }
      if (!current()) throw new Error("스킬 편집 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const result = this.mapSkillWriteResult(value, name);
      return result;
    } finally { this.ctx.locks.profileSkillChanging = false; this.ctx.publish(); }
  }

  /**
   * 스킬을 삭제한다. 서버의 learning-node 삭제 경로를 쓰며 영구 삭제가 아니라
   * 아카이브(복구 가능)다. pinned·bundled·hub-installed·external 대상은 서버가
   * 거부하고, renderer도 provenance로 1차 가드한다.
   */
  async deleteProfileSkill(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillDeleteResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해주세요.");
    const { gateway, current } = this.beginSkillWrite(target);
    try {
      let value: unknown;
      try { value = await gateway.deleteSkillNode(name, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("이 스킬을 서버에서 찾지 못했어요. 목록을 다시 불러와주세요.");
          if (error.status === 405) throw new Error("이 서버는 스킬 삭제를 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("스킬을 삭제할 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 409) {
            throw new Error(error.detail
              ? `스킬을 삭제할 수 없어요: ${error.detail}`
              : "같은 이름의 스킬이 여러 개 있어 삭제할 수 없어요. 목록을 다시 불러와주세요.");
          }
          if (error.status === 400 || error.status === 422) {
            throw new Error(error.detail
              ? `서버가 스킬 삭제를 거절했어요: ${error.detail}`
              : "서버가 스킬 삭제를 거절했어요. pinned·bundled·hub-installed·외부 경로 대상은 삭제할 수 없어요.");
          }
        }
        throw new Error("스킬 삭제 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 스킬 목록을 다시 조회해 확인해주세요.");
      }
      if (!current()) throw new Error("스킬 삭제 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || typeof item.message !== "string") {
        throw new Error("스킬 삭제 응답 형식을 확인하지 못했어요.");
      }
      return { ok: true, name, message: item.message };
    } finally { this.ctx.locks.profileSkillChanging = false; this.ctx.publish(); }
  }

  /** hub 검색·featured 항목의 공통 매핑. identifier가 없으면 호출 대상이 아니다. */
  private mapHubItem(row: unknown): SkillHubItem | undefined {
    const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
    if (typeof item.identifier !== "string" || !item.identifier.trim()
      || typeof item.name !== "string" || !item.name.trim()) return undefined;
    return {
      name: item.name,
      description: typeof item.description === "string" ? item.description : "",
      source: typeof item.source === "string" ? item.source : "",
      identifier: item.identifier,
      trustLevel: typeof item.trust_level === "string" ? item.trust_level : "community",
      ...(typeof item.repo === "string" && item.repo.trim() ? { repo: item.repo } : {}),
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === "string") : [],
    };
  }

  /** installed 맵(identifier → lock 항목)을 렌더러용 참조 목록으로 바꾼다. */
  private mapInstalled(value: unknown): SkillHubInstallRef[] {
    const rows = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const out: SkillHubInstallRef[] = [];
    for (const [identifier, entry] of Object.entries(rows)) {
      if (!identifier.trim()) continue;
      const name = entry && typeof entry === "object"
        ? (entry as Record<string, unknown>).name : undefined;
      out.push({
        identifier,
        ...(typeof name === "string" && name.trim() ? { name } : {}),
      });
    }
    return out;
  }

  /**
   * Skills Hub 출처·featured·설치됨 표시를 읽는다. 읽기 전용 — 조회가
   * 설치나 스킬 토글을 일으키지 않는다.
   */
  async listSkillHubSources(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubSources> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 Skills Hub를 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.listSkillHubSources(this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Skills Hub 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("Skills Hub를 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 Skills Hub 출처를 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("Skills Hub를 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const sourceRows = Array.isArray(item.sources) ? item.sources : [];
    const sources: SkillHubSource[] = [];
    for (const row of sourceRows) {
      const s = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof s.id !== "string" || !s.id.trim()) continue;
      sources.push({
        id: s.id,
        label: typeof s.label === "string" && s.label.trim() ? s.label : s.id,
        searchable: s.searchable !== false,
        ...(typeof s.available === "boolean" ? { available: s.available } : {}),
        ...(typeof s.rate_limited === "boolean" ? { rateLimited: s.rate_limited } : {}),
      });
    }
    const featured: SkillHubItem[] = [];
    if (Array.isArray(item.featured)) {
      for (const row of item.featured) {
        const mapped = this.mapHubItem(row);
        if (mapped) featured.push(mapped);
      }
    }
    return {
      sources,
      indexAvailable: item.index_available === true,
      featured,
      installed: this.mapInstalled(item.installed),
    };
  }

  /**
   * Skills Hub를 검색한다. 검색은 읽기 동작이며 설치·토글을 발생시키지 않는다.
   * 늦게 도착한 결과나 바뀐 대상의 결과는 호출부 epoch 검사로 폐기한다.
   */
  async searchSkillHub(
    q: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubSearchResult> {
    if (typeof q !== "string" || !q.trim()) throw new Error("검색어를 입력해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 다시 검색해주세요.");
    let value: unknown;
    try { value = await gateway!.searchSkillHub(q.trim(), this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Skills Hub 검색을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("Skills Hub 검색 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400) {
          throw new Error(error.detail
            ? `검색 요청을 서버가 거절했어요: ${error.detail}`
            : "검색 요청을 서버가 거절했어요. 지원되는 출처인지 확인해주세요.");
        }
      }
      throw new Error("Skills Hub 검색을 완료하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("검색하는 동안 연결이 바뀌었어요. 다시 검색해주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const results: SkillHubItem[] = [];
    if (Array.isArray(item.results)) {
      for (const row of item.results) {
        const mapped = this.mapHubItem(row);
        if (mapped) results.push(mapped);
      }
    }
    const sourceCounts: Record<string, number> = {};
    if (item.source_counts && typeof item.source_counts === "object") {
      for (const [key, count] of Object.entries(item.source_counts as Record<string, unknown>)) {
        if (key.trim() && typeof count === "number" && Number.isSafeInteger(count)) sourceCounts[key] = count;
      }
    }
    return {
      results,
      sourceCounts,
      timedOut: Array.isArray(item.timed_out)
        ? item.timed_out.filter((s): s is string => typeof s === "string") : [],
      installed: this.mapInstalled(item.installed),
    };
  }

  /** Hub 스킬의 SKILL.md·파일 목록을 설치 없이 읽는다. */
  async previewSkillHub(
    identifier: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubPreview> {
    if (typeof identifier !== "string" || !identifier.trim()) throw new Error("스킬 식별자를 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 미리보기를 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.previewSkillHub(identifier, this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("Hub에서 이 스킬을 찾지 못했어요. 식별자를 확인하고 다시 검색해주세요.");
        if (error.status === 405) throw new Error("이 서버는 Hub 미리보기를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 미리보기 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 409) {
          throw new Error(error.detail
            ? `보안상 철회된 스킬이라 진행할 수 없어요: ${error.detail}`
            : "보안상 철회된 스킬이라 진행할 수 없어요.");
        }
        if (error.status === 400 || error.status === 422) throw new Error("스킬 식별자를 서버가 거절했어요.");
      }
      throw new Error("Hub 미리보기를 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("미리보기를 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (typeof item.identifier !== "string" || item.identifier !== identifier
      || typeof item.skill_md !== "string") {
      throw new Error("Hub 미리보기 응답 형식을 확인하지 못했어요.");
    }
    return {
      name: typeof item.name === "string" && item.name.trim() ? item.name : identifier,
      description: typeof item.description === "string" ? item.description : "",
      source: typeof item.source === "string" ? item.source : "",
      identifier,
      trustLevel: typeof item.trust_level === "string" ? item.trust_level : "community",
      ...(typeof item.repo === "string" && item.repo.trim() ? { repo: item.repo } : {}),
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === "string") : [],
      skillMd: item.skill_md,
      files: Array.isArray(item.files) ? item.files.filter((f): f is string => typeof f === "string") : [],
    };
  }

  /**
   * Hub 스킬에 설치 시 검사와 같은 스캔을 실행한다. 설치하지 않는다.
   * 결과의 verdict·policy는 서버 평가일 뿐 절대적 안전 보장이 아니다.
   */
  async scanSkillHub(
    identifier: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubScan> {
    if (typeof identifier !== "string" || !identifier.trim()) throw new Error("스킬 식별자를 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 다시 검사해주세요.");
    let value: unknown;
    try { value = await gateway!.scanSkillHub(identifier, this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("Hub에서 이 스킬을 찾지 못했어요. 식별자를 확인하고 다시 검색해주세요.");
        if (error.status === 405) throw new Error("이 서버는 Hub 검사를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 검사 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 409) {
          throw new Error(error.detail
            ? `보안상 철회된 스킬이라 진행할 수 없어요: ${error.detail}`
            : "보안상 철회된 스킬이라 진행할 수 없어요.");
        }
        if (error.status === 400 || error.status === 422) throw new Error("스킬 식별자를 서버가 거절했어요.");
      }
      throw new Error("Hub 검사를 완료하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("검사하는 동안 연결이 바뀌었어요. 다시 검사해주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (typeof item.identifier !== "string" || item.identifier !== identifier
      || typeof item.verdict !== "string" || typeof item.policy !== "string") {
      throw new Error("Hub 검사 응답 형식을 확인하지 못했어요.");
    }
    const findings: SkillHubScanFinding[] = [];
    if (Array.isArray(item.findings)) {
      for (const row of item.findings) {
        const f = row && typeof row === "object" ? row as Record<string, unknown> : {};
        if (typeof f.severity !== "string" || !f.severity.trim() || typeof f.description !== "string") continue;
        findings.push({
          severity: f.severity,
          category: typeof f.category === "string" ? f.category : "",
          ...(typeof f.file === "string" && f.file.trim() ? { file: f.file } : {}),
          ...(typeof f.line === "number" && Number.isSafeInteger(f.line) ? { line: f.line } : {}),
          description: f.description,
        });
      }
    }
    const severityCounts: Record<string, number> = {};
    if (item.severity_counts && typeof item.severity_counts === "object") {
      for (const [key, count] of Object.entries(item.severity_counts as Record<string, unknown>)) {
        if (key.trim() && typeof count === "number" && Number.isSafeInteger(count)) severityCounts[key] = count;
      }
    }
    return {
      name: typeof item.name === "string" && item.name.trim() ? item.name : identifier,
      identifier,
      source: typeof item.source === "string" ? item.source : "",
      trustLevel: typeof item.trust_level === "string" ? item.trust_level : "community",
      verdict: item.verdict,
      summary: typeof item.summary === "string" ? item.summary : "",
      policy: item.policy,
      policyReason: typeof item.policy_reason === "string" ? item.policy_reason : "",
      findings,
      severityCounts,
    };
  }

  /** Hub mutation 응답({ok, pid, name})에서 폴링할 action 이름만 꺼낸다. */
  private mapHubAction(value: unknown, prefix: string): SkillHubAction {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true || typeof item.name !== "string"
      || !item.name.startsWith(prefix)) {
      throw new Error("서버의 설치 작업 접수 응답 형식을 확인하지 못했어요.");
    }
    return { action: item.name };
  }

  /**
   * Hub 스킬 설치를 접수한다. 반환은 백그라운드 action 이름 — 완료가 아니다.
   * 호출부가 `getSkillHubActionStatus`로 종료를 확인한 뒤 목록을 재조회한다.
   */
  async installSkillHub(
    identifier: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    this.ctx.requireIdle();
    if (typeof identifier !== "string" || !identifier.trim()) throw new Error("스킬 식별자를 확인해주세요.");
    this.ctx.requireIdle();
    return this.ctx.track(() => this.installSkillHubRequest(identifier, target));
  }

  private async installSkillHubRequest(
    identifier: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 설치를 다시 요청해주세요.");
    let value: unknown;
    try { value = await gateway!.installSkillHub(identifier, this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Hub 스킬 설치를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 스킬 설치 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 409) {
          throw new Error(error.detail
            ? `보안상 철회된 스킬이라 진행할 수 없어요: ${error.detail}`
            : "보안상 철회된 스킬이라 진행할 수 없어요.");
        }
        if (error.status === 400 || error.status === 422) throw new Error("스킬 식별자를 서버가 거절했어요.");
      }
      throw new Error("Hub 스킬 설치를 접수하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("설치를 접수하는 동안 연결이 바뀌었어요. 서버에서 작업 상태를 확인해주세요.");
    return this.mapHubAction(value, "skills-install-");
  }

  /** 설치된 Hub 스킬 제거를 접수한다. `name`은 잠금 항목의 설치 이름이다. */
  async uninstallSkillHub(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    this.ctx.requireIdle();
    if (typeof name !== "string" || !name.trim()) throw new Error("제거할 스킬 이름을 확인해주세요.");
    this.ctx.requireIdle();
    return this.ctx.track(() => this.uninstallSkillHubRequest(name, target));
  }

  private async uninstallSkillHubRequest(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 제거를 다시 요청해주세요.");
    let value: unknown;
    try { value = await gateway!.uninstallSkillHub(name.trim(), this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Hub 스킬 제거를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 스킬 제거 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 422) throw new Error("스킬 이름을 서버가 거절했어요.");
      }
      throw new Error("Hub 스킬 제거를 접수하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("제거를 접수하는 동안 연결이 바뀌었어요. 서버에서 작업 상태를 확인해주세요.");
    return this.mapHubAction(value, "skills-uninstall-");
  }

  /** 설치된 Hub 스킬 전체 업데이트를 접수한다(action `skills-update`). */
  async updateSkillsHub(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    this.ctx.requireIdle();
    this.ctx.requireIdle();
    return this.ctx.track(() => this.updateSkillsHubRequest(target));
  }

  private async updateSkillsHubRequest(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 업데이트를 다시 요청해주세요.");
    let value: unknown;
    try { value = await gateway!.updateSkillsHub(this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Hub 스킬 업데이트를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 스킬 업데이트 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("Hub 스킬 업데이트를 접수하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("업데이트를 접수하는 동안 연결이 바뀌었어요. 서버에서 작업 상태를 확인해주세요.");
    return this.mapHubAction(value, "skills-update");
  }

  /** Hub 작업(skills-install/uninstall/update)의 종료 여부를 조회한다. */
  async getSkillHubActionStatus(
    action: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpActionStatus> {
    if (typeof action !== "string" || !/^skills-(install|uninstall|update)(-[\w-]+)?$/.test(action)) {
      throw new Error("Hub 작업 이름을 확인하지 못했어요.");
    }
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 작업 상태를 다시 조회해주세요.");
    let value: unknown;
    try { value = await gateway!.getActionStatus(action); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) return { name: action, running: false, exitCode: null };
        if (error.status === 405) throw new Error("이 서버는 작업 상태 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("작업 상태를 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("작업 상태를 확인하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("작업 상태 조회 중 연결이 바뀌었어요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== action || typeof item.running !== "boolean") {
      throw new Error("작업 상태 응답 형식을 확인하지 못했어요.");
    }
    const exitCode = typeof item.exit_code === "number" && Number.isSafeInteger(item.exit_code)
      ? item.exit_code : null;
    return { name: action, running: item.running, exitCode: item.running ? null : exitCode };
  }
}
