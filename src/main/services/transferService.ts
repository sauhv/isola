import type { ImportAction, ImportConflict, Profile, ProfileImportResult, ProxyType } from '../../shared/types'
import type { Db } from '../db'
import type { CookieParam } from '../engine/cookies'
import { parseCsv, parseBool, splitMulti } from '../engine/csv'
import { parseXlsx } from '../engine/xlsx'
import { parseProxyLine, ProxyParseError } from '../engine/proxyParse'
import { IsolaError } from '../errors'
import { audit } from './audit'
import type { CookieService } from './cookieService'
import type { LaunchService } from './launchService'
import type { ProfileService } from './profileService'
import type { ProxyService } from './proxyService'

/** Một proxy đóng gói kèm password giải mã. */
interface BundledProxy {
  label: string
  type: ProxyType
  host: string
  port: number
  username: string | null
  password: string | null
}

/** Một profile trong bundle: cấu hình + fingerprint + proxy + cookie, đủ để dựng lại ở máy khác. */
export interface BundledProfile {
  name: string
  groupName: string | null
  tags: string[]
  startUrls: string[]
  username: string | null
  kernel: string
  platform: string | null
  lab: boolean
  notes: string | null
  fingerprint: { catalogId: string; seed: unknown }
  proxy: BundledProxy | null
  cookies: CookieParam[] | null
  /** Mã nhận dạng để máy khác nhận ra cùng profile. Không có ở file version 1. */
  originId?: string
  /** Lần dùng cuối ở máy xuất, null nếu chưa mở lần nào. Không có ở file version 1. */
  usedAt?: string | null
  /** Định vị, WebGPU, cờ Chrome, tăng tốc phần cứng. Chỉ có từ file version 3; thiếu thì giữ theo máy. */
  browser?: BundledBrowser
}

type BundledBrowser = Pick<Profile, 'geoMode' | 'geoLat' | 'geoLng' | 'webgpuMode' | 'launchArgs' | 'hwAccel'>

type ImportItem = ProfileImportResult['items'][number]

/** Định dạng file .isola (JSON). */
export interface ProfileBundle {
  isola: 'profiles'
  version: 1 | 2 | 3
  exportedAt: string
  profiles: BundledProfile[]
}

export const BUNDLE_VERSION = 3

const SAME_SITE = new Set(['Strict', 'Lax', 'None'])

/** Giữ đúng các trường CookieParam, bỏ trường thừa của CDP (size, priority, sourceScheme...). */
function normalizeCookie(c: CookieParam): CookieParam {
  const out: CookieParam = {
    name: c.name,
    value: c.value,
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly
  }
  if (c.domain) out.domain = c.domain
  if (c.url) out.url = c.url
  if (c.sameSite && SAME_SITE.has(c.sameSite)) out.sameSite = c.sameSite
  if (typeof c.expires === 'number' && c.expires > 0) out.expires = c.expires
  return out
}

/** Lỗi dạng "CODE" hoặc "CODE: chi tiết", giống lỗi IPC để renderer dịch. */
function failureText(err: unknown): string {
  if (!(err instanceof IsolaError)) return 'INTERNAL'
  return err.message && err.message !== err.code ? `${err.code}: ${err.message}` : err.code
}

// Cờ khiến Chrome chạy một chương trình khác. File .isola có thể đến từ người khác nên không bao giờ nhận.
// Không phân biệt hoa thường vì Chrome trên Windows cũng vậy.
const EXEC_FLAG = /^--([\w-]*-(launcher|cmd-prefix)|browser-subprocess-path)(=|$)/i

