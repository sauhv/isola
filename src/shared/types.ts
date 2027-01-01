// Type dùng chung giữa main, preload và renderer. Chỉ chứa type, không chứa code chạy.

export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

/** 'queued' chỉ có lúc app chạy (đang chờ đến lượt mở), không lưu trong DB. */
export type ProfileStatus = 'idle' | 'queued' | 'running' | 'archived'
/** Kết quả bấm Mở: đã mở xong, hoặc đã vào hàng đợi vì hết chỗ. */
export type StartResult = 'started' | 'queued'

/** Seed fingerprint (SPEC-003 §4). Sinh một lần khi tạo profile; không random lại khi mở. */
export type Seed = {
  version: 1
  os: 'windows' | 'macos'
  chromeMajor: number
  userAgent: string
  platform: string
  vendor: string
  /** Dùng cho profile lab. Profile production lấy theo quốc gia của IP proxy lúc mở. */
  language: string
  languages: string[]
  /** Dùng cho profile lab. Profile production lấy theo timezone của IP proxy lúc mở. */
  timezone: string
  screen: { width: number; height: number; dpr: number; colorDepth: 24 }
  hardware: { cores: number; memoryGb: number }
  webgl: { vendor: string; renderer: string }
  canvasNoise: number
  /**
   * Cách áp nhiễu. Không có = cách cũ, giữ nguyên để tài khoản đang dùng không bị đổi fingerprint.
   * 2 = nhiễu nhất quán giữa mọi đường đọc (trang, worker, getImageData, toDataURL...), không lệch ClientRects.
   */
  noise?: 2
  audioNoise: number
  fonts: string[]
  webrtc: 'replace' | 'disable'
  mediaDevices: { cameras: number; mics: number }
  /** navigator.doNotTrack: '1' bật, '0' tắt, null = mặc định (giữ như trình duyệt thật). */
  doNotTrack?: '1' | '0' | null
}

export interface ProfileFingerprint {
  catalogId: string
  seed: Seed
}

export interface CatalogOption {
  id: string
  label: string
  os: 'windows' | 'macos'
  gpuVendor: string
}

export interface FingerprintPreviewOptions {
  catalogId?: string
  /** Kernel id để seed có chromeMajor khớp (CfT hay Chrome hệ thống). */
  kernel?: string
  webrtc?: Seed['webrtc']
  language?: string
  timezone?: string
}

export interface Group {
  id: string
  name: string
  profileCount: number
  createdAt: string
}

export interface Tag {
  id: string
  name: string
}

