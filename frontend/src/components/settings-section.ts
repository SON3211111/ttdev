// 설정 화면에서 지금 보여 줄 부분(2026-12-18). 설정 안의 탭 목록을 없애고,
// 머리글 프로필 메뉴·사이드바의 '설정', 휴대폰 전체 탭, '관리'(관리자와 관리 권한을 받은 직원)가 이 값을 정한 뒤 설정 화면으로 간다.
// 주소는 그대로 두고 새로고침해도 같은 부분이 열리도록 이 탭(sessionStorage)에만 기억한다.
import { useSyncExternalStore } from 'react'

export type SettingsSection = 'admin' | 'profile'
export const settingsTitles: Record<SettingsSection, string> = { admin: '관리', profile: '설정' }
const sections: readonly SettingsSection[] = ['admin', 'profile']
const key = 'ttech-settings-section'
const listeners = new Set<() => void>()

function read(): SettingsSection | null {
  try {
    const saved = sessionStorage.getItem(key)
    return sections.includes(saved as SettingsSection) ? saved as SettingsSection : null
  } catch {
    return null
  }
}

let current = typeof window !== 'undefined' ? read() : null

export const settingsSection = () => current ?? undefined

export function setSettingsSection(section: SettingsSection) {
  current = section
  try {
    sessionStorage.setItem(key, section)
  } catch {
    // 저장소를 못 쓰면 이번 화면에서만 기억합니다.
  }
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useSettingsSection() {
  return useSyncExternalStore(subscribe, () => current)
}
