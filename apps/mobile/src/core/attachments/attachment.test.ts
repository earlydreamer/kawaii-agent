import { describe, expect, it } from 'vitest';
import { MAX_ATTACHMENTS, MAX_FILE_BYTES, MAX_IMAGE_BYTES } from '../../../../../src/shared/protocol';
import {
  MOBILE_FILE_MAX_BYTES,
  addAttachment,
  base64DecodedLength,
  hasImageSignature,
  imageFilename,
  removeAttachment,
  validateFile,
  validateImage,
  type Attachment,
  type FileAttachment,
  type ImageAttachment,
} from './attachment';

const IMAGE_MESSAGE = '유효한 PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어요.';
const FILE_MESSAGE = '유효한 파일만 첨부할 수 있어요.';
const MOBILE_MESSAGE = '폰에서는 20MB까지 첨부할 수 있어요.';
const TOTAL_MESSAGE = '첨부 크기가 너무 커요. 일부를 빼고 다시 시도해주세요.';
const DUPLICATE_MESSAGE = '이미 붙인 첨부예요.';

const MB = 1024 * 1024;
const BASE64_BOUND = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64;

const image = (id: string, size = 1024): ImageAttachment => ({
  kind: 'image',
  id,
  name: 'photo.png',
  mimeType: 'image/png',
  size,
  contentBase64: 'AAAA',
  previewUri: 'data:image/jpeg;base64,AAAA',
});

const file = (id: string, size = 1024): FileAttachment => ({
  kind: 'file',
  id,
  name: 'doc.pdf',
  size,
  dataUrl: 'data:application/pdf;base64,AAAA',
});

describe('validateImage', () => {
  it('지원하는 MIME만 통과시킨다', () => {
    for (const mimeType of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
      expect(validateImage({ mimeType, size: 10, base64Length: 16 })).toEqual({ ok: true });
    }
    expect(validateImage({ mimeType: 'image/svg+xml', size: 10, base64Length: 16 })).toEqual({ ok: false, message: IMAGE_MESSAGE });
    expect(validateImage({ mimeType: 'image/bmp', size: 10, base64Length: 16 })).toEqual({ ok: false, message: IMAGE_MESSAGE });
  });

  it('10MB 경계는 통과하고 10MB+1은 거절한다', () => {
    const base64Length = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
    expect(validateImage({ mimeType: 'image/png', size: MAX_IMAGE_BYTES, base64Length })).toEqual({ ok: true });
    expect(validateImage({ mimeType: 'image/png', size: MAX_IMAGE_BYTES + 1, base64Length })).toEqual({ ok: false, message: IMAGE_MESSAGE });
  });

  it('크기 0 이하는 거절한다', () => {
    expect(validateImage({ mimeType: 'image/png', size: 0, base64Length: 0 })).toEqual({ ok: false, message: IMAGE_MESSAGE });
  });

  it('base64 길이가 상한을 넘으면 거절한다', () => {
    expect(validateImage({ mimeType: 'image/png', size: 100, base64Length: BASE64_BOUND })).toEqual({ ok: true });
    expect(validateImage({ mimeType: 'image/png', size: 100, base64Length: BASE64_BOUND + 1 })).toEqual({ ok: false, message: IMAGE_MESSAGE });
  });
});

describe('validateFile', () => {
  it('빈 파일은 거절한다', () => {
    expect(validateFile({ name: 'a.txt', size: 0 })).toEqual({ ok: false, message: FILE_MESSAGE });
  });

  it('빈 이름이나 공백만 있는 이름은 거절한다', () => {
    expect(validateFile({ name: '', size: 1 })).toEqual({ ok: false, message: FILE_MESSAGE });
    expect(validateFile({ name: '   ', size: 1 })).toEqual({ ok: false, message: FILE_MESSAGE });
  });

  it('이름 512자는 통과하고 513자는 거절한다', () => {
    expect(validateFile({ name: 'a'.repeat(512), size: 1 })).toEqual({ ok: true });
    expect(validateFile({ name: 'a'.repeat(513), size: 1 })).toEqual({ ok: false, message: FILE_MESSAGE });
  });

  it('20MiB 경계는 통과하고 20MiB+1은 폰 상한 문구로 거절한다', () => {
    expect(MOBILE_FILE_MAX_BYTES).toBe(20 * MB);
    expect(validateFile({ name: 'a.bin', size: 20 * MB })).toEqual({ ok: true });
    expect(validateFile({ name: 'a.bin', size: 20 * MB + 1 })).toEqual({ ok: false, message: MOBILE_MESSAGE });
  });

  it('64MB 초과는 폰 상한이 아니라 일반 문구로 거절한다', () => {
    expect(validateFile({ name: 'a.bin', size: MAX_FILE_BYTES + 1 })).toEqual({ ok: false, message: FILE_MESSAGE });
  });
});

describe('imageFilename', () => {
  it('데스크톱과 같은 임시 파일명 규칙을 쓴다', () => {
    expect(imageFilename('image/jpeg')).toBe('attachment.jpg');
    expect(imageFilename('image/png')).toBe('attachment.png');
    expect(imageFilename('image/webp')).toBe('attachment.webp');
    expect(imageFilename('image/gif')).toBe('attachment.gif');
  });
});

