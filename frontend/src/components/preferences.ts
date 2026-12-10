// 화면 설정(다크 모드·글자 크기·첫 화면·캘린더 기본 보기·새 업무 기본 알림)입니다.
// 서버에 저장하지 않고 이 브라우저(localStorage)에만 둡니다. 다른 PC에서는 기본값으로 보입니다.
// index.html의 작은 스크립트가 첫 화면을 그리기 전에 테마·글자 크기를 먼저 붙여 화면이 깜빡이지 않게 합니다(키 이름을 바꾸면 거기도 고칩니다).
import { useSyncExternalStore } from 'react'
import { alertOptions } from './smartwork-data'

export type ThemeChoice = 'system' | 'light' | 'dark'
export type FontSize = 'normal' | 'large'
export type StartPage = 'workspaces' | 'calendar' | 'today'
export type CalendarStart = 'month' | 'week' | 'day'
export type Preferences = {
  theme: ThemeChoice
  fontSize: FontSize
  startPage: StartPage
  calendarView: CalendarStart
  // 새 업무를 열 때 미리 켜 둘 알림. 빈 배열이면 알림 없이 시작합니다.
  alerts: string[]
}

export const defaultPreferences: Preferences = { theme: 'system', fontSize: 'normal', startPage: 'workspaces', calendarView: 'month', alerts: ['3일 전'] }
const key = 'ttech-preferences'
const listeners = new Set<() => void>()
const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : undefined

function read(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Preferences>
    const pick = <T,>(value: unknown, choices: readonly T[], fallback: T) => choices.includes(value as T) ? value as T : fallback
    return {
      theme: pick(saved.theme, ['system', 'light', 'dark'], defaultPreferences.theme),
      fontSize: pick(saved.fontSize, ['normal', 'large'], defaultPreferences.fontSize),
      startPage: pick(saved.startPage, ['workspaces', 'calendar', 'today'], defaultPreferences.startPage),
      calendarView: pick(saved.calendarView, ['month', 'week', 'day'], defaultPreferences.calendarView),
      alerts: Array.isArray(saved.alerts) ? alertOptions.filter(choice => saved.alerts!.includes(choice)) : defaultPreferences.alerts,
    }
  } catch {
    return defaultPreferences
  }
}

let current = read()

// 'system'이면 운영체제 설정을 따라 실제로 쓸 테마를 정합니다.
export function resolvedTheme(theme: ThemeChoice = current.theme) {
  return theme === 'system' ? darkQuery?.matches ? 'dark' : 'light' : theme
}

function apply() {
  const root = document.documentElement
  root.dataset.theme = resolvedTheme()
  root.dataset.fontSize = current.fontSize
}

export function getPreferences() {
  return current
}

export function savePreferences(change: Partial<Preferences>) {
  current = { ...current, ...change }
  try {
    localStorage.setItem(key, JSON.stringify(current))
  } catch {
    // 저장소를 쓸 수 없으면 이번 창에서만 적용합니다.
  }
  apply()
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function usePreferences() {
  return useSyncExternalStore(subscribe, getPreferences)
}

if (typeof window !== 'undefined') {
  apply()
  darkQuery?.addEventListener('change', () => {
    if (current.theme === 'system') {
      apply()
      listeners.forEach(listener => listener())
    }
  })
  // 다른 탭에서 바꾼 설정도 따라갑니다.
  window.addEventListener('storage', event => {
    if (event.key !== key) return
    current = read()
    apply()
    listeners.forEach(listener => listener())
  })
}
