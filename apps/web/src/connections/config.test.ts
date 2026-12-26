import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip, exportBackup } from '@morrow/web-core';
import {
  clearConnections, emptyConnections, hasMap, hasModel, readConnections, validateBaseURL, writeConnections,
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

  it('surfaces a rejected clear operation to the caller', () => {
    vi.stubGlobal('window', { localStorage: { ...storage, removeItem: () => { throw new Error('denied'); } } });
    expect(clearConnections).toThrow();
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
