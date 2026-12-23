import {
  MAX_ATTACHMENTS,
  isSupportedImageType,
  type SupportedImageType,
} from '../../../../../src/shared/protocol';
import {
  IMAGE_MESSAGE,
  base64DecodedLength,
  hasImageSignature,
  validateFile,
  validateImage,
  type Attachment,
  type FileAttachment,
  type ImageAttachment,
} from '../../core/attachments/attachment';

/**
 * 선택기 결과를 `Attachment`로 바꾸는 순수 변환. expo를 가져오지 않고, 기기 접근은 `ConvertDeps`로 받는다.
 * 선택기가 주는 값은 구조적으로 필요한 필드만 선언해 단위 테스트에서 그대로 만든다.
 */

export const CAMERA_DENIED_MESSAGE = '카메라 권한이 없어요. 설정에서 허용해주세요.';
export const READ_FAILED_MESSAGE = '파일을 읽지 못했어요. 다시 선택해주세요.';
export const COUNT_CAP_MESSAGE = `첨부는 최대 ${MAX_ATTACHMENTS}개까지 붙일 수 있어요.`;

/** `expo-image-picker`의 `ImagePickerAsset` 중 쓰는 필드. */
export interface PickedImageAsset {
  uri: string;
  fileName?: string | null;
  fileSize?: number;
  mimeType?: string | null;
}

/** `expo-document-picker`의 `DocumentPickerAsset` 중 쓰는 필드. */
export interface PickedDocumentAsset {
  uri: string;
  name: string;
  size?: number;
  mimeType?: string | null;
}

export interface ConvertDeps {
  /** 로컬 파일을 base64로 읽는다. 크기 검사를 통과한 뒤에만 부른다. */
  readBase64(uri: string): Promise<string>;
  /** 선택기가 크기를 주지 않았을 때 파일 크기를 묻는다. 알 수 없으면 undefined. */
  sizeOf(uri: string): number | undefined;
  /** 임시 파일을 지운다. 실패해도 던지지 않는다. */
  remove(uri: string): void;
  newId(): string;
}

export type ConvertResult<T extends Attachment> = { ok: true; attachment: T } | { ok: false; message: string };

export interface PickOutcomeOk {
  attachments: Attachment[];
  /** 일부 항목만 거절됐을 때 거절 사유를 줄바꿈으로 이은 문구. */
  warning?: string;
}

export type PickResult =
  | ({ status: 'ok' } & PickOutcomeOk)
  | { status: 'error'; message: string; cameraPermissionDenied?: boolean }
  | { status: 'cancelled' };

const EXTENSION_MIME: Record<string, SupportedImageType> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** 선택기가 준 MIME을 정규화한다. `image/jpg` 같은 흔한 별칭은 `image/jpeg`로 본다. */
function normalizeMime(mime: string | null | undefined): string | undefined {
  if (typeof mime !== 'string') return undefined;
  const base = mime.split(';')[0].trim().toLowerCase();
  if (!base) return undefined;
  return base === 'image/jpg' ? 'image/jpeg' : base;
}

/** 선택기가 MIME을 주지 않을 때만 파일명(없으면 URI)의 확장자로 짐작한다. */
function mimeFromExtension(...candidates: Array<string | null | undefined>): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const match = /\.([A-Za-z0-9]+)(?:[?#].*)?$/.exec(candidate);
    const mime = match ? EXTENSION_MIME[match[1].toLowerCase()] : undefined;
    if (mime) return mime;
  }
  return undefined;
}

function reportedSize(size: number | undefined, uri: string, deps: ConvertDeps): number | undefined {
  if (typeof size === 'number' && Number.isFinite(size)) return size;
  try {
    return deps.sizeOf(uri);
  } catch {
    return undefined;
  }
}

/**
 * 갤러리·카메라 이미지 하나를 바꾼다. 크기와 MIME을 먼저 확인해 상한을 넘는 파일은 읽지 않고,
 * 읽은 뒤에는 실제 바이트 수와 매직 넘버를 다시 확인한다. 선택기가 만든 캐시는 지우고 미리보기는 메모리에 둔다.
 */
