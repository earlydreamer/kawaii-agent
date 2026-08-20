/**
 * Normalize keys coming from either a dotenv file or a password field.
 *
 * Hermes' dotenv loader accepts quoted values, while process environment
 * injection and clipboard pastes can preserve the quotes or a leading
 * `Bearer ` prefix. The client stores and sends only the token itself.
 */
export function normalizeApiKey(value: string | undefined): string | undefined {
  let normalized = value?.trim() ?? "";

  for (let pass = 0; pass < 4; pass += 1) {
    if (normalized.length >= 2) {
      const first = normalized[0];
      const last = normalized.at(-1);
      if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
        normalized = normalized.slice(1, -1).trim();
        continue;
      }
    }

    if (/^Bearer\s+/i.test(normalized)) {
      normalized = normalized.replace(/^Bearer\s+/i, "").trim();
      continue;
    }

    break;
  }

  return normalized || undefined;
}
