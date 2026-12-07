import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { HttpSession } from '../src/http.js';
import { openArmtek } from '../src/catalogs/armtek.js';

const start = Date.UTC(2026, 11, 7, 9);
const clock = { apis: ['Date', 'setTimeout'], now: start };

test('ARMTEK повторяет запрос цены после Retry-After для того же покупателя и артикула', async t => {
  t.mock.timers.enable(clock);
  const calls = [];
  const session = new HttpSession('https://prices.example', { intervalMs: 1000, fetchImpl: async (url, opts) => {
    calls.push(Date.now() - start);
    assert.equal(opts.method, 'POST');
    assert.equal(opts.body.get('KUNNR_RG'), '00123');
    assert.equal(opts.body.get('PIN'), '0011');
    if (calls.length === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '8' } });
    return Response.json({ STATUS: 200, RESP: [{ BRAND: 'VAG', PIN: '0011', PRICE: '100', WAERS: 'RUB', RVALUE: '3' }] });
  } });
  const client = await openArmtek({ account: { login: 'test', password: 'fixture', buyer: '00123', vkorg: '4000' }, env: {}, session });
  const result = client.search({ brand: 'VAG', article: '0011' });
  await setImmediate();
  t.mock.timers.tick(7999);
  await setImmediate();
  assert.deepEqual(calls, [0]);
  t.mock.timers.tick(1);
  const [row] = await result;
  assert.deepEqual(calls, [0, 8000]);
  assert.equal(row.price, 100);
});

test('Длительная пауза до указанной даты выводится пользователю и действует только для сессий этого сайта', async t => {
  t.mock.timers.enable(clock);
  let calls = 0;
  const origin = 'https://quota.example';
  const session = new HttpSession(origin, { intervalMs: 1000, fetchImpl: async () => {
    calls++;
    // Часы сервера отстают на час, но он требует подождать две минуты.
    return new Response(null, { status: 429, headers: {
      Date: 'Mon, 07 Dec 2026 08:00:00 GMT', 'Retry-After': 'Mon, 07 Dec 2026 08:02:00 GMT'
    } });
  } });
  await assert.rejects(session.text('/parts'), { code: 'rate_limit', message: /quota\.example.*09:02:00 UTC/ });
  const otherSession = new HttpSession(origin, { fetchImpl: async () => { calls++; return new Response('ok'); } });
  t.mock.timers.tick(119999);
  await assert.rejects(otherSession.text('/prices'), { code: 'rate_limit' });
  assert.equal(calls, 1);
  const otherSite = new HttpSession('https://independent.example', { fetchImpl: async () => new Response('доступно') });
  assert.equal(await otherSite.text('/prices'), 'доступно');
  t.mock.timers.tick(1);
  assert.equal(await otherSession.text('/prices'), 'ok');
  assert.equal(calls, 2);
});

test('Без корректного Retry-After паузы увеличиваются, число повторов ограничено двумя', async t => {
  t.mock.timers.enable(clock);
  const calls = [];
  const session = new HttpSession('https://limited.example', { intervalMs: 1000, fetchImpl: async () => {
    calls.push(Date.now() - start);
    const headers = calls.length === 2 ? { 'Retry-After': 'unknown' } : {};
    return new Response(null, { status: 429, headers });
  } });
  const rejected = assert.rejects(session.text('/prices'), { code: 'rate_limit', message: /не указал срок/ });
  await setImmediate();
  t.mock.timers.tick(5000);
  await setImmediate();
  t.mock.timers.tick(10000);
  await rejected;
  assert.deepEqual(calls, [0, 5000, 15000]);
});

test('Если второй Retry-After превышает остаток времени, раннего повтора не происходит', async t => {
  t.mock.timers.enable(clock);
  const calls = [];
  const session = new HttpSession('https://repeated.example', { intervalMs: 1000, fetchImpl: async () => {
    calls.push(Date.now() - start);
    return new Response(null, { status: 429, headers: { 'Retry-After': '40' } });
  } });
  const rejected = assert.rejects(session.text('/prices'), { code: 'rate_limit', message: /09:01:20 UTC/ });
  await setImmediate();
  t.mock.timers.tick(40000);
  await rejected;
  assert.deepEqual(calls, [0, 40000]);
});

test('Параллельные сессии одного сайта соблюдают общий интервал, в том числе после перенаправления', async t => {
  t.mock.timers.enable(clock);
  const calls = [];
  const options = { intervalMs: 3000, fetchImpl: async url => {
    calls.push(Date.now() - start);
    if (url.pathname === '/first') return new Response(null, { status: 302, headers: { Location: '/detail' } });
    return new Response('ok');
  } };
  const first = new HttpSession('https://paced.example', options);
  const second = new HttpSession('https://paced.example', options);
  const result = Promise.all([first.text('/first'), second.text('/second')]);
  await setImmediate();
  assert.deepEqual(calls, [0]);
  t.mock.timers.tick(3000);
  await setImmediate();
  t.mock.timers.tick(3000);
  assert.deepEqual(await result, ['ok', 'ok']);
  assert.deepEqual(calls, [0, 3000, 6000]);
});

test('После HTTP 429 запрос входа с паролем не повторяется', async () => {
  let calls = 0;
  const session = new HttpSession('https://login.example', { fetchImpl: async () => {
    calls++;
    return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
  } });
  await assert.rejects(session.postJson('/login', { password: 'fixture' }), { code: 'rate_limit' });
  assert.equal(calls, 1);
});
