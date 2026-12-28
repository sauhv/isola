import { EventEmitter } from 'node:events'
import type { ProfileStatusEvent, SyncErrorReason, SyncState } from '../../shared/types'
import type { Db } from '../db'
import type { CdpPipe } from '../engine/cdpPipe'
import {
  buildApplyExpression,
  buildCaptureScript,
  HEARTBEAT_MS,
  pollCapture,
  STOP_CAPTURE,
  SYNC_WORLD,
  type LocateResult,
  type SyncAction,
  type SyncBatch,
  type SyncEvent
} from '../engine/syncScript'
import { IsolaError } from '../errors'
import { audit } from './audit'
import type { LaunchService } from './launchService'

/** Chờ phần tử xuất hiện ở cửa sổ làm theo (trang tải chậm hơn cửa sổ chính). */
const LOCATE_MS = 5_000
/** Vừa lệch xong thì chờ ngắn hơn, để cửa sổ đó không tụt lại ngày càng xa. */
const LOCATE_AFTER_FAIL_MS = 1_500
/** Trang mới mở trong khoảng này sau cú bấm/Enter là do cú bấm đó, các cửa sổ khác tự đi theo. */
const DERIVED_NAV_MS = 3_000
const TAB_CLOSE_DELAY_MS = 1_500
const CMD_TIMEOUT_MS = 5_000
const STOP_TIMEOUT_MS = 1_000

const KEYS: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9 },
  Escape: { code: 'Escape', vk: 27 },
  ' ': { code: 'Space', vk: 32, text: ' ' },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  Backspace: { code: 'Backspace', vk: 8 }
}

type Job = { tab: string; action: SyncAction | { t: 'close' } }

class SyncMiss extends Error {
  constructor(readonly reason: SyncErrorReason) {
    super(reason)
  }
}

interface Follower {
  id: string
  cdp: CdpPipe
  queue: Job[]
  working: boolean
  /** Tab cửa sổ chính → tab tương ứng (targetId). */
  pairs: Map<string, string>
  /** Tab có sẵn mà cửa sổ chính không có: không bao giờ đụng tới. */
  ignored: Set<string>
  focused: Set<string>
  done: number
  missed: number
  lastError: SyncState['followers'][number]['lastError']
}

interface Session {
  leaderId: string
  cdp: CdpPipe
  /** sessionId → targetId và script đã gắn. */
  tabs: Map<string, { target: string; script: string | null }>
  followers: Map<string, Follower>
  paused: boolean
  /** Tăng khi tạm dừng: việc đang chờ của lượt cũ tự bỏ. */
  gen: number
  lastActionAt: number
  onEvent: (method: string, params: any) => void
}

/**
 * Lặp lại thao tác ở một profile đang chạy (cửa sổ chính) sang các profile khác.
 * Mỗi cửa sổ làm theo có hàng việc riêng, nên một cửa sổ chậm không kéo chậm cửa sổ khác.
 * Không ghi nội dung gõ vào log hay trạng thái. Events: 'state' (SyncState | null).
 */
