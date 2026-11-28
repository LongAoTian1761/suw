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
    $env:SUW_REVIEW_SMTP = Get-Content -LiteralPath (Join-Path $diagnosticDir 'review-smtp.json') -Raw
    $env:SUW_REVIEW_SMTP_PASSWORD = [System.Net.NetworkCredential]::new('', $diagnosticMailKey).Password
    & python (Join-Path $PSScriptRoot 'collect-frontend-events.py')
    if ($LASTEXITCODE -ne 0) { throw '日志收集失败，请检查本地配置和网络。' }
} finally {
    Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY, Env:SUW_REVIEW_SMTP_PASSWORD, Env:SUW_REVIEW_SMTP, Env:SUPABASE_URL -ErrorAction SilentlyContinue
    if ($diagnosticKey) { $diagnosticKey.Dispose() }
    if ($diagnosticMailKey) { $diagnosticMailKey.Dispose() }
    $diagnosticMutex.ReleaseMutex()
    $diagnosticMutex.Dispose()
}
