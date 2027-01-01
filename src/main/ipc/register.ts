import { app, dialog, globalShortcut, ipcMain, screen, shell, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { z } from 'zod'
import type { ImportConflict, ImportStep, ProfileInput, Result } from '../../shared/types'
import { backupNow, getSetting, listBackupInfo, setSetting, type Db } from '../db'
import { paths } from '../paths'
import { checkForUpdatesNow, installPendingUpdate, pendingUpdateVersion } from '../updater'
import { errorPayload, IsolaError } from '../errors'
import { CookieParseError, parseCookies, type CookieParam } from '../engine/cookies'
import { BUNDLE_PASSWORD_MIN, decryptBundle, encryptBundle, type EncryptedBundle } from '../engine/bundleCrypto'
import { DEFAULT_KERNEL_ID, findSupportedKernel } from '../engine/kernels'
import { compatibleEntries } from '../engine/catalog'
import { generateSeed, SeedError } from '../engine/seed'
import { checkUids, MAX_UIDS, parseUids } from '../engine/uidCheck'
import type { CookieService } from '../services/cookieService'
import type { KernelService } from '../services/kernelService'
import type { ExtensionService } from '../services/extensionService'
import type { GeoService } from '../services/geoService'
import type { DiskService } from '../services/diskService'
import { maxRunning, type LaunchService } from '../services/launchService'
import type { ProfileService } from '../services/profileService'
import type { ProxyService } from '../services/proxyService'
import type { SyncService } from '../services/syncService'
import type { ProfileBundle, TransferService } from '../services/transferService'
import { Channels } from './channels'

const id = z.string().uuid()
/** Tạm dừng/tiếp tục đồng bộ khi đang ở cửa sổ Chrome, không cần quay lại Isola. */
const SYNC_HOTKEY = 'CommandOrControl+Alt+P'
const name = z.string().trim().min(1).max(100)
const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'Chỉ nhận URL http/https')

const profileFields = {
  name,
  groupId: id.nullable().optional(),
  proxyId: id.nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
  startUrls: z.array(httpUrl).max(20).optional(),
  username: z.string().max(200).nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
  platform: z.string().trim().max(50).nullable().optional(),
  lab: z.boolean().optional(),
  // Cờ Chrome tự nhập (giống AdsPower Launch Args), tối đa ~4 KB.
  launchArgs: z.string().max(4000).nullable().optional(),
  hwAccel: z.enum(['default', 'off']).nullable().optional(),
  // Geolocation: auto (khớp IP proxy) | custom (toạ độ tự nhập) | block (chặn).
  // Toạ độ để loose; ProfileService tự clamp/chuẩn hoá (|lat|<=90, |lng|<=180, ngoài khoảng -> null).
  geoMode: z.enum(['auto', 'custom', 'block']).optional(),
  geoLat: z.number().nullable().optional(),
  geoLng: z.number().nullable().optional(),
  webgpuMode: z.enum(['match', 'real', 'off']).optional(),
  // Cookie dán vào: JSON hoặc Netscape, tối đa ~2 MB.
  cookies: z.string().max(2_000_000).optional()
}
// Seed được kiểm kỹ ở ProfileService (catalog, kernel, máy chủ); ở đây chỉ kiểm hình dạng thô.
const fingerprintInput = z.object({ catalogId: z.string().min(1).max(100), seed: z.record(z.string(), z.unknown()) }).strict()
const profileInput = z
  .object({ ...profileFields, kernel: z.string().optional(), fingerprint: fingerprintInput.optional() })
  .strict()
// Guard biên dịch: khoá của schema create phải TRÙNG KHỚP ProfileInput. Thêm field vào ProfileInput
// mà quên thêm vào profileFields (schema .strict()) khiến tạo/sửa profile fail runtime với
// "Unrecognized keys" — guard này biến đúng lớp lỗi đó thành lỗi typecheck ngay.
type _AssertNever<T extends never> = T
type _ProfileInputSchemaInSync = [
  _AssertNever<Exclude<keyof ProfileInput, keyof z.infer<typeof profileInput>>>,
  _AssertNever<Exclude<keyof z.infer<typeof profileInput>, keyof ProfileInput>>
]
const profilePatch = z.object(profileFields).partial().strict()
const cloneOptions = z
  .object({
    count: z.number().int().min(1).max(500),
    groupId: id.nullable().optional(),
    copyName: z.boolean(),
    copyCookies: z.boolean(),
    copyProxy: z.boolean()
  })
  .strict()
