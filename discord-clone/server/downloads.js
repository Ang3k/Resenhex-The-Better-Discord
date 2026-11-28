// Downloads dos apps. O script deploy/publicar-app.ps1 coloca aqui o instalador de Windows e o
// latest.yml gerados pelo electron-builder; o app instalado consulta o latest.yml para se atualizar.
// Do mesmo jeito, o app de Linux: o AppImage e o latest-linux.yml (o AppImage se atualiza por ele) e o
// pacote .deb da mesma versão (quem usa o .deb baixa o novo pela página /baixar).
// O deploy/publicar-android.ps1 coloca o APK do Android e o android.json que aponta para ele.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const INSTALLER = /^[A-Za-z0-9._-]+\.exe$/;
const APK = /^Resenhex-[0-9.]+\.apk$/;
const APPIMAGE = /^Resenhex-[0-9.]+\.AppImage$/;
const DEB = /^resenhex_[0-9.]+_amd64\.deb$/;
// Arquivos que a atualização do app baixa aos pedaços (só o que mudou).
const RANGED = (file) => INSTALLER.test(file) || APPIMAGE.test(file);
const CONTENT_TYPES = [
  ['.exe', 'application/vnd.microsoft.portable-executable'],
  ['.apk', 'application/vnd.android.package-archive'],
  ['.AppImage', 'application/vnd.appimage'],
  ['.deb', 'application/vnd.debian.binary-package'],
];
const contentType = (file) => CONTENT_TYPES.find(([ext]) => file.endsWith(ext))?.[1] || 'application/octet-stream';
const STORE_ID = /^[0-9A-Z]{12}$/; // ID da Microsoft Store, ex.: 9NBLGGH4R32N

// Com o app aprovado na Microsoft Store, a página /baixar entrega o instalador da própria
// Microsoft (assinado por ela, sem o aviso de "fonte desconhecida"). O .exe continua como opção.
function storeLinks(id) {
  if (!id || !STORE_ID.test(id)) return null;
  return {
    id,
    installer: `https://get.microsoft.com/installer/download/${id}?cid=website_cta_psi`,
    page: `https://apps.microsoft.com/detail/${id}`,
  };
}

// Lê o latest.yml ou o latest-linux.yml (formato fixo do electron-builder) sem depender de uma biblioteca de YAML.
function readYml(dir, name, pattern) {
  let text;
  try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return null; }
  const fields = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9]+):\s*'?([^']*?)'?\s*$/.exec(line); // só chaves do primeiro nível
    if (match && match[2]) fields[match[1]] = match[2];
  }
  const field = (key) => fields[key];
  const file = field('path');
  const version = field('version');
  if (!file || !version || !pattern.test(file)) return null;
  const size = fileSize(dir, file);
  if (size == null) return null;
  return { version, file, size, releaseDate: field('releaseDate') || null };
}

function fileSize(dir, file) {
  try { return fs.statSync(path.join(dir, file)).size; } catch { return null; }
}

const readRelease = (dir) => readYml(dir, 'latest.yml', INSTALLER);

// App de Linux: o AppImage do latest-linux.yml e, se já foi enviado, o .deb da mesma versão.
function readLinux(dir) {
  const release = readYml(dir, 'latest-linux.yml', APPIMAGE);
  if (!release) return null;
  const debFile = `resenhex_${release.version}_amd64.deb`;
  const debSize = DEB.test(debFile) ? fileSize(dir, debFile) : null;
  return {
    ...release, url: '/download/' + encodeURIComponent(release.file),
    deb: debSize == null ? null : { file: debFile, size: debSize, url: '/download/' + encodeURIComponent(debFile) },
  };
}

// O app Android só abre o site, então quase nunca muda: o android.json diz qual APK é o atual.
function readAndroid(dir) {
  let info;
  try { info = JSON.parse(fs.readFileSync(path.join(dir, 'android.json'), 'utf8')); } catch { return null; }
  if (!info || typeof info.version !== 'string' || !APK.test(info.file)) return null;
  let size;
  try { size = fs.statSync(path.join(dir, info.file)).size; } catch { return null; }
  return { version: info.version, file: info.file, size, url: '/download/' + encodeURIComponent(info.file) };
}

