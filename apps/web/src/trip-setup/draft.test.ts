import { beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createTripDocument } from '@morrow/web-core';
import { openTripStore } from '@morrow/web-store';
import {
  buildTripRequest, constraintCount, emptySetupDraft, hasRhythm, PLANNING_DAY_WINDOW, rhythmPresets,
  splitTokens, toggleRhythm, validateDraft, type SetupDraft,
} from './draft.ts';

/** The four first-screen fields, with everything else untouched. */
const core = (patch: Partial<SetupDraft> = {}): SetupDraft => ({
  ...emptySetupDraft, city: '杭州', startDate: '2026-12-20', dayCount: '2', people: '3', ...patch,
});

describe('新建行程表单模型', () => {
  it('只填四个核心字段就能创建，其余约束保持未设置', () => {
    const built = buildTripRequest(core());
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request).toEqual({
      city: '杭州', startDate: '2026-12-20', dayCount: 2, people: 3,
      hotel: null, hotelCostMinor: null, totalBudgetMinor: null,
      dailyStart: PLANNING_DAY_WINDOW.start, dailyEnd: PLANNING_DAY_WINDOW.end,
      maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '',
    });
    expect(Object.values(built.request).some((value) => value === undefined)).toBe(false);
  });

  it('高级约束按真实输入写入，不做伪默认值或四舍五入漂移', () => {
    const built = buildTripRequest(core({
      city: ' 杭州 ', hotel: ' 西湖边民宿 ', hotelCost: '450.5', budget: '3000',
      maxWalk: '6000', maxTransfers: '3', mustVisit: '西湖, 灵隐寺、西湖',
      preferences: '慢节奏，带娃', naturalLanguage: ' 老人同行 ', dailyStart: '08:30', dailyEnd: '19:00',
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request.city).toBe('杭州');
    expect(built.request.hotel).toBe('西湖边民宿');
    expect(built.request.hotelCostMinor).toBe(45050);
    expect(built.request.totalBudgetMinor).toBe(300000);
    expect(built.request.maxWalkMeters).toBe(6000);
    expect(built.request.maxTransfers).toBe(3);
    expect(built.request.mustVisit).toEqual(['西湖', '灵隐寺']);
    expect(built.request.preferences).toEqual(['慢节奏', '带娃']);
    expect(built.request.naturalLanguage).toBe('老人同行');
    expect(built.request.dailyStart).toBe('08:30');
    expect(built.request.dailyEnd).toBe('19:00');
  });

  it('快捷节奏与偏好字段双向同步，保留手写内容并可取消', () => {
    let draft = toggleRhythm({ ...emptySetupDraft, preferences: '带娃' }, '慢节奏');
    expect(draft.preferences).toBe('带娃，慢节奏');
    expect(hasRhythm(draft, '慢节奏')).toBe(true);
    draft = toggleRhythm(draft, '少走路');
    expect(splitTokens(draft.preferences)).toEqual(['带娃', '慢节奏', '少走路']);
    draft = toggleRhythm(draft, '慢节奏');
    expect(draft.preferences).toBe('带娃，少走路');
    expect(hasRhythm(draft, '慢节奏')).toBe(false);
    expect(rhythmPresets).toEqual(['慢节奏', '少走路', '博物馆优先']);
  });

  it('折叠标题的约束计数只统计真正填写的项', () => {
    expect(constraintCount(emptySetupDraft)).toBe(0);
    expect(constraintCount({ ...emptySetupDraft, budget: '3000', hotel: '民宿' })).toBe(2);
    expect(constraintCount({ ...emptySetupDraft, preferences: '慢节奏', naturalLanguage: '带老人' })).toBe(1);
    const full = {
      ...emptySetupDraft, dailyStart: '08:00', dailyEnd: '19:00', hotel: '民宿', hotelCost: '400',
      budget: '3000', maxWalk: '5000', maxTransfers: '2', mustVisit: '西湖', preferences: '慢节奏',
    };
    expect(constraintCount(full)).toBe(9);
  });

  it('边界输入给出可读提示，而不是静默套默认值', () => {
    expect(validateDraft(emptySetupDraft)).toContain('请填写城市。');
    expect(validateDraft(core({ city: '   ' }))).toContain('请填写城市。');
    expect(validateDraft(core({ startDate: '2026-02-31' }))).toContain('请选择有效的出发日期。');
    expect(validateDraft(core({ dayCount: '8' }))).toContain('行程天数请选择 1–7 天。');
    expect(validateDraft(core({ people: '0' }))).toContain('同行人数请填写 1–100 的整数。');
    expect(validateDraft(core({ dailyStart: '08:00' }))[0]).toContain('成对填写');
    expect(validateDraft(core({ dailyStart: '18:00', dailyEnd: '09:00' }))).toContain('每日结束时间要晚于开始时间。');
    expect(validateDraft(core({ budget: '-1' }))[0]).toContain('总预算');
    expect(validateDraft(core({ maxWalk: '2.5' }))[0]).toContain('最多步行');
    const failed = buildTripRequest(core({ city: '' }));
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.messages.length).toBeGreaterThan(0);
  });

  describe('写入本地 IndexedDB 后仍保持未设置', () => {
    beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

    it('四个核心字段建立的行程回读后约束仍为 null / 空数组', async () => {
      const built = buildTripRequest(core());
      if (!built.ok) throw new Error(built.messages.join(';'));
      const document = createTripDocument(built.request, '2026-12-01T00:00:00Z');
      const databaseName = 'morrow-web-setup-test';
      const store = await openTripStore({ databaseName });
      await store.save(document, { expectedRevision: null, opId: 'setup-create' });
      store.close();

      const reopened = await openTripStore({ databaseName });
      const saved = await reopened.get(document.id);
      reopened.close();
      expect(saved?.request.dayCount).toBe(2);
      expect(saved?.request.hotel).toBeNull();
      expect(saved?.request.hotelCostMinor).toBeNull();
      expect(saved?.request.totalBudgetMinor).toBeNull();
      expect(saved?.request.maxWalkMeters).toBeNull();
      expect(saved?.request.maxTransfers).toBeNull();
      expect(saved?.request.mustVisit).toEqual([]);
      expect(saved?.request.preferences).toEqual([]);
      expect(saved?.request.naturalLanguage).toBe('');
      expect(Object.keys(saved?.request ?? {}).sort()).toEqual([
        'city', 'dailyEnd', 'dailyStart', 'dayCount', 'hotel', 'hotelCostMinor', 'maxTransfers', 'maxWalkMeters',
        'mustVisit', 'naturalLanguage', 'people', 'preferences', 'startDate', 'totalBudgetMinor',
      ]);
    });
  });
});
