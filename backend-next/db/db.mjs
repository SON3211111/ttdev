import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sql from 'mssql'

let connection

async function connect() {
  const databaseName = process.env.SQLSERVER_DATABASE ?? 'appdb'
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(databaseName)) throw new Error('Invalid SQL Server database name')
  const config = {
    server: process.env.SQLSERVER_HOST ?? 'sqlserver',
    port: Number(process.env.SQLSERVER_PORT ?? 1433),
    user: process.env.SQLSERVER_USER ?? 'sa',
    password: process.env.SQLSERVER_PASSWORD,
    options: { encrypt: true, trustServerCertificate: process.env.SQLSERVER_TRUST_CERTIFICATE === 'true' },
  }
  if (process.env.SQLSERVER_AUTO_MIGRATE === 'false') {
    return new sql.ConnectionPool({ ...config, database: databaseName }).connect()
  }
  const master = await new sql.ConnectionPool({ ...config, database: 'master' }).connect()
  try {
    await master.request().batch(`IF DB_ID(N'${databaseName}') IS NULL CREATE DATABASE [${databaseName}]`)
  } finally {
    await master.close()
  }
  const pool = await new sql.ConnectionPool({ ...config, database: databaseName }).connect()
  try {
    const teamSchema = await readFile(join(process.cwd(), 'db', 'team-schema.sql'), 'utf8')
    const workSchema = await readFile(join(process.cwd(), 'db', 'team-work.sql'), 'utf8')
    const reportsSchema = await readFile(join(process.cwd(), 'db', 'team-reports.sql'), 'utf8')
    await transaction(pool, async tx => {
      await query(tx, "DECLARE @lock int; EXEC @lock = sp_getapplock @Resource=N'appdb-schema', @LockMode='Exclusive'; IF @lock < 0 THROW 50001, 'Schema lock failed', 1;")
      const [migration] = await query(tx, "SELECT OBJECT_ID(N'dbo.team_users', N'U') AS teamUsers")
      if (!migration.teamUsers) await tx.request().batch(teamSchema)
      const [work] = await query(tx, "SELECT OBJECT_ID(N'dbo.team_work', N'U') AS id")
      if (!work.id) await tx.request().batch(workSchema)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_work','personal_owner_id') IS NULL
        ALTER TABLE dbo.team_work ADD personal_owner_id int NULL
        REFERENCES dbo.team_users(id),
        CONSTRAINT team_work_personal_owner CHECK (personal_owner_id IS NULL OR personal_owner_id=assignee_id)`)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_work','work_time') IS NULL
        ALTER TABLE dbo.team_work ADD work_time time(0) NULL,
        reminder_offsets nvarchar(100) NOT NULL CONSTRAINT team_work_offsets_default DEFAULT N'[]',
        reminder_repeat nvarchar(8) NOT NULL CONSTRAINT team_work_repeat_default DEFAULT N'없음'`)
      const [reports] = await query(tx, "SELECT OBJECT_ID(N'dbo.team_reports', N'U') AS id")
      if (!reports.id) await tx.request().batch(reportsSchema)
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_meetings', N'U') IS NULL CREATE TABLE dbo.team_meetings (
        meeting_date date NOT NULL, kind varchar(8) NOT NULL CHECK (kind IN ('daily','weekly')),
        author_id int NOT NULL REFERENCES dbo.team_users(id), agenda nvarchar(4000) NOT NULL,
        decisions nvarchar(4000) NOT NULL, followups nvarchar(4000) NOT NULL,
        CONSTRAINT team_meetings_pk PRIMARY KEY (meeting_date,kind)
      )`)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_meetings','work_ids') IS NULL
        ALTER TABLE dbo.team_meetings ADD work_ids nvarchar(max) NOT NULL CONSTRAINT team_meetings_work_default DEFAULT N'[]',
        approval_status varchar(10) NOT NULL CONSTRAINT team_meetings_approval_default DEFAULT 'DRAFT'
        CONSTRAINT team_meetings_approval_check CHECK (approval_status IN ('DRAFT','PENDING','APPROVED'))`)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_meetings','approved_by') IS NULL
        ALTER TABLE dbo.team_meetings ADD approved_by int NULL REFERENCES dbo.team_users(id), approved_at datetime2 NULL`)
      // 회의 시간·장소·참석자, 회의에서 등록한 후속 업무(2026-12-11). 참석자·후속 업무는 사용자·업무 번호 JSON 배열.
      await tx.request().batch(`IF COL_LENGTH('dbo.team_meetings','meeting_time') IS NULL
        ALTER TABLE dbo.team_meetings ADD meeting_time time(0) NULL,
          place nvarchar(100) NOT NULL CONSTRAINT team_meetings_place_default DEFAULT N'',
          attendee_ids nvarchar(max) NOT NULL CONSTRAINT team_meetings_attendees_default DEFAULT N'[]',
          followup_work_ids nvarchar(max) NOT NULL CONSTRAINT team_meetings_followups_default DEFAULT N'[]'`)
      // 알림 센터(2026-12-11): 사람마다 알림 한 줄. dedupe_key는 그날 한 번만 만드는 알림(업무 알림·지연·주간보고)용.
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_notifications', N'U') IS NULL BEGIN
        CREATE TABLE dbo.team_notifications (
          id bigint IDENTITY(1,1) NOT NULL CONSTRAINT team_notifications_pk PRIMARY KEY,
          user_id int NOT NULL CONSTRAINT team_notifications_user REFERENCES dbo.team_users(id),
          kind varchar(20) NOT NULL, title nvarchar(200) NOT NULL, body nvarchar(300) NOT NULL CONSTRAINT team_notifications_body_default DEFAULT N'',
          link varchar(200) NOT NULL CONSTRAINT team_notifications_link_default DEFAULT '',
          actor_id int NULL, dedupe_key nvarchar(100) NULL,
          created_at datetime2 NOT NULL CONSTRAINT team_notifications_created_default DEFAULT SYSUTCDATETIME(), read_at datetime2 NULL);
        CREATE INDEX team_notifications_user_time ON dbo.team_notifications(user_id,created_at DESC);
        CREATE UNIQUE INDEX team_notifications_dedupe ON dbo.team_notifications(user_id,dedupe_key) WHERE dedupe_key IS NOT NULL;
      END`)
      const [organization] = await query(tx, "SELECT COL_LENGTH('dbo.team_users','managed_team_id') AS currentModel")
      if (!organization.currentModel) await migrateOrganization(tx)
      // 팀원도 자기 팀에 초대할 수 있으므로, 초대를 만든 사람을 남깁니다(이전 초대는 비어 있음).
      await tx.request().batch(`IF COL_LENGTH('dbo.team_invites','invited_by') IS NULL
        ALTER TABLE dbo.team_invites ADD invited_by int NULL CONSTRAINT team_invites_inviter REFERENCES dbo.team_users(id)`)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_work','end_time') IS NULL
        ALTER TABLE dbo.team_work ADD end_time time(0) NULL,
          created_at datetime2 NULL CONSTRAINT team_work_created_default DEFAULT SYSUTCDATETIME();
      IF OBJECT_ID(N'dbo.team_work_history', N'U') IS NULL CREATE TABLE dbo.team_work_history (
        id bigint IDENTITY PRIMARY KEY,
        work_id int NOT NULL REFERENCES dbo.team_work(id) ON DELETE CASCADE,
        actor_id int NOT NULL REFERENCES dbo.team_users(id),
        changed_at datetime2 NOT NULL CONSTRAINT team_work_history_date_default DEFAULT SYSUTCDATETIME(),
        changes nvarchar(2000) NOT NULL
      );
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.team_work_history') AND name='team_work_history_work')
        CREATE INDEX team_work_history_work ON dbo.team_work_history(work_id,id DESC)`)
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_work_files', N'U') IS NULL CREATE TABLE dbo.team_work_files (
        work_id int NOT NULL REFERENCES dbo.team_work(id) ON DELETE CASCADE,
        id int IDENTITY NOT NULL,
        uploaded_by int NOT NULL REFERENCES dbo.team_users(id),
        filename nvarchar(140) NOT NULL,
        content_type varchar(32) NOT NULL,
        content varbinary(max) NOT NULL,
        created_at datetime2 NOT NULL CONSTRAINT team_work_files_created_default DEFAULT SYSUTCDATETIME(),
        CONSTRAINT team_work_files_pk PRIMARY KEY(work_id,id)
      )`)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_users', 'is_active') IS NULL
        ALTER TABLE dbo.team_users ADD is_active bit NOT NULL CONSTRAINT team_users_active_default DEFAULT 1`)
      if (!organization.currentModel) {
        await tx.request().batch(`ALTER TABLE dbo.team_users ADD managed_team_id int NULL REFERENCES dbo.teams(id);
          ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_member_role;
          DROP INDEX team_lead_per_team ON dbo.team_users;
          DROP INDEX team_users_one_lead_title ON dbo.team_users;
          ALTER TABLE dbo.team_users ALTER COLUMN team_id int NULL;`)
        await tx.request().batch(`UPDATE dbo.team_users SET managed_team_id=team_id WHERE role='LEAD';
          UPDATE dbo.team_users SET team_id=NULL WHERE title IN (N'대표',N'본부장');
          IF EXISTS (SELECT 1 FROM dbo.team_users WHERE is_active=1 AND is_admin=1 AND title IN (N'대표',N'본부장'))
            UPDATE dbo.team_users SET is_admin=0 WHERE title NOT IN (N'대표',N'본부장');
          ALTER TABLE dbo.team_users ADD CONSTRAINT team_users_membership CHECK (
            (title=N'대표' AND role='MEMBER' AND team_id IS NULL AND managed_team_id IS NULL) OR
            (title=N'본부장' AND role='MEMBER' AND team_id IS NULL) OR
            (title=N'프로' AND role='MEMBER' AND team_id IS NOT NULL AND managed_team_id IS NULL) OR
            (title=N'팀장' AND role='LEAD' AND team_id IS NOT NULL AND managed_team_id IS NOT NULL AND managed_team_id=team_id));
          CREATE UNIQUE INDEX team_managed_once ON dbo.team_users(managed_team_id) WHERE managed_team_id IS NOT NULL;`)
      }
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_users_membership', N'C') IS NOT NULL
        ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_membership;
        IF OBJECT_ID(N'dbo.team_users_membership_optional', N'C') IS NOT NULL
          ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_membership_optional;
        IF OBJECT_ID(N'dbo.team_users_membership_director', N'C') IS NOT NULL
          ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_membership_director;
        IF OBJECT_ID(N'dbo.team_users_membership_admin', N'C') IS NULL AND OBJECT_ID(N'dbo.team_users_membership_by_title', N'C') IS NULL
        BEGIN
          DROP INDEX team_users_unique_title ON dbo.team_users;
          ALTER TABLE dbo.team_users ALTER COLUMN title nvarchar(10) NULL;
          CREATE UNIQUE INDEX team_users_unique_title ON dbo.team_users(title) WHERE title IN (N'대표',N'본부장');
          ALTER TABLE dbo.team_users ADD CONSTRAINT team_users_membership_admin CHECK (
            (title IS NULL AND is_admin=1 AND role='MEMBER' AND team_id IS NULL AND managed_team_id IS NULL) OR
            (title IS NOT NULL AND (
              (title=N'대표' AND role='MEMBER' AND team_id IS NULL AND managed_team_id IS NULL) OR
              (title=N'본부장' AND role='MEMBER') OR
              (title=N'프로' AND role='MEMBER' AND managed_team_id IS NULL) OR
              (title=N'팀장' AND role='LEAD' AND team_id IS NOT NULL AND managed_team_id IS NOT NULL AND managed_team_id=team_id))));
        END`)
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_invites_scope', N'C') IS NULL
        BEGIN
          ALTER TABLE dbo.team_invites DROP CONSTRAINT team_invites_role_check;
          ALTER TABLE dbo.team_invites ADD CONSTRAINT team_invites_scope CHECK (
            (role IN ('LEAD','MEMBER') AND team_id IS NOT NULL) OR
            (role IN ('PRESIDENT','DIRECTOR') AND team_id IS NULL));
        END`)
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_org_history', N'U') IS NULL CREATE TABLE dbo.team_org_history (
        id int IDENTITY PRIMARY KEY, actor_id int NOT NULL REFERENCES dbo.team_users(id),
        target_id int NOT NULL REFERENCES dbo.team_users(id), changes nvarchar(2000) NOT NULL,
        changed_at datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
      )`)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_work','company_visible') IS NULL
        ALTER TABLE dbo.team_work ADD company_visible bit NOT NULL CONSTRAINT team_work_company_default DEFAULT 0;`)
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_work_visibility',N'C') IS NULL
      BEGIN
        ALTER TABLE dbo.team_work DROP CONSTRAINT team_work_scope;
        ALTER TABLE dbo.team_work ADD CONSTRAINT team_work_visibility CHECK (
          (company_visible=1 AND personal_owner_id IS NULL AND team_id IS NULL) OR
          (company_visible=0 AND ((personal_owner_id IS NULL AND team_id IS NOT NULL)
            OR (personal_owner_id IS NOT NULL AND team_id IS NULL))));
      END;`)
      await migrateCompanyCalendar(tx)
      await migrateSingleAdmin(tx)
      // AI 비서 결과 집합 보관(로드맵 3단계): 사용자×대화×턴×하위 요청. 원문 내용은 저장하지 않는다(team/assistant-result-store.mjs).
      await migrateAssistantResultSets(tx)
      await migrateWorkCollaborators(tx)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_work','edit_version') IS NULL
        ALTER TABLE dbo.team_work ADD edit_version uniqueidentifier NOT NULL CONSTRAINT team_work_edit_version_default DEFAULT NEWID()`)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_meetings','edit_version') IS NULL
        ALTER TABLE dbo.team_meetings ADD edit_version uniqueidentifier NOT NULL CONSTRAINT team_meetings_edit_version_default DEFAULT NEWID()`)
      await tx.request().batch(`IF COL_LENGTH('dbo.team_reports','edit_version') IS NULL
        ALTER TABLE dbo.team_reports ADD edit_version uniqueidentifier NOT NULL CONSTRAINT team_reports_edit_version_default DEFAULT NEWID()`)
      // 회의록 결재 단계를 없앴다(2026-12-11): 예전 초안·결재 대기 회의록도 저장된 기록(APPROVED)으로 맞춘다.
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_meetings', N'U') IS NOT NULL
        UPDATE dbo.team_meetings SET approval_status='APPROVED' WHERE approval_status<>'APPROVED'`)
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_users_membership_by_title', N'C') IS NULL
      BEGIN
        ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_membership_admin;
        ALTER TABLE dbo.team_users ADD CONSTRAINT team_users_membership_by_title CHECK (
          (is_admin=1 AND title IS NULL AND role='MEMBER' AND team_id IS NULL AND managed_team_id IS NULL) OR
          (is_admin=0 AND title IS NOT NULL AND (
            (title IN (N'대표',N'프로') AND role='MEMBER' AND managed_team_id IS NULL) OR
            (title=N'본부장' AND role='MEMBER') OR
            (title=N'팀장' AND role='LEAD' AND managed_team_id IS NOT NULL AND team_id IS NOT NULL AND managed_team_id=team_id))));
      END;`)
      await tx.request().batch(`IF OBJECT_ID(N'dbo.team_reports_team_pk', N'PK') IS NULL
      BEGIN
        DECLARE @oldPk sysname = (SELECT name FROM sys.key_constraints
          WHERE parent_object_id=OBJECT_ID(N'dbo.team_reports') AND type='PK');
        IF @oldPk IS NOT NULL
        BEGIN
          DECLARE @dropPk nvarchar(300) = N'ALTER TABLE dbo.team_reports DROP CONSTRAINT ' + QUOTENAME(@oldPk);
          EXEC sys.sp_executesql @dropPk;
        END
        ALTER TABLE dbo.team_reports ALTER COLUMN team_id int NOT NULL;
        ALTER TABLE dbo.team_reports ADD CONSTRAINT team_reports_team_pk PRIMARY KEY (team_id, week_start, user_id, kind);
      END`)
      // 업무 구분 여러 개(2026-12-17): 고른 구분 전부를 순서대로 쉼표로 잇는다(category는 첫 번째 = 대표). 예전 행은 대표 하나로 채운다.
      await tx.request().batch(`IF COL_LENGTH('dbo.team_work','categories') IS NULL
        ALTER TABLE dbo.team_work ADD categories varchar(200) NULL`)
      await tx.request().batch(`UPDATE dbo.team_work SET categories=category WHERE categories IS NULL`)
      await migrateWorkTrash(tx)
      await migrateWorkCategories(tx)
      await migrateManagerPermissions(tx)
      await migrateJobTitles(tx)
      await migrateCompanies(tx)
      await migrateMeetingTitle(tx)
      await migrateReportApproval(tx)
      await migrateViewPermissions(tx)
    })
    return pool
  } catch (error) {
    await pool.close()
    throw error
  }
}

