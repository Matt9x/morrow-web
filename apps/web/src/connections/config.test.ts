import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip, exportBackup } from '@morrow/web-core';
import {
  clearConnections, emptyConnections, hasMap, hasModel, readConnections, readSavedConnections, validateBaseURL, writeConnections,
  type Connections,
} from './config';

const sample: Connections = {
  amapKey: 'map-local-test-key',
  baseURL: 'https://api.example.test/v1',
  model: 'example-model',
  apiKey: 'model-local-test-key',
};
const data = new Map<string, string>();
const storage = {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => { data.set(key, value); },
  removeItem: (key: string) => { data.delete(key); },
};

describe('browser-local connection configuration', () => {
  beforeEach(() => {
    data.clear();
    vi.stubGlobal('window', { localStorage: storage });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads empty defaults and round-trips explicitly saved settings', () => {
    expect(readConnections()).toEqual(emptyConnections());
    writeConnections(sample);
    expect(readConnections()).toEqual(sample);
    expect(hasMap(readConnections())).toBe(true);
    expect(hasModel(readConnections())).toBe(true);
  });

  it('trims surrounding whitespace on save and rejects invalid model endpoints', () => {
    writeConnections({ ...sample, baseURL: ' https://api.example.test/v1 ', model: ' model ', apiKey: ' secret ' });
    expect(readConnections()).toEqual({ ...sample, model: 'model', apiKey: 'secret' });
    expect(hasModel({ ...sample, baseURL: 'http://remote.example.test' })).toBe(false);
  });

  it('clears only its own storage entry', () => {
    storage.setItem('unrelated', 'keep');
    writeConnections(sample);
    clearConnections();
    expect(readConnections()).toEqual(emptyConnections());
    expect(storage.getItem('unrelated')).toBe('keep');
  });

  it('reads legacy local settings until the user explicitly moves them to the tab and back', () => {
    const key = 'morrow.connections.v1';
    const session = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: storage, sessionStorage: {
      getItem: (name: string) => session.get(name) ?? null,
      setItem: (name: string, value: string) => session.set(name, value),
      removeItem: (name: string) => session.delete(name),
    } });
    storage.setItem(key, JSON.stringify(sample));
    expect(readSavedConnections()).toEqual({ config: sample, scope: 'local' });
    writeConnections(sample, 'session');
    expect(data.has(key)).toBe(false);
    expect(readSavedConnections()).toEqual({ config: sample, scope: 'session' });
    storage.setItem(key, JSON.stringify({ ...sample, model: 'another-tab' }));
    expect(readConnections()).toEqual(sample);
    writeConnections(sample, 'local');
    expect(session.has(key)).toBe(false);
    expect(readConnections()).toEqual(sample);
    writeConnections(sample, 'session');
    session.clear();
    expect(readConnections()).toEqual(emptyConnections());
  });

  it('removes both scopes and no other application data', () => {
    const key = 'morrow.connections.v1';
    const session = new Map([['other', 'keep'], [key, JSON.stringify(sample)]]);
    vi.stubGlobal('window', { localStorage: storage, sessionStorage: { removeItem: (name: string) => session.delete(name) } });
    storage.setItem(key, JSON.stringify(sample));
    storage.setItem('other', 'keep');
    clearConnections();
    expect([...data]).toEqual([['other', 'keep']]);
    expect([...session]).toEqual([['other', 'keep']]);
  });

  it('never falls back to persistent storage or loses previous settings on a failed move', () => {
    const key = 'morrow.connections.v1';
    writeConnections(sample);
    const deny = () => { throw new Error('denied'); };
    vi.stubGlobal('window', { localStorage: storage, sessionStorage: { ...storage, setItem: deny } });
    expect(() => writeConnections({ ...sample, model: 'new' }, 'session')).toThrow();
    expect(data.get(key)).toBe(JSON.stringify(sample));
    let saved: string | null = null;
    vi.stubGlobal('window', { localStorage: { ...storage, removeItem: deny }, sessionStorage: {
      getItem: () => saved, setItem: (_: string, value: string) => { saved = value; }, removeItem: () => { saved = null; },
    } });
    expect(() => writeConnections(sample, 'session')).toThrow();
    expect(saved).toBeNull();
    expect(data.get(key)).toBe(JSON.stringify(sample));
  });

  it('surfaces a rejected clear operation to the caller', () => {
    const remove = vi.fn();
    vi.stubGlobal('window', { sessionStorage: { removeItem: remove }, localStorage: { ...storage, removeItem: () => { throw new Error('denied'); } } });
    expect(clearConnections).toThrow();
    expect(remove).toHaveBeenCalledWith('morrow.connections.v1');
  });

  it('ignores malformed stored data without exposing it as configuration', () => {
    storage.setItem('morrow.connections.v1', '{broken');
    expect(readConnections()).toEqual(emptyConnections());
  });

  it('keeps credentials out of export JSON surfaces', () => {
    writeConnections(sample);
    const exported = exportBackup(createSampleTrip());
    expect(exported).not.toContain(sample.apiKey);
    expect(exported).not.toContain(sample.amapKey);
  });
});

describe('Base URL validation', () => {
  it('allows HTTPS and HTTP loopback endpoints', () => {
    expect(validateBaseURL('https://api.example.test/v1')).toBeNull();
    expect(validateBaseURL('http://localhost:8080/v1')).toBeNull();
    expect(validateBaseURL('http://127.0.0.1:8080/v1')).toBeNull();
    expect(validateBaseURL('http://[::1]:8080/v1')).toBeNull();
  });

  it('rejects remote HTTP, credentials, query strings, and fragments', () => {
    expect(validateBaseURL('http://api.example.test/v1')).toContain('HTTPS');
    expect(validateBaseURL('https://' + ['fixture', 'invalid'].join(':') + '@api.example.test/v1')).toContain('用户名');
    expect(validateBaseURL('https://api.example.test/v1?token=x')).toContain('查询参数');
    expect(validateBaseURL('https://api.example.test/v1#fragment')).toContain('查询参数');
  });
});
