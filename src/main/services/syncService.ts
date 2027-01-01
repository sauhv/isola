import { EventEmitter } from 'node:events'
import type { ProfileStatusEvent, SyncCheck, SyncErrorReason, SyncOptions, SyncState } from '../../shared/types'
import type { Db } from '../db'
import type { CdpPipe } from '../engine/cdpPipe'
import {
  buildApplyExpression,
  ARM_CLICK,
  buildCaptureScript,
  cleanUrl,
  HEARTBEAT_MS,
  pollCapture,
  STOP_CAPTURE,
  SYNC_WORLD,
  WAIT_CLICK,
  type LocateResult,
  type SyncAction,
  type SyncBatch,
  type SyncEvent
} from '../engine/syncScript'
import type { WinMirror } from '../engine/winMirror'
import { IsolaError } from '../errors'
import { audit } from './audit'
import type { LaunchService } from './launchService'

/** Chờ phần tử xuất hiện ở cửa sổ làm theo (trang tải chậm hơn cửa sổ chính). */
const LOCATE_MS = 5_000
/** Vừa lệch xong thì chờ ngắn hơn, để cửa sổ đó không tụt lại ngày càng xa. */
const LOCATE_AFTER_FAIL_MS = 1_500
/** Người dùng đã làm việc tiếp theo thì chỉ chờ chừng này, để việc sau không dồn lại rồi chạy trễ. */
const LOCATE_BUSY_MS = 1_000
/** Trang xin mở tab mới thì tab phải hiện ra trong khoảng này; quá hạn là bị chặn popup. */
const POPUP_MS = 2_000
const TAB_CLOSE_DELAY_MS = 500
/** Trang chuyển đi có thể được báo trước cả cú bấm gây ra nó: chờ cú bấm vào hàng trước. */
const FOLLOW_DELAY_MS = 300
/** Cú bấm gây ra lần chuyển trang phải nằm trong khoảng này. */
const ACT_MS = 2_000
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

/** Cú bấm trên giao diện Chrome được chép ở cấp Windows; việc tới trong khoảng này có thể do nó mà ra. */
const UI_MS = 700
const UI_WAIT_MS = 400
/** Mục trong menu con phải mở menu cha trước rồi mới bấm được. */
const MENU_WAIT_MS = 1_200

type Job = {
  tab: string
  action: SyncAction | { t: 'close' } | { t: 'newtab' }
  /** Cửa sổ kia có thể đã tự làm việc này nhờ cú bấm được chép: chờ xem trước khi làm. */
  ui: boolean
  /** Thanh địa chỉ ở cửa sổ kia đang có chữ gõ dở: xóa trước khi chuyển trang. */
  typed: boolean
}
/** Số lượt chờ thao tác cùng lúc trên mỗi tab. */
const LISTENERS = 4
/** Thao tác cuối đã nhận ở từng lần tải trang. */
type Seen = { doc: string; last: Map<string, number> }
type StartMirror = typeof WinMirror.start
/** Bỏ lỡ những việc này không làm cửa sổ bị lệch, nên không đếm. */
const QUIET = new Set<Job['action']['t']>(['scroll', 'hover', 'move', 'dragmove', 'dragend', 'activate', 'close'])
/** Dồn nhiều lần liên tiếp thì chỉ lần cuối có ý nghĩa. */
const LATEST_ONLY = new Set<Job['action']['t']>(['scroll', 'hover', 'move', 'dragmove', 'input', 'activate'])
/** Việc không đáng rút ngắn thời gian chờ của việc đứng trước. */
const MOTION = new Set<Job['action']['t']>(['scroll', 'hover', 'move', 'dragmove', 'dragend'])
const isNewTabPage = (url: string): boolean => /^chrome:\/\/(newtab|new-tab-page)\b/.test(url)
const isWeb = (url: string): boolean => /^https?:/.test(url)
/** Trang nội bộ của Chrome mà mở ở cửa sổ khác là vô hại (chrome://quit, chrome://restart... thì không). */
const isOpenable = (url: string): boolean =>
  isWeb(url) || /^chrome:\/\/(settings|history|downloads|bookmarks|extensions|version|password-manager)(\/|$)/.test(url)
