import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Readable, Writable } from 'node:stream'
import type { ProfileStatusEvent, StartResult } from '../../shared/types'
import { getSetting, type Db } from '../db'
import type { CookieParam } from '../engine/cookies'
import { CdpPipe } from '../engine/cdpPipe'
import { FingerprintController } from '../engine/fingerprintApply'
import { findSupportedKernel } from '../engine/kernels'
import { clearChromeCache } from '../engine/profileDisk'
import { Relay } from '../engine/relay'
import { effectiveFingerprint, hostTimezone, type EffectiveFingerprint } from '../engine/seed'
import { renderSelfCheckPage } from '../engine/selfCheckPage'
import type { Profile } from '../../shared/types'
import { errorPayload, IsolaError } from '../errors'
import { paths } from '../paths'
import { audit } from './audit'
import type { CookieService } from './cookieService'
import type { ExtensionService } from './extensionService'
import type { KernelService } from './kernelService'
import type { ProfileService } from './profileService'
import type { ProxyService } from './proxyService'

export interface LaunchDeps {
  db: Db
  dataRoot: string
  profiles: ProfileService
  kernels: KernelService
  proxies: ProxyService
  extensions: ExtensionService
  /** Cookie nhập lúc tạo profile, áp ở lần mở kế tiếp. */
  cookies?: CookieService
  /** Tra toạ độ theo IP proxy để override geolocation (không có thì bỏ qua). */
  geo?: { lookup(ip: string): { latitude: number | null; longitude: number | null } | null }
}

const STOP_GRACE_MS = 5_000

export const DEFAULT_MAX_RUNNING = 10
/** Số profile được khởi động cùng lúc: lúc mở là lúc Chrome tốn CPU và đĩa nhất. */
const MAX_STARTING = 2

/** Số profile được chạy đồng thời (Cài đặt). */
export function maxRunning(db: Db): number {
  const n = Number(getSetting(db, 'maxRunning'))
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_MAX_RUNNING
}

type Running = {
  language: string
  proc: ChildProcess
  pid: number
  cdp: CdpPipe
  relay: Relay | null
  controller: FingerprintController
  exited: Promise<void>
  /** Hẹn giờ tự sao lưu cookie trong lúc profile chạy. */
  cookieTimer: ReturnType<typeof setInterval> | null
}

/** Khoảng thời gian tự chụp cookie khi profile đang chạy (phòng khi người dùng đóng cửa sổ trực tiếp). */
const COOKIE_BACKUP_INTERVAL_MS = 120_000

export interface LaunchOptions {
  /** Cờ thêm cho mọi lần spawn. Chỉ test dùng (ví dụ `--headless=new`). */
  extraArgs?: string[]
}

/**
 * Mỗi profile một process Chrome với user-data-dir riêng, điều khiển qua CDP pipe.
 * Events: 'status' (ProfileStatusEvent).
 */
export class LaunchService extends EventEmitter {
  private running = new Map<string, Running>()
  private starting = new Map<string, Promise<void>>()
  /** Profile chờ đến lượt mở, theo thứ tự yêu cầu. */
  private queue: string[] = []
  /** Profile đang mở dở nhưng người dùng đã bấm đóng. */
  private aborting = new Set<string>()
  /** Việc xóa cache đang chạy sau khi profile đóng. */
  private cleaning = new Map<string, Promise<void>>()

  private readonly db: Db
  private readonly dataRoot: string
  private readonly profiles: ProfileService
  private readonly kernels: KernelService
  private readonly proxies: ProxyService
  private readonly extensions: ExtensionService
  private readonly cookies: CookieService | undefined
  private readonly geo: LaunchDeps['geo']

  constructor(
    deps: LaunchDeps,
    private readonly options: LaunchOptions = {}
  ) {
    super()
    this.db = deps.db
    this.dataRoot = deps.dataRoot
    this.profiles = deps.profiles
    this.kernels = deps.kernels
    this.proxies = deps.proxies
    this.extensions = deps.extensions
    this.cookies = deps.cookies
    this.geo = deps.geo
  }

