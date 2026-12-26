/**
 * Deterministic, dependency-free parser for pasted itineraries.
 *
 * The parser never verifies a place, coordinate or opening time. Every parsed
 * activity is emitted with `status: 'unknown'`; callers must show that state
 * until a real POI/route lookup has happened.
 */

export type ItineraryProtectionReason = 'booking' | 'transit' | 'appointment' | 'completed' | 'manual';

export type ItineraryTime = {
  /** Local clock in HH:MM, or null when the expression only has a deadline. */
  start: string | null;
  /** Local clock in HH:MM, or null when only a departure/arrival moment is known. */
  end: string | null;
  qualifier: 'range' | 'at' | 'depart' | 'before';
  original: string;
};

export type ItinerarySuggestedProtection = {
  locked: true;
  reason: ItineraryProtectionReason;
  /** The token that triggered the suggestion, kept for the preview explanation. */
  evidence: string;
};

export type ItineraryItem = {
  /** Stable per parse result: line number + sequence on that line. */
  id: string;
  dayIndex: number;
  lineNumber: number;
  rawText: string;
  title: string;
  time: ItineraryTime | null;
  costMinor: number | null;
  costKind: 'per-person' | 'total' | null;
  suggestedProtection: ItinerarySuggestedProtection | null;
  /** Never `verified`; a real lookup must replace this later. */
  status: 'unknown';
};

export type ItineraryDay = {
  index: number;
  label: string;
  date: string | null;
  items: ItineraryItem[];
};

export type ItineraryWarning = {
  lineNumber: number;
  rawText: string;
  message: string;
};

export type ItineraryDraft = {
  city: string | null;
  citySource: 'text' | 'default' | 'unknown';
  startDate: string | null;
  dayCount: number;
  days: ItineraryDay[];
  warnings: ItineraryWarning[];
  stats: {
    dayCount: number;
    itemCount: number;
    lockedCount: number;
    unknownCount: number;
  };
};

export type ParseItineraryOptions = {
  defaultCity?: string;
  /** Reference date: supplies the year for month/day headings and a fallback start. */
  startDate?: string;
};

type Segment = { lineNumber: number; text: string };
type DateParts = { year: number; month: number; day: number };

const pad = (value: number) => String(value).padStart(2, '0');
const CN_DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CITY_STOP_WORDS = new Set(['行程', '安排', '计划', '攻略', '第一天', '第二天', '第三天', '酒店', '民宿', '机场', '车站', '西湖', '景区']);
const META_LINE = /^(?:以下是|下面是|行程(?:安排|概览|计划|总览)?|安排|计划|攻略|预算|总预算|人均|费用|人数|同行(?:人数)?|出行人数|住宿预算|交通(?:安排)?|备注|说明|提示|温馨提示)(?:\s*[:：]|$)/;
const PROTECTION_PATTERN = /已订|已定|已买票|已购票?|已(?:经)?预约|预约成功|入住|退房|车次|航班|高铁|动车|火车|机票|已完成/;
const TRAIN_CODE = /(?:^|[^A-Za-z0-9])([GDZTK]\d{1,4})(?=$|[^A-Za-z0-9])/;
const FLIGHT_CODE = /(?:^|[^A-Za-z0-9])([A-Z]{2}\d{3,4})(?=$|[^A-Za-z0-9])/;

function parseChineseNumber(value: string): number {
  if (/^\d+$/.test(value)) return Number(value);
  let total = 0;
  let current = 0;
  for (const char of value) {
    if (char === '十') {
      total += (current || 1) * 10;
      current = 0;
    } else if (char in CN_DIGITS) {
      current = CN_DIGITS[char]!;
    }
  }
  return total + current;
}

function isValidDateParts(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isoDate(parts: DateParts): string {
  return `${String(parts.year).padStart(4, '0')}-${pad(parts.month)}-${pad(parts.day)}`;
}

function parseIsoDate(value: string | undefined): DateParts | null {
  if (!value) return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  return isValidDateParts(parts.year, parts.month, parts.day) ? parts : null;
}

function addDays(value: string, amount: number): string | null {
  const parts = parseIsoDate(value);
  if (!parts) return null;
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + amount));
  return isoDate({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() });
}

