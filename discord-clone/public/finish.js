// Acabamento do app (par do finish.css): a luz que sai das fotos e os movimentos que ligam um estado ao outro.
// Só enfeita: sem estas funções, tudo continua no lugar. "Reduzir animações" desliga os movimentos; a luz fica.
window.Finish = (() => {
  const root = document.documentElement;
  // Janela atrás do jogo (.bg-window, motion.js) conta como parada: nada se mexe à toa.
  const calm = () => root.dataset.reduceMotion === 'true' || document.hidden || root.classList.contains('bg-window') || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const EASE = 'cubic-bezier(.22, 1, .36, 1)';

  // ---------- Luz: a cor viva de uma foto ----------
  // Lê a foto em 12 × 12 pontos, uma vez por endereço, e fica com a cor que mais aparece viva. Não é a média da foto
  // toda: num azul com amarelo, a média dá cinza.
  // A cor sai sempre com a mesma força: foto escura não apaga a luz, foto clara não estoura.
  const tones = new Map();
  function even([r, g, b]) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), sat = max ? (max - min) / max : 0;
    if (sat < .14) return 'rgb(150, 150, 162)'; // preto e branco: luz neutra
    const boost = Math.max(1, .62 / sat); // cor lavada ganha um pouco de vida
    return `rgb(${[r, g, b].map((c) => Math.round(Math.max(0, max - (max - c) * boost) * 205 / max)).join(', ')})`;
  }
  function vivid(image) {
    const canvas = document.createElement('canvas'), N = 12;
    canvas.width = canvas.height = N;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, N, N);
    const { data } = ctx.getImageData(0, 0, N, N);
    const hues = Array.from({ length: 12 }, () => [0, 0, 0, 0]); // por família de cor: peso e soma de vermelho, verde e azul
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = data.subarray(i, i + 4), max = Math.max(r, g, b), range = max - Math.min(r, g, b);
      const hue = !range ? 0 : max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
      const weight = (a / 255) * ((range / 255) ** 2 + .0004), into = hues[Math.floor(hue * 2) % 12];
      [1, r, g, b].forEach((c, k) => { into[k] += c * weight; });
    }
    // Cada família conta com as duas vizinhas: um degradê do laranja ao rosa é uma cor só.
    const around = hues.map((_, i) => [0, 1, 2, 3].map((k) => hues[(i + 11) % 12][k] + hues[i][k] + hues[(i + 1) % 12][k]));
    const [total, ...sum] = around.reduce((best, h) => (h[0] > best[0] ? h : best));
    return total ? even(sum.map((c) => c / total)) : null;
  }
  function toneOf(url) {
    if (tones.has(url)) return tones.get(url);
    if (tones.size >= 200) tones.delete(tones.keys().next().value);
    const tone = new Promise((done) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => { try { done(vivid(image)); } catch { done(null); } };
      image.onerror = () => done(null);
      image.src = url;
    });
    if (!url.startsWith('data:')) tones.set(url, tone); // foto ainda não salva: o endereço é a foto inteira
    return tone;
  }
  const hex = (color) => { const m = /^#([0-9a-f]{6})$/i.exec(color || ''); return m ? even([0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16))) : null; };
  // Põe em `node` a luz da foto (--luz no finish.css). Sem foto, a cor da pessoa ou do servidor.
  const lit = new WeakMap(); // nó -> foto ou cor que o ilumina agora
  function light(node, url, color) {
    const key = url || color || '';
    if (!node || lit.get(node) === key) return;
    const plain = () => { const tone = hex(color); if (tone) node.style.setProperty('--luz', tone); else node.style.removeProperty('--luz'); };
    if (!url || !lit.has(node)) plain();
    lit.set(node, key);
    if (url) toneOf(url).then((tone) => { if (lit.get(node) !== key) return; if (tone) node.style.setProperty('--luz', tone); else plain(); });
  }

  // ---------- A seleção desliza ----------
  // Chamar antes de redesenhar a lista; a função devolvida, depois. A marca do item ativo é o ::after dele.
  function slide(selector, id) {
    const old = calm() ? null : document.querySelector(selector);
    const from = old?.getBoundingClientRect();
    const before = old && id(old);
    return () => {
      if (!from?.height) return;
      const now = document.querySelector(selector);
      if (!now || id(now) === before) return;
      const to = now.getBoundingClientRect(), dy = from.top - to.top;
      if (!to.height || Math.abs(dy) < 4 || Math.abs(dy) > 900) return;
      now.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { pseudoElement: '::after', duration: 340, easing: EASE });
    };
  }

  // ---------- Os quadros da chamada se rearrumam ----------
  // `key` diz o que está no palco: só quando ele muda os quadros são medidos (antes e depois) e deslizam para o lugar novo.
  let stageKey = '';
  function reflow(stage, key) {
    const same = key === stageKey, first = !stageKey;
    stageKey = key;
    if (same || first || calm() || document.fullscreenElement || stage.querySelector('.immersive, .cinema')) return () => {};
    const was = new Map([...stage.querySelectorAll('.tile')].map((tile) => [tile, tile.getBoundingClientRect()]));
    return () => {
      for (const [tile, a] of was) {
        if (!tile.isConnected || !a.width) continue;
        const b = tile.getBoundingClientRect();
        if (!b.width) continue;
        const dx = a.left + a.width / 2 - b.left - b.width / 2, dy = a.top + a.height / 2 - b.top - b.height / 2;
        const grow = Math.min(1.16, Math.max(.86, Math.sqrt((a.width * a.height) / (b.width * b.height)))); // escala igual nos dois lados: o rosto não estica
        if (Math.abs(dx) + Math.abs(dy) < 3 && Math.abs(grow - 1) < .01) continue;
        tile.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${grow})` }, { transform: 'none' }], { duration: 440, easing: EASE });
      }
    };
  }

  // ---------- Barrinhas de quem fala: seguem o volume da voz ----------
  // Eram uma animação sem fim: três riscos de 12 px faziam o navegador redesenhar a tela a cada quadro, mais da metade do
  // processador gasto na chamada (medido em 22/12). Aqui mudam junto com a medida da voz (10 vezes por segundo), e só
  // quando a altura muda. Sem transição de propósito: ela traria de volta o redesenho a cada quadro.
  const SHAPES = [[.62, 1, .74], [.88, .7, 1], [.7, .92, .56], [1, .78, .86]];
  let beat = 0;
  function bars(rows) { // [[nó das barrinhas, volume em dB], …]
    if (!rows.length || calm()) return;
    beat++;
    rows.forEach(([node, db], person) => {
      const level = Math.min(1, Math.max(0, (db + 52) / 34)), shape = SHAPES[(beat + person) % SHAPES.length];
      [...node.children].forEach((bar, i) => {
        const height = `scaleY(${(Math.round((.25 + .75 * level * shape[i]) * 8) / 8).toFixed(3)})`;
        if (bar.style.transform !== height) bar.style.transform = height;
      });
    });
  }

  return { light, slide, reflow, bars };
})();
