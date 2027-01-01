import { createRequire } from 'node:module'
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads'

/**
 * Chép thao tác trên phần giao diện của Chrome (thanh tab, thanh địa chỉ, nút, menu, popup, chuột phải)
 * từ cửa sổ chính sang cửa sổ khác ở cấp Windows. CDP không với tới phần này.
 *
 * Cách làm: hook chuột/phím chỉ-đọc trong một luồng riêng, rồi PostMessage tới cửa sổ kia ở cùng vị trí.
 * PostMessage không cần cửa sổ đó ở phía trước và không cướp bàn phím. Bấm và gõ trong trang vẫn do
 * syncScript lo, vì nó tìm được đúng nút khi bố cục lệch.
 *
 * Thanh địa chỉ không chép từng phím: bộ gõ tiếng Việt, bôi đen, dán và gợi ý của Chrome đều làm sai
 * lệch. Hook chỉ báo "vừa có phím", rồi luồng thứ hai đọc chữ đang có trên thanh địa chỉ và gõ phần khác
 * nhau vào cửa sổ kia, đọc lại tới khi khớp. Đọc qua UI Automation phải chờ Chrome trả lời, nên không được
 * làm trong luồng giữ hook (sẽ làm giật chuột cả máy). Nội dung không bị ghi lại hay gửi ra khỏi luồng.
 */
export type MirrorEvent =
  | { t: 'ready' }
  | { t: 'error'; message: string }
  /** Vừa nhấn chuột trên giao diện Chrome ở cửa sổ chính. */
  | { t: 'ui' }
  /** Vừa gõ vào thanh địa chỉ của các cửa sổ kia. */
  | { t: 'typed' }
  /** Nội bộ giữa hai luồng. 'tab': có thể vừa đổi tab, lấy lại mốc chứ không chép. */
  | { t: 'edit'; kind: EditKind }
  | MenuEvent

/** Nội bộ giữa hai luồng: chuột đang ở trên / vừa bấm một mục trong menu của cửa sổ chính. */
type MenuEvent =
  | { t: 'over'; h: number; x: number; y: number }
  | { t: 'pick'; h: number; popup: Rect; main: Rect }
type Rect = { x: number; y: number; w: number; ht: number }

type EditKind = 'text' | 'enter' | 'esc' | 'tab'

type Command =
  | { t: 'followers'; pids: number[] }
  | { t: 'paused'; on: boolean }
  /** Trang ở cửa sổ chính đang giữ bàn phím hay không. */
  | { t: 'page'; focused: boolean }
  /** Tab mới vừa mở: Chrome đã đặt con trỏ vào thanh địa chỉ. */
  | { t: 'omnibox' }
  /** Cửa sổ kia cũng đã mở xong tab mới đó: giờ mới được gõ, không thì chữ rơi vào tab cũ. */
  | { t: 'opened'; pid: number }
  | { t: 'escape'; pid: number }
  /** Bấm trái vào trang bằng chuột Windows, để con trỏ rời thanh địa chỉ. Tọa độ và bề rộng khung trang theo CSS px. */
  | { t: 'click'; pid: number; x: number; y: number; width: number }
  | { t: 'edit'; kind: EditKind }
  | MenuEvent
  | { t: 'stop' }
  /** Chỉ dùng trong test: đi qua đúng luồng xử lý của hook mà không chiếm chuột thật. */
  | { t: 'mouse'; msg: number; x: number; y: number }
  | { t: 'key'; vk: number }

interface Thread {
  worker: Worker
  port: MessagePort
}

const startThread = async (source: string, data: object, onEvent: (e: MirrorEvent) => void): Promise<Thread | null> => {
  const { port1, port2 } = new MessageChannel()
  const koffi = createRequire(import.meta.url).resolve('koffi')
  const worker = new Worker(source, { eval: true, workerData: { ...data, koffi, port: port2 }, transferList: [port2] })
  worker.unref()
  const ok = await new Promise<boolean>((resolve) => {
    worker.on('message', (e: MirrorEvent) => {
      if (e.t === 'ready') resolve(true)
      else if (e.t === 'error') {
        console.error('winMirror:', e.message)
        resolve(false)
      } else onEvent(e)
    })
    worker.once('error', (err) => {
      console.error('winMirror:', err.message)
      resolve(false)
    })
    worker.once('exit', () => resolve(false))
  })
  if (ok) return { worker, port: port1 }
  port1.close()
  await worker.terminate()
  return null
}

const stopThread = async ({ worker, port }: Thread): Promise<void> => {
  const exited = new Promise<void>((r) => worker.once('exit', () => r()))
  port.postMessage({ t: 'stop' } satisfies Command)
  await Promise.race([exited, new Promise((r) => setTimeout(r, 1_000).unref())])
  port.close()
  await worker.terminate()
}

export class WinMirror {
  private constructor(
    private readonly hooks: Thread,
    private readonly omnibox: Thread | null
  ) {}

