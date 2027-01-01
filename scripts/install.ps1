# FocusFlight をこのユーザーだけにインストール、または更新します。管理者権限は使いません。
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1            ビルドして配置
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -SkipBuild 前回のビルドを配置
param([switch]$SkipBuild, [switch]$NoLaunch)
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot
$built = Join-Path $root 'src-tauri\target\release\FocusFlight.exe'
$dir = Join-Path $env:LOCALAPPDATA 'Programs\FocusFlight'
$exe = Join-Path $dir 'FocusFlight.exe'

if (-not $SkipBuild) {
    Push-Location $root
    try {
        npm.cmd run tauri build -- --no-bundle
        if ($LASTEXITCODE) { throw 'ビルドに失敗しました。インストール済みのアプリは変更していません。' }
    } finally { Pop-Location }
}
if (-not (Test-Path $built)) { throw "ビルド済みの実行ファイルがありません: $built" }

# 同じ名前の別アプリを上書きしない。
if (Test-Path $exe) {
    if ((Get-Item $exe).VersionInfo.ProductName -ne 'FocusFlight') { throw "別のアプリが見つかったため中止しました: $exe" }
} elseif ((Test-Path $dir) -and (Get-ChildItem $dir -Force)) {
    throw "FocusFlight のものではないファイルがあるため中止しました: $dir"
}
New-Item -ItemType Directory -Force $dir | Out-Null

# 起動中なら終了を頼む。飛行中の記録は保存され、次の起動で再開できる。
$running = Get-Process FocusFlight -ErrorAction SilentlyContinue | Where-Object Path -eq $exe
if ($running) {
    Start-Process $exe '--quit' -Wait
    $running | Wait-Process -Timeout 15
}

# 途中で失敗しても壊れた実行ファイルが残らないよう、写してから入れ替える。
Copy-Item $built "$exe.new" -Force
Move-Item "$exe.new" $exe -Force
Copy-Item (Join-Path $PSScriptRoot 'uninstall.ps1') $dir -Force

$shell = New-Object -ComObject WScript.Shell
foreach ($folder in 'Desktop', 'Programs') {
    $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath($folder)) 'FocusFlight.lnk'))
    if ($link.TargetPath -and $link.TargetPath -ne $exe) {
        Write-Warning "別のアプリを指すショートカットは変更しません: $($link.FullName)"
        continue
    }
    $link.TargetPath = $exe
    $link.WorkingDirectory = $dir
    $link.IconLocation = "$exe,0"
    $link.Description = '空の旅で集中するフォーカスタイマー'
    $link.Save()
    Write-Host "ショートカット: $($link.FullName)"
}
Write-Host "インストール先: $exe"
if (-not $NoLaunch) { Start-Process $exe }
