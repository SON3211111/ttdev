// Vite는 프론트 개발 서버입니다. 이 파일은 Docker 안에서 실행할 서버 주소/파일 감지/API 전달 방식을 정합니다.
// 프록시는 요청을 대신 전달하는 기능입니다. 브라우저의 /api 요청을 아래 backend:8080으로 보냅니다.

import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// 개발 서버(테스트 화면)는 앱으로 설치되지 않게 manifest 연결을 빼고, 탭 이름에 '테스트'를 붙여 운영 화면과 구분한다.
// 운영 빌드(npm run build)에는 적용되지 않는다(apply: 'serve').
const devOnlyHead: Plugin = {
  name: 'ttech-dev-head',
  apply: 'serve',
  transformIndexHtml: html => html
    .replace(/\s*<link rel="manifest"[^>]*>/, '')
    .replace('<title>t&amp;tech</title>', '<title>[테스트] t&amp;tech</title>'),
}

export default defineConfig({
  plugins: [react(), devOnlyHead],

  server: {
    host: '0.0.0.0',
    port: 5173,

    watch: {
      // Docker에 연결한 Windows 파일은 변경 알림이 누락될 수 있어 1초마다 바뀌었는지 직접 확인합니다(폴링).
      usePolling: true,
      interval: 1000,
    },

    proxy: {
      '/api': {
        target: process.env.API_TARGET ?? 'http://backend:8080',
        changeOrigin: true,
      },
    },
  },
})