  /** null nếu không phải Windows hoặc không gắn được hook; phần đồng bộ trong trang vẫn chạy bình thường. */
  static async start(leaderPid: number, followerPids: number[], onEvent: (e: MirrorEvent) => void): Promise<WinMirror | null> {
    if (process.platform !== 'win32') return null
    try {
      const data = { leaderPid, followerPids }
      const omnibox = await startThread(WIN + OMNIBOX, data, onEvent)
      const hooks = await startThread(WIN + HOOKS, data, (e) => (e.t === 'edit' || e.t === 'over' || e.t === 'pick' ? omnibox?.port.postMessage(e) : onEvent(e)))
      if (hooks) return new WinMirror(hooks, omnibox)
      if (omnibox) await stopThread(omnibox)
    } catch (err) {
      console.error('winMirror:', err)
    }
    return null
  }

  send(cmd: Command): void {
    this.hooks.port.postMessage(cmd)
    this.omnibox?.port.postMessage(cmd)
  }

  async stop(): Promise<void> {
    await Promise.all([stopThread(this.hooks), this.omnibox && stopThread(this.omnibox)])
  }
}

/** Phần chung của hai luồng. */
const WIN = String.raw`
const { parentPort, workerData, receiveMessageOnPort } = require('node:worker_threads');
const { leaderPid, port } = workerData;
const koffi = require(workerData.koffi);
const u = koffi.load('user32.dll');
koffi.struct('POINT', { x: 'long', y: 'long' });
koffi.struct('RECT', { l: 'long', t: 'long', r: 'long', b: 'long' });
const f = (s) => u.func(s);
const Post = f('bool __stdcall PostMessageW(intptr h, uint32 m, uintptr w, intptr l)');
const FindEx = f('intptr __stdcall FindWindowExW(intptr p, intptr c, str16 k, str16 t)');
const PidOf = f('uint32 __stdcall GetWindowThreadProcessId(intptr h, _Out_ uint32 *p)');
const Visible = f('bool __stdcall IsWindowVisible(intptr h)');
const Owner = f('intptr __stdcall GetWindow(intptr h, uint32 cmd)');
const GetRect = f('bool __stdcall GetWindowRect(intptr h, _Out_ RECT *r)');
const ToClient = f('bool __stdcall ScreenToClient(intptr h, _Inout_ POINT *p)');
f('intptr __stdcall SetThreadDpiAwarenessContext(intptr v)')(-4);

const pidOf = (h) => { const p = [0]; PidOf(h, p); return p[0]; };
const rect = (h) => { const r = {}; GetRect(h, r); return { x: r.l, y: r.t, w: r.r - r.l, ht: r.b - r.t }; };
const inRect = (r, x, y) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.ht;
/**
 * Cửa sổ của một tiến trình Chrome: cửa sổ lớn nhất không thuộc cửa sổ nào khác là chính, còn lại là
 * menu/popup. Không dựa vào khung trang bên trong: trang nội bộ (Downloads...) có lúc không có khung đó.
 */
const windows = (pid) => {
  const all = [];
  for (let h = 0; (h = Number(FindEx(0, h, 'Chrome_WidgetWin_1', null))); ) if (pidOf(h) === pid && Visible(h)) all.push({ h, ...rect(h) });
  // Cửa sổ trình duyệt có tiêu đề nên là Chrome_WidgetWin_1; menu có thể là _2.
  for (let h = 0; (h = Number(FindEx(0, h, 'Chrome_WidgetWin_2', null))); ) if (pidOf(h) === pid && Visible(h)) all.push({ h, ...rect(h) });
  const main = all.filter((w) => !Number(Owner(w.h, 4))).sort((a, b) => b.w * b.ht - a.w * a.ht)[0] || null;
  // Thanh trạng thái hiện địa chỉ link rất thấp: không phải menu.
  return { main, popups: all.filter((w) => w !== main && w.w > 60 && w.ht >= 48) };
};
const pack = (x, y) => ((y & 0xffff) << 16) | (x & 0xffff);
const EXTENDED = new Set([35, 36, 37, 38, 39, 40, 46]);
const postKey = (h, vk, scan) => {
  const l = 1 | ((scan & 0xff) << 16) | (EXTENDED.has(vk) ? 1 << 24 : 0);
  Post(h, 0x100, vk, l);
  Post(h, 0x101, vk, l | 0xc0000000);
};
/**
 * Menu này ở cửa sổ kia có giống hệt menu j.popup của cửa sổ chính không. Giống thì bấm theo vị trí. Khác cỡ
 * (Chrome khác phiên bản có số mục khác nhau) mà bấm theo vị trí là trúng mục khác, nên phải tìm theo tên.
 */
const twin = (main, popups, j) => popups
  .filter((w) => Math.abs(w.w - j.popup.w) <= 2 && Math.abs(w.ht - j.popup.ht) <= 2)
  .map((w) => [Math.abs((w.x - main.x) - (j.popup.x - j.main.x)) + Math.abs((w.y - main.y) - (j.popup.y - j.main.y)), w])
  .filter((e) => e[0] < 80).sort((a, b) => a[0] - b[0]).map((e) => e[1])[0];
const fail = (e) => parentPort.postMessage({ t: 'error', message: String(e && e.stack) });
`

