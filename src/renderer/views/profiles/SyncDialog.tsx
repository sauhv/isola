'use client'

import { useEffect, useState } from 'react'
import type { Profile, SyncCheck } from '../../../shared/types'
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
  const [openTabs, setOpenTabs] = useState(true)
  const [closeTabs, setCloseTabs] = useState(false)
  const [checks, setChecks] = useState<SyncCheck[] | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    call(isola().sync.check(profiles.map((p) => p.id)))
      .then(setChecks)
      .catch((e) => setError((e as Error).message))
  }, [profiles])

  const main = checks?.find((c) => c.id === leaderId)
  const others = main ? checks!.filter((c) => c.id !== leaderId) : []
  const nameOf = (id: string) => {
    const p = profiles.find((x) => x.id === id)!
    return `#${p.serial} ${p.name}`
  }
  /** "#5 shop (155), #2 abc (155)"; rỗng nếu không có cửa sổ nào khác. */
  const list = (differs: (c: SyncCheck) => boolean, detail: (c: SyncCheck) => string | number) =>
    others.filter(differs).map((c) => `${nameOf(c.id)} (${detail(c)})`).join(', ')
  const chrome = list((c) => c.chrome !== main!.chrome, (c) => c.chrome)
  const lang = list((c) => c.language !== main!.language, (c) => c.language)
  const missing = list((c) => c.tabs < main!.tabs, (c) => `+${main!.tabs - c.tabs}`)
  const extra = list((c) => c.tabs > main!.tabs, (c) => `-${c.tabs - main!.tabs}`)

  async function start() {
    setStarting(true)
    setError(null)
    try {
      const followers = profiles.map((p) => p.id).filter((id) => id !== leaderId)
      // Khác kích thước thì trang dựng khác nhau, nên luôn đưa về cùng cỡ.
      if (arrange) await call(isola().profiles.arrangeWindows([leaderId, ...followers]))
      else await call(isola().sync.matchSize([leaderId, ...followers]))
      await call(isola().sync.start(leaderId, followers, { openTabs: openTabs && !!missing, closeTabs: closeTabs && !!extra }))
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
          {missing && (
            <label className="checkbox">
              <input type="checkbox" checked={openTabs} onChange={(e) => setOpenTabs(e.target.checked)} />
              <span>{t('sync.openTabs', { list: missing })}</span>
            </label>
          )}
          {extra && (
            <label className="checkbox">
              <input type="checkbox" checked={closeTabs} onChange={(e) => setCloseTabs(e.target.checked)} />
              <span>{t('sync.closeTabs', { list: extra })}</span>
            </label>
          )}
          {chrome && <div className="sync-warn">{t('sync.warnChrome', { v: main!.chrome, list: chrome })}</div>}
          {lang && <div className="sync-warn">{t('sync.warnLang', { v: main!.language, list: lang })}</div>}
          {!checks && !error && <div className="muted small-text">{t('sync.checking')}</div>}
          {main && !chrome && !lang && <div className="muted small-text">{t('sync.checkOk')}</div>}
          <div className="muted small-text">{t('sync.note')}</div>
          <div className="muted small-text">{t('sync.limits')}</div>
          {error && <div className="error-bar">{error}</div>}
        </div>
        <div className="dialog-actions">
          <button onClick={onClose}>{t('common.cancel')}</button>
          <button className="primary" disabled={starting || !checks} onClick={start}>
            {t('sync.start')}
          </button>
        </div>
      </div>
    </div>
  )
}
