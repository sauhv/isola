import { addDict } from './i18n'
import './dictProfileForm'

// Thuật ngữ giữ nguyên ở cả hai ngôn ngữ (không đưa vào đây): Proxy, Extension,
// Fingerprint, Kernel, Profile, Cookie, WebRTC, WebGL, WebGPU, Canvas, AudioContext,
// User-Agent, IP, GeoIP, Chrome, Windows, macOS, HTTP/HTTPS/SOCKS5, Web Store, compat, lab…

addDict({
  // ---- chung ----
  'common.close': ['Đóng', 'Close'],
  'common.cancel': ['Hủy', 'Cancel'],
  'common.save': ['Lưu', 'Save'],
  'common.add': ['Thêm', 'Add'],
  'common.delete': ['Xóa', 'Delete'],
  'common.edit': ['Sửa', 'Edit'],
  'common.rename': ['Đổi tên', 'Rename'],
  'common.check': ['Kiểm tra', 'Check'],
  'common.reload': ['Tải lại', 'Reload'],
  'common.loading': ['Đang tải…', 'Loading…'],
  'common.search': ['Tìm kiếm', 'Search'],
  'common.none': ['Không', 'None'],
  'common.back': ['Quay lại', 'Back'],
  'common.yes': ['Có', 'Yes'],
  'common.deselect': ['Bỏ chọn', 'Deselect'],
  'common.selected': ['Đã chọn {n}', '{n} selected'],

  // ---- sidebar / app ----
  'app.create': ['Tạo profile', 'Create profile'],
  'app.system': ['Hệ thống', 'System'],
  'set.nav': ['Cài đặt', 'Settings'],
  'set.title': ['Cài đặt', 'Settings'],
  'set.language': ['Ngôn ngữ', 'Language'],
  'set.version': ['Phiên bản & cập nhật', 'Version & update'],
  'set.checkUpdate': ['Kiểm tra cập nhật', 'Check for updates'],
  'set.updDev': ['(chỉ hoạt động ở bản cài)', '(only in the installed build)'],
  'set.updAvailable': ['Có bản mới — xem hộp thoại để cập nhật.', 'Update available — see the dialog to update.'],
  'set.updLatest': ['Đã là bản mới nhất.', 'You are on the latest version.'],
  'set.updError': ['Không kiểm được (mạng?).', 'Check failed (network?).'],
  'set.installPending': ['Khởi động lại & cài bản {v}', 'Restart & install {v}'],
  'set.data': ['Dữ liệu & sao lưu', 'Data & backup'],
  'set.openFolder': ['Mở thư mục', 'Open folder'],
  'set.backupNow': ['Sao lưu ngay', 'Back up now'],
  'set.openBackups': ['Mở thư mục sao lưu', 'Open backups'],
  'set.backupCount': ['{n} bản sao lưu', '{n} backups'],
  'set.backupLatest': ['Mới nhất', 'Latest'],
  'set.backupDone': ['Đã sao lưu.', 'Backed up.'],
  'set.browser': ['Trình duyệt profile', 'Profile browser'],
  'set.labelWindows': ['Gắn tên profile vào tiêu đề cửa sổ', 'Add profile name to the window title'],
  'set.labelWindowsNote': [
    'Giúp biết cửa sổ nào thuộc profile nào (hiện [tên] trước tiêu đề mọi tab). Mặc định tắt vì website có thể đọc được tiêu đề — bật khi bạn ưu tiên dễ nhận biết hơn độ ẩn.',
    'Shows which window belongs to which profile ([name] before every tab title). Off by default because sites can read the title — turn on when recognisability matters more than stealth.'
  ],
  'set.maxRunning': ['Số profile chạy cùng lúc', 'Profiles running at once'],
  'set.maxRunningNote': [
    'Mở quá số này thì profile vào hàng đợi và tự mở khi có profile khác đóng. Mỗi profile là một Chrome riêng, nên đặt theo RAM của máy.',
    'Beyond this number, profiles wait in a queue and open automatically when another closes. Each profile is a separate Chrome, so set this to suit your RAM.'
  ],
  'set.clearCache': ['Xóa cache khi đóng profile', 'Clear cache when a profile closes'],
  'set.clearCacheNote': [
    'Giảm dung lượng ổ đĩa. Cookie, đăng nhập và dữ liệu extension được giữ nguyên; trang web tải chậm hơn một chút ở lần mở sau.',
    'Saves disk space. Cookies, logins and extension data are kept; sites load a little slower next time.'
  ],
  'set.isolateExt': ['ID extension riêng cho mỗi profile', 'Unique extension ID per profile'],
  'set.isolateExtNote': [
    'Mỗi profile nạp extension với ID khác nhau để website không liên kết chéo các profile qua cùng một extension. Tốn thêm dung lượng (mỗi profile một bản sao). Mặc định tắt.',
    'Each profile loads extensions under a different ID so sites cannot link profiles via a shared extension. Uses extra disk (one copy per profile). Off by default.'
  ],
  'set.isolateExtConfirm': [
    'Bật tính năng này sẽ đổi ID extension của các profile hiện có, nên dữ liệu trong extension (đăng nhập, cài đặt) của những profile đó sẽ bắt đầu lại từ đầu một lần. Tiếp tục?',
    'Enabling this changes the extension ID of existing profiles, so extension data (logins, settings) in those profiles resets once. Continue?'
  ],
  'set.transfer': ['Nhập / xuất toàn bộ', 'Import / export all'],
  'set.exportAll': ['Xuất tất cả profile', 'Export all profiles'],
  'set.noProfiles': ['Chưa có profile nào để xuất.', 'No profiles to export.'],
  'act.nav': ['Nhật ký', 'Activity'],
  'act.title': ['Nhật ký hoạt động', 'Activity log'],
  'act.empty': ['Chưa có hoạt động nào.', 'No activity yet.'],
  'act.time': ['Thời gian', 'Time'],
  'act.action': ['Hành động', 'Action'],
  'act.detail': ['Chi tiết', 'Detail'],
  'act.deleted': ['(đã xóa)', '(deleted)'],
  'act.a.create': ['Tạo', 'Create'],
  'act.a.open': ['Mở', 'Open'],
  'act.a.close': ['Đóng', 'Close'],
  'act.a.launch_failed': ['Mở lỗi', 'Launch failed'],
  'act.a.proxy_change': ['Đổi proxy', 'Proxy change'],
  'act.a.seed_rotate': ['Đổi fingerprint', 'Fingerprint change'],
  'act.a.kernel_upgrade': ['Nâng kernel', 'Kernel upgrade'],
  'act.a.sync_start': ['Bắt đầu đồng bộ', 'Sync started'],
  'act.a.cookie_export': ['Xuất cookie', 'Cookie export'],
  'act.a.profile_export': ['Xuất profile', 'Profile export'],
  'act.a.profile_import': ['Nhập profile', 'Profile import'],
  'act.a.archive': ['Vào thùng rác', 'Archived'],
  'act.a.purge': ['Xóa hẳn', 'Purged'],
  'app.stat.profiles': ['Profile', 'Profiles'],
  'app.stat.running': ['Đang chạy', 'Running'],
  'app.stat.fpmode': ['Chế độ fingerprint', 'Fingerprint mode'],
  'app.expand': ['Mở rộng', 'Expand'],
  'app.collapse': ['Thu gọn', 'Collapse'],
  'app.lang': ['Ngôn ngữ', 'Language'],

  // ---- thời gian ----
  'time.now': ['vừa xong', 'just now'],
  'time.min': ['{n} phút trước', '{n} min ago'],
  'time.hour': ['{n} giờ trước', '{n}h ago'],
  'time.day': ['{n} ngày trước', '{n}d ago'],

  // ---- toast ----
  'toast.notYet': ['"{f}" — tính năng chưa phát triển.', '"{f}" — feature not available yet.'],
  'toast.notYetGeneric': ['Tính năng này chưa phát triển.', 'This feature is not available yet.'],

  // ---- coming soon ----
  'soon.suffix': ['Tính năng chưa phát triển.', 'Feature not available yet.']
})

