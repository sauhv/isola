import { app, BrowserWindow, dialog, net, protocol } from 'electron'
import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDatabase, type Db } from './db'
import { registerIpc } from './ipc/register'
import { initAutoUpdate } from './updater'
import { paths } from './paths'
import { detectHostOs, gpuVendorFromPciId, type GpuVendor } from './engine/catalog'
import { DEFAULT_KERNEL_ID, findSupportedKernel } from './engine/kernels'
import { CookieService } from './services/cookieService'
import { ExtensionService } from './services/extensionService'
import { GeoService } from './services/geoService'
import { KernelService } from './services/kernelService'
import { DiskService } from './services/diskService'
import { LaunchService } from './services/launchService'
import { SyncService } from './services/syncService'
import { WinMirror } from './engine/winMirror'
import { TransferService } from './services/transferService'
import { ProfileService } from './services/profileService'
import { ProxyService } from './services/proxyService'
import { createSafeStorageBox } from './services/secretService'

const APP_SCHEME = 'app'
const APP_ORIGIN = `${APP_SCHEME}://isola`

// CSP cho bản build. Next static export cần inline script để hydrate, nhưng không cho tải gì từ mạng.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'"
].join('; ')

let db: Db | null = null
let launcher: LaunchService | null = null
let mainWindow: BrowserWindow | null = null
let quitting = false
let rendererLog: string | null = null
let lastReloadAt = 0

/** Ghi một dòng vào logs/renderer.log (best-effort). Dùng để tìm nguyên nhân màn trắng. */
function logLine(line: string): void {
  if (!rendererLog) return
  try {
    appendFileSync(rendererLog, `${new Date().toISOString()} ${line}\n`)
  } catch {
    /* không chặn app vì lỗi ghi log */
  }
}

/**
 * Bắt sự cố renderer để app không "trắng màn hình câm": ghi log, và tự tải lại khi tiến trình renderer
 * chết hoặc trang nạp hỏng (có tiết lưu để không lặp vô hạn). Lỗi React trong component do ErrorBoundary
 * lo (hiện thông báo + nút Tải lại).
 */
function watchRenderer(win: BrowserWindow): void {
  const wc = win.webContents
  wc.on('console-message', (_e, level, message, line, source) => {
    if (level >= 2) logLine(`[console:${level}] ${message} (${source}:${line})`) // 2=warning, 3=error
  })
  wc.on('render-process-gone', (_e, details) => {
    logLine(`[render-process-gone] reason=${details.reason} exitCode=${details.exitCode}`)
    reloadSoon(win, 'renderer chết')
  })
  wc.on('unresponsive', () => logLine('[unresponsive] renderer treo'))
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return // -3 = ABORTED (điều hướng bị thay), bỏ qua
    logLine(`[did-fail-load] code=${code} ${desc} url=${url}`)
    reloadSoon(win, 'trang nạp hỏng')
  })
}

/** Tải lại cửa sổ, tối đa một lần mỗi 5 giây để tránh vòng lặp trắng-tải-trắng. */
function reloadSoon(win: BrowserWindow, why: string): void {
  if (quitting || win.isDestroyed()) return
  const now = Date.now()
  if (now - lastReloadAt < 5000) {
    logLine(`[reload] bỏ qua (${why}): vừa tải lại < 5s`)
    return
  }
  lastReloadAt = now
  logLine(`[reload] tải lại vì ${why}`)
  setTimeout(() => {
    if (!quitting && !win.isDestroyed()) {
      if (process.env.ISOLA_DEV_URL) win.loadURL(process.env.ISOLA_DEV_URL)
      else win.loadURL(`${APP_ORIGIN}/`)
    }
  }, 300)
}

// Chế độ dev (ISOLA_DEV_URL chỉ được đặt bởi `npm run dev`): dùng tên + thư mục dữ liệu RIÊNG.
// Nhờ vậy dev có single-instance lock riêng → mở được song song với bản đã cài (không bị bản cài
// chiếm lock làm dev tự thoát), và không ghi đè dữ liệu thật (tránh hai instance cùng ghi một DB).
if (process.env.ISOLA_DEV_URL) {
  app.setName('Isola Dev')
  app.setPath('userData', join(app.getPath('appData'), 'isola-dev'))
}

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

/**
 * Hãng GPU đang dùng, chỉ để lọc catalog (không trộn giá trị thật vào seed).
 * Không xác định được thì trả null và catalog không lọc theo GPU.
 */
async function detectGpuVendor(): Promise<GpuVendor | null> {
  try {
    const info = (await app.getGPUInfo('basic')) as { gpuDevice?: { active?: boolean; vendorId?: number }[] }
    const devices = info.gpuDevice ?? []
    const active = devices.find((d) => d.active) ?? devices[0]
    return gpuVendorFromPciId(active?.vendorId)
  } catch {
    return null
  }
}

