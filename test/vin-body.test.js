import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveVin } from '../src/vin.js';
import { collect } from '../src/search.js';
import { csvReport, tableReport } from '../src/output.js';
import { offer, VindexError } from '../src/model.js';

const vin = 'WVWZZZ00ZAA000001';
const queries = ['Бампер передний', 'Усилитель бампера верхний', 'Замок капота', 'Капот', 'Крыло переднее левое',
  'Панель передняя («телевизор»)', 'Решётка радиатора', 'Крепление бампера левое', 'Петля капота левая',
  'Петля капота правая', 'Фара левая LED рефлекторная'];
const row = (oem, name, note = '') => ({ oem, name, note });
const pair = (code, ...unitDetails) => ({ name: unitDetails[0].name, areas: [{ code }], oem: '', unitDetails });
const diagrams = [
  ['front', 'Бампер', [
    row('COVER-F', 'Облицовка бампера грунтован.', 'Облицовка бампера;передн.грунтован.'),
    row('BEAM', 'Брус безопасности', 'Брус безопасности;передн.Бампер'),
    row('LOWER', 'Усилитель бампера;нижн.'), row('SPOILER', 'Кронштейн спойлера;лев.'),
    pair('14', row('GUIDE-L', 'Направляющий профиль;лев.'), row('GUIDE-R', 'Направляющий профиль;прав.'))
  ]],
  ['rear', 'Бампер', [row('COVER-R', 'Облицовка бампера', 'Облицовка бампера;задн.'), row('REAR-L', 'Направляющий профиль;лев.')]],
  ['hood', 'Капот', [
    row('HOOD', 'Капот'), row('LATCH', 'Нижняя часть замка крышки', 'Нижняя часть замка крышки;;PR:7AA'),
    row('CABLE', 'Трос замка капота'), row('LINER', 'Шумоизоляция капота'),
    pair('2', row('HINGE-R', 'Петля;прав.'), row('HINGE-L', 'Петля;лев.')),
    { ...row('EXCLUDED', 'Капот'), match: false }
  ]],
  ['wing', 'Крыло', [pair('1', row('WING-L', 'Крыло;слева спередиD >> - 24.08.2020'), row('WING-R', 'Крыло;справа спереди')),
    row('WING-BRACKET', 'Кронштейн крыла;слева спереди')]],
  ['support', 'Передняя несущая панель с креплением для радиатора ОЖ', [row('SUPPORT', 'Стенка передняя'), row('STAY', 'Распорка перед. несущей панели')]],
  ['dashboard', 'Передняя панель', [row('DASH', 'Панель передняя')]],
  ['grille', 'Решётка радиатора', [row('GRILLE-1', 'Решётка радиатора', 'PR:2JB'), row('GRILLE-2', 'Решётка радиатора', 'PR:7X2')]],
  ['light', 'Фара, светодиодная', [pair('1', row('LED-L', 'Фара, светодиодная;лев.'), row('LED-R', 'Фара, светодиодная;прав.')),
    row('BULB', 'Лампа фары;лев.'), row('LENS', 'Фара линзованная LED;лев.')]]
];

function epc(failUnit) {
  const calls = { categories: [], units: [] };
  const session = {
    async postJson(path, data) {
      assert.equal(path, '/api/parts/vin');
      return [{ brand: 'VW', name: 'Test', catalog: 'TEST', vehicleid: '0', ssd: `vehicle-${data.vin}` }];
    },
    async text(path) {
      const { pathname, searchParams: p } = new URL(path, 'https://emex.ru');
      const unitId = p.get('unitId');
      let parts;
      if (pathname.endsWith('/unit')) {
        assert.equal(p.get('ssd'), `context-${unitId}`);
        calls.units.push(unitId);
        if (unitId === failUnit) throw new VindexError('rate_limit', 'HTTP 429');
        parts = { currentUnit: { unit: { unitid: unitId }, unitDetails: diagrams.find(([id]) => id === unitId)[2] } };
      } else if (p.has('categoryId')) {
        const category = p.get('categoryId');
        assert.equal(p.get('ssd'), `vehicle-${p.get('vin')}`);
        calls.categories.push(category);
        parts = { currentGroupItems: diagrams.filter(([id]) => (id === 'light') === (category === 'electric'))
          .map(([unitid, name]) => ({ name, code: unitid, unitid, ssd: `context-${unitid}` })) };
      } else {
        parts = { vehicleInfo: { makeName: 'VAG' }, manufacturerGroups: [
          { categoryid: 'body', name: 'Кузов' }, { categoryid: 'electric', name: 'Электрооборудование' }
        ], generalGroups: Array.from({ length: 14 }, (_, i) => ({ name: 'Крепление фары', quickgroupid: i, searchable: true })) };
      }
      return `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { initialState: { parts } } } })}</script>`;
    }
  };
  return { calls, session };
}

