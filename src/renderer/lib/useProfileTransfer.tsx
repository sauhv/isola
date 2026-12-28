'use client'

import { useState } from 'react'
import type { ProfileImportResult } from '../../shared/types'
import BundlePasswordDialog from '../components/BundlePasswordDialog'
import { useI18n } from './i18n'
import { call, isola } from './isola'
import { toast } from './toast'

type Pending = { mode: 'export'; ids: string[] } | { mode: 'import'; fileName: string }

/** Luồng xuất/nhập file .isola dùng chung cho trang Profile và Cài đặt. Đặt `dialog` vào cây render. */
export function useProfileTransfer(onImported?: () => unknown) {
  const { t } = useI18n()
  const [pending, setPending] = useState<Pending | null>(null)
  const [importing, setImporting] = useState(false)

  function finishImport(r: ProfileImportResult) {
    const w = r.warnings.length
    toast(w ? t('pt.importedWarn', { n: r.imported, w }) : t('pt.imported', { n: r.imported }), w ? 'info' : 'success')
    onImported?.()
  }

  async function startImport() {
    setImporting(true)
    try {
      const r = await call(isola().profiles.importProfiles())
      if (!r) return
      if ('passwordRequired' in r) setPending({ mode: 'import', fileName: r.fileName })
      else finishImport(r)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setImporting(false)
    }
  }

  async function submit(password: string) {
    if (!pending) return
    if (pending.mode === 'import') {
      const r = await call(isola().profiles.importEncrypted(password))
      setPending(null)
      finishImport(r)
      return
    }
    const r = await call(isola().profiles.exportProfiles(pending.ids, password))
    if (!r.saved) return // hủy chọn nơi lưu: giữ hộp thoại để thử lại
    setPending(null)
    if (r.withoutCookies) toast(t('pt.exportedNoCookies', { n: r.count, m: r.withoutCookies }), 'info')
    else toast(t('pt.exportedProfiles', { n: r.count }), 'success')
  }

  return {
    startExport: (ids: string[]) => setPending({ mode: 'export', ids }),
    startImport,
    importing,
    dialog: pending && (
      <BundlePasswordDialog
        mode={pending.mode}
        subject={pending.mode === 'export' ? pending.ids.length : pending.fileName}
        onClose={() => setPending(null)}
        onSubmit={submit}
      />
    )
  }
}
