# 운영 서버 실행 도우미. 사용법은 저장소 폴더에서:  .\prod help
# 절차의 근거는 docs/OPERATIONS.md. 이 파일은 UTF-8(BOM)으로 저장한다(Windows PowerShell 5.1 한글).
param(
  [Parameter(Position = 0)][string]$Command = 'help',
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest
)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$EnvFile = Join-Path $Root '.env.production.local'
$Prod = @('compose', '--env-file', $EnvFile, '-p', 'ttech-production',
  '-f', (Join-Path $Root 'docker-compose.yml'), '-f', (Join-Path $Root 'compose.production.yml'))
$CoreServices = @('sqlserver', 'db-init', 'backend', 'frontend', 'db-backup')
$AiServices = @('ai', 'ollama', 'qdrant', 'assistant-index')

function Write-Step([string]$Text) { Write-Host "[*] $Text" -ForegroundColor Cyan }
function Stop-WithError([string]$Text) { Write-Host "[!] $Text" -ForegroundColor Red; exit 1 }

function Invoke-Compose([string[]]$Arguments) {
  & docker @Prod @Arguments
  if ($LASTEXITCODE -ne 0) { Stop-WithError "docker compose $($Arguments -join ' ') 실패(종료 코드 $LASTEXITCODE)" }
}

function Read-EnvFile {
  $map = @{}
  if (-not (Test-Path -LiteralPath $EnvFile)) { return $map }
  foreach ($line in [IO.File]::ReadAllLines($EnvFile)) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith('#')) { continue }
    $i = $t.IndexOf('=')
    if ($i -gt 0) { $map[$t.Substring(0, $i).Trim()] = $t.Substring($i + 1).Trim() }
  }
  return $map
}

# 영문 대·소문자와 숫자를 모두 넣은 임의 문자열(SQL Server 비밀번호 규칙 충족, env 파일에 안전한 문자만).
function New-Secret([int]$Length = 24) {
  $sets = @('ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789')
  $all = -join $sets
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $bytes = New-Object byte[] ($Length)
  while ($true) {
    $rng.GetBytes($bytes)
    $s = -join ($bytes | ForEach-Object { $all[$_ % $all.Length] })
    $ok = $true
    foreach ($set in $sets) { if ($s.IndexOfAny($set.ToCharArray()) -lt 0) { $ok = $false } }
    if ($ok) { return $s }
  }
}

function Add-EnvLines([string[]]$Lines) {
  $prefix = ''
  if ((Test-Path -LiteralPath $EnvFile) -and (Get-Item -LiteralPath $EnvFile).Length -gt 0) {
    $text = [IO.File]::ReadAllText($EnvFile)
    if (-not $text.EndsWith("`n")) { $prefix = "`r`n" }
  }
  # Docker가 첫 줄을 잘못 읽지 않게 BOM 없는 UTF-8로 쓴다.
  [IO.File]::AppendAllText($EnvFile, $prefix + ($Lines -join "`r`n") + "`r`n", (New-Object Text.UTF8Encoding($false)))
}

function Invoke-Setup {
  $envMap = Read-EnvFile
  $new = @()
  if (-not $envMap.ContainsKey('TTECH_LAN_HOST') -or -not $envMap['TTECH_LAN_HOST']) {
    $lanHost = (Read-Host '직원이 접속할 내부 주소(예: 192.168.0.10 또는 ttech.local)').Trim()
    if (-not $lanHost) { Stop-WithError '내부 주소가 비어 있습니다.' }
    $new += "TTECH_LAN_HOST=$lanHost"; $envMap['TTECH_LAN_HOST'] = $lanHost
  }
  if (-not $envMap.ContainsKey('TTECH_BIND_IP') -or -not $envMap['TTECH_BIND_IP']) {
    $default = if ($envMap['TTECH_LAN_HOST'] -match '^\d+\.\d+\.\d+\.\d+$') { $envMap['TTECH_LAN_HOST'] } else { '' }
    $bindIp = (Read-Host "이 PC의 내부 IP [$default]").Trim()
    if (-not $bindIp) { $bindIp = $default }
    if (-not $bindIp) { Stop-WithError '이 PC의 내부 IP가 비어 있습니다(ipconfig에서 IPv4 주소 확인).' }
    $new += "TTECH_BIND_IP=$bindIp"
  }
  # 비밀번호는 없을 때만 만든다. 이미 있는 값을 바꾸면 기존 DB에 접속하지 못한다.
  foreach ($key in @('TTECH_PROD_SQL_ADMIN_PASSWORD', 'TTECH_PROD_SQL_PASSWORD', 'TTECH_PROD_SETUP_TOKEN')) {
    if (-not $envMap.ContainsKey($key) -or -not $envMap[$key]) { $new += "$key=$(New-Secret)" }
  }
  if ($new.Count) {
    Add-EnvLines $new
    Write-Step ("추가한 설정: " + (($new | ForEach-Object { $_.Split('=')[0] }) -join ', '))
    Write-Step ".env.production.local은 비밀번호가 들어 있으니 안전한 곳에 따로 복사해 두세요."
  } else {
    Write-Step '필요한 설정이 이미 모두 있습니다. 바꾼 것 없음.'
  }
  Invoke-Check
}