const isFollow = (a: Job['action']): boolean => a.t === 'nav' && a.kind.startsWith('follow')
const noScheme = (url: string): string => url.replace(/^https?:/, '')

interface LeaderTab {
  target: string
  script: string | null
  /** Trang đang tự xin chuyển tới địa chỉ này (bấm link, gửi form, script): cửa sổ kia tự đi theo. */
  asked: string | null
  /**
   * 'page': do trang mở, lần tải đầu các cửa sổ kia tự có. 'unknown': tab lạ (chuột phải → mở ở tab
   * mới...), báo khi biết địa chỉ. 'told': đã đồng bộ.
   */
  origin: 'page' | 'unknown' | 'told'
  /** Lần gần nhất Chrome (không phải trang) chuyển trang và đã báo cho các cửa sổ kia. */
  navAt: number
  follow: ReturnType<typeof setTimeout> | null
  /** Cú bấm hoặc phím Enter gần nhất đã nhận được từ trang. */
  actedAt: number
  /** Trang đang chuyển do bấm link hoặc gửi form. */
  byUser: boolean
}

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
  /** Tab vừa trượt thao tác: nếu cửa sổ chính sang trang khác thì phải tự mở theo. */
  lost: Set<string>
  /** Lần chuyển trang gần nhất của từng tab. */
  started: Map<string, { url: string; at: number }>
  onEvent: (method: string, params: any) => void
  /** Con trỏ có thể đang ở thanh địa chỉ. Bấm qua CDP không lấy nó ra được: gợi ý vẫn mở và che trang. */
  inChrome: boolean
  drag: { sid: string; x: number; y: number } | null
  done: number
  missed: number
  lastError: SyncState['followers'][number]['lastError']
}

