/**
 * Script của Synchronizer. Chạy trong isolated world riêng, nên trang web không thấy biến hay hàm
 * nào của Isola. Chỉ xử lý khung trang chính (chưa hỗ trợ iframe) và shadow DOM mở.
 */
export const SYNC_WORLD = 'isola-sync'

/** Mô tả một phần tử ở cửa sổ chính, đủ để tìm phần tử tương ứng ở cửa sổ khác. */
export interface ElementDesc {
  host: ElementDesc | null
  tag: string
  type: string
  text: string
  /** Phần tử tương tác (nút, link, ô nhập...): phải khớp cả chữ mới được bấm theo vị trí. */
  ui: boolean
  sels: string[]
  path: string
}

export type SyncAction =
  | { t: 'click'; el: ElementDesc; fx: number; fy: number; count: number }
  | { t: 'input'; el: ElementDesc; value: string }
  | { t: 'set'; el: ElementDesc; values: string[]; labels: string[] }
  | { t: 'key'; el: ElementDesc | null; key: string; shift: boolean }
  | { t: 'scroll'; el: ElementDesc | null; x: number; y: number }
  | { t: 'nav'; url: string; kind: string }

export type LocateResult = { ok: true; x?: number; y?: number; same?: boolean } | { ok: false; reason: 'missing' | 'covered' }

/** Hàm dùng chung cho hai phía: cách đọc chữ của phần tử phải giống hệt nhau thì mới so được. */
const COMMON = String.raw`
  const UI = 'a,button,input,textarea,select,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[contenteditable=""],[contenteditable=true]';
  const TEXT_TYPES = new Set(['text','search','email','url','tel','password','number','']);
  const typeOf = (el) => (el.localName === 'input' || el.localName === 'button') ? (el.getAttribute('type') || '').toLowerCase() : '';
  const isText = (el) => el.localName === 'textarea' || (el.localName === 'input' && TEXT_TYPES.has(typeOf(el))) || el.isContentEditable === true;
  const textOf = (el) => {
    let s = '';
    if (!isText(el) && el.localName !== 'select') {
      s = el.localName === 'input' ? (/^(button|submit|reset)$/.test(typeOf(el)) ? el.value : '') : (el.innerText || '');
    }
    s = s.trim() || el.getAttribute('aria-label') || el.getAttribute('title') || '';
    return s.replace(/\s+/g, ' ').trim().slice(0, 80);
  };
`

/** Thao tác kèm thời điểm xảy ra trong trang. */
export type SyncEvent = { n: number; at: number; a: SyncAction }
/** `doc` nhận dạng lần tải trang, vì số thứ tự `n` đếm lại từ đầu ở mỗi trang. */
export type SyncBatch = { doc: string; events: SyncEvent[] }

/**
 * Lấy các thao tác mới; chờ tới khi có hoặc hết HEARTBEAT_MS. null = trang chưa gắn script.
 * Trang giữ thao tác tới khi được xác nhận (`doc`, `last`), nên lượt hỏi bị hết hạn không làm mất thao tác.
 * Không dùng Runtime.addBinding: nếu không bật Runtime.enable thì binding mất sau mỗi lần chuyển trang.
 */
export const HEARTBEAT_MS = 1_000
export const pollCapture = (doc: string, last: number): string =>
  `globalThis.__isolaSync ? globalThis.__isolaSync.next(${JSON.stringify(doc)}, ${last}) : null`
export const STOP_CAPTURE = 'globalThis.__isolaSync && globalThis.__isolaSync.stop()'

