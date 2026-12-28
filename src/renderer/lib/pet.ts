import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_TOTAL_BYTES,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  isSupportedImageType,
  type ConnectionSummary,
  type FileAttachment,
  type ImageAttachment,
} from "../../shared/protocol";
import type { PendingAction } from "../types";
import { approvalCopy, sanitizePreview } from "./format";

export type PetStatus = "idle" | "working" | "awaiting" | "done" | "error";

export interface PetStatusInput {
  connection: ConnectionSummary;
  pendingActions: PendingAction[];
  activeRuns: Array<{ runId: string; sessionId: string }>;
  characterState: string;
  error?: string;
  petFailure?: string;
  lastDoneAt?: number;
  now?: number;
}

export interface PetBubble {
  kind: "approval" | "connection" | "error" | "done";
  text: string;
}

export interface PetStatusResult {
  status: PetStatus;
  /** 대기 중인 요청이 여러 건이면 건수를 뱃지로 보인다. */
  badge?: number;
  bubble?: PetBubble;
  face: string;
}

/** 완료 버블이 머무는 시간 — 지나면 다시 조용한 상태로 돌아간다. */
export const PET_DONE_BUBBLE_MS = 4_000;

/** 실행 중을 나타내는 표정 — 집계가 working이면 이 얼굴들을 그대로 둔다. */
const BUSY_FACES = new Set([
  "thinking", "speaking", "working", "tool-error", "ok", "celebrating", "awaiting-action",
]);

/**
 * 펫 창의 집계 상태 — 여러 세션의 우선순위를 한 상태로 접는다.
 * 승인 대기 > 오류 > 실행 중 > 완료 > 대기 순이다.
 */
export function derivePetStatus(input: PetStatusInput): PetStatusResult {
  const pending = input.pendingActions.filter((action) => !action.submission);
  if (pending.length) {
    return {
      status: "awaiting",
      badge: pending.length > 1 ? pending.length : undefined,
      bubble: {
        kind: "approval",
        text: pending.length > 1 ? `허용 대기 ${pending.length}건` : approvalCopy(pending[0].target, pending[0].approvalKind).pending,
      },
      face: "awaiting-action",
    };
  }
  if (input.connection.state === "error") {
    return {
      status: "error",
      bubble: { kind: "connection", text: "Hermes 연결이 끊겼어요" },
      face: "connection-error",
    };
  }
  if (input.petFailure !== undefined || input.characterState === "error") {
    const message = input.petFailure ?? input.error;
    return {
      status: "error",
      bubble: { kind: "error", text: message ? sanitizePreview(message) : "실행하지 못했어요" },
      face: "error",
    };
  }
  if (input.activeRuns.length) {
    return {
      status: "working",
      badge: input.activeRuns.length > 1 ? input.activeRuns.length : undefined,
      face: BUSY_FACES.has(input.characterState) ? input.characterState : "working",
    };
  }
  const now = input.now ?? Date.now();
  if (input.lastDoneAt !== undefined && now - input.lastDoneAt < PET_DONE_BUBBLE_MS) {
    return { status: "done", bubble: { kind: "done", text: "완료했어요!" }, face: "done" };
  }
  return { status: "idle", face: input.characterState };
}

export interface DroppedAttachments {
  image?: ImageAttachment[];
  file?: FileAttachment[];
  error?: string;
}

/**
 * 펫 위에 끌어 놓은 File을 대화 입력창의 첨부로 변환한다.
 * 컴포저와 같은 용량·개수 제한을 적용하고 제외한 파일을 알린다.
 */
export async function droppedFilesToAttachments(
  files: readonly File[],
  localAttach: boolean,
): Promise<DroppedAttachments> {
  if (!files.length) return { error: "첨부할 수 있는 파일이 없어요." };
  const image: ImageAttachment[] = [], file: FileAttachment[] = [];
  const errors: string[] = [];
  let total = 0;
  for (const dropped of files) {
    const { name, size, type } = dropped;
    const isImage = isSupportedImageType(type);
    if (!size || size > (isImage ? MAX_IMAGE_BYTES : MAX_FILE_BYTES)) {
      errors.push(`${name}: 비어 있지 않은 ${isImage ? "10MB 이하 이미지만" : "64MB 이하 파일만"} 첨부할 수 있어요.`);
      continue;
    }
    try {
      const path = !isImage && localAttach ? window.agentClient.getFilePath(dropped) : undefined;
      if (image.length + file.length >= MAX_ATTACHMENTS || (!path && total + size > MAX_ATTACHMENT_TOTAL_BYTES)) {
        errors.push(`${name}: 첨부 한도(10개, 합계 74MB)를 넘었어요.`);
        continue;
      }
      const base = { name, size, mimeType: type || "application/octet-stream" };
      if (path) file.push({ ...base, path });
      else {
        const dataUrl = await readAsDataUrl(dropped);
        if (isImage) image.push({ ...base, mimeType: type, dataUrl });
        else file.push({ ...base, dataUrl });
        total += size;
      }
    } catch {
      errors.push(`${name}: 파일을 읽지 못했어요.`);
    }
  }
  const error = errors.length ? errors.slice(0, 3).join(" ") + (errors.length > 3 ? ` 외 ${errors.length - 3}개도 첨부하지 못했어요.` : "") : undefined;
  return { image: image.length ? image : undefined, file: file.length ? file : undefined, error };
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.onload = () => {
      if (typeof reader.result !== "string" || !reader.result.includes(";base64,")) {
        reject(new Error("unexpected result"));
        return;
      }
      resolve(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