// AI 비서 결과 집합 보관 테이블(로드맵 3단계). 업무 원문 경로(ID)·건수·조건·조회 시각만 보관하고 원문 내용은 저장하지 않는다.
export async function migrateAssistantResultSets(tx) {
  await tx.request().batch(`IF OBJECT_ID(N'dbo.assistant_result_sets', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.assistant_result_sets (
      id bigint IDENTITY PRIMARY KEY,
      user_id int NOT NULL REFERENCES dbo.team_users(id) ON DELETE CASCADE,
      conversation_id varchar(36) NOT NULL,
      turn int NOT NULL,
      part int NOT NULL CONSTRAINT assistant_result_sets_part_default DEFAULT 0,
      kind varchar(10) NOT NULL CONSTRAINT assistant_result_sets_kind CHECK (kind IN ('result','derived','none')),
      total int NULL,
      ids nvarchar(max) NULL,
      conditions nvarchar(max) NULL,
      scope_snapshot varchar(80) NOT NULL,
      created_at datetime2 NOT NULL CONSTRAINT assistant_result_sets_created_default DEFAULT SYSUTCDATETIME(),
      last_used_at datetime2 NOT NULL CONSTRAINT assistant_result_sets_used_default DEFAULT SYSUTCDATETIME()
    );
    CREATE INDEX assistant_result_sets_lookup ON dbo.assistant_result_sets(user_id, conversation_id, turn);
  END;`)
}

