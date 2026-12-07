import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'cheerio';
import { HttpSession } from '../http.js';
import { authError, clean, key, offer, samePart, schemaError, VindexError } from '../model.js';

const RETAIL = 'https://autotrade.su';
const B2B = 'https://sklad.autotrade.su';

function stock(label) {
  const text = clean(label);
  if (/нет в наличии|не в наличии/i.test(text)) return { availability: 'unavailable', quantity: 0 };
  if (/в наличии/i.test(text)) return { availability: 'available', quantity: text.match(/(\d+(?:[.,]\d+)?)\s*шт/i)?.[1] };
  if (/под заказ/i.test(text)) return { availability: 'on_order', delivery: text.match(/\d+(?:\s*[-–]\s*\d+)?\s*(?:дн\.?|дней|дня|час[а-я]*)/i)?.[0] };
  return {};
}

async function retailCards(session, part, path, city) {
  let $ = load(await session.text(path));
  const chooser = $('.table-duplicates');
  if (chooser.length) {
    const items = chooser.find('tr.item');
    if (!items.length) throw schemaError();
    const selected = items.filter((_, el) => samePart(part, $(el).find('.brand').text(), $(el).find('.article').text()));
    if (!selected.length) return [];
    const href = selected.first().find('.link a[href]').attr('href');
    if (!href) throw schemaError();
    const url = new URL(href, RETAIL + path);
    if (url.origin !== RETAIL || !url.pathname.startsWith(`${path}/`)) throw schemaError();
    path = url.pathname + url.search;
    $ = load(await session.text(path));
  }
  const cards = $('.product-info');
  if (!cards.length && !/ничего не нашлось|не найден/i.test($('main, .content, h1').parent().text())) throw schemaError();
  return cards.toArray().filter(el => samePart(part, $(el).find('.brand-content').text(), $(el).find('.article-content').text()))
    .map(el => {
      const card = $(el);
      const href = card.find('.product-info-title-block a').attr('href');
      return {
        name: card.find('.product-info-title-block').text(), price: card.find('.cost').first().text(),
        ...stock(card.find('.block-info-1 .cell').first().text()),
        location: city, url: new URL(href || path, RETAIL).href
      };
    });
}

export function parseTradeTable(html, part, url) {
  const $ = load(html);
  const offers = [];
  let recognized = false;
  for (const table of $('table')) {
    const rows = $(table).find('tr').filter((_, r) => $(r).closest('table')[0] === table);
    const header = rows.toArray().find(el => /артикул|каталожный номер|код детали/i.test($(el).text()) && /цена/i.test($(el).text()));
    if (!header) continue;
    const headers = $(header).children('th,td').map((_, c) => clean($(c).text())).get();
    const index = re => headers.findIndex(h => re.test(h));
    const article = index(/артикул|каталожный номер|код детали/i);
    const brand = index(/бренд|производитель|марка/i);
    let price = index(/ваша цена|оптовая цена|цена клиента/i);
    if (price < 0) price = index(/^(?:цена|стоимость)\s*(?:[,(/]?\s*(?:руб\.?|₽|RUB|за шт\.?)\s*\)?)?$/i);
    if ([article, brand, price].includes(-1)) continue;
    recognized = true;
    const name = index(/наименование|описание/i);
    const qty = index(/остаток|наличие|кол-?во|количество/i);
    const wh = index(/склад|филиал/i);
    const delivery = index(/срок|доставка|поставка/i);
    const carried = new Map();
    for (const el of rows.toArray().slice(rows.index(header) + 1)) {
      const cells = [];
      for (const [col, span] of carried) {
        cells[col] = span.cell;
        if (--span.left <= 0) carried.delete(col);
      }
      let col = 0;
      for (const td of $(el).children('td')) {
        while (cells[col]) col++;
        const cell = $(td);
        const rowspan = Number(cell.attr('rowspan')) || 1;
        if (rowspan > 1) carried.set(col, { cell, left: rowspan - 1 });
        cells[col] = cell;
        col += Number(cell.attr('colspan')) || 1;
      }
      const value = i => clean(cells[i]?.text());
      if (brand === article) {
        // Некоторые представления выводят бренд и артикул в одной ячейке.
        const fields = cells[brand]?.find('*').toArray().map(e => key($(e).text())) ?? [];
        if (!fields.includes(key(part.brand)) || !fields.includes(key(part.article))) continue;
      } else if (!samePart(part, value(brand), value(article))) continue;
      if (!cells[price]) continue;
      const label = value(qty);
      offers.push(offer({
        name: value(name), price: value(price).replace(/(?:₽|руб\.?|р\.)/gi, '').trim(),
        warehouse: value(wh), delivery: value(delivery), quantity: label.replace(/\s*шт\.?$/i, ''),
        ...stock(label), url
      }));
    }
  }
  return { recognized, offers };
}

