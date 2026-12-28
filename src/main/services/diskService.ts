import type { ProfileStatusEvent } from '../../shared/types'
import { dirSize } from '../engine/profileDisk'
import { paths } from '../paths'
import type { LaunchService } from './launchService'

const CONCURRENCY = 4

/** Dung lượng thư mục từng profile. Nhớ kết quả của profile đang đóng, bỏ khi profile mở/đóng. */
export class DiskService {
  private readonly sizes = new Map<string, number>()

  constructor(
    private readonly dataRoot: string,
    private readonly launcher: LaunchService
  ) {
    launcher.on('status', (e: ProfileStatusEvent) => this.sizes.delete(e.id))
  }

  /** Byte theo id. Profile chưa mở lần nào có thể là 0. */
  async usage(ids: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {}
    const queue = [...ids]
    const worker = async () => {
      for (let id = queue.shift(); id; id = queue.shift()) out[id] = await this.measure(id)
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker))
    return out
  }

  private async measure(id: string): Promise<number> {
    await this.launcher.cacheCleared(id)
    const known = this.sizes.get(id)
    if (known !== undefined) return known
    const wasBusy = this.launcher.isBusy(id)
    const size = await dirSize(paths.profile(this.dataRoot, id))
    if (!wasBusy && !this.launcher.isBusy(id)) this.sizes.set(id, size)
    return size
  }
}