/** Cài đặt trình duyệt lấy từ file; rỗng với file cũ. Ghi chú khi cờ Chrome bị lọc hoặc khác bản trên máy. */
function importedBrowser(bp: BundledProfile, currentArgs: string | null, notes: string[]): Partial<BundledBrowser> {
  if (!bp.browser) return {}
  const flags = (bp.browser.launchArgs ?? '').split(/\s+/).filter(Boolean)
  const safe = flags.filter((f) => !EXEC_FLAG.test(f))
  if (safe.length < flags.length) notes.push('LAUNCH_ARGS_BLOCKED')
  // Không lọc gì thì giữ nguyên văn (kể cả xuống dòng) như người dùng đã nhập.
  const launchArgs = safe.length < flags.length ? safe.join('\n') || null : bp.browser.launchArgs
  if (safe.length && launchArgs !== currentArgs) notes.push('LAUNCH_ARGS_FROM_FILE')
  return { ...bp.browser, launchArgs }
}

/** Gộp hai danh sách cookie; trùng tên + domain + path thì `newer` thắng. */
function mergeCookies(older: CookieParam[], newer: CookieParam[]): CookieParam[] {
  const key = (c: CookieParam) => JSON.stringify([c.name, c.domain ?? (c.url ? new URL(c.url).hostname : ''), c.path || '/'])
  return [...new Map([...older, ...newer].map((c) => [key(c), c])).values()]
}

/**
 * Xuất/nhập profile ra file .isola để sao lưu và chuyển máy.
 * Bundle chứa cookie và password proxy ở dạng giải mã — phải mã hóa (engine/bundleCrypto) trước khi ghi ra đĩa.
 */
export class TransferService {
  constructor(
    private readonly db: Db,
    private readonly profiles: ProfileService,
    private readonly proxies: ProxyService,
    private readonly cookies: CookieService,
    private readonly launcher: LaunchService
  ) {}

  /** Gói các profile đã chọn thành bundle. Cookie lấy từ phiên đang chạy nếu mở, nếu không thì lấy từ DB. */
  async export(ids: string[]): Promise<ProfileBundle> {
    const profiles: BundledProfile[] = []
    for (const id of ids) {
      const p = this.profiles.get(id)
      const fp = this.profiles.getFingerprint(id)
      const proxy = p.proxyId ? this.proxies.exportConfig(p.proxyId) : null
      let cookies: CookieParam[] | null = null
      if (this.launcher.isRunning(id)) {
        try {
          cookies = await this.launcher.exportCookies(id)
        } catch {
          cookies = this.storedCookies(id)
        }
      } else {
        cookies = this.storedCookies(id)
      }
      // Cookie từ CDP có nhiều trường thừa; chỉ giữ đúng CookieParam để bundle gọn và qua kiểm khi nhập.
      cookies = cookies ? cookies.map(normalizeCookie) : null
      profiles.push({
        name: p.name,
        groupName: p.groupName,
        tags: p.tags.map((t) => t.name),
        startUrls: p.startUrls,
        username: p.username,
        kernel: p.kernel,
        platform: p.platform,
        lab: p.lab,
        notes: p.notes,
        fingerprint: { catalogId: fp.catalogId, seed: fp.seed },
        proxy,
        cookies: cookies && cookies.length ? cookies : null,
        originId: this.profiles.originId(id),
        usedAt: this.usedAt(id),
        browser: {
          geoMode: p.geoMode,
          geoLat: p.geoLat,
          geoLng: p.geoLng,
          webgpuMode: p.webgpuMode,
          launchArgs: p.launchArgs,
          hwAccel: p.hwAccel
        }
      })
      audit(this.db, 'profile_export', id, { cookies: cookies?.length ?? 0, hasProxy: !!proxy })
    }
    return { isola: 'profiles', version: BUNDLE_VERSION, exportedAt: new Date().toISOString(), profiles }
  }

  /** Cookie đã lưu trong DB: bản tự sao lưu lần chạy cuối, cộng cookie chờ nạp (sẽ ghi đè ở lần mở tới). */
  private storedCookies(id: string): CookieParam[] {
    return mergeCookies(this.cookies.backup(id)?.cookies ?? [], this.cookies.pending(id) ?? [])
  }

