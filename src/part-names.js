import { clean, VindexError } from './model.js';

export const normalizedName = text => clean(text).toLowerCase().replaceAll('ё', 'е');

const axes = [
  ['перед', 'задн'], ['лев', 'прав'], ['верхн', 'нижн'],
  ['led', 'галоген', 'ксенон'], ['рефлектор', 'линза']
];
const labels = {
  перед: 'передний', задн: 'задний', лев: 'левый', прав: 'правый', верхн: 'верхний', нижн: 'нижний',
  led: 'LED', галоген: 'галоген', ксенон: 'ксенон', рефлектор: 'рефлекторная оптика', линза: 'линзованная оптика'
};
const stopWords = new Set(['для', 'на', 'и', 'с', 'в', 'по', 'от']);
const forms = [
  [/^(?:спереди|перед|передн[а-я]*|пд)$/, 'перед'], [/^(?:сзади|задн[а-я]*)$/, 'задн'],
  [/^(?:слева|лев(?:ая|ый|ое|ые|ую|ой|ого|ом|ых)?)$/, 'лев'],
  [/^(?:справа|прав(?:ая|ый|ое|ые|ую|ой|ого|ом|ых)?)$/, 'прав'],
  [/^(?:верхн[а-я]*|сверху|врх)$/, 'верхн'], [/^(?:нижн[а-я]*|снизу|нж)$/, 'нижн'],
  [/^(?:led|светодиод[а-я]*)$/, 'led'], [/^галоген/, 'галоген'], [/^(?:би)?ксенон/, 'ксенон'],
  [/^рефлекторн/, 'рефлектор'], [/^(?:линзован|линзов|проекционн)/, 'линза'],
  [/^масл(?:о|а|ян)/, 'масл'], [/^зам(?:ок|к[а-я]*)$/, 'замок'], [/^пет(?:л|ел)/, 'петля'],
  [/^крыл(?:о|а|у|е|ом|ья|ьев)$/, 'крыло'], [/^панел/, 'панель'], [/^креплен/, 'крепление'],
  [/^усилител/, 'усилитель'], [/^направляющ/, 'направляющая'], [/^решет(?:к|ок)/, 'решетка']
];

function words(text) {
  // В каталогах встречается склейка «спередиD >>» перед датой применимости.
  const tokens = normalizedName(text).match(/[а-я]+|[a-z]+|\d+|\p{L}+/gu) ?? [];
  return tokens.filter(t => !stopWords.has(t)).map(token => {
    for (const [pattern, root] of forms) if (pattern.test(token)) return root;
    const root = token.match(/^(колод|фильтр|салон|тормоз|воздуш|свеч|зажиган|бампер|капот|радиатор|телевизор|кронштейн)/);
    return root?.[1] ?? token.replace(/(?:иями|ами|ого|его|ая|яя|ые|ие|ый|ий|ой|ов|ей|ом|ам|а|я|ы|и|у)$/u, '');
  }).filter(Boolean);
}

const body = /кузов|кузовн|body/;
const bumper = { category: body, diagram: /^(?:(?:передний|задний) )?бампер|^облицовка бампера/, quick: /^бампер/ };
const bonnet = { category: body, diagram: /^(?:капот|крышка моторного отсека|замок капота|петли капота)/, quick: /^капот|^крышка моторного отсека/ };
const wing = { category: body, diagram: /^(?:(?:переднее|заднее) )?крыло/, quick: /^крыло/ };
const frontPanel = { category: body, diagram: /^(?:передняя несущая панель|рамка радиатора|(?:панель|стенка).*радиатора)/, quick: /передняя решетка|передняя панель|рамка радиатора/ };
const grille = { category: body, diagram: /^решетка радиатора|^облицовка радиатора/, quick: /передняя решетка|решетка радиатора/ };
const headlight = { category: /электр|освещ|оптик|свет|lighting/, diagram: /^(?:(?:основная|передняя|светодиодная) )?(?:блок[- ]?)?фар[аы](?:$|[ ,;/])/, quick: /^(?:основная фара|блок[- ]фара|фара)(?:$| \/ вставка| головн)/ };