function prepareDataRoot(): string {
  const dataRoot = app.getPath('userData')
  for (const dir of ['profiles', 'logs', 'kernels', 'geoip', 'extensions']) {
    mkdirSync(join(dataRoot, dir), { recursive: true })
  }
  return dataRoot
}

/** Phục vụ src/renderer/out (Next static export) qua app://isola/... */
function registerRendererProtocol(): void {
  const root = join(app.getAppPath(), 'src', 'renderer', 'out')
  protocol.handle(APP_SCHEME, async (request) => {
    const { host, pathname } = new URL(request.url)
    if (host !== 'isola') return new Response('Not found', { status: 404 })

    let file = normalize(join(root, decodeURIComponent(pathname)))
    if (file !== root && !file.startsWith(root + sep)) return new Response('Forbidden', { status: 403 })
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!existsSync(file)) return new Response('Not found', { status: 404 })

    const res = await net.fetch(pathToFileURL(file).toString())
    const headers = new Headers(res.headers)
    headers.set('Content-Security-Policy', CSP)
    // Phục vụ tài nguyên app:// luôn tươi, tránh Chromium cache JS/HTML cũ giữa các bản build.
    headers.set('Cache-Control', 'no-store')
    return new Response(res.body, { status: res.status, headers })
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 800,
    minWidth: 1100,
    minHeight: 640,
    title: 'Isola',
    icon: join(app.getAppPath(), 'build', 'icon.png'),
    // Trùng màu nền giao diện để không chớp trắng lúc mở.
    backgroundColor: '#141518',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  // Không cho renderer điều hướng ra ngoài hay mở cửa sổ mới.
  const allowedOrigin = process.env.ISOLA_DEV_URL ? new URL(process.env.ISOLA_DEV_URL).origin : APP_ORIGIN
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== allowedOrigin) event.preventDefault()
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  watchRenderer(mainWindow)

  if (process.env.ISOLA_DEV_URL) {
    mainWindow.loadURL(process.env.ISOLA_DEV_URL)
  } else {
    mainWindow.loadURL(`${APP_ORIGIN}/`)
  }
}

if (!app.requestSingleInstanceLock()) {
  // Hai instance cùng ghi một DB và cùng quản lý PID là nguồn lỗi, chỉ cho chạy một.
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    try {
      const dataRoot = prepareDataRoot()
      rendererLog = join(paths.logs(dataRoot), 'renderer.log')
      const database = openDatabase(paths.db(dataRoot), { backupDir: paths.backups(dataRoot) })
      db = database
      const host = { os: detectHostOs(), gpuVendor: await detectGpuVendor() }
      const profiles = new ProfileService(db, dataRoot, { host })
      profiles.resetStaleRunning()
      profiles.cleanupOrphans()
      const secrets = createSafeStorageBox()
      const kernels = new KernelService(paths.kernels(dataRoot))
      const geo = new GeoService(paths.geoip(dataRoot))
      const proxies = new ProxyService(db, secrets, geo)
      const cookies = new CookieService(db, secrets)
      const extensions = new ExtensionService(db, paths.extensions(dataRoot), {
        prodVersion: findSupportedKernel(DEFAULT_KERNEL_ID)!.buildId
      })
      extensions.reconcile()
      extensions.cleanup()
      launcher = new LaunchService({ db, dataRoot, profiles, kernels, proxies, extensions, cookies, geo })
      const disk = new DiskService(dataRoot, launcher)
      const sync = new SyncService(database, launcher, WinMirror.start)
      const transfer = new TransferService(db, profiles, proxies, cookies, launcher)
      // Trả null khi cửa sổ đã bị hủy: event (vd profile con thoát) đến sau khi đóng app
      // không được gọi webContents.send trên object đã destroyed (gây crash main process).
      const liveWindow = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null)
      registerIpc({ profiles, proxies, geo, extensions, cookies, launcher, disk, sync, kernels, transfer, db: database, dataRoot, window: liveWindow })
    } catch (err) {
      dialog.showErrorBox('Isola không khởi động được', String(err))
      app.exit(1)
      return
    }
    registerRendererProtocol()
    createWindow()
    initAutoUpdate(() => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null))
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  // Đóng êm mọi profile trước khi thoát để Chrome kịp ghi cookie xuống đĩa.
  app.on('before-quit', (event) => {
    if (quitting || !launcher) return
    event.preventDefault()
    quitting = true
    launcher.stopAll().finally(() => app.quit())
  })

  app.on('will-quit', () => {
    db?.close()
    db = null
  })
}
