// 설정 화면에서 지금 보여 줄 부분(2026-12-18). 설정 안의 탭 목록을 없애고,
// 머리글 프로필 메뉴·사이드바의 '설정', 휴대폰 전체 탭, '조직 관리'(관리자)가 이 값을 정한 뒤 설정 화면으로 간다.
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
// 2026-12-21부터 내 정보·화면 설정·보안·도움말은 한 화면에 함께 보인다. 메뉴를 누를 때마다 이 수가 늘고,
// 설정 화면은 그때 고른 부분으로 스크롤한다(같은 부분을 다시 눌러도 다시 간다).
let jumps = 0

export const settingsSection = () => current ?? undefined

// jump: 메뉴로 골라 그 부분으로 스크롤할 때 true. 뒤로 가기로 되돌릴 때는 스크롤하지 않는다.
export function setSettingsSection(section: SettingsSection, jump = true) {
  current = section
  if (jump) jumps += 1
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

export function useSettingsJump() {
  return useSyncExternalStore(subscribe, () => jumps)
}
