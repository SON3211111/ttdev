# 운영 안내서 (사내망 운영 PC)

운영 PC에서 저장소 폴더(예: `D:\ttech`)를 열고 PowerShell에서 실행한다. 아래 명령은 모두 이 변수를 쓴다.

~~~powershell
$prod = @('--env-file','.env.production.local','-p','ttech-production','-f','docker-compose.yml','-f','compose.production.yml')
~~~

SQL 문장 안의 빈칸은 `\ `로 적는다. Windows PowerShell 5.1은 작은따옴표 안의 큰따옴표를 그대로 넘기지 못해 문장이 잘린다.

## 무엇을 지켜야 하나

| 대상 | 어디에 있나 | 잃으면 |
| --- | --- | --- |
| 운영 DB `ttech` (업무·회의·보고·첨부·계정) | SQL Server 볼륨 | 모든 데이터. **매일 자동 백업** |
| 사내 인증서(Caddy 로컬 CA) | `caddy_data` 볼륨 | 접속 기기에 인증서를 다시 배포해야 함 |
| 비밀 설정 | `.env.production.local` | DB·관리자 비밀번호. 안전한 곳에 따로 보관 |

AI 검색 색인(qdrant)과 모델(ollama)은 DB에서 다시 만들거나 다시 받을 수 있어 백업하지 않는다.

## 매일 자동 백업

`db-backup` 서비스가 매일 정해진 시각(서울)에 먼저 DB 손상 검사(`DBCC CHECKDB`)를 하고, 운영 DB를 Docker의 Linux 볼륨에 백업한다. 손상이 있으면 백업하지 않고 실패로 알린다. `RESTORE VERIFYONLY`로 확인한 파일을 Windows 백업 폴더에 복사하고, 복사가 끝나면 `.bak` 이름으로 옮긴다. 14일이 지난 `.bak`·`.bak.failed`는 지운다.

운영 DB의 복구 모델은 SIMPLE이다(db-init이 배포할 때마다 맞춘다, 2026-12-15). 전체 백업만 하므로 FULL이면 로그 파일이 끝없이 커진다. 되돌릴 수 있는 시점은 마지막 전체 백업이다.

