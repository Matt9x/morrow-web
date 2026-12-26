import assert from 'node:assert/strict';
import test from 'node:test';
import { parseItineraryText } from '../src/index.ts';

const reference = { startDate: '2026-12-12' };

test('12306 SMS: train and hotel become locked, every place stays unknown', () => {
  const draft = parseItineraryText(
    '【12306】您已购12月20日G100次深圳北08:15开，杭州东11:02到。已订杭州西湖边民宿，15:00入住。',
    reference,
  );
  assert.equal(draft.city, '杭州');
  assert.equal(draft.startDate, '2026-12-20');
  assert.equal(draft.dayCount, 1);
  assert.equal(draft.stats.itemCount, 2);
  assert.equal(draft.stats.lockedCount, 2);
  assert.equal(draft.stats.unknownCount, 2);

  const [train, hotel] = draft.days[0].items;
  assert.equal(train.title, 'G100次深圳北，杭州东');
  assert.equal(train.suggestedProtection?.locked, true);
  assert.equal(train.suggestedProtection?.reason, 'booking');
  assert.equal(train.suggestedProtection?.evidence, 'G100');
  assert.equal(hotel.title, '杭州西湖边民宿');
  assert.equal(hotel.suggestedProtection?.reason, 'booking');
  for (const item of [train, hotel]) {
    assert.equal(item.status, 'unknown');
    assert.equal('verified' in item, false);
    assert.equal('coordinate' in item, false);
  }
});

test('WeChat colloquial schedule: Chinese clock, appointment and default city', () => {
  const draft = parseItineraryText(
    ['周六上午先去西湖边走走', '11点半楼外楼吃饭', '下午2点浙江省博物馆（已经预约）', '晚上河坊街逛吃'].join('\n'),
    { ...reference, defaultCity: '杭州' },
  );
  assert.equal(draft.city, '杭州');
  assert.equal(draft.citySource, 'default');
  assert.equal(draft.dayCount, 1);
  assert.equal(draft.stats.itemCount, 4);
  assert.equal(draft.stats.lockedCount, 1);
  assert.equal(draft.stats.unknownCount, 4);

  const museum = draft.days[0].items.find((item) => item.title === '浙江省博物馆');
  assert.ok(museum);
  assert.equal(museum.time?.start, '14:00');
  assert.equal(museum.suggestedProtection?.reason, 'appointment');
  assert.equal(museum.status, 'unknown');
  assert.equal(draft.days[0].items.every((item) => item.status === 'unknown'), true);
});

test('Day 1 / Day 2 guide: ranges, costs and mixed protections stay a draft', () => {
  const draft = parseItineraryText([
    'Day 1', '09:30-11:00 灵隐寺 ¥45', '14:00～16:30 浙江省博物馆（已预约）',
    'Day 2', '10:00 西溪湿地 人均80', '16:00 返程',
  ].join('\n'), reference);
  assert.equal(draft.dayCount, 2);
  assert.deepEqual(draft.days.map((day) => day.date), ['2026-12-12', '2026-12-13']);
  assert.equal(draft.stats.itemCount, 4);
  assert.equal(draft.stats.lockedCount, 1);

  const [lingyin, museum, xixi] = draft.days.flatMap((day) => day.items);
  assert.equal(lingyin.time?.start, '09:30');
  assert.equal(lingyin.time?.end, '11:00');
  assert.equal(lingyin.costMinor, 4500);
  assert.equal(lingyin.costKind, 'total');
  assert.equal(museum.suggestedProtection?.reason, 'appointment');
  assert.equal(xixi.costMinor, 8000);
  assert.equal(xixi.costKind, 'per-person');
  assert.equal(draft.days.flatMap((day) => day.items).every((item) => item.status === 'unknown'), true);
});

test('date headings: month/day uses the reference year and full dates are kept', () => {
  const draft = parseItineraryText('5月1日\n09:00 西湖\n2027-05-02\n10:00 灵隐寺', reference);
  assert.equal(draft.dayCount, 2);
  assert.equal(draft.startDate, '2027-05-01');
  assert.deepEqual(draft.days.map((day) => day.date), ['2027-05-01', '2027-05-02']);
  assert.equal(draft.days[0].label, '5月1日');
});

test('empty and garbled input return warnings instead of invented places', () => {
  const empty = parseItineraryText('');
  assert.equal(empty.stats.itemCount, 0);
  assert.equal(empty.stats.dayCount, 0);
  assert.equal(empty.warnings.some((warning) => warning.message === '没有可解析的文本。'), true);

  const garbled = parseItineraryText('???\n###\n🙂', reference);
  assert.equal(garbled.stats.itemCount, 0);
  assert.equal(garbled.stats.lockedCount, 0);
  assert.equal(garbled.dayCount, 0);
  assert.equal(garbled.warnings.length >= 2, true);
  assert.equal(garbled.days.flatMap((day) => day.items).length, 0);
});

test('short day headings and single-clock qualifiers: D1, 第2天, 出发/前 and three cost forms', () => {
  const draft = parseItineraryText([
    'D1', '14:00出发 西湖 ¥120', '18:30前 河坊街 150元',
    '第2天', '10:00～12:00 灵隐寺 人均80',
  ].join('\n'), reference);
  assert.equal(draft.dayCount, 2);
  assert.equal(draft.stats.itemCount, 3);
  const [westLake, hefang, lingyin] = draft.days.flatMap((day) => day.items);
  assert.equal(westLake.time?.qualifier, 'depart');
  assert.equal(westLake.time?.start, '14:00');
  assert.equal(westLake.time?.end, null);
  assert.equal(westLake.costMinor, 12000);
  assert.equal(hefang.time?.qualifier, 'before');
  assert.equal(hefang.time?.start, null);
  assert.equal(hefang.time?.end, '18:30');
  assert.equal(hefang.costMinor, 15000);
  assert.equal(lingyin.time?.start, '10:00');
  assert.equal(lingyin.time?.end, '12:00');
  assert.equal(lingyin.costKind, 'per-person');
});

test('protection is never suggested without a booking, code or lock keyword', () => {
  const draft = parseItineraryText('09:00 西湖\n14:00 灵隐寺\n18:00 河坊街', reference);
  assert.equal(draft.stats.itemCount, 3);
  assert.equal(draft.stats.lockedCount, 0);
  assert.equal(draft.days[0].items.every((item) => item.suggestedProtection === null && item.status === 'unknown'), true);
});