export async function migrateCompanyCalendar(tx) {
  await tx.request().batch(`IF COL_LENGTH('dbo.team_work','company_team_id') IS NULL
    ALTER TABLE dbo.team_work ADD company_team_id int NULL REFERENCES dbo.teams(id);`)
  await tx.request().batch(`IF OBJECT_ID(N'dbo.team_work_company_team_scope', N'C') IS NULL
  BEGIN
    UPDATE w SET company_team_id=u.team_id
      FROM dbo.team_work w JOIN dbo.team_users u ON u.id=w.created_by
      WHERE w.company_visible=1;
    ALTER TABLE dbo.team_work ADD CONSTRAINT team_work_company_team_scope
      CHECK (company_team_id IS NULL OR company_visible=1);
  END;`)
}

async function migrateSingleAdmin(tx) {
  const [index] = await query(tx, "SELECT 1 AS ready FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.team_users') AND name=N'team_users_single_admin'")
  if (index?.ready) return
  const [{ count }] = await query(tx, 'SELECT COUNT(*) AS count FROM dbo.team_users WITH (UPDLOCK,HOLDLOCK)')
  const [admin] = await query(tx, 'SELECT TOP (1) id FROM dbo.team_users WHERE is_admin=1 AND is_active=1 AND title IS NULL ORDER BY id')
  if (count && !admin) {
    if (!process.env.TEAM_ADMIN_EMAIL || !process.env.TEAM_ADMIN_PASSWORD) {
      throw new Error('Set TEAM_ADMIN_EMAIL and TEAM_ADMIN_PASSWORD to migrate a database without a dedicated administrator')
    }
    const { loginIdOf, hashPassword, PASSWORD_MIN, passwordOf } = await import('../team/team-auth.mjs')
    const email = loginIdOf(process.env.TEAM_ADMIN_EMAIL)
    const passwordHash = await hashPassword(passwordOf(process.env.TEAM_ADMIN_PASSWORD, PASSWORD_MIN))
    await query(tx, `INSERT INTO dbo.team_users(email,name,password_hash,role,is_admin,title)
      VALUES (@email,N'관리자',@passwordHash,'MEMBER',1,NULL)`, { email, passwordHash })
  }
  if (count) await query(tx, `UPDATE dbo.team_users SET is_admin=0,title=COALESCE(title,N'프로')
    WHERE is_admin=1 AND id<>(SELECT TOP (1) id FROM dbo.team_users WHERE is_admin=1 AND is_active=1 AND title IS NULL ORDER BY id)`)
  await tx.request().batch('CREATE UNIQUE INDEX team_users_single_admin ON dbo.team_users(is_admin) WHERE is_admin=1;')
}

