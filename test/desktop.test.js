import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { desktopView } from '../src/desktop-view.js';
import { quoteResolution } from '../src/search.js';
import { offer } from '../src/model.js';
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
  assert.match(view.parts[1].items[0].detail, /верхний/);
  assert.match(worker({ action: 'csv', json: JSON.stringify(r) }).text, /^\uFEFF"VIN";"Запрос"/);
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
