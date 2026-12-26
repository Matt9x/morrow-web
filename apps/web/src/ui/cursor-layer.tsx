import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Crosshair, Lock, Sparkles } from 'lucide-react';
import { cursorTargetFor, isTextEntry, sharedPointer, type CursorMode, type CursorTarget } from './cursor';

type Props = { variant?: 'root' | 'dialog' };

const MODE_ICONS: { mode: CursorMode; Icon: typeof Lock }[] = [
  { mode: 'stamp', Icon: Lock },
  { mode: 'map', Icon: Crosshair },
  { mode: 'ai', Icon: Sparkles },
  { mode: 'ticket', Icon: ArrowUpRight },
];

/**
 * Desktop-only context pill. The native pointer stays visible and exact; this
 * layer only adds a solid green capsule at +16/+18 for four deliberate
 * surfaces. A single rAF paint keeps following on the compositor, and every
 * field / blur / leave path hides it so nothing is left in a corner.
 */
export function CursorLayer({ variant = 'root' }: Props) {
  const [enabled, setEnabled] = useState(false);
  const layerRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setEnabled(fine.matches && !calm.matches);
    sync();
    fine.addEventListener?.('change', sync);
    calm.addEventListener?.('change', sync);
    return () => {
      fine.removeEventListener?.('change', sync);
      calm.removeEventListener?.('change', sync);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const layer = layerRef.current;
    const label = labelRef.current;
    if (!layer || !label) return;

    let raf = 0;
    let visible = false;
    let width = 0;
    let height = 0;
    let current: CursorTarget | null = null;

    const paint = () => {
      raf = 0;
      const x = Math.min(sharedPointer.x + 16, window.innerWidth - width - 8);
      const y = Math.min(sharedPointer.y + 18, window.innerHeight - height - 8);
      layer.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
    };
    const queue = () => {
      if (!raf) raf = window.requestAnimationFrame(paint);
    };

    const hide = () => {
      if (!visible) return;
      visible = false;
      layer.dataset.visible = 'false';
      current = null;
    };

    const show = (target: CursorTarget) => {
      const changed = !current || current.mode !== target.mode || current.label !== target.label;
      if (current?.mode !== target.mode) layer.dataset.mode = target.mode;
      if (current?.tone !== target.tone) {
        if (target.tone) layer.dataset.tone = target.tone;
        else delete layer.dataset.tone;
      }
      if (label.textContent !== target.label) label.textContent = target.label;
      current = target;
      if (!visible) {
        visible = true;
        layer.dataset.visible = 'true';
        width = layer.offsetWidth;
        height = layer.offsetHeight;
      } else if (changed) {
        width = layer.offsetWidth;
        height = layer.offsetHeight;
      }
      queue();
    };

    const onMove = (event: PointerEvent) => {
      sharedPointer.x = event.clientX;
      sharedPointer.y = event.clientY;
      sharedPointer.seen = true;
      const target = cursorTargetFor(event.target);
      if (target) show(target);
      else hide();
    };
    const onPress = () => { layer.dataset.pressed = 'true'; };
    const onRelease = () => { delete layer.dataset.pressed; };
    const onOut = (event: PointerEvent) => {
      if (!event.relatedTarget) hide();
    };
    const onFocus = (event: FocusEvent) => {
      if (isTextEntry(event.target)) hide();
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onPress, { passive: true });
    window.addEventListener('pointerup', onRelease, { passive: true });
    window.addEventListener('pointercancel', onRelease, { passive: true });
    document.addEventListener('pointerout', onOut);
    document.addEventListener('mouseleave', hide);
    document.addEventListener('focusin', onFocus);
    window.addEventListener('blur', hide);
    window.addEventListener('scroll', hide, { passive: true });
    document.addEventListener('visibilitychange', hide);

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onPress);
      window.removeEventListener('pointerup', onRelease);
      window.removeEventListener('pointercancel', onRelease);
      document.removeEventListener('pointerout', onOut);
      document.removeEventListener('mouseleave', hide);
      document.removeEventListener('focusin', onFocus);
      window.removeEventListener('blur', hide);
      window.removeEventListener('scroll', hide);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <div ref={layerRef} className={`cursor-follower cursor-follower--${variant}`} aria-hidden="true" data-visible="false" data-mode="ticket">
      {MODE_ICONS.map(({ mode, Icon }) => (
        <span className="cursor-follower-icon" data-icon={mode} key={mode}><Icon aria-hidden="true" /></span>
      ))}
      <span ref={labelRef} className="cursor-follower-label" />
    </div>
  );
}