// 여러 팀 조직 구조로 바꿉니다. 관리자(ADMIN)는 팀이 없고, 팀장(LEAD)은 팀마다 1명입니다.
// 기존 단일 팀의 사용자·업무·회의·보고서는 기술영업 1팀(sort_order 10)으로 옮깁니다. 여러 번 실행해도 안전합니다.
async function migrateOrganization(tx) {
  await tx.request().batch(`IF OBJECT_ID(N'dbo.teams', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.teams (
      id int IDENTITY PRIMARY KEY,
      name nvarchar(60) NOT NULL CONSTRAINT teams_name_unique UNIQUE,
      kind varchar(10) NOT NULL CONSTRAINT teams_kind_check CHECK (kind IN ('SALES','DEV','TECH','SUPPORT')),
      location nvarchar(20) NOT NULL,
      sort_order int NOT NULL
    );
    INSERT INTO dbo.teams (name,kind,location,sort_order) VALUES
      (N'기술영업 1팀','SALES',N'대구 본사',10), (N'기술영업 2팀','SALES',N'대구 본사',20),
      (N'기술영업팀(서울지사)','SALES',N'서울지사',30), (N'솔루션개발 1팀','DEV',N'대구 본사',40),
      (N'솔루션개발 2팀','DEV',N'대구 본사',50), (N'경영지원팀','SUPPORT',N'대구 본사',60),
      (N'기업부설연구소','TECH',N'대구 본사',70);
  END`)
  for (const table of ['team_users', 'team_work', 'team_meetings', 'team_reports', 'team_invites']) {
    await tx.request().batch(`IF COL_LENGTH('dbo.${table}','team_id') IS NULL ALTER TABLE dbo.${table} ADD team_id int NULL`)
  }
  await tx.request().batch(`IF COL_LENGTH('dbo.team_invites','role') IS NULL
    ALTER TABLE dbo.team_invites ADD role varchar(10) NOT NULL CONSTRAINT team_invites_role_default DEFAULT 'MEMBER'
    CONSTRAINT team_invites_role_check CHECK (role IN ('LEAD','MEMBER'))`)
  await tx.request().batch(`IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='team_lead_per_team' AND object_id=OBJECT_ID('dbo.team_users'))
  BEGIN
    DECLARE @first int = (SELECT id FROM dbo.teams WHERE sort_order=10);
    IF EXISTS (SELECT 1 FROM sys.indexes WHERE name='team_single_lead' AND object_id=OBJECT_ID('dbo.team_users'))
      DROP INDEX team_single_lead ON dbo.team_users;
    DECLARE @check sysname = (SELECT TOP 1 name FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.team_users') AND definition LIKE '%MEMBER%');
    IF @check IS NOT NULL EXEC(N'ALTER TABLE dbo.team_users DROP CONSTRAINT ' + @check);
    UPDATE dbo.team_users SET team_id=@first WHERE team_id IS NULL AND role<>'ADMIN';
    UPDATE dbo.team_work SET team_id=@first WHERE team_id IS NULL AND personal_owner_id IS NULL;
    UPDATE dbo.team_meetings SET team_id=@first WHERE team_id IS NULL;
    UPDATE r SET team_id=COALESCE(u.team_id,@first) FROM dbo.team_reports r JOIN dbo.team_users u ON u.id=r.user_id WHERE r.team_id IS NULL;
    UPDATE dbo.team_invites SET team_id=@first WHERE team_id IS NULL;
    ALTER TABLE dbo.team_users ADD CONSTRAINT team_users_team FOREIGN KEY (team_id) REFERENCES dbo.teams(id),
      CONSTRAINT team_users_role CHECK ((role='ADMIN' AND team_id IS NULL) OR (role IN ('LEAD','MEMBER') AND team_id IS NOT NULL));
    ALTER TABLE dbo.team_work ADD CONSTRAINT team_work_team FOREIGN KEY (team_id) REFERENCES dbo.teams(id),
      CONSTRAINT team_work_scope CHECK ((personal_owner_id IS NULL AND team_id IS NOT NULL) OR (personal_owner_id IS NOT NULL AND team_id IS NULL));
    ALTER TABLE dbo.team_reports ADD CONSTRAINT team_reports_team FOREIGN KEY (team_id) REFERENCES dbo.teams(id);
    ALTER TABLE dbo.team_invites ADD CONSTRAINT team_invites_team FOREIGN KEY (team_id) REFERENCES dbo.teams(id);
    ALTER TABLE dbo.team_meetings DROP CONSTRAINT team_meetings_pk;
    ALTER TABLE dbo.team_meetings ALTER COLUMN team_id int NOT NULL;
    ALTER TABLE dbo.team_meetings ADD CONSTRAINT team_meetings_team FOREIGN KEY (team_id) REFERENCES dbo.teams(id),
      CONSTRAINT team_meetings_team_pk PRIMARY KEY (team_id,meeting_date,kind);
    CREATE INDEX team_work_team_dates ON dbo.team_work(team_id,start_date,due_date);
    CREATE UNIQUE INDEX team_lead_per_team ON dbo.team_users(team_id) WHERE role='LEAD';
  END`)
  // 팀 유형별 업무 구분(영업·개발·지원)을 저장할 수 있게 구분 제약을 넓힙니다.
  await tx.request().batch(`IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name='team_work_category' AND parent_object_id=OBJECT_ID('dbo.team_work'))
  BEGIN
    DECLARE @old sysname = (SELECT TOP 1 name FROM sys.check_constraints
      WHERE parent_object_id=OBJECT_ID('dbo.team_work') AND definition LIKE '%QUOTE%');
    IF @old IS NOT NULL EXEC(N'ALTER TABLE dbo.team_work DROP CONSTRAINT ' + @old);
    ALTER TABLE dbo.team_work ADD CONSTRAINT team_work_category CHECK (category IN
      ('QUOTE','DELIVERY','MEETING','OTHER','DEVELOP','TEST','FIELD','PURCHASE','APPROVAL','HR','ACCOUNTING'));
  END`)
  // 관리자 겸직: 관리자는 팀에 속한 사용자에게 주는 권한(is_admin)입니다. 직급(title)은 대표·본부장·팀장·프로 중 본인이 고릅니다.
  // 예전 ADMIN 역할 계정은 기술영업 1팀 소속 관리자로 바꾸고, 관리자가 없으면 기존 팀장(없으면 첫 사용자)에게 관리자 권한을 줍니다.
  await tx.request().batch(`IF COL_LENGTH('dbo.team_users','is_admin') IS NULL
    ALTER TABLE dbo.team_users ADD is_admin bit NOT NULL CONSTRAINT team_users_admin_default DEFAULT 0,
      title nvarchar(10) NOT NULL CONSTRAINT team_users_title_default DEFAULT N'프로'
      CONSTRAINT team_users_title_check CHECK (title IN (N'대표',N'본부장',N'팀장',N'프로'))`)
  await tx.request().batch(`IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name='team_users_role' AND parent_object_id=OBJECT_ID('dbo.team_users'))
  BEGIN
    DECLARE @first int = (SELECT id FROM dbo.teams WHERE sort_order=10);
    ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_role;
    UPDATE dbo.team_users SET is_admin=1, role='MEMBER', team_id=COALESCE(team_id,@first) WHERE role='ADMIN';
    UPDATE dbo.team_users SET title=N'팀장' WHERE role='LEAD';
    ALTER TABLE dbo.team_users ADD CONSTRAINT team_users_member_role CHECK (role IN ('LEAD','MEMBER') AND team_id IS NOT NULL);
    IF NOT EXISTS (SELECT 1 FROM dbo.team_users WHERE is_admin=1)
      UPDATE dbo.team_users SET is_admin=1 WHERE id=(SELECT TOP 1 u.id FROM dbo.team_users u JOIN dbo.teams t ON t.id=u.team_id
        ORDER BY CASE WHEN u.role='LEAD' THEN 0 ELSE 1 END, t.sort_order, u.id);
  END`)
  // 대표·본부장은 회사 전체에 각각 1명입니다. 이미 중복이 있으면 먼저 가입한 1명만 남기고 나머지는 '프로'로 바꿉니다.
  await tx.request().batch(`IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='team_users_unique_title' AND object_id=OBJECT_ID('dbo.team_users'))
  BEGIN
    UPDATE u SET title=N'프로' FROM dbo.team_users u
      WHERE u.title IN (N'대표',N'본부장') AND EXISTS (SELECT 1 FROM dbo.team_users o WHERE o.title=u.title AND o.id<u.id);
    CREATE UNIQUE INDEX team_users_unique_title ON dbo.team_users(title) WHERE title IN (N'대표',N'본부장');
  END`)
  // '팀장' 직급 = 팀장 권한, 부서마다 1명. 대표·본부장이면서 팀장 권한이던 계정은 팀원 권한으로, 팀장 권한인데 프로면 팀장으로,
  // 팀원 권한인데 팀장 직급이면 프로로 맞춥니다.
  await tx.request().batch(`IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='team_users_one_lead_title' AND object_id=OBJECT_ID('dbo.team_users'))
  BEGIN
    UPDATE dbo.team_users SET role='MEMBER' WHERE role='LEAD' AND title IN (N'대표',N'본부장');
    UPDATE dbo.team_users SET title=N'팀장' WHERE role='LEAD';
    UPDATE dbo.team_users SET title=N'프로' WHERE role<>'LEAD' AND title=N'팀장';
    CREATE UNIQUE INDEX team_users_one_lead_title ON dbo.team_users(team_id) WHERE title=N'팀장';
  END`)
  // 팀 유형에 '기술'(TECH)을 더하고 기업부설연구소를 기술 유형으로 옮깁니다(업무 구분은 개발 유형과 같음).
  await tx.request().batch(`IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name='teams_kind_check' AND definition NOT LIKE '%TECH%')
  BEGIN
    ALTER TABLE dbo.teams DROP CONSTRAINT teams_kind_check;
    ALTER TABLE dbo.teams ADD CONSTRAINT teams_kind_check CHECK (kind IN ('SALES','DEV','TECH','SUPPORT'));
    UPDATE dbo.teams SET kind='TECH' WHERE name=N'기업부설연구소' AND kind='DEV';
  END`)
  // AI 비서 질문 기록(오답노트 후보 수집용). 원문 내용은 저장하지 않고 route만 남깁니다.
  // 개인 업무가 결과에 섞인 질문은 질문 문장을 저장하지 않습니다(question NULL). 보존 기간은 색인 워커가 정리합니다.
  await tx.request().batch(`IF OBJECT_ID(N'dbo.assistant_query_log', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.assistant_query_log (
      id bigint IDENTITY PRIMARY KEY,
      user_id int NOT NULL,
      asked_at datetime2 NOT NULL CONSTRAINT assistant_query_log_asked DEFAULT SYSUTCDATETIME(),
      question nvarchar(500) NULL,
      mode varchar(20) NULL,
      outcome varchar(20) NULL,
      routes nvarchar(max) NOT NULL CONSTRAINT assistant_query_log_routes DEFAULT N'[]',
      top_score float NULL,
      clarified bit NOT NULL CONSTRAINT assistant_query_log_clarified DEFAULT 0,
      duration_ms int NULL,
      feedback smallint NULL,
      opened_route nvarchar(200) NULL
    );
    CREATE INDEX assistant_query_log_time ON dbo.assistant_query_log(asked_at);
    CREATE INDEX assistant_query_log_user ON dbo.assistant_query_log(user_id, asked_at);
  END`)
}

