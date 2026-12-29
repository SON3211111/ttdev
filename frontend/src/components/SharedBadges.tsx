import type { ReactNode } from 'react'
import { categoryLabel, categoryStyle, type Category } from './work-categories'

// 구분 이름과 색은 업무구분 표에서 오고(work-categories.ts) 배지에서는 색을 점에만 씁니다.
export function CategoryBadge({ category, plain = false, children }: { category: Category; plain?: boolean; children?: ReactNode }) {
  return <span className={`sw-badge${plain ? ' sw-category-label' : ''}`} style={categoryStyle(category)}>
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
