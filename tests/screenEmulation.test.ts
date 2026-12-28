import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/main/db'
import { DEFAULT_KERNEL_ID } from '../src/main/engine/kernels'
import { ExtensionService } from '../src/main/services/extensionService'
import { KernelService } from '../src/main/services/kernelService'
import { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { fakeGeo, startHttpUpstream, testSecretBox } from './helpers/fakeNet'

const KERNEL_CACHE = join(__dirname, '.cache', 'kernels')
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
let dataRoot: string, db: Db, profiles: ProfileService, proxies: ProxyService, launcher: LaunchService

beforeAll(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-emu-'))
  db = openDatabase(join(dataRoot, 'isola.db'))
  const kernels = new KernelService(KERNEL_CACHE)
  await kernels.install(DEFAULT_KERNEL_ID)
  profiles = new ProfileService(db, dataRoot)
  proxies = new ProxyService(db, testSecretBox(), fakeGeo, { ipEndpoints: ['http://isola.test/ip'], timeoutMs: 5000 })
  const extensions = new ExtensionService(db, join(dataRoot, 'extensions'), { prodVersion: '155.0.8059.39' })
  launcher = new LaunchService({ db, dataRoot, profiles, kernels, proxies, extensions }, { extraArgs: ['--headless=new'] })
}, 600_000)

afterAll(async () => {
  await launcher?.stopAll()
  db?.close()
  rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('production screen emulation', () => {
  it('profile proxy: screen == CSS media query (device-width) == seed', async () => {
    const up = await startHttpUpstream('u', 'p')
    try {
      const px = proxies.create({ type: 'http', host: '127.0.0.1', port: up.port, username: 'u', password: 'p' })
      const p = profiles.create({ name: 'prod', proxyId: px.id, startUrls: ['http://isola.test/'] })
      const { seed } = profiles.getFingerprint(p.id)
      await launcher.start(p.id)

      const cdp = launcher.cdp(p.id)
      // Dung tab san co (start URL http://isola.test/) de do trong ngu canh trang that qua proxy.
      const deadline = Date.now() + 10_000
      let targetId = ''
      while (!targetId && Date.now() < deadline) {
        const { targetInfos } = await cdp.send<{ targetInfos: { type: string; targetId: string; url: string }[] }>('Target.getTargets')
        const t = targetInfos.find((x) => x.type === 'page' && x.url.startsWith('http://isola.test'))
        if (t) targetId = t.targetId
        else await delay(150)
      }
      const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
      const r = await cdp.send<{ result: { value: string } }>(
        'Runtime.evaluate',
        {
          expression: `JSON.stringify({
            screen:[screen.width,screen.height], dpr:devicePixelRatio,
            devW:(function(){for(var w=200;w<=6000;w++){if(matchMedia('(max-device-width:'+w+'px)').matches)return w;}return -1;})(),
            devH:(function(){for(var h=200;h<=6000;h++){if(matchMedia('(max-device-height:'+h+'px)').matches)return h;}return -1;})()
          })`,
          returnByValue: true
        },
        sessionId
      )
      const m = JSON.parse(r.result.value)
      // screen khai = seed, va CSS media query KHOP voi screen (het lech) nho setDeviceMetricsOverride.
      expect(m.screen).toEqual([seed.screen.width, seed.screen.height])
      expect(m.devW).toBe(seed.screen.width)
      expect(m.devH).toBe(seed.screen.height)
      expect(m.dpr).toBe(seed.screen.dpr)
      await launcher.stop(p.id)
    } finally {
      await up.close()
    }
  }, 120_000)
})
