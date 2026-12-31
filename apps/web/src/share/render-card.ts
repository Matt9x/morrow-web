import type { TripDocument } from '@morrow/web-core';
import { buildShareModel, type ShareModel, type ShareScope, type ShareStyle } from './share-model';

/** Fixed logical width, preferred 2x output scale, and safe pixel-area ceiling (< iOS Safari 16.7 MP limit). */
export const SHARE_CARD_WIDTH = 1080;
export const SHARE_CARD_SCALE = 2;
export const SHARE_CARD_MAX_PIXEL_AREA = 16_000_000;

export const SHARE_FONTS = {
  serif: '"Noto Serif SC", serif',
  mono: '"IBM Plex Mono", "Noto Serif SC", monospace',
  monoLatin: '"IBM Plex Mono", monospace',
  railDisplay: '"Morrow Rail", "IBM Plex Mono", monospace',
  islandDisplay: '"Morrow Island", "IBM Plex Mono", monospace',
} as const;

/**
 * Color tokens taken verbatim from `styles.css`, `rail.css` and `island.css`.
 * Cards never load external images or network resources.
 */
export const SHARE_PALETTES = {
  rail: {
    canvas: '#f6ecd5', paper: '#fff6df', warm: '#f7e6c8', protected: '#ffe6cf',
    ink: '#211f19', secondary: '#403b30', muted: '#675f4f', line: '#c7b99b', ticketLine: '#b99c76',
    accent: '#ae2d18', signal: '#e34121', soft: '#f8d9bd', stamp: '#bf321d',
    verifiedBg: '#e4ece2', verifiedInk: '#315746', warnBg: '#f5eddf', warnInk: '#795021',
    brandBg: '#1E3A2F', brandIvory: '#F5F2EA', shadow: '#d8c9ab',
  },
  island: {
    canvas: '#ccc9fb', paper: '#fffef5', warm: '#f9f2d1', protected: '#fff0ae',
    ink: '#211c43', secondary: '#35305a', muted: '#524c75', line: '#c9c3e2', ticketLine: '#c2bde1',
    accent: '#4840ad', signal: '#a93014', soft: '#e6e3ff', yellow: '#ffda4d', mint: '#e4f7d2', peach: '#ffe8cf',
    indexBg: '#eae7ff',
    verifiedBg: '#e4ece2', verifiedInk: '#315746', warnBg: '#f5eddf', warnInk: '#795021',
    brandBg: '#4840ad', brandIvory: '#fffef5', shadow: '#b7b0ef',
  },
} as const;

type Palette = Record<string, string>;
type Ctx = CanvasRenderingContext2D;

const OUTER = 48;
const HERO_X = 48;
const HERO_W = SHARE_CARD_WIDTH - OUTER * 2; // 984, right edge 1032
const HERO_Y = 116;
const HERO_H = 228;
const DAYS_START_Y = 386;
const DAY_HEADER_H = 66;
const DAY_BOTTOM_GAP = 24;
const FOOTER_H = 132;
const EMPTY_DAY_BOX_H = 62;

function stopRowHeight(scope: ShareScope): number {
  return scope === 'day' ? 152 : 108;
}
function stopGap(scope: ShareScope): number {
  return scope === 'day' ? 16 : 12;
}
function dayContentHeight(day: ShareModel['days'][number], scope: ShareScope): number {
  if (!day.stops.length) return EMPTY_DAY_BOX_H;
  return day.stops.length * stopRowHeight(scope) + (day.stops.length - 1) * stopGap(scope);
}
function daySectionHeight(day: ShareModel['days'][number], scope: ShareScope): number {
  return DAY_HEADER_H + 8 + dayContentHeight(day, scope) + DAY_BOTTOM_GAP;
}

export function computeShareCardHeight(model: ShareModel): number {
  const daysHeight = model.days.reduce((sum, day) => sum + daySectionHeight(day, model.scope), 0);
  return Math.ceil(DAYS_START_Y + daysHeight + FOOTER_H);
}