  /** Lần cuối profile có phiên mới: đang chạy thì là bây giờ, không thì lần mở hoặc lần chụp cookie gần nhất. */
  private usedAt(id: string): string | null {
    if (this.launcher.isRunning(id)) return new Date().toISOString()
    const opened = this.profiles.get(id).lastOpenedAt ?? ''
    const backedUp = this.cookies.backupInfo(id)?.updatedAt ?? ''
    return (opened > backedUp ? opened : backedUp) || null
  }

  /**
   * Các profile trong bundle đã có trên máy: khớp theo mã nhận dạng trước, rồi tới tên. Tên chỉ tính khi
   * duy nhất ở cả hai phía; trùng nhiều hơn thì không đoán (import ghi chú NAME_AMBIGUOUS).
   */
  conflicts(bundle: ProfileBundle): ImportConflict[] {
    const claimed = new Set<string>()
    const out: ImportConflict[] = []
    const add = (index: number, matchedBy: ImportConflict['matchedBy'], target: ReturnType<ProfileService['get']>) => {
      claimed.add(target.id)
      const bp = bundle.profiles[index]
      const localUsedAt = this.usedAt(target.id)
      // File cũ không ghi lần dùng cuối; lúc xuất là mốc muộn nhất có thể.
      const fileUsedAt = bp.usedAt !== undefined ? bp.usedAt : bundle.exportedAt
      out.push({
        index,
        name: bp.name,
        targetId: target.id,
        targetName: target.name,
        targetSerial: target.serial,
        matchedBy,
        localUsedAt,
        fileUsedAt,
        localNewer: !!localUsedAt && !(Date.parse(fileUsedAt ?? '') >= Date.parse(localUsedAt)),
        running: this.launcher.isBusy(target.id),
        archived: !!target.deletedAt,
        hasCookies: !!bp.cookies?.length
      })
    }
    bundle.profiles.forEach((bp, i) => {
      const target = bp.originId ? this.profiles.findByOrigin(bp.originId) : null
      if (target && !claimed.has(target.id)) add(i, 'id', target)
    })
    const matched = new Set(out.map((c) => c.index))
    bundle.profiles.forEach((bp, i) => {
      if (matched.has(i)) return
      const targets = this.profiles.findUnlinkedByName(bp.name.trim()).filter((p) => !claimed.has(p.id))
      if (targets.length === 1 && this.countName(bundle, bp.name) === 1) add(i, 'name', targets[0])
    })
    return out.sort((a, b) => a.index - b.index)
  }

  private countName(bundle: ProfileBundle, name: string): number {
    return bundle.profiles.filter((p) => p.name.trim() === name.trim()).length
  }

  /**
   * Nhập bundle. Mỗi mục trong `conflicts` phải có lựa chọn trong `actions`; mục khác được tạo mới.
   * Best-effort: mỗi profile một transaction, lỗi profile nào thì chỉ profile đó thất bại.
   */
  import(
    bundle: ProfileBundle,
    actions: Record<number, ImportAction> = {},
    conflicts: ImportConflict[] = this.conflicts(bundle)
  ): ProfileImportResult {
    if (conflicts.some((c) => !actions[c.index])) throw new IsolaError('INVALID_INPUT', 'Chưa chọn cách xử lý profile trùng')
    const byIndex = new Map(conflicts.map((c) => [c.index, c]))
    // Tính trước khi ghi, để profile vừa tạo trong lô này không bị coi là trùng tên có sẵn.
    const ambiguous = new Set(bundle.profiles.filter((bp, i) => !byIndex.has(i) && this.profiles.findUnlinkedByName(bp.name.trim()).length > 0))
    const items = bundle.profiles.map((bp, i): ImportItem => {
      const conflict = byIndex.get(i)
      const action = conflict ? actions[i] : 'create'
      if (action === 'skip') return { name: conflict!.targetName, outcome: 'skipped', notes: [] }
      try {
        return this.db.transaction(() =>
          action === 'update'
            ? this.updateOne(bp, conflict!)
            : this.createOne(bp, ambiguous.has(bp) ? ['NAME_AMBIGUOUS'] : [])
        )()
      } catch (err) {
        return { name: bp.name || '(không tên)', outcome: 'failed', notes: [failureText(err)] }
      }
    })
    return { items }
  }

