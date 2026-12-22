// Acabamento (public/finish.js): a luz sai da cor viva da foto, e sem foto ou com foto quebrada fica a cor da pessoa.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

// `pixels`: a foto de mentira, 12 × 12 pontos. Endereço com "quebrada" falha ao carregar.
function setup(pixels = () => [0, 0, 0]) {
  const w = new JSDOM('<!doctype html><div id="a"></div><div id="stage"><div class="tile"></div></div>', { runScripts: 'outside-only' }).window;
  w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(Array.from({ length: 144 }, (_, i) => [...pixels(i), 255]).flat()) }) });
  let loads = 0;
  w.Image = class { set src(url) { loads++; setTimeout(() => (url.includes('quebrada') ? this.onerror() : this.onload()), 0); } };
  w.eval(fs.readFileSync(path.join(__dirname, '../public/finish.js'), 'utf8'));
  const node = w.document.querySelector('#a');
  return { w, node, luz: () => node.style.getPropertyValue('--luz').match(/\d+/g)?.map(Number), loads: () => loads };
}
const wait = () => new Promise((r) => setTimeout(r, 15));

test('foto azul com amarelo dá luz azul, e não o cinza da média', async () => {
  const { w, node, luz } = setup((i) => (i % 3 ? [40, 100, 210] : [235, 180, 60]));
  w.Finish.light(node, '/avatars/1.png', '#ff0000');
  assert.ok(luz()[0] > luz()[2], 'enquanto a foto carrega, a cor da pessoa');
  await wait();
  const [r, , b] = luz();
  assert.ok(b > r * 2, `esperava azul, veio ${luz()}`);
});

test('a mesma foto é lida uma vez só; preto e branco dá luz neutra', async () => {
  const { w, node, luz, loads } = setup((i) => (i % 2 ? [250, 250, 250] : [10, 10, 10]));
  w.Finish.light(node, '/avatars/2.png'); await wait();
  w.Finish.light(w.document.querySelector('.tile'), '/avatars/2.png'); w.Finish.light(node, '/avatars/2.png'); await wait();
  assert.equal(loads(), 1);
  assert.ok(Math.max(...luz()) - Math.min(...luz()) < 20);
});

test('foto que não abre volta para a cor da pessoa, e quem não tem cor fica sem luz', async () => {
  const { w, node, luz } = setup();
  w.Finish.light(node, '/avatars/quebrada.png', '#00ff00'); await wait();
  assert.ok(luz()[1] > 150 && luz()[0] < 90);
  w.Finish.light(node, '', ''); assert.equal(luz(), undefined);
});

test('com "Reduzir animações" nada desliza', () => {
  const { w } = setup();
  let moved = 0; w.Element.prototype.animate = () => { moved++; };
  let top = 0; w.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: (top += 40), width: 100, height: 40 });
  const stage = w.document.querySelector('#stage'), run = (key) => w.Finish.reflow(stage, key)();
  w.document.documentElement.classList.remove('bg-window');
  Object.defineProperty(w.document, 'hidden', { value: false });
  run('a'); assert.equal(moved, 0, 'a primeira arrumação não tem de onde vir');
  run('b'); assert.equal(moved, 1);
  w.document.documentElement.dataset.reduceMotion = 'true'; run('c'); assert.equal(moved, 1);
});

test('as barrinhas seguem o volume da voz e só mexem na página quando a altura muda', () => {
  const { w } = setup();
  Object.defineProperty(w.document, 'hidden', { value: false });
  const row = w.document.createElement('span'); row.innerHTML = '<i></i><i></i><i></i>';
  const tall = () => [...row.children].reduce((sum, bar) => sum + Number(bar.style.transform.match(/[\d.]+/)[0]), 0);
  w.Finish.bars([[row, -48]]); const low = tall();
  w.Finish.bars([[row, -16]]); assert.ok(tall() > low + .8, 'voz alta, barra alta');
  let writes = 0; const style = w.CSSStyleDeclaration.prototype, own = Object.getOwnPropertyDescriptor(style, 'transform');
  if (own) Object.defineProperty(style, 'transform', { ...own, set(v) { writes++; own.set.call(this, v); } });
  w.Finish.bars([[row, -100]]); writes = 0; w.Finish.bars([[row, -100]]); assert.equal(writes, 0, 'silêncio parado não redesenha nada');
  w.document.documentElement.classList.add('bg-window'); const before = row.innerHTML; w.Finish.bars([[row, -10]]); assert.equal(row.innerHTML, before, 'janela atrás do jogo: parado');
});
