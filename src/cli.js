#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { forgetAccount, saveAccount } from './credentials.js';
import { errorInfo, requiredText, VindexError } from './model.js';
import { csvReport, tableReport } from './output.js';
import { catalogs, collect, quoteResolution } from './search.js';
import { resolveVin } from './vin.js';

const help = `vindex — подбор автозапчастей и сравнение цен

  vindex search --vin VIN --part "масляный фильтр" [--part "воздушный фильтр"]
  vindex quote --brand TOYOTA --article 90915-YZZJ1
  vindex auth <каталог>       Сохранить логин и пароль в хранилище ОС
  vindex forget <каталог>     Удалить сохранённые данные
  vindex catalogs            Список каталогов

Параметры search и quote:
  --catalog ID               По умолчанию все пять; можно повторить или перечислить через запятую
  --mode auto|retail|account Авто: кабинет при наличии учётных данных, иначе розница
  --format table|json|csv    Формат отчёта (по умолчанию table)
  --output ПУТЬ              Записать в новый файл вместо стандартного вывода
  --limit N                  Строк на каталог и артикул в таблице (по умолчанию 5)
  --vehicle N                Выбрать модификацию, если VIN неоднозначен (только search)

Каталоги: ${Object.keys(catalogs).join(', ')}.
Без установки команды vindex используйте: node src/cli.js <команда>.`;

function inputError(text) { return new VindexError('input', text); }

function catalogId(id) {
  if (!Object.hasOwn(catalogs, id)) throw inputError(`Неизвестный каталог. Возможные ID: ${Object.keys(catalogs).join(', ')}.`);
  return id;
}

function positive(value, option) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw inputError(`${option}: ожидается целое положительное число.`);
  return Number(value);
}

async function authCommand(id) {
  if (!process.stdin.isTTY) throw inputError('Для auth нужен интерактивный терминал. В скриптах используйте переменные окружения.');
  const { input, password } = await import('@inquirer/prompts');
  const nonempty = s => s.trim().length > 0 || 'Введите значение.';
  const label = id === 'autopiter' ? 'Номер клиента (UserID)' : 'Логин';
  const account = { login: (await input({ message: `${catalogs[id].name} — ${label}:`, validate: nonempty })).trim() };
  account.password = await password({ message: 'Пароль:', mask: '*', validate: value => Boolean(value) || 'Введите пароль.' });
  if (id === 'armtek') {
    account.vkorg = (await input({ message: 'Сбытовая организация (VKORG):', validate: nonempty })).trim();
    account.buyer = (await input({ message: 'Код покупателя (KUNNR_RG):', validate: nonempty })).trim();
  }
  await saveAccount(id, account);
  console.log(`Данные для ${catalogs[id].name} сохранены. Вход будет проверен при поиске.`);
}

async function main(args) {
  const [command, ...rest] = args;
  if (!command || ['help', '--help', '-h'].includes(command) || rest.includes('--help')) return console.log(help);
  if (command === 'catalogs') {
    if (rest.length) throw inputError('Команда catalogs не принимает параметров.');
    for (const [id, info] of Object.entries(catalogs)) console.log(`${id.padEnd(10)} ${info.name.padEnd(12)} ${info.url}`);
    return;
  }
  if (['auth', 'forget'].includes(command)) {
    if (rest.length !== 1) throw inputError(`Использование: vindex ${command} <каталог>`);
    const id = catalogId(rest[0]);
    if (command === 'auth') return authCommand(id);
    console.log(await forgetAccount(id) ? 'Сохранённые данные удалены.' : 'Сохранённых данных нет.');
    return;
  }
  if (!['search', 'quote'].includes(command)) throw inputError('Неизвестная команда. Справка: vindex --help');
  const str = { type: 'string' };
  const multi = { type: 'string', multiple: true };
  let values;
  try {
    ({ values } = parseArgs({ args: rest, options: {
      catalog: multi, mode: str, format: str, output: str, limit: str,
      ...(command === 'search' ? { vin: str, part: multi, vehicle: str } : { brand: str, article: str })
    } }));
  } catch { throw inputError('Неверные параметры команды. Справка: vindex --help'); }
  const suppliers = [...new Set((values.catalog ?? Object.keys(catalogs)).flatMap(s => s.split(',')).map(s => catalogId(s.trim())))];
  const mode = values.mode ?? 'auto';
  if (!['auto', 'retail', 'account'].includes(mode)) throw inputError('--mode: auto, retail или account.');
  const format = values.format ?? 'table';
  if (!['table', 'json', 'csv'].includes(format)) throw inputError('--format: table, json или csv.');
  const limit = positive(values.limit ?? '5', '--limit');
  let resolution;
  if (command === 'search') {
    if (!values.part?.length) throw inputError('Укажите хотя бы одну деталь через --part.');
    const parts = [...new Set(values.part.map(v => requiredText(v, 'название детали')))];
    const selected = values.vehicle !== undefined ? positive(values.vehicle, '--vehicle') : undefined;
    resolution = await resolveVin(values.vin, parts, { selected });
  } else {
    resolution = quoteResolution(values.brand, values.article);
  }
  const report = await collect(resolution, { suppliers, mode });
  const output = format === 'json' ? JSON.stringify(report, null, 2) + '\n' : format === 'csv' ? csvReport(report) : tableReport(report, limit);
  if (values.output !== undefined) {
    try { await writeFile(values.output, output, { encoding: 'utf8', flag: 'wx' }); }
    catch (err) { throw new VindexError('file', err.code === 'EEXIST' ? 'Файл отчёта уже существует. Выберите новое имя.' : 'Не удалось записать файл отчёта.'); }
    console.error(`Отчёт: ${values.output}`);
  } else {
    process.stdout.write(output);
  }
  if ([...report.parts, ...report.results].some(r => ['partial', 'error'].includes(r.status))) process.exitCode = 2;
}

main(process.argv.slice(2)).catch(err => {
  if (err?.name === 'ExitPromptError') { process.exitCode = 130; return; }
  console.error(`vindex: ${errorInfo(err).message}`);
  process.exitCode = 1;
});
