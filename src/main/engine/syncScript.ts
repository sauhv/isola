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
  /** Địa chỉ đích của link và thứ tự trong các link cùng đích (ảnh, tiêu đề...). '' = không phải link thật. */
  link: string
  nth: number
  /** Ô nhập chữ: 'pass' hoặc 'text' ('' = không phải). `alone`: ô nhập chữ duy nhất nhìn thấy được. */
  field: '' | 'text' | 'pass'
  alone: boolean
  path: string
}

export type SyncAction =
  /** `mods`: Alt 1, Ctrl 2, Meta 4, Shift 8 (Ctrl+bấm và nút giữa mở link ở tab mới). */
  /** x, y: vị trí trong khung trang, dùng khi bấm vào chỗ trống. */
  | { t: 'click'; el: ElementDesc; x: number; y: number; fx: number; fy: number; count: number; button: 'left' | 'middle'; mods: number }
  | { t: 'hover'; el: ElementDesc; fx: number; fy: number }
  /** Chuột đang đi qua, theo tọa độ khung trang. */
  | { t: 'move'; x: number; y: number }
  /** Kéo (thanh trượt, chọn chữ, bản đồ): bắt đầu trên một phần tử, sau đó theo khoảng cách đã kéo. */
  | { t: 'drag'; el: ElementDesc; fx: number; fy: number }
  | { t: 'dragmove'; dx: number; dy: number }
  | { t: 'dragend'; dx: number; dy: number }
  /** Trang có đang giữ bàn phím không (không thì là thanh địa chỉ, hoặc cửa sổ khác). */
  | { t: 'focus'; on: boolean }
  | { t: 'input'; el: ElementDesc; value: string }
  | { t: 'set'; el: ElementDesc; values: string[]; labels: string[] }
  | { t: 'key'; el: ElementDesc | null; key: string; shift: boolean }
  | { t: 'scroll'; el: ElementDesc | null; x: number; y: number }
  /** Trang của tab này vừa hiện ra: người dùng chuyển sang tab này. */
  | { t: 'activate' }
  /** Trang vừa tải xong ở một document mới. */
  | { t: 'nav'; url: string; kind: string }

export type LocateResult = { ok: true; x?: number; y?: number; same?: boolean; text?: string; width?: number } | { ok: false; reason: 'missing' | 'covered' }

/** Tham số theo dõi trên link: khác nhau theo tài khoản và lần tải, không đổi trang đích. */
const TRACK = /^(utm_.*|fbclid|gclid|igsh|si|pp|ved|ei|sei|sca_esv|sxsrf|usg|__cft__.*|__tn__|__xts__.*)$/
export const cleanUrl = (url: string): string => {
  const u = new URL(url)
  for (const k of [...u.searchParams.keys()]) if (TRACK.test(k)) u.searchParams.delete(k)
  return u.href
}

