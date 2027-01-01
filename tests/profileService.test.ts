import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/main/db'
import { DEFAULT_KERNEL_ID, MODERN_GREASE, setSystemKernel } from '../src/main/engine/kernels'
import { paths } from '../src/main/paths'
import { ProfileService } from '../src/main/services/profileService'

let dataRoot: string
let db: Db
let svc: ProfileService

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-ps-'))
  db = openDatabase(join(dataRoot, 'isola.db'))
  svc = new ProfileService(db, dataRoot)
})

afterEach(() => {
  db.close()
  rmSync(dataRoot, { recursive: true, force: true })
})

const actions = (id: string) =>
  db
    .prepare('SELECT action FROM audit_log WHERE profile_id = ? ORDER BY at, rowid')
    .all(id)
    .map((r: any) => r.action)

describe('profileService', () => {
  it('serial tăng dần, cho phép đặt trùng tên profile', () => {
    const a = svc.create({ name: 'A' })
    const b = svc.create({ name: 'B' })
    expect([a.serial, b.serial]).toEqual([1, 2])
    // Tên trùng được chấp nhận: tạo thêm 'A' nữa không lỗi, serial vẫn tăng, là profile riêng.
    const a2 = svc.create({ name: 'A' })
    expect(a2.serial).toBe(3)
    expect(a2.id).not.toBe(a.id)
    expect(svc.list().filter((p) => p.name === 'A')).toHaveLength(2)
    expect(actions(a.id)).toEqual(['create'])
  })

  it('listActivity: mới nhất trước, kèm tên/số profile', () => {
    const a = svc.create({ name: 'Acc A' })
    svc.create({ name: 'Acc B' })
    const act = svc.listActivity()
    expect(act.length).toBe(2)
    expect(act[0]).toMatchObject({ action: 'create', profileName: 'Acc B' }) // mới nhất trước
    const forA = act.find((e) => e.profileId === a.id)!
    expect(forA).toMatchObject({ profileName: 'Acc A', serial: 1 })
  })

  it('tag: tạo theo tên, lọc theo tag, tag mồ côi bị dọn', () => {
    const a = svc.create({ name: 'A', tags: ['fb', 'khách 1', 'fb'] })
    svc.create({ name: 'B', tags: ['tiktok'] })
    expect(a.tags.map((t) => t.name)).toEqual(['fb', 'khách 1'])

    const fb = svc.listTags().find((t) => t.name === 'fb')!
    expect(svc.list({ tagId: fb.id }).map((p) => p.name)).toEqual(['A'])

    svc.update(a.id, { tags: ['fb'] })
    expect(svc.listTags().map((t) => t.name)).toEqual(['fb', 'tiktok'])
  })

  it('nhóm: lọc, đếm, xóa nhóm thì profile về không nhóm', () => {
    const g = svc.createGroup('Shop')
    const a = svc.create({ name: 'A', groupId: g.id })
    svc.create({ name: 'B' })
    expect(svc.list({ groupId: g.id }).map((p) => p.name)).toEqual(['A'])
    expect(svc.listGroups()[0].profileCount).toBe(1)
    expect(() => svc.createGroup('Shop')).toThrow(expect.objectContaining({ code: 'NAME_TAKEN' }))

    svc.removeGroup(g.id)
    expect(svc.get(a.id).groupId).toBeNull()
  })

  it('archive ẩn khỏi danh sách, purge cần xác nhận hoặc đủ 7 ngày, xóa user-data', () => {
    const a = svc.create({ name: 'A' })
    const dir = paths.userData(dataRoot, a.id)
    mkdirSync(dir, { recursive: true })

    svc.archive(a.id)
    expect(svc.list().map((p) => p.id)).not.toContain(a.id)
    expect(svc.list({ archived: true }).map((p) => p.id)).toContain(a.id)
    expect(() => svc.update(a.id, { name: 'X' })).toThrow(expect.objectContaining({ code: 'ARCHIVED' }))
    expect(() => svc.purge(a.id, false)).toThrow(expect.objectContaining({ code: 'PURGE_TOO_EARLY' }))

    svc.purge(a.id, true)
    expect(existsSync(dir)).toBe(false)
    expect(() => svc.get(a.id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }))
    expect(db.prepare('SELECT COUNT(*) AS n FROM fingerprints').get()).toEqual({ n: 0 })
    expect(actions(a.id)).toEqual(['create', 'archive', 'purge'])
  })

  it('purge tự được phép sau 7 ngày lưu trữ', () => {
    const a = svc.create({ name: 'A' })
    svc.archive(a.id)
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString()
    db.prepare('UPDATE profiles SET deleted_at = ? WHERE id = ?').run(eightDaysAgo, a.id)
    svc.purge(a.id, false)
    expect(svc.list({ archived: true })).toEqual([])
  })

  it('resetStaleRunning đưa profile kẹt running về idle', () => {
    const a = svc.create({ name: 'A' })
    svc.setStatus(a.id, 'running')
    expect(svc.resetStaleRunning()).toBe(1)
    expect(svc.get(a.id).status).toBe('idle')
  })
})