// 협업자(2026-12-21): 업무 1개에 사람 여러 명. 협업자의 팀 캘린더에도 그 업무가 보인다. 사용자 행은 지우지 않으므로(비활성) 사용자 쪽은 지우기 연쇄가 없다.
export async function migrateWorkCollaborators(tx) {
  await tx.request().batch(`IF OBJECT_ID(N'dbo.team_work_collaborators', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.team_work_collaborators (
      work_id int NOT NULL REFERENCES dbo.team_work(id) ON DELETE CASCADE,
      user_id int NOT NULL REFERENCES dbo.team_users(id),
      added_at datetime2 NOT NULL CONSTRAINT team_work_collaborators_added DEFAULT SYSUTCDATETIME(),
      CONSTRAINT team_work_collaborators_pk PRIMARY KEY (work_id, user_id)
    );
    CREATE INDEX team_work_collaborators_user ON dbo.team_work_collaborators(user_id, work_id);
  END`)
}

// 업무 휴지통(2026-12-22): 지우면 deleted_at·deleted_by만 채우고 행은 남긴다. 업무를 읽는 모든 쿼리는 w.deleted_at IS NULL로 거른다.
// 휴지통은 주담당자만 보고 복원·영구 삭제한다. 30일이 지나면 서버가 완전히 지운다(team/team-trash.mjs).
export async function migrateWorkTrash(tx) {
  await tx.request().batch(`IF COL_LENGTH('dbo.team_work','deleted_at') IS NULL
    ALTER TABLE dbo.team_work ADD deleted_at datetime2 NULL, deleted_by int NULL REFERENCES dbo.team_users(id);`)
  // 필터 인덱스(WHERE …)는 쓰지 않는다: sqlcmd처럼 QUOTED_IDENTIFIER가 꺼진 도구로 team_work를 고치면 실패하기 때문이다.
  await tx.request().batch(`IF EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.team_work') AND name=N'team_work_trash')
    DROP INDEX team_work_trash ON dbo.team_work;
  IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.team_work') AND name=N'team_work_deleted')
    CREATE INDEX team_work_deleted ON dbo.team_work(deleted_at,assignee_id);`)
}

