# Gán AppUserModelID (và tên hiển thị) cho các cửa sổ hiển thị của một tiến trình,
# để Windows tách chúng thành nhóm taskbar riêng. Dùng cho cửa sổ Chrome của profile Isola.
param(
  [Parameter(Mandatory=$true)][int]$ProcessId,
  [Parameter(Mandatory=$true)][string]$Aumid,
  [string]$DisplayName = "",
  [switch]$Query  # chỉ đọc AUMID hiện tại (để kiểm thử)
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;

namespace IsolaWin {

[StructLayout(LayoutKind.Sequential)]
public struct PROPERTYKEY { public Guid fmtid; public uint pid; }

[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPropertyStore {
  int GetCount(out uint c);
  int GetAt(uint i, out PROPERTYKEY k);
  int GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
  int SetValue(ref PROPERTYKEY k, ref PROPVARIANT v);
  int Commit();
}

[StructLayout(LayoutKind.Explicit)]
public struct PROPVARIANT {
  [FieldOffset(0)] public ushort vt;
  [FieldOffset(8)] public IntPtr p;
}

public static class Native {
  [DllImport("shell32.dll")]
  public static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, out IPropertyStore pps);
  [DllImport("propsys.dll", CharSet=CharSet.Unicode, PreserveSig=false)]
  public static extern void InitPropVariantFromString(string psz, out PROPVARIANT ppropvar);
  [DllImport("ole32.dll")]
  public static extern int PropVariantClear(ref PROPVARIANT pvar);

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

  public static readonly Guid IID_IPropertyStore = new Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99");
  // PKEY_AppUserModel_ID / RelaunchDisplayNameResource
  public static PROPERTYKEY PKEY_ID = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
  public static PROPERTYKEY PKEY_NAME = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 4 };

  public static List<IntPtr> TopWindowsOfPid(uint target) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      if (GetWindow(h, 4) != IntPtr.Zero) return true; // GW_OWNER != 0 → cửa sổ con
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == target) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static string GetId(IntPtr h) {
    var iid = IID_IPropertyStore; IPropertyStore ps;
    if (SHGetPropertyStoreForWindow(h, ref iid, out ps) != 0) return null;
    PROPVARIANT v; var k = PKEY_ID;
    if (ps.GetValue(ref k, out v) != 0) return null;
    string s = v.vt == 31 && v.p != IntPtr.Zero ? Marshal.PtrToStringUni(v.p) : null;
    PropVariantClear(ref v);
    return s;
  }

  public static bool SetId(IntPtr h, string id, string name) {
    var iid = IID_IPropertyStore; IPropertyStore ps;
    if (SHGetPropertyStoreForWindow(h, ref iid, out ps) != 0) return false;
    PROPVARIANT pv; InitPropVariantFromString(id, out pv);
    var k = PKEY_ID; ps.SetValue(ref k, ref pv); PropVariantClear(ref pv);
    if (!string.IsNullOrEmpty(name)) {
      PROPVARIANT pn; InitPropVariantFromString(name, out pn);
      var kn = PKEY_NAME; ps.SetValue(ref kn, ref pn); PropVariantClear(ref pn);
    }
    ps.Commit();
    return true;
  }
}
}
'@

$wins = [IsolaWin.Native]::TopWindowsOfPid([uint32]$ProcessId)
if ($Query) {
  foreach ($h in $wins) { Write-Output ("{0}: {1}" -f $h, [IsolaWin.Native]::GetId($h)) }
} else {
  $n = 0
  foreach ($h in $wins) { if ([IsolaWin.Native]::SetId($h, $Aumid, $DisplayName)) { $n++ } }
  Write-Output ("set {0} window(s)" -f $n)
}