export type ShareCardDimensions = { width: number; height: number; pixelWidth: number; pixelHeight: number; scale: number };
export function getShareCardDimensions(model: ShareModel): ShareCardDimensions {
  const width = SHARE_CARD_WIDTH;
  const height = computeShareCardHeight(model);
  if (width * height * SHARE_CARD_SCALE * SHARE_CARD_SCALE <= SHARE_CARD_MAX_PIXEL_AREA) {
    return {
      width, height,
      pixelWidth: width * SHARE_CARD_SCALE, pixelHeight: height * SHARE_CARD_SCALE,
      scale: SHARE_CARD_SCALE,
    };
  }
  const rawScale = Math.min(SHARE_CARD_SCALE, Math.sqrt(SHARE_CARD_MAX_PIXEL_AREA / (width * height)));
  const pixelWidth = Math.max(1, Math.floor(width * rawScale));
  const pixelHeight = Math.max(1, Math.floor(height * rawScale));
  const scale = Math.min(pixelWidth / width, pixelHeight / height);
  return { width, height, pixelWidth, pixelHeight, scale };
}

/** Waits for bundled @fontsource / local woff2 faces so canvas never falls back mid-draw. Zero network URLs. */
export async function ensureShareFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const loads: Promise<unknown>[] = [
    document.fonts.load('400 24px "IBM Plex Mono"', '0123456789 G123'),
    document.fonts.load('500 24px "IBM Plex Mono"', '0123456789'),
    document.fonts.load('600 24px "IBM Plex Mono"', '0123456789'),
    document.fonts.load('400 64px "Morrow Rail"', 'MORROW 0123456789'),
    document.fonts.load('600 64px "Morrow Island"', 'MORROW 0123456789'),
    document.fonts.load(`500 24px ${SHARE_FONTS.serif}`, '向野行程车站西湖浮岛票根'),
    document.fonts.load(`600 24px ${SHARE_FONTS.serif}`, '向野行程车站西湖浮岛票根'),
  ];
  await Promise.allSettled(loads);
  await document.fonts.ready;
}