/** Ghi thao tác ở cửa sổ chính. `initial`: gắn vào trang đang mở sẵn, không báo điều hướng. */
export function buildCaptureScript(initial: boolean): string {
  return String.raw`(() => {
  if (window !== window.top || globalThis.__isolaSync) return;
  ${COMMON}
  const ctl = new AbortController();
  const doc = Date.now() + '-' + Math.random();
  let buffer = [], waiting = null, seq = 0;
  const deliver = () => { if (!waiting) return; const w = waiting; waiting = null; w({ doc, events: buffer }); };
  // Đợi hết microtask để các thao tác phát cùng lúc (gõ xong + Enter) đi chung một lượt.
  const emit = (a) => { buffer.push({ n: ++seq, at: Date.now(), a }); queueMicrotask(deliver); };
  const next = (ackDoc, last) => new Promise((resolve) => {
    if (ackDoc === doc) buffer = buffer.filter((e) => e.n > last);
    waiting = resolve;
    if (buffer.length) deliver();
    else setTimeout(() => { if (waiting === resolve) deliver(); }, ${HEARTBEAT_MS});
  });
  const on = (type, fn) => window.addEventListener(type, (e) => { if (e.isTrusted) fn(e); }, { capture: true, passive: true, signal: ctl.signal });

  const q = (v) => '"' + v.replace(/["\\]/g, '\\$&') + '"';
  // id do framework sinh (có số dài, dấu hai chấm) khác nhau giữa các lần tải nên không dùng.
  const stableId = (id) => id && !/\d{3,}|:|^[0-9a-f-]{16,}$/i.test(id);
  const describe = (el) => {
    const root = el.getRootNode();
    const tag = el.localName;
    const sels = [];
    const add = (s) => { try { if (root.querySelectorAll(s).length === 1) sels.push(s); } catch {} };
    if (stableId(el.id)) add(tag + '[id=' + q(el.id) + ']');
    for (const a of ['data-testid', 'data-test', 'data-qa', 'name', 'aria-label', 'placeholder', 'href']) {
      const v = el.getAttribute(a);
      if (!v || v.length > 300 || v.includes('\n')) continue;
      add(tag + '[' + a + '=' + q(v) + ']');
      if (a === 'name' && el.getAttribute('value')) add(tag + '[name=' + q(v) + '][value=' + q(el.getAttribute('value')) + ']');
    }
    const parts = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      let i = 1;
      for (let p = n.previousElementSibling; p; p = p.previousElementSibling) if (p.localName === n.localName) i++;
      parts.unshift(CSS.escape(n.localName) + ':nth-of-type(' + i + ')');
    }
    const ui = el.matches(UI);
    return { host: root instanceof ShadowRoot ? describe(root.host) : null, tag, type: typeOf(el), text: ui ? textOf(el) : '', ui, sels, path: parts.join('>') };
  };
  const origin = (e) => { const n = e.composedPath()[0]; return n instanceof Element ? n : n && n.parentElement; };
  const uiTarget = (e) => { const n = origin(e); return n && (n.closest(UI) || n); };

  // --- gõ chữ: gửi cả nội dung ô thay vì từng phím, nên bộ gõ tiếng Việt và dán đều đúng ---
  let typing = null, timer = 0;
  const flush = () => {
    clearTimeout(timer);
    const el = typing; typing = null;
    if (!el || !el.isConnected) return;
    emit({ t: 'input', el: describe(el), value: el.isContentEditable ? el.innerText : el.value });
  };
  on('input', (e) => {
    let el = origin(e);
    if (el && el.isContentEditable) while (el.parentElement && el.parentElement.isContentEditable) el = el.parentElement;
    if (!el || !isText(el)) return;
    if (typing && typing !== el) flush();
    typing = el;
    clearTimeout(timer);
    timer = setTimeout(flush, 150);
  });
  on('focusout', flush);
  on('change', (e) => {
    const el = origin(e);
    if (!el || isText(el) || !('value' in el) || /^(checkbox|radio|file)$/.test(typeOf(el))) return;
    const opts = el.localName === 'select' ? [...el.selectedOptions] : null;
    emit({ t: 'set', el: describe(el), values: opts ? opts.map((o) => o.value) : [el.value], labels: opts ? opts.map((o) => o.text.trim()) : [] });
  });

  // --- chuột ---
  let lastUser = 0, down = null;
  const pickerLike = (el) => {
    const c = el.localName === 'label' ? el.control : el;
    // select và ô chọn ngày/màu đồng bộ qua 'change'; ô chọn file mở hộp thoại hệ thống nên bỏ qua.
    return !!c && (c.localName === 'select' || /^(file|date|time|datetime-local|month|week|color|range)$/.test(typeOf(c)));
  };
  on('mousedown', (e) => {
    lastUser = Date.now();
    flush();
    down = null;
    const el = e.button === 0 ? uiTarget(e) : null;
    if (!el || pickerLike(el)) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    down = { x: e.clientX, y: e.clientY, m: { t: 'click', el: describe(el), fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height, count: Math.min(3, e.detail || 1) } };
  });
  on('mouseup', (e) => {
    const d = down; down = null;
    // Kéo thả chưa hỗ trợ: nhả xa chỗ nhấn thì không phải cú bấm.
    if (d && e.button === 0 && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8) emit(d.m);
  });

  // --- phím điều khiển ---
  on('keydown', (e) => {
    lastUser = Date.now();
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const el = origin(e);
    if (!el) return;
    const page = el === document.body || el === document.documentElement;
    const text = isText(el);
    const send = () => { flush(); emit({ t: 'key', el: page ? null : describe(el), key: e.key, shift: e.shiftKey }); };
    if (e.key === 'Enter' && text && el.localName !== 'input') {
      // Enter xuống dòng đã nằm trong nội dung ô; chỉ gửi phím khi trang tự xử lý (gửi tin nhắn).
      flush();
      const m = { t: 'key', el: describe(el), key: 'Enter', shift: e.shiftKey };
      setTimeout(() => { if (e.defaultPrevented) emit(m); }, 0);
    } else if (/^(Enter|Tab|Escape)$/.test(e.key)) send();
    else if (/^Arrow(Up|Down)$/.test(e.key) && !page && el.localName !== 'textarea' && !el.isContentEditable) send();
    else if (/^(Arrow(Left|Right)| )$/.test(e.key) && !page && !text) send();
  });

  // --- cuộn: chỉ khi người dùng vừa thao tác, bỏ qua trang tự cuộn ---
  on('wheel', () => { lastUser = Date.now(); });
  on('mousemove', (e) => { if (e.buttons) lastUser = Date.now(); });
  const scrolls = new Map();
  on('scroll', (e) => {
    if (Date.now() - lastUser > 1000 || scrolls.has(e.target)) return;
    const target = e.target;
    if (target instanceof Element && isText(target)) return;
    scrolls.set(target, setTimeout(() => {
      scrolls.delete(target);
      if (target === document) emit({ t: 'scroll', el: null, x: scrollX, y: scrollY });
      else if (target.isConnected) emit({ t: 'scroll', el: describe(target), x: target.scrollLeft, y: target.scrollTop });
    }, 100));
  });

  const nav = (kind) => { if (/^https?:$/.test(location.protocol)) emit({ t: 'nav', url: location.href, kind }); };
  on('pageshow', (e) => { if (e.persisted) nav('back_forward'); });
  if (!${initial}) nav((performance.getEntriesByType('navigation')[0] || {}).type || 'navigate');

  globalThis.__isolaSync = { next, stop: () => { clearTimeout(timer); ctl.abort(); delete globalThis.__isolaSync; } };
})()`
}

