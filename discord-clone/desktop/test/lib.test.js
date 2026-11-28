const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { uiohookKeycode } = require('../lib/ptt-keys');
const { parseTitle, badgeName } = require('../lib/title-badge');
const { createStore } = require('../lib/store');
const { globalBindings, matchBinding } = require('../lib/keybinds');

test('converte códigos de tecla do site para o gancho global', () => {
  assert.equal(uiohookKeycode('Backquote'), 41);
  assert.equal(uiohookKeycode('KeyV'), 47);
  assert.equal(uiohookKeycode('Digit1'), 2);
  assert.equal(uiohookKeycode('Space'), 57);
  assert.equal(uiohookKeycode('F13'), 91);
  assert.equal(uiohookKeycode('ControlLeft'), 29);
  assert.equal(uiohookKeycode('AltRight'), 3640);
  assert.equal(uiohookKeycode('Numpad0'), 82);
  // Os códigos que o uiohook entrega no Windows para as teclas que ele não nomeia.
  assert.equal(uiohookKeycode('IntlBackslash'), 0x0e46);
  assert.equal(uiohookKeycode('IntlRo'), 0x0073);
  assert.equal(uiohookKeycode('Pause'), 0x0e45);
  assert.equal(uiohookKeycode('ContextMenu'), 0x0e5d);
  assert.equal(uiohookKeycode('MouseButton4'), null);
  assert.equal(uiohookKeycode('constructor'), null);
  assert.equal(uiohookKeycode(''), null);
  assert.equal(uiohookKeycode(undefined), null);
});

test('lê menções e não lidas do título', () => {
  assert.deepEqual(parseTitle('(3) geral | Resenha | Resenhex'), { mentions: 3, unread: true });
  assert.deepEqual(parseTitle('• geral | Resenha | Resenhex'), { mentions: 0, unread: true });
  assert.deepEqual(parseTitle('geral | Resenha | Resenhex'), { mentions: 0, unread: false });
  assert.deepEqual(parseTitle('(1) Resenhex (2)'), { mentions: 1, unread: true });
  assert.equal(badgeName({ mentions: 0, unread: false }), null);
  assert.equal(badgeName({ mentions: 0, unread: true }), 'badge-dot');
  assert.equal(badgeName({ mentions: 4, unread: true }), 'badge-4');
  assert.equal(badgeName({ mentions: 12, unread: true }), 'badge-9plus');
});

