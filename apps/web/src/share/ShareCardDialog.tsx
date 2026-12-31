import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Share2, ShieldCheck, X } from 'lucide-react';
import type { TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { NativeDialog } from '@/components/native-dialog';
import { buildShareModel, type ShareModel, type ShareScope, type ShareStyle } from './share-model';
import {
  canvasToPngBlob, downloadPngBlob, getShareCardDimensions, renderShareCard, shareOrDownloadPng, SHARE_CARD_SCALE,
} from './render-card';
import { sanitizeFilenameSegment } from '../workbench/shared';
import './share-card.css';

export type ShareCardDialogProps = {
  doc: TripDocument;
  initialDayId?: string;
  initialStyle?: ShareStyle;
  initialScope?: ShareScope;
  onClose: () => void;
};

export function shareCardFilename(model: ShareModel): string {
  const safeCity = sanitizeFilenameSegment(model.city);
  const range = model.scope === 'day' ? (model.days[0]?.date ?? model.startDate) : '全程';
  return `${safeCity}-${range}-${model.style === 'rail' ? '票根' : '浮岛'}.png`;
}

/** Pure file action helper shared by dialog and tests. */
export async function exportShareCardPng(
  model: ShareModel,
  action: 'download' | 'share',
  deps?: {
    canvas?: HTMLCanvasElement | null;
    render?: typeof renderShareCard;
    toBlob?: typeof canvasToPngBlob;
    download?: typeof downloadPngBlob;
    navigatorRef?: Parameters<typeof shareOrDownloadPng>[0]['navigatorRef'];
  },
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const render = deps?.render ?? renderShareCard;
  const toBlob = deps?.toBlob ?? canvasToPngBlob;
  const download = deps?.download ?? downloadPngBlob;
  const reusableCanvas = deps?.canvas && deps.canvas.width > 0 && deps.canvas.height > 0 ? deps.canvas : null;
  let tempCanvas: HTMLCanvasElement | null = null;
  let blob: Blob;
  try {
    const canvas = reusableCanvas ?? (tempCanvas = await render(model));
    blob = await toBlob(canvas);
  } finally {
    if (tempCanvas) { tempCanvas.width = 0; tempCanvas.height = 0; }
  }
  const filename = shareCardFilename(model);
  if (action === 'download') {
    download(blob, filename);
    return 'downloaded';
  }
  return shareOrDownloadPng({ blob, filename, download, navigatorRef: deps?.navigatorRef });
}

export function ShareCardDialog({ doc, initialDayId, initialStyle = 'rail', initialScope = 'day', onClose }: ShareCardDialogProps) {
  const sortedDays = useMemo(() => [...doc.core.days].sort((a, b) => a.date.localeCompare(b.date)), [doc]);
  const [style, setStyle] = useState<ShareStyle>(initialStyle);
  const [scope, setScope] = useState<ShareScope>(initialScope);
  const [selectedDayId, setSelectedDayId] = useState(() =>
    initialDayId && doc.core.days.some(day => day.id === initialDayId) ? initialDayId : sortedDays[0]?.id ?? '');
  const effectiveDayId = sortedDays.some(day => day.id === selectedDayId) ? selectedDayId : (sortedDays[0]?.id ?? '');

  const model = useMemo(
    () => buildShareModel(doc, { style, scope, dayId: effectiveDayId || undefined }),
    [doc, style, scope, effectiveDayId],
  );
  const dims = useMemo(() => getShareCardDimensions(model), [model]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderedModelRef = useRef<ShareModel | null>(null);
  const [previewState, setPreviewState] = useState<'rendering' | 'ready' | 'error'>('rendering');
  const [previewError, setPreviewError] = useState('');
  const [busyAction, setBusyAction] = useState<'download' | 'share' | null>(null);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    const target = canvasRef.current;
    if (!target) return;
    const controller = new AbortController();
    let cancelled = false;
    renderedModelRef.current = null;
    setPreviewState('rendering');
    setPreviewError('');
    void renderShareCard(model, { canvas: target, signal: controller.signal }).then(() => {
      if (cancelled || controller.signal.aborted) return;
      renderedModelRef.current = model;
      setPreviewState('ready');
    }).catch((error: unknown) => {
      if (cancelled || controller.signal.aborted || (error as { name?: string } | null)?.name === 'AbortError') return;
      renderedModelRef.current = null;
      setPreviewState('error');
      setPreviewError(error instanceof Error ? error.message : '预览生成失败，请重试。');
    });
    return () => { cancelled = true; controller.abort(); };
  }, [model]);

  const runAction = async (action: 'download' | 'share') => {
    if (busyAction) return;
    setBusyAction(action);
    setActionError('');
    setNotice('');
    try {
      const readyCanvas = previewState === 'ready' && renderedModelRef.current === model ? canvasRef.current : null;
      const outcome = await exportShareCardPng(model, action, { canvas: readyCanvas });
      if (action === 'download') setNotice('已下载 PNG 长图');
      else if (outcome === 'shared') setNotice('已调起系统分享');
      else if (outcome === 'downloaded') setNotice('当前设备不支持直接分享文件，已自动下载 PNG 长图');
      else setNotice('已取消系统分享');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '生成图片失败，请重试。');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <NativeDialog labelledBy="share-card-title" className="share-card-dialog" onClose={onClose}>
      <div className="share-card-shell" data-style={style} data-scope={scope}>
        <header className="share-card-head">
          <div>
            <p className="share-card-eyebrow">MORROW · 离线分享长图</p>
            <h2 id="share-card-title">分享行程长图</h2>
            <p className="share-card-sub">实时预览 · {dims.scale < SHARE_CARD_SCALE ? '高清自适应 PNG' : '2x 高清 PNG'} · 无需联网或密钥</p>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭分享预览" onClick={onClose}><X /></Button>
        </header>

        <div className="share-card-body">
          <div className="share-card-controls">
            <div className="share-field">
              <span className="share-field-label">分享风格</span>
              <div className="share-switch" role="group" aria-label="分享风格">
                <button type="button" aria-pressed={style === 'rail'} data-initial-focus onClick={() => setStyle('rail')}>票根</button>
                <button type="button" aria-pressed={style === 'island'} onClick={() => setStyle('island')}>浮岛</button>
              </div>
            </div>

            <div className="share-field">
              <span className="share-field-label">分享范围</span>
              <div className="share-switch" role="group" aria-label="分享范围">
                <button type="button" aria-pressed={scope === 'day'} onClick={() => setScope('day')}>单日</button>
                <button type="button" aria-pressed={scope === 'trip'} onClick={() => setScope('trip')}>全程</button>
              </div>
            </div>

            {scope === 'day' && sortedDays.length > 0 && (
              <label className="share-field share-day-field">
                <span className="share-field-label">分享日期</span>
                <select className="share-day-select" aria-label="选择分享日期" value={effectiveDayId} onChange={event => setSelectedDayId(event.target.value)}>
                  {sortedDays.map((day, index) => <option key={day.id} value={day.id}>第 {index + 1} 天 · {day.date}</option>)}
                </select>
              </label>
            )}

            <dl className="share-summary">
              <div><dt>日期</dt><dd>{model.dateRangeText}</dd></div>
              <div><dt>规模</dt><dd>{model.scope === 'day' ? `${model.days[0]?.label ?? '单日'} · ${model.totalStops} 站` : `${model.totalDayCount} 天 · 共 ${model.totalStops} 站`}</dd></div>
              <div><dt>输出</dt><dd className="num">{dims.pixelWidth} px 宽 PNG{dims.scale < SHARE_CARD_SCALE ? '（长图自适应缩放）' : ''}</dd></div>
            </dl>

            <p className="share-privacy"><ShieldCheck aria-hidden="true" /><span>已脱敏投影：不含私人笔记、私人清单、个人偏好与预订备注；锁定项仅显示徽标。</span></p>
          </div>

          <div className="share-card-preview-col">
            <div className="share-card-preview-box" aria-busy={previewState === 'rendering'}>
              <canvas ref={canvasRef} className="share-card-canvas" role="img" aria-label="分享长图实时预览" data-style={style} data-scope={scope} data-ready={previewState === 'ready'} />
            </div>
            <p className="share-preview-status" aria-live="polite">
              {previewState === 'rendering' ? '正在生成预览…' : previewState === 'ready' ? `预览已就绪 · ${model.days.length} 天 · ${model.totalStops} 站` : ''}
            </p>
            {previewState === 'error' && <p className="share-error" role="alert">{previewError || '预览生成失败，请重试。'}</p>}
          </div>
        </div>

        <footer className="share-card-footer">
          <div className="share-footer-buttons">
            <Button type="button" variant="outline" onClick={() => void runAction('share')} disabled={busyAction !== null}>
              <Share2 data-icon="inline-start" />{busyAction === 'share' ? '处理中…' : '分享图片'}
            </Button>
            <Button type="button" onClick={() => void runAction('download')} disabled={busyAction !== null}>
              <Download data-icon="inline-start" />{busyAction === 'download' ? '生成中…' : '下载 PNG'}
            </Button>
          </div>
          <p className="share-footer-hint">移动端优先系统分享，不支持时自动下载 PNG</p>
          {notice && <p className="share-action-notice" role="status">{notice}</p>}
          {actionError && <p className="share-error" role="alert">{actionError}</p>}
        </footer>
      </div>
    </NativeDialog>
  );
}

export default ShareCardDialog;
