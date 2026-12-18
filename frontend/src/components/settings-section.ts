// 설정 화면에서 지금 보여 줄 부분(2026-12-18). 설정 안의 탭 목록을 없애고,
// 머리글 프로필 메뉴(내 정보·화면 설정·보안·도움말)와 사이드바 '조직 관리'(관리자)가 이 값을 정한 뒤 설정 화면으로 간다.
// 주소는 그대로 두고 새로고침해도 같은 부분이 열리도록 이 탭(sessionStorage)에만 기억한다.
import { useSyncExternalStore } from 'react'

export type SettingsSection = 'admin' | 'profile' | 'display' | 'security' | 'help'
export const settingsTitles: Record<SettingsSection, string> = { admin: '조직 관리', profile: '내 정보', display: '화면 설정', security: '보안', help: '도움말' }
const sections: readonly SettingsSection[] = ['admin', 'profile', 'display', 'security', 'help']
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

export function setSettingsSection(section: SettingsSection) {
  current = section
  try {
    sessionStorage.setItem(key, section)
  } catch {
    // 저장소를 못 쓰면 이번 화면에서만 기억합니다.
  }
  listeners.forEach(listener => listener())
}

export function useSettingsSection() {
  return useSyncExternalStore(listener => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, () => current)
}
