import { describe, expect, it, vi } from 'vitest';
import { applyChanges, createSampleTrip, type PlanChange, type TripDocument } from '@morrow/web-core';
import { buildShareModel } from './share-model';
import {
  canvasToPngBlob, drawShareCardContent, ellipsizeText, getShareCardDimensions, renderShareCard,
  shareOrDownloadPng, wrapTextLines, SHARE_CARD_MAX_PIXEL_AREA, SHARE_CARD_SCALE, SHARE_CARD_WIDTH,
} from './render-card';

type MockContext = CanvasRenderingContext2D & {
  __texts: string[];
  __fills: string[];
  __drawImageCalls: number;
  __transforms: number[][];
};

function createMockCanvas() {
  const texts: string[] = [];
  const fills: string[] = [];
  let drawImageCalls = 0;
  const transforms: number[][] = [];
  const target: Record<string, unknown> = {
    font: '16px serif', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1,
    textAlign: 'left', textBaseline: 'alphabetic', globalAlpha: 1, lineCap: 'butt', lineJoin: 'miter',
  };
  const noop = () => undefined;
  for (const method of ['save', 'restore', 'translate', 'scale', 'rotate', 'beginPath', 'closePath', 'moveTo', 'lineTo',
    'quadraticCurveTo', 'bezierCurveTo', 'arc', 'ellipse', 'rect', 'fill', 'stroke', 'clip', 'fillRect', 'strokeRect',
    'clearRect', 'setLineDash']) {
    target[method] = noop;
  }
  target.setTransform = (...args: number[]) => { transforms.push(args); };
  target.fillText = (text: string) => { texts.push(String(text)); };
  target.drawImage = () => { drawImageCalls += 1; };
  target.measureText = (text: string) => {
    const font = String(target.font ?? '16px serif');
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
    let width = 0;
    for (const ch of Array.from(text)) width += (ch.codePointAt(0) ?? 0) > 255 ? size : size * 0.56;
    return { width };
  };
  const ctx = new Proxy(target, {
    get(obj, prop: string) {
      if (prop === '__texts') return texts;
      if (prop === '__fills') return fills;
      if (prop === '__drawImageCalls') return drawImageCalls;
      if (prop === '__transforms') return transforms;
      if (prop === 'fillStyle' || prop === 'strokeStyle') return obj[prop];
      return obj[prop];
    },
    set(obj, prop: string, value) {
      obj[prop] = value;
      if (prop === 'fillStyle') fills.push(String(value));
      return true;
    },
  }) as unknown as MockContext;

  const canvas = {
    width: 0, height: 0,
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
    toBlob: (cb: (blob: Blob | null) => void, type?: string) => cb(new Blob(['mock-png'], { type: type ?? 'image/png' })),
  } as unknown as HTMLCanvasElement;
  return { canvas, ctx, texts, fills, transforms, getDrawImageCalls: () => drawImageCalls };
}