// 업무구분 표(2026-12-29): 처음 만들 때만 기존 11개를 넣는다(관리자가 지운 구분이 다시 생기지 않게).
// team_work.category의 고정 목록 제약은 이 표를 가리키는 외래키로 바꾼다. default_kinds는 그 팀 유형의 새 업무에 처음 켜 둘 구분.
export async function migrateWorkCategories(tx) {
  await tx.request().batch(`IF OBJECT_ID(N'dbo.work_category_code', N'SO') IS NULL
    EXEC(N'CREATE SEQUENCE dbo.work_category_code AS int START WITH 1 INCREMENT BY 1 NO CACHE')`)
  await tx.request().batch(`IF OBJECT_ID(N'dbo.work_categories', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.work_categories (
      code varchar(12) NOT NULL CONSTRAINT work_categories_pk PRIMARY KEY,
      name nvarchar(20) NOT NULL CONSTRAINT work_categories_name UNIQUE,
      color char(7) NOT NULL,
      group_name nvarchar(20) NOT NULL,
      sort_order int NOT NULL,
      default_kinds varchar(40) NULL,
      is_system bit NOT NULL CONSTRAINT work_categories_system_default DEFAULT 0
    );
    INSERT INTO dbo.work_categories(code,name,color,group_name,sort_order,default_kinds,is_system) VALUES
      ('QUOTE',N'견적','#38adf6',N'영업',10,'SALES',1), ('DELIVERY',N'납품','#2fb06c',N'영업',20,NULL,1),
      ('MEETING',N'회의·협의','#f89f96',N'공통',30,NULL,1), ('DEVELOP',N'개발','#6d82ea',N'개발·기술',40,'DEV,TECH',0),
      ('TEST',N'테스트','#ffd55c',N'개발·기술',50,NULL,0), ('FIELD',N'현장지원','#62d3a2',N'개발·기술',60,NULL,0),
      ('PURCHASE',N'구매','#ff8250',N'지원',70,'SUPPORT',0), ('APPROVAL',N'결재','#f4574d',N'지원',80,NULL,0),
      ('HR',N'인사','#a6b1f0',N'지원',90,NULL,0), ('ACCOUNTING',N'회계','#bccb4a',N'지원',100,NULL,0),
      ('OTHER',N'기타','#8f959c',N'공통',110,NULL,1);
  END`)
  await tx.request().batch(`IF OBJECT_ID(N'dbo.team_work_category_fk', N'F') IS NULL
  BEGIN
    IF OBJECT_ID(N'dbo.team_work_category', N'C') IS NOT NULL ALTER TABLE dbo.team_work DROP CONSTRAINT team_work_category;
    ALTER TABLE dbo.team_work ADD CONSTRAINT team_work_category_fk FOREIGN KEY (category) REFERENCES dbo.work_categories(code);
  END`)
}

