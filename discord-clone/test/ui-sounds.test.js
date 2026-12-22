// Sons de clicar: quando tocam, quando ficam quietos e a chave de desligar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

function load(html, stored = {}) {
  const dom = new JSDOM(`<!doctype html><html class="in-app"><body>${html}</body></html>`, { runScripts: 'outside-only', url: 'https://resenhex.test/' });
  const w = dom.window;
  for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v);
  const heard = [];
  const node = () => new Proxy(function () {}, { get: (t, k) => (k === 'frequency' || k === 'gain' || k === 'Q' ? { setValueAtTime(v) { if (k === 'frequency') heard.at(-1).push(v); }, exponentialRampToValueAtTime() {} } : k === 'connect' ? (next) => next : () => {}), set: () => true });
  const ctx = { sampleRate: 48000, createOscillator: node, createGain: node, createBiquadFilter: node, createBufferSource: node, createBuffer: (c, n) => ({ getChannelData: () => new Float32Array(n) }) };
  w.Sounds = { through: (draw) => { heard.push([]); draw(ctx, {}, 0); } };
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-sounds.js'), 'utf8'));
  const $ = (s) => w.document.querySelector(s);
  return { w, $, count: () => heard.splice(0).length };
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

test('passar o mouse não faz som', () => {
  const { w, $, count } = load('<nav id="servers"><div class="rail-item" id="a"></div><div class="rail-item" id="b"></div></nav><div id="stage-controls"><button class="sc-btn" id="mic"></button></div>');
  for (const s of ['#a', '#b', '#mic']) for (const type of ['pointerover', 'mouseover', 'mouseenter', 'pointermove']) $(s).dispatchEvent(new w.MouseEvent(type, { bubbles: true }));
  assert.equal(count(), 0);
  $('#a').click();
  assert.equal(count(), 1, 'clicar no servidor continua tocando');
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
