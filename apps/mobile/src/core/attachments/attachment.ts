import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_TOTAL_BYTES,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  isSupportedImageType,
  type SupportedImageType,
} from '../../../../../src/shared/protocol';

/** 폰에서 한 파일로 받는 상한. base64가 약 1.33배로 JS 메모리와 WS 프레임에 올라가므로 낮게 둔다. */
export const MOBILE_FILE_MAX_BYTES = 20 * 1024 * 1024;

export const IMAGE_MESSAGE = '유효한 PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어요.';
const FILE_MESSAGE = '유효한 파일만 첨부할 수 있어요.';
const MOBILE_FILE_MESSAGE = '폰에서는 20MB까지 첨부할 수 있어요.';
const TOTAL_MESSAGE = '첨부 크기가 너무 커요. 일부를 빼고 다시 시도해주세요.';
const DUPLICATE_MESSAGE = '이미 붙인 첨부예요.';
const COUNT_MESSAGE = `첨부는 최대 ${MAX_ATTACHMENTS}개까지 붙일 수 있어요.`;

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

/** 같은 id, 개수(`MAX_ATTACHMENTS`), 이미지·파일 합계 상한을 확인하고, 입력 목록은 바꾸지 않는다. */
export function addAttachment(
  list: Attachment[],
  next: Attachment,
): { ok: true; list: Attachment[] } | { ok: false; message: string } {
  if (list.some((item) => item.id === next.id)) {
    return { ok: false, message: DUPLICATE_MESSAGE };
  }
  if (list.length >= MAX_ATTACHMENTS) {
    return { ok: false, message: COUNT_MESSAGE };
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

/** base64 문자열이 풀리면 나오는 바이트 수. 패딩이 없어도 같은 값이 나오고, 내용은 읽지 않는다. */
export function base64DecodedLength(base64: string): number {
  let padding = 0;
  if (base64.endsWith('==')) padding = 2;
  else if (base64.endsWith('=')) padding = 1;
  return Math.floor((base64.length * 3) / 4) - padding;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 앞쪽 `count`바이트만 푼다. RN에는 Node `Buffer`가 없어 순수 함수로 푼다. 잘못된 문자가 있으면 undefined. */
function decodeBase64Head(base64: string, count: number): number[] | undefined {
  const bytes: number[] = [];
  let accumulator = 0;
  let bits = 0;
  for (let index = 0; index < base64.length && bytes.length < count; index++) {
    const char = base64[index];
    if (char === '=') break;
    const value = BASE64_ALPHABET.indexOf(char);
    if (value < 0) return undefined;
    accumulator = ((accumulator << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >> bits) & 0xff);
    }
  }
  return bytes;
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

function startsWith(bytes: number[], expected: number[], offset = 0): boolean {
  return bytes.length >= offset + expected.length && expected.every((value, index) => bytes[offset + index] === value);
}

/** 앞 12바이트의 매직 넘버가 선언한 MIME과 맞는지 본다. 지원하지 않는 MIME이면 false. */
export function hasImageSignature(mime: string, base64: string): boolean {
  if (!isSupportedImageType(mime)) return false;
  const head = decodeBase64Head(base64, 12);
  if (!head) return false;
  switch (mime) {
    case 'image/png':
      return startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return startsWith(head, [0xff, 0xd8, 0xff]);
    case 'image/gif':
      return startsWith(head, ascii('GIF87a')) || startsWith(head, ascii('GIF89a'));
    case 'image/webp':
      return startsWith(head, ascii('RIFF')) && startsWith(head, ascii('WEBP'), 8);
  }
}
