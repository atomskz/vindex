import { load } from 'cheerio';
import { HttpSession, soap } from '../http.js';
import { clean, key, offer, requireArray, samePart, schemaError, VindexError } from '../model.js';

const SITE = 'https://emex.ru';
const productUrl = (p, location) => `${SITE}/products/${encodeURIComponent(p.article)}/${encodeURIComponent(p.brand)}${location ? `/${location}` : ''}`;

export async function openEmex({ account, env, session = new HttpSession(account ? 'https://ws.emex.ru' : SITE) }) {
  if (account) {
    const path = '/EmExService.asmx';
    const wsdl = load(await session.text(`${path}?WSDL`), { xml: true });
    const namespace = wsdl('[targetNamespace]').first().attr('targetNamespace');
    if (!namespace || !wsdl('[name="FindDetailAdv4"]').length) throw schemaError();
    const action = wsdl('[name="FindDetailAdv4"] > [soapAction]').first().attr('soapAction');
    return { async search(part) {
      const result = await soap(session, path, namespace, 'FindDetailAdv4', {
        login: account.login, password: account.password, makeLogo: null, detailNum: part.article,
        substLevel: 'OriginalOnly', substFilter: 'None', deliveryRegionType: 'PRI',
        minDeliveryPercent: null, maxADDays: null, minQuantity: null, maxResultPrice: null,
        maxOneDetailOffersCount: null, detailNumsToLoad: null
      }, action);
      return result.rowsWith('DetailNum').filter(r => samePart(part, r.MakeName, r.DetailNum)).map(r => offer({
        name: r.DetailNameRus, price: r.ResultPrice, quantity: r.Quantity, warehouse: r.PriceLogo,
        location: r.PriceCountry, delivery: r.ADDays ? `${r.ADDays} дн.` : null, url: productUrl(part)
      }));
    } };
  }

  const preferred = env.VINDEX_EMEX_LOCATION_ID;
  if (preferred && !/^[1-9]\d*$/.test(preferred)) throw new VindexError('config', 'VINDEX_EMEX_LOCATION_ID должен быть числовым ID пункта выдачи.');
  async function searchAt(part, location) {
    const query = new URLSearchParams({ detailNum: part.article, make: part.brand, showAll: 'true' });
    if (location) query.set('locationId', location);
    const reply = await session.json(`/api/search/search?${query}`, { headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', Referer: productUrl(part, location)
    } });
    if (reply?.errorMessage) throw new VindexError('provider', 'Emex сообщил об ошибке поиска.');
    if (!reply?.searchResult) throw schemaError();
    return reply.searchResult;
  }
  return { async search(part) {
    let result = await searchAt(part, preferred);
    let location = preferred;
    if (result.noResults === true) return [];
    if (!location && Array.isArray(result.points?.list)) {
      location = result.points.list[0]?.locationId;
      if (!location) return [];
      result = await searchAt(part, location);
    }
    if (result.noResults === true) return [];
    if (!result.originals && result.makes?.list?.every(m => key(m.make) !== key(part.brand))) return [];
    if (location && result.points && !result.originals) {
      throw new VindexError('location', `Emex не выдал цены для ПВЗ ${location}. Проверьте VINDEX_EMEX_LOCATION_ID.`);
    }
    const matches = requireArray(result.originals).filter(item => samePart(part, item.make, item.detailNum));
    const offers = matches.flatMap(item => requireArray(item.offers).map(row => {
      const price = row.displayPrice ?? row.price;
      return offer({
        name: row.data?.detailName || item.name || part.name, price: price?.value,
        currency: (price?.symbol || row.price?.symbol) === '₽' ? 'RUB' : clean(price?.symbol || row.price?.symbol),
        quantity: row.isCustom ? null : row.quantity,
        availability: row.data?.notAvailable ? 'unavailable' : row.isCustom ? 'on_order' : undefined,
        delivery: row.delivery ? `${row.delivery.value} ${row.delivery.units}` : null,
        warehouse: row.data?.priceLogo, location: row.data?.locationName || result.location?.name || (location ? `ПВЗ ${location}` : null),
        url: productUrl(part, location)
      });
    }));
    if (matches.some(item => item.count > item.offers.length)) {
      return { status: 'partial', offers, message: 'Emex вернул только часть объявленных предложений для выбранного ПВЗ.' };
    }
    return offers;
  } };
}
