import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

export function ProfilePicker({ target, value, disabled, onSelect, selectionNote }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId" | "serverProfile">;
  value: string;
  disabled: boolean;
  onSelect: (name: string | undefined) => void;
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
  const [renaming, setRenaming] = useState<{ name: string; draft: string }>();
  const [deleting, setDeleting] = useState<string>();
  const [mutating, setMutating] = useState(false);
  const [mutateError, setMutateError] = useState<string>();
  const [mutateNote, setMutateNote] = useState<string>();
  const mounted = useRef(true);
  const pending = useRef(false);
  const creatingRef = useRef(false);
  const mutatingRef = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // 영역을 열 때 목록을 자동 조회한다 — 조회는 읽기만 수행하고 생성·삭제는 명시 동작에 남긴다.
  useEffect(() => { void load(); }, [target.baseUrl, target.profileId]);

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
    if (disabled || creatingRef.current) return;
    const name = newName.trim();
    if (!name) { setCreateError("프로필 이름을 입력해 주세요."); return; }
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

  async function rename() {
    if (disabled || !renaming || mutatingRef.current) return;
    const draft = renaming.draft.trim();
    if (!draft) { setMutateError("새 이름을 입력해 주세요."); return; }
    mutatingRef.current = true;
    setMutating(true);
    setMutateError(undefined);
    setMutateNote(undefined);
    try {
      const result = await window.agentClient.renameProfile(renaming.name, draft, target);
      if (!mounted.current) return;
      setRenaming(undefined);
      setMutateNote(`'${renaming.name}' → '${result.name}' 이름을 바꿨어요.`);
      // 대기 선택이 바뀐 프로필을 가리키면 새 이름으로 옮겨 선택을 보존한다.
      if (value === renaming.name) onSelect(result.name);
      await load();
    } catch (reason) {
      // 실패 시 편집 상태와 입력을 그대로 유지한다.
      if (mounted.current) setMutateError(toErrorMessage(reason));
    } finally {
      mutatingRef.current = false;
      if (mounted.current) setMutating(false);
    }
  }

  async function remove(name: string) {
    if (disabled || mutatingRef.current) return;
    mutatingRef.current = true;
    setMutating(true);
    setMutateError(undefined);
    setMutateNote(undefined);
    try {
      await window.agentClient.deleteProfile(name, target);
      if (!mounted.current) return;
      setDeleting(undefined);
      setMutateNote(`'${name}' 프로필을 영구 삭제했어요.`);
      // 삭제된 프로필을 가리키던 대기 선택은 해제한다.
      if (value === name) onSelect(undefined);
      await load();
    } catch (reason) {
      if (mounted.current) setMutateError(toErrorMessage(reason));
    } finally {
      mutatingRef.current = false;
      if (mounted.current) setMutating(false);
    }
  }

  const busy = disabled || loading || creating || mutating;

  return <section className="profile-picker" aria-label="서버 프로필 목록">
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={loading || creating || mutating} onClick={() => void load()}>
        {loading ? "프로필 불러오는 중…" : "서버 프로필 목록 불러오기"}
      </button>
    </div>
    {profiles && profiles.length > 0 ? <label>
      연결된 서버의 프로필
      <select aria-label="서버 프로필 선택" value={profiles.includes(value) ? value : ""}
        disabled={busy} onChange={(event) => { if (event.target.value) onSelect(event.target.value); }}>
        <option value="">프로필을 선택해 주세요</option>
        {profiles.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label> : null}
    {profiles?.length === 0 ? <p className="muted" role="status">서버가 반환한 프로필이 없어요. profile ID를 직접 입력할 수 있어요.</p> : null}
    {profiles && profiles.length > 0 ? <ul className="profile-rows">
      {profiles.map((name) => {
        const guarded = !target.profileId || name === "default" || name === target.profileId || name === target.serverProfile;
        return <li key={name} className="profile-row">
          <span className="profile-row-name">{name}{guarded ? <span className="muted">
            {name === "default" ? " · 기본" : " · 연결 중"}
          </span> : null}</span>
          {guarded ? null : <span className="profile-row-actions">
            {renaming?.name === name ? <>
              <input aria-label={`${name} 새 이름`} value={renaming.draft} disabled={mutating}
                onChange={(event) => setRenaming({ name, draft: event.target.value })} />
              <button className="quiet-button" type="button" disabled={disabled || mutating || !renaming.draft.trim()}
                onClick={() => void rename()}>변경 확인</button>
              <button className="quiet-button" type="button" disabled={mutating}
                onClick={() => { setRenaming(undefined); setMutateError(undefined); }}>취소</button>
            </> : deleting === name ? <>
              <button className="quiet-button danger" type="button" disabled={disabled || mutating}
                onClick={() => void remove(name)}>삭제 확인</button>
              <button className="quiet-button" type="button" disabled={mutating}
                onClick={() => { setDeleting(undefined); setMutateError(undefined); }}>취소</button>
            </> : <>
              <button className="quiet-button" type="button" disabled={busy}
                onClick={() => { setRenaming({ name, draft: name }); setDeleting(undefined); setMutateError(undefined); setMutateNote(undefined); }}>
                이름 변경
              </button>
              <button className="quiet-button" type="button" disabled={busy}
                onClick={() => { setDeleting(name); setRenaming(undefined); setMutateError(undefined); setMutateNote(undefined); }}>
                삭제
              </button>
            </>}
          </span>}
        </li>;
      })}
    </ul> : null}
    {deleting ? <p className="muted" role="note">
      ‘{deleting}’의 설정·메모리·세션·스킬이 서버에서 영구 삭제돼요. 실행 중이면 서버가 먼저 정지해요.
    </p> : null}
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {mutateError ? <p className="error-banner" role="alert">{mutateError}</p> : null}
    {mutateNote ? <p className="muted" role="status">{mutateNote}</p> : null}
    {profiles ? <div className="button-row">
      <button className="quiet-button" type="button" disabled={busy}
        onClick={() => { setFormOpen((open) => !open); setCreateError(undefined); }}>
        {formOpen ? "프로필 만들기 닫기" : "새 프로필 만들기"}
      </button>
    </div> : null}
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
      <div className="button-row">
        <button className="primary-button" type="button" disabled={creating || !newName.trim()} onClick={() => void create()}>
          {creating ? "프로필 만드는 중…" : cloneFrom ? "복제해서 만들기" : "프로필 만들기"}
        </button>
      </div>
      {createError ? <p className="error-banner" role="alert">{createError}</p> : null}
    </section> : null}
    {created ? <p className="muted" role="status">
      ‘{created}’ 프로필을 만들었어요. 위에서 선택하고 ‘전환’하면 적용돼요.
    </p> : null}
    <p className="muted">{selectionNote ?? "선택한 프로필은 ‘저장하고 연결’을 누르면 적용돼요."}</p>
  </section>;
}
