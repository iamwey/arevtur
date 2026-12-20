# Runs suites of this folder against the isolated copy that prepare.js made, one after the other.
# Each suite starts the copy anew, drives it over the Chrome DevTools Protocol and stops it again;
# only processes of the copy are stopped. Output goes to one file per suite, a summary to the console.
# usage: pwsh test/e2e/run.ps1 [-Suites price-check,card,status,gone,whisper,needs] [-Copy <folder>] [-Out <folder>]
param(
    [string[]]$Suites = @('price-check', 'card', 'status', 'gone', 'whisper', 'needs'),
    [string]$Copy = $(if ($env:AREVTUR_TEST_COPY) { $env:AREVTUR_TEST_COPY } else { Join-Path $PSScriptRoot '.copy' }),
    [string]$Out = (Join-Path $PSScriptRoot '.out'),
    [int]$Port = 9347
)
$Copy = (Resolve-Path $Copy).Path
New-Item -ItemType Directory -Force $Out | Out-Null
$canned = Join-Path $PSScriptRoot 'fixtures\canned-listings.json'
# what each suite is given after the port, and the settings it starts from
$known = @{
    'price-check' = @{ args = @((Join-Path $Out 'shots-price-check')); config = 'config' }
    'card'        = @{ args = @((Join-Path $Out 'shots-card')); config = 'config' }
    'status'      = @{ args = @($canned); config = 'config' }
    'gone'        = @{ args = @($canned, 'gone'); config = 'config' }
    'whisper'     = @{ args = @(); config = 'config' }
    'needs'       = @{ args = @($canned); config = 'config-premigration' }
}

function Get-CopyProcess {
    Get-CimInstance Win32_Process -Filter "Name='arevtur.exe' OR Name='pobLuaHost.exe'" |
        Where-Object { $_.ExecutablePath -like "$Copy\*" }
}
function Stop-Copy {
    Get-CopyProcess | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
}

$failed = 0
foreach ($suite in $Suites) {
    $run = $known[$suite]
    if (-not $run) { "${suite}: no such suite"; $failed++; continue }
    $run.args | Where-Object { $_ -like '*shots-*' } | ForEach-Object { New-Item -ItemType Directory -Force $_ | Out-Null }
    Stop-Copy
    node (Join-Path $PSScriptRoot 'use-config.js') $Copy $run.config
    $env:APPDATA = Join-Path $Copy 'appdata'
    $env:AREVTUR_TEST_PROFILE = Join-Path $Copy 'profile'
    Start-Process (Join-Path $Copy 'app\arevtur.exe') -ArgumentList "--remote-debugging-port=$Port", '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding' | Out-Null
    $file = Join-Path $Out "$suite.txt"
    $suiteArgs = $run.args
    node (Join-Path $PSScriptRoot "$suite-test.js") $Port @suiteArgs 2>&1 | ForEach-Object { [string]$_ } | Out-File -Encoding utf8 $file
    Stop-Copy
    $summary = (Get-Content $file | Select-String -Pattern 'passed|CRASHED' | Select-Object -Last 1)
    if (-not $summary -or "$summary" -notmatch '\b0 failed' -or "$summary" -match 'CRASHED') { $failed++ }
    "${suite}: $summary | copy processes left: $(@(Get-CopyProcess).Count)"
}
exit $failed
