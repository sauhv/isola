import type { EffectiveFingerprint } from './seed'

/**
 * Script chạy đầu mỗi document (Page.addScriptToEvaluateOnNewDocument), trước mọi script của trang.
 * Chỉ ghi đè phần CDP không làm được: deviceMemory, screen + orientation, devicePixelRatio,
 * WebGL vendor/renderer, WebGPU adapter, nhiễu canvas/audio ổn định, mediaDevices, giọng đọc
 * (SpeechSynthesis), WebRTC (disable hoặc lọc IP nội bộ).
 *
 * Nguyên tắc:
 * - Không tải gì từ mạng, không dùng Math.random: nhiễu tất định theo seed + nội dung.
 * - Hàm ghi đè giả toString() như hàm native và ném "Illegal invocation" như bản gốc.
 * - Không để lại biến global.
 */
export function buildPageScript(fp: EffectiveFingerprint): string {
  const s = fp.seed
  const config = {
    cores: s.hardware.cores,
    memory: s.hardware.memoryGb,
    languages: fp.languages,
    screen: {
      width: s.screen.width,
      height: s.screen.height,
      availWidth: s.screen.width,
      availHeight: fp.catalog.availHeight,
      colorDepth: s.screen.colorDepth,
      dpr: s.screen.dpr
    },
    realScreen: fp.realScreen,
    webgpuMode: fp.webgpuMode,
    webgl: s.webgl,
    noise: s.noise,
    canvasNoise: s.canvasNoise,
    audioNoise: s.audioNoise,
    audioGain: audioGain(s.audioNoise),
    cameras: s.mediaDevices.cameras,
    mics: s.mediaDevices.mics,
    webrtc: s.webrtc,
    doNotTrack: s.doNotTrack ?? null,
    voices: voicesFor(s.os, fp.language),
    webgpu: webgpuFor(s.webgl),
    uaData: uaDataConfig(fp)
  }
  return `(() => {
const C = ${JSON.stringify(config)};
${PRELUDE}
${CANVAS}
${PAGE_BODY}
${UA_DATA}
})();`
}

/**
 * Hệ số âm lượng của profile mới, lệch 0,5 đến 1,5 phần triệu. Các trang cộng biên độ của vài trăm mẫu làm mã,
 * nên đổi lẻ tẻ vài mẫu cho rất ít tổng khác nhau (nhiều profile trùng mã); đổi đều cả đoạn thì tách được.
 */
export function audioGain(audioNoise: number): number {
  return 1 + (5000 + audioNoise) * 1e-10
}

/** Script cho worker (dedicated/shared/service): WorkerNavigator không chịu ảnh hưởng của Page domain. */
export function buildWorkerScript(fp: EffectiveFingerprint): string {
  const config = {
    cores: fp.seed.hardware.cores,
    memory: fp.seed.hardware.memoryGb,
    languages: fp.languages,
    webgl: fp.seed.webgl,
    webgpuMode: fp.webgpuMode,
    webgpu: webgpuFor(fp.seed.webgl),
    noise: fp.seed.noise,
    canvasNoise: fp.seed.canvasNoise,
    uaData: uaDataConfig(fp)
  }
  return `(() => {
const C = ${JSON.stringify(config)};
${PRELUDE}
${CANVAS}
if (typeof WorkerNavigator !== 'undefined') {
  getter(WorkerNavigator.prototype, 'hardwareConcurrency', () => C.cores);
  getter(WorkerNavigator.prototype, 'deviceMemory', () => C.memory);
  const langs = Object.freeze(C.languages.slice());
  getter(WorkerNavigator.prototype, 'languages', () => langs);
  getter(WorkerNavigator.prototype, 'language', () => langs[0]);
}
// WebGL trong worker (OffscreenCanvas) phải khai GPU y hệt trang chính, nếu không
// worker lộ GPU thật của máy -> trang/worker lệch GPU, bị CreepJS bắt là nói dối.
for (const P of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
  if (!P) continue;
  method(P.prototype, 'getParameter', (orig) => function (p) {
    if (p !== 0x9245 && p !== 0x9246) return orig.apply(this, arguments);
    // Chrome trả null khi trang chưa bật WEBGL_debug_renderer_info; vẫn trả tên GPU là lộ ngay
    // (BrowserScan: "WebGL exception"). Profile cũ giữ cách cũ.
    if (C.noise === 2 && orig.apply(this, arguments) === null) return null;
    return p === 0x9245 ? C.webgl.vendor : C.webgl.renderer;
  });
}
// WebGPU trong worker: khớp trang chính (off = xoá gpu; match = adapter khớp WebGL; real = để nguyên).
if (C.webgpuMode === 'off') {
  try { delete WorkerNavigator.prototype.gpu; } catch (e) {}
} else if (C.webgpuMode !== 'real' && typeof GPUAdapterInfo !== 'undefined') {
  getter(GPUAdapterInfo.prototype, 'vendor', () => C.webgpu.vendor);
  getter(GPUAdapterInfo.prototype, 'architecture', () => C.webgpu.architecture);
  getter(GPUAdapterInfo.prototype, 'device', () => C.webgpu.device);
  getter(GPUAdapterInfo.prototype, 'description', () => C.webgpu.description);
}
${UA_DATA}
})();`
}