addDict({
  // ---- cột/nhãn chung ----
  'common.actions': ['Thao tác', 'Actions'],
  'common.status': ['Trạng thái', 'Status'],
  'common.name': ['Tên', 'Name'],
  'common.no': ['Số', 'No.'],
  'common.group': ['Nhóm', 'Group'],
  'common.noGroup': ['Không nhóm', 'No group'],
  'common.restore': ['Khôi phục', 'Restore'],
  'common.purge': ['Xóa vĩnh viễn', 'Delete permanently'],
  'common.version': ['Phiên bản', 'Version'],

  // ---- Kernel ----
  'kernel.note': [
    'Kernel là Chrome for Testing ghim phiên bản, tải từ máy chủ chính thức của Google. Không tự cập nhật, không có Widevine (trang dùng DRM như Netflix sẽ không phát), không đăng nhập Google Sync.',
    'Kernel is a pinned Chrome for Testing build downloaded from Google’s official server. It does not auto-update, has no Widevine (DRM sites like Netflix won’t play), and cannot sign in to Google Sync.'
  ],
  'kernel.installed': ['Đã tải', 'Installed'],
  'kernel.downloading': ['Đang tải…', 'Downloading…'],
  'kernel.notInstalled': ['Chưa tải', 'Not installed'],
  'kernel.download': ['Tải', 'Download'],

  // ---- Import proxy ----
  'proxyimport.title': ['Import proxy', 'Import proxies'],
  'proxyimport.lines': ['Mỗi dòng một proxy (tối đa 500)', 'One proxy per line (max 500)'],
  'proxyimport.defaultType': ['Loại mặc định (khi dòng không ghi giao thức)', 'Default type (when a line has no scheme)'],
  'proxyimport.added': ['Đã thêm {n} proxy.', 'Added {n} proxies.'],
  'proxyimport.skipped': ['{n} dòng bị bỏ qua:', '{n} lines skipped:'],
  'proxyimport.line': ['Dòng {n}: {r}', 'Line {n}: {r}'],
  'proxyimport.importing': ['Đang import…', 'Importing…'],
  'proxyimport.importN': ['Import {n} dòng', 'Import {n} lines'],
  'proxyimport.chooseFile': ['Chọn file…', 'Choose file…'],
  'proxyimport.fileTooBig': ['File quá lớn (tối đa 2MB)', 'File too large (max 2MB)'],

  // ---- Extension scope ----
  'extscope.title': ['Áp dụng "{name}" cho', 'Apply "{name}" to'],
  'extscope.all': ['Tất cả profile', 'All profiles'],
  'extscope.byGroup': ['Theo nhóm', 'By group'],
  'extscope.noGroup': ['Chưa có nhóm nào.', 'No groups yet.'],
  'extscope.byProfile': ['Chọn từng profile', 'Select profiles'],
  'extscope.findProfile': ['Tìm profile', 'Find profile'],
  'extscope.noProfile': ['Không có profile.', 'No profiles.'],
  'extscope.selectedN': ['Đã chọn {n} profile.', '{n} profiles selected.'],

  // ---- Move group ----
  'move.titleOne': ['Chuyển "{name}" sang nhóm', 'Move "{name}" to group'],
  'move.titleN': ['Chuyển {n} profile sang nhóm', 'Move {n} profiles to group'],
  'move.target': ['Nhóm đích', 'Target group'],
  'move.action': ['Chuyển', 'Move'],

  // ---- Gán proxy hàng loạt ----
  'assign.title': ['Gán proxy cho {n} profile', 'Assign proxy to {n} profiles'],
  'assign.mode': ['Cách gán', 'Assignment'],
  'assign.modeSingle': ['Một proxy cho tất cả', 'One proxy for all'],
  'assign.modeRR': ['Chia lần lượt mỗi profile một proxy', 'One proxy per profile, in turn'],
  'assign.modeNone': ['Bỏ proxy (chuyển sang lab)', 'Remove proxy (switch to lab)'],
  'assign.pickProxy': ['Chọn proxy', 'Choose proxy'],
  'assign.rrInfo': ['{m} proxy chia cho {n} profile', '{m} proxies across {n} profiles'],
  'assign.rrWarn': ['Ít proxy hơn profile — một số proxy sẽ bị dùng chung.', 'Fewer proxies than profiles — some proxies will be shared.'],
  'assign.runningSkip': ['{n} profile đang chạy sẽ được bỏ qua.', '{n} running profiles will be skipped.'],
  'assign.noProxy': ['Chưa có proxy nào. Thêm proxy ở tab Proxy trước.', 'No proxies yet. Add one in the Proxy tab first.'],
  'assign.action': ['Gán', 'Assign'],
  'pt.assignProxy': ['Gán proxy', 'Assign proxy'],

  // ---- Groups tab ----
  'groups.newName': ['Tên nhóm mới', 'New group name'],
  'groups.add': ['Thêm nhóm', 'Add group'],
  'groups.colName': ['Tên nhóm', 'Group name'],
  'groups.colCount': ['Số profile', 'Profiles'],
  'groups.colCreated': ['Ngày tạo', 'Created'],
  'groups.empty': ['Chưa có nhóm.', 'No groups.'],
  'groups.confirmDelete': [
    'Xóa nhóm "{name}"? {n} profile trong nhóm chuyển về "Không nhóm".',
    'Delete group "{name}"? Its {n} profiles move to "No group".'
  ],

  // ---- Trash tab ----
  'trash.note': [
    'Profile trong thùng rác giữ nguyên dữ liệu trình duyệt cho tới khi xóa vĩnh viễn.',
    'Profiles in trash keep their browser data until permanently deleted.'
  ],
  'trash.colTrashed': ['Đưa vào thùng rác', 'Moved to trash'],
  'trash.colAutoPurge': ['Tự xóa được từ', 'Auto-delete after'],
  'trash.empty': ['Thùng rác trống.', 'Trash is empty.'],
  'trash.confirmPurge': [
    'Xóa vĩnh viễn {n} profile cùng toàn bộ dữ liệu trình duyệt (cookie, đăng nhập, dữ liệu extension)? Không hoàn tác được.',
    'Permanently delete {n} profiles and all their browser data (cookies, logins, extension data)? This cannot be undone.'
  ]
})

