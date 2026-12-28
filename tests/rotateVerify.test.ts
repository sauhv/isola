import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/main/db'
import { compatibleEntries } from '../src/main/engine/catalog'
import { DEFAULT_KERNEL_ID, findSupportedKernel } from '../src/main/engine/kernels'
import { effectiveFingerprint, generateSeed, hostTimezone } from '../src/main/engine/seed'
import { ExtensionService } from '../src/main/services/extensionService'
import { KernelService } from '../src/main/services/kernelService'
import { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { fakeGeo, testSecretBox } from './helpers/fakeNet'

// Kiểm chứng rotateSeed (setFingerprint) đầu-cuối bằng kernel thật:
//   mở profile -> đọc fingerprint A trên trình duyệt -> ĐÓNG -> xoay sang thiết bị B
//   -> mở lại -> trình duyệt phải báo đúng thiết bị B (khác A), DB + audit cập nhật.
// Lab KHÔNG spoof screen (dùng màn hình host thật) và timezone = host, nên bằng chứng
// đổi thiết bị rõ nhất là WebGL vendor/renderer + hardwareConcurrency. Tính nhất quán
// screen <-> CSS media query phải giữ ở cả hai lần.

const KERNEL_CACHE = join(__dirname, '.cache', 'kernels')

let dataRoot: string
let db: Db
let profiles: ProfileService
let launcher: LaunchService

beforeAll(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-rotate-'))
  db = openDatabase(join(dataRoot, 'isola.db'))
  const kernels = new KernelService(KERNEL_CACHE)
  await kernels.install(DEFAULT_KERNEL_ID)
  profiles = new ProfileService(db, dataRoot)
  const proxies = new ProxyService(db, testSecretBox(), fakeGeo)
  const extensions = new ExtensionService(db, join(dataRoot, 'extensions'), { prodVersion: '155.0.8059.39' })
  launcher = new LaunchService({ db, dataRoot, profiles, kernels, proxies, extensions }, { extraArgs: ['--headless=new'] })
}, 600_000)

