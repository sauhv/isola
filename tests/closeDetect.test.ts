import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { CATALOG } from '../src/main/engine/catalog'
import { FingerprintController } from '../src/main/engine/fingerprintApply'
import { SUPPORTED_KERNELS } from '../src/main/engine/kernels'
import { effectiveFingerprint, generateSeed } from '../src/main/engine/seed'

// CDP giả: chỉ cần on('event') + send() để lái vòng đời target mà không mở Chrome.
class FakeCdp extends EventEmitter {
  async send(): Promise<object> {
    return {}
  }
  attach(sessionId: string, targetId: string, type = 'page'): void {
    this.emit('event', 'Target.attachedToTarget', { sessionId, targetInfo: { type, targetId }, waitingForDebugger: true })
  }
  detach(sessionId: string): void {
    this.emit('event', 'Target.detachedFromTarget', { sessionId })
  }
}

function makeController(): { c: FingerprintController; cdp: FakeCdp; closed: () => number } {
  const kernel = SUPPORTED_KERNELS[0]
  const entry = CATALOG[0]
  const { catalogId, seed } = generateSeed({ os: entry.os, gpuVendor: null }, kernel, { catalogId: entry.id })
  const fp = effectiveFingerprint(catalogId, seed, { lab: true, proxyTimezone: null, proxyCountry: null })
  const cdp = new FakeCdp()
  const c = new FingerprintController(cdp as never, fp)
  let n = 0
  c.onClosed = () => n++
  return { c, cdp, closed: () => n }
}

describe('phát hiện đóng hết cửa sổ (onClosed)', () => {
  it('KHÔNG bắn trước khi arm() dù đã hết tab', () => {
    const { cdp, closed } = makeController()
    cdp.attach('s1', 't1')
    cdp.detach('s1')
    expect(closed()).toBe(0) // chưa arm -> bỏ qua
  })

  it('sau arm(): chỉ bắn khi tab CUỐI đóng, và đúng một lần', () => {
    const { c, cdp, closed } = makeController()
    cdp.attach('s1', 't1')
    cdp.attach('s2', 't2')
    c.arm()
    expect(c.pages.size).toBe(2)

    cdp.detach('s1')
    expect(closed()).toBe(0) // vẫn còn 1 cửa sổ

    cdp.detach('s2')
    expect(closed()).toBe(1) // hết tab -> bắn

    // detach thừa / target không phải page không bắn lại.
    cdp.detach('s2')
    cdp.attach('w1', 'tw', 'service_worker')
    cdp.detach('w1')
    expect(closed()).toBe(1)
  })
})
