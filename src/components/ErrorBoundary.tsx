import { Component, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryProps {
  children: ReactNode
  onReset: () => void
}

interface ErrorBoundaryState {
  hasError: boolean
}

/**
 * Предохранитель вокруг игрового экрана: ошибка React не должна оставлять
 * пользователя на пустой странице.
 */
export default class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[game screen]', error, info.componentStack)
  }

  private handleReset = (): void => {
    this.setState({ hasError: false })
    this.props.onReset()
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#050d0a] px-4 py-10 text-[#f1f6f2]">
          <div className="w-full max-w-[440px] rounded-2xl border border-[#d8b46a]/25 bg-[radial-gradient(circle_at_top,_#123326_0%,_#071711_70%)] p-6 text-center shadow-[0_18px_60px_rgba(0,0,0,0.35)]">
            <div className="text-2xl font-black text-[#d8b46a]">
              Что-то пошло не так
            </div>
            <p className="mt-2 text-sm text-[#a3b9ae]">
              Игровой экран столкнулся с ошибкой. Партию можно начать заново.
            </p>
            <button
              type="button"
              onClick={this.handleReset}
              className="mt-5 w-full rounded-xl bg-[#d8b46a] px-4 py-3 text-base font-black text-[#12241b] transition hover:bg-[#e5c67f] active:translate-y-px"
            >
              Вернуться к настройкам
            </button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