afterAll(async () => {
  await launcher?.stopAll()
  db?.close()
  rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Mở tab rồi điều hướng tới document mới để UA override (gắn lúc document commit) có hiệu lực.
async function openPage(id: string): Promise<(expr: string) => Promise<any>> {
  const cdp = launcher.cdp(id)
  const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
  const evaluate = async (expr: string) => {
    const r = await cdp.send<{ result: { value: any }; exceptionDetails?: unknown }>(
      'Runtime.evaluate',
      { expression: expr, returnByValue: true, awaitPromise: true },
      sessionId
    )
    if (r.exceptionDetails) throw new Error('eval lỗi: ' + JSON.stringify(r.exceptionDetails))
    return r.result.value
  }
  await cdp.send('Page.enable', {}, sessionId).catch(() => undefined)
  await cdp.send('Page.navigate', { url: 'data:text/html,<meta charset=utf8><title>probe</title>' }, sessionId)
  for (let i = 0; i < 60; i++) {
    const rs = await evaluate('document.readyState').catch(() => null)
    if (rs === 'interactive' || rs === 'complete') break
    await delay(50)
  }
  return evaluate
}

// Đọc các bề mặt mà site đọc để nhận diện thiết bị.
async function probe(id: string): Promise<any> {
  const evaluate = await openPage(id)
  const raw = await evaluate(`(function(){
    function gl(){try{
      var c=document.createElement('canvas');var g=c.getContext('webgl')||c.getContext('experimental-webgl');
      if(!g)return null;var e=g.getExtension('WEBGL_debug_renderer_info');if(!e)return null;
      return {vendor:g.getParameter(e.UNMASKED_VENDOR_WEBGL),renderer:g.getParameter(e.UNMASKED_RENDERER_WEBGL)};
    }catch(x){return null}}
    return JSON.stringify({
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: navigator.deviceMemory,
      screen: {w: screen.width, h: screen.height},
      mediaW: (function(){for(var w=320;w<=6000;w++){if(matchMedia('(max-device-width:'+w+'px)').matches)return w;}return -1;})(),
      mediaH: (function(){for(var h=240;h<=6000;h++){if(matchMedia('(max-device-height:'+h+'px)').matches)return h;}return -1;})(),
      webgl: gl()
    })
  })()`)
  return JSON.parse(raw)
}

async function stopAndWaitIdle(id: string): Promise<void> {
  await launcher.stop(id)
  for (let i = 0; i < 100; i++) {
    if (profiles.get(id).status === 'idle') return
    await delay(50)
  }
  throw new Error('profile không về idle sau khi stop')
}

describe('rotateSeed verify (kernel thật)', () => {
  it('xoay fingerprint đổi hẳn thiết bị trình duyệt báo, DB + audit cập nhật', async () => {
    const p = profiles.create({ name: 'rotate', lab: true })
    const kernel = findSupportedKernel(p.kernel)
    if (!kernel) throw new Error('không tìm thấy kernel ' + p.kernel)

    // --- Thiết bị A ---
    const fpA = profiles.getFingerprint(p.id)
    const expA = effectiveFingerprint(fpA.catalogId, fpA.seed, {
      lab: true, proxyTimezone: null, proxyCountry: null, hostTimezone: hostTimezone()
    })
    await launcher.start(p.id)
    const gotA = await probe(p.id)
    await stopAndWaitIdle(p.id)

    expect(gotA.webgl).toBeTruthy()
    expect(gotA.webgl.renderer).toBe(expA.seed.webgl.renderer)
    expect(gotA.webgl.vendor).toBe(expA.seed.webgl.vendor)
    expect(gotA.hardwareConcurrency).toBe(expA.seed.hardware.cores)
    expect(gotA.screen.w).toBe(gotA.mediaW) // nhất quán screen <-> CSS media
    expect(gotA.screen.h).toBe(gotA.mediaH)

    // --- Chọn thiết bị B khác hẳn A (khác renderer + khác số nhân) ---
    const alt = compatibleEntries(profiles.host).filter(
      (e) => e.id !== fpA.catalogId && e.webgl.renderer !== fpA.seed.webgl.renderer && e.hardware.cores !== fpA.seed.hardware.cores
    )
    const altB = alt[0] ?? compatibleEntries(profiles.host).find((e) => e.id !== fpA.catalogId && e.webgl.renderer !== fpA.seed.webgl.renderer)
    if (!altB) throw new Error('catalog của host này không có thiết bị thứ hai đủ khác để kiểm rotate')
    const fpB = generateSeed(profiles.host, kernel, { catalogId: altB.id })

    // --- Xoay seed (rotateSeed) khi profile đang đóng ---
    profiles.setFingerprint(p.id, fpB)

    // DB: catalog + seed đã đổi
    const fpAfter = profiles.getFingerprint(p.id)
    expect(fpAfter.catalogId).toBe(altB.id)
    expect(fpAfter.catalogId).not.toBe(fpA.catalogId)
    expect(fpAfter.seed.webgl.renderer).toBe(altB.webgl.renderer)
    // Audit ghi seed_rotate
    const rotates = db
      .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE profile_id = ? AND action = 'seed_rotate'")
      .get(p.id) as { n: number }
    expect(rotates.n).toBeGreaterThanOrEqual(1)

    // --- Mở lại: trình duyệt phải báo thiết bị B, khác A ---
    const expB = effectiveFingerprint(fpAfter.catalogId, fpAfter.seed, {
      lab: true, proxyTimezone: null, proxyCountry: null, hostTimezone: hostTimezone()
    })
    await launcher.start(p.id)
    const gotB = await probe(p.id)
    await stopAndWaitIdle(p.id)

    const pad = (s: unknown, n: number) => String(s).slice(0, n).padEnd(n)
    const rows: [string, unknown, unknown][] = [
      ['WebGL renderer A', fpA.seed.webgl.renderer, gotA.webgl.renderer],
      ['WebGL renderer B', expB.seed.webgl.renderer, gotB.webgl?.renderer],
      ['hardwareConcurrency A', fpA.seed.hardware.cores, gotA.hardwareConcurrency],
      ['hardwareConcurrency B', expB.seed.hardware.cores, gotB.hardwareConcurrency]
    ]
    console.log('\n=== ROTATE VERIFY (Chrome ' + expB.seed.chromeMajor + ', lab, headless) ===')
    console.log('A =', fpA.catalogId, ' ->  B =', fpAfter.catalogId)
    for (const [name, exp, act] of rows) console.log('  ' + pad(name, 22) + ' exp=' + pad(exp, 40) + ' got=' + pad(act, 40))

    // Trình duyệt báo đúng thiết bị B
    expect(gotB.webgl).toBeTruthy()
    expect(gotB.webgl.renderer).toBe(expB.seed.webgl.renderer)
    expect(gotB.webgl.vendor).toBe(expB.seed.webgl.vendor)
    expect(gotB.hardwareConcurrency).toBe(expB.seed.hardware.cores)
    // ...và đã đổi thật so với A
    expect(gotB.webgl.renderer).not.toBe(gotA.webgl.renderer)
    expect(gotB.hardwareConcurrency).not.toBe(gotA.hardwareConcurrency)
    // Vẫn nhất quán screen <-> CSS media
    expect(gotB.screen.w).toBe(gotB.mediaW)
    expect(gotB.screen.h).toBe(gotB.mediaH)
  }, 240_000)
})
