import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PwaStatusView } from './PwaStatus';

describe('PwaStatusView', () => {
  it('renders nothing when online and up to date (zero idle UI noise)', () => {
    expect(renderToStaticMarkup(<PwaStatusView offline={false} updateAvailable={false} />)).toBe('');
  });

  it('renders gentle top refresh button with exact accessible name for new version', () => {
    const html = renderToStaticMarkup(<PwaStatusView offline={false} updateAvailable onRefresh={() => undefined} />);
    expect(html).toContain('aria-label="发现新版本，点击刷新"');
    expect(html).toContain('<button');
    expect(html).toContain('发现新版本，点击刷新');
    expect(html).not.toContain('离线模式');
  });

  it('renders non-intrusive offline capsule with exact required copy and status role', () => {
    const html = renderToStaticMarkup(<PwaStatusView offline updateAvailable={false} />);
    expect(html).toContain('离线模式 · 修改已保存在本机');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('发现新版本');
  });

  it('can show both states simultaneously without overlapping DOM ids', () => {
    const html = renderToStaticMarkup(<PwaStatusView offline updateAvailable refreshing />);
    expect(html).toContain('正在刷新…');
    expect(html).toContain('离线模式 · 修改已保存在本机');
  });

  it('renders a lightweight 稍后 dismiss button alongside the refresh action when onDismiss is provided', () => {
    const html = renderToStaticMarkup(<PwaStatusView offline={false} updateAvailable onRefresh={() => undefined} onDismiss={() => undefined} />);
    expect(html).toContain('pwa-update-toast');
    expect(html).toContain('pwa-update-dismiss');
    expect(html).toContain('aria-label="稍后"');
    expect(html).toContain('>稍后</button>');
    expect(html).toContain('aria-label="发现新版本，点击刷新"');
  });
});
