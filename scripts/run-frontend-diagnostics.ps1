$ErrorActionPreference = 'Stop'
$diagnosticDir = Join-Path $env:LOCALAPPDATA 'SUW-Translation'
$diagnosticKey = $null
$diagnosticMailKey = $null
$diagnosticMutex = New-Object System.Threading.Mutex($false, 'Local\SUW-Frontend-Diagnostics')
if (-not $diagnosticMutex.WaitOne(0)) { $diagnosticMutex.Dispose(); exit 0 }
try {
    $diagnosticKey = Get-Content -LiteralPath (Join-Path $diagnosticDir 'key.dpapi') | ConvertTo-SecureString
    $diagnosticMailKey = Get-Content -LiteralPath (Join-Path $diagnosticDir 'review-smtp.dpapi') | ConvertTo-SecureString
    $env:SUPABASE_URL = 'https://ypuazpntnydcgvlkwqno.supabase.co'
    $env:SUPABASE_SERVICE_ROLE_KEY = [System.Net.NetworkCredential]::new('', $diagnosticKey).Password
    $env:SUW_REVIEW_SMTP = Get-Content -LiteralPath (Join-Path $diagnosticDir 'review-smtp.json') -Raw -Encoding UTF8
    $env:SUW_REVIEW_SMTP_PASSWORD = [System.Net.NetworkCredential]::new('', $diagnosticMailKey).Password
    $diagnosticRuntime = Join-Path $diagnosticDir 'frontend-runtime.json'
    $diagnosticOptions = if (Test-Path -LiteralPath $diagnosticRuntime) { Get-Content -LiteralPath $diagnosticRuntime -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
    $env:SUW_SMTP_PROXY = if ($env:https_proxy) { $env:https_proxy } else { $diagnosticOptions.proxy }
    if (-not $env:https_proxy -and $diagnosticOptions.proxy) { $env:https_proxy = $diagnosticOptions.proxy }
    $diagnosticPython = if ($diagnosticOptions.python) { $diagnosticOptions.python } else { 'python' }
    & $diagnosticPython (Join-Path $PSScriptRoot 'collect-frontend-events.py')
    if ($LASTEXITCODE -ne 0) { throw 'Diagnostics collection failed; check local configuration and network.' }
} finally {
    Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY, Env:SUW_REVIEW_SMTP_PASSWORD, Env:SUW_REVIEW_SMTP, Env:SUPABASE_URL, Env:SUW_SMTP_PROXY -ErrorAction SilentlyContinue
    if ($diagnosticKey) { $diagnosticKey.Dispose() }
    if ($diagnosticMailKey) { $diagnosticMailKey.Dispose() }
    $diagnosticMutex.ReleaseMutex()
    $diagnosticMutex.Dispose()
}