function roundedPath(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w, y + h - radius);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function ellipsizeText(ctx: Ctx, text: string, maxWidth: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  const chars = Array.from(clean);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${chars.slice(0, mid).join('').trimEnd()}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${chars.slice(0, lo).join('').trimEnd()}…`;
}

export function wrapTextLines(ctx: Ctx, text: string, maxWidth: number, maxLines: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || maxLines < 1) return [];
  const chars = Array.from(clean);
  const lines: string[] = [];
  let current = '';
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]!;
    const candidate = current + char;
    if (current && ctx.measureText(candidate).width > maxWidth) {
      if (lines.length === maxLines - 1) {
        const remainder = chars.slice(index).join('').trimStart();
        return [...lines, ellipsizeText(ctx, current + remainder, maxWidth)];
      }
      lines.push(current.trimEnd());
      current = char.trimStart();
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current.trimEnd());
  return lines.slice(0, maxLines);
}

/** Pure Canvas path equivalent of `components/brand-mark.tsx` (32×32 viewBox scaled). */
function drawBrandMark(ctx: Ctx, x: number, y: number, size: number, bg: string, ivory: string): void {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 32;
  roundedPath(ctx, 0, 0, size, size, 6 * s);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.scale(s, s);
  ctx.strokeStyle = ivory;
  ctx.lineWidth = 1.25;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const segments: Array<[number[], number[], number[]]> = [
    [[3, 20.8], [7.6, 20.6, 10.4, 18.8, 13.8, 17.8], [17.2, 16.8, 21, 13.2, 22.4, 11.8]],
    [[3, 23.6], [7.6, 23.4, 10.6, 21.6, 14, 20.6], [17.4, 19.6, 20.8, 16.6, 22, 15.2]],
    [[3, 26.6], [7.6, 26.4, 10.8, 24.6, 14.2, 23.6], [17.6, 22.6, 20.4, 20.4, 21.4, 18.8]],
    [[3, 29.4], [7.6, 29.2, 11, 27.4, 14.4, 26.4], [17.8, 25.4, 20, 23.6, 20.8, 22.4]],
  ];
  const ends = [
    [24, 12.1, 26.4, 13.6, 29, 15.4],
    [23.7, 15.5, 26.2, 16.8, 29, 18.8],
    [23.2, 19.1, 25.8, 20.4, 29, 22.4],
    [22.6, 22.7, 25.8, 23.8, 29, 25.8],
  ];
  for (let i = 0; i < segments.length; i++) {
    const [start, c1, c2] = segments[i]!;
    const end = ends[i]!;
    ctx.beginPath();
    ctx.moveTo(start[0]!, start[1]!);
    ctx.bezierCurveTo(c1[0]!, c1[1]!, c1[2]!, c1[3]!, c1[4]!, c1[5]!);
    ctx.bezierCurveTo(c2[0]!, c2[1]!, c2[2]!, c2[3]!, c2[4]!, c2[5]!);
    ctx.bezierCurveTo(end[0]!, end[1]!, end[2]!, end[3]!, end[4]!, end[5]!);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(22.4, 7.2, 1.6, 0, Math.PI * 2);
  ctx.fillStyle = ivory;
  ctx.fill();
  ctx.restore();
}

type PillSpec = { text: string; font: string; bg: string; fg: string; border?: string; radius: number; height: number; padX: number };

function drawPill(ctx: Ctx, spec: PillSpec, x: number, y: number): number {
  ctx.save();
  ctx.font = spec.font;
  const width = Math.ceil(ctx.measureText(spec.text).width) + spec.padX * 2;
  roundedPath(ctx, x, y, width, spec.height, spec.radius);
  ctx.fillStyle = spec.bg;
  ctx.fill();
  if (spec.border) {
    ctx.strokeStyle = spec.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.fillStyle = spec.fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.text, x + spec.padX, y + spec.height / 2 + 1);
  ctx.restore();
  return width;
}

function drawBackground(ctx: Ctx, model: ShareModel, height: number, p: Palette): void {
  ctx.fillStyle = p.canvas;
  ctx.fillRect(0, 0, SHARE_CARD_WIDTH, height);
  ctx.save();
  if (model.style === 'rail') {
    ctx.fillStyle = p.ticketLine;
    ctx.globalAlpha = 0.24;
    for (let y = 12; y < height; y += 28) {
      for (let x = 12; x < SHARE_CARD_WIDTH; x += 28) ctx.fillRect(x, y, 1.5, 1.5);
    }
  } else {
    ctx.fillStyle = p.soft;
    ctx.globalAlpha = 0.42;
    const blobs = [[30, 620, 105], [1050, 540, 125], [26, 1480, 120], [1058, 1860, 135], [40, 2480, 110], [1040, 3120, 130]];
    for (const [cx, cy, r] of blobs) {
      ctx.beginPath(); ctx.arc(cx!, cy!, r!, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.18;
    for (const [cx, cy, r] of [[36, 980, 54], [1044, 1180, 66], [32, 1980, 58], [1050, 2680, 72]]) {
      ctx.beginPath(); ctx.arc(cx!, cy!, r!, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx!, cy!, r! + 18, 0.3, Math.PI * 1.7); ctx.stroke();
    }
  }
  ctx.restore();
}

function drawTopBrand(ctx: Ctx, model: ShareModel, p: Palette): void {
  drawBrandMark(ctx, OUTER, 40, 46, p.brandBg, p.brandIvory);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = p.ink;
  ctx.font = `600 28px ${SHARE_FONTS.serif}`;
  ctx.fillText('向野', OUTER + 60, 72);
  ctx.font = model.style === 'rail' ? `400 30px ${SHARE_FONTS.railDisplay}` : `600 26px ${SHARE_FONTS.islandDisplay}`;
  ctx.fillText('MORROW', OUTER + 130, 72);

  const tag = model.style === 'rail' ? 'RAIL TICKET' : 'ISLAND POSTER';
  ctx.font = model.style === 'rail' ? `400 20px ${SHARE_FONTS.monoLatin}` : `600 20px ${SHARE_FONTS.islandDisplay}`;
  const tagWidth = Math.ceil(ctx.measureText(tag).width) + 32;
  const tagX = SHARE_CARD_WIDTH - OUTER - tagWidth;
  roundedPath(ctx, tagX, 44, tagWidth, 36, model.style === 'rail' ? 3 : 18);
  ctx.fillStyle = model.style === 'rail' ? p.ink : p.accent;
  ctx.fill();
  ctx.fillStyle = model.style === 'rail' ? p.paper : '#fffef5';
  ctx.textBaseline = 'middle';
  ctx.fillText(tag, tagX + 16, 63);
  ctx.textBaseline = 'alphabetic';
}

function drawRailHero(ctx: Ctx, model: ShareModel, p: Palette): void {
  ctx.fillStyle = p.shadow;
  roundedPath(ctx, HERO_X + 5, HERO_Y + 6, HERO_W, HERO_H, 3);
  ctx.fill();

  ctx.fillStyle = p.paper;
  roundedPath(ctx, HERO_X, HERO_Y, HERO_W, HERO_H, 3);
  ctx.fill();
  ctx.strokeStyle = p.ink;
  ctx.lineWidth = 2;
  ctx.stroke();

  const stubW = 238;
  const stubX = HERO_X + HERO_W - stubW;
  const mainW = HERO_W - stubW - 64;

  ctx.fillStyle = p.accent;
  ctx.fillRect(HERO_X + 32, HERO_Y + 28, 44, 5);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = p.muted;
  ctx.font = `500 16px ${SHARE_FONTS.mono}`;
  ctx.fillText(ellipsizeText(ctx, model.timeZone, 320), HERO_X + 88, HERO_Y + 34);

  ctx.fillStyle = p.ink;
  ctx.font = `600 58px ${SHARE_FONTS.serif}`;
  ctx.fillText(ellipsizeText(ctx, model.title, mainW), HERO_X + 32, HERO_Y + 108);

  ctx.fillStyle = p.secondary;
  ctx.font = `500 23px ${SHARE_FONTS.mono}`;
  ctx.fillText(ellipsizeText(ctx, model.dateRangeText, mainW), HERO_X + 32, HERO_Y + 154);

  ctx.fillStyle = p.accent;
  ctx.font = `600 18px ${SHARE_FONTS.serif}`;
  ctx.fillText(model.scope === 'day' ? '单程当日票根 · 按时刻依次出行' : `全程通票 · 共 ${model.totalDayCount} 天行程`, HERO_X + 32, HERO_Y + 196);

  // Perforation line and half-moon punch notches (pure shapes).
  ctx.save();
  ctx.strokeStyle = p.ticketLine;
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.moveTo(stubX, HERO_Y + 14);
  ctx.lineTo(stubX, HERO_Y + HERO_H - 14);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = p.canvas;
  for (const cy of [HERO_Y, HERO_Y + HERO_H]) {
    ctx.beginPath(); ctx.arc(stubX, cy, 11, 0, Math.PI * 2); ctx.fill();
  }

  const stubCenter = stubX + stubW / 2;
  ctx.textAlign = 'center';
  ctx.fillStyle = p.muted;
  ctx.font = `400 22px ${SHARE_FONTS.railDisplay}`;
  ctx.fillText(model.scope === 'day' ? 'DAY' : 'DAYS', stubCenter, HERO_Y + 40);

  const bigNumber = model.scope === 'day'
    ? String(model.days[0]?.dayNumber ?? 1).padStart(2, '0')
    : String(model.totalDayCount).padStart(2, '0');
  ctx.fillStyle = p.accent;
  ctx.font = `400 96px ${SHARE_FONTS.railDisplay}`;
  ctx.fillText(bigNumber, stubCenter, HERO_Y + 140);

  ctx.fillStyle = p.ink;
  ctx.font = `600 20px ${SHARE_FONTS.serif}`;
  ctx.fillText(`共 ${model.totalStops} 站`, stubCenter, HERO_Y + 188);
}

function drawIslandHero(ctx: Ctx, model: ShareModel, p: Palette): void {
  ctx.fillStyle = p.shadow;
  roundedPath(ctx, HERO_X, HERO_Y + 10, HERO_W, HERO_H, 30);
  ctx.fill();

  ctx.fillStyle = p.paper;
  roundedPath(ctx, HERO_X, HERO_Y, HERO_W, HERO_H, 30);
  ctx.fill();

  drawPill(ctx, {
    text: model.scope === 'day' ? '单日浮岛 · DAILY' : '全程浮岛 · JOURNEY',
    font: `500 18px ${SHARE_FONTS.serif}`, bg: p.yellow, fg: p.ink, radius: 18, height: 32, padX: 16,
  }, HERO_X + 32, HERO_Y + 26);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = p.ink;
  ctx.font = `600 58px ${SHARE_FONTS.serif}`;
  ctx.fillText(ellipsizeText(ctx, model.title, HERO_W - 300), HERO_X + 32, HERO_Y + 122);

  ctx.fillStyle = p.accent;
  ctx.font = `500 23px ${SHARE_FONTS.mono}`;
  ctx.fillText(ellipsizeText(ctx, model.dateRangeText, HERO_W - 300), HERO_X + 32, HERO_Y + 170);

  ctx.fillStyle = p.muted;
  ctx.font = `500 17px ${SHARE_FONTS.serif}`;
  ctx.fillText(`行程时区 ${model.timeZone} · 共 ${model.totalStops} 站`, HERO_X + 32, HERO_Y + 204);

  // Layered mini floating island with numbered map pin (pure vector).
  const cx = HERO_X + HERO_W - 150;
  const cy = HERO_Y + 122;
  ctx.fillStyle = p.mint;
  ctx.beginPath(); ctx.ellipse(cx, cy + 32, 96, 44, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = p.peach;
  ctx.beginPath(); ctx.ellipse(cx + 8, cy + 16, 76, 36, -0.12, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = p.yellow;
  ctx.beginPath(); ctx.ellipse(cx - 8, cy + 2, 52, 24, 0.08, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.moveTo(cx - 21, cy - 24);
  ctx.lineTo(cx, cy + 2);
  ctx.lineTo(cx + 21, cy - 24);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath(); ctx.arc(cx, cy - 46, 32, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = p.paper;
  ctx.beginPath(); ctx.arc(cx, cy - 46, 23, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = p.accent;
  ctx.font = `600 25px ${SHARE_FONTS.islandDisplay}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(model.scope === 'day' ? String(model.days[0]?.dayNumber ?? 1) : String(model.totalDayCount), cx, cy - 45);
  ctx.textBaseline = 'alphabetic';
}