function Invoke-Check {
  if (-not (Test-Path -LiteralPath $EnvFile)) { Stop-WithError '.env.production.local이 없습니다. 먼저  .\prod setup' }
  $envMap = Read-EnvFile
  $missing = @('TTECH_LAN_HOST', 'TTECH_PROD_SQL_ADMIN_PASSWORD', 'TTECH_PROD_SQL_PASSWORD', 'TTECH_PROD_SETUP_TOKEN') |
    Where-Object { -not $envMap.ContainsKey($_) -or -not $envMap[$_] }
  if ($missing) { Stop-WithError ("빠진 설정: " + ($missing -join ', ') + "  ->  .\prod setup") }
  if ($envMap['TTECH_PROD_SQL_PASSWORD'].Length -lt 12) { Stop-WithError 'TTECH_PROD_SQL_PASSWORD는 12자 이상이어야 합니다.' }
  if ($envMap['TTECH_PROD_SQL_PASSWORD'] -eq $envMap['TTECH_PROD_SQL_ADMIN_PASSWORD']) { Stop-WithError '앱 DB 비밀번호가 sa 비밀번호와 같습니다. 다르게 하세요.' }
  if (-not $envMap.ContainsKey('TTECH_BIND_IP') -or -not $envMap['TTECH_BIND_IP']) { Write-Host '[!] TTECH_BIND_IP가 없어 이 PC(127.0.0.1)에서만 접속됩니다.' -ForegroundColor Yellow }
  & docker @Prod config --quiet
  if ($LASTEXITCODE -ne 0) { Stop-WithError 'Compose 설정 확인 실패' }
  $ai = if ($envMap['TTECH_ASSISTANT'] -eq 'on') { '켜짐' } else { '꺼짐' }
  Write-Step "설정 확인 OK. 접속 주소 https://$($envMap['TTECH_LAN_HOST']):8443 , AI 비서 $ai"
}

function Invoke-FrontendBuild {
  Write-Step '화면 빌드(이 순간 운영 화면이 바뀝니다)'
  & npm.cmd --prefix (Join-Path $Root 'frontend') ci
  if ($LASTEXITCODE -ne 0) { Stop-WithError 'npm ci 실패' }
  & npm.cmd --prefix (Join-Path $Root 'frontend') run build
  if ($LASTEXITCODE -ne 0) { Stop-WithError '화면 빌드 실패' }
}

function Invoke-Start {
  Invoke-Check
  if (-not (Test-Path -LiteralPath (Join-Path $Root 'frontend\dist\index.html'))) { Invoke-FrontendBuild }
  # 항상 db-init까지 함께 올린다(표 구조 맞추기). --no-deps·restart backend만 쓰지 않는다.
  if ((Read-EnvFile)['TTECH_ASSISTANT'] -eq 'on') {
    Write-Step '전체 실행(AI 비서 포함)'
    Invoke-Compose @('up', '-d', '--build', '--wait')
  } else {
    Write-Step '실행(AI 비서 끔)'
    Invoke-Compose (@('up', '-d', '--build', '--wait') + $CoreServices)
    # 돌고 있는 AI 서비스만 멈춘다. (2>$null을 쓰면 PowerShell 5.1이 docker 진행 메시지를 오류로 바꿔 멈춘다.)
    $running = @(& docker @Prod ps --status running --services | Where-Object { $AiServices -contains $_ })
    if ($running.Count) { Write-Step ("돌던 AI 서비스 멈춤: " + ($running -join ', ')); Invoke-Compose (@('stop') + $running) }
  }
  Invoke-Status
}

function Invoke-Status {
  Invoke-Compose @('ps')
  $envMap = Read-EnvFile
  if ($envMap['TTECH_BIND_IP']) { $target = $envMap['TTECH_BIND_IP'] } else { $target = '127.0.0.1' }
  $code = & curl.exe -k -s -o NUL -w '%{http_code}' --max-time 10 "https://${target}:8443/"
  Write-Step "https://${target}:8443/ 응답 $code (200이면 정상)"
  $last = Join-Path $Root 'backups\last-backup.txt'
  if (Test-Path -LiteralPath $last) { Write-Step ("마지막 백업: " + (Get-Content -LiteralPath $last -TotalCount 1)) }
}

function Invoke-Backup {
  Write-Step '지금 백업'
  & docker @Prod run --rm db-backup now
  if ($LASTEXITCODE -ne 0) { Stop-WithError '백업 실패' }
}

switch ($Command.ToLower()) {
  'setup'  { Invoke-Setup }
  'check'  { Invoke-Check }
  'start'  { Invoke-Start }
  'update' {
    Invoke-Check
    Invoke-Backup
    Write-Step '새 코드 받기'
    & git -C $Root pull --ff-only
    if ($LASTEXITCODE -ne 0) { Stop-WithError 'git pull 실패. 업데이트를 중단합니다(실행 중인 서버는 그대로).' }
    Invoke-FrontendBuild
    Invoke-Start
  }
  'stop'   { Write-Step '운영 서버 멈춤(데이터는 그대로)'; Invoke-Compose @('stop') }
  'status' { Invoke-Status }
  'logs'   { $svc = if ($Rest) { $Rest } else { @('backend') }; Invoke-Compose (@('logs', '--tail', '100') + $svc) }
  'backup' { Invoke-Backup; Get-Content -LiteralPath (Join-Path $Root 'backups\last-backup.txt') -TotalCount 1 }
  default {
    Write-Host @'
운영 서버 도우미  (저장소 폴더의 PowerShell에서)

  .\prod setup    처음 한 번: .env.production.local의 빠진 설정을 채움(비밀번호 자동 생성, 있는 값은 안 바꿈)
  .\prod check    설정만 확인(아무것도 바꾸지 않음)
  .\prod start    운영 서버 실행/다시 올리기(AI 비서는 TTECH_ASSISTANT=on일 때만)
  .\prod update   백업 -> git pull -> 화면 빌드 -> 다시 올리기
  .\prod status   컨테이너 상태, 접속 확인, 마지막 백업
  .\prod logs [서비스]   로그 100줄(기본 backend)
  .\prod backup   지금 백업
  .\prod stop     멈춤(데이터 유지)
'@
  }
}
