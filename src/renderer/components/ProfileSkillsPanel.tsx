import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, ProfileSkillList, ProfileSkillSummary, SkillContent } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

const PROVENANCE_LABELS: Record<string, string> = { hub: "허브 설치", bundled: "기본 제공", agent: "직접·에이전트 작성" };

/** 삭제는 사용자가 직접 작성한(agent) 스킬만 연다. hub는 Hub 제거, bundled·pinned·외부 경로는 서버가 거부한다. */
const DELETABLE_PROVENANCE = new Set(["agent"]);

function skillRowKey(skill: Pick<ProfileSkillSummary, "name" | "path">): string {
  return skill.path ? `${skill.name}\0${skill.path}` : skill.name;
}

interface EditingState {
  key: string;
  name: string;
  draft: string;
  /** Directory path returned by GET /api/skills; used to disambiguate duplicate names on PUT. */
  path?: string;
  /** SKILL.md path returned by GET /api/skills/content for display only. */
  displayPath?: string;
  loading: boolean;
  saving: boolean;
}

interface CreatingState {
  name: string;
  category: string;
  draft: string;
  saving: boolean;
}

export function ProfileSkillsPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [list, setList] = useState<ProfileSkillList>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [togglingKey, setTogglingKey] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [viewing, setViewing] = useState<{ key: string; name: string; content?: SkillContent; loading: boolean }>();
  const [editing, setEditing] = useState<EditingState>();
  const [creating, setCreating] = useState<CreatingState>();
  const [confirmingDelete, setConfirmingDelete] = useState<string>();
  const [deletingKey, setDeletingKey] = useState<string>();
  const mounted = useRef(true);
  const epoch = useRef(0);
  const requestId = useRef(0);
  const activeLoadId = useRef<number | undefined>(undefined);
  const activeToggleId = useRef<number | undefined>(undefined);
  const activeContentId = useRef<number | undefined>(undefined);
  const activeWriteId = useRef<number | undefined>(undefined);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    ++epoch.current;
    activeLoadId.current = undefined;
    activeToggleId.current = undefined;
    activeContentId.current = undefined;
    activeWriteId.current = undefined;
    setList(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setTogglingKey(undefined);
    setViewing(undefined);
    setEditing(undefined);
    setCreating(undefined);
    setConfirmingDelete(undefined);
    setDeletingKey(undefined);
    void load();
  }, [target.baseUrl, target.profileId]);

  async function load({ clear = true } = {}): Promise<string | undefined> {
    if (activeLoadId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeLoadId.current = id;
    setLoading(true);
    setError(undefined);
    setNotice(undefined);
    if (clear) setList(undefined);
    try {
      const result = await window.agentClient.getProfileSkills(target);
      if (mounted.current && requestEpoch === epoch.current) setList(result);
    } catch (reason) {
      const message = toErrorMessage(reason);
      if (mounted.current && requestEpoch === epoch.current) setError(message);
      return message;
    } finally {
      if (activeLoadId.current === id) activeLoadId.current = undefined;
      if (mounted.current && requestEpoch === epoch.current) setLoading(false);
    }
  }

  async function toggle(skill: ProfileSkillSummary, enabled: boolean) {
    if (disabled || skill.revoked || activeLoadId.current !== undefined || activeToggleId.current !== undefined) return;
    const key = skillRowKey(skill);
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeToggleId.current = id;
    setTogglingKey(key);
    setError(undefined);
    setNotice(undefined);
    let actionError: string | undefined;
    try {
      if (skill.path) await window.agentClient.setProfileSkillEnabled(skill.name, enabled, target, skill.path);
      else await window.agentClient.setProfileSkillEnabled(skill.name, enabled, target);
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    const reloadError = await load({ clear: false });
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (actionError) {
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어요. ${reloadError}` : ""}`);
    } else if (!reloadError) {
      setNotice(`스킬 ${enabled ? "켜기" : "끄기"} 요청을 저장하고 같은 프로필을 다시 조회했어요. 표시된 상태는 Gateway가 보고한 값이에요. 에이전트의 실제 적용 여부는 확인하지 않았어요.`);
    }
    if (activeToggleId.current === id) activeToggleId.current = undefined;
    if (mounted.current && requestEpoch === epoch.current) setTogglingKey(undefined);
  }

  /**
   * 선택한 스킬의 SKILL.md 본문을 읽기 전용으로 표시한다. 본문은 데이터로만
   * 렌더링하고 실행하지 않는다. 대상이 바뀌면 진행 중 조회와 열린 뷰어를 접는다.
   */
  async function viewContent(skill: ProfileSkillSummary) {
    const key = skillRowKey(skill);
    if (viewing?.key === key && viewing.content) { setViewing(undefined); return; }
    if (activeContentId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeContentId.current = id;
    setViewing({ key, name: skill.name, loading: true });
    setError(undefined);
    setNotice(undefined);
    try {
      const content = skill.path
        ? await window.agentClient.getSkillContent(skill.name, target, skill.path)
        : await window.agentClient.getSkillContent(skill.name, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setViewing({ key, name: skill.name, content, loading: false });
    } catch (reason) {
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setViewing(undefined);
      setError(toErrorMessage(reason));
    } finally {
      if (activeContentId.current === id) activeContentId.current = undefined;
    }
  }

  /** 편집기를 연다. 뷰어에 표시된 본문이 아니라 서버에서 새로 읽은 본문으로 시작한다. */
  async function openEditor(skill: ProfileSkillSummary) {
    const key = skillRowKey(skill);
    if (editing?.key === key) { setEditing(undefined); return; }
    if (disabled || activeContentId.current !== undefined || activeWriteId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeContentId.current = id;
    setEditing({ key, name: skill.name, draft: "", path: skill.path, displayPath: skill.path, loading: true, saving: false });
    setError(undefined);
    setNotice(undefined);
    try {
      const content = skill.path
        ? await window.agentClient.getSkillContent(skill.name, target, skill.path)
        : await window.agentClient.getSkillContent(skill.name, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setEditing({ key, name: skill.name, draft: content.content, path: skill.path, displayPath: content.path ?? skill.path, loading: false, saving: false });
    } catch (reason) {
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setEditing(undefined);
      setError(toErrorMessage(reason));
    } finally {
      if (activeContentId.current === id) activeContentId.current = undefined;
    }
  }

  /** 편집 내용을 서버에 저장한다. 실패하면 draft를 그대로 유지해 사용자 입력을 잃지 않는다. */
  async function saveEdit() {
    if (disabled || !editing || editing.saving || activeWriteId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    const { key, name, draft, path, displayPath } = editing;
    activeWriteId.current = id;
    setEditing({ ...editing, saving: true });
    setError(undefined);
    setNotice(undefined);
    let actionError: string | undefined;
    let resultMessage: string | undefined;
    let lint: string[] | undefined;
    try {
      const result = path
        ? await window.agentClient.updateProfileSkillContent(name, draft, target, path)
        : await window.agentClient.updateProfileSkillContent(name, draft, target);
      resultMessage = result.message;
      lint = result.lintWarnings;
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    setEditing(actionError ? { key, name, draft, path, displayPath, loading: false, saving: false } : undefined);
    const reloadError = await load({ clear: false });
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (actionError) {
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어요. ${reloadError}` : ""}`);
    } else {
      setNotice(`${resultMessage ?? "스킬을 저장했어요."}${lint?.length ? ` 참고용 lint 결과 ${lint.length}건: ${lint.join(" / ")}` : ""}${reloadError ? ` 목록을 다시 조회하지 못했어요. ${reloadError}` : " 같은 프로필을 다시 조회했어요."}`);
    }
    if (activeWriteId.current === id) activeWriteId.current = undefined;
  }

  /** 새 스킬 생성. 이름·frontmatter·스캔 검증은 서버 권한이다. 실패 시 입력을 보존한다. */
  async function saveCreate() {
    if (disabled || !creating || creating.saving || activeWriteId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    const { name, category, draft } = creating;
    activeWriteId.current = id;
    setCreating({ ...creating, saving: true });
    setError(undefined);
    setNotice(undefined);
    let actionError: string | undefined;
    let resultMessage: string | undefined;
    let lint: string[] | undefined;
    try {
      const result = await window.agentClient.createProfileSkill(name, draft, category.trim() || undefined, target);
      resultMessage = result.message;
      lint = result.lintWarnings;
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    setCreating(actionError ? { name, category, draft, saving: false } : undefined);
    const reloadError = await load({ clear: false });
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (actionError) {
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어요. ${reloadError}` : ""}`);
    } else {
      setNotice(`${resultMessage ?? "스킬을 만들었어요."}${lint?.length ? ` 참고용 lint 결과 ${lint.length}건: ${lint.join(" / ")}` : ""}${reloadError ? ` 목록을 다시 조회하지 못했어요. ${reloadError}` : " 같은 프로필을 다시 조회했어요."}`);
    }
    if (activeWriteId.current === id) activeWriteId.current = undefined;
  }

  /**
   * 스킬 삭제는 확인 절차 뒤 서버의 아카이브 경로로 보낸다. 영구 삭제가 아니며
   * 복구 방법은 서버 메시지에 담겨 온다.
   */
  async function removeSkill(skill: ProfileSkillSummary) {
    const duplicate = Boolean(list?.skills.filter((item) => item.name === skill.name).length && list.skills.filter((item) => item.name === skill.name).length > 1);
    if (duplicate || skill.name.includes("/") || skill.name.includes("\\")) {
      setError("같은 이름의 스킬이 여러 폴더에 있어 아카이브 삭제를 지원하지 않아요.");
      return;
    }
    const key = skillRowKey(skill);
    if (confirmingDelete !== key) { setConfirmingDelete(key); return; }
    setConfirmingDelete(undefined);
    if (disabled || activeWriteId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeWriteId.current = id;
    setDeletingKey(key);
    setError(undefined);
    setNotice(undefined);
    let actionError: string | undefined;
    let resultMessage: string | undefined;
    try {
      const result = await window.agentClient.deleteProfileSkill(skill.name, target);
      resultMessage = result.message;
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    setDeletingKey(undefined);
    if (viewing?.key === key) setViewing(undefined);
    if (editing?.key === key) setEditing(undefined);
    const reloadError = await load({ clear: false });
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (actionError) {
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어요. ${reloadError}` : ""}`);
    } else {
      setNotice(`${resultMessage ?? "스킬을 삭제했어요."} 영구 삭제가 아니라 아카이브예요.${reloadError ? ` 목록을 다시 조회하지 못했어요. ${reloadError}` : " 같은 프로필을 다시 조회했어요."}`);
    }
    if (activeWriteId.current === id) activeWriteId.current = undefined;
  }

  return <section className="profile-skills-panel" aria-label="스킬 설정">
    <h3>스킬 설정</h3>
    <p className="muted">{target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}의 스킬 사용 설정을 조회해요.
      켜짐·꺼짐은 Gateway가 보고한 값이며, 에이전트가 실제로 사용하는 상태와 다를 수 있어요.
      현재 대화에 제공된 스킬 목록이나 실행 성공을 확인한 것은 아니에요.</p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={loading || togglingKey !== undefined} onClick={() => void load()}>
        {loading ? "스킬 설정 불러오는 중…" : "스킬 설정 불러오기"}
      </button>
      <button className="quiet-button" type="button"
        disabled={disabled || creating?.saving === true}
        onClick={() => {
          setCreating(creating ? undefined : { name: "", category: "", draft: "", saving: false });
          setError(undefined);
          setNotice(undefined);
        }}>
        {creating ? "만들기 닫기" : "새 스킬 만들기"}
      </button>
    </div>
    {creating ? <div className="skill-content" role="region" aria-label="새 스킬 만들기">
      <label className="muted">이름
        <input type="text" value={creating.name} disabled={creating.saving}
          placeholder="my-skill-name" aria-label="새 스킬 이름"
          onChange={(event) => setCreating({ ...creating, name: event.target.value })} />
      </label>
      <label className="muted">카테고리(선택)
        <input type="text" value={creating.category} disabled={creating.saving}
          placeholder="한 단계 경로만" aria-label="새 스킬 카테고리"
          onChange={(event) => setCreating({ ...creating, category: event.target.value })} />
      </label>
      <label className="muted">SKILL.md 본문
        <textarea className="skill-editor" value={creating.draft} disabled={creating.saving}
          rows={12} aria-label="새 스킬 본문"
          placeholder={"---\nname: my-skill-name\ndescription: 무엇을 하는 스킬인지\n---\n\n본문"}
          onChange={(event) => setCreating({ ...creating, draft: event.target.value })} />
      </label>
      <p className="muted">frontmatter의 name·description과 본문은 서버가 검증하고 보안 스캔을 거쳐요. 실패하면 입력한 내용은 그대로 남아요.</p>
      <div className="button-row">
        <button className="quiet-button" type="button" disabled={disabled || creating.saving || !creating.name.trim() || !creating.draft.trim()}
          onClick={() => void saveCreate()}>
          {creating.saving ? "만드는 중…" : "스킬 만들기"}
        </button>
      </div>
    </div> : null}
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {list?.skills.length === 0 ? <p className="muted" role="status">
      {list.skipped > 0
        ? `표시할 수 있는 스킬이 없어요. 이름·상태를 읽지 못한 항목 ${list.skipped}개는 건너뛰었어요.`
        : "서버가 반환한 스킬이 없어요."}</p> : null}
    {list && list.skills.length > 0 ? (() => {
      const nameCounts = new Map<string, number>();
      for (const skill of list.skills) nameCounts.set(skill.name, (nameCounts.get(skill.name) ?? 0) + 1);
      return <>
      <p className="muted" role="status">스킬 {list.skills.length}개 · 켜짐 {list.skills.filter((skill) => skill.enabled).length}개
        {list.skipped > 0 ? ` · 이름·상태를 읽지 못한 항목 ${list.skipped}개는 건너뛰었어요.` : ""}</p>
      <div className="profile-skills-list">
        {list.skills.map((skill) => {
          const rowKey = skillRowKey(skill);
          const duplicateName = (nameCounts.get(skill.name) ?? 0) > 1;
          const undeletableAmbiguous = duplicateName || skill.name.includes("/") || skill.name.includes("\\");
          const statusText = skill.revoked ? "철회됨" : skill.enabled ? "켜짐" : "꺼짐";
          const metaParts = [
            skill.category,
            skill.provenance ? PROVENANCE_LABELS[skill.provenance] ?? skill.provenance : undefined,
            duplicateName ? skill.path : undefined,
          ].filter(Boolean);
          return <div key={rowKey} className="profile-skill-row">
          <div className="profile-skill-head">
            <span>{skill.name} · {statusText}</span>
            <label className="toolset-toggle" >
              <input type="checkbox" checked={skill.enabled} disabled={disabled || Boolean(skill.revoked) || togglingKey !== undefined}
                aria-label={`${skill.name} 스킬 사용`}
                onChange={(event) => void toggle(skill, event.target.checked)} />
              {skill.revoked ? "철회됨" : togglingKey === rowKey ? "변경 중…" : skill.enabled ? "끄기" : "켜기"}
            </label>
          </div>
          {metaParts.length > 0 ? <p className="muted">{metaParts.join(" · ")}</p> : null}
          {skill.revoked ? <p className="error-banner" role="status">철회된 스킬이에요: {skill.revoked}</p> : null}
          <p>{skill.description || "설명이 없어요."}</p>
          <div className="button-row">
            <button className="quiet-button" type="button"
              disabled={viewing?.loading === true && viewing.key !== rowKey}
              onClick={() => void viewContent(skill)}>
              {viewing?.key === rowKey && viewing.loading
                ? "본문 불러오는 중…"
                : viewing?.key === rowKey && viewing.content ? "본문 닫기" : "본문 보기"}
            </button>
            <button className="quiet-button" type="button"
              disabled={disabled || (editing !== undefined && editing.key !== rowKey) || deletingKey !== undefined}
              onClick={() => void openEditor(skill)}>
              {editing?.key === rowKey ? (editing.loading ? "본문 불러오는 중…" : "편집 닫기") : "편집"}
            </button>
            {DELETABLE_PROVENANCE.has(skill.provenance ?? "") ? (undeletableAmbiguous ? <button className="quiet-button" type="button"
              disabled
              title="같은 이름의 스킬이 여러 폴더에 있어 여기서는 삭제할 수 없어요">
              삭제
            </button> : confirmingDelete === rowKey ? <>
              <button className="quiet-button danger" type="button" disabled={disabled || deletingKey !== undefined}
                onClick={() => void removeSkill(skill)}>
                {deletingKey === rowKey ? "삭제 중…" : "삭제 확인"}
              </button>
              <button className="quiet-button" type="button" disabled={deletingKey !== undefined}
                onClick={() => setConfirmingDelete(undefined)}>
                취소
              </button>
            </> : <button className="quiet-button" type="button"
              disabled={disabled || deletingKey !== undefined}
              onClick={() => void removeSkill(skill)}>
              {deletingKey === rowKey ? "삭제 중…" : "삭제"}
            </button>) : null}
          </div>
          {DELETABLE_PROVENANCE.has(skill.provenance ?? "") && undeletableAmbiguous ? <p className="muted" role="status">
            같은 이름의 스킬이 여러 폴더에 있어 아카이브 삭제를 지원하지 않아요.
          </p> : null}
          {confirmingDelete === rowKey ? <p className="muted" role="status">
            삭제하면 영구 삭제가 아니라 아카이브돼요. 복구는 서버의 restore 명령으로 가능해요. 다시 누르면 진행해요.
          </p> : null}
          {editing?.key === rowKey && !editing.loading ? <div className="skill-content" role="region"
            aria-label={`${skill.name} SKILL.md 편집`}>
            {editing.displayPath ? <p className="muted">서버 경로: {editing.displayPath}</p> : null}
            {skill.provenance && skill.provenance !== "agent" ? <p className="muted" role="status">
              {PROVENANCE_LABELS[skill.provenance] ?? skill.provenance} 스킬이에요. 덮어쓰기하면 Hub 업데이트나 서버 기본값과 어긋날 수 있어요.
            </p> : null}
            <textarea className="skill-editor" value={editing.draft} rows={14} disabled={editing.saving}
              aria-label={`${skill.name} SKILL.md 편집 본문`}
              onChange={(event) => setEditing({ ...editing, draft: event.target.value })} />
            <div className="button-row">
              <button className="quiet-button" type="button" disabled={disabled || editing.saving || !editing.draft.trim()}
                onClick={() => void saveEdit()}>
                {editing.saving ? "저장 중…" : "저장"}
              </button>
            </div>
          </div> : null}
          {viewing?.key === rowKey && viewing.content ? <div className="skill-content" role="region"
            aria-label={`${skill.name} SKILL.md 본문`}>
            {viewing.content.path ? <p className="muted">서버 경로: {viewing.content.path}</p> : null}
            <pre className="skill-content-body">{viewing.content.content}</pre>
            <p className="muted">읽기 전용 본문이에요. 표시만 하고 실행하지 않아요.</p>
          </div> : null}
        </div>;
        })}
      </div>
    </>;
    })() : null}
  </section>;
}