function drawDayHeader(ctx: Ctx, model: ShareModel, day: ShareModel['days'][number], y: number, p: Palette): void {
  const isRail = model.style === 'rail';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  if (isRail) {
    ctx.fillStyle = p.ink;
    ctx.fillRect(OUTER, y + 10, 52, 40);
    ctx.fillStyle = p.paper;
    ctx.font = `400 28px ${SHARE_FONTS.railDisplay}`;
    ctx.textAlign = 'center';
    ctx.fillText(String(day.dayNumber).padStart(2, '0'), OUTER + 26, y + 40);
    ctx.textAlign = 'left';
    ctx.fillStyle = p.ink;
    ctx.font = `600 25px ${SHARE_FONTS.serif}`;
    ctx.fillText(`${day.label}${day.weekdayLabel ? ` ${day.weekdayLabel}` : ''}`, OUTER + 68, y + 40);
  } else {
    drawPill(ctx, {
      text: `DAY ${String(day.dayNumber).padStart(2, '0')}`,
      font: `600 20px ${SHARE_FONTS.islandDisplay}`, bg: p.yellow, fg: p.ink, radius: 20, height: 38, padX: 16,
    }, OUTER, y + 12);
    ctx.fillStyle = p.ink;
    ctx.font = `600 24px ${SHARE_FONTS.serif}`;
    ctx.fillText(`${day.dateLabel}${day.weekdayLabel ? ` · ${day.weekdayLabel}` : ''}`, OUTER + 130, y + 40);
  }

  const rightText = [...(day.transportLabels.length ? [day.transportLabels.join(' · ')] : []), `${day.stops.length} 站`].join(' · ');
  ctx.textAlign = 'right';
  ctx.fillStyle = p.muted;
  ctx.font = `500 18px ${SHARE_FONTS.serif}`;
  ctx.fillText(ellipsizeText(ctx, rightText, 320), SHARE_CARD_WIDTH - OUTER, y + 39);
}