function resolveMonthDay(month: number, day: number, referenceYear: number | null, referenceDate: DateParts | null): string | null {
  if (referenceYear === null || !isValidDateParts(referenceYear, month, day)) return null;
  let year = referenceYear;
  if (referenceDate) {
    const candidate = Date.UTC(year, month - 1, day);
    const reference = Date.UTC(referenceDate.year, referenceDate.month - 1, referenceDate.day);
    if (candidate < reference) year += 1;
  }
  return isValidDateParts(year, month, day) ? isoDate({ year, month, day }) : null;
}

function normalizeTime(hour: number, minute: number, period?: string): string | null {
  let h = hour;
  if (period === '下午' || period === '晚上') h = h < 12 ? h + 12 : h;
  else if (period === '中午') h = h < 11 ? h + 12 : h;
  else if (period === '凌晨' && h === 12) h = 0;
  if (h < 0 || h > 23 || minute < 0 || minute > 59) return null;
  return `${pad(h)}:${pad(minute)}`;
}

function extractTime(text: string): { time: ItineraryTime | null; rest: string } {
  const range = text.match(/(\d{1,2})[:：](\d{2})\s*(?:-|–|—|~|～|至|到)\s*(\d{1,2})[:：](\d{2})/);
  if (range) {
    const start = normalizeTime(Number(range[1]), Number(range[2]));
    const end = normalizeTime(Number(range[3]), Number(range[4]));
    if (start && end) {
      return { time: { start, end, qualifier: 'range', original: range[0] }, rest: text.replace(range[0], ' ') };
    }
  }

  const chineseRange = text.match(/(上午|下午|晚上|中午|凌晨|早上)?\s*(\d{1,2})\s*点(半|\d{1,2}\s*分?)?\s*(?:-|–|—|~|～|至|到)\s*(上午|下午|晚上|中午|凌晨|早上)?\s*(\d{1,2})\s*点(半|\d{1,2}\s*分?)?/);
  if (chineseRange) {
    const startMinute = chineseRange[3] === '半' ? 30 : chineseRange[3] ? Number(chineseRange[3].replace(/\D/g, '')) : 0;
    const endMinute = chineseRange[6] === '半' ? 30 : chineseRange[6] ? Number(chineseRange[6].replace(/\D/g, '')) : 0;
    const start = normalizeTime(Number(chineseRange[2]), startMinute, chineseRange[1]);
    const end = normalizeTime(Number(chineseRange[5]), endMinute, chineseRange[4] ?? chineseRange[1]);
    if (start && end) {
      return { time: { start, end, qualifier: 'range', original: chineseRange[0] }, rest: text.replace(chineseRange[0], ' ') };
    }
  }

  const single = text.match(/(上午|下午|晚上|中午|凌晨|早上)?\s*(\d{1,2})[:：](\d{2})\s*(出发|动身|开车|开|到达|抵达|到|入园|入场|开始|结束|前|之前|后)?/);
  if (single) {
    const time = normalizeTime(Number(single[2]), Number(single[3]), single[1]);
    if (time) {
      const qualifier = single[4] ?? '';
      const before = qualifier === '前' || qualifier === '之前';
      return {
        time: { start: before ? null : time, end: before ? time : null, qualifier: before ? 'before' : qualifier === '出发' || qualifier === '动身' || qualifier === '开车' || qualifier === '开' ? 'depart' : 'at', original: single[0] },
        rest: text.replace(single[0], ' '),
      };
    }
  }

  const chineseSingle = text.match(/(上午|下午|晚上|中午|凌晨|早上)?\s*(\d{1,2})\s*点(半|\d{1,2}\s*分?)?\s*(出发|动身|开车|开|到达|抵达|到|入园|入场|开始|结束|前|之前|后)?/);
  if (chineseSingle) {
    const minute = chineseSingle[3] === '半' ? 30 : chineseSingle[3] ? Number(chineseSingle[3].replace(/\D/g, '')) : 0;
    const time = normalizeTime(Number(chineseSingle[2]), minute, chineseSingle[1]);
    if (time) {
      const qualifier = chineseSingle[4] ?? '';
      const before = qualifier === '前' || qualifier === '之前';
      return {
        time: { start: before ? null : time, end: before ? time : null, qualifier: before ? 'before' : qualifier === '出发' || qualifier === '动身' || qualifier === '开车' || qualifier === '开' ? 'depart' : 'at', original: chineseSingle[0] },
        rest: text.replace(chineseSingle[0], ' '),
      };
    }
  }

  return { time: null, rest: text };
}

