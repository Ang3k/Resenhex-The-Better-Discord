const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { downloadRoutes, readRelease, readLinux } = require('../server/downloads');

const LATEST = `version: 1.2.0
files:
  - url: Resenhex-Setup-1.2.0.exe
    sha512: abc==
    size: 11
path: Resenhex-Setup-1.2.0.exe
sha512: abc==
releaseDate: '2026-09-30T12:00:00.000Z'
`;

async function serve(t, dir, options) {
  const app = express();
  app.use(downloadRoutes(dir, options));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return (url, init = {}) => fetch(base + url, { redirect: 'manual', ...init });
}

function releaseDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resenhex-downloads-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('sem versão publicada, o link fixo leva para a página de download', async (t) => {
  const get = await serve(t, releaseDir(t));
  assert.equal((await get('/download/info')).status, 404);
  const res = await get('/download/Resenhex-Setup.exe');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/baixar');
  assert.equal((await get('/download/latest.yml')).status, 404);
});

test('character models and runtimes cannot be served from old release files', async (t) => {
  const dir = releaseDir(t);
  fs.mkdirSync(path.join(dir, 'voices'));
  fs.writeFileSync(path.join(dir, 'voices', 'naruto.onnx'), 'old model');
  fs.writeFileSync(path.join(dir, 'voices', 'runtime.zip'), 'old runtime');
  fs.writeFileSync(path.join(dir, 'naruto.onnx'), 'old top-level model');
  fs.writeFileSync(path.join(dir, 'Resenhex-Setup-1.2.0.exe.blockmap'), 'blockmap');
  const get = await serve(t, dir);
  for (const url of ['/download/voices/naruto.onnx', '/download/%76oices/naruto.onnx', '/download/voices/runtime.zip', '/download/naruto.onnx']) {
    assert.equal((await get(url)).status, 404, url);
  }
  assert.equal(await (await get('/download/Resenhex-Setup-1.2.0.exe.blockmap')).text(), 'blockmap');
});

test('publica a versão mais nova, o latest.yml e o instalador', async (t) => {
  const dir = releaseDir(t);
  fs.writeFileSync(path.join(dir, 'latest.yml'), LATEST);
  fs.writeFileSync(path.join(dir, 'Resenhex-Setup-1.2.0.exe'), 'instalador!');
  assert.deepEqual(readRelease(dir), { version: '1.2.0', file: 'Resenhex-Setup-1.2.0.exe', size: 11, releaseDate: '2026-09-30T12:00:00.000Z' });
  const get = await serve(t, dir);

  const info = await (await get('/download/info')).json();
  assert.equal(info.version, '1.2.0');
  assert.equal(info.url, '/download/Resenhex-Setup-1.2.0.exe');

  const latest = await get('/download/Resenhex-Setup.exe');
  assert.equal(latest.status, 302);
  assert.equal(latest.headers.get('location'), '/download/Resenhex-Setup-1.2.0.exe');

  const yml = await get('/download/latest.yml');
  assert.equal(yml.headers.get('cache-control'), 'no-cache');
  assert.equal(await yml.text(), LATEST);

  const exe = await get('/download/Resenhex-Setup-1.2.0.exe');
  assert.equal(exe.status, 200);
  assert.match(exe.headers.get('cache-control'), /immutable/);
  assert.equal(await exe.text(), 'instalador!');
});

test('atende várias faixas de bytes, como a atualização diferencial do app pede', async (t) => {
  const dir = releaseDir(t);
  const content = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
  fs.writeFileSync(path.join(dir, 'Resenhex-Setup-1.2.0.exe'), content);
  const get = await serve(t, dir);
  const exe = '/download/Resenhex-Setup-1.2.0.exe';
  const multi = await get(exe, { headers: { Range: 'bytes=0-3,10-12,30-35' } });
  assert.equal(multi.status, 206);
  const type = multi.headers.get('content-type');
  const boundary = /^multipart\/byteranges; boundary=(\w+)$/.exec(type)?.[1];
  assert.ok(boundary, type);
  const body = Buffer.from(await multi.arrayBuffer());
  assert.equal(Number(multi.headers.get('content-length')), body.length);
  const text = body.toString('latin1');
  const pieces = text.split(`--${boundary}`).slice(1, -1).map((part) => {
    const [head, data] = part.split('\r\n\r\n');
    return { range: /Content-Range: bytes (\S+)/.exec(head)[1], data: data.slice(0, -2) };
  });
  assert.deepEqual(pieces, [
    { range: '0-3/36', data: '0123' },
    { range: '10-12/36', data: 'abc' },
    { range: '30-35/36', data: 'uvwxyz' },
  ]);
  assert.ok(text.endsWith(`--${boundary}--\r\n`));

  // Faixas vizinhas continuam separadas: o atualizador conta uma parte por faixa pedida.
  const adjacent = await get(exe, { headers: { Range: 'bytes=0-1,2-3' } });
  const adjacentText = Buffer.from(await adjacent.arrayBuffer()).toString('latin1');
  assert.equal((adjacentText.match(/Content-Range/g) || []).length, 2);

  const single = await get(exe, { headers: { Range: 'bytes=5-9' } });
  assert.equal(single.status, 206);
  assert.equal(await single.text(), '56789');
});

