import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createSampleTrip } from '@morrow/web-core';
import { ShareCardDialog, exportShareCardPng, shareCardFilename } from './ShareCardDialog';
import { buildShareModel } from './share-model';

describe('ShareCardDialog', () => {
  const doc = createSampleTrip('杭州', 3, '2031-06-01T00:00:00Z');

  it('renders accessible style/scope switch groups, preview canvas, privacy notice and download/share CTAs', () => {
    const firstId = doc.core.visits[0]!;
    doc.core.privateNotes.push({ id: 'pn', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, visitId: firstId.id, body: 'CANARY_DIALOG_NOTE' });
    doc.visitDetails[firstId.id]!.booking = { category: 'activity', confirmedAt: null, trainCode: null, remark: 'CANARY_DIALOG_REMARK' };

    const html = renderToStaticMarkup(
      <ShareCardDialog doc={doc} initialDayId={doc.core.days[1]!.id} initialStyle="rail" initialScope="day" onClose={() => undefined} />,
    );
    expect(html).toContain('分享行程长图');
    expect(html).toContain('aria-label="分享风格"');
    expect(html).toContain('aria-label="分享范围"');
    expect(html).toContain('票根');
    expect(html).toContain('浮岛');
    expect(html).toContain('单日');
    expect(html).toContain('全程');
    expect(html).toContain('aria-label="选择分享日期"');
    expect(html).toContain('分享长图实时预览');
    expect(html).toContain('下载 PNG');
    expect(html).toContain('分享图片');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('不含私人笔记');
    expect(html).not.toContain('CANARY_');
  });

  it('defaults selected day select options to all trip days and omits day selector in 全程 scope', () => {
    const fullHtml = renderToStaticMarkup(
      <ShareCardDialog doc={doc} initialScope="trip" onClose={() => undefined} />,
    );
    expect(fullHtml).not.toContain('aria-label="选择分享日期"');
    expect(fullHtml).toContain('data-scope="trip"');
  });

  it('exportShareCardPng downloads directly for download and uses native share/fallback for share', async () => {
    const model = buildShareModel(doc, { scope: 'day', style: 'island', dayId: doc.core.days[0]!.id, now: '2031-06-01T00:00:00Z' });
    expect(shareCardFilename(model)).toBe(`杭州-${model.days[0]!.date}-浮岛.png`);
    const tripModel = { ...model, scope: 'trip' as const };
    expect(shareCardFilename(tripModel)).toBe('杭州-全程-浮岛.png');

    const fakeCanvas = { width: 2160, height: 4000 } as HTMLCanvasElement;
    const blob = new Blob(['png'], { type: 'image/png' });
    const render = vi.fn().mockResolvedValue(fakeCanvas);
    const toBlob = vi.fn().mockResolvedValue(blob);
    const download = vi.fn();

    const r1 = await exportShareCardPng(model, 'download', { render, toBlob, download });
    expect(r1).toBe('downloaded');
    expect(download).toHaveBeenCalledWith(blob, shareCardFilename(model));

    const share = vi.fn().mockResolvedValue(undefined);
    const r2 = await exportShareCardPng(model, 'share', {
      render, toBlob, download,
      navigatorRef: { canShare: () => true, share },
    });
    expect(r2).toBe('shared');
    expect(share).toHaveBeenCalledTimes(1);
    expect(fakeCanvas.width).toBe(0);
    expect(fakeCanvas.height).toBe(0);
  });

  it('reuses a ready preview canvas without re-rendering and falls back cleanly for invalid dayId / unsafe city names', async () => {
    const model = buildShareModel(doc, { scope: 'day', style: 'rail', dayId: doc.core.days[0]!.id, now: '2031-06-01T00:00:00Z' });
    const readyCanvas = { width: 2160, height: 1800 } as HTMLCanvasElement;
    const blob = new Blob(['png'], { type: 'image/png' });
    const render = vi.fn();
    const toBlob = vi.fn().mockResolvedValue(blob);
    const download = vi.fn();

    await exportShareCardPng(model, 'download', { canvas: readyCanvas, render, toBlob, download });
    expect(render).not.toHaveBeenCalled();
    expect(toBlob).toHaveBeenCalledWith(readyCanvas);
    expect(readyCanvas.width).toBe(2160);
    expect(readyCanvas.height).toBe(1800);

    const unsafeModel = { ...model, city: ' 杭州/西湖:*?"<>| ' };
    expect(shareCardFilename(unsafeModel)).toBe(`杭州-西湖-${model.days[0]!.date}-票根.png`);

    const fallbackHtml = renderToStaticMarkup(
      <ShareCardDialog doc={doc} initialDayId="missing-day-id" initialStyle="rail" initialScope="day" onClose={() => undefined} />,
    );
    expect(fallbackHtml).toContain(`value="${doc.core.days[0]!.id}" selected=""`);
    expect(fallbackHtml).toContain('2160 px 宽 PNG');
  });

  it('shows clamped pixel width and adaptive label for extra-long trips', () => {
    const longDoc = createSampleTrip('杭州', 7, '2031-06-01T00:00:00Z');
    const sourcePlace = longDoc.placeDetails[longDoc.core.visits[0]!.placeId]!;
    for (const day of longDoc.core.days) {
      while (day.visitIds.length < 6) {
        const id = `extra-${day.id}-${day.visitIds.length}`;
        longDoc.core.visits.push({ id, tripId: longDoc.core.trip.id, version: 1, creatorId: longDoc.core.trip.creatorId, dayId: day.id, placeId: sourcePlace.id, title: '补充景点', timing: null, minimumStayMinutes: null });
        longDoc.visitDetails[id] = { mustVisit: false, costMinor: null, openingWindow: null, internalWalkMeters: null };
        day.visitIds.push(id);
      }
    }
    const html = renderToStaticMarkup(
      <ShareCardDialog doc={longDoc} initialScope="trip" initialStyle="island" onClose={() => undefined} />,
    );
    expect(html).toContain('长图自适应缩放');
    expect(html).toContain('高清自适应 PNG');
    expect(html).not.toContain('2160 px 宽 PNG');
  });
});
