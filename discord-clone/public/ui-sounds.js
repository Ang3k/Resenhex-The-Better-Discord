// Sons da interface: abrir um menu, ligar uma opção, reagir e enviar. Andar pelo app (canal, servidor, nick, aba, botão
// comum) é silencioso, e passar o mouse também: o dono achou demais. Som só quando algo muda ou acontece. Tudo gerado
// na hora (sem arquivo) e bem mais baixo que os sons da chamada. Menus e chavinhas são ouvidos aqui, no documento
// inteiro; enviar e reagir são avisados pelo app.js. Liga e desliga em Configurações > Notificações e sons.
window.UISounds = (() => {
  let enabled = localStorage.getItem('uiSounds') !== 'false';
  const hiss = new WeakMap(); // contexto de áudio -> 40 ms de ruído, usado no contato dos cliques

  // Uma nota curta: sobe em 2 ms, some em d segundos; "to" faz a altura escorregar.
  function note(c, out, at, { f, to = f, d, v }) {
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(f, at);
    if (to !== f) o.frequency.exponentialRampToValueAtTime(to, at + d * 0.7);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(v, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + d);
    o.connect(g).connect(out);
    o.start(at);
    o.stop(at + d + 0.01);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }
  // O contato: um sopro de ruído de poucos milésimos, filtrado para soar como dedo em plástico, e não como estalo.
  function touch(c, out, at, { f, d, v }) {
    let buffer = hiss.get(c);
    if (!buffer) {
      buffer = c.createBuffer(1, Math.round(c.sampleRate * 0.04), c.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      hiss.set(c, buffer);
    }
    const s = c.createBufferSource(), b = c.createBiquadFilter(), g = c.createGain();
    s.buffer = buffer;
    b.type = 'bandpass'; b.frequency.value = f; b.Q.value = 0.9;
    g.gain.setValueAtTime(v, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + d);
    s.connect(b).connect(g).connect(out);
    s.start(at);
    s.stop(at + d + 0.005);
    s.onended = () => { s.disconnect(); b.disconnect(); g.disconnect(); };
  }

  const DRAW = {
    // Abrir: dois toques subindo, colados.
    open: (c, o, t) => { touch(c, o, t, { f: 1700, d: 0.012, v: 0.035 }); note(c, o, t, { f: 440, d: 0.07, v: 0.032 }); note(c, o, t + 0.035, { f: 659.3, d: 0.11, v: 0.03 }); },
    // Chavinha: para cima e clara ao ligar, para baixo e abafada ao desligar.
    on: (c, o, t) => { touch(c, o, t, { f: 2600, d: 0.01, v: 0.05 }); note(c, o, t, { f: 587.3, d: 0.05, v: 0.035 }); note(c, o, t + 0.045, { f: 880, d: 0.14, v: 0.045 }); },
    off: (c, o, t) => { touch(c, o, t, { f: 1500, d: 0.012, v: 0.05 }); note(c, o, t, { f: 587.3, d: 0.05, v: 0.04 }); note(c, o, t + 0.045, { f: 370, to: 340, d: 0.1, v: 0.045 }); },
    // Reagir: uma bolhinha que estoura.
    react: (c, o, t) => { note(c, o, t, { f: 420, to: 1180, d: 0.075, v: 0.06 }); touch(c, o, t + 0.045, { f: 2400, d: 0.01, v: 0.03 }); },
    // Enviar: a mensagem sai voando, curta e para cima. Metade do volume dos outros: é o que mais se repete.
    send: (c, o, t) => { touch(c, o, t, { f: 1500, d: 0.03, v: 0.015 }); note(c, o, t, { f: 440, to: 880, d: 0.09, v: 0.0225 }); note(c, o, t + 0.055, { f: 1174.7, d: 0.12, v: 0.009 }); },
  };

  function play(name) {
    // Antes do primeiro clique o navegador segura o áudio: o som sairia atrasado, tudo de uma vez.
    if (!enabled || !DRAW[name] || navigator.userActivation?.hasBeenActive === false) return;
    Sounds.through(DRAW[name]);
  }

  const inApp = () => document.documentElement.classList.contains('in-app');
  const OWN = '#salon-view, #lab-troca'; // quem já tem som próprio
  const MENUS = '#server-header, #btn-settings';

  document.addEventListener('click', (e) => {
    if (enabled && inApp() && e.target instanceof Element && e.target.closest(MENUS)) play('open');
  }, true);
  document.addEventListener('change', (e) => {
    if (inApp() && e.target.matches?.('input[type=checkbox]') && !e.target.closest(OWN)) play(e.target.checked ? 'on' : 'off');
  }, true);
  document.addEventListener('contextmenu', () => { // na ida (capture): o menu das pessoas segura o evento na volta
    if (enabled && inApp()) setTimeout(() => { if (document.querySelector('#context-menu:not(.hidden)')) play('open'); });
  }, true);

  return {
    play,
    get enabled() { return enabled; },
    set enabled(v) { enabled = !!v; localStorage.setItem('uiSounds', enabled); },
  };
})();
