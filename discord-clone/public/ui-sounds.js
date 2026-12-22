// Sons de toque: clicar, abrir um menu, ligar uma opção, reagir, enviar, e uma nota baixinha ao passar o mouse pelos
// servidores e pelos botões da chamada. Tudo gerado na hora (sem arquivo), bem mais baixo que os sons da chamada e na
// mesma escala deles (ré maior pentatônica). Os botões que já têm som próprio (mutar, sair, entrar na sala, soundboard,
// Salão do Mudae) ficam de fora. Escuta o documento inteiro, então nenhuma tela precisa chamar nada; só o envio de
// mensagem é avisado pelo app.js. Liga e desliga em Configurações > Notificações e sons.
window.UISounds = (() => {
  let enabled = localStorage.getItem('uiSounds') !== 'false';
  const SCALE = [293.7, 329.6, 370, 440, 493.9, 587.3, 659.3, 740, 880, 987.8, 1174.7];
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
    // Passar o mouse: uma nota de música de caixinha, no limite do audível.
    hover: (c, o, t, step) => { const f = SCALE[step]; note(c, o, t, { f, d: 0.1, v: 0.024 }); note(c, o, t, { f: f * 2, d: 0.03, v: 0.006 }); },
    // Clicar: "toc" redondo. A altura varia um pouquinho para dois cliques seguidos não soarem iguais.
    press: (c, o, t) => { const k = 0.97 + Math.random() * 0.06; touch(c, o, t, { f: 2100 * k, d: 0.012, v: 0.05 }); note(c, o, t, { f: 520 * k, to: 300 * k, d: 0.06, v: 0.05 }); },
    // Abrir: dois toques subindo, colados.
    open: (c, o, t) => { touch(c, o, t, { f: 1700, d: 0.012, v: 0.035 }); note(c, o, t, { f: 440, d: 0.07, v: 0.032 }); note(c, o, t + 0.035, { f: 659.3, d: 0.11, v: 0.03 }); },
    // Chavinha: para cima e clara ao ligar, para baixo e abafada ao desligar.
    on: (c, o, t) => { touch(c, o, t, { f: 2600, d: 0.01, v: 0.05 }); note(c, o, t, { f: 587.3, d: 0.05, v: 0.035 }); note(c, o, t + 0.045, { f: 880, d: 0.14, v: 0.045 }); },
    off: (c, o, t) => { touch(c, o, t, { f: 1500, d: 0.012, v: 0.05 }); note(c, o, t, { f: 587.3, d: 0.05, v: 0.04 }); note(c, o, t + 0.045, { f: 370, to: 340, d: 0.1, v: 0.045 }); },
    // Reagir: uma bolhinha que estoura.
    react: (c, o, t) => { note(c, o, t, { f: 420, to: 1180, d: 0.075, v: 0.06 }); touch(c, o, t + 0.045, { f: 2400, d: 0.01, v: 0.03 }); },
    // Enviar: a mensagem sai voando, curta e para cima.
    send: (c, o, t) => { touch(c, o, t, { f: 1500, d: 0.03, v: 0.03 }); note(c, o, t, { f: 440, to: 880, d: 0.09, v: 0.045 }); note(c, o, t + 0.055, { f: 1174.7, d: 0.12, v: 0.018 }); },
  };

  function play(name, step = 5) {
    // Antes do primeiro clique o navegador segura o áudio: o som sairia atrasado, tudo de uma vez.
    if (!enabled || !DRAW[name] || navigator.userActivation?.hasBeenActive === false) return;
    Sounds.through((c, out, at) => DRAW[name](c, out, at, Math.min(SCALE.length - 1, Math.max(0, step))));
  }

  const inApp = () => document.documentElement.classList.contains('in-app');
  // Quem já faz barulho sozinho, ou é conteúdo que toca (vídeo, áudio, soundboard, Salão do Mudae).
  const OWN = '#btn-mute, #btn-deafen, #sc-mic, #sc-deaf, .hangup, .ic-btn, .sb-card, .sb-add, #salon-view, .att-audio, audio, video, .voice-message, #lab-troca, .group-channel-item:not(.my-room) [aria-label^="Canal de voz"]';
  const OPENERS = '[aria-haspopup], .server-name, #btn-settings, #btn-emoji, #btn-gif, #btn-attach, #sc-sounds, #sc-music, .sc-caret, .channel-gear, .feedback-link, .reaction.add';

  document.addEventListener('click', (e) => {
    if (!enabled || !inApp() || !(e.target instanceof Element)) return;
    if (e.target.closest('.reaction:not(.add), #emoji-picker button')) return play('react');
    const target = e.target.closest('button, [role=button], [role=tab], [role=menuitem], a[href], .rail-item, .member, .friend-row');
    if (!target || target.disabled || target.closest(OWN)) return;
    play(target.matches(OPENERS) ? 'open' : 'press');
  }, true);
  document.addEventListener('change', (e) => {
    if (inApp() && e.target.matches?.('input[type=checkbox]') && !e.target.closest(OWN)) play(e.target.checked ? 'on' : 'off');
  }, true);
  document.addEventListener('contextmenu', () => { // na ida (capture): o menu das pessoas segura o evento na volta
    if (enabled && inApp()) setTimeout(() => { if (document.querySelector('#context-menu:not(.hidden)')) play('open'); });
  }, true);

  // Passar o mouse: descer pela lista de servidores desce a escala; ir para a direita na barra da chamada sobe.
  let last = null, lastAt = 0;
  document.addEventListener('pointerover', (e) => {
    if (!enabled || e.pointerType !== 'mouse' || e.buttons || !(e.target instanceof Element)) return;
    const target = e.target.closest('#servers .rail-item, #stage-controls .sc-btn');
    if (target === last) return;
    last = target;
    if (!target || target.disabled || e.timeStamp - lastAt < 40) return;
    lastAt = e.timeStamp;
    const rail = target.matches('.rail-item');
    const all = [...document.querySelectorAll(rail ? '#servers .rail-item' : '#stage-controls .sc-btn')].filter((b) => b.offsetParent);
    const i = Math.max(0, all.indexOf(target)), top = SCALE.length - 1;
    const wave = i % (top * 2), down = wave > top ? top * 2 - wave : wave; // muitos servidores: a escala desce e volta
    play('hover', rail ? top - down : Math.min(top, 3 + i));
  });

  return {
    play,
    get enabled() { return enabled; },
    set enabled(v) { enabled = !!v; localStorage.setItem('uiSounds', enabled); },
  };
})();
