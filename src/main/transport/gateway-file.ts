import { MAX_FILE_BYTES, type FileAttachment } from "../../shared/protocol";

export interface GatewayFile {
  /** file.attach의 name 파라미터. */
  name: string;
  /** data_url 페이로드(data:<mime>;base64,<…>). 원격 연결 또는 path 부재 시에만 채운다 — 서버는 path를 resolve할 수 있으면 data_url을 무시한다. */
  dataUrl?: string;
  /** 로컬 연결에서 서버가 resolve할 수 있는 클라이언트 경로. */
  path?: string;
}

/**
 * file.attach 업로드 입력을 검증한다. 서버는 MIME을 제한하지 않으므로 형식
 * 화이트리스트는 두지 않고, 빈 파일·크기 상한·dataUrl 형식만 확인한다.
 */
export function prepareGatewayFile(file: FileAttachment): GatewayFile {
  const invalid = () => new Error("유효한 파일만 64MB까지 첨부할 수 있어.");
  if (!file || typeof file.name !== "string" || !file.name.trim() || file.name.length > 512
    || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_FILE_BYTES) throw invalid();
  const path = typeof file.path === "string" && file.path.trim() && file.path.length <= 4096 && !/[\x00-\x1f]/.test(file.path)
    ? file.path : undefined;
  let dataUrl: string | undefined;
  if (typeof file.dataUrl === "string" && file.dataUrl) {
    const match = /^data:[^;,]*(?:;[^;,=]+=[^;,]+)*;base64,(.*)$/s.exec(file.dataUrl);
    if (!match || !/^[A-Za-z0-9+/]+={0,2}$/.test(match[1])) throw invalid();
    const bytes = Buffer.from(match[1], "base64");
    if (!bytes.length || bytes.length > MAX_FILE_BYTES || bytes.length !== file.size) throw invalid();
    dataUrl = file.dataUrl;
  }
  if (!path && !dataUrl) throw invalid();
  return { name: file.name.trim(), dataUrl, path };
}
