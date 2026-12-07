import { VindexError } from './model.js';

async function entry(id) {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  return new AsyncEntry(`vindex/${id}`, 'catalog-account');
}

function storeError() {
  return new VindexError('config', 'Системное хранилище учётных данных недоступно. Разблокируйте его, задайте логин и пароль через окружение или выберите --mode retail.');
}

export async function readAccount(id, env = process.env) {
  const prefix = `VINDEX_${id.toUpperCase()}_`;
  const login = env[prefix + 'LOGIN'];
  const password = env[prefix + 'PASSWORD'];
  if (login !== undefined || password !== undefined) {
    if (!login?.trim() || !password) throw new VindexError('config', `Задайте обе переменные: ${prefix}LOGIN и ${prefix}PASSWORD.`);
    return { login: login.trim(), password };
  }
  try {
    const secret = await (await entry(id)).getPassword();
    if (secret === null) return null;
    const account = JSON.parse(secret);
    if (!account?.login || !account.password) throw new Error();
    return account;
  } catch { throw storeError(); }
}

export async function saveAccount(id, account) {
  try { await (await entry(id)).setPassword(JSON.stringify(account)); } catch { throw storeError(); }
}

export async function forgetAccount(id) {
  try { return await (await entry(id)).deleteCredential(); } catch { throw storeError(); }
}
