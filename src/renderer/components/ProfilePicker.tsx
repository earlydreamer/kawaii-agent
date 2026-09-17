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
  const [formOpen, setFormOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [cloneFrom, setCloneFrom] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string>();
  const [created, setCreated] = useState<string>();
  const mounted = useRef(true);
  const pending = useRef(false);
  const creatingRef = useRef(false);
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

  async function create() {
    if (creatingRef.current) return;
    const name = newName.trim();
    if (!name) { setCreateError("프로필 이름을 입력해줘."); return; }
    creatingRef.current = true;
    setCreating(true);
    setCreateError(undefined);
    try {
      const result = await window.agentClient.createProfile(name, {
        ...(cloneFrom ? { cloneFrom } : {}),
        ...(newDescription.trim() ? { description: newDescription.trim() } : {}),
      }, target);
      if (!mounted.current) return;
      setFormOpen(false);
      setNewName("");
      setNewDescription("");
      setCloneFrom("");
      setCreated(result.name);
      // 생성은 서버 전역 대상이고 활성 프로필은 바뀌지 않는다 — 목록만 갱신하고
      // 새 프로필을 선택 대기 상태로 둔다. 실제 전환은 기존 전환 동작이 담당한다.
      onSelect(result.name);
      await load();
    } catch (reason) {
      if (mounted.current) setCreateError(toErrorMessage(reason));
    } finally {
      creatingRef.current = false;
      if (mounted.current) setCreating(false);
    }
  }

  return <section aria-label="서버 프로필 목록">
    <button className="quiet-button" type="button" disabled={disabled || loading || creating} onClick={() => void load()}>
      {loading ? "프로필 불러오는 중…" : "서버 프로필 목록 불러오기"}
    </button>
    {profiles && profiles.length > 0 ? <label>
      연결된 서버의 프로필
      <select aria-label="서버 프로필 선택" value={profiles.includes(value) ? value : ""}
        disabled={disabled || loading || creating} onChange={(event) => { if (event.target.value) onSelect(event.target.value); }}>
        <option value="">프로필을 선택해줘</option>
        {profiles.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label> : null}
    {profiles?.length === 0 ? <p className="muted" role="status">서버가 반환한 프로필이 없어. profile ID를 직접 입력할 수 있어.</p> : null}
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {profiles ? <button className="quiet-button" type="button" disabled={disabled || loading || creating}
      onClick={() => { setFormOpen((open) => !open); setCreateError(undefined); }}>
      {formOpen ? "프로필 만들기 닫기" : "새 프로필 만들기"}
    </button> : null}
    {formOpen ? <section aria-label="새 프로필" className="profile-create">
      <label>
        새 프로필 이름
        <input aria-label="새 프로필 이름" value={newName} disabled={creating}
          onChange={(event) => setNewName(event.target.value)} placeholder="my-profile" />
      </label>
      <label>
        설명 (선택)
        <input aria-label="새 프로필 설명" value={newDescription} disabled={creating}
          onChange={(event) => setNewDescription(event.target.value)} />
      </label>
      <label>
        복제 원본
        <select aria-label="복제 원본 프로필" value={cloneFrom} disabled={creating}
          onChange={(event) => setCloneFrom(event.target.value)}>
          <option value="">복제하지 않고 새로 만들기</option>
          {(profiles ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      {cloneFrom ? <p className="muted" role="note">
        복제하면 설정·스킬·메모리와 <code>.env</code>(저장된 API 키·자격 증명 포함)가 함께 복사돼요.
        서버는 자격 증명을 빼고 복제하는 방법을 지원하지 않아요.
      </p> : null}
      <button type="button" disabled={creating || !newName.trim()} onClick={() => void create()}>
        {creating ? "프로필 만드는 중…" : cloneFrom ? "복제해서 만들기" : "프로필 만들기"}
      </button>
      {createError ? <p className="error-banner" role="alert">{createError}</p> : null}
    </section> : null}
    {created ? <p className="muted" role="status">
      ‘{created}’ 프로필을 만들었어. 아래에서 선택하고 ‘전환’하면 적용돼요.
    </p> : null}
    <p className="muted">{selectionNote ?? "선택한 프로필은 ‘저장하고 연결’을 누르면 적용돼요."}</p>
  </section>;
}
