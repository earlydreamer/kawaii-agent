import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import {
  CAMERA_DENIED_MESSAGE,
  COUNT_CAP_MESSAGE,
  READ_FAILED_MESSAGE,
  collectConverted,
  convertDocumentAsset,
  convertImageAsset,
  convertSequentially,
  type ConvertDeps,
  type PickResult,
} from './picker-convert';

export type { PickResult } from './picker-convert';

/**
 * 기기 선택기 어댑터. 변환·검증은 `picker-convert.ts`가 맡고 여기서는 expo 호출만 한다.
 * 갤러리와 문서는 시스템 선택기라 권한이 없고, 카메라만 누르는 순간 `CAMERA` 권한을 묻는다.
 * `requestMediaLibraryPermissionsAsync`는 쓰지 않는다(Manifest가 막은 저장소 권한을 요청하게 된다).
 */

let counter = 0;

/** 파일 내용은 크기 검사를 통과한 뒤에만 읽는다. 새 `File` API는 네이티브가 base64 문자열을 바로 만들어 준다. */
const deps: ConvertDeps = {
  readBase64: (uri) => new File(uri).base64(),
  sizeOf: (uri) => {
    const size = new File(uri).size;
    return typeof size === 'number' ? size : undefined;
  },
  remove: (uri) => {
    try {
      const file = new File(uri);
      if (file.exists) file.delete();
    } catch {
      // 임시 파일 정리는 최선이다. 실패해도 첨부 결과에는 영향이 없다.
    }
  },
  newId: () => `att-${Date.now()}-${counter++}`,
};

const readFailed: PickResult = { status: 'error', message: READ_FAILED_MESSAGE };

/** 갤러리에서 이미지를 여러 장 고른다. `remaining`은 더 붙일 수 있는 개수다. */
export async function pickImages(remaining: number): Promise<PickResult> {
  if (remaining <= 0) return { status: 'error', message: COUNT_CAP_MESSAGE };
  try {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: remaining,
      orderedSelection: true,
      // 원본 그대로. 서버가 원본을 받으므로 다시 압축하지 않는다.
      quality: 1,
      // base64는 선택기가 아니라 크기 검사 뒤에 읽는다. 상한을 넘는 파일이 메모리에 올라가지 않게 한다.
      base64: false,
    });
    if (result.canceled) return { status: 'cancelled' };
    return collectConverted(await convertSequentially(result.assets, (asset) => convertImageAsset(asset, deps)));
  } catch {
    return readFailed;
  }
}

/** 카메라로 한 장 찍는다. 권한은 이 함수를 부르는 순간 요청한다. */
export async function takePhoto(remaining: number): Promise<PickResult> {
  if (remaining <= 0) return { status: 'error', message: COUNT_CAP_MESSAGE };
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { status: 'error', message: CAMERA_DENIED_MESSAGE, cameraPermissionDenied: true };
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, base64: false });
    if (result.canceled) return { status: 'cancelled' };
    return collectConverted(await convertSequentially(result.assets, (asset) => convertImageAsset(asset, deps)));
  } catch {
    return readFailed;
  }
}

/** 시스템 문서 선택기(SAF)로 파일 하나를 고른다. 읽을 수 있도록 앱 캐시로 복사한다. */
export async function pickFile(remaining: number): Promise<PickResult> {
  if (remaining <= 0) return { status: 'error', message: COUNT_CAP_MESSAGE };
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: '*/*',
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (result.canceled) return { status: 'cancelled' };
    return collectConverted(await convertSequentially(result.assets, (asset) => convertDocumentAsset(asset, deps)));
  } catch {
    return readFailed;
  }
}
