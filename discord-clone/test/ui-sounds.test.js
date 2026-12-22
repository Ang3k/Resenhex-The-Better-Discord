// Sons de clicar e passar o mouse: quando tocam, quando ficam quietos e a chave de desligar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

function load(html, stored = {}) {
  const dom = new JSDOM(`<!doctype html><html class="in-app"><body>${html}</body></html>`, { runScripts: 'outside-only', url: 'https://resenhex.test/' });
  const w = dom.window;
  for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v);
  Object.defineProperty(w.HTMLElement.prototype, 'offsetParent', { get() { return this.parentElement; } });
  const heard = [];
  const node = () => new Proxy(function () {}, { get: (t, k) => (k === 'frequency' || k === 'gain' || k === 'Q' ? { setValueAtTime(v) { if (k === 'frequency') heard.at(-1).push(v); }, exponentialRampToValueAtTime() {} } : k === 'connect' ? (next) => next : () => {}), set: () => true });
  const ctx = { sampleRate: 48000, createOscillator: node, createGain: node, createBiquadFilter: node, createBufferSource: node, createBuffer: (c, n) => ({ getChannelData: () => new Float32Array(n) }) };
  w.Sounds = { through: (draw) => { heard.push([]); draw(ctx, {}, 0); } };
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-sounds.js'), 'utf8'));
  const $ = (s) => w.document.querySelector(s);
  const over = (s, at, type = 'mouse') => { const e = new w.MouseEvent('pointerover', { bubbles: true }); Object.defineProperty(e, 'pointerType', { value: type }); Object.defineProperty(e, 'timeStamp', { value: at }); $(s).dispatchEvent(e); };
  return { w, $, heard, over, count: () => heard.splice(0).length };
}

test('clicar num botão ou canal toca; quem já tem som próprio, texto e botão desligado ficam quietos', () => {
  const { $, count } = load(`<p id="texto">oi</p><button id="btn">Ok</button><button id="off" disabled>Não</button>
    <button id="btn-mute"></button><button id="sc-leave" class="sc-btn hangup"></button><section id="salon-view"><button id="roll"></button></section>
    <li class="group-channel-item"><button id="sala" aria-label="Canal de voz Sala 1"></button></li>
    <li class="group-channel-item my-room"><button id="minha" aria-label="Canal de voz Sala 2"></button></li>
    <button id="canal" aria-label="Canal de texto geral"></button>`);
  for (const [s, n] of [['#btn', 1], ['#canal', 1], ['#minha', 1], ['#texto', 0], ['#off', 0], ['#btn-mute', 0], ['#sc-leave', 0], ['#roll', 0], ['#sala', 0]]) {
    $(s).click();
    assert.equal(count(), n, s);
  }
});

test('chavinha toca uma vez só ao ligar e ao desligar', () => {
  const { $, count } = load('<label><input type="checkbox" id="c"> Opção</label>');
  $('label').click();
  assert.equal(count(), 1);
  $('label').click();
  assert.equal(count(), 1);
});

test('passar o mouse nos servidores: a nota desce pela lista, não repete no mesmo e não toca no dedo', () => {
  const { heard, over, count } = load('<nav id="servers"><div class="rail-item" id="a"><i id="dentro"></i></div><div class="rail-item" id="b"></div><div class="rail-item" id="c"></div></nav>');
  over('#a', 100); over('#dentro', 160); over('#b', 220);
  assert.equal(heard.length, 2);
  assert.ok(heard[0][0] > heard[1][0], 'descer a lista desce a escala');
  count();
  over('#c', 230);
  assert.equal(count(), 0, 'rápido demais');
  over('#a', 400, 'touch');
  assert.equal(count(), 0, 'dedo não passa o mouse');
});

test('desligado, ou fora do app, nada toca; a escolha fica salva', () => {
  const { w, $, count } = load('<button id="btn"></button>', { uiSounds: 'false' });
  assert.equal(w.UISounds.enabled, false);
  $('#btn').click();
  assert.equal(count(), 0);
  w.UISounds.enabled = true;
  assert.equal(w.localStorage.getItem('uiSounds'), 'true');
  $('#btn').click();
  assert.equal(count(), 1);
  w.document.documentElement.classList.remove('in-app');
  $('#btn').click();
  assert.equal(count(), 0);
});
