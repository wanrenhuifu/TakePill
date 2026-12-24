import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type DesktopBridgeApi } from '../shared/ipc';

const api: DesktopBridgeApi = {
  loadDrugDatabase: () => ipcRenderer.invoke(IPC_CHANNELS.LOAD_DRUG_DB),
  loadSqlWasm: () => ipcRenderer.invoke(IPC_CHANNELS.LOAD_SQL_WASM),
  readModelSettings: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_READ),
  writeModelSettings: (settings) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_WRITE, settings),
  readSafetyPrefs: () => ipcRenderer.invoke(IPC_CHANNELS.SAFETY_PREFS_READ),
  writeSafetyPrefs: (prefs) => ipcRenderer.invoke(IPC_CHANNELS.SAFETY_PREFS_WRITE, prefs),
  publicHttp: (request) => ipcRenderer.invoke(IPC_CHANNELS.PUBLIC_HTTP, request),
  webdavRequest: (request) => ipcRenderer.invoke(IPC_CHANNELS.WEBDAV_REQUEST, request),
  printHandoff: (document) => ipcRenderer.invoke(IPC_CHANNELS.PRINT_HANDOFF, document),
  openDialer: (phoneNumber) => ipcRenderer.invoke(IPC_CHANNELS.OPEN_DIALER, { phoneNumber }),
  copyText: (text) => ipcRenderer.invoke(IPC_CHANNELS.COPY_TEXT, { text }),
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.APP_INFO),
};

contextBridge.exposeInMainWorld('takepillDesktop', api);