test('ignora latest.yml incompleto ou apontando para fora da pasta', async (t) => {
  const dir = releaseDir(t);
  fs.writeFileSync(path.join(dir, 'latest.yml'), LATEST.replace('Resenhex-Setup-1.2.0.exe\nsha512', '../server.js\nsha512'));
  assert.equal(readRelease(dir), null);
  fs.writeFileSync(path.join(dir, 'latest.yml'), LATEST);
  assert.equal(readRelease(dir), null, 'instalador ainda não enviado');
  const get = await serve(t, dir);
  assert.ok([403, 404].includes((await get('/download/..%2Fserver.js')).status));
});

test('com o ID da Microsoft Store, a página recebe o instalador oficial e o .exe continua como opção', async (t) => {
  const dir = releaseDir(t);
  const onlyStore = await serve(t, dir, { storeId: '9NBLGGH4R32N' });
  const store = { id: '9NBLGGH4R32N', installer: 'https://get.microsoft.com/installer/download/9NBLGGH4R32N?cid=website_cta_psi', page: 'https://apps.microsoft.com/detail/9NBLGGH4R32N' };
  const res = await onlyStore('/download/info');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { available: false, store });

  fs.writeFileSync(path.join(dir, 'latest.yml'), LATEST);
  fs.writeFileSync(path.join(dir, 'Resenhex-Setup-1.2.0.exe'), 'instalador!');
  const info = await (await onlyStore('/download/info')).json();
  assert.equal(info.url, '/download/Resenhex-Setup-1.2.0.exe');
  assert.deepEqual(info.store, store);

  const invalid = await serve(t, dir, { storeId: 'javascript:alert(1)' });
  assert.equal((await (await invalid('/download/info')).json()).store, null);
});