test('Для одиннадцати кузовных позиций учитываются VIN-схемы, стороны и примечания', async () => {
  const { calls, session } = epc();
  const report = await resolveVin(vin, queries, { session });
  assert.deepEqual(report.parts.map(p => p.candidates.map(c => c.article)), [
    ['COVER-F'], [], ['LATCH'], ['HOOD'], ['WING-L'], ['SUPPORT'], ['GRILLE-1', 'GRILLE-2'],
    ['GUIDE-L'], ['HINGE-L'], ['HINGE-R'], []
  ]);
  assert.deepEqual(calls.categories, ['body', 'electric']);
  assert.deepEqual(calls.units, ['front', 'rear', 'hood', 'wing', 'support', 'grille', 'light']);
  assert.equal(report.parts[8].candidates[0].position, '2');
  assert.match(report.parts[2].candidates[0].note, /PR:7AA/);
  const pending = report.parts.filter(p => p.status === 'needs_confirmation');
  assert.deepEqual(pending.map(p => p.unconfirmed.map(c => [c.article, c.missing])), [
    [['BEAM', ['верхний']]], [['LED-L', ['рефлекторная оптика']]]
  ]);
  const quoted = [];
  const prices = await collect(report, { suppliers: ['armtek'], connection: async () => ({
    mode: 'retail', open: () => ({ search(part) { quoted.push(part.article); return []; } })
  }) });
  assert.equal(quoted.length, 10);
  assert.ok(!quoted.includes('BEAM') && !quoted.includes('LED-L'));
  assert.match(tableReport(prices), /Для сверки: VAG LED-L.*поз\. 1.*рефлекторная оптика/);
  assert.match(csvReport(prices), /"LED-L";"";"";"needs_confirmation"/);
});

test('Явное указание заднего бампера важнее контекста списка; без контекста ищутся оба бампера', async () => {
  const a = await resolveVin(vin, ['Передний бампер', 'Крепление заднего бампера левое'], epc());
  assert.deepEqual(a.parts[1].candidates.map(c => c.article), ['REAR-L']);
  const b = await resolveVin(vin, ['Крепление бампера левое'], epc());
  assert.deepEqual(b.parts[0].candidates.map(c => c.article), ['GUIDE-L', 'REAR-L']);
});

test('В смешанной быстрой группе решётка и передняя панель не попадают в результаты для бампера', async () => {
  const groups = [{ name: 'Кузов', detailGroups: [
    { name: 'Автомобиль, передняя часть', detailGroups: [{ name: 'Бампер / составляющие', quickgroupid: 'bumper', searchable: true }] },
    { name: 'Детали кузова/крыло/бампер', detailGroups: [{ name: 'Передняя решетка / обшивка', quickgroupid: 'trim', searchable: true }] }
  ] }];
  const visited = [];
  const session = {
    async postJson(path, data) {
      if (path === '/api/parts/vin') return [{ brand: 'VAG', catalog: 'TEST', vehicleid: '0', ssd: 'vin-context' }];
      visited.push(data.groupId);
      return [{ name: 'Облицовка', detailsMatch: [
        { oem: 'COVER', detailname: 'Облицовка бампера;передн.', match: true },
        { oem: 'GRILLE', detailname: 'Решётка радиатора', match: true },
        { oem: 'SUPPORT', detailname: 'Стенка передняя', match: true }
      ] }];
    },
    async text() {
      return `<script id="__NEXT_DATA__">${JSON.stringify({ props: { initialState: { parts: { generalGroups: groups } } } })}</script>`;
    }
  };
  const r = await resolveVin(vin, ['Передний бампер', 'Решётка радиатора', 'Панель передняя («телевизор»)'], { session });
  assert.deepEqual(r.parts.map(p => p.candidates.map(c => c.article)), [['COVER'], ['GRILLE'], ['SUPPORT']]);
  assert.deepEqual(visited, ['bumper', 'trim']);
});

test('Ошибка одной схемы сохраняет найденные номера и не мешает использовать схемы из кэша', async () => {
  const { session, calls } = epc('rear');
  const r = await resolveVin(vin, ['Бампер', 'Петля капота правая', 'Крепление бампера левое'], { session });
  assert.deepEqual(r.parts.map(p => p.status), ['partial', 'found', 'partial']);
  assert.deepEqual(r.parts.map(p => p.candidates[0].article), ['COVER-F', 'HINGE-R', 'GUIDE-L']);
  assert.equal(r.parts[0].code, 'rate_limit');
  assert.deepEqual(calls.units, ['front', 'rear', 'hood']);
});

test('После сбоя кэш схем разделяет VIN и повторно загружает устаревшие позиции', async t => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'vindex-epc-test-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const a = epc('rear');
  await resolveVin(vin, ['Бампер'], { session: a.session, cacheDir });
  const b = epc();
  const r = await resolveVin(vin, ['Бампер'], { session: b.session, cacheDir });
  assert.deepEqual(b.calls.units, ['rear']);
  assert.deepEqual(r.parts[0].candidates.map(c => c.article), ['COVER-F', 'COVER-R']);
  const c = epc();
  await resolveVin('WVWZZZ00ZAA000002', ['Бампер'], { session: c.session, cacheDir });
  assert.deepEqual(c.calls.units, ['front', 'rear']);
  for (const name of await readdir(cacheDir)) {
    const file = join(cacheDir, name);
    const text = await readFile(file, 'utf8');
    assert.ok(!text.includes(vin) && !text.includes('context-front'));
    await writeFile(file, JSON.stringify({ ...JSON.parse(text), expires: 0 }));
  }
  const d = epc();
  await resolveVin(vin, ['Бампер'], { session: d.session, cacheDir });
  assert.deepEqual(d.calls.units, ['front', 'rear']);
});

test('Текстовая отметка наличия не превращается в количество штук', () => {
  const o = offer({ quantity: 'ЕСТЬ', price: '45' });
  assert.equal(o.availability, 'available');
  assert.equal(o.quantity, null);
});
