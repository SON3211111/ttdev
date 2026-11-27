# Read-only overview of DEV / TEST / PROD containers, endpoints, indexers and disk. Changes nothing.
. "$PSScriptRoot\_lib.ps1"

function Get-Row([string]$Group, [string]$Name) {
  $state = Get-ContainerState $Name
  $ports = if ($state -eq 'running') { (Invoke-Docker -Arguments @('port', $Name) -AllowFailure) -join '; ' } else { '' }
  [pscustomobject]@{ Env = $Group; Container = $Name; State = $state; Published = $ports }
}
$rows = @()
foreach ($n in @($Cfg.Dev.Frontend, $Cfg.Dev.Backend, $Cfg.Dev.Ai, $Cfg.Dev.Indexer)) { $rows += Get-Row 'DEV/TEST' $n }
foreach ($n in $Cfg.Shared) { $rows += Get-Row 'SHARED' $n }
foreach ($n in @($Cfg.Test.Frontend, $Cfg.Test.Backend, $Cfg.Test.Ai, $Cfg.Test.Indexer)) { $rows += Get-Row 'LEGACY(rollback)' $n }
$rows | Format-Table -AutoSize | Out-Host

$checks = [ordered]@{ 'frontend 5174' = 'http://127.0.0.1:5174/'; 'backend 18160' = 'http://127.0.0.1:18160/api/health'; 'ai 18000' = 'http://127.0.0.1:18000/health' }
foreach ($k in $checks.Keys) { Write-Host ("{0,-20} HTTP {1}" -f $k, (Test-Http $checks[$k] 5)) }

$prodCount = @(Invoke-Docker -ProdReadOnly -Arguments @('ps', '--filter', 'label=com.docker.compose.project=ttech-production', '--format', '{{.Names}}')).Count
Write-Host "PROD running containers: $prodCount (details: prod-status.ps1)"

Invoke-Docker -Arguments @('system', 'df') | Out-Host
$vhdx = Join-Path $env:LOCALAPPDATA 'Docker\wsl\disk\docker_data.vhdx'
if (Test-Path $vhdx) { Write-Host ("Docker data disk: {0} ({1:N2} GB)" -f $vhdx, ((Get-Item $vhdx).Length / 1GB)) }
Write-Host ("Free space: C: {0} GB, D: {1} GB" -f (Get-DriveFreeGB 'C'), (Get-DriveFreeGB 'D'))