test('publica o APK do Android pelo android.json, com link fixo para o mais novo', async (t) => {
  const dir = releaseDir(t);
  const get = await serve(t, dir);
  const before = await get('/download/Resenhex.apk');
  assert.equal(before.headers.get('location'), '/baixar');

  fs.writeFileSync(path.join(dir, 'Resenhex-1.0.0.apk'), 'apk!');
  fs.writeFileSync(path.join(dir, 'android.json'), JSON.stringify({ version: '1.0.0', file: 'Resenhex-1.0.0.apk' }));
  const info = await (await get('/download/info')).json();
  assert.equal(info.available, false);
  assert.deepEqual(info.android, { version: '1.0.0', file: 'Resenhex-1.0.0.apk', size: 4, url: '/download/Resenhex-1.0.0.apk' });

  const latest = await get('/download/Resenhex.apk');
  assert.equal(latest.status, 302);
  assert.equal(latest.headers.get('cache-control'), 'no-store');
  assert.equal(latest.headers.get('location'), '/download/Resenhex-1.0.0.apk');
  const apk = await get('/download/Resenhex-1.0.0.apk');
  assert.equal(apk.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(await apk.text(), 'apk!');
  assert.equal((await get('/download/android.json')).headers.get('cache-control'), 'no-cache');
});

test('ignora um android.json que aponta para fora do padrão', async (t) => {
  const dir = releaseDir(t);
  fs.writeFileSync(path.join(dir, 'android.json'), JSON.stringify({ version: '1.0.0', file: '../data.json' }));
  const get = await serve(t, dir);
  assert.equal((await get('/download/Resenhex.apk')).headers.get('location'), '/baixar');
});

const LATEST_LINUX = `version: 1.5.0
files:
  - url: Resenhex-1.5.0.AppImage
    sha512: abc==
    size: 9
    blockMapSize: 3
  - url: resenhex_1.5.0_amd64.deb
    sha512: def==
    size: 4
path: Resenhex-1.5.0.AppImage
sha512: abc==
releaseDate: '2026-11-28T12:00:00.000Z'
`;

test('publica o app de Linux: AppImage pelo latest-linux.yml e o .deb da mesma versão', async (t) => {
  const dir = releaseDir(t);
  const get = await serve(t, dir);
  assert.equal((await get('/download/Resenhex.AppImage')).headers.get('location'), '/baixar');
  assert.equal((await get('/download/Resenhex.deb')).headers.get('location'), '/baixar');
  assert.equal((await get('/download/latest-linux.yml')).status, 404);

  fs.writeFileSync(path.join(dir, 'latest-linux.yml'), LATEST_LINUX);
  fs.writeFileSync(path.join(dir, 'Resenhex-1.5.0.AppImage'), 'appimage!');
  assert.equal(readLinux(dir).deb, null, 'o .deb ainda não foi enviado');
  let info = await get('/download/info');
  assert.equal(info.status, 200, 'só o Linux publicado já responde');
  assert.equal((await info.json()).linux.deb, null);
  assert.equal((await get('/download/Resenhex.deb')).headers.get('location'), '/baixar');

  fs.writeFileSync(path.join(dir, 'resenhex_1.5.0_amd64.deb'), 'deb!');
  info = await (await get('/download/info')).json();
  assert.equal(info.available, false, 'sem o instalador de Windows');
  assert.deepEqual(info.linux, {
    version: '1.5.0', file: 'Resenhex-1.5.0.AppImage', size: 9, releaseDate: '2026-11-28T12:00:00.000Z', url: '/download/Resenhex-1.5.0.AppImage',
    deb: { file: 'resenhex_1.5.0_amd64.deb', size: 4, url: '/download/resenhex_1.5.0_amd64.deb' },
  });

  const appImage = await get('/download/Resenhex.AppImage');
  assert.equal(appImage.status, 302);
  assert.equal(appImage.headers.get('cache-control'), 'no-store');
  assert.equal(appImage.headers.get('location'), '/download/Resenhex-1.5.0.AppImage');
  assert.equal((await get('/download/Resenhex.deb')).headers.get('location'), '/download/resenhex_1.5.0_amd64.deb');

  const yml = await get('/download/latest-linux.yml');
  assert.equal(yml.headers.get('cache-control'), 'no-cache');
  assert.equal(await yml.text(), LATEST_LINUX);
  const file = await get('/download/Resenhex-1.5.0.AppImage');
  assert.equal(file.headers.get('content-type'), 'application/vnd.appimage');
  assert.match(file.headers.get('cache-control'), /immutable/);
  assert.equal(await file.text(), 'appimage!');
  const deb = await get('/download/resenhex_1.5.0_amd64.deb');
  assert.equal(deb.headers.get('content-type'), 'application/vnd.debian.binary-package');
  assert.equal(await deb.text(), 'deb!');

  // A atualização do AppImage baixa só os trechos que mudaram, várias faixas por pedido.
  const ranges = await get('/download/Resenhex-1.5.0.AppImage', { headers: { Range: 'bytes=0-1,4-5' } });
  assert.equal(ranges.status, 206);
  const text = Buffer.from(await ranges.arrayBuffer()).toString('latin1');
  assert.match(text, /Content-Type: application\/vnd\.appimage/);
  assert.equal((text.match(/Content-Range/g) || []).length, 2);
});

test('com Windows e Linux publicados, a página recebe os dois', async (t) => {
  const dir = releaseDir(t);
  fs.writeFileSync(path.join(dir, 'latest.yml'), LATEST);
  fs.writeFileSync(path.join(dir, 'Resenhex-Setup-1.2.0.exe'), 'instalador!');
  fs.writeFileSync(path.join(dir, 'latest-linux.yml'), LATEST_LINUX);
  fs.writeFileSync(path.join(dir, 'Resenhex-1.5.0.AppImage'), 'appimage!');
  const info = await (await (await serve(t, dir))('/download/info')).json();
  assert.equal(info.available, true);
  assert.equal(info.version, '1.2.0');
  assert.equal(info.linux.version, '1.5.0');
});

test('ignora um latest-linux.yml que aponta para outro arquivo, e nomes de Linux fora do padrão', async (t) => {
  const dir = releaseDir(t);
  fs.writeFileSync(path.join(dir, 'latest-linux.yml'), LATEST_LINUX.replace('path: Resenhex-1.5.0.AppImage', 'path: ../server.js'));
  fs.writeFileSync(path.join(dir, 'Resenhex-1.5.0.AppImage'), 'appimage!');
  assert.equal(readLinux(dir), null);
  fs.writeFileSync(path.join(dir, 'outro.AppImage'), 'x');
  fs.writeFileSync(path.join(dir, 'resenhex_1.5.0_arm64.deb'), 'x');
  const get = await serve(t, dir);
  assert.equal((await get('/download/outro.AppImage')).status, 404);
  assert.equal((await get('/download/resenhex_1.5.0_arm64.deb')).status, 404);
});