const previewOptions = z
  .object({
    catalogId: z.string().max(100).optional(),
    kernel: z.string().max(100).optional(),
    webrtc: z.enum(['replace', 'disable']).optional(),
    language: z.string().max(20).optional(),
    timezone: z.string().max(64).optional()
  })
  .strict()
  .optional()
const profileFilter = z
  .object({
    groupId: id.optional(),
    tagId: id.optional(),
    search: z.string().max(100).optional(),
    archived: z.boolean().optional()
  })
  .strict()
  .optional()

const proxyType = z.enum(['http', 'https', 'socks5'])
const proxyFields = {
  label: z.string().trim().max(100).optional(),
  type: proxyType,
  host: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .regex(/^[a-z0-9.-]+$/i, 'Host chỉ gồm chữ, số, dấu chấm, gạch ngang'),
  port: z.number().int().min(1).max(65535),
  username: z.string().max(200).nullable().optional(),
  password: z.string().max(500).nullable().optional(),
  refreshUrl: httpUrl.nullable().optional()
}
const proxyInput = z.object(proxyFields).strict()
const proxyPatch = z.object(proxyFields).partial().strict()

const extId = z.string().regex(/^[a-p]{32}$/, 'ID extension không hợp lệ')
const pickKind = z.enum(['file', 'folder'])
const extensionPatch = z
  .object({
    enabled: z.boolean().optional(),
    scope: z.enum(['all', 'groups', 'profiles']).optional(),
    groupIds: z.array(id).max(1000).optional(),
    profileIds: z.array(id).max(10_000).optional()
  })
  .strict()


const bulkCreateInput = z
  .object({
    count: z.number().int().min(1).max(500),
    namePattern: z.string().trim().min(1).max(100),
    startIndex: z.number().int().min(0).max(1_000_000).optional(),
    groupId: id.nullable().optional(),
    platform: z.string().trim().max(50).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
    startUrls: z.array(httpUrl).max(20).optional(),
    lab: z.boolean().optional(),
    proxyIds: z.array(id).max(500).optional()
  })
  .strict()

export interface Services {
  profiles: ProfileService
  proxies: ProxyService
  geo: GeoService
  extensions: ExtensionService
  cookies: CookieService
  launcher: LaunchService
  disk: DiskService
  sync: SyncService
  kernels: KernelService
  transfer: TransferService
  db: Db
  dataRoot: string
  /** Cửa sổ chính: nhận event main → renderer, làm cha cho hộp thoại. */
  window: () => BrowserWindow | null
}

// Bundle .isola khi nhập: kiểm hình dạng thô; seed/catalog được ProfileService kiểm kỹ lúc dựng lại.
const bundleCookie = z
  .object({
    // Cookie thật từ trình duyệt: Chrome cho tên + giá trị tới 4096 byte.
    name: z.string().max(4096),
    value: z.string().max(8192),
    url: z.string().max(2048).optional(),
    domain: z.string().max(256).optional(),
    path: z.string().max(2048),
    secure: z.boolean(),
    httpOnly: z.boolean(),
    sameSite: z.enum(['Strict', 'Lax', 'None']).optional(),
    expires: z.number().optional()
  })
  .strict()
const bundleProxy = z
  .object({
    label: z.string().max(100),
    type: proxyType,
    host: z.string().max(253),
    port: z.number().int().min(1).max(65535),
    username: z.string().max(200).nullable(),
    password: z.string().max(500).nullable()
  })
  .strict()
const bundleProfile = z
  .object({
    name: z.string().max(100),
    groupName: z.string().max(100).nullable(),
    tags: z.array(z.string().max(50)).max(20),
    startUrls: z.array(z.string().max(2048)).max(20),
    username: z.string().max(200).nullable(),
    kernel: z.string().max(100),
    platform: z.string().max(50).nullable(),
    lab: z.boolean(),
    notes: z.string().max(5000).nullable(),
    fingerprint: z.object({ catalogId: z.string().max(100), seed: z.record(z.string(), z.unknown()) }).strict(),
    proxy: bundleProxy.nullable(),
    cookies: z.array(bundleCookie).max(10_000).nullable()
  })
  .strict()
