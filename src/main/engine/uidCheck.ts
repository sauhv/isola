import type { UidCheckResult, UidStatus } from '../../shared/types'

/**
 * Kiểm UID Facebook (via/page) còn sống hay không qua endpoint ảnh đại diện công khai,
 * không cần đăng nhập:
 *   GET https://graph.facebook.com/{uid}/picture?type=normal&redirect=false
 * - live : trả ảnh có width/height (ảnh trên scontent…, kể cả ảnh mặc định của tài khoản sống)
 * - die  : chỉ trả ảnh tĩnh static.xx.fbcdn.net/rsrc.php (tài khoản bị khóa/vô hiệu hóa)
 *          hoặc lỗi GraphMethodException code 100 / subcode 33 (ID không tồn tại)
 * - error: lỗi mạng, bị giới hạn tốc độ, phản hồi lạ… → nên check lại sau
 */

export const MAX_UIDS = 5000

/** Lấy UID từ mỗi dòng: dòng `uid|pass|2fa…`, link profile.php?id=…, hoặc số trần. Bỏ trùng, giữ thứ tự. */
export function parseUids(text: string): string[] {
  const seen = new Set<string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = /[?&]id=(\d{5,20})/.exec(line) ?? /(?:^|[^\d])(\d{5,20})(?!\d)/.exec(line)
    if (m) seen.add(m[1])
  }
  return [...seen]
}

interface PictureBody {
  data?: { url?: string; width?: number; height?: number; is_silhouette?: boolean }
  error?: { message?: string; code?: number; error_subcode?: number }
}

/** Phân loại một phản hồi của endpoint picture. Tách riêng để test không cần mạng. */
export function classifyPicture(status: number, body: string): { status: UidStatus; detail: string } {
  let json: PictureBody
  try {
    json = JSON.parse(body) as PictureBody
  } catch {
    return { status: 'error', detail: `HTTP ${status}: phản hồi không phải JSON` }
  }
  if (json.data) {
    const { url = '', width, height } = json.data
    if (width || height) return { status: 'live', detail: '' }
    if (url.includes('/rsrc.php/')) return { status: 'die', detail: 'Ảnh mặc định – tài khoản bị khóa/vô hiệu hóa' }
    if (url) return { status: 'live', detail: '' }
    return { status: 'error', detail: 'Phản hồi thiếu ảnh' }
  }
  if (json.error) {
    const { code, error_subcode: sub, message = '' } = json.error
    if (code === 100 && sub === 33) return { status: 'die', detail: 'ID không tồn tại' }
    return { status: 'error', detail: `code ${code ?? '?'}${sub ? `/${sub}` : ''}: ${message.slice(0, 120)}` }
  }
  return { status: 'error', detail: `HTTP ${status}: phản hồi lạ` }
}

export interface CheckOptions {
  concurrency?: number
  timeoutMs?: number
  /** Số lần thử lại khi ra `error` (lỗi mạng / giới hạn tốc độ). */
  retries?: number
  fetchImpl?: typeof fetch
  onProgress?: (done: number, total: number) => void
}

async function checkOne(uid: string, o: Required<Omit<CheckOptions, 'onProgress'>>): Promise<UidCheckResult> {
  const url = `https://graph.facebook.com/${uid}/picture?type=normal&redirect=false`
  let last: UidCheckResult = { uid, status: 'error', detail: '' }
  for (let attempt = 0; attempt <= o.retries; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 800 * attempt))
    try {
      const res = await o.fetchImpl(url, { signal: AbortSignal.timeout(o.timeoutMs) })
      last = { uid, ...classifyPicture(res.status, await res.text()) }
    } catch (e) {
      last = { uid, status: 'error', detail: (e as Error).name === 'TimeoutError' ? 'Hết thời gian chờ' : (e as Error).message }
    }
    if (last.status !== 'error') break
  }
  return last
}

/** Check danh sách UID song song, trả kết quả theo đúng thứ tự đầu vào. */
export async function checkUids(uids: string[], opts: CheckOptions = {}): Promise<UidCheckResult[]> {
  const o = {
    concurrency: opts.concurrency ?? 8,
    timeoutMs: opts.timeoutMs ?? 15_000,
    retries: opts.retries ?? 1,
    fetchImpl: opts.fetchImpl ?? fetch
  }
  const results: UidCheckResult[] = new Array(uids.length)
  let next = 0
  let done = 0
  async function worker() {
    while (next < uids.length) {
      const i = next++
      results[i] = await checkOne(uids[i], o)
      opts.onProgress?.(++done, uids.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(o.concurrency, uids.length) }, worker))
  return results
}
