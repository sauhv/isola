'use client'

import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Boxes,
  Cookie,
  Copy,
  CopyPlus,
  Download,
  Globe,
  LayoutGrid,
  FolderInput,
  Loader2,
  MousePointerClick,
  MapPin,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  Share2,
  Trash2,
  Upload,
  Wifi
} from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Group, Profile, SyncState, Tag } from '../../../shared/types'
import Menu from '../../components/Menu'
import { runBatch } from '../../lib/batch'
import { colorFor, countryName, dateTimeParts, formatBytes } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { call, errorText, isola } from '../../lib/isola'
import { notYet, toast } from '../../lib/toast'
import { useProfileTransfer } from '../../lib/useProfileTransfer'
import BulkCreateDialog from './BulkCreateDialog'
import CellEditDialog, { type CellField } from './CellEditDialog'
import AssignProxyDialog from './AssignProxyDialog'
import CloneDialog from './CloneDialog'
import MoveGroupDialog from './MoveGroupDialog'
import SyncBar from './SyncBar'
import SyncDialog from './SyncDialog'

type SortKey = 'serial' | 'name' | 'notes' | 'lastOpened'
const PAGE_SIZES = [20, 50, 100]

/** Cột bảng: id để lưu độ rộng, độ rộng mặc định, cho kéo dãn hay không. */
const COLUMNS: { id: string; w: number; resize: boolean }[] = [
  { id: 'check', w: 46, resize: false },
  { id: 'serial', w: 72, resize: true },
  { id: 'id', w: 92, resize: true },
  { id: 'group', w: 140, resize: true },
  { id: 'name', w: 200, resize: true },
  { id: 'ip', w: 210, resize: true },
  { id: 'notes', w: 210, resize: true },
  { id: 'lastOpened', w: 140, resize: true },
  { id: 'size', w: 100, resize: true },
  { id: 'platform', w: 130, resize: true },
  { id: 'tags', w: 130, resize: true },
  { id: 'actions', w: 150, resize: false }
]
const MIN_COL_W = 56
const COL_WIDTH_KEY = 'isola.profileCols.v1'
const defaultWidths = (): Record<string, number> => Object.fromEntries(COLUMNS.map((c) => [c.id, c.w]))

interface Props {
  /** Tăng khi trang tạo/sửa lưu xong, để bảng tải lại. */
  reloadTick: number
  onCreate: () => void
  onEdit: (profile: Profile) => void
}

