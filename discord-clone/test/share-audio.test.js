// Som da transmissão no navegador (public/share-audio.js): o que cada navegador oferece, a lista
// de entradas de som e como o dispositivo escolhido é aberto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// O módulo roda noutro contexto (vm): os objetos dele são comparados pelo conteúdo.
const plain = (value) => JSON.parse(JSON.stringify(value));

function load(userAgent = '') {
  const context = { window: {}, navigator: { userAgent }, localStorage: null };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/share-audio.js'), 'utf8'), context);
  return context.window.ShareAudio;
}

const UA = {
  chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
  edgeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36 Edg/154.0.0.0',
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
  chromeLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
  chromeOs: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0',
  firefoxWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
};

test('what each browser offers: screen sound on Windows and Mac, only a tab on Linux Chrome, nothing on Firefox and Safari', () => {
  const S = load();
  const kind = (ua) => S.support({ userAgent: ua });
  assert.equal(kind(UA.chromeWindows), 'full');
  assert.equal(kind(UA.edgeWindows), 'full');
  assert.equal(kind(UA.chromeMac), 'full');
  assert.equal(kind(UA.chromeOs), 'full');
  assert.equal(kind(UA.chromeLinux), 'tab');
  assert.equal(kind(UA.firefoxLinux), 'none');
  assert.equal(kind(UA.firefoxWindows), 'none');
  assert.equal(kind(UA.safariMac), 'none');
  assert.equal(S.linux({ userAgent: UA.chromeLinux }), true);
  assert.equal(S.linux({ userAgent: UA.chromeOs }), false);
  assert.equal(S.browserName({ userAgent: UA.edgeWindows }), 'Edge');
  assert.equal(S.browserName({ userAgent: UA.firefoxLinux }), 'Firefox');
});

test('the list shows the computer sound first, hides the repeated entries and marks the microphone in use', () => {
  const S = load();
  const devices = [
    { kind: 'audioinput', deviceId: 'default', label: 'Padrão - Microfone (Realtek(R) Audio)' },
    { kind: 'audioinput', deviceId: 'communications', label: 'Comunicação - Microfone (Realtek(R) Audio)' },
    { kind: 'audioinput', deviceId: 'mic', label: 'Microfone (Realtek(R) Audio)' },
    { kind: 'audioinput', deviceId: 'mix', label: 'Mixagem estéreo (Realtek(R) Audio)' },
    { kind: 'audioinput', deviceId: 'monitor', label: 'Monitor of Built-in Audio Analog Stereo' },
    { kind: 'audioinput', deviceId: 'remap', label: 'Som_do_PC' },
    { kind: 'audiooutput', deviceId: 'speaker', label: 'Alto-falantes' },
  ];
  const list = S.inputs(devices, '');
  assert.deepEqual(plain(list.map((d) => d.id)), ['mix', 'monitor', 'remap', 'mic']);
  assert.deepEqual(plain(list.filter((d) => d.loopback).map((d) => d.id)), ['mix', 'monitor', 'remap']);
  assert.deepEqual(plain(list.filter((d) => d.mic).map((d) => d.id)), ['mic'], 'the system default microphone is recognised by name');
  assert.deepEqual(plain(S.inputs(devices, 'mix').filter((d) => d.mic).map((d) => d.id)), ['mix'], 'a chosen microphone is recognised by id');
  const unnamed = S.inputs([{ kind: 'audioinput', deviceId: 'x', label: '' }]);
  assert.deepEqual(plain(unnamed.map((d) => [d.label, d.named])), [['Entrada de som 1', false]]);
});

test('the chosen device opens without voice processing, and by name when its id changed', async () => {
  const S = load();
  const asked = [];
  const track = { kind: 'audio' };
  const media = (list) => ({
    enumerateDevices: async () => list,
    getUserMedia: async (constraints) => { asked.push(constraints); return { getAudioTracks: () => [track] }; },
  });
  assert.equal(await S.open(media([{ kind: 'audioinput', deviceId: 'mix', label: 'Mixagem estéreo' }]), { id: 'mix', label: 'Mixagem estéreo' }), track);
  assert.deepEqual(plain(asked[0].audio.deviceId), { exact: 'mix' });
  assert.equal(asked[0].audio.echoCancellation, false);
  assert.equal(asked[0].audio.noiseSuppression, false);
  assert.equal(asked[0].audio.autoGainControl, false);
  await S.open(media([{ kind: 'audioinput', deviceId: 'novo', label: 'Mixagem estéreo' }]), { id: 'mix', label: 'Mixagem estéreo' });
  assert.deepEqual(plain(asked[1].audio.deviceId), { exact: 'novo' });
  await assert.rejects(S.open(media([{ kind: 'audioinput', deviceId: 'mic', label: 'Microfone' }]), { id: 'mix', label: 'Mixagem estéreo' }), { name: 'NotFoundError' });
});

test('the choice is saved on this device and a broken saved value is ignored', () => {
  const S = load();
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  assert.equal(S.load(storage), null);
  S.save({ id: 'mix', label: 'Mixagem estéreo' }, storage);
  assert.deepEqual(plain(S.load(storage)), { id: 'mix', label: 'Mixagem estéreo' });
  S.save(null, storage);
  assert.equal(S.load(storage), null);
  store.set('shareAudioDevice', '{quebrado');
  assert.equal(S.load(storage), null);
});

test('the notices say what to do in each browser, and the Linux command copies the computer sound', () => {
  const S = load();
  assert.match(S.missingNotice('none', 'monitor', { userAgent: UA.firefoxLinux }), /Firefox não manda o som da tela.*Som da transmissão/);
  assert.match(S.missingNotice('tab', 'monitor', { userAgent: UA.chromeLinux }), /No Linux, o Chrome só manda o som de uma aba/);
  assert.match(S.missingNotice('tab', 'browser', { userAgent: UA.chromeLinux }), /áudio da guia/);
  assert.match(S.missingNotice('full', 'window', { userAgent: UA.chromeWindows }), /Compartilhar áudio/);
  assert.match(S.LINUX_COMMAND, /^pactl load-module module-remap-source master="\$\(pactl get-default-sink\)\.monitor" source_name=som_do_pc /);
  assert.ok(S.LOOPBACK.test('Som_do_PC'), 'the device the command creates is listed as computer sound');
});
