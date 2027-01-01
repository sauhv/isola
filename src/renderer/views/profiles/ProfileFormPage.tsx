'use client'

import { ArrowLeft, Cpu, Fingerprint, Globe, Layers, Loader2, Plus, RefreshCw, Shuffle, SlidersHorizontal, User } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  CatalogOption,
  Group,
  KernelInfo,
  Profile,
  ProfileFingerprint,
  Proxy,
  ProxyCheck,
  ProxyType,
  Seed
} from '../../../shared/types'
import { countryName } from '../../lib/format'
import { currentLang, D, useI18n } from '../../lib/i18n'
import { call, isola } from '../../lib/isola'
import { notYet } from '../../lib/toast'

interface Props {
  /** null = tạo mới. */
  profile: Profile | null
  onClose: () => void
  onSaved: () => void
}

type ProxyMode = 'saved' | 'new' | 'none'
type TabId = 'general' | 'proxy' | 'platform' | 'fingerprint' | 'advanced'

const TABS: { id: TabId; key: string }[] = [
  { id: 'general', key: 'pf.tabGeneral' },
  { id: 'proxy', key: 'Proxy' },
  { id: 'platform', key: 'pf.tabPlatform' },
  { id: 'fingerprint', key: 'Fingerprint' },
  { id: 'advanced', key: 'pf.tabAdvanced' }
]
const TAB_ORDER: TabId[] = TABS.map((t) => t.id)
const TAB_LABEL = (tb: { key: string }, t: (k: string) => string) => (tb.key.includes('.') ? t(tb.key) : tb.key)
const LANGUAGES = ['en-US', 'en-GB', 'vi-VN', 'de-DE', 'fr-FR', 'es-ES', 'pt-BR', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW', 'th-TH', 'id-ID', 'ru-RU', 'it-IT', 'nl-NL', 'pl-PL', 'tr-TR']
const languagesFor = (l: string) => [...new Set([l, l.split('-')[0], 'en-US', 'en'])]
const CPU_CORES = [2, 4, 6, 8, 12, 16, 24, 32]
const RAM_GB = [4, 8, 16, 32, 64]
const withCurrent = (opts: number[], cur: number | undefined) =>
  [...new Set([...(cur ? [cur] : []), ...opts])].sort((a, b) => a - b)

const splitLines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
const splitTags = (s: string) =>
  s
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

function checkText(c: ProxyCheck | null | undefined): string {
  const tr = (k: string) => { const e = D[k]; return e ? (currentLang === 'vi' ? e[0] : e[1]) : k }
  if (!c) return tr('pf.notChecked')
  if (c.error) return tr('px.errPrefix').split('{e}').join(c.error)
  return [c.ip, c.country && `${c.country} - ${countryName(c.country)}`, c.city, c.timezone, c.latencyMs != null && `${c.latencyMs} ms`]
    .filter(Boolean)
    .join(' · ')
}

export default function ProfileFormPage({ profile, onClose, onSaved }: Props) {
  const { t } = useI18n()
  const editing = !!profile

  // ---- dữ liệu nền ----
  const [groups, setGroups] = useState<Group[]>([])
  const [proxies, setProxies] = useState<Proxy[]>([])
  const [catalog, setCatalog] = useState<CatalogOption[]>([])
  const [kernels, setKernels] = useState<KernelInfo[]>([])

  // ---- thông tin chung ----
  const [name, setName] = useState(profile?.name ?? '')
  const [groupId, setGroupId] = useState(profile?.groupId ?? '')
  // platform/username: không còn ô nhập trên form, nhưng giữ giá trị cũ để lưu không làm mất dữ liệu profile.
  const [platform] = useState(profile?.platform ?? '')
  const [tags, setTags] = useState(profile?.tags.map((t) => t.name).join(', ') ?? '')
  const [startUrls, setStartUrls] = useState(profile?.startUrls.join('\n') ?? '')
  const [username] = useState(profile?.username ?? '')
  const [notes, setNotes] = useState(profile?.notes ?? '')
  const [cookies, setCookies] = useState('')
  const [launchArgs, setLaunchArgs] = useState(profile?.launchArgs ?? '')
  const [hwAccel, setHwAccel] = useState<'default' | 'off'>(profile?.hwAccel === 'off' ? 'off' : 'default')
  const [geoMode, setGeoMode] = useState<'auto' | 'custom' | 'block'>(profile?.geoMode ?? 'auto')
  const [geoLat, setGeoLat] = useState(profile?.geoLat != null ? String(profile.geoLat) : '')
  const [geoLng, setGeoLng] = useState(profile?.geoLng != null ? String(profile.geoLng) : '')
  const [webgpuMode, setWebgpuMode] = useState<'match' | 'real' | 'off'>(profile?.webgpuMode ?? 'match')

  // ---- cookie đã tự sao lưu (giống AdsPower) ----
  const [cookieBackup, setCookieBackup] = useState<{ count: number; updatedAt: string; json: string } | null>(null)
  const [cbShown, setCbShown] = useState(false)
  const [cbBusy, setCbBusy] = useState(false)
  const [cbCopied, setCbCopied] = useState(false)
  const [cbRestoreMsg, setCbRestoreMsg] = useState<string | null>(null)

  // ---- proxy ----
  const [proxyMode, setProxyMode] = useState<ProxyMode>(profile ? (profile.proxyId ? 'saved' : 'none') : 'none')
  const [proxyId, setProxyId] = useState(profile?.proxyId ?? '')
  const [lab, setLab] = useState(profile?.lab ?? false)
  const [draft, setDraft] = useState({ type: 'http' as ProxyType, host: '', port: '', username: '', password: '' })
  const [draftCheck, setDraftCheck] = useState<ProxyCheck | null>(null)
  const [checking, setChecking] = useState(false)

  // ---- fingerprint ----
  const [fp, setFp] = useState<ProfileFingerprint | null>(profile?.fingerprint ?? null)
  const [fpDirty, setFpDirty] = useState(false)
  const [fpBusy, setFpBusy] = useState(false)
  const [kernel, setKernel] = useState(profile?.kernel ?? '')

  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // ---- tab / scroll-spy ----
  const [activeTab, setActiveTab] = useState<TabId>('general')
  const bodyRef = useRef<HTMLDivElement>(null)
  const sectionRefs: Record<TabId, React.RefObject<HTMLElement | null>> = {
    general: useRef<HTMLElement>(null),
    proxy: useRef<HTMLElement>(null),
    platform: useRef<HTMLElement>(null),
    fingerprint: useRef<HTMLElement>(null),
    advanced: useRef<HTMLElement>(null)
  }

  function scrollTo(id: TabId) {
    setActiveTab(id)
    const c = bodyRef.current
    const el = sectionRefs[id].current
    if (!c || !el) return
    const top = el.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop - 8
    c.scrollTo({ top })
  }

  function onBodyScroll() {
    const c = bodyRef.current
    if (!c) return
    const threshold = c.getBoundingClientRect().top + 90
    let current: TabId = 'general'
    for (const id of TAB_ORDER) {
      const el = sectionRefs[id].current
      if (el && el.getBoundingClientRect().top <= threshold) current = id
    }
    setActiveTab(current)
  }

  useEffect(() => {
    Promise.all([
      call(isola().groups.list()),
      call(isola().proxies.list()),
      call(isola().fingerprints.catalog()),
      call(isola().kernels.list())
    ])
      .then(([g, p, c, k]) => {
        setGroups(g)
        setProxies(p)
        setCatalog(c)
        setKernels(k)
        setKernel((cur) => cur || k[0]?.id || '')
      })
      .catch((e) => setError(e.message))
    if (!profile?.fingerprint) newFingerprint(undefined, !!profile)
    if (profile) call(isola().profiles.cookieBackup(profile.id)).then(setCookieBackup).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function syncCookiesNow() {
    if (!profile) return
    setCbBusy(true)
    try {
      await call(isola().profiles.syncCookies(profile.id))
      setCookieBackup(await call(isola().profiles.cookieBackup(profile.id)))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setCbBusy(false)
    }
  }

  async function copyCookieBackup() {
    if (!cookieBackup) return
    try {
      await navigator.clipboard.writeText(cookieBackup.json)
      setCbCopied(true)
      setTimeout(() => setCbCopied(false), 1500)
    } catch {
      /* clipboard bị chặn: bỏ qua */
    }
  }

  async function restoreCookiesNow() {
    if (!profile || !cookieBackup) return
    setCbBusy(true)
    setCbRestoreMsg(null)
    try {
      const r = await call(isola().profiles.restoreCookies(profile.id))
      setCbRestoreMsg(t('pf.cookieRestoreOk', { n: r.count }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setCbBusy(false)
    }
  }

  // Không proxy thì bắt buộc là profile lab.
  const effectiveLab = proxyMode === 'none' ? true : lab
  const seed = fp?.seed ?? null
  const device = catalog.find((c) => c.id === fp?.catalogId)
  const savedProxy = proxies.find((p) => p.id === proxyId)
  const hostOs = catalog[0]?.os
  // Timezone máy host: lab thoát mạng bằng IP thật nên khớp theo đây (giống main process).
  const hostTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    } catch {
      return 'UTC'
    }
  }, [])

  async function newFingerprint(catalogId?: string, markDirty = true, kernelId?: string) {
    setFpBusy(true)
    try {
      const next = await call(
        isola().fingerprints.preview({ catalogId, kernel: (kernelId ?? kernel) || undefined, webrtc: seed?.webrtc, timezone: seed?.timezone, language: seed?.language })
      )
      setFp(next)
      if (markDirty) setFpDirty(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setFpBusy(false)
    }
  }

  // Nâng kernel: chỉ ở chế độ sửa, khi có kernel đã tải với major cao hơn kernel hiện tại.
  const curKernelMajor = kernels.find((k) => k.id === kernel)?.major ?? 0
  const upgradeTarget = editing
    ? kernels.filter((k) => k.installed && k.major > curKernelMajor).sort((a, b) => b.major - a.major)[0]
    : undefined

  async function upgradeKernelNow() {
    if (!profile || !upgradeTarget) return
    if (!confirm(t('pf.confirmUpgradeKernel'))) return
    setFpBusy(true)
    setError(null)
    try {
      const updated = await call(isola().profiles.upgradeKernel(profile.id, upgradeTarget.id))
      setKernel(updated.kernel)
      if (updated.fingerprint) {
        setFp(updated.fingerprint)
        setFpDirty(false)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setFpBusy(false)
    }
  }

  function patchSeed(patch: Partial<Seed>) {
    if (!fp) return
    setFp({ ...fp, seed: { ...fp.seed, ...patch } })
    setFpDirty(true)
  }

  async function testDraft() {
    setChecking(true)
    setDraftCheck(null)
    try {
      setDraftCheck(
        await call(
          isola().proxies.testDraft({
            type: draft.type,
            host: draft.host.trim(),
            port: Number(draft.port),
            username: draft.username || null,
            password: draft.password || null
          })
        )
      )
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setChecking(false)
    }
  }

  async function testSaved() {
    if (!proxyId) return
    setChecking(true)
    try {
      const updated = await call(isola().proxies.test(proxyId))
      setProxies((list) => list.map((p) => (p.id === updated.id ? updated : p)))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setChecking(false)
    }
  }

  async function save() {
    setError(null)
    if (!name.trim()) return setError(t('pf.errName'))
    if (!fp) return setError(t('pf.errNoFp'))
    if (proxyMode === 'saved' && !proxyId) return setError(t('pf.errPickProxy'))
    if (proxyMode === 'new' && (!draft.host.trim() || !draft.port)) return setError(t('pf.errNewProxy'))
    if (editing && fpDirty && !confirm(t('pf.confirmFp'))) return

    setSaving(true)
    try {
      let finalProxyId: string | null = proxyMode === 'saved' ? proxyId : null
      if (proxyMode === 'new') {
        const created = await call(
          isola().proxies.create({
            type: draft.type,
            host: draft.host.trim(),
            port: Number(draft.port),
            username: draft.username || null,
            password: draft.password || null
          })
        )
        finalProxyId = created.id
      }
      const fields = {
        name,
        groupId: groupId || null,
        proxyId: finalProxyId,
        platform: platform.trim() || null,
        tags: splitTags(tags),
        startUrls: splitLines(startUrls),
        username: username.trim() || null,
        notes: notes.trim() || null,
        lab: effectiveLab,
        geoMode,
        geoLat: geoMode === 'custom' && geoLat.trim() !== '' ? Number(geoLat) : null,
        geoLng: geoMode === 'custom' && geoLng.trim() !== '' ? Number(geoLng) : null,
        webgpuMode,
        launchArgs: launchArgs.trim() || null,
        hwAccel,
        ...(cookies.trim() ? { cookies } : {})
      }
      if (profile) {
        await call(isola().profiles.update(profile.id, fields))
        if (fpDirty) await call(isola().profiles.setFingerprint(profile.id, fp))
      } else {
        await call(isola().profiles.create({ ...fields, kernel: kernel || undefined, fingerprint: fp }))
      }
      onSaved()
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  const timezoneText = effectiveLab
    ? t('pf.tzByHost', { tz: hostTz })
    : proxyMode === 'saved'
      ? savedProxy?.lastCheck?.timezone
        ? t('pf.tzByProxyKnown', { tz: savedProxy.lastCheck.timezone })
        : t('pf.tzByProxyUnknown')
      : draftCheck?.timezone
        ? t('pf.tzByProxyKnown', { tz: draftCheck.timezone })
        : t('pf.tzByProxy')
  const proxyText =
    proxyMode === 'none'
      ? t('pf.pxNoneLab')
      : proxyMode === 'saved'
        ? savedProxy
          ? `${savedProxy.label} · ${checkText(savedProxy.lastCheck)}`
          : t('pf.pxNotChosen')
        : draft.host
          ? `${draft.type}://${draft.host}:${draft.port} (mới)`
          : t('pf.pxNew')

  // Công tắc "nhiễu phần cứng" kiểu AdsPower. on+disabled = Isola đang áp theo seed; notYet = chưa làm.
  const noiseSwitch = (label: string, on: boolean, done: boolean) => (
    <label className="checkbox" style={{ gap: 6 }}>
      <button
        type="button"
        className={`switch${on ? ' on' : ''}`}
        disabled={done}
        onClick={() => !done && notYet(t('pf.noiseFeat', { l: label }))}
        title={done ? t('pf.noiseBySeed') : undefined}
      />
      {label}
    </label>
  )

  return (
    <div className="form-page">
      <div className="form-page-head">
        <button className="icon ghost" onClick={onClose} title={t('common.back')}>
          <ArrowLeft size={18} />
        </button>
        <h1 className="page-title">{editing ? t('pf.titleEdit', { n: profile!.serial }) : t('app.create')}</h1>
        <span className="spacer" />
        <button onClick={onClose}>{t('common.cancel')}</button>
        <button className="primary" disabled={saving || !fp} onClick={save}>
          {saving && <Loader2 size={14} className="spin" />}
          {editing ? t('common.save') : t('app.create')}
        </button>
      </div>

      <div className="tabs form-tabs">
        {TABS.map((tb) => (
          <button key={tb.id} className={`tab${activeTab === tb.id ? ' active' : ''}`} onClick={() => scrollTo(tb.id)}>
            {TAB_LABEL(tb, t)}
          </button>
        ))}
      </div>

      {error && (
        <div className="error-bar">
          <span>{error}</span>
          <button className="small ghost" onClick={() => setError(null)}>
            Đóng
          </button>
        </div>
      )}

      <div className="form-page-body" ref={bodyRef} onScroll={onBodyScroll}>
        <div>
          {/* ---------- Chung ---------- */}
          <section className="card" id="general" ref={sectionRefs.general}>
            <h3>
              <User size={16} /> {t('pf.secGeneral')}
            </h3>
            <div className="row-field">
              <span className="row-label">{t('common.name')}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder={t('pf.namePh')} autoFocus />
            </div>
            <div className="row-field">
              <span className="row-label">{t('pf.browser')}</span>
              <select
                style={{ width: 280 }}
                value={kernel}
                disabled={editing || fpBusy}
                title={editing ? t('pf.browserLocked') : undefined}
                onChange={(e) => {
                  setKernel(e.target.value)
                  newFingerprint(fp?.catalogId, true, e.target.value)
                }}
              >
                {kernels.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                    {k.installed ? '' : t('pf.notDownloaded')}
                  </option>
                ))}
              </select>
            </div>
            {editing && upgradeTarget && (
              <div className="row-field">
                <span className="row-label" />
                <button className="small" disabled={fpBusy} onClick={upgradeKernelNow} title={t('pf.upgradeKernelHint')}>
                  {t('pf.upgradeKernel')}: {curKernelMajor} → {upgradeTarget.major}
                </button>
              </div>
            )}
            <div className="row-field">
              <span className="row-label">{t('pf.os')}</span>
              <div className="seg">
                {(['windows', 'macos'] as const).map((os) => (
                  <button
                    key={os}
                    className={seed?.os === os ? 'active' : undefined}
                    disabled={hostOs !== os}
                    title={hostOs !== os ? t('pf.osTitle') : undefined}
                  >
                    {os === 'windows' ? 'Windows' : 'macOS'}
                  </button>
                ))}
              </div>
            </div>
            <div className="row-field">
              <span className="row-label">User-Agent</span>
              <div className="inline-fields" style={{ flexWrap: 'nowrap' }}>
                <input value={seed?.userAgent ?? ''} readOnly style={{ flex: 1 }} className="mono small-text" />
                <button className="icon" title={t('pf.newFpTitle')} disabled={fpBusy} onClick={() => newFingerprint()}>
                  <RefreshCw size={15} className={fpBusy ? 'spin' : undefined} />
                </button>
              </div>
            </div>
            <div className="row-field">
              <span className="row-label">{t('common.group')}</span>
              <select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="">{t('common.noGroup')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="row-field">
              <span className="row-label">Tag</span>
              <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t('pf.tagsPh')} />
            </div>
            <div className="row-field top">
              <span className="row-label">
                Cookie
                <span className="hint">{t('pf.cookieFmt')}</span>
              </span>
              <div>
                <textarea
                  rows={3}
                  value={cookies}
                  onChange={(e) => setCookies(e.target.value)}
                  spellCheck={false}
                  className="mono small-text"
                  style={{ width: '100%' }}
                  placeholder='[{"domain":".example.com","name":"sid","value":"…"}]'
                />
                <span className="hint">
                  {t('pf.cookieNote')}
                  {editing ? t('pf.cookieNoteEdit') : ''}
                </span>
              </div>
            </div>
            {editing && (
              <div className="row-field top">
                <span className="row-label">{t('pf.cookieCurrent')}</span>
                <div>
                  <div className="inline-fields" style={{ flexWrap: 'nowrap', alignItems: 'center', gap: 8 }}>
                    <span className="muted" style={{ flex: 1 }}>
                      {cookieBackup
                        ? t('pf.cookieBackupInfo', { n: cookieBackup.count, t: new Date(cookieBackup.updatedAt).toLocaleString() })
                        : t('pf.cookieBackupNone')}
                    </span>
                    {cookieBackup && (
                      <>
                        <button className="small ghost" onClick={() => setCbShown((v) => !v)}>
                          {cbShown ? t('pf.cookieHide') : t('pf.cookieView')}
                        </button>
                        <button className="small ghost" onClick={copyCookieBackup}>
                          {cbCopied ? t('pf.cookieCopied') : t('pf.cookieCopy')}
                        </button>
                        <button className="small ghost" disabled={cbBusy} onClick={restoreCookiesNow} title={t('pf.cookieRestoreHint')}>
                          {t('pf.cookieRestore')}
                        </button>
                      </>
                    )}
                    <button className="small" disabled={cbBusy} onClick={syncCookiesNow} title={t('pf.cookieSyncHint')}>
                      {cbBusy && <Loader2 size={13} className="spin" />} {t('pf.cookieSyncNow')}
                    </button>
                  </div>
                  {cbShown && cookieBackup && (
                    <textarea readOnly rows={5} value={cookieBackup.json} spellCheck={false} className="mono small-text" style={{ width: '100%', marginTop: 6 }} />
                  )}
                  {cbRestoreMsg && <span className="hint" style={{ color: 'var(--ok)' }}>{cbRestoreMsg}</span>}
                  <span className="hint">{t('pf.cookieSyncHint')}</span>
                </div>
              </div>
            )}
            <div className="row-field top">
              <span className="row-label">{t('pf.notes')}</span>
              <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </section>

          {/* ---------- Proxy ---------- */}
          <section className="card" id="proxy" ref={sectionRefs.proxy}>
            <h3>
              <Globe size={16} /> Proxy
            </h3>
            <div className="row-field">
              <span className="row-label">{t('pf.connType')}</span>
              <div className="seg">
                <button className={proxyMode === 'saved' ? 'active' : undefined} onClick={() => setProxyMode('saved')}>
                  {t('pf.pxSaved')}
                </button>
                <button className={proxyMode === 'new' ? 'active' : undefined} onClick={() => setProxyMode('new')}>
                  {t('pf.pxNewBtn')}
                </button>
                <button className={proxyMode === 'none' ? 'active' : undefined} onClick={() => setProxyMode('none')}>
                  {t('pf.pxNoneBtn')}
                </button>
              </div>
            </div>

            {proxyMode === 'saved' && (
              <div className="row-field top">
                <span className="row-label">{t('pf.pickProxy')}</span>
                <div>
                  <div className="inline-fields" style={{ flexWrap: 'nowrap' }}>
                    <select value={proxyId} onChange={(e) => setProxyId(e.target.value)} style={{ flex: 1 }}>
                      <option value="">{t('pf.pxChoose')}</option>
                      {proxies.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label} · {p.type}
                          {p.lastCheck && !p.lastCheck.error ? ` · ${p.lastCheck.ip} ${p.lastCheck.country ?? ''}` : ''}
                          {p.lastCheck?.error ? t('pf.pxErrSuffix') : ''}
                          {p.profileCount > 0 && p.id !== profile?.proxyId ? t('pf.pxInUse', { n: p.profileCount }) : ''}
                        </option>
                      ))}
                    </select>
                    <button disabled={!proxyId || checking} onClick={testSaved}>
                      {checking ? <Loader2 size={14} className="spin" /> : null} Kiểm tra
                    </button>
                  </div>
                  {savedProxy && (
                    <div className={`check-result ${savedProxy.lastCheck?.error ? 'status down' : 'muted'}`}>
                      {checkText(savedProxy.lastCheck)}
                    </div>
                  )}
                </div>
              </div>
            )}

            {proxyMode === 'new' && (
              <>
                <div className="row-field">
                  <span className="row-label">{t('pf.typeHostPort')}</span>
                  <div className="inline-fields" style={{ flexWrap: 'nowrap' }}>
                    <select value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value as ProxyType })} style={{ width: 110 }}>
                      <option value="http">HTTP</option>
                      <option value="https">HTTPS</option>
                      <option value="socks5">SOCKS5</option>
                    </select>
                    <input value={draft.host} onChange={(e) => setDraft({ ...draft, host: e.target.value })} placeholder="Host" style={{ flex: 1 }} />
                    <input
                      value={draft.port}
                      onChange={(e) => setDraft({ ...draft, port: e.target.value.replace(/\D/g, '') })}
                      placeholder="Port"
                      style={{ width: 90 }}
                    />
                  </div>
                </div>
                <div className="row-field">
                  <span className="row-label">{t('pf.proxyAccount')}</span>
                  <div className="inline-fields" style={{ flexWrap: 'nowrap' }}>
                    <input value={draft.username} onChange={(e) => setDraft({ ...draft, username: e.target.value })} placeholder="Username" style={{ flex: 1 }} autoComplete="off" />
                    <input
                      type="password"
                      value={draft.password}
                      onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                      placeholder="Password"
                      style={{ flex: 1 }}
                      autoComplete="new-password"
                    />
                    <button disabled={!draft.host || !draft.port || checking} onClick={testDraft}>
                      {checking ? <Loader2 size={14} className="spin" /> : null} Kiểm tra
                    </button>
                  </div>
                </div>
                {draftCheck && (
                  <div className="row-field">
                    <span />
                    <div className={`check-result ${draftCheck.error ? 'status down' : 'status running'}`}>{checkText(draftCheck)}</div>
                  </div>
                )}
                <div className="row-field">
                  <span />
                  <span className="hint">{t('pf.newProxyHint')}</span>
                </div>
              </>
            )}

            {proxyMode === 'none' ? (
              <div className="note">{t('pf.noProxyNote')}</div>
            ) : (
              <div className="row-field">
                <span />
                <label className="checkbox">
                  <input type="checkbox" checked={lab} onChange={(e) => setLab(e.target.checked)} />
                  {t('pf.labCheckbox')}
                </label>
              </div>
            )}
          </section>

          {/* ---------- Nền tảng ---------- */}
          <section className="card" id="platform" ref={sectionRefs.platform}>
            <h3>
              <Layers size={16} /> {t('pf.secPlatform')}
            </h3>
            <div className="row-field">
              <span className="row-label">{t('pf.platformAccount')}</span>
              <button onClick={() => notYet(t('pf.addPlatformAccount'))}>
                <Plus size={15} /> {t('pf.addPlatformAccount')}
              </button>
            </div>
            <div className="row-field top">
              <span className="row-label">{t('pf.tabsOpen')}</span>
              <textarea rows={3} value={startUrls} onChange={(e) => setStartUrls(e.target.value)} placeholder={t('bc.startUrlsPh')} />
            </div>
            <div className="row-field">
              <span className="row-label">{t('pf.geolocation')}</span>
              <div className="seg">
                <button type="button" className={geoMode === 'auto' ? 'active' : undefined} onClick={() => setGeoMode('auto')}>
                  {t('pf.byIP')}
                </button>
                <button type="button" className={geoMode === 'custom' ? 'active' : undefined} onClick={() => setGeoMode('custom')}>
                  {t('common.custom')}
                </button>
                <button type="button" className={geoMode === 'block' ? 'active' : undefined} onClick={() => setGeoMode('block')}>
                  {t('pf.block')}
                </button>
              </div>
            </div>
            {geoMode === 'custom' && (
              <div className="row-field">
                <span className="row-label" />
                <div className="geo-coords">
                  <input
                    type="number"
                    step="any"
                    min={-90}
                    max={90}
                    value={geoLat}
                    onChange={(e) => setGeoLat(e.target.value)}
                    placeholder={t('pf.geoLat')}
                  />
                  <input
                    type="number"
                    step="any"
                    min={-180}
                    max={180}
                    value={geoLng}
                    onChange={(e) => setGeoLng(e.target.value)}
                    placeholder={t('pf.geoLng')}
                  />
                </div>
              </div>
            )}
            {geoMode === 'block' && <span className="hint">{t('pf.geoBlockHint')}</span>}
            <div className="row-field">
              <span className="row-label">{t('pf.displayLang')}</span>
              <div className="seg">
                <button className="active">{t('pf.byLang')}</button>
                <button onClick={() => notYet(t('pf.customDisplayLang'))}>{t('common.custom')}</button>
              </div>
            </div>
          </section>

          {/* ---------- Fingerprint ---------- */}
          <section className="card" id="fingerprint" ref={sectionRefs.fingerprint}>
            <h3>
              <Fingerprint size={16} /> Fingerprint <span className="tag" style={{ marginLeft: 4 }}>compat</span>
            </h3>
            <div className="row-field">
              <span className="row-label">{t('pf.device')}</span>
              <select value={fp?.catalogId ?? ''} disabled={fpBusy} onChange={(e) => newFingerprint(e.target.value)}>
                {catalog.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="row-field">
              <span className="row-label">WebRTC</span>
              <div className="seg">
                <button className={seed?.webrtc === 'replace' ? 'active' : undefined} onClick={() => patchSeed({ webrtc: 'replace' })}>
                  {t('pf.webrtcReplace')}
                </button>
                <button className={seed?.webrtc === 'disable' ? 'active' : undefined} onClick={() => patchSeed({ webrtc: 'disable' })}>
                  {t('pf.off')}
                </button>
              </div>
            </div>
            <div className="row-field">
              <span className="row-label">Timezone</span>
              <span className="muted">{timezoneText}</span>
            </div>
            <div className="row-field">
              <span className="row-label">{t('pf.lang')}</span>
              {effectiveLab ? (
                <select
                  value={seed?.language ?? 'en-US'}
                  onChange={(e) => patchSeed({ language: e.target.value, languages: languagesFor(e.target.value) })}
                >
                  {LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="muted">{t('pf.byProxyCountry')}</span>
              )}
            </div>
            <div className="row-field">
              <span className="row-label">{t('pf.resolution')}</span>
              <span>
                {seed ? `${seed.screen.width} × ${seed.screen.height}` : '—'}
                {seed && seed.screen.dpr !== 1 && <span className="muted"> · tỉ lệ {seed.screen.dpr * 100}%</span>}
                <span className="muted">{t('pf.byDevice')}</span>
              </span>
            </div>
            <div className="row-field">
              <span className="row-label">CPU</span>
              <div className="inline-fields" style={{ flexWrap: 'nowrap', gap: 8 }}>
                <select
                  value={seed?.hardware.cores ?? ''}
                  disabled={!seed}
                  onChange={(e) => seed && patchSeed({ hardware: { ...seed.hardware, cores: Number(e.target.value) } })}
                >
                  {seed &&
                    withCurrent(CPU_CORES, seed.hardware.cores).map((c) => (
                      <option key={c} value={c}>
                        {t('pf.cores', { c })}
                      </option>
                    ))}
                </select>
                <span className="row-label" style={{ textAlign: 'right' }}>
                  RAM
                </span>
                <select
                  value={seed?.hardware.memoryGb ?? ''}
                  disabled={!seed}
                  onChange={(e) => seed && patchSeed({ hardware: { ...seed.hardware, memoryGb: Number(e.target.value) } })}
                >
                  {seed &&
                    withCurrent(RAM_GB, seed.hardware.memoryGb).map((m) => (
                      <option key={m} value={m}>
                        {m} GB
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <div className="row-field top">
              <span className="row-label">WebGL</span>
              <div style={{ flex: 1 }}>
                <div className="inline-fields" style={{ flexWrap: 'nowrap' }}>
                  <input
                    value={seed?.webgl.vendor ?? ''}
                    placeholder="Vendor"
                    disabled={!seed}
                    onChange={(e) => seed && patchSeed({ webgl: { ...seed.webgl, vendor: e.target.value } })}
                    style={{ width: 200 }}
                  />
                  <input
                    value={seed?.webgl.renderer ?? ''}
                    placeholder="Renderer"
                    disabled={!seed}
                    onChange={(e) => seed && patchSeed({ webgl: { ...seed.webgl, renderer: e.target.value } })}
                    className="mono small-text"
                    style={{ flex: 1 }}
                  />
                </div>
              </div>
            </div>
            <div className="row-field">
              <span className="row-label">Do Not Track</span>
              <div className="seg">
                <button className={!seed?.doNotTrack ? 'active' : undefined} onClick={() => seed && patchSeed({ doNotTrack: null })}>
                  {t('pf.default')}
                </button>
                <button className={seed?.doNotTrack === '1' ? 'active' : undefined} onClick={() => seed && patchSeed({ doNotTrack: '1' })}>
                  {t('pf.on')}
                </button>
                <button className={seed?.doNotTrack === '0' ? 'active' : undefined} onClick={() => seed && patchSeed({ doNotTrack: '0' })}>
                  {t('pf.off')}
                </button>
              </div>
            </div>
            <div className="row-field">
              <span className="row-label">WebGPU</span>
              <div className="seg">
                <button type="button" className={webgpuMode === 'match' ? 'active' : undefined} onClick={() => setWebgpuMode('match')}>
                  {t('pf.webgpuByWebgl')}
                </button>
                <button type="button" className={webgpuMode === 'real' ? 'active' : undefined} onClick={() => setWebgpuMode('real')}>
                  {t('pf.real')}
                </button>
                <button type="button" className={webgpuMode === 'off' ? 'active' : undefined} onClick={() => setWebgpuMode('off')}>
                  {t('pf.off')}
                </button>
              </div>
            </div>
            <div className="row-field">
              <span className="row-label">{t('pf.mediaDevice')}</span>
              <span>{seed ? t('pf.mediaValue', { c: seed.mediaDevices.cameras, m: seed.mediaDevices.mics }) : '—'}</span>
            </div>
            <div className="row-field">
              <span className="row-label">{t('pf.font')}</span>
              <div className="seg">
                <button className="active">{t('pf.default')}</button>
                <button onClick={() => notYet(t('pf.customFontList'))}>{t('common.custom')}</button>
              </div>
            </div>
            <div className="note">{t('pf.compatNote')}</div>
          </section>

          {/* ---------- Nâng cao ---------- */}
          <section className="card" id="advanced" ref={sectionRefs.advanced}>
            <h3>
              <SlidersHorizontal size={16} /> {t('pf.secAdvanced')}
            </h3>
            <div className="row-field top">
              <span className="row-label">{t('pf.hwNoise')}</span>
              <div className="inline-fields" style={{ gap: 16 }}>
                {noiseSwitch('Canvas', true, true)}
                {noiseSwitch('AudioContext', true, true)}
                {noiseSwitch('Media device', true, true)}
                {noiseSwitch('WebGL Image', true, true)}
                {noiseSwitch('ClientRects', !!seed && !seed.noise, true)}
                {noiseSwitch('SpeechVoices', false, false)}
              </div>
            </div>
            <div className="row-field">
              <span className="row-label">{t('pf.hwAccel')}</span>
              <div className="seg">
                <button className={hwAccel === 'default' ? 'active' : undefined} onClick={() => setHwAccel('default')}>
                  {t('pf.default')}
                </button>
                <button className={hwAccel === 'off' ? 'active' : undefined} onClick={() => setHwAccel('off')}>
                  {t('pf.off')}
                </button>
              </div>
            </div>
            <div className="row-field top">
              <span className="row-label">{t('pf.launchArgs')}</span>
              <div>
                <textarea
                  rows={3}
                  value={launchArgs}
                  onChange={(e) => setLaunchArgs(e.target.value)}
                  spellCheck={false}
                  className="mono small-text"
                  style={{ width: '100%' }}
                  placeholder={t('pf.launchArgsPh')}
                />
                <span className="hint">{t('pf.launchArgsNote')}</span>
              </div>
            </div>
            <div className="row-field">
              <span className="row-label">Extension</span>
              <span className="muted">{t('pf.extNote')}</span>
            </div>
            <div className="row-field">
              <span className="row-label">{t('pf.randomFp')}</span>
              <label className="checkbox">
                <button type="button" className="switch" onClick={() => notYet(t('pf.randomFp'))} />
                <span className="muted">{t('pf.randomFpNote')}</span>
              </label>
            </div>
          </section>
        </div>

        {/* ---------- Tổng quan ---------- */}
        <aside className="card overview">
          <div className="overview-head">
            <h3 style={{ margin: 0 }}>
              <Cpu size={16} /> {t('pf.overview')}
            </h3>
            <button className="link" disabled={fpBusy} onClick={() => newFingerprint()}>
              <Shuffle size={13} /> {t('pf.newFp')}
            </button>
          </div>
          <dl className="kv">
            <dt>{t('pf.browser')}</dt>
            <dd>{seed ? `Chrome ${seed.chromeMajor}` : '—'}</dd>
            <dt>{t('pf.os')}</dt>
            <dd>{seed ? (seed.os === 'windows' ? 'Windows' : 'macOS') : '—'}</dd>
            <dt>{t('pf.device')}</dt>
            <dd>{device?.label ?? fp?.catalogId ?? '—'}</dd>
            <dt>User-Agent</dt>
            <dd className="mono small-text">{seed?.userAgent ?? '—'}</dd>
            <dt>Proxy</dt>
            <dd>{proxyText}</dd>
            <dt>Timezone</dt>
            <dd>{timezoneText ?? '—'}</dd>
            <dt>{t('pf.lang')}</dt>
            <dd>{effectiveLab ? seed?.language : t('pf.tzByProxy')}</dd>
            <dt>WebRTC</dt>
            <dd>{seed?.webrtc === 'disable' ? t('pf.off') : t('pf.webrtcReplace')}</dd>
            <dt>{t('pf.ovScreen')}</dt>
            <dd>{seed ? `${seed.screen.width}×${seed.screen.height}` : '—'}</dd>
            <dt>WebGL</dt>
            <dd className="small-text">{seed?.webgl.vendor ?? '—'}</dd>
            <dt>CPU / RAM</dt>
            <dd>{seed ? t('pf.cpuRamValue', { c: seed.hardware.cores, m: seed.hardware.memoryGb }) : '—'}</dd>
            <dt>Canvas</dt>
            <dd>{seed ? t('pf.noiseN', { n: seed.canvasNoise }) : '—'}</dd>
            <dt>Audio</dt>
            <dd>{seed ? t('pf.noiseN', { n: seed.audioNoise }) : '—'}</dd>
            <dt>Media</dt>
            <dd>{seed ? t('pf.mediaValue', { c: seed.mediaDevices.cameras, m: seed.mediaDevices.mics }) : '—'}</dd>
          </dl>
          {editing && fpDirty && (
            <p className="hint" style={{ marginBottom: 0 }}>
              {t('pf.fpWillChange')}
            </p>
          )}
        </aside>
      </div>
    </div>
  )
}