addDict({
  // ---- thông báo lỗi (base; phần chi tiết sau dấu ":" do backend sinh) ----
  'err.NOT_FOUND': ['Không tìm thấy.', 'Not found.'],
  'err.UID_NONE': ['Không tìm thấy UID nào trong danh sách.', 'No UID found in the list.'],
  'err.UID_TOO_MANY': ['Quá nhiều UID, tối đa mỗi lần', 'Too many UIDs, max per run'],
  'err.NAME_TAKEN': ['Tên này đã được dùng.', 'This name is already in use.'],
  'err.ALREADY_RUNNING': ['Profile đang chạy.', 'Profile is already running.'],
  'err.LAUNCH_CANCELLED': ['Đã hủy mở profile.', 'Opening the profile was cancelled.'],
  'err.PROFILE_RUNNING': ['Hãy đóng profile trước.', 'Please close the profile first.'],
  'err.ARCHIVED': ['Profile đã lưu trữ.', 'Profile is archived.'],
  'err.NOT_ARCHIVED': ['Profile chưa được lưu trữ.', 'Profile is not archived.'],
  'err.PURGE_TOO_EARLY': ['Chỉ xóa vĩnh viễn sau 7 ngày lưu trữ, hoặc khi bạn xác nhận.', 'Permanent delete is only allowed after 7 days in trash, or when you confirm.'],
  'err.KERNEL_MISSING': ['Chưa tải kernel cho profile này. Vào mục Kernel để tải.', 'Kernel not downloaded for this profile. Go to Kernel to download it.'],
  'err.KERNEL_UNKNOWN': ['Kernel không được hỗ trợ.', 'Kernel is not supported.'],
  'err.LAUNCH_FAILED': ['Không mở được trình duyệt.', 'Could not open the browser.'],
  'err.INVALID_INPUT': ['Dữ liệu không hợp lệ.', 'Invalid data.'],
  'err.PROXY_REQUIRED': ['Profile production phải có proxy. Gán proxy, hoặc đánh dấu là profile lab.', 'A production profile needs a proxy. Assign one, or mark it as a lab profile.'],
  'err.PROXY_DOWN': ['Proxy không hoạt động nên profile không được mở.', 'The proxy is not working, so the profile was not opened.'],
  'err.PROXY_NO_TZ': ['Chưa xác định được timezone của proxy nên profile production không được mở. Tải dữ liệu GeoIP ở mục Proxy rồi kiểm tra lại proxy.', 'The proxy timezone is unknown, so the production profile was not opened. Download GeoIP data in Proxy, then re-check the proxy.'],
  'err.PROXY_IN_USE': ['Proxy đang được gán cho profile. Gỡ khỏi profile trước khi xóa.', 'The proxy is assigned to profiles. Remove it from them before deleting.'],
  'err.NO_REFRESH_URL': ['Proxy này chưa có URL đổi IP.', 'This proxy has no change-IP URL.'],
  'err.REFRESH_FAILED': ['Gọi URL đổi IP thất bại.', 'Calling the change-IP URL failed.'],
  'err.SEED_INVALID': ['Fingerprint không hợp lệ.', 'Invalid fingerprint.'],
  'err.KERNEL_MISMATCH': ['Phiên bản Chrome của fingerprint không khớp kernel (kernel lệch catalog). Tạo fingerprint mới cho profile.', 'The fingerprint’s Chrome version does not match the kernel. Generate a new fingerprint for the profile.'],
  'err.COOKIES_INVALID': ['Cookie không đúng định dạng.', 'Cookies are not in a valid format.'],
  'err.EXT_INVALID': ['Extension không hợp lệ.', 'Invalid extension.'],
  'err.EXT_NOT_FOUND_IN_STORE': ['Không tìm thấy extension trên Chrome Web Store (sai ID, đã gỡ, hoặc không hỗ trợ Chrome này).', 'Extension not found on the Chrome Web Store (wrong ID, removed, or unsupported on this Chrome).'],
  'err.EXT_DOWNLOAD_FAILED': ['Không tải được extension từ Chrome Web Store.', 'Could not download the extension from the Chrome Web Store.'],
  'err.EXT_ID_MISMATCH': ['File mới là một extension khác (ID không khớp).', 'The new file is a different extension (ID mismatch).'],
  'err.EXT_NOT_STORE': ['Extension này không đến từ Web Store. Dùng Cập nhật từ file.', 'This extension did not come from the Web Store. Use Update from file.'],
  'err.EXT_PATH_INVALID': ['Đường dẫn extension không dùng được.', 'The extension path is not usable.'],
  'err.BUNDLE_INVALID': ['File .isola không hợp lệ.', 'The .isola file is not valid.'],
  'err.BUNDLE_PASSWORD': ['Sai mật khẩu hoặc file đã bị hỏng.', 'Wrong password or damaged file.'],
  'err.INTERNAL': ['Lỗi nội bộ. Xem log để biết thêm.', 'Internal error. See the log for details.']
})

