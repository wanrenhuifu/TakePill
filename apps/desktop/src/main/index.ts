import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  safeStorage,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  CopyTextIpcSchema,
  IPC_CHANNELS,
  OpenDialerIpcSchema,
  type DesktopAppInfo,
} from '../shared/ipc';
import { loadDesktopSqlWasm, loadVerifiedDesktopDrugDatabase } from './drug-db';
import { printHandoffDocument, validateDialerNumber } from './print-and-emergency';
import { executeApprovedPublicHttp } from './public-http';
import { DesktopSafetyPrefsStore, DesktopSecretSettingsStore } from './secure-store';
import { executeEncryptedWebDavRequest } from './webdav-sync';

const currentDir = dirname(fileURLToPath(import.meta.url));
const isSmokeTest = process.env.TAKEPILL_SMOKE_TEST === '1';

let smokeUserDataDir: string | null = null;
if (isSmokeTest) {
  smokeUserDataDir = mkdtempSync(resolve(tmpdir(), 'takepill-desktop-smoke-'));
  app.setPath('userData', smokeUserDataDir);
}

function resolveAssetDir(): string {
  return app.isPackaged
    ? resolve(process.resourcesPath, 'takepill-assets')
    : resolve(app.getAppPath(), 'resources');
}

function resolveRendererUrl(): string | undefined {
  const raw = process.env.ELECTRON_RENDERER_URL?.trim();
  return raw ? raw : undefined;
}

function isAuthorizedFrameUrl(frameUrl: string): boolean {
  const devUrl = resolveRendererUrl();
  if (devUrl) {
    try {
      return new URL(frameUrl).origin === new URL(devUrl).origin;
    } catch {
      return false;
    }
  }
  return frameUrl.startsWith('file://');
}

function assertAuthorizedSender(event: IpcMainInvokeEvent, mainWindow: BrowserWindow | null): void {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new Error('拒绝来自未授权窗口的 IPC 调用。');
  }
  const senderFrameUrl = event.senderFrame?.url ?? event.sender.getURL();
  if (!isAuthorizedFrameUrl(senderFrameUrl)) {
    throw new Error('拒绝来自未授权来源的 IPC 调用。');
  }
}

let mainWindow: BrowserWindow | null = null;
let ipcRegistered = false;

function cleanupSmokeDir(): void {
  if (!smokeUserDataDir) return;
  try {
    rmSync(smokeUserDataDir, { recursive: true, force: true });
  } catch {
    // Ignore transient Windows file lock during shutdown.
  }
  smokeUserDataDir = null;
}

function registerIpcHandlers(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;

  const assetDir = resolveAssetDir();
  const userDataDir = app.getPath('userData');
  const settingsStore = new DesktopSecretSettingsStore(userDataDir, safeStorage);
  const safetyPrefsStore = new DesktopSafetyPrefsStore(userDataDir);

  ipcMain.handle(IPC_CHANNELS.LOAD_DRUG_DB, async (event) => {
    assertAuthorizedSender(event, mainWindow);
    return loadVerifiedDesktopDrugDatabase(assetDir);
  });

  ipcMain.handle(IPC_CHANNELS.LOAD_SQL_WASM, async (event) => {
    assertAuthorizedSender(event, mainWindow);
    return loadDesktopSqlWasm(assetDir);
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS_READ, async (event) => {
    assertAuthorizedSender(event, mainWindow);
    return settingsStore.read();
  });

  ipcMain.handle(IPC_CHANNELS.SETTINGS_WRITE, async (event, rawSettings: unknown) => {
    assertAuthorizedSender(event, mainWindow);
    await settingsStore.write(rawSettings);
  });

  ipcMain.handle(IPC_CHANNELS.SAFETY_PREFS_READ, async (event) => {
    assertAuthorizedSender(event, mainWindow);
    return safetyPrefsStore.read();
  });

  ipcMain.handle(IPC_CHANNELS.SAFETY_PREFS_WRITE, async (event, rawPrefs: unknown) => {
    assertAuthorizedSender(event, mainWindow);
    await safetyPrefsStore.write(rawPrefs);
  });

  ipcMain.handle(IPC_CHANNELS.PUBLIC_HTTP, async (event, rawRequest: unknown) => {
    assertAuthorizedSender(event, mainWindow);
    return executeApprovedPublicHttp(rawRequest);
  });

  ipcMain.handle(IPC_CHANNELS.WEBDAV_REQUEST, async (event, rawRequest: unknown) => {
    assertAuthorizedSender(event, mainWindow);
    return executeEncryptedWebDavRequest(rawRequest);
  });

  ipcMain.handle(IPC_CHANNELS.PRINT_HANDOFF, async (event, rawDocument: unknown) => {
    assertAuthorizedSender(event, mainWindow);
    await printHandoffDocument(rawDocument, () => new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
        webSecurity: true,
      },
    }));
  });

  ipcMain.handle(IPC_CHANNELS.OPEN_DIALER, async (event, rawPayload: unknown) => {
    assertAuthorizedSender(event, mainWindow);
    const { phoneNumber } = OpenDialerIpcSchema.parse(rawPayload);
    const cleaned = validateDialerNumber(phoneNumber);
    await shell.openExternal(`tel:${cleaned}`);
  });

  ipcMain.handle(IPC_CHANNELS.COPY_TEXT, async (event, rawPayload: unknown) => {
    assertAuthorizedSender(event, mainWindow);
    const { text } = CopyTextIpcSchema.parse(rawPayload);
    clipboard.writeText(text);
  });

  ipcMain.handle(IPC_CHANNELS.APP_INFO, async (event): Promise<DesktopAppInfo> => {
    assertAuthorizedSender(event, mainWindow);
    return {
      version: app.getVersion(),
      electronVersion: process.versions.electron ?? 'unknown',
      platform: process.platform,
      isPackaged: app.isPackaged,
      smokeTest: isSmokeTest,
    };
  });
}

