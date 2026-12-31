import type { ErrorInfo, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChunkErrorBoundary, LazyViewFallback, type ChunkErrorBoundaryProps } from './ChunkErrorBoundary';

type BoundaryInstance = {
  state: { error: Error | null };
  props: ChunkErrorBoundaryProps;
  setState: (s: Partial<{ error: Error | null }>) => void;
  render: () => ReactNode;
  componentDidCatch: (error: Error, info: ErrorInfo) => void;
  componentDidUpdate: (prevProps: ChunkErrorBoundaryProps) => void;
  reset: () => void;
};

function makeInstance(props: Partial<ChunkErrorBoundaryProps> & Pick<ChunkErrorBoundaryProps, 'fallback'>): BoundaryInstance {
  const inst = new ChunkErrorBoundary({ children: null, ...props }) as unknown as BoundaryInstance;
  inst.setState = (s) => { inst.state = { ...inst.state, ...s }; };
  return inst;
}

describe('ChunkErrorBoundary', () => {
  it('renders children normally when no error and switches to fallback after derived error state', () => {
    const props: ChunkErrorBoundaryProps = { children: 'CHILD-OK', fallback: '2D-FALLBACK', resetKey: 'hangzhou' };
    const inst = makeInstance(props);
    expect(renderToStaticMarkup(inst.render() as ReactNode)).toBe('CHILD-OK');

    const err = new Error('Failed to fetch dynamically imported module');
    inst.state = ChunkErrorBoundary.getDerivedStateFromError(err);
    expect(renderToStaticMarkup(inst.render() as ReactNode)).toBe('2D-FALLBACK');
  });

  it('calls onError in componentDidCatch and resets on resetKey change or manual reset()', () => {
    const onError = vi.fn();
    const inst = makeInstance({ fallback: 'FB', onError, resetKey: 'today' });
    const err = new Error('chunk load failed');
    inst.state = ChunkErrorBoundary.getDerivedStateFromError(err);
    inst.componentDidCatch(err, {} as ErrorInfo);
    expect(onError).toHaveBeenCalledWith(err);
    expect(renderToStaticMarkup(inst.render() as ReactNode)).toBe('FB');

    // Same resetKey keeps fallback; changing resetKey clears error.
    inst.componentDidUpdate({ children: null, fallback: 'FB', resetKey: 'today' });
    expect(inst.state.error).not.toBeNull();
    inst.componentDidUpdate({ children: null, fallback: 'FB', resetKey: 'hangzhou' });
    expect(inst.state.error).toBeNull();

    // Manual reset callback also works and renders function fallback.
    const instFn = makeInstance({ resetKey: 'a', fallback: (_e: Error, reset: () => void) => <button type="button" onClick={reset}>retry</button> });
    instFn.state = ChunkErrorBoundary.getDerivedStateFromError(err);
    instFn.reset();
    expect(instFn.state.error).toBeNull();
  });

  it('LazyViewFallback renders accessible alert with offline reassurance and optional back action', () => {
    const html = renderToStaticMarkup(<LazyViewFallback title="随行视图暂未加载" actionLabel="返回工作台" onAction={() => undefined} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('随行视图暂未加载');
    expect(html).toContain('已安全保存在本机');
    expect(html).toContain('返回工作台');
  });
});
