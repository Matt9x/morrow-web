/**
 * Scroll-driven focus. Both helpers lean on IntersectionObserver thresholds
 * and only touch classes / one CSS custom property, so the browser keeps the
 * animation work on the compositor and nothing re-renders in React.
 */

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Progressive reveal for the home narrative: title → artefacts → entries. */
export function observeReveal(root: HTMLElement | null): () => void {
  if (!root) return () => undefined;
  const targets = Array.from(root.querySelectorAll<HTMLElement>('[data-reveal]'));
  if (!targets.length) return () => undefined;

  if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
    for (const element of targets) {
      element.style.setProperty('--reveal', '1');
      element.dataset.revealed = 'true';
    }
    return () => undefined;
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const element = entry.target as HTMLElement;
      const progress = Math.min(1, entry.intersectionRatio / 0.55);
      element.style.setProperty('--reveal', progress.toFixed(3));
      if (entry.intersectionRatio >= 0.5) element.dataset.revealed = 'true';
      else if (entry.intersectionRatio === 0) element.dataset.revealed = 'false';
    }
  }, {
    threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
    rootMargin: '0px 0px -6% 0px',
  });

  for (const element of targets) observer.observe(element);
  return () => observer.disconnect();
}

/**
 * Timeline focus: the card nearest the visual centre gets `is-focused`,
 * the rest step back with `is-dimmed`. A thin centre band triggers the
 * observer; a passive scroll listener keeps the choice accurate between
 * thresholds.
 */
export function observeTimeline(root: HTMLElement | null): () => void {
  if (!root) return () => undefined;
  let items = Array.from(root.querySelectorAll<HTMLElement>('.visit-item'));
  if (!items.length) return () => undefined;

  const calm = prefersReducedMotion();
  let frame = 0;

  const apply = () => {
    frame = 0;
    items = items.filter((item) => item.isConnected);
    if (items.length < 2) {
      for (const item of items) delete item.dataset.focus;
      return;
    }
    const centre = window.innerHeight / 2;
    let best: HTMLElement | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const item of items) {
      const rect = item.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
      const distance = Math.abs((rect.top + rect.bottom) / 2 - centre);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = item;
      }
    }
    for (const item of items) {
      if (item === best) item.dataset.focus = 'focused';
      else if (best && !calm) item.dataset.focus = 'dimmed';
      else delete item.dataset.focus;
    }
  };

  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(apply);
  };

  const observer = typeof IntersectionObserver === 'undefined'
    ? null
    : new IntersectionObserver(schedule, { rootMargin: '-40% 0px -40% 0px', threshold: [0, 0.25, 0.5, 0.75, 1] });
  if (observer) for (const item of items) observer.observe(item);

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  schedule();

  return () => {
    if (frame) window.cancelAnimationFrame(frame);
    observer?.disconnect();
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
    for (const item of items) delete item.dataset.focus;
  };
}
