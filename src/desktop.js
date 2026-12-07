import { createInterface } from 'node:readline';
import { readAccount, saveAccount, forgetAccount } from './credentials.js';
import { desktopMessage, desktopView } from './desktop-view.js';
import { clean, errorInfo, requiredText, VindexError } from './model.js';
import { csvReport } from './output.js';
import { catalogs, collect, quoteResolution, quoteReviewedCandidate } from './search.js';
import { resolveVin } from './vin.js';

function supplier(id) {
  if (!Object.hasOwn(catalogs, id)) throw new VindexError('input', 'Выберите магазин из списка.');
  return id;
}

function externalAccount(id) {
  const prefix = `VINDEX_${id.toUpperCase()}_`;
  return process.env[prefix + 'LOGIN'] !== undefined || process.env[prefix + 'PASSWORD'] !== undefined;
}

async function accountInfo({ id, name }) {
  const external = externalAccount(id);
  try {
    const saved = Boolean(await readAccount(id));
    return { id, name, external, saved, status: external ? 'Данные заданы в настройках системы.' : saved ? 'Данные для входа сохранены.' : 'Данные для входа не заданы.' };
  } catch (err) {
    return { id, name, external, saved: false, status: desktopMessage(errorInfo(err)) };
  }
}

function configureSearch(settings) {
  if (!Array.isArray(settings?.suppliers) || !settings.suppliers.length) throw new VindexError('input', 'Выберите хотя бы один магазин.');
  if (!['auto', 'retail', 'account'].includes(settings.mode)) throw new VindexError('input', 'Выберите тип цен.');
  const pricing = { suppliers: [...new Set(settings.suppliers.map(supplier))], mode: settings.mode };
  // Отдельный процесс на поиск: передаём адаптерам только настройки региона и паузы.
  const variables = {
    autotradeCity: 'VINDEX_AUTOTRADE_CITY', emexLocationId: 'VINDEX_EMEX_LOCATION_ID',
    armtekPickup: 'VINDEX_ARMTEK_VSTEL', armtekRetailOrg: 'VINDEX_ARMTEK_RETAIL_VKORG', intervalMs: 'VINDEX_REQUEST_INTERVAL_MS'
  };
  for (const [field, variable] of Object.entries(variables)) {
    const value = settings[field] || process.env[variable];
    if (value) {
      process.env[variable] = value;
      pricing[field] = value;
    }
  }
  return pricing;
}

async function resolveRequest(request, notify, chooseVehicle) {
  if (request.kind === 'article') return quoteResolution(request.brand, request.article);
  const queries = [...new Set(request.parts.filter(p => clean(p)).map(p => requiredText(p, 'название детали')))];
  if (!queries.length) throw new VindexError('input', 'Введите хотя бы одно название детали.');
  notify('Определяем автомобиль по VIN…');
  return resolveVin(request.vin, queries, { chooseVehicle,
    onPart: (name, i, total) => notify(`Подбор ${i} из ${total}: ${name}`) });
}

async function command(request, notify, chooseVehicle) {
  const shops = Object.entries(catalogs).map(([id, c]) => ({ id, name: c.name }));
  switch (request.action) {
    case 'catalogs': return { shops };
    case 'accounts': return { shops: await Promise.all(shops.map(accountInfo)) };
    case 'forget':
    case 'save': {
      const id = supplier(request.id);
      if (externalAccount(id)) throw new VindexError('config', 'Для этого магазина действуют данные из настроек системы.');
      if (request.action === 'forget') {
        await forgetAccount(id);
      } else {
        const account = { login: clean(request.login), password: request.password };
        if (!account.login || !account.password) throw new VindexError('input', 'Введите логин и пароль.');
        if (id === 'armtek') {
          account.vkorg = clean(request.vkorg);
          account.buyer = clean(request.buyer);
          if (!account.vkorg || !account.buyer) throw new VindexError('input', 'Введите коды сбытовой организации и покупателя ARMTEK.');
        }
        await saveAccount(id, account);
      }
      return { shops: await Promise.all(shops.map(accountInfo)) };
    }
    case 'csv': return { text: csvReport(JSON.parse(request.json)) };
    case 'search':
    case 'quoteCandidate': {
      const previous = request.action === 'quoteCandidate' ? JSON.parse(request.json) : null;
      const pricing = configureSearch(previous ? previous.pricing : request);
      let done = 0;
      const options = { ...pricing,
        onSupplierDone: id => notify(`Ответы магазинов: ${++done} из ${pricing.suppliers.length}. Проверен ${catalogs[id].name}.`) };
      let report;
      if (previous) {
        report = await quoteReviewedCandidate(previous, request.partIndex, request.itemKey, options);
      } else {
        const resolution = await resolveRequest(request, notify, chooseVehicle);
        notify('Получаем цены и остатки в магазинах…');
        report = await collect({ ...resolution, pricing }, options);
      }
      return { view: desktopView(report), json: JSON.stringify(report, null, 2) };
    }
    default: throw new VindexError('input', 'Неизвестная операция.');
  }
}

// Один процесс на операцию. Пароли идут через stdin, а не через аргументы или файл.
async function main() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  const send = data => process.stdout.write(JSON.stringify(data) + '\n');
  try {
    const request = JSON.parse((await lines.next()).value);
    const result = await command(request, text => send({ type: 'progress', text }), async cars => {
      send({ type: 'vehicles', choices: cars.map(car => Object.values(car).filter(Boolean).join(' · ')) });
      const response = await lines.next();
      return response.done ? null : JSON.parse(response.value).selected;
    });
    send({ type: 'done', ...result });
  } catch (err) {
    send({ type: 'error', text: desktopMessage(errorInfo(err)) });
  } finally {
    input.close();
    process.stdin.destroy();
  }
}

if (import.meta.main) await main();