/** Hàm dùng chung cho hai phía: cách đọc chữ của phần tử phải giống hệt nhau thì mới so được. */
const COMMON = String.raw`
  const UI = 'a,button,input,textarea,select,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[contenteditable=""],[contenteditable=true]';
  const TEXT_TYPES = new Set(['text','search','email','url','tel','password','number','']);
  const typeOf = (el) => (el.localName === 'input' || el.localName === 'button') ? (el.getAttribute('type') || '').toLowerCase() : '';
  const isText = (el) => el.localName === 'textarea' || (el.localName === 'input' && TEXT_TYPES.has(typeOf(el))) || el.isContentEditable === true;
  // Link bọc ngoài một khối thường có khung 0x0: dùng phần tử con đầu tiên có khung thay cho nó.
  const boxed = (el) => {
    const has = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    return has(el) ? el : [...el.querySelectorAll('*')].find(has) || el;
  };
  const rectOf = (el) => boxed(el).getBoundingClientRect();
  const visible = (el) => { const b = boxed(el), r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && b.checkVisibility({ visibilityProperty: true }); };
  const fieldOf = (el) => !isText(el) ? '' : typeOf(el) === 'password' ? 'pass' : 'text';
  const fields = (root, kind) => [...root.querySelectorAll('input,textarea,[contenteditable=""],[contenteditable=true]')].filter((e) => fieldOf(e) === kind && visible(e));
  // Cùng một link nhưng chữ có thể khác theo tài khoản, và trang gắn thêm mã theo dõi riêng cho từng lần tải.
  const TRACK = ${TRACK};
  const linkOf = (el) => {
    if (el.localName !== 'a' || !/^https?:$/.test(el.protocol)) return '';
    const u = new URL(el.href);
    if (u.href.split('#')[0] === location.href.split('#')[0]) return '';
    for (const k of [...u.searchParams.keys()]) if (TRACK.test(k)) u.searchParams.delete(k);
    return u.href;
  };
  const sameLink = (root, link) => [...root.querySelectorAll('a[href]')].filter((a) => linkOf(a) === link);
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

/** Ở cửa sổ làm theo: chờ cú bấm gửi qua Windows tới được trang (true) hoặc bị giao diện Chrome giữ (false). */
export const ARM_CLICK = `globalThis.__isolaHit = new Promise((r) => {
  const on = () => { off(); r(true); };
  const off = () => window.removeEventListener('mouseup', on, true);
  window.addEventListener('mouseup', on, true);
  setTimeout(() => { off(); r(false); }, 250);
}); 0`
export const WAIT_CLICK = 'globalThis.__isolaHit'

/** Ghi thao tác ở cửa sổ chính. `initial`: gắn vào trang đang mở sẵn, không báo điều hướng. */
export function buildCaptureScript(initial: boolean): string {
  return String.raw`(() => {
  if (window !== window.top || globalThis.__isolaSync) return;
  ${COMMON}
  const ctl = new AbortController();
  const doc = Date.now() + '-' + Math.random();
  let buffer = [], waiting = [], seq = 0;
  const deliver = () => { const w = waiting.shift(); if (w) w({ doc, events: buffer }); };
  // Đợi hết microtask để các thao tác phát cùng lúc (gõ xong + Enter) đi chung một lượt.
  const emit = (a) => {
    // Vị trí chuột chỉ cần cái mới nhất.
    if (a.t === 'move' && buffer.length && buffer[buffer.length - 1].a.t === 'move') buffer.pop();
    buffer.push({ n: ++seq, at: Date.now(), a });
    queueMicrotask(deliver);
  };
  const next = (ackDoc, last) => new Promise((resolve) => {
    if (ackDoc === doc) buffer = buffer.filter((e) => e.n > last);
    if (buffer.length) { resolve({ doc, events: buffer }); return; }
    waiting.push(resolve);
    // Hạn chờ lệch nhau: các lượt mà cùng hết hạn thì có lúc không lượt nào đang nghe.
    setTimeout(() => { const i = waiting.indexOf(resolve); if (i >= 0) { waiting.splice(i, 1); resolve({ doc, events: [] }); } }, ${HEARTBEAT_MS} * (0.5 + Math.random() / 2));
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
    const link = linkOf(el);
    const nth = link ? sameLink(root, link).indexOf(el) : 0;
    const field = fieldOf(el), all = field ? fields(root, field) : [];
    return { host: root instanceof ShadowRoot ? describe(root.host) : null, tag, type: typeOf(el), text: ui ? textOf(el) : '', ui, sels, link, nth, field, alone: all.length === 1 && all[0] === el, path: parts.join('>') };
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
    // Để trang kịp tự sửa nội dung ô (định dạng số điện thoại...) rồi mới đọc.
    timer = setTimeout(flush, 0);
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
    const el = e.button === 0 || e.button === 1 ? uiTarget(e) : null;
    // Nút giữa chỉ có nghĩa với link; chỗ khác là cuộn tự động của Chrome.
    if (!el || pickerLike(el) || (e.button === 1 && !el.closest('a[href]'))) return;
    const r = rectOf(el);
    if (!r.width || !r.height) return;
    const mods = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    // Link, ảnh và phần tử draggable: Chrome mở phiên kéo của Windows, chép sang sẽ giữ mất chuột của máy.
    const drag = e.button === 0 && !el.closest('a[href],img,[draggable=true]');
    down = { x: e.clientX, y: e.clientY, b: e.button, drag, dragging: false, m: { t: 'click', el: describe(el), x: e.clientX, y: e.clientY, fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height, count: Math.min(3, e.detail || 1), button: e.button === 1 ? 'middle' : 'left', mods } };
  });
  on('mouseup', (e) => {
    const d = down; down = null;
    if (d && d.dragging) { emit({ t: 'dragend', dx: e.clientX - d.x, dy: e.clientY - d.y }); return; }
    if (d && e.button === d.b && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8) emit(d.m);
  });

  // Di chuột: gửi vị trí liên tục, tối đa mỗi 16ms, luôn gửi vị trí cuối.
  let moveTimer = 0, moved = null;
  const sendMove = () => {
    moveTimer = 0;
    if (!moved) return;
    const e = moved; moved = null;
    const d = down;
    if (d && (e.buttons & 1)) {
      if (!d.dragging) {
        if (!d.drag || Math.hypot(e.x - d.x, e.y - d.y) < 8) return;
        d.dragging = true;
        emit({ t: 'drag', el: d.m.el, fx: d.m.fx, fy: d.m.fy });
      }
      emit({ t: 'dragmove', dx: e.x - d.x, dy: e.y - d.y });
    } else if (!e.buttons) emit({ t: 'move', x: e.x, y: e.y });
    moveTimer = setTimeout(sendMove, 16);
  };
  on('mousemove', (e) => { moved = { x: e.clientX, y: e.clientY, buttons: e.buttons }; if (!moveTimer) sendMove(); });
  // Chuột dừng ở một phần tử thì trỏ lại đúng phần tử đó, phòng khi bố cục hai cửa sổ lệch nhau.
  let hoverTimer = 0;
  on('mouseover', (e) => {
    clearTimeout(hoverTimer);
    if (e.buttons) return;
    const el = uiTarget(e);
    if (!el || el === document.body || el === document.documentElement) return;
    hoverTimer = setTimeout(() => {
      const r = rectOf(el);
      if (el.isConnected && r.width && r.height) emit({ t: 'hover', el: describe(el), fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height });
    }, 60);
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

  // --- cuộn ---
  // Cả trang thì luôn gửi: lăn chuột trên iframe (quảng cáo) hay kéo thanh cuộn không để lại sự kiện nào
  // ở đây. Khung con thì chỉ khi người dùng vừa thao tác, vì băng chuyền ảnh tự cuộn liên tục.
  let held = false;
  on('mousedown', () => { held = true; });
  on('mouseup', () => { held = false; });
  on('wheel', () => { lastUser = Date.now(); });
  on('mousemove', (e) => { if (e.buttons) lastUser = Date.now(); else held = false; });
  // Gửi ngay lần đầu, sau đó tối đa một lần mỗi 30ms, và luôn gửi vị trí cuối.
  const scrolls = new Map();
  const sendScroll = (target) => {
    if (target === document) emit({ t: 'scroll', el: null, x: scrollX, y: scrollY });
    else if (target.isConnected) emit({ t: 'scroll', el: describe(target), x: target.scrollLeft, y: target.scrollTop });
    scrolls.set(target, false);
    setTimeout(() => { if (scrolls.get(target)) sendScroll(target); else scrolls.delete(target); }, 30);
  };
  on('scroll', (e) => {
    const target = e.target;
    if (scrolls.has(target)) { scrolls.set(target, true); return; }
    if (target !== document && ((!held && Date.now() - lastUser > 1000) || isText(target))) return;
    sendScroll(target);
  });

  const nav = (kind) => { if (/^https?:$/.test(location.protocol)) emit({ t: 'nav', url: location.href, kind }); };
  on('visibilitychange', () => { if (document.visibilityState === 'visible') emit({ t: 'activate' }); });
  const focusState = () => setTimeout(() => { if (document.visibilityState === 'visible') emit({ t: 'focus', on: document.hasFocus() }); }, 0);
  on('focus', (e) => { if (e.target === window) focusState(); });
  on('blur', (e) => { if (e.target === window) focusState(); });
  focusState();
  if (!${initial}) nav((performance.getEntriesByType('navigation')[0] || {}).type || 'navigate');

  globalThis.__isolaSync = { next, stop: () => { clearTimeout(timer); clearTimeout(hoverTimer); clearTimeout(moveTimer); ctl.abort(); delete globalThis.__isolaSync; } };
})()`
}

/**
 * Biểu thức chạy ở cửa sổ làm theo: tìm phần tử tương ứng rồi chuẩn bị thao tác. Không chắc đúng phần
 * tử thì báo lệch chứ không đoán, vì bấm nhầm nút tệ hơn bỏ qua.
 */
export function buildApplyExpression(action: Exclude<SyncAction, { t: 'nav' | 'activate' | 'move' | 'dragmove' | 'dragend' | 'focus' }>): string {
  return String.raw`((a) => {
  ${COMMON}
  const locate = (d, asHost) => {
    let root = document;
    if (d.host) { const h = locate(d.host, true); root = h && h.shadowRoot; if (!root) return null; }
    const ok = (el) => typeOf(el) === d.type && (asHost || visible(el));
    for (const s of d.sels) { const m = [...root.querySelectorAll(s)].filter(ok); if (m.length === 1) return m[0]; }
    if (d.link) { const m = sameLink(root, d.link); const e = [m[d.nth], ...m].find((n) => n && ok(n)); if (e) return e; }
    if (d.text) { const m = [...root.querySelectorAll(CSS.escape(d.tag))].filter((el) => ok(el) && textOf(el) === d.text); if (m.length === 1) return m[0]; }
    const p = root.querySelector(d.path);
    if (p && ok(p) && (!d.ui || textOf(p) === d.text)) return p;
    if (!d.field) return null;
    // Cùng một ô nhưng phiên bản Chrome hay bản thử nghiệm của trang dùng thẻ khác (textarea thay cho input).
    const all = fields(root, d.field);
    for (const s of d.sels) { const m = all.filter((el) => el.matches(s.slice(d.tag.length))); if (m.length === 1) return m[0]; }
    return d.alone && all.length === 1 ? all[0] : null;
  };
  const missing = { ok: false, reason: 'missing' };
  const el = a.el ? locate(a.el) : null;
  if (a.el && !el) {
    // Chỗ trống, chữ thường: hai cửa sổ có thể dựng trang khác nhau, bấm đúng vị trí là đủ. Nhưng nếu ở
    // cửa sổ này vị trí đó lại là nút hay link thì thôi.
    if (a.t !== 'click' || a.el.ui) return missing;
    let h = document.elementFromPoint(a.x, a.y);
    while (h && h.shadowRoot) { const n = h.shadowRoot.elementFromPoint(a.x, a.y); if (!n || n === h) break; h = n; }
    for (let n = h; n; n = n.parentElement || (n.getRootNode() instanceof ShadowRoot ? n.getRootNode().host : null)) if (n.matches(UI)) return missing;
    return h ? { ok: true, x: a.x, y: a.y, width: innerWidth } : missing;
  }

  if (a.t === 'scroll') { (el || window).scrollTo({ left: a.x, top: a.y, behavior: 'instant' }); return { ok: true }; }
  if (a.t === 'key') { if (el && el.getRootNode().activeElement !== el) el.focus({ preventScroll: true }); return { ok: true }; }
  if (a.t === 'input') {
    if (el.getRootNode().activeElement !== el) el.focus({ preventScroll: true });
    const v = a.value, cur = el.isContentEditable ? el.innerText : el.value;
    if (cur === v) return { ok: true, same: true };
    // Chỉ chọn đoạn khác nhau rồi thay, để ô không bị xóa trắng và gõ lại sau mỗi phím.
    if (el.isContentEditable) {
      getSelection().selectAllChildren(el);
      if (!cur.trim() || !v.startsWith(cur) || v.includes('\n')) return { ok: true, text: v };
      let n = el; while (n.lastChild) n = n.lastChild;
      if (n.nodeType !== 3) return { ok: true, text: v };
      getSelection().collapse(n, n.data.length);
      return { ok: true, text: v.slice(cur.length) };
    }
    const max = Math.min(cur.length, v.length);
    let p = 0, s = 0;
    while (p < max && cur[p] === v[p]) p++;
    if (p && /[\ud800-\udbff]/.test(v[p - 1])) p--;
    while (s < max - p && cur[cur.length - 1 - s] === v[v.length - 1 - s]) s++;
    if (s && /[\udc00-\udfff]/.test(v[v.length - s])) s--;
    // Ô email/number không cho chọn một đoạn: thay cả ô.
    try { el.setSelectionRange(p, cur.length - s); } catch { el.select(); return { ok: true, text: v }; }
    return { ok: true, text: v.slice(p, v.length - s) };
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
  const point = (fx, fy) => { const r = rectOf(el); return { x: r.left + r.width * fx, y: r.top + r.height * fy }; };
  const inside = (p) => p.x >= 0 && p.y >= 0 && p.x < innerWidth && p.y < innerHeight;
  // Popup che mất phần tử thì điểm bấm trúng thứ khác: coi là lệch.
  const hits = (p) => { const h = el.getRootNode().elementFromPoint(p.x, p.y); return !!h && (el.contains(h) || (h.closest('label') || {}).control === el); };
  if (a.t === 'hover') { const p = point(a.fx, a.fy); return inside(p) && hits(p) ? { ok: true, x: p.x, y: p.y } : missing; }
  if (!inside(point(a.fx, a.fy))) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  for (const p of [point(a.fx, a.fy), point(0.5, 0.5)]) if (inside(p) && hits(p)) return { ok: true, x: p.x, y: p.y, width: innerWidth };
  return { ok: false, reason: 'covered' };
})(${JSON.stringify(action)})`
}
