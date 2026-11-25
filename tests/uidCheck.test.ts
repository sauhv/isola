import { describe, expect, it } from 'vitest'
import { checkUids, classifyPicture, parseUids } from '../src/main/engine/uidCheck'

const LIVE = '{"data":{"height":100,"is_silhouette":true,"url":"https://scontent-bkk1-1.xx.fbcdn.net/v/a.jpg","width":100}}'
const DEAD = '{"data":{"is_silhouette":true,"url":"https://static.xx.fbcdn.net/rsrc.php/v1/yh/r/C5yt7Cqf3zU.jpg"}}'
const MISSING =
  '{"error":{"message":"Unsupported get request.","type":"GraphMethodException","code":100,"error_subcode":33}}'
const RATE = '{"error":{"message":"Application request limit reached","code":4}}'

describe('parseUids', () => {
  it('nhận số trần, dòng uid|pass, link profile.php; bỏ trùng và dòng rác', () => {
    const text = '100012345678901\n100012345678902|pass|2FA\n https://www.facebook.com/profile.php?id=61550000000000&x=1\nabc\n\n100012345678901'
    expect(parseUids(text)).toEqual(['100012345678901', '100012345678902', '61550000000000'])
  })
})

describe('classifyPicture', () => {
  it('phân loại live / die / error', () => {
    expect(classifyPicture(200, LIVE).status).toBe('live')
    expect(classifyPicture(200, DEAD).status).toBe('die')
    expect(classifyPicture(400, MISSING).status).toBe('die')
    expect(classifyPicture(400, RATE).status).toBe('error')
    expect(classifyPicture(502, '<html>').status).toBe('error')
  })
})

describe('checkUids', () => {
  it('giữ thứ tự, thử lại khi error, báo tiến độ', async () => {
    const calls: Record<string, number> = {}
    const bodies: Record<string, string[]> = { '111111': [LIVE], '222222': [DEAD], '333333': [RATE, LIVE], '444444': [RATE, RATE] }
    const fetchImpl = (async (url: string) => {
      const uid = /graph\.facebook\.com\/(\d+)\//.exec(url)![1]
      const n = (calls[uid] = (calls[uid] ?? 0) + 1)
      return new Response(bodies[uid][n - 1], { status: 200 })
    }) as unknown as typeof fetch
    const progress: number[] = []
    const out = await checkUids(['111111', '222222', '333333', '444444'], {
      fetchImpl,
      concurrency: 2,
      retries: 1,
      onProgress: (d) => progress.push(d)
    })
    expect(out.map((r) => r.status)).toEqual(['live', 'die', 'live', 'error'])
    expect(calls['444444']).toBe(2)
    expect(progress).toEqual([1, 2, 3, 4])
  })
})
