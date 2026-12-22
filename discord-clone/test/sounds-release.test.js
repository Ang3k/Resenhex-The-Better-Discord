// Sons fora da chamada: o contexto de áudio parado é fechado (libera os sons decodificados), mas nunca com
// som tocando, e o próximo som cria outro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load({ fetch } = {}) {
  let now = 0;
  const timers = [];
  class FakeContext {
    constructor() { this.state = 'running'; FakeContext.made.push(this); }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
  }
  FakeContext.made = [];
  const sandbox = {
    AudioContext: FakeContext,
    localStorage: { getItem: () => null, setItem() {} },
    performance: { now: () => now },
    setTimeout: (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return t; },
    clearTimeout: (t) => { if (timers.includes(t)) timers.splice(timers.indexOf(t), 1); },
    setInterval: () => 0, clearInterval() {},
    fetch: fetch || (() => Promise.reject(new Error('sem rede'))),
  };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'sounds.js'), 'utf8'), sandbox);
  const advance = (ms) => {
    now += ms;
    for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) if (t.at <= now) t.fn(); else timers.push(t);
  };
  return { Sounds: sandbox.Sounds, made: FakeContext.made, FakeContext, advance };
}

test('release fecha o contexto dos sons só depois de 10 s sem tocar, e o próximo som cria outro', () => {
  const { Sounds, made, advance } = load();
  assert.equal(Sounds.release(), true, 'sem contexto, nada a fazer');
  Sounds.play('join');
  assert.equal(made.length, 1);
  advance(3000);
  assert.equal(Sounds.release(), false, 'tocou há pouco');
  assert.equal(made[0].state, 'running');
  advance(8000);
  assert.equal(Sounds.release(), true);
  assert.equal(made[0].state, 'closed');
  Sounds.play('leave');
  assert.equal(made.length, 2);
  assert.equal(made[1].state, 'running');
});

test('release não fecha com toque de chamada em repetição nem com a saída da chamada ligada', () => {
  const { Sounds, made, FakeContext, advance } = load();
  const stop = Sounds.loop('join', 2000);
  advance(20_000);
  assert.equal(Sounds.release(), false, 'toque em repetição');
  stop(); stop(); // parar duas vezes não desconta duas vezes
  assert.equal(Sounds.release(), true);
  const call = new FakeContext();
  Sounds.route(call, {});
  advance(20_000);
  assert.equal(Sounds.release(call), false, 'saída da chamada ligada');
  Sounds.route(null, null);
  assert.equal(Sounds.release(call), true, 'o app fecha o contexto da chamada');
  assert.equal(call.state, 'running', 'release(c) não fecha o contexto do app');
  assert.equal(made.filter((c) => c.state === 'running').length, 1);
});

test('route: o contexto próprio dos sons fecha 15 s depois de a chamada assumir', () => {
  const { Sounds, made, FakeContext, advance } = load();
  Sounds.play('join');
  const own = made[0];
  const call = new FakeContext();
  Sounds.route(call, {});
  advance(14_000);
  assert.equal(own.state, 'running', 'um som de até 8 s ainda pode estar tocando');
  advance(2000);
  assert.equal(own.state, 'closed');
  Sounds.route(call, {}); // o mesmo contexto de novo: nada a fechar
  advance(20_000);
  assert.equal(call.state, 'running');
});

test('through (sons de toque): abre o contexto só para eles e fecha 12 s depois do último, sem segurar o da chamada', () => {
  const { Sounds, made, FakeContext, advance } = load();
  let drawn = 0;
  Sounds.through(() => { drawn++; });
  advance(8000);
  Sounds.through(() => { drawn++; });
  advance(8000);
  assert.equal(drawn, 2);
  assert.equal(made.length, 1);
  assert.equal(made[0].state, 'running', 'o segundo toque recomeça a conta');
  advance(4100);
  assert.equal(made[0].state, 'closed');
  Sounds.enabled = false;
  Sounds.through(() => { drawn++; });
  assert.equal(drawn, 2, 'com os sons desligados, nada');
  Sounds.enabled = true;
  const call = new FakeContext();
  Sounds.route(call, null);
  Sounds.through(() => { drawn++; });
  advance(1100);
  assert.equal(Sounds.release(call), true, 'um toque há mais de 1 s não segura o contexto da chamada');
});

// Contexto que anota o que tocou: 'arquivo' (gravação) ou 'nota' (reserva sintetizada).
function listen(FakeContext) {
  const heard = [];
  const param = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = (extra) => ({ connect: (next) => next, disconnect() {}, gain: param, frequency: {}, ...extra });
  Object.assign(FakeContext.prototype, {
    currentTime: 0, destination: {},
    createGain: () => node(), createOscillator: () => node({ start() { heard.push('nota'); }, stop() {} }),
    createBufferSource: () => node({ start(at, from) { heard.push(['arquivo', from]); } }),
    decodeAudioData: () => Promise.resolve({ sampleRate: 1000, getChannelData: () => Float32Array.from({ length: 200 }, (_, i) => (i < 50 ? 0 : 0.1)) }),
  });
  return heard;
}
const settle = () => new Promise((r) => setImmediate(r));

test('sons da chamada tocam o arquivo, sem o silêncio que o MP3 põe no começo', async () => {
  const asked = [];
  const { Sounds, FakeContext, advance } = load({ fetch: (url) => { asked.push(url); return Promise.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }); } });
  const heard = listen(FakeContext);
  Sounds.preloadJoin();
  Sounds.play('join');
  await settle();
  advance(500);
  assert.deepEqual(asked, ['sfx/chamada/join.mp3'], 'baixa uma vez só');
  assert.equal(heard.length, 1, 'não toca a reserva junto');
  assert.equal(heard[0][0], 'arquivo');
  assert.ok(Math.abs(heard[0][1] - 0.047) < 1e-6);
  for (const name of ['leave', 'mute', 'unmute', 'deafen', 'undeafen', 'stream', 'pollOpen', 'pollEnd']) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'sfx', 'chamada', name + '.mp3')), name);
    Sounds.play(name);
  }
  await settle();
  assert.equal(heard.length, 9);
});

test('sem o arquivo, ou se ele demora, toca as notas sintetizadas uma vez só', async () => {
  const off = load(), a = listen(off.FakeContext);
  off.Sounds.play('mute');
  await settle();
  off.advance(500);
  assert.deepEqual(a, ['nota', 'nota']);
  let arrive;
  const slow = load({ fetch: () => new Promise((r) => { arrive = () => r({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }); }) }), b = listen(slow.FakeContext);
  slow.Sounds.play('mute');
  await settle();
  assert.equal(b.length, 0);
  slow.advance(500);
  assert.deepEqual(b, ['nota', 'nota']);
  arrive();
  await settle();
  assert.equal(b.length, 2, 'o arquivo atrasado não toca por cima');
});
