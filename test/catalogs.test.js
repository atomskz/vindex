import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpSession } from '../src/http.js';
import { openArmtek } from '../src/catalogs/armtek.js';
import { openAutopiter } from '../src/catalogs/autopiter.js';
import { openAutotrade, parseTradeTable } from '../src/catalogs/autotrade.js';
import { openEmex } from '../src/catalogs/emex.js';
import { openGknord } from '../src/catalogs/gknord.js';

const part = { brand: 'VAG', article: '00-123', name: 'Фильтр' };
const account = { login: 'test-user', password: 'a<&b' };

test('Автопитер SOAP: экранирование при входе, cookie сессии, точный бренд, два склада и обработка нулевого остатка', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    assert.equal(url.origin, 'https://service.autopiter.ru');
    const action = opts.headers.get('SOAPAction').match(/\/(\w+)"$/)[1];
    calls.push(action);
    const headers = {};
    let response;
    if (action === 'Authorization') {
      assert.ok(opts.body.includes('<Password>a&lt;&amp;b</Password>'));
      assert.ok(opts.body.includes('<Save>false</Save>'));
      headers['Set-Cookie'] = 'AuthCoocies=fixture; Path=/v2; Secure; HttpOnly';
      response = 'true';
    } else {
      assert.equal(opts.headers.get('Cookie'), 'AuthCoocies=fixture');
      if (action === 'FindCatalog') {
        response = '<SearchCatalogModel><ArticleId>1</ArticleId><CatalogName>VAG</CatalogName><Number>00123</Number></SearchCatalogModel>'
          + '<SearchCatalogModel><ArticleId>2</ArticleId><CatalogName>OTHER</CatalogName><Number>00123</Number></SearchCatalogModel>';
      } else {
        assert.ok(opts.body.includes('<ArticleId>1</ArticleId>'));
        response = [0, 3].map(q => `<PriceSearchModel><Number>00123</Number><CatalogName>Vag</CatalogName>
          <NumberOfAvailable>${q}</NumberOfAvailable><Region>Тюмень</Region><SellerId>${q + 40}</SellerId>
          <SalePrice>100.51</SalePrice><CurrencyName>RUB</CurrencyName><NumberOfDaysSupply>2</NumberOfDaysSupply></PriceSearchModel>`).join('');
      }
    }
    return new Response(`<s:Envelope xmlns:s="urn:soap"><s:Body><${action}Response><${action}Result>${response}</${action}Result></${action}Response></s:Body></s:Envelope>`, { headers });
  };
  const client = await openAutopiter({ account, session: new HttpSession('https://service.autopiter.ru', { fetchImpl, intervalMs: 0 }) });
  const rows = await client.search(part);
  assert.deepEqual(calls, ['Authorization', 'FindCatalog', 'GetPriceId']);
  assert.deepEqual(rows.map(r => [r.quantity, r.availability, r.warehouse]), [[null, 'available', '40'], [3, 'available', '43']]);
});

test('Автопитер проверяет следующую страницу брендов и исключает заменители', async () => {
  const statePage = (data, links = '') => `<script>window['__INITIAL_STATE__'] = ${JSON.stringify(data)};</script>${links}`;
  const item = { brandName: 'Vag', article: '00123', brandUrl: 'VAG', articleId: 31 };
  const row = { catalogName: 'VAG', shortName: '00123', price: 180, quantity: 5, region: 'Уфа', storeId: '23', deliveryDays: 2 };
  const client = await openAutopiter({ session: { async text(path) {
    if (path === '/goods/00123') return statePage({ appraiseCatalogs: { total: 2, items: [{ ...item, brandName: 'OTHER' }] } }, '<a href="?page=2">2</a>');
    if (path === '/goods/00123?page=2') return statePage({ appraiseCatalogs: { total: 2, items: [item] } });
    assert.equal(path, '/goods/00123/vag/id31');
    return statePage({ appraiseProduct: { items: [row, { ...row, changeNumber: '01234' }, { ...row, catalogName: 'OTHER' }] } });
  } } });
  assert.deepEqual((await client.search(part)).map(r => [r.quantity, r.price, r.warehouse, r.location]), [[5, 180, '23', 'Уфа']]);
});

