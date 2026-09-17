import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

export function ProfilePicker({ target, value, disabled, onSelect, selectionNote }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  value: string;
  disabled: boolean;
  onSelect: (name: string) => void;
  selectionNote?: string;
}) {
  const [profiles, setProfiles] = useState<string[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(true);
  const pending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function load() {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError(undefined);
    setProfiles(undefined);
    try {
      const names = await window.agentClient.getProfiles(target);
      if (mounted.current) setProfiles(names);
    } catch (reason) {
      if (mounted.current) setError(toErrorMessage(reason));
    } finally {
      pending.current = false;
      if (mounted.current) setLoading(false);
    }
  }

  return <section aria-label="서버 프로필 목록">
    <button className="quiet-button" type="button" disabled={disabled || loading} onClick={() => void load()}>
      {loading ? "프로필 불러오는 중…" : "서버 프로필 목록 불러오기"}
    </button>
    {profiles && profiles.length > 0 ? <label>
      연결된 서버의 프로필
      <select aria-label="서버 프로필 선택" value={profiles.includes(value) ? value : ""}
        disabled={disabled || loading} onChange={(event) => { if (event.target.value) onSelect(event.target.value); }}>
        <option value="">프로필을 선택해줘</option>
        {profiles.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label> : null}
    {profiles?.length === 0 ? <p className="muted" role="status">서버가 반환한 프로필이 없어. profile ID를 직접 입력할 수 있어.</p> : null}
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    <p className="muted">{selectionNote ?? "선택한 프로필은 ‘저장하고 연결’을 누르면 적용돼요."}</p>
  </section>;
}
