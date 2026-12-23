import type { ConnectionSummary } from "../../shared/protocol";
import type {
  SessionMessagePage,
  SessionRequestDetail,
  SessionTimelinePage,
} from "../../shared/session-history";
import {
  buildRequestDetail,
  parseMessagesAround,
  parseSessionMessagesPage,
  parseTimelineResponse,
  SESSION_MESSAGES_PAGE_SIZE,
  SESSION_REQUEST_DETAIL_LIMIT,
  SESSION_TIMELINE_PAGE_SIZE,
} from "../../shared/session-history";
import { GatewayAuthError } from "../transport/gateway-auth";
import { isSyntheticCronOutput } from "../../shared/cron-run";
import type { ManagementContext } from "./context";

/**
 * 세션의 요청 단위 작업 이력 조회. 서버 timeline·messages 읽기를 정규화하고,
 * 연결·프로필이 조회 도중 바뀐 늦은 응답은 적용하지 않는다.
 * 읽기 전용 — resume/switch 같은 전환 호출은 하지 않는다.
 */
export class SessionHistoryManagement {
  constructor(private readonly ctx: ManagementContext) {}

  private requireSessionRecord(id: string): void {
    if (isSyntheticCronOutput(id, this.ctx.summary.sessions?.find(session => session.id === id)?.source)) {
      throw new Error("이 항목은 예약 실행 출력이에요. 실행 이력의 미리보기에서 확인해주세요.");
    }
  }

  private requireProfile(): string {
    const profile = this.ctx.summary.profileId ?? this.ctx.summary.serverProfile;
    if (!profile) throw new Error("연결된 서버와 프로필을 확인한 뒤 작업 이력을 다시 불러와주세요.");
    return profile;
  }

  private capture(target: Pick<ConnectionSummary, "baseUrl" | "profileId">, profileId: string) {
    const { gateway, current } = this.ctx.capture(target);
    return { gateway, current: () => current()
      && profileId === (this.ctx.summary.profileId ?? this.ctx.summary.serverProfile) };
  }

  /**
   * 요청 목차 한 페이지. `afterRowId`는 이전 응답의 `nextCursor`다.
   * 라우트가 없는 서버(404 "Not Found"·405)는 `supported:false`로 돌려준다 —
   * 목차 미지원을 빈 이력이나 오류와 구분한다. 세션이 없으면 오류로 올린다.
   */
  async getSessionTimeline(
    sessionId: string,
    afterRowId: number | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SessionTimelinePage> {
    const profileId = this.requireProfile();
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("대화를 확인해주세요.");
    this.requireSessionRecord(sessionId);
    if (afterRowId !== undefined && (!Number.isFinite(afterRowId) || afterRowId <= 0)) {
      throw new Error("목차 위치를 확인하지 못했어요.");
    }
    const { gateway, current } = this.capture(target, profileId);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 작업 이력을 다시 불러와주세요.");
    let value: unknown;
    try {
      value = await gateway!.getSessionTimeline(sessionId.trim(), profileId, {
        limit: SESSION_TIMELINE_PAGE_SIZE,
        afterRowId,
      });
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405 || (error.status === 404 && this.isRouteMissing(error))) {
          return { sessionId: sessionId.trim(), supported: false, entries: [], hasMore: false };
        }
        if (error.status === 404) throw new Error("대화를 서버에서 찾지 못했어요. 목록을 다시 불러와주세요.");
        if (error.status === 401 || error.status === 403) throw new Error("작업 이력을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 작업 이력을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("작업 이력을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    return parseTimelineResponse(value, sessionId.trim());
  }

  /**
   * 요청 한 건의 상세 — `messages/around`로 rowId 위치부터 읽고 `nextRowId`
   * (목차의 다음 요청 행)를 범위 끝 후보로 넘긴다. 응답이 조회 한도를 다 쓰면
   * 범위 끝 미확정으로 표시하고 결과를 더 가져오지 않는다.
   */
  async getRequestDetail(
    sessionId: string,
    rowId: number,
    nextRowId: number | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SessionRequestDetail> {
    const profileId = this.requireProfile();
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("대화를 확인해주세요.");
    this.requireSessionRecord(sessionId);
    if (!Number.isFinite(rowId) || rowId <= 0) throw new Error("요청 위치를 확인하지 못했어요.");
    const next = nextRowId !== undefined && Number.isFinite(nextRowId) && nextRowId > rowId
      ? nextRowId
      : undefined;
    const { gateway, current } = this.capture(target, profileId);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 요청 내용을 다시 불러와주세요.");
    let value: unknown;
    try {
      value = await gateway!.getSessionMessagesAround(sessionId.trim(), profileId, rowId, {
        limit: SESSION_REQUEST_DETAIL_LIMIT,
      });
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) {
          throw new Error(this.isRouteMissing(error)
            ? "이 서버는 요청별 내용 조회를 지원하지 않아요."
            : "요청 위치를 서버에서 찾지 못했어요. 목록을 다시 불러와주세요.");
        }
        if (error.status === 401 || error.status === 403) throw new Error("요청 내용을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 요청 내용을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("요청 내용을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const page = parseMessagesAround(value, sessionId.trim());
    return buildRequestDetail({
      sessionId: page.sessionId,
      rowId,
      messages: page.messages,
      nextRowId: next,
      hasNewer: page.hasNewer,
    });
  }

  /**
   * `GET /api/sessions/{id}/messages` — 요청 목차가 없는 서버의 읽기 폴백.
   * 최신 페이지를 시간순으로 돌려주는 서버 기본 동작을 쓴다.
   */
  async getSessionMessages(
    sessionId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SessionMessagePage> {
    const profileId = this.requireProfile();
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("대화를 확인해주세요.");
    this.requireSessionRecord(sessionId);
    const { gateway, current } = this.capture(target, profileId);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 대화 내용을 다시 불러와주세요.");
    let value: unknown;
    try {
      value = await gateway!.getSessionMessages(sessionId.trim(), profileId, {
        limit: SESSION_MESSAGES_PAGE_SIZE,
        order: "latest",
      });
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("대화를 서버에서 찾지 못했어요. 목록을 다시 불러와주세요.");
        if (error.status === 405) throw new Error("이 서버는 대화 내용 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("대화 내용을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 대화 내용을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("대화 내용을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    return parseSessionMessagesPage(value, sessionId.trim());
  }

  /**
   * FastAPI는 라우트 자체가 없으면 본문 `{"detail":"Not Found"}`의 404를 돌려주고,
   * 라우트는 있지만 세션이 없으면 "Session not found"다. 프록시·구버전 서버의
   * JSON이 아닌 404는 본문이 비어 있으므로 같은 "미지원"으로 본다.
   * "Profile not found" 같은 다른 자원의 404는 미지원이 아니라 오류로 올린다.
   */
  private isRouteMissing(error: GatewayAuthError): boolean {
    const detail = error.detail;
    if (detail === undefined) return true;
    return detail.trim().toLowerCase() === "not found";
  }
}