interface Session {
  leaderId: string
  cdp: CdpPipe
  /** Theo sessionId. */
  tabs: Map<string, LeaderTab>
  followers: Map<string, Follower>
  paused: boolean
  /** Tăng khi tạm dừng: việc đang chờ của lượt cũ tự bỏ. */
  gen: number
  /** Thời điểm trang xin mở tab mới mà tab chưa hiện ra. */
  popups: number[]
  mirror: WinMirror | null
  uiAt: number
  typed: boolean
  onEvent: (method: string, params: any, sid?: string) => void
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
    private readonly launcher: LaunchService,
    private readonly startMirror: StartMirror | null = null
  ) {
    super()
    launcher.on('status', (e: ProfileStatusEvent) => {
      if (e.status !== 'idle' || !this.session) return
      if (e.id === this.session.leaderId) void this.stop()
      else if (this.session.followers.delete(e.id)) {
        this.session.mirror?.send({ t: 'followers', pids: this.pids(this.session) })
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

  /** Phiên bản Chrome, ngôn ngữ và số tab của từng profile đang chạy. */
  check(ids: string[]): Promise<SyncCheck[]> {
    return Promise.all(
      ids.map(async (id) => {
        if (!this.launcher.isRunning(id)) throw new IsolaError('NOT_RUNNING')
        const { product } = await this.launcher.cdp(id).send<{ product: string }>('Browser.getVersion', {}, undefined, CMD_TIMEOUT_MS)
        return { id, chrome: product.replace(/^.*\//, '').split('.')[0], language: this.launcher.language(id), tabs: this.launcher.pages(id).size }
      })
    )
  }

  /** Cho cửa sổ làm theo có cùng số tab với cửa sổ chính, và đang hiện cùng tab. */
  private async matchTabs(leaderId: string, id: string, { openTabs, closeTabs }: SyncOptions): Promise<void> {
    const want = [...this.launcher.pages(leaderId)]
    const have = [...this.launcher.pages(id).values()]
    const cdp = this.launcher.cdp(id)
    const { targetInfos } = await this.launcher.cdp(leaderId).send<{ targetInfos: { targetId: string; url: string }[] }>('Target.getTargets')
    if (openTabs)
      for (const [, target] of want.slice(have.length)) {
        const url = targetInfos.find((t) => t.targetId === target)?.url ?? ''
        await cdp.send('Target.createTarget', { url: isWeb(url) ? cleanUrl(url) : isOpenable(url) ? url : 'chrome://newtab/' })
      }
    if (closeTabs) for (const target of have.slice(want.length)) await cdp.send('Target.closeTarget', { targetId: target })
    const count = openTabs && have.length < want.length ? want.length : closeTabs && have.length > want.length ? want.length : have.length
    for (const end = Date.now() + 3_000; this.launcher.pages(id).size !== count && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25))
    if (count === have.length) return
    // Mở hay đóng tab làm đổi tab đang hiện: đưa về đúng tab mà cửa sổ chính đang hiện.
    const shown = await Promise.all(
      want.map(([sid, target]) => this.evaluate<string>(this.launcher.cdp(leaderId), sid, target, 'document.visibilityState', 1_000).catch(() => ''))
    )
    const sid = [...this.launcher.pages(id).keys()][shown.indexOf('visible')]
    if (sid) await cdp.send('Page.bringToFront', {}, sid, CMD_TIMEOUT_MS)
  }

  async start(leaderId: string, followerIds: string[], options: SyncOptions = {}): Promise<SyncState> {
    const ids = [...new Set(followerIds)].filter((id) => id !== leaderId)
    if (ids.length === 0) throw new IsolaError('INVALID_INPUT', 'Cần ít nhất 2 profile')
    for (const id of [leaderId, ...ids]) if (!this.launcher.isRunning(id)) throw new IsolaError('NOT_RUNNING')
    await this.stop()
    if (options.openTabs || options.closeTabs) {
      await Promise.all(ids.map((id) => this.matchTabs(leaderId, id, options)))
      for (const id of [leaderId, ...ids]) if (!this.launcher.isRunning(id)) throw new IsolaError('NOT_RUNNING')
    }

    const cdp = this.launcher.cdp(leaderId)
    const leaderTabs = [...this.launcher.pages(leaderId).values()]
    const s: Session = {
      leaderId,
      cdp,
      tabs: new Map(),
      followers: new Map(),
      paused: false,
      gen: 0,
      popups: [],
      mirror: null,
      uiAt: 0,
      typed: false,
      onEvent: (method, params, sid) => this.onLeaderEvent(s, method, params, sid)
    }
    for (const id of ids) {
      const tabs = [...this.launcher.pages(id).values()]
      const started: Follower['started'] = new Map()
      const onEvent = (method: string, p: any): void => {
        if (method === 'Page.frameStartedNavigating') started.set(p.frameId, { url: p.url, at: Date.now() })
      }
      const followerCdp = this.launcher.cdp(id)
      followerCdp.on('event', onEvent)
      s.followers.set(id, {
        id,
        cdp: followerCdp,
        started,
        onEvent,
        drag: null,
        inChrome: false,
        queue: [],
        working: false,
        pairs: new Map(leaderTabs.slice(0, tabs.length).map((t, i) => [t, tabs[i]])),
        ignored: new Set(tabs.slice(leaderTabs.length)),
        focused: new Set(),
        lost: new Set(),
        done: 0,
        missed: 0,
        lastError: null
      })
    }
    this.session = s
    cdp.on('event', s.onEvent)
    await Promise.all([...this.launcher.pages(leaderId)].map(([sid, target]) => this.install(s, sid, target, 'told', true)))
    const leaderPid = this.launcher.pid(leaderId)
    if (this.startMirror && leaderPid) {
      const mirror = await this.startMirror(leaderPid, this.pids(s), (e) => {
        if (e.t === 'ui') s.uiAt = Date.now()
        else if (e.t === 'typed') s.typed = true
        for (const f of s.followers.values()) f.inChrome = true
      })
      // Phiên có thể đã dừng hoặc tạm dừng trong lúc chờ.
      if (this.session !== s) await mirror?.stop()
      else {
        s.mirror = mirror
        mirror?.send({ t: 'followers', pids: this.pids(s) })
        mirror?.send({ t: 'paused', on: s.paused })
      }
    }
    if (this.session !== s) throw new IsolaError('NOT_RUNNING')
    audit(this.db, 'sync_start', leaderId, { followers: ids.length })
    this.changed()
    return this.state()!
  }

  setPaused(paused: boolean): void {
    const s = this.session
    if (!s || s.paused === paused) return
    s.paused = paused
    s.gen++
    s.mirror?.send({ t: 'paused', on: paused })
    for (const f of s.followers.values()) {
      f.queue = []
      this.release(f)
    }
    this.changed()
  }

  async stop(): Promise<void> {
    const s = this.session
    if (!s) return
    this.session = null
    s.gen++
    s.cdp.off('event', s.onEvent)
    for (const f of s.followers.values()) {
      f.cdp.off('event', f.onEvent)
      this.release(f)
    }
    this.changed()
    const quiet = (cdp: CdpPipe, method: string, params: object, sid: string) =>
      cdp.send(method, params, sid, STOP_TIMEOUT_MS).catch(() => undefined)
    await Promise.all([
      s.mirror?.stop(),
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
  private async install(s: Session, sid: string, target: string, origin: LeaderTab['origin'], existing: boolean): Promise<void> {
    const tab: LeaderTab = { target, script: null, asked: null, origin, navAt: 0, follow: null, actedAt: 0, byUser: false }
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
    // Luôn có vài lượt chờ sẵn trong trang: bấm link xong trang chuyển đi ngay, nếu đúng lúc đang ở giữa
    // hai lượt hỏi thì cú bấm mất theo trang.
    const seen: Seen = { doc: '', last: new Map() }
    for (let i = 0; i < LISTENERS; i++) void this.listen(s, sid, target, seen)
  }

  /** Lấy thao tác từ một tab cho tới khi tab đóng hoặc phiên dừng. */
  private async listen(s: Session, sid: string, target: string, seen: Seen): Promise<void> {
    while (this.session === s && s.tabs.has(sid) && !s.cdp.isClosed) {
      try {
        // Trang chuyển đi thì lượt chờ bị hủy hoặc hết hạn; thao tác ở trang mới vẫn nằm trong bộ đệm.
        const batch = await this.evaluate<SyncBatch | null>(s.cdp, sid, target, pollCapture(seen.doc, seen.last.get(seen.doc) ?? 0), HEARTBEAT_MS * 2)
        if (batch) {
          if (!seen.last.has(batch.doc)) seen.last.set(batch.doc, 0)
          // Bấm Back có thể hiện lại đúng trang cũ còn trong bộ nhớ. Báo nhận nhầm trang thì trang đó không
          // bao giờ xóa bộ đệm, và trả lại toàn bộ ngay lập tức, hàng nghìn lần mỗi giây.
          seen.doc = batch.doc
          for (const e of batch.events) {
            // Các lượt chờ song song có thể cùng nhận một thao tác.
            if (e.n <= seen.last.get(batch.doc)!) continue
            seen.last.set(batch.doc, e.n)
            this.onAction(s, sid, target, e)
          }
        }
        // Hỏi tới trước khi script kịp chạy ở trang mới: gắn luôn, vẫn báo là vừa chuyển trang.
        else await this.evaluate(s.cdp, sid, target, buildCaptureScript(false))
      } catch {
        await new Promise((r) => setTimeout(r, 50))
      }
    }
  }

  private onAction(s: Session, sid: string, target: string, { a: action, at }: SyncEvent): void {
    if (this.session !== s) return
    // Enter ở ô tìm kiếm trang New Tab: lệnh chuyển trang tới trước cả phím, đừng nhấn lại Enter ở trang mới.
    if (action.t === 'key' && at <= (s.tabs.get(sid)?.navAt ?? 0)) return
    const from = s.tabs.get(sid)
    if (from && (action.t === 'click' || action.t === 'key')) from.actedAt = at
    if (action.t === 'focus') return s.mirror?.send({ t: 'page', focused: action.on })
    if (action.t === 'nav') {
      // Chuyển trang đã báo từ lúc bắt đầu (onNavigate); ở đây chỉ còn tab lạ vừa hiện ra.
      const tab = s.tabs.get(sid)
      if (!tab || tab.origin === 'told') return
      const page = tab.origin === 'page'
      tab.origin = 'told'
      if (page) return
    }
    this.broadcast(s, { tab: target, action })
  }

  /**
   * Trang ở cửa sổ chính bắt đầu chuyển đi. Trang tự chuyển thì Chrome luôn báo frameRequestedNavigation
   * trước; không có báo trước nghĩa là người dùng gõ địa chỉ, bấm Back/Forward hoặc tải lại.
   */
  private onNavigate(s: Session, tab: LeaderTab, url: string, kind: string): void {
    const asked = tab.asked
    tab.asked = null
    if (tab.origin === 'page') {
      tab.origin = 'told'
      return this.follow(s, tab, url)
    }
    if (asked !== null && noScheme(asked) === noScheme(url)) return
    if (!isOpenable(url) && !(kind.startsWith('history') && isNewTabPage(url))) return
    tab.origin = 'told'
    tab.navAt = Date.now()
    this.broadcast(s, { tab: tab.target, action: { t: 'nav', url, kind } })
  }

  /**
   * Trang ở cửa sổ chính tự sang địa chỉ mới (bấm link, trang một-khung). Cửa sổ kia thường đã tự đi theo
   * nhờ cú bấm; cửa sổ nào trượt cú bấm đó thì mở thẳng địa chỉ, không thì mọi việc sau đều trượt.
   * Trang chuyển đi quá nhanh thì cú bấm mất theo trang, không cửa sổ nào nhận được: tất cả phải tự mở.
   */
  private follow(s: Session, tab: LeaderTab, url: string, byUser = false): void {
    if (tab.follow) clearTimeout(tab.follow)
    if (!isWeb(url)) return
    tab.byUser ||= byUser
    tab.follow = setTimeout(() => {
      const kind = tab.byUser && Date.now() - tab.actedAt > ACT_MS ? 'follow-all' : 'follow'
      tab.byUser = false
      tab.actedAt = 0
      if (this.session === s) this.broadcast(s, { tab: tab.target, action: { t: 'nav', url: cleanUrl(url), kind } })
    }, FOLLOW_DELAY_MS)
  }

  private onLeaderEvent(s: Session, method: string, params: any, sid?: string): void {
    if (this.session !== s) return
    if (method === 'Page.frameRequestedNavigation') {
      const tab = s.tabs.get(sid ?? '')
      if (params.disposition === 'newTab' || params.disposition === 'newWindow') s.popups.push(Date.now())
      else if (tab?.target === params.frameId && params.disposition === 'currentTab') {
        tab!.asked = params.url
        // Script tự chuyển trang (đăng nhập, xác minh) mang địa chỉ riêng của tài khoản: không chép.
        if (params.reason === 'anchorClick' || params.reason === 'formSubmissionGet') this.follow(s, tab!, params.url, true)
      }
    } else if (method === 'Page.navigatedWithinDocument') {
      const tab = s.tabs.get(sid ?? '')
      if (tab?.target === params.frameId && params.navigationType === 'historyApi') this.follow(s, tab!, params.url)
    } else if (method === 'Page.frameStartedNavigating') {
      const tab = s.tabs.get(sid ?? '')
      if (tab?.target === params.frameId) this.onNavigate(s, tab!, params.url, params.navigationType)
    } else if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'page') {
      const { targetId, url, openerId } = params.targetInfo
      const blank = isNewTabPage(url)
      s.popups = s.popups.filter((t) => Date.now() - t < POPUP_MS)
      const byPage = !blank && (!!openerId || s.popups.shift() !== undefined)
      // Trang nội bộ mở từ menu (Downloads, quản lý dấu trang...) đã bắt đầu tải trước khi tab được báo.
      const internal = !blank && !byPage && !isWeb(url) && isOpenable(url)
      void this.install(s, params.sessionId, targetId, blank || internal ? 'told' : byPage ? 'page' : 'unknown', false)
      if (internal) this.broadcast(s, { tab: targetId, action: { t: 'nav', url, kind: 'differentDocument' } })
      if (blank) s.mirror?.send({ t: 'omnibox' })
      if (blank) this.broadcast(s, { tab: targetId, action: { t: 'newtab' } })
      // Ghép cặp ngay với tab mà cú bấm mở ra ở cửa sổ kia, để đóng tab nền cũng đóng đúng tab.
      else if (byPage && !s.paused) for (const f of s.followers.values()) void this.resolveTab(s, f, targetId, 3_000)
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

  /** Đang kéo dở thì nhả nút chuột, không để trang kẹt ở trạng thái kéo. */
  private release(f: Follower): void {
    if (!f.drag) return
    const { sid, x, y } = f.drag
    f.drag = null
    f.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sid, STOP_TIMEOUT_MS).catch(() => undefined)
  }

  private pids(s: Session): number[] {
    return [...s.followers.keys()].map((id) => this.launcher.pid(id)).filter((p): p is number => p !== undefined)
  }

  private broadcast(s: Session, { tab, action }: Pick<Job, 'tab' | 'action'>): void {
    if (s.paused) return
    const job: Job = { tab, action, ui: Date.now() - s.uiAt < UI_MS, typed: action.t === 'nav' && !isFollow(action) && s.typed }
    if (job.typed) s.typed = false
    for (const f of s.followers.values()) {
      const last = f.queue.at(-1)
      // Cửa sổ chậm bỏ qua các bước giữa để đuổi kịp. Gõ thì chỉ gộp khi cùng một ô.
      if (last && last.tab === job.tab && last.action.t === job.action.t && LATEST_ONLY.has(job.action.t)) {
        const el = (j: Job) => (j.action.t === 'input' ? JSON.stringify(j.action.el) : '')
        if (el(last) === el(job)) f.queue.pop()
      }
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
        if (QUIET.has(job.action.t)) continue
        failing = false
        if (isFollow(job.action)) continue
        f.lost.delete(job.tab)
        f.done++
      } catch (err) {
        // Bị tạm dừng giữa chừng, hoặc việc không làm lệch cửa sổ: không đếm.
        if (s.gen !== gen || QUIET.has(job.action.t)) continue
        failing = true
        f.missed++
        f.lost.add(job.tab)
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

  private async apply(s: Session, f: Follower, { tab, action, ui, typed }: Job, waitMs: number): Promise<void> {
    if (action.t === 'close') {
      const target = f.pairs.get(tab)
      f.pairs.delete(tab)
      if (target && this.launcher.pages(f.id).size > 1) await f.cdp.send('Target.closeTarget', { targetId: target })
      return
    }
    if (action.t === 'newtab') {
      f.inChrome = true
      try {
        if (ui && (await this.resolveTab(s, f, tab, UI_WAIT_MS))) return
        const created = await f.cdp.send<{ targetId: string }>('Target.createTarget', { url: 'chrome://newtab/' })
        f.pairs.set(tab, created.targetId)
      } finally {
        s.mirror?.send({ t: 'opened', pid: this.launcher.pid(f.id)! })
      }
      return
    }
    const gen = s.gen
    const target = await this.resolveTab(s, f, tab, isFollow(action) ? 1_500 : action.t === 'nav' && ui ? (isWeb(action.url) ? UI_WAIT_MS : MENU_WAIT_MS) : action.t === 'nav' || QUIET.has(action.t) ? 0 : 3_000)
    if (!target) {
      if (action.t !== 'nav' || !isOpenable(action.url)) throw new SyncMiss('tab')
      const created = await f.cdp.send<{ targetId: string }>('Target.createTarget', { url: action.url })
      f.pairs.set(tab, created.targetId)
      return
    }
    const sid = this.sessionOf(f, target)!
    const send = <T>(method: string, params: object) => f.cdp.send<T>(method, params, sid, CMD_TIMEOUT_MS)

    if (action.t === 'nav' && isFollow(action)) {
      const missed = f.lost.delete(tab)
      if (!missed && action.kind === 'follow') return
      const { currentIndex, entries } = await send<{ currentIndex: number; entries: { url: string }[] }>('Page.getNavigationHistory', {})
      const now = entries[currentIndex]?.url ?? ''
      if (!isWeb(now) || cleanUrl(now) !== action.url) await this.navigate(s, f, tab, () => send('Page.navigate', { url: action.url }))
      // Đã tới đúng trang cửa sổ chính tới: cú bấm trượt coi như đã làm.
      if (missed && --f.missed === 0) f.lastError = null
      this.changed()
      return
    }
    if (action.t === 'nav') {
      // Nút Back, tải lại, dấu trang: cửa sổ kia đã được bấm cùng nút, đừng chuyển trang lần nữa.
      // Trang nội bộ thì luôn do menu mở ra, dù thanh địa chỉ còn chữ gõ dở.
      for (const end = Date.now() + UI_WAIT_MS; ui && (!typed || !isWeb(action.url)) && Date.now() < end; ) {
        const last = f.started.get(target)
        if (last && last.at >= s.uiAt - 50 && last.url === action.url) return
        await new Promise((r) => setTimeout(r, 25))
      }
      // Esc còn hủy cả trang đang mở, nên chỉ nhấn khi chắc cửa sổ kia chưa tự chuyển.
      if (typed) {
        s.mirror?.send({ t: 'escape', pid: this.launcher.pid(f.id)! })
        await new Promise((r) => setTimeout(r, 40))
      }
      const history = await send<{ currentIndex: number; entries: { id: number; url: string }[] }>('Page.getNavigationHistory', {})
      const { currentIndex: now, entries } = history
      if (action.kind.startsWith('reload') && entries[now]?.url === action.url) return void (await send('Page.reload', {}))
      if (action.kind.startsWith('history')) {
        if (entries[now]?.url === action.url) return
        // Đi theo lịch sử của chính cửa sổ này, để Back/Forward lần sau vẫn đúng.
        const entry = entries
          .map((e, i) => ({ ...e, far: Math.abs(i - now) }))
          .filter((e) => e.url === action.url || (isNewTabPage(e.url) && isNewTabPage(action.url)))
          .sort((a, b) => a.far - b.far)[0]
        if (entry) return void (await send('Page.navigateToHistoryEntry', { entryId: entry.id }))
      }
      if (!isOpenable(action.url)) return
      return this.navigate(s, f, tab, () => send('Page.navigate', { url: action.url }))
    }
    // Đưa tab lên trước trong cửa sổ của nó, không kéo cửa sổ lên trước cửa sổ đang dùng.
    if (action.t === 'activate') return void (await send('Page.bringToFront', {}))

    const mouse = (type: string, x: number, y: number, extra: object = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...extra })
    if (action.t === 'move') return void (await mouse('mouseMoved', action.x, action.y))
    if (action.t === 'dragmove' || action.t === 'dragend') {
      if (!f.drag) return
      const [x, y] = [f.drag.x + action.dx, f.drag.y + action.dy]
      await mouse('mouseMoved', x, y, { button: 'left', buttons: 1 })
      if (action.t === 'dragmove') return
      f.drag = null
      return void (await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 }))
    }
    if (action.t === 'focus') return

    // Trang phải tự coi mình đang được focus dù cửa sổ Windows đang focus là cửa sổ chính.
    if (!f.focused.has(sid)) {
      f.focused.add(sid)
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined)
    }

    const expression = buildApplyExpression(action)
    const from = Date.now()
    const deadline = from + (QUIET.has(action.t) ? 0 : waitMs)
    const busy = (): boolean => f.queue.some((j) => !MOTION.has(j.action.t))
    let found: LocateResult | null
    for (;;) {
      // Lỗi ở đây thường do trang đang chuyển: thử lại như chưa tìm thấy.
      found = await this.evaluate<LocateResult>(f.cdp, sid, target, expression).catch(() => null)
      if (s.gen !== gen || this.session !== s) throw new SyncMiss('failed')
      if (found?.ok) break
      if (Date.now() >= deadline || (Date.now() - from > LOCATE_BUSY_MS && busy())) throw new SyncMiss(found ? found.reason : 'failed')
      await new Promise((r) => setTimeout(r, 60))
    }

    if (action.t === 'click' && f.inChrome && s.mirror && action.button === 'left' && !action.mods && action.count === 1) {
      const run = <T>(js: string) => this.evaluate<T>(f.cdp, sid, target, js, 500)
      // Khi gợi ý đang mở, Chrome có thể dùng cú bấm đầu chỉ để đóng gợi ý. Phải thấy trang nhận được
      // cú bấm mới coi là xong, chưa thấy thì bấm lại.
      for (let i = 0; i < 4 && f.inChrome; i++) {
        await run(ARM_CLICK)
        s.mirror.send({ t: 'click', pid: this.launcher.pid(f.id)!, x: found.x!, y: found.y!, width: found.width! })
        // Lỗi ở đây là trang đã chuyển đi vì cú bấm.
        if (await run<boolean>(WAIT_CLICK).catch(() => true)) f.inChrome = false
        if (s.gen !== gen || this.session !== s) throw new SyncMiss('failed')
      }
      if (f.inChrome) throw new SyncMiss('covered')
    } else if (action.t === 'click') {
      const at = { x: found.x, y: found.y, modifiers: action.mods }
      const press = { ...at, button: action.button, clickCount: action.count }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', buttons: action.button === 'left' ? 1 : 4, ...press })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', buttons: 0, ...press })
    } else if (action.t === 'drag') {
      f.drag = { sid, x: found.x!, y: found.y! }
      await mouse('mouseMoved', f.drag.x, f.drag.y)
      await mouse('mousePressed', f.drag.x, f.drag.y, { button: 'left', buttons: 1, clickCount: 1 })
    } else if (action.t === 'hover') {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: found.x, y: found.y })
    } else if (action.t === 'input' && !found.same) {
      if (found.text) await send('Input.insertText', { text: found.text })
      else await this.pressKey(send, 'Backspace', false)
    } else if (action.t === 'key') {
      await this.pressKey(send, action.key, action.shift)
    }
  }

  /**
   * Page.navigate chỉ trả lời khi trang mới bắt đầu hiện. Trang chậm hoặc hỏng không được chặn việc ở tab
   * khác, và gõ địa chỉ khác thì bỏ địa chỉ này.
   */
  private async navigate(s: Session, f: Follower, tab: string, go: () => Promise<{ errorText?: string; isDownload?: boolean }>): Promise<void> {
    let going = true
    const superseded = (): boolean => this.session !== s || f.queue.some((j) => j.tab === tab && j.action.t === 'nav')
    void (async () => {
      // Phím Esc xóa chữ gõ dở, hoặc trang New Tab đang tải nốt, có thể hủy mất lần mở này: mở lại.
      for (let i = 0; i < 3; i++) {
        const res = await go()
        if (res.errorText !== 'net::ERR_ABORTED' || res.isDownload) break
        await new Promise((r) => setTimeout(r, 150))
        if (superseded()) break
      }
    })()
      .catch(() => undefined)
      .finally(() => (going = false))
    while (going && this.session === s && !f.queue.some((j) => !QUIET.has(j.action.t) && (j.tab !== tab || j.action.t === 'nav')))
      await new Promise((r) => setTimeout(r, 20))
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
      await new Promise((r) => setTimeout(r, 25))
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
