'use client'

import { Copy, Download, RotateCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { UidCheckResult, UidStatus } from '../../shared/types'
import { useI18n } from '../lib/i18n'
import { call, isola } from '../lib/isola'
import { toast } from '../lib/toast'

// Đếm nhanh phía renderer cho nhãn nút; main tách UID lại bằng parseUids (cùng quy tắc).
function countUids(text: string): number {
  const seen = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /[?&]id=(\d{5,20})/.exec(line) ?? /(?:^|[^\d])(\d{5,20})(?!\d)/.exec(line)
    if (m) seen.add(m[1])
  }
  return seen.size
}

const COLUMNS: { status: UidStatus; label: string; color: string }[] = [
  { status: 'live', label: 'Live', color: 'var(--ok)' },
  { status: 'die', label: 'Die', color: 'var(--danger)' },
  { status: 'error', label: 'Error', color: 'var(--warn)' }
]

function downloadCsv(results: UidCheckResult[]) {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const csv = ['uid,status,detail', ...results.map((r) => [r.uid, r.status, r.detail].map(esc).join(','))].join('\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
  a.download = `check-via-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}

export default function UidCheckPage() {
  const { t } = useI18n()
  const [text, setText] = useState('')
  const [results, setResults] = useState<UidCheckResult[]>([])
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const count = useMemo(() => countUids(text), [text])

  useEffect(() => isola().onUidCheckProgress(setProgress), [])

  const groups = useMemo(() => {
    const g: Record<UidStatus, UidCheckResult[]> = { live: [], die: [], error: [] }
    for (const r of results) g[r.status].push(r)
    return g
  }, [results])

  async function run(input: string, merge: boolean) {
    setError(null)
    setProgress({ done: 0, total: countUids(input) })
    try {
      const out = await call(isola().uidCheck.run(input))
      if (merge) {
        const byUid = new Map(out.map((r) => [r.uid, r]))
        setResults((prev) => prev.map((r) => byUid.get(r.uid) ?? r))
      } else {
        setResults(out)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setProgress(null)
    }
  }

  async function copy(list: UidCheckResult[]) {
    await navigator.clipboard.writeText(list.map((r) => r.uid).join('\n'))
    toast(t('uid.copied', { n: list.length }), 'success')
  }

  const busy = progress !== null

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">{t('uid.title')}</h1>
      </div>
      <div className="panel pad">
        <p className="note">{t('uid.note')}</p>
        {error && <div className="error-bar">{error}</div>}
        <label className="field" style={{ display: 'block', marginTop: 12 }}>
          <span>{t('uid.input')}</span>
          <textarea
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            style={{ fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 13, width: '100%' }}
            placeholder={'100012345678901\n100012345678902|matkhau|2FA\nhttps://www.facebook.com/profile.php?id=61550000000000'}
          />
        </label>
        <div className="toolbar" style={{ marginTop: 10 }}>
          <button className="primary" disabled={busy || count === 0} onClick={() => run(text, false)}>
            {busy ? t('uid.running', { d: progress.done, n: progress.total }) : `${t('uid.run')} (${t('uid.found', { n: count })})`}
          </button>
          {busy && progress.total > 0 && (
            <span className="progress" style={{ width: 200 }}>
              <div style={{ width: `${(100 * progress.done) / progress.total}%` }} />
            </span>
          )}
          <span className="spacer" />
          {groups.error.length > 0 && (
            <button disabled={busy} onClick={() => run(groups.error.map((r) => r.uid).join('\n'), true)}>
              <RotateCw size={14} /> {t('uid.recheck')}
            </button>
          )}
          <button disabled={results.length === 0} onClick={() => downloadCsv(results)}>
            <Download size={14} /> {t('uid.export')}
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12, marginTop: 4 }}>
          {COLUMNS.map((c) => {
            const list = groups[c.status]
            return (
              <div key={c.status} className="panel" style={{ padding: 12, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ width: 9, height: 9, borderRadius: '50%', background: c.color }} />
                  <strong style={{ color: c.color }}>{c.label}</strong>
                  <span className="muted">{list.length}</span>
                  <span className="spacer" />
                  <button className="small ghost" disabled={list.length === 0} onClick={() => copy(list)} title={t('uid.copy')}>
                    <Copy size={13} /> {t('uid.copy')}
                  </button>
                </div>
                <div
                  style={{
                    fontFamily: 'ui-monospace, Consolas, monospace',
                    fontSize: 13,
                    height: 320,
                    overflow: 'auto',
                    userSelect: 'text'
                  }}
                >
                  {list.length === 0 ? (
                    <span className="muted">{t('uid.empty')}</span>
                  ) : (
                    list.map((r) => (
                      <div key={r.uid} title={r.detail || undefined} style={{ padding: '2px 0' }}>
                        {r.uid}
                        {c.status === 'error' && r.detail && <span className="muted"> — {r.detail}</span>}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}