// A atualização do app baixa só os trechos do instalador que mudaram, pedindo várias faixas
// de uma vez (Range: bytes=0-99,500-899). O express.static só atende uma faixa por pedido,
// então as respostas com várias faixas (multipart/byteranges) são montadas aqui.
function multipleRanges(dir) {
  return (req, res, next) => {
    const file = req.params.file;
    if (!RANGED(file) || !req.headers.range) return next();
    let size;
    try { size = fs.statSync(path.join(dir, file)).size; } catch { return next(); }
    // Uma parte por faixa pedida, na mesma ordem: o atualizador depende dessa correspondência.
    const ranges = req.range(size);
    if (!Array.isArray(ranges) || ranges.type !== 'bytes' || ranges.length < 2) return next();

    const boundary = crypto.randomBytes(16).toString('hex');
    const parts = ranges.map(({ start, end }) => ({
      start, end,
      head: Buffer.from(`--${boundary}\r\nContent-Type: ${contentType(file)}\r\nContent-Range: bytes ${start}-${end}/${size}\r\n\r\n`),
    }));
    const tail = Buffer.from(`--${boundary}--\r\n`);
    const length = parts.reduce((sum, part) => sum + part.head.length + (part.end - part.start + 1) + 2, tail.length);
    res.status(206).set({
      'Content-Type': `multipart/byteranges; boundary=${boundary}`,
      'Content-Length': String(length),
      'Cache-Control': 'public, max-age=31536000, immutable',
    });

    let index = 0;
    let current = null;
    const sendNext = () => {
      if (res.destroyed) return;
      if (index === parts.length) return res.end(tail);
      const part = parts[index++];
      res.write(part.head);
      current = fs.createReadStream(path.join(dir, file), { start: part.start, end: part.end });
      current.on('error', () => res.destroy());
      current.on('end', () => { res.write('\r\n'); sendNext(); });
      current.pipe(res, { end: false });
    };
    res.on('close', () => current?.destroy());
    sendNext();
  };
}

function downloadRoutes(dir, { storeId } = {}) {
  const router = express.Router();
  const store = storeLinks(storeId);
  router.get('/download/info', (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    const release = readRelease(dir);
    const android = readAndroid(dir);
    const linux = readLinux(dir);
    const extra = { ...(android && { android }), ...(linux && { linux }) };
    if (!release) return res.status(store || android || linux ? 200 : 404).json({ available: false, store, ...extra });
    res.json({ available: true, ...release, url: '/download/' + encodeURIComponent(release.file), store, ...extra });
  });
  // Link fixo para mandar aos amigos: sempre aponta para a versão mais nova.
  router.get('/download/Resenhex-Setup.exe', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const release = readRelease(dir);
    if (!release) return res.redirect(302, '/baixar');
    res.redirect(302, '/download/' + encodeURIComponent(release.file));
  });
  // Links fixos do Linux: o AppImage e o .deb mais novos.
  router.get('/download/Resenhex.AppImage', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const linux = readLinux(dir);
    res.redirect(302, linux ? linux.url : '/baixar');
  });
  router.get('/download/Resenhex.deb', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const linux = readLinux(dir);
    res.redirect(302, linux?.deb ? linux.deb.url : '/baixar');
  });
  router.get('/download/Resenhex.apk', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const android = readAndroid(dir);
    res.redirect(302, android ? android.url : '/baixar');
  });
  router.get('/download/:file', multipleRanges(dir));
  // Downloads are app releases only. Old character models/runtimes must not
  // remain downloadable merely because a previous release left them on disk.
  router.use('/download', (req, res, next) => {
    let file;
    try { file = decodeURIComponent(req.path).slice(1); } catch { return res.sendStatus(404); }
    const release = INSTALLER.test(file) || APK.test(file) || /^[A-Za-z0-9._-]+\.exe\.blockmap$/.test(file)
      || APPIMAGE.test(file) || DEB.test(file)
      || file === 'latest.yml' || file === 'latest-linux.yml' || file === 'android.json';
    if (!release) return res.sendStatus(404);
    next();
  });
  router.use('/download', express.static(dir, {
    index: false, redirect: false,
    setHeaders(res, file) {
      // O latest.yml muda a cada versão; instaladores têm a versão no nome e nunca mudam.
      if (file.endsWith('.yml') || file.endsWith('.json')) res.set('Cache-Control', 'no-cache');
      else res.set('Cache-Control', 'public, max-age=31536000, immutable');
      if (/\.(exe|apk|AppImage|deb)$/.test(file)) res.set('Content-Type', contentType(file));
    },
  }));
  return router;
}

module.exports = { downloadRoutes, readRelease, readAndroid, readLinux };