function drawEmptyDay(ctx: Ctx, model: ShareModel, cardX: number, cardW: number, y: number, p: Palette): void {
  ctx.save();
  roundedPath(ctx, cardX, y, cardW, EMPTY_DAY_BOX_H, model.style === 'rail' ? 3 : 20);
  ctx.strokeStyle = p.ticketLine;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([8, 6]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = p.muted;
  ctx.font = `500 20px ${SHARE_FONTS.serif}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('当天暂无安排', cardX + cardW / 2, y + EMPTY_DAY_BOX_H / 2 + 1);
  ctx.restore();
}

function badgeSpecs(stop: ShareModel['days'][number]['stops'][number], model: ShareModel, p: Palette): PillSpec[] {
  const radius = model.style === 'rail' ? 3 : 14;
  const height = model.scope === 'day' ? 30 : 28;
  const font = `500 17px ${SHARE_FONTS.serif}`;
  const items: PillSpec[] = [];
  if (stop.transportLabel) items.push({ text: stop.transportLabel, font, bg: p.paper, fg: p.secondary, border: p.ticketLine, radius, height, padX: 12 });
  items.push(stop.status === 'verified'
    ? { text: stop.statusLabel, font, bg: p.verifiedBg, fg: p.verifiedInk, radius, height, padX: 12 }
    : { text: stop.statusLabel, font, bg: p.warnBg, fg: p.warnInk, radius, height, padX: 12 });
  for (const badge of stop.badges) {
    if (badge === '已锁定') {
      items.push(model.style === 'rail'
        ? { text: badge, font, bg: p.soft, fg: p.accent, border: p.accent, radius, height, padX: 12 }
        : { text: badge, font, bg: p.accent, fg: p.paper, radius, height, padX: 12 });
    } else {
      items.push(model.style === 'rail'
        ? { text: badge, font, bg: p.accent, fg: p.paper, radius, height, padX: 12 }
        : { text: badge, font, bg: p.yellow, fg: p.ink, radius, height, padX: 12 });
    }
  }
  return items;
}

function drawPillRow(ctx: Ctx, stop: ShareModel['days'][number]['stops'][number], model: ShareModel, x: number, y: number, maxW: number, p: Palette): void {
  let cursor = x;
  for (const spec of badgeSpecs(stop, model, p)) {
    ctx.save();
    ctx.font = spec.font;
    const pillW = Math.ceil(ctx.measureText(spec.text).width) + spec.padX * 2;
    ctx.restore();
    if (cursor - x + pillW > maxW) break;
    cursor += drawPill(ctx, spec, cursor, y) + 8;
  }
}

function drawStopRow(ctx: Ctx, model: ShareModel, stop: ShareModel['days'][number]['stops'][number], cardX: number, cardW: number, y: number, p: Palette): void {
  const isRail = model.style === 'rail';
  const rowH = stopRowHeight(model.scope);

  if (isRail) {
    // Timeline connector below each station node (trimmed after last stop of day by drawing per row except caller gap).
    ctx.fillStyle = stop.isLocked ? p.signal : p.ink;
    ctx.beginPath(); ctx.arc(66, y + 28, 15, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = p.paper;
    ctx.font = `400 18px ${SHARE_FONTS.railDisplay}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(stop.index), 66, y + 29);
    ctx.textBaseline = 'alphabetic';

    ctx.fillStyle = stop.isLocked ? p.protected : p.paper;
    roundedPath(ctx, cardX, y, cardW, rowH, 2);
    ctx.fill();
    ctx.strokeStyle = stop.isLocked ? p.signal : p.ticketLine;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.save();
    ctx.strokeStyle = p.ticketLine;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 6]);
    ctx.beginPath();
    ctx.moveTo(cardX + 176, y + 12);
    ctx.lineTo(cardX + 176, y + rowH - 12);
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.fillStyle = 'rgba(70, 55, 140, 0.11)';
    roundedPath(ctx, cardX, y + 5, cardW, rowH, 22);
    ctx.fill();

    const islandStock = stop.isLocked ? p.protected : stop.index % 3 === 2 ? p.mint : stop.index % 3 === 0 ? p.peach : p.paper;
    ctx.fillStyle = islandStock;
    roundedPath(ctx, cardX, y, cardW, rowH, 22);
    ctx.fill();

    ctx.fillStyle = stop.isLocked ? p.yellow : p.indexBg;
    ctx.beginPath(); ctx.arc(cardX + 36, y + 34, 18, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = p.ink;
    ctx.font = `600 19px ${SHARE_FONTS.islandDisplay}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(stop.index), cardX + 36, y + 35);
    ctx.textBaseline = 'alphabetic';
  }

  const timeX = isRail ? cardX + 22 : cardX + 64;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (stop.timed && stop.arrivalClock && stop.departClock) {
    ctx.fillStyle = isRail ? p.ink : p.accent;
    ctx.font = isRail ? `400 32px ${SHARE_FONTS.railDisplay}` : `600 25px ${SHARE_FONTS.monoLatin}`;
    ctx.fillText(stop.arrivalClock, timeX, y + (model.scope === 'day' ? 56 : 40));
    ctx.fillStyle = p.muted;
    ctx.font = `500 17px ${SHARE_FONTS.mono}`;
    ctx.fillText(ellipsizeText(ctx, `至 ${stop.departClock}`, 128), timeX, y + (model.scope === 'day' ? 88 : 72));
    if (model.scope === 'day' && isRail) {
      ctx.fillStyle = p.muted;
      ctx.font = `500 13px ${SHARE_FONTS.serif}`;
      ctx.fillText('当地时间', timeX, y + 116);
    }
  } else {
    ctx.fillStyle = p.muted;
    ctx.font = `500 21px ${SHARE_FONTS.serif}`;
    ctx.fillText('时间待定', timeX, y + (model.scope === 'day' ? 62 : 48));
  }

  const contentX = isRail ? cardX + 196 : cardX + 204;
  const contentW = cardW - (contentX - cardX) - 24;
  ctx.fillStyle = p.ink;
  if (model.scope === 'day') {
    ctx.font = `600 28px ${SHARE_FONTS.serif}`;
    const lines = wrapTextLines(ctx, stop.title, contentW, 2);
    lines.forEach((line, index) => ctx.fillText(line, contentX, y + 40 + index * 38));
    drawPillRow(ctx, stop, model, contentX, y + rowH - 44, contentW, p);
  } else {
    ctx.font = `600 26px ${SHARE_FONTS.serif}`;
    ctx.fillText(ellipsizeText(ctx, stop.title, contentW), contentX, y + 38);
    drawPillRow(ctx, stop, model, contentX, y + 56, contentW, p);
  }
}

function drawFooter(ctx: Ctx, model: ShareModel, y: number, p: Palette): void {
  ctx.save();
  ctx.strokeStyle = model.style === 'rail' ? p.ticketLine : p.soft;
  ctx.lineWidth = model.style === 'rail' ? 2 : 3;
  if (model.style === 'rail') ctx.setLineDash([10, 8]);
  ctx.beginPath();
  ctx.moveTo(OUTER, y);
  ctx.lineTo(SHARE_CARD_WIDTH - OUTER, y);
  ctx.stroke();
  ctx.setLineDash([]);

  drawBrandMark(ctx, OUTER, y + 28, 42, p.brandBg, p.brandIvory);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = p.ink;
  ctx.font = `600 22px ${SHARE_FONTS.serif}`;
  ctx.fillText('向野 Morrow', OUTER + 56, y + 48);
  ctx.fillStyle = p.muted;
  ctx.font = `500 15px ${SHARE_FONTS.serif}`;
  ctx.fillText('本地离线生成 · 2x 高清 · 不含私人备注', OUTER + 56, y + 76);

  ctx.textAlign = 'right';
  ctx.fillStyle = p.ink;
  ctx.font = `500 18px ${SHARE_FONTS.serif}`;
  const scopeText = model.scope === 'day' ? `单日行程 · 第 ${model.days[0]?.dayNumber ?? 1} 天` : `全程行程 · ${model.totalDayCount} 天`;
  ctx.fillText(`${model.city} · ${scopeText} · ${model.totalStops} 站`, SHARE_CARD_WIDTH - OUTER, y + 48);
  ctx.fillStyle = p.muted;
  ctx.font = `500 15px ${SHARE_FONTS.serif}`;
  ctx.fillText('向野 Morrow · 行程冲突修正与随行规划', SHARE_CARD_WIDTH - OUTER, y + 76);
  ctx.restore();
}

/**
 * Draws a pre-sized canvas in logical coordinates (caller applies the 2x transform).
 * Never draws external images; safe for `toBlob` without cross-origin tainting.
 */
export function drawShareCardContent(ctx: Ctx, model: ShareModel, height: number): void {
  const p = SHARE_PALETTES[model.style] as Palette;
  ctx.save();
  drawBackground(ctx, model, height, p);
  drawTopBrand(ctx, model, p);
  if (model.style === 'rail') drawRailHero(ctx, model, p);
  else drawIslandHero(ctx, model, p);

  const cardX = model.style === 'rail' ? 94 : 48;
  const cardW = model.style === 'rail' ? 938 : HERO_W;
  const rowH = stopRowHeight(model.scope);
  const gap = stopGap(model.scope);
  let cursorY = DAYS_START_Y;
  for (const day of model.days) {
    drawDayHeader(ctx, model, day, cursorY, p);
    const bodyY = cursorY + DAY_HEADER_H + 8;
    if (!day.stops.length) {
      drawEmptyDay(ctx, model, cardX, cardW, bodyY, p);
    } else {
      // Rail spine line drawn behind station nodes and between cards.
      if (model.style === 'rail' && day.stops.length > 1) {
        ctx.save();
        ctx.strokeStyle = p.ink;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(66, bodyY + 28);
        ctx.lineTo(66, bodyY + (day.stops.length - 1) * (rowH + gap) + 28);
        ctx.stroke();
        ctx.restore();
      }
      day.stops.forEach((stop, index) => {
        drawStopRow(ctx, model, stop, cardX, cardW, bodyY + index * (rowH + gap), p);
      });
    }
    cursorY += daySectionHeight(day, model.scope);
  }

  drawFooter(ctx, model, cursorY + 4, p);
  ctx.restore();
}

export type RenderShareCardOptions = {
  style?: ShareStyle;
  scope?: ShareScope;
  dayId?: string;
  dayIndex?: number;
  now?: Date | number | string;
  canvas?: HTMLCanvasElement;
  signal?: AbortSignal;
};

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') return new DOMException('Render aborted', 'AbortError');
  const err = new Error('Render aborted');
  err.name = 'AbortError';
  return err;
}

function isTripDocument(value: ShareModel | TripDocument): value is TripDocument {
  return 'core' in value && 'visitDetails' in value;
}

/**
 * Pure offline Canvas 2D renderer (2x when within the safe pixel-area ceiling, proportionally clamped
 * for extra-long trips). Accepts either a `TripDocument` (builds the sanitized model with
 * `style`/`scope`/`dayId`) or an already built `ShareModel`.
 */
export async function renderShareCard(
  source: ShareModel | TripDocument,
  options: RenderShareCardOptions | HTMLCanvasElement = {},
): Promise<HTMLCanvasElement> {
  const opts: RenderShareCardOptions = typeof (options as HTMLCanvasElement)?.getContext === 'function'
    ? { canvas: options as HTMLCanvasElement } : (options as RenderShareCardOptions);

  if (opts.signal?.aborted) throw createAbortError();

  const model: ShareModel = isTripDocument(source)
    ? buildShareModel(source, { style: opts.style, scope: opts.scope, dayId: opts.dayId, dayIndex: opts.dayIndex, now: opts.now })
    : opts.style && opts.style !== source.style ? { ...source, style: opts.style } : source;

  await ensureShareFonts();
  if (opts.signal?.aborted) throw createAbortError();

  const target = opts.canvas ?? document.createElement('canvas');
  const dims = getShareCardDimensions(model);
  target.width = dims.pixelWidth;
  target.height = dims.pixelHeight;
  const ctx = target.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持 Canvas 2D，无法生成分享图片。');
  ctx.setTransform(dims.scale, 0, 0, dims.scale, 0, 0);
  drawShareCardContent(ctx, model, dims.height);
  return target;
}

/** Encodes a canvas to PNG Blob via `toBlob` (no data-URL base64 round-trip). */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 编码失败，请重试。'));
    }, 'image/png');
  });
}

export async function renderShareCardPng(source: ShareModel | TripDocument, options: RenderShareCardOptions = {}): Promise<{ blob: Blob; canvas: HTMLCanvasElement }> {
  const canvas = await renderShareCard(source, options);
  return { blob: await canvasToPngBlob(canvas), canvas };
}

/** Default same-origin Blob download helper (no external requests). */
export function downloadPngBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type ShareNavigatorLike = {
  share?: (data: { files: File[] }) => Promise<void>;
  canShare?: (data: { files: File[] }) => boolean;
};

export type ShareOutcome = 'shared' | 'downloaded' | 'cancelled';

/**
 * Mobile-first `navigator.share({ files })` with seamless download fallback:
 * - Unsupported file sharing (or `canShare` false) → immediately downloads the PNG.
 * - Native share rejects with non-AbortError → downloads the PNG instead of failing the action.
 * - User cancels native sheet (`AbortError`) → returns `'cancelled'` without forcing a download.
 */
export async function shareOrDownloadPng(input: {
  blob: Blob; filename: string;
  navigatorRef?: ShareNavigatorLike | null;
  download?: (blob: Blob, filename: string) => void;
}): Promise<ShareOutcome> {
  const nav: ShareNavigatorLike | null = input.navigatorRef !== undefined
    ? input.navigatorRef
    : (typeof navigator !== 'undefined' ? navigator : null);
  const fallbackDownload = input.download ?? downloadPngBlob;

  if (nav && typeof nav.share === 'function' && typeof File !== 'undefined') {
    const file = new File([input.blob], input.filename, { type: input.blob.type || 'image/png' });
    let supported = true;
    if (typeof nav.canShare === 'function') {
      try { supported = nav.canShare({ files: [file] }); } catch { supported = false; }
    }
    if (supported) {
      try {
        await nav.share({ files: [file] });
        return 'shared';
      } catch (error) {
        if ((error as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
        fallbackDownload(input.blob, input.filename);
        return 'downloaded';
      }
    }
  }

  fallbackDownload(input.blob, input.filename);
  return 'downloaded';
}
