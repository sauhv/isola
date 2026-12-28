import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type Db } from '../src/main/db'
import { DEFAULT_KERNEL_ID } from '../src/main/engine/kernels'
import { ExtensionService } from '../src/main/services/extensionService'
import { KernelService } from '../src/main/services/kernelService'
import { LaunchService } from '../src/main/services/launchService'
import { ProfileService } from '../src/main/services/profileService'
import { ProxyService } from '../src/main/services/proxyService'
import { SyncService } from '../src/main/services/syncService'
import { fakeGeo, testSecretBox } from './helpers/fakeNet'

const PAGE = `<!doctype html><meta charset=utf8><title>t</title><body style="margin:0;height:4000px">
<div id=top></div>
<input id=name placeholder=Ten> <textarea id=memo></textarea> <textarea id=chat></textarea>
<div id=rich contenteditable=true style="width:200px;height:30px;border:1px solid"></div>
<select id=sel><option value=a>A<option value=b>B</select>
<label><input type=checkbox id=chk> Dong y</label>
<form id=form onsubmit="event.preventDefault();log.push('submit:'+q.value)"><input id=q name=q></form>
<button onclick="log.push('like')">Thich</button><button onclick="log.push('del')">Xoa</button>
<a href="/two">Trang hai</a> <a href="/three" target=_blank>Tab moi</a>
<div id=box style="height:60px;width:100px;overflow:auto"><div style="height:900px">x</div></div>
<x-card></x-card>
<script>
window.log=[];
chat.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();log.push('sent:'+chat.value);chat.value=''}});
customElements.define('x-card',class extends HTMLElement{connectedCallback(){const r=this.attachShadow({mode:'open'});r.innerHTML='<button>Trong shadow</button>';r.querySelector('button').onclick=()=>log.push('shadow')}});
for (const t of ['click','input','change','keydown']) addEventListener(t,e=>{if(!e.isTrusted&&t!=='change'&&e.target.id!=='sel')log.push('untrusted:'+t)},true);
</script>`

let dataRoot: string, db: Db, launcher: LaunchService, sync: SyncService, server: http.Server, base: string
let L: string, A: string, B: string

