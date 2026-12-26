import { easy, gentle, newDraft, themes, type Draft, type Member, type Snapshot } from './decisions.ts';

const key = 'morrow.discovery.v1';
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const str = (v: unknown): v is string => typeof v === 'string';
const nat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const limit = (v: unknown) => v === null || nat(v);
const choices: readonly string[] = themes;
const wish = (v: unknown) => str(v) && (v === '都可以' || v === easy || v === gentle || choices.includes(v));
const clock = (v: unknown) => str(v) && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const member = (v: unknown): v is Member => obj(v) && str(v.id) && str(v.name) && wish(v.wish) && limit(v.walkCap);
function snapshot(v: unknown): v is Snapshot {
  return obj(v) && ['id','city','origin','date','activity','source'].every(k => str(v[k])) &&
    v.kind === 'entered' && Array.isArray(v.tags) && v.tags.every(t => choices.includes(t)) &&
    nat(v.days) && nat(v.people) && [v.cost,v.walk,v.travel].every(limit) && (v.returnAt === null || clock(v.returnAt));
}
export function restore(): Draft {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return newDraft();
    const v: unknown = JSON.parse(raw);
    if (obj(v) && v.version === 1 && obj(v.draft)) {
      const d = v.draft;
      if (['origin','date','notes','returnBy'].every(k => str(d[k])) && (d.returnBy === '' || clock(d.returnBy)) &&
        nat(d.people) && nat(d.days) && [d.budget,d.travelCap,d.walkCap].every(limit) &&
        ['all','three','own'].some(s => s === d.scope) && (d.focus === '' || wish(d.focus)) &&
        Array.isArray(d.members) && d.members.every(member) && Array.isArray(d.custom) && d.custom.every(snapshot) &&
        Array.isArray(d.rejected) && d.rejected.every(str) && typeof d.maskJiaxing === 'boolean') return d as unknown as Draft;
    }
  } catch { /* Unavailable storage leaves the editor usable for this session. */ }
  return newDraft();
}
export function persist(draft: Draft) { localStorage.setItem(key, JSON.stringify({ version: 1, draft })); }