type Voice = { name: string; lang: string; default: boolean; localService: boolean; voiceURI: string }

/**
 * Danh sách giọng đọc chuẩn theo hệ điều hành, giấu giọng thật của máy (giọng cài thêm lộ
 * ngôn ngữ/locale thật). Giữ bộ giọng tiêu biểu để khớp OS mà profile khai báo.
 */
function voicesFor(os: 'windows' | 'macos', language: string): Voice[] {
  const v = (name: string, lang: string, def = false): Voice => ({ name, lang, default: def, localService: true, voiceURI: name })
  if (os === 'macos') {
    return [
      v('Samantha', 'en-US', true),
      v('Alex', 'en-US'),
      v('Daniel', 'en-GB'),
      v('Karen', 'en-AU'),
      v('Moira', 'en-IE')
    ]
  }
  const list: Voice[] = [
    v('Microsoft David - English (United States)', 'en-US', true),
    v('Microsoft Zira - English (United States)', 'en-US'),
    v('Microsoft Mark - English (United States)', 'en-US')
  ]
  // Thêm giọng theo ngôn ngữ profile nếu khác tiếng Anh (một giọng Microsoft tiêu biểu).
  const base = (language || 'en-US').split('-')[0]
  const extra: Record<string, Voice> = {
    vi: v('Microsoft An - Vietnamese (Vietnam)', 'vi-VN'),
    ja: v('Microsoft Nanami - Japanese (Japan)', 'ja-JP'),
    ko: v('Microsoft SunHi - Korean (Korea)', 'ko-KR'),
    zh: v('Microsoft Huihui - Chinese (Simplified, PRC)', 'zh-CN'),
    de: v('Microsoft Katja - German (Germany)', 'de-DE'),
    fr: v('Microsoft Denise - French (France)', 'fr-FR'),
    es: v('Microsoft Elvira - Spanish (Spain)', 'es-ES'),
    pt: v('Microsoft Francisca - Portuguese (Brazil)', 'pt-BR'),
    ru: v('Microsoft Svetlana - Russian (Russia)', 'ru-RU'),
    th: v('Microsoft Premwadee - Thai (Thailand)', 'th-TH')
  }
  if (extra[base]) list.push(extra[base])
  return list
}

/** Thông tin adapter WebGPU khớp họ GPU của WebGL (giấu GPU thật, tránh lệch với WebGL). */
function webgpuFor(webgl: { vendor: string; renderer: string }): { vendor: string; architecture: string; device: string; description: string } {
  const s = `${webgl.vendor} ${webgl.renderer}`.toLowerCase()
  const vendor = s.includes('nvidia')
    ? 'nvidia'
    : s.includes('amd') || s.includes('radeon')
      ? 'amd'
      : s.includes('apple')
        ? 'apple'
        : 'intel'
  // architecture/device/description để trống như Chrome khi chưa bật origin trial (tránh đoán sai).
  return { vendor, architecture: '', device: '', description: '' }
}

/**
 * Giá trị high-entropy Client Hints theo seed. Gọi getHighEntropyValues ngay đầu document
 * trả giá trị thật của máy (CDP override chưa tới renderer, đo trên CfT 155), nên phải phủ lại.
 */
