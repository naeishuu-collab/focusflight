# FocusFlight をこのユーザーだけにインストール、または更新します。管理者権限は使いません。
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1            ビルドして配置
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -SkipBuild 前回のビルドを配置
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Rollback  ひとつ前の版に戻す
param([switch]$SkipBuild, [switch]$NoLaunch, [switch]$Rollback)
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot
$built = Join-Path $root 'src-tauri\target\release\FocusFlight.exe'
$dir = Join-Path $env:LOCALAPPDATA 'Programs\FocusFlight'
$exe = Join-Path $dir 'FocusFlight.exe'
$previous = Join-Path $dir 'FocusFlight.previous.exe'
$data = Join-Path $env:LOCALAPPDATA 'app.kumoji.focusflight'

if ($Rollback) { $built = $previous }
elseif (-not $SkipBuild) {
    Push-Location $root
    try {
        npm.cmd run tauri build -- --no-bundle
        if ($LASTEXITCODE) { throw 'ビルドに失敗しました。インストール済みのアプリは変更していません。' }
    } finally { Pop-Location }
}
if (-not (Test-Path $built)) { throw "配置する実行ファイルがありません: $built" }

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

# 途中で失敗しても壊れた実行ファイルが残らないよう、写してから入れ替える。前の版と、更新前の記録の写しを残す。
Copy-Item $built "$exe.new" -Force
if ((Test-Path $exe) -and (Get-FileHash $exe).Hash -ne (Get-FileHash "$exe.new").Hash) {
    Copy-Item $exe $previous -Force
    $copy = Join-Path $data 'before-update'
    New-Item -ItemType Directory -Force $copy | Out-Null
    Get-ChildItem $data -Filter 'focusflight.db*' -File | Copy-Item -Destination $copy -Force
}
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
if (-not $NoLaunch) {
    $app = Start-Process $exe -PassThru
    # すぐに終わってしまう版なら、前の版へ戻す。
    if ($app.WaitForExit(6000)) {
        if ((Test-Path $previous) -and -not $Rollback) {
            Copy-Item $previous $exe -Force
            Start-Process $exe
            throw '新しい版が起動しなかったため、前の版に戻しました。'
        }
        throw '起動を確認できませんでした。'
    }
    Write-Host "起動を確認しました: $((Get-Item $exe).VersionInfo.ProductVersion)"
}
