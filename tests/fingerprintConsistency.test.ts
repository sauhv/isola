import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Seed } from '../src/shared/types'
import { openDatabase, type Db } from '../src/main/db'
import { DEFAULT_KERNEL_ID, findSupportedKernel } from '../src/main/engine/kernels'
import { generateSeed } from '../src/main/engine/seed'
import { ExtensionService } from '../src/main/services/extensionService'
import { KernelService } from '../src/main/services/kernelService'
import { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { fakeGeo, testSecretBox } from './helpers/fakeNet'

// Fingerprint không được tự mâu thuẫn: cùng một thứ đọc bằng hai đường phải ra một giá trị.
// Chạy trên Chrome thật. Profile cũ (seed không có `noise`) phải giữ nguyên giá trị đã có.

let dataRoot: string, db: Db, launcher: LaunchService, server: http.Server, url: string
const seeds = {} as Record<'fresh' | 'other' | 'legacy', Seed>
const ids: Record<'fresh' | 'other' | 'legacy', string> = { fresh: '', other: '', legacy: '' }

const LIB = `
const hash = (d) => { let h = 2166136261; for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619) >>> 0; return h; };
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const el = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
function paint(c) {
  const x = c.getContext('2d'); x.fillStyle = '#f4f4f4'; x.fillRect(0, 0, c.width, c.height);
  x.textBaseline = 'top'; x.font = '24px Arial'; x.fillStyle = '#069'; x.fillText('Isola & canvas @ 2g8', 4, 6);
  x.fillStyle = '#f60'; x.beginPath(); x.arc(200, 40, 15, 0, 7); x.fill();
  return x;
}
function pattern(w, h) { const d = new ImageData(w, h); for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : (i * 73 + (i >> 5)) & 255; return d; }
const decode = async (blob) => { const b = await createImageBitmap(blob); const c = el(b.width, b.height); const x = c.getContext('2d'); x.drawImage(b, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
const inWorker = (body) => new Promise((res, rej) => {
  const src = 'const hash = ' + hash + ';' + paint + ';(async()=>{' + body + '})().then(postMessage, (e) => postMessage({ err: String(e) }))';
  const w = new Worker(URL.createObjectURL(new Blob([src])));
  w.onmessage = (e) => e.data && e.data.err ? rej(new Error(e.data.err)) : res(e.data); w.onerror = (e) => rej(new Error(e.message));
});
`

// Dùng đúng phiên của launcher: attachToTarget thêm phiên mới sẽ làm script fingerprint bị áp thêm lần nữa.
async function run(id: string, body: string): Promise<any> {
  const cdp = launcher.cdp(id)
  const evaluate = async (sid: string, expression: string) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sid)
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception ?? r.exceptionDetails))
    return r.result.value
  }
  for (let i = 0; i < 100; i++) {
    for (const sid of launcher.pages(id).keys()) {
      if (await evaluate(sid, `location.href === '${url}' && !!document.getElementById('p')`)) return evaluate(sid, `(async()=>{${LIB}${body}})()`)
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Không thấy tab test')
}

beforeAll(async () => {
  server = http.createServer((_q, res) => res.setHeader('content-type', 'text/html').end('<!doctype html><body style="margin:0"><p id=p style="margin:0;width:100px">x</p></body>'))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-consistency-'))
  db = openDatabase(join(dataRoot, 'isola.db'))
  const kernels = new KernelService(join(__dirname, '.cache', 'kernels'))
  await kernels.install(DEFAULT_KERNEL_ID)
  const profiles = new ProfileService(db, dataRoot, { host: { os: 'windows', gpuVendor: null } })
  const proxies = new ProxyService(db, testSecretBox(), fakeGeo)
  const extensions = new ExtensionService(db, join(dataRoot, 'extensions'), { prodVersion: '160.0.8195.19' })
  launcher = new LaunchService({ db, dataRoot, profiles, kernels, proxies, extensions }, { extraArgs: ['--headless=new'] })

  const make = (name: 'fresh' | 'other' | 'legacy', canvasNoise: number, legacy: boolean) => {
    const fp = generateSeed({ os: 'windows', gpuVendor: null }, findSupportedKernel(DEFAULT_KERNEL_ID)!)
    const seed = { ...fp.seed, canvasNoise, audioNoise: canvasNoise } as Seed
    if (legacy) delete seed.noise
    seeds[name] = seed
    return profiles.create({ name, lab: true, startUrls: [url], fingerprint: { catalogId: fp.catalogId, seed } }).id
  }
  ids.fresh = make('fresh', 1234, false)
  ids.other = make('other', 4321, false)
  ids.legacy = make('legacy', 1234, true)
  for (const id of Object.values(ids)) await launcher.start(id)
}, 600_000)

afterAll(async () => {
  await launcher?.stopAll()
  server?.close()
  db?.close()
  rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('profile mới: canvas', () => {
  it('tô một màu rồi đọc lại đúng màu đó, kể cả khi canvas có chữ', async () => {
    const r = await run(ids.fresh, `
      const c = el(300, 120), x = paint(c); x.fillStyle = 'rgb(17,34,51)'; x.fillRect(0, 80, 300, 40);
      const d = x.getImageData(0, 80, 300, 40).data; let bad = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] !== 17 || d[i+1] !== 34 || d[i+2] !== 51 || d[i+3] !== 255) bad++;
      return bad;`)
    expect(r).toBe(0)
  })

  it('từng pixel màu tự đặt và putImageData đọc lại nguyên vẹn', async () => {
    const r = await run(ids.fresh, `
      const p = pattern(40, 40), a = el(40, 40).getContext('2d'), b = el(40, 40).getContext('2d'); a.putImageData(p, 0, 0);
      for (let i = 0; i < 1600; i++) { b.fillStyle = 'rgb(' + p.data.slice(i*4, i*4+3).join() + ')'; b.fillRect(i % 40, Math.floor(i / 40), 1, 1); }
      return [same(a.getImageData(0,0,40,40).data, p.data), same(b.getImageData(0,0,40,40).data, p.data)];`)
    expect(r).toEqual([true, true])
  })

  it('getImageData, đọc từng vùng, toDataURL, toBlob và bản sao drawImage cho cùng pixel', async () => {
    const r = await run(ids.fresh, `
      const c = el(300, 80), x = paint(c), full = x.getImageData(0, 0, 300, 80).data;
      const part = x.getImageData(5, 7, 60, 20).data, cut = [];
      for (let y = 7; y < 27; y++) cut.push(...full.slice((y*300+5)*4, (y*300+65)*4));
      const copy = el(300, 80).getContext('2d'); copy.drawImage(c, 0, 0);
      const url = await decode(await (await fetch(c.toDataURL())).blob());
      const blob = await decode(await new Promise((r) => c.toBlob(r)));
      return { part: same([...part], cut), copy: same(copy.getImageData(0,0,300,80).data, full), url: same(url, full), blob: same(blob, full) };`)
    expect(r).toEqual({ part: true, copy: true, url: true, blob: true })
  })

  const OFF = `const c = new OffscreenCanvas(300, 80); const x = paint(c); const d = hash(x.getImageData(0,0,300,80).data);
    const b = hash(new Uint8Array(await (await c.convertToBlob()).arrayBuffer()));`

  it('worker và trang chính cho cùng kết quả', async () => {
    const r = await run(ids.fresh, `const page = await (async () => { ${OFF} return [d, b]; })();
      const worker = await inWorker(${JSON.stringify(OFF + 'return [d, b];')});
      return { page, worker, html: hash(paint(el(300, 80)).getImageData(0,0,300,80).data) };`)
    expect(r.worker).toEqual(r.page)
    expect(r.worker[0]).toBe(r.html)
  })

  it('trong worker: createImageBitmap được che và GPU vẫn đúng seed', async () => {
    const r = await run(ids.fresh, `const g0 = el(8, 8).getContext('webgl'); g0.getExtension('WEBGL_debug_renderer_info'); const main = [g0.getParameter(0x9245), g0.getParameter(0x9246)];
      const w = await inWorker(${JSON.stringify(`const g = new OffscreenCanvas(8, 8).getContext('webgl'); g.getExtension('WEBGL_debug_renderer_info'); const c = new OffscreenCanvas(300, 80); const x = paint(c);
        const y = new OffscreenCanvas(300, 80).getContext('2d'); y.drawImage(await createImageBitmap(c), 0, 0);
        return { gpu: [g.getParameter(0x9245), g.getParameter(0x9246)], own: Object.hasOwn(self, 'createImageBitmap'), same: hash(x.getImageData(0,0,300,80).data) === hash(y.getImageData(0,0,300,80).data) };`)});
      return { ...w, gpuSame: same(w.gpu, main) };`)
    expect(r).toMatchObject({ gpuSame: true, same: true, own: false })
  })

  it('ảnh worker chuyển về trang giữ nguyên pixel', async () => {
    const r = await run(ids.fresh, `
      const [d, bmp] = await new Promise((res) => { const w = new Worker(URL.createObjectURL(new Blob([
        'const hash = ' + hash + ';' + paint + ';const c = new OffscreenCanvas(300,80); const x = paint(c); const d = hash(x.getImageData(0,0,300,80).data); const b = c.transferToImageBitmap(); postMessage([d, b], [b]);'
      ]))); w.onmessage = (e) => res(e.data); });
      const x = el(300, 80).getContext('2d'); x.drawImage(bmp, 0, 0); return [d, hash(x.getImageData(0,0,300,80).data)];`)
    expect(r[1]).toBe(r[0])
  })

  it('hai profile khác nhau ở cả trang chính lẫn worker', async () => {
    const body = `return [hash(paint(el(300, 80)).getImageData(0,0,300,80).data), (await inWorker(${JSON.stringify(OFF + 'return d;')}))];`
    const [a, b] = [await run(ids.fresh, body), await run(ids.other, body)]
    expect(a[0]).not.toBe(b[0])
    expect(a[1]).not.toBe(b[1])
  })
})

describe('profile mới: các đường đọc khác', () => {
  it('createImageBitmap và chữ trên nền trong suốt vẫn khớp getImageData', async () => {
    const r = await run(ids.fresh, `
      const c = el(300, 80), x = c.getContext('2d'); x.font = '24px Arial'; x.fillStyle = '#069'; x.fillText('Isola & canvas @ 2g8', 4, 30);
      const full = x.getImageData(0,0,300,80).data, y = el(300, 80).getContext('2d'); y.drawImage(await createImageBitmap(c), 0, 0);
      return [same(y.getImageData(0,0,300,80).data, full), same(await decode(await (await fetch(c.toDataURL())).blob()), full)];`)
    expect(r).toEqual([true, true])
  })

  it('tham số sai vẫn ném lỗi như Chrome gốc, tham số âm vẫn đọc được', async () => {
    const r = await run(ids.fresh, `
      const c = el(300, 80), x = paint(c), e = (f) => { try { f(); return 'ok' } catch (e) { return e.name } };
      return [e(() => x.getImageData(0,0,0,5)), e(() => x.getImageData()), e(() => x.fillText()),
        same(x.getImageData(65,27,-60,-20).data, x.getImageData(5,7,60,20).data)];`)
    expect(r).toEqual(['IndexSizeError', 'TypeError', 'TypeError', true])
  })

  it('WebGL: readPixels và toDataURL cho cùng pixel', async () => {
    const r = await run(ids.fresh, `
      const c = el(64, 64), g = c.getContext('webgl', { preserveDrawingBuffer: true }), t = g.createProgram();
      for (const [k, s] of [[g.VERTEX_SHADER, 'attribute vec2 p;varying vec2 v;void main(){v=p;gl_Position=vec4(p,0,1);}'], [g.FRAGMENT_SHADER, 'precision highp float;varying vec2 v;void main(){gl_FragColor=vec4(fract(v.x*7.3+v.y*3.1),fract(v.y*9.7),fract(v.x*v.y*11.),1.);}']]) {
        const h = g.createShader(k); g.shaderSource(h, s); g.compileShader(h); g.attachShader(t, h); }
      g.linkProgram(t); g.useProgram(t); g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
      g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), g.STATIC_DRAW); g.enableVertexAttribArray(0); g.vertexAttribPointer(0,2,g.FLOAT,false,0,0); g.drawArrays(g.TRIANGLES,0,3);
      const o = new Uint8Array(64*64*4); g.readPixels(0,0,64,64,g.RGBA,g.UNSIGNED_BYTE,o);
      const u = await decode(await (await fetch(c.toDataURL())).blob()), flip = [];
      for (let y = 63; y >= 0; y--) flip.push(...o.slice(y*256, y*256+256));
      return [new Set(o).size > 20, same([...u], flip)];`)
    expect(r).toEqual([true, true])
  })
})

describe('profile mới: kích thước phần tử', () => {
  it('getBoundingClientRect, getClientRects và Range khớp nhau', async () => {
    const r = await run(ids.fresh, `
      const p = document.getElementById('p'), g = document.createRange(); g.selectNode(p);
      return [p.getBoundingClientRect(), p.getClientRects()[0], g.getBoundingClientRect(), g.getClientRects()[0]].map((r) => [r.x, r.y, r.width, r.height].join());`)
    expect(new Set(r).size).toBe(1)
    expect(r[0].startsWith('0,0,100,')).toBe(true)
  })
})

describe.each(['fresh', 'legacy'] as const)('mọi profile (%s)', (kind) => {
  it('hàm ghi đè không có prototype và không new được, như hàm native', async () => {
    const r = await run(ids[kind], `
      const d = (o, k) => Object.getOwnPropertyDescriptor(o, k);
      const fns = { toDataURL: HTMLCanvasElement.prototype.toDataURL, toBlob: HTMLCanvasElement.prototype.toBlob,
        getImageData: CanvasRenderingContext2D.prototype.getImageData, getParameter: WebGLRenderingContext.prototype.getParameter,
        readPixels: WebGL2RenderingContext.prototype.readPixels, getChannelData: AudioBuffer.prototype.getChannelData,
        render: OfflineAudioContext.prototype.startRendering, rendered: d(OfflineAudioCompletionEvent.prototype, 'renderedBuffer').get,
        rect: Element.prototype.getBoundingClientRect, devices: MediaDevices.prototype.enumerateDevices,
        voices: SpeechSynthesis.prototype.getVoices, hints: NavigatorUAData.prototype.getHighEntropyValues,
        ice: d(RTCPeerConnection.prototype, 'onicecandidate').set, sdp: d(RTCPeerConnection.prototype, 'localDescription').get,
        memory: d(Navigator.prototype, 'deviceMemory').get, toString: Function.prototype.toString };
      const bad = [];
      for (const [k, f] of Object.entries(fns)) {
        if (Object.getOwnPropertyNames(f).sort().join() !== 'length,name') bad.push(k + ':' + Object.getOwnPropertyNames(f));
        try { new f(); bad.push(k + ':new'); } catch (e) { if (!/is not a constructor/.test(e.message)) bad.push(k + ':' + e.message); }
      }
      return bad;`)
    expect(r).toEqual([])
  })

  it('readPixels trả đúng số thực', async () => {
    const r = await run(ids[kind], `
      const g = el(8, 8).getContext('webgl2'); if (!g || !g.getExtension('EXT_color_buffer_float')) return 'no-float';
      const t = g.createTexture(); g.bindTexture(g.TEXTURE_2D, t); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA32F, 8, 8, 0, g.RGBA, g.FLOAT, null);
      g.bindFramebuffer(g.FRAMEBUFFER, g.createFramebuffer()); g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, t, 0);
      g.clearColor(0.5, 0.25, 2.5, -1.75); g.clear(g.COLOR_BUFFER_BIT);
      const o = new Float32Array(256); g.readPixels(0, 0, 8, 8, g.RGBA, g.FLOAT, o);
      return [...new Set(o)];`)
    expect(r).toEqual([0.5, 0.25, 2.5, -1.75])
  })
})

// Dựng một đoạn âm thanh như các trang fingerprint hay làm; trả buffer từ promise và từ sự kiện complete.
const RENDER = `const render = async (setup) => { const o = new OfflineAudioContext(1, 5000, 44100); let ev; o.oncomplete = (e) => { ev = e.renderedBuffer; };
  if (setup) { const s = o.createOscillator(), c = o.createDynamicsCompressor(); s.type = 'triangle'; s.frequency.value = 10000; s.connect(c); c.connect(o.destination); s.start(0); }
  const b = await o.startRendering(); for (let i = 0; !ev && i < 50; i++) await new Promise((r) => setTimeout(r, 10)); return [b, ev]; };
  const bytes = (f) => hash(new Uint8Array(f.slice().buffer));`

describe('profile mới: âm thanh', () => {
  it('buffer do trang tự ghi đọc lại nguyên vẹn', async () => {
    const r = await run(ids.fresh, `const b = new AudioBuffer({ length: 2000, sampleRate: 44100 }), d = new Float32Array(2000).map((_, i) => Math.sin(i * 1.7));
      b.copyToChannel(d, 0); const first = same(b.getChannelData(0), d); b.getChannelData(0).set(d); return [first, same(b.getChannelData(0), d)];`)
    expect(r).toEqual([true, true])
  })

  it('âm thanh dựng ra: mọi đường đọc khớp nhau và lặp lại được', async () => {
    const r = await run(ids.fresh, `${RENDER} const [b, ev] = await render(true), c = new Float32Array(5000); b.copyFromChannel(c, 0);
      const [b2] = await render(true); return [bytes(b.getChannelData(0)), bytes(c), bytes(ev.getChannelData(0)), bytes(b.getChannelData(0)), bytes(b2.getChannelData(0))];`)
    expect(new Set(r).size).toBe(1)
  })

  it('đoạn im lặng vẫn toàn số 0', async () => {
    expect(await run(ids.fresh, `${RENDER} const [b] = await render(false); return b.getChannelData(0).every((v) => v === 0);`)).toBe(true)
  })

  it('hai profile có âm thanh khác nhau', async () => {
    const body = `${RENDER} return bytes((await render(true))[0].getChannelData(0));`
    expect(await run(ids.fresh, body)).not.toBe(await run(ids.other, body))
  })
})

const GPU = `const read = (c, t) => { const g = c.getContext(t), a = [g.getParameter(0x9245), g.getParameter(0x9246)]; g.getExtension('WEBGL_debug_renderer_info'); return [a, [g.getParameter(0x9245), g.getParameter(0x9246)]]; };`

describe('profile mới: WebGL', () => {
  it('tên GPU chỉ có sau khi bật WEBGL_debug_renderer_info, như Chrome gốc', async () => {
    const r = await run(ids.fresh, `${GPU} return { page: read(el(8, 8), 'webgl'), page2: read(el(8, 8), 'webgl2'), worker: await inWorker(${JSON.stringify(GPU + "return read(new OffscreenCanvas(8, 8), 'webgl');")}) };`)
    const want = [[null, null], [seeds.fresh.webgl.vendor, seeds.fresh.webgl.renderer]]
    expect(r).toEqual({ page: want, page2: want, worker: want })
  })

  it('xóa nền một màu rồi readPixels ra đúng màu', async () => {
    const r = await run(ids.fresh, `const g = el(64, 64).getContext('webgl'); g.clearColor(0.2, 0.4, 0.6, 1); g.clear(g.COLOR_BUFFER_BIT);
      const o = new Uint8Array(64*64*4); g.readPixels(0,0,64,64,g.RGBA,g.UNSIGNED_BYTE,o); return [...new Set(o)];`)
    expect(r).toEqual([51, 102, 153, 255])
  })
})

describe('profile cũ giữ nguyên fingerprint', () => {
  it('âm thanh và cách trả tên GPU không đổi', async () => {
    const r = await run(ids.legacy, `${GPU} const b = new AudioBuffer({ length: 2000, sampleRate: 44100 }); b.copyToChannel(new Float32Array(2000).map((_, i) => ((i * 37) % 64) / 4096), 0);
      return { audio: hash(new Uint8Array(b.getChannelData(0).slice().buffer)), gpu: read(el(8, 8), 'webgl') };`)
    const gpu = [seeds.legacy.webgl.vendor, seeds.legacy.webgl.renderer]
    expect(r).toEqual({ audio: 98987, gpu: [gpu, gpu] })
  })

  it('canvas trong worker vẫn là giá trị gốc', async () => {
    const r = await run(ids.legacy, `const p = pattern(32, 32); return [hash(p.data), await inWorker(pattern + ';const x = new OffscreenCanvas(32,32).getContext("2d"); x.putImageData(pattern(32,32),0,0); return hash(x.getImageData(0,0,32,32).data);')];`)
    expect(r[1]).toBe(r[0])
  })

  // Giá trị chốt từ code trước khi sửa (canvasNoise = 1234, dữ liệu không phụ thuộc GPU).
  it('canvas, WebGL và rect không đổi', async () => {
    const r = await run(ids.legacy, `
      const c = el(64, 64), x = c.getContext('2d'); x.putImageData(pattern(64, 64), 0, 0);
      const g = el(64, 64).getContext('webgl'); g.clearColor(0.2, 0.4, 0.6, 1); g.clear(g.COLOR_BUFFER_BIT);
      const o = new Uint8Array(64*64*4); g.readPixels(0,0,64,64,g.RGBA,g.UNSIGNED_BYTE,o);
      const b = document.getElementById('p').getBoundingClientRect();
      return { image: hash(x.getImageData(0,0,64,64).data), url: hash(new TextEncoder().encode(c.toDataURL())), gl: hash(o), rect: [b.x, b.y].map((v) => v.toFixed(6)).join() };`)
    expect(r).toEqual({ image: 3585177476, url: 1698922796, gl: 391656343, rect: '0.007216,0.008652' })
  })
})
