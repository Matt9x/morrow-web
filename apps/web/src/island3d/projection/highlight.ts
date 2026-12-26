import type { ReviewTarget } from '../../conversation/diff';
import type { Site } from './index';

type Projection = { current: Site[]; preview: Site[] | null };

/** Annotate only the verified projection. A rejected proposal never gains a ghost itinerary. */
export function highlightDay(projection: Projection, dayId: string, target: ReviewTarget | null): Projection {
  if (!target) return projection;
  const { current, preview } = projection;
  if (target !== 'proposal' && 'code' in target) {
    if (target.severity !== 'FAIL') return projection;
    const entity = target.entityId;
    const slot = entity?.startsWith(dayId + ':leg:') ? Number(entity.slice(dayId.length + 5)) : null;
    const index = current.findIndex(site => site.id === entity);
    const dayWide = entity === dayId && !target.code.startsWith('RETURN_');
    const end = entity === dayId && target.code.startsWith('RETURN_');
    if (!dayWide && !end && index < 0 && (slot === null || !Number.isInteger(slot) || slot < 0 || slot > current.length)) return projection;
    const affected = end ? current.length : slot ?? index;
    const touchesLock = target.code === 'PROTECTED_ANCHOR_TOUCHED' || target.code === 'VISIT_PROTECTED';
    return { preview: null, current: current.map((site, i) => ({
      ...site,
      highlight: dayWide || i === affected || (!touchesLock && i === affected - 1) ? 'conflict' : site.locked ? 'locked' : undefined,
      incoming: i > 0 && (dayWide || i === affected || (touchesLock && i === affected + 1)) ? 'conflict' : undefined,
    })) };
  }

  const row = target === 'proposal' ? undefined : target;
  if (row?.dayId && row.dayId !== dayId) return projection;
  const currentOrder = new Map(current.map((site, i) => [site.id, i]));
  const selected = (site: Site) => row?.visitId ? site.id === row.visitId :
    row?.placeId ? site.diff === 'added' && site.placeId === row.placeId : Boolean(site.diff);
  const annotate = (sites: Site[], proposed: boolean): Site[] => sites.map((site, index) => {
    const previous = sites[index - 1];
    const changed = selected(site);
    const touchesChange = changed || (previous && selected(previous));
    const added = site.diff === 'added' || previous?.diff === 'added';
    const original = previous ? currentOrder.get(previous.id) ?? -1 : -1;
    const joinsGap = proposed && previous && original >= 0 && current[original + 1]?.id !== site.id &&
      (!row || current[original + 1]?.id === row.visitId);
    const routeUpdate = row?.route && row.dayId === dayId;
    const lit = previous && (touchesChange || joinsGap || routeUpdate);
    return {
      ...site,
      highlight: site.locked ? 'locked' : changed ? site.diff === 'added' ? 'added' : 'changed' : undefined,
      incoming: lit ? proposed && added ? 'added' : 'changed' : undefined,
    };
  });
  return { current: annotate(current, false), preview: preview && annotate(preview, true) };
}