function uaDataConfig(fp: EffectiveFingerprint) {
  const m = fp.userAgentMetadata
  return {
    brands: m.brands,
    fullVersionList: m.fullVersionList,
    uaFullVersion: m.fullVersion,
    platform: m.platform,
    platformVersion: m.platformVersion,
    architecture: m.architecture,
    bitness: m.bitness,
    model: m.model,
    mobile: m.mobile,
    wow64: m.wow64,
    formFactors: m.formFactors
  }
}

const UA_DATA = String.raw`
if (typeof NavigatorUAData !== 'undefined') {
  method(NavigatorUAData.prototype, 'getHighEntropyValues', (orig) => function () {
    return orig.apply(this, arguments).then((v) => {
      for (const k of Object.keys(C.uaData)) {
        if (k in v) v[k] = JSON.parse(JSON.stringify(C.uaData[k]));
      }
      return v;
    });
  });
}
`

// Công cụ chung: giả toString native, getter ném Illegal invocation, thay method giữ tên/độ dài.
const PRELUDE = String.raw`
const nativeToString = Function.prototype.toString;
const masks = new WeakMap();
const toString = { toString() { return masks.has(this) ? masks.get(this) : nativeToString.call(this); } }.toString;
masks.set(toString, 'function toString() { [native code] }');
Object.defineProperty(Function.prototype, 'toString', { value: toString, writable: true, configurable: true, enumerable: false });
const mask = (fn, name) => { masks.set(fn, 'function ' + name + '() { [native code] }'); return fn; };
const isProto = Object.prototype.isPrototypeOf;
function getter(proto, prop, value) {
  const d = Object.getOwnPropertyDescriptor(proto, prop);
  if (!d || !d.get) return;
  const orig = d.get;
  const g = Object.getOwnPropertyDescriptor({ get [prop]() {
    if (!isProto.call(proto, this)) throw new TypeError('Illegal invocation');
    // Fail-safe: lỗi khi tính giá trị giả thì trả giá trị thật, không làm sập trang.
    try { return value(); } catch (e) { return orig.call(this); }
  } }, prop).get;
  mask(g, 'get ' + prop);
  Object.defineProperty(proto, prop, { get: g, set: d.set, enumerable: d.enumerable, configurable: true });
}
function method(proto, prop, make) {
  const orig = proto && proto[prop];
  if (typeof orig !== 'function') return;
  const custom = make(orig);
  // Fail-safe: nếu logic ghi đè ném lỗi, lùi về hành vi gốc. Đảm bảo fingerprint không bao giờ
  // làm sập script của trang (nguyên nhân trắng màn hình trên trang nặng như đăng nhập Facebook).
  // Viết dạng method rút gọn: giống hàm native ở chỗ không có 'prototype' và không new được.
  const wrapped = { [prop]() {
    try { return custom.apply(this, arguments); } catch (e) { return orig.apply(this, arguments); }
  } }[prop];
  Object.defineProperty(wrapped, 'name', { value: orig.name });
  Object.defineProperty(wrapped, 'length', { value: orig.length });
  mask(wrapped, orig.name);
  const d = Object.getOwnPropertyDescriptor(proto, prop);
  Object.defineProperty(proto, prop, { value: wrapped, writable: d.writable, enumerable: d.enumerable, configurable: true });
}
`

/**
 * Nhiễu canvas của profile mới, chung cho trang và worker. Nhiễu là hàm thuần của (seed, màu pixel, 4 pixel
 * kề), áp lại lần nữa không đổi gì, nên mọi đường đọc và mọi bản sao đều cho cùng pixel. Chỉ đụng vào:
 * - canvas có vẽ chữ hoặc đường cong (chỗ máy thật khác nhau vì khử răng cưa), hoặc canvas WebGL;
 * - pixel khác cả 4 pixel kề. Mảng một màu, ô màu và putImageData đọc lại nguyên vẹn.
 */
