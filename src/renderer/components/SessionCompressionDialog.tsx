import { useEffect, useRef, useState } from "react";

export function SessionCompressionDialog({ blocked, onSubmit, onClose }: {
  blocked: boolean;
  onSubmit: (focus: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const submitted = useRef(false);
  const [focus, setFocus] = useState("");
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="session-compression-dialog" aria-label="대화 압축" onCancel={event => { event.preventDefault(); onClose(); }}>
    <form className="compression-form" onSubmit={event => { event.preventDefault(); if (blocked || submitted.current) return; submitted.current = true; onSubmit(focus); onClose(); }}>
      <h2>대화 압축</h2>
      <p className="muted">Hermes가 현재 대화 컨텍스트를 압축해요. 서버가 처리하는 동안 시간이 걸릴 수 있어요.</p>
      <label>압축 주제 (선택)<textarea autoFocus value={focus} onChange={event => setFocus(event.target.value)} placeholder="남겨 둘 중요한 맥락" /></label>
      <p className="muted">자동 압축 정책은 바뀌지 않아요. 시간 초과나 연결 끊김 뒤에는 자동으로 다시 압축하지 않아요.</p>
      {blocked ? <p className="muted" role="status">현재 실행이나 기록 변경이 끝난 뒤 압축해주세요.</p> : null}
      <div className="button-row settings-foot"><button type="button" className="quiet-button" onClick={onClose}>닫기</button>
        <button type="submit" className="primary-button" disabled={blocked}>공식 서버에서 압축</button></div>
    </form>
  </dialog>;
}
