import type { ReactNode } from 'react'
import { categoryLabel, type Category } from './smartwork-data'

// 구분 색은 Smartwork.css의 --wc-{구분} 변수에 있고 배지에서는 점에만 씁니다. 구분 이름은 모든 팀이 같습니다(2026-12-17 통합).
export function CategoryBadge({ category, plain = false, children }: { category: Category; plain?: boolean; children?: ReactNode }) {
  return <span className={`sw-badge sw-badge-${category}${plain ? ' sw-category-label' : ''}`}>
    <i className="sw-badge-dot" aria-hidden="true" />{categoryLabel(category)}{children}
  </span>
}

// 여러 구분: 대표(첫 번째)부터 max개까지 배지로, 나머지는 +N으로 줄인다. 전체 이름은 title로.
export function CategoryBadges({ categories, max = 2 }: { categories: Category[]; max?: number }) {
  const shown = categories.slice(0, max), rest = categories.length - shown.length
  return <span className="sw-badges" title={categories.map(categoryLabel).join(', ')}>
    {shown.map(category => <CategoryBadge key={category} category={category} />)}
    {rest > 0 && <span className="sw-badge sw-badge-more">+{rest}</span>}
  </span>
}

export function OverdueBadge({ days }: { days: number }) {
  return <span className="sw-overdue-badge">D+{days}</span>
}