  /** Đang chạy hoặc đang mở dở: không được đổi cấu hình lúc này. */
  isBusy(id: string): boolean {
    return this.isRunning(id) || this.starting.has(id)
  }

  isRunning(id: string): boolean {
    const r = this.running.get(id)
    return !!r && r.proc.exitCode === null && r.proc.signalCode === null
  }

  /** Kết nối CDP của profile đang chạy. Dùng nội bộ (test, Local API cookie ở Phase 6). */
  cdp(id: string): CdpPipe {
    const r = this.running.get(id)
    if (!r || r.cdp.isClosed) throw new IsolaError('NOT_FOUND', `Profile ${id} không chạy`)
    return r.cdp
  }

  /** Ngôn ngữ Chrome đang dùng (theo IP proxy lúc mở), quyết định tên các mục trong menu. */
  language(id: string): string {
    return this.running.get(id)?.language ?? ''
  }

  pid(id: string): number | undefined {
    return this.running.get(id)?.pid
  }

  /** Các tab đang mở: sessionId CDP → targetId, theo thứ tự mở. */
  pages(id: string): ReadonlyMap<string, string> {
    return this.running.get(id)?.controller.pages ?? new Map()
  }

  isQueued(id: string): boolean {
    return this.queue.includes(id)
  }

  /** Xong khi không còn việc xóa cache nào của profile đang chạy. */
  async cacheCleared(id: string): Promise<void> {
    await this.cleaning.get(id)
  }

  /**
   * Mở profile. Còn chỗ thì mở ngay và chờ xong ('started'); hết chỗ thì xếp hàng và trả về luôn
   * ('queued'). Lỗi của profile trong hàng đợi được báo qua event 'status' (trường `error`).
   */
  async start(id: string): Promise<StartResult> {
    if (this.isBusy(id) || this.isQueued(id)) throw new IsolaError('ALREADY_RUNNING')
    this.prepare(id) // lỗi cấu hình báo ngay, không để vào hàng rồi mới biết
    if (this.queue.length > 0 || !this.hasSlot()) {
      this.queue.push(id)
      this.emitStatus({ id, status: 'queued' })
      this.pump()
      return 'queued'
    }
    await this.launch(id)
    return 'started'
  }

  private hasSlot(): boolean {
    if (this.starting.size >= MAX_STARTING) return false
    const busy = new Set([...[...this.running.keys()].filter((id) => this.isRunning(id)), ...this.starting.keys()])
    return busy.size < maxRunning(this.db)
  }

  /** Mở tiếp các profile đang chờ nếu còn chỗ. Gọi khi có chỗ trống hoặc khi đổi giới hạn. */
  pump(): void {
    while (this.queue.length > 0 && this.hasSlot()) {
      const id = this.queue.shift()!
      this.launch(id).catch((err) => {
        const cancelled = err instanceof IsolaError && err.code === 'LAUNCH_CANCELLED'
        this.emitStatus({ id, status: 'idle', ...(cancelled ? {} : { error: errorPayload(err) }) })
      })
    }
  }

  private async launch(id: string): Promise<void> {
    const task = this.doLaunch(id)
    this.starting.set(id, task)
    try {
      await task
    } finally {
      this.starting.delete(id)
      this.pump()
    }
  }

