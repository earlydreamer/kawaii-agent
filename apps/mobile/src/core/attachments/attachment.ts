import {
  MAX_ATTACHMENT_TOTAL_BYTES,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  isSupportedImageType,
  type SupportedImageType,
} from '../../../../../src/shared/protocol';

/** 폰에서 한 파일로 받는 상한. base64가 약 1.33배로 JS 메모리와 WS 프레임에 올라가므로 낮게 둔다. */
export const MOBILE_FILE_MAX_BYTES = 20 * 1024 * 1024;

const IMAGE_MESSAGE = '유효한 PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어.';
const FILE_MESSAGE = '유효한 파일만 첨부할 수 있어.';
const MOBILE_FILE_MESSAGE = '폰에서는 20MB까지 첨부할 수 있어.';
const TOTAL_MESSAGE = '첨부 크기가 너무 커. 일부를 빼고 다시 시도해줘.';
const DUPLICATE_MESSAGE = '이미 붙인 첨부야.';

export interface ImageAttachment {
  kind: 'image';
  id: string;
  name: string;
  mimeType: SupportedImageType;
  size: number;
  contentBase64: string;
  previewUri: string;
}

export interface FileAttachment {
  kind: 'file';
  id: string;
  name: string;
  size: number;
  dataUrl: string;
}

export type Attachment = ImageAttachment | FileAttachment;

export type ValidationResult = { ok: true } | { ok: false; message: string };

/** 데스크톱 `attachment.<jpg|png|webp|gif>` 임시 파일명 규칙과 같다. */
export function imageFilename(mime: SupportedImageType): string {
  const ext = mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length);
  return `attachment.${ext}`;
}

/** `gateway-image.ts`의 검증과 같은 기준으로 MIME·크기·base64 길이를 본다. */
export function validateImage(input: { mimeType: string; size: number; base64Length: number }): ValidationResult {
  const base64Bound = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64;
  if (!isSupportedImageType(input.mimeType)
    || !Number.isSafeInteger(input.size) || input.size < 1 || input.size > MAX_IMAGE_BYTES
    || input.base64Length > base64Bound) {
    return { ok: false, message: IMAGE_MESSAGE };
  }
  return { ok: true };
}

/** `gateway-file.ts`의 검증을 따르고, 폰 상한은 일반 유효성 검사 뒤에 본다. */
export function validateFile(input: { name: string; size: number }): ValidationResult {
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 512
    || !Number.isSafeInteger(input.size) || input.size <= 0 || input.size > MAX_FILE_BYTES) {
    return { ok: false, message: FILE_MESSAGE };
  }
  if (input.size > MOBILE_FILE_MAX_BYTES) {
    return { ok: false, message: MOBILE_FILE_MESSAGE };
  }
  return { ok: true };
}

/** 같은 id와 이미지·파일 합계 상한을 확인하고, 입력 목록은 바꾸지 않는다. */
export function addAttachment(
  list: Attachment[],
  next: Attachment,
): { ok: true; list: Attachment[] } | { ok: false; message: string } {
  if (list.some((item) => item.id === next.id)) {
    return { ok: false, message: DUPLICATE_MESSAGE };
  }
  const total = [...list, next].reduce((sum, item) => sum + item.size, 0);
  if (total > MAX_ATTACHMENT_TOTAL_BYTES) {
    return { ok: false, message: TOTAL_MESSAGE };
  }
  return { ok: true, list: [...list, next] };
}

/** 없는 id를 제거해도 목록 내용은 같고, 입력 목록은 바꾸지 않는다. */
export function removeAttachment(list: Attachment[], id: string): Attachment[] {
  return list.filter((item) => item.id !== id);
}
