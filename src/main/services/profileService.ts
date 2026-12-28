import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type {
  ActivityEntry,
  BulkCreateInput,
  BulkCreateResult,
  CloneOptions,
  Group,
  Profile,
  ProfileFilter,
  ProfileFingerprint,
  ProfileInput,
  ProfilePatch,
  Seed,
  Tag
} from '../../shared/types'
import type { Db } from '../db'
import { detectHostOs, type HostInfo } from '../engine/catalog'
import { DEFAULT_KERNEL_ID, findSupportedKernel, type SupportedKernel } from '../engine/kernels'
import { buildUserAgent, generateSeed, SeedError, validateSeed } from '../engine/seed'
import { IsolaError } from '../errors'
import { paths } from '../paths'
import { audit } from './audit'

const PURGE_AFTER_MS = 7 * 24 * 60 * 60 * 1000

type ProfileRow = {
  id: string
  serial: number
  name: string
  group_id: string | null
  group_name: string | null
  start_urls: string
  username: string | null
  status: Profile['status']
  kernel: string
  proxy_id: string | null
  proxy_host: string | null
  proxy_label: string | null
  proxy_type: string | null
  proxy_ip: string | null
  proxy_country: string | null
  proxy_error: string | null
  platform_label: string | null
  last_opened_at: string | null
  fingerprint_id: string
  seed_json: string
  catalog_id: string
  lab: number
  geo_mode: string | null
  geo_lat: number | null
  geo_lng: number | null
  webgpu_mode: string | null
  launch_args: string | null
  hw_accel: string | null
  notes: string | null
  deleted_at: string | null
  created_at: string
  updated_at: string
}

const SELECT_PROFILE = `
  SELECT p.id, p.serial, p.name, p.group_id, g.name AS group_name, p.start_urls, p.username,
         p.status, p.kernel, p.proxy_id, x.host AS proxy_host, x.label AS proxy_label, x.type AS proxy_type,
         x.last_check_ip AS proxy_ip, x.last_check_country AS proxy_country, x.last_check_error AS proxy_error,
         p.platform_label, p.lab, p.geo_mode, p.geo_lat, p.geo_lng, p.webgpu_mode, p.launch_args, p.hw_accel, p.notes, p.deleted_at, p.created_at, p.updated_at,
         p.fingerprint_id, f.seed_json, f.catalog_id,
         (SELECT MAX(a.at) FROM audit_log a WHERE a.profile_id = p.id AND a.action = 'open') AS last_opened_at
  FROM profiles p
  JOIN fingerprints f ON f.id = p.fingerprint_id
  LEFT JOIN groups g ON g.id = p.group_id
  LEFT JOIN proxies x ON x.id = p.proxy_id`

function now(): string {
  return new Date().toISOString()
}

/** Chuẩn hóa cờ khởi động người dùng nhập: cắt khoảng trắng thừa, rỗng → null. Lưu nguyên văn. */
function normalizeLaunchArgs(v: string | null | undefined): string | null {
  const t = (v ?? '').trim()
  return t ? t : null
}

/**
 * Chuẩn hoá geolocation: mode hợp lệ (mặc định 'auto'); toạ độ chỉ giữ khi mode='custom' và nằm
 * trong khoảng hợp lệ (lat ±90, lng ±180), ngoài ra null. DB lưu NULL cho mode 'auto' (gọn + tương thích cũ).
 */
function normalizeGeo(input: { geoMode?: string | null; geoLat?: number | null; geoLng?: number | null }): {
  mode: string | null
  lat: number | null
  lng: number | null
} {
  const mode = input.geoMode === 'custom' || input.geoMode === 'block' ? input.geoMode : 'auto'
  if (mode !== 'custom') return { mode: mode === 'auto' ? null : mode, lat: null, lng: null }
  const lat = typeof input.geoLat === 'number' && Number.isFinite(input.geoLat) && Math.abs(input.geoLat) <= 90 ? input.geoLat : null
  const lng = typeof input.geoLng === 'number' && Number.isFinite(input.geoLng) && Math.abs(input.geoLng) <= 180 ? input.geoLng : null
  return { mode: 'custom', lat, lng }
}

