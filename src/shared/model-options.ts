export interface HermesModelOption {
  id: string;
  provider: string;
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
        models.push({ id, provider: providerId });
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
