import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, MessageImage as ImageReference } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

export function MessageImage({ image, target }: { image: ImageReference; target: ConnectionSummary }) {
  const [original, setOriginal] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [failedPreview, setFailedPreview] = useState<string>();
  const mounted = useRef(true);
  const pending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (original && !dialog.current?.open) dialog.current?.showModal();
    else if (!original && dialog.current?.open) dialog.current.close();
  }, [original]);

  async function openOriginal() {
    if (pending.current) return;
    pending.current = true; setLoading(true); setError(undefined);
    try {
      const dataUrl = await window.agentClient.readSessionImage(image.path, target);
      if (mounted.current) setOriginal(dataUrl);
    } catch (reason) { if (mounted.current) setError(toErrorMessage(reason)); }
    finally { pending.current = false; if (mounted.current) setLoading(false); }
  }

  return <figure className="message-image">
    <button type="button" className="message-image-open" disabled={!image.path || loading || target.state !== "connected"}
      onClick={() => void openOriginal()} aria-label={`${image.name} 원본 보기`}>
      <span className="message-image-preview">
        {image.previewUrl && failedPreview !== image.previewUrl
          ? <img src={image.previewUrl} alt={image.name} onError={() => setFailedPreview(image.previewUrl)} />
          : <span>이미지 · 원본을 아직 불러오지 않았어요</span>}
      </span>
      <span className="message-image-action">{loading ? "원본 불러오는 중…" : "원본 보기"}</span>
    </button>
    <figcaption>{image.name}</figcaption>
    {error ? <p className="error-text" role="alert">{error}</p> : null}
    <dialog className="image-original" ref={dialog} aria-label={`${image.name} 원본`} onClose={() => setOriginal(undefined)}>
      <button type="button" className="quiet-button" onClick={() => { dialog.current?.close(); setOriginal(undefined); }}>원본 닫기</button>
      {original ? <img src={original} alt={`${image.name} 원본`} onError={() => { setOriginal(undefined); setError("이미지 원본을 표시할 수 없어요."); }} /> : null}
    </dialog>
  </figure>;
}