export async function convertImageAsset(
  asset: PickedImageAsset,
  deps: ConvertDeps,
): Promise<ConvertResult<ImageAttachment>> {
  try {
  const mimeType = normalizeMime(asset.mimeType) ?? mimeFromExtension(asset.fileName, asset.uri) ?? '';
  const size = reportedSize(asset.fileSize, asset.uri, deps);
  if (size === undefined) return { ok: false, message: READ_FAILED_MESSAGE };

  const pre = validateImage({ mimeType, size, base64Length: 0 });
  if (!pre.ok) return pre;
  if (!isSupportedImageType(mimeType)) return { ok: false, message: IMAGE_MESSAGE };

  let base64: string;
  try {
    base64 = await deps.readBase64(asset.uri);
  } catch {
    return { ok: false, message: READ_FAILED_MESSAGE };
  }

  const decoded = base64DecodedLength(base64);
  const post = validateImage({ mimeType, size: decoded, base64Length: base64.length });
  if (!post.ok) return post;
  if (!hasImageSignature(mimeType, base64)) return { ok: false, message: IMAGE_MESSAGE };

  return {
    ok: true,
    attachment: {
      kind: 'image',
      id: deps.newId(),
      name: (asset.fileName?.trim() || 'image').slice(0, 200),
      mimeType,
      size: decoded,
      contentBase64: base64,
      previewUri: `data:${mimeType};base64,${base64}`,
    },
  };
  } finally {
    deps.remove(asset.uri);
  }
}

const DATA_URL_MIME = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;

/**
 * 문서 하나를 바꾼다. 서버가 MIME을 제한하지 않으므로 선택기가 준 값을 그대로 쓰고, 없거나 data URL에 쓸 수 없으면
 * `application/octet-stream`이다. 앱 캐시 복사본은 읽은 뒤(검사에서 거절돼도) 지운다.
 */
export async function convertDocumentAsset(
  asset: PickedDocumentAsset,
  deps: ConvertDeps,
): Promise<ConvertResult<FileAttachment>> {
  try {
    const size = reportedSize(asset.size, asset.uri, deps);
    if (size === undefined) return { ok: false, message: READ_FAILED_MESSAGE };

    const pre = validateFile({ name: asset.name, size });
    if (!pre.ok) return pre;

    let base64: string;
    try {
      base64 = await deps.readBase64(asset.uri);
    } catch {
      return { ok: false, message: READ_FAILED_MESSAGE };
    }

    const actualSize = base64DecodedLength(base64);
    const post = validateFile({ name: asset.name, size: actualSize });
    if (!post.ok) return post;

    const mime = normalizeMime(asset.mimeType);
    const dataMime = mime && DATA_URL_MIME.test(mime) ? mime : 'application/octet-stream';
    return {
      ok: true,
      attachment: {
        kind: 'file',
        id: deps.newId(),
        name: asset.name,
        size: actualSize,
        dataUrl: `data:${dataMime};base64,${base64}`,
      },
    };
  } finally {
    deps.remove(asset.uri);
  }
}

/** 한 번에 한 항목씩 변환한다. 이미지를 동시에 읽으면 base64 문자열이 겹쳐 메모리가 순간적으로 커진다. */
export async function convertSequentially<A, T extends Attachment>(
  assets: readonly A[],
  convert: (asset: A) => Promise<ConvertResult<T>>,
): Promise<Array<ConvertResult<T>>> {
  const results: Array<ConvertResult<T>> = [];
  for (const asset of assets) results.push(await convert(asset));
  return results;
}

/**
 * 여러 항목 변환 결과를 하나로 묶는다. 유효한 것만 받고 거절된 사유는 `warning`에 줄바꿈으로 잇는다(같은 문구는 한 번).
 * 하나도 받지 못하면 오류다.
 */
export function collectConverted(results: Array<ConvertResult<Attachment>>): PickResult {
  const attachments: Attachment[] = [];
  const messages: string[] = [];
  for (const result of results) {
    if (result.ok) attachments.push(result.attachment);
    else if (!messages.includes(result.message)) messages.push(result.message);
  }
  if (attachments.length === 0) {
    return { status: 'error', message: messages.join('\n') || READ_FAILED_MESSAGE };
  }
  return messages.length > 0
    ? { status: 'ok', attachments, warning: messages.join('\n') }
    : { status: 'ok', attachments };
}
