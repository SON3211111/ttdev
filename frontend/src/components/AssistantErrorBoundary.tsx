import { Component, type ErrorInfo, type ReactNode } from 'react'

// AI 비서 화면에서 렌더링 오류가 나도 앱 전체가 사라지지 않게 막는다. 오류 내용은 콘솔에만 남긴다.
type Props = { children: ReactNode; onReset?: () => void }
type State = { failed: boolean }

export class AssistantErrorBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('AI assistant render error', error, info.componentStack)
  }

  reset = () => {
    this.setState({ failed: false })
    this.props.onReset?.()
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <div className="sw-assistant-notice" role="alert">
      답변을 화면에 표시하지 못했습니다. 다시 시도하거나 질문을 바꿔 주세요.
      <button type="button" className="sw-secondary" onClick={this.reset} style={{ marginLeft: 8 }}>다시 시도</button>
    </div>
  }
}