function stripTimeTokens(text: string): string {
  return text
    .replace(/(\d{1,2})[:：](\d{2})\s*(?:-|–|—|~|～|至|到)\s*(\d{1,2})[:：](\d{2})/g, ' ')
    .replace(/(上午|下午|晚上|中午|凌晨|早上)?\s*(\d{1,2})\s*点(半|\d{1,2}\s*分?)?\s*(?:-|–|—|~|～|至|到)\s*(上午|下午|晚上|中午|凌晨|早上)?\s*(\d{1,2})\s*点(半|\d{1,2}\s*分?)?/g, ' ')
    .replace(/(上午|下午|晚上|中午|凌晨|早上)?\s*(\d{1,2})[:：](\d{2})\s*(出发|动身|开车|开|到达|抵达|到|入园|入场|开始|结束|前|之前|后)?/g, ' ')
    .replace(/(上午|下午|晚上|中午|凌晨|早上)?\s*(\d{1,2})\s*点(半|\d{1,2}\s*分?)?\s*(出发|动身|开车|开|到达|抵达|到|入园|入场|开始|结束|前|之前|后)?/g, ' ');
}

function stripDates(text: string): string {
  return text
    .replace(/(?:20\d{2})\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?/g, ' ')
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*日/g, ' ');
}

function extractCost(text: string): { costMinor: number | null; costKind: 'per-person' | 'total' | null; rest: string } {
  const perPerson = text.match(/人均\s*([0-9]+(?:\.[0-9]{1,2})?)/);
  if (perPerson) {
    const value = Number(perPerson[1]);
    if (Number.isFinite(value)) return { costMinor: Math.round(value * 100), costKind: 'per-person', rest: text.replace(perPerson[0], ' ') };
  }
  const marked = text.match(/[¥￥]\s*([0-9]+(?:\.[0-9]{1,2})?)/);
  if (marked) {
    const value = Number(marked[1]);
    if (Number.isFinite(value)) return { costMinor: Math.round(value * 100), costKind: 'total', rest: text.replace(marked[0], ' ') };
  }
  const yuan = text.match(/([0-9]+(?:\.[0-9]{1,2})?)\s*元/);
  if (yuan) {
    const value = Number(yuan[1]);
    if (Number.isFinite(value)) return { costMinor: Math.round(value * 100), costKind: 'total', rest: text.replace(yuan[0], ' ') };
  }
  return { costMinor: null, costKind: null, rest: text };
}

function extractProtection(text: string): ItinerarySuggestedProtection | null {
  const train = text.match(TRAIN_CODE);
  const flight = text.match(FLIGHT_CODE);
  const keyword = text.match(PROTECTION_PATTERN);
  if (!train && !flight && !keyword) return null;
  const evidence = train?.[1] ?? flight?.[1] ?? keyword?.[0] ?? '';
  let reason: ItineraryProtectionReason = 'booking';
  if (/已(?:经)?预约|预约成功/.test(text)) reason = 'appointment';
  else if (/已完成/.test(text)) reason = 'completed';
  else if (flight && !train) reason = 'transit';
  else if (/航班|机票/.test(text)) reason = 'transit';
  return { locked: true, reason, evidence };
}