addDict({
  // ---- Proxy page ----
  'subtab.list': ['Danh sách', 'List'],
  'subtab.rotating': ['Proxy xoay', 'Rotating proxy'],
  'subtab.provider': ['Nhà cung cấp', 'Provider'],
  'subtab.resources': ['Tài nguyên', 'Resources'],
  'proxies.rotating.title': ['Proxy xoay', 'Rotating proxy'],
  'proxies.rotating.desc': ['Quản lý proxy xoay theo phiên. Tính năng chưa phát triển.', 'Manage session-based rotating proxies. Not available yet.'],
  'proxies.provider.title': ['Nhà cung cấp proxy', 'Proxy provider'],
  'proxies.provider.desc': ['Kết nối nhà cung cấp để mua và đồng bộ proxy. Tính năng chưa phát triển.', 'Connect a provider to buy and sync proxies. Not available yet.'],
  'proxies.resources.title': ['Tài nguyên', 'Resources'],
  'proxies.resources.desc': ['Hướng dẫn và tài nguyên về proxy. Tính năng chưa phát triển.', 'Proxy guides and resources. Not available yet.'],
  'proxies.geoNote': [
    'Chưa có dữ liệu GeoIP. Cần nó để biết quốc gia và timezone của proxy (tra offline, khoảng 60 MB). Profile production chỉ mở được khi proxy có timezone.',
    'No GeoIP data yet. It is needed to know a proxy’s country and timezone (offline lookup, ~60 MB). A production profile can only open when its proxy has a timezone.'
  ],
  'proxies.downloadGeo': ['Tải GeoIP', 'Download GeoIP'],
  'proxies.searchPh': ['Tìm theo nhãn, host, IP, quốc gia', 'Search by label, host, IP, country'],
  'proxies.add': ['Thêm proxy', 'Add proxy'],
  'proxies.checkAll': ['Kiểm tra tất cả', 'Check all'],
  'proxies.tag': ['Gắn thẻ', 'Tag'],
  'proxies.tagProxy': ['Gắn thẻ proxy', 'Tag proxy'],
  'proxies.settings': ['Cài đặt proxy', 'Proxy settings'],
  'proxies.exportProxy': ['Xuất proxy', 'Export proxy'],
  'proxies.checkSelected': ['Kiểm tra đã chọn ({n})', 'Check selected ({n})'],
  'proxies.catAll': ['Tất cả ({n})', 'All ({n})'],
  'proxies.catStatic': ['Static ISP ({n})', 'Static ISP ({n})'],
  'proxies.catDatacenter': ['Datacenter ({n})', 'Datacenter ({n})'],
  'proxies.catImported': ['Đã nhập ({n})', 'Imported ({n})'],
  'proxies.colType': ['Loại', 'Type'],
  'proxies.colIpLoc': ['IP ra / vị trí', 'Exit IP / location'],
  'proxies.colLatency': ['Độ trễ', 'Latency'],
  'proxies.checking': ['Đang kiểm…', 'Checking…'],
  'proxies.notChecked': ['Chưa kiểm', 'Not checked'],
  'proxies.errLabel': ['Lỗi', 'Error'],
  'proxies.noTz': ['chưa rõ timezone', 'timezone unknown'],
  'proxies.sharedIp': ['Nhiều profile dùng chung một IP', 'Multiple profiles share one IP'],
  'proxies.changeIp': ['Đổi IP', 'Change IP'],
  'proxies.inUse': ['Đang gán cho profile', 'Assigned to a profile'],
  'proxies.confirmDelete': ['Xóa {n} proxy?', 'Delete {n} proxies?'],
  'proxies.blockedDelete': ['{n} proxy đang gán cho profile, không xóa được. Gỡ khỏi profile trước.', '{n} proxies are assigned to profiles and cannot be deleted. Remove them first.'],
  'proxies.emptyUncat': ['Chưa phân loại proxy theo nhóm này.', 'No proxies classified in this category.'],
  'proxies.emptyNone': ['Chưa có proxy. Bấm "Thêm proxy" hoặc "Import".', 'No proxies yet. Click "Add proxy" or "Import".'],
  'proxies.emptyFilter': ['Không có proxy khớp bộ lọc.', 'No proxies match the filter.'],
  'proxies.geoCredit': ['Dữ liệu GeoIP {v} · IP geolocation by DB-IP (CC BY 4.0)', 'GeoIP data {v} · IP geolocation by DB-IP (CC BY 4.0)']
})

addDict({
  // ---- ProxyEditor ----
  'common.label': ['Nhãn', 'Label'],
  'px.errPrefix': ['Lỗi: {e}', 'Error: {e}'],
  'px.titleEdit': ['Sửa proxy', 'Edit proxy'],
  'px.titleAdd': ['Thêm proxy', 'Add proxy'],
  'px.labelPh': ['Để trống = host:port', 'Leave empty = host:port'],
  'px.type': ['Loại proxy', 'Proxy type'],
  'px.ipCheckerTitle': ['Isola dùng dữ liệu GeoIP offline (DB-IP)', 'Isola uses offline GeoIP data (DB-IP)'],
  'px.keepPw': ['•••••• (giữ nguyên)', '•••••• (unchanged)'],
  'px.clearPw': ['Xóa password đã lưu', 'Clear saved password'],
  'px.changeIpUrl': ['URL đổi IP (proxy xoay)', 'Change-IP URL (rotating proxy)'],
  'px.changeIpHint': ['Tùy chọn. Isola gọi URL này khi bấm "Đổi IP", rồi kiểm tra lại proxy.', 'Optional. Isola calls this URL when you click "Change IP", then re-checks the proxy.'],
  'px.pwEncrypted': ['Password được mã hóa bằng khóa của Windows/macOS (safeStorage) trước khi lưu.', 'The password is encrypted with the Windows/macOS key (safeStorage) before saving.']
})

