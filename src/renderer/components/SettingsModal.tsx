import { useEffect, useRef, useState } from "react";
import type { ConnectionDraft, ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";
import { getTheme, storeTheme, type Theme } from "../theme";
import {
  BUILTIN_CLASSIC_2D_AVATAR_PACK,
  BUILTIN_KESHIN_AVATAR_PACK,
  type AvatarPackInfo,
} from "../../shared/avatar-pack";
import { parseExtraPortsInput, type TailnetDiscoveryResult } from "../../shared/tailnet-discovery";

/** 아바타 팩 선택 — 선택 즉시 저장되며 목록은 `<userData>/avatars`를 열거한 결과다. */
function AvatarPackField({ selected }: { selected?: string }) {
  const [packs, setPacks] = useState<AvatarPackInfo[]>();
  const [directory, setDirectory] = useState<string>();
  const [error, setError] = useState<string>();
  const normalizeSelected = (raw?: string) => (raw === BUILTIN_KESHIN_AVATAR_PACK ? "" : (raw ?? ""));
  const [value, setValue] = useState(() => normalizeSelected(selected));
  const selectRequestRef = useRef(0);
  useEffect(() => { setValue(normalizeSelected(selected)); }, [selected]);
  useEffect(() => {
    let mounted = true;
    void Promise.resolve().then(() => window.agentClient.listAvatarPacks())
      .then((result) => {
        if (!mounted) return;
        setPacks(result.packs);
        setDirectory(result.directory);
      })
      .catch((reason) => { if (mounted) setError(toErrorMessage(reason)); });
    return () => { mounted = false; };
  }, []);
  const selectedMissing = packs !== undefined && selected !== undefined
    && selected !== BUILTIN_CLASSIC_2D_AVATAR_PACK
    && selected !== BUILTIN_KESHIN_AVATAR_PACK
    && !packs.some((pack) => pack.name === selected && pack.valid);
  return (
    <>
      <label>
        캐릭터 팩
        <select
          value={value}
          onChange={(event) => {
            const name = event.target.value || undefined;
            const requestId = ++selectRequestRef.current;
            setValue(event.target.value);
            void window.agentClient.selectAvatarPack(name).catch((reason) => {
              if (requestId !== selectRequestRef.current) return;
              setValue(normalizeSelected(selected));
              setError(toErrorMessage(reason));
            });
          }}
        >
          <option value="">기본 캐릭터 (Keshin2D)</option>
          <option value={BUILTIN_CLASSIC_2D_AVATAR_PACK}>기존 2D 아바타 (폴백)</option>
          {packs?.map((pack) => {
            const kindLabel = pack.kind === "keshin2d"
              ? (pack.dialect === "upstream" ? " (Keshin2D · 본가 호환)" : " (Keshin2D)")
              : "";
            return (
              <option key={pack.name} value={pack.name} disabled={!pack.valid}>
                {pack.displayName}{pack.valid ? kindLabel : " (오류)"}
              </option>
            );
          })}
          {selectedMissing ? <option value={selected}>{selected} (없어짐)</option> : null}
        </select>
      </label>
      <p className="muted">
        기본으로 내장 Keshin2D 치비 샬럿을 사용하며, 문제가 생기면 기존 2D 아바타로 자동 폴백돼요. 사용 권리가 있는 자산만 <code>{directory}</code> 아래 폴더에 avatar.json(레이어 팩) 또는 model.json(Keshin2D / Keshin2D Unlimited)과 PNG 자산으로 두면 목록에 나타나요.
      </p>
      {error ? <p className="error-banner" role="alert">아바타 팩을 불러오지 못했어요. {error}</p> : null}
    </>
  );
}

export function SettingsModal({
  settings,
  connection,
  busy = false,
  onClose,
  onSaved,
}: {
  settings: StoredSettings;
  connection?: ConnectionSummary;
  busy?: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [theme, setTheme] = useState<Theme>(() => getTheme());
  const [mode, setMode] = useState<ConnectionDraft["mode"]>(settings.connection.mode);
  const [closeBehavior, setCloseBehavior] = useState(settings.closeBehavior);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const unconfirmedRemote = settings.connection.mode === "remote" && settings.connection.transport !== "gateway";
  const [baseUrl, setBaseUrl] = useState(unconfirmedRemote ? "" : settings.connection.baseUrl);
  const [routing, setRouting] = useState(settings.connection.routing);
  const [profileId, setProfileId] = useState(settings.connection.profileId ?? "");
  const [extraPortsInput, setExtraPortsInput] = useState("");
  const [tailnetScanning, setTailnetScanning] = useState(false);
  const [tailnetResult, setTailnetResult] = useState<TailnetDiscoveryResult | null>(null);
  const [tailnetError, setTailnetError] = useState<string | null>(null);
  const tailnetRequestRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      tailnetRequestRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (mode === "local-attach") {
      tailnetRequestRef.current += 1;
      setTailnetScanning(false);
    }
  }, [mode]);

  async function scanTailnet() {
    const parsed = parseExtraPortsInput(extraPortsInput);
    if (!parsed.ok) {
      setTailnetError(parsed.message);
      setTailnetResult(null);
      return;
    }
    const discover = window.agentClient?.discoverTailnetServers;
    if (!discover) {
      setTailnetError("Tailnet 자동 감지를 사용할 수 없어요. 주소를 직접 입력해주세요.");
      setTailnetResult(null);
      return;
    }
    const requestId = ++tailnetRequestRef.current;
    setTailnetScanning(true);
    setTailnetError(null);
    try {
      const result = await discover({ extraPorts: parsed.ports });
      if (!mountedRef.current || tailnetRequestRef.current !== requestId) return;
      setTailnetResult(result);
    } catch (reason) {
      if (!mountedRef.current || tailnetRequestRef.current !== requestId) return;
      setTailnetError(toErrorMessage(reason));
      setTailnetResult(null);
    } finally {
      if (mountedRef.current && tailnetRequestRef.current === requestId) {
        setTailnetScanning(false);
      }
    }
  }

  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");

  useEffect(() => {
    const opener = document.activeElement;
    formRef.current?.querySelector<HTMLInputElement>('input[name="baseUrl"]')?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      const form = formRef.current;
      if (event.key !== "Tab" || !form) return;
      const controls = form.querySelectorAll<HTMLElement>(
        "input:not(:disabled), select:not(:disabled), button:not(:disabled)",
      );
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || !last) return;
      const boundary = event.shiftKey ? first : last;
      if (document.activeElement === boundary || !form.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) return;
    setIsSaving(true);
    setSaveError(null);
    const form = new FormData(event.currentTarget);
    try {
      const connection: ConnectionDraft = {
        baseUrl: String(form.get("baseUrl") ?? ""),
        mode,
        routing: String(form.get("routing") ?? "follow-active") as "follow-active" | "pinned",
        profileId: String(form.get("profileId") ?? "").trim() || undefined,
        closeBehavior,
      };
      await window.agentClient.saveConnection(
        connection,
        undefined,
      );
    } catch (reason) {
      setSaveError(toErrorMessage(reason));
      setIsSaving(false);
      return;
    }

    try {
      await onSaved();
    } catch (reason) {
      console.error(toErrorMessage(reason));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="settings-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <form
        ref={formRef}
        className="settings-card"
        onSubmit={save}
        role="dialog"
        aria-modal="true"
        aria-label="연결 설정"
      >
        <header className="settings-head">
          <h2>연결 설정</h2>
          <p>Hermes 연결 대상과 방식을 설정해요.</p>
        </header>
        <label data-inactive={mode === "local-attach" ? "true" : undefined}>
          Hermes 주소
          <input name="baseUrl" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required={mode === "remote"} spellCheck={false} />
        </label>
        {unconfirmedRemote ? <p className="muted" role="status">
          이전 원격 주소: {settings.connection.baseUrl}. Gateway 주소를 확인해서 입력해주세요. 기존 API key는 사용하지 않고 연결할 때 서버 로그인으로 인증해요.
        </p> : null}
        <label>
          연결 모드
          <select
            name="mode"
            value={mode}
            onChange={(event) => setMode(event.target.value as ConnectionDraft["mode"])}
          >
            <option value="local-attach">로컬 Hermes 프로필</option>
            <option value="remote">Remote</option>
          </select>
        </label>
        {mode === "remote" ? (
          <section className="tailnet-discovery" aria-label="Tailnet 서버 자동 감지">
            <div className="tailnet-discovery-head">
              <strong>Tailnet 서버 찾기</strong>
              <button
                className="quiet-button"
                type="button"
                disabled={tailnetScanning}
                onClick={() => void scanTailnet()}
              >
                {tailnetScanning ? "찾는 중…" : "Tailnet에서 찾기"}
              </button>
            </div>
            <label>
              추가 포트 (선택)
              <input
                type="text"
                value={extraPortsInput}
                onChange={(event) => {
                  setExtraPortsInput(event.target.value);
                  setTailnetError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void scanTailnet();
                  }
                }}
                placeholder="예: 9443, 18443"
                spellCheck={false}
                disabled={tailnetScanning}
              />
            </label>
            <p className="muted">
              Tailnet HTTPS(443·8443·10000)를 우선 확인하고, 9120·9119와 추가 포트도 함께 살펴봐요.
            </p>
            {tailnetError !== null ? (
              <p className="error-banner" role="alert">
                {tailnetError}
              </p>
            ) : null}
            {tailnetResult?.status === "not-installed" ? (
              <p className="muted" role="status">
                Tailscale이 설치되어 있지 않거나 실행 파일을 찾지 못했어요. 주소를 직접 입력할 수 있어요.
              </p>
            ) : tailnetResult?.status === "not-running" ? (
              <p className="muted" role="status">
                Tailscale에 연결되어 있지 않아요{tailnetResult.backendState ? ` (${tailnetResult.backendState})` : ""}. Tailscale을 켠 뒤 다시 찾아보세요.
              </p>
            ) : tailnetResult?.status === "error" ? (
              <p className="muted" role="status">
                Tailnet 서버를 확인하지 못했어요.{tailnetResult.message ? ` ${tailnetResult.message}` : ""}
              </p>
            ) : tailnetResult?.status === "ok" && tailnetResult.servers.length === 0 ? (
              <p className="muted" role="status">
                온라인 Tailnet 기기 {tailnetResult.scannedPeers}대를 확인했지만 Hermes 서버를 찾지 못했어요. 다른 포트를 쓰고 있다면 추가 포트에 입력해보세요.
              </p>
            ) : tailnetResult?.status === "ok" ? (
              <>
                <p className="muted" role="status">
                  Tailnet 기기 {tailnetResult.scannedPeers}대에서 Hermes 서버 {tailnetResult.servers.length}개를 찾았어요. 선택하면 주소 입력란에 채워져요.
                </p>
                <div className="tailnet-server-list" role="list">
                  {tailnetResult.servers.map((server) => (
                    <div key={server.baseUrl} role="listitem">
                      <button
                        type="button"
                        className="tailnet-server-item"
                        aria-pressed={normalizedBaseUrl === server.baseUrl}
                        onClick={() => setBaseUrl(server.baseUrl)}
                      >
                        <span className="tailnet-server-row">
                          <strong>{server.hostName}</strong>
                          <span className="tailnet-server-badge">{server.scheme.toUpperCase()}</span>
                          {server.version ? (
                            <span className="tailnet-server-badge">v{server.version}</span>
                          ) : null}
                          <span className="tailnet-server-badge">
                            {server.authRequired ? "로그인 필요" : "토큰"}
                          </span>
                          {server.gatewayRunning === false ? (
                            <span className="tailnet-server-badge">게이트웨이 중지</span>
                          ) : null}
                        </span>
                        <span className="tailnet-server-url">{server.baseUrl}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </>
            ) : null}
          </section>
        ) : null}
        <label>
          프로필 연결 방식
          <select name="routing" value={routing} onChange={(event) => setRouting(event.target.value as "follow-active" | "pinned")}>
            <option value="follow-active">활성 프로필 따라가기</option>
            <option value="pinned">프로필 고정</option>
          </select>
        </label>
        <label data-inactive={routing !== "pinned" ? "true" : undefined}>
          고정 profile ID <span className="muted">(고정 모드에서만 사용)</span>
          <input
            name="profileId"
            value={profileId}
            onChange={(event) => setProfileId(event.target.value)}
            placeholder="charlotte"
            spellCheck={false}
          />
        </label>
        <div className="button-row settings-manage">
          <button
            className="quiet-button"
            type="button"
            onClick={() => void window.agentClient.showManagementWindow()}
          >
            관리 창 열기
          </button>
          <p className="muted">프로필·도구·스킬·MCP는 별도 관리 창에서 다뤄요.</p>
        </div>
        {mode === "local-attach" ? (
          <p className="muted" role="status">
            선택된 Hermes profile로 앱 전용 서버를 자동 시작해요.
            로컬 연결에는 위 주소와 기존 API key를 사용하지 않아요.
          </p>
        ) : (
          <p className="muted" role="status">
            실행 중인 Hermes 서버 주소를 입력해주세요. 인증이 필요하면 연결할 때 서버 로그인 창이 열려요.
            기존 API 서버 주소와 API key는 Gateway 로그인에 사용할 수 없어요.
          </p>
        )}
        <label>
          화면 모드
          <select
            value={theme}
            onChange={(event) => {
              const next = event.target.value as Theme;
              setTheme(next);
              storeTheme(next);
            }}
          >
            <option value="light">라이트</option>
            <option value="dark">다크</option>
          </select>
        </label>
        <AvatarPackField selected={settings.avatarPack} />
        <label>
          창 닫기
          <select
            name="closeBehavior"
            value={closeBehavior}
            onChange={(event) => setCloseBehavior(event.target.value === "quit" ? "quit" : "tray")}
          >
            <option value="tray">트레이에서 계속 실행</option>
            <option value="quit">앱 완전 종료</option>
          </select>
        </label>
        <p className="muted">
          {closeBehavior === "tray"
            ? "확인 없이 창만 숨겨요. 실행 중인 작업은 트레이에서 계속 확인할 수 있어요."
            : "앱과 모든 창을 완전히 종료해요. 실행 중인 작업이 있으면 종료 전에 확인해요."}
        </p>
        {saveError !== null ? (
          <p className="error-banner" role="alert">
            설정 저장을 완료하지 못했어요. {saveError}
          </p>
        ) : null}
        <div className="button-row settings-foot">
          <button className="primary-button" type="submit" disabled={isSaving}>
            {isSaving ? "처리 중…" : "저장하고 연결"}
          </button>
          <button className="quiet-button" type="button" onClick={onClose}>
            닫기
          </button>
        </div>
      </form>
    </div>
  );
}
