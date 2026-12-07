import { load } from 'cheerio';
import { HttpSession } from './http.js';
import { cachedDiagramRows, diagramCacheDir } from './diagram-cache.js';
import { clean, errorInfo, key, partKey, requireArray, schemaError, VindexError, vinNumber } from './model.js';
import { bumperDirection, matchingRow, matchQualifiers, normalizedName, partQueries, quickGroups } from './part-names.js';

const EMEX = 'https://emex.ru';

function searchableGroups(nodes, parents = [], out = []) {
  for (const node of requireArray(nodes)) {
    const path = [...parents, clean(node.name)];
    if (node.searchable && node.quickgroupid != null) {
      out.push({ id: String(node.quickgroupid), name: clean(node.name), path: path.join(' / ') });
    }
    if (node.detailGroups?.length) searchableGroups(node.detailGroups, path, out);
  }
  return out;
}

function describe(car) {
  return {
    brand: clean(car.brand), model: clean(car.name || car.model), year: clean(car.manufactured || car.date),
    engine: clean(car.engine), transmission: clean(car.transmission), modification: clean(car.modification || car.grade),
    catalog: clean(car.catalog)
  };
}

async function catalogPage(session, path) {
  const html = await session.text(path);
  try {
    const props = JSON.parse(load(html)('#__NEXT_DATA__').text()).props;
    const serialized = props.pageProps?.initialState ?? props.initialState;
    const state = (typeof serialized === 'string' ? JSON.parse(serialized) : serialized).parts;
    if (!state) throw schemaError();
    return state;
  } catch { throw schemaError(); }
}

async function vehicleContext(session, vin, selected, chooseVehicle) {
  const cars = requireArray(await session.postJson('/api/parts/vin', { vin }, {}, { retryable: true }));
  if (!cars.length) throw new VindexError('vin_not_found', `Оригинальный каталог Emex не распознал VIN ${vin}.`);
  if (cars.length > 1 && selected === undefined && chooseVehicle) {
    selected = await chooseVehicle(cars.map(describe));
    if (!Number.isInteger(selected)) throw new VindexError('input', 'Выберите модификацию автомобиля.');
  }
  if (cars.length > 1 && selected === undefined) {
    const choices = cars.map((car, i) => `${i + 1}: ${Object.values(describe(car)).filter(Boolean).join(' · ')}`);
    throw new VindexError('ambiguous_vehicle', `Найдено несколько модификаций. Укажите --vehicle N:\n${choices.join('\n')}`);
  }
  const car = cars[(selected ?? 1) - 1];
  if (!car) throw new VindexError('input', `Номер модификации должен быть от 1 до ${cars.length}.`);
  if (!car.ssd || !car.catalog || car.vehicleid == null) throw schemaError();
  const vehicleParams = { vehicleId: String(car.vehicleid), catalogId: car.catalog, ssd: car.ssd };
  const path = `/catalogs/original2/groups?${new URLSearchParams({ vin, ...vehicleParams })}`;
  const state = await catalogPage(session, path);
  const brand = clean(state.vehicleInfo?.makeName || car.makeName || car.brand);
  if (!brand || (!Array.isArray(state.generalGroups) && !Array.isArray(state.manufacturerGroups))) throw schemaError();
  const vehicle = describe(car);
  return {
    vin, vehicle, brand, vehicleParams, cacheIdentity: cars.length === 1 ? [vin, vehicleParams.vehicleId, car.date, vehicle] : null,
    groups: searchableGroups(state.generalGroups ?? []),
    categories: requireArray(state.manufacturerGroups ?? [])
  };
}

function diagramRows(entries, parentPosition, rows = []) {
  for (const item of requireArray(entries)) {
    if (item.match === false) continue;
    const position = clean(item.areas?.[0]?.code ?? parentPosition);
    if (item.unitDetails?.length) {
      // Заголовок объединяет левые и правые варианты. Его name/note иногда
      // скопированы с первого ребёнка и не относятся к остальным артикулам.
      diagramRows(item.unitDetails, position, rows);
    } else if (clean(item.oem) && clean(item.name || item.groupName)) {
      rows.push({ article: clean(item.oem), name: clean(item.name || item.groupName), note: clean(item.note), position });
    }
  }
  return rows;
}

function cached(read) {
  const cache = new Map();
  return (id, ...args) => {
    if (!cache.has(id)) cache.set(id, read(id, ...args));
    return cache.get(id);
  };
}

function catalogReader(ctx, session, cacheDir) {
  const params = { vin: ctx.vin, ...ctx.vehicleParams };
  return {
    quick: cached(async groupId => requireArray(await session.postJson('/api/parts/tree/general/group',
      { ...ctx.vehicleParams, groupId }, {}, { retryable: true }))),
    category: cached(async categoryId => {
      const state = await catalogPage(session, `/catalogs/original2/groups?${new URLSearchParams({ ...params, categoryId })}`);
      return requireArray(state.currentGroupItems);
    }),
    diagram: cached(async (unitId, unit, selector) => {
      const query = new URLSearchParams({ ...params, ...selector, ssd: unit.ssd, unitId });
      const path = `/catalogs/original2/unit?${query}`;
      const readRows = async () => {
        const { currentUnit } = await catalogPage(session, path);
        if (String(currentUnit?.unit?.unitid) !== unitId) throw schemaError();
        return diagramRows(currentUnit.unitDetails);
      };
      const rows = ctx.cacheIdentity
        ? await cachedDiagramRows(cacheDir, [...ctx.cacheIdentity, unitId], readRows)
        : await readRows();
      return { rows, source: EMEX + path };
    })
  };
}

