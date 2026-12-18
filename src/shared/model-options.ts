export interface HermesModelOption {
  id: string;
  provider: string;
  aliases?: string[];
  capabilities?: {
    reasoning?: boolean;
    fast?: boolean;
    ultrafast?: boolean;
    can_disable_reasoning?: boolean;
    persistent_reasoning?: boolean;
    reasoning_efforts?: ReasoningEffort[];
    context_window?: number;
  };
}

export interface HermesModelCatalog {
  model?: string;
  provider?: string;
  models: HermesModelOption[];
}

export function parseHermesModelOptions(payload: unknown): HermesModelCatalog {
  if (typeof payload !== "object" || payload === null) {
    return { models: [] };
  }

  const record = payload as Record<string, unknown>;
  const models: HermesModelOption[] = [];
  const seen = new Set<string>();

  if (Array.isArray(record.providers)) {
    for (const provider of record.providers) {
      if (typeof provider !== "object" || provider === null) {
        continue;
      }
      const row = provider as Record<string, unknown>;
      const providerId = firstNonEmptyString(row.slug, row.id, row.name, row.provider);
      if (!providerId || !Array.isArray(row.models)) {
        continue;
      }
      for (const entry of row.models) {
        const id = typeof entry === "string"
          ? entry.trim()
          : typeof entry === "object" && entry !== null
            ? firstNonEmptyString(
              (entry as Record<string, unknown>).id,
              (entry as Record<string, unknown>).model,
            )
            : "";
        if (!id) {
          continue;
        }
        const key = `${providerId}\0${id}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        const aliases = [row.name, ...(Array.isArray(row.aliases) ? row.aliases : [])]
          .filter((value): value is string => typeof value === "string" && Boolean(value.trim()) && value.trim() !== providerId)
          .map(value => value.trim());
        const raw = row.capabilities && typeof row.capabilities === "object"
          ? (row.capabilities as Record<string, unknown>)[id] : undefined;
        const capabilities: NonNullable<HermesModelOption["capabilities"]> = {};
        if (raw && typeof raw === "object") {
          const capsRecord = raw as Record<string, unknown>;
          for (const key of ["reasoning", "fast", "ultrafast", "can_disable_reasoning", "persistent_reasoning"] as const) {
            const value = capsRecord[key];
            if (typeof value === "boolean") capabilities[key] = value;
          }
          if (typeof capsRecord.context_window === "number" && Number.isSafeInteger(capsRecord.context_window) && capsRecord.context_window > 0) {
            capabilities.context_window = capsRecord.context_window;
          }
          if (Array.isArray(capsRecord.reasoning_efforts)) {
            const allowed = new Set(
              capsRecord.reasoning_efforts
                .filter((item): item is string => typeof item === "string")
                .map(item => item.trim().toLowerCase()),
            );
            const normalized = REASONING_EFFORTS.filter(level => level !== "none" && allowed.has(level));
            if (normalized.length > 0) capabilities.reasoning_efforts = normalized;
          }
        }
        models.push({ id, provider: providerId, ...(aliases.length ? { aliases: [...new Set(aliases)] } : {}),
          ...(Object.keys(capabilities).length ? { capabilities } : {}) });
      }
    }
  }

  const catalog: HermesModelCatalog = { models };
  const model = firstNonEmptyString(record.model);
  const provider = firstNonEmptyString(record.provider);
  if (model) {
    catalog.model = model;
  }
  if (provider) {
    catalog.provider = provider;
  }
  return catalog;
}

/** 카탈로그 alias는 지원 정보 조회에만 쓴다. 현재 provider를 임의로 바꾸지 않는다. */
export function currentModelOption(catalog: HermesModelCatalog | undefined, model?: string, provider?: string): HermesModelOption | undefined {
  const rows = catalog?.models.filter(row => row.id === model) ?? [];
  const value = provider?.trim().toLowerCase();
  return rows.find(row => row.provider.toLowerCase() === value)
    ?? rows.find(row => row.aliases?.some(alias => alias.toLowerCase() === value));
}

export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;
export const FAST_MODES = ["normal", "fast", "ultrafast", "auto", "cold"] as const;
export type ReasoningEffort = typeof REASONING_EFFORTS[number];
export type FastMode = typeof FAST_MODES[number];
/** Official Desktop declaredEffortChoices + canDisableReasoning rules for session reasoning options. */
export function offeredReasoningEfforts(caps?: HermesModelOption["capabilities"]): ReasoningEffort[] {
  if (caps?.reasoning !== true) return [];
  const levels = (caps.reasoning_efforts?.length
    ? REASONING_EFFORTS.filter(value => value !== "none" && caps.reasoning_efforts!.includes(value))
    : REASONING_EFFORTS.filter(value => value !== "none"))
    .filter(value => value !== "persistent" || caps.persistent_reasoning === true);
  return caps.can_disable_reasoning !== false ? ["none", ...levels] : levels;
}
/** server.py session.info: fast는 정적 tier의 실제 적용 보고이며 auto/cold의 전송 속도를 뜻하지 않는다. */
export function fastReportMatches(mode: FastMode, report?: { tier: string; fast: boolean }): boolean {
  return Boolean(report && report.tier === (mode === "normal" ? "" : mode === "fast" ? "priority" : mode)
    && report.fast === (mode === "fast" || mode === "ultrafast"));
}
export type SessionOptionKey = "reasoning" | "fast";
export interface HermesSessionModelSettings {
  configuredReasoning?: ReasoningEffort;
  configuredFast?: FastMode;
  reasoningEffort?: string;
  reasoningWire?: string;
  serviceTier?: string;
  fast?: boolean;
  reasoningPending?: boolean;
  speedPending?: boolean;
  modelPending?: { id: string; provider: string };
  error?: string;
}

/** 공식 Desktop resolveFastControl: parameter 우선, 없으면 카탈로그의 실제 sibling만 선택한다. */
export function fastVariant(catalog: HermesModelCatalog | undefined, row: HermesModelOption | undefined): { id: string; enabled: boolean } | undefined {
  if (!row || row.capabilities?.fast) return;
  const enabled = /-fast$/i.test(row.id);
  const id = enabled ? row.id.replace(/-fast$/i, "") : `${row.id}-fast`;
  return catalog?.models.some(other => other.provider === row.provider && other.id === id) ? { id, enabled } : undefined;
}

export function encodeModelChoice(model: { id: string; provider: string }): string {
  return `${model.provider}::${model.id}`;
}

export function parseModelChoice(value: string | undefined): { id: string; provider?: string } | undefined {
  const raw = value?.trim();
  if (!raw) {
    return undefined;
  }
  const separator = raw.indexOf("::");
  if (separator <= 0) {
    return { id: raw };
  }
  const provider = raw.slice(0, separator);
  const id = raw.slice(separator + 2).trim();
  if (!id) {
    return { id: raw };
  }
  return { provider, id };
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}
