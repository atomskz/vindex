import { catalogs } from './search.js';
import { availability, bestInStock, catalogPosition, missingInfo, modes } from './output.js';
import { partKey } from './model.js';

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 });
function price(value, currency) {
  return value == null ? '—' : `${number.format(value)} ${currency === 'RUB' ? '₽' : (currency || '')}`.trim();
}

const partLabels = {
  supplied: 'По артикулу', found: 'Найден артикул', needs_confirmation: 'Нужна сверка',
  user_confirmed: 'Подтверждено вами', not_found: 'Артикул не найден', partial: 'Неполный подбор', error: 'Ошибка подбора'
};
const replyLabels = { ok: 'Получены предложения', partial: 'Неполный ответ', not_found: 'Точных предложений нет', error: 'Не удалось получить цены' };

export function desktopMessage({ code, message }) {
  if (code === 'auth' && message?.includes('vindex auth')) return 'Нет данных для входа. Откройте «Учётные записи» или выберите розничные цены.';
  if (code === 'config' && message?.includes('--mode retail')) return 'Хранилище паролей Windows недоступно. Можно выбрать розничные цены.';
  if (code === 'browser' && message?.includes('npx')) return 'Для входа в кабинет Автотрейда нужен установленный Microsoft Edge или Google Chrome.';
  return message || '';
}

function itemView(candidate, results, unconfirmed, source) {
  const offers = results.flatMap(r => r.offers.map(o => ({
    shop: catalogs[r.supplier].name, mode: modes[r.mode], price: o.price, currency: o.currency,
    cost: price(o.price, o.currency), stock: [o.quantity != null && `${o.quantity} шт.`, availability[o.availability]].filter(Boolean).join(' · '),
    place: [o.warehouse, o.location].filter(Boolean).join(' · ') || '—', delivery: o.delivery || '—',
    name: o.name || candidate.name, url: o.url
  }))).sort((a, b) => (a.currency ?? '').localeCompare(b.currency ?? '') || (a.price ?? Infinity) - (b.price ?? Infinity));
  const best = [...bestInStock(results)].map(([currency, o]) => `${price(o.price, currency)} · ${catalogs[o.supplier].name} (${modes[o.mode]})`);
  const replies = results.map(r => {
    const checked = new Date(r.checkedAt).toLocaleString('ru-RU');
    return `${catalogs[r.supplier].name} (${modes[r.mode]}) · ${checked} — ${replyLabels[r.status]}. ${desktopMessage(r)}`.trim();
  });
  const prefix = unconfirmed ? 'Для сверки: ' : candidate.confirmedByUser ? 'Подтверждён вами: ' : '';
  return {
    key: partKey(candidate), title: `${prefix}${candidate.brand} ${candidate.article}`, article: candidate.article,
    priceAction: unconfirmed ? 'Подтвердить и найти цены' : candidate.confirmedByUser ? 'Обновить цены' : null,
    detail: [candidate.name, catalogPosition(candidate), candidate.note, (unconfirmed || candidate.confirmedByUser) && missingInfo(candidate)].filter(Boolean).join('\n'),
    scheme: candidate.source || source, offers, replies: replies.join('\n'),
    best: unconfirmed ? 'Сверьте номер на схеме или на самой детали. Если он подходит, подтвердите его для поиска цен.'
      : best.length ? `Минимум в наличии: ${best.join('; ')}` : 'Среди полученных ответов нет цены с подтверждённым наличием.'
  };
}

function partStatus(p) {
  const label = p.status === 'found' && p.candidates.length > 1 ? `Артикулов: ${p.candidates.length}` : partLabels[p.status];
  return p.unconfirmed?.length && p.status !== 'needs_confirmation' ? `${label} · Для сверки: ${p.unconfirmed.length}` : label;
}

export function desktopView(report) {
  const byPart = Map.groupBy(report.results, partKey);
  const partial = report.results.some(r => ['partial', 'error'].includes(r.status)) || report.parts.some(p => ['partial', 'error'].includes(p.status));
  return {
    title: report.vehicle ? Object.values(report.vehicle).filter(Boolean).join(' · ') : 'Цены по артикулу',
    summary: [report.vin && `VIN ${report.vin}`, `Запросов: ${report.parts.length}`,
      `Предложений: ${report.results.reduce((n, r) => n + r.offers.length, 0)}`, partial && 'Часть данных недоступна'].filter(Boolean).join('   ·   '),
    parts: report.parts.map(p => ({
      title: p.query, status: partStatus(p), note: desktopMessage(p),
      items: [...p.candidates.map(c => itemView(c, byPart.get(partKey(c)) ?? [], false, report.source)),
        ...(p.unconfirmed ?? []).map(c => itemView(c, [], true, report.source))]
    }))
  };
}
