import type { CdpPipe } from './cdpPipe'
import { buildPageScript, buildWorkerScript } from './fingerprintScript'
import type { EffectiveFingerprint } from './seed'

const PAGE_TYPES = new Set(['page', 'iframe'])

/**
 * Script gắn "[tên profile] " vào document.title, để biết cửa sổ thuộc profile nào.
 * Dùng MutationObserver vì <title> tĩnh do parser đặt không đi qua setter JS.
 */
function buildTitleScript(label: string): string {
  const prefix = JSON.stringify(`[${label}] `)
  // Quan sát HẸP chỉ <head> (nơi <title> và nội dung của nó đổi), không phải toàn bộ DOM — tránh
  // callback chạy theo mọi thay đổi giao diện trên trang nặng (tốn hiệu năng, dễ lộ).
  return `(function(){try{
    var P=${prefix};var busy=false;
    function apply(){if(busy)return;var t=document.title||'';if(t.indexOf(P)!==0){busy=true;try{document.title=P+t}catch(e){}busy=false;}}
    function watch(){var head=document.head||document.getElementsByTagName('head')[0];
      if(head){try{new MutationObserver(apply).observe(head,{subtree:true,childList:true,characterData:true});}catch(e){}}
      apply();}
    if(document.head)watch();else document.addEventListener('DOMContentLoaded',watch);
    document.addEventListener('readystatechange',apply);
    apply();
  }catch(e){}})();`
}
const WORKER_TYPES = new Set(['worker', 'shared_worker', 'service_worker'])

/**
 * Gắn fingerprint vào mọi target của một trình duyệt qua CDP.
 *
 * Target.setAutoAttach (waitForDebuggerOnStart) ở cấp browser làm mọi tab, popup, iframe khác
 * process và worker mới dừng lại chờ. Isola áp override rồi mới cho chạy, nên script của trang
 * không bao giờ thấy giá trị thật. Không gọi Runtime.enable (dấu hiệu tự động hóa phổ biến).
 */
export class FingerprintController {
  private readonly pageScript: string
  private readonly workerScript: string
  private readonly pending = new Set<Promise<void>>()
  /** sessionId → targetId của các tab đã gắn. */
  readonly pages = new Map<string, string>()
  /** Tab đã có trước khi gắn (Chrome khôi phục phiên cũ): đã tải mà chưa có fingerprint. */
  private readonly preexisting: { sessionId: string; url: string }[] = []

  /** Script gắn tên profile vào document.title (chỉ khi người dùng bật ở Cài đặt). */
  private readonly titleScript: string | null

  /** Bật sau khi mở xong tab: từ đó, hết tab = người dùng đã đóng hết cửa sổ. */
  private armed = false
  private closedFired = false
  /** Gọi (một lần) khi mọi cửa sổ/tab đã đóng — kể cả khi tiến trình Chrome treo không tự thoát. */
  onClosed?: () => void

  constructor(
    private readonly cdp: CdpPipe,
    private readonly fp: EffectiveFingerprint,
    titleLabel?: string,
    /** Geolocation: toạ độ để ghi đè, 'block' = chặn (vị trí không khả dụng), null = dùng thật. */
    private readonly geolocation?: { latitude: number; longitude: number; accuracy: number } | 'block' | null
  ) {
    this.pageScript = buildPageScript(fp)
    this.workerScript = buildWorkerScript(fp)
    this.titleScript = titleLabel ? buildTitleScript(titleLabel) : null
    cdp.on('event', (method: string, params: any) => {
      if (method === 'Target.attachedToTarget') this.track(this.onAttached(params.sessionId, params.targetInfo, params.waitingForDebugger))
      if (method === 'Target.detachedFromTarget') {
        this.pages.delete(params.sessionId)
        // Hết tab sau khi đã mở xong = người dùng đóng hết cửa sổ. Báo để launchService kết thúc phiên
        // (tiến trình Chrome có thể treo không tự thoát khi vẫn còn client CDP + timer sao lưu cookie).
        if (this.armed && !this.closedFired && this.pages.size === 0) {
          this.closedFired = true
          this.onClosed?.()
        }
      }
    })
  }

  /** Bắt đầu theo dõi "đóng hết cửa sổ". Gọi sau khi đã mở xong các tab khởi động. */
  arm(): void {
    this.armed = true
  }