export interface Profile {
  id: string
  serial: number
  name: string
  groupId: string | null
  groupName: string | null
  tags: Tag[]
  startUrls: string[]
  username: string | null
  status: ProfileStatus
  kernel: string
  proxyId: string | null
  proxyHost: string | null
  /** Tóm tắt proxy để hiện trong bảng (kết quả kiểm gần nhất). */
  proxy: {
    label: string
    type: string
    host: string
    ip: string | null
    country: string | null
    error: string | null
  } | null
  /** Nền tảng tài khoản trong profile (facebook, tiktok…), người dùng tự ghi. */
  platform: string | null
  lastOpenedAt: string | null
  /** null với profile tạo trước Phase 4 (seed được sinh bù ở lần mở đầu tiên). */
  fingerprint: ProfileFingerprint | null
  lab: boolean
  /** Geolocation: 'auto' = theo IP proxy (mặc định), 'custom' = toạ độ tự nhập, 'block' = chặn. */
  geoMode: 'auto' | 'custom' | 'block'
  /** Toạ độ tự nhập khi geoMode = 'custom' (ngoài ra null). */
  geoLat: number | null
  geoLng: number | null
  /** WebGPU: 'match' = adapter khớp WebGL (mặc định), 'real' = GPU thật, 'off' = tắt navigator.gpu. */
  webgpuMode: 'match' | 'real' | 'off'
  /** Cờ Chrome thêm do người dùng tự nhập (mỗi cờ một dòng/khoảng trắng). */
  launchArgs: string | null
  /** Tăng tốc phần cứng: 'off' = tắt GPU (--disable-gpu); null/'default' = để nguyên. */
  hwAccel: 'default' | 'off' | null
  notes: string | null
  deletedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ProfileFilter {
  groupId?: string
  tagId?: string
  search?: string
  archived?: boolean
}

export interface ProfileInput {
  name: string
  groupId?: string | null
  proxyId?: string | null
  tags?: string[]
  startUrls?: string[]
  username?: string | null
  notes?: string | null
  platform?: string | null
  lab?: boolean
  geoMode?: 'auto' | 'custom' | 'block'
  geoLat?: number | null
  geoLng?: number | null
  webgpuMode?: 'match' | 'real' | 'off'
  launchArgs?: string | null
  hwAccel?: 'default' | 'off' | null
  kernel?: string
  /** Seed đã xem trước trên UI. Không có thì Isola tự sinh. */
  fingerprint?: ProfileFingerprint
  /** Cookie dán vào (JSON hoặc Netscape), áp ở lần mở kế tiếp. */
  cookies?: string
}

export type ProfilePatch = Partial<Omit<ProfileInput, 'kernel' | 'fingerprint'>>

/** Tùy chọn khi nhân bản profile (hỏi trong hộp thoại Clone). */
export interface CloneOptions {
  /** Số bản tạo ra. */
  count: number
  /** undefined = giữ group nguồn; null = không group; id = group chỉ định. */
  groupId?: string | null
  /** Giữ nguyên tên nguồn (cho trùng tên); tắt thì thêm hậu tố "(bản sao)". */
  copyName: boolean
  /** Chép cookie hiện tại của profile nguồn sang bản sao. */
  copyCookies: boolean
  /** Chép proxy của profile nguồn; tắt thì bản sao không proxy. */
  copyProxy: boolean
}

/** Tạo nhiều profile cùng lúc theo mẫu tên và gán proxy xoay vòng. */
export interface BulkCreateInput {
  count: number
  /** Mẫu tên, {n} được thay bằng số thứ tự; không có {n} thì nối số vào cuối. */
  namePattern: string
  startIndex?: number
  groupId?: string | null
  platform?: string | null
  tags?: string[]
  startUrls?: string[]
  lab?: boolean
  /** Danh sách proxy gán xoay vòng (1:1 nếu đủ số lượng). Rỗng = không proxy. */
  proxyIds?: string[]
}

export interface BulkCreateResult {
  created: number
  errors: { index: number; name: string; reason: string }[]
}

export type ImportAction = 'update' | 'skip' | 'create'
export type ImportOutcome = 'created' | 'updated' | 'skipped' | 'failed'

export interface ProfileImportResult {
  /** Kết quả từng profile. `notes` là mã ghi chú (ir.note.*) hoặc lỗi dạng "CODE: chi tiết". */
  items: { name: string; outcome: ImportOutcome; notes: string[] }[]
}

/** Profile trong file .isola trùng với profile đã có trên máy, chờ người dùng chọn cách xử lý. */
export interface ImportConflict {
  /** Vị trí trong file. */
  index: number
  name: string
  targetId: string
  targetName: string
  targetSerial: number
  /** 'id' = cùng mã nhận dạng (chắc chắn); 'name' = chỉ trùng tên (đoán). */
  matchedBy: 'id' | 'name'
  localUsedAt: string | null
  fileUsedAt: string | null
  /** Bản trên máy được dùng sau bản trong file: cập nhật sẽ thay cookie mới bằng cookie cũ. */
  localNewer: boolean
  running: boolean
  archived: boolean
  hasCookies: boolean
}

export type ImportStep =
  | { kind: 'password'; fileName: string }
  | { kind: 'review'; conflicts: ImportConflict[]; newCount: number }
  | { kind: 'done'; result: ProfileImportResult }

export interface BackupInfo {
  name: string
  at: string
  size: number
}
export interface SettingsInfo {
  version: string
  packaged: boolean
  dataRoot: string
  backups: BackupInfo[]
  /** Bản đã tải xong đang chờ khởi động lại để cài (null nếu chưa có). */
  pendingUpdate: string | null
  /** Gắn tên profile vào tiêu đề cửa sổ trình duyệt. */
  labelWindows: boolean
  /** ID extension riêng cho mỗi profile (chống liên kết chéo). */
  isolateExtId: boolean
  /** Số profile được chạy đồng thời; vượt thì xếp hàng. */
  maxRunning: number
  /** Xóa cache Chrome mỗi khi profile đóng (giữ cookie và dữ liệu trang). */
  clearCacheOnClose: boolean
}
export type UpdateStatus = 'dev' | 'available' | 'latest' | 'error'

/** Một dòng nhật ký hoạt động (audit_log) để hiển thị. */
export interface ActivityEntry {
  at: string
  action: string
  profileId: string | null
  profileName: string | null
  serial: number | null
  /** JSON chi tiết (không chứa password/cookie). */
  detail: string
}

export interface KernelInfo {
  id: string
  major: number
  buildId: string
  label: string
  /** true = Chrome chính thức cài trên máy (không cần tải). */
  system: boolean
  installed: boolean
}

export interface KernelProgress {
  id: string
  downloadedBytes: number
  totalBytes: number
}

export type ProxyType = 'http' | 'https' | 'socks5'

export interface ProxyCheck {
  ip: string | null
  country: string | null
  city: string | null
  timezone: string | null
  latencyMs: number | null
  error: string | null
  at: string
}

/** Proxy như renderer thấy. Không bao giờ chứa password, chỉ cờ `hasPassword`. */
export interface Proxy {
  id: string
  label: string
  type: ProxyType
  host: string
  port: number
  username: string | null
  hasPassword: boolean
  refreshUrl: string | null
  lastCheck: ProxyCheck | null
  profileCount: number
  createdAt: string
}

export interface ProxyInput {
  label?: string
  type: ProxyType
  host: string
  port: number
  username?: string | null
  /** Chỉ gửi khi lưu. undefined = giữ nguyên, null = xóa. */
  password?: string | null
  refreshUrl?: string | null
}

export type ProxyPatch = Partial<ProxyInput>

export interface ProxyImportResult {
  created: number
  errors: { line: number; reason: string }[]
}

export interface GeoInfo {
  country: string | null
  city: string | null
  timezone: string | null
  latitude: number | null
  longitude: number | null
}

export interface GeoStatus {
  installed: boolean
  version: string | null
}

export interface DownloadProgress {
  downloadedBytes: number
  totalBytes: number
}

export type UidStatus = 'live' | 'die' | 'error'

export interface UidCheckResult {
  uid: string
  status: UidStatus
  /** Lý do die/error; rỗng khi live. */
  detail: string
}

export interface UidCheckProgress {
  done: number
  total: number
}

export type ExtensionScope = 'all' | 'groups' | 'profiles'

export interface Extension {
  id: string
  name: string
  version: string
  description: string | null
  source: 'store' | 'file'
  permissions: string[]
  icon: string | null
  enabled: boolean
  scope: ExtensionScope
  groupIds: string[]
  profileIds: string[]
  createdAt: string
  updatedAt: string
}

export interface ExtensionPatch {
  enabled?: boolean
  scope?: ExtensionScope
  groupIds?: string[]
  profileIds?: string[]
}

export interface ExtensionUpdateInfo {
  id: string
  current: string
  latest: string | null
}

export interface ProfileStatusEvent {
  id: string
  status: ProfileStatus
  /** Lỗi khi mở profile từ hàng đợi, dạng "CODE" hoặc "CODE: chi tiết". */
  error?: string
}

/** missing: không thấy phần tử; covered: bị popup che; tab: không có tab tương ứng; failed: lỗi khác. */
export type SyncErrorReason = 'missing' | 'covered' | 'tab' | 'failed'
/** Những thứ làm hai cửa sổ dựng khác nhau, để cảnh báo trước khi đồng bộ. */
export interface SyncCheck {
  id: string
  chrome: string
  language: string
  tabs: number
}
export interface SyncOptions {
  /** Mở thêm các tab mà cửa sổ chính có. */
  openTabs?: boolean
  /** Đóng tab thừa ở cửa sổ làm theo. */
  closeTabs?: boolean
}
/** Phiên đồng bộ thao tác đang chạy. */
export interface SyncState {
  leaderId: string
  paused: boolean
  followers: {
    id: string
    done: number
    missed: number
    /** target: chữ trên nút/link bị lệch (không bao giờ là nội dung đã gõ). */
    lastError: { reason: SyncErrorReason; target: string } | null
  }[]
}

export interface IsolaApi {
  /** Phiên bản app (app.getVersion()), hiển thị trong giao diện. */
  appVersion(): Promise<Result<string>>
  profiles: {
    list(filter?: ProfileFilter): Promise<Result<Profile[]>>
    create(input: ProfileInput): Promise<Result<Profile>>
    update(id: string, patch: ProfilePatch): Promise<Result<Profile>>
    archive(id: string): Promise<Result<null>>
    restore(id: string): Promise<Result<null>>
    purge(id: string, confirmed: boolean): Promise<Result<null>>
    start(id: string): Promise<Result<StartResult>>
    /** Đóng profile; nếu đang chờ thì bỏ khỏi hàng đợi. */
    stop(id: string): Promise<Result<null>>
    /** Dung lượng thư mục từng profile (byte), theo id. */
    diskUsage(ids: string[]): Promise<Result<Record<string, number>>>
    /** Đổi fingerprint có chủ đích (audit seed_rotate). */
    setFingerprint(id: string, fp: ProfileFingerprint): Promise<Result<Profile>>
    /** Nâng kernel: đổi profile sang kernel major cao hơn, giữ nguyên thiết bị (audit kernel_upgrade). */
    upgradeKernel(id: string, kernelId: string): Promise<Result<Profile>>
    /** Nhân bản profile theo tùy chọn (số lượng, group, chép tên/cookie/proxy). Trả danh sách bản tạo. */
    clone(id: string, opts: CloneOptions): Promise<Result<Profile[]>>
    /** Tạo nhiều profile theo mẫu. */
    createMany(input: BulkCreateInput): Promise<Result<BulkCreateResult>>
    /** Sắp cửa sổ các profile đang chạy thành lưới (ids rỗng = tất cả). */
    arrangeWindows(ids: string[]): Promise<Result<number>>
    /** Xuất cookie của profile đang chạy ra file JSON. */
    exportCookies(id: string): Promise<Result<{ saved: boolean; count: number }>>
    /** Cookie đã tự sao lưu của profile (giống AdsPower). null nếu chưa có. */
    cookieBackup(id: string): Promise<Result<{ count: number; updatedAt: string; json: string } | null>>
    /** Chụp cookie ngay từ profile đang chạy và lưu lại. */
    syncCookies(id: string): Promise<Result<{ count: number; updatedAt: string } | null>>
    /** Khôi phục: nạp lại cookie đã sao lưu vào hàng chờ, áp khi mở lần tới. */
    restoreCookies(id: string): Promise<Result<{ count: number }>>
    /** Xuất các profile đã chọn ra file .isola mã hóa bằng mật khẩu (cấu hình + fingerprint + proxy + cookie). */
    exportProfiles(
      ids: string[],
      password: string
    ): Promise<Result<{ saved: boolean; count: number; withoutCookies: number }>>
    /** Nhập profile từ file người dùng chọn. null nếu hủy; bước trả về cho biết cần mật khẩu hay cần chọn cách xử lý. */
    importProfiles(): Promise<Result<ImportStep | null>>
    /** Mở file .isola có mật khẩu vừa chọn ở importProfiles. Sai mật khẩu thì gọi lại được. */
    importEncrypted(password: string): Promise<Result<ImportStep>>
    /** Chạy bước nhập đang chờ, với lựa chọn cho từng mục trùng (theo `index`). */
    importResolve(actions: Record<number, ImportAction>): Promise<Result<ProfileImportResult>>
    /** Bỏ lần nhập đang chờ. */
    importCancel(): Promise<Result<null>>
  }
  fingerprints: {
    catalog(): Promise<Result<CatalogOption[]>>
    preview(opts?: FingerprintPreviewOptions): Promise<Result<ProfileFingerprint>>
  }
  groups: {
    list(): Promise<Result<Group[]>>
    create(name: string): Promise<Result<Group>>
    rename(id: string, name: string): Promise<Result<null>>
    remove(id: string): Promise<Result<null>>
  }
  tags: {
    list(): Promise<Result<Tag[]>>
  }
  activity: {
    list(): Promise<Result<ActivityEntry[]>>
  }
  settings: {
    info(): Promise<Result<SettingsInfo>>
    openDataFolder(): Promise<Result<null>>
    openBackupsFolder(): Promise<Result<null>>
    backupNow(): Promise<Result<{ name: string; backups: BackupInfo[] }>>
    checkUpdate(): Promise<Result<UpdateStatus>>
    installUpdate(): Promise<Result<null>>
    setLabelWindows(on: boolean): Promise<Result<null>>
    setIsolateExtId(on: boolean): Promise<Result<null>>
    setMaxRunning(n: number): Promise<Result<null>>
    setClearCacheOnClose(on: boolean): Promise<Result<null>>
  }
  proxies: {
    list(): Promise<Result<Proxy[]>>
    create(input: ProxyInput): Promise<Result<Proxy>>
    update(id: string, patch: ProxyPatch): Promise<Result<Proxy>>
    remove(id: string): Promise<Result<null>>
    test(id: string): Promise<Result<Proxy>>
    /** Kiểm proxy chưa lưu (form tạo profile). */
    testDraft(input: ProxyInput): Promise<Result<ProxyCheck>>
    testMany(ids: string[]): Promise<Result<Proxy[]>>
    import(text: string, defaultType: ProxyType): Promise<Result<ProxyImportResult>>
    refreshIp(id: string): Promise<Result<Proxy>>
  }
  geo: {
    status(): Promise<Result<GeoStatus>>
    install(): Promise<Result<GeoStatus>>
  }
  extensions: {
    list(): Promise<Result<Extension[]>>
    addFromStore(urlOrId: string): Promise<Result<Extension>>
    /** Mở hộp thoại chọn file .crx/.zip hoặc thư mục. null nếu người dùng hủy. */
    addFromFile(kind: 'file' | 'folder'): Promise<Result<Extension | null>>
    /** Cập nhật extension tự làm từ file mới, giữ nguyên ID. */
    updateFromFile(id: string, kind: 'file' | 'folder'): Promise<Result<Extension | null>>
    update(id: string, patch: ExtensionPatch): Promise<Result<Extension>>
    remove(id: string): Promise<Result<null>>
    checkUpdates(): Promise<Result<ExtensionUpdateInfo[]>>
    updateFromStore(id: string): Promise<Result<Extension>>
  }
  kernels: {
    list(): Promise<Result<KernelInfo[]>>
    install(id: string): Promise<Result<KernelInfo>>
  }
  onProfileStatus(cb: (e: ProfileStatusEvent) => void): () => void
  onKernelProgress(cb: (e: KernelProgress) => void): () => void
  onGeoProgress(cb: (e: DownloadProgress) => void): () => void
  uidCheck: {
    /** Tách UID từ văn bản dán vào rồi check live/die. */
    run(text: string): Promise<Result<UidCheckResult[]>>
  }
  sync: {
    /** Phiên đang chạy, null nếu không có. */
    state(): Promise<Result<SyncState | null>>
    /** Lặp thao tác của profile `leaderId` sang các profile còn lại. Mọi profile phải đang chạy. */
    start(leaderId: string, followerIds: string[], options?: SyncOptions): Promise<Result<SyncState>>
    check(ids: string[]): Promise<Result<SyncCheck[]>>
    /** Đưa các cửa sổ về cùng kích thước với cửa sổ đầu tiên, giữ nguyên chỗ. */
    matchSize(ids: string[]): Promise<Result<null>>
    setPaused(paused: boolean): Promise<Result<null>>
    stop(): Promise<Result<null>>
  }
  onSyncState(cb: (e: SyncState | null) => void): () => void
  onUidCheckProgress(cb: (e: UidCheckProgress) => void): () => void
}
