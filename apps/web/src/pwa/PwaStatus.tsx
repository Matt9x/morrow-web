import { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { registerPwaUpdates } from './register';
import './pwa.css';

export type PwaStatusViewProps = {
  offline: boolean;
  updateAvailable: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
};

export function PwaStatusView({ offline, updateAvailable, refreshing = false, onRefresh }: PwaStatusViewProps) {
  return (
    <>
      {updateAvailable && (
        <button type="button" className="pwa-update-banner" aria-label="发现新版本，点击刷新" disabled={refreshing} onClick={onRefresh}>
          <RefreshCw aria-hidden="true" />
          <span>{refreshing ? '正在刷新…' : '发现新版本，点击刷新'}</span>
          <small aria-hidden="true">已在后台就绪</small>
        </button>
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

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const stopPwa = registerPwaUpdates((available, apply) => {
      setApplyUpdate(() => (available ? apply : null));
      if (!available) setRefreshing(false);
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
      updateAvailable={Boolean(applyUpdate)}
      refreshing={refreshing}
      onRefresh={() => {
        if (!applyUpdate || refreshing) return;
        setRefreshing(true);
        applyUpdate();
      }}
    />
  );
}

export default PwaStatus;
