import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveVin } from '../src/vin.js';
import { collect } from '../src/search.js';
import { csvReport, tableReport } from '../src/output.js';
import { offer, VindexError, vinNumber } from '../src/model.js';
import { readAccount } from '../src/credentials.js';

const vin = 'WAUZZZ4M6JD010702';
const car = { brand: 'AUDI', name: 'Q7', catalog: 'AU', vehicleid: '0', ssd: 'vin-context' };
const leaf = (name, id) => ({ name, quickgroupid: id, searchable: true, detailGroups: [] });

function epc(cars = [car]) {
  const calls = [];
  return {
    calls,
    async postJson(path, data) {
      calls.push({ path, data });
      if (path === '/api/parts/vin') return cars;
      assert.equal(data.ssd, 'vin-context');
      assert.equal(data.vehicleId, '0');
      assert.equal(data.groupId, 'oil');
      return [{ name: 'Система смазки', detailsMatch: [
        { oem: '00-123', detailname: 'Фильтрующий элемент', match: true },
        { oem: '00123', detailname: 'Та же деталь', match: true },
        { oem: '222', detailname: 'Прочее', match: false }
      ], detailsNonMatch: [{ oem: '999', detailname: 'Болт' }] }];
    },
    async text(path) {
      const url = new URL(path, 'https://emex.ru');
      assert.equal(url.searchParams.get('vin'), vin);
      assert.equal(url.searchParams.get('ssd'), 'vin-context');
      const parts = { vehicleInfo: { makeName: 'VAG' }, generalGroups: [
        leaf('Масляный фильтр', 'oil'), leaf('Корпус масляного фильтра / прокладка', 'housing')
      ] };
      return `<script id="__NEXT_DATA__">${JSON.stringify({ props: {
        pageProps: { initialState: JSON.stringify({ parts }) }
      } })}</script>`;
    }
  };
}

test('Подбор по VIN возвращает номера из нужной группы и не повторяет поиск для одинаковых названий', async () => {
  const session = epc();
  const report = await resolveVin(vin.toLowerCase(), ['фильтр масляный', 'масляный фильтр', 'фонарь'], { session });
  assert.equal(report.vin, vin);
  assert.deepEqual(report.parts.map(p => p.status), ['found', 'found', 'not_found']);
  assert.deepEqual(report.parts[0].candidates, [{ brand: 'VAG', article: '00-123', name: 'Фильтрующий элемент', group: 'Масляный фильтр' }]);
  assert.equal(session.calls.length, 2);
  let quoteCount = 0;
  const result = await collect(report, { suppliers: ['armtek'], connection: async () => ({
    mode: 'retail', open: () => ({ async search() { quoteCount++; return []; } })
  }) });
  assert.equal(quoteCount, 1);
  assert.equal(result.results[0].status, 'not_found');
});

test('При неоднозначном VIN требуется выбор; неверный VIN отклоняется до обращения к каталогу', async () => {
  const session = epc([car, { ...car, engine: 'другой' }]);
  await assert.rejects(resolveVin(vin, ['фильтр'], { session }), { code: 'ambiguous_vehicle' });
  assert.equal((await resolveVin(vin, ['масляный фильтр'], { session, selected: 2 })).vehicle.engine, 'другой');
  await assert.rejects(resolveVin(vin, ['фильтр'], { session, selected: 3 }), { code: 'input' });
  for (const invalid of ['short', vin.replace('W', 'I'), vin.replace('W', 'О'), 'ß' + vin.slice(2)]) {
    assert.throws(() => vinNumber(invalid), { code: 'input' });
  }
});

test('Если на схеме обе стороны, цены запрашиваются только для указанной стороны', async () => {
  const session = epc();
  session.postJson = async path => path.endsWith('/vin') ? [car] : [{
    name: 'Левый и правый', detailsMatch: [
      { oem: 'L1', detailname: 'Левый фильтр' }, { oem: 'R1', detailname: 'Правый фильтр' }, { oem: 'M1', detailname: 'Фильтр' }
    ]
  }];
  const report = await resolveVin(vin, ['левый масляный фильтр', 'передний масляный фильтр'], { session });
  assert.deepEqual(report.parts[0].candidates.map(c => c.article), ['L1']);
  assert.equal(report.parts[1].status, 'needs_confirmation');
  assert.deepEqual(report.parts[1].candidates, []);
});

test('В отчёте различаются ошибка входа в кабинет и успешный розничный поиск', async () => {
  const resolution = await resolveVin(vin, ['масляный фильтр'], { session: epc() });
  const opened = [];
  const report = await collect(resolution, { suppliers: ['emex', 'armtek'], connection: async id => ({
    mode: id === 'emex' ? 'account' : 'retail',
    open() {
      opened.push(id);
      if (id === 'emex') throw new VindexError('auth', 'Вход отклонён.');
      return { async search() { return [offer({ price: '1 234,50', quantity: '>20', name: '=BAD;"quote"', url: 'https://armtek.ru/' })]; } };
    }
  }) });
  assert.deepEqual(opened.sort(), ['armtek', 'emex']);
  assert.equal(report.results[0].mode, 'account');
  assert.equal(report.results[0].code, 'auth');
  assert.equal(report.results[0].offers.length, 0);
  assert.equal(report.results[1].offers[0].price, 1234.5);
  assert.equal(report.results[1].offers[0].availability, 'available');
  const csv = csvReport(report);
  assert.match(csv, /"кабинет";"error"/);
  assert.match(csv, /"'\=BAD;""quote"""/);
  assert.ok(csv.includes('"00-123"'));
});

test('Неполные учётные данные не приводят к подмене персональных цен розничными', async () => {
  await assert.rejects(readAccount('emex', { VINDEX_EMEX_LOGIN: 'client' }), { code: 'config' });
  assert.deepEqual(await readAccount('emex', { VINDEX_EMEX_LOGIN: 'client', VINDEX_EMEX_PASSWORD: ' test ' }), { login: 'client', password: ' test ' });
});

test('Минимальные цены считаются отдельно по валютам и только среди предложений в наличии', () => {
  const candidate = { brand: 'VAG', article: '00123' };
  const row = (supplier, offers) => ({ ...candidate, supplier, mode: 'retail', status: 'ok', offers: offers.map(offer) });
  const results = [
    row('armtek', [{ price: 20, currency: 'RUB', availability: 'on_order' }, { price: 220, currency: 'RUB', quantity: 1 }]),
    row('emex', [{ price: 190, currency: 'RUB', quantity: 2 }, { price: 7, currency: 'EUR', quantity: 3 }])
  ];
  const text = tableReport({ parts: [{ query: 'Фильтр', candidates: [candidate] }], results });
  const summary = text.split('\n').filter(line => line.includes('Минимум'));
  assert.equal(summary.length, 2);
  assert.match(summary[0], /190 RUB · Emex \(розница\)/);
  assert.match(summary[1], /7 EUR/);
});
