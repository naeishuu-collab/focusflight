# CPU, memory and GPU of a running FocusFlight, WebView2 child processes included.
#   powershell -ExecutionPolicy Bypass -File tools\measure.ps1 -Seconds 15 -Label background
param([int]$Seconds = 15, [string]$Label = '', [int]$Id = (Get-Process FocusFlight | Select-Object -First 1).Id)
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
$tree = @($Id)
for ($i = 0; $i -lt $tree.Count; $i++) { $tree += @($all | Where-Object ParentProcessId -eq $tree[$i] | ForEach-Object ProcessId) }

function CpuMs { ($tree | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue } | ForEach-Object { $_.TotalProcessorTime.TotalMilliseconds } | Measure-Object -Sum).Sum }
$clock = [Diagnostics.Stopwatch]::StartNew(); $before = CpuMs
$gpu = @()
while ($clock.Elapsed.TotalSeconds -lt $Seconds) {
    Start-Sleep -Milliseconds 1500
    # 3D engine time per process, as Task Manager counts it.
    $gpu += (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE '%engtype_3D'" |
        Where-Object { $tree -contains [int]($_.Name -split '_')[1] } | Measure-Object UtilizationPercentage -Sum).Sum
}
$cpu = ((CpuMs) - $before) / $clock.Elapsed.TotalMilliseconds / [Environment]::ProcessorCount * 100
$mem = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $tree -contains $_.IDProcess }
[pscustomobject]@{
    label = $Label; processes = @($mem).Count
    cpuPercent = [math]::Round($cpu, 2)
    ramMB = [math]::Round(($mem | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB, 1)
    rustMB = [math]::Round(($mem | Where-Object IDProcess -eq $Id).WorkingSetPrivate / 1MB, 1)
    gpuPercent = [math]::Round(($gpu | Measure-Object -Average).Average, 1)
    parts = (($mem | Sort-Object WorkingSetPrivate -Descending | ForEach-Object { '{0}={1}' -f $_.Name, [math]::Round($_.WorkingSetPrivate / 1MB) }) -join ' ')
} | ConvertTo-Json -Compress
