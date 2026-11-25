'use client'

import { ChevronLeft, ChevronRight, Cpu, Globe, History, LayoutList, Plus, Puzzle, Settings, UserCheck } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import LangSwitcher from './components/LangSwitcher'
import ToastHost from './components/ToastHost'
import { useI18n } from './lib/i18n'
import { call, isola } from './lib/isola'
import ActivityPage from './views/ActivityPage'
import ExtensionsPage from './views/ExtensionsPage'
import KernelsPage from './views/KernelsPage'
import ProfilesPage from './views/ProfilesPage'
import ProxiesPage from './views/ProxiesPage'
import SettingsPage from './views/SettingsPage'
import UidCheckPage from './views/UidCheckPage'

// Các màn nằm trong src/renderer/views (không dùng tên `pages` vì Next.js coi đó là Pages Router).
export type Page = 'profiles' | 'proxies' | 'extensions' | 'kernels' | 'activity' | 'settings' | 'uidcheck'

// Nhãn điều hướng là thuật ngữ giữ nguyên ở cả hai ngôn ngữ.
const NAV: { id: Page; label: string; icon: ReactNode }[] = [
  { id: 'profiles', label: 'Profile', icon: <LayoutList size={18} /> },
  { id: 'proxies', label: 'Proxy', icon: <Globe size={18} /> },
  { id: 'extensions', label: 'Extension', icon: <Puzzle size={18} /> },
  { id: 'uidcheck', label: 'Check via', icon: <UserCheck size={18} /> }
]

export default function App() {
  const { t } = useI18n()
  const [page, setPage] = useState<Page>('profiles')
  const [collapsed, setCollapsed] = useState(false)
  const [newProfileTick, setNewProfileTick] = useState(0)
  const [stats, setStats] = useState({ total: 0, running: 0 })
  const [version, setVersion] = useState('')

  useEffect(() => {
    call(isola().appVersion())
      .then(setVersion)
      .catch(() => {})
  }, [])

  const refreshStats = useCallback(() => {
    call(isola().profiles.list())
      .then((list) => setStats({ total: list.length, running: list.filter((p) => p.status === 'running').length }))
      .catch(() => {})
  }, [])

  useEffect(() => {
    refreshStats()
    return isola().onProfileStatus(refreshStats)
  }, [refreshStats])

  const navItem = (id: Page, label: string, icon: ReactNode) => (
    <button
      key={id}
      className={`nav-item${page === id ? ' active' : ''}`}
      onClick={() => setPage(id)}
      title={collapsed ? label : undefined}
    >
      {icon}
      <span className="label">{label}</span>
    </button>
  )

  return (
    <div className="shell">
      <nav className={`sidebar${collapsed ? ' collapsed' : ''}`}>
        <div className="brand">
          {collapsed ? (
            <span className="brand-mark">
              <img src="/brand-icon.webp" width={40} height={40} alt="Isola" style={{ objectFit: 'contain' }} />
            </span>
          ) : (
            <img src="/brand-logo.webp" alt="Isola" style={{ width: '100%', height: 'auto' }} />
          )}
        </div>
        <button
          className="collapse-btn"
          onClick={() => setCollapsed((c) => !c)}
          title={collapsed ? t('app.expand') : t('app.collapse')}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>

        <button
          className="primary new-profile-btn"
          title={t('app.create')}
          onClick={() => {
            setPage('profiles')
            setNewProfileTick((t) => t + 1)
          }}
        >
          <Plus size={18} />
          <span className="label">{t('app.create')}</span>
        </button>

        {NAV.map((n) => navItem(n.id, n.label, n.icon))}

        <div className="nav-section">{t('app.system')}</div>
        {navItem('kernels', 'Kernel', <Cpu size={18} />)}
        {navItem('activity', t('act.nav'), <History size={18} />)}
        {navItem('settings', t('set.nav'), <Settings size={18} />)}

        <div style={{ marginTop: 'auto' }}>
          {collapsed ? <LangSwitcher collapsed /> : <LangSwitcher />}
          <div className="sidebar-foot" style={{ marginTop: 0 }}>
            <div className="row">
              <span>{t('app.stat.profiles')}</span>
              <span>{stats.total}</span>
            </div>
            <div className="row">
              <span>{t('app.stat.running')}</span>
              <span style={{ color: stats.running ? 'var(--ok)' : undefined }}>{stats.running}</span>
            </div>
            <div className="row">
              <span>{t('app.stat.fpmode')}</span>
              <span className="tag" style={{ margin: 0 }}>
                compat
              </span>
            </div>
          </div>
          {version && (
            <div className="app-version" title={`Isola ${version}`}>
              {collapsed ? `v${version}` : `Isola v${version}`}
            </div>
          )}
        </div>
      </nav>

      <main className="main">
        {page === 'profiles' && <ProfilesPage newProfileTick={newProfileTick} onNavigate={setPage} />}
        {page === 'proxies' && <ProxiesPage />}
        {page === 'extensions' && <ExtensionsPage />}
        {page === 'kernels' && <KernelsPage />}
        {page === 'activity' && <ActivityPage />}
        {page === 'settings' && <SettingsPage />}
        {page === 'uidcheck' && <UidCheckPage />}
      </main>
      <ToastHost />
    </div>
  )
}
