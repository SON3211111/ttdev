// 가짜 DB 보조: 모든 쿼리에 같은 행을 돌려주는 시험용 DB가 업체·담당자·팀 이름 조회(개체 사전)에는 빈 목록을 돌려주게 한다.
// 시험의 단언 대상(업무·통계 쿼리 결과)은 바꾸지 않는다.
const lookup = /^\s*SELECT (?:DISTINCT company FROM team_work|DISTINCT name FROM team_users WHERE name IS NOT NULL|name FROM teams ORDER BY LEN\(name\))/u
export const lookupAware = query => async (sql, ...rest) => lookup.test(sql) ? { recordset: [] } : query(sql, ...rest)
