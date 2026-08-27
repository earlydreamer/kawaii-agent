export interface SessionModelLock {
  sessionId: string;
  model: string;
  provider: string;
}

export function isLockableModelId(model: string): boolean {
  const id = model.trim();
  return Boolean(id) && id !== "hermes-agent";
}

export function resolveRunModel(input: {
  sessionId?: string;
  preferredRunModel?: string;
  sessionModelLock?: SessionModelLock;
}): string | undefined {
  if (
    input.sessionModelLock
    && input.sessionId
    && input.sessionModelLock.sessionId === input.sessionId
    && isLockableModelId(input.sessionModelLock.model)
  ) {
    return input.sessionModelLock.model;
  }
  const preferred = input.preferredRunModel?.trim();
  return preferred || undefined;
}

export function providerForModel(
  model: string,
  catalog?: { provider?: string; models: Array<{ id: string; provider: string }> },
  preferredProvider?: string,
): string | undefined {
  if (preferredProvider) {
    const exact = catalog?.models.find(
      (entry) => entry.id === model && entry.provider === preferredProvider,
    );
    if (exact) {
      return exact.provider;
    }
  }
  const match = catalog?.models.find((entry) => entry.id === model);
  return match?.provider ?? catalog?.provider ?? preferredProvider;
}