describe('addAttachment', () => {
  it('첨부를 추가하고 새 배열을 돌려준다', () => {
    const list: Attachment[] = [image('a')];
    const result = addAttachment(list, file('b'));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.list.map((item) => item.id)).toEqual(['a', 'b']);
    }
  });

  it('같은 id가 이미 있으면 거절한다', () => {
    const result = addAttachment([image('a')], file('a'));
    expect(result).toEqual({ ok: false, message: DUPLICATE_MESSAGE });
  });

  it('이미지와 파일 합계가 상한 이하이면 통과하고 초과하면 거절한다', () => {
    const fullImage = image('img', MAX_IMAGE_BYTES);
    const fullFile = file('f1', MAX_FILE_BYTES);
    expect(addAttachment([fullImage], fullFile).ok).toBe(true);

    const bigFile = (id: string) => file(id, MOBILE_FILE_MAX_BYTES);
    const list: Attachment[] = [image('img', MAX_IMAGE_BYTES), bigFile('f1'), bigFile('f2'), bigFile('f3')];
    const result = addAttachment(list, bigFile('f4'));
    expect(result).toEqual({ ok: false, message: TOTAL_MESSAGE });
  });

  it('첨부가 이미 10개이면 11번째는 거절하고 10번째까지는 통과한다', () => {
    expect(MAX_ATTACHMENTS).toBe(10);
    const nine = Array.from({ length: MAX_ATTACHMENTS - 1 }, (_, index) => image(`i${index}`));
    const ten = addAttachment(nine, file('tenth'));
    expect(ten.ok).toBe(true);
    if (!ten.ok) return;
    expect(ten.list).toHaveLength(MAX_ATTACHMENTS);
    expect(addAttachment(ten.list, file('eleventh'))).toEqual({ ok: false, message: '첨부는 최대 10개까지 붙일 수 있어요.' });
  });

  it('입력 목록을 바꾸지 않는다', () => {
    const list: Attachment[] = [image('a')];
    const snapshot = [...list];
    const result = addAttachment(list, file('b'));
    expect(list).toEqual(snapshot);
    expect(list).toHaveLength(1);
    expect(result.ok && result.list).not.toBe(list);
  });
});

describe('removeAttachment', () => {
  it('id가 같은 첨부를 제거한다', () => {
    const list: Attachment[] = [image('a'), file('b')];
    expect(removeAttachment(list, 'a').map((item) => item.id)).toEqual(['b']);
  });

  it('없는 id를 제거하면 목록이 그대로이고 입력 목록은 바뀌지 않는다', () => {
    const list: Attachment[] = [image('a')];
    const result = removeAttachment(list, 'missing');
    expect(result.map((item) => item.id)).toEqual(['a']);
    expect(result).not.toBe(list);
    expect(list).toHaveLength(1);
  });
});

const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');
const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('base64DecodedLength', () => {
  it('패딩이 0·1·2개인 base64의 바이트 수를 센다', () => {
    expect(base64DecodedLength('')).toBe(0);
    expect(base64DecodedLength(b64([1, 2, 3]))).toBe(3);
    expect(base64DecodedLength(b64([1, 2, 3, 4]))).toBe(4);
    expect(base64DecodedLength(b64([1, 2, 3, 4, 5]))).toBe(5);
    expect(base64DecodedLength(b64(new Array(1000).fill(7)))).toBe(1000);
  });

  it('패딩이 없는 base64도 같은 값을 준다', () => {
    expect(base64DecodedLength(b64([1, 2, 3, 4]).replace(/=+$/, ''))).toBe(4);
  });
});

describe('hasImageSignature', () => {
  it('PNG·JPEG·GIF87a·GIF89a·WebP의 매직 넘버를 선언한 MIME과 맞춘다', () => {
    expect(hasImageSignature('image/png', b64([...PNG_HEAD, 0, 0, 0, 0]))).toBe(true);
    expect(hasImageSignature('image/jpeg', b64([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe(true);
    expect(hasImageSignature('image/gif', b64([...ascii('GIF87a'), 1, 0]))).toBe(true);
    expect(hasImageSignature('image/gif', b64([...ascii('GIF89a'), 1, 0]))).toBe(true);
    expect(hasImageSignature('image/webp', b64([...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WEBP')]))).toBe(true);
  });

  it('다른 형식의 헤더나 선언과 다른 MIME은 거절한다', () => {
    expect(hasImageSignature('image/jpeg', b64([...PNG_HEAD, 0, 0, 0, 0]))).toBe(false);
    expect(hasImageSignature('image/png', b64([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
    expect(hasImageSignature('image/gif', b64([...ascii('GIF88a'), 1, 0]))).toBe(false);
    expect(hasImageSignature('image/webp', b64([...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WAVE')]))).toBe(false);
    expect(hasImageSignature('image/webp', b64([...ascii('RIFF'), 1, 2, 3, 4]))).toBe(false);
  });

  it('지원하지 않는 MIME·짧은 데이터·base64가 아닌 문자는 거절한다', () => {
    expect(hasImageSignature('image/bmp', b64([...PNG_HEAD, 0, 0, 0, 0]))).toBe(false);
    expect(hasImageSignature('image/png', '')).toBe(false);
    expect(hasImageSignature('image/png', b64(PNG_HEAD.slice(0, 4)))).toBe(false);
    expect(hasImageSignature('image/png', '!!!!!!!!!!!!')).toBe(false);
  });

  it('데이터 URL 머리글자나 개행이 섞인 문자열은 거절한다', () => {
    expect(hasImageSignature('image/png', `data:image/png;base64,${b64([...PNG_HEAD, 0, 0, 0, 0])}`)).toBe(false);
  });
});