function cleanTitle(text: string): string {
  let title = text.trim()
    .replace(/^【[^】]{1,24}】\s*/, '')
    .replace(/^(?:您已购|您已预订|已购票?|已订|已(?:经)?预约|预约成功|入住|退房|前往|去往)\s*/, '')
    .replace(/^(?:周[一二三四五六日天]\s*)?(?:上午|下午|晚上|中午|凌晨|早上)\s*(?:先|再)?\s*/, '')
    .replace(/^(?:先)?去\s*/, '')
    .replace(/[（(]\s*(?:已订|已定|已(?:经)?预约|已买票|已购票|已确认|预约成功)\s*[)）]/g, ' ')
    .replace(/已订|已定|已买票|已购票|已(?:经)?预约|预约成功|已确认/g, ' ');
  title = stripDates(stripTimeTokens(title));
  title = title.replace(/\s*([，,、])\s*/g, '$1').replace(/[，,]\s*(?:入住|退房|出发|到达|抵达)$/, '');
  title = title.replace(/[，,、;；:：\-—–\s]+$/, '').replace(/^[，,、;；:：\-—–\s]+/, '');
  return title.replace(/\s+/g, ' ').trim();
}

function cityCandidate(value: string | undefined): string | null {
  if (!value) return null;
  let city = value.trim().replace(/[，,。；;：:、\s].*$/, '');
  city = city.replace(/市$/, '');
  city = city.replace(/(?:东|西|南|北)?站$/, '');
  if (city.length >= 3 && /[东西南北]$/.test(city)) city = city.slice(0, -1);
  if (city.length < 2 || city.length > 8) return null;
  if (!/^[\u4e00-\u9fa5]+$/.test(city)) return null;
  if (CITY_STOP_WORDS.has(city)) return null;
  if (/(?:边|里|外|上|下|走|逛|玩|吃|看|游|住|馆|园|寺|街|路|湖|山)$/.test(city) && !/(?:杭州|南京|北京|上海|广州|深圳|成都|重庆|武汉|西安|苏州|扬州|镇江|佛山|台山|江门|嘉兴|绍兴|湖州|唐山|中山|珠海|厦门|青岛|济南|长沙|昆明|大理|丽江|桂林|阳朔|黄山|泰山|峨眉山)$/.test(city)) return null;
  return city;
}

function inferCity(text: string, defaultCity?: string): { city: string | null; source: 'text' | 'default' | 'unknown' } {
  const candidates: string[] = [];
  const labeled = text.match(/(?:城市|目的地|地点)\s*[:：]\s*([\u4e00-\u9fa5]{2,8})/);
  if (labeled?.[1]) candidates.push(labeled[1]);
  const title = text.match(/([\u4e00-\u9fa5]{2,6})\s*(?:\d+|[一二两三四五六七八九十])\s*日(?:游|行程|之旅)/)
    ?? text.match(/^([\u4e00-\u9fa5]{2,6})\s*(?:行程|旅游|攻略)/m);
  if (title?.[1]) candidates.push(title[1]);
  for (const match of text.matchAll(/(?:→|->|—>|=>)\s*([\u4e00-\u9fa5]{2,8})/g)) if (match[1]) candidates.push(match[1]);
  for (const match of text.matchAll(/([\u4e00-\u9fa5]{2,6}(?:东|西|南|北)?)\s*\d{1,2}[:：]\d{2}\s*(?:到|抵达)/g)) if (match[1]) candidates.push(match[1]);
  for (const match of text.matchAll(/(?:去|到|至)\s*([\u4e00-\u9fa5]{2,6})/g)) if (match[1]) candidates.push(match[1]);
  for (const candidate of candidates) {
    const city = cityCandidate(candidate);
    if (city) return { city, source: 'text' };
  }
  const fallback = cityCandidate(defaultCity);
  return fallback ? { city: fallback, source: 'default' } : { city: null, source: 'unknown' };
}

