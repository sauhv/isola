'use client'

import { useState } from 'react'
import type { ImportAction, ImportConflict, ImportStep, ProfileImportResult } from '../../shared/types'
import BundlePasswordDialog from '../components/BundlePasswordDialog'
import ImportResultDialog from '../components/ImportResultDialog'
import ImportReviewDialog from '../components/ImportReviewDialog'
import { useI18n } from './i18n'
import { call, isola } from './isola'
import { toast } from './toast'

type Pending =
  | { mode: 'export'; ids: string[] }
  | { mode: 'import'; fileName: string }
  | { mode: 'review'; conflicts: ImportConflict[]; newCount: number }
  | { mode: 'result'; result: ProfileImportResult }

/** Luồng xuất/nhập file .isola dùng chung cho trang Profile và Cài đặt. Đặt `dialog` vào cây render. */
export function useProfileTransfer(onImported?: () => unknown) {
  const { t } = useI18n()
  const [pending, setPending] = useState<Pending | null>(null)
  const [importing, setImporting] = useState(false)

  function showStep(step: ImportStep) {
    if (step.kind === 'password') setPending({ mode: 'import', fileName: step.fileName })
    else if (step.kind === 'review') setPending({ mode: 'review', conflicts: step.conflicts, newCount: step.newCount })
    else {
      setPending({ mode: 'result', result: step.result })
      onImported?.()
    }
  }

  async function startImport() {
    setImporting(true)
    try {
      const step = await call(isola().profiles.importProfiles())
      if (step) showStep(step)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setImporting(false)
    }
  }

  async function submitExport(ids: string[], password: string) {
    const r = await call(isola().profiles.exportProfiles(ids, password))
    if (!r.saved) return // hủy chọn nơi lưu: giữ hộp thoại để thử lại
    setPending(null)
    if (r.withoutCookies) toast(t('pt.exportedNoCookies', { n: r.count, m: r.withoutCookies }), 'info')
    else toast(t('pt.exportedProfiles', { n: r.count }), 'success')
  }

  const submitPassword = async (password: string) => showStep(await call(isola().profiles.importEncrypted(password)))
  const submitReview = async (actions: Record<number, ImportAction>) =>
    showStep({ kind: 'done', result: await call(isola().profiles.importResolve(actions)) })

  function cancelImport() {
    setPending(null)
    // Bỏ dữ liệu file đang giữ ở main (có cookie đã giải mã).
    void isola().profiles.importCancel()
  }

  function render() {
    switch (pending?.mode) {
      case 'export':
        return (
          <BundlePasswordDialog
            key="export"
            mode="export"
            subject={pending.ids.length}
            onClose={() => setPending(null)}
            onSubmit={(pw) => submitExport(pending.ids, pw)}
          />
        )
      case 'import':
        return (
          <BundlePasswordDialog
            key="import"
            mode="import"
            subject={pending.fileName}
            onClose={cancelImport}
            onSubmit={submitPassword}
          />
        )
      case 'review':
        return (
          <ImportReviewDialog
            conflicts={pending.conflicts}
            newCount={pending.newCount}
            onClose={cancelImport}
            onSubmit={submitReview}
          />
        )
      case 'result':
        return <ImportResultDialog result={pending.result} onClose={() => setPending(null)} />
      default:
        return null
    }
  }

  return {
    startExport: (ids: string[]) => setPending({ mode: 'export', ids }),
    startImport,
    importing,
    dialog: render()
  }
}
