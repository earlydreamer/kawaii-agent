/**
 * 첨부를 서버에 올리고 최종 프롬프트 문자열을 만든다(데스크톱 `gateway-conversation.ts` send와 같은 흐름·분류).
 * 이미지는 `image.attach_bytes`, 파일은 `file.attach`(항상 data_url)로 올리고 `path`는 어떤 요청에도 싣지 않는다.
 * 서버가 명시적으로 거절하면(숫자 code) `rejected`, 접수 여부를 알 수 없으면 `uncertain`이다.
 * base64·파일 내용은 오류 문구에 넣지 않는다.
 */
import { JsonRpcGatewayError } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import type { JsonRpcGatewayClient } from '../../../../../vendor/hermes-shared/src/json-rpc-gateway';
import type { WireMode } from '../../../../../src/shared/canonical-protocol';
import {
  IMAGE_MESSAGE,
  base64DecodedLength,
  hasImageSignature,
  imageFilename,
  validateImage,
  type Attachment,
  type FileAttachment,
  type ImageAttachment,
} from './attachment';

export interface UploadDeps {
  client: Pick<JsonRpcGatewayClient, 'request'>;
  runtimeId: string;
  /** 연결 세대·소켓·세션이 업로드를 시작한 때와 같다. 거짓이면 이어서 보내지 않는다. */
  stillCurrent(): boolean;
  /** 세션 요청이 싣는 프로필 범위(`host.scope()`). 없으면 싣지 않는다. */
  scope?: { profile?: string };
  wireMode?: WireMode;
  ensureExplicitAttachments?(): Promise<void>;
  onCanonicalImage?(item: { path: string; mime: string }): void;
  /** 이미지 RPC의 접수 불명과 확인된 경로를 호출 전에 기록한다. */
  imageStarted?(paths: string[]): void | Promise<void>;
  imageConfirmed?(paths: string[]): void;
  imageRejected?(paths: string[]): void;
}

export type UploadOutcome =
  | { ok: true; prompt: string; stagedImagePaths: string[] }
  | { ok: false; kind: 'rejected' | 'uncertain'; message: string; stagedImagePaths: string[] };

export type DetachDeps = Pick<UploadDeps, 'client' | 'runtimeId' | 'scope' | 'wireMode'> & { stillCurrent?: () => boolean; onDetached?: (path: string) => void };

const STALE_IMAGE = '이미지 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.';
const STALE_FILE = '파일 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.';
const UNSUPPORTED_IMAGE = '이 서버는 이미지 업로드를 지원하지 않아요.';
const UNSUPPORTED_FILE = '이 서버는 파일 첨부를 지원하지 않아요.';
const REJECTED_IMAGE = 'Hermes가 이미지 업로드를 거절했어요. 이미지와 서버 상태를 확인해주세요.';
const REJECTED_FILE = 'Hermes가 파일 첨부를 거절했어요. 파일과 서버 상태를 확인해주세요.';
const UNCERTAIN_IMAGE = '이미지 첨부 여부가 불확실해요. 다시 연결해서 서버 상태를 확인해주세요. 자동으로 재전송하지 않았어요.';
const UNCERTAIN_FILE = '파일 첨부 여부가 불확실해요. 다시 연결해서 서버 상태를 확인해주세요. 자동으로 재전송하지 않았어요.';
/** JSON-RPC "method not found". */
const METHOD_NOT_FOUND = -32601;
/** 해제 대상이 이미 서버에 없다. */
const NOT_FOUND = 4001;
// 공식 image.attach_bytes가 이미지 큐를 수정하기 전에 반환하는 오류만 확정 거절로 본다.
const IMAGE_PRE_ADMISSION_ERRORS = new Set([-32601, -32602, 4001, 4015, 4016, 4017, 4018, 5027]);

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};
const str = (value: unknown) => (typeof value === 'string' ? value : '');

/** 보내기 전에 이미지가 선언한 크기와 형식에 맞는지 본다. 맞지 않으면 네트워크를 쓰지 않는다. */
function imageIsConsistent(image: ImageAttachment): boolean {
  return validateImage({ mimeType: image.mimeType, size: image.size, base64Length: image.contentBase64.length }).ok
    && base64DecodedLength(image.contentBase64) === image.size
    && hasImageSignature(image.mimeType, image.contentBase64);
}

