'use client'

import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import type { ImportAction, ImportConflict } from '../../shared/types'
import { formatDate } from '../lib/format'
import { useI18n } from '../lib/i18n'

interface Props {
  conflicts: ImportConflict[]
  /** Số profile trong file chưa có trên máy, sẽ được tạo mới. */
  newCount: number
  onClose: () => void
  onSubmit: (actions: Record<number, ImportAction>) => Promise<void>
}

/** Trùng chắc chắn (theo mã), không có gì đáng ngại: chọn sẵn "Cập nhật". Còn lại để người dùng tự quyết. */
const isSafe = (c: ImportConflict) => c.matchedBy === 'id' && !c.localNewer && !c.running && !c.archived

export default function ImportReviewDialog({ conflicts, newCount, onClose, onSubmit }: Props) {
  const { t } = useI18n()
  const [actions, setActions] = useState<Record<number, ImportAction>>(() =>
    Object.fromEntries(conflicts.filter(isSafe).map((c) => [c.index, 'update' as const]))
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const missing = conflicts.filter((c) => !actions[c.index]).length

  const setAll = (action: ImportAction) =>
    setActions((prev) => {
      const next = { ...prev }
      // "Cập nhật" hàng loạt không đụng mục có cảnh báo, tránh ghi đè cookie mới bằng cookie cũ.
      for (const c of conflicts) if (action !== 'update' || isSafe(c)) next[c.index] = action
      return next
    })

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      await onSubmit(actions)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="backdrop">
      <div className="dialog" role="dialog" aria-modal="true" style={{ width: 'min(860px, calc(100vw - 32px))' }}>
        <h2>{t('ir.reviewTitle', { n: conflicts.length })}</h2>
        {error && <div className="error-bar">{error}</div>}
        <div className="hint">{t('ir.reviewNote')}</div>
        {newCount > 0 && <div className="hint">{t('ir.newCount', { n: newCount })}</div>}
        <div className="row-line" style={{ margin: '12px 0' }}>
          <button className="small" disabled={busy} onClick={() => setAll('update')}>
            {t('ir.allUpdate')}
          </button>
          <button className="small" disabled={busy} onClick={() => setAll('skip')}>
            {t('ir.allSkip')}
          </button>
          <button className="small" disabled={busy} onClick={() => setAll('create')}>
            {t('ir.allCreate')}
          </button>
        </div>
        <div className="table-wrap" style={{ maxHeight: '48vh' }}>
          <table>
            <thead>
              <tr>
                <th>Profile</th>
                <th>{t('ir.lastUsed')}</th>
                <th>{t('ir.action')}</th>
              </tr>
            </thead>
            <tbody>
              {conflicts.map((c) => (
                <tr key={c.index}>
                  <td className="wrap">
                    <div>{c.name}</div>
                    <div className="hint">
                      {t('ir.matches', { serial: c.targetSerial, name: c.targetName })}
                    </div>
                    {c.matchedBy === 'name' && <Warn text={t('ir.byName')} />}
                    {c.localNewer && <Warn text={t('ir.localNewer')} />}
                    {c.running && <Warn text={t('ir.running')} />}
                    {c.archived && <Warn text={t('ir.archived')} />}
                    {!c.hasCookies && <div className="hint">{t('ir.noCookies')}</div>}
                  </td>
                  <td>
                    <div>
                      {t('ir.local')}: {formatDate(c.localUsedAt) || t('ir.never')}
                    </div>
                    <div>
                      {t('ir.file')}: {formatDate(c.fileUsedAt) || t('ir.never')}
                    </div>
                  </td>
                  <td>
                    <select
                      aria-label={`${t('ir.action')}: ${c.name}`}
                      disabled={busy}
                      value={actions[c.index] ?? ''}
                      onChange={(e) => setActions((a) => ({ ...a, [c.index]: e.target.value as ImportAction }))}
                    >
                      <option value="" disabled>
                        {t('ir.choose')}
                      </option>
                      <option value="update" disabled={c.running}>
                        {t('ir.update')}
                      </option>
                      <option value="skip">{t('ir.skip')}</option>
                      <option value="create">{t('ir.create')}</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="dialog-actions" style={{ alignItems: 'center' }}>
          {missing > 0 && <span className="muted">{t('ir.missing', { n: missing })}</span>}
          <button disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="primary" disabled={busy || missing > 0} onClick={submit}>
            {busy && <Loader2 size={14} className="spin" />} {t('pt.import')}
          </button>
        </div>
      </div>
    </div>
  )
}

function Warn({ text }: { text: string }) {
  return <div style={{ fontSize: 12, color: '#f0b95a' }}>⚠ {text}</div>
}
