import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  migrateModelSettings,
  SafetyPreferencesSchema,
  type ModelSettings,
  type SafetyPreferences,
} from '@takepill/shared';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

async function atomicWriteFile(filePath: string, data: Uint8Array | string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tempPath, data);
    await rm(filePath, { force: true });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

export class DesktopSecretSettingsStore {
  private readonly filePath: string;

  public constructor(
    userDataDir: string,
    private readonly safeStorage: SafeStorageLike,
  ) {
    this.filePath = resolve(userDataDir, 'takepill-model-settings.enc.bin');
  }

  public async read(): Promise<unknown> {
    let encrypted: Buffer;
    try {
      encrypted = await readFile(this.filePath);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error('当前系统安全存储（safeStorage）不可用，无法解密已保存的模型设置。');
    }
    const plainText = this.safeStorage.decryptString(encrypted);
    return migrateModelSettings(JSON.parse(plainText));
  }

  public async write(rawSettings: unknown): Promise<ModelSettings> {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error('当前系统安全存储（safeStorage）不可用，出于安全原因拒绝以明文保存 API Key。');
    }
    const validated = migrateModelSettings(rawSettings);
    const encrypted = this.safeStorage.encryptString(JSON.stringify(validated));
    await atomicWriteFile(this.filePath, encrypted);
    return validated;
  }
}

export class DesktopSafetyPrefsStore {
  private readonly filePath: string;

  public constructor(userDataDir: string) {
    this.filePath = resolve(userDataDir, 'takepill-safety-prefs.json');
  }

  public async read(): Promise<unknown> {
    try {
      return JSON.parse(await readFile(this.filePath, 'utf8')) as unknown;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
  }

  public async write(rawPrefs: unknown): Promise<SafetyPreferences> {
    const validated = SafetyPreferencesSchema.parse(rawPrefs);
    await atomicWriteFile(this.filePath, `${JSON.stringify(validated, null, 2)}\n`);
    return validated;
  }
}
