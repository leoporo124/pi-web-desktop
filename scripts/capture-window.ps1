param([Parameter(Mandatory=$true)][long]$Handle, [Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PiCaptureWindow {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
}
'@
$window = [IntPtr]$Handle
if (-not [PiCaptureWindow]::IsWindowVisible($window)) { throw 'Test window is not visible' }
$rect = New-Object PiCaptureWindow+Rect
if (-not [PiCaptureWindow]::GetWindowRect($window, [ref]$rect)) { throw 'Cannot locate test window' }
$bitmap = New-Object System.Drawing.Bitmap ($rect.right - $rect.left), ($rect.bottom - $rect.top)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
  # Capture only this HWND, including child surfaces, without reading unrelated
  # desktop pixels if another app takes focus while tests are running.
  $dc = $graphics.GetHdc()
  try {
    if (-not [PiCaptureWindow]::PrintWindow($window, $dc, 2)) { throw 'Native window capture failed' }
  } finally { $graphics.ReleaseHdc($dc) }
  $bitmap.Save($Output, [System.Drawing.Imaging.ImageFormat]::Png)
} finally { $graphics.Dispose(); $bitmap.Dispose() }
