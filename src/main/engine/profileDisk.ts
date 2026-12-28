import { lstat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** Cache Chrome tự dựng lại được, nằm trong từng thư mục profile (Default, p12...). */
const PROFILE_CACHE_DIRS = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache']
/** Cache dùng chung, nằm ngay dưới user-data. */
const SHARED_CACHE_DIRS = ['GrShaderCache', 'ShaderCache', 'GraphiteDawnCache', 'GPUPersistentCache']

/** Tổng dung lượng (byte) của thư mục. Không theo symlink; mục biến mất giữa chừng thì bỏ qua. */
export async function dirSize(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  let total = 0
  for (const e of entries) {
    const path = join(dir, e.name)
    if (e.isDirectory()) total += await dirSize(path)
    else if (e.isFile()) total += await lstat(path).then((s) => s.size, () => 0)
  }
  return total
}

/**
 * Xóa cache của một user-data. Chỉ xóa theo danh sách tên cố định ở trên, nên cookie, Local Storage,
 * IndexedDB, Service Worker và dữ liệu extension được giữ nguyên. Chỉ gọi khi Chrome đã thoát.
 */
export async function clearChromeCache(userDataDir: string): Promise<void> {
  const entries = await readdir(userDataDir, { withFileTypes: true }).catch(() => [])
  const targets = SHARED_CACHE_DIRS.map((d) => join(userDataDir, d))
  for (const e of entries) {
    // Đúng các tên thư mục profile mà LaunchService tạo ra.
    if (e.isDirectory() && /^(Default|p\d+)$/.test(e.name)) {
      targets.push(...PROFILE_CACHE_DIRS.map((d) => join(userDataDir, e.name, d)))
    }
  }
  // Tiến trình con của Chrome có thể còn giữ file thêm một lúc sau khi tiến trình chính thoát.
  for (const t of targets) await rm(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
}
