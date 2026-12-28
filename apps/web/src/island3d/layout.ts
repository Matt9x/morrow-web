import type { Site } from './projection';

export const PLOTS_PER_PAGE = 8;
type Plot = { permanent?: boolean; x: number; z: number; y: number; yaw: number; height: number; scale: number; model: string; landmark?: string; lot?: number };
export type Placed = Site & Plot;
export type PlaceSite = (site: Site, index: number, landmarks: Set<string>) => Placed;

export function arrange(current: Site[], preview: Site[] | null, creationOrder: string[], placeSite: PlaceSite) {
  const sorted = new Map(creationOrder.map((id, i) => [id, i]));
  const ids = current.map(s => s.id).sort((a,b) => (sorted.get(a) ?? Infinity) - (sorted.get(b) ?? Infinity));
  const slots = new Map(ids.map((id,i) => [id,i]));
  const place = (items: Site[]): Placed[] => {
    // A proposal may replace an entire page. Give the outgoing slots to the incoming candidates.
    const used = new Set(items.map(item => slots.get(item.id)));
    const free = Array.from({length: PLOTS_PER_PAGE}, (_,i) => i).filter(i => !used.has(i));
    const landmarks = new Set<string>();
    return items.map(site => {
      const i = slots.get(site.id) ?? free.shift() ?? 0;
      return placeSite(site, i, landmarks);
    });
  };
  const changed = preview && (current.some(s=>s.diff) || preview.some(s=>s.diff));
  return { solid: place(current), future: changed ? place(preview) : null };
}
