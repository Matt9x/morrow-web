export type UserPlaceFact = { internalWalkMeters?: number; openingWindow?: { start: string; end: string }; costMinor?: number };

/**
 * Parse explicit venue facts written by the USER (prompt, naturalLanguage or confirmedDecisions),
 * never model tool arguments. Accepted per-line shape:
 *   室内茶室：内部步行 120 米，营业 10:00-22:00，人均 60 元
 * Only fields explicitly present on a matching line are populated.
 */
export function parseUserPlaceFacts(texts: readonly string[]): Map<string, UserPlaceFact> {
  const out = new Map<string, UserPlaceFact>();
  const clockRe = /([01]?\d|2[0-3]):([0-5]\d)/;
  for (const text of texts) {
    for (const rawLine of String(text ?? '').split(/\r?\n/)) {
      const line = rawLine.trim().replace(/^[-*•]\s*/, '');
      if (!line || !/(?:内部步行|营业|人均|门票)/.test(line)) continue;
      const sepMatch = line.match(/^(.{1,40}?)[：:]/);
      if (!sepMatch) continue;
      const name = sepMatch[1]!.trim().replace(/^用户给定事实[：:\s]*/, '').trim();
      if (!name || name.length > 40) continue;
      const entry: UserPlaceFact = { ...(out.get(name) ?? {}) };
      const walkMatch = line.match(/内部步行[^0-9]{0,6}(\d{1,5})\s*(?:米|m\b)/i);
      if (walkMatch) entry.internalWalkMeters = Number(walkMatch[1]);
      const openMatch = line.match(/营业(?:时间)?[^0-9]{0,6}([0-2]?\d:[0-5]\d)\s*(?:-|–|—|~|～|至)\s*([0-2]?\d:[0-5]\d)/);
      if (openMatch) {
        const start = openMatch[1]!.padStart(5, '0'); const end = openMatch[2]!.padStart(5, '0');
        if (clockRe.test(start) && clockRe.test(end) && start < end) entry.openingWindow = { start, end };
      }
      const costMatch = line.match(/(?:人均|门票|费用)[^0-9]{0,6}(\d+(?:\.\d{1,2})?)\s*(?:元|块)/);
      if (costMatch) entry.costMinor = Math.round(Number(costMatch[1]) * 100);
      if (entry.internalWalkMeters !== undefined || entry.openingWindow || entry.costMinor !== undefined) out.set(name, entry);
    }
  }
  return out;
}

export function matchUserPlaceFact(facts: Map<string, UserPlaceFact>, placeName: string): UserPlaceFact | undefined {
  const clean = (value: string) => value.replace(/[（(].*?[）)]/g, '').replace(/\s+/g, '').trim();
  const target = clean(placeName);
  for (const [name, fact] of facts) {
    const key = clean(name);
    if (key && key === target) return fact;
  }
  for (const [name, fact] of facts) {
    const key = clean(name);
    if (key.length >= 2 && (target.includes(key) || key.includes(target))) return fact;
  }
  return undefined;
}
