# Read-only status of PROD (compose project ttech-production, database ttech). Changes nothing.
. "$PSScriptRoot\_lib.ps1"

$rows = Invoke-Docker -ProdReadOnly -Arguments @('ps', '-a', '--filter', 'label=com.docker.compose.project=ttech-production',
  '--format', '{{.Names}}|{{.Status}}|{{.Ports}}')
$rows | ForEach-Object { $p = $_.Split('|'); [pscustomobject]@{ Container = $p[0]; Status = $p[1]; Ports = $p[2] } } | Format-Table -AutoSize | Out-Host

$frontend = (Invoke-Docker -ProdReadOnly -Arguments @('ps', '--filter', 'label=com.docker.compose.project=ttech-production',
  '--filter', 'label=com.docker.compose.service=frontend', '--format', '{{.Names}}')) | Select-Object -First 1
if ($frontend) {
  $binding = (Invoke-Docker -ProdReadOnly -Arguments @('port', $frontend, '8443')) | Select-Object -First 1
  if ($binding) {
    $hostPort = $binding.Trim()
    $code = & curl.exe -k -s -o NUL -w '%{http_code}' --max-time 10 "https://$hostPort/"
    Write-Step "PROD HTTPS https://$hostPort/ -> $code"
  }
}
# Isolation check: no DEV/TEST container may sit on the production network.
$intruders = (Invoke-Docker -ProdReadOnly -Arguments @('ps', '--filter', "network=$($Cfg.Prod.Network)", '--format', '{{.Names}}')) |
  Where-Object { $_ -and $_ -notmatch '^ttech-production-' }
if ($intruders) { Write-Warning "Non-production containers on $($Cfg.Prod.Network): $($intruders -join ', ')" } else { Write-Step 'Production network isolation OK' }
