import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { Channels } from '../main/ipc/channels'
import type { IsolaApi } from '../shared/types'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

function subscribe<T>(channel: string, cb: (e: T) => void): () => void {
  const listener = (_: IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

// Renderer chỉ chạm main qua object này. Không có hàm nào đọc password ra.
const api: IsolaApi = {
  appVersion: () => invoke(Channels.appVersion),
  profiles: {
    list: (filter) => invoke(Channels.profilesList, filter),
    create: (input) => invoke(Channels.profilesCreate, input),
    update: (id, patch) => invoke(Channels.profilesUpdate, id, patch),
    archive: (id) => invoke(Channels.profilesArchive, id),
    restore: (id) => invoke(Channels.profilesRestore, id),
    purge: (id, confirmed) => invoke(Channels.profilesPurge, id, confirmed),
    start: (id) => invoke(Channels.profilesStart, id),
    stop: (id) => invoke(Channels.profilesStop, id),
    diskUsage: (ids) => invoke(Channels.profilesDiskUsage, ids),
    setFingerprint: (id, fp) => invoke(Channels.profilesSetFingerprint, id, fp),
    upgradeKernel: (id, kernelId) => invoke(Channels.profilesUpgradeKernel, id, kernelId),
    clone: (id, opts) => invoke(Channels.profilesClone, id, opts),
    createMany: (input) => invoke(Channels.profilesCreateMany, input),
    arrangeWindows: (ids) => invoke(Channels.profilesArrange, ids),
    exportCookies: (id) => invoke(Channels.profilesExportCookies, id),
    cookieBackup: (id) => invoke(Channels.profilesCookieBackup, id),
    syncCookies: (id) => invoke(Channels.profilesSyncCookies, id),
    restoreCookies: (id) => invoke(Channels.profilesRestoreCookies, id),
    exportProfiles: (ids, password) => invoke(Channels.profilesExport, ids, password),
    importProfiles: () => invoke(Channels.profilesImport),
    importEncrypted: (password) => invoke(Channels.profilesImportEncrypted, password),
    importResolve: (actions) => invoke(Channels.profilesImportResolve, actions),
    importCancel: () => invoke(Channels.profilesImportCancel)
  },
  fingerprints: {
    catalog: () => invoke(Channels.fingerprintsCatalog),
    preview: (opts) => invoke(Channels.fingerprintsPreview, opts)
  },
  groups: {
    list: () => invoke(Channels.groupsList),
    create: (name) => invoke(Channels.groupsCreate, name),
    rename: (id, name) => invoke(Channels.groupsRename, id, name),
    remove: (id) => invoke(Channels.groupsRemove, id)
  },
  tags: {
    list: () => invoke(Channels.tagsList)
  },
  activity: {
    list: () => invoke(Channels.activityList)
  },
  settings: {
    info: () => invoke(Channels.settingsInfo),
    openDataFolder: () => invoke(Channels.settingsOpenData),
    openBackupsFolder: () => invoke(Channels.settingsOpenBackups),
    backupNow: () => invoke(Channels.settingsBackupNow),
    checkUpdate: () => invoke(Channels.settingsCheckUpdate),
    installUpdate: () => invoke(Channels.settingsInstallUpdate),
    setLabelWindows: (on) => invoke(Channels.settingsSetLabel, on),
    setIsolateExtId: (on) => invoke(Channels.settingsSetIsolateExt, on),
    setMaxRunning: (n) => invoke(Channels.settingsSetMaxRunning, n),
    setClearCacheOnClose: (on) => invoke(Channels.settingsSetClearCache, on)
  },
  kernels: {
    list: () => invoke(Channels.kernelsList),
    install: (id) => invoke(Channels.kernelsInstall, id)
  },
  proxies: {
    list: () => invoke(Channels.proxiesList),
    create: (input) => invoke(Channels.proxiesCreate, input),
    update: (id, patch) => invoke(Channels.proxiesUpdate, id, patch),
    remove: (id) => invoke(Channels.proxiesRemove, id),
    test: (id) => invoke(Channels.proxiesTest, id),
    testDraft: (input) => invoke(Channels.proxiesTestDraft, input),
    testMany: (ids) => invoke(Channels.proxiesTestMany, ids),
    import: (text, defaultType) => invoke(Channels.proxiesImport, text, defaultType),
    refreshIp: (id) => invoke(Channels.proxiesRefreshIp, id)
  },
  geo: {
    status: () => invoke(Channels.geoStatus),
    install: () => invoke(Channels.geoInstall)
  },
  extensions: {
    list: () => invoke(Channels.extensionsList),
    addFromStore: (urlOrId) => invoke(Channels.extensionsAddFromStore, urlOrId),
    addFromFile: (kind) => invoke(Channels.extensionsAddFromFile, kind),
    updateFromFile: (id, kind) => invoke(Channels.extensionsUpdateFromFile, id, kind),
    update: (id, patch) => invoke(Channels.extensionsUpdate, id, patch),
    remove: (id) => invoke(Channels.extensionsRemove, id),
    checkUpdates: () => invoke(Channels.extensionsCheckUpdates),
    updateFromStore: (id) => invoke(Channels.extensionsUpdateFromStore, id)
  },
  onProfileStatus: (cb) => subscribe(Channels.evtProfileStatus, cb),
  onKernelProgress: (cb) => subscribe(Channels.evtKernelProgress, cb),
  onGeoProgress: (cb) => subscribe(Channels.evtGeoProgress, cb),
  uidCheck: {
    run: (text) => invoke(Channels.uidCheckRun, text)
  },
  sync: {
    state: () => invoke(Channels.syncState),
    start: (leaderId, followerIds, options) => invoke(Channels.syncStart, leaderId, followerIds, options ?? {}),
    check: (ids) => invoke(Channels.syncCheck, ids),
    matchSize: (ids) => invoke(Channels.syncMatchSize, ids),
    setPaused: (paused) => invoke(Channels.syncSetPaused, paused),
    stop: () => invoke(Channels.syncStop)
  },
  onSyncState: (cb) => subscribe(Channels.evtSyncState, cb),
  onUidCheckProgress: (cb) => subscribe(Channels.evtUidCheckProgress, cb)
}

contextBridge.exposeInMainWorld('isola', api)
