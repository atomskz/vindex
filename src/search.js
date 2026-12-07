import { openArmtek } from './catalogs/armtek.js';
import { openAutopiter } from './catalogs/autopiter.js';
import { openAutotrade } from './catalogs/autotrade.js';
import { openEmex } from './catalogs/emex.js';
import { openGknord } from './catalogs/gknord.js';
import { readAccount } from './credentials.js';
import { errorInfo, partKey, requiredText, VindexError } from './model.js';

export const catalogs = {
  autotrade: { name: 'Автотрейд', url: 'https://sklad.autotrade.su/', open: openAutotrade },
  armtek: { name: 'ARMTEK', url: 'https://armtek.ru/', open: openArmtek },
  autopiter: { name: 'Автопитер', url: 'https://autopiter.ru/', open: openAutopiter },
  emex: { name: 'Emex', url: 'https://emex.ru/', open: openEmex },
  gknord: { name: 'ГК Норд', url: 'https://gknord.ru/', open: openGknord }
};

async function connect(id, mode) {
  const account = mode === 'retail' ? null : await readAccount(id);
  if (!account && mode === 'account') throw new VindexError('auth', `Нет учётных данных. Выполните: vindex auth ${id}`);
  return { mode: account ? 'account' : 'retail', open: () => catalogs[id].open({ account, env: process.env }) };
}

function priceOrder(a, b) {
  return (a.currency ?? '').localeCompare(b.currency ?? '') || (a.price ?? Infinity) - (b.price ?? Infinity);
}

const stopCodes = new Set(['auth', 'forbidden', 'rate_limit']);

export function quoteResolution(brandText, articleText) {
  const brand = requiredText(brandText, 'бренд');
  const article = requiredText(articleText, 'артикул');
  return { vin: null, vehicle: null, source: null, parts: [{
    query: `${brand} ${article}`, status: 'supplied', candidates: [{ brand, article, name: '', group: null }]
  }] };
}

export async function collect(resolution, { suppliers = Object.keys(catalogs), mode = 'auto', connection = connect, onSupplierDone } = {}) {
  const parts = new Map();
  for (const request of resolution.parts) {
    for (const part of request.candidates) parts.set(partKey(part), part);
  }
  const perCatalog = await Promise.all(suppliers.map(async supplier => {
    if (!parts.size) return [];
    const results = [];
    let client, failure;
    let priceMode = mode;
    try {
      const config = await connection(supplier, mode);
      priceMode = config.mode;
      client = await config.open();
    } catch (err) { failure = errorInfo(err); }
    try {
      for (const { brand, article, name } of parts.values()) {
        const row = { supplier, mode: priceMode, brand, article, checkedAt: new Date().toISOString(), offers: [] };
        if (failure) {
          results.push({ ...row, status: 'error', ...failure });
          continue;
        }
        try {
          const answer = await client.search({ brand, article, name });
          const offers = Array.isArray(answer) ? answer : answer.offers;
          row.offers = offers.sort(priceOrder);
          row.status = answer.status || (offers.length ? 'ok' : 'not_found');
          if (answer.message) row.message = answer.message;
          if (answer.code) row.code = answer.code;
          if (stopCodes.has(answer.code)) failure = { code: answer.code, message: answer.message };
          row.checkedAt = new Date().toISOString();
          results.push(row);
        } catch (err) {
          const info = errorInfo(err);
          results.push({ ...row, status: 'error', ...info });
          if (stopCodes.has(info.code)) failure = info;
        }
      }
    } finally {
      // Ошибка закрытия окна не должна уничтожать уже полученные цены.
      if (client?.close) await client.close().catch(() => {});
    }
    onSupplierDone?.(supplier);
    return results;
  }));
  return { ...resolution, results: perCatalog.flat() };
}

export async function quoteReviewedCandidate(report, partIndex, itemKey, options) {
  const part = Number.isInteger(partIndex) ? report.parts[partIndex] : null;
  const pending = part?.unconfirmed?.find(c => partKey(c) === itemKey);
  const candidate = pending ?? part?.candidates.find(c => c.confirmedByUser && partKey(c) === itemKey);
  if (!candidate) throw new VindexError('input', 'Выберите предложенный для сверки артикул этой детали.');

  const quote = await collect({ parts: [{ candidates: [candidate] }] }, options);
  const parts = [...report.parts];
  if (pending) {
    parts[partIndex] = {
      ...part, status: part.status === 'needs_confirmation' ? 'user_confirmed' : part.status,
      candidates: [...part.candidates, { ...pending, confirmedByUser: true }],
      unconfirmed: part.unconfirmed.filter(c => c !== pending)
    };
  }
  // Одна пара «бренд + артикул» может встречаться у нескольких деталей отчёта.
  const results = report.results.filter(r => partKey(r) !== itemKey);
  return { ...report, parts, results: [...results, ...quote.results] };
}
