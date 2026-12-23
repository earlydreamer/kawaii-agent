import type { ConnectionSummary } from "../../shared/protocol";
import { currentModelOption, encodeModelChoice, fastVariant, offeredReasoningEfforts, type SessionOptionKey } from "../../shared/model-options";

/** 공식 지원 정보와 마지막 실행 보고, config.get 설정값을 분리해서 표시한다. */
export function SessionModelOptions({ connection, disabled, onRefresh, onSet, onSelect }: {
  connection: ConnectionSummary;
  disabled: boolean;
  onRefresh: () => void;
  onSet: (key: SessionOptionKey, value: string) => void;
  onSelect: (value: string) => void;
}) {
  const row = currentModelOption(connection.modelOptions, connection.model, connection.modelOptions?.provider);
  const caps = row?.capabilities, settings = connection.modelSettings;
  const efforts = offeredReasoningEfforts(caps);
  const variant = fastVariant(connection.modelOptions, row);
  const pending = settings?.reasoningPending || Boolean(settings?.modelPending);
  const speedPending = settings?.speedPending || Boolean(settings?.modelPending);
  const blocked = disabled || Boolean(settings?.modelPending);
  const canResetSpeed = settings?.fast === true || (settings?.configuredFast !== undefined && settings.configuredFast !== "normal");
  return <section aria-label="세션 모델 옵션" className="session-model-options">
    <p className="popover-sec">세션 옵션</p>
    {settings?.modelPending ? <p className="popover-note" role="status">{settings.modelPending.id} · 다음 턴 적용 예약</p> : null}
    <p className="popover-note">실행 보고: 추론 {pending ? "적용 확인 대기" : settings?.reasoningEffort ?? "아직 보고 없음"}
      {settings?.reasoningWire && !pending ? ` · 전달 ${settings.reasoningWire}` : ""}
      {` · 속도 ${speedPending ? "적용 확인 대기" : settings?.serviceTier !== undefined
        ? `${settings.serviceTier || "normal"}${settings.fast === false && ["priority", "ultrafast"].includes(settings.serviceTier) ? " (이 경로에서 비활성)" : ""}` : "아직 보고 없음"}`}</p>
    <p className="popover-note">설정 조회: 추론 {settings?.configuredReasoning ?? "아직 조회 안 함"} · 속도 {settings?.configuredFast ?? "아직 조회 안 함"}</p>
    {caps?.reasoning === true ? <label className="popover-select-row"><span>추론 강도</span>
      <select aria-label="추론 강도" disabled={blocked} value={settings?.configuredReasoning ?? ""}
        onChange={event => onSet("reasoning", event.currentTarget.value)}>
        <option value="" disabled>선택</option>
        {settings?.configuredReasoning && !efforts.includes(settings.configuredReasoning)
          ? <option value={settings.configuredReasoning} disabled>현재 설정: {settings.configuredReasoning}</option> : null}
        {efforts.map(level => <option key={level} value={level}>{level === "none" ? "끔 (none)" : level}</option>)}
      </select>
    </label> : <p className="popover-note">{caps?.reasoning === false ? "이 모델은 추론 옵션을 제공하지 않아요." : "추론 지원 정보를 받지 못했어요."}</p>}
    {caps?.fast === true || caps?.ultrafast === true || canResetSpeed ? <label className="popover-select-row"><span>속도</span>
      <select aria-label="세션 속도" disabled={blocked} value={settings?.configuredFast ?? ""}
        onChange={event => onSet("fast", event.currentTarget.value)}>
        <option value="" disabled>선택</option><option value="normal">normal</option>
        {settings?.configuredFast === "auto" || settings?.configuredFast === "cold"
          ? <option value={settings.configuredFast} disabled>현재 설정: {settings.configuredFast}</option> : null}
        {settings?.configuredFast === "fast" && caps?.fast !== true ? <option value="fast" disabled>현재 설정: fast</option> : null}
        {settings?.configuredFast === "ultrafast" && caps?.ultrafast !== true ? <option value="ultrafast" disabled>현재 설정: ultrafast</option> : null}
        {caps?.fast ? <option value="fast">fast</option> : null}
        {caps?.ultrafast ? <option value="ultrafast">ultrafast</option> : null}
      </select>
    </label> : null}
    {variant && row ? <button type="button" className="menu-item" disabled={blocked}
      onClick={() => onSelect(encodeModelChoice({ id: variant.id, provider: row.provider }))}>
      {variant.enabled ? "기본 모델로 전환" : "빠른 모델로 전환"} ({variant.id})
    </button> : null}
    <button type="button" className="menu-item" disabled={disabled} onClick={onRefresh}>세션 설정 새로고침</button>
    {settings?.error ? <p className="popover-note error-text" role="alert">{settings.error}</p> : null}
  </section>;
}
