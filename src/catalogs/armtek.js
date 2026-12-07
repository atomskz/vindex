import { HttpSession } from '../http.js';
import { authError, offer, requireArray, samePart, schemaError, VindexError } from '../model.js';

const SITE = 'https://armtek.ru';
const searchUrl = article => `${SITE}/search?${new URLSearchParams({ text: article })}`;

function deliveryDate(raw) {
  if (!raw || /^0+$/.test(raw)) return null;
  return String(raw).replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)\d\d$/, '$1-$2-$3 $4:$5');
}

export async function openArmtek({ account, env, session = new HttpSession(account ? 'https://ws.armtek.ru' : SITE) }) {
  if (account) {
    const vkorg = env.VINDEX_ARMTEK_VKORG || account.vkorg;
    const buyer = env.VINDEX_ARMTEK_KUNNR_RG || account.buyer;
    if (!vkorg || !buyer) throw new VindexError('config', 'Для API ARMTEK задайте VKORG и KUNNR_RG через auth armtek или окружение.');
    const authorization = `Basic ${Buffer.from(`${account.login}:${account.password}`).toString('base64')}`;
    return { async search(part) {
      const reply = await session.json('/api/ws_search/search?format=json', {
        method: 'POST', headers: { authorization }, retryable: true,
        body: new URLSearchParams({ VKORG: vkorg, KUNNR_RG: buyer, PIN: part.article, BRAND: part.brand, QUERY_TYPE: '1' })
      });
      if ([401, 403].includes(Number(reply?.STATUS))) throw authError();
      if (!reply?.STATUS) throw schemaError();
      if (Number(reply.STATUS) !== 200 || reply.MESSAGES?.some(m => ['A', 'E'].includes(m.TYPE))) {
        throw new VindexError('provider', 'ARMTEK отклонил запрос. Проверьте VKORG, покупателя и права веб-сервиса.');
      }
      return requireArray(reply.RESP?.ARRAY ?? reply.RESP).filter(r => samePart(part, r.BRAND, r.PIN)).map(r => offer({
        name: r.NAME, price: r.PRICE, currency: r.WAERS ?? null, quantity: r.RVALUE, warehouse: r.KEYZAK || r.PARNR,
        delivery: deliveryDate(r.DLVDT), url: searchUrl(part.article)
      }));
    } };
  }

  const guest = await session.postJson('/rest/ru/auth-microservice/v1/guest', {});
  if (!guest?.data?.accessToken) throw schemaError();
  const headers = { Authorization: `Bearer ${guest.data.accessToken}` };
  const vkorg = env.VINDEX_ARMTEK_RETAIL_VKORG || '4000';
  const pickup = env.VINDEX_ARMTEK_VSTEL || 'ME86';
  const userInfo = { VKORG: vkorg, VSTELS_LIST: [pickup] };
  const searchApi = '/rest/ru/search-microservice/v1/search';
  function retailOffer(item, row) {
    return offer({
      name: row.NAME || item.NAME, price: row.PRICES1, currency: row.WAERS, quantity: row.RVALUE,
      warehouse: row.SNAME || row.KEYZAK, location: pickup, delivery: deliveryDate(row.DLVDT),
      url: item.ARTICLE_ALIAS ? `${SITE}/product/${encodeURIComponent(item.ARTICLE_ALIAS)}` : searchUrl(item.PIN)
    });
  }
  return { async search(part) {
    const query = part.article;
    let matches;
    for (let page = 1; page <= 5; page++) {
      const reply = await session.postJson(searchApi, {
        query, queryType: 1, page, filters: { text: query }, userInfo, ZZSIGN: 'S'
      }, headers, { retryable: true });
      matches = requireArray(reply?.data?.articlesData).filter(r => samePart(part, r.BRAND, r.PIN));
      if (matches.length) break;
      if (page >= (reply.data.pagination?.pageCount || 1)) return [];
    }
    if (!matches.length) return { status: 'partial', offers: [], message: 'Более пяти страниц совпадений; точный артикул на просмотренных страницах не найден.' };
    const offers = [];
    for (const item of matches) {
      const initial = requireArray(item.SUGGESTIONS);
      offers.push(...initial.map(r => retailOffer(item, r)));
      if (!initial.length) continue;
      try {
        const rest = await session.postJson(`${searchApi}/all-suggestions`, {
          artId: item.ARTID, userInfo, limitSuggestions: false, keyzaks: initial.map(r => r.KEYZAK)
        }, headers, { retryable: true });
        for (const row of requireArray(rest?.data)) offers.push(retailOffer(item, row));
      } catch (err) {
        if (!(err instanceof VindexError)) throw err;
        return { status: 'partial', offers, code: err.code, message: `Получена выдача ARMTEK без дополнительных складов. ${err.message}` };
      }
    }
    return offers;
  } };
}
