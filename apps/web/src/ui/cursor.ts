/**
 * Cursor vocabulary for the desktop context pill. Kept as pure data +
 * structural helpers so the mapping can be unit tested without a DOM.
 *
 * The native pointer is never hidden: the pill is an additive hint that only
 * appears on four high-value surfaces.
 */

export const CURSOR_MODES = ['stamp', 'map', 'ai', 'ticket'] as const;
export type CursorMode = (typeof CURSOR_MODES)[number];

export const CURSOR_LABELS: Record<CursorMode, string> = {
  stamp: '锁定',
  map: '路线',
  ai: '问向野',
  ticket: '试试改行程',
};

export type CursorTone = 'release';
export type CursorTarget = { mode: CursorMode; label: string; tone: CursorTone | null };

/** Minimal structural shape shared by Element and the test doubles. */
export type CursorNode = {
  tagName?: string;
  getAttribute(name: string): string | null;
  closest(selector: string): CursorNode | null;
};

function isNode(value: unknown): value is CursorNode {
  if (!value || typeof value !== 'object') return false;
  const node = value as CursorNode;
  return typeof node.getAttribute === 'function' && typeof node.closest === 'function';
}

export function parseCursorMode(value: string | null | undefined): CursorMode | null {
  return (CURSOR_MODES as readonly string[]).includes(value ?? '') ? value as CursorMode : null;
}

/**
 * Any field that owns a caret or a native picker suppresses the pill entirely,
 * so typing, selecting and date picking stay untouched.
 */
export function isTextEntry(target: unknown): boolean {
  if (!isNode(target)) return false;
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'));
}

/**
 * Walk up from the hovered node to the nearest `[data-cursor]` host.
 * Fields short-circuit first so the pill never covers a caret.
 */
export function cursorTargetFor(target: unknown): CursorTarget | null {
  if (!isNode(target) || isTextEntry(target)) return null;
  const host = target.closest('[data-cursor]');
  if (!host) return null;
  const mode = parseCursorMode(host.getAttribute('data-cursor'));
  if (!mode) return null;
  const custom = host.getAttribute('data-cursor-label')?.trim();
  const label = (custom || CURSOR_LABELS[mode]).slice(0, 12);
  const tone = host.getAttribute('data-cursor-tone') === 'release' ? 'release' : null;
  return { mode, label, tone };
}

/** Last pointer position, shared by the page layer and dialog layers. */
export const sharedPointer = { x: 0, y: 0, seen: false };