test('ARMTEK использует договор покупателя и его персональную цену', async () => {
  const client = await openArmtek({ account: { ...account, buyer: '000009', vkorg: '4000' }, env: {}, session: {
    async json(path, opts) {
      assert.match(path, /ws_search\/search/);
      assert.equal(opts.body.get('KUNNR_RG'), '000009');
      assert.equal(opts.body.get('QUERY_TYPE'), '1');
      assert.equal(opts.headers.authorization, `Basic ${Buffer.from('test-user:a<&b').toString('base64')}`);
      return { STATUS: 200, RESP: [{ BRAND: 'VAG', PIN: '00123', PRICE: '78.90', RCOST: '95', RVALUE: '0', WAERS: 'RUB', KEYZAK: 'S2', DLVDT: '20261210111500' }] };
    }
  } });
  const [row] = await client.search(part);
  assert.deepEqual([row.price, row.warehouse, row.delivery, row.availability], [78.9, 'S2', '2026-12-10 11:15', 'unavailable']);
});

test('Розничный поиск ARMTEK загружает дополнительные склады только для нужного бренда', async () => {
  const client = await openArmtek({ env: {}, session: { async postJson(path, body) {
    if (path.endsWith('/guest')) return { data: { accessToken: 'guest' } };
    if (path.endsWith('/all-suggestions')) {
      assert.deepEqual(body.keyzaks, ['A']);
      return { data: [{ KEYZAK: 'B', PRICES1: '95', RVALUE: 7 }] };
    }
    return { data: { articlesData: [
      { ARTID: 1, BRAND: 'VAG', PIN: '00123', SUGGESTIONS: [{ KEYZAK: 'A', PRICES1: '80', RVALUE: '2' }] },
      { ARTID: 2, BRAND: 'OTHER', PIN: '00123' }
    ] } };
  } } });
  assert.deepEqual((await client.search(part)).map(o => o.warehouse), ['A', 'B']);
});

test('Emex возвращает цену и количество для выбранного пункта выдачи и склада', async () => {
  let calls = 0;
  const client = await openEmex({ env: {}, session: { async json(path) {
    const location = new URL(path, 'https://emex.ru').searchParams.get('locationId');
    calls++;
    if (!location) return { searchResult: { points: { list: [{ locationId: 55 }] } } };
    assert.equal(location, '55');
    return { searchResult: { originals: [{ detailNum: '00123', make: 'VAG', offers: [{
      quantity: 4, price: { value: 71.2, symbol: '₽' }, displayPrice: { value: 72 },
      delivery: { value: 2, units: 'дня' }, data: { priceLogo: 'WH', locationName: 'ПВЗ', detailName: 'Фильтр' }
    }] }] } };
  } } });
  const [row] = await client.search(part);
  assert.equal(calls, 2);
  assert.deepEqual([row.quantity, row.price, row.currency, row.delivery, row.warehouse, row.location], [4, 72, 'RUB', '2 дня', 'WH', 'ПВЗ']);
  assert.match(row.url, /\/55$/);
});

test('Emex отмечает неполную выдачу и не включает условное количество под заказ в текущий остаток', async () => {
  const client = await openEmex({ env: { VINDEX_EMEX_LOCATION_ID: '55' }, session: { async json(path, opts) {
    assert.equal(opts.headers.Accept, 'application/json');
    assert.equal(opts.headers.Referer, 'https://emex.ru/products/00-123/VAG/55');
    return { searchResult: { originals: [{ detailNum: '00123', make: 'VAG', count: 15,
      offers: [{ isCustom: true, quantity: 1000, price: { value: 600, symbol: '₽' } }]
    }] } };
  } } });
  const result = await client.search(part);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.offers.map(o => [o.price, o.availability, o.quantity]), [[600, 'on_order', null]]);
});

test('Emex SOAP получает пространство имён из WSDL, передаёт учётные данные и отбирает запрошенный бренд', async () => {
  const client = await openEmex({ account, env: {}, session: { async text(path, opts) {
    if (path.endsWith('?WSDL')) return '<definitions targetNamespace="http://tempuri.org/"><operation name="FindDetailAdv4"/></definitions>';
    assert.ok(opts.body.includes('<password>a&lt;&amp;b</password>'));
    assert.equal(opts.headers.SOAPAction, '"http://tempuri.org/FindDetailAdv4"');
    return '<FindDetailAdv4Result><Details><SoapDetailItem><MakeName>VAG</MakeName><DetailNum>00123</DetailNum><ResultPrice>72</ResultPrice><Quantity>3</Quantity><PriceLogo>D1</PriceLogo></SoapDetailItem></Details></FindDetailAdv4Result>';
  } } });
  assert.equal((await client.search(part))[0].warehouse, 'D1');
});

