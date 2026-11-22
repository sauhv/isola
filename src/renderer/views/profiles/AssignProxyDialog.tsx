'use client'

import { useEffect, useState } from 'react'
import type { Profile, Proxy } from '../../../shared/types'
import { runBatch } from '../../lib/batch'
import { useI18n } from '../../lib/i18n'
import { call, isola } from '../../lib/isola'

interface Props {
  profiles: Profile[]
  onClose: () => void
  /** err: tóm tắt lỗi nếu có profile không gán được. */
  onDone: (err: string | null) => void
}

type Mode = 'single' | 'roundRobin' | 'none'

export default function AssignProxyDialog({ profiles, onClose, onDone }: Props) {
  const { t } = useI18n()
  const [proxies, setProxies] = useState<Proxy[]>([])
  const [mode, setMode] = useState<Mode>('single')
  const [proxyId, setProxyId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    call(isola().proxies.list())
      .then((list) => {
        setProxies(list)
        if (list.length) setProxyId(list[0].id)
      })
      .catch((e) => setError((e as Error).message))
  }, [])

  // Đổi proxy khi profile đang chạy bị cấm (giống form) nên bỏ qua các profile đang chạy.
  const targets = profiles.filter((p) => p.status !== 'running')
  const runningCount = profiles.length - targets.length

  async function save() {
    setError(null)
    if (mode !== 'none' && proxies.length === 0) return setError(t('assign.noProxy'))
    if (targets.length === 0) return onDone(null)
    setSaving(true)
    let i = 0
    const err = await runBatch(
      targets,
      (p) => p.name,
      (p) => {
        const patch =
          mode === 'none'
            ? { proxyId: null, lab: true }
            : mode === 'single'
              ? { proxyId, lab: false }
              : { proxyId: proxies[i++ % proxies.length].id, lab: false }
        return call(isola().profiles.update(p.id, patch))
      }
    )
    onDone(err)
  }

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" style={{ width: 460 }}>
        <h2>{t('assign.title', { n: profiles.length })}</h2>
        {error && <div className="error-bar">{error}</div>}
        <div className="form">
          <label className="field">
            <span>{t('assign.mode')}</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as Mode)} autoFocus>
              <option value="single">{t('assign.modeSingle')}</option>
              <option value="roundRobin">{t('assign.modeRR')}</option>
              <option value="none">{t('assign.modeNone')}</option>
            </select>
          </label>

          {mode === 'single' && (
            <label className="field">
              <span>{t('assign.pickProxy')}</span>
              <select value={proxyId} onChange={(e) => setProxyId(e.target.value)} disabled={proxies.length === 0}>
                {proxies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} · {p.type}
                    {p.lastCheck && !p.lastCheck.error ? ` · ${p.lastCheck.ip ?? ''} ${p.lastCheck.country ?? ''}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}

          {mode === 'roundRobin' && (
            <div className="note">
              {t('assign.rrInfo', { m: proxies.length, n: targets.length })}
              {proxies.length > 0 && proxies.length < targets.length && (
                <div className="muted small-text" style={{ marginTop: 4 }}>
                  {t('assign.rrWarn')}
                </div>
              )}
            </div>
          )}

          {runningCount > 0 && <span className="hint">{t('assign.runningSkip', { n: runningCount })}</span>}
        </div>
        <div className="dialog-actions">
          <button onClick={onClose}>{t('common.cancel')}</button>
          <button className="primary" disabled={saving || (mode !== 'none' && proxies.length === 0)} onClick={save}>
            {t('assign.action')}
          </button>
        </div>
      </div>
    </div>
  )
}
