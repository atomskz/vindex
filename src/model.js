export class VindexError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function schemaError() {
  return new VindexError('response', 'Каталог вернул ответ в неизвестном формате.');
}

export function authError() {
  return new VindexError('auth', 'Вход не подтверждён. Проверьте учётные данные и доступ к сервису.');
}

export function errorInfo(err) {
  if (err instanceof VindexError) return { code: err.code, message: err.message };
  // Не включаем сырые HTTP-ответы, заголовки и ошибки браузера в отчёт.
  return { code: 'error', message: 'Не удалось обработать ответ каталога.' };
}

export function vinNumber(value = '') {
  const vin = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-HJ-NPR-Z0-9]{17}$/i.test(vin)) {
    throw new VindexError('input', 'VIN должен содержать 17 латинских букв и цифр; I, O и Q не используются.');
  }
  return vin.toUpperCase();
}

export function clean(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim();
}

// Сохраняем исходное написание и ведущие нули в отчёте. Ключ — только для сравнения.
export function key(value) {
  return clean(value).normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export function requiredText(value, label) {
  const text = clean(value);
  if (!text || text.length > 200 || !key(text)) throw new VindexError('input', `Укажите ${label} (до 200 символов).`);
  return text;
}

export function partKey(part) {
  return `${key(part.brand)}:${key(part.article)}`;
}

export function samePart(part, brand, article) {
  return key(part.brand) === key(brand) && key(part.article) === key(article);
}

export function decimal(value) {
  const text = clean(value).replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function offer({ name, price, currency = 'RUB', warehouse, location, quantity, availability, delivery, url }) {
  const amount = decimal(price);
  const label = clean(quantity);
  const inStock = /^(есть|в наличии)$/i.test(label);
  const qtyText = inStock ? '' : label.replace(/^[-—–]$/, '');
  const qty = decimal(qtyText) ?? (qtyText || null);
  let stock = availability ?? (inStock ? 'available' : 'unknown');
  if (!availability && typeof qty === 'number') stock = qty > 0 ? 'available' : 'unavailable';
  if (!availability && /^(?:>\s*\d+|[1-9]\d*\+)$/.test(qtyText)) stock = 'available';
  return {
    name: clean(name), price: amount > 0 ? amount : null, currency: clean(currency) || null,
    warehouse: clean(warehouse) || null, location: clean(location) || null,
    quantity: qty, availability: stock, delivery: clean(delivery) || null, url
  };
}

export function requireArray(value) {
  if (!Array.isArray(value)) throw schemaError();
  return value;
}
