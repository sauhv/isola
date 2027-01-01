import { describe, expect, it } from 'vitest'
import { CATALOG, compatibleEntries } from '../src/main/engine/catalog'
import { parseCookies } from '../src/main/engine/cookies'
import { audioGain, buildPageScript, buildWorkerScript } from '../src/main/engine/fingerprintScript'
import { SUPPORTED_KERNELS, type SupportedKernel } from '../src/main/engine/kernels'
import { chromeBrands, effectiveFingerprint, generateSeed, languageForCountry, validateSeed } from '../src/main/engine/seed'

const kernel = SUPPORTED_KERNELS[0]
const win = { os: 'windows' as const, gpuVendor: null }

describe('catalog', () => {
  it('đủ tổ hợp bắt buộc, không có iOS/Android, không quá 16 nhân, id không trùng', () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(8)
    expect(new Set(CATALOG.map((e) => e.id)).size).toBe(CATALOG.length)
    for (const e of CATALOG) {
      expect(['windows', 'macos']).toContain(e.os)
      expect(e.hardware.cores).toBeLessThanOrEqual(16)
      expect(e.availHeight).toBeLessThan(e.screen.height)
    }
    // Ba tổ hợp SPEC-003 §4 yêu cầu.
    expect(CATALOG.some((e) => e.os === 'windows' && e.webgl.renderer.includes('Intel(R) UHD') && e.screen.width === 1920)).toBe(true)
    expect(CATALOG.some((e) => e.webgl.renderer.includes('GTX 1650') && e.screen.width === 1536)).toBe(true)
    expect(CATALOG.some((e) => e.webgl.renderer.includes('Apple M1') && e.screen.width === 1440)).toBe(true)
  })

  it('lọc theo OS và hãng GPU của máy', () => {
    expect(compatibleEntries({ os: 'windows', gpuVendor: 'nvidia' }).every((e) => e.os === 'windows' && e.gpuVendor === 'nvidia')).toBe(true)
    expect(compatibleEntries({ os: 'macos', gpuVendor: 'apple' }).every((e) => e.os === 'macos')).toBe(true)
    expect(compatibleEntries(win).length).toBe(CATALOG.filter((e) => e.os === 'windows').length)
  })
})

