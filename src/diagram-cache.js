import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dayMs = 24 * 60 * 60 * 1000;

export function diagramCacheDir() {
  if (process.env.VINDEX_EPC_CACHE_DIR !== undefined) return process.env.VINDEX_EPC_CACHE_DIR;
  const root = process.env.LOCALAPPDATA || process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(root, 'vindex', 'diagrams');
}

// Сохраняются только позиции конкретной VIN-схемы. Ссылки с контекстом
// сессии, VIN в открытом виде, учётные данные и складские цены не записываются.
export async function cachedDiagramRows(directory, identity, loadRows) {
  if (!directory) return loadRows();
  const hash = createHash('sha256').update(JSON.stringify(['diagram-v1', ...identity])).digest('hex');
  const file = join(directory, `${hash}.json`);
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (Date.now() < data.expires && data.rows?.length && Array.isArray(data.rows)
        && data.rows.every(r => typeof r.article === 'string' && typeof r.name === 'string')) return data.rows;
  } catch { /* Нет свежей читаемой записи — запрашиваем схему. */ }

  const rows = await loadRows();
  if (!rows.length) return rows;
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(tmp, JSON.stringify({ expires: Date.now() + dayMs, rows }), { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
  } catch {
    // Недоступный кэш не должен прерывать подбор; другой запуск может писать ту же схему.
    await unlink(tmp).catch(() => {});
  }
  return rows;
}