function createMainWindow(): BrowserWindow {
  const assetDir = resolveAssetDir();
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 420,
    minHeight: 640,
    show: !isSmokeTest,
    title: 'TakePill · 家庭用药安全台',
    icon: resolve(assetDir, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#f4f8f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: resolve(currentDir, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:') {
        void shell.openExternal(parsed.href);
      }
    } catch {
      // Ignore invalid external URLs.
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAuthorizedFrameUrl(targetUrl)) {
      event.preventDefault();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  const devUrl = resolveRendererUrl();
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(resolve(currentDir, '../renderer/index.html'));
  }

  return win;
}

function runSmokeMonitor(win: BrowserWindow): void {
  const consoleErrors: string[] = [];
  let fatalError: string | null = null;

  win.webContents.on('console-message', (event) => {
    const level = String(event.level ?? '');
    const message = String(event.message ?? '');
    if (level === 'error') {
      consoleErrors.push(message);
    }
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    fatalError = `渲染进程异常退出：${details.reason}`;
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    fatalError = `页面加载失败（${errorCode}）：${errorDescription} @ ${validatedURL}`;
  });

  const deadline = Date.now() + 25_000;
  const poll = async (): Promise<void> => {
    if (fatalError) {
      console.error(`[TAKEPILL_DESKTOP_SMOKE_FAIL] ${fatalError}`);
      cleanupSmokeDir();
      app.exit(1);
      return;
    }
    try {
      const state = await win.webContents.executeJavaScript(`(() => ({
        smoke: document.documentElement.dataset.takepillSmoke || '',
        dbVersion: document.documentElement.dataset.takepillDbVersion || '',
        warfarinCount: Number(document.documentElement.dataset.takepillWarfarinCount || '0'),
        errorMessage: document.documentElement.dataset.takepillSmokeError || '',
        hasShell: Boolean(document.querySelector('.app-shell')),
      }))()`, true) as {
        smoke: string;
        dbVersion: string;
        warfarinCount: number;
        errorMessage: string;
        hasShell: boolean;
      };

      if (state.smoke === 'failed') {
        console.error(`[TAKEPILL_DESKTOP_SMOKE_FAIL] ${state.errorMessage || 'renderer reported failure'}`);
        cleanupSmokeDir();
        app.exit(1);
        return;
      }

      if (state.smoke === 'ready') {
        const ok = state.hasShell && state.warfarinCount > 0 && Boolean(state.dbVersion) && consoleErrors.length === 0;
        const summary = {
          dbReady: state.smoke === 'ready',
          dbVersion: state.dbVersion,
          warfarinCount: state.warfarinCount,
          hasShell: state.hasShell,
          isPackaged: app.isPackaged,
          electronVersion: process.versions.electron,
          consoleErrors: consoleErrors.length,
          ...(consoleErrors.length > 0 ? { errors: consoleErrors } : {}),
        };
        if (ok) {
          console.log(`[TAKEPILL_DESKTOP_SMOKE_OK] ${JSON.stringify(summary)}`);
          cleanupSmokeDir();
          app.exit(0);
        } else {
          console.error(`[TAKEPILL_DESKTOP_SMOKE_FAIL] ${JSON.stringify(summary)}`);
          cleanupSmokeDir();
          app.exit(1);
        }
        return;
      }
    } catch {
      // Renderer may still be loading.
    }

    if (Date.now() > deadline) {
      console.error(`[TAKEPILL_DESKTOP_SMOKE_FAIL] 等待渲染端就绪超时（consoleErrors=${consoleErrors.length}）`);
      if (consoleErrors.length > 0) console.error(consoleErrors.join('\n'));
      cleanupSmokeDir();
      app.exit(1);
      return;
    }

    setTimeout(() => void poll(), 250);
  };

  setTimeout(() => void poll(), 250);
}

const gotLock = isSmokeTest ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      cleanupSmokeDir();
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });

  void app.whenReady().then(() => {
    registerIpcHandlers();
    mainWindow = createMainWindow();
    if (isSmokeTest) {
      runSmokeMonitor(mainWindow);
    }
  });
}