function browserChannel(env) {
  if (env.VINDEX_BROWSER_CHANNEL) return env.VINDEX_BROWSER_CHANNEL;
  if (process.platform === 'win32') {
    const dirs = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    if (dirs.some(dir => existsSync(join(dir, 'Microsoft/Edge/Application/msedge.exe')))) return 'msedge';
    if (dirs.some(dir => existsSync(join(dir, 'Google/Chrome/Application/chrome.exe')))) return 'chrome';
  }
  return undefined;
}

async function openTradeCabinet(account, env) {
  const { chromium } = await import('playwright-core');
  let browser;
  try { browser = await chromium.launch({ channel: browserChannel(env), chromiumSandbox: true }); }
  catch { throw new VindexError('browser', 'Для кабинета Автотрейда нужен Edge/Chrome либо Chromium: npx playwright-core install chromium.'); }
  const isLoggedIn = () => [...document.querySelectorAll('input#user_email')].some(e => e.value.trim())
    || Boolean(document.querySelector('a[href*="logout"], a[href*="logoff"]'));
  try {
    const page = await browser.newPage({ locale: 'ru-RU' });
    page.setDefaultTimeout(18000);
    await page.goto(`${B2B}/login/`, { waitUntil: 'domcontentloaded' });
    if (new URL(page.url()).origin !== B2B) throw authError();
    await page.locator('#log_u').fill(account.login);
    await page.locator('#log_p').fill(account.password);
    if (await page.locator('#iRemember').isChecked()) await page.locator('#iRemember').uncheck();
    await page.locator('#formLF [type=submit]').click();
    try { await page.waitForFunction(isLoggedIn); } catch { throw authError(); }
    return {
      close: () => browser.close(),
      async search(part) {
        await page.goto(B2B, { waitUntil: 'domcontentloaded' });
        if (new URL(page.url()).origin !== B2B || !await page.evaluate(isLoggedIn)) throw authError();
        const search = page.locator([
          'input[placeholder*="артикул" i]:visible', 'input[placeholder*="поиск" i]:visible',
          'input[type=search]:visible', 'input[name=q]:visible', 'input[name=search]:visible'
        ].join(',')).first();
        try {
          if (!await search.isVisible()) {
            const link = page.getByRole('link', { name: /^(поиск|поиск товаров|поиск по артикулу)$/i }).first();
            if (await link.isVisible()) await link.click();
          }
          await search.fill(part.article);
          await search.press('Enter');
          await page.waitForFunction(() => /ничего не найдено|ничего не нашлось|поиск не дал результатов|артикула нет в ассортименте/i.test(document.body.innerText)
            || [...document.querySelectorAll('table')].some(t => {
              const rows = [...t.rows];
              return rows.some(r => /артикул|каталожный номер|код детали/i.test(r.innerText) && /цена/i.test(r.innerText))
                && rows.some(r => r.querySelectorAll('td').length >= 2 && /\d/.test(r.innerText));
            }));
        } catch { throw new VindexError('response', 'Кабинет Автотрейда не показал таблицу результатов поиска.'); }
        if (new URL(page.url()).origin !== B2B || !await page.evaluate(isLoggedIn)) throw authError();
        const { recognized, offers } = parseTradeTable(await page.content(), part, B2B);
        if (offers.length || recognized) return offers;
        if (/ничего не найдено|ничего не нашлось|поиск не дал результатов|артикула нет в ассортименте/i.test(await page.locator('body').innerText())) return [];
        throw schemaError();
      }
    };
  } catch (err) {
    await browser.close();
    if (err instanceof VindexError) throw err;
    throw new VindexError('browser', 'Не удалось открыть форму входа кабинета Автотрейда.');
  }
}

export async function openAutotrade({ account, env, session = new HttpSession(RETAIL) }) {
  if (account) return openTradeCabinet(account, env);
  const city = env.VINDEX_AUTOTRADE_CITY || 'moscow';
  if (!/^[a-z0-9-]+$/.test(city)) throw new VindexError('config', 'Укажите город Автотрейда как в адресе сайта, например moscow.');
  return { async search(part) {
    const path = `/${city}/find/${encodeURIComponent(key(part.article).toLowerCase())}`;
    const cards = await retailCards(session, part, path, city);
    const offers = [];
    for (const card of cards) {
      if (card.availability === 'available' && new URL(card.url).pathname.includes('/autopart/')) {
        const $ = load(await session.text(card.url));
        if (!samePart(part, $('.product-info .brand-content').first().text(), $('.product-info .article-content').first().text())) throw schemaError();
        const addresses = $('.address-panel[data-geo-id]');
        if (addresses.length) {
          for (const address of addresses) offers.push(offer({
            ...card, quantity: null, availability: 'unknown', ...stock($(address).find('.block-label').text()),
            warehouse: $(address).find('.block-address').text()
          }));
          continue;
        }
      }
      offers.push(offer(card));
    }
    return offers;
  } };
}