const bundleProfileV2 = bundleProfile
  .extend({ originId: z.string().uuid(), usedAt: z.string().datetime().nullable() })
  .strict()
const bundleProfileV3 = bundleProfileV2
  .extend({
    browser: z
      .object({
        geoMode: z.enum(['auto', 'custom', 'block']),
        geoLat: z.number().nullable(),
        geoLng: z.number().nullable(),
        webgpuMode: z.enum(['match', 'real', 'off']),
        launchArgs: z.string().max(4000).nullable(),
        hwAccel: z.enum(['default', 'off']).nullable()
      })
      .strict()
  })
  .strict()
const profileBundleV1 = z
  .object({
    isola: z.literal('profiles'),
    version: z.literal(1),
    exportedAt: z.string(),
    profiles: z.array(bundleProfile).min(1).max(5000)
  })
  .strict()
const profileBundle = z.discriminatedUnion('version', [
  profileBundleV1,
  profileBundleV1.extend({ version: z.literal(2), profiles: z.array(bundleProfileV2).min(1).max(5000) }).strict(),
  profileBundleV1.extend({ version: z.literal(3), profiles: z.array(bundleProfileV3).min(1).max(5000) }).strict()
])

const encryptedBundle = z
  .object({
    isola: z.literal('profiles-encrypted'),
    version: z.literal(1),
    salt: z.string().max(100),
    iv: z.string().max(100),
    tag: z.string().max(100),
    data: z.string()
  })
  .strict()

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new IsolaError('BUNDLE_INVALID', 'File không phải JSON hợp lệ')
  }
}

function parseBundle(raw: unknown): ProfileBundle {
  const parsed = profileBundle.safeParse(raw)
  if (!parsed.success) throw new IsolaError('BUNDLE_INVALID', parsed.error.issues[0]?.message)
  return parsed.data as ProfileBundle
}

/** Hộp thoại chọn .crx/.zip hoặc thư mục extension. null nếu người dùng hủy. */
async function pickExtensionPath(win: BrowserWindow | null, kind: 'file' | 'folder'): Promise<string | null> {
  const options: OpenDialogOptions =
    kind === 'file'
      ? {
          title: 'Chọn file extension',
          properties: ['openFile'],
          filters: [{ name: 'Chrome extension (.crx, .zip)', extensions: ['crx', 'zip'] }]
        }
      : { title: 'Chọn thư mục extension (có manifest.json)', properties: ['openDirectory'] }
  const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
}

/** Bọc handler: validate input bằng zod, đổi mọi lỗi thành `{ ok: false, error }`. */
function handle<A extends z.ZodTypeAny[], T>(
  channel: string,
  schemas: [...A],
  fn: (...args: { [K in keyof A]: z.infer<A[K]> }) => T | Promise<T>
): void {
  ipcMain.handle(channel, async (_event, ...raw: unknown[]): Promise<Result<T>> => {
    try {
      const args = schemas.map((s, i) => {
        const parsed = s.safeParse(raw[i])
        if (!parsed.success) throw new IsolaError('INVALID_INPUT', parsed.error.issues[0]?.message)
        return parsed.data
      }) as { [K in keyof A]: z.infer<A[K]> }
      return { ok: true, data: await fn(...args) }
    } catch (err) {
      // Dạng "CODE" hoặc "CODE: chi tiết". Chi tiết không bao giờ chứa password (xem proxyService.errMessage).
      if (!(err instanceof IsolaError)) console.error(`[ipc] ${channel}`, err)
      return { ok: false, error: errorPayload(err) }
    }
  })
}

