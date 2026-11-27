# Shared guards for dev/test/prod scripts. Dot-source only:  . "$PSScriptRoot\_lib.ps1"
# Windows PowerShell 5.1 compatible. ASCII only.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$script:DevCompose = @('compose', '--project-directory', $Root)
$script:ProdCompose = @('compose', '-p', 'ttech-production', '-f', (Join-Path $Root 'docker-compose.yml'), '-f', (Join-Path $Root 'compose.production.yml'))

# Fixed environment map. Scripts never touch anything outside these names.
$script:Cfg = @{
  # Unified development/test environment: `docker compose up -d` in D:\dev (project dev + docker-compose.override.yml).
  Dev  = @{ Network = 'dev_default'; Database = 'ttech_demo'; FrontendPort = 5174; BackendPort = 18160
            Frontend = 'dev-frontend'; Backend = 'dev-backend'; Ai = 'dev-ai'; Indexer = 'dev-assistant-index-1' }
  # Legacy manual TEST containers, kept stopped for rollback only.
  Test = @{ Frontend = 'ttech-demo-frontend'; Backend = 'ttech-demo-backend'; Ai = 'ttech-rag-eval-ai'; Indexer = 'ttech-demo-assistant-index'
            Candidate = 'ttech-test-backend'; CandidateFrontend = 'ttech-test-frontend' }
  Shared = @('dev-sqlserver', 'dev-ollama', 'dev-qdrant')
  Prod = @{ Project = 'ttech-production'; Network = 'ttech-production_default'; Database = 'ttech' }
}

# Returns the docker sub-command (skipping "compose -p X -f Y ..." global options).
function Get-DockerVerb([string[]]$Arguments) {
  $i = 0
  if ($Arguments[0] -eq 'compose') {
    $i = 1
    while ($i -lt $Arguments.Count -and $Arguments[$i].StartsWith('-')) { $i += 2 }
  }
  if ($i -ge $Arguments.Count) { return '' }
  return $Arguments[$i]
}

