import timers from 'node:timers/promises';
import { CookieJar } from 'tough-cookie';
import { load } from 'cheerio';
import { authError, schemaError, VindexError } from './model.js';

const maxRetries = 2;
const maxRetryWaitMs = 60_000;
// Сессии одного сайта (например, VIN и цены Emex) делят только время следующего запроса.
const schedules = new Map();

function retryAfterMs(headers, now) {
  const value = headers.get('retry-after')?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = value.includes(':') ? Date.parse(value) : NaN;
  if (!Number.isFinite(date)) return null;
  const serverTime = Date.parse(headers.get('date'));
  return Math.max(0, date - (Number.isFinite(serverTime) ? serverTime : now));
}

function rateLimitError(origin, serverWaitMs, nextAt) {
  let hint = 'Поставщик не указал срок. Подождите несколько минут перед повторным запуском.';
  if (serverWaitMs !== null) {
    const date = new Date(Math.ceil(nextAt / 1000) * 1000);
    hint = Number.isFinite(date.getTime())
      ? `Повторите не раньше ${date.toLocaleString('ru-RU', { timeZone: 'UTC' })} UTC.`
      : 'Поставщик указал длительную паузу. Уточните срок у поставщика.';
  }
  return new VindexError('rate_limit', `Поставщик ограничил частоту запросов (HTTP 429): ${new URL(origin).host}. ${hint}`);
}

// Отдельный jar на каталог и запуск. Редиректы с паролем или cookies не уходят на другой origin.
export class HttpSession {
  constructor(origin, { fetchImpl = fetch, timeout = 20000, intervalMs = process.env.VINDEX_REQUEST_INTERVAL_MS ?? 1000 } = {}) {
    this.origin = new URL(origin).origin;
    if (!/^\d+$/.test(intervalMs) || Number(intervalMs) > 2_147_483_647) {
      throw new VindexError('config', 'VINDEX_REQUEST_INTERVAL_MS: укажите интервал в миллисекундах от 0 до 2147483647.');
    }
    this.intervalMs = Number(intervalMs);
    if (!schedules.has(this.origin)) schedules.set(this.origin, { nextAt: 0, error: null });
    this.schedule = schedules.get(this.origin);
    this.fetch = fetchImpl;
    this.timeout = timeout;
    this.cookies = new CookieJar();
  }

  async waitForTurn() {
    for (;;) {
      const now = Date.now();
      const wait = this.schedule.nextAt - now;
      if (wait <= 0) {
        this.schedule.nextAt = now + this.intervalMs;
        this.schedule.error = null;
        return;
      }
      if (this.schedule.error) throw this.schedule.error;
      await timers.setTimeout(wait);
    }
  }

  async text(path, { method = 'GET', headers = {}, body, retryable = method === 'GET' || method === 'HEAD' } = {}) {
    let url = new URL(path, this.origin);
    let retries = 0;
    let remainingWaitMs = maxRetryWaitMs;
    let signal;
    try {
      for (let redirects = 0; redirects < 5;) {
        if (url.protocol !== 'https:' || url.origin !== this.origin) {
          throw new VindexError('redirect', 'Каталог перенаправил запрос на другой сайт.');
        }
        await this.waitForTurn();
        const requestHeaders = new Headers(headers);
        const cookie = await this.cookies.getCookieString(url.href);
        if (cookie) requestHeaders.set('Cookie', cookie);
        requestHeaders.set('Accept-Language', 'ru-RU,ru;q=0.9');
        signal = AbortSignal.timeout(this.timeout);
        const res = await this.fetch(url, { method, headers: requestHeaders, body, signal, redirect: 'manual' });
        for (const item of res.headers.getSetCookie()) {
          await this.cookies.setCookie(item, url.href, { ignoreError: true });
        }
        if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location')) {
          redirects++;
          await res.body?.cancel();
          url = new URL(res.headers.get('location'), url);
          if (res.status === 303 || ([301, 302].includes(res.status) && method === 'POST')) {
            method = 'GET';
            body = undefined;
          }
          continue;
        }
        if (!res.ok) {
          await res.body?.cancel();
          if (res.status === 401) throw authError();
          if (res.status === 403) throw new VindexError('forbidden', 'В доступе отказано (HTTP 403). Проверьте разрешения аккаунта и IP.');
          if (res.status === 429) {
            const now = Date.now();
            const serverWait = retryAfterMs(res.headers, now);
            const backoff = Math.max(1000, serverWait ?? 5000 * 2 ** retries);
            this.schedule.nextAt = Math.max(this.schedule.nextAt, now + backoff);
            const wait = this.schedule.nextAt - now;
            if (!retryable || retries >= maxRetries || wait > remainingWaitMs) {
              this.schedule.error = rateLimitError(this.origin, serverWait, this.schedule.nextAt);
              throw this.schedule.error;
            }
            retries++;
            remainingWaitMs -= wait;
            continue;
          }
          throw new VindexError('http', `Сервис ответил HTTP ${res.status}.`);
        }
        return await res.text();
      }
      throw new VindexError('redirect', 'Слишком много перенаправлений.');
    } catch (err) {
      if (err instanceof VindexError) throw err;
      if (signal?.aborted) throw new VindexError('timeout', 'Истекло время ожидания ответа.');
      throw new VindexError('network', 'Не удалось соединиться с сервисом по HTTPS.');
    }
  }

  async json(path, options) {
    const text = await this.text(path, options);
    try { return JSON.parse(text); } catch { throw schemaError(); }
  }

  postJson(path, data, headers, { retryable = false } = {}) {
    return this.json(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data), retryable
    });
  }
}

function escapeXml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function soap(session, path, namespace, method, params, action = namespace + method) {
  const fields = Object.entries(params).map(([field, value]) => value === null
    ? `<${field} xsi:nil="true"/>` : `<${field}>${escapeXml(value)}</${field}>`).join('');
  const body = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<s:Body><${method} xmlns="${namespace}">${fields}</${method}></s:Body></s:Envelope>`;
  const xml = await session.text(path, {
    method: 'POST', body, retryable: ['FindCatalog', 'GetPriceId', 'FindDetailAdv4'].includes(method),
    headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${action}"` }
  });
  const $ = load(xml, { xml: true });
  const elements = $('*');
  const named = name => elements.filter((_, node) => node.name.split(':').at(-1) === name);
  if (named('Fault').length) throw new VindexError('soap', 'Веб-сервис вернул ошибку SOAP. Проверьте доступ и параметры договора.');
  const result = named(`${method}Result`);
  if (!result.length) throw schemaError();
  return {
    text: result.text().trim(),
    rowsWith(fieldName) {
      const rows = result.find('*').filter((_, node) => node.name.split(':').at(-1) === fieldName).parent();
      if (!rows.length && result.text().trim()) throw schemaError();
      return rows.toArray()
        .map(row => Object.fromEntries($(row).children().toArray().map(field =>
          [field.name.split(':').at(-1), $(field).text().trim()])));
    }
  };
}
