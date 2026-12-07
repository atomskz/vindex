import { execFileSync } from 'node:child_process';
import { access, copyFile, cp, glob, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Для сборки нужен Windows и Node.js x64.');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(root, 'desktop');
const obj = join(desktop, 'obj');

async function keyringRuntime() {
  // Системному хранилищу нужен этот DLL даже на компьютере с установленным .NET Framework.
  const locations = [
    [process.env.VCToolsRedistDir, 'x64/Microsoft.VC*.CRT/vcruntime140.dll'],
    ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map(base =>
      [join(base, 'Microsoft Visual Studio'), '*/*/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT/vcruntime140.dll'])
  ];
  for (const [cwd, pattern] of locations) {
    if (!cwd) continue;
    for await (const path of glob(pattern, { cwd })) return join(cwd, path);
  }
  throw new Error('Для сборки нужен распространяемый компонент Visual C++ x64 (vcruntime140.dll из VC/Redist).');
}

await mkdir(obj, { recursive: true });
const stage = await mkdtemp(join(obj, 'payload-'));
const zip = `${stage}.zip`;
try {
  await copyFile(process.execPath, join(stage, 'node.exe'));
  const license = join(obj, `node-${process.version}-LICENSE`);
  try { await access(license); }
  catch {
    const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`);
    if (!response.ok) throw new Error('Не удалось получить лицензию Node.js для дистрибутива.');
    await writeFile(license, await response.text());
  }
  await copyFile(license, join(stage, 'NODE-LICENSE.txt'));
  await cp(join(root, 'src'), join(stage, 'src'), { recursive: true });
  await copyFile(join(root, 'package.json'), join(stage, 'package.json'));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || pkg.dev || (pkg.os && !pkg.os.includes('win32')) || (pkg.cpu && !pkg.cpu.includes('x64'))) continue;
    await cp(join(root, path), join(stage, path), { recursive: true });
  }
  await copyFile(await keyringRuntime(), join(stage, 'node_modules', '@napi-rs', 'keyring-win32-x64-msvc', 'vcruntime140.dll'));
  execFileSync('tar.exe', ['-a', '-c', '-f', zip, '-C', stage, '.'], { stdio: 'inherit' });
  await rename(zip, join(obj, 'engine.zip'));
  const { version } = JSON.parse(await readFile(join(stage, 'package.json'), 'utf8'));
  execFileSync('dotnet', ['build', 'Vindex.csproj', '-c', 'Release', `-p:Version=${version}`, '--nologo'], { cwd: desktop, stdio: 'inherit' });
  const dist = join(root, 'dist');
  await mkdir(dist, { recursive: true });
  await copyFile(join(desktop, 'bin', 'Release', 'net48', 'Vindex.exe'), join(dist, 'Vindex.exe'));
  console.log(`Готово: ${join(dist, 'Vindex.exe')}`);
} finally {
  await rm(stage, { recursive: true, force: true });
  await rm(zip, { force: true });
}