# Every docker call goes through here. Blocks destructive/build/recreate commands and any production
# target unless -ProdReadOnly is given (then only read-only verbs are allowed).
function Invoke-Docker {
  param([Parameter(Mandatory)][string[]]$Arguments, [switch]$ProdReadOnly, [switch]$AllowFailure)
  $verb = Get-DockerVerb $Arguments
  $joined = ' ' + ($Arguments -join ' ') + ' '
  $blockedVerbs = @('down', 'rm', 'rmi', 'prune', 'build', 'buildx', 'builder', 'kill', 'push', 'pull', 'commit', 'import', 'load')
  if ($blockedVerbs -contains $verb) { throw "Blocked docker command: $joined" }
  if (@('volume', 'network', 'image', 'container', 'system') -contains $verb -and $joined -match ' (rm|prune|remove) ') { throw "Blocked docker command: $joined" }
  foreach ($flag in @('--build', '--force-recreate', '--remove-orphans', '--volumes', '--always-recreate-deps')) { if ($Arguments -contains $flag) { throw "Blocked flag $flag" } }
  $touchesProd = $joined -match 'ttech-production|compose\.production\.yml|ttech-production_default'
  if ($touchesProd -and -not $ProdReadOnly) { throw "Production target blocked: $joined" }
  if ($ProdReadOnly -and @('ps', 'inspect', 'port', 'stats', 'logs', 'images') -notcontains $verb) { throw "Only read-only commands are allowed for production: $joined" }
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $output = & docker @Arguments 2>&1 | ForEach-Object { "$_" }; $code = $LASTEXITCODE }
  finally { $ErrorActionPreference = $previous }
  if ($code -ne 0 -and -not $AllowFailure) { throw "docker failed ($code): $joined`n$($output -join "`n")" }
  $script:LastDockerExit = $code
  return $output
}

function Get-ContainerState([string]$Name) {
  $state = Invoke-Docker -Arguments @('inspect', '--format', '{{.State.Status}}', $Name) -AllowFailure
  if ($script:LastDockerExit -ne 0) { return 'missing' }
  return ($state | Select-Object -First 1).Trim()
}

function Get-ContainerEnv([string]$Name) {
  $lines = Invoke-Docker -Arguments @('inspect', '--format', '{{range .Config.Env}}{{println .}}{{end}}', $Name)
  $map = @{}
  foreach ($text in $lines) { $i = $text.IndexOf('='); if ($i -gt 0) { $map[$text.Substring(0, $i)] = $text.Substring($i + 1) } }
  return $map
}

function Get-ContainerNetworks([string]$Name) {
  $text = (Invoke-Docker -Arguments @('inspect', '--format', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}', $Name)) -join ' '
  return @($text.Trim() -split '\s+' | Where-Object { $_ })
}

# Database / network / side-effect guard for a backend-like container. Never prints secret values.
function Assert-Target([string]$Name, [string]$Database, [string]$Network, [switch]$RequireNoMigrate) {
  $envMap = Get-ContainerEnv $Name
  if ($envMap['SQLSERVER_DATABASE'] -eq $Cfg.Prod.Database) { throw "$Name points to the production database" }
  if ($envMap.ContainsKey('SQLSERVER_DATABASE') -and $envMap['SQLSERVER_DATABASE'] -ne $Database) { throw "$Name points to database '$($envMap['SQLSERVER_DATABASE'])', expected '$Database'" }
  $networks = Get-ContainerNetworks $Name
  if ($networks -contains $Cfg.Prod.Network) { throw "$Name is attached to the production network" }
  if ($networks -notcontains $Network) { throw "$Name is not on network $Network (found: $($networks -join ','))" }
  if ($RequireNoMigrate -and $envMap['SQLSERVER_AUTO_MIGRATE'] -ne 'false') { throw "$Name has SQLSERVER_AUTO_MIGRATE='$($envMap['SQLSERVER_AUTO_MIGRATE'])'; expected false" }
}

# A host port must be free, or already published by the expected container.
function Assert-Port([int]$Port, [string]$Owner) {
  $listening = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
  if (-not $listening.Count) { return }
  $published = (Invoke-Docker -Arguments @('port', $Owner) -AllowFailure) -join ' '
  if ($published -notmatch ":$Port(\s|$)") { throw "Port $Port is already in use by another process (pid $($listening[0].OwningProcess))" }
}

# Returns $true when the container's host port mapping is actually published.
function Test-Published([string]$Name, [int]$Port) {
  $published = (Invoke-Docker -Arguments @('port', $Name) -AllowFailure) -join ' '
  return $published -match ":$Port(\s|$)"
}

function Test-Http([string]$Url, [int]$Seconds = 5) {
  try { $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $Seconds; return [int]$r.StatusCode } catch { return 0 }
}

function Wait-Http([string]$Url, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) { if ((Test-Http $Url 5) -eq 200) { return $true }; Start-Sleep -Seconds 3 }
  return $false
}

# Indexers write to the DB (auto migration) and to Qdrant. They must be stopped, created-only or paused.
function Assert-IndexerIdle([string]$Name) {
  $state = Get-ContainerState $Name
  if ($state -eq 'running') { throw "$Name is running. Pause or stop it first (indexers write DB and vectors)." }
}

function Test-TestRunning {
  foreach ($name in @($Cfg.Test.Backend, $Cfg.Test.Candidate, $Cfg.Test.Frontend, $Cfg.Test.CandidateFrontend)) { if ((Get-ContainerState $name) -eq 'running') { return $true } }
  return $false
}

function Get-DriveFreeGB([string]$Letter) { return [math]::Round((Get-PSDrive $Letter).Free / 1GB, 2) }
function Write-Step([string]$Text) { Write-Host "[*] $Text" }