const sidOf = (id: string, tab = -1) => [...launcher.pages(id).keys()].at(tab)!
const js = async <T = any>(id: string, expression: string, tab = -1): Promise<T> => {
  const r = await launcher.cdp(id).send('Runtime.evaluate', { expression, returnByValue: true }, sidOf(id, tab))
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const eventually = (fn: () => Promise<void> | void) => vi.waitFor(fn, { timeout: 9_000, interval: 50 })
const logs = (id: string) => js<string[]>(id, 'log')
const goto = async (id: string, path: string) => {
  await launcher.cdp(id).send('Page.navigate', { url: base + path }, sidOf(id))
  await eventually(async () => expect(await js(id, 'location.pathname + document.readyState')).toBe(path + 'complete'))
}
/** Bấm thật (qua Input) vào phần tử ở cửa sổ chính. */
const click = async (expr: string) => {
  const p = await js<{ x: number; y: number }>(L, `(()=>{const r=(${expr}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
  for (const type of ['mousePressed', 'mouseReleased'])
    await launcher.cdp(L).send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 }, sidOf(L))
}
const type = (text: string) => launcher.cdp(L).send('Input.insertText', { text }, sidOf(L))
const enter = () =>
  launcher.cdp(L).send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, sidOf(L))
const button = (text: string) => `[...document.querySelectorAll('button,a')].find(b=>b.textContent==='${text}')`
const follower = (id: string) => sync.state()!.followers.find((f) => f.id === id)!

beforeAll(async () => {
  server = http.createServer((_q, res) => res.setHeader('content-type', 'text/html').end(PAGE))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  dataRoot = mkdtempSync(join(tmpdir(), 'isola-sync-'))
  db = openDatabase(join(dataRoot, 'isola.db'))
  const kernels = new KernelService(KERNEL())
  await kernels.install(DEFAULT_KERNEL_ID)
  const profiles = new ProfileService(db, dataRoot)
  const proxies = new ProxyService(db, testSecretBox(), fakeGeo)
  const extensions = new ExtensionService(db, join(dataRoot, 'extensions'), { prodVersion: '155.0.8059.39' })
  launcher = new LaunchService({ db, dataRoot, profiles, kernels, proxies, extensions }, { extraArgs: ['--headless=new'] })
  sync = new SyncService(db, launcher)
  ;[L, A, B] = ['L', 'A', 'B'].map((name) => profiles.create({ name, lab: true }).id)
  for (const id of [L, A, B]) await launcher.start(id)
}, 600_000)
const KERNEL = () => join(__dirname, '.cache', 'kernels')

beforeEach(async () => {
  await Promise.all([L, A, B].map((id) => goto(id, '/one')))
  await sync.start(L, [A, B])
})
afterEach(() => sync.stop())
afterAll(async () => {
  await launcher?.stopAll()
  server?.close()
  db?.close()
  rmSync(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('synchronizer', () => {
  it('bấm nút, checkbox, nút trong shadow DOM; sự kiện ở cửa sổ kia là sự kiện thật', async () => {
    await click(button('Thich'))
    await click('chk')
    await click(`document.querySelector('x-card').shadowRoot.querySelector('button')`)
    for (const id of [A, B])
      await eventually(async () => {
        expect(await logs(id)).toEqual(['like', 'shadow'])
        expect(await js(id, 'chk.checked')).toBe(true)
      })
    expect(follower(A).missed).toBe(0)
  }, 30_000)

  it('gõ tiếng Việt, xóa ô, textarea, contenteditable, select', async () => {
    await click('document.getElementById("name")')
    await type('Nguyễn Văn Ả')
    await click('memo')
    await type('dòng 1\ndòng 2')
    await click('rich')
    await type('xin chào')
    await js(L, 'sel.focus()')
    for (const t of ['keyDown', 'keyUp'])
      await launcher.cdp(L).send('Input.dispatchKeyEvent', { type: t, key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, text: 'b' }, sidOf(L))
    const want = ['Nguyễn Văn Ả', 'dòng 1\ndòng 2', 'xin chào', 'b']
    expect(await js(L, '[document.getElementById("name").value, memo.value, rich.innerText, sel.value]')).toEqual(want)
    for (const id of [A, B])
      await eventually(async () => expect(await js(id, '[document.getElementById("name").value, memo.value, rich.innerText, sel.value]')).toEqual(want))
    // Sửa lại nội dung thì thay cả ô, không nối thêm.
    await click('document.getElementById("name")')
    await js(L, 'document.getElementById("name").select()')
    await type('mới')
    await eventually(async () => expect(await js(A, 'document.getElementById("name").value')).toBe('mới'))
  }, 30_000)

  it('Enter gửi form và gửi chat đúng một lần, sau khi nội dung đã gõ xong', async () => {
    await click('q')
    await type('giày')
    await enter()
    await click('chat')
    await type('hi')
    await enter()
    for (const id of [A, B]) await eventually(async () => expect(await logs(id)).toEqual(['submit:giày', 'sent:hi']))
    await new Promise((r) => setTimeout(r, 500))
    expect(await logs(A)).toEqual(['submit:giày', 'sent:hi'])
  }, 30_000)

  it('cuộn trang và cuộn khung con', async () => {
    const wheel = (x: number, y: number, deltaY: number) =>
      launcher.cdp(L).send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY }, sidOf(L))
    const b = await js(L, '(()=>{const r=box.getBoundingClientRect();return{x:r.x+5,y:r.y+5}})()')
    await wheel(b.x, b.y, 200)
    await eventually(async () => expect(await js(A, 'box.scrollTop')).toBe(200))
    await wheel(600, 400, 700)
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'scrollY')).toBe(700))
  }, 30_000)

  it('bố cục lệch vẫn bấm đúng nút; nút bị che hoặc không có thì báo lệch, không bấm bừa', async () => {
    // A: có banner đẩy trang xuống và thêm một nút lạ đứng trước → vị trí và thứ tự đều lệch.
    await js(A, `document.getElementById('top').innerHTML='<div style="height:900px">banner</div>';${button('Thich')}.insertAdjacentHTML('beforebegin','<button onclick="log.push(1)">La</button>')`)
    // B: popup che kín trang.
    await js(B, `document.body.insertAdjacentHTML('beforeend','<div id=pop style="position:fixed;inset:0;background:red" onclick="log.push(\\'popup\\')"></div>')`)
    await click(button('Thich'))
    await eventually(async () => expect(await logs(A)).toEqual(['like']))
    await eventually(() => expect(follower(B)).toMatchObject({ missed: 1, lastError: { reason: 'covered', target: 'Thich' } }))
    // B hết popup nhưng mất nút "Thich": nút "Xoa" giờ nằm đúng vị trí cũ, tuyệt đối không được bấm.
    await js(B, `pop.remove();${button('Thich')}.remove()`)
    await click(button('Thich'))
    await eventually(() => expect(follower(B)).toMatchObject({ missed: 2, lastError: { reason: 'missing' } }))
    expect(await logs(B)).toEqual([])
  }, 30_000)

  it('link, tab mới, đóng tab và gõ địa chỉ mới', async () => {
    await click(button('Trang hai'))
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'location.pathname')).toBe('/two'))
    await eventually(async () => expect(await js(L, 'location.pathname+document.readyState')).toBe('/twocomplete'))
    // Trang mới vẫn được ghi thao tác, và mở tab mới chỉ mở một tab.
    const before = launcher.pages(A).size
    await click(button('Tab moi'))
    for (const id of [L, A, B])
      await eventually(() => expect(launcher.pages(id).size, `${id === L ? 'cửa sổ chính' : 'làm theo'} ${JSON.stringify(sync.state())}`).toBe(before + 1))
    for (const id of [L, A, B]) await eventually(async () => expect(await js(id, 'location.pathname+document.readyState')).toBe('/threecomplete'))
    await click(button('Thich'))
    for (const id of [A, B]) await eventually(async () => expect(await logs(id)).toEqual(['like']))
    // Sau 3 giây không bấm gì, đổi địa chỉ là do người dùng gõ trên thanh địa chỉ.
    await new Promise((r) => setTimeout(r, 3_100))
    await launcher.cdp(L).send('Page.navigate', { url: base + '/four' }, sidOf(L))
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'location.pathname')).toBe('/four'))
    await launcher.cdp(L).send('Target.closeTarget', { targetId: [...launcher.pages(L).values()].at(-1)! })
    for (const id of [A, B]) await eventually(() => expect(launcher.pages(id).size).toBe(before))
  }, 60_000)

  it('tạm dừng, tiếp tục, dừng hẳn; trang web không thấy dấu vết của Isola', async () => {
    const globals = await js<string[]>(L, `Object.getOwnPropertyNames(window).filter(k=>/^_*isola/i.test(k))`)
    expect(globals).toEqual([])
    sync.setPaused(true)
    await click(button('Thich'))
    await new Promise((r) => setTimeout(r, 500))
    expect(await logs(A)).toEqual([])
    sync.setPaused(false)
    await click(button('Xoa'))
    await eventually(async () => expect(await logs(A)).toEqual(['del']))
    await sync.stop()
    await click(button('Thich'))
    await new Promise((r) => setTimeout(r, 500))
    expect(await logs(A)).toEqual(['del'])
    expect(sync.state()).toBeNull()
  }, 30_000)

  it('profile làm theo đóng thì bỏ khỏi phiên; cửa sổ chính đóng thì kết thúc, không đóng theo', async () => {
    await launcher.stop(B)
    expect(sync.state()!.followers.map((f) => f.id)).toEqual([A])
    await launcher.stop(L)
    expect(sync.state()).toBeNull()
    expect(launcher.isRunning(A)).toBe(true)
    await expect(sync.start(L, [A])).rejects.toMatchObject({ code: 'NOT_RUNNING' })
    await launcher.start(L)
    await launcher.start(B)
  }, 60_000)
})
