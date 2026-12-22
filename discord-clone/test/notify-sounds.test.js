// Som das mensagens: quando toca, o volume guardado e o que acontece com um valor estragado.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(saved = {}) {
  let now = 10_000;
  const store = new Map(Object.entries(saved)), played = [];
  const sandbox = {
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    performance: { now: () => now },
    Sounds: { through: (draw, options) => played.push(options) },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'notify-sounds.js'), 'utf8'), sandbox);
  return { N: sandbox.NotifySounds, Sounds: sandbox.Sounds, store, played, advance: (ms) => { now += ms; } };
}

test('por padrão só menção e mensagem direta tocam', () => {
  const { N, played } = load();
  N.message(false);
  assert.equal(played.length, 0);
  N.message(true); N.message(true);
  assert.equal(played.length, 2);
});

test('com "todas as mensagens", as comuns tocam no máximo uma vez a cada 2 s', () => {
  const { N, played, advance } = load({ notifyWhen: 'all' });
  N.message(false); N.message(false);
  assert.equal(played.length, 1);
  advance(2_100); N.message(false);
  assert.equal(played.length, 2);
  N.message(true);
  assert.equal(played.length, 3, 'menção não espera');
});

test('volume zero não toca, e a escolha fica guardada', () => {
  const { N, Sounds, store, played } = load();
  N.apply({ notifySound: 'gota', notifyVolume: 0, ringVolume: 150, notifyWhen: 'mentions' });
  N.message(true);
  assert.equal(played.length, 0);
  assert.equal(store.get('notifySound'), 'gota');
  assert.equal(Sounds.ringVolume, 1.5);
});

test('valores estragados voltam ao padrão', () => {
  const { N } = load({ notifySound: 'constructor', notifyVolume: 'abc', ringVolume: '900', notifyWhen: 'x' });
  assert.deepEqual({ ...N.read() }, { notifySound: 'sino', notifyVolume: 100, ringVolume: 200, notifyWhen: 'mentions' });
});