- 백업 폴더: 저장소의 `backups\` (바꾸려면 `.env.production.local`에 `TTECH_BACKUP_DIR=E:\ttech-backups`처럼 적는다)
- 시각·보관 일수: `TTECH_BACKUP_AT=02:30`, `TTECH_BACKUP_KEEP_DAYS=14`. **운영 PC를 밤에 끄면 PC가 켜져 있는 시각으로 바꾼다**(쉼표로 여러 번 적을 수 있다. 지금 운영 PC는 `TTECH_BACKUP_AT=12:30,17:30`: 점심과 퇴근 전, 2026-12-15).
- 놓친 백업: 서비스가 켜질 때 마지막 성공이 가장 최근 예약 시각보다 이르면(PC가 꺼져 있어 놓쳤으면) 바로 한 번 백업한다. 로그 첫 줄 다음에 `놓친 백업이 있어 지금 백업합니다` 또는 `놓친 백업 없음`이 나온다.
- 마지막 결과: `backups\last-backup.txt` 한 줄(`OK 파일이름 크기` 또는 `FAILED 원인`). 복사가 중단된 파일은 `.partial` 또는 `.failed`로 남을 수 있다. 복구에는 `.bak`만 사용한다.
- 알림(회사 관리자의 종 버튼·알림 센터):
  - 실패: 백업·검증·복사에 실패하면 시각을 `backups\alerts\last-failure.txt`에 남기고, 지난 30일 안의 마지막 실패를 한 번 알린다. 다음 백업에 성공해도 실패 이력은 알림에 남는다. 원인을 해결했으면 이 파일을 지워 알림을 끈다.
  - 오래됨: 성공할 때마다 `backups\alerts\last-success.txt`에 시각을 남기고, 26시간 넘게 새 성공이 없으면 '백업이 하루 넘게 없어요'를 알린다(PC·Docker가 꺼져 백업이 아예 돌지 않은 경우). 서버가 켜진 뒤 30분 동안은 놓친 백업을 기다리느라 보지 않는다.

**백업 폴더는 같은 PC 안에만 두지 않는다.** PC 디스크가 고장 나면 백업도 함께 사라진다. 일주일에 한 번 이상 `backups\`의 최신 `.bak`을 NAS·외장 디스크·사내 공유 폴더로 복사한다(윈도우 작업 스케줄러에 `robocopy`를 걸어 두면 좋다).

~~~powershell
# 지금 한 번 백업(점검·업데이트 전에)
docker compose @prod run --rm db-backup now
# 마지막 백업 결과 보기
Get-Content backups\last-backup.txt
# 백업 서비스 로그
docker compose @prod logs --tail 20 db-backup
~~~

## 복구

`deploy/db-restore.sh`가 백업 파일을 되살린다. 운영 DB를 덮어쓰기 전에 **다른 이름으로 먼저 되살려 확인**한다.

복구 파일도 Windows 폴더에서 Linux 볼륨으로 복사한 뒤 SQL Server가 읽는다. 아래 예시의 파일 이름을 `last-backup.txt`에 표시된 실제 `.bak` 이름으로 바꾼다.

~~~powershell
# 1) 확인용 이름으로 되살리기(운영 DB는 그대로)
docker compose @prod run --rm --entrypoint bash db-backup /deploy/db-restore.sh ttech-20261211-023000.bak ttech_check
#    확인이 끝나면 지운다
docker compose @prod exec sqlserver bash -c 'SQLCMDPASSWORD=$MSSQL_SA_PASSWORD /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -C -Q DROP\ DATABASE\ ttech_check'

# 2) 운영 DB 덮어쓰기: 앱을 멈추고, 지금 상태도 한 번 백업한 뒤 되살린다
docker compose @prod stop backend assistant-index
docker compose @prod run --rm db-backup now
docker compose @prod run --rm -e CONFIRM=ttech --entrypoint bash db-backup /deploy/db-restore.sh ttech-20261211-023000.bak
# 3) 다시 올리기: db-init이 표 구조와 앱 로그인 연결·권한을 맞춘다
docker compose @prod up -d --wait
~~~

다른 PC로 옮길 때도 같다: 새 PC에 저장소와 `.env.production.local`을 두고 한 번 `up --build --wait`로 띄운 뒤, `.bak`을 `backups\`에 넣고 2)~3)을 한다. 앱 로그인 연결은 db-init이 자동으로 다시 잇는다.

2026-12-11에 개발 SQL Server에서 데모 DB로 백업 → 다른 이름 복구를 해 보고 업무 980건·계정 38개가 같음을 확인했다.

## 사내 인증서(Caddy) 백업

인증서는 거의 바뀌지 않으므로 처음 설치한 뒤와 PC를 옮기기 전에 한 번 받아 둔다.

~~~powershell
docker compose @prod cp frontend:/data/caddy backups\caddy-data
~~~

복구할 때는 새 PC에서 `up` 뒤 `docker compose @prod cp backups\caddy-data\. frontend:/data/caddy` 후 `docker compose @prod restart frontend`.

## 업데이트(새 버전 올리기)

~~~powershell
docker compose @prod run --rm db-backup now      # 1) 먼저 백업
if ($LASTEXITCODE -ne 0) { throw '백업 실패. 업데이트를 중단합니다.' }
git pull                                          # 2) 새 코드
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build               # 3) 화면 빌드
docker compose @prod up -d --build --wait         # 4) 전체를 다시 올린다
~~~

- 항상 4)처럼 **전체** `up`을 한다. `--no-deps`나 `restart backend`만 하면 db-init(표 구조 맞추기)이 돌지 않아 새 코드가 예전 표 구조로 돌 수 있다.
- 올린 뒤 화면에서 로그인·캘린더·회의·보고서를 한 번씩 열어 본다. 문제가 있으면 `git checkout <이전 버전>` 후 2)~4), 데이터까지 되돌려야 하면 위 복구 2)~3).
- **`frontend/dist`는 운영 화면에 그대로 연결돼 있다.** 저장소 폴더에서 `npm run build`를 하는 순간 운영 화면이 바뀌므로, 시험 빌드는 이 폴더에서 하지 않는다.

### AI 비서를 끈 채로 운영하기 (2026-12-14부터 기본)

운영은 `TEAM_ASSISTANT`가 기본 `off`다(`compose.production.yml`). 화면에서 ‘테크’ 버튼·비서 페이지가 숨겨지고 서버는 비서 요청을 503으로 거절한다. 아침 브리핑은 AI가 아니라 그대로 보인다.
이때는 4)의 전체 `up` 대신 AI 서비스를 빼고 올린다(db-init은 포함되므로 표 구조는 맞춰진다).

~~~powershell
docker compose @prod up -d --build --wait sqlserver db-init backend frontend db-backup   # 4) AI 없이 올린다
docker compose @prod stop ai ollama qdrant assistant-index                              # 돌던 AI 서비스는 멈춘다
~~~

다시 켜려면 `.env.production.local`에 `TTECH_ASSISTANT=on`을 적고 위 4)의 전체 `up`을 한다.

### 로그인 실패 제한과 접속 주소 (2026-12-14 확인)

Windows Docker Desktop은 접속한 기기 주소를 컨테이너에 넘기지 않는다. 운영 PC(192.168.0.37)에서 접속했을 때 Caddy에는 `172.19.0.1`(Docker 게이트웨이)로 보였다.
그래서 운영은 `TEAM_CLIENT_ADDRESS=shared`(기본)로 주소 단위 제한을 끄고 계정 단위 제한(같은 계정 1분 8번·1시간 30번 실패)만 쓴다.
리눅스 서버처럼 실제 주소가 보이는 곳으로 옮기면 `.env.production.local`에 `TTECH_CLIENT_ADDRESS=forwarded`를 적어 주소 제한(1분 30번)을 다시 켠다.

## 휴대폰·PC에 앱으로 설치(PWA)

화면은 앱 설치(PWA)를 지원한다: `frontend/public/manifest.webmanifest`, `frontend/public/sw.js`, 아이콘 `frontend/public/icons/`.

- 서비스 워커는 화면 파일만 보관한다. `/api`는 건드리지 않으므로 업무 데이터는 항상 서버에서 새로 받는다. 서버에 연결되지 않으면 화면만 뜨고 데이터는 불러오지 못한다.
- 배포하면 다음에 앱을 열 때 새 화면이 보인다(Caddy가 index.html·sw.js·manifest에 `Cache-Control: no-cache`를 붙인다).
- **설치하려면 그 기기가 사내 인증서를 신뢰해야 한다.** 경고를 넘겨서 들어간 상태로는 설치·서비스 워커가 동작하지 않는다. 루트 인증서는 휴대폰·PC 브라우저에서 `https://<서버주소>:8443/ttech-root.crt`로 받는다(처음 한 번은 경고를 넘겨서 받음). Caddy가 저장소의 root.crt만 내주고 비밀키는 내주지 않는다. 파일로 꺼내려면 `docker cp ttech-production-frontend-1:/data/caddy/pki/authorities/local/root.crt backups/ttech-root.crt`(공개용, 비밀키 없음).
  - Windows: 파일 더블클릭 → 인증서 설치 → 현재 사용자 → "신뢰할 수 있는 루트 인증 기관" → 크롬 완전히 재시작.
  - 갤럭시: 파일을 휴대폰에 옮김 → 설정 → 보안 및 개인정보 보호 → 기타 보안 설정 → 기기 저장공간에서 설치 → CA 인증서.
  - 아이폰: **사파리**에서 위 주소를 열어 프로필 다운로드(카카오톡 안 브라우저·카톡 파일 전달은 안 됨) → 설정 → 일반 → VPN 및 기기 관리에서 설치 → 설정 → 일반 → 정보 → 인증서 신뢰 설정에서 켬.