describe('profileService nhân bản & tạo hàng loạt (Phase 5)', () => {
  const addProxy = (label: string) => {
    const pid = randomUUID()
    db.prepare('INSERT INTO proxies (id, label, type, host, port, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      pid,
      label,
      'http',
      'h.example',
      80,
      'now'
    )
    return pid
  }

  it('clone: chép thông tin, tên "(bản sao)" duy nhất, seed mới, không chép cookie', () => {
    const g = svc.createGroup('G')
    const src = svc.create({
      name: 'Gốc',
      groupId: g.id,
      platform: 'facebook',
      tags: ['a', 'b'],
      startUrls: ['https://x.com'],
      notes: 'ghi chú',
      lab: true
    })
    const opts = { count: 1, copyName: false, copyCookies: false, copyProxy: false }
    const [c1] = svc.clone(src.id, opts)
    expect(c1.name).toBe('Gốc (bản sao)')
    expect(c1.id).not.toBe(src.id)
    expect(c1.serial).toBeGreaterThan(src.serial)
    expect(c1.groupId).toBe(g.id)
    expect(c1.platform).toBe('facebook')
    expect(c1.tags.map((t: { name: string }) => t.name).sort()).toEqual(['a', 'b'])
    expect(c1.startUrls).toEqual(['https://x.com'])
    expect(c1.lab).toBe(true)
    expect(c1.fingerprint).not.toBeNull()

    const fpOf = (id: string) => (db.prepare('SELECT fingerprint_id FROM profiles WHERE id = ?').get(id) as any).fingerprint_id
    expect(fpOf(c1.id)).not.toBe(fpOf(src.id))
    // không chép cookie import
    expect(db.prepare('SELECT COUNT(*) AS n FROM cookies_import').get()).toEqual({ n: 0 })

    const [c2] = svc.clone(src.id, opts)
    expect(c2.name).toBe('Gốc (bản sao) 2')

    // copyName + count: tạo nhiều bản trùng tên nguồn
    const many = svc.clone(src.id, { count: 3, copyName: true, copyCookies: false, copyProxy: false })
    expect(many).toHaveLength(3)
    expect(many.every((p) => p.name === 'Gốc')).toBe(true)
  })

  it('createMany: mẫu {n}, gán proxy xoay vòng, đếm đúng', () => {
    const p1 = addProxy('p1')
    const p2 = addProxy('p2')
    const g = svc.createGroup('Shop')
    const r = svc.createMany({ count: 5, namePattern: 'Shop {n}', groupId: g.id, platform: 'tiktok', proxyIds: [p1, p2], lab: true })
    expect(r.created).toBe(5)
    expect(r.errors).toEqual([])

    const list = svc.list().filter((p) => p.name.startsWith('Shop '))
    expect(list.map((p) => p.name).sort()).toEqual(['Shop 1', 'Shop 2', 'Shop 3', 'Shop 4', 'Shop 5'])
    const byName = Object.fromEntries(list.map((p) => [p.name, p.proxyId]))
    expect(byName['Shop 1']).toBe(p1)
    expect(byName['Shop 2']).toBe(p2)
    expect(byName['Shop 3']).toBe(p1)
    expect(list.every((p) => p.lab && p.platform === 'tiktok' && p.groupId === g.id)).toBe(true)
  })

  it('createMany: không có {n} thì nối số và tránh trùng tên', () => {
    svc.create({ name: 'Acc 1' })
    const r = svc.createMany({ count: 3, namePattern: 'Acc' })
    expect(r.created).toBe(3)
    const names = svc.list().map((p) => p.name).filter((n) => n.startsWith('Acc'))
    expect(names).toContain('Acc 2')
    expect(names).toContain('Acc 3')
    expect(new Set(names).size).toBe(names.length)
  })

  it('cleanupOrphans: xóa thư mục UUID không còn trong DB, giữ profile thật và thư mục lạ', () => {
    const p = svc.create({ name: 'Giữ' })
    mkdirSync(paths.userData(dataRoot, p.id), { recursive: true }) // profile thật có user-data
    const orphan = '0899766d-cb17-4a19-8e97-2af25714b216'
    mkdirSync(join(dataRoot, 'profiles', orphan), { recursive: true }) // mồ côi (không trong DB)
    mkdirSync(join(dataRoot, 'profiles', 'khong-phai-uuid'), { recursive: true }) // tên lạ, không đụng

    expect(svc.cleanupOrphans()).toBe(1)
    expect(existsSync(join(dataRoot, 'profiles', orphan))).toBe(false)
    expect(existsSync(paths.profile(dataRoot, p.id))).toBe(true)
    expect(existsSync(join(dataRoot, 'profiles', 'khong-phai-uuid'))).toBe(true)
  })

  it('cleanupOrphans: giữ thư mục của profile đã lưu trữ', () => {
    const p = svc.create({ name: 'Lưu trữ' })
    mkdirSync(paths.profile(dataRoot, p.id), { recursive: true })
    svc.archive(p.id)
    expect(svc.cleanupOrphans()).toBe(0)
    expect(existsSync(paths.profile(dataRoot, p.id))).toBe(true)
  })

  it('geolocation: mặc định auto; custom giữ toạ độ hợp lệ; block; đổi mode xoá toạ độ', () => {
    // Mặc định = auto, không toạ độ.
    const a = svc.create({ name: 'geo-auto' })
    expect([a.geoMode, a.geoLat, a.geoLng]).toEqual(['auto', null, null])

    // Custom: giữ toạ độ hợp lệ.
    const c = svc.create({ name: 'geo-custom', geoMode: 'custom', geoLat: 21.03, geoLng: 105.85 })
    expect([c.geoMode, c.geoLat, c.geoLng]).toEqual(['custom', 21.03, 105.85])

    // Custom với toạ độ ngoài khoảng -> bỏ (null).
    const bad = svc.create({ name: 'geo-bad', geoMode: 'custom', geoLat: 999, geoLng: 105.85 })
    expect([bad.geoMode, bad.geoLat, bad.geoLng]).toEqual(['custom', null, 105.85])

    // Block: không toạ độ.
    const b = svc.create({ name: 'geo-block', geoMode: 'block', geoLat: 10, geoLng: 10 })
    expect([b.geoMode, b.geoLat, b.geoLng]).toEqual(['block', null, null])

    // Đổi custom -> auto xoá toạ độ; auto -> custom nhận toạ độ mới.
    const u1 = svc.update(c.id, { geoMode: 'auto' })
    expect([u1.geoMode, u1.geoLat, u1.geoLng]).toEqual(['auto', null, null])
    const u2 = svc.update(c.id, { geoMode: 'custom', geoLat: -33.87, geoLng: 151.21 })
    expect([u2.geoMode, u2.geoLat, u2.geoLng]).toEqual(['custom', -33.87, 151.21])

    // Clone chép geolocation.
    const [clone] = svc.clone(c.id, { count: 1, copyName: false, copyCookies: false, copyProxy: true })
    expect([clone.geoMode, clone.geoLat, clone.geoLng]).toEqual(['custom', -33.87, 151.21])
  })

  it('webgpuMode: mặc định match; lưu real/off; đổi mode; clone chép', () => {
    const a = svc.create({ name: 'gpu-default' })
    expect(a.webgpuMode).toBe('match')

    const r = svc.create({ name: 'gpu-real', webgpuMode: 'real' })
    expect(r.webgpuMode).toBe('real')

    const o = svc.create({ name: 'gpu-off', webgpuMode: 'off' })
    expect(o.webgpuMode).toBe('off')

    // Giá trị lạ -> về match.
    const x = svc.create({ name: 'gpu-bad', webgpuMode: 'xyz' as 'match' })
    expect(x.webgpuMode).toBe('match')

    expect(svc.update(r.id, { webgpuMode: 'off' }).webgpuMode).toBe('off')
    const [clone] = svc.clone(o.id, { count: 1, copyName: false, copyCookies: false, copyProxy: true })
    expect(clone.webgpuMode).toBe('off')
  })
})