  /** Kiểm cấu hình trước khi mở. Không có tác dụng phụ lên tiến trình. */
  private prepare(id: string) {
    const profile = this.profiles.get(id)
    if (profile.deletedAt) throw new IsolaError('ARCHIVED')
    const exe = this.kernels.executablePath(profile.kernel)

    if (!profile.proxyId && !profile.lab) throw new IsolaError('PROXY_REQUIRED')
    // chromeMajor trong seed phải đúng bằng bản Chrome sẽ spawn (SPEC-003 §4).
    const fingerprint = this.profiles.getFingerprint(id)
    if (findSupportedKernel(profile.kernel)?.major !== fingerprint.seed.chromeMajor) {
      throw new IsolaError('KERNEL_MISMATCH', 'kernel lệch catalog')
    }
    // Chrome tách danh sách --load-extension bằng dấu phẩy, nên đường dẫn có dấu phẩy sẽ hỏng.
    // Khi bật "ID extension riêng mỗi profile": dùng bản sao có key riêng để ID khác nhau giữa profile.
    const isolateExt = getSetting(this.db, 'isolateExtId') === '1'
    const extensionDirs = isolateExt ? this.extensions.isolatedDirsForProfile(id) : this.extensions.dirsForProfile(id)
    if (extensionDirs.some((d) => d.includes(','))) {
      throw new IsolaError('EXT_PATH_INVALID', 'Đường dẫn dữ liệu Isola chứa dấu phẩy')
    }
    return { profile, exe, fingerprint, extensionDirs }
  }

