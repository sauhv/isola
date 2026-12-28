'use client'

import { Download, FolderOpen, RefreshCw, Save, Upload } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { SettingsInfo, UpdateStatus } from '../../shared/types'
import LangSwitcher from '../components/LangSwitcher'
import { formatBytes, formatDate } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { call, isola } from '../lib/isola'
import { toast } from '../lib/toast'
import { useProfileTransfer } from '../lib/useProfileTransfer'

export default function SettingsPage() {
  const { t } = useI18n()
  const [info, setInfo] = useState<SettingsInfo | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const transfer = useProfileTransfer()
  const [upd, setUpd] = useState<UpdateStatus | null>(null)

  const reload = useCallback(async () => {
    try {
      setInfo(await call(isola().settings.info()))
    } catch {
      /* bỏ qua */
    }
  }, [])
  useEffect(() => {
    reload()
  }, [reload])

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key)
    try {
      await fn()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  const backupNow = () =>
    run('backup', async () => {
      const r = await call(isola().settings.backupNow())
      setInfo((i) => (i ? { ...i, backups: r.backups } : i))
      toast(t('set.backupDone'), 'success')
    })
  const checkUpdate = () =>
    run('update', async () => {
      const r = await call(isola().settings.checkUpdate())
      setUpd(r)
    })
  const exportAll = () =>
    run('exportAll', async () => {
      const list = await call(isola().profiles.list())
      if (list.length === 0) return toast(t('set.noProfiles'), 'info')
      transfer.startExport(list.map((p) => p.id))
    })

  const saveMaxRunning = (input: HTMLInputElement) => {
    if (!info) return
    const n = Math.min(500, Math.max(1, Math.round(Number(input.value)) || info.maxRunning))
    input.value = String(n)
    if (n === info.maxRunning) return
    run('maxRunning', async () => {
      await call(isola().settings.setMaxRunning(n))
      setInfo((i) => (i ? { ...i, maxRunning: n } : i))
    })
  }

  const updText: Record<UpdateStatus, string> = {
    dev: t('set.updDev'),
    available: t('set.updAvailable'),
    latest: t('set.updLatest'),
    error: t('set.updError')
  }

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">{t('set.title')}</h1>
      </div>

      <div className="panel" style={{ maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 18 }}>
        {/* Ngôn ngữ */}
        <section>
          <h3 className="set-h">{t('set.language')}</h3>
          <LangSwitcher />
        </section>

        {/* Phiên bản & cập nhật */}
        <section>
          <h3 className="set-h">{t('set.version')}</h3>
          <div className="row-line">
            <span className="mono">Isola v{info?.version ?? '…'}</span>
            <button className="small" disabled={busy === 'update'} onClick={checkUpdate}>
              <RefreshCw size={14} /> {t('set.checkUpdate')}
            </button>
            {upd && <span className="muted">{updText[upd]}</span>}
          </div>
          {info?.pendingUpdate && (
            <div className="row-line" style={{ marginTop: 8 }}>
              <button className="small primary" disabled={busy === 'install'} onClick={() => run('install', () => call(isola().settings.installUpdate()))}>
                {t('set.installPending', { v: info.pendingUpdate })}
              </button>
            </div>
          )}
        </section>

        {/* Dữ liệu & sao lưu */}
        <section>
          <h3 className="set-h">{t('set.data')}</h3>
          <div className="row-line">
            <span className="mono muted" style={{ wordBreak: 'break-all', flex: 1 }}>
              {info?.dataRoot ?? '…'}
            </span>
            <button className="small" onClick={() => call(isola().settings.openDataFolder())}>
              <FolderOpen size={14} /> {t('set.openFolder')}
            </button>
          </div>
          <div className="row-line" style={{ marginTop: 8 }}>
            <button className="small primary" disabled={busy === 'backup'} onClick={backupNow}>
              <Save size={14} /> {t('set.backupNow')}
            </button>
            <button className="small" onClick={() => call(isola().settings.openBackupsFolder())}>
              <FolderOpen size={14} /> {t('set.openBackups')}
            </button>
            <span className="muted">{t('set.backupCount', { n: info?.backups.length ?? 0 })}</span>
          </div>
          {info && info.backups.length > 0 && (
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
              {t('set.backupLatest')}: <span className="mono">{formatDate(info.backups[0].at)}</span> ·{' '}
              {formatBytes(info.backups[0].size)}
            </div>
          )}
        </section>

        {/* Trình duyệt profile */}
        <section>
          <h3 className="set-h">{t('set.browser')}</h3>
          <label className="row-line">
            {t('set.maxRunning')}
            <input
              key={info ? 'ready' : 'loading'}
              type="number"
              min={1}
              max={500}
              style={{ width: 90 }}
              disabled={!info}
              defaultValue={info?.maxRunning}
              onBlur={(e) => saveMaxRunning(e.currentTarget)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          </label>
          <div className="muted" style={{ fontSize: 12, marginTop: 4, marginBottom: 12 }}>
            {t('set.maxRunningNote')}
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={!!info?.clearCacheOnClose}
              onChange={(e) => {
                const on = e.target.checked
                setInfo((i) => (i ? { ...i, clearCacheOnClose: on } : i))
                run('clearCache', () => call(isola().settings.setClearCacheOnClose(on)))
              }}
            />
            {t('set.clearCache')}
          </label>
          <div className="muted" style={{ fontSize: 12, marginTop: 4, marginBottom: 12 }}>
            {t('set.clearCacheNote')}
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={!!info?.labelWindows}
              onChange={(e) => {
                const on = e.target.checked
                setInfo((i) => (i ? { ...i, labelWindows: on } : i))
                run('label', () => call(isola().settings.setLabelWindows(on)))
              }}
            />
            {t('set.labelWindows')}
          </label>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            {t('set.labelWindowsNote')}
          </div>
          <label className="checkbox" style={{ marginTop: 12 }}>
            <input
              type="checkbox"
              checked={!!info?.isolateExtId}
              onChange={(e) => {
                const on = e.target.checked
                if (on && !confirm(t('set.isolateExtConfirm'))) return
                setInfo((i) => (i ? { ...i, isolateExtId: on } : i))
                run('isolateExt', () => call(isola().settings.setIsolateExtId(on)))
              }}
            />
            {t('set.isolateExt')}
          </label>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            {t('set.isolateExtNote')}
          </div>
        </section>

        {/* Nhập / xuất toàn bộ */}
        <section>
          <h3 className="set-h">{t('set.transfer')}</h3>
          <div className="row-line">
            <button className="small" disabled={busy === 'exportAll'} onClick={exportAll}>
              <Upload size={14} /> {t('set.exportAll')}
            </button>
            <button className="small" disabled={transfer.importing} onClick={transfer.startImport}>
              <Download size={14} /> {t('pt.import')}
            </button>
          </div>
        </section>
      </div>
      {transfer.dialog}
    </>
  )
}
