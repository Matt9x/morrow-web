import { Component, type ErrorInfo, type ReactNode } from 'react';

export type ChunkErrorBoundaryProps = {
  children: ReactNode;
  fallback: ReactNode | ((error: Error, reset: () => void) => ReactNode);
  onError?: (error: Error) => void;
  /** Changing this value clears a previous failure so the subtree can retry (e.g. switching city or panel). */
  resetKey?: string | number;
};

type ChunkErrorBoundaryState = { error: Error | null };

/**
 * Catches `React.lazy()` dynamic-import failures (e.g. offline with an uncached lazy chunk)
 * so a missing chunk never unmounts the whole React tree (white screen).
 */
export class ChunkErrorBoundary extends Component<ChunkErrorBoundaryProps, ChunkErrorBoundaryState> {
  state: ChunkErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ChunkErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    this.props.onError?.(error);
  }

  componentDidUpdate(prevProps: ChunkErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  reset = () => {
    if (this.state.error) this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      return typeof this.props.fallback === 'function'
        ? this.props.fallback(this.state.error, this.reset)
        : this.props.fallback;
    }
    return this.props.children;
  }
}

export function LazyViewFallback({ title = '该功能模块暂未加载成功', description = '当前可能处于离线状态且该模块尚未缓存到本机。行程与本地修改已安全保存在本机，不受影响。', actionLabel = '返回工作台', onAction }: {
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <section className="lazy-view-fallback page-width" role="alert">
      <h2>{title}</h2>
      <p>{description}</p>
      {onAction && <button type="button" className="lazy-view-fallback-action" onClick={onAction}>{actionLabel}</button>}
    </section>
  );
}