export function registerIpc(s: Services): void {
  handle(Channels.appVersion, [], () => app.getVersion())
  handle(Channels.profilesList, [profileFilter], (f) =>
    s.profiles.list(f ?? {}).map((p) => (s.launcher.isQueued(p.id) ? { ...p, status: 'queued' as const } : p))
  )
  // Cookie đọc trước khi tạo/sửa để lỗi định dạng không để lại profile dở.
  const readCookies = (text: string | undefined): CookieParam[] | null => {
    if (text === undefined || !text.trim()) return null
    try {
      return parseCookies(text)
    } catch (err) {
      if (err instanceof CookieParseError) throw new IsolaError('COOKIES_INVALID', err.message)
      throw err
    }
  }
  handle(Channels.profilesCreate, [profileInput], ({ cookies, fingerprint, ...input }) => {
    const parsed = readCookies(cookies)
    const created = s.profiles.create({ ...input, fingerprint: fingerprint as never })
    if (parsed) s.cookies.stage(created.id, parsed)
    return created
  })
  handle(Channels.profilesUpdate, [id, profilePatch], (pid, { cookies, ...patch }) => {
    const parsed = readCookies(cookies)
    const updated = s.profiles.update(pid, patch)
    if (parsed) s.cookies.stage(pid, parsed)
    return updated
  })
  handle(Channels.profilesSetFingerprint, [id, fingerprintInput], (pid, fp) => s.profiles.setFingerprint(pid, fp as never))
  handle(Channels.profilesUpgradeKernel, [id, z.string().min(1).max(100)], (pid, kid) => s.profiles.upgradeKernel(pid, kid))
  handle(Channels.profilesClone, [id, cloneOptions], (pid, opts) => {
    const created = s.profiles.clone(pid, opts)
    if (opts.copyCookies) {
      const b = s.cookies.backup(pid)
      if (b?.cookies.length) for (const c of created) s.cookies.stage(c.id, b.cookies)
    }
    return created
  })
  handle(Channels.profilesCreateMany, [bulkCreateInput], (input) => s.profiles.createMany(input))
  handle(Channels.profilesArrange, [z.array(id).max(1000)], async (ids) => {
    const area = screen.getPrimaryDisplay().workAreaSize
    return s.launcher.arrangeWindows(ids, area)
  })
  handle(Channels.profilesCookieBackup, [id], (pid) => {
    s.profiles.get(pid) // ném NOT_FOUND nếu không có
    const b = s.cookies.backup(pid)
    return b ? { count: b.count, updatedAt: b.updatedAt, json: JSON.stringify(b.cookies, null, 2) } : null
  })
  handle(Channels.profilesSyncCookies, [id], async (pid) => {
    if (!s.launcher.isRunning(pid)) throw new IsolaError('NOT_RUNNING', 'Profile chưa chạy')
    await s.launcher.backupCookies(pid)
    return s.cookies.backupInfo(pid)
  })
  // Khôi phục: nạp lại ảnh cookie đã sao lưu vào hàng chờ, áp khi mở lần tới (ghi đè cookie trên trình duyệt).
  handle(Channels.profilesRestoreCookies, [id], (pid) => {
    s.profiles.get(pid) // ném NOT_FOUND nếu không có
    const b = s.cookies.backup(pid)
    if (!b || b.cookies.length === 0) throw new IsolaError('NOT_FOUND', 'Chưa có cookie sao lưu')
    s.cookies.stage(pid, b.cookies)
    return { count: b.cookies.length }
  })
  handle(Channels.profilesExportCookies, [id], async (pid) => {
    const cookies = await s.launcher.exportCookies(pid)
    const safe = s.profiles.get(pid).name.replace(/[^w.-]+/g, '_').slice(0, 40)
    const win = s.window()
    const opts = { defaultPath: `cookies-${safe}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] }
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (res.canceled || !res.filePath) return { saved: false, count: cookies.length }
    writeFileSync(res.filePath, JSON.stringify(cookies, null, 2))
    return { saved: true, count: cookies.length }
  })
  handle(Channels.profilesExport, [z.array(id).min(1).max(5000), z.string().min(BUNDLE_PASSWORD_MIN).max(200)], async (ids, password) => {
    const bundle = await s.transfer.export(ids)
    const count = bundle.profiles.length
    const withoutCookies = bundle.profiles.filter((p) => !p.cookies).length
    const win = s.window()
    const stamp = new Date().toISOString().slice(0, 10)
    const defaultName = ids.length === 1 ? `${s.profiles.get(ids[0]).name.replace(/[^\w.-]+/g, '_').slice(0, 40)}.isola` : `profiles-${stamp}.isola`
    const opts = { defaultPath: defaultName, filters: [{ name: 'Isola bundle', extensions: ['isola'] }] }
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (res.canceled || !res.filePath) return { saved: false, count, withoutCookies }
    writeFileSync(res.filePath, JSON.stringify(await encryptBundle(JSON.stringify(bundle), password)))
    return { saved: true, count, withoutCookies }
  })
  // File .isola có mật khẩu vừa chọn, chờ người dùng nhập mật khẩu (vẫn ở dạng mã hóa).
  let pendingImport: EncryptedBundle | null = null
  // Bundle đã đọc, chờ người dùng chọn cách xử lý profile trùng. Có cookie giải mã nên xóa ngay khi xong/hủy.
  let pendingReview: { bundle: ProfileBundle; conflicts: ImportConflict[] } | null = null
  const beginImport = (bundle: ProfileBundle): ImportStep => {
    const conflicts = s.transfer.conflicts(bundle)
    if (conflicts.length === 0) return { kind: 'done', result: s.transfer.import(bundle, {}, conflicts) }
    pendingReview = { bundle, conflicts }
    return { kind: 'review', conflicts, newCount: bundle.profiles.length - conflicts.length }
  }
  handle(Channels.profilesImport, [], async (): Promise<ImportStep | null> => {
    const win = s.window()
    const opts: OpenDialogOptions = {
      title: 'Chọn file .isola, .csv hoặc .xlsx',
      properties: ['openFile'],
      filters: [
        { name: 'Isola / CSV / Excel', extensions: ['isola', 'csv', 'xlsx', 'json'] },
        { name: 'Isola bundle', extensions: ['isola', 'json'] },
        { name: 'CSV', extensions: ['csv'] },
        { name: 'Excel', extensions: ['xlsx'] }
      ]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || r.filePaths.length === 0) return null
    pendingImport = null
    pendingReview = null
    const file = r.filePaths[0]
    const lower = file.toLowerCase()
    // Nhận diện theo đuôi file: .xlsx (nhị phân), .csv (text), còn lại là bundle .isola (JSON).
    if (lower.endsWith('.xlsx')) return { kind: 'done', result: s.transfer.importXlsx(readFileSync(file)) }
    const text = readFileSync(file, 'utf8')
    if (lower.endsWith('.csv')) return { kind: 'done', result: s.transfer.importCsv(text) }
    const raw = parseJson(text)
    if ((raw as { isola?: unknown } | null)?.isola === 'profiles-encrypted') {
      const parsed = encryptedBundle.safeParse(raw)
      if (!parsed.success) throw new IsolaError('BUNDLE_INVALID', parsed.error.issues[0]?.message)
      pendingImport = parsed.data
      return { kind: 'password', fileName: basename(file) }
    }
    // File .isola cũ (không mật khẩu) vẫn nhập được.
    return beginImport(parseBundle(raw))
  })
  handle(Channels.profilesImportEncrypted, [z.string().min(1).max(200)], async (password) => {
    if (!pendingImport) throw new IsolaError('NOT_FOUND', 'Chưa chọn file .isola')
    const step = beginImport(parseBundle(parseJson(await decryptBundle(pendingImport, password))))
    pendingImport = null
    return step
  })
  handle(Channels.profilesImportResolve, [z.record(z.string(), z.enum(['update', 'skip', 'create']))], (actions) => {
    if (!pendingReview) throw new IsolaError('NOT_FOUND', 'Không có lần nhập nào đang chờ')
    const result = s.transfer.import(pendingReview.bundle, actions, pendingReview.conflicts)
    pendingReview = null
    return result
  })
  handle(Channels.profilesImportCancel, [], () => {
    pendingImport = null
    pendingReview = null
    return null
  })
  handle(Channels.fingerprintsCatalog, [], () =>
    compatibleEntries(s.profiles.host).map((e) => ({ id: e.id, label: e.label, os: e.os, gpuVendor: e.gpuVendor }))
  )
  handle(Channels.fingerprintsPreview, [previewOptions], (opts) => {
    const kernel = findSupportedKernel(opts?.kernel ?? DEFAULT_KERNEL_ID)
    if (!kernel) throw new IsolaError('KERNEL_UNKNOWN')
    try {
      return generateSeed(s.profiles.host, kernel, {
        catalogId: opts?.catalogId,
        webrtc: opts?.webrtc,
        language: opts?.language,
        timezone: opts?.timezone
      })
    } catch (err) {
      if (err instanceof SeedError) throw new IsolaError('SEED_INVALID', err.message)
      throw err
    }
  })
  handle(Channels.profilesArchive, [id], async (pid) => {
    // Đang chờ hoặc đang mở dở thì hủy trước, để không mở lên một profile đã vào thùng rác.
    if (!s.launcher.isRunning(pid)) await s.launcher.stop(pid)
    s.profiles.archive(pid)
    return null
  })
  handle(Channels.profilesRestore, [id], (pid) => (s.profiles.restore(pid), null))
  handle(Channels.profilesPurge, [id, z.boolean()], (pid, confirmed) => (s.profiles.purge(pid, confirmed), null))
  handle(Channels.profilesStart, [id], (pid) => s.launcher.start(pid))
  handle(Channels.profilesStop, [id], async (pid) => (await s.launcher.stop(pid), null))
  handle(Channels.profilesDiskUsage, [z.array(id).max(1000)], (ids) => s.disk.usage(ids))

  handle(Channels.groupsList, [], () => s.profiles.listGroups())
  handle(Channels.groupsCreate, [name], (n) => s.profiles.createGroup(n))
  handle(Channels.groupsRename, [id, name], (gid, n) => (s.profiles.renameGroup(gid, n), null))
  handle(Channels.groupsRemove, [id], (gid) => (s.profiles.removeGroup(gid), null))

  handle(Channels.tagsList, [], () => s.profiles.listTags())
  handle(Channels.activityList, [], () => s.profiles.listActivity())
  handle(Channels.settingsInfo, [], () => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
    dataRoot: s.dataRoot,
    backups: listBackupInfo(paths.backups(s.dataRoot)),
    pendingUpdate: pendingUpdateVersion(),
    labelWindows: getSetting(s.db, 'labelWindows') === '1',
    isolateExtId: getSetting(s.db, 'isolateExtId') === '1',
    maxRunning: maxRunning(s.db),
    clearCacheOnClose: getSetting(s.db, 'clearCacheOnClose') === '1'
  }))
  handle(Channels.settingsInstallUpdate, [], () => (installPendingUpdate(), null))
  handle(Channels.settingsSetLabel, [z.boolean()], (on) => (setSetting(s.db, 'labelWindows', on ? '1' : '0'), null))
  handle(Channels.settingsSetIsolateExt, [z.boolean()], (on) => (setSetting(s.db, 'isolateExtId', on ? '1' : '0'), null))
  handle(Channels.settingsSetMaxRunning, [z.number().int().min(1).max(500)], (n) => {
    setSetting(s.db, 'maxRunning', String(n))
    s.launcher.pump() // tăng giới hạn thì mở tiếp hàng đợi ngay
    return null
  })
  handle(Channels.settingsSetClearCache, [z.boolean()], (on) => (setSetting(s.db, 'clearCacheOnClose', on ? '1' : '0'), null))
  handle(Channels.settingsOpenData, [], async () => (await shell.openPath(s.dataRoot), null))
  handle(Channels.settingsOpenBackups, [], async () => {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(paths.backups(s.dataRoot), { recursive: true })
    await shell.openPath(paths.backups(s.dataRoot))
    return null
  })
  handle(Channels.settingsBackupNow, [], () => {
    const name = backupNow(s.db, paths.db(s.dataRoot), paths.backups(s.dataRoot))
    if (!name) throw new IsolaError('INTERNAL', 'Sao lưu không thành công')
    return { name, backups: listBackupInfo(paths.backups(s.dataRoot)) }
  })
  handle(Channels.settingsCheckUpdate, [], () => checkForUpdatesNow())

  handle(Channels.kernelsList, [], () => s.kernels.list())
  handle(Channels.kernelsInstall, [z.string()], (kid) =>
    s.kernels.install(kid, (downloadedBytes, totalBytes) =>
      s.window()?.webContents.send(Channels.evtKernelProgress, { id: kid, downloadedBytes, totalBytes })
    )
  )

  handle(Channels.proxiesList, [], () => s.proxies.list())
  handle(Channels.proxiesCreate, [proxyInput], (input) => s.proxies.create(input))
  handle(Channels.proxiesUpdate, [id, proxyPatch], (pid, patch) => s.proxies.update(pid, patch))
  handle(Channels.proxiesRemove, [id], (pid) => (s.proxies.remove(pid), null))
  handle(Channels.proxiesTest, [id], (pid) => s.proxies.test(pid))
  handle(Channels.proxiesTestDraft, [proxyInput], (input) => s.proxies.testDraft(input))
  handle(Channels.proxiesTestMany, [z.array(id).max(500)], (ids) => s.proxies.testMany(ids))
  handle(Channels.proxiesImport, [z.string().max(200_000), proxyType], (text, type) => s.proxies.import(text, type))
  handle(Channels.proxiesRefreshIp, [id], (pid) => s.proxies.refreshIp(pid))

  handle(Channels.geoStatus, [], () => s.geo.status())
  handle(Channels.geoInstall, [], () =>
    s.geo.install((downloadedBytes, totalBytes) =>
      s.window()?.webContents.send(Channels.evtGeoProgress, { downloadedBytes, totalBytes })
    )
  )

  handle(Channels.extensionsList, [], () => s.extensions.list())
  handle(Channels.extensionsAddFromStore, [z.string().trim().min(1).max(500)], (input) => s.extensions.addFromStore(input))
  handle(Channels.extensionsAddFromFile, [pickKind], async (kind) => {
    const path = await pickExtensionPath(s.window(), kind)
    return path ? s.extensions.addFromPath(path) : null
  })
  handle(Channels.extensionsUpdateFromFile, [extId, pickKind], async (eid, kind) => {
    const path = await pickExtensionPath(s.window(), kind)
    return path ? s.extensions.updateFromPath(eid, path) : null
  })
  handle(Channels.extensionsUpdate, [extId, extensionPatch], (eid, patch) => s.extensions.update(eid, patch))
  handle(Channels.extensionsRemove, [extId], (eid) => (s.extensions.remove(eid), null))
  handle(Channels.extensionsCheckUpdates, [], () => s.extensions.checkUpdates())
  handle(Channels.extensionsUpdateFromStore, [extId], (eid) => s.extensions.updateFromStore(eid))

  handle(Channels.uidCheckRun, [z.string().max(2_000_000)], (text) => {
    const uids = parseUids(text)
    if (uids.length === 0) throw new IsolaError('UID_NONE')
    if (uids.length > MAX_UIDS) throw new IsolaError('UID_TOO_MANY', String(MAX_UIDS))
    return checkUids(uids, {
      onProgress: (done, total) => s.window()?.webContents.send(Channels.evtUidCheckProgress, { done, total })
    })
  })

  handle(Channels.syncState, [], () => s.sync.state())
  handle(
    Channels.syncStart,
    [id, z.array(id).min(1).max(100), z.object({ openTabs: z.boolean().optional(), closeTabs: z.boolean().optional() })],
    (leader, followers, options) => s.sync.start(leader, followers, options)
  )
  handle(Channels.syncCheck, [z.array(id).min(1).max(101)], (ids) => s.sync.check(ids))
  handle(Channels.syncMatchSize, [z.array(id).min(1).max(101)], async (ids) => (await s.launcher.matchWindowSize(ids), null))
  handle(Channels.syncSetPaused, [z.boolean()], (paused) => (s.sync.setPaused(paused), null))
  handle(Channels.syncStop, [], async () => (await s.sync.stop(), null))
  s.sync.on('state', (state) => {
    // Phím tắt toàn hệ thống chỉ giữ trong lúc đồng bộ, để không chiếm phím của app khác.
    if (!state) globalShortcut.unregister(SYNC_HOTKEY)
    else if (!globalShortcut.isRegistered(SYNC_HOTKEY))
      globalShortcut.register(SYNC_HOTKEY, () => s.sync.setPaused(!s.sync.state()?.paused))
    s.window()?.webContents.send(Channels.evtSyncState, state)
  })

  s.launcher.on('status', (e) => s.window()?.webContents.send(Channels.evtProfileStatus, e))
}
