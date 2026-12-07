import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { desktopView } from '../src/desktop-view.js';
import { quoteResolution, quoteReviewedCandidate } from '../src/search.js';
import { offer, partKey } from '../src/model.js';
import { csvReport } from '../src/output.js';
import { resolveVin } from '../src/vin.js';

function worker(request, env = process.env) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/desktop.js', import.meta.url))], {
    input: JSON.stringify(request) + '\n', encoding: 'utf8', env, timeout: 5000
  });
  assert.equal(result.status, 0, String(result.error || result.stderr));
  return result.stdout.trim().split('\n').map(line => JSON.parse(line)).at(-1);
}

test('В окне результаты разделены по деталям, видны недоступные магазины и позиции для сверки', () => {
  const r = quoteResolution('VAG', '00-123');
  r.parts.push({ query: 'Деталь для сверки', status: 'needs_confirmation', candidates: [],
    unconfirmed: [{ ...r.parts[0].candidates[0], missing: ['верхний'] }] });
  const row = { brand: 'VAG', article: '00123', mode: 'retail', checkedAt: '2026-12-07T01:00:00Z' };
  r.results = [
    { ...row, supplier: 'gknord', status: 'error', message: 'Отказано (HTTP 403).', offers: [] },
    { ...row, supplier: 'armtek', status: 'ok', offers: [offer({ price: 600, quantity: 'есть' }),
      offer({ price: 100, availability: 'on_order' }), offer({ price: 4, currency: 'EUR', quantity: 3 })] }
  ];
  const view = desktopView(r);
  assert.match(view.summary, /Часть данных недоступна/);
  const item = view.parts[0].items[0];
  assert.match(item.best, /600 ₽/);
  assert.match(item.best, /4 EUR/);
  assert.doesNotMatch(item.best, /100 ₽/);
  assert.match(item.replies, /ГК Норд.*HTTP 403/);
  assert.deepEqual(view.parts[1].items[0].offers, []);
  assert.equal(item.priceAction, null);
  assert.equal(view.parts[1].items[0].priceAction, 'Подтвердить и найти цены');
  assert.match(view.parts[1].items[0].detail, /верхний/);
  assert.match(worker({ action: 'csv', json: JSON.stringify(r) }).text, /^\uFEFF"VIN";"Запрос"/);
});

test('Ручная сверка относится к одному номеру одной детали; обновление цен не дублирует строки', async () => {
  const pending = { brand: 'VAG', article: '00-120', name: 'Фара', position: '7', source: 'https://emex.ru/scheme', missing: ['рефлекторная оптика'] };
  const other = { ...pending, brand: 'Другая марка' };
  const report = quoteResolution('VAG', '111');
  report.vin = 'WVWZZZ00ZAA000001';
  report.parts.push({ query: 'Фара', status: 'needs_confirmation', candidates: [], unconfirmed: [other, pending] },
    { query: 'Фара левая', status: 'partial', candidates: [], unconfirmed: [pending], message: 'Не загрузилась другая схема.' });
  const old = { ...report.parts[0].candidates[0], supplier: 'emex', mode: 'retail', offers: [], status: 'not_found' };
  report.results = [old];
  const calls = [];
  const options = { suppliers: ['armtek'], mode: 'account', connection: async (id, mode) => ({ mode, open: () => ({
    search({ brand, article }) {
      calls.push([id, mode, brand, article]);
      return [offer({ price: calls.length * 100, quantity: 2 })];
    }
  }) }) };
  const key = partKey(pending);
  await assert.rejects(quoteReviewedCandidate(report, 0, key, options), { code: 'input' });
  const first = await quoteReviewedCandidate(report, 1, key, options);
  assert.deepEqual(calls, [['armtek', 'account', 'VAG', '00-120']]);
  assert.equal(first.parts[1].status, 'user_confirmed');
  assert.deepEqual(first.parts[1].candidates, [{ ...pending, confirmedByUser: true }]);
  assert.deepEqual(first.parts[1].unconfirmed, [other]);
  assert.equal(first.parts[2], report.parts[2]);
  assert.equal(report.parts[1].candidates.length, 0);
  const view = desktopView(first);
  assert.match(view.parts[1].items[0].title, /Подтверждён вами/);
  assert.match(view.parts[1].items[0].detail, /рефлекторная оптика/);
  assert.equal(view.parts[1].items[0].offers[0].price, 100);
  assert.equal(view.parts[2].items[0].offers.length, 0);
  const csv = csvReport(first);
  assert.match(csv, /"ARMTEK";"кабинет";"ok".*подтверждён пользователем.*рефлекторная оптика/);
  assert.match(csv, /"Фара левая";"VAG";"00-120";"";"";"needs_confirmation"/);
  const next = await quoteReviewedCandidate(first, 1, key, options);
  assert.equal(next.results.length, 2);
  assert.equal(next.results[0], old);
  assert.equal(next.results[1].offers[0].price, 200);
  assert.equal(next.parts[1].candidates.length, 1);
  const partial = await quoteReviewedCandidate(next, 2, key, options);
  assert.equal(partial.parts[2].status, 'partial');
  assert.equal(partial.parts[2].message, report.parts[2].message);
});