const HOOKS = String.raw`
try {
const MOUSE = koffi.struct('MSLLHOOKSTRUCT', { pt: 'POINT', data: 'uint32', flags: 'uint32', time: 'uint32', extra: 'uintptr' });
const KEYB = koffi.struct('KBDLLHOOKSTRUCT', { vk: 'uint32', scan: 'uint32', flags: 'uint32', time: 'uint32', extra: 'uintptr' });
koffi.struct('MSG', { h: 'intptr', m: 'uint32', w: 'uintptr', l: 'intptr', time: 'uint32', pt: 'POINT', priv: 'uint32' });
const HOOK = koffi.proto('intptr __stdcall HookProc(int code, uintptr w, void *l)');
const SetHook = f('intptr __stdcall SetWindowsHookExW(int id, HookProc *fn, intptr mod, uint32 thread)');
const Unhook = f('bool __stdcall UnhookWindowsHookEx(intptr h)');
const NextHook = f('intptr __stdcall CallNextHookEx(intptr h, int code, uintptr w, void *l)');
const Peek = f('bool __stdcall PeekMessageW(_Out_ MSG *m, intptr h, uint32 a, uint32 b, uint32 rm)');
const Wait = f('uint32 __stdcall MsgWaitForMultipleObjectsEx(uint32 n, void *h, uint32 ms, uint32 mask, uint32 flags)');
const SendT = f('intptr __stdcall SendMessageTimeoutW(intptr h, uint32 m, uintptr w, intptr l, uint32 flags, uint32 ms, _Out_ uintptr *r)');
const FromPoint = f('intptr __stdcall WindowFromPoint(POINT p)');
const Ancestor = f('intptr __stdcall GetAncestor(intptr h, uint32 f)');
const Foreground = f('intptr __stdcall GetForegroundWindow()');
const SetPos = f('bool __stdcall SetWindowPos(intptr h, intptr after, int x, int y, int w, int ht, uint32 flags)');
const AsyncKey = f('int16 __stdcall GetAsyncKeyState(int vk)');
/** Khung trang của từng cửa sổ, tính theo lề: dùng lại khi trang nội bộ không có khung riêng. */
const insets = new Map();
const pageRects = (main) => {
  const all = [], m = rect(main);
  for (let c = 0; (c = Number(FindEx(main, c, 'Chrome_RenderWidgetHostHWND', null))); ) if (Visible(c)) all.push(rect(c));
  const page = all.filter((r) => r.w > m.w * 0.6).sort((a, b) => b.w - a.w)[0], i = insets.get(main);
  // Vừa đổi tab, Chrome 160 có lúc để khung trang ở sát mép trên cửa sổ (đúng cỡ, sai chỗ): tin theo thì bấm
  // vào trang lại trúng thanh tab. Trang luôn nằm sát đáy, nên tính lại từ đáy, chừa viền bằng viền trái.
  if (page && page.y - m.y < 60 && page.ht < m.ht - 60) page.y = m.y + m.ht - (page.x - m.x) - page.ht;
  if (page) insets.set(main, { x: page.x - m.x, y: page.y - m.y, w: m.w - page.w, ht: m.ht - page.ht });
  else if (i) all.push({ x: m.x + i.x, y: m.y + i.y, w: m.w - i.w, ht: m.ht - i.ht });
  return all;
};
const onPage = (main, x, y) => pageRects(main).some((r) => inRect(r, x, y));
const HTCLIENT = 1;
const hitTest = (h, x, y) => { const r = [0]; SendT(h, 0x84, 0, pack(x, y), 2, 50, r); return Number(r[0]); };

let followers = workerData.followerPids, paused = false, stop = false;
let pageFocused = true;
const jobs = [];
const DOWN = { 0x201: ['l', 1], 0x204: ['r', 2], 0x207: ['m', 16] };
const UP = { 0x202: 'l', 0x205: 'r', 0x208: 'm' };
let down = null;

let overAt = 0;
/** Trỏ chuột trong menu: nhớ tên mục đang trỏ, để biết menu con đang mở từ mục nào. */
function over(x, y) {
  if (paused || Date.now() - overAt < 40) return;
  overAt = Date.now();
  const h = Number(Ancestor(FromPoint({ x, y }), 2));
  if (h && pidOf(h) === leaderPid && Number(Owner(h, 4))) {
    lowerUntil = Date.now() + 2000;
    parentPort.postMessage({ t: 'over', h, x, y });
  }
}

function mouse(msg, x, y) {
  if (paused) return;
  if (msg === 0x200) return over(x, y);
  if (DOWN[msg]) {
    down = null;
    const h = Number(Ancestor(FromPoint({ x, y }), 2));
    if (!h || pidOf(h) !== leaderPid) return;
    const { main, popups } = windows(leaderPid);
    if (!main) return;
    const page = h === main.h && onPage(h, x, y);
    // Bấm ra ngoài để đóng menu: cú bấm này trang không thấy, nên phải tự đóng menu ở cửa sổ kia.
    if (h === main.h && popups.length) jobs.push({ t: 'dismiss', at: Date.now() });
    if (page) { if (DOWN[msg][0] !== 'r') return; }
    // Nút thu nhỏ, phóng to, đóng và viền cửa sổ: mỗi cửa sổ tự lo.
    else if (h === main.h && hitTest(h, x, y) !== HTCLIENT) return;
    else parentPort.postMessage({ t: 'ui' });
    if (h !== main.h) parentPort.postMessage({ t: 'over', h, x, y });
    down = { h, x, y, b: DOWN[msg][0], page, popup: h === main.h ? null : rect(h), main: rect(main.h) };
  } else if (UP[msg] && down) {
    const d = down; down = null;
    // Kéo tab hay kéo cửa sổ không phải cú bấm.
    if (d.b === UP[msg] && Math.hypot(x - d.x, y - d.y) < 8) {
      jobs.push({ t: 'click', at: Date.now(), ...d });
      if (d.popup && d.b === 'l') parentPort.postMessage({ t: 'pick', h: d.h, popup: d.popup, main: d.main });
      // Mục trong menu có thể là Dán/Cắt; bấm chỗ khác có thể là đổi tab.
      parentPort.postMessage({ t: 'edit', kind: d.popup ? 'text' : 'tab' });
    }
  }
}

/** Ctrl + phím nào thì có thể đổi chữ trên thanh địa chỉ: Backspace, Delete, V, X, Y, Z. */
const CTRL_EDIT = new Set([8, 46, 0x56, 0x58, 0x59, 0x5a]);
function key(vk, trusted) {
  if (paused || (!trusted && pidOf(Foreground()) !== leaderPid)) return;
  if (pageFocused) {
    if (vk === 27 && windows(leaderPid).popups.length) jobs.push({ t: 'dismiss', at: Date.now() });
    return;
  }
  const held = (k) => !trusted && (AsyncKey(k) & 0x8000) !== 0;
  const ctrl = held(0x11), alt = held(0x12);
  // Phím tắt (đổi tab, mở tab...) đã có đường riêng. Ctrl+Alt là AltGr.
  if (held(0x5b) || held(0x5c) || (alt && !ctrl) || (ctrl && !alt && !CTRL_EDIT.has(vk))) return;
  parentPort.postMessage({ t: 'edit', kind: vk === 13 ? 'enter' : vk === 27 ? 'esc' : 'text' });
}

const BUTTONS = { l: [0x201, 1, 0x202], r: [0x204, 2, 0x205], m: [0x207, 16, 0x208] };
/** true = xong (hoặc bỏ), false = thử lại sau: menu ở cửa sổ kia chưa kịp mở. */
function run(j, pid) {
  const { main, popups } = windows(pid);
  if (!main) return true;
  if (j.t === 'dismiss') { if (popups.length) postKey(main.h, 27, 1); return true; }
  let h = main.h, p;
  if (j.popup) {
    const same = twin(main, popups, j);
    if (!same) return false;
    h = same.h;
    p = { x: same.x + j.x - j.popup.x, y: same.y + j.y - j.popup.y };
  } else {
    const mr = rect(main.h);
    // Nút bên phải thanh công cụ bám mép phải, nên tính từ mép gần hơn khi hai cửa sổ khác cỡ.
    const dx = j.x - j.main.x;
    p = { x: dx > j.main.w / 2 && !j.page ? mr.x + mr.w - (j.main.w - dx) : mr.x + dx, y: mr.y + j.y - j.main.y };
    if (j.page !== onPage(main.h, p.x, p.y)) return true;
  }
  ToClient(h, p);
  const l = pack(p.x, p.y), [d, w, up] = BUTTONS[j.b];
  Post(h, 0x200, 0, l); Post(h, d, w, l); Post(h, up, 0, l);
  return true;
}

/** Popup đã thử đóng bằng Esc ở từng cửa sổ. */
const shut = new Map();
function command(c) {
  if (c.t === 'stop') stop = true;
  else if (c.t === 'followers') followers = c.pids;
  else if (c.t === 'paused') { paused = c.on; down = null; }
  else if (c.t === 'page') pageFocused = c.focused;
  else if (c.t === 'omnibox') pageFocused = false;
  else if (c.t === 'click') {
    const { main, popups } = windows(c.pid);
    // Gợi ý của thanh địa chỉ còn mở thì cú bấm có thể trúng một gợi ý: đóng trước, bên gọi sẽ bấm lại.
    // Esc không đóng được thì đó là thẻ xem trước của tab, hiện khi vừa đổi tab: không cản cú bấm.
    const old = shut.get(c.pid);
    if (main && popups.some((w) => w.h !== old)) { shut.set(c.pid, popups[0].h); postKey(main.h, 27, 1); return; }
    // Bảng gợi ý cũng là một khung trang trong cửa sổ, có thể to hơn trang nhưng không bao giờ rộng bằng.
    const all = main ? pageRects(main.h).sort((a, b) => b.w - a.w || b.ht - a.ht) : [], page = all[0];
    if (!page) return;
    const k = page.w / c.width, p = { x: Math.round(page.x + c.x * k), y: Math.round(page.y + c.y * k) };
    if (all.some((r) => r.w < page.w && r.y < page.y && inRect(r, p.x, p.y))) { postKey(main.h, 27, 1); return; }
    ToClient(main.h, p);
    const l = pack(p.x, p.y);
    Post(main.h, 0x200, 0, l); Post(main.h, 0x201, 1, l); Post(main.h, 0x202, 0, l);
  }
  else if (c.t === 'mouse') mouse(c.msg, c.x, c.y);
  else if (c.t === 'key') key(c.vk, true);
}

/**
 * Menu của cửa sổ kia mở gần như cùng lúc và có thể bung đè lên menu của cửa sổ chính (cửa sổ xếp hàng
 * dưới bung menu lên trên), khi đó người dùng bấm trúng nhầm menu. Đặt chúng xuống dưới menu của cửa sổ chính.
 */
const lowered = new Set();
let lowerUntil = 0, lowerAt = 0;
function lower() {
  const now = Date.now();
  if (now > lowerUntil) { lowerUntil = 0; lowered.clear(); return; }
  if (now - lowerAt < 25) return;
  lowerAt = now;
  const mine = windows(leaderPid).popups.at(-1);
  if (!mine) return;
  for (const pid of followers) for (const w of windows(pid).popups) {
    const key = w.h + ':' + mine.h;
    if (lowered.has(key)) continue;
    lowered.add(key);
    // Giữ nguyên chỗ và cỡ, không kích hoạt, không chờ tiến trình kia trả lời.
    SetPos(w.h, mine.h, 0, 0, 0, 0, 0x4000 | 0x10 | 0x2 | 0x1);
  }
}

const queues = new Map();
function pump() {
  if (jobs.length) lowerUntil = Date.now() + 2000;
  if (lowerUntil) lower();
  for (const j of jobs.splice(0)) {
    for (const pid of followers) { if (!queues.has(pid)) queues.set(pid, []); queues.get(pid).push(j); }
  }
  for (const [pid, q] of queues) {
    if (!followers.includes(pid) || paused) { q.length = 0; continue; }
    while (q.length && (run(q[0], pid) || Date.now() - q[0].at > 600)) q.shift();
  }
}

// Trong hook chỉ ghi nhận rồi trả về ngay, để không làm chậm chuột và phím của cả máy.
const guard = (fn) => { try { fn(); } catch (e) { fail(e); } };
const mouseProc = koffi.register((code, w, l) => {
  w = Number(w);
  if (code >= 0 && (DOWN[w] || UP[w] || w === 0x200)) guard(() => { const m = koffi.decode(l, MOUSE); mouse(w, m.pt.x, m.pt.y); });
  return NextHook(0, code, w, l);
}, koffi.pointer(HOOK));
const keyProc = koffi.register((code, w, l) => {
  if (code >= 0 && Number(w) === 0x100) guard(() => key(koffi.decode(l, KEYB).vk, false));
  return NextHook(0, code, w, l);
}, koffi.pointer(HOOK));
const mod = koffi.load('kernel32.dll').func('intptr __stdcall GetModuleHandleW(str16 n)')(null);
const hooks = [SetHook(14, mouseProc, mod, 0), SetHook(13, keyProc, mod, 0)];
if (hooks.some((h) => !Number(h))) throw new Error('SetWindowsHookEx that bai');
parentPort.postMessage({ t: 'ready' });
const msg = {};
while (!stop) {
  Wait(0, null, 10, 0x4ff, 4);
  while (Peek(msg, 0, 0, 0, 1)) {}
  for (let m; (m = receiveMessageOnPort(port)); ) guard(() => command(m.message));
  guard(pump);
}
hooks.forEach((h) => Unhook(h));
} catch (e) { fail(e); }
port.close();
`

