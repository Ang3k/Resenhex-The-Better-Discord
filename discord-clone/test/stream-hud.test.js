const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { io } = require('socket.io-client');
const { applyPatch } = require('../public/state-patch');
const policy = require('../public/media-policy');

test('o servidor diz desde quando a transmissão está no ar e chama só quem está na sala e não assiste', { timeout: 40000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resenhex-hud-test-'));
  const port = 38000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_FILE: path.join(dir, 'data.json'), UPLOAD_DIR: path.join(dir, 'uploads'), ACCESS_PASSWORD: '', ACCESS_PASSWORD_B64: '' }, stdio: 'ignore' });
  const clients = [];
  const emit = (socket, event, payload = {}) => socket.timeout(3000).emitWithAck(event, payload);
  const until = async (check, tries = 100) => { for (let i = 0; i < tries; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 50)); } throw Error('condition timed out'); };
  try {
    await until(async () => { try { return (await fetch(base + '/config')).ok; } catch { return false; } }, 300);
    async function connect(name) {
      const socket = io(base, { autoConnect: false, reconnection: false });
      clients.push(socket);
      socket.calls = [];
      socket.on('screen:call', (event) => socket.calls.push(event));
      await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); socket.connect(); });
      socket.on('state', (s) => { socket.snapshot = s; }); socket.on('state:patch', (p) => applyPatch(socket.snapshot, p));
      const auth = await emit(socket, 'auth', { mode: 'register', name, password: 'test-only-2026', confirmPassword: 'test-only-2026' });
      assert.ok(auth.accountId);
      assert.ok(Math.abs(auth.now - Date.now()) < 5000, 'o relógio do servidor vai junto da entrada');
      if (!auth.serverId) {
        const invite = await emit(clients[0], 'server:invite', {});
        assert.ok(!(await emit(socket, 'server:join', { code: invite.code })).error);
      }
      return socket;
    }
    const host = await connect('Host'), viewer = await connect('Viewer'), friend = await connect('Friend'), outsider = await connect('Elsewhere');
    await until(() => host.snapshot);
    const rooms = host.snapshot.channels.filter((c) => c.type === 'voice');
    for (const socket of [host, viewer, friend]) await emit(socket, 'voice:join', { channel: rooms[0].id });
    await emit(outsider, 'voice:join', { channel: rooms[1].id });
    const live = () => viewer.snapshot.voice.find((v) => v.sid === host.id);

    assert.ok((await emit(host, 'screen:call')).error, 'só quem está transmitindo chama');
    const before = Date.now();
    await emit(host, 'voice:state', { sharing: true });
    await until(() => live()?.sharing);
    const since = live().sharedAt;
    assert.ok(since >= before - 50 && since <= Date.now() + 50, 'começa a contar quando a transmissão começa');

    // Silenciar o microfone ou pausar não zera o tempo.
    await emit(host, 'voice:state', { sharing: true, muted: true });
    await until(() => live().muted);
    assert.equal(live().sharedAt, since);

    // Quem assiste não é chamado de novo, e quem está em outra sala também não.
    assert.ok((await emit(viewer, 'screen:watch', { target: host.id, watching: true })).ok);
    const called = await emit(host, 'screen:call');
    assert.equal(called.count, 1);
    await until(() => friend.calls.length === 1);
    assert.deepEqual(friend.calls[0], { sid: host.id });
    assert.equal(viewer.calls.length + outsider.calls.length + host.calls.length, 0);
    assert.ok((await emit(host, 'screen:call')).error, 'uma chamada a cada 20 s');

    // Parou: o tempo some. Voltou de uma queda da conexão: continua de onde estava.
    await emit(host, 'voice:state', { sharing: false });
    await until(() => !live().sharing);
    assert.equal(live().sharedAt, null);
    await emit(host, 'voice:state', { sharing: true, sharedFor: 90_000 });
    await until(() => live().sharing);
    assert.ok(Math.abs(Date.now() - live().sharedAt - 90_000) < 3000);
    await emit(host, 'voice:state', { sharing: false });
    await emit(host, 'voice:state', { sharing: true, sharedFor: 'x' });
    await until(() => live().sharing && Date.now() - live().sharedAt < 3000);
    // Sair da sala transmitindo e voltar também começa do zero.
    await emit(host, 'voice:state', { sharing: false });
    await emit(host, 'voice:state', { sharing: true, sharedFor: 90_000 });
    await emit(host, 'voice:leave');
    await emit(host, 'voice:join', { channel: rooms[0].id });
    await emit(host, 'voice:state', { sharing: true });
    await until(() => live()?.sharing && Date.now() - live().sharedAt < 3000);
  } finally {
    clients.forEach((client) => client.close());
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill(); await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('os números da transmissão saem curtos e do jeito que a pessoa fala', () => {
  // Uma janela de 1920×1032 e um celular em pé de 320×720 contam pelo tamanho cheio.
  assert.equal(policy.nominalHeight({ width: 1920, height: 1032 }), 1080);
  assert.equal(policy.nominalHeight({ width: 1600, height: 900 }), 900);
  assert.equal(policy.nominalHeight({ width: 320, height: 720 }), 720);
  assert.equal(policy.nominalHeight({ width: 1280, height: 576 }), 720);
  assert.equal(policy.nominalHeight({}), null);
  assert.equal(policy.streamNumbers([{ width: 1920, height: 1080, fps: 59.6, bitrate: 24_700_000 }]), '1080p · 60 fps · 24,7 Mbps');
  assert.equal(policy.streamNumbers([{ width: 1920, height: 1080, fps: 60, bitrate: 20e6 }, { width: 1280, height: 720, fps: 42, bitrate: 5e6 }]), '720–1080p · 42–60 fps · 25,0 Mbps');
  assert.equal(policy.streamNumbers([{ width: 1920, height: 1080, fps: 60, bitrate: null }]), '1080p · 60 fps');
  assert.equal(policy.streamNumbers([]), '');
});

test('a internet só conta como fraca com perda em duas medições seguidas, e o aviso não pisca', () => {
  let link = {};
  const step = (lost, received) => { link = policy.weakLink(link, { lost, received }); return link.weak; };
  assert.equal(step(0, 1000), false);
  assert.equal(step(80, 1000), false, 'uma medição ruim sozinha não avisa');
  assert.equal(step(0, 1000), false);
  assert.equal(step(80, 1000), false);
  assert.equal(step(80, 1000), true);
  assert.equal(step(0, 1000), true, 'uma boa no meio não apaga o aviso');
  for (let i = 0; i < 5; i++) step(0, 1000);
  assert.equal(link.weak, false);
  assert.equal(policy.weakLink({}, { lost: 5, received: 0 }).weak, false, 'tela parada, quase sem pacotes, não é internet fraca');
});