addDict({
  // ---- Extension page ----
  'ext.tabMine': ['Của tôi', 'My extensions'],
  'ext.tabRecommended': ['Gợi ý', 'Recommended'],
  'ext.soonTitle': ['Extension gợi ý', 'Recommended extensions'],
  'ext.soonDesc': ['Danh mục extension được tuyển chọn. Tính năng chưa phát triển.', 'A curated extension catalog. Not available yet.'],
  'ext.add': ['Thêm extension', 'Add extension'],
  'ext.searchPh': ['Tìm extension', 'Find extension'],
  'ext.storePh': ['Dán link Chrome Web Store hoặc ID extension', 'Paste a Chrome Web Store link or extension ID'],
  'ext.fromStore': ['Từ Web Store', 'From Web Store'],
  'ext.fromFolder': ['Từ thư mục', 'From folder'],
  'ext.checkUpdates': ['Kiểm tra cập nhật', 'Check for updates'],
  'ext.categorize': ['Phân loại', 'Categorize'],
  'ext.categorizeExt': ['Phân loại extension', 'Categorize extensions'],
  'ext.note': [
    'Thay đổi có hiệu lực từ lần mở profile tiếp theo. Dữ liệu extension (ví, đăng nhập…) lưu riêng trong từng profile và được giữ khi cập nhật. Trang web có thể phát hiện một số extension, nên chỉ gán cho profile thật sự cần.',
    'Changes take effect from the next time a profile opens. Extension data (wallets, logins…) is stored per profile and kept across updates. Websites can detect some extensions, so only assign them to profiles that truly need them.'
  ],
  'ext.emptyNone': ['Chưa có extension. Dán link Chrome Web Store, hoặc thêm từ file / thư mục.', 'No extensions yet. Paste a Chrome Web Store link, or add from a file / folder.'],
  'ext.emptySearch': ['Không có extension khớp tìm kiếm.', 'No extensions match the search.'],
  'ext.enabledTitle': ['Đang bật', 'Enabled'],
  'ext.disabledTitle': ['Đang tắt', 'Disabled'],
  'ext.hasNew': ['có bản {v}', 'update {v}'],
  'ext.appliesTo': ['Áp dụng: {s}', 'Applies to: {s}'],
  'ext.ready': ['Sẵn sàng', 'Available'],
  'ext.scope': ['Phạm vi', 'Scope'],
  'ext.more': ['Thêm', 'More'],
  'ext.menuScope': ['Phạm vi áp dụng', 'Scope'],
  'ext.updateFromStore': ['Cập nhật từ Web Store', 'Update from Web Store'],
  'ext.updateFromFile': ['Cập nhật từ file', 'Update from file'],
  'ext.menuRemove': ['Xóa khỏi Isola', 'Remove from Isola'],
  'ext.scopeGroups': ['Nhóm: {names}', 'Groups: {names}'],
  'ext.scopeNoGroup': ['Chưa chọn nhóm', 'No group selected'],
  'ext.scopeNProfiles': ['{n} profile', '{n} profiles'],
  'ext.scopeNoProfile': ['Chưa chọn profile', 'No profile selected'],
  'ext.added': ['Đã thêm {name} {ver}.', 'Added {name} {ver}.'],
  'ext.allLatest': ['Tất cả extension từ Web Store đã là bản mới nhất.', 'All Web Store extensions are up to date.'],
  'ext.foundUpdates': ['Có {n} extension có bản mới.', '{n} extensions have updates.'],
  'ext.isLatest': ['{name} đã là bản mới nhất.', '{name} is already up to date.'],
  'ext.updated': ['Đã cập nhật {name} lên {ver}.', 'Updated {name} to {ver}.'],
  'ext.confirmRemove': ['Xóa extension "{name}" khỏi Isola? Dữ liệu của nó trong các profile vẫn được giữ.', 'Remove extension "{name}" from Isola? Its data inside profiles is kept.']
})