test('ГК Норд проверяет вход при поиске и исключает аналоги из таблицы', async () => {
  let expired = false;
  const session = { async text(path, opts) {
    if (path === '/' && !opts) return '<form name="login" method="post"><input name="pass"></form>';
    if (opts) { assert.equal(opts.body.get('pass'), account.password); return '<script>var clientId = 42;</script>'; }
    return `<script>var clientId = ${expired ? 'null' : 42};</script><table>
      <tr data-is-request-article="1" data-current-brand-number="00123_VAG" data-output-price="130">
      <td class="resultAvailability">5</td><td class="resultDeadline">1 час</td></tr>
      <tr data-is-request-article="0" data-current-brand-number="AB90_OTHER" data-output-price="30"></tr></table>`;
  } };
  const client = await openGknord({ account, session });
  assert.deepEqual((await client.search(part)).map(r => [r.price, r.quantity, r.delivery]), [[130, 5, '1 час']]);
  expired = true;
  await assert.rejects(client.search(part), { code: 'auth' });
});

test('Автотрейд разделяет розничные остатки по адресам и исключает посторонние артикулы', async () => {
  const card = `<div class="product-info"><h2 class="product-info-title-block"><a href="/moscow/autopart/vag/00123">Фильтр</a></h2>
    <span class="brand-content">VAG</span><span class="article-content">00123</span><span class="cost">100</span>
    <div class="block-info-1"><div class="cell">В наличии 3 шт.</div></div></div>`;
  const warehouse = (id, label) => `<div class="address-panel" data-geo-id="${id}"><span class="block-label">${label}</span><span class="block-address">Склад ${id}</span></div>`;
  const client = await openAutotrade({ env: {}, session: { async text(path) {
    return path.includes('/find/') ? card + card.replace('>00123<', '>ST00123<') : card + warehouse(1, 'В наличии 3 шт.') + warehouse(2, 'Под заказ 1 дн.');
  } } });
  assert.deepEqual((await client.search(part)).map(r => [r.warehouse, r.quantity, r.availability]), [
    ['Склад 1', 3, 'available'], ['Склад 2', null, 'on_order']
  ]);
});

test('Автотрейд находит персональную цену в таблице по заголовку столбца', () => {
  const html = '<table><tr><th>Бренд</th><th>Артикул</th><th>Цена розничная</th><th>Склад</th><th>Ваша цена</th><th>Остаток</th></tr>'
    + '<tr><td>VAG</td><td>00123</td><td>120</td><td>N1</td><td>90,50 ₽</td><td>2 шт.</td></tr></table>';
  const r = parseTradeTable(html, part, 'https://sklad.autotrade.su/');
  assert.equal(r.recognized, true);
  assert.deepEqual(r.offers.map(o => [o.price, o.quantity, o.warehouse]), [[90.5, 2, 'N1']]);
});

test('Автотрейд переходит к выбранному бренду и исключает заменители на странице результатов', async () => {
  const path = '/moscow/find/00123';
  const choice = brand => `<tr class="item"><td class="article">00-123</td><th class="brand">${brand}</th>
    <td class="link"><a href="${path}/${brand.toLowerCase()}">Выбрать</a></td></tr>`;
  const calls = [];
  const client = await openAutotrade({ env: {}, session: { async text(url) {
    calls.push(url);
    if (url === path) return `<table class="table-duplicates">${choice('OTHER')}${choice('VAG')}</table>`;
    assert.equal(url, `${path}/vag`);
    return '<div class="product-info"><span class="brand-content">SAT</span><span class="article-content">ST00123</span></div>';
  } } });
  assert.deepEqual(await client.search(part), []);
  assert.deepEqual(await client.search({ ...part, brand: 'MISSING' }), []);
  assert.deepEqual(calls, [path, `${path}/vag`, path]);
});

test('При перенаправлении HTTP-сессия не передаёт учётные данные другому сайту', async () => {
  let calls = 0;
  const session = new HttpSession('https://supplier.example', { fetchImpl: async () => {
    calls++;
    return new Response(null, { status: 307, headers: { Location: 'https://elsewhere.example/login' } });
  } });
  await assert.rejects(session.text('/login', { method: 'POST', body: 'password=fixture' }), { code: 'redirect' });
  assert.equal(calls, 1);
});
