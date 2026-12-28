import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { openDatabase, type Db } from '../src/main/db'
import { DEFAULT_KERNEL_ID } from '../src/main/engine/kernels'
import { ExtensionService } from '../src/main/services/extensionService'
import { KernelService } from '../src/main/services/kernelService'
import { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { fakeGeo, testSecretBox } from './helpers/fakeNet'

// Script đứng đầu <head>: đọc giá trị trước mọi thứ khác, như script chống bot vẫn làm.
const READ = `[navigator.userAgent,navigator.hardwareConcurrency,navigator.deviceMemory,navigator.language,Intl.DateTimeFormat().resolvedOptions().timeZone,(()=>{const g=document.createElement('canvas').getContext('webgl');const e=g&&g.getExtension('WEBGL_debug_renderer_info');return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):''})()].join('|')`
const uaSeen: string[] = []
let dataRoot: string, db: Db, launcher: LaunchService, server: http.Server, id: string

beforeAll(async () => {
  server = http.createServer((q, res) => {
    uaSeen.push(q.headers['user-agent'] ?? '')
    res.setHeader('content-type', 'text/html').end(`<!doctype html><head><script>first=${READ}</script></head>
      <a id=link target=_blank href="/new">a</a>`)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-newtab-'))
  db = openDatabase(join(dataRoot, 'isola.db'))
  const kernels = new KernelService(join(__dirname, '.cache', 'kernels'))
  await kernels.install(DEFAULT_KERNEL_ID)
  const profiles = new ProfileService(db, dataRoot)
  const proxies = new ProxyService(db, testSecretBox(), fakeGeo)
  const extensions = new ExtensionService(db, join(dataRoot, 'extensions'), { prodVersion: '155.0.8059.39' })
  launcher = new LaunchService({ db, dataRoot, profiles, kernels, proxies, extensions }, { extraArgs: ['--headless=new'] })
  id = profiles.create({ name: 'N', lab: true, startUrls: [`http://127.0.0.1:${(server.address() as AddressInfo).port}/`] }).id
  await launcher.start(id)
}, 600_000)

afterAll(async () => {
  await launcher?.stopAll()
  server?.close()
  db?.close()
  rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

it('tab mới từ link target=_blank mở ngay và có fingerprint từ script đầu tiên', async () => {
  const cdp = launcher.cdp(id)
  const evaluate = async (sid: string, expression: string, timeoutMs = 1_000) =>
    (await cdp.send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true }, sid, timeoutMs)).result.value
  const [, main] = [...launcher.pages(id).keys()]
  const want = await vi.waitFor(async () => {
    const v = await evaluate(main, 'first')
    expect(v).toBeTruthy()
    return v
  }, 10_000)
  const before = launcher.pages(id).size
  await evaluate(main, `document.getElementById('link').click()`, 10_000)
  await vi.waitFor(async () => {
    expect(launcher.pages(id).size).toBe(before + 1)
    expect(await evaluate([...launcher.pages(id).keys()].at(-1)!, 'location.pathname + "|" + first')).toBe(`/new|${want}`)
  }, 10_000)
  expect(new Set(uaSeen).size).toBe(1)
  expect(uaSeen[0]).toBe(want.split('|')[0])
}, 40_000)