// Имена узлов служат для навигации. Выражение row проверяется отдельно,
// только на названии самой позиции, никогда на пути раздела или примечании.
const bumperCover = {
  family: bumper, aliases: ['бампер', 'облицовка бампера'],
  row: /^(?:(?:передний|задний) )?бампер(?:$|[ ,;(])|^облицовка (?:переднего |заднего )?бампера/
};
const panel = {
  family: frontPanel, aliases: ['телевизор', 'панель телевизор', 'панель', 'стенка', 'рамка радиатора', 'панель радиатора', 'несущая панель'],
  row: /^(?:передняя (?:несущая )?(?:стенка|панель)|(?:стенка|панель) передняя|несущая панель|рамка радиатора|панель радиатора)/
};
const profiles = [
  bumperCover,
  { family: bumper, aliases: ['усилитель бампера', 'балка бампера', 'брус безопасности бампера'],
    row: /^(?:брус безопасности|(?:усилитель|балка|поперечина) (?:переднего |заднего )?бампера|усилитель$)/ },
  { family: bumper, aliases: ['крепление бампера', 'направляющая бампера', 'кронштейн бампера', 'держатель бампера'],
    row: /^(?:направляющий профиль|направляющая(?:$| бампера)|(?:крепление|кронштейн|держатель)(?:$| (?:переднего |заднего )?бампера))/ },
  { family: bonnet, aliases: ['капот', 'крышка моторного отсека'], row: /^капот(?:$|[ ,;(])|^крышка моторного отсека/ },
  { family: bonnet, aliases: ['петля капота', 'шарнир капота'], row: /^(?:петля|шарнир)(?:$|[ ;(]| капота)/ },
  { family: bonnet, aliases: ['замок капота', 'замок крышки капота'],
    row: /^замок(?:$|[ ;(])|^(?:(?:нижняя|верхняя) )?часть замка (?:крышки|капота)/ },
  { family: wing, aliases: ['крыло'], row: /^(?:(?:переднее|заднее) )?крыло(?:$|[ ,;(])/ },
  panel,
  { family: grille, aliases: ['решетка радиатора', 'радиаторная решетка'], row: /^решетка (?:облицовки )?радиатора|^радиаторная решетка|^решетка$/ },
  { family: headlight, aliases: ['фара', 'блок фара', 'основная фара', 'фара головного света'], row: headlight.diagram }
];

const signature = terms => [...new Set(terms)].sort().join(' ');
const byName = new Map(profiles.flatMap(p => p.aliases.map(alias => [signature(words(alias)), p])));

export function partQueries(queries) {
  const requests = queries.map(query => {
    const terms = words(query);
    const qualifiers = terms.filter(t => Object.hasOwn(labels, t));
    const base = terms.filter(t => !Object.hasOwn(labels, t));
    let profile = byName.get(signature(base));
    // «Панель» без контекста может быть и приборной панелью.
    if (profile === panel && base.length === 1 && base[0] !== 'телевизор' && !qualifiers.includes('перед')) profile = undefined;
    return { query, base, qualifiers, profile };
  });
  const direction = requests.filter(r => r.profile === bumperCover)
    .flatMap(r => r.qualifiers.filter(q => axes[0].includes(q)));
  if (new Set(direction).size === 1) {
    for (const r of requests) {
      if (r.profile?.family !== bumper || r.profile === bumperCover || r.qualifiers.some(q => axes[0].includes(q))) continue;
      r.qualifiers.push(direction[0]);
      r.context = `Узел: ${labels[direction[0]]} бампер (указан в том же списке).`;
    }
  }
  return requests;
}

export function matchQualifiers(qualifiers, descriptions) {
  const scopes = descriptions.map(words);
  const missing = [];
  for (const axis of axes) {
    const requested = axis.filter(t => qualifiers.includes(t));
    if (!requested.length) continue;
    const scope = scopes.find(tokens => axis.some(t => tokens.includes(t)));
    if (scope && requested.every(t => !scope.includes(t))) return null;
    if (!scope || axis.filter(t => scope.includes(t)).length !== 1 || requested.length !== 1) {
      missing.push(...requested.map(t => labels[t]));
    }
  }
  return missing;
}

export function bumperDirection(request, rows) {
  if (request.profile?.family !== bumper) return '';
  // Только направление самой облицовки характеризует весь бампер;
  // «слева» или «сверху» на соседней позиции не относится ко всей схеме.
  const covers = rows.filter(r => bumperCover.row.test(normalizedName(r.name)));
  const directions = new Set(covers.flatMap(r => words(`${r.name} ${r.note ?? ''}`).filter(t => axes[0].includes(t))));
  return directions.size === 1 ? labels[[...directions][0]] : '';
}

export function quickGroups(request, groups) {
  const { base, profile } = request;
  if (!base.length) throw new VindexError('input', 'Добавьте к уточнению название детали.');
  if (profile) return groups.filter(g => profile.family.quick.test(normalizedName(g.name))
    && matchQualifiers(request.qualifiers, [g.path]) !== null);
  const exact = groups.filter(g => signature(words(g.name)) === signature(base));
  if (exact.length) return exact;
  const scored = groups.map(group => {
    const leaf = words(group.name);
    const path = words(group.path);
    const score = base.filter(t => leaf.includes(t)).length * (base.length + 1) + base.filter(t => path.includes(t)).length;
    return { group, score };
  });
  const best = Math.max(0, ...scored.map(g => g.score));
  return best ? scored.filter(g => g.score === best).map(g => g.group) : [];
}

export function matchingRow(request, row, unitName, group) {
  if (request.profile) return request.profile.row.test(normalizedName(row.name).split(';')[0].trim());
  const own = words(row.name);
  const all = new Set([...own, ...words(unitName), ...words(group.name)]);
  if (!request.base.every(t => all.has(t))) return false;
  if (own.some(t => request.base.includes(t))) return true;
  // В одноимённой быстрой группе API уже отобрал позиции detailsMatch,
  // например «Фильтрующий элемент» для группы «Масляный фильтр».
  return signature(words(group.name)) === signature(request.base);
}
