import {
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
        text: pending.length > 1 ? `허용 대기 ${pending.length}건` : approvalCopy(pending[0].target).pending,
      },
      face: "awaiting-action",
    };
  }
  if (input.connection.state === "error") {
    return {
      status: "error",
      bubble: { kind: "connection", text: "Hermes 연결이 끊겼어" },
      face: "connection-error",
    };
  }
  if (input.characterState === "error") {
    return {
      status: "error",
      bubble: { kind: "error", text: input.error ? sanitizePreview(input.error) : "실행이 실패했어" },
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
    return { status: "done", bubble: { kind: "done", text: "끝났어!" }, face: "done" };
  }
  return { status: "idle", face: input.characterState };
}

export interface DroppedAttachments {
  image?: ImageAttachment;
  file?: FileAttachment;
  error?: string;
}

/**
 * 펫 위에 끌어 놓은 File을 대화 입력창의 첨부로 변환한다.
 * ComposerCard와 같은 제한(이미지 10MB·파일 64MB)을 적용하고 이미지 1개+파일 1개 슬롯에 맞춘다.
 */
export async function droppedFilesToAttachments(
  files: readonly File[],
  localAttach: boolean,
): Promise<DroppedAttachments> {
  const result: DroppedAttachments = {};
  const image = files.find((file) => isSupportedImageType(file.type));
  const other = files.find((file) => !isSupportedImageType(file.type));
  if (image) {
    if (image.size > MAX_IMAGE_BYTES) {
      result.error = "PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어.";
    } else {
      try {
        result.image = {
          name: image.name,
          mimeType: image.type as ImageAttachment["mimeType"],
          dataUrl: await readAsDataUrl(image),
          size: image.size,
        };
      } catch {
        result.error = "이미지를 읽지 못했어.";
      }
    }
  }
  if (other) {
    if (!other.size || other.size > MAX_FILE_BYTES) {
      result.error ??= "비어 있지 않은 파일만 64MB까지 첨부할 수 있어.";
    } else {
      const base = { name: other.name, mimeType: other.type || "application/octet-stream", size: other.size };
      const path = localAttach ? window.agentClient.getFilePath(other) : "";
      if (path) {
        result.file = { ...base, path };
      } else {
        try {
          result.file = { ...base, dataUrl: await readAsDataUrl(other) };
        } catch {
          result.error ??= "파일을 읽지 못했어.";
        }
      }
    }
  }
  if (!image && !other) {
    result.error = "첨부할 수 있는 파일이 없어.";
  }
  return result;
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
