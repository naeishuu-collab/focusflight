# FocusFlight をアンインストールします。飛行記録と設定は残します。
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1               アプリだけを削除
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1 -RemoveData   記録と設定も削除（確認あり）
param([switch]$RemoveData)
$ErrorActionPreference = 'Stop'

$id = 'app.kumoji.focusflight'
$dir = Join-Path $env:LOCALAPPDATA 'Programs\FocusFlight'
$exe = Join-Path $dir 'FocusFlight.exe'
$data = Join-Path $env:LOCALAPPDATA $id

$running = Get-Process FocusFlight -ErrorAction SilentlyContinue | Where-Object Path -eq $exe
if ($running) {
    Start-Process $exe '--quit' -Wait
    $running | Wait-Process -Timeout 15
}

$shell = New-Object -ComObject WScript.Shell
foreach ($folder in 'Desktop', 'Programs') {
    $path = Join-Path ([Environment]::GetFolderPath($folder)) 'FocusFlight.lnk'
    if ((Test-Path $path) -and $shell.CreateShortcut($path).TargetPath -eq $exe) { Remove-Item $path }
}
# 自動起動と通知の登録。
Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' FocusFlight -ErrorAction SilentlyContinue
Remove-Item "HKCU:\Software\Classes\AppUserModelId\$id" -Recurse -ErrorAction SilentlyContinue

# 自分が置いたファイルだけを消し、フォルダーは空のときだけ消す。
foreach ($file in $exe, "$exe.new", (Join-Path $dir 'FocusFlight.previous.exe'), (Join-Path $dir 'uninstall.ps1')) { if (Test-Path $file) { Remove-Item $file } }
if ((Test-Path $dir) -and -not (Get-ChildItem $dir -Force)) { Remove-Item $dir }
Write-Host 'FocusFlight を削除しました。'

if ($RemoveData -and (Test-Path $data)) {
    Remove-Item $data -Recurse -Confirm
} elseif (Test-Path $data) {
    Write-Host "飛行記録と設定は残しています: $data"
}