function quickRows(unit) {
  return requireArray(unit.detailsMatch).filter(d => d.match !== false && clean(d.oem))
    .map(d => ({ name: clean(d.detailname), article: clean(d.oem) }));
}

async function resolvePart(request, ctx, reader) {
  const found = new Map();
  const unconfirmed = new Map();
  const errors = new Map();
  function failed(err) {
    const info = errorInfo(err);
    errors.set(info.message, info);
  }
  function consider(rows, unit, group, source) {
    const direction = bumperDirection(request, rows);
    const path = source ? `${group.path} / ${unit.name}${unit.code ? ` (${unit.code})` : ''}` : group.path;
    for (const row of rows) {
      if (!matchingRow(request, row, unit.name, group)) continue;
      const missing = matchQualifiers(request.qualifiers, [`${row.name} ${row.note ?? ''}`, unit.name, direction, group.path]);
      if (missing === null) continue;
      const c = { brand: ctx.brand, article: row.article, name: row.name, group: path };
      if (source) c.source = source;
      if (row.position) c.position = row.position;
      if (row.note && row.note !== row.name) c.note = row.note;
      if (missing.length) c.missing = missing;
      const target = missing.length ? unconfirmed : found;
      if (!target.has(partKey(c))) target.set(partKey(c), c);
    }
  }
  async function visit(unit, group, selector, fromQuick = false) {
    const summary = fromQuick ? quickRows(unit) : [];
    const familyDiagram = request.profile?.family.diagram.test(normalizedName(unit.name));
    if (fromQuick && request.profile && !familyDiagram && !summary.some(r => matchingRow(request, r, unit.name, group))) return;
    if (fromQuick && !request.profile && !request.qualifiers.length) {
      consider(summary, unit, group);
      return;
    }
    if (unit.unitid == null || !unit.ssd) {
      if (!fromQuick) throw schemaError();
      consider(summary, unit, group);
      return;
    }
    try {
      const { rows, source } = await reader.diagram(String(unit.unitid), unit, selector);
      // Быстрая группа может вернуть посторонние схемы. Только в схеме
      // нужного узла рассматриваем также позиции вне списка detailsMatch.
      const selected = fromQuick && !familyDiagram ? new Set(summary.map(r => key(r.article))) : null;
      consider(selected ? rows.filter(r => selected.has(key(r.article))) : rows, unit, group, source);
    } catch (err) {
      failed(err);
      consider(summary, unit, group);
    }
  }

  const family = request.profile?.family;
  let diagramsFound = false;
  if (family) {
    for (const category of ctx.categories.filter(c => family.category.test(normalizedName(c.name)))) {
      try {
        const categoryId = String(category.categoryid);
        const units = await reader.category(categoryId);
        for (const unit of units.filter(u => family.diagram.test(normalizedName(u.name)))) {
          diagramsFound = true;
          await visit(unit, { name: category.name, path: category.name }, { categoryId });
        }
      } catch (err) { failed(err); }
    }
  }
  const blocked = [...errors.values()].some(e => ['rate_limit', 'forbidden', 'auth'].includes(e.code));
  if (!diagramsFound && !blocked) {
    const groups = quickGroups(request, ctx.groups);
    if (new Set(groups.map(g => g.id)).size > 12) throw new VindexError('too_broad', 'Подходит больше 12 групп. Уточните название или узел детали.');
    for (const group of groups) {
      try {
        for (const unit of await reader.quick(group.id)) await visit(unit, group, { groupId: group.id }, true);
      } catch (err) { failed(err); }
    }
  }

  for (const id of found.keys()) unconfirmed.delete(id);
  const part = { query: request.query, candidates: [...found.values()], status: found.size ? 'found' : 'not_found' };
  const messages = request.context ? [request.context] : [];
  if (found.size > 1) messages.push('Найдено несколько позиций. Сверьте номер на схеме и условия применимости; цены указаны отдельно.');
  if (unconfirmed.size) {
    part.unconfirmed = [...unconfirmed.values()];
    if (!found.size) part.status = 'needs_confirmation';
  }
  if (errors.size) {
    part.status = found.size || unconfirmed.size ? 'partial' : 'error';
    part.code = errors.values().next().value.code;
    messages.push(...errors.keys());
  } else if (part.status === 'not_found') {
    messages.push('В каталоге этой модификации не найдено подходящего OEM-номера.');
  }
  if (messages.length) part.message = messages.join(' ');
  return part;
}

export async function resolveVin(inputVin, queries, { selected, session, cacheDir = session ? null : diagramCacheDir(), chooseVehicle, onPart } = {}) {
  const vin = vinNumber(inputVin);
  const requests = partQueries(queries);
  const intervalMs = process.env.VINDEX_REQUEST_INTERVAL_MS ?? (requests.some(r => r.profile) ? 12_000 : 1000);
  session ??= new HttpSession(EMEX, { intervalMs });
  const ctx = await vehicleContext(session, vin, selected, chooseVehicle);
  const reader = catalogReader(ctx, session, cacheDir);
  const parts = [];
  for (const request of requests) {
    onPart?.(request.query, parts.length + 1, requests.length);
    try {
      parts.push(await resolvePart(request, ctx, reader));
    } catch (err) {
      parts.push({ query: request.query, candidates: [], status: 'error', ...errorInfo(err) });
    }
  }
  return { vin, vehicle: ctx.vehicle, source: `${EMEX}/catalogs/original2/modifications?vin=${vin}`, parts };
}
