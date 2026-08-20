import { app, safeStorage } from "electron";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { normalizeApiKey } from "./api-key";

const CREDENTIAL_FILE = "hermes-api-key.bin";

export class CredentialStore {
  private readonly filePath: string;

  constructor() {
    this.filePath = join(app.getPath("userData"), CREDENTIAL_FILE);
  }

  async get(): Promise<string | undefined> {
    if (!safeStorage.isEncryptionAvailable()) {
      return undefined;
    }
    try {
      const encrypted = await readFile(this.filePath);
      const decrypted = safeStorage.decryptString(encrypted);
      const normalized = normalizeApiKey(decrypted);
      if (normalized && normalized !== decrypted.trim()) {
        await this.set(normalized);
      }
      return normalized;
    } catch {
      return undefined;
    }
  }

  async set(value: string | undefined): Promise<void> {
    const normalized = normalizeApiKey(value);
    if (!normalized) {
      await rm(this.filePath, { force: true });
      return;
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("운영체제 보안 저장소를 사용할 수 없어 API key를 저장하지 않았어.");
    }
    await mkdir(app.getPath("userData"), { recursive: true });
    await writeFile(this.filePath, safeStorage.encryptString(normalized));
  }
}