describe('seed', () => {
  it('mọi mục catalog sinh ra seed hợp lệ, UA khớp kernel', () => {
    for (const e of CATALOG) {
      const { catalogId, seed } = generateSeed({ os: e.os, gpuVendor: null }, kernel, { catalogId: e.id })
      expect(validateSeed(catalogId, seed)).toEqual(seed)
      expect(seed.userAgent).toContain(`Chrome/${kernel.major}.0.0.0`)
      expect(seed.canvasNoise).toBeGreaterThanOrEqual(1)
      expect(seed.canvasNoise).toBeLessThanOrEqual(9999)
    }
  })

  it('chặn tổ hợp ngoài catalog', () => {
    const { catalogId, seed } = generateSeed(win, kernel, { catalogId: 'win10-intel-uhd620-1920' })
    const bad = (patch: object, id = catalogId) => () => validateSeed(id, { ...seed, ...patch })
    expect(bad({ userAgent: seed.userAgent.replace('Windows NT 10.0', 'X11; Linux x86_64') })).toThrow(/userAgent/)
    expect(bad({ chromeMajor: 154 })).toThrow(/kernel lệch catalog/)
    expect(bad({ canvasNoise: 0 })).toThrow(/canvasNoise/)
    expect(bad({ timezone: 'Mars/Base' })).toThrow(/Timezone/)
    expect(bad({}, 'ios-iphone-15')).toThrow(/không có trong catalog/)
    // CPU/RAM/WebGL/doNotTrack cho tùy chỉnh (giống AdsPower) nhưng vẫn kiểm khoảng hợp lệ.
    expect(bad({ hardware: { cores: 0, memoryGb: 16 } })).toThrow(/CPU/)
    expect(bad({ hardware: { cores: 8, memoryGb: 99999 } })).toThrow(/RAM/)
    expect(bad({ webgl: { vendor: '', renderer: 'x' } })).toThrow(/vendor/)
    expect(bad({ doNotTrack: 'yes' })).toThrow(/doNotTrack/)
    // Giá trị tùy chỉnh hợp lệ được chấp nhận.
    expect(() => validateSeed(catalogId, { ...seed, hardware: { cores: 32, memoryGb: 64 }, webgl: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)' }, doNotTrack: '1' })).not.toThrow()
    // Đúng catalog nhưng là thiết bị macOS trên máy Windows.
    const mac = generateSeed({ os: 'macos', gpuVendor: null }, kernel)
    expect(() => validateSeed(mac.catalogId, mac.seed, win)).toThrow(/không dùng được trên máy/)
  })

  it('seed mới dùng nhiễu nhất quán; seed cũ qua kiểm tra vẫn không có dấu noise', () => {
    const { catalogId, seed } = generateSeed(win, kernel)
    expect(seed.noise).toBe(2)
    const { noise: _noise, ...old } = seed
    expect(validateSeed(catalogId, old)).toStrictEqual(old)
    expect(() => validateSeed(catalogId, { ...seed, noise: 3 })).toThrow(/noise/)
  })

  it('âm thanh: tổng biên độ (cách các trang lấy mã) gần như không trùng giữa các seed', () => {
    // Mẫu 4500..5000 của đoạn âm thanh fingerprint thường gặp có biên độ cỡ 0.05..0.35.
    const samples = Float32Array.from({ length: 500 }, (_, i) => Math.abs(Math.sin(i * 1.4247)) * 0.3 + 0.05)
    const sum = (gain: number) => samples.reduce((t, v) => t + Math.fround(v * gain), 0)
    const gains = Array.from({ length: 999 }, (_, i) => audioGain(1 + i * 10))
    expect(new Set(gains.map(sum)).size).toBeGreaterThan(990)
    expect(gains.map(sum)).not.toContain(sum(1))
    for (const g of gains) expect(Math.abs(g - 1)).toBeLessThan(2e-6)
  })

  it('brands xếp theo thuật toán GREASE của Chromium', () => {
    const k = (major: number, brand: string, version: string): SupportedKernel => ({
      id: 'x',
      major,
      buildId: `${major}.0.0.0`,
      label: `x ${major}`,
      grease: { brand, version }
    })
    // Giá trị đo trên Chrome thật.
    expect(chromeBrands(k(120, 'Not_A Brand', '8'), false).map((b) => b.brand)).toEqual(['Not_A Brand', 'Chromium', 'Google Chrome'])
    expect(chromeBrands(k(124, 'Not-A.Brand', '99'), false).map((b) => b.brand)).toEqual(['Chromium', 'Google Chrome', 'Not-A.Brand'])
    expect(chromeBrands(kernel, false)).toEqual([
      { brand: 'Chromium', version: '160' },
      { brand: 'Google Chrome', version: '160' },
      { brand: 'Not(A:Brand', version: '24' }
    ])
  })

  it('profile production lấy timezone theo proxy; lab lấy timezone theo máy host', () => {
    const { catalogId, seed } = generateSeed(win, kernel, { timezone: 'Europe/Berlin', language: 'de-DE' })
    const prod = effectiveFingerprint(catalogId, seed, { lab: false, proxyTimezone: 'Asia/Bangkok', proxyCountry: 'VN' })
    expect(prod).toMatchObject({ timezone: 'Asia/Bangkok', language: 'vi-VN', languages: ['vi-VN', 'vi', 'en-US', 'en'] })
    expect(prod.acceptLanguage).toBe('vi-VN,vi,en-US,en')
    // Lab khớp timezone máy host (IP thật), ngôn ngữ vẫn theo seed.
    const lab = effectiveFingerprint(catalogId, seed, { lab: true, proxyTimezone: null, proxyCountry: null, hostTimezone: 'Asia/Ho_Chi_Minh' })
    expect(lab).toMatchObject({ timezone: 'Asia/Ho_Chi_Minh', language: 'de-DE' })
    // Không truyền hostTimezone thì quay về timezone của seed.
    const labFallback = effectiveFingerprint(catalogId, seed, { lab: true, proxyTimezone: null, proxyCountry: null })
    expect(labFallback.timezone).toBe('Europe/Berlin')
    expect(languageForCountry('ZZ')).toBe('en-US')
  })

  it('script tiêm là JavaScript hợp lệ', () => {
    const { catalogId, seed } = generateSeed(win, kernel)
    const fp = effectiveFingerprint(catalogId, seed, { lab: true, proxyTimezone: null, proxyCountry: null })
    expect(() => new Function(buildPageScript(fp))).not.toThrow()
    expect(() => new Function(buildWorkerScript(fp))).not.toThrow()
    expect(buildPageScript(fp)).not.toContain('Math.random')
    // Stealth: có noise WebGL readPixels + ClientRects, và wrapper fail-safe (không làm sập trang).
    const src = buildPageScript(fp)
    expect(src).toContain('readPixels')
    expect(src).toContain('getBoundingClientRect')
    expect(src).toContain('return orig.apply(this, arguments)') // fail-safe trong method()
    // Stealth bổ sung: SpeechVoices, screen.orientation, WebGPU, WebRTC IP nội bộ.
    expect(src).toContain('getVoices')
    expect(src).toContain('ScreenOrientation')
    expect(src).toContain('GPUAdapterInfo')
    expect(src).toContain('onicecandidate')
    // Worker cũng phải spoof WebGL vendor/renderer (tránh lộ GPU thật qua OffscreenCanvas).
    const wsrc = buildWorkerScript(fp)
    expect(wsrc).toContain('0x9245')
    expect(wsrc).toContain('0x9246')
    expect(wsrc).toContain('WebGL2RenderingContext')
  })

  it('WebGPU theo chế độ: match ghi đè adapter, real không đụng, off xoá gpu', () => {
    const { catalogId, seed } = generateSeed(win, kernel)
    const base = { lab: true, proxyTimezone: null, proxyCountry: null } as const
    const match = buildPageScript(effectiveFingerprint(catalogId, seed, { ...base, webgpuMode: 'match' }))
    const real = buildPageScript(effectiveFingerprint(catalogId, seed, { ...base, webgpuMode: 'real' }))
    const off = buildPageScript(effectiveFingerprint(catalogId, seed, { ...base, webgpuMode: 'off' }))
    const offW = buildWorkerScript(effectiveFingerprint(catalogId, seed, { ...base, webgpuMode: 'off' }))

    // Chế độ rẽ nhánh lúc chạy theo C.webgpuMode, nên kiểm giá trị config nhúng vào script.
    expect(match).toContain('"webgpuMode":"match"')
    expect(real).toContain('"webgpuMode":"real"')
    expect(off).toContain('"webgpuMode":"off"')
    expect(offW).toContain('"webgpuMode":"off"')
    // Cả hai nhánh xử lý đều có mặt trong template (match ghi đè adapter, off xoá gpu).
    expect(match).toContain('GPUAdapterInfo.prototype')
    expect(off).toContain('delete Navigator.prototype.gpu')
    expect(offW).toContain('delete WorkerNavigator.prototype.gpu')
    // Mọi chế độ vẫn là JS hợp lệ.
    for (const s of [match, real, off, offW]) expect(() => new Function(s)).not.toThrow()
  })
})

describe('cookies', () => {
  it('đọc JSON kiểu EditThisCookie và cookies.txt', () => {
    const json = parseCookies(
      JSON.stringify([
        { domain: '.example.com', name: 'sid', value: 'a1', path: '/', secure: true, httpOnly: true, sameSite: 'no_restriction', expirationDate: 1900000000.5 },
        { domain: 'app.example.com', hostOnly: true, name: 'pref', value: 'dark', path: '/', session: true }
      ])
    )
    expect(json[0]).toEqual({ name: 'sid', value: 'a1', domain: '.example.com', path: '/', secure: true, httpOnly: true, sameSite: 'None', expires: 1900000000 })
    expect(json[1]).toMatchObject({ name: 'pref', url: 'http://app.example.com/' })

    const txt = parseCookies('# Netscape\n.example.com\tTRUE\t/\tTRUE\t1900000000\tsid\tv=1\n#HttpOnly_example.org\tFALSE\t/\tFALSE\t0\tx\ty')
    expect(txt).toHaveLength(2)
    expect(txt[1]).toMatchObject({ name: 'x', httpOnly: true, url: 'http://example.org/' })
    expect(() => parseCookies('not cookies')).toThrow()
    expect(() => parseCookies('[{"name":"a","value":"b","domain":"bad domain"}]')).toThrow(/domain/)
  })
})