addDict({
  // ---- Profiles page/tab ----
  'common.open': ['Mở', 'Open'],
  'common.more': ['Thêm', 'More'],
  'pp.kernelBanner': ['Chưa tải kernel Chrome nên chưa mở được profile nào.', 'No Chrome kernel downloaded yet, so no profile can open.'],
  'pp.downloadKernel': ['Tải kernel', 'Download kernel'],
  'pp.geoBanner': ['Chưa có dữ liệu GeoIP: profile production cần biết timezone của proxy mới mở được.', 'No GeoIP data yet: a production profile needs the proxy timezone to open.'],
  'pp.tabGroups': ['Nhóm', 'Groups'],
  'pp.tabTrash': ['Thùng rác', 'Trash'],
  'pt.allGroups': ['Tất cả nhóm', 'All groups'],
  'pt.anyTag': ['Mọi tag', 'Any tag'],
  'pt.searchPh': ['Tìm theo tên, số, ID, ghi chú, IP, nền tảng', 'Search by name, no., ID, notes, IP, platform'],
  'pt.openedN': ['Đang mở ({n})', 'Open ({n})'],
  'pt.queuedN': ['Đang chờ ({n})', 'Queued ({n})'],
  'pt.cancelQueue': ['Hủy chờ', 'Cancel'],
  'pt.queuedTitle': ['Đang chờ đến lượt mở. Đổi giới hạn trong Cài đặt.', 'Waiting for its turn to open. Change the limit in Settings.'],
  'sync.button': ['Đồng bộ', 'Sync'],
  'sync.buttonTitle': ['Lặp thao tác của một cửa sổ sang các cửa sổ khác (chọn ít nhất 2 profile đang mở)', 'Repeat actions from one window in the others (select at least 2 open profiles)'],
  'sync.title': ['Đồng bộ {n} profile', 'Sync {n} profiles'],
  'sync.leader': ['Cửa sổ chính (bạn thao tác ở đây)', 'Main window (you work here)'],
  'sync.arrange': ['Sắp cửa sổ thành lưới trước khi bắt đầu', 'Arrange windows into a grid first'],
  'sync.note': [
    'Mọi thao tác ở cửa sổ chính, kể cả thanh địa chỉ, tab và menu của Chrome, sẽ lặp lại ngay ở các cửa sổ khác. Hãy để các cửa sổ ở cùng trang trước khi bắt đầu. Ctrl+Alt+P để tạm dừng.',
    'Everything you do in the main window, including Chrome’s address bar, tabs and menus, repeats in the others right away. Have every window on the same page before you start. Ctrl+Alt+P pauses.'
  ],
  'sync.limits': [
    'Chưa hỗ trợ: kéo thả file, ảnh, link hoặc tab, chọn file, nội dung trong khung nhúng (iframe) như captcha hay ô thẻ thanh toán. Nhiều trang cấm thao tác hàng loạt và có thể khóa tài khoản.',
    'Not supported yet: dragging files, images, links or tabs, file pickers, and embedded frames such as captchas or card fields. Many sites forbid bulk actions and may lock accounts.'
  ],
  'sync.checking': ['Đang kiểm tra các cửa sổ…', 'Checking the windows…'],
  'sync.checkOk': ['Các cửa sổ cùng phiên bản Chrome và ngôn ngữ.', 'All windows use the same Chrome version and language.'],
  'sync.warnChrome': [
    'Khác phiên bản Chrome với cửa sổ chính ({v}): {list}. Menu và một số trang sẽ khác nhau nên dễ lệch. Nên dùng cùng phiên bản.',
    'Chrome version differs from the main window ({v}): {list}. Menus and some pages will differ, so expect misses. Use the same version if you can.'
  ],
  'sync.warnLang': [
    'Khác ngôn ngữ với cửa sổ chính ({v}): {list}. Tên mục trong menu và chữ trên trang sẽ khác nhau nên dễ lệch.',
    'Language differs from the main window ({v}): {list}. Menu items and page text will differ, so expect misses.'
  ],
  'sync.openTabs': ['Mở thêm tab còn thiếu cho giống cửa sổ chính: {list}', 'Open the missing tabs to match the main window: {list}'],
  'sync.closeTabs': ['Đóng tab thừa, nội dung chưa lưu trong đó sẽ mất: {list}', 'Close extra tabs, losing anything unsaved in them: {list}'],
  'sync.start': ['Bắt đầu', 'Start'],
  'sync.running': ['Đang đồng bộ', 'Syncing'],
  'sync.paused': ['Đã tạm dừng', 'Paused'],
  'sync.summary': ['{name} → {n} cửa sổ', '{name} → {n} windows'],
  'sync.pause': ['Tạm dừng', 'Pause'],
  'sync.resume': ['Tiếp tục', 'Resume'],
  'sync.stop': ['Dừng', 'Stop'],
  'sync.missed': ['{name}: lệch {n} thao tác.', '{name}: missed {n} actions.'],
  'sync.err.missing': ['Không tìm thấy phần tử tương ứng', 'No matching element'],
  'sync.err.covered': ['Phần tử bị che, có thể do popup', 'Element is covered, possibly by a popup'],
  'sync.err.tab': ['Không có tab tương ứng', 'No matching tab'],
  'sync.err.failed': ['Trang không phản hồi', 'The page did not respond'],
  'pt.colSize': ['Dung lượng', 'Size'],
  'pt.moveGroup': ['Chuyển nhóm', 'Move group'],
  'pt.share': ['Chia sẻ', 'Share'],
  'pt.shareProfile': ['Chia sẻ profile', 'Share profile'],
  'pt.trashTitle': ['Đưa vào thùng rác', 'Move to trash'],
  'pt.arrange': ['Sắp cửa sổ', 'Arrange windows'],
  'pt.arrangeTitle': ['Sắp cửa sổ profile đang chạy thành lưới', 'Arrange running profile windows into a grid'],
  'pt.bulkCreate': ['Tạo hàng loạt', 'Bulk create'],
  'pt.colNotes': ['Ghi chú', 'Notes'],
  'pt.colLastOpen': ['Mở lần cuối', 'Last opened'],
  'pt.colPlatform': ['Nền tảng', 'Platform'],
  'pt.proxyErr': ['Proxy lỗi', 'Proxy error'],
  'pt.checkProxy': ['Kiểm tra mạng', 'Check network'],
  'pt.resetCols': ['Khôi phục độ rộng cột', 'Reset column widths'],
  'pt.colChecked': ['Đã kiểm {ip}', 'Checked {ip}'],
  'pt.noProxy': ['Không proxy', 'No proxy'],
  'pt.noProxyAssigned': ['Chưa gán proxy', 'No proxy assigned'],
  'pt.clone': ['Nhân bản', 'Clone'],
  'clone.title': ['Nhân bản "{name}"', 'Clone "{name}"'],
  'clone.count': ['Số lượng', 'Count'],
  'clone.keepGroup': ['Giữ group nguồn', 'Keep source group'],
  'clone.copyName': ['Chép tên (cho trùng tên)', 'Copy name (allow duplicate)'],
  'clone.copyProxy': ['Chép proxy', 'Copy proxy'],
  'clone.copyCookies': ['Chép cookie hiện tại', 'Copy current cookies'],
  'clone.note': ['Mỗi bản sao có fingerprint mới. Không chép user-data; cookie chỉ chép khi bật.', 'Each clone gets a fresh fingerprint. User-data is not copied; cookies only when enabled.'],
  'clone.action': ['Nhân bản {n}', 'Clone {n}'],
  'clone.done': ['Đã nhân bản {n} profile.', 'Cloned {n} profiles.'],
  'qe.title': ['Sửa nhanh #{n}', 'Quick edit #{n}'],
  'qe.proxyNone': ['Không proxy (profile lab)', 'No proxy (lab profile)'],
  'qe.runningProxy': ['Đang chạy — dừng profile trước khi đổi proxy.', 'Running — stop the profile before changing proxy.'],
  'qe.saved': ['Đã lưu.', 'Saved.'],
  'qe.editProxy': ['Sửa proxy', 'Edit proxy'],
  'qe.editRemark': ['Sửa ghi chú', 'Edit remark'],
  'qe.editField': ['Sửa {f}', 'Edit {f}'],
  'qe.checkNet': ['Kiểm tra mạng', 'Check the network'],
  'qe.checking': ['Đang kiểm…', 'Checking…'],
  'qe.checkNoProxy': ['Chọn proxy trước khi kiểm.', 'Choose a proxy before checking.'],
  'qe.checkOk': ['{ip} · {country} · {ms}ms', '{ip} · {country} · {ms}ms'],
  'pt.exportCookie': ['Xuất cookie', 'Export cookies'],
  'pt.copyId': ['Sao chép ID', 'Copy ID'],
  'pt.arranged': ['Đã sắp {n} cửa sổ.', 'Arranged {n} windows.'],
  'pt.noneRunning': ['Không có profile đang chạy để sắp.', 'No running profiles to arrange.'],
  'pt.exported': ['Đã xuất {n} cookie.', 'Exported {n} cookies.'],
  'pt.import': ['Nhập', 'Import'],
  'pt.importTitle': ['Nhập profile từ file .isola, .csv hoặc .xlsx', 'Import profiles from a .isola, .csv or .xlsx file'],
  'bp.exportTitle': ['Đặt mật khẩu cho file .isola', 'Set a password for the .isola file'],
  'bp.exportNote': [
    'Xuất {n} profile kèm cookie và password proxy. File được mã hóa bằng mật khẩu này; quên mật khẩu thì không mở lại được.',
    'Exports {n} profiles with cookies and proxy passwords. The file is encrypted with this password; if you forget it, the file cannot be opened.'
  ],
  'bp.importTitle': ['Nhập mật khẩu file .isola', 'Enter the .isola file password'],
  'bp.importNote': ['File {file} được bảo vệ bằng mật khẩu.', '{file} is password-protected.'],
  'bp.password': ['Mật khẩu', 'Password'],
  'bp.repeat': ['Nhập lại mật khẩu', 'Repeat password'],
  'bp.export': ['Xuất', 'Export'],
  'bp.tooShort': ['Mật khẩu cần ít nhất {n} ký tự.', 'The password needs at least {n} characters.'],
  'bp.mismatch': ['Hai lần nhập mật khẩu không khớp.', 'The passwords do not match.'],
  'pt.exportedNoCookies': [
    'Đã xuất {n} profile, trong đó {m} profile không có cookie. Nếu đã đăng nhập, hãy mở các profile đó rồi xuất lại.',
    'Exported {n} profiles; {m} have no cookies. If they are logged in, open them and export again.'
  ],
  'pt.exportedProfiles': ['Đã xuất {n} profile ra file .isola.', 'Exported {n} profiles to a .isola file.'],
  'ir.reviewTitle': ['{n} profile đã có trên máy này', '{n} profiles already exist on this machine'],
  'ir.reviewNote': [
    'Cập nhật thay cookie, proxy và cấu hình bằng bản trong file. Bỏ qua giữ nguyên profile trên máy. Tạo mới thêm một profile riêng.',
    'Update replaces cookies, proxy and settings with the file’s version. Skip keeps the profile on this machine. Create new adds a separate profile.'
  ],
  'ir.newCount': ['{n} profile khác trong file chưa có trên máy và sẽ được tạo mới.', '{n} other profiles in the file are new and will be created.'],
  'ir.allUpdate': ['Cập nhật tất cả (trừ mục có cảnh báo)', 'Update all (except flagged ones)'],
  'ir.allSkip': ['Bỏ qua tất cả', 'Skip all'],
  'ir.allCreate': ['Tạo mới tất cả', 'Create all as new'],
  'ir.lastUsed': ['Dùng lần cuối', 'Last used'],
  'ir.local': ['Máy này', 'This machine'],
  'ir.file': ['File', 'File'],
  'ir.never': ['chưa mở', 'never'],
  'ir.action': ['Xử lý', 'Action'],
  'ir.choose': ['Chọn…', 'Choose…'],
  'ir.update': ['Cập nhật', 'Update'],
  'ir.skip': ['Bỏ qua', 'Skip'],
  'ir.create': ['Tạo mới', 'Create new'],
  'ir.matches': ['Trên máy: #{serial} {name}', 'On this machine: #{serial} {name}'],
  'ir.byName': ['Chỉ trùng tên, hãy kiểm tra có đúng cùng profile không.', 'Only the name matches. Check that it is the same profile.'],
  'ir.localNewer': [
    'Trên máy này được dùng gần đây hơn file. Cập nhật có thể làm mất phiên đăng nhập mới.',
    'Used more recently on this machine than in the file. Updating may lose the newer login session.'
  ],
  'ir.running': ['Đang chạy. Đóng profile rồi nhập lại nếu muốn cập nhật.', 'Running. Close it and import again to update.'],
  'ir.archived': ['Đang trong thùng rác. Cập nhật sẽ khôi phục profile.', 'In the trash. Updating restores it.'],
  'ir.noCookies': ['File không có cookie của profile này. Cập nhật sẽ giữ cookie trên máy.', 'The file has no cookies for this profile. Updating keeps the ones on this machine.'],
  'ir.missing': ['Còn {n} profile chưa chọn', '{n} profiles need a choice'],
  'ir.resultTitle': ['Kết quả nhập', 'Import results'],
  'ir.empty': ['File không có profile nào.', 'The file has no profiles.'],
  'ir.outcome': ['Kết quả', 'Result'],
  'ir.notes': ['Ghi chú', 'Notes'],
  'ir.out.created': ['Tạo mới', 'Created'],
  'ir.out.updated': ['Đã cập nhật', 'Updated'],
  'ir.out.skipped': ['Bỏ qua', 'Skipped'],
  'ir.out.failed': ['Lỗi', 'Failed'],
  'ir.note.FINGERPRINT_REGENERATED': ['Fingerprint trong file không hợp với máy này nên đã tạo fingerprint mới.', 'The file’s fingerprint does not suit this machine, so a new one was generated.'],
  'ir.note.FINGERPRINT_KEPT': ['Giữ fingerprint và kernel trên máy vì bản trong file không hợp hoặc cũ hơn.', 'Kept this machine’s fingerprint and kernel; the file’s version is unsuitable or older.'],
  'ir.note.COOKIES_KEPT': ['File không có cookie nên giữ cookie trên máy.', 'The file has no cookies, so this machine’s were kept.'],
  'ir.note.PROXY_PASSWORD_UPDATED': ['Đã đổi mật khẩu proxy theo file, áp dụng cho mọi profile dùng proxy này.', 'Proxy password updated from the file for every profile using this proxy.'],
  'ir.note.RESTORED': ['Đã khôi phục từ thùng rác.', 'Restored from the trash.'],
  'ir.note.LAUNCH_ARGS_FROM_FILE': [
    'Đã lấy cờ Chrome từ file. Nếu file do người khác gửi, hãy kiểm tra trong phần sửa profile.',
    'Chrome flags were taken from the file. If someone else sent it, review them in the profile editor.'
  ],
  'ir.note.LAUNCH_ARGS_BLOCKED': [
    'Đã bỏ cờ Chrome có thể chạy chương trình khác trên máy.',
    'Removed Chrome flags that can run other programs on this machine.'
  ],
  'ir.note.NAME_AMBIGUOUS': ['Có nhiều profile cùng tên nên không tự nhận ra được, đã tạo mới.', 'Several profiles share this name, so no match was made and a new one was created.'],
  'pt.closeFirst': ['Đóng {n} profile đang chạy trước khi đưa vào thùng rác.', 'Close {n} running profiles before moving to trash.'],
  'pt.confirmTrash': ['Đưa {n} profile vào thùng rác? Dữ liệu trình duyệt được giữ lại, khôi phục được trong tab Thùng rác.', 'Move {n} profiles to trash? Browser data is kept and can be restored in the Trash tab.'],
  'pt.emptyNone': ['Chưa có profile nào. Bấm "Tạo profile".', 'No profiles yet. Click "Create profile".'],
  'pt.emptyFilter': ['Không có profile khớp bộ lọc.', 'No profiles match the filter.'],
  'pt.total': ['Tổng: {n}', 'Total: {n}'],
  'pt.perPage': ['{n}/trang', '{n}/page'],

  // ---- Bulk create dialog ----
  'bc.title': ['Tạo profile hàng loạt', 'Bulk create profiles'],
  'bc.count': ['Số lượng', 'Count'],
  'bc.pattern': ['Mẫu tên', 'Name pattern'],
  'bc.patternHint': ['{a} là số thứ tự. Không có {a} thì số được nối vào cuối.', '{a} is the index. Without {a}, the number is appended.'],
  'bc.startAt': ['Bắt đầu từ', 'Start at'],
  'bc.platform': ['Nền tảng', 'Platform'],
  'bc.startUrls': ['URL khởi động', 'Start URLs'],
  'bc.startUrlsPh': ['Mỗi dòng một URL http/https', 'One http/https URL per line'],
  'bc.noProxyLab': ['Không proxy (lab)', 'No proxy (lab)'],
  'bc.rotate': ['Gán xoay vòng', 'Assign round-robin'],
  'bc.noProxyYet': ['Chưa có proxy nào. Thêm ở mục Proxy.', 'No proxies yet. Add them in Proxy.'],
  'bc.rotateHint': ['{s} proxy được chọn. {n} profile sẽ gán xoay vòng (1:1 nếu đủ số lượng).', '{s} proxies selected. {n} profiles will be assigned round-robin (1:1 if enough).'],
  'bc.labMark': ['Đánh dấu lab (không ép timezone/ngôn ngữ theo IP proxy)', 'Mark as lab (do not force timezone/language from proxy IP)'],
  'bc.create': ['Tạo {n} profile', 'Create {n} profiles'],
  'bc.errCount': ['Số lượng phải từ 1 trở lên.', 'Count must be at least 1.'],
  'bc.errPattern': ['Nhập mẫu tên.', 'Enter a name pattern.'],
  'bc.errProxy': ['Chọn ít nhất một proxy để gán xoay vòng.', 'Select at least one proxy for round-robin.'],
  'bc.confirmNoProxy': ['Không gán proxy: các profile này là profile lab (mở bằng IP máy). Tiếp tục?', 'No proxy assigned: these are lab profiles (open with the machine IP). Continue?'],
  'bc.doneErrors': ['Đã tạo {c}/{n} profile. {e} lỗi (vd dòng {i}: {r}).', 'Created {c}/{n} profiles. {e} errors (e.g. row {i}: {r}).']
})