function readSegments(raw: string): Segment[] {
  const result: Segment[] = [];
  raw.replace(/\r\n?/g, '\n').split('\n').forEach((line, index) => {
    let text = line.trim();
    if (!text) return;
    text = text.replace(/^#{1,6}\s*/, '').replace(/^[-*•·]\s*/, '').replace(/^\d{1,2}[.)、]\s*/, '').trim();
    if (!text) return;
    for (const part of text.split(/[。；;]+/).map((value) => value.trim()).filter(Boolean)) {
      result.push({ lineNumber: index + 1, text: part });
    }
  });
  return result;
}

type DayHeader = { index: number; label: string; date: string | null; invalidDate?: boolean; rest: string } | null;

function readDayHeader(text: string, referenceYear: number | null, referenceDate: DateParts | null): DayHeader {
  const english = text.match(/^(?:day|d)\s*0?(\d{1,2})(?=$|[\s:：·.\-—–])(.*)$/i);
  if (english) {
    const number = Number(english[1]);
    return { index: Math.max(0, number - 1), label: `第${number}天`, date: null, rest: english[2].replace(/^[\s:：·.\-—–]+/, '') };
  }
  const chinese = text.match(/^第\s*([0-9一二两三四五六七八九十百零〇]+)\s*天(?=$|[\s:：·.\-—–])(.*)$/);
  if (chinese) {
    const number = parseChineseNumber(chinese[1]!);
    return { index: Math.max(0, number - 1), label: `第${number}天`, date: null, rest: chinese[2].replace(/^[\s:：·.\-—–]+/, '') };
  }
  const full = text.match(/^(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?=$|[\s:：·.\-—–])(.*)$/)
    ?? text.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?=$|[\s:：·.\-—–])(.*)$/);
  if (full) {
    const year = Number(full[1]);
    const month = Number(full[2]);
    const day = Number(full[3]);
    const valid = isValidDateParts(year, month, day);
    const date = valid ? isoDate({ year, month, day }) : null;
    return { index: -1, label: `${month}月${day}日`, date, invalidDate: !valid, rest: full[4].replace(/^[\s:：·.\-—–]+/, '') };
  }
  const monthDay = text.match(/^(\d{1,2})\s*月\s*(\d{1,2})\s*日(?=$|[\s:：·.\-—–])(.*)$/);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    let date: string | null = null;
    let invalidDate = false;
    if (referenceYear !== null) {
      date = resolveMonthDay(month, day, referenceYear, referenceDate);
      if (!date) invalidDate = true;
    } else if (month < 1 || month > 12 || day < 1 || day > 31) invalidDate = true;
    return { index: -1, label: `${month}月${day}日`, date, invalidDate, rest: monthDay[3].replace(/^[\s:：·.\-—–]+/, '') };
  }
  return null;
}

function addWarning(warnings: ItineraryWarning[], lineNumber: number, rawText: string, message: string): void {
  const key = `${lineNumber}:${message}`;
  if (warnings.some((warning) => `${warning.lineNumber}:${warning.message}` === key)) return;
  warnings.push({ lineNumber, rawText, message });
}

/**
 * Parses free-form Chinese itinerary text into a draft. Unknown places stay
 * unknown: no coordinates, no opening windows and no verified flags are invented.
 */
