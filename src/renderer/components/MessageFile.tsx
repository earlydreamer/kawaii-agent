import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import type { SessionFileLink, SessionFilePreview } from "../../shared/session-file-links";
import { formatAttachmentSize, toErrorMessage } from "../lib/format";

const BINARY_FILE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "pdf", "xlsx", "docx", "pptx", "zip", "bin"]);

export function MessageFile({ file, target, busy }: { file: SessionFileLink; target: ConnectionSummary; busy: boolean }) {
  const [preview, setPreview] = useState<SessionFilePreview>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedPath, setSavedPath] = useState<string>();
  const [error, setError] = useState<string>();
  const [binary, setBinary] = useState<boolean>();
  const extension = file.path.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase();
  const infoLabel = (binary ?? (extension !== undefined && BINARY_FILE_EXTENSIONS.has(extension))) ? "파일 정보" : "텍스트 미리보기";
  const mounted = useRef(true);
  const pending = useRef(false);
  const savingNow = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (preview && !dialog.current?.open) dialog.current?.showModal();
    else if (!preview && dialog.current?.open) dialog.current.close();
  }, [preview]);

  async function openPreview() {
    if (pending.current) return;
    pending.current = true; setLoading(true); setError(undefined);
    try {
      const result = await window.agentClient.readSessionFile(file.path, target);
      if (mounted.current) {
        setBinary(result.binary === true);
        setPreview(result);
      }
    } catch (reason) { if (mounted.current) setError(toErrorMessage(reason)); }
    finally { pending.current = false; if (mounted.current) setLoading(false); }
  }

  async function save() {
    if (savingNow.current) return;
    savingNow.current = true; setSaving(true); setError(undefined);
    try {
      const result = await window.agentClient.saveSessionFile(file.path, target);
      if (mounted.current && result.saved) setSavedPath(result.path);
    } catch (reason) { if (mounted.current) setError(toErrorMessage(reason)); }
    finally { savingNow.current = false; if (mounted.current) setSaving(false); }
  }

  return <div className="message-file">
    <div className="message-file-row">
      <div className="message-file-name">
        <strong>{file.name}</strong>
        <small>{extension?.toUpperCase() ?? "파일"}</small>
      </div>
      <div className="message-file-actions">
        <button type="button" className="quiet-button" disabled={loading || saving || busy || target.state !== "connected"}
          aria-label={`${file.name} ${infoLabel}`} onClick={() => void openPreview()}>{loading ? "불러오는 중…" : infoLabel}</button>
        <button type="button" className="quiet-button" disabled={loading || saving || busy || target.state !== "connected"}
          aria-label={`${file.name} 저장`} onClick={() => void save()}>{saving ? "저장 중…" : "저장"}</button>
      </div>
    </div>
    {error ? <p className="error-text" role="alert">{error}</p> : null}
    {savedPath ? <p className="message-file-saved" role="status">저장했어요: {savedPath}</p> : null}
    <dialog className="file-preview" ref={dialog} aria-label={`${file.name} 파일 미리보기`} onClose={() => setPreview(undefined)}>
      <header><strong>{file.name}</strong><button type="button" className="quiet-button" onClick={() => dialog.current?.close()}>닫기</button></header>
      <p className="message-file-path">{file.path}</p>
      {preview ? <>
        <p className="file-preview-size">{formatAttachmentSize(preview.byteSize)} · 읽기 전용</p>
        {preview.binary ? <>
          <p role="status">텍스트 미리보기가 없는 바이너리 파일이에요. 저장 버튼으로 내려받을 수 있어요.</p>
          <button type="button" className="quiet-button" disabled={saving || busy || target.state !== "connected"}
            onClick={() => { dialog.current?.close(); void save(); }}>{saving ? "저장 중…" : "저장"}</button>
        </> : <>
          {preview.truncated ? <p role="status">큰 파일이라 앞부분만 표시했어요.</p> : null}
          <pre>{preview.text || "(빈 파일)"}</pre>
        </>}
      </> : null}
    </dialog>
  </div>;
}
