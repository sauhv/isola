'use client'

import { useState } from 'react'
import type { Profile } from '../../../shared/types'
import { useI18n } from '../../lib/i18n'
import { call, isola } from '../../lib/isola'

interface Props {
  /** Các profile đang chạy đã chọn (ít nhất 2). */
  profiles: Profile[]
  onClose: () => void
}

export default function SyncDialog({ profiles, onClose }: Props) {
  const { t } = useI18n()
  const [leaderId, setLeaderId] = useState(profiles[0].id)
  const [arrange, setArrange] = useState(true)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function start() {
    setStarting(true)
    setError(null)
    try {
      const followers = profiles.map((p) => p.id).filter((id) => id !== leaderId)
      if (arrange) await call(isola().profiles.arrangeWindows([leaderId, ...followers]))
      await call(isola().sync.start(leaderId, followers))
      onClose()
    } catch (e) {
      setError((e as Error).message)
      setStarting(false)
    }
  }

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" style={{ width: 480 }}>
        <h2>{t('sync.title', { n: profiles.length })}</h2>
        <div className="form">
          <label className="field">
            <span>{t('sync.leader')}</span>
            <select value={leaderId} onChange={(e) => setLeaderId(e.target.value)} autoFocus>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  #{p.serial} {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={arrange} onChange={(e) => setArrange(e.target.checked)} />
            {t('sync.arrange')}
          </label>
          <div className="muted small-text">{t('sync.note')}</div>
          <div className="muted small-text">{t('sync.limits')}</div>
          {error && <div className="error-bar">{error}</div>}
        </div>
        <div className="dialog-actions">
          <button onClick={onClose}>{t('common.cancel')}</button>
          <button className="primary" disabled={starting} onClick={start}>
            {t('sync.start')}
          </button>
        </div>
      </div>
    </div>
  )
}
