import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProfileImportResult } from '../src/shared/types'
import { openDatabase, type Db } from '../src/main/db'
import type { CookieParam } from '../src/main/engine/cookies'
import { decryptBundle, encryptBundle } from '../src/main/engine/bundleCrypto'
import { CookieService } from '../src/main/services/cookieService'
import type { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { TransferService } from '../src/main/services/transferService'
import { fakeGeo, testSecretBox } from './helpers/fakeNet'

interface Ctx {
  root: string
  db: Db
  profiles: ProfileService
  proxies: ProxyService
  cookies: CookieService
  transfer: TransferService
}

// LaunchService giả: TransferService chỉ gọi isRunning + exportCookies.
const fakeLauncher = { isRunning: () => false, isBusy: () => false, exportCookies: async () => [] } as unknown as LaunchService

function makeCtx(): Ctx {
  const root = mkdtempSync(join(tmpdir(), 'isola-tr-'))
  const db = openDatabase(join(root, 'isola.db'))
  const secrets = testSecretBox()
  const profiles = new ProfileService(db, root)
  const proxies = new ProxyService(db, secrets, fakeGeo)
  const cookies = new CookieService(db, secrets)
  const transfer = new TransferService(db, profiles, proxies, cookies, fakeLauncher)
  return { root, db, profiles, proxies, cookies, transfer }
}

const COOKIES: CookieParam[] = [
  { name: 'sid', value: 'abc123', domain: '.example.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }
]

const outcomes = (r: ProfileImportResult) => r.items.map((i) => i.outcome)

let a: Ctx
let b: Ctx

beforeEach(() => {
  a = makeCtx()
  b = makeCtx()
})

afterEach(() => {
  a.db.close()
  b.db.close()
  rmSync(a.root, { recursive: true, force: true })
  rmSync(b.root, { recursive: true, force: true })
})

describe('TransferService', () => {
  it('xuất rồi nhập ở máy khác: dựng lại nhóm, proxy (password), tag, cookie', async () => {
    const g = a.profiles.createGroup('Shop A')
    const px = a.proxies.create({ label: 'px1', type: 'socks5', host: '1.2.3.4', port: 1080, username: 'u', password: 'p@ss' })
    const p = a.profiles.create({ name: 'Acc 1', groupId: g.id, proxyId: px.id, tags: ['fb', 'vip'], platform: 'facebook' })
    a.cookies.stage(p.id, COOKIES)

    const bundle = await a.transfer.export([p.id])
    expect(bundle.profiles).toHaveLength(1)
    expect(bundle.profiles[0].proxy).toMatchObject({ host: '1.2.3.4', port: 1080, password: 'p@ss' })
    expect(bundle.profiles[0].cookies).toHaveLength(1)
    expect(bundle.profiles[0].groupName).toBe('Shop A')

    const res = b.transfer.import(bundle)
    expect(res).toEqual({ items: [{ name: 'Acc 1', outcome: 'created', notes: [] }] })

    const [imp] = b.profiles.list()
    expect(imp.name).toBe('Acc 1')
    expect(imp.groupName).toBe('Shop A')
    expect(imp.tags.map((t) => t.name).sort()).toEqual(['fb', 'vip'])
    expect(imp.platform).toBe('facebook')
    // proxy dựng lại và password giải mã đúng
    const upx = b.proxies.list()[0]
    expect(b.proxies.exportConfig(upx.id)).toMatchObject({ host: '1.2.3.4', password: 'p@ss' })
    // cookie được xếp chờ nạp
    expect(b.cookies.pending(imp.id)).toHaveLength(1)
  })

  it('profile đang đóng: xuất cookie từ bản tự sao lưu, cookie chờ nạp ghi đè bản cũ', async () => {
    const p = a.profiles.create({ name: 'Closed' })
    a.cookies.saveBackup(p.id, [...COOKIES, { ...COOKIES[0], name: 'other', value: 'keep' }])
    const first = await a.transfer.export([p.id])
    expect(first.profiles[0].cookies?.map((c) => c.value)).toEqual(['abc123', 'keep'])

    a.cookies.stage(p.id, [{ ...COOKIES[0], value: 'new' }])
    const second = await a.transfer.export([p.id])
    expect(second.profiles[0].cookies?.map((c) => c.value)).toEqual(['new', 'keep'])
  })

  it('profile đang chạy nhưng đọc CDP lỗi: dùng bản tự sao lưu', async () => {
    const p = a.profiles.create({ name: 'Broken' })
    a.cookies.saveBackup(p.id, COOKIES)
    const broken = {
      isRunning: () => true,
      exportCookies: async () => {
        throw new Error('cdp')
      }
    } as unknown as LaunchService
    const bundle = await new TransferService(a.db, a.profiles, a.proxies, a.cookies, broken).export([p.id])
    expect(bundle.profiles[0].cookies).toEqual(COOKIES)
  })

  it('mã hóa file .isola: đúng mật khẩu mở được, sai mật khẩu hoặc file bị sửa thì từ chối', async () => {
    const p = a.profiles.create({ name: 'Secret' })
    a.cookies.saveBackup(p.id, COOKIES)
    const file = await encryptBundle(JSON.stringify(await a.transfer.export([p.id])), 'mật khẩu 1'.normalize('NFC'))
    expect(JSON.stringify(file)).not.toContain('abc123')
    expect(Buffer.from(file.data, 'base64').toString('utf8')).not.toContain('abc123')

    const plain = await decryptBundle(file, 'mật khẩu 1'.normalize('NFD'))
    expect(outcomes(b.transfer.import(JSON.parse(plain)))).toEqual(['created'])
    expect(b.cookies.pending(b.profiles.list()[0].id)).toEqual(COOKIES)

    await expect(decryptBundle(file, 'sai mật khẩu')).rejects.toMatchObject({ code: 'BUNDLE_PASSWORD' })
    const data = Buffer.from(file.data, 'base64')
    data[0] ^= 1
    await expect(decryptBundle({ ...file, data: data.toString('base64') }, 'mật khẩu 1')).rejects.toMatchObject({
      code: 'BUNDLE_PASSWORD'
    })
  })

  it('nhập hai lần, chọn tạo mới: tên trùng thêm hậu tố, proxy trùng điểm đến không tạo lại', async () => {
    const px = a.proxies.create({ type: 'http', host: '9.9.9.9', port: 8080 })
    const p = a.profiles.create({ name: 'Dup', proxyId: px.id })
    const bundle = await a.transfer.export([p.id])

    b.transfer.import(bundle)
    b.transfer.import(bundle, { 0: 'create' })

    const names = b.profiles.list().map((x) => x.name).sort()
    expect(names).toEqual(['Dup', 'Dup 2'])
    // chỉ một proxy dù nhập hai lần
    expect(b.proxies.list()).toHaveLength(1)
  })

  it('cookie từ profile đang chạy (CDP) được chuẩn hóa, bỏ trường thừa', async () => {
    const p = a.profiles.create({ name: 'Live' })
    // launcher giả: đang chạy, trả cookie kiểu CDP có trường thừa
    const liveLauncher = {
      isRunning: () => true,
      exportCookies: async () => [
        { name: 'sid', value: 'x', domain: '.a.com', path: '/', secure: true, httpOnly: false, sameSite: 'Lax', expires: 123, size: 9, priority: 'Medium', sourceScheme: 'Secure' }
      ]
    } as unknown as LaunchService
    const transfer = new TransferService(a.db, a.profiles, a.proxies, a.cookies, liveLauncher)
    const bundle = await transfer.export([p.id])
    expect(bundle.profiles[0].cookies).toEqual([
      { name: 'sid', value: 'x', path: '/', secure: true, httpOnly: false, domain: '.a.com', sameSite: 'Lax', expires: 123 }
    ])
    // và nhập lại được (qua đúng hình dạng CookieParam)
    expect(outcomes(b.transfer.import(bundle))).toEqual(['created'])
  })

  it('seed lệch máy: sinh fingerprint mới và báo cảnh báo, không chặn', async () => {
    const p = a.profiles.create({ name: 'Seed' })
    const bundle = await a.transfer.export([p.id])
    // làm seed không hợp lệ (catalog không tồn tại) để ép nhánh dự phòng
    bundle.profiles[0].fingerprint = { catalogId: 'không-tồn-tại', seed: { version: 1, bogus: true } }

    const res = b.transfer.import(bundle)
    expect(res.items).toEqual([{ name: 'Seed', outcome: 'created', notes: ['FINGERPRINT_REGENERATED'] }])
    expect(b.profiles.list()[0].fingerprint).not.toBeNull()
  })

  it('importCsv: tạo profile theo dòng, khớp nhóm, parse proxy, tách tags; dòng thiếu tên báo cảnh báo', () => {
    const csv = [
      'name,group,tags,platform,proxy,lab',
      'Acc A,Shop,fb;vip,facebook,,true',
      'Acc B,Shop,tiktok,tiktok,socks5://u:p@9.9.9.9:1080,false',
      ',Shop,,,,true'
    ].join('\n')
    const res = a.transfer.importCsv(csv)
    expect(outcomes(res)).toEqual(['created', 'created', 'failed']) // dòng thiếu tên

    const list = a.profiles.list()
    const accA = list.find((p) => p.name === 'Acc A')!
    expect(accA.groupName).toBe('Shop')
    expect(accA.tags.map((t) => t.name).sort()).toEqual(['fb', 'vip'])
    expect(accA.lab).toBe(true)

    const accB = list.find((p) => p.name === 'Acc B')!
    expect(accB.proxyId).toBeTruthy()
    expect(a.proxies.list().some((x) => x.host === '9.9.9.9' && x.type === 'socks5')).toBe(true)
  })

  describe('nhập lại profile đã có', () => {
    const opened = (c: Ctx, id: string, at: string) =>
      c.db.prepare("INSERT INTO audit_log (id, at, action, profile_id, detail) VALUES (?, ?, 'open', ?, '{}')").run(randomUUID(), at, id)

    it('nhận ra theo mã dù đã đổi tên; cập nhật tại chỗ, đổi mật khẩu proxy; chuyển ngược về máy gốc vẫn khớp', async () => {
      const px = a.proxies.create({ type: 'http', host: '9.9.9.9', port: 8080, username: 'u', password: 'old' })
      const p = a.profiles.create({ name: 'Shop', proxyId: px.id, tags: ['x'] })
      a.cookies.stage(p.id, COOKIES)
      b.transfer.import(await a.transfer.export([p.id]))
      const local = b.profiles.list()[0]

      a.profiles.update(p.id, { name: 'Shop mới', tags: ['y'], notes: 'n' })
      a.proxies.update(px.id, { password: 'new' })
      a.cookies.stage(p.id, [{ ...COOKIES[0], value: 'v2' }])
      const bundle = await a.transfer.export([p.id])
      expect(b.transfer.conflicts(bundle)).toMatchObject([
        { index: 0, matchedBy: 'id', targetId: local.id, targetName: 'Shop', localNewer: false, archived: false }
      ])
      expect(() => b.transfer.import(bundle)).toThrow() // chưa chọn cách xử lý thì không ghi gì
      const res = b.transfer.import(bundle, { 0: 'update' })
      expect(res.items).toEqual([{ name: 'Shop mới', outcome: 'updated', notes: ['PROXY_PASSWORD_UPDATED'] }])

      const list = b.profiles.list()
      expect(list).toHaveLength(1)
      expect(list[0]).toMatchObject({ id: local.id, name: 'Shop mới', notes: 'n', tags: [{ name: 'y' }] })
      expect(b.proxies.list()).toHaveLength(1)
      expect(b.proxies.exportConfig(list[0].proxyId!).password).toBe('new')
      expect(b.cookies.pending(local.id)?.[0].value).toBe('v2')

      expect(a.transfer.conflicts(await b.transfer.export([local.id]))).toMatchObject([{ matchedBy: 'id', targetId: p.id }])
    })

    it('bỏ qua: không đổi gì; tạo mới: bản mới có mã riêng, mã gốc vẫn thuộc profile cũ', async () => {
      const p = a.profiles.create({ name: 'P' })
      const bundle = await a.transfer.export([p.id])
      b.transfer.import(bundle)
      const before = b.profiles.list()[0]
      bundle.profiles[0].notes = 'từ file'
      expect(outcomes(b.transfer.import(bundle, { 0: 'skip' }))).toEqual(['skipped'])
      expect(b.profiles.list()).toEqual([before])

      expect(outcomes(b.transfer.import(bundle, { 0: 'create' }))).toEqual(['created'])
      expect(b.profiles.list()).toHaveLength(2)
      expect(b.transfer.conflicts(bundle)).toMatchObject([{ targetId: before.id }])
    })

    it('cảnh báo khi máy này dùng gần đây hơn file', async () => {
      const p = a.profiles.create({ name: 'P' })
      opened(a, p.id, '2026-01-02T00:00:00.000Z')
      const bundle = await a.transfer.export([p.id])
      b.transfer.import(bundle)
      const id = b.profiles.list()[0].id
      expect(b.transfer.conflicts(bundle)[0].localNewer).toBe(false)
      opened(b, id, '2026-01-03T00:00:00.000Z')
      expect(b.transfer.conflicts(bundle)[0]).toMatchObject({ localNewer: true, localUsedAt: '2026-01-03T00:00:00.000Z' })
      opened(a, p.id, '2026-01-04T00:00:00.000Z')
      expect(b.transfer.conflicts(await a.transfer.export([p.id]))[0].localNewer).toBe(false)
    })

    it('file cũ hoặc profile chưa gắn mã: khớp theo tên duy nhất, cập nhật xong thì nhớ mã', async () => {
      const p = a.profiles.create({ name: 'Trùng' })
      const local = b.profiles.create({ name: 'Trùng' })
      const bundle = await a.transfer.export([p.id])
      expect(b.transfer.conflicts(bundle)).toMatchObject([{ matchedBy: 'name', targetId: local.id }])
      b.transfer.import(bundle, { 0: 'update' })
      expect(b.transfer.conflicts(bundle)).toMatchObject([{ matchedBy: 'id', targetId: local.id }])

      const { originId, usedAt, browser, ...old } = (await a.transfer.export([a.profiles.create({ name: 'Cũ' }).id])).profiles[0]
      const v1 = { isola: 'profiles' as const, version: 1 as const, exportedAt: '2026-01-01T00:00:00.000Z', profiles: [old] }
      b.profiles.create({ name: 'Cũ' })
      expect(b.transfer.conflicts(v1)).toMatchObject([{ matchedBy: 'name', fileUsedAt: v1.exportedAt }])
      b.profiles.create({ name: 'Cũ' })
      expect(b.transfer.conflicts(v1)).toEqual([])
      expect(b.transfer.import(v1).items).toEqual([{ name: 'Cũ 2', outcome: 'created', notes: ['NAME_AMBIGUOUS'] }])
    })

    it('bốn cài đặt trình duyệt đi theo file khi tạo mới và cập nhật; file cũ thì giữ theo máy', async () => {
      const first = {
        geoMode: 'custom' as const,
        geoLat: 10.5,
        geoLng: 106.7,
        webgpuMode: 'off' as const,
        launchArgs: '--mute-audio\n--force-dark-mode',
        hwAccel: 'off' as const
      }
      const p = a.profiles.create({ name: 'P', ...first })
      const r1 = b.transfer.import(await a.transfer.export([p.id]))
      expect(r1.items[0]).toMatchObject({ outcome: 'created', notes: ['LAUNCH_ARGS_FROM_FILE'] })
      const id = b.profiles.list()[0].id
      expect(b.profiles.get(id)).toMatchObject(first)

      // Đưa về mặc định ở máy gốc thì máy kia cũng về mặc định.
      const reset = { geoMode: 'auto' as const, geoLat: null, geoLng: null, webgpuMode: 'match' as const, launchArgs: null, hwAccel: null }
      a.profiles.update(p.id, reset)
      const bundle = await a.transfer.export([p.id])
      expect(b.transfer.import(bundle, { 0: 'update' }).items[0].notes).not.toContain('LAUNCH_ARGS_FROM_FILE')
      expect(b.profiles.get(id)).toMatchObject(reset)

      b.profiles.update(id, first)
      delete bundle.profiles[0].browser
      b.transfer.import(bundle, { 0: 'update' })
      expect(b.profiles.get(id)).toMatchObject(first)
    })

    it('bỏ cờ Chrome chạy được chương trình khác khi nhập', async () => {
      const p = a.profiles.create({
        name: 'P',
        launchArgs: '--GPU-Launcher=calc.exe --mute-audio --renderer-cmd-prefix=x --browser-subprocess-path=y --utility-cmd-prefix'
      })
      const res = b.transfer.import(await a.transfer.export([p.id]))
      expect(res.items[0].notes).toEqual(['LAUNCH_ARGS_BLOCKED', 'LAUNCH_ARGS_FROM_FILE'])
      expect(b.profiles.list()[0].launchArgs).toBe('--mute-audio')
    })

    it('thùng rác được khôi phục; file thiếu cookie/kernel lạ thì giữ bản trên máy; đang chạy thì không ghi', async () => {
      const p = a.profiles.create({ name: 'P' })
      const bundle = await a.transfer.export([p.id])
      b.transfer.import(bundle)
      const local = b.profiles.list()[0]
      b.cookies.saveBackup(local.id, COOKIES)
      b.profiles.archive(local.id)
      bundle.profiles[0].kernel = 'khong-co'
      expect(b.transfer.conflicts(bundle)[0].archived).toBe(true)
      expect(b.transfer.import(bundle, { 0: 'update' }).items[0].notes).toEqual(['RESTORED', 'FINGERPRINT_KEPT', 'COOKIES_KEPT'])
      expect(b.profiles.get(local.id)).toMatchObject({ deletedAt: null, kernel: local.kernel, fingerprint: local.fingerprint })
      expect(b.cookies.backup(local.id)?.cookies).toEqual(COOKIES)

      const busy = { ...fakeLauncher, isBusy: () => true } as unknown as LaunchService
      const t = new TransferService(b.db, b.profiles, b.proxies, b.cookies, busy)
      bundle.profiles[0].name = 'Không được đổi'
      expect(t.import(bundle, { 0: 'update' }).items).toMatchObject([{ outcome: 'failed', notes: ['PROFILE_RUNNING'] }])
      expect(b.profiles.get(local.id).name).toBe('P')
    })
  })
})
