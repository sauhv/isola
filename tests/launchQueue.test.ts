import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ProfileStatusEvent } from '../src/shared/types'
import { openDatabase, setSetting, type Db } from '../src/main/db'
import { DEFAULT_KERNEL_ID } from '../src/main/engine/kernels'
import { clearChromeCache, dirSize } from '../src/main/engine/profileDisk'
import { paths } from '../src/main/paths'
import { DiskService } from '../src/main/services/diskService'
import { ExtensionService } from '../src/main/services/extensionService'
import { KernelService } from '../src/main/services/kernelService'
import { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { fakeGeo, testSecretBox } from './helpers/fakeNet'

const KERNEL_CACHE = join(__dirname, '.cache', 'kernels')

let dataRoot: string
let db: Db
let profiles: ProfileService
let launcher: LaunchService
let events: ProfileStatusEvent[] = []
let n = 0
const make = () => profiles.create({ name: `Q${++n}`, lab: true }).id
const running = (id: string) => vi.waitFor(() => expect(launcher.isRunning(id)).toBe(true), { timeout: 20_000 })

beforeAll(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-queue-'))
  db = openDatabase(join(dataRoot, 'isola.db'))
  const kernels = new KernelService(KERNEL_CACHE)
  await kernels.install(DEFAULT_KERNEL_ID)
  profiles = new ProfileService(db, dataRoot)
  const proxies = new ProxyService(db, testSecretBox(), fakeGeo)
  const extensions = new ExtensionService(db, join(dataRoot, 'extensions'), { prodVersion: '155.0.8059.39' })
  launcher = new LaunchService({ db, dataRoot, profiles, kernels, proxies, extensions }, { extraArgs: ['--headless=new'] })
  launcher.on('status', (e) => events.push(e))
}, 600_000)

afterEach(async () => {
  await launcher.stopAll()
  setSetting(db, 'clearCacheOnClose', '0')
  events = []
})

afterAll(() => {
  db?.close()
  rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('giới hạn số profile chạy và hàng đợi', () => {
  it('vượt giới hạn thì chờ, tự mở khi có profile đóng', async () => {
    setSetting(db, 'maxRunning', '1')
    const [a, b] = [make(), make()]
    expect(await launcher.start(a)).toBe('started')
    expect(await launcher.start(b)).toBe('queued')
    expect(launcher.isQueued(b)).toBe(true)
    await expect(launcher.start(b)).rejects.toMatchObject({ code: 'ALREADY_RUNNING' })
    await launcher.stop(a)
    await running(b)
    expect(launcher.isRunning(a)).toBe(false)
  }, 60_000)

  it('hủy chờ thì không mở; tăng giới hạn thì mở tiếp ngay', async () => {
    setSetting(db, 'maxRunning', '1')
    const [a, b, c] = [make(), make(), make()]
    await launcher.start(a)
    await launcher.start(b)
    await launcher.start(c)
    await launcher.stop(b)
    expect(events.at(-1)).toEqual({ id: b, status: 'idle' })
    setSetting(db, 'maxRunning', '2')
    launcher.pump()
    await running(c)
    expect(launcher.isRunning(a)).toBe(true)
    expect(launcher.isBusy(b)).toBe(false)
  }, 60_000)

  it('bấm mở nhiều profile cùng lúc không bao giờ vượt giới hạn', async () => {
    setSetting(db, 'maxRunning', '3')
    const ids = Array.from({ length: 5 }, make)
    await Promise.all(ids.map((id) => launcher.start(id)))
    await vi.waitFor(() => expect(ids.filter((id) => launcher.isRunning(id))).toHaveLength(3), { timeout: 30_000 })
    expect(ids.filter((id) => launcher.isBusy(id))).toHaveLength(3)
    expect(ids.filter((id) => launcher.isQueued(id))).toHaveLength(2)
  }, 60_000)

  it('profile chờ bị lỗi thì báo lỗi và nhường chỗ cho profile sau', async () => {
    setSetting(db, 'maxRunning', '1')
    const [a, b, c] = [make(), make(), make()]
    await launcher.start(a)
    await launcher.start(b)
    await launcher.start(c)
    profiles.archive(b)
    await launcher.stop(a)
    await running(c)
    expect(events).toContainEqual({ id: b, status: 'idle', error: 'ARCHIVED' })
  }, 60_000)

  it('đóng lúc đang mở dở thì hủy lần mở, không để lại tiến trình', async () => {
    setSetting(db, 'maxRunning', '5')
    const a = make()
    const opening = launcher.start(a).catch((e) => e.code)
    await launcher.stop(a)
    await opening
    expect(launcher.isBusy(a)).toBe(false)
    expect(await launcher.start(a)).toBe('started')
  }, 60_000)

  it('stopAll bỏ hàng đợi, không mở thêm profile', async () => {
    setSetting(db, 'maxRunning', '1')
    const [a, b] = [make(), make()]
    await launcher.start(a)
    await launcher.start(b)
    await launcher.stopAll()
    expect([a, b].some((id) => launcher.isBusy(id) || launcher.isQueued(id))).toBe(false)
  }, 60_000)
})

describe('cache và dung lượng', () => {
  it('chỉ xóa cache, giữ dữ liệu trang và extension', async () => {
    const root = join(dataRoot, 'fake-user-data')
    const put = (...p: string[]) => {
      mkdirSync(join(root, ...p), { recursive: true })
      writeFileSync(join(root, ...p, 'f'), 'x'.repeat(100))
    }
    const keep = [['p1', 'Network'], ['p1', 'Local Storage'], ['p1', 'IndexedDB'], ['p1', 'Service Worker'], ['p1', 'Local Extension Settings'], ['Other', 'Cache']]
    const drop = [['p1', 'Cache'], ['p1', 'Code Cache'], ['p1', 'GPUCache'], ['Default', 'Cache'], ['ShaderCache']]
    for (const p of [...keep, ...drop]) put(...p)
    expect(await dirSize(root)).toBe(100 * (keep.length + drop.length))
    await clearChromeCache(root)
    for (const p of keep) expect(existsSync(join(root, ...p, 'f'))).toBe(true)
    for (const p of drop) expect(existsSync(join(root, ...p))).toBe(false)
    expect(await dirSize(join(root, 'khong-co'))).toBe(0)
  })

  it('bật xóa cache: Chrome thật đóng xong thì cache mất, cookie còn, đo lại dung lượng', async () => {
    setSetting(db, 'maxRunning', '5')
    setSetting(db, 'clearCacheOnClose', '1')
    const disk = new DiskService(dataRoot, launcher)
    const a = make()
    expect((await disk.usage([a]))[a]).toBe(0)
    await launcher.start(a)
    const cookie = { name: 'k', value: 'v', domain: 'isola.test', path: '/', expires: Math.floor(Date.now() / 1000) + 3600 }
    await launcher.cdp(a).send('Storage.setCookies', { cookies: [cookie] })
    const cache = join(paths.userData(dataRoot, a), `p${profiles.get(a).serial}`, 'Cache')
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, 'isola-test'), 'x')
    await launcher.stop(a)
    expect(existsSync(cache)).toBe(false)
    expect((await disk.usage([a]))[a]).toBeGreaterThan(0)
    await launcher.start(a)
    const { cookies } = await launcher.cdp(a).send<{ cookies: { name: string }[] }>('Storage.getCookies')
    expect(cookies.map((c) => c.name)).toContain('k')
  }, 60_000)
})