const CANVAS = String.raw`
if (C.noise === 2 && typeof OffscreenCanvas !== 'undefined') {
  const OC = OffscreenCanvas, O2D = OffscreenCanvasRenderingContext2D.prototype;
  const ocGetContext = OC.prototype.getContext;
  const ocRead = O2D.getImageData, ocPut = O2D.putImageData, ocDraw = O2D.drawImage;
  const H = globalThis.HTMLCanvasElement, H2D = globalThis.CanvasRenderingContext2D;
  const hGetContext = H && H.prototype.getContext, hPut = H2D && H2D.prototype.putImageData;
  const createElement = H && Document.prototype.createElement;
  // canvas cần nhiễu → không gian màu của nó.
  const drawn = new WeakMap();
  const LOW = 0xFFFEFEFE;

  // out: w×h pixel tại (x,y). big: cùng vùng nới thêm 1 pixel mỗi phía. Trả true nếu có pixel nửa trong suốt bị đổi.
  function perturb(out, big, x, y, w, h, cw, ch) {
    const b = new Uint32Array(big.buffer, big.byteOffset, big.length >> 2), W = w + 2;
    let soft = false;
    for (let j = 0; j < h; j++) {
      if (y + j < 1 || y + j >= ch - 1) continue;
      for (let i = 0; i < w; i++) {
        if (x + i < 1 || x + i >= cw - 1) continue;
        const p = (j + 1) * W + i + 1, k = b[p] & LOW, alpha = b[p] >>> 24;
        if (!alpha || k === (b[p - 1] & LOW) || k === (b[p + 1] & LOW) || k === (b[p - W] & LOW) || k === (b[p + W] & LOW)) continue;
        let s = Math.imul(k ^ Math.imul(C.canvasNoise, 2654435761), 2246822519);
        s = Math.imul(s ^ (s >>> 15), 3266489917); s = (s ^ (s >>> 16)) >>> 0;
        if (s & 3) continue;
        const o = (j * w + i) * 4 + ((s >>> 2) % 3);
        out[o] = (out[o] & 254) | ((s >>> 8) & 1);
        if (alpha < 255) soft = true;
      }
    }
    return soft;
  }
  function noisyRead(read, ctx, cw, ch, x, y, w, h, settings) {
    const img = read.call(ctx, x, y, w, h, settings);
    if (!(img.data instanceof Uint8ClampedArray)) return img;
    const big = read.call(ctx, x - 1, y - 1, w + 2, h + 2, settings);
    if (!perturb(img.data, big.data, x, y, w, h, cw, ch)) return img;
    // Pixel nửa trong suốt bị làm tròn khi ghi vào canvas; đi qua canvas để khớp với toDataURL.
    const t = ocGetContext.call(new OC(w, h), '2d', { colorSpace: img.colorSpace });
    ocPut.call(t, img, 0, 0);
    return ocRead.call(t, 0, 0, w, h, settings);
  }
  // Bản sao đã có nhiễu của một canvas, null nếu canvas không cần nhiễu.
  function noisyCopy(canvas, html) {
    const w = canvas.width, h = canvas.height;
    if (!drawn.has(canvas) || !w || !h) return null;
    const opts = { colorSpace: drawn.get(canvas) };
    const t = ocGetContext.call(new OC(w, h), '2d', opts);
    ocDraw.call(t, canvas, 0, 0);
    const img = noisyRead(ocRead, t, w, h, 0, 0, w, h);
    const copy = html ? createElement.call(document, 'canvas') : new OC(w, h);
    copy.width = w; copy.height = h;
    (html ? hPut : ocPut).call((html ? hGetContext : ocGetContext).call(copy, '2d', opts), img, 0, 0);
    return copy;
  }

  for (const P of [H2D && H2D.prototype, O2D]) {
    if (!P) continue;
    const mark = (ctx) => { if (!drawn.has(ctx.canvas)) drawn.set(ctx.canvas, ctx.getContextAttributes().colorSpace); };
    for (const name of ['fillText', 'strokeText', 'fill', 'stroke']) {
      method(P, name, (orig) => function () { const r = orig.apply(this, arguments); mark(this); return r; });
    }
    method(P, 'drawImage', (orig) => function (src) {
      const r = orig.apply(this, arguments);
      if (drawn.has(src)) mark(this);
      return r;
    });
    method(P, 'getImageData', (orig) => function (x, y, w, h, settings) {
      if (arguments.length < 4 || !drawn.has(this.canvas)) return orig.apply(this, arguments);
      x |= 0; y |= 0; w |= 0; h |= 0;
      if (w < 0) { x += w; w = -w; }
      if (h < 0) { y += h; h = -h; }
      return noisyRead(orig, this, this.canvas.width, this.canvas.height, x, y, w, h, settings);
    });
  }
  for (const P of [H && H.prototype, OC.prototype]) {
    if (!P) continue;
    method(P, 'getContext', (orig) => function (type) {
      const ctx = orig.apply(this, arguments);
      if (ctx && /webgl/.test(type) && !drawn.has(this)) drawn.set(this, 'srgb');
      return ctx;
    });
  }
  if (H) for (const name of ['toDataURL', 'toBlob']) {
    method(H.prototype, name, (orig) => function () { return orig.apply(noisyCopy(this, true) || this, arguments); });
  }
  method(OC.prototype, 'convertToBlob', (orig) => function () { return orig.apply(noisyCopy(this) || this, arguments); });
  // Ảnh rời khỏi canvas mang sẵn nhiễu, vì sang trang khác hoặc worker khác thì không còn dấu để nhận ra.
  method(OC.prototype, 'transferToImageBitmap', (orig) => function () {
    const copy = noisyCopy(this);
    const own = orig.call(this); // luôn gọi: canvas gốc phải bị làm trống như bản native
    if (!copy) return own;
    own.close();
    return orig.call(copy);
  });
  // Trong worker hàm này nằm ở prototype của global chứ không ở chính global.
  let scope = globalThis;
  while (scope && !Object.prototype.hasOwnProperty.call(scope, 'createImageBitmap')) scope = Object.getPrototypeOf(scope);
  method(scope, 'createImageBitmap', (orig) => function (src, ...rest) { return orig.call(this, noisyCopy(src) || src, ...rest); });

  // readPixels: chỉ khung hình hiển thị. Framebuffer riêng thường chứa dữ liệu tính toán, không được đụng.
  for (const G of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
    if (!G) continue;
    const param = G.prototype.getParameter, v2 = G === globalThis.WebGL2RenderingContext;
    method(G.prototype, 'readPixels', (orig) => function (x, y, w, h, fmt, type, out) {
      orig.apply(this, arguments);
      if (arguments.length !== 7 || fmt !== 0x1908 || type !== 0x1401 || !(out instanceof Uint8Array || out instanceof Uint8ClampedArray)) return;
      if (!(w > 0 && h > 0) || out.length < w * h * 4 || param.call(this, v2 ? 0x8CAA : 0x8CA6)) return;
      if (v2 && (param.call(this, 0x0D02) || param.call(this, 0x0D03) || param.call(this, 0x0D04))) return;
      const big = new Uint8Array((w + 2) * (h + 2) * 4);
      orig.call(this, x - 1, y - 1, w + 2, h + 2, fmt, type, big);
      perturb(out, big, x, y, w, h, this.drawingBufferWidth, this.drawingBufferHeight);
    });
  }
}
`

