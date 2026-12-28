'use client'

import type { ImportOutcome, ProfileImportResult } from '../../shared/types'
import { D, useI18n } from '../lib/i18n'
import { errorText } from '../lib/isola'

const OUTCOMES: ImportOutcome[] = ['updated', 'created', 'skipped', 'failed']

export default function ImportResultDialog({ result, onClose }: { result: ProfileImportResult; onClose: () => void }) {
  const { t } = useI18n()
  const count = (o: ImportOutcome) => result.items.filter((i) => i.outcome === o).length
  // Mục lỗi và mục có ghi chú lên đầu để không bị chìm trong danh sách dài.
  const rank = (i: ProfileImportResult['items'][number]) => (i.outcome === 'failed' ? 0 : i.notes.length ? 1 : 2)
  const items = [...result.items].sort((a, b) => rank(a) - rank(b))
  const noteText = (note: string) => (D[`ir.note.${note}`] ? t(`ir.note.${note}`) : errorText(note))

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" style={{ width: 'min(720px, calc(100vw - 32px))' }}>
        <h2>{t('ir.resultTitle')}</h2>
        <div style={{ marginBottom: 12 }}>
          {OUTCOMES.filter(count)
            .map((o) => `${t(`ir.out.${o}`)}: ${count(o)}`)
            .join(' · ') || t('ir.empty')}
        </div>
        {items.length > 0 && (
          <div className="table-wrap" style={{ maxHeight: '55vh' }}>
            <table>
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>{t('ir.outcome')}</th>
                  <th>{t('ir.notes')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i, k) => (
                  <tr key={k}>
                    <td className="wrap">{i.name}</td>
                    <td style={i.outcome === 'failed' ? { color: '#ffb3b0' } : undefined}>{t(`ir.out.${i.outcome}`)}</td>
                    <td className="wrap">
                      {i.notes.map((n) => (
                        <div key={n}>{noteText(n)}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="dialog-actions">
          <button className="primary" autoFocus onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  )
}
