import { useEffect, useRef, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { registerPwaUpdates } from './register';
import './pwa.css';

export type PwaStatusViewProps = {
  offline: boolean;
  updateAvailable: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  onDismiss?: () => void;
};

export function PwaStatusView({ offline, updateAvailable, refreshing = false, onRefresh, onDismiss }: PwaStatusViewProps) {
  return (
    <>
      {updateAvailable && (
        <div className="pwa-update-toast">
          <button type="button" className="pwa-update-banner" aria-label="发现新版本，点击刷新" disabled={refreshing} onClick={onRefresh}>
            <RefreshCw aria-hidden="true" />
            <span>{refreshing ? '正在刷新…' : '发现新版本，点击刷新'}</span>
            <small aria-hidden="true">已在后台就绪</small>
          </button>
          {onDismiss && (
            <button type="button" className="pwa-update-dismiss" aria-label="稍后" title="稍后刷新" disabled={refreshing} onClick={onDismiss}>
              稍后
            </button>
          )}
        </div>
      )}
      {offline && (
        <div className="pwa-offline-capsule" role="status">
          <WifiOff aria-hidden="true" />
          <span>离线模式 · 修改已保存在本机</span>
        </div>
      )}
    </>
  );
}

export function PwaStatus() {
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && 'onLine' in navigator ? !navigator.onLine : false);
  const [applyUpdate, setApplyUpdate] = useState<(() => void) | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const lastApplyRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const stopPwa = registerPwaUpdates((available, apply) => {
      if (available) {
        // Re-show only when a genuinely new waiting worker surfaces (fresh apply callback closure).
        if (lastApplyRef.current !== apply) {
          lastApplyRef.current = apply;
          setDismissed(false);
        }
        setApplyUpdate(() => apply);
      } else {
        lastApplyRef.current = null;
        setApplyUpdate(null);
        setDismissed(false);
        setRefreshing(false);
      }
    });
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      stopPwa();
    };
  }, []);

  return (
    <PwaStatusView
      offline={offline}
      updateAvailable={Boolean(applyUpdate) && !dismissed}
      refreshing={refreshing}
      onRefresh={() => {
        if (!applyUpdate || refreshing) return;
        setRefreshing(true);
        applyUpdate();
      }}
      onDismiss={() => setDismissed(true)}
    />
  );
}

export default PwaStatus;