// 직급 표(2026-12-29): 처음 만들 때만 기존 4개를 넣는다. team_users.title의 고정 목록 제약은 이 표를 가리키는 외래키로 바꾸고,
// 소속 규칙 제약은 추가한 직급도 '프로'와 같은 규칙(팀원, 담당 팀 없음)으로 받게 한다.
export async function migrateJobTitles(tx) {
  await tx.request().batch(`IF OBJECT_ID(N'dbo.job_title_code', N'SO') IS NULL
    EXEC(N'CREATE SEQUENCE dbo.job_title_code AS int START WITH 1 INCREMENT BY 1 NO CACHE')`)
  await tx.request().batch(`IF OBJECT_ID(N'dbo.job_titles', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.job_titles (
      code nvarchar(10) NOT NULL CONSTRAINT job_titles_pk PRIMARY KEY,
      name nvarchar(10) NOT NULL CONSTRAINT job_titles_name UNIQUE,
      sort_order int NOT NULL,
      is_system bit NOT NULL CONSTRAINT job_titles_system_default DEFAULT 0
    );
    INSERT INTO dbo.job_titles(code,name,sort_order,is_system) VALUES (N'대표',N'대표',10,1), (N'본부장',N'본부장',20,1), (N'팀장',N'팀장',30,1), (N'프로',N'프로',40,1);
  END`)
  await tx.request().batch(`IF OBJECT_ID(N'dbo.team_users_title_fk', N'F') IS NULL
  BEGIN
    IF OBJECT_ID(N'dbo.team_users_title_check', N'C') IS NOT NULL ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_title_check;
    ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_membership_by_title;
    ALTER TABLE dbo.team_users ADD CONSTRAINT team_users_membership_by_title CHECK (
      (is_admin=1 AND title IS NULL AND role='MEMBER' AND team_id IS NULL AND managed_team_id IS NULL) OR
      (is_admin=0 AND title IS NOT NULL AND (
        (title NOT IN (N'본부장',N'팀장') AND role='MEMBER' AND managed_team_id IS NULL) OR
        (title=N'본부장' AND role='MEMBER') OR
        (title=N'팀장' AND role='LEAD' AND managed_team_id IS NOT NULL AND team_id IS NOT NULL AND managed_team_id=team_id))));
    ALTER TABLE dbo.team_users ADD CONSTRAINT team_users_title_fk FOREIGN KEY (title) REFERENCES dbo.job_titles(code);
  END`)
}

// 업체(2026-12-29): 회사 전체가 함께 쓰는 업체와 업체 담당자. 처음 만들 때 팀·전체 공개 업무에 적힌 이름을 등록한다(개인 업무의 이름은 올리지 않음).
export async function migrateCompanies(tx) {
  await tx.request().batch(`IF OBJECT_ID(N'dbo.companies', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.companies (
      id int IDENTITY CONSTRAINT companies_pk PRIMARY KEY,
      name nvarchar(160) NOT NULL CONSTRAINT companies_name UNIQUE,
      phone nvarchar(40) NULL,
      address nvarchar(300) NULL,
      notes nvarchar(1000) NULL,
      version int NOT NULL CONSTRAINT companies_version_default DEFAULT 1,
      created_by int NULL REFERENCES dbo.team_users(id),
      created_at datetime2 NOT NULL CONSTRAINT companies_created_default DEFAULT SYSUTCDATETIME(),
      updated_by int NULL REFERENCES dbo.team_users(id),
      updated_at datetime2 NOT NULL CONSTRAINT companies_updated_default DEFAULT SYSUTCDATETIME()
    );
    CREATE TABLE dbo.company_contacts (
      company_id int NOT NULL REFERENCES dbo.companies(id) ON DELETE CASCADE,
      sort_order int NOT NULL,
      name nvarchar(50) NOT NULL,
      role nvarchar(50) NULL,
      phone nvarchar(40) NULL,
      email nvarchar(254) NULL,
      CONSTRAINT company_contacts_pk PRIMARY KEY (company_id,sort_order)
    );
    INSERT INTO dbo.companies(name) SELECT MIN(LTRIM(RTRIM(company))) FROM dbo.team_work
      WHERE personal_owner_id IS NULL AND deleted_at IS NULL AND LEN(LTRIM(company))>0 GROUP BY LTRIM(RTRIM(company));
  END`)
}