describe('profileService nâng kernel (Phase 4)', () => {
  afterEach(() => setSystemKernel(null))

  it('profile có seed kiểu cũ: lưu và nâng kernel không chuyển sang cách áp nhiễu mới', () => {
    setSystemKernel({ id: 'chrome-system', major: 999, buildId: '999.0.0.0', label: 'x', system: true, execPath: 'x', grease: MODERN_GREASE })
    try {
      const fp = svc.getFingerprint(svc.create({ name: 'nguồn' }).id)
      delete fp.seed.noise
      const p = svc.create({ name: 'cũ', fingerprint: fp })
      expect(svc.getFingerprint(p.id)).toStrictEqual(fp)
      svc.upgradeKernel(p.id, 'chrome-system')
      expect(svc.getFingerprint(p.id).seed).not.toHaveProperty('noise')
      expect(svc.getFingerprint(p.id).seed.canvasNoise).toBe(fp.seed.canvasNoise)
    } finally {
      setSystemKernel(null)
    }
  })

  it('nâng kernel đổi chromeMajor + UA, giữ nguyên thiết bị, ghi audit kernel_upgrade; chặn hạ cấp', () => {
    const p = svc.create({ name: 'K' })
    const before = svc.getFingerprint(p.id)
    const base = before.seed.chromeMajor
    const newMajor = base + 5

    // Đăng ký một kernel hệ thống giả mới hơn để có đích nâng lên.
    setSystemKernel({
      id: 'chrome-system',
      major: newMajor,
      buildId: `${newMajor}.0.0.0`,
      label: 'test newer',
      system: true,
      execPath: __filename,
      grease: MODERN_GREASE
    })

    const up = svc.upgradeKernel(p.id, 'chrome-system')
    const after = svc.getFingerprint(p.id)

    expect(up.kernel).toBe('chrome-system')
    expect(after.seed.chromeMajor).toBe(newMajor)
    expect(after.seed.userAgent).toContain(`Chrome/${newMajor}.0.0.0`)
    // Thiết bị giữ nguyên.
    expect(after.catalogId).toBe(before.catalogId)
    expect(after.seed.webgl).toEqual(before.seed.webgl)
    expect(after.seed.screen).toEqual(before.seed.screen)
    expect(after.seed.hardware).toEqual(before.seed.hardware)
    // Audit.
    expect(actions(p.id)).toContain('kernel_upgrade')

    // Không cho hạ xuống kernel cũ hơn hoặc bằng.
    expect(() => svc.upgradeKernel(p.id, DEFAULT_KERNEL_ID)).toThrow()
    // Kernel không tồn tại.
    expect(() => svc.upgradeKernel(p.id, 'cft-999')).toThrow()
  })
})
