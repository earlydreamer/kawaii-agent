import { MAX_FILE_BYTES, type ConnectionMode, type FileAttachment } from "../../shared/protocol";

export type GatewayFile = {
  /** file.attach의 name 파라미터. */
  name: string;
} & ({ dataUrl: string; path?: never } | { path: string; dataUrl?: never });

/**
 * file.attach 업로드 입력을 검증한다. 서버는 MIME을 제한하지 않으므로 형식
 * 화이트리스트는 두지 않고, 빈 파일·크기 상한·dataUrl 형식만 확인한다.
 */
export function prepareGatewayFile(file: FileAttachment, mode: ConnectionMode | undefined): GatewayFile {
  const invalid = () => new Error("유효한 파일만 64MB까지 첨부할 수 있어요.");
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
  // path가 bytes보다 우선하는 서버도 있다. 실제 로컬 연결에서만 path를 허용한다.
  if (mode === "local-attach" && path) return { name: file.name.trim(), path };
  if (!dataUrl) throw new Error("파일 내용이 없어요. 원격 첨부할 파일을 다시 선택해주세요.");
  return { name: file.name.trim(), dataUrl };
}