/** Chuẩn hoá chế độ WebGPU; DB lưu NULL cho 'match' (mặc định, tương thích cũ). */
function normalizeWebgpu(mode: string | null | undefined): string | null {
  return mode === 'real' || mode === 'off' ? mode : null
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === 'SQLITE_CONSTRAINT_UNIQUE'
}

export interface ProfileServiceOptions {
  /** OS và hãng GPU của máy, để chỉ sinh seed từ thiết bị hợp với máy. */
  host?: HostInfo
}

export class ProfileService {
  readonly host: HostInfo

  constructor(
    private readonly db: Db,
    private readonly dataRoot: string,
    options: ProfileServiceOptions = {}
  ) {
    this.host = options.host ?? { os: detectHostOs(), gpuVendor: null }
  }

  // ---------- profiles ----------

  list(filter: ProfileFilter = {}): Profile[] {
    const where: string[] = [filter.archived ? 'p.deleted_at IS NOT NULL' : 'p.deleted_at IS NULL']
    const args: unknown[] = []
    if (filter.groupId) {
      where.push('p.group_id = ?')
      args.push(filter.groupId)
    }
    if (filter.tagId) {
      where.push('EXISTS (SELECT 1 FROM profile_tags pt WHERE pt.profile_id = p.id AND pt.tag_id = ?)')
      args.push(filter.tagId)
    }
    if (filter.search?.trim()) {
      where.push('p.name LIKE ?')
      args.push(`%${filter.search.trim()}%`)
    }
    const rows = this.db
      .prepare(`${SELECT_PROFILE} WHERE ${where.join(' AND ')} ORDER BY p.serial DESC`)
      .all(...args) as ProfileRow[]
    return this.withTags(rows)
  }

  get(id: string): Profile {
    const row = this.db.prepare(`${SELECT_PROFILE} WHERE p.id = ?`).get(id) as ProfileRow | undefined
    if (!row) throw new IsolaError('NOT_FOUND', `Không có profile ${id}`)
    return this.withTags([row])[0]
  }

