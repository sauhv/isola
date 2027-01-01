import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openDatabase, type Db } from '../src/main/db'
import { FingerprintController } from '../src/main/engine/fingerprintApply'
import { DEFAULT_KERNEL_ID, findSupportedKernel } from '../src/main/engine/kernels'
import { generateSeed, type EffectiveFingerprint } from '../src/main/engine/seed'
import { ExtensionService } from '../src/main/services/extensionService'
import { KernelService } from '../src/main/services/kernelService'
import { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { fakeGeo, testSecretBox } from './helpers/fakeNet'

// Hàm đọc giá trị của một window. rect lệch theo seed đúng một lần mỗi lượt áp script, nên nếu script
// bị áp hai lần thì rect lệch gấp đôi và khác tab gốc.
const READ = `function read(w){
  const g=w.document.createElement('canvas').getContext('webgl');
  const e=g&&g.getExtension('WEBGL_debug_renderer_info');
  const r=w.document.documentElement.getBoundingClientRect();
  return {ua:w.navigator.userAgent,cores:w.navigator.hardwareConcurrency,memory:w.navigator.deviceMemory,
    language:w.navigator.language,timezone:w.Intl.DateTimeFormat().resolvedOptions().timeZone,
    renderer:e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):null,rect:[r.x,r.y].map((v)=>v.toFixed(6)).join()};
}`

let dataRoot: string, db: Db, launcher: LaunchService, server: http.Server, id: string
let port: number
let controller: FingerprintController
let mainSession: string
let want: Record<string, unknown>
/** Giá trị trang tự báo về (đọc ở script đầu tiên), theo đường dẫn. */
const reports = new Map<string, { first: Record<string, unknown>; opener: boolean }>()

beforeAll(async () => {
  server = http.createServer((q, res) => {
    const url = new URL(q.url!, 'http://x')
    if (url.pathname === '/report') {
      reports.set(url.searchParams.get('path')!, JSON.parse(url.searchParams.get('v')!))
      res.end()
      return
    }
    res.setHeader('content-type', 'text/html').end(`<!doctype html><head><script>${READ}
      window.first=read(window);
      fetch('/report?path='+encodeURIComponent(location.pathname)+'&v='+encodeURIComponent(JSON.stringify({first,opener:!!window.opener})));
      </script></head><body>x</body>`)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-opener-'))
  db = openDatabase(join(dataRoot, 'isola.db'))
  const kernels = new KernelService(join(__dirname, '.cache', 'kernels'))
  await kernels.install(DEFAULT_KERNEL_ID)
  const profiles = new ProfileService(db, dataRoot)
  const proxies = new ProxyService(db, testSecretBox(), fakeGeo)
  const extensions = new ExtensionService(db, join(dataRoot, 'extensions'), { prodVersion: '155.0.8059.39' })
  launcher = new LaunchService({ db, dataRoot, profiles, kernels, proxies, extensions }, { extraArgs: ['--headless=new'] })
  const start = vi.spyOn(FingerprintController.prototype, 'start')
  // Seed kiểu cũ: chỉ cách cũ mới lệch rect, nhờ đó phát hiện được script bị áp hai lần.
  const fp = generateSeed(profiles.host, findSupportedKernel(DEFAULT_KERNEL_ID)!)
  delete fp.seed.noise
  id = profiles.create({ name: 'O', lab: true, startUrls: [`http://127.0.0.1:${port}/main`], fingerprint: fp }).id
  await launcher.start(id)
  controller = start.mock.contexts[0] as FingerprintController
  await vi.waitFor(() => expect(reports.has('/main')).toBe(true), 10_000)
  // So với seed chứ không so với tab gốc: tab gốc cũng từng lộ GPU thật như các tab khác.
  // Không gọi Page.enable trong test: lệnh đó từng che lỗi script không chạy sau điều hướng.
  const { seed, language, timezone } = (controller as unknown as { fp: EffectiveFingerprint }).fp
  want = {
    ua: seed.userAgent,
    cores: seed.hardware.cores,
    memory: seed.hardware.memoryGb,
    language,
    timezone,
    renderer: seed.webgl.renderer,
    rect: [((seed.canvasNoise % 97) / 97) * 1e-2, ((seed.canvasNoise % 89) / 89) * 1e-2].map((v) => v.toFixed(6)).join()
  }
  for (const sid of controller.pages.keys()) {
    if ((await evaluate(sid, 'location.pathname')) === '/main') mainSession = sid
  }
}, 600_000)

afterAll(async () => {
  await launcher?.stopAll()
  server?.close()
  db?.close()
  rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function evaluate(sid: string, expression: string): Promise<any> {
  const r = await launcher.cdp(id).send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true, awaitPromise: true }, sid, 10_000)
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
  return r.result.value
}

const link = (url: string, rel: string) =>
  `(()=>{const a=document.createElement('a');a.target='_blank';a.rel='${rel}';a.href='${url}';document.body.append(a);a.click()})()`

describe('tab gốc', () => {
  it('script đầu tiên thấy đúng seed, cả sau khi tải lại', async () => {
    expect(reports.get('/main')!.first).toEqual(want)
    reports.delete('/main')
    await evaluate(mainSession, 'location.reload()')
    await vi.waitFor(() => expect(reports.get('/main')?.first).toEqual(want), 10_000)
  }, 20_000)

  it('trang tự kiểm (tab đầu) thấy đúng seed', async () => {
    const [selfCheck] = [...controller.pages.keys()]
    expect(await evaluate(selfCheck, `(()=>{${READ};return read(window)})()`)).toEqual(want)
  }, 20_000)

  it.each(['127.0.0.1', 'localhost'])('iframe → %s', async (host) => {
    const path = `/frame-${host}`
    await evaluate(mainSession, `(()=>{const f=document.createElement('iframe');f.src='http://${host}:${port}${path}';document.body.append(f)})()`)
    await vi.waitFor(() => expect(reports.has(path)).toBe(true), 10_000)
    expect(reports.get(path)!.first).toEqual(want)
  }, 20_000)
})

describe('tab mở từ trang có fingerprint ngay từ script đầu tiên', () => {
  const cases: [string, string, boolean, (url: string) => string][] = [
    ['link noopener', '127.0.0.1', false, (u) => link(u, '')],
    ['link rel=opener', '127.0.0.1', true, (u) => link(u, 'opener')],
    ['link rel=opener', 'localhost', true, (u) => link(u, 'opener')],
    ['window.open', '127.0.0.1', true, (u) => `void window.open('${u}')`],
    ['window.open', 'localhost', true, (u) => `void window.open('${u}')`],
    ['window.open popup', '127.0.0.1', true, (u) => `void window.open('${u}','','width=400,height=300')`],
    ['window.open popup', 'localhost', true, (u) => `void window.open('${u}','','width=400,height=300')`],
    ['window.open noopener', 'localhost', false, (u) => `void window.open('${u}','','noopener')`],
    ['window.open rồi đổi location', '127.0.0.1', true, (u) => `void (window.open('').location='${u}')`],
    ['window.open rồi đổi location', 'localhost', true, (u) => `void (window.open('').location='${u}')`]
  ]
  it.each(cases.map((c, i) => [...c, i] as const))('%s → %s', async (_name, host, opener, open, i) => {
    const path = `/new${i}`
    const t0 = Date.now()
    await evaluate(mainSession, open(`http://${host}:${port}${path}`))
    await vi.waitFor(() => expect(reports.has(path)).toBe(true), 10_000)
    expect(Date.now() - t0).toBeLessThan(8_000)
    expect(reports.get(path)).toEqual({ first: want, opener })
  }, 20_000)

  it('about:blank do trang gốc đọc ngay sau window.open', async () => {
    const got = await evaluate(mainSession, `(()=>{const w=window.open('');return read(w)})()`)
    expect(got).toEqual(want)
  }, 20_000)

  it('document.write vào popup about:blank', async () => {
    const got = await evaluate(mainSession, `(async()=>{const w=window.open('');w.document.write('<script>'+read+';window.first=read(window)</'+'script>');
      const a=w.first; await new Promise(r=>setTimeout(r,1500)); return [a,w.read?w.read(w):read(w)]})()`)
    expect(got).toEqual([want, want])
  }, 20_000)
})
