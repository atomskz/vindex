import { createInterface } from 'node:readline';
import { readAccount, saveAccount, forgetAccount } from './credentials.js';
import { desktopMessage, desktopView } from './desktop-view.js';
import { clean, errorInfo, requiredText, VindexError } from './model.js';
import { csvReport } from './output.js';
import { catalogs, collect, quoteResolution } from './search.js';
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
    case 'search': {
      const suppliers = [...new Set(request.suppliers.map(supplier))];
      if (!suppliers.length) throw new VindexError('input', 'Выберите хотя бы один магазин.');
      if (!['auto', 'retail', 'account'].includes(request.mode)) throw new VindexError('input', 'Выберите тип цен.');
      let resolution;
      if (request.kind === 'article') {
        resolution = quoteResolution(request.brand, request.article);
      } else {
        const queries = [...new Set(request.parts.filter(p => clean(p)).map(p => requiredText(p, 'название детали')))];
        if (!queries.length) throw new VindexError('input', 'Введите хотя бы одно название детали.');
        notify('Определяем автомобиль по VIN…');
        resolution = await resolveVin(request.vin, queries, { chooseVehicle,
          onPart: (name, i, total) => notify(`Подбор ${i} из ${total}: ${name}`) });
      }
      notify('Получаем цены и остатки в магазинах…');
      let done = 0;
      const report = await collect(resolution, { suppliers, mode: request.mode,
        onSupplierDone: id => notify(`Ответы магазинов: ${++done} из ${suppliers.length}. Проверен ${catalogs[id].name}.`) });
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
