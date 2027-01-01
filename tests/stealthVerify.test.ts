import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/main/db'
import { DEFAULT_KERNEL_ID } from '../src/main/engine/kernels'
import { effectiveFingerprint, hostTimezone } from '../src/main/engine/seed'
import { ExtensionService } from '../src/main/services/extensionService'
import { KernelService } from '../src/main/services/kernelService'
import { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { fakeGeo, testSecretBox } from './helpers/fakeNet'

// Kiểm chứng stealth: mở profile lab bằng kernel thật, đọc đúng những bề mặt mà
// browserleaks / CreepJS đọc, rồi so với effectiveFingerprint kỳ vọng.
// Headless nên các số liệu JS-surface (UA/screen/WebGL/voices/timezone...) vẫn áp;
// còn "verdict" của site (trust score) thì cần cửa sổ có đầu — xem ghi chú cuối file.

const KERNEL_CACHE = join(__dirname, '.cache', 'kernels')

let dataRoot: string
let db: Db
let profiles: ProfileService
let launcher: LaunchService

beforeAll(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-stealth-'))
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

// Mở tab rồi ĐIỀU HƯỚNG tới một document mới: UA override của CDP gắn khi document commit,
// nên phải nạp trang mới (giống lúc người dùng vào site thật) thì navigator.userAgent mới đúng.
// about:blank ban đầu commit trước khi override kịp áp -> vẫn còn "HeadlessChrome".
async function openPage(id: string): Promise<{ sessionId: string; evaluate: (expr: string) => Promise<any> }> {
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
  return { sessionId, evaluate }
}

describe('stealth verify (kernel thật)', () => {
  it('bề mặt JS khớp fingerprint kỳ vọng và không lộ dấu hiệu tự động hóa', async () => {
    const p = profiles.create({ name: 'stealth', lab: true })
    const { catalogId, seed } = profiles.getFingerprint(p.id)
    const expected = effectiveFingerprint(catalogId, seed, {
      lab: true,
      proxyTimezone: null,
      proxyCountry: null,
      hostTimezone: hostTimezone()
    })

    await launcher.start(p.id)
    const { evaluate } = await openPage(p.id)

    const probe = await evaluate(`(function(){
      function gl(){try{
        var c=document.createElement('canvas');var g=c.getContext('webgl')||c.getContext('experimental-webgl');
        if(!g)return null;var e=g.getExtension('WEBGL_debug_renderer_info');if(!e)return null;
        return {vendor:g.getParameter(e.UNMASKED_VENDOR_WEBGL),renderer:g.getParameter(e.UNMASKED_RENDERER_WEBGL)};
      }catch(x){return {err:String(x)}}}
      function voices(){try{return (speechSynthesis.getVoices()||[]).map(function(v){return v.name})}catch(x){return null}}
      return JSON.stringify({
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        vendor: navigator.vendor,
        webdriver: navigator.webdriver,
        languages: navigator.languages,
        language: navigator.language,
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemory: navigator.deviceMemory,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        locale: Intl.DateTimeFormat().resolvedOptions().locale,
        screen: {w: screen.width, h: screen.height, availH: screen.availHeight, depth: screen.colorDepth},
        mediaW: (function(){for(var w=320;w<=6000;w++){if(matchMedia('(max-device-width:'+w+'px)').matches)return w;}return -1;})(),
        mediaH: (function(){for(var h=240;h<=6000;h++){if(matchMedia('(max-device-height:'+h+'px)').matches)return h;}return -1;})(),
        webgl: gl(),
        voicesCount: (voices()||[]).length,
        voicesSample: (voices()||[]).slice(0,3),
        hasChrome: typeof window.chrome !== 'undefined',
        pluginsLen: navigator.plugins.length
      })
    })()`)
    const got = JSON.parse(probe)

    // WebGL trong Worker (OffscreenCanvas) phải khai GPU y như trang chính.
    // Phai bat WEBGL_debug_renderer_info truoc: nhu Chrome goc, chua bat thi getParameter tra null.
    const workerGl = await evaluate(`new Promise(function(res){
      var code = "self.onmessage=function(){try{var c=new OffscreenCanvas(16,16);var g=c.getContext('webgl')||c.getContext('webgl2');if(g)g.getExtension('WEBGL_debug_renderer_info');postMessage(g?{vendor:g.getParameter(0x9245),renderer:g.getParameter(0x9246)}:{err:'no gl'});}catch(e){postMessage({err:String(e)});}};";
      var w = new Worker(URL.createObjectURL(new Blob([code],{type:'text/javascript'})));
      w.onmessage = function(ev){ res(JSON.stringify(ev.data)); };
      w.onerror = function(){ res(JSON.stringify({err:'worker onerror'})); };
      w.postMessage(1);
      setTimeout(function(){ res(JSON.stringify({err:'timeout'})); }, 8000);
    })`)
    const wgl = JSON.parse(workerGl)
    console.log('worker WebGL :', wgl)

    // In ra bảng đối chiếu để đọc như một báo cáo.
    const rows: [string, unknown, unknown, boolean][] = [
      ['navigator.userAgent', expected.seed.userAgent, got.userAgent, got.userAgent === expected.seed.userAgent],
      ['navigator.platform', expected.seed.platform, got.platform, got.platform === expected.seed.platform],
      ['navigator.webdriver', false, got.webdriver, got.webdriver === false],
      ['UA không chứa "Headless"', true, !/Headless/.test(got.userAgent), !/Headless/.test(got.userAgent)],
      ['navigator.language', expected.language, got.language, got.language === expected.language],
      ['navigator.languages', expected.languages.join(','), (got.languages || []).join(','), (got.languages || []).join(',') === expected.languages.join(',')],
      ['hardwareConcurrency', expected.seed.hardware.cores, got.hardwareConcurrency, got.hardwareConcurrency === expected.seed.hardware.cores],
      ['Intl timezone', expected.timezone, got.tz, got.tz === expected.timezone],
      ['screen.colorDepth', 24, got.screen.depth, got.screen.depth === 24],
      ['screen.w == CSS device-width', got.mediaW, got.screen.w, got.screen.w === got.mediaW],
      ['screen.h == CSS device-height', got.mediaH, got.screen.h, got.screen.h === got.mediaH],
      ['WebGL vendor', expected.seed.webgl.vendor, got.webgl && got.webgl.vendor, !!got.webgl && got.webgl.vendor === expected.seed.webgl.vendor],
      ['WebGL renderer', expected.seed.webgl.renderer, got.webgl && got.webgl.renderer, !!got.webgl && got.webgl.renderer === expected.seed.webgl.renderer],
      ['Worker WebGL vendor', expected.seed.webgl.vendor, wgl.vendor, wgl.vendor === expected.seed.webgl.vendor],
      ['Worker WebGL renderer', expected.seed.webgl.renderer, wgl.renderer, wgl.renderer === expected.seed.webgl.renderer],
      ['speechSynthesis có voices', '>0', got.voicesCount, got.voicesCount > 0],
      ['window.chrome tồn tại', true, got.hasChrome, got.hasChrome === true]
    ]
    const pad = (s: unknown, n: number) => String(s).slice(0, n).padEnd(n)
    console.log('\n=== STEALTH VERIFY (Chrome ' + expected.seed.chromeMajor + ', lab, headless) ===')
    for (const [name, exp, act, ok] of rows) {
      console.log((ok ? 'OK  ' : 'FAIL') + '  ' + pad(name, 26) + '  exp=' + pad(exp, 28) + '  got=' + pad(act, 28))
    }
    console.log('voices mẫu:', got.voicesSample)

    // Khẳng định các mask quan trọng nhất (những cái headless không làm sai lệch).
    expect(got.userAgent).toBe(expected.seed.userAgent)
    expect(got.userAgent).not.toMatch(/Headless/)
    expect(got.webdriver).toBe(false)
    expect(got.platform).toBe(expected.seed.platform)
    expect(got.language).toBe(expected.language)
    expect(got.languages).toEqual(expected.languages)
    expect(got.hardwareConcurrency).toBe(expected.seed.hardware.cores)
    expect(got.tz).toBe(expected.timezone)
    // Nhat quan la cai quan trong: screen (JS) phai khop CSS media query (device-width/height),
    // vi media query doc man hinh that o tang compositor, JS khong che duoc.
    expect(got.screen.w).toBe(got.mediaW)
    expect(got.screen.h).toBe(got.mediaH)
    expect(got.webgl).toBeTruthy()
    expect(got.webgl.vendor).toBe(expected.seed.webgl.vendor)
    expect(got.webgl.renderer).toBe(expected.seed.webgl.renderer)
    // Worker khong duoc lo GPU that: phai khop GPU spoof cua trang chinh.
    expect(wgl.vendor).toBe(expected.seed.webgl.vendor)
    expect(wgl.renderer).toBe(expected.seed.webgl.renderer)
    expect(got.voicesCount).toBeGreaterThan(0)
    expect(got.hasChrome).toBe(true)

    await launcher.stop(p.id)
  }, 180_000)
})