- 설치: 안드로이드·PC 크롬은 로그인 후 아래 안내 띠의 [설치] 또는 주소창 설치 버튼. 아이폰은 **사파리**에서 공유 → 홈 화면에 추가.
- 접속 주소(호스트 이름·포트)가 바뀌면 다른 앱으로 취급되어 다시 설치해야 한다. 주소를 바꿀 계획이면 직원에게 배포하기 전에 바꾼다.

## 로그와 자원

- 로그는 서비스마다 10MB × 5개까지만 남는다(`compose.production.yml`의 `x-logging`). 보기: `docker compose @prod logs --tail 100 backend`
- SQL Server는 메모리 2GB(`TTECH_SQL_MEMORY_LIMIT_MB`), 컨테이너 3GB(`TTECH_SQL_MEM_LIMIT`)로 제한한다. ollama는 4GB.
- SQL Server Express는 DB 하나에 10GB까지다. 크기 확인:
  `docker compose @prod exec sqlserver bash -c 'SQLCMDPASSWORD=$MSSQL_SA_PASSWORD /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -C -Q EXEC\ ttech.dbo.sp_spaceused'`
  8GB를 넘으면 첨부 정리나 Standard 버전 전환을 검토한다.

## 이미지 버전

SQL Server(`2025-latest`), qdrant·ollama(`latest`), caddy(`2-alpine`), node(`24-bookworm-slim`)는 고정 버전이 아니라 `up --build` 때 새 보안 패치를 받는다. 대신 업데이트 때마다 바뀔 수 있으므로, 업데이트 직후 위 점검을 한다. 문제가 생긴 버전은 `docker image ls`로 이전 이미지를 찾아 태그를 고정해 되돌린다.