export class SyncService extends EventEmitter {
  private session: Session | null = null
  private emitTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly db: Db,
    private readonly launcher: LaunchService
  ) {
    super()
    launcher.on('status', (e: ProfileStatusEvent) => {
      if (e.status !== 'idle' || !this.session) return
      if (e.id === this.session.leaderId) void this.stop()
      else if (this.session.followers.delete(e.id)) {
        if (this.session.followers.size === 0) void this.stop()
        else this.changed()
      }
    })
  }

  state(): SyncState | null {
    const s = this.session
    if (!s) return null
    return {
      leaderId: s.leaderId,
      paused: s.paused,
      followers: [...s.followers.values()].map(({ id, done, missed, lastError }) => ({ id, done, missed, lastError }))
    }
  }

  async start(leaderId: string, followerIds: string[]): Promise<SyncState> {
    const ids = [...new Set(followerIds)].filter((id) => id !== leaderId)
    if (ids.length === 0) throw new IsolaError('INVALID_INPUT', 'Cần ít nhất 2 profile')
    for (const id of [leaderId, ...ids]) if (!this.launcher.isRunning(id)) throw new IsolaError('NOT_RUNNING')
    await this.stop()

    const cdp = this.launcher.cdp(leaderId)
    const leaderTabs = [...this.launcher.pages(leaderId).values()]
    const s: Session = {
      leaderId,
      cdp,
      tabs: new Map(),
      followers: new Map(),
      paused: false,
      gen: 0,
      lastActionAt: 0,
      onEvent: (method, params) => this.onLeaderEvent(s, method, params)
    }
    for (const id of ids) {
      const tabs = [...this.launcher.pages(id).values()]
      s.followers.set(id, {
        id,
        cdp: this.launcher.cdp(id),
        queue: [],
        working: false,
        pairs: new Map(leaderTabs.slice(0, tabs.length).map((t, i) => [t, tabs[i]])),
        ignored: new Set(tabs.slice(leaderTabs.length)),
        focused: new Set(),
        done: 0,
        missed: 0,
        lastError: null
      })
    }
    this.session = s
    cdp.on('event', s.onEvent)
    await Promise.all([...this.launcher.pages(leaderId)].map(([sid, target]) => this.install(s, sid, target, true)))
    audit(this.db, 'sync_start', leaderId, { followers: ids.length })
    this.changed()
    return this.state()!
  }

  setPaused(paused: boolean): void {
    const s = this.session
    if (!s || s.paused === paused) return
    s.paused = paused
    s.gen++
    for (const f of s.followers.values()) f.queue = []
    this.changed()
  }

  async stop(): Promise<void> {
    const s = this.session
    if (!s) return
    this.session = null
    s.gen++
    s.cdp.off('event', s.onEvent)
    this.changed()
    const quiet = (cdp: CdpPipe, method: string, params: object, sid: string) =>
      cdp.send(method, params, sid, STOP_TIMEOUT_MS).catch(() => undefined)
    await Promise.all([
      ...[...s.tabs].map(async ([sid, tab]) => {
        if (tab.script) await quiet(s.cdp, 'Page.removeScriptToEvaluateOnNewDocument', { identifier: tab.script }, sid)
        await this.evaluate(s.cdp, sid, tab.target, STOP_CAPTURE, STOP_TIMEOUT_MS).catch(() => undefined)
      }),
      ...[...s.followers.values()].flatMap((f) =>
        [...f.focused].map((sid) => quiet(f.cdp, 'Emulation.setFocusEmulationEnabled', { enabled: false }, sid))
      )
    ])
  }

  /** Gắn script ghi thao tác vào một tab của cửa sổ chính. */
  private async install(s: Session, sid: string, target: string, existing: boolean): Promise<void> {
    const tab: { target: string; script: string | null } = { target, script: null }
    s.tabs.set(sid, tab)
    try {
      // Tab mới đang dừng chờ: lệnh này phải tới trước khi trang được chạy.
      const script = await s.cdp.send<{ identifier: string }>(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: buildCaptureScript(false), worldName: SYNC_WORLD, runImmediately: !existing },
        sid
      )
      tab.script = script.identifier
      if (existing) await this.evaluate(s.cdp, sid, target, buildCaptureScript(true))
    } catch {
      // tab đã đóng, hoặc là trang nội bộ của Chrome không cho gắn script
    }
    void this.listen(s, sid, target)
  }

  /** Lấy thao tác từ một tab cho tới khi tab đóng hoặc phiên dừng. */
  private async listen(s: Session, sid: string, target: string): Promise<void> {
    let doc = ''
    let last = 0
    while (this.session === s && s.tabs.has(sid) && !s.cdp.isClosed) {
      try {
        // Trang chuyển đi thì lượt chờ bị hủy hoặc hết hạn; thao tác ở trang mới vẫn nằm trong bộ đệm.
        const batch = await this.evaluate<SyncBatch | null>(s.cdp, sid, target, pollCapture(doc, last), HEARTBEAT_MS * 2)
        if (batch) {
          if (batch.doc !== doc) [doc, last] = [batch.doc, 0]
          for (const e of batch.events) {
            last = e.n
            this.onAction(s, target, e)
          }
        }
        // Hỏi tới trước khi script kịp chạy ở trang mới: gắn luôn, vẫn báo là vừa chuyển trang.
        else await this.evaluate(s.cdp, sid, target, buildCaptureScript(false))
      } catch {
        await new Promise((r) => setTimeout(r, 50))
      }
    }
  }

  private onAction(s: Session, tab: string, { at, a: action }: SyncEvent): void {
    if (this.session !== s) return
    if (action.t === 'nav') {
      if (action.kind !== 'back_forward' && at - s.lastActionAt < DERIVED_NAV_MS) return
    } else if (action.t === 'click' || (action.t === 'key' && action.key === 'Enter')) s.lastActionAt = at
    this.broadcast(s, { tab, action })
  }

  private onLeaderEvent(s: Session, method: string, params: any): void {
    if (this.session !== s) return
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'page') {
      void this.install(s, params.sessionId, params.targetInfo.targetId, false)
    } else if (method === 'Target.detachedFromTarget') {
      const tab = s.tabs.get(params.sessionId)
      if (!tab) return
      s.tabs.delete(params.sessionId)
      // Đóng cả cửa sổ chính cũng làm từng tab biến mất: chờ chút, còn tab khác mới là đóng một tab.
      setTimeout(() => {
        if (this.session === s && s.tabs.size > 0) this.broadcast(s, { tab: tab.target, action: { t: 'close' } })
      }, TAB_CLOSE_DELAY_MS)
    }
  }

  private broadcast(s: Session, job: Job): void {
    if (s.paused) return
    for (const f of s.followers.values()) {
      const last = f.queue.at(-1)
      // Cuộn liên tục: chỉ vị trí cuối có ý nghĩa.
      if (job.action.t === 'scroll' && last?.action.t === 'scroll' && last.tab === job.tab) f.queue.pop()
      f.queue.push(job)
      void this.work(s, f)
    }
  }

  private async work(s: Session, f: Follower): Promise<void> {
    if (f.working) return
    f.working = true
    let failing = false
    while (f.queue.length > 0 && this.session === s && s.followers.has(f.id)) {
      const job = f.queue.shift()!
      const gen = s.gen
      try {
        await this.apply(s, f, job, failing ? LOCATE_AFTER_FAIL_MS : LOCATE_MS)
        failing = false
        f.done++
      } catch (err) {
        // Bị tạm dừng giữa chừng, hoặc chỉ là cuộn/đóng tab: không tính là lệch.
        if (s.gen !== gen || job.action.t === 'scroll' || job.action.t === 'close') continue
        failing = true
        f.missed++
        const el = 'el' in job.action ? job.action.el : null
        f.lastError = {
          reason: err instanceof SyncMiss ? err.reason : 'failed',
          target: el ? el.text || el.tag : ''
        }
      }
      this.changed()
    }
    f.working = false
  }

  private async apply(s: Session, f: Follower, { tab, action }: Job, waitMs: number): Promise<void> {
    if (action.t === 'close') {
      const target = f.pairs.get(tab)
      f.pairs.delete(tab)
      if (target && this.launcher.pages(f.id).size > 1) await f.cdp.send('Target.closeTarget', { targetId: target })
      return
    }
    const gen = s.gen
    const target = await this.resolveTab(s, f, tab, action.t === 'nav' ? 0 : 3_000)
    if (!target) {
      if (action.t !== 'nav') throw new SyncMiss('tab')
      const created = await f.cdp.send<{ targetId: string }>('Target.createTarget', { url: action.url })
      f.pairs.set(tab, created.targetId)
      return
    }
    const sid = this.sessionOf(f, target)!
    const send = <T>(method: string, params: object) => f.cdp.send<T>(method, params, sid, CMD_TIMEOUT_MS)

    if (action.t === 'nav') {
      const here = await this.evaluate<string>(f.cdp, sid, target, 'location.href').catch(() => '')
      if (here !== action.url) await send('Page.navigate', { url: action.url })
      else if (action.kind === 'reload') await send('Page.reload', {})
      return
    }

    // Trang phải tự coi mình đang được focus dù cửa sổ Windows đang focus là cửa sổ chính.
    if (!f.focused.has(sid)) {
      f.focused.add(sid)
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined)
    }

    const expression = buildApplyExpression(action)
    const deadline = Date.now() + (action.t === 'scroll' ? 0 : waitMs)
    let found: LocateResult | null
    for (;;) {
      // Lỗi ở đây thường do trang đang chuyển: thử lại như chưa tìm thấy.
      found = await this.evaluate<LocateResult>(f.cdp, sid, target, expression).catch(() => null)
      if (s.gen !== gen || this.session !== s) throw new SyncMiss('failed')
      if (found?.ok) break
      if (Date.now() >= deadline) throw new SyncMiss(found ? found.reason : 'failed')
      await new Promise((r) => setTimeout(r, 200))
    }

    if (action.t === 'click') {
      const at = { x: found.x, y: found.y }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at })
      const press = { ...at, button: 'left', clickCount: action.count }
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', buttons: 1, ...press })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', buttons: 0, ...press })
    } else if (action.t === 'input' && !found.same) {
      if (action.value) await send('Input.insertText', { text: action.value })
      else await this.pressKey(send, 'Backspace', false)
    } else if (action.t === 'key') {
      await this.pressKey(send, action.key, action.shift)
    }
  }

  private async pressKey(send: (m: string, p: object) => Promise<unknown>, key: string, shift: boolean): Promise<void> {
    const k = KEYS[key]
    if (!k) return
    const base = { key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers: shift ? 8 : 0 }
    await send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text } : {}) })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  }

  /** Tab tương ứng ở cửa sổ làm theo. Tab mới do cú bấm mở ra có thể tới chậm nên chờ một chút. */
  private async resolveTab(s: Session, f: Follower, tab: string, waitMs: number): Promise<string | null> {
    const deadline = Date.now() + waitMs
    for (;;) {
      const open = [...this.launcher.pages(f.id).values()]
      const known = f.pairs.get(tab)
      if (known && open.includes(known)) return known
      const taken = new Set(f.pairs.values())
      const fresh = open.find((t) => !taken.has(t) && !f.ignored.has(t))
      if (fresh) {
        f.pairs.set(tab, fresh)
        return fresh
      }
      if (Date.now() >= deadline || this.session !== s) return null
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  private sessionOf(f: Follower, target: string): string | undefined {
    return [...this.launcher.pages(f.id)].find(([, t]) => t === target)?.[0]
  }

  /** Chạy trong isolated world. Không dùng Runtime.enable (dấu hiệu tự động hóa). */
  private async evaluate<T>(cdp: CdpPipe, sid: string, frameId: string, expression: string, timeoutMs = CMD_TIMEOUT_MS): Promise<T> {
    const { executionContextId } = await cdp.send<{ executionContextId: number }>(
      'Page.createIsolatedWorld',
      { frameId, worldName: SYNC_WORLD },
      sid,
      timeoutMs
    )
    const r = await cdp.send<{ result: { value: T }; exceptionDetails?: { text: string } }>(
      'Runtime.evaluate',
      { expression, contextId: executionContextId, returnByValue: true, awaitPromise: true, silent: true },
      sid,
      timeoutMs
    )
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
    return r.result.value
  }

  /** Gộp các thay đổi dồn dập thành tối đa vài event mỗi giây. */
  private changed(): void {
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      this.emit('state', this.state())
    }, 100)
    this.emitTimer.unref?.()
  }
}
