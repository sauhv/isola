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
    canvasNoise: s.canvasNoise,
    audioNoise: s.audioNoise,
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
${PAGE_BODY}
${UA_DATA}
})();`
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
    uaData: uaDataConfig(fp)
  }
  return `(() => {
const C = ${JSON.stringify(config)};
${PRELUDE}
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
    if (p === 0x9245) return C.webgl.vendor;
    if (p === 0x9246) return C.webgl.renderer;
    return orig.apply(this, arguments);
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
  const wrapped = function () {
    try { return custom.apply(this, arguments); } catch (e) { return orig.apply(this, arguments); }
  };
  Object.defineProperty(wrapped, 'name', { value: orig.name });
  Object.defineProperty(wrapped, 'length', { value: orig.length });
  mask(wrapped, orig.name);
  const d = Object.getOwnPropertyDescriptor(proto, prop);
  Object.defineProperty(proto, prop, { value: wrapped, writable: d.writable, enumerable: d.enumerable, configurable: true });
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
    if (p === 0x9245) return C.webgl.vendor;
    if (p === 0x9246) return C.webgl.renderer;
    return orig.apply(this, arguments);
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

// --- Audio: nhiễu rất nhỏ, tất định, mỗi buffer chỉ một lần ---
if (window.AudioBuffer) {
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
function webglNoise(data) {
  if (!data || !data.length) return;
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
  if (!P) continue;
  method(P.prototype, 'readPixels', (orig) => function (x, y, w, h, fmt, type, pixels) {
    orig.apply(this, arguments);
    webglNoise(pixels);
  });
}

// --- ClientRects: lệch dưới một pixel, tất định theo seed (ổn định mỗi profile) ---
{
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
    const setter = mask(function (fn) {
      if (typeof fn === 'function') {
        const wrap = function (ev) { if (ev && ev.candidate && leaks(ev.candidate.candidate)) return; return fn.apply(this, arguments); };
        return origSet.call(this, wrap);
      }
      return origSet.call(this, fn);
    }, 'set onicecandidate');
    Object.defineProperty(RTCPeerConnection.prototype, 'onicecandidate', { get: ocd.get, set: setter, enumerable: ocd.enumerable, configurable: true });
  }
  for (const prop of ['localDescription', 'currentLocalDescription']) {
    const d = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, prop);
    if (d && d.get) {
      const orig = d.get;
      const g = mask(function () {
        try { const sd = orig.call(this); if (!sd) return sd; return { type: sd.type, sdp: stripSdp(sd.sdp), toJSON: sd.toJSON ? sd.toJSON.bind(sd) : undefined }; } catch (e) { return orig.call(this); }
      }, 'get ' + prop);
      Object.defineProperty(RTCPeerConnection.prototype, prop, { get: g, set: d.set, enumerable: d.enumerable, configurable: true });
    }
  }
}
`