test('Поиск и сверка используют исходный магазин, ПВЗ, тип цен и интервал из настроек окна', () => {
  const preload = `globalThis.fetch = async url => {
    if (url.host !== 'emex.ru' || url.pathname !== '/api/search/search' || url.searchParams.get('locationId') !== '27'
      || process.env.VINDEX_REQUEST_INTERVAL_MS !== '3000') throw Error('Настройки не применены');
    return Response.json({ searchResult: { noResults: true } });
  };`;
  const env = { ...process.env, NODE_OPTIONS: '--import=data:text/javascript;base64,' + Buffer.from(preload).toString('base64'),
    VINDEX_EMEX_LOCATION_ID: '99', VINDEX_EMEX_LOGIN: 'fixture', VINDEX_EMEX_PASSWORD: '' };
  const initial = worker({ action: 'search', kind: 'article', brand: 'VAG', article: '001', suppliers: ['emex'],
    mode: 'retail', emexLocationId: '27', intervalMs: '3000' }, env);
  const report = JSON.parse(initial.json);
  assert.equal(report.results[0].status, 'not_found');
  const candidate = { brand: 'VAG', article: '002', missing: ['левый'] };
  report.parts.push({ query: 'Фара', candidates: [], unconfirmed: [candidate], status: 'needs_confirmation' });
  const reply = worker({ action: 'quoteCandidate', json: JSON.stringify(report), partIndex: 1, itemKey: partKey(candidate),
    mode: 'account', suppliers: ['armtek'], emexLocationId: '99' }, env);
  const reviewed = JSON.parse(reply.json);
  assert.deepEqual(reviewed.results.map(r => [r.article, r.supplier, r.mode, r.status]), [
    ['001', 'emex', 'retail', 'not_found'], ['002', 'emex', 'retail', 'not_found']
  ]);
  assert.equal(reviewed.pricing.emexLocationId, '27');
  assert.doesNotMatch(reply.json, /fixture/);
});

test('Приложение сообщает об ошибках по-русски и не возвращает логины и пароли в статусе аккаунта', () => {
  const env = { ...process.env };
  for (const id of ['ARMTEK', 'AUTOTRADE', 'EMEX', 'AUTOPITER', 'GKNORD']) {
    env[`VINDEX_${id}_LOGIN`] = 'fixture-login';
    env[`VINDEX_${id}_PASSWORD`] = 'private fixture password';
  }
  const answer = worker({ action: 'accounts' }, env);
  assert.equal(answer.shops.length, 5);
  assert.ok(answer.shops.every(s => s.saved && s.external));
  assert.doesNotMatch(JSON.stringify(answer), /fixture/);
  const err = worker({ action: 'search', kind: 'vin', vin: '123', parts: ['Капот'], mode: 'retail', suppliers: ['armtek'] });
  assert.equal(err.type, 'error');
  assert.match(err.text, /VIN.*17/);
});

test('Выбор модификации использует показанный список без повторного запроса VIN', async () => {
  const cars = ['Модель 1', 'Модель 2'].map((name, i) => ({ brand: 'VW', name, catalog: 'TEST', vehicleid: i, ssd: 'context' + i }));
  let vinCalls = 0;
  const session = {
    async postJson() { vinCalls++; return cars; },
    async text(path) {
      assert.equal(new URL(path, 'https://emex.ru').searchParams.get('ssd'), 'context1');
      return '<script id="__NEXT_DATA__">{"props":{"initialState":{"parts":{"generalGroups":[]}}}}</script>';
    }
  };
  const r = await resolveVin('WVWZZZ00ZAA000001', ['фильтр'], { session, chooseVehicle(vehicles) {
    assert.deepEqual(vehicles.map(v => v.model), cars.map(c => c.name));
    return 2;
  } });
  assert.equal(vinCalls, 1);
  assert.equal(r.vehicle.model, 'Модель 2');
});
