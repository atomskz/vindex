import { catalogs } from './search.js';
import { partKey } from './model.js';

export const modes = { retail: 'розница', account: 'кабинет', auto: 'авто' };
export const availability = { available: 'в наличии', unavailable: 'нет в наличии', on_order: 'под заказ', unknown: 'не указано' };
const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 });

export function bestInStock(results) {
  const best = new Map();
  for (const r of results) {
    for (const o of r.offers) {
      if (o.availability !== 'available' || o.price == null || !o.currency) continue;
      if (!best.has(o.currency) || o.price < best.get(o.currency).price) {
        best.set(o.currency, { ...o, supplier: r.supplier, mode: r.mode });
      }
    }
  }
  return best;
}

export function catalogPosition(c) {
  return [c.group, c.position && `поз. ${c.position}`].filter(Boolean).join(', ');
}

export function missingInfo(c) {
  return c.missing?.length ? `На схеме не подтверждено: ${c.missing.join(', ')}.` : 'Сверьте применимость на схеме.';
}

function confirmationNote(c) {
  return c.confirmedByUser ? `Артикул подтверждён пользователем. ${missingInfo(c)}` : '';
}

export function tableReport(report, limit = 5) {
  const lines = [];
  const byPart = Map.groupBy(report.results, partKey);
  if (report.vehicle) lines.push(`VIN ${report.vin} · ${Object.values(report.vehicle).filter(Boolean).join(' · ')}`, `Подбор: ${report.source}`);
  for (const part of report.parts) {
    lines.push(`\n${part.query}`);
    if (part.message) lines.push(`  ${part.message}`);
    for (const candidate of part.candidates) {
      const position = catalogPosition(candidate);
      lines.push(`  ${candidate.brand} ${candidate.article} · ${candidate.name || 'по артикулу'}${position ? ` (${position})` : ''}`);
      if (candidate.note) lines.push(`    Примечание каталога: ${candidate.note}`);
      if (candidate.confirmedByUser) lines.push(`    ${confirmationNote(candidate)}`);
      const results = byPart.get(partKey(candidate)) ?? [];
      if (results.length > 1) {
        for (const [currency, best] of bestInStock(results)) {
          const details = [best.warehouse, best.location, best.delivery].filter(Boolean).join(' / ');
          lines.push(`    Минимум среди полученных в наличии: ${amount.format(best.price)} ${currency} · ${catalogs[best.supplier].name} (${modes[best.mode]})${details ? ` · ${details}` : ''}`);
        }
      }
    }
    for (const c of part.unconfirmed ?? []) {
      lines.push(`  Для сверки: ${c.brand} ${c.article} · ${c.name} (${catalogPosition(c)}). ${missingInfo(c)}`);
    }
  }
  for (const r of report.results) {
    lines.push(`\n${catalogs[r.supplier].name} · ${modes[r.mode]} · ${r.brand} ${r.article} · ${r.checkedAt}`);
    if (r.message) lines.push(`  ${r.message}`);
    if (r.status === 'not_found') lines.push('  Предложений для этого бренда и артикула нет.');
    if (r.offers.length) lines.push('  Цена | Склад / регион | Остаток | Срок | Название');
    for (const o of r.offers.slice(0, limit)) {
      const price = o.price == null ? '—' : `${amount.format(o.price)} ${o.currency ?? ''}`;
      const qty = [o.quantity == null ? null : `${o.quantity} шт.`, availability[o.availability]].filter(Boolean).join(', ');
      lines.push(`  ${price} | ${[o.warehouse, o.location].filter(Boolean).join(' / ') || '—'} | ${qty} | ${o.delivery ?? '—'} | ${o.name || '—'}`);
    }
    if (r.offers.length) lines.push(`  Показано ${Math.min(limit, r.offers.length)} из ${r.offers.length}. ${r.offers[0].url}`);
  }
  return lines.join('\n').trimStart() + '\n';
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\t\r\n]|^\s*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function csvReport(report) {
  const rows = [[
    'VIN', 'Запрос', 'Бренд', 'Артикул', 'Каталог', 'Режим', 'Статус', 'Получено (UTC)',
    'Название', 'Цена', 'Валюта', 'Склад', 'Регион / ПВЗ', 'Количество', 'Наличие', 'Срок', 'URL', 'Сообщение'
  ]];
  const byPart = Map.groupBy(report.results, partKey);
  for (const p of report.parts) {
    if (!p.candidates.length && !p.unconfirmed?.length) rows.push([report.vin, p.query, '', '', '', '', p.status, '', '', '', '', '', '', '', '', '', report.source, p.message]);
    for (const c of p.unconfirmed ?? []) {
      rows.push([report.vin, p.query, c.brand, c.article, '', '', 'needs_confirmation', '', c.name, '', '', '', '', '', '', '',
        c.source ?? report.source, [p.message, catalogPosition(c), missingInfo(c), c.note].filter(Boolean).join(' ')]);
    }
    for (const c of p.candidates) {
      for (const r of byPart.get(partKey(c)) ?? []) {
        for (const o of r.offers.length ? r.offers : [{}]) {
          rows.push([
            report.vin, p.query, c.brand, c.article, catalogs[r.supplier].name, modes[r.mode], r.status, r.checkedAt,
            o.name ?? c.name, o.price, o.currency, o.warehouse, o.location, o.quantity, availability[o.availability],
            o.delivery, o.url ?? catalogs[r.supplier].url, [p.message, r.message, catalogPosition(c), c.note, confirmationNote(c)].filter(Boolean).join(' ')
          ]);
        }
      }
    }
  }
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
