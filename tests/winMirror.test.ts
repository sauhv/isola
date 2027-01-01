import { expect, it } from 'vitest'
import { WinMirror, type MirrorEvent } from '../src/main/engine/winMirror'

// Bấm vào cửa sổ Chrome thật cần màn hình nên không chạy ở đây; chỉ giữ chắc việc gắn và gỡ hook.
it.runIf(process.platform === 'win32')('gắn hook, chịu được profile đã đóng, và gỡ sạch khi dừng', async () => {
  const events: MirrorEvent[] = []
  const mirror = await WinMirror.start(0x7ffffffc, [0x7ffffff8], (e) => events.push(e))
  expect(mirror).not.toBeNull()
  mirror!.send({ t: 'omnibox' })
  mirror!.send({ t: 'key', vk: 0xe7 })
  mirror!.send({ t: 'mouse', msg: 0x201, x: 5, y: 5 })
  mirror!.send({ t: 'mouse', msg: 0x202, x: 5, y: 5 })
  await new Promise((r) => setTimeout(r, 150))
  mirror!.send({ t: 'paused', on: true })
  mirror!.send({ t: 'key', vk: 0xe7 })
  await new Promise((r) => setTimeout(r, 100))
  expect(events).toEqual([])
  const at = Date.now()
  await mirror!.stop()
  expect(Date.now() - at).toBeLessThan(800)
}, 10_000)