  /**
   * Nhập profile từ CSV: mỗi dòng một profile, fingerprint sinh mới.
   * Cột (không phân biệt hoa/thường, có alias VI): name/tên, group/nhóm, tags, platform/nền tảng,
   * username, notes/ghi chú, proxy, starturls/url, lab. Lỗi dòng nào ghi cảnh báo, không chặn cả lô.
   */
  importCsv(text: string): ProfileImportResult {
    return this.importRows(parseCsv(text))
  }

  /** Nhập từ file Excel .xlsx (cùng cột như CSV). */
  importXlsx(buf: Buffer): ProfileImportResult {
    return this.importRows(parseXlsx(buf))
  }

  private importRows(rows: Record<string, string>[]): ProfileImportResult {
    const items: ImportItem[] = []
    const pick = (r: Record<string, string>, ...keys: string[]) => {
      for (const k of keys) if (r[k] != null && r[k] !== '') return r[k]
      return ''
    }
    rows.forEach((r, i) => {
      const name = pick(r, 'name', 'tên', 'ten', 't-n')
      const label = name || `dòng ${i + 2}`
      try {
        if (!name) throw new IsolaError('INVALID_INPUT', 'thiếu tên')
        const groupName = pick(r, 'group', 'nhóm', 'nhom')
        const proxyLine = pick(r, 'proxy')
        let proxyId: string | null = null
        if (proxyLine) {
          let input
          try {
            input = parseProxyLine(proxyLine, 'http')
          } catch (e) {
            throw new IsolaError('INVALID_INPUT', e instanceof ProxyParseError ? `proxy: ${e.message}` : 'proxy không đọc được')
          }
          proxyId =
            this.proxies.findByEndpoint(input.type, input.host, input.port, input.username ?? null) ??
            this.proxies.create(input).id
        }
        const lab = proxyId ? parseBool(pick(r, 'lab')) : true // không proxy ⇒ lab để mở được bằng IP máy
        const created = this.profiles.create({
          name: this.profiles.uniqueName(name),
          groupId: groupName ? this.resolveGroup(groupName) : null,
          proxyId,
          tags: splitMulti(pick(r, 'tags', 'tag')),
          startUrls: splitMulti(pick(r, 'starturls', 'url', 'urls')).filter((u) => /^https?:\/\//i.test(u)),
          username: pick(r, 'username', 'user') || null,
          notes: pick(r, 'notes', 'ghi chú', 'ghichu') || null,
          platform: pick(r, 'platform', 'nền tảng', 'nentang') || null,
          lab
        })
        audit(this.db, 'profile_import', created.id, { source: 'csv', hasProxy: !!proxyId })
        items.push({ name: created.name, outcome: 'created', notes: [] })
      } catch (err) {
        items.push({ name: label, outcome: 'failed', notes: [failureText(err)] })
      }
    })
    return { items }
  }

  /** Tạo profile; nếu seed không hợp với máy này thì sinh seed mới và ghi chú lại. */
  private createOne(bp: BundledProfile, notes: string[]): ImportItem {
    const proxyId = bp.proxy ? this.resolveProxy(bp.proxy) : null
    const base = {
      name: this.profiles.uniqueName(bp.name.trim() || 'Profile'),
      groupId: bp.groupName ? this.resolveGroup(bp.groupName) : null,
      proxyId,
      tags: bp.tags,
      startUrls: bp.startUrls,
      username: bp.username,
      notes: bp.notes,
      platform: bp.platform,
      lab: bp.lab,
      ...importedBrowser(bp, null, notes),
      kernel: bp.kernel
    }
    let created: { id: string; name: string }
    try {
      created = this.profiles.create({ ...base, fingerprint: bp.fingerprint as never })
    } catch (err) {
      // Seed của máy khác (OS/GPU lệch) không qua kiểm: dựng lại với fingerprint mới.
      if (!(err instanceof IsolaError && (err.code === 'SEED_INVALID' || err.code === 'KERNEL_UNKNOWN'))) throw err
      notes.push('FINGERPRINT_REGENERATED')
      const { kernel, ...rest } = base
      created = this.profiles.create(err.code === 'KERNEL_UNKNOWN' ? rest : base)
    }
    // Mã đã thuộc profile khác (người dùng chọn "Tạo mới") thì bản này là profile độc lập, có mã riêng.
    if (bp.originId && !this.profiles.findByOrigin(bp.originId)) this.profiles.setOrigin(created.id, bp.originId)
    if (bp.cookies?.length) this.cookies.stage(created.id, bp.cookies)
    audit(this.db, 'profile_import', created.id, { cookies: bp.cookies?.length ?? 0, hasProxy: !!proxyId })
    return { name: created.name, outcome: 'created', notes }
  }

  /** Thay cấu hình, proxy và cookie của profile đã có bằng bản trong file. Dữ liệu trình duyệt khác giữ nguyên. */
  private updateOne(bp: BundledProfile, conflict: ImportConflict): ImportItem {
    const id = conflict.targetId
    if (this.launcher.isBusy(id)) throw new IsolaError('PROFILE_RUNNING')
    const notes: string[] = []
    const current = this.profiles.get(id)
    if (current.deletedAt) {
      this.profiles.restore(id)
      notes.push('RESTORED')
    }
    const proxyId = bp.proxy ? this.resolveProxy(bp.proxy) : null
    if (proxyId && bp.proxy!.password && this.proxies.exportConfig(proxyId).password !== bp.proxy!.password) {
      this.proxies.update(proxyId, { password: bp.proxy!.password })
      notes.push('PROXY_PASSWORD_UPDATED')
    }
    if (!this.profiles.adoptFingerprint(id, bp.kernel, bp.fingerprint as never)) notes.push('FINGERPRINT_KEPT')
    const updated = this.profiles.update(id, {
      name: bp.name.trim() || conflict.targetName,
      groupId: bp.groupName ? this.resolveGroup(bp.groupName) : null,
      proxyId,
      tags: bp.tags,
      startUrls: bp.startUrls,
      username: bp.username,
      notes: bp.notes,
      platform: bp.platform,
      lab: bp.lab,
      ...importedBrowser(bp, current.launchArgs, notes)
    })
    // Khớp theo tên và người dùng đã xác nhận: gắn mã để lần sau nhận ra chắc chắn.
    if (bp.originId && !this.profiles.findByOrigin(bp.originId)) this.profiles.setOrigin(id, bp.originId)
    if (bp.cookies?.length) this.cookies.stage(id, bp.cookies)
    else notes.push('COOKIES_KEPT')
    audit(this.db, 'profile_import', id, { updated: true, cookies: bp.cookies?.length ?? 0, hasProxy: !!proxyId })
    return { name: updated.name, outcome: 'updated', notes }
  }

  private resolveGroup(groupName: string): string {
    const found = this.profiles.listGroups().find((g) => g.name.toLowerCase() === groupName.trim().toLowerCase())
    return found ? found.id : this.profiles.createGroup(groupName).id
  }

  private resolveProxy(proxy: BundledProxy): string {
    const existing = this.proxies.findByEndpoint(proxy.type, proxy.host, proxy.port, proxy.username ?? null)
    if (existing) return existing
    return this.proxies.create({
      label: proxy.label,
      type: proxy.type,
      host: proxy.host,
      port: proxy.port,
      username: proxy.username,
      password: proxy.password
    }).id
  }
}