  private async doLaunch(id: string): Promise<void> {
    // Đọc lại cấu hình: profile có thể đã được sửa trong lúc chờ.
    const { profile, exe, fingerprint, extensionDirs } = this.prepare(id)
    let relay: Relay | null = null
    try {
      await this.cleaning.get(id)
      let proxyTimezone: string | null = null
      let proxyCountry: string | null = null
      let proxyIp: string | null = null
      if (profile.proxyId) {
        // Kết quả kiểm cũ hơn 6 giờ (hoặc lần trước lỗi) thì kiểm lại. Lỗi thì không spawn.
        let proxy = this.proxies.get(profile.proxyId)
        if (!this.proxies.isCheckFresh(proxy)) proxy = await this.proxies.test(proxy.id)
        if (proxy.lastCheck?.error) throw new IsolaError('PROXY_DOWN', proxy.lastCheck.error)
        if (!profile.lab && !proxy.lastCheck?.timezone) throw new IsolaError('PROXY_NO_TZ')
        proxyTimezone = proxy.lastCheck?.timezone ?? null
        proxyCountry = proxy.lastCheck?.country ?? null
        proxyIp = proxy.lastCheck?.ip ?? null
        relay = await Relay.start(this.proxies.upstreamUrl(proxy.id))
      }

      // Seed không đổi; timezone/ngôn ngữ của profile production lấy theo IP proxy.
      const fp = effectiveFingerprint(fingerprint.catalogId, fingerprint.seed, {
        lab: profile.lab,
        proxyTimezone,
        proxyCountry,
        hostTimezone: hostTimezone(),
        webgpuMode: profile.webgpuMode
      })

      const userDataDir = paths.userData(this.dataRoot, id)
      mkdirSync(userDataDir, { recursive: true })

      // --profile-directory riêng cho mỗi profile để Chrome gán AppUserModelID riêng (…userdata.<dir>),
      // nhờ đó Windows TÁCH cửa sổ thành nhóm taskbar riêng thay vì gộp chung một icon CfT.
      // Migrate 1 lần: thư mục dữ liệu Chrome cũ tên 'Default' → đổi sang tên riêng để GIỮ cookie/session.
      // Lỗi migrate → fallback dùng 'Default' (chấp nhận gộp nhóm) để KHÔNG làm mất dữ liệu cũ.
      let profileDirArgs: string[] = []
      try {
        const profileDirName = `p${profile.serial}`
        const defaultDir = join(userDataDir, 'Default')
        const targetDir = join(userDataDir, profileDirName)
        if (existsSync(defaultDir) && !existsSync(targetDir)) renameSync(defaultDir, targetDir)
        profileDirArgs = [`--profile-directory=${profileDirName}`]
      } catch {
        profileDirArgs = []
      }

      writeFileSync(
        join(paths.profile(this.dataRoot, id), 'last-launch.json'),
        JSON.stringify(
          { at: new Date().toISOString(), catalogId: fp.catalog.id, timezone: fp.timezone, language: fp.language, userAgent: fp.seed.userAgent },
          null,
          2
        )
      )

      const args = [
        `--user-data-dir=${userDataDir}`,
        ...profileDirArgs,
        '--remote-debugging-pipe',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disk-cache-size=268435456',
        `--lang=${fp.language}`,
        // Điều khiển qua pipe làm Chrome đặt navigator.webdriver = true; tắt cờ đó như Chrome thường.
        '--disable-blink-features=AutomationControlled',
        `--window-size=${fp.seed.screen.width},${fp.catalog.availHeight}`,
        // WebRTC chỉ được đi qua proxy (TCP), không lộ IP thật hay IP LAN qua UDP.
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ...(relay
          ? [
              `--proxy-server=${relay.proxyServerArg}`,
              // Cấm Chrome tự phân giải DNS: mọi tên miền phải đi qua proxy.
              '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
              // QUIC là UDP, không đi qua HTTP proxy được.
              '--disable-quic'
            ]
          : []),
        // Chrome ghi nhớ extension nạp bằng --load-extension vào Secure Preferences và cố nạp lại
        // ở lần sau; nếu file đã bị gỡ sẽ bung hộp lỗi chặn. Khóa đúng tập hiện tại để bỏ qua bản cũ.
        ...(extensionDirs.length
          ? [`--disable-extensions-except=${extensionDirs.join(',')}`, `--load-extension=${extensionDirs.join(',')}`]
          : ['--disable-extensions']),
        // Tắt tăng tốc phần cứng nếu người dùng chọn (giống AdsPower "Hardware acceleration: Close").
        ...(profile.hwAccel === 'off' ? ['--disable-gpu', '--disable-software-rasterizer'] : []),
        // Cờ khởi động người dùng tự nhập (đã lọc những cờ Isola tự quản lý để không phá điều khiển).
        ...userLaunchArgs(profile.launchArgs),
        ...(this.options.extraArgs ?? []),
        // URL khởi động được mở sau khi fingerprint đã gắn (xem bên dưới), không đưa lên dòng lệnh.
        'about:blank'
      ]

      if (this.aborting.has(id)) throw new IsolaError('LAUNCH_CANCELLED')

      // fd 3: Chrome đọc lệnh CDP; fd 4: Chrome ghi phản hồi.
      const proc = spawn(exe, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
      const exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()))
      const spawnError = new Promise<never>((_, reject) =>
        proc.once('error', (err) => reject(new IsolaError('LAUNCH_FAILED', err.message)))
      )
      const cdp = new CdpPipe(proc.stdio[3] as Writable, proc.stdio[4] as Readable)

      let pendingCookies = 0
      let controller: FingerprintController | null = null
      try {
        await Promise.race([cdp.send('Browser.getVersion'), spawnError])
        // Gắn fingerprint vào mọi tab/worker trước khi bất kỳ trang thật nào chạy.
        // Gắn tên profile vào tiêu đề cửa sổ nếu người dùng bật (để biết cửa sổ nào là profile nào).
        const labelWindows = getSetting(this.db, 'labelWindows') === '1'
        // Geolocation: 'block' = chặn (vị trí không khả dụng), 'custom' = toạ độ tự nhập,
        // 'auto' = khớp IP proxy (chỉ profile production có proxy + tra được toạ độ).
        let geolocation: { latitude: number; longitude: number; accuracy: number } | 'block' | null = null
        if (profile.geoMode === 'block') {
          geolocation = 'block'
        } else if (profile.geoMode === 'custom' && profile.geoLat != null && profile.geoLng != null) {
          geolocation = { latitude: profile.geoLat, longitude: profile.geoLng, accuracy: 50 }
        } else if (!profile.lab && proxyIp && this.geo) {
          const g = this.geo.lookup(proxyIp)
          if (g && typeof g.latitude === 'number' && typeof g.longitude === 'number') {
            geolocation = { latitude: g.latitude, longitude: g.longitude, accuracy: 50 }
          }
        }
        controller = new FingerprintController(cdp, fp, labelWindows ? `#${profile.serial} ${profile.name}` : undefined, geolocation)
        await controller.start()
        const cookies = this.cookies?.pending(id)
        if (cookies?.length) {
          await cdp.send('Storage.setCookies', { cookies })
          pendingCookies = cookies.length
          this.cookies!.clear(id)
        }
        // Trang tự kiểm luôn là tab đầu: điều hướng tab about:blank ban đầu tới file self-check.
        const firstTarget = [...controller.pages.values()][0] as string | undefined
        const selfCheckUrl = this.writeSelfCheck(id, profile, fp, { proxyIp, proxyCountry })
        if (firstTarget) {
          const sessionId = controller.sessionForTarget(firstTarget)
          if (sessionId) await cdp.send('Page.navigate', { url: selfCheckUrl }, sessionId)
          await controller.settled()
        }
        // Mở about:blank trước để kịp đăng ký script doc-start + override khi tab đang dừng,
        // rồi mới điều hướng tới URL thật — nhờ vậy fingerprint áp trước cả script <head> của trang.
        for (const url of profile.startUrls) {
          const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
          await controller.settled()
          const sessionId = controller.sessionForTarget(targetId)
          if (sessionId) await cdp.send('Page.navigate', { url }, sessionId)
        }
        await controller.settled()
      } catch (err) {
        killTree(proc)
        throw err instanceof IsolaError ? err : new IsolaError('LAUNCH_FAILED', String(err))
      }

      const entry: Running = { proc, pid: proc.pid!, language: fp.language, cdp, relay, controller, exited, cookieTimer: null }
      relay = null // từ đây entry giữ relay và đóng nó khi process thoát
      // Tự sao lưu cookie định kỳ để form hiển thị cookie mới nhất kể cả khi đóng cửa sổ trực tiếp.
      if (this.cookies) {
        entry.cookieTimer = setInterval(() => {
          this.backupCookies(id).catch(() => {})
        }, COOKIE_BACKUP_INTERVAL_MS)
        entry.cookieTimer.unref?.()
      }
      this.running.set(id, entry)
      this.profiles.setStatus(id, 'running')
      audit(this.db, 'open', id, {
        pid: entry.pid,
        kernel: profile.kernel,
        proxyId: profile.proxyId,
        extensions: extensionDirs.length,
        catalogId: fp.catalog.id,
        timezone: fp.timezone,
        cookiesImported: pendingCookies
      })
      this.emitStatus({ id, status: 'running' })

      proc.once('exit', (code, signal) => {
        if (entry.cookieTimer) clearInterval(entry.cookieTimer)
        entry.relay?.close().catch(() => {})
        if (this.running.get(id) === entry) this.running.delete(id)
        this.profiles.setStatus(id, 'idle')
        audit(this.db, 'close', id, { pid: entry.pid, code, signal })
        if (getSetting(this.db, 'clearCacheOnClose') === '1') {
          const task = clearChromeCache(userDataDir).finally(() => this.cleaning.delete(id))
          this.cleaning.set(id, task)
        }
        this.emitStatus({ id, status: 'idle' })
        this.pump()
      })

      // Khi người dùng đóng hết cửa sổ (dấu X), Chrome có thể treo lại (vẫn còn client CDP + timer cookie)
      // nên 'exit' không bao giờ bắn và hàng vẫn kẹt 'Close'. Phát hiện hết tab rồi kill để 'exit' chạy.
      controller.onClosed = () => killTree(proc)
      controller.arm()
    } catch (err) {
      // Ghi lỗi mở để người dùng xem lại ở Nhật ký. Mã lỗi không chứa password (xem IsolaError).
      if (!(err instanceof IsolaError && err.code === 'LAUNCH_CANCELLED'))
        audit(this.db, 'launch_failed', id, { error: err instanceof IsolaError ? err.message || err.code : 'INTERNAL' })
      throw err
    } finally {
      // Chỉ còn khác null khi launch lỗi giữa chừng.
      await relay?.close().catch(() => {})
    }
  }

  /**
   * Sao lưu cookie hiện tại của profile đang chạy vào DB (giống AdsPower: cookie tự xuất sau khi dùng).
   * Best-effort: lỗi đọc không làm hỏng luồng mở/đóng. Không ghi nội dung cookie ra log.
   */
  async backupCookies(id: string): Promise<void> {
    if (!this.cookies) return
    const r = this.running.get(id)
    if (!r || r.cdp.isClosed) return
    const { cookies } = await r.cdp.send<{ cookies: CookieParam[] }>('Storage.getCookies')
    this.cookies.saveBackup(id, cookies)
  }

  /**
   * Đóng êm qua CDP để Chrome ghi cookie xuống đĩa; quá 5 giây thì kill cả cây process.
   * Profile đang chờ thì bỏ khỏi hàng đợi; đang mở dở thì hủy lần mở đó.
   */
  async stop(id: string): Promise<void> {
    if (this.isQueued(id)) {
      this.queue = this.queue.filter((q) => q !== id)
      this.emitStatus({ id, status: 'idle' })
      return
    }
    const opening = this.starting.get(id)
    if (opening) {
      this.aborting.add(id)
      await opening.catch(() => {})
      this.aborting.delete(id)
    }
    const r = this.running.get(id)
    if (!r) return
    if (r.cookieTimer) clearInterval(r.cookieTimer)
    // Chụp cookie lần cuối trước khi đóng (CDP còn mở).
    await this.backupCookies(id).catch(() => {})
    r.cdp.send('Browser.close', {}, undefined, STOP_GRACE_MS).catch(() => {})
    const graceful = await Promise.race([r.exited.then(() => true), delay(STOP_GRACE_MS).then(() => false)])
    if (!graceful) {
      killTree(r.proc)
      await r.exited
    }
    await this.cleaning.get(id)
  }

  async stopAll(): Promise<void> {
    // Bỏ hàng đợi trước, nếu không mỗi profile đóng lại nhường chỗ cho một profile chờ mở lên.
    const waiting = this.queue
    this.queue = []
    for (const id of waiting) this.emitStatus({ id, status: 'idle' })
    // Lần mở dở có thể đang chờ proxy trả lời; không để nó giữ app khi thoát.
    const opening = Promise.all([...this.starting.keys()].map((id) => this.stop(id)))
    await Promise.all([
      ...[...this.running.keys()].filter((id) => !this.starting.has(id)).map((id) => this.stop(id)),
      Promise.race([opening, delay(STOP_GRACE_MS * 2)])
    ])
  }

  /** Ghi trang tự kiểm vào thư mục profile và trả về file:// URL để mở làm tab đầu. */
  private writeSelfCheck(
    id: string,
    profile: Profile,
    fp: EffectiveFingerprint,
    proxy: { proxyIp: string | null; proxyCountry: string | null }
  ): string {
    const kernel = findSupportedKernel(profile.kernel)
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const startedAt = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    const html = renderSelfCheckPage({
      name: profile.name,
      group: profile.groupName,
      serial: profile.serial,
      id: profile.id,
      platform: profile.platform,
      username: profile.username,
      lab: profile.lab,
      notes: profile.notes,
      proxy: profile.proxy ? { type: profile.proxy.type, host: profile.proxy.host, ip: proxy.proxyIp, country: proxy.proxyCountry } : null,
      kernelMajor: kernel?.major ?? fp.seed.chromeMajor,
      kernelVersion: fp.userAgentMetadata.fullVersion,
      os: fp.userAgentMetadata.platform,
      userAgent: fp.seed.userAgent,
      timezone: fp.timezone,
      language: fp.language,
      screen: { width: fp.seed.screen.width, height: fp.seed.screen.height },
      extensions: this.extensions?.listForProfile(id) ?? [],
      startedAt
    })
    const file = join(paths.profile(this.dataRoot, id), 'isola-selfcheck.html')
    writeFileSync(file, html)
    return pathToFileURL(file).toString()
  }

  /** Xuất cookie của profile đang chạy (qua CDP). Audit cookie_export. */
  async exportCookies(id: string): Promise<CookieParam[]> {
    const { cookies } = await this.cdp(id).send<{ cookies: CookieParam[] }>('Storage.getCookies')
    audit(this.db, 'cookie_export', id, { count: cookies.length })
    return cookies
  }

  /**
   * Sắp các cửa sổ profile đang chạy thành lưới trong vùng làm việc cho trước.
   * ids rỗng = mọi profile đang chạy. Trả số cửa sổ đã sắp.
   */
  async arrangeWindows(ids: string[], area: { width: number; height: number }): Promise<number> {
    const list = (ids.length ? ids.filter((id) => this.isRunning(id)) : [...this.running.keys()])
    if (list.length === 0) return 0
    const cols = Math.ceil(Math.sqrt(list.length))
    const rows = Math.ceil(list.length / cols)
    const w = Math.max(320, Math.floor(area.width / cols))
    const h = Math.max(240, Math.floor(area.height / rows))
    let placed = 0
    for (const id of list) {
      const cdp = this.running.get(id)?.cdp
      if (!cdp) continue
      try {
        const { targetInfos } = await cdp.send<{ targetInfos: { type: string; targetId: string }[] }>('Target.getTargets')
        const pageTarget = targetInfos.find((t) => t.type === 'page')
        if (!pageTarget) continue
        const { windowId } = await cdp.send<{ windowId: number }>('Browser.getWindowForTarget', { targetId: pageTarget.targetId })
        const col = placed % cols
        const row = Math.floor(placed / cols)
        // Bỏ maximize trước rồi mới đặt kích thước.
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }).catch(() => {})
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: col * w, top: row * h, width: w, height: h } })
        placed++
      } catch {
        // cửa sổ có thể đã đóng; bỏ qua
      }
    }
    return placed
  }

  /** Đưa các cửa sổ về cùng kích thước với cửa sổ đầu tiên, giữ nguyên chỗ. */
  async matchWindowSize(ids: string[]): Promise<void> {
    type Bounds = { width: number; height: number; windowState: string }
    const windowOf = async (id: string) => {
      const targetId = [...this.pages(id).values()][0]
      return this.cdp(id).send<{ windowId: number; bounds: Bounds }>('Browser.getWindowForTarget', { targetId })
    }
    const { bounds } = await windowOf(ids[0])
    const full = bounds.windowState === 'maximized' || bounds.windowState === 'fullscreen'
    await Promise.all(
      ids.slice(1).map(async (id) => {
        const { windowId } = await windowOf(id)
        const set = (b: object) => this.cdp(id).send('Browser.setWindowBounds', { windowId, bounds: b })
        await set({ windowState: 'normal' })
        await set(full ? { windowState: bounds.windowState } : { width: bounds.width, height: bounds.height })
      })
    )
  }

  private emitStatus(e: ProfileStatusEvent): void {
    this.emit('status', e)
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

// Cờ Isola tự quản lý: không cho người dùng ghi đè để khỏi phá điều khiển/fingerprint/proxy.
const RESERVED_ARG_PREFIXES = [
  '--user-data-dir',
  '--remote-debugging-pipe',
  '--remote-debugging-port',
  '--load-extension',
  '--disable-extensions-except',
  '--disable-extensions',
  '--proxy-server',
  '--host-resolver-rules',
  '--lang',
  '--window-size'
]

/** Tách cờ người dùng nhập (theo dòng/khoảng trắng), bỏ cờ Isola đang tự quản lý. */
function userLaunchArgs(raw: string | null): string[] {
  if (!raw) return []
  return raw
    .split(/\s+/)
    .map((a) => a.trim())
    .filter((a) => a.startsWith('--') && !RESERVED_ARG_PREFIXES.some((p) => a === p || a.startsWith(p + '=')))
}

function killTree(proc: ChildProcess): void {
  if (proc.pid === undefined || proc.exitCode !== null) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    try {
      process.kill(proc.pid, 'SIGKILL')
    } catch {
      // đã chết
    }
  }
}
