import { setTimeout as delay } from 'node:timers/promises';
import { load } from 'cheerio';
import { HttpSession } from '../http.js';
import { authError, clean, errorInfo, key, offer, samePart, schemaError } from '../model.js';

const SITE = 'https://gknord.ru';
const signedIn = html => /\bvar\s+clientId\s*=\s*['"]?[1-9]\d*['"]?\s*;/.test(html);

function parsePage(html, part, url) {
  const $ = load(html);
  const rows = $('tr[data-is-request-article="1"]');
  const pending = $('script[src*="search.results.asynchronous"]').length > 0;
  const offers = [];
  let name = part.name;
  for (const element of rows) {
    const row = $(element);
    const id = row.attr('data-current-brand-number') || '';
    const separator = id.indexOf('_');
    if (separator < 0 || !samePart(part, id.slice(separator + 1), id.slice(0, separator))) continue;
    name = clean(row.find('.resultDescription').text()) || name;
    const label = clean(row.find('.resultAvailability').text());
    const quantity = [label.replace(/\s*шт\.?$/i, ''), row.attr('data-availability')]
      .find(value => /^[><]?\s*\d+(?:[.,]\d+)?\+?$/.test(value));
    let availability;
    if (row.find('.resultPrice.noavail').length || /нет в наличии/i.test(label)) availability = 'unavailable';
    else if (/заказ/i.test(label)) availability = 'on_order';
    else if (/есть|в наличии/i.test(label)) availability = 'available';
    offers.push(offer({
      name, price: row.attr('data-output-price'), quantity: availability === 'on_order' ? null : quantity, availability,
      warehouse: row.find('.resultWarehouse, .resultDistributor').first().text(),
      delivery: row.find('.resultDeadline').text(), url
    }));
  }
  if (!rows.length && !$('#searchResultsHtml, #tplData, .searchResultsMainHeader').length
      && !/не найден|ничего не нашлось/i.test($('.baseContent').text())) throw schemaError();
  return { offers, pending, params: $('#tplData').attr() };
}

async function externalStocks(initial, part, path, session, statusSession) {
  const p = initial.params;
  if (!p?.searchbrand || !p.searchnumber || !p.resellerid) throw schemaError();
  // Та же операция ожидания, что у витрины ABCP. Идентификаторы берём
  // исключительно со страницы текущей сессии, cookies на CDN не передаём.
  const query = new URLSearchParams({
    searchBrand: p.searchbrand, searchNumber: p.searchnumber, resellerId: p.resellerid,
    customerIdForSearch: p.customeridforsearch, customerIdForPrice: p.customeridforprice,
    guestOfficeId: p.guestofficeid, withOutAnalogs: p.withoutanalogs, callback: 'vindexResult'
  });
  for (const ms of [800, 1500, 2500, 4000, 5000]) {
    await delay(ms);
    const text = await statusSession.text(`/j/search/check.async.search.results.php?${query}`);
    // В JSONP ABCP ключи могут быть без кавычек: {result:0,...}.
    // Разбираем только код состояния, не исполняя присланный JavaScript.
    const stateMatch = text.trim().match(/^(?:\/\*\*\/\s*)?(?:vindexResult\s*\(\s*)?\{\s*["']?result["']?\s*:\s*["']?([012])["']?\s*[,}]/);
    if (!stateMatch) throw schemaError();
    const state = Number(stateMatch[1]);
    if (state === 2) return initial.offers;
    if (state !== 1) continue;
    query.delete('callback');
    query.delete('guestOfficeId');
    query.set('action', 'getAsyncSearchResults');
    query.set('currentUrl', path);
    const attributes = {
      enc: 'isenablemasknumber', selectLinkName: 'sortselectlinkname', selectSortDirection: 'sortselectsortdirection',
      asyncKey: 'data-async-key', psearchid: 'psearchid'
    };
    for (const [field, attr] of Object.entries(attributes)) if (p[attr]) query.set(field, p[attr]);
    if (p.disablefiltering === '1') query.set('disableFiltering', '1');
    const result = await session.json(`${path}?${query}`);
    if (typeof result?.html !== 'string') throw schemaError();
    return parsePage(result.html, part, `${SITE}${path}`).offers;
  }
  return {
    status: 'partial', offers: initial.offers.filter(o => o.availability !== 'unavailable'),
    message: 'ГК Норд ещё опрашивает внешние склады. Получены только уже опубликованные предложения.'
  };
}

export async function openGknord({ account, session = new HttpSession(SITE), statusSession = new HttpSession('https://acdn.abcp.ru') }) {
  if (account) {
    const $ = load(await session.text('/'));
    const form = $('form[name="login"]');
    if (!form.find('[name="pass"]').length) throw schemaError();
    const body = new URLSearchParams({ login: account.login, pass: account.password, go: 'Вход' });
    for (const el of form.find('input[type="hidden"][name]')) body.set($(el).attr('name'), $(el).val());
    const html = await session.text(form.attr('action') || '/', { method: 'POST', body });
    if (!signedIn(html)) throw authError();
  }
  return { async search(part) {
    const path = `/search/${encodeURIComponent(part.brand)}/${encodeURIComponent(key(part.article))}`;
    const html = await session.text(path);
    if (account && !signedIn(html)) throw authError();
    const result = parsePage(html, part, `${SITE}${path}`);
    if (!result.pending) return result.offers;
    try { return await externalStocks(result, part, path, session, statusSession); }
    catch (err) {
      const local = result.offers.filter(o => o.availability !== 'unavailable');
      if (!local.length) throw err;
      const { code, message } = errorInfo(err);
      return { status: 'partial', offers: local, code, message: `Внешние склады не ответили. ${message}` };
    }
  } };
}