export async function uploadAttachments(deps: UploadDeps, originalText: string, attachments: Attachment[]): Promise<UploadOutcome> {
  const images = attachments.filter((item): item is ImageAttachment => item.kind === 'image');
  const files = attachments.filter((item): item is FileAttachment => item.kind === 'file');
  const stagedImagePaths: string[] = [];
  const refTexts: string[] = [];
  const scope = deps.scope ?? {};
  const isCanonical = deps.wireMode === 'canonical';

  if (!images.every(imageIsConsistent)) {
    return { ok: false, kind: 'rejected', message: IMAGE_MESSAGE, stagedImagePaths };
  }

  const stale = (isFile: boolean): UploadOutcome =>
    ({ ok: false, kind: 'uncertain', message: isFile ? STALE_FILE : STALE_IMAGE, stagedImagePaths });
  const failed = (error: unknown, isFile: boolean): UploadOutcome => {
    if (error instanceof JsonRpcGatewayError && typeof error.code === 'number' && (isFile || IMAGE_PRE_ADMISSION_ERRORS.has(error.code))) {
      const message = error.code === METHOD_NOT_FOUND
        ? (isFile ? UNSUPPORTED_FILE : UNSUPPORTED_IMAGE)
        : (isFile ? REJECTED_FILE : REJECTED_IMAGE);
      return { ok: false, kind: 'rejected', message, stagedImagePaths };
    }
    return { ok: false, kind: 'uncertain', message: isFile ? UNCERTAIN_FILE : UNCERTAIN_IMAGE, stagedImagePaths };
  };

  if (isCanonical && images.length > 0 && deps.ensureExplicitAttachments) {
    if (!deps.stillCurrent()) return stale(false);
    try {
      await deps.ensureExplicitAttachments();
    } catch (error) {
      if (!deps.stillCurrent()) return stale(false);
      const raw = error instanceof Error ? error.message : '';
      const message = !raw || raw.startsWith('ERR_GATEWAY_')
        ? '첨부 파일 전송 중 연결이 바뀌었어요. 다시 연결해서 시도해주세요.'
        : raw;
      return {
        ok: false,
        kind: 'rejected',
        message,
        stagedImagePaths,
      };
    }
  }

  for (const image of images) {
    if (!deps.stillCurrent()) return stale(false);
    try { await deps.imageStarted?.([...stagedImagePaths]); }
    catch { return { ok: false, kind: 'rejected', message: '이미지 전송 상태를 저장하지 못했어요. 다시 시도해주세요.', stagedImagePaths }; }
    if (!deps.stillCurrent()) return stale(false);
    try {
      const result = record(await deps.client.request('image.attach_bytes', {
        session_id: deps.runtimeId, ...scope, content_base64: image.contentBase64, filename: imageFilename(image.mimeType),
      }));
      if (!deps.stillCurrent()) return stale(false);
      const path = str(result.path);
      // 형식이 어긋난 응답은 접수 여부를 알 수 없다(데스크톱도 일반 Error로 불확실 처리).
      if (result.attached !== true || !path) throw new Error('첨부 접수 상태를 확인하지 못했어요.');
      stagedImagePaths.push(path);
      if (isCanonical) deps.onCanonicalImage?.({ path, mime: str(result.mime) || image.mimeType });
      deps.imageConfirmed?.([...stagedImagePaths]);
    } catch (error) {
      if (error instanceof JsonRpcGatewayError && typeof error.code === 'number' && IMAGE_PRE_ADMISSION_ERRORS.has(error.code)) deps.imageRejected?.([...stagedImagePaths]);
      return deps.stillCurrent() ? failed(error, false) : stale(false);
    }
  }

  for (const file of files) {
    if (!deps.stillCurrent()) return stale(true);
    try {
      const result = record(await deps.client.request('file.attach', {
        session_id: deps.runtimeId, ...scope, name: file.name, data_url: file.dataUrl,
      }));
      if (!deps.stillCurrent()) return stale(true);
      const refText = str(result.ref_text);
      // file.detach는 없다. 제출되지 않은 ref는 서버에 남아도 영향이 없다.
      if (result.attached !== true || !refText) throw new Error('첨부 참조를 확인하지 못했어요.');
      refTexts.push(refText);
    } catch (error) {
      return deps.stillCurrent() ? failed(error, true) : stale(true);
    }
  }

  return { ok: true, prompt: [...refTexts, originalText].filter(Boolean).join('\n\n'), stagedImagePaths };
}

/** 스테이징한 이미지를 모두 해제한다. `4001`(이미 없음)은 성공이고, 그 밖의 실패가 하나라도 있으면 불확실이다. */
export async function detachStagedImages(deps: DetachDeps, paths: string[]): Promise<'detached' | 'uncertain'> {
  if (deps.wireMode === 'canonical') {
    for (const path of paths) deps.onDetached?.(path);
    return 'detached';
  }
  let outcome: 'detached' | 'uncertain' = 'detached';
  for (const path of paths) {
    if (deps.stillCurrent && !deps.stillCurrent()) return 'uncertain';
    try {
      const result = record(await deps.client.request('image.detach', { session_id: deps.runtimeId, ...(deps.scope ?? {}), path }));
      if (deps.stillCurrent && !deps.stillCurrent()) return 'uncertain';
      if (typeof result.detached !== 'boolean') outcome = 'uncertain';
      else deps.onDetached?.(path);
    } catch (error) {
      if (deps.stillCurrent && !deps.stillCurrent()) return 'uncertain';
      if (error instanceof JsonRpcGatewayError && error.code === NOT_FOUND) deps.onDetached?.(path);
      else outcome = 'uncertain';
    }
  }
  return outcome;
}