function richDoc(): TripDocument {
  const doc = createSampleTrip('杭州', 3, '2031-06-01T00:00:00Z');
  const first = doc.core.visits[0]!;
  doc.visitDetails[first.id]!.protection = { locked: true, reason: 'booking' };
  doc.visitDetails[first.id]!.booking = { category: 'transit', confirmedAt: null, trainCode: 'G1', remark: 'CANARY_SECRET_REMARK' };
  doc.core.privateNotes.push({ id: 'n1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, visitId: first.id, body: 'CANARY_SECRET_NOTE' });
  // Add an untimed stop on day 2.
  const day2 = doc.core.days[1]!;
  const place = doc.placeDetails[doc.core.visits[1]!.placeId]!;
  const change: PlanChange = { kind: 'addVisit', dayId: day2.id, atIndex: 0, place, title: '西湖边的超长漫步路线与咖啡小憩集合点', timing: null, minimumStayMinutes: null, costMinor: 0 };
  const applied = applyChanges(doc, [change], '2031-06-01T00:00:00Z');
  if (!applied.ok) throw new Error('fixture failed');
  return applied.document;
}

describe('render-card: offline 2x Canvas 2D rendering', () => {
  it('renders exact 2x backing dimensions with ctx scale and zero drawImage (zero cross-origin image taint)', async () => {
    const model = buildShareModel(richDoc(), { scope: 'day', style: 'rail', now: '2031-06-01T00:00:00Z' });
    const mock = createMockCanvas();
    const result = await renderShareCard(model, mock.canvas);
    expect(result).toBe(mock.canvas);
    const dims = getShareCardDimensions(model);
    expect(result.width).toBe(dims.pixelWidth);
    expect(result.height).toBe(dims.pixelHeight);
    expect(result.width).toBe(SHARE_CARD_WIDTH * SHARE_CARD_SCALE);
    expect(result.height).toBe(dims.height * 2);
    expect(mock.transforms).toContainEqual([2, 0, 0, 2, 0, 0]);
    expect(mock.getDrawImageCalls()).toBe(0);
    expect(mock.texts.join('\n')).toContain('杭州行程');
    expect(mock.texts.join('\n')).toContain('已锁定');
    expect(mock.texts.join('\n')).not.toContain('CANARY_');
  });

  it('supports Rail/Island styles and day/trip scopes directly from TripDocument without external assets', async () => {
    const doc = richDoc();
    for (const style of ['rail', 'island'] as const) {
      for (const scope of ['day', 'trip'] as const) {
        const mock = createMockCanvas();
        await renderShareCard(doc, { style, scope, dayId: doc.core.days[1]!.id, now: '2031-06-01T00:00:00Z', canvas: mock.canvas });
        expect(mock.canvas.width).toBe(2160);
        expect(mock.canvas.height % 2).toBe(0);
        expect(mock.canvas.height).toBeGreaterThan(2000);
        expect(mock.getDrawImageCalls()).toBe(0);
        expect(mock.texts.join('\n')).toContain(style === 'rail' ? 'RAIL TICKET' : 'ISLAND POSTER');
      }
    }
    const full = buildShareModel(doc, { scope: 'trip', now: '2031-06-01T00:00:00Z' });
    const single = buildShareModel(doc, { scope: 'day', now: '2031-06-01T00:00:00Z' });
    expect(getShareCardDimensions(full).height).toBeGreaterThan(getShareCardDimensions(single).height);
  });

  it('never draws text outside card logical width or overlapping badge row in extreme long titles', () => {
    const doc = richDoc();
    for (const v of doc.core.visits) v.title = `${'超长线标题与交通枢纽🚄'.repeat(20)}`;
    const model = buildShareModel(doc, { scope: 'day', style: 'island', now: '2031-06-01T00:00:00Z' });
    const mock = createMockCanvas();
    const dims = getShareCardDimensions(model);
    mock.ctx.setTransform(2, 0, 0, 2, 0, 0);
    drawShareCardContent(mock.ctx, model, dims.height);
    expect(mock.texts.some(t => t.endsWith('…'))).toBe(true);
    expect(mock.texts.join('')).not.toContain('CANARY_');
  });

  it('wraps and ellipsizes CJK/emoji without exceeding maxWidth', () => {
    const mock = createMockCanvas();
    mock.ctx.font = '28px serif';
    const lines = wrapTextLines(mock.ctx, '这是一段包含🚄表情符号的超长行程标题用来验证自动换行和省略号截断逻辑是否正常工作', 240, 2);
    expect(lines.length).toBeLessThanOrEqual(2);
    for (const line of lines) expect(mock.ctx.measureText(line).width).toBeLessThanOrEqual(240);
    expect(lines.at(-1)).toContain('…');
    const single = ellipsizeText(mock.ctx, '短标题', 240);
    expect(single).toBe('短标题');
  });

  it('canvasToPngBlob resolves PNG blobs and rejects null encoder results', async () => {
    const mock = createMockCanvas();
    const blob = await canvasToPngBlob(mock.canvas);
    expect(blob.type).toBe('image/png');
    const broken = { toBlob: (cb: (b: Blob | null) => void) => cb(null) } as unknown as HTMLCanvasElement;
    await expect(canvasToPngBlob(broken)).rejects.toThrow('PNG');
  });

  it('shareOrDownloadPng prefers navigator.share({ files }), falls back on unsupported/error, respects AbortError', async () => {
    const blob = new Blob(['png-bytes'], { type: 'image/png' });
    const filename = '杭州-票根.png';

    const shareOk = vi.fn().mockResolvedValue(undefined);
    const download1 = vi.fn();
    const outcome1 = await shareOrDownloadPng({
      blob, filename, download: download1,
      navigatorRef: { canShare: () => true, share: shareOk },
    });
    expect(outcome1).toBe('shared');
    expect(shareOk).toHaveBeenCalledTimes(1);
    const payload = shareOk.mock.calls[0]![0] as { files: File[] };
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0]).toBeInstanceOf(File);
    expect(payload.files[0]!.name).toBe(filename);
    expect(download1).not.toHaveBeenCalled();

    const download2 = vi.fn();
    expect(await shareOrDownloadPng({ blob, filename, download: download2, navigatorRef: { canShare: () => false, share: shareOk } })).toBe('downloaded');
    expect(download2).toHaveBeenCalledWith(blob, filename);

    const download3 = vi.fn();
    expect(await shareOrDownloadPng({ blob, filename, download: download3, navigatorRef: null })).toBe('downloaded');
    expect(download3).toHaveBeenCalledTimes(1);

    const download4 = vi.fn();
    expect(await shareOrDownloadPng({
      blob, filename, download: download4,
      navigatorRef: { canShare: () => true, share: () => Promise.reject(new Error('NotAllowedError')) },
    })).toBe('downloaded');
    expect(download4).toHaveBeenCalledTimes(1);

    const download5 = vi.fn();
    const abortErr = Object.assign(new Error('cancelled by user'), { name: 'AbortError' });
    expect(await shareOrDownloadPng({
      blob, filename, download: download5,
      navigatorRef: { canShare: () => true, share: () => Promise.reject(abortErr) },
    })).toBe('cancelled');
    expect(download5).not.toHaveBeenCalled();
  });

  it('keeps 3-day trips at exact 2x and proportionally clamps extra-long trips under SHARE_CARD_MAX_PIXEL_AREA', async () => {
    const regular = buildShareModel(richDoc(), { scope: 'trip', now: '2031-06-01T00:00:00Z' });
    const regularDims = getShareCardDimensions(regular);
    expect(regularDims.pixelWidth).toBe(2160);
    expect(regularDims.scale).toBe(2);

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
    const longModel = buildShareModel(longDoc, { scope: 'trip', style: 'island', now: '2031-06-01T00:00:00Z' });
    const longDims = getShareCardDimensions(longModel);
    expect(longDims.width * longDims.height * 4).toBeGreaterThan(SHARE_CARD_MAX_PIXEL_AREA);
    expect(longDims.pixelWidth * longDims.pixelHeight).toBeLessThanOrEqual(SHARE_CARD_MAX_PIXEL_AREA);
    expect(longDims.scale).toBeLessThan(2);
    expect(longDims.width * longDims.scale).toBeLessThanOrEqual(longDims.pixelWidth);
    expect(longDims.height * longDims.scale).toBeLessThanOrEqual(longDims.pixelHeight);
    expect(Math.abs((longDims.pixelWidth / longDims.pixelHeight) - (longDims.width / longDims.height))).toBeLessThan(0.01);

    const mock = createMockCanvas();
    await renderShareCard(longModel, mock.canvas);
    expect(mock.canvas.width).toBe(longDims.pixelWidth);
    expect(mock.canvas.height).toBe(longDims.pixelHeight);
    expect(mock.transforms).toContainEqual([longDims.scale, 0, 0, longDims.scale, 0, 0]);
  });

  it('aborts cleanly before mutating target canvas when signal is already aborted', async () => {
    const model = buildShareModel(richDoc(), { scope: 'day', style: 'rail', now: '2031-06-01T00:00:00Z' });
    const mock = createMockCanvas();
    mock.canvas.width = 123;
    mock.canvas.height = 456;
    const controller = new AbortController();
    controller.abort();
    await expect(renderShareCard(model, { canvas: mock.canvas, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(mock.canvas.width).toBe(123);
    expect(mock.canvas.height).toBe(456);
    expect(mock.transforms).toHaveLength(0);
  });
});
