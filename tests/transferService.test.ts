import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
const fakeLauncher = { isRunning: () => false, exportCookies: async () => [] } as unknown as LaunchService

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
    expect(res).toEqual({ imported: 1, warnings: [] })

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
    expect(b.transfer.import(JSON.parse(plain)).imported).toBe(1)
    expect(b.cookies.pending(b.profiles.list()[0].id)).toEqual(COOKIES)

    await expect(decryptBundle(file, 'sai mật khẩu')).rejects.toMatchObject({ code: 'BUNDLE_PASSWORD' })
    const data = Buffer.from(file.data, 'base64')
    data[0] ^= 1
    await expect(decryptBundle({ ...file, data: data.toString('base64') }, 'mật khẩu 1')).rejects.toMatchObject({
      code: 'BUNDLE_PASSWORD'
    })
  })

  it('nhập hai lần: tên trùng thêm hậu tố, proxy trùng điểm đến không tạo lại', async () => {
    const px = a.proxies.create({ type: 'http', host: '9.9.9.9', port: 8080 })
    const p = a.profiles.create({ name: 'Dup', proxyId: px.id })
    const bundle = await a.transfer.export([p.id])

    b.transfer.import(bundle)
    b.transfer.import(bundle)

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
    expect(b.transfer.import(bundle).imported).toBe(1)
  })

  it('seed lệch máy: sinh fingerprint mới và báo cảnh báo, không chặn', async () => {
    const p = a.profiles.create({ name: 'Seed' })
    const bundle = await a.transfer.export([p.id])
    // làm seed không hợp lệ (catalog không tồn tại) để ép nhánh dự phòng
    bundle.profiles[0].fingerprint = { catalogId: 'không-tồn-tại', seed: { version: 1, bogus: true } }

    const res = b.transfer.import(bundle)
    expect(res.imported).toBe(1)
    expect(res.warnings).toEqual([{ name: 'Seed', reason: 'FINGERPRINT_REGENERATED' }])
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
    expect(res.imported).toBe(2)
    expect(res.warnings).toHaveLength(1) // dòng thiếu tên

    const list = a.profiles.list()
    const accA = list.find((p) => p.name === 'Acc A')!
    expect(accA.groupName).toBe('Shop')
    expect(accA.tags.map((t) => t.name).sort()).toEqual(['fb', 'vip'])
    expect(accA.lab).toBe(true)

    const accB = list.find((p) => p.name === 'Acc B')!
    expect(accB.proxyId).toBeTruthy()
    expect(a.proxies.list().some((x) => x.host === '9.9.9.9' && x.type === 'socks5')).toBe(true)
  })
})
