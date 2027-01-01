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

  it('lăn chuột trên iframe vẫn cuộn theo; khung tự cuộn thì không gửi', async () => {
    for (const id of [L, A, B])
      await js(id, `document.body.insertAdjacentHTML('beforeend','<iframe id=ad srcdoc="ad" style="position:fixed;left:300px;top:200px;width:300px;height:250px"></iframe>');0`)
    await js(L, 'box.scrollTop = 300; 0')
    await launcher.cdp(L).send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 300, deltaX: 0, deltaY: 500 }, sidOf(L))
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'scrollY')).toBe(500))
    expect(await js(A, 'box.scrollTop')).toBe(0)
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

  it('link cùng đích nhưng khác chữ, link khung 0x0, và bấm vào chỗ trống', async () => {
    // Chữ và mã theo dõi khác nhau theo profile, lại có hai link cùng đích (ảnh + tiêu đề) như YouTube.
    for (const [id, title] of [[L, 'Ten mot'], [A, 'Ten hai'], [B, 'Ten ba']])
      await js(id, `(()=>{const d=document.createElement('div');d.innerHTML=(${JSON.stringify(id)}===${JSON.stringify(A)}?'<a href="/khac">Chen them</a> ':'')+'<a href="/watch?v=1&pp=${title.length}x${id}">anh</a> <a id=t href="/watch?v=1&pp=${id}">${title}</a> <a id=z style="display:contents" href="/goi"><b>Bai ${title}</b></a>';document.querySelector('#top').append(d);d.addEventListener('click',e=>{e.preventDefault();log.push(e.target.closest('a').pathname+':'+e.target.closest('a').innerText)})})()`)
    await click(`document.querySelector('#t')`)
    await click(`document.querySelector('#z b')`)
    for (const [id, title] of [[A, 'Ten hai'], [B, 'Ten ba']])
      await eventually(async () => expect(await logs(id)).toEqual(['/watch:' + title, '/goi:Bai ' + title]))

    // Bấm vào chữ thường mà cửa sổ kia không có: bấm đúng vị trí, trừ khi ở đó là một nút.
    const spot = (id: string, html: string) =>
      js(id, `(()=>{const d=document.createElement('div');d.style='position:fixed;left:300px;top:300px;width:80px;height:40px';d.innerHTML='${html}';document.body.append(d);d.addEventListener('mousedown',()=>log.push('spot'))})()`)
    await spot(L, '<i id=spot style="display:block;width:80px;height:40px">chu</i>')
    await spot(A, 'trong')
    await spot(B, '<button style="width:80px;height:40px">Nguy hiem</button>')
    await click(`document.querySelector('#spot')`)
    await eventually(async () => expect((await logs(A)).at(-1)).toBe('spot'))
    await eventually(() => expect(follower(B)).toMatchObject({ missed: 1, lastError: { reason: 'missing' } }))
    expect((await logs(B)).at(-1)).not.toBe('spot')
  }, 30_000)

  it('cùng một ô nhập nhưng khác thẻ (Chrome khác phiên bản) vẫn gõ đúng ô, không nhầm sang ô mật khẩu', async () => {
    const page = (html: string) => `document.body.innerHTML=${JSON.stringify(html)}`
    await js(L, page('<textarea id=o></textarea><div><textarea></textarea></div>'))
    await js(A, page('<input id=o><p><input type=text></p>'))
    await js(B, page('<input id=o type=password><input id=k>'))
    await click(`document.querySelector('#o')`)
    await type('chào')
    await eventually(async () => expect(await js(A, `document.querySelector('#o').value`)).toBe('chào'))
    await eventually(() => expect(follower(B)).toMatchObject({ lastError: { reason: 'missing' } }))
    expect(await js(B, `[...document.querySelectorAll('input')].map(e=>e.value).join()`)).toBe(',')
    // Ô không có tên gì, nhưng là ô duy nhất ở mỗi bên.
    await js(L, page('<div><textarea></textarea></div>'))
    await js(A, page('<p><input type=text></p>'))
    await click(`document.querySelector('textarea')`)
    await type('mot')
    await eventually(async () => expect(await js(A, `document.querySelector('input').value`)).toBe('mot'))
  }, 40_000)

  it('kiểm tra phiên bản và số tab; mở tab thiếu, chỉ đóng tab thừa khi được chọn', async () => {
    await sync.stop()
    const open = (id: string, path: string) => launcher.cdp(id).send('Target.createTarget', { url: base + path })
    const paths = async (id: string) =>
      Promise.all([...launcher.pages(id).keys()].slice(1).map((_k, i) => js<string>(id, 'location.pathname', i + 1)))
    await open(L, '/hai')
    await open(L, '/ba')
    for (const p of ['/x1', '/x2', '/x3']) await open(B, p)
    await eventually(async () => expect((await sync.check([L, A, B])).map((c) => c.tabs)).toEqual([3, 1, 4]))
    const [l, a] = await sync.check([L, A])
    expect(l.chrome).toMatch(/^\d{3}$/)
    expect([a.chrome, a.language]).toEqual([l.chrome, l.language])

    await sync.start(L, [A, B], { openTabs: true })
    await eventually(async () => expect(await paths(A)).toEqual(['/hai', '/ba']))
    expect(launcher.pages(B).size).toBe(4)
    await sync.stop()
    await sync.start(L, [A, B], { closeTabs: true })
    expect(await paths(B)).toEqual(['/x1', '/x2'])
    // Tab vừa mở được ghép đúng cặp.
    await click(button('Thich'))
    await eventually(async () => expect(await logs(A)).toEqual(['like']))

    // Trả mỗi cửa sổ về một tab cho các test sau.
    await sync.stop()
    for (const id of [L, A, B]) {
      const [first, ...rest] = [...launcher.pages(id).values()]
      for (const targetId of rest) await launcher.cdp(id).send('Target.closeTarget', { targetId })
      await eventually(async () => expect(launcher.pages(id).size).toBe(1))
      await launcher.cdp(id).send('Target.activateTarget', { targetId: first })
    }
  }, 40_000)

  it('đưa các cửa sổ về cùng cỡ với cửa sổ chính, giữ nguyên chỗ', async () => {
    const win = async (id: string) =>
      launcher.cdp(id).send<{ windowId: number; bounds: Record<string, number> }>('Browser.getWindowForTarget', { targetId: [...launcher.pages(id).values()][0] })
    const before = await win(A)
    const set = async (id: string, bounds: object) => launcher.cdp(id).send('Browser.setWindowBounds', { windowId: (await win(id)).windowId, bounds })
    await set(A, { left: 40, top: 30, width: 700, height: 500 })
    await launcher.matchWindowSize([L, A, B])
    const main = (await win(L)).bounds
    for (const id of [A, B]) expect((await win(id)).bounds).toMatchObject({ width: main.width, height: main.height })
    expect((await win(A)).bounds).toMatchObject({ left: 40, top: 30 })
    await set(A, { left: before.bounds.left, top: before.bounds.top })
  })

  it('bấm Back về trang còn trong bộ nhớ: không hỏi dồn dập, vẫn đồng bộ', async () => {
    await js(L, 'window.kept = 1')
    await click(button('Trang hai'))
    await eventually(async () => expect(await js(L, 'location.pathname')).toBe('/two'))
    await eventually(async () => expect(await js(A, 'location.pathname')).toBe('/two'))
    await new Promise((r) => setTimeout(r, 500))
    const cdp = launcher.cdp(L)
    const sid = [...launcher.pages(L).keys()][0]
    const { entries, currentIndex } = await cdp.send('Page.getNavigationHistory', {}, sid)
    await cdp.send('Page.navigateToHistoryEntry', { entryId: entries[currentIndex - 1].id }, sid)
    await eventually(async () => expect(await js(L, 'window.kept')).toBe(1))
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'location.pathname')).toBe('/one'))

    const send = vi.spyOn(cdp, 'send')
    await new Promise((r) => setTimeout(r, 1_000))
    expect(send.mock.calls.length).toBeLessThan(60)
    send.mockRestore()
    await click(button('Thich'))
    for (const id of [A, B]) await eventually(async () => expect((await logs(id)).at(-1)).toBe('like'))
  }, 30_000)

  it('trang chuyển đi quá nhanh làm mất cú bấm link: các cửa sổ kia vẫn tới đúng trang', async () => {
    const service = sync as any
    const onAction = service.onAction.bind(sync)
    const lost = vi.spyOn(service, 'onAction').mockImplementation((...a: any[]) => {
      if (a[3].a.t !== 'click') onAction(...a)
    })
    await click(button('Trang hai'))
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'location.pathname')).toBe('/two'))
    lost.mockRestore()
    expect(sync.state()!.followers.map((f) => f.missed)).toEqual([0, 0])
  })

  it('link chỉ có ở cửa sổ chính: cửa sổ kia tự mở trang đó, gõ tiếp vẫn khớp', async () => {
    const add = (html: string) => js(L, `document.querySelector('#top').insertAdjacentHTML('beforeend', ${JSON.stringify(html)})`)
    await add('<a id=own href="/rieng?id=5&fbclid=cua-L">Rieng</a>')
    await click(`document.querySelector('#own')`)
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'location.pathname + location.search')).toBe('/rieng?id=5'))
    await eventually(async () => expect(await js(L, 'location.pathname + document.readyState')).toBe('/riengcomplete'))
    await click(`document.querySelector('#name')`)
    await type('xin')
    for (const id of [A, B]) await eventually(async () => expect(await js(id, `document.querySelector('#name').value`)).toBe('xin'))
    for (const id of [A, B]) expect(follower(id)).toMatchObject({ missed: 0, lastError: null })

    // Trang một-khung (pushState) và link mở tab mới.
    await add('<button id=spa onclick="history.pushState(0,0,\'/spa\')">Chi L</button>')
    await click(`document.querySelector('#spa')`)
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'location.pathname')).toBe('/spa'))
    await add('<a id=tab href="/tab-rieng" target=_blank>Tab rieng</a>')
    await click(`document.querySelector('#tab')`)
    for (const id of [A, B]) await eventually(async () => expect([launcher.pages(id).size, await js(id, 'location.pathname')]).toEqual([2, '/tab-rieng']))
  }, 40_000)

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
    // Gõ địa chỉ ngay sau cú bấm: vẫn phải đi theo.
    await launcher.cdp(L).send('Page.navigate', { url: base + '/four' }, sidOf(L))
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'location.pathname')).toBe('/four'))
    await launcher.cdp(L).send('Target.closeTarget', { targetId: [...launcher.pages(L).values()].at(-1)! })
    for (const id of [A, B]) await eventually(() => expect(launcher.pages(id).size).toBe(before))
  }, 60_000)

  it('tab trống, chuyển tab, Ctrl+bấm, Back/Forward và tải lại đi theo ngay', async () => {
    const cdp = launcher.cdp(L)
    const at = (id: string) => js(id, 'location.pathname')
    const all = (fn: (id: string) => Promise<void> | void) => Promise.all([A, B].map((id) => eventually(() => fn(id))))
    const before = launcher.pages(A).size
    const firstTab = [...launcher.pages(L).values()].at(-1)!

    await cdp.send('Target.createTarget', { url: 'chrome://newtab/' })
    await all((id) => expect(launcher.pages(id).size).toBe(before + 1))
    await all(async (id) => expect(await js(id, 'location.protocol')).toBe('chrome:'))
    await cdp.send('Page.navigate', { url: base + '/typed' }, sidOf(L))
    await all(async (id) => expect(await at(id)).toBe('/typed'))
    expect(launcher.pages(A).size).toBe(before + 1)

    // Theo dõi lệnh đưa tab lên trước ở cửa sổ làm theo.
    const fronted: string[] = []
    const send = launcher.cdp(A).send
    const spy = vi.spyOn(launcher.cdp(A), 'send').mockImplementation(function (this: any, ...a: any[]) {
      if (a[0] === 'Page.bringToFront') fronted.push(launcher.pages(A).get(a[2])!)
      return (send as any).apply(launcher.cdp(A), a)
    } as any)
    await cdp.send('Target.activateTarget', { targetId: firstTab })
    await eventually(() => expect(fronted.at(-1)).toBe([...launcher.pages(A).values()][before - 1]))
    spy.mockRestore()
    await cdp.send('Target.closeTarget', { targetId: [...launcher.pages(L).values()].at(-1)! })
    await all((id) => expect(launcher.pages(id).size).toBe(before))

    await click(button('Trang hai'))
    await all(async (id) => expect(await at(id)).toBe('/two'))
    await eventually(async () => expect(await js(L, 'location.pathname+document.readyState')).toBe('/twocomplete'))
    const go = async (delta: number) => {
      const h = await cdp.send('Page.getNavigationHistory', {}, sidOf(L))
      await cdp.send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex + delta].id }, sidOf(L))
    }
    const lengths = await Promise.all([A, B].map((id) => js(id, 'history.length')))
    await go(-1)
    await all(async (id) => expect(await at(id)).toBe('/one'))
    await go(1)
    await all(async (id) => expect(await at(id)).toBe('/two'))
    expect(await Promise.all([A, B].map((id) => js(id, 'history.length')))).toEqual(lengths)
    for (const id of [A, B]) await js(id, 'window.old = 1')
    await cdp.send('Page.reload', {}, sidOf(L))
    await all(async (id) => expect(await js(id, 'typeof old + document.readyState')).toBe('undefinedcomplete'))
    await eventually(async () => expect(await js(L, 'document.readyState')).toBe('complete'))

    // Ctrl+bấm mở tab nền, đúng một tab ở mỗi cửa sổ, trang hiện tại đứng yên.
    const p = await js(L, `(()=>{const r=${button('Trang hai')}.getBoundingClientRect();return{x:r.x+5,y:r.y+5}})()`)
    for (const type of ['mousePressed', 'mouseReleased'])
      await cdp.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1, modifiers: 2 }, sidOf(L))
    await all((id) => expect(launcher.pages(id).size).toBe(before + 1))
    await new Promise((r) => setTimeout(r, 500))
    for (const id of [L, A, B]) expect(launcher.pages(id).size).toBe(before + 1)
    await cdp.send('Target.closeTarget', { targetId: [...launcher.pages(L).values()].at(-1)! })
    await all((id) => expect(launcher.pages(id).size).toBe(before))
    expect(sync.state()!.followers.map((f) => f.missed)).toEqual([0, 0])
  }, 60_000)

  it('gõ hiện theo từng phím mà không xóa trắng ô; rê chuột mở menu', async () => {
    for (const id of [A, B])
      await js(id, `window.seen=[]; chat.addEventListener('input',()=>seen.push(chat.value)); ${button('Thich')}.addEventListener('mouseenter',()=>log.push('hover'))`)
    await click('chat')
    for (const [i, c] of [...'xin chào'].entries()) {
      await type(c)
      await eventually(async () => expect(await js(A, 'chat.value')).toBe('xin chào'.slice(0, i + 1)))
    }
    expect(await js(A, 'seen')).toEqual([...'xin chào'].map((_, i) => 'xin chào'.slice(0, i + 1)))
    // Sửa giữa chừng: phần không đổi giữ nguyên.
    await js(L, 'chat.setSelectionRange(0, 3)')
    await type('😀')
    for (const id of [A, B]) await eventually(async () => expect(await js(id, 'chat.value')).toBe('😀 chào'))
    // Gõ dồn dập thì cửa sổ kia bỏ bước giữa nhưng nội dung cuối phải đúng.
    await click('rich')
    for (const c of 'mot hai ba bon') await type(c)
    for (const id of [A, B]) await eventually(async () => expect((await js(id, 'rich.innerText')).replace(/\u00a0/g, ' ')).toBe('mot hai ba bon'))
    const p = await js(L, `(()=>{const r=${button('Thich')}.getBoundingClientRect();return{x:r.x+5,y:r.y+5}})()`)
    await launcher.cdp(L).send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p }, sidOf(L))
    for (const id of [A, B]) await eventually(async () => expect(await logs(id)).toEqual(['hover']))
  }, 30_000)

  it('di chuột liên tục và kéo đi theo', async () => {
    for (const id of [L, A, B])
      await js(id, `document.body.insertAdjacentHTML('beforeend','<div id=pad style="position:fixed;left:300px;top:200px;width:300px;height:100px"></div>');
        window.pts=[];for(const t of ['mousedown','mousemove','mouseup'])pad.addEventListener(t,e=>pts.push([t.slice(5),e.clientX,e.clientY,e.buttons]));0`)
    const m = (type: string, x: number, y: number, buttons = 0) =>
      launcher.cdp(L).send('Input.dispatchMouseEvent', { type, x, y, buttons, button: buttons || type === 'mouseReleased' ? 'left' : 'none', clickCount: 1 }, sidOf(L))
    await m('mouseMoved', 320, 220)
    await m('mouseMoved', 350, 230)
    for (const id of [A, B]) await eventually(async () => expect((await js(id, 'pts')).some((p: any) => p[1] === 350 && p[2] === 230)).toBe(true))
    await m('mousePressed', 350, 230, 1)
    for (let x = 360; x <= 450; x += 10) await m('mouseMoved', x, 240, 1)
    await m('mouseReleased', 450, 240)
    for (const id of [A, B])
      await eventually(async () => {
        const pts = await js<any[]>(id, 'pts')
        expect(pts.filter((p) => p[0] === 'down')).toEqual([['down', 350, 230, 1]])
        expect(pts.filter((p) => p[0] === 'up')).toEqual([['up', 450, 240, 0]])
        expect(pts.some((p) => p[0] === 'move' && p[1] === 450 && p[3] === 1)).toBe(true)
      })
    expect(follower(A).missed).toBe(0)
  }, 30_000)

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