addDict({
  // ---- check via ----
  'uid.nav': ['Check via', 'Check via'],
  'uid.title': ['Check via live / die', 'Check via live / die'],
  'uid.note': [
    'Dán UID (mỗi dòng một via; nhận cả dòng uid|pass|2fa… hoặc link profile.php?id=…). Check qua ảnh đại diện công khai, không cần đăng nhập. Chỉ áp dụng cho via (tài khoản cá nhân) và page; ID Business Manager không check được theo cách này.',
    'Paste UIDs (one account per line; uid|pass|2fa… lines and profile.php?id=… links work too). Checked via the public profile picture, no login needed. Works for personal accounts and pages; Business Manager IDs cannot be checked this way.'
  ],
  'uid.input': ['Danh sách UID', 'UID list'],
  'uid.found': ['{n} UID', '{n} UIDs'],
  'uid.run': ['Check', 'Check'],
  'uid.running': ['Đang check {d}/{n}…', 'Checking {d}/{n}…'],
  'uid.copy': ['Sao chép', 'Copy'],
  'uid.copied': ['Đã sao chép {n} UID', 'Copied {n} UIDs'],
  'uid.export': ['Xuất CSV', 'Export CSV'],
  'uid.empty': ['Chưa có', 'None yet'],
  'uid.recheck': ['Check lại mục Error', 'Recheck errors']
})
