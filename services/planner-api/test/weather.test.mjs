import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';

const weatherFixture = {
  city: '杭州', adcode: '330100', reportTime: '2026-12-31 08:00', retrievedAt: '2026-12-31T00:05:00.000Z',
  forecasts: [
    { date: '2026-12-31', dayWeather: '小雨', nightWeather: '阴', dayTemp: 12, nightTemp: 7, dayWind: '东风', nightWind: '东风', dayPower: '2', nightPower: '2' },
    { date: '2027-01-01', dayWeather: '多云', nightWeather: '晴', dayTemp: 14, nightTemp: 5, dayWind: '北风', nightWind: '北风', dayPower: '3', nightPower: '2' },
  ],
  live: { weather: '多云', temperature: 9, windDirection: '北', windPower: '2', humidity: '70%' },
  rainExpected: true,
};

async function login(app, extraHeaders = {}) {
  const res = await app.inject({
    method: 'POST', url: '/api/session',
    headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json', ...extraHeaders },
    payload: { code: 'one-time-code' },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.headers['set-cookie'].split(';')[0];
}

const getWeather = (app, cookie, city, headers = {}) => app.inject({
  method: 'GET',
  url: '/api/weather?city=' + encodeURIComponent(city),
  headers: { host: 'localhost:3000', cookie, ...headers },
});

test('GET /api/weather requires a valid session cookie (401 without session)', async () => {
  const app = await createApp({ instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret' }, {
    getWeather: async () => weatherFixture,
  });
  const res = await app.inject({ method: 'GET', url: '/api/weather?city=%E6%9D%AD%E5%B7%9E', headers: { host: 'localhost:3000' } });
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error.code, 'SESSION_REQUIRED');
  await app.close();
});

test('GET /api/weather returns HTTP 200 { available: false, reason } when live disabled or AMAP_WEB_KEY missing without calling provider', async () => {
  let calls = 0;
  const spyWeather = async () => { calls++; return weatherFixture; };

  const disabledApp = await createApp({ instanceCode: 'one-time-code', liveEnabled: false, quotaConfirmed: false, amapWebKey: 'map-secret' }, { getWeather: spyWeather });
  const dCookie = await login(disabledApp);
  const dRes = await getWeather(disabledApp, dCookie, '杭州');
  assert.equal(dRes.statusCode, 200);
  assert.equal(dRes.headers['cache-control'], 'no-store');
  assert.equal(dRes.json().available, false);
  assert.equal(typeof dRes.json().reason, 'string');
  assert.equal(calls, 0);
  await disabledApp.close();

  const unconfirmedApp = await createApp({ instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: false, amapWebKey: 'map-secret' }, { getWeather: spyWeather });
  const uCookie = await login(unconfirmedApp);
  const uRes = await getWeather(unconfirmedApp, uCookie, '杭州');
  assert.equal(uRes.statusCode, 200);
  assert.equal(uRes.json().available, false);
  assert.equal(calls, 0);
  await unconfirmedApp.close();

  const noKeyApp = await createApp({ instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: true, amapWebKey: '' }, { getWeather: spyWeather });
  const nCookie = await login(noKeyApp);
  const nRes = await getWeather(noKeyApp, nCookie, '杭州');
  assert.equal(nRes.statusCode, 200);
  assert.equal(nRes.json().available, false);
  assert.equal(typeof nRes.json().reason, 'string');
  assert.equal(calls, 0);
  await noKeyApp.close();
});

test('GET /api/weather serves weather, honors 30-minute session cache, cache expiry and per-city keys', async () => {
  let clock = Date.parse('2026-12-31T00:00:00Z');
  let calls = 0;
  const cities = [];
  const app = await createApp(
    { instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret' },
    {
      now: () => clock,
      getWeather: async city => { calls++; cities.push(city); return { ...structuredClone(weatherFixture), city }; },
    },
  );
  const cookie = await login(app);

  const first = await getWeather(app, cookie, '杭州');
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.equal(first.json().available, true);
  assert.equal(first.json().weather.city, '杭州');
  assert.equal(calls, 1);

  // Cache hit within 30 minutes -> provider not called again, cached retrieval timestamp preserved.
  clock += 10 * 60 * 1000;
  const second = await getWeather(app, cookie, '杭州');
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().weather.retrievedAt, weatherFixture.retrievedAt);
  assert.equal(calls, 1);

  // Different city misses cache -> fetches fresh.
  const otherCity = await getWeather(app, cookie, '苏州');
  assert.equal(otherCity.json().available, true);
  assert.equal(otherCity.json().weather.city, '苏州');
  assert.equal(calls, 2);

  // Still cached at 29m59s for 杭州, expired after 30 minutes -> calls provider again.
  clock += 19 * 60 * 1000 + 59 * 1000;
  await getWeather(app, cookie, '杭州');
  assert.equal(calls, 2);
  clock += 2000;
  await getWeather(app, cookie, '杭州');
  assert.equal(calls, 3);
  assert.deepEqual(cities, ['杭州', '苏州', '杭州']);
  await app.close();
});

test('GET /api/weather handles upstream failures, session map limit and invalid city without leaking keys', async () => {
  let calls = 0;
  const app = await createApp(
    { instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret', mapSessionLimit: 1 },
    {
      getWeather: async () => { calls++; throw new Error('upstream failed with key map-secret'); },
    },
  );
  const cookie = await login(app);
  const failed = await getWeather(app, cookie, '杭州');
  assert.equal(failed.statusCode, 200);
  assert.equal(failed.json().available, false);
  assert.equal(typeof failed.json().reason, 'string');
  assert.equal(failed.body.includes('map-secret'), false);
  assert.equal(calls, 1);

  // withMapSlot session cap = 1 -> second upstream attempt blocked and still returns HTTP 200 available:false.
  const limited = await getWeather(app, cookie, '苏州');
  assert.equal(limited.statusCode, 200);
  assert.equal(limited.json().available, false);
  assert.equal(limited.json().code, 'MAP_SESSION_LIMIT');
  assert.equal(calls, 1);
  await app.close();

  const emptyApp = await createApp({ instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret' }, {
    getWeather: async () => { calls++; return weatherFixture; },
  });
  const eCookie = await login(emptyApp);
  const emptyRes = await getWeather(emptyApp, eCookie, '   ');
  assert.equal(emptyRes.statusCode, 400);
  assert.equal(emptyRes.json().error.code, 'INVALID_WEATHER_CITY');
  assert.equal(calls, 1);
  await emptyApp.close();
});