test('preferências sobrevivem a reinícios e ignoram arquivo corrompido', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resenhex-store-'));
  const file = path.join(dir, 'prefs.json');
  const store = createStore(file, { closeToTray: true });
  assert.equal(store.get('closeToTray'), true);
  store.set('closeToTray', false);
  assert.equal(createStore(file, { closeToTray: true }).get('closeToTray'), false);
  fs.writeFileSync(file, '{quebrado');
  assert.equal(createStore(file, { closeToTray: true }).get('closeToTray'), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('o registro grava linhas com data e nível e recomeça quando fica grande', () => {
  const { createLog } = require('../lib/log');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resenhex-log-'));
  const file = path.join(dir, 'resenhex.log');
  const log = createLog(file);
  log.info('Iniciando a versão', '1.0.0');
  log.warn(new Error('sem internet'));
  log.debug('não aparece');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter((line) => /^\d{4}-/.test(line));
  assert.equal(lines.length, 2, 'o stack do erro continua na mesma entrada');
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT.* \[info\] Iniciando a versão 1\.0\.0$/);
  assert.match(lines[1], /\[aviso\] Error: sem internet/);
  fs.writeFileSync(file, 'x'.repeat(600 * 1024));
  createLog(file).info('de novo');
  assert.match(fs.readFileSync(file, 'utf8'), /^\S+ \[info\] de novo\n$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('atalhos globais: converte combos do site e exige os mesmos modificadores', () => {
  const binds = globalBindings([
    { id: 'toggleMute', combo: 'Ctrl+Shift+KeyM' },
    { id: 'toggleDeafen', combo: 'F13' },
    { id: 'bad', combo: 'Hyper+KeyX' },
    { id: 'noKey', combo: 'Ctrl+MouseButton4' },
    { id: 'evil id!', combo: 'Ctrl+KeyA' },
    null,
  ]);
  assert.deepEqual(binds.map((b) => b.id), ['toggleMute', 'toggleDeafen']);
  const m = uiohookKeycode('KeyM');
  assert.equal(matchBinding(binds, { keycode: m, ctrlKey: true, shiftKey: true })?.id, 'toggleMute');
  assert.equal(matchBinding(binds, { keycode: m, ctrlKey: true, shiftKey: true, altKey: true }), null);
  assert.equal(matchBinding(binds, { keycode: m, ctrlKey: true }), null);
  assert.equal(matchBinding(binds, { keycode: uiohookKeycode('F13') })?.id, 'toggleDeafen');
  assert.deepEqual(globalBindings('nada'), []);
  assert.equal(globalBindings(Array.from({ length: 50 }, () => ({ id: 'toggleMute', combo: 'F13' }))).length, 20);
});

test('o som do computador na transmissão deixa de fora o próprio app a partir do Windows 10 22H2', () => {
  const { systemAudioDevice } = require('../lib/system-audio');
  assert.equal(systemAudioDevice('win32', '10.0.26100'), 'loopbackWithoutChrome');
  assert.equal(systemAudioDevice('win32', '10.0.19045'), 'loopbackWithoutChrome');
  assert.equal(systemAudioDevice('win32', '10.0.19044'), 'loopback', 'Windows 10 21H2 aceita o pedido mas captura errado');
  assert.equal(systemAudioDevice('win32', '10.0.18363'), 'loopback');
  assert.equal(systemAudioDevice('darwin', '15.0.0'), null);
  // Linux: o monitor da saída de som pelo PulseAudio (ou pipewire-pulse); o filtro do site tira as vozes.
  assert.equal(systemAudioDevice('linux', '6.8.0'), 'loopback');
});

test('captura por aplicativo exige Windows build 20348 ou mais novo e usa o ID do processo', () => {
  const { appAudioSupported, appAudioDevice, parseAudioApps, windowHandle, AUDIO_APPS_SCRIPT, encodeScript } = require('../lib/system-audio');
  assert.equal(appAudioSupported('win32', '10.0.26100'), true);
  assert.equal(appAudioSupported('win32', '10.0.19041'), false);
  assert.equal(appAudioSupported('win32', '10.0.20348'), true);
  assert.equal(appAudioSupported('win32', '10.0.18363'), false);
  assert.equal(appAudioSupported('darwin', '15.0.0'), false);
  assert.equal(appAudioSupported('linux', '6.8.0'), false);
  assert.equal(appAudioDevice(4321), 'applicationLoopback:4321');
  assert.equal(windowHandle('window:132456:0'), '132456');
  assert.equal(windowHandle('screen:0:0'), null);
  assert.match(AUDIO_APPS_SCRIPT, /UTF8/, 'nomes com acento chegam inteiros');
  assert.match(AUDIO_APPS_SCRIPT, /Windows\.UI\.Core\.CoreWindow/, 'apps da Microsoft Store usam o processo da janela de dentro');
  assert.match(AUDIO_APPS_SCRIPT, /catch \{\n\s+\$rows = \$procs\.Values \| Where-Object \{ \$_\.MainWindowHandle/, 'sem C#, volta à janela principal');
  assert.equal(Buffer.from(encodeScript('é "a"'), 'base64').toString('utf16le'), 'é "a"');

  const out = [
    '900\t555\tResenhex\tResenhex\tC:\\Resenhex.exe',
    '20\t132456\tValorant\tVALORANT-Win64-Shipping\tC:\\Riot\\VALORANT.exe',
    '31\t777\t\tDiscord\t',
    '31\t778\tDiscord de novo\tDiscord\t',
    '31\t778\tDiscord\tDiscord\t',
    '50\t880\tApplication Frame Host\tApplicationFrameHost\tC:\\Windows\\System32\\ApplicationFrameHost.exe',
    '51\t880\tNetflix\tNetflix\tC:\\Program Files\\WindowsApps\\Netflix.exe',
    'lixo',
    '12\t999\tConfigurações\tSystemSettings\tC:\\Windows\\ImmersiveControlPanel\\SystemSettings.exe\r',
    '0\t1\tSystem\tSystem\t',
  ].join('\r\n');
  assert.deepEqual(parseAudioApps(out, [900]), [
    { pid: 12, windows: ['999'], name: 'Configurações', path: 'C:\\Windows\\ImmersiveControlPanel\\SystemSettings.exe' },
    { pid: 31, windows: ['777', '778'], name: 'Discord', path: null },
    { pid: 51, windows: ['880'], name: 'Netflix', path: 'C:\\Program Files\\WindowsApps\\Netflix.exe' },
    { pid: 20, windows: ['132456'], name: 'Valorant', path: 'C:\\Riot\\VALORANT.exe' },
  ]);
  assert.deepEqual(parseAudioApps(''), []);
  assert.deepEqual(parseAudioApps(undefined), []);
});

test('o gancho global fica só no teclado, sem passar o mouse pelo app', () => {
  const { patchSource, MARK } = require('../tools/patch-uiohook');
  const original = [
    '    keyboard_event_hhook = SetWindowsHookEx(WH_KEYBOARD_LL, keyboard_hook_event_proc, hInst, 0);',
    '    mouse_event_hhook = SetWindowsHookEx(WH_MOUSE_LL, mouse_hook_event_proc, hInst, 0);',
    '    if (keyboard_event_hhook != NULL && mouse_event_hhook != NULL) {',
  ].join('\n');
  const { source, changed } = patchSource(original);
  assert.ok(changed);
  assert.ok(source.includes('WH_KEYBOARD_LL'));
  assert.ok(!source.includes('WH_MOUSE_LL'));
  assert.ok(source.includes('if (keyboard_event_hhook != NULL) {'));
  assert.deepEqual(patchSource(source), { source, changed: false }, 'rodar de novo não muda nada');
  assert.throws(() => patchSource('código de outra versão'), /uiohook mudou/);

  const installed = path.join(__dirname, '..', 'node_modules', 'uiohook-napi', 'libuiohook', 'src', 'windows', 'input_hook.c');
  if (fs.existsSync(installed)) assert.ok(fs.readFileSync(installed, 'utf8').includes(MARK), 'rode npm install para corrigir o uiohook');
});

test('o gancho global reconhece a tecla /? do ABNT2', () => {
  const { patchHelper, ABNT_MARK } = require('../tools/patch-uiohook');
  const original = [
    '    /* 192 */ { VC_BACKQUOTE,         0x0000                 }, // 0xC0 VK_OEM_3               Used for miscellaneous characters',
    '    /* 193 */ { VC_UNDEFINED,         0x0000                 }, // 0xC1                        Reserved',
    '    /* 194 */ { VC_UNDEFINED,         0x0000                 }, // 0xC2                        Reserved',
  ].join('\n');
  const { source, changed } = patchHelper(original);
  assert.ok(changed);
  assert.match(source, /\/\* 193 \*\/ \{ VC_UNDERSCORE, /);
  assert.match(source, /\/\* 194 \*\/ \{ VC_UNDEFINED, /, 'só a linha da 0xC1 muda');
  assert.deepEqual(patchHelper(source), { source, changed: false }, 'rodar de novo não muda nada');
  assert.throws(() => patchHelper('código de outra versão'), /uiohook mudou/);

  const installed = path.join(__dirname, '..', 'node_modules', 'uiohook-napi', 'libuiohook', 'src', 'windows', 'input_helper.c');
  if (fs.existsSync(installed)) assert.ok(fs.readFileSync(installed, 'utf8').includes(ABNT_MARK), 'rode npm install para corrigir o uiohook');
});

test('atalhos com programa de administrador na frente: teclas que o RegisterHotKey aceita, sem repetir', () => {
  const { virtualKey, hotkeysFor } = require('../lib/elevated-hotkeys');
  assert.equal(virtualKey('KeyM'), 0x4d);
  assert.equal(virtualKey('Digit7'), 0x37);
  assert.equal(virtualKey('F1'), 0x70);
  assert.equal(virtualKey('F24'), 0x87);
  assert.equal(virtualKey('F25'), null);
  assert.equal(virtualKey('Numpad3'), 0x63);
  assert.equal(virtualKey('ArrowUp'), 0x26);
  assert.equal(virtualKey('CapsLock'), 0x14);
  assert.equal(virtualKey('Pause'), 0x13);
  assert.equal(virtualKey('NumpadEnter'), null); // mesma tecla virtual do Enter: fica só com o gancho
  assert.equal(virtualKey('constructor'), null);
  // Pontuação: a tecla virtual de cada posição vem do Windows (aqui, a do ABNT2).
  const abnt2 = (scan) => ({ 0x29: 0xc0, 0x56: 0xe2, 0x73: 0xc1 })[scan] || 0;
  assert.equal(virtualKey('Backquote'), null, 'sem o Windows para perguntar, fica só com o gancho');
  assert.equal(virtualKey('Backquote', abnt2), 0xc0);
  assert.equal(virtualKey('IntlBackslash', abnt2), 0xe2);
  assert.equal(virtualKey('IntlRo', abnt2), 0xc1);
  assert.equal(virtualKey('Quote', abnt2), null, 'posição que não existe no teclado em uso');
  const hotkeys = hotkeysFor(globalBindings([
    { id: 'toggleMute', combo: 'Ctrl+Shift+KeyM' },
    { id: 'toggleDeafen', combo: 'Alt+Meta+F13' },
    { id: 'toggleNoise', combo: 'Ctrl+Backquote' },
    { id: 'clip', combo: 'IntlBackslash' },
  ]), abnt2);
  assert.deepEqual(hotkeys, [
    { id: 'toggleMute', modifiers: 0x4000 | 0x0002 | 0x0004, vk: 0x4d },
    { id: 'toggleDeafen', modifiers: 0x4000 | 0x0001 | 0x0008, vk: 0x7c },
    { id: 'toggleNoise', modifiers: 0x4000 | 0x0002, vk: 0xc0 },
    { id: 'clip', modifiers: 0x4000, vk: 0xe2 },
  ]);
});

test('atalhos com programa de administrador na frente: só ficam registrados enquanto ele está na frente', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { createElevatedHotkeys } = require('../lib/elevated-hotkeys');
  let elevated = false;
  const windows = new Map(); // número -> tecla registrada no "Windows"
  const fired = [];
  const warnings = [];
  const api = {
    register: (number, modifiers, vk) => (vk === 0x44 ? false : (windows.set(number, vk), true)), // D já é de outro programa
    unregister: (number) => windows.delete(number),
  };
  const hotkeys = createElevatedHotkeys({
    elevated: () => elevated, api, onKeybind: (id) => fired.push(id),
    log: { info() {}, warn: (text) => warnings.push(text) },
  });
  hotkeys.set(globalBindings([{ id: 'toggleMute', combo: 'Ctrl+Shift+KeyM' }, { id: 'toggleDeafen', combo: 'Ctrl+Shift+KeyD' }]));
  t.mock.timers.tick(250);
  assert.equal(windows.size, 0); // janela comum na frente: o gancho cuida e a tecla continua chegando no jogo
  assert.equal(hotkeys.handles('toggleMute'), false);

  elevated = true;
  t.mock.timers.tick(250);
  assert.deepEqual([...windows.values()], [0x4d]);
  assert.equal(warnings.length, 1);
  assert.equal(hotkeys.handles('toggleMute'), true);
  assert.equal(hotkeys.handles('toggleDeafen'), false);
  hotkeys.pressed(1);
  hotkeys.pressed(2); // não registrado: ignora
  assert.deepEqual(fired, ['toggleMute']);

  hotkeys.set(globalBindings([{ id: 'toggleMute', combo: 'Ctrl+Alt+KeyN' }])); // trocou o atalho com o jogo aberto
  assert.deepEqual([...windows.values()], [0x4e]);

  elevated = false;
  t.mock.timers.tick(250);
  assert.equal(windows.size, 0);
  hotkeys.pressed(1);
  assert.deepEqual(fired, ['toggleMute']);

  elevated = true;
  t.mock.timers.tick(250);
  hotkeys.stop();
  assert.equal(windows.size, 0);
});

test('Linux: iniciar com o computador grava e apaga o .desktop do autostart', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const linux = require('../lib/linux');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resenhex-autostart-'));
  try {
    assert.equal(linux.autostartDir({ XDG_CONFIG_HOME: '/x/config' }, '/home/a'), path.join('/x/config', 'autostart'));
    assert.equal(linux.autostartDir({}, '/home/a'), path.join('/home/a', '.config', 'autostart'));
    assert.equal(linux.startupEnabled(dir), false);
    linux.setStartup(true, { exec: '/home/a/Apps/Resenhex "novo" $1.AppImage', dir });
    const text = fs.readFileSync(path.join(dir, linux.AUTOSTART_FILE), 'utf8');
    assert.match(text, /^\[Desktop Entry\]$/m);
    assert.match(text, /^Exec="\/home\/a\/Apps\/Resenhex \\"novo\\" \\\$1\.AppImage" --startup$/m);
    assert.equal(linux.startupEnabled(dir), true);
    linux.setStartup(false, { dir });
    assert.equal(linux.startupEnabled(dir), false);
    linux.setStartup(false, { dir }); // já desligado: não dá erro
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Linux: versão do latest-linux.yml, comparação de versões e portal do Wayland', () => {
  const { releaseVersion, newerVersion, usesScreenPortal } = require('../lib/linux');
  assert.equal(releaseVersion("version: 1.5.1\nfiles:\n  - url: Resenhex-1.5.1.AppImage\n"), '1.5.1');
  assert.equal(releaseVersion("version: '1.6.0'\n"), '1.6.0');
  assert.equal(releaseVersion('<html>'), null);
  assert.equal(newerVersion('1.5.1', '1.5.0'), true);
  assert.equal(newerVersion('1.10.0', '1.9.9'), true);
  assert.equal(newerVersion('1.5.0', '1.5.0'), false);
  assert.equal(newerVersion('1.4.9', '1.5.0'), false);
  assert.equal(usesScreenPortal('linux', { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' }), true);
  assert.equal(usesScreenPortal('linux', { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }), false);
  assert.equal(usesScreenPortal('linux', { XDG_SESSION_TYPE: 'wayland' }), false, 'sem o servidor do Wayland, o Chromium usa o X11');
  assert.equal(usesScreenPortal('win32', { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'w' }), false);
});

test('patch do uiohook não mexe em nada fora do Windows', () => {
  const { run } = require('../tools/patch-uiohook');
  assert.equal(run({ build: true, platform: 'linux' }), undefined);
});