export default function ProfilesTab({ reloadTick, onCreate, onEdit }: Props) {
  const { t } = useI18n()
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [tags, setTags] = useState<Tag[]>([])
  const [groupId, setGroupId] = useState('')
  const [tagId, setTagId] = useState('')
  const [search, setSearch] = useState('')
  const [openedOnly, setOpenedOnly] = useState(false)
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'serial', dir: 'desc' })
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [moving, setMoving] = useState<Profile[] | null>(null)
  const [assigning, setAssigning] = useState<Profile[] | null>(null)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [cloning, setCloning] = useState<Profile | null>(null)
  const [editCell, setEditCell] = useState<{ profile: Profile; field: CellField } | null>(null)
  const [sync, setSync] = useState<SyncState | null>(null)
  const [syncing, setSyncing] = useState<Profile[] | null>(null)
  const [sizes, setSizes] = useState<Record<string, number>>({})
  const [sizeTick, setSizeTick] = useState(0)
  const [checking, setChecking] = useState<Set<string>>(new Set())
  // Khởi tạo bằng mặc định để lần render đầu ở client KHỚP với HTML prerender (không đọc localStorage
  // lúc này, nếu không sẽ lệch hydrate — server không có localStorage). Độ rộng đã lưu nạp sau khi mount.
  const [widths, setWidths] = useState<Record<string, number>>(defaultWidths)
  const totalWidth = COLUMNS.reduce((s, c) => s + (widths[c.id] ?? c.w), 0)

  // Nạp độ rộng cột đã lưu SAU khi mount (tránh lệch hydrate).
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COL_WIDTH_KEY) || '{}') as Record<string, number>
      setWidths((prev) => {
        const next = { ...prev }
        let changed = false
        for (const c of COLUMNS)
          if (c.resize && typeof saved[c.id] === 'number' && saved[c.id] !== prev[c.id]) {
            next[c.id] = saved[c.id]
            changed = true
          }
        return changed ? next : prev
      })
    } catch {
      /* dùng mặc định nếu localStorage hỏng */
    }
  }, [])

  // Lưu độ rộng cột. Bỏ qua lần chạy đầu (khi mount) để không ghi đè giá trị đã lưu bằng mặc định;
  // lần nạp ở trên (nếu có thay đổi) sẽ kích hoạt render sau và ghi lại đúng giá trị.
  const firstSave = useRef(true)
  useEffect(() => {
    if (firstSave.current) {
      firstSave.current = false
      return
    }
    try {
      localStorage.setItem(COL_WIDTH_KEY, JSON.stringify(widths))
    } catch {
      /* không chặn nếu localStorage đầy */
    }
  }, [widths])

  /** Kéo mép phải tiêu đề cột để chỉnh độ rộng; nhả chuột thì dừng. */
  function startResize(id: string, e: ReactMouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startW = widths[id] ?? COLUMNS.find((c) => c.id === id)!.w
    const onMove = (ev: MouseEvent) => {
      const w = Math.max(MIN_COL_W, startW + ev.clientX - startX)
      setWidths((prev) => ({ ...prev, [id]: w }))
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
    }
    document.body.style.cursor = 'col-resize'
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  const resetWidths = () => setWidths(defaultWidths())

  const reload = useCallback(async () => {
    try {
      const [p, g, t] = await Promise.all([
        call(isola().profiles.list({ groupId: groupId || undefined, tagId: tagId || undefined })),
        call(isola().groups.list()),
        call(isola().tags.list())
      ])
      setProfiles(p)
      setGroups(g)
      setTags(t)
      setSelected((s) => new Set([...s].filter((id) => p.some((x) => x.id === id))))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [groupId, tagId])

  useEffect(() => {
    reload()
  }, [reload, reloadTick])

  useEffect(() => {
    call(isola().sync.state())
      .then(setSync)
      .catch(() => {})
    return isola().onSyncState(setSync)
  }, [])

  const profilesRef = useRef(profiles)
  profilesRef.current = profiles

  // Trạng thái chạy/dừng do main đẩy xuống, kể cả khi người dùng tự đóng cửa sổ Chrome.
  useEffect(
    () =>
      isola().onProfileStatus(({ id, status, error }) => {
        if (status !== 'queued') setSizeTick((n) => n + 1)
        if (error) {
          const name = profilesRef.current.find((p) => p.id === id)?.name ?? id.slice(0, 8)
          setError(`${name}: ${errorText(error)}`)
        }
        setProfiles((list) =>
          list.map((p) =>
            p.id === id ? { ...p, status, lastOpenedAt: status === 'running' ? new Date().toISOString() : p.lastOpenedAt } : p
          )
        )
      }),
    []
  )

  const runningCount = profiles.filter((p) => p.status === 'running').length
  const queuedCount = profiles.filter((p) => p.status === 'queued').length

  // Tìm theo tên, ID, ghi chú, IP proxy, nền tảng.
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    let list = profiles
    if (openedOnly) list = list.filter((p) => p.status === 'running')
    if (q) {
      list = list.filter((p) =>
        [p.name, p.id, String(p.serial), p.notes, p.proxy?.ip, p.proxy?.host, p.platform]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
    }
    const dir = sort.dir === 'asc' ? 1 : -1
    const cmp = (a: Profile, b: Profile) => {
      switch (sort.key) {
        case 'serial':
          return a.serial - b.serial
        case 'name':
          return a.name.localeCompare(b.name)
        case 'notes':
          return (a.notes ?? '').localeCompare(b.notes ?? '')
        default: {
          const x = a.lastOpenedAt ?? ''
          const y = b.lastOpenedAt ?? ''
          return x < y ? -1 : x > y ? 1 : 0
        }
      }
    }
    return [...list].sort((a, b) => cmp(a, b) * dir)
  }, [profiles, search, openedOnly, sort])

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const current = Math.min(page, pages)
  const rows = filtered.slice((current - 1) * pageSize, current * pageSize)

  // Chỉ đo dung lượng các dòng đang hiện: quét thư mục của hàng nghìn profile cùng lúc rất chậm.
  const visibleIds = rows.map((p) => p.id).join(',')
  useEffect(() => {
    if (!visibleIds) return
    let stale = false
    call(isola().profiles.diskUsage(visibleIds.split(',')))
      .then((r) => !stale && setSizes((prev) => ({ ...prev, ...r })))
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [visibleIds, sizeTick])

  const selectedProfiles = profiles.filter((p) => selected.has(p.id))
  const syncable = selectedProfiles.filter((p) => p.status === 'running')
  const allOnPage = rows.length > 0 && rows.every((p) => selected.has(p.id))

  useEffect(() => setPage(1), [search, openedOnly, groupId, tagId, pageSize])

  function toggleSort(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' }))
  }

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function single(id: string, fn: () => Promise<unknown>) {
    setBusy((s) => new Set(s).add(id))
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy((s) => {
        const next = new Set(s)
        next.delete(id)
        return next
      })
    }
  }

  async function bulk(fn: () => Promise<string | null>, thenReload = false) {
    setBulkBusy(true)
    setError(null)
    try {
      const err = await fn()
      if (err) setError(err)
      if (thenReload) await reload()
    } finally {
      setBulkBusy(false)
    }
  }

  const transfer = useProfileTransfer(reload)

  const openMany = () =>
    bulk(() =>
      runBatch(
        selectedProfiles.filter((p) => p.status === 'idle'),
        (p) => p.name,
        (p) => call(isola().profiles.start(p.id))
      )
    )
  const arrange = () =>
    bulk(async () => {
      const n = await call(isola().profiles.arrangeWindows([...selected]))
      toast(n ? t('pt.arranged', { n }) : t('pt.noneRunning'), n ? 'success' : 'info')
      return null
    })
  const exportCookies = (p: Profile) =>
    single(p.id, async () => {
      const r = await call(isola().profiles.exportCookies(p.id))
      if (r.saved) toast(t('pt.exported', { n: r.count }), 'success')
    })
  const closeMany = () =>
    bulk(() =>
      runBatch(
        // Bỏ hàng đợi trước, nếu không profile chờ sẽ mở lên ngay khi profile đầu tiên đóng.
        [
          ...selectedProfiles.filter((p) => p.status === 'queued'),
          ...selectedProfiles.filter((p) => p.status === 'running')
        ],
        (p) => p.name,
        (p) => call(isola().profiles.stop(p.id))
      )
    )
  const trashMany = (list: Profile[]) => {
    const running = list.filter((p) => p.status === 'running')
    if (running.length) {
      setError(t('pt.closeFirst', { n: running.length }))
      return
    }
    if (!confirm(t('pt.confirmTrash', { n: list.length }))) return
    bulk(() => runBatch(list, (p) => p.name, (p) => call(isola().profiles.archive(p.id))), true)
  }

  // Kiểm tra mạng proxy của 1 profile (giống nút check của AdsPower) rồi tải lại để cập nhật IP/quốc gia.
  const checkProxy = (p: Profile) => {
    if (!p.proxyId) return
    setChecking((s) => new Set(s).add(p.id))
    setError(null)
    call(isola().proxies.test(p.proxyId))
      .then((px) => {
        if (px.lastCheck?.ip) toast(t('pt.colChecked', { ip: px.lastCheck.ip }), 'success')
        else if (px.lastCheck?.error) toast(px.lastCheck.error, 'error')
        return reload()
      })
      .catch((e) => setError((e as Error).message))
      .finally(() =>
        setChecking((s) => {
          const next = new Set(s)
          next.delete(p.id)
          return next
        })
      )
  }

  const sortIcon = (key: SortKey) =>
    sort.key !== key ? <ArrowUpDown size={12} /> : sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />

  // Tay cầm kéo dãn ở mép phải tiêu đề cột. Nhấp đúp để về độ rộng mặc định.
  const resizeHandle = (id: string) => (
    <span
      className="col-resize"
      onMouseDown={(e) => startResize(id, e)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation()
        setWidths((prev) => ({ ...prev, [id]: COLUMNS.find((c) => c.id === id)!.w }))
      }}
    />
  )

  // Nút bút sửa nhanh ngay trên ô (hiện khi rê chuột vào dòng), mở hộp thoại sửa đúng ô đó.
  const editIcon = (p: Profile, field: CellField) => (
    <button className="cell-edit" title={t('common.edit')} onClick={() => setEditCell({ profile: p, field })}>
      <Pencil size={12} />
    </button>
  )

  return (
    <>
      <div className="toolbar">
        <select value={groupId} onChange={(e) => setGroupId(e.target.value)} style={{ width: 170 }}>
          <option value="">{t('pt.allGroups')}</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name} ({g.profileCount})
            </option>
          ))}
        </select>
        <div className="search" style={{ flex: 1, maxWidth: 520 }}>
          <Search size={16} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('pt.searchPh')} />
        </div>
        <select value={tagId} onChange={(e) => setTagId(e.target.value)} style={{ width: 150 }}>
          <option value="">{t('pt.anyTag')}</option>
          {tags.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <label className="checkbox" style={{ marginLeft: 6 }}>
          <input type="checkbox" checked={openedOnly} onChange={(e) => setOpenedOnly(e.target.checked)} />
          {t('pt.openedN', { n: runningCount })}
        </label>
        {queuedCount > 0 && (
          <span className="muted" title={t('pt.queuedTitle')}>
            {t('pt.queuedN', { n: queuedCount })}
          </span>
        )}
      </div>

      <div className="toolbar">
        <button className="soft" disabled={bulkBusy || selected.size === 0} onClick={openMany}>
          <Play size={15} /> {t('common.open')}
        </button>
        <button disabled={bulkBusy || selected.size === 0} onClick={closeMany}>
          <Square size={14} /> {t('common.close')}
        </button>
        <button disabled={bulkBusy || selected.size === 0} onClick={() => setMoving(selectedProfiles)}>
          <FolderInput size={15} /> {t('pt.moveGroup')}
        </button>
        <button disabled={bulkBusy || selected.size === 0} onClick={() => setAssigning(selectedProfiles)}>
          <Globe size={15} /> {t('pt.assignProxy')}
        </button>
        <button disabled={bulkBusy || selected.size === 0} onClick={() => transfer.startExport([...selected])}>
          <Upload size={15} /> Export
        </button>
        <button disabled={bulkBusy || selected.size === 0} onClick={() => notYet(t('pt.shareProfile'))}>
          <Share2 size={15} /> {t('pt.share')}
        </button>
        <button
          className="icon"
          title={t('pt.trashTitle')}
          disabled={bulkBusy || selected.size === 0}
          onClick={() => trashMany(selectedProfiles)}
        >
          <Trash2 size={15} />
        </button>
        <button disabled={bulkBusy || runningCount === 0} title={t('pt.arrangeTitle')} onClick={arrange}>
          <LayoutGrid size={15} /> {t('pt.arrange')}
        </button>
        <button disabled={bulkBusy || !!sync || syncable.length < 2} title={t('sync.buttonTitle')} onClick={() => setSyncing(syncable)}>
          <MousePointerClick size={15} /> {t('sync.button')}
        </button>
        {selected.size > 0 && (
          <span className="muted" style={{ marginLeft: 4 }}>
            {t('common.selected', { n: selected.size })}
            <button className="link" style={{ marginLeft: 8 }} onClick={() => setSelected(new Set())}>
              {t('common.deselect')}
            </button>
          </span>
        )}
        {bulkBusy && <Loader2 size={16} className="spin muted" />}
        <div className="spacer" />
        <button disabled={bulkBusy || transfer.importing} onClick={transfer.startImport} title={t('pt.importTitle')}>
          <Download size={15} /> {t('pt.import')}
        </button>
        <button onClick={() => setBulkOpen(true)}>
          <Boxes size={15} /> {t('pt.bulkCreate')}
        </button>
        <button className="primary" onClick={onCreate}>
          <Plus size={15} /> {t('app.create')}
        </button>
        <button className="icon" title={t('common.reload')} onClick={reload}>
          <RefreshCw size={15} />
        </button>
      </div>

      {sync && <SyncBar state={sync} nameOf={(id) => profiles.find((p) => p.id === id)?.name ?? id.slice(0, 8)} />}
      {error && (
        <div className="error-bar">
          <span>{error}</span>
          <button className="small ghost" onClick={() => setError(null)}>
            Đóng
          </button>
        </div>
      )}

      <div className="table-wrap">
        <table className="resizable" style={{ width: totalWidth }}>
          <colgroup>
            {COLUMNS.map((c) => (
              <col key={c.id} style={{ width: widths[c.id] ?? c.w }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  checked={allOnPage}
                  onChange={() =>
                    setSelected((s) => {
                      const next = new Set(s)
                      rows.forEach((p) => (allOnPage ? next.delete(p.id) : next.add(p.id)))
                      return next
                    })
                  }
                />
              </th>
              <th className="sortable" onClick={() => toggleSort('serial')}>
                <span className="th-sort">
                  {t('common.no')} {sortIcon('serial')}
                </span>
                {resizeHandle('serial')}
              </th>
              <th>
                ID{resizeHandle('id')}
              </th>
              <th>
                {t('common.group')}
                {resizeHandle('group')}
              </th>
              <th className="sortable" onClick={() => toggleSort('name')}>
                <span className="th-sort">
                  {t('common.name')} {sortIcon('name')}
                </span>
                {resizeHandle('name')}
              </th>
              <th>
                IP{resizeHandle('ip')}
              </th>
              <th className="sortable" onClick={() => toggleSort('notes')}>
                <span className="th-sort">
                  {t('pt.colNotes')} {sortIcon('notes')}
                </span>
                {resizeHandle('notes')}
              </th>
              <th className="sortable" onClick={() => toggleSort('lastOpened')}>
                <span className="th-sort">
                  {t('pt.colLastOpen')} {sortIcon('lastOpened')}
                </span>
                {resizeHandle('lastOpened')}
              </th>
              <th>
                {t('pt.colSize')}
                {resizeHandle('size')}
              </th>
              <th>
                {t('pt.colPlatform')}
                {resizeHandle('platform')}
              </th>
              <th>
                Tag{resizeHandle('tags')}
              </th>
              <th className="sticky-right" style={{ textAlign: 'right' }} title={t('pt.resetCols')} onDoubleClick={resetWidths}>
                {t('common.actions')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const running = p.status === 'running'
              const queued = p.status === 'queued'
              const isBusy = busy.has(p.id)
              const opened = dateTimeParts(p.lastOpenedAt)
              const px = p.proxy
              return (
                <tr key={p.id} className={selected.has(p.id) ? 'selected' : undefined}>
                  <td>
                    <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                  </td>
                  <td>{p.serial}</td>
                  <td className="mono muted" title={p.id}>
                    {p.id.slice(0, 8)}
                  </td>
                  <td className="clip">{p.groupName ?? <span className="muted">—</span>}</td>
                  <td className="cell-editable" title={p.name}>
                    <div className="cell-flex">
                      <span className="clip">{p.name}</span>
                      {p.lab && <span className="tag lab" style={{ marginLeft: 6 }}>lab</span>}
                      {editIcon(p, 'name')}
                    </div>
                  </td>
                  <td className="cell-editable">
                    <div className="cell-flex">
                      {px ? (
                        <div className="ip-cell" title={px.error ?? `${px.label} · ${px.type}`}>
                          <MapPin
                            size={14}
                            color={px.error ? 'var(--danger)' : px.ip ? 'var(--ok)' : 'var(--muted)'}
                          />
                          <div>
                            <div>{px.ip ?? px.host}</div>
                            <div className="muted small-text">
                              {px.error ? t('pt.proxyErr') : px.country ? `${px.country} - ${countryName(px.country)}` : t('proxies.notChecked')}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <span className="muted clip">{p.lab ? t('pt.noProxy') : t('pt.noProxyAssigned')}</span>
                      )}
                      {p.proxyId && (
                        <button
                          className={`cell-edit${checking.has(p.id) ? ' show' : ''}`}
                          title={t('pt.checkProxy')}
                          disabled={checking.has(p.id)}
                          onClick={() => checkProxy(p)}
                        >
                          {checking.has(p.id) ? <Loader2 size={12} className="spin" /> : <Wifi size={12} />}
                        </button>
                      )}
                      {editIcon(p, 'proxy')}
                    </div>
                  </td>
                  <td className="cell-editable">
                    <div className="cell-flex">
                      {p.notes ? <div className="two-line" title={p.notes}>{p.notes}</div> : <span className="muted clip">—</span>}
                      {editIcon(p, 'notes')}
                    </div>
                  </td>
                  <td>
                    {opened ? (
                      <>
                        <div>{opened[0]}</div>
                        <div className="muted small-text">{opened[1]}</div>
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className={sizes[p.id] ? undefined : 'muted'}>{sizes[p.id] ? formatBytes(sizes[p.id]) : '—'}</td>
                  <td>
                    {p.platform ? (
                      <span className="platform">
                        <span className="platform-badge" style={{ background: colorFor(p.platform) }}>
                          {p.platform.slice(0, 1)}
                        </span>
                        {p.platform}
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="cell-editable">
                    <div className="cell-flex">
                      <span className="tag-list">
                        {p.tags.length ? (
                          p.tags.map((tag) => (
                            <span key={tag.id} className="tag">
                              {tag.name}
                            </span>
                          ))
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </span>
                      {editIcon(p, 'tags')}
                    </div>
                  </td>
                  <td className="actions">
                    <div>
                      {running ? (
                        <button
                          className="small danger-solid"
                          style={{ minWidth: 76 }}
                          disabled={isBusy}
                          onClick={() => single(p.id, () => call(isola().profiles.stop(p.id)))}
                        >
                          {isBusy ? <Loader2 size={13} className="spin" /> : <Square size={12} fill="currentColor" />} {t('common.close')}
                        </button>
                      ) : queued ? (
                        <button
                          className="small"
                          style={{ minWidth: 76 }}
                          title={t('pt.queuedTitle')}
                          onClick={() => single(p.id, () => call(isola().profiles.stop(p.id)))}
                        >
                          <Loader2 size={13} className="spin" /> {t('pt.cancelQueue')}
                        </button>
                      ) : (
                        <button
                          className="small primary"
                          style={{ minWidth: 76 }}
                          disabled={isBusy}
                          onClick={() => single(p.id, () => call(isola().profiles.start(p.id)))}
                        >
                          {isBusy ? <Loader2 size={13} className="spin" /> : <Play size={13} fill="currentColor" />} {t('common.open')}
                        </button>
                      )}
                      <Menu
                        trigger={(toggleMenu) => (
                          <button className="icon small ghost" onClick={toggleMenu} title={t('common.more')}>
                            <MoreVertical size={16} />
                          </button>
                        )}
                        items={[
                          { label: t('common.edit'), icon: <Pencil size={14} />, onClick: () => onEdit(p) },
                          {
                            label: t('pt.clone'),
                            icon: <CopyPlus size={14} />,
                            onClick: () => setCloning(p)
                          },
                          {
                            label: t('pt.exportCookie'),
                            icon: <Cookie size={14} />,
                            disabled: !running,
                            onClick: () => exportCookies(p)
                          },
                          { label: t('pt.moveGroup'), icon: <FolderInput size={14} />, onClick: () => setMoving([p]) },
                          {
                            label: t('pt.copyId'),
                            icon: <Copy size={14} />,
                            onClick: () => navigator.clipboard.writeText(p.id).catch(() => {})
                          },
                          'divider',
                          {
                            label: t('pt.trashTitle'),
                            icon: <Trash2 size={14} />,
                            danger: true,
                            disabled: running,
                            onClick: () => trashMany([p])
                          }
                        ]}
                      />
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="empty">
            {profiles.length === 0 ? t('pt.emptyNone') : t('pt.emptyFilter')}
          </div>
        )}
      </div>

      <div className="table-foot">
        <span>{t('pt.total', { n: filtered.length })}</span>
        <button className="icon small ghost" disabled={current <= 1} onClick={() => setPage(current - 1)}>
          <ChevronLeft size={16} />
        </button>
        <input
          value={current}
          onChange={(e) => {
            const n = Number(e.target.value.replace(/\D/g, ''))
            if (n >= 1) setPage(Math.min(n, pages))
          }}
        />
        <span>/ {pages}</span>
        <button className="icon small ghost" disabled={current >= pages} onClick={() => setPage(current + 1)}>
          <ChevronRight size={16} />
        </button>
        <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {t('pt.perPage', { n })}
            </option>
          ))}
        </select>
      </div>

      {transfer.dialog}
      {syncing && <SyncDialog profiles={syncing} onClose={() => setSyncing(null)} />}
      {moving && (
        <MoveGroupDialog
          profiles={moving}
          groups={groups}
          onClose={() => setMoving(null)}
          onDone={(err) => {
            setMoving(null)
            if (err) setError(err)
            reload()
          }}
        />
      )}
      {assigning && (
        <AssignProxyDialog
          profiles={assigning}
          onClose={() => setAssigning(null)}
          onDone={(err) => {
            setAssigning(null)
            if (err) setError(err)
            reload()
          }}
        />
      )}
      {bulkOpen && (
        <BulkCreateDialog
          groups={groups}
          onClose={() => setBulkOpen(false)}
          onDone={(msg) => {
            setBulkOpen(false)
            if (msg) setError(msg)
            reload()
          }}
        />
      )}
      {cloning && (
        <CloneDialog
          source={cloning}
          groups={groups}
          onClose={() => setCloning(null)}
          onDone={(msg) => {
            setCloning(null)
            if (msg) toast(msg, 'success')
            reload()
          }}
        />
      )}
      {editCell && (
        <CellEditDialog
          profile={editCell.profile}
          field={editCell.field}
          onClose={() => setEditCell(null)}
          onDone={(msg) => {
            setEditCell(null)
            if (msg) toast(msg, 'success')
            reload()
          }}
        />
      )}
    </>
  )
}