  /** Bật auto-attach ở cấp browser và đợi áp xong cho các target đang có. */
  async start(): Promise<void> {
    await this.cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}]
    })
    await this.settled()
    // Tab tải trước khi gắn thì tải lại để chạy với fingerprint.
    for (const { sessionId, url } of this.preexisting) {
      if (url && url !== 'about:blank' && !url.startsWith('chrome')) {
        await this.cdp.send('Page.reload', { ignoreCache: false }, sessionId).catch(() => undefined)
      }
    }
    this.preexisting.length = 0
  }

  /** Đợi mọi lượt áp override đang chạy xong. */
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending])
  }

  /** sessionId của tab mang targetId này (để điều hướng đúng tab sau khi mở about:blank). */
  sessionForTarget(targetId: string): string | undefined {
    for (const [sid, tid] of this.pages) if (tid === targetId) return sid
    return undefined
  }

  private track(p: Promise<void>): void {
    this.pending.add(p)
    p.finally(() => this.pending.delete(p))
  }

  private get userAgentOverride() {
    const fp = this.fp
    return {
      userAgent: fp.seed.userAgent,
      acceptLanguage: fp.acceptLanguage,
      platform: fp.seed.platform,
      userAgentMetadata: fp.userAgentMetadata
    }
  }

  private async onAttached(sessionId: string, info: { type: string; targetId: string; url?: string }, waiting: boolean): Promise<void> {
    if (info.type === 'page' && !waiting) this.preexisting.push({ sessionId, url: info.url ?? '' })
    const send = (method: string, params: object = {}) => this.cdp.send(method, params, sessionId).catch(() => undefined)
    try {
      if (PAGE_TYPES.has(info.type)) {
        if (info.type === 'page') this.pages.set(sessionId, info.targetId)
        // runImmediately: tab tạo bằng createTarget/popup đang giữ document đầu tiên, script phải chạy
        // ngay ở đó. Các document sau do Page.enable bên dưới lo. Mỗi window vẫn chỉ chạy một lần.
        // Gửi liền một mạch, không đợi từng phản hồi: tab mở bằng link target=_blank (noopener) chỉ trả
        // lời sau khi được cho chạy, nên đợi trước rồi mới cho chạy là tự khóa nhau. Chrome xử lý lệnh
        // theo đúng thứ tự gửi, nên mọi override vẫn có hiệu lực trước khi trang chạy.
        await Promise.all([
          send('Page.addScriptToEvaluateOnNewDocument', { source: this.pageScript, runImmediately: true }),
          ...(this.titleScript
            ? [send('Page.addScriptToEvaluateOnNewDocument', { source: this.titleScript, runImmediately: true })]
            : []),
          // Chrome chỉ chạy script đã đăng ký ở các document SAU khi Page domain được bật; thiếu lệnh này
          // script chỉ có ở about:blank ban đầu, mọi trang thật lộ GPU/deviceMemory/canvas của máy.
          // Phải đứng SAU các lệnh đăng ký: bật trước thì about:blank của popup chạy script hai lần, và
          // popup cùng origin dùng lại window đó nên nhiễu bị cộng đôi (đo trên CfT 155 và 160).
          send('Page.enable'),
          send('Emulation.setUserAgentOverride', this.userAgentOverride),
          send('Emulation.setTimezoneOverride', { timezoneId: this.fp.timezone }),
          send('Emulation.setLocaleOverride', { locale: this.fp.language }),
          send('Emulation.setHardwareConcurrencyOverride', { hardwareConcurrency: this.fp.seed.hardware.cores }),
          // Profile production (có proxy): ép screen + DPR ở tầng engine để CSS media query
          // (device-width/height, resolution) khớp với screen khai báo. JS getter không che được
          // media query — nếu chỉ spoof bằng JS thì screen lệch media và bị bắt. width/height=0 nên
          // KHÔNG ghim viewport (innerWidth vẫn theo cửa sổ thật, không hỏng khi resize). Lab dùng
          // màn hình thật (realScreen) nên không ép. availHeight vẫn do JS getter giữ (có mép taskbar).
          ...(this.fp.realScreen
            ? []
            : [
                send('Emulation.setDeviceMetricsOverride', {
                  width: 0,
                  height: 0,
                  deviceScaleFactor: this.fp.seed.screen.dpr || 1,
                  mobile: false,
                  screenWidth: this.fp.seed.screen.width,
                  screenHeight: this.fp.seed.screen.height
                })
              ]),
          // Geolocation: 'block' → gọi override không tham số (vị trí không khả dụng, getCurrentPosition lỗi);
          // toạ độ → ép theo toạ độ; null → không đụng (dùng vị trí thật của máy).
          ...(this.geolocation === 'block'
            ? [send('Emulation.setGeolocationOverride', {})]
            : this.geolocation
              ? [send('Emulation.setGeolocationOverride', this.geolocation)]
              : []),
          // iframe khác process và worker con của trang cũng phải dừng chờ.
          send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
          ...(waiting ? [send('Runtime.runIfWaitingForDebugger')] : [])
        ])
      } else if (WORKER_TYPES.has(info.type)) {
        await Promise.all([
          send('Network.setUserAgentOverride', this.userAgentOverride),
          send('Runtime.evaluate', { expression: this.workerScript, silent: true })
        ])
      }
    } finally {
      if (waiting && !PAGE_TYPES.has(info.type)) await send('Runtime.runIfWaitingForDebugger')
    }
  }
}
