import { load } from 'cheerio';
import { HttpSession, soap } from '../http.js';
import { authError, key, offer, requireArray, samePart, schemaError } from '../model.js';

const SITE = 'https://autopiter.ru';
const goodsPath = article => `/goods/${encodeURIComponent(key(article).toLowerCase())}`;

function state(html) {
  const match = html.match(/window\[['"]__INITIAL_STATE__['"]\]\s*=\s*(.+?);?\s*<\/script>/s);
  if (!match) throw schemaError();
  try { return JSON.parse(match[1]); } catch { throw schemaError(); }
}

function retailOffers(rows, part, path) {
  return rows.filter(r => samePart(part, r.catalogName, r.shortName) && !r.changeNumber).map(r => offer({
    name: r.name, price: r.price, quantity: r.quantity, warehouse: r.storeId || r.priceId,
    location: r.region, delivery: r.deliveryDays != null ? `${r.deliveryDays} дн.` : r.deliveryDate,
    url: `${SITE}${path}`
  }));
}

function nextCatalogPage(html, path, number) {
  const $ = load(html);
  for (const el of $('a[href], link[rel="next"]')) {
    const link = $(el);
    if (link.attr('rel') !== 'next' && link.text().trim() !== String(number)) continue;
    const url = new URL(link.attr('href'), `${SITE}${path}`);
    if (url.origin === SITE && (url.pathname === path || url.pathname.startsWith(path + '/'))) {
      return url.pathname + url.search;
    }
  }
  return null;
}

export async function openAutopiter({ account, session = new HttpSession(account ? 'https://service.autopiter.ru' : SITE) }) {
  if (account) {
    const call = (method, params) => soap(session, '/v2/Price', 'http://www.autopiter.ru/', method, params);
    const auth = await call('Authorization', { UserID: account.login, Password: account.password, Save: false });
    if (auth.text !== 'true') throw authError();
    return { async search(part) {
      const catalogs = await call('FindCatalog', { Number: part.article });
      const items = catalogs.rowsWith('Number').filter(r => samePart(part, r.CatalogName, r.Number));
      const offers = [];
      for (const id of new Set(items.map(item => item.ArticleId))) {
        const prices = await call('GetPriceId', { ArticleId: id, SearchCross: 0, MinSalesRating: 0, MinRealTimeInProc: 0 });
        for (const row of prices.rowsWith('Number')) {
          if (row.NumberChange || !samePart(part, row.CatalogName, row.Number)) continue;
          // По контракту GetPriceId 0/null означает «есть, количество неизвестно».
          offers.push(offer({
            name: row.Name, price: row.SalePrice, currency: row.CurrencyName || 'RUB',
            quantity: Number(row.NumberOfAvailable) > 0 ? row.NumberOfAvailable : null,
            availability: 'available', warehouse: row.SellerId, location: row.Region,
            delivery: row.NumberOfDaysSupply ? `${row.NumberOfDaysSupply} дн.` : row.DeliveryDate,
            url: `${SITE}${goodsPath(part.article)}`
          }));
        }
      }
      return offers;
    } };
  }

  return { async search(part) {
    const path = goodsPath(part.article);
    let pagePath = path;
    let seen = 0;
    for (let page = 1; page <= 5; page++) {
      const html = await session.text(pagePath);
      const result = state(html);
      if (result.appraiseProduct?.items?.length) return retailOffers(result.appraiseProduct.items, part, pagePath);
      const items = requireArray(result.appraiseCatalogs?.items);
      const item = items.find(r => samePart(part, r.brandName, r.article));
      if (item) {
        if (!item.brandUrl || !item.articleId) throw schemaError();
        const itemPath = `${path}/${encodeURIComponent(item.brandUrl.toLowerCase())}/id${encodeURIComponent(item.articleId)}`;
        const prices = state(await session.text(itemPath));
        return retailOffers(requireArray(prices.appraiseProduct?.items), part, itemPath);
      }
      seen += items.length;
      if (!items.length || seen >= result.appraiseCatalogs.total) return [];
      pagePath = nextCatalogPage(html, path, page + 1);
      if (!pagePath) {
        if (!(result.appraiseCatalogs.total > seen)) return [];
        return { status: 'partial', offers: [], message: 'Автопитер показал не все марки и не вернул ссылку на следующую страницу.' };
      }
    }
    return { status: 'partial', offers: [], message: 'У артикула более пяти страниц производителей. Бренд на просмотренных страницах не найден.' };
  } };
}
