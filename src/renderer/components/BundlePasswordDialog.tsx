'use client'

import { Loader2 } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { useI18n } from '../lib/i18n'

const MIN_LENGTH = 8

interface Props {
  mode: 'export' | 'import'
  /** Số profile (xuất) hoặc tên file (nhập), hiển thị ở phần mô tả. */
  subject: string | number
  onClose: () => void
  /** Ném lỗi thì hộp thoại giữ nguyên và hiện lỗi để thử lại. */
  onSubmit: (password: string) => Promise<void>
}

export default function BundlePasswordDialog({ mode, subject, onClose, onSubmit }: Props) {
  const { t } = useI18n()
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const exporting = mode === 'export'

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (exporting && password.length < MIN_LENGTH) return setError(t('bp.tooShort', { n: MIN_LENGTH }))
    if (exporting && password !== repeat) return setError(t('bp.mismatch'))
    setBusy(true)
    setError(null)
    try {
      await onSubmit(password)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="dialog" style={{ width: 'min(480px, calc(100vw - 32px))' }} onSubmit={submit}>
        <h2>{t(exporting ? 'bp.exportTitle' : 'bp.importTitle')}</h2>
        {error && <div className="error-bar">{error}</div>}
        <div className="form">
          <div className="hint" style={{ wordBreak: 'break-word' }}>
            {exporting ? t('bp.exportNote', { n: subject }) : t('bp.importNote', { file: subject })}
          </div>
          <label className="field">
            <span>{t('bp.password')}</span>
            <input
              type="password"
              autoFocus
              autoComplete="off"
              maxLength={200}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {exporting && (
            <label className="field">
              <span>{t('bp.repeat')}</span>
              <input
                type="password"
                autoComplete="off"
                maxLength={200}
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
              />
            </label>
          )}
        </div>
        <div className="dialog-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="primary" disabled={busy || !password}>
            {busy && <Loader2 size={14} className="spin" />} {t(exporting ? 'bp.export' : 'pt.import')}
          </button>
        </div>
      </form>
    </div>
  )
}