/**
 * Biểu thức chạy ở cửa sổ làm theo: tìm phần tử tương ứng rồi chuẩn bị thao tác. Không chắc đúng phần
 * tử thì báo lệch chứ không đoán, vì bấm nhầm nút tệ hơn bỏ qua.
 */
export function buildApplyExpression(action: Exclude<SyncAction, { t: 'nav' }>): string {
  return String.raw`((a) => {
  ${COMMON}
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.checkVisibility({ visibilityProperty: true }); };
  const locate = (d, asHost) => {
    let root = document;
    if (d.host) { const h = locate(d.host, true); root = h && h.shadowRoot; if (!root) return null; }
    const ok = (el) => typeOf(el) === d.type && (asHost || visible(el));
    for (const s of d.sels) { const m = [...root.querySelectorAll(s)].filter(ok); if (m.length === 1) return m[0]; }
    if (d.text) { const m = [...root.querySelectorAll(CSS.escape(d.tag))].filter((el) => ok(el) && textOf(el) === d.text); if (m.length === 1) return m[0]; }
    const p = root.querySelector(d.path);
    return p && ok(p) && (!d.ui || textOf(p) === d.text) ? p : null;
  };
  const missing = { ok: false, reason: 'missing' };
  const el = a.el ? locate(a.el) : null;
  if (a.el && !el) return missing;

  if (a.t === 'scroll') { (el || window).scrollTo({ left: a.x, top: a.y, behavior: 'instant' }); return { ok: true }; }
  if (a.t === 'key') { if (el && el.getRootNode().activeElement !== el) el.focus({ preventScroll: true }); return { ok: true }; }
  if (a.t === 'input') {
    el.focus();
    if ((el.isContentEditable ? el.innerText : el.value) === a.value) return { ok: true, same: true };
    if (el.isContentEditable) getSelection().selectAllChildren(el); else el.select();
    return { ok: true };
  }
  if (a.t === 'set') {
    if (el.localName === 'select') {
      const opts = [...el.options];
      const pick = a.values.map((v, i) => opts.find((o) => o.value === v) || opts.find((o) => o.text.trim() === a.labels[i]));
      if (pick.some((o) => !o)) return missing;
      for (const o of opts) o.selected = pick.includes(o);
    } else el.value = a.values[0];
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }
  const point = (fx, fy) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width * fx, y: r.top + r.height * fy }; };
  const inside = (p) => p.x >= 0 && p.y >= 0 && p.x < innerWidth && p.y < innerHeight;
  // Popup che mất phần tử thì điểm bấm trúng thứ khác: coi là lệch.
  const hits = (p) => { const h = el.getRootNode().elementFromPoint(p.x, p.y); return !!h && (el.contains(h) || (h.closest('label') || {}).control === el); };
  if (!inside(point(a.fx, a.fy))) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  for (const p of [point(a.fx, a.fy), point(0.5, 0.5)]) if (inside(p) && hits(p)) return { ok: true, x: p.x, y: p.y };
  return { ok: false, reason: 'covered' };
})(${JSON.stringify(action)})`
}
