import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { getHermesFeatureSupport, UNKNOWN_HERMES_FEATURE_HINT, UNSUPPORTED_HERMES_FEATURE_HINT } from "../../shared/protocol";
import { encodeModelChoice, currentModelOption, type SessionOptionKey } from "../../shared/model-options";
import { toErrorMessage } from "../lib/format";
import { SessionModelOptions } from "./SessionModelOptions";
import { usePopoverDismiss } from "../lib/usePopoverDismiss";

export function ModelChip({ connection, busy = false }: { connection: ConnectionSummary; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef(false);
  const epoch = useRef(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  usePopoverDismiss({
    open,
    onClose: () => setOpen(false),
    containerRef,
    popoverRef,
    id: "model-chip",
  });

  useEffect(() => { ++epoch.current; pending.current = false; setSaving(false); setError(undefined); setRefreshing(false); setOpen(false); },
    [connection.baseUrl, connection.profileId, connection.sessionId, connection.generation]);

  const catalog = connection.modelOptions;
  const model = connection.model ?? catalog?.model;
  const activeRow = currentModelOption(catalog, model, catalog?.provider);
  const current = activeRow ? encodeModelChoice(activeRow) : model && catalog?.provider ? encodeModelChoice({ id: model, provider: catalog.provider }) : model ?? "";
  const rows = catalog?.models ?? [];
  const available = connection.state === "connected" && connection.capabilities?.features?.model_options === true;
  const support = getHermesFeatureSupport(connection.capabilities, "model_options");
  const listed = rows.some((row) => encodeModelChoice(row) === current);
  // 카탈로그에 없는 현재 모델은 선택하면 서버가 거절하므로 표시 전용 행으로 둔다.
  const fallback = listed || !current ? undefined : { id: model ?? "", provider: catalog?.provider ?? "" };
  const items = fallback ? [fallback, ...rows] : rows;

  // 열림 전이 때만 현재 항목으로 포커스한다. items는 렌더 파생 배열이라 deps에 넣지 않는다.
  useEffect(() => {
    if (!open) return;
    const selected = Math.max(0, items.findIndex((row) => encodeModelChoice(row) === current));
    optionRefs.current[selected]?.focus();
  }, [open]);

  if (connection.state !== "connected") return null;

  async function select(value: string) {
    if (pending.current || !available) return;
    pending.current = true;
    const requestEpoch = epoch.current;
    setSaving(true); setError(undefined);
    try {
      await window.agentClient.selectModel(value, {
        sessionId: connection.sessionId, baseUrl: connection.baseUrl, profileId: connection.profileId,
        ...(connection.generation !== undefined ? { generation: connection.generation } : {}),
      });
      if (requestEpoch === epoch.current) setOpen(false);
    } catch (reason) {
      if (requestEpoch === epoch.current) setError(toErrorMessage(reason));
    } finally { if (requestEpoch === epoch.current) { pending.current = false; setSaving(false); } }
  }

  async function refresh() {
    const requestEpoch = epoch.current;
    setRefreshing(true); setError(undefined);
    try { await window.agentClient.refreshModels(connection); }
    catch (reason) { if (requestEpoch === epoch.current) setError(toErrorMessage(reason)); }
    finally { if (requestEpoch === epoch.current) setRefreshing(false); }
  }

  async function changeOption(key?: SessionOptionKey, value?: string) {
    if (pending.current) return;
    pending.current = true;
    const requestEpoch = epoch.current;
    setSaving(true); setError(undefined);
    try {
      if (key) await window.agentClient.setSessionModelOption(key, value!, connection);
      else await window.agentClient.refreshSessionModelSettings(connection);
    } catch (reason) { if (requestEpoch === epoch.current) setError(toErrorMessage(reason)); }
    finally { if (requestEpoch === epoch.current) { pending.current = false; setSaving(false); } }
  }

  function onPopoverKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const options = optionRefs.current.filter((item): item is HTMLButtonElement => Boolean(item));
    const index = options.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1) % options.length;
    else if (event.key === "ArrowUp") next = (index - 1 + options.length) % options.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else return;
    event.preventDefault();
    options[next]?.focus();
  }

  return (
    <div ref={containerRef} className="menu-wrap model-chip-wrap" onKeyDown={onPopoverKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="model-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`실행 모델${model ? ` ${model}` : ""}`}
        title={busy ? "실행이 끝난 뒤 모델을 바꿀 수 있어요." : "이 세션의 모델"}
        disabled={busy || saving}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="model-chip-label">{model ?? "모델 선택"}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <div ref={popoverRef} className="popover model-popover">
          <p className="popover-sec">이 세션의 모델과 옵션이에요.</p>
          {items.length === 0 ? (
            <p className="popover-note">{available ? "표시할 모델 후보가 없어요." : "모델 목록을 쓸 수 없어요."}</p>
          ) : null}
          <div role="listbox" aria-label="실행 모델">
            {items.map((row, index) => {
              const value = encodeModelChoice(row);
              const selected = value === current;
              const isFallback = row === fallback;
              return (
                <button
                  key={value}
                  ref={(node) => { optionRefs.current[index] = node; }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-current={selected ? "true" : undefined}
                  aria-disabled={isFallback ? "true" : undefined}
                  className="menu-item"
                  disabled={!available || saving}
                  onClick={() => { if (!isFallback) void select(value); }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="menu-check">
                    {selected ? <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /> : null}
                  </svg>
                  <span className="menu-item-label"><span>{row.id}</span>{isFallback ? <small>목록에 없는 현재 모델</small> : null}</span>
                </button>
              );
            })}
          </div>
          <SessionModelOptions connection={connection} disabled={busy || saving || refreshing}
            onRefresh={() => void changeOption()} onSet={(key, value) => void changeOption(key, value)} onSelect={value => void select(value)} />
          {connection.state === "connected" && support !== "unsupported" ? (
            <button type="button" className="menu-item" disabled={refreshing || saving} onClick={() => void refresh()}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.6v2.8h-2.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="menu-item-label"><span>{refreshing ? "모델 목록 불러오는 중…" : "모델 목록 새로고침"}</span></span>
            </button>
          ) : null}
          {support !== "supported" ? (
            <p className="popover-note" role="status">{support === "unsupported" ? UNSUPPORTED_HERMES_FEATURE_HINT : UNKNOWN_HERMES_FEATURE_HINT}</p>
          ) : null}
          {saving ? <p className="popover-note" role="status">모델 변경 중…</p> : null}
          {connection.modelOptionsError ? <p className="popover-note error-text" role="alert">{connection.modelOptionsError}</p> : null}
          {error ? <p className="popover-note error-text" role="alert">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
