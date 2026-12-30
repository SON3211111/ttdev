export type MergeSource = { id: number; name: string; accomplishments: string; nextPlan: string }

// 보고 합치기(2026-12-30 사용자 요청): 팀 보고는 팀원 보고를, 종합 보고는 팀 보고를 합친 글이다. 양식이 같아 금주는 금주에, 차주는 차주에 들어간다.
// 넣은 글은 '[이름]' 한 줄과 보고 내용이다.
export const mergeFields = ['accomplishments', 'nextPlan'] as const
const heading = (source: MergeSource) => `[${source.name}]`
const block = (source: MergeSource, field: typeof mergeFields[number]) => heading(source) + '\n' + source[field].trim()
export const hasSource = (text: string, source: MergeSource) => text.split('\n').includes(heading(source))

export function addSource(text: string, source: MergeSource, field: typeof mergeFields[number]) {
  return !source[field].trim() || hasSource(text, source) ? text : [text.trimEnd(), block(source, field)].filter(Boolean).join('\n\n')
}
// 사람이 고친 글은 지우지 않는다(넣은 그대로일 때만 뺀다).
export function removeSource(text: string, source: MergeSource, field: typeof mergeFields[number]) {
  const part = block(source, field) + '\n\n'
  return (text + '\n\n').includes(part) ? (text + '\n\n').replace(part, () => '').trim() : text
}
// 처음 쓸 때는 낸 보고를 모두 합친 글로 시작한다. 글자 수를 넘는 사람부터는 넣지 않고 이름 버튼으로 남긴다.
export function mergeAll(sources: MergeSource[], max: number) {
  let merged = { accomplishments: '', nextPlan: '' }
  for (const source of sources) {
    const next = { accomplishments: addSource(merged.accomplishments, source, 'accomplishments'), nextPlan: addSource(merged.nextPlan, source, 'nextPlan') }
    if (next.accomplishments.length > max || next.nextPlan.length > max) break
    merged = next
  }
  return merged
}