/** Chép nội dung thanh địa chỉ. */
const OMNIBOX = String.raw`
try {
const ole = koffi.load('ole32.dll'), oa = koffi.load('oleaut32.dll');
const SysAlloc = oa.func('intptr __stdcall SysAllocString(str16 s)');
const SysFree = oa.func('void __stdcall SysFreeString(void *b)');
ole.func('int32 __stdcall CoInitializeEx(void *r, uint32 f)')(null, 0);
const guid = (s) => {
  const b = Buffer.from(s.replace(/-/g, ''), 'hex');
  return Buffer.concat([Buffer.from(b.subarray(0, 4)).reverse(), Buffer.from(b.subarray(4, 6)).reverse(), Buffer.from(b.subarray(6, 8)).reverse(), b.subarray(8)]);
};
const com = (name, args) => koffi.proto('int32 __stdcall ' + name + '(void *self' + args + ')');
const pOut = com('ComOut', ', _Out_ void **p'), pHwnd = com('ComHwnd', ', intptr h, _Out_ void **p'), pProp = com('ComProp', ', int id, void *v, _Out_ void **p');
const pFind = com('ComFind', ', int scope, void *c, _Out_ void **p'), pPattern = com('ComPattern', ', int id, void *iid, _Out_ void **p'), pRect = com('ComRect', ', _Out_ RECT *r'), pNone = com('ComNone', '');
/** Gọi hàm thứ i trong bảng hàm của đối tượng COM. */
const call = (self, i, proto, ...a) => {
  const hr = koffi.call(koffi.decode(koffi.decode(self, 'void *'), i * 8, 'void *'), proto, self, ...a);
  if (hr < 0) throw new Error('UIA 0x' + (hr >>> 0).toString(16));
};
const get = (self, i, proto, ...a) => { const r = [null]; call(self, i, proto, ...a, r); return r[0]; };
const release = (o) => { if (o) try { koffi.call(koffi.decode(koffi.decode(o, 'void *'), 16, 'void *'), pNone, o); } catch {} };

const made = [null];
ole.func('int32 __stdcall CoCreateInstance(void *c, void *o, uint32 x, void *i, _Out_ void **p)')(
  guid('ff48dba4-60ef-4201-aa87-54103eef594e'), null, 1, guid('30cbe57d-d9d0-452a-ab13-7ac5ac4825ee'), made);
if (!made[0]) throw new Error('Khong tao duoc UI Automation');
const uia = made[0];
// Tìm theo tên lớp vì nhãn của ô đổi theo ngôn ngữ của Chrome.
const variant = Buffer.alloc(24);
variant.writeUInt16LE(8, 0);
variant.writeBigInt64LE(BigInt(SysAlloc('OmniboxViewViews')), 8);
const isOmnibox = get(uia, 23, pProp, 30012, variant);
const pPoint = com('ComPoint', ', POINT p, _Out_ void **e');
const VALUE = guid('a94cd8b1-0844-4cd6-9d2d-640537ab39e9');

const boxes = new Map();
const boxOf = (h) => {
  if (boxes.has(h)) return boxes.get(h);
  const root = get(uia, 6, pHwnd, h);
  const el = get(root, 5, pFind, 4, isOmnibox);
  release(root);
  if (!el) return null;
  const b = { el, value: get(el, 14, pPattern, 10002, VALUE) };
  boxes.set(h, b);
  return b;
};
const read = (h) => {
  for (let again = false; ; again = true) {
    try {
      const b = boxOf(h);
      if (!b) return null;
      const s = get(b.value, 4, pOut);
      const text = s ? koffi.decode(s, 'char16', -1) : '';
      if (s) SysFree(s);
      return text;
    } catch {
      const b = boxes.get(h);
      if (b) { release(b.value); release(b.el); boxes.delete(h); }
      if (again) return null;
    }
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pids = workerData.followerPids, paused = false, pageFocused = true, target = null;
/** gen tăng khi hết lượt gõ (Enter, bấm vào trang, đổi tab): việc đang làm dở phải bỏ ngay. */
let gen = 0, reading = 0;
const state = new Map();
const stateOf = (pid) => { if (!state.has(pid)) state.set(pid, { open: false, busy: false, hold: 0 }); return state.get(pid); };
const leader = () => { const { main } = windows(leaderPid); return main ? read(main.h) : null; };
const end = () => { gen++; target = null; for (const f of state.values()) f.open = false; };

async function type(pid, f) {
  if (f.busy) return;
  f.busy = true;
  const my = gen;
  try {
    if (f.hold) {
      while (f.hold > Date.now() && gen === my) await sleep(10);
      f.hold = 0;
      // Tab mới có thanh địa chỉ trống; còn chữ nghĩa là chưa chuyển hẳn sang tab đó.
      for (let i = 0; i < 50 && gen === my; i++) { const { main } = windows(pid); if (!main || read(main.h) === '') break; await sleep(10); }
    }
    for (let tries = 0, last = null; gen === my && target !== null && tries < 6; tries++) {
      const want = target;
      if (want !== last) { tries = 0; last = want; }
      const { main } = windows(pid);
      if (!main || boxOf(main.h) === null) return;
      if (!f.open) {
        // Đặt con trỏ vào thanh địa chỉ; End để bỏ bôi đen và hiện đủ địa chỉ trước khi so.
        const r = {};
        call(boxOf(main.h).el, 43, pRect, r);
        const p = { x: r.l + 40, y: (r.t + r.b) >> 1 };
        if (p.x >= r.r) return;
        ToClient(main.h, p);
        const l = pack(p.x, p.y);
        Post(main.h, 0x200, 0, l); Post(main.h, 0x201, 1, l); Post(main.h, 0x202, 0, l);
        postKey(main.h, 35, 0x4f);
        f.open = true;
        parentPort.postMessage({ t: 'typed' });
        await sleep(20);
        if (gen !== my) return;
      }
      const cur = read(main.h);
      if (cur === null) return;
      if (cur !== want) {
        let same = 0;
        while (same < cur.length && same < want.length && cur[same] === want[same]) same++;
        // Chrome gom mọi ký tự đang chờ vào phím đứng trước nó, nên gõ ngay sau Backspace là mất chữ:
        // xóa xong, thấy đúng rồi mới gõ.
        const settle = async (text) => {
          for (let i = 0; i < 25 && gen === my; i++) { await sleep(4); if (read(main.h) === text) return true; }
          return false;
        };
        if (same < cur.length) {
          postKey(main.h, 35, 0x4f);
          for (let i = cur.length; i > same; i--) postKey(main.h, 8, 14);
          if (!(await settle(cur.slice(0, same))) || gen !== my) continue;
        }
        for (let i = same; i < want.length; i++) Post(main.h, 0x102, want.charCodeAt(i), 1);
        await settle(want);
      }
      if (gen === my && want === target && read(main.h) === want) return;
    }
  } catch (e) { fail(e); } finally {
    f.busy = false;
    // Có lượt gõ mới trong lúc lượt cũ đang dọn.
    if (gen !== my && target !== null) void type(pid, f);
  }
}

function check(apply) {
  if (paused || pageFocused) return;
  const text = leader();
  if (text === null || text === target) return;
  // Vừa mở trang nội bộ từ menu, không phải đang gõ: trang được mở bằng đường khác.
  if (/^chrome:/.test(text)) { target = text; return; }
  const first = target === null;
  target = text;
  if (!apply || first) return;
  for (const pid of pids) void type(pid, stateOf(pid));
}
/** Chữ hiện sau phím một chút, bộ gõ tiếng Việt còn sửa lại chữ vừa gõ: đọc vài lần. */
async function watch(delays, apply) {
  const my = ++reading, g = gen;
  for (const ms of delays) {
    await sleep(ms);
    if (my !== reading && !apply) return;
    if (g !== gen) return;
    check(apply);
  }
}
const rebase = () => { end(); void watch([0, 60], false); };

/** Tên mục đang trỏ ở từng menu của cửa sổ chính, theo thứ tự mở (menu cha trước). */
const names = new Map();
/** Như names nhưng chỉ giữ mục có menu con: chuột có thể lướt qua mục khác trên đường vào menu con. */
const holders = new Map();
const EXPAND = guid('619be086-1f4e-4ee4-bafa-210128738730');
const expandable = (el) => { let x = null; try { x = get(el, 14, pPattern, 10005, EXPAND); return !!x; } catch { return false; } finally { release(x); } };
const bstr = (s) => { const text = s ? koffi.decode(s, 'char16', -1) : ''; if (s) SysFree(s); return text; };
function over(c) {
  const open = windows(leaderPid).popups;
  for (const m of [names, holders]) for (const h of m.keys()) if (!open.some((w) => w.h === h)) m.delete(h);
  // Menu đang mở hoặc vừa đóng thì Chrome có thể báo lỗi: đọc lại một lần, không được thì giữ tên cũ.
  for (let i = 0; i < 2; i++) {
    let el = null;
    try {
      el = get(uia, 7, pPoint, { x: c.x, y: c.y });
      const n = el && bstr(get(el, 23, pOut));
      if (n) { names.set(c.h, n); if (expandable(el)) holders.set(c.h, n); }
      return;
    } catch {} finally { release(el); }
  }
}
/** Tâm của mục có đúng tên này trong một menu, null nếu không có. parent: mục phải có menu con. */
function itemAt(h, name, parent) {
  const v = Buffer.alloc(24), s = SysAlloc(name);
  v.writeUInt16LE(8, 0); v.writeBigInt64LE(BigInt(s), 8);
  let cond, root, el;
  try {
    cond = get(uia, 23, pProp, 30005, v);
    root = get(uia, 6, pHwnd, h);
    el = get(root, 5, pFind, 4, cond);
    if (!el || (parent && !expandable(el))) return null;
    const r = {};
    call(el, 43, pRect, r);
    return r.r > r.l && r.b > r.t ? { x: (r.l + r.r) >> 1, y: (r.t + r.b) >> 1 } : null;
  } catch { return null; } finally { release(el); release(root); release(cond); }
}
/** Bấm mục có tên này trong menu nào đang có nó. */
function press(popups, name, parent) {
  for (const w of popups) {
    const p = itemAt(w.h, name, parent);
    if (!p) continue;
    ToClient(w.h, p);
    const l = pack(p.x, p.y);
    Post(w.h, 0x200, 0, l); Post(w.h, 0x201, 1, l); Post(w.h, 0x202, 0, l);
    return true;
  }
  return false;
}

/**
 * Trỏ chuột vào mục có menu con thì Chrome tự mở sau một lúc. Ở cửa sổ kia chuột không nằm trên menu nên phải
 * bấm mục đó. Chỉ làm khi thấy menu con đã mở thật ở cửa sổ chính: bấm nhầm mục thường là chạy lệnh của nó.
 */
const opened = new Map();
let subUntil = 0, subTimer = null;
function submenus() {
  subTimer = null;
  if (paused || Date.now() > subUntil) return;
  subTimer = setTimeout(submenus, 60);
  // Menu mới nhất đứng đầu.
  const mine = windows(leaderPid).popups;
  if (mine.length < 2) { if (!mine.length) opened.clear(); return; }
  const parent = holders.get(mine[1].h), sub = mine[0].h;
  if (!parent) return;
  for (const pid of pids) {
    if (opened.get(pid) === sub) continue;
    const { popups } = windows(pid);
    // Menu cha ở cửa sổ kia chưa kịp mở: lượt sau thử lại.
    if (popups.length < mine.length - 1) continue;
    if (press(popups, parent, true)) opened.set(pid, sub);
  }
}

async function pick(pid, c, item, parents) {
  const from = Date.now();
  let last = null;
  while (Date.now() - from < 1200 && !paused) {
    const { main, popups } = windows(pid);
    if (!main) return;
    // Menu giống hệt: luồng hook bấm theo vị trí.
    if (twin(main, popups, c)) return;
    // Menu con vừa bung còn dịch chỗ: thấy mục đứng yên qua hai lượt mới bấm, không thì trúng mục bên cạnh.
    const seen = popups.map((w) => itemAt(w.h, item)).find(Boolean), at = seen && seen.x + ',' + seen.y;
    if (at && at === last) { press(popups, item); return; }
    last = at;
    if (at) { await sleep(40); continue; }
    // Menu con ở cửa sổ chính mở ra khi trỏ vào mục cha; ở đây phải bấm mục cha.
    if (parents.length && press(popups, parents[0], true)) parents.shift();
    await sleep(40);
  }
  // Không có mục nào tên như vậy: đóng menu, không bấm bừa.
  const { main, popups } = windows(pid);
  if (main && !paused) for (const _ of popups) postKey(main.h, 27, 1);
}

port.on('message', (c) => {
  try {
    if (c.t === 'stop') { end(); subUntil = 0; clearTimeout(subTimer); port.close(); }
    else if (c.t === 'followers') pids = c.pids;
    else if (c.t === 'paused') { paused = c.on; end(); for (const f of state.values()) f.hold = 0; }
    else if (c.t === 'page') { if (c.focused !== pageFocused) { pageFocused = c.focused; rebase(); } }
    else if (c.t === 'omnibox') {
      pageFocused = false; end(); target = '';
      if (!paused) for (const pid of pids) stateOf(pid).hold = Date.now() + 3000;
    }
    else if (c.t === 'opened') { const f = stateOf(c.pid); if (f.hold) f.hold = 1; }
    else if (c.t === 'escape') { const { main } = windows(c.pid); if (main) { postKey(main.h, 27, 1); postKey(main.h, 27, 1); } }
    else if (c.t === 'over') {
      if (paused) return;
      over(c);
      subUntil = Date.now() + 1500;
      if (!subTimer) subTimer = setTimeout(submenus, 60);
    }
    else if (c.t === 'pick') {
      const item = names.get(c.h);
      const parents = [...holders].filter(([h]) => h !== c.h).map(([, n]) => n);
      names.clear(); holders.clear();
      if (item) for (const pid of pids) void pick(pid, c, item, [...parents]).catch(fail);
    }
    else if (c.t === 'edit') {
      if (c.kind === 'text') void watch([4, 12, 25, 50, 90], true);
      else if (c.kind === 'enter') end();
      else if (c.kind === 'tab') rebase();
      else {
        // Esc trả lại địa chỉ cũ: cho cửa sổ kia tự trả lại, không gõ địa chỉ vào.
        for (const pid of pids) if (state.get(pid)?.open) { const { main } = windows(pid); if (main) postKey(main.h, 27, 1); }
        // Con trỏ vẫn ở thanh địa chỉ: lần Esc thứ hai cũng phải được chép.
        gen++; target = null;
        void watch([0, 60], false);
      }
    }
  } catch (e) { fail(e); }
});
parentPort.postMessage({ t: 'ready' });
} catch (e) { fail(e); port.close(); }
`