const PAGE_BODY = String.raw`
// --- navigator ---
getter(Navigator.prototype, 'deviceMemory', () => C.memory);
getter(Navigator.prototype, 'hardwareConcurrency', () => C.cores);
const langs = Object.freeze(C.languages.slice());
getter(Navigator.prototype, 'languages', () => langs);
getter(Navigator.prototype, 'language', () => langs[0]);
if (C.doNotTrack !== null) { getter(Navigator.prototype, 'doNotTrack', () => C.doNotTrack); }

// --- screen ---
// Lab (realScreen) dùng màn hình THẬT: không ghi đè screen/dpr. Lý do: CSS media query
// (device-width/height, resolution) đọc màn hình thật ở tầng compositor mà JS không che được;
// nếu spoof screen sẽ lệch với media query -> bị bắt. Để thật thì screen = media = window, nhất quán.
if (!C.realScreen) {
  getter(Screen.prototype, 'width', () => C.screen.width);
  getter(Screen.prototype, 'height', () => C.screen.height);
  getter(Screen.prototype, 'availWidth', () => C.screen.availWidth);
  getter(Screen.prototype, 'availHeight', () => C.screen.availHeight);
  getter(Screen.prototype, 'availLeft', () => 0);
  getter(Screen.prototype, 'availTop', () => 0);
  getter(Screen.prototype, 'colorDepth', () => C.screen.colorDepth);
  getter(Screen.prototype, 'pixelDepth', () => C.screen.colorDepth);
  const d = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
  if (d && d.get) {
    const g = Object.getOwnPropertyDescriptor({ get devicePixelRatio() { return C.screen.dpr; } }, 'devicePixelRatio').get;
    mask(g, 'get devicePixelRatio');
    Object.defineProperty(window, 'devicePixelRatio', { get: g, set: d.set, enumerable: d.enumerable, configurable: true });
  }
}
// Hướng màn hình: desktop luôn landscape-primary / 0 độ (đồng nhất mọi profile).
if (window.ScreenOrientation) {
  getter(ScreenOrientation.prototype, 'type', () => 'landscape-primary');
  getter(ScreenOrientation.prototype, 'angle', () => 0);
}

// --- WebGL: chỉ đổi UNMASKED_VENDOR/RENDERER (0x9245 / 0x9246) ---
for (const P of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
  if (!P) continue;
  method(P.prototype, 'getParameter', (orig) => function (p) {
    if (p !== 0x9245 && p !== 0x9246) return orig.apply(this, arguments);
    // Chrome trả null khi trang chưa bật WEBGL_debug_renderer_info; vẫn trả tên GPU là lộ ngay
    // (BrowserScan: "WebGL exception"). Profile cũ giữ cách cũ.
    if (C.noise === 2 && orig.apply(this, arguments) === null) return null;
    return p === 0x9245 ? C.webgl.vendor : C.webgl.renderer;
  });
}

// --- Canvas: nhiễu tất định theo seed + nội dung, chỉ đổi bit thấp, bỏ qua pixel trong suốt ---
const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
const origPutImageData = CanvasRenderingContext2D.prototype.putImageData;
const origDrawImage = CanvasRenderingContext2D.prototype.drawImage;
const origGetContext = HTMLCanvasElement.prototype.getContext;
const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
const origToBlob = HTMLCanvasElement.prototype.toBlob;
const origCreateElement = Document.prototype.createElement;
function noisify(data) {
  let h = (C.canvasNoise * 2654435761) >>> 0;
  for (let i = 0; i < data.length; i += 61) h = Math.imul(h ^ data[i], 16777619) >>> 0;
  let s = h || 1;
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
  const pixels = data.length >> 2;
  const count = Math.max(1, Math.min(pixels, Math.floor(pixels / 300)));
  for (let k = 0; k < count; k++) {
    const px = next() % pixels;
    if (data[px * 4 + 3] === 0) continue;
    const i = px * 4 + (next() % 3);
    data[i] ^= 1;
  }
}
function noisyCopy(canvas) {
  const w = canvas.width, h = canvas.height;
  if (!w || !h) return null;
  const tmp = origCreateElement.call(document, 'canvas');
  tmp.width = w; tmp.height = h;
  const ctx = origGetContext.call(tmp, '2d');
  origDrawImage.call(ctx, canvas, 0, 0);
  const img = origGetImageData.call(ctx, 0, 0, w, h);
  noisify(img.data);
  origPutImageData.call(ctx, img, 0, 0);
  return tmp;
}
// Chỉ cho profile cũ; profile mới dùng khối CANVAS (chung cho trang và worker).
if (C.noise !== 2) {
method(CanvasRenderingContext2D.prototype, 'getImageData', (orig) => function () {
  const img = orig.apply(this, arguments);
  noisify(img.data);
  return img;
});
method(HTMLCanvasElement.prototype, 'toDataURL', (orig) => function () {
  const copy = noisyCopy(this);
  return orig.apply(copy || this, arguments);
});
method(HTMLCanvasElement.prototype, 'toBlob', (orig) => function () {
  const copy = noisyCopy(this);
  return orig.apply(copy || this, arguments);
});
}

// --- Audio ---
if (C.noise === 2) {
  // Profile mới: ghi nhiễu một lần vào âm thanh do OfflineAudioContext dựng ra (chỗ các máy thật khác nhau),
  // nên getChannelData, copyFromChannel hay phát lại đều cho cùng mẫu. Buffer trang tự ghi thì không đụng:
  // ghi vào rồi đọc ra khác đi là cách BrowserScan và CreepJS phát hiện. Nhân chứ không cộng để im lặng vẫn là 0.
  if (window.OfflineAudioContext && window.OfflineAudioCompletionEvent) {
    const read = AudioBuffer.prototype.getChannelData;
    const baked = new WeakSet();
    const bake = (buffer) => {
      if (baked.has(buffer)) return buffer;
      baked.add(buffer);
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const arr = read.call(buffer, c);
        for (let i = 0; i < arr.length; i++) arr[i] *= C.audioGain;
      }
      return buffer;
    };
    method(OfflineAudioContext.prototype, 'startRendering', (orig) => function () { return orig.apply(this, arguments).then(bake); });
    const d = Object.getOwnPropertyDescriptor(OfflineAudioCompletionEvent.prototype, 'renderedBuffer');
    const g = mask(Object.getOwnPropertyDescriptor({ get renderedBuffer() { return bake(d.get.call(this)); } }, 'renderedBuffer').get, 'get renderedBuffer');
    Object.defineProperty(OfflineAudioCompletionEvent.prototype, 'renderedBuffer', { get: g, set: d.set, enumerable: d.enumerable, configurable: true });
  }
} else if (window.AudioBuffer) {
  // Profile cũ: nhiễu rất nhỏ, tất định, mỗi buffer chỉ một lần.
  const touched = new WeakSet();
  method(AudioBuffer.prototype, 'getChannelData', (orig) => function (channel) {
    const arr = orig.apply(this, arguments);
    if (!touched.has(arr)) {
      touched.add(arr);
      let s = ((C.audioNoise * 2246822519) ^ (channel + 1)) >>> 0 || 1;
      for (let i = 0; i < arr.length; i += 97) {
        s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
        arr[i] += ((s % 2001) - 1000) * 1e-10;
      }
    }
    return arr;
  });
}

// --- WebGL Image: nhiễu readPixels (tất định theo seed, chỉ lật bit thấp vài byte) ---
const arrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
function webglNoise(data) {
  if (!data || !data.length) return;
  // Lật bit ép về số nguyên: 0.5 thành 1, làm hỏng dữ liệu tính toán của trang.
  if (/^Float/.test(arrayTag.call(data))) return;
  let h = (C.canvasNoise * 40503) >>> 0;
  for (let i = 0; i < data.length; i += 131) h = Math.imul(h ^ data[i], 2246822519) >>> 0;
  let s = h || 1;
  const count = Math.max(1, Math.min(data.length, Math.floor(data.length / 500)));
  for (let k = 0; k < count; k++) {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    data[s % data.length] ^= 1;
  }
}
for (const P of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
  if (!P || C.noise === 2) continue;
  method(P.prototype, 'readPixels', (orig) => function (x, y, w, h, fmt, type, pixels) {
    orig.apply(this, arguments);
    webglNoise(pixels);
  });
}

// --- ClientRects: chỉ profile cũ. Profile mới để giá trị thật: lệch một hàm thì mâu thuẫn với
// getClientRects/Range/offsetLeft, và phần tử ở (0,0) mà báo 0.007 thì tự nó đã là dấu hiệu lộ. ---
if (C.noise !== 2) {
  const DX = ((C.canvasNoise % 97) / 97) * 1e-2;
  const DY = ((C.canvasNoise % 89) / 89) * 1e-2;
  method(Element.prototype, 'getBoundingClientRect', (orig) => function () {
    const r = orig.apply(this, arguments);
    return new DOMRect(r.x + DX, r.y + DY, r.width, r.height);
  });
}

// --- mediaDevices: chỉ lọc bớt thiết bị thật theo seed (không bịa thiết bị giả) ---
if (window.MediaDevices) {
  method(MediaDevices.prototype, 'enumerateDevices', (orig) => function () {
    return orig.apply(this, arguments).then((list) => {
      let cams = 0, mics = 0;
      return list.filter((d) => {
        if (d.kind === 'videoinput') return cams++ < C.cameras;
        if (d.kind === 'audioinput') return mics++ < C.mics;
        return true;
      });
    });
  });
}

// --- SpeechSynthesis: danh sách giọng chuẩn theo OS (giấu giọng thật của máy) ---
if (typeof SpeechSynthesis !== 'undefined' && typeof SpeechSynthesisVoice !== 'undefined') {
  const voices = C.voices.map((v) => Object.create(SpeechSynthesisVoice.prototype, {
    name: { value: v.name, enumerable: true },
    lang: { value: v.lang, enumerable: true },
    default: { value: v.default, enumerable: true },
    localService: { value: v.localService, enumerable: true },
    voiceURI: { value: v.voiceURI, enumerable: true }
  }));
  method(SpeechSynthesis.prototype, 'getVoices', () => function () { return voices.slice(); });
}

// --- WebGPU ---
// 'off': tắt hẳn (xoá navigator.gpu, feature-detect ra false).
// 'real': không đụng — để lộ adapter thật của máy.
// 'match' (mặc định): adapter.info khớp họ GPU của WebGL (không lộ GPU thật).
if (C.webgpuMode === 'off') {
  try { delete Navigator.prototype.gpu; } catch (e) {}
} else if (C.webgpuMode !== 'real' && typeof GPUAdapterInfo !== 'undefined') {
  getter(GPUAdapterInfo.prototype, 'vendor', () => C.webgpu.vendor);
  getter(GPUAdapterInfo.prototype, 'architecture', () => C.webgpu.architecture);
  getter(GPUAdapterInfo.prototype, 'device', () => C.webgpu.device);
  getter(GPUAdapterInfo.prototype, 'description', () => C.webgpu.description);
}

// --- WebRTC ---
if (C.webrtc === 'disable') {
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate']) {
    try { delete window[k]; } catch (e) {}
  }
} else if (typeof RTCPeerConnection !== 'undefined') {
  // Giữ WebRTC hoạt động nhưng bỏ candidate 'host' mang IP nội bộ (10./192.168./172.16-31./169.254./127.),
  // tránh lộ IP LAN thật. Giữ srflx/relay (qua proxy/STUN) để kết nối vẫn chạy.
  const PRIV = /(^|[ :])(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/;
  const leaks = (c) => typeof c === 'string' && /\btyp host\b/.test(c) && PRIV.test(c);
  const stripSdp = (sdp) => typeof sdp === 'string'
    ? sdp.split(/\r\n|\n/).filter((l) => !(l.indexOf('a=candidate:') === 0 && leaks(l))).join('\r\n')
    : sdp;
  // onicecandidate là own-property của prototype (ghi đè an toàn, không đụng EventTarget kế thừa).
  const ocd = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'onicecandidate');
  if (ocd && ocd.set) {
    const origSet = ocd.set;
    const setter = mask(Object.getOwnPropertyDescriptor({ set onicecandidate(fn) {
      if (typeof fn === 'function') {
        const wrap = function (ev) { if (ev && ev.candidate && leaks(ev.candidate.candidate)) return; return fn.apply(this, arguments); };
        return origSet.call(this, wrap);
      }
      return origSet.call(this, fn);
    } }, 'onicecandidate').set, 'set onicecandidate');
    Object.defineProperty(RTCPeerConnection.prototype, 'onicecandidate', { get: ocd.get, set: setter, enumerable: ocd.enumerable, configurable: true });
  }
  for (const prop of ['localDescription', 'currentLocalDescription']) {
    const d = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, prop);
    if (d && d.get) {
      const orig = d.get;
      const g = mask(Object.getOwnPropertyDescriptor({ get [prop]() {
        try { const sd = orig.call(this); if (!sd) return sd; return { type: sd.type, sdp: stripSdp(sd.sdp), toJSON: sd.toJSON ? sd.toJSON.bind(sd) : undefined }; } catch (e) { return orig.call(this); }
      } }, prop).get, 'get ' + prop);
      Object.defineProperty(RTCPeerConnection.prototype, prop, { get: g, set: d.set, enumerable: d.enumerable, configurable: true });
    }
  }
}
`
