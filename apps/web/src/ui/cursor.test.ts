import { describe, expect, it } from 'vitest';
import {
  CURSOR_LABELS,
  cursorTargetFor,
  isTextEntry,
  parseCursorMode,
  type CursorNode,
} from './cursor.ts';

type Stub = CursorNode & { attrs: Record<string, string>; parent: Stub | null };

function node(tagName: string, attrs: Record<string, string> = {}, parent: Stub | null = null): Stub {
  const stub: Stub = {
    tagName,
    attrs,
    parent,
    getAttribute(name) { return attrs[name] ?? null; },
    closest(selector) {
      let current: Stub | null = stub;
      while (current) {
        if (selector === '[data-cursor]' && current.attrs['data-cursor'] !== undefined) return current;
        if (selector.includes('contenteditable')) {
          const value = current.attrs['contenteditable'];
          if (value === '' || value === 'true' || value === 'plaintext-only') return current;
        }
        current = current.parent;
      }
      return null;
    },
  };
  return stub;
}

describe('语境胶囊映射', () => {
  it('只认四种语境并以中文短标签兜底', () => {
    expect(parseCursorMode('stamp')).toBe('stamp');
    expect(parseCursorMode('map')).toBe('map');
    expect(parseCursorMode('ai')).toBe('ai');
    expect(parseCursorMode('ticket')).toBe('ticket');
    expect(parseCursorMode('card')).toBeNull();
    expect(parseCursorMode('scroll')).toBeNull();
    expect(parseCursorMode('STAMP')).toBeNull();
    expect(CURSOR_LABELS).toEqual({ stamp: '锁定', map: '路线', ai: '问向野', ticket: '试试改行程' });
  });

  it('从子元素向上找到最近的 data-cursor 宿主', () => {
    const pane = node('SECTION', { 'data-cursor': 'map' });
    expect(cursorTargetFor(node('H3', {}, pane))).toEqual({ mode: 'map', label: '路线', tone: null });
  });

  it('支持标签覆盖与 release 色调，且超长标签截断到 12 字', () => {
    const locked = node('BUTTON', { 'data-cursor': 'stamp', 'data-cursor-label': '解锁', 'data-cursor-tone': 'release' });
    expect(cursorTargetFor(locked)).toEqual({ mode: 'stamp', label: '解锁', tone: 'release' });
    const long = node('DIV', { 'data-cursor': 'ticket', 'data-cursor-label': '一二三四五六七八九十十一十二' });
    expect(cursorTargetFor(long)?.label).toBe('一二三四五六七八九十十一');
  });

  it('锁定印章与车票主视觉使用不同胶囊', () => {
    const stamp = node('SPAN', { 'data-cursor': 'stamp', 'data-cursor-label': '解锁', 'data-cursor-tone': 'release' });
    const ticket = node('FIGURE', { 'data-cursor': 'ticket', 'data-cursor-label': '试试改行程' });
    expect(cursorTargetFor(stamp)?.mode).toBe('stamp');
    expect(cursorTargetFor(ticket)?.mode).toBe('ticket');
    expect(cursorTargetFor(ticket)?.tone).toBeNull();
  });

  it('输入框、文本域、下拉与 contenteditable 内立即隐藏胶囊', () => {
    const card = node('DIV', { 'data-cursor': 'ticket' });
    const text = node('INPUT', { type: 'text' }, card);
    const checkbox = node('INPUT', { type: 'checkbox' }, card);
    const select = node('SELECT', {}, card);
    const area = node('TEXTAREA', {}, card);
    expect(isTextEntry(text)).toBe(true);
    expect(isTextEntry(checkbox)).toBe(true);
    expect(isTextEntry(select)).toBe(true);
    expect(isTextEntry(area)).toBe(true);
    expect(cursorTargetFor(text)).toBeNull();
    expect(cursorTargetFor(select)).toBeNull();
    expect(cursorTargetFor(area)).toBeNull();
  });

  it('contenteditable 区域同样隐藏', () => {
    const editable = node('DIV', { contenteditable: 'true' }, node('DIV', { 'data-cursor': 'ai' }));
    expect(isTextEntry(node('SPAN', {}, editable))).toBe(true);
    expect(cursorTargetFor(node('SPAN', {}, editable))).toBeNull();
  });

  it('未声明 data-cursor 或数据无效时返回空', () => {
    expect(cursorTargetFor(node('BUTTON'))).toBeNull();
    expect(cursorTargetFor(node('DIV', { 'data-cursor': 'card' }))).toBeNull();
    expect(cursorTargetFor(null)).toBeNull();
    expect(cursorTargetFor({})).toBeNull();
  });
});
