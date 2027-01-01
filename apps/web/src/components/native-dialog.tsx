import { useEffect, useRef, type ReactNode } from 'react';
import { CursorLayer } from '@/ui/cursor-layer';

/**
 * Native modal dialog wrapper: focus enters the marked field, Escape closes unless busy,
 * and focus returns to the trigger when the dialog unmounts.
 */
export function NativeDialog({ labelledBy, className = '', onClose, busy = false, children }: {
  labelledBy: string; className?: string; onClose: () => void; busy?: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeHandler = useRef(onClose);
  closeHandler.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true });
    }
    const onDialogClose = () => closeHandler.current();
    dialog?.addEventListener('close', onDialogClose);
    return () => {
      dialog?.removeEventListener('close', onDialogClose);
      if (dialog?.open) dialog.close();
      window.requestAnimationFrame(() => { if (!dialog?.open && returnFocus?.isConnected && !returnFocus.hasAttribute('disabled')) returnFocus.focus(); });
    };
  }, []);
  return <dialog ref={ref} className={`setup-dialog ${className}`} aria-labelledby={labelledBy} aria-busy={busy || undefined}
    onCancel={event => { if (busy) event.preventDefault(); }}>
    {children}<CursorLayer variant="dialog" />
  </dialog>;
}
