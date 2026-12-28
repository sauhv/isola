'use client'

import { Pause, Play, Square } from 'lucide-react'
import type { Profile, SyncState } from '../../../shared/types'
import { useI18n } from '../../lib/i18n'
import { call, isola } from '../../lib/isola'
import { toast } from '../../lib/toast'

/** Thanh điều khiển hiện trong lúc đang đồng bộ thao tác. */
export default function SyncBar({ state, nameOf }: { state: SyncState; nameOf: (id: string) => string }) {
  const { t } = useI18n()
  const run = (p: Promise<unknown>) => p.catch((e) => toast((e as Error).message, 'error'))
  const missed = state.followers.filter((f) => f.missed > 0)

  return (
    <div className="sync-bar">
      <div className="row-line">
        <strong>{state.paused ? t('sync.paused') : t('sync.running')}</strong>
        <span className="clip">{t('sync.summary', { name: nameOf(state.leaderId), n: state.followers.length })}</span>
        <div className="spacer" />
        <button className="small" title="Ctrl+Alt+P" onClick={() => run(call(isola().sync.setPaused(!state.paused)))}>
          {state.paused ? <Play size={13} /> : <Pause size={13} />} {state.paused ? t('sync.resume') : t('sync.pause')}
        </button>
        <button className="small danger-solid" onClick={() => run(call(isola().sync.stop()))}>
          <Square size={12} fill="currentColor" /> {t('sync.stop')}
        </button>
      </div>
      {missed.map((f) => (
        <div key={f.id} className="small-text sync-miss">
          {t('sync.missed', { name: nameOf(f.id), n: f.missed })}
          {f.lastError && ` ${t(`sync.err.${f.lastError.reason}`)}${f.lastError.target ? ` (${f.lastError.target})` : ''}`}
        </div>
      ))}
    </div>
  )
}