  create(input: ProfileInput): Profile {
    const kernel = input.kernel ?? DEFAULT_KERNEL_ID
    const kernelInfo = findSupportedKernel(kernel)
    if (!kernelInfo) throw new IsolaError('KERNEL_UNKNOWN')
    if (input.groupId) this.requireGroup(input.groupId)
    if (input.proxyId) this.requireProxy(input.proxyId)
    const fp = input.fingerprint ? this.checkFingerprint(input.fingerprint, kernelInfo) : generateSeed(this.host, kernelInfo)

    const id = randomUUID()
    const ts = now()
    const geo = normalizeGeo(input)
    try {
      this.db.transaction(() => {
        const { next } = this.db.prepare('SELECT COALESCE(MAX(serial), 0) + 1 AS next FROM profiles').get() as {
          next: number
        }
        const fingerprintId = randomUUID()
        this.db
          .prepare('INSERT INTO fingerprints (id, seed_json, catalog_id, created_at) VALUES (?, ?, ?, ?)')
          .run(fingerprintId, JSON.stringify(fp.seed), fp.catalogId, ts)
        this.db
          .prepare(
            `INSERT INTO profiles (id, serial, name, group_id, proxy_id, start_urls, username, kernel, fingerprint_id, lab, geo_mode, geo_lat, geo_lng, webgpu_mode, launch_args, hw_accel, notes, platform_label, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            next,
            input.name.trim(),
            input.groupId ?? null,
            input.proxyId ?? null,
            JSON.stringify(input.startUrls ?? []),
            input.username ?? null,
            kernel,
            fingerprintId,
            input.lab ? 1 : 0,
            geo.mode,
            geo.lat,
            geo.lng,
            normalizeWebgpu(input.webgpuMode),
            normalizeLaunchArgs(input.launchArgs),
            input.hwAccel === 'off' ? 'off' : null,
            input.notes ?? null,
            input.platform?.trim() || null,
            ts,
            ts
          )
        this.setTags(id, input.tags ?? [])
        audit(this.db, 'create', id, { serial: next, kernel, proxyId: input.proxyId ?? null, catalogId: fp.catalogId })
      })()
    } catch (err) {
      if (isUniqueViolation(err)) throw new IsolaError('NAME_TAKEN', `Tên "${input.name}" đã có`)
      throw err
    }
    return this.get(id)
  }

  /** Nhân bản: chép thông tin, sinh seed MỚI mỗi bản, KHÔNG chép user-data. Cookie do IPC chép (tùy chọn). */
  clone(id: string, opts: CloneOptions): Profile[] {
    const src = this.get(id)
    if (src.deletedAt) throw new IsolaError('ARCHIVED')
    const count = Math.max(1, Math.min(Math.floor(opts.count) || 1, 500))
    const out: Profile[] = []
    for (let i = 0; i < count; i++) {
      out.push(
        this.create({
          name: opts.copyName ? src.name : this.uniqueName(`${src.name} (bản sao)`),
          groupId: opts.groupId !== undefined ? opts.groupId : src.groupId,
          proxyId: opts.copyProxy ? src.proxyId : null,
          tags: src.tags.map((t) => t.name),
          startUrls: src.startUrls,
          username: src.username,
          notes: src.notes,
          platform: src.platform,
          // Không chép proxy → bắt buộc là profile lab (mở được khi chưa gán proxy).
          lab: opts.copyProxy ? src.lab : true,
          geoMode: src.geoMode,
          geoLat: src.geoLat,
          geoLng: src.geoLng,
          webgpuMode: src.webgpuMode,
          launchArgs: src.launchArgs,
          hwAccel: src.hwAccel,
          kernel: src.kernel
        })
      )
    }
    return out
  }

  /** Tạo nhiều profile theo mẫu tên, gán proxy xoay vòng. Best-effort: lỗi dòng nào trả về dòng đó. */
  createMany(input: BulkCreateInput): BulkCreateResult {
    const start = input.startIndex ?? 1
    const proxyIds = input.proxyIds ?? []
    const errors: BulkCreateResult['errors'] = []
    let created = 0
    for (let i = 0; i < input.count; i++) {
      const n = start + i
      const base = (input.namePattern.includes('{n}') ? input.namePattern.split('{n}').join(String(n)) : `${input.namePattern} ${n}`).trim()
      const name = this.uniqueName(base || `Profile ${n}`)
      try {
        this.create({
          name,
          groupId: input.groupId ?? null,
          proxyId: proxyIds.length ? proxyIds[i % proxyIds.length] : null,
          platform: input.platform ?? null,
          tags: input.tags,
          startUrls: input.startUrls,
          lab: input.lab
        })
        created++
      } catch (err) {
        errors.push({ index: n, name, reason: err instanceof IsolaError ? err.code : String(err) })
      }
    }
    return { created, errors }
  }

  /** Tên profile cho phép trùng; hàm này chỉ để tự đặt tên khác khi nhân bản/tạo loạt (thêm hậu tố số). */
  uniqueName(base: string): string {
    const exists = (name: string) => !!this.db.prepare('SELECT 1 FROM profiles WHERE name = ?').get(name)
    if (!exists(base)) return base
    for (let i = 2; i < 100000; i++) {
      const candidate = `${base} ${i}`
      if (!exists(candidate)) return candidate
    }
    return `${base} ${randomUUID().slice(0, 8)}`
  }

  update(id: string, patch: ProfilePatch): Profile {
    const current = this.get(id)
    if (current.deletedAt) throw new IsolaError('ARCHIVED')
    if (patch.groupId) this.requireGroup(patch.groupId)
    if (patch.proxyId) this.requireProxy(patch.proxyId)
    const proxyChanged = patch.proxyId !== undefined && patch.proxyId !== current.proxyId
    if (proxyChanged && current.status === 'running') throw new IsolaError('PROFILE_RUNNING')

    const sets: string[] = []
    const args: unknown[] = []
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`)
      args.push(value)
    }
    if (patch.name !== undefined) set('name', patch.name.trim())
    if (patch.groupId !== undefined) set('group_id', patch.groupId)
    if (proxyChanged) set('proxy_id', patch.proxyId)
    if (patch.startUrls !== undefined) set('start_urls', JSON.stringify(patch.startUrls))
    if (patch.username !== undefined) set('username', patch.username)
    if (patch.notes !== undefined) set('notes', patch.notes)
    if (patch.platform !== undefined) set('platform_label', patch.platform?.trim() || null)
    if (patch.lab !== undefined) set('lab', patch.lab ? 1 : 0)
    if (patch.geoMode !== undefined || patch.geoLat !== undefined || patch.geoLng !== undefined) {
      const geo = normalizeGeo({
        geoMode: patch.geoMode !== undefined ? patch.geoMode : current.geoMode,
        geoLat: patch.geoLat !== undefined ? patch.geoLat : current.geoLat,
        geoLng: patch.geoLng !== undefined ? patch.geoLng : current.geoLng
      })
      set('geo_mode', geo.mode)
      set('geo_lat', geo.lat)
      set('geo_lng', geo.lng)
    }
    if (patch.webgpuMode !== undefined) set('webgpu_mode', normalizeWebgpu(patch.webgpuMode))
    if (patch.launchArgs !== undefined) set('launch_args', normalizeLaunchArgs(patch.launchArgs))
    if (patch.hwAccel !== undefined) set('hw_accel', patch.hwAccel === 'off' ? 'off' : null)
    set('updated_at', now())

    try {
      this.db.transaction(() => {
        this.db.prepare(`UPDATE profiles SET ${sets.join(', ')} WHERE id = ?`).run(...args, id)
        if (patch.tags !== undefined) this.setTags(id, patch.tags)
        if (proxyChanged) audit(this.db, 'proxy_change', id, { from: current.proxyId, to: patch.proxyId })
      })()
    } catch (err) {
      if (isUniqueViolation(err)) throw new IsolaError('NAME_TAKEN', `Tên "${patch.name}" đã có`)
      throw err
    }
    return this.get(id)
  }

  /** Mã nhận dạng đi theo profile qua file .isola (xem migration 011). */
  originId(id: string): string {
    const row = this.db.prepare('SELECT COALESCE(origin_id, id) AS origin FROM profiles WHERE id = ?').get(id) as
      | { origin: string }
      | undefined
    if (!row) throw new IsolaError('NOT_FOUND', `Không có profile ${id}`)
    return row.origin
  }

  /** Profile (kể cả trong thùng rác) mang mã nhận dạng này, null nếu chưa có trên máy. */
  findByOrigin(originId: string): Profile | null {
    const row = this.db.prepare('SELECT id FROM profiles WHERE COALESCE(origin_id, id) = ?').get(originId) as
      | { id: string }
      | undefined
    return row ? this.get(row.id) : null
  }

  /** Profile đang dùng có đúng tên này mà chưa gắn với mã của máy khác. */
  findUnlinkedByName(name: string): Profile[] {
    const rows = this.db
      .prepare('SELECT id FROM profiles WHERE name = ? AND deleted_at IS NULL AND origin_id IS NULL')
      .all(name) as { id: string }[]
    return rows.map((r) => this.get(r.id))
  }

  setOrigin(id: string, originId: string): void {
    this.db.prepare('UPDATE profiles SET origin_id = ? WHERE id = ?').run(originId, id)
  }

  /**
   * Nhận kernel + fingerprint từ file nhập. Trả false và giữ nguyên bản trên máy nếu không hợp với máy này
   * hoặc kernel cũ hơn (Chrome không mở an toàn được user-data của bản mới hơn).
   */
  adoptFingerprint(id: string, kernelId: string, fp: ProfileFingerprint): boolean {
    const p = this.get(id)
    const kernel = findSupportedKernel(kernelId)
    if (!kernel || kernel.major < (findSupportedKernel(p.kernel)?.major ?? 0)) return false
    let checked: ProfileFingerprint
    try {
      checked = this.checkFingerprint(fp, kernel)
    } catch (err) {
      if (err instanceof IsolaError && err.code === 'SEED_INVALID') return false
      throw err
    }
    if (p.kernel === kernel.id && isDeepStrictEqual(p.fingerprint, checked)) return true
    this.db.transaction(() => {
      this.db
        .prepare('UPDATE fingerprints SET seed_json = ?, catalog_id = ? WHERE id = (SELECT fingerprint_id FROM profiles WHERE id = ?)')
        .run(JSON.stringify(checked.seed), checked.catalogId, id)
      this.db.prepare('UPDATE profiles SET kernel = ?, updated_at = ? WHERE id = ?').run(kernel.id, now(), id)
      audit(this.db, 'seed_rotate', id, { reason: 'import', catalogId: checked.catalogId })
    })()
    return true
  }

  archive(id: string): void {
    const p = this.get(id)
    if (p.deletedAt) return
    if (p.status === 'running') throw new IsolaError('PROFILE_RUNNING')
    const ts = now()
    this.db.transaction(() => {
      this.db
        .prepare("UPDATE profiles SET deleted_at = ?, status = 'archived', updated_at = ? WHERE id = ?")
        .run(ts, ts, id)
      audit(this.db, 'archive', id)
    })()
  }

  restore(id: string): void {
    const p = this.get(id)
    if (!p.deletedAt) throw new IsolaError('NOT_ARCHIVED')
    this.db
      .prepare("UPDATE profiles SET deleted_at = NULL, status = 'idle', updated_at = ? WHERE id = ?")
      .run(now(), id)
  }

  /** Xóa hẳn profile và thư mục user-data. Chỉ khi đã lưu trữ quá 7 ngày hoặc người dùng xác nhận. */
  purge(id: string, confirmed: boolean): void {
    const p = this.get(id)
    if (!p.deletedAt) throw new IsolaError('NOT_ARCHIVED')
    if (!confirmed && Date.now() - Date.parse(p.deletedAt) < PURGE_AFTER_MS) throw new IsolaError('PURGE_TOO_EARLY')

    const { fingerprint_id } = this.db.prepare('SELECT fingerprint_id FROM profiles WHERE id = ?').get(id) as {
      fingerprint_id: string
    }
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM profile_tags WHERE profile_id = ?').run(id)
      this.db.prepare('DELETE FROM cookies_import WHERE profile_id = ?').run(id)
      this.db.prepare('DELETE FROM cookies_backup WHERE profile_id = ?').run(id)
      this.db.prepare('DELETE FROM profile_ext_keys WHERE profile_id = ?').run(id)
      this.db.prepare("DELETE FROM extension_targets WHERE kind = 'profile' AND target_id = ?").run(id)
      this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id)
      this.db.prepare('DELETE FROM fingerprints WHERE id = ?').run(fingerprint_id)
      audit(this.db, 'purge', id, { serial: p.serial })
    })()
    rmSync(paths.profile(this.dataRoot, id), { recursive: true, force: true })
  }

  /**
   * Seed của profile. Profile tạo trước Phase 4 còn seed giữ chỗ (version 0) thì sinh bù một lần
   * và ghi audit seed_rotate; từ đó seed cố định.
   */
  getFingerprint(id: string): ProfileFingerprint {
    const row = this.db
      .prepare('SELECT f.id, f.seed_json, f.catalog_id, p.kernel FROM profiles p JOIN fingerprints f ON f.id = p.fingerprint_id WHERE p.id = ?')
      .get(id) as { id: string; seed_json: string; catalog_id: string; kernel: string } | undefined
    if (!row) throw new IsolaError('NOT_FOUND', `Không có profile ${id}`)
    const seed = JSON.parse(row.seed_json) as Seed | { version: 0 }
    if (seed.version === 1) return { catalogId: row.catalog_id, seed }

    const kernel = findSupportedKernel(row.kernel)
    if (!kernel) throw new IsolaError('KERNEL_UNKNOWN')
    const fp = generateSeed(this.host, kernel)
    this.db.transaction(() => {
      this.db.prepare('UPDATE fingerprints SET seed_json = ?, catalog_id = ? WHERE id = ?').run(JSON.stringify(fp.seed), fp.catalogId, row.id)
      audit(this.db, 'seed_rotate', id, { reason: 'backfill', catalogId: fp.catalogId })
    })()
    return fp
  }

  /** Đổi fingerprint có chủ đích (rotateSeed). Seed phải hợp lệ theo catalog; profile phải đang đóng. */
  setFingerprint(id: string, fp: ProfileFingerprint): Profile {
    const p = this.get(id)
    if (p.deletedAt) throw new IsolaError('ARCHIVED')
    if (p.status === 'running') throw new IsolaError('PROFILE_RUNNING')
    const kernel = findSupportedKernel(p.kernel)
    if (!kernel) throw new IsolaError('KERNEL_UNKNOWN')
    const checked = this.checkFingerprint(fp, kernel)
    const { fingerprint_id } = this.db.prepare('SELECT fingerprint_id FROM profiles WHERE id = ?').get(id) as { fingerprint_id: string }
    this.db.transaction(() => {
      this.db
        .prepare('UPDATE fingerprints SET seed_json = ?, catalog_id = ? WHERE id = ?')
        .run(JSON.stringify(checked.seed), checked.catalogId, fingerprint_id)
      this.db.prepare('UPDATE profiles SET updated_at = ? WHERE id = ?').run(now(), id)
      audit(this.db, 'seed_rotate', id, { catalogId: checked.catalogId })
    })()
    return this.get(id)
  }

  /**
   * Nâng kernel: đổi profile sang kernel major cao hơn, GIỮ NGUYÊN thiết bị (catalog/GPU/màn hình).
   * Chỉ đổi chromeMajor + userAgent trong seed; brand UA-CH sinh lại từ kernel lúc launch.
   * Profile phải đang đóng, kernel đích phải mới hơn kernel hiện tại.
   */
  upgradeKernel(id: string, kernelId: string): Profile {
    const p = this.get(id)
    if (p.deletedAt) throw new IsolaError('ARCHIVED')
    if (p.status === 'running') throw new IsolaError('PROFILE_RUNNING')
    const target = findSupportedKernel(kernelId)
    if (!target) throw new IsolaError('KERNEL_UNKNOWN')
    const curMajor = findSupportedKernel(p.kernel)?.major ?? 0
    if (target.major <= curMajor) throw new IsolaError('KERNEL_NOT_NEWER', `Kernel ${target.major} không mới hơn ${curMajor}`)

    const fp = this.getFingerprint(id) // đảm bảo seed v1 (sinh bù nếu còn giữ chỗ)
    const seed: Seed = { ...fp.seed, chromeMajor: target.major, userAgent: buildUserAgent(fp.seed.os, target.major) }
    const checked = this.checkFingerprint({ catalogId: fp.catalogId, seed }, target)
    const { fingerprint_id } = this.db.prepare('SELECT fingerprint_id FROM profiles WHERE id = ?').get(id) as { fingerprint_id: string }
    this.db.transaction(() => {
      this.db.prepare('UPDATE fingerprints SET seed_json = ? WHERE id = ?').run(JSON.stringify(checked.seed), fingerprint_id)
      this.db.prepare('UPDATE profiles SET kernel = ?, updated_at = ? WHERE id = ?').run(target.id, now(), id)
      audit(this.db, 'kernel_upgrade', id, { from: curMajor, to: target.major })
    })()
    return this.get(id)
  }

  private checkFingerprint(fp: ProfileFingerprint, kernel: SupportedKernel): ProfileFingerprint {
    try {
      const seed = validateSeed(fp.catalogId, fp.seed, this.host)
      if (seed.chromeMajor !== kernel.major) throw new SeedError('kernel lệch catalog')
      return { catalogId: fp.catalogId, seed }
    } catch (err) {
      if (err instanceof SeedError) throw new IsolaError('SEED_INVALID', err.message)
      throw err
    }
  }

  setStatus(id: string, status: 'idle' | 'running'): void {
    this.db
      .prepare('UPDATE profiles SET status = ? WHERE id = ? AND deleted_at IS NULL')
      .run(status, id)
  }

  /** Lúc app khởi động không có process nào đang chạy, mọi `running` còn sót là do crash. */
  resetStaleRunning(): number {
    return this.db.prepare("UPDATE profiles SET status = 'idle' WHERE status = 'running'").run().changes
  }

  /**
   * Lúc khởi động (chưa profile nào chạy): xóa thư mục profile trên đĩa không còn trong DB
   * (mồ côi do test cũ hoặc reset DB). Chỉ đụng thư mục tên dạng UUID, giữ cả profile đã lưu trữ.
   * Trả số thư mục đã xóa.
   */
  cleanupOrphans(): number {
    const root = join(this.dataRoot, 'profiles')
    if (!existsSync(root)) return 0
    const known = new Set((this.db.prepare('SELECT id FROM profiles').all() as { id: string }[]).map((r) => r.id))
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    let removed = 0
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isUuid.test(entry.name) || known.has(entry.name)) continue
      // Dọn dẹp không bao giờ được làm kẹt khởi động: thư mục khóa/không xóa được thì bỏ qua.
      try {
        rmSync(join(root, entry.name), { recursive: true, force: true })
        removed++
      } catch {
        /* để lần khởi động sau dọn tiếp */
      }
    }
    return removed
  }

  /** Nhật ký hoạt động (audit_log) mới nhất trước, kèm tên/số profile (null nếu đã xóa hẳn). */
  listActivity(limit = 300): ActivityEntry[] {
    const rows = this.db
      .prepare(
        `SELECT a.at, a.action, a.profile_id, a.detail, p.name AS profile_name, p.serial
         FROM audit_log a LEFT JOIN profiles p ON p.id = a.profile_id
         ORDER BY a.at DESC, a.rowid DESC LIMIT ?`
      )
      .all(limit) as { at: string; action: string; profile_id: string | null; detail: string; profile_name: string | null; serial: number | null }[]
    return rows.map((r) => ({
      at: r.at,
      action: r.action,
      profileId: r.profile_id,
      profileName: r.profile_name,
      serial: r.serial,
      detail: r.detail
    }))
  }

  // ---------- groups ----------

  listGroups(): Group[] {
    const rows = this.db
      .prepare(
        `SELECT g.id, g.name, g.created_at,
                (SELECT COUNT(*) FROM profiles p WHERE p.group_id = g.id AND p.deleted_at IS NULL) AS cnt
         FROM groups g ORDER BY g.name COLLATE NOCASE`
      )
      .all() as { id: string; name: string; created_at: string; cnt: number }[]
    return rows.map((r) => ({ id: r.id, name: r.name, profileCount: r.cnt, createdAt: r.created_at }))
  }

  createGroup(name: string): Group {
    const id = randomUUID()
    const ts = now()
    try {
      this.db.prepare('INSERT INTO groups (id, name, created_at) VALUES (?, ?, ?)').run(id, name.trim(), ts)
    } catch (err) {
      if (isUniqueViolation(err)) throw new IsolaError('NAME_TAKEN', `Nhóm "${name}" đã có`)
      throw err
    }
    return { id, name: name.trim(), profileCount: 0, createdAt: ts }
  }

  renameGroup(id: string, name: string): void {
    this.requireGroup(id)
    try {
      this.db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(name.trim(), id)
    } catch (err) {
      if (isUniqueViolation(err)) throw new IsolaError('NAME_TAKEN', `Nhóm "${name}" đã có`)
      throw err
    }
  }

  /** Xóa nhóm. Profile trong nhóm chuyển về "không nhóm", không bị xóa. */
  removeGroup(id: string): void {
    this.requireGroup(id)
    this.db.transaction(() => {
      this.db.prepare('UPDATE profiles SET group_id = NULL WHERE group_id = ?').run(id)
      this.db.prepare("DELETE FROM extension_targets WHERE kind = 'group' AND target_id = ?").run(id)
      this.db.prepare('DELETE FROM groups WHERE id = ?').run(id)
    })()
  }

  // ---------- tags ----------

  listTags(): Tag[] {
    return this.db.prepare('SELECT id, name FROM tags ORDER BY name COLLATE NOCASE').all() as Tag[]
  }

  // ---------- helpers ----------

  private requireGroup(id: string): void {
    if (!this.db.prepare('SELECT 1 FROM groups WHERE id = ?').get(id)) {
      throw new IsolaError('NOT_FOUND', `Không có nhóm ${id}`)
    }
  }

  private requireProxy(id: string): void {
    if (!this.db.prepare('SELECT 1 FROM proxies WHERE id = ?').get(id)) {
      throw new IsolaError('NOT_FOUND', `Không có proxy ${id}`)
    }
  }

  private setTags(profileId: string, names: string[]): void {
    const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))]
    this.db.prepare('DELETE FROM profile_tags WHERE profile_id = ?').run(profileId)
    const find = this.db.prepare('SELECT id FROM tags WHERE name = ?')
    const insertTag = this.db.prepare('INSERT INTO tags (id, name) VALUES (?, ?)')
    const link = this.db.prepare('INSERT INTO profile_tags (profile_id, tag_id) VALUES (?, ?)')
    for (const name of unique) {
      let tag = find.get(name) as { id: string } | undefined
      if (!tag) {
        tag = { id: randomUUID() }
        insertTag.run(tag.id, name)
      }
      link.run(profileId, tag.id)
    }
    // Tag không còn profile nào dùng thì xóa để danh sách lọc gọn.
    this.db.prepare('DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM profile_tags)').run()
  }

  private withTags(rows: ProfileRow[]): Profile[] {
    if (rows.length === 0) return []
    const tagRows = this.db
      .prepare(
        `SELECT pt.profile_id, t.id, t.name FROM profile_tags pt JOIN tags t ON t.id = pt.tag_id
         WHERE pt.profile_id IN (${rows.map(() => '?').join(',')}) ORDER BY t.name COLLATE NOCASE`
      )
      .all(...rows.map((r) => r.id)) as { profile_id: string; id: string; name: string }[]
    const tagsByProfile = new Map<string, Tag[]>()
    for (const t of tagRows) {
      const list = tagsByProfile.get(t.profile_id) ?? []
      list.push({ id: t.id, name: t.name })
      tagsByProfile.set(t.profile_id, list)
    }
    return rows.map((r) => ({
      id: r.id,
      serial: r.serial,
      name: r.name,
      groupId: r.group_id,
      groupName: r.group_name,
      tags: tagsByProfile.get(r.id) ?? [],
      startUrls: JSON.parse(r.start_urls),
      username: r.username,
      status: r.status,
      kernel: r.kernel,
      proxyId: r.proxy_id,
      proxyHost: r.proxy_host,
      proxy: r.proxy_id
        ? {
            label: r.proxy_label ?? '',
            type: r.proxy_type ?? '',
            host: r.proxy_host ?? '',
            ip: r.proxy_ip,
            country: r.proxy_country,
            error: r.proxy_error
          }
        : null,
      platform: r.platform_label,
      lastOpenedAt: r.last_opened_at,
      fingerprint: (() => {
        const seed = JSON.parse(r.seed_json) as Seed | { version: 0 }
        return seed.version === 1 ? { catalogId: r.catalog_id, seed } : null
      })(),
      lab: r.lab === 1,
      geoMode: r.geo_mode === 'custom' || r.geo_mode === 'block' ? r.geo_mode : 'auto',
      geoLat: r.geo_lat,
      geoLng: r.geo_lng,
      webgpuMode: r.webgpu_mode === 'real' || r.webgpu_mode === 'off' ? r.webgpu_mode : 'match',
      launchArgs: r.launch_args,
      hwAccel: (r.hw_accel as 'off' | null) ?? null,
      notes: r.notes,
      deletedAt: r.deleted_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }))
  }
}