export function parseItineraryText(rawText: string, options: ParseItineraryOptions = {}): ItineraryDraft {
  const text = typeof rawText === 'string' ? rawText : '';
  const segments = text.trim() ? readSegments(text) : [];
  const referenceDate = parseIsoDate(options.startDate);
  const fullDates: DateParts[] = [];
  for (const segment of segments) {
    for (const match of segment.text.matchAll(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/g)) {
      const parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
      if (isValidDateParts(parts.year, parts.month, parts.day)) fullDates.push(parts);
    }
  }
  const referenceYear = fullDates[0]?.year ?? referenceDate?.year ?? null;
  let textStartDate = fullDates[0] ? isoDate(fullDates[0]) : null;
  if (!textStartDate && referenceYear !== null) {
    for (const segment of segments) {
      const monthDay = segment.text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
      if (!monthDay) continue;
      const resolved = resolveMonthDay(Number(monthDay[1]), Number(monthDay[2]), referenceYear, referenceDate);
      if (resolved) { textStartDate = resolved; break; }
    }
  }
  textStartDate ??= referenceDate ? isoDate(referenceDate) : null;
  const inferredCity = inferCity(text, options.defaultCity);
  const days: ItineraryDay[] = [];
  const warnings: ItineraryWarning[] = [];
  let itemSequence = 0;

  const ensureDay = (index: number, label?: string, date?: string | null): ItineraryDay => {
    while (days.length <= index) days.push({ index: days.length, label: `第${days.length + 1}天`, date: null, items: [] });
    const day = days[index]!;
    if (label) day.label = label;
    if (date) day.date = date;
    return day;
  };

  let activeDay: ItineraryDay | null = null;
  for (const segment of segments) {
    const header = readDayHeader(segment.text, referenceYear, referenceDate);
    if (header) {
      let index = header.index;
      if (index < 0) index = days.length;
      const day = ensureDay(index, header.label, header.date);
      if (header.invalidDate) addWarning(warnings, segment.lineNumber, segment.text, `日期“${header.label}”无效，已保留为待定日期。`);
      activeDay = day;
      if (!header.rest.trim()) continue;
      segment.text = header.rest;
    }

    const candidateText = segment.text.trim();
    if (!candidateText) continue;
    const isMeta = META_LINE.test(candidateText)
      || /^[\u4e00-\u9fa5]{2,8}\s*(?:\d+|[一二两三四五六七八九十])\s*日(?:游|行程|之旅)/.test(candidateText)
      || (inferredCity.city !== null && (candidateText === inferredCity.city || candidateText === `${inferredCity.city}行程`));
    const hasSignal = /[:：]/.test(candidateText) && /(?:上午|下午|晚上|中午|凌晨|早上)?\s*\d{1,2}\s*(?:[:：点])/.test(candidateText)
      || /(?:→|->|—>|=>|[¥￥]|\d+\s*元|人均|已订|已定|已预约|入住|退房|车次|航班|高铁|动车|火车)/.test(candidateText);
    if (isMeta && !hasSignal) continue;
    if (!activeDay && isMeta) continue;
    const timeInfo = extractTime(candidateText);
    const costInfo = extractCost(timeInfo.rest);
    const protection = extractProtection(candidateText);
    const title = cleanTitle(costInfo.rest);

    if (!title) {
      if (timeInfo.time || costInfo.costMinor !== null) {
        addWarning(warnings, segment.lineNumber, segment.text, '这一行只有时间或费用，没有识别出地点名称。');
      } else {
        addWarning(warnings, segment.lineNumber, segment.text, '无法识别这一行的地点或安排。');
      }
      continue;
    }
    if (title.length === 1) {
      addWarning(warnings, segment.lineNumber, segment.text, `“${title}”太短，无法确认是地点名称。`);
      continue;
    }
    if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(title)) {
      addWarning(warnings, segment.lineNumber, segment.text, '无法识别这一行的地点或安排。');
      continue;
    }
    if (isMeta) continue;

    if (!activeDay) activeDay = ensureDay(0);
    const day = activeDay;
    const id = `itinerary-${segment.lineNumber}-${itemSequence++}`;
    day.items.push({
      id,
      dayIndex: day.index,
      lineNumber: segment.lineNumber,
      rawText: segment.text,
      title,
      time: timeInfo.time,
      costMinor: costInfo.costMinor,
      costKind: costInfo.costKind,
      suggestedProtection: protection,
      status: 'unknown',
    });
  }

  const firstDatedIndex = days.findIndex((day) => day.date !== null);
  const startDate = firstDatedIndex >= 0 ? days[firstDatedIndex]!.date : textStartDate;
  if (startDate) {
    const anchorIndex = firstDatedIndex >= 0 ? firstDatedIndex : 0;
    for (const day of days) if (!day.date) day.date = addDays(startDate, day.index - anchorIndex);
  }

  const items = days.flatMap((day) => day.items);
  if (!segments.length) {
    addWarning(warnings, 0, '', '没有可解析的文本。');
  } else if (!items.length) {
    addWarning(warnings, 0, '', '没有识别出可导入的行程条目。');
  }

  return {
    city: inferredCity.city,
    citySource: inferredCity.source,
    startDate: days[0]?.date ?? startDate,
    dayCount: days.length,
    days,
    warnings,
    stats: {
      dayCount: days.length,
      itemCount: items.length,
      lockedCount: items.filter((item) => item.suggestedProtection?.locked).length,
      unknownCount: items.length,
    },
  };
}