// 회의 제목·내용(2026-12-30 사용자 요청). 회의록 본문은 예전 그대로 agenda에 있어 이미 쓴 회의록과 AI 비서 조회가 바뀌지 않는다.
export async function migrateMeetingTitle(tx) {
  await tx.request().batch(`IF COL_LENGTH('dbo.team_meetings','title') IS NULL
    ALTER TABLE dbo.team_meetings ADD title nvarchar(100) NOT NULL CONSTRAINT team_meetings_title_default DEFAULT N'',
      summary nvarchar(2000) NOT NULL CONSTRAINT team_meetings_summary_default DEFAULT N''`)
}

// 주간보고 결재(2026-12-30): 관리자가 주는 결재 권한과, 주마다 한 장인 종합 보고.
export async function migrateReportApproval(tx) {
  await tx.request().batch(`IF COL_LENGTH('dbo.team_users','can_approve_reports') IS NULL
    ALTER TABLE dbo.team_users ADD can_approve_reports bit NOT NULL CONSTRAINT team_users_approve_reports_default DEFAULT 0`)
  await tx.request().batch(`IF OBJECT_ID(N'dbo.company_reports', N'U') IS NULL
    CREATE TABLE dbo.company_reports (
      week_start date NOT NULL CONSTRAINT company_reports_pk PRIMARY KEY,
      user_id int NOT NULL CONSTRAINT company_reports_user REFERENCES dbo.team_users(id),
      accomplishments nvarchar(max) NOT NULL,
      next_plan nvarchar(max) NOT NULL,
      approved_by int NULL CONSTRAINT company_reports_approver REFERENCES dbo.team_users(id),
      approved_at datetime2(0) NULL,
      edit_version uniqueidentifier NOT NULL CONSTRAINT company_reports_edit_version_default DEFAULT NEWID()
    )`)
}

// 조회 권한 나누기(2026-12-30): '업무 조회' 하나로 보던 회의록·주간보고를 따로 준다. 칸을 처음 만들 때 이미 받은 사람은 셋 다 켜서 보는 범위를 그대로 둔다.
export async function migrateViewPermissions(tx) {
  const [column] = await query(tx, "SELECT COL_LENGTH('dbo.team_users','can_view_all_meetings') AS size")
  if (column?.size) return
  await tx.request().batch(`ALTER TABLE dbo.team_users ADD can_view_all_meetings bit NOT NULL CONSTRAINT team_users_view_all_meetings_default DEFAULT 0,
    can_view_all_reports bit NOT NULL CONSTRAINT team_users_view_all_reports_default DEFAULT 0`)
  await tx.request().batch('UPDATE dbo.team_users SET can_view_all_meetings=1,can_view_all_reports=1 WHERE can_view_all_teams=1')
}

// 직원별 권한(2026-12-29): 관리 메뉴(조직관리·업무구분 관리)와 업무(팀 업무 관리·전체 팀 조회). 관리자가 직원마다 따로 준다.
export async function migrateManagerPermissions(tx) {
  await tx.request().batch(`IF COL_LENGTH('dbo.team_users','can_manage_org') IS NULL
    ALTER TABLE dbo.team_users ADD can_manage_org bit NOT NULL CONSTRAINT team_users_manage_org_default DEFAULT 0,
      can_manage_work bit NOT NULL CONSTRAINT team_users_manage_work_default DEFAULT 0;
    IF COL_LENGTH('dbo.team_users','can_manage_team_work') IS NULL
    ALTER TABLE dbo.team_users ADD can_manage_team_work bit NOT NULL CONSTRAINT team_users_manage_team_work_default DEFAULT 0,
      can_view_all_teams bit NOT NULL CONSTRAINT team_users_view_all_teams_default DEFAULT 0`)
  // 같은 날 잠깐 있던 시스템관리 탭의 칸을 지운다(사용자 결정으로 탭을 없앰, 받은 직원 없음).
  await tx.request().batch(`IF COL_LENGTH('dbo.team_users','can_manage_system') IS NOT NULL
    ALTER TABLE dbo.team_users DROP CONSTRAINT team_users_manage_system_default, COLUMN can_manage_system;
    IF COL_LENGTH('dbo.team_users','last_login_at') IS NOT NULL ALTER TABLE dbo.team_users DROP COLUMN last_login_at`)
}

export async function database() {
  connection ??= connect().catch(error => {
    connection = undefined
    throw error
  })
  return connection
}

export async function query(source, statement, params = {}) {
  const request = source.request()
  for (const [name, value] of Object.entries(params)) {
    const type = Buffer.isBuffer(value) ? sql.VarBinary(sql.MAX) : typeof value === 'number' ? sql.BigInt : sql.NVarChar(sql.MAX)
    request.input(name, type, value)
  }
  return (await request.query(statement)).recordset
}

export async function transaction(pool, work) {
  const tx = pool.transaction()
  await tx.begin()
  try {
    const result = await work(tx)
    await tx.commit()
    return result
  } catch (error) {
    await tx.rollback().catch(() => {})
    throw error
  }
}
