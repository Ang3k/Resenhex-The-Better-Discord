/* Os controles da transmissão de tela, por cima da imagem (o visual fica em stream-hud.css):
   - a cápsula no alto, com o tempo no ar, quem está vendo e a engrenagem dos Ajustes. Para não cobrir o jogo, ela fica
     guardada numa ilha pequena e só abre quando o mouse vai até lá;
   - o menu Ajustes, de quem transmite e de quem assiste;
   - a plateia: na fileira de baixo, quem está vendo a tela em destaque fica aceso.
   No toque não há mouse para chamar a cápsula de volta: ela fica à vista, e o resto está nos Ajustes. */
window.StreamHud = function (app) {
  const { state, el, Icon } = app;
  const $ = (selector, root = document) => root.querySelector(selector);
  const huds = new Map(); // bloco da tela -> o que a cápsula dele está mostrando
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reduceMotion === 'true';
  const touch = () => app.touch;
  const OPENING = 3400, AFTER = 2400, IDLE = 2600, LEAVE = 650, INTENT = 130, NOTICE = 1700;

  // Os perfis de quem transmite, do mais usado em jogo para o mais leve. O que não estiver aqui (celular) usa o texto dele.
  const PROFILES = {
    p1080_60: { icon: 'gamepad', about: 'Jogos e vídeos' },
    p1080: { icon: 'file', about: 'Textos e apresentações' },
    p720: { icon: 'signal', about: 'Gasta menos internet' },
    auto: { icon: 'activity', about: 'Muda conforme a internet', upTo: true },
  };
  const WATCH = {
    source: { icon: 'sparkles', about: 'A melhor imagem', size: '1080p', upTo: true },
    auto: { icon: 'activity', about: 'Muda conforme a internet', size: '1080p', upTo: true },
    economy: { icon: 'signal', about: 'Gasta menos internet', size: '720p', fps: 15 },
  };
  const shortName = (label) => label.split(' · ')[0];
  function profiles() {
    const all = Object.fromEntries(app.sharePresets()), order = [...Object.keys(PROFILES).filter((key) => all[key]), ...Object.keys(all).filter((key) => !PROFILES[key])];
    return order.map((key) => ({ key, name: shortName(all[key].label), about: all[key].desc, icon: 'screen', size: Math.min(all[key].width, all[key].height) + 'p', fps: all[key].fps, ...PROFILES[key] }));
  }
  const watchModes = () => Object.entries(WATCH).map(([key, mode]) => ({ key, name: MediaPolicy.watchModes[key].label, ...mode }));

  // ---------- o que cada tela mostra ----------
  const entryOf = (o) => app.voiceEntry(o.sid) || o.entry; // o objeto guardado pode ser de um estado anterior
  const viewersOf = (o) => (entryOf(o).viewers || []).map((sid) => app.voiceEntry(sid)).filter((entry) => entry && entry.sid !== o.sid)
    .map((entry) => ({ sid: entry.sid, member: app.member(entry.accountId) })).filter((viewer) => viewer.member);
  // Você por último: quem olha quer saber quem mais está ali.
  const audience = (o) => viewersOf(o).sort((a, b) => (a.sid === state.me.sid) - (b.sid === state.me.sid));
  const nameOf = (viewer) => (viewer.sid === state.me.sid ? 'você' : viewer.member.name);
  const list = (names) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' e ' + names.at(-1));
  const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  const startedAt = (h) => { const at = entryOf(h.o).sharedAt; return at ? at - (state.clockSkew || 0) : h.since ||= Date.now(); };
  function clock(h) {
    const s = Math.max(0, Math.floor((Date.now() - startedAt(h)) / 1000)), two = (n) => String(n).padStart(2, '0'), hours = Math.floor(s / 3600);
    return (hours ? hours + ':' + two(Math.floor(s / 60) % 60) : two(Math.floor(s / 60))) + ':' + two(s % 60);
  }
  const silent = (o) => (o.self ? !!app.ownStreamSound()?.muted : app.streamSound(o.accountId).muted);
  // Fps medido perto de 60, 30 ou 15 aparece redondo: o número não fica trocando entre 58, 59 e 60.
  const steady = (fps) => [60, 30, 15].find((step) => Math.abs(fps - step) <= 3) || Math.round(fps);
  // Quem transmite só vê o aviso quando a qualidade baixou para todo mundo; se foi para uma pessoa, os Ajustes dizem qual.
  function tight(o) {
    const now = app.streamNow(o.sid);
    return !!now?.low && (!o.self || now.slow.length >= viewersOf(o).length);
  }
  function quality(o) {
    const now = app.streamNow(o.sid);
    if (!o.self) return now?.height ? `${now.height}p / ${steady(now.fps || 0)}` : MediaPolicy.watchModes[app.getWatchQuality(o.sid)].label;
    const preset = profiles().find((item) => item.key === state.sharePreset);
    if (!preset) return 'Ajustes';
    return preset.upTo ? preset.name : `${preset.name} · ${tight(o) ? now.low + 'p' : preset.size} / ${preset.fps}`;
  }
  // Na ilha pequena entra só o que foi medido agora: sem ninguém assistindo não há número, e a imagem parada não tem fps.
  function measured(o) {
    const now = app.streamNow(o.sid);
    return now?.height ? [now.height + 'p', now.fps ? steady(now.fps) + ' fps' : ''] : ['', ''];
  }
  function note(o) {
    const now = app.streamNow(o.sid);
    if (!now?.low) return '';
    if (!tight(o)) return `Para ${list(viewersOf(o).filter((viewer) => now.slow.includes(viewer.sid)).map((viewer) => viewer.member.name))}, ${now.low}p por enquanto`;
    const why = now.cause === 'net' ? 'Internet fraca, ' : now.cause === 'cpu' ? 'Computador no limite, ' : '';
    return `${why}${now.low}p por enquanto`;
  }

  // Clicar na cápsula ou no menu nunca é clicar na tela: o botão clicado pode ser refeito no meio do clique, então o
  // bloqueio é aqui, e não procurando de onde o clique veio.
  const apart = (node) => { for (const type of ['click', 'dblclick']) node.addEventListener(type, (e) => e.stopPropagation()); return node; };

  // ---------- peças ----------
  const face = (member, sid = '') => app.avatar(member, 'hl-foto' + (sid && state.speaking.has(sid) ? ' speaking' : ''), sid);
  function faces(people, max = 3) {
    if (people.length === max + 1) max++; // "+1" ocupa o mesmo lugar da foto
    const pile = el('span', { class: 'hl-pilha' }, ...people.slice(0, max).map((viewer) => face(viewer.member)));
    if (people.length > max) pile.append(el('span', { class: 'hl-mais', textContent: '+' + (people.length - max) }));
    return pile;
  }
  function watching(o) {
    const people = audience(o);
    if (!people.length) return null;
    return el('span', { class: 'hl-quem', role: 'img', tip: sentence(list(people.map(nameOf))), ariaLabel: people.length + ' assistindo' }, faces(people));
  }
  const fold = (...children) => el('span', { class: 'hl-dobra' }, el('span', { class: 'hl-dentro' }, ...children.filter(Boolean)));
  const button = (key, icon, label, run, cls = '', text = '') => el('button', { type: 'button', class: 'hl-btn ' + cls, tip: label, ariaLabel: label, data: { k: key }, onclick: () => run() },
    Icon(icon, 18), ...(text ? [el('span', { textContent: text })] : []));
  const live = (h, words) => el('span', { class: 'hl-vivo' + (entryOf(h.o).paused ? ' pausada' : '') }, el('i', { ariaHidden: 'true' }),
    ...(words ? [el('b', { textContent: entryOf(h.o).paused ? 'Pausada' : 'Ao vivo' })] : []), el('time', { textContent: clock(h) }));
  function volume(o, key = 'volume') {
    const muted = silent(o), sound = app.streamSound(o.accountId);
    const slider = el('input', { type: 'range', class: 'hl-fader', min: 0, max: 100, value: Math.round((muted ? 0 : state.streamVolume[o.accountId] ?? 1) * 100), ariaLabel: 'Volume da transmissão', data: { k: key } });
    slider.disabled = !!sound.locked;
    const paint = () => slider.style.setProperty('--fill', slider.value + '%');
    paint();
    slider.oninput = () => {
      paint(); app.setStreamVolume(o.accountId, slider.value / 100);
      const percent = slider.closest('.hp-linha')?.querySelector('.hp-pct');
      if (percent) percent.textContent = slider.value + '%';
    };
    slider.onchange = () => { refresh(); rebuildPanel(); };
    return slider;
  }

  // ---------- a cápsula ----------
  const signature = (h) => {
    const o = h.o, now = app.streamNow(o.sid);
    return JSON.stringify([o.self, o.phase, o.focus, !!entryOf(o).paused, silent(o), !!app.ownStreamSound(), app.streamSound(o.accountId).locked, state.streamVolume[o.accountId], o.member.name, o.member.avatarUrl,
      audience(o).map((viewer) => [viewer.sid, viewer.member.avatarUrl, viewer.member.name]), h.notice?.sid, h.called, canCall(o) && callWords(), !!document.fullscreenElement, !!now?.low]);
  };
  function pieces(h) {
    const o = h.o, full = document.fullscreenElement === h.tile;
    if (h.notice) return [el('span', { class: 'hl-aviso' }, face(h.notice.member), el('span', {}, el('b', { textContent: h.notice.member.name }), ' está assistindo'))];
    const gear = el('button', { type: 'button', class: 'hl-qual' + (tight(o) ? ' ajustada' : ''), ariaLabel: 'Ajustes da transmissão', ariaHaspopup: 'dialog', data: { k: 'ajustes' }, onclick: () => togglePanel(h) },
      Icon('settings', 18), fold(el('span', { class: 'hl-texto', textContent: quality(o) }), Icon('chevronDown', 14)));
    const mine = o.self && app.ownStreamSound(), sound = o.self ? mine : app.streamSound(o.accountId);
    const mute = !sound ? null : button('som', silent(o) ? 'volumeX' : 'volume', sound.label, () => { o.self ? app.toggleShareMute() : app.toggleStreamMute(o.accountId); rebuildPanel(); }, silent(o) ? 'desligado' : '');
    if (mute && !o.self && sound.locked) mute.disabled = true;
    const tools = fold(o.self ? mute : el('span', { class: 'hl-volume' }, mute, el('span', { class: 'hl-corre' }, volume(o))),
      document.pictureInPictureEnabled ? button('janela', 'pip', 'Abrir em janela flutuante', () => app.togglePip($('video', h.tile))) : null,
      full ? null : o.focus ? button('grade', 'grid', 'Ver em grade', app.showGrid) : button('grade', 'pin', 'Destacar esta tela', () => app.pin(h.tile.dataset.key)),
      button('cheia', full ? 'minimize' : 'maximize', full ? 'Sair da tela cheia' : 'Tela cheia', () => app.toggleFullscreen(h.tile)));
    const stop = o.self ? button('parar', 'stop', 'Parar transmissão', app.stopShare, 'parar', 'Parar') : button('parar', 'eyeOff', 'Parar de assistir', () => app.setWatching(o.sid, false), 'sair', 'Parar');
    const call = o.self && canCall(o) && el('button', { type: 'button', class: 'hl-chama', data: { k: 'chamar' }, disabled: !!h.called, textContent: h.called || callWords(), onclick: () => callEveryone(h) });
    const muted = silent(o) && el('span', { class: 'hl-semsom', role: 'img', ariaLabel: 'Sem som' }, Icon('volumeX', 15));
    const who = o.self ? null : el('span', { class: 'hl-dono' }, face(o.member, o.sid), el('b', { textContent: o.member.name }));
    return [who, live(h, o.self), watching(o) || call, muted, gear, tools, fold(stop)].filter(Boolean);
  }
  function draw(h) {
    const o = h.o, show = o.phase === 'playing' && o.stage;
    if (!show) { h.island?.remove(); h.dash?.remove(); h.island = h.dash = null; h.key = ''; return; }
    if (!h.island) {
      h.island = el('div', { class: 'hl hl-ilha', role: 'toolbar', ariaLabel: o.self ? 'Sua transmissão' : 'Transmissão de ' + o.member.name });
      // O teclado chega nos botões mesmo com a cápsula guardada; a ilha pequena é só para o mouse. Clicar nela já abre os Ajustes.
      h.dash = el('div', { class: 'hl hl-traco', ariaHidden: 'true', onclick: () => { come(h); adjust(h); } },
        el('span', { class: 'hl-aba' }, el('i'), el('b', { class: 'hl-mede' }, el('span'), el('span')), Icon('settings', 17), el('em', { textContent: 'Ajustes' })));
      h.island.addEventListener('click', (e) => {
        if (!(performance.now() - h.came < 700 && near(h, e.clientX, e.clientY, 0, 0))) return;
        e.preventDefault(); e.stopPropagation(); adjust(h);
      }, true);
      apart(h.dash); apart(h.island);
      h.tile.append(h.dash, h.island);
    }
    h.tile.classList.toggle('hl-apertada', tight(o));
    h.tile.classList.toggle('hl-pausada', !!entryOf(o).paused);
    if ($('.hl-fader:active', h.island)) return; // arrastando o volume: redesenhar soltaria o dedo
    const key = signature(h);
    if (key !== h.key) {
      h.key = key;
      const focused = h.island.contains(document.activeElement) && document.activeElement.dataset.k;
      h.island.classList.toggle('avisando', !!h.notice);
      h.island.replaceChildren(...pieces(h));
      if (focused) $(`[data-k="${focused}"]`, h.island)?.focus({ preventScroll: true });
    }
    // Os números mudam a cada medição: só o texto é trocado.
    const numbers = measured(o);
    [...h.dash.querySelectorAll('.hl-mede span')].forEach((node, i) => { if (node.textContent !== numbers[i]) node.textContent = numbers[i]; });
    const text = $('.hl-texto', h.island), gear = $('.hl-qual', h.island);
    if (text && text.textContent !== quality(o)) text.textContent = quality(o);
    if (gear) {
      gear.classList.toggle('ajustada', tight(o));
      const tip = panel?.h === h ? '' : app.streamNow(o.sid)?.numbers || 'Ajustes';
      if (tip) gear.dataset.tip = tip; else delete gear.dataset.tip;
    }
  }

  // ---------- aparecer e sumir ----------
  // A cápsula se apresenta ao começar e depois fica guardada na ilha pequena: um ponto de ao vivo e a engrenagem. Ela só abre
  // quando o mouse vai até ali: passar pela imagem, dar zoom ou arrastar nunca a chama, porque é a hora de ver a tela inteira.
  const gone = (h) => h.tile.classList.contains('hl-some');
  let tabbing = false; // andando pelo teclado; clicar também dá foco, e aí ele não segura a cápsula aberta
  document.addEventListener('keydown', (e) => { if (e.key === 'Tab') tabbing = true; }, true);
  document.addEventListener('pointerdown', () => { tabbing = false; }, true);
  // Pela última posição do mouse, e não por :hover: a cápsula cresce debaixo dele, e o navegador só atualiza o :hover quando ele se mexe.
  const under = (h) => { const r = h.island.getBoundingClientRect(); return !!h.inside && h.x >= r.left && h.x <= r.right && h.y >= r.top && h.y <= r.bottom; };
  const held = (h) => !!(panel?.h === h || h.notice || entryOf(h.o).paused || $('.sz-hud:hover', h.tile)
    || (h.island && (under(h) || (tabbing && h.island.contains(document.activeElement)) || $('.hl-fader:active', h.island))));
  // Fica à vista por `ms` e volta para a ilha pequena, a não ser que algo a segure: o menu, o mouse em cima, o teclado, um aviso, a pausa.
  function stay(h, ms) {
    if (gone(h)) { h.tile.classList.remove('hl-some'); paintClock(h); }
    clearTimeout(h.goneTimer);
    if (!touch()) h.goneTimer = setTimeout(() => (held(h) ? stay(h, LEAVE) : tuck(h)), ms);
  }
  // A cápsula cresce da largura que a ilha pequena tem na hora, que muda com os números e com a palavra Ajustes.
  function fit(h) {
    const width = h.dash?.firstChild.offsetWidth;
    if (width) h.tile.style.setProperty('--ilha', width + 'px');
  }
  function tuck(h) {
    clearTimeout(h.goneTimer); clearTimeout(h.openTimer);
    fit(h);
    h.tile.classList.remove('hl-perto', 'hl-aberta');
    h.tile.classList.add('hl-some');
  }
  function come(h) {
    clearTimeout(h.comeTimer); h.comeTimer = 0;
    h.woke = performance.now();
    if (gone(h)) { h.came = h.woke; fit(h); }
    if (!touch()) h.tile.classList.add('hl-perto');
    stay(h, IDLE);
  }
  // Ajustes a partir da ilha pequena. A cápsula ainda está crescendo: o menu acerta o lugar quando ela termina.
  function adjust(h) {
    if (panel?.h === h) return;
    togglePanel(h);
    setTimeout(placePanel, 420);
  }
  // Ao começar, a cápsula aparece aberta, se recolhe e vira a ilha pequena: é assim que a pessoa descobre onde ela fica.
  function open(h) {
    stay(h, OPENING + AFTER);
    if (touch()) return;
    alive(h);
    h.tile.classList.add('hl-aberta');
    clearTimeout(h.openTimer);
    h.openTimer = setTimeout(() => h.tile.classList.remove('hl-aberta'), OPENING);
  }
  const hudAt = (target) => huds.get(target.closest?.('.tile.screen'));
  const onControls = (target) => !!target.closest?.('.hl, .hl-painel, .sz-hud');
  // Com o mouse parado a ilha pequena encolhe um pouco; na tela cheia ela some, junto com o cursor.
  function alive(h) {
    h.tile.classList.remove('hl-quieta');
    clearTimeout(h.quietTimer);
    h.quietTimer = setTimeout(() => (held(h) ? alive(h) : h.tile.classList.add('hl-quieta')), IDLE);
  }
  // Com o mouse chegando perto a engrenagem gira e a palavra Ajustes aparece, para mostrar que é ali.
  function stretch(h, near) {
    const value = near.toFixed(2);
    if (h.near === value) return;
    h.near = value; h.dash.style.setProperty('--perto', value);
  }
  function leave(h) {
    clearTimeout(h.comeTimer); h.comeTimer = 0;
    if (h.inside && !gone(h)) stay(h, LEAVE);
    h.inside = false;
  }
  const away = (h, x, y) => { const r = h.dash.firstChild.getBoundingClientRect(); return [Math.max(r.left - x, x - r.right, 0), Math.max(r.top - y, y - r.bottom, 0)]; };
  const near = (h, x, y, dx, dy) => { const [ax, ay] = away(h, x, y); return ax <= dx && ay <= dy; };
  function reaches(h, x, y) {
    stretch(h, Math.max(0, 1 - Math.hypot(...away(h, x, y)) / 170));
    if (gone(h)) return near(h, x, y, 24, 16);
    const bar = h.island.getBoundingClientRect(), zoom = h.tile.classList.contains('sz-zoomed') && $('.sz-hud', h.tile)?.getBoundingClientRect();
    return x > bar.left - 26 && x < bar.right + 26 && y < Math.max(bar.bottom, zoom?.bottom || 0) + 22;
  }
  document.addEventListener('mousemove', (e) => {
    if (!huds.size || touch()) return;
    const h = hudAt(e.target);
    for (const other of huds.values()) if (other !== h && other.dash) { leave(other); stretch(other, 0); }
    if (!h?.island) return;
    const now = performance.now(), mine = onControls(e.target);
    if (!(now - h.moved < 200)) { h.moved = now; alive(h); }
    if (!(reaches(h, e.clientX, e.clientY) || (mine && !gone(h))) || (!mine && (e.buttons || now < h.zoomed))) { leave(h); return; }
    h.inside = true; h.x = e.clientX; h.y = e.clientY;
    // Só de passar por ali ela não abre: o mouse precisa parar um instante.
    if (gone(h)) h.comeTimer ||= setTimeout(() => come(h), INTENT);
    else if (now - h.woke > 200 || !h.tile.classList.contains('hl-perto')) come(h);
  }, { passive: true });
  document.documentElement.addEventListener('mouseleave', () => { for (const h of huds.values()) if (h.dash) { leave(h); stretch(h, 0); } });
  document.addEventListener('wheel', (e) => {
    const h = huds.size && !touch() ? hudAt(e.target) : null;
    if (!h?.island || onControls(e.target)) return;
    h.zoomed = performance.now() + 500;
    leave(h);
    if (!held(h)) tuck(h);
  }, { passive: true });
  document.addEventListener('focusin', (e) => { const h = tabbing && e.target.closest?.('.hl') && hudAt(e.target); if (h) come(h); });

  // Quem começou a assistir aparece na cápsula por um instante, um por vez.
  function announce(h) {
    if (h.notice || !h.queue.length || !h.island || panel?.h === h) return; // com o menu aberto, o aviso tiraria a engrenagem debaixo dele
    h.notice = h.queue.shift();
    stay(h, NOTICE + 1200); draw(h);
    setTimeout(() => { h.notice = null; draw(h); setTimeout(() => announce(h), 400); }, NOTICE);
  }
  function arrivals(h) {
    const now = viewersOf(h.o), before = h.viewers;
    h.viewers = new Set(now.map((viewer) => viewer.sid));
    if (!h.o.self || !before) return;
    h.queue.push(...now.filter((viewer) => !before.has(viewer.sid)));
    if (h.queue.length > 3) h.queue.splice(0, h.queue.length - 3);
    announce(h);
  }

  // ---------- "Chamar a galera" ----------
  // Avisa quem está na sala e ainda não abriu a tela; sozinho na sala, copia o convite do servidor.
  const canCall = (o) => o.self && !viewersOf(o).length && (app.roomPeople().length > 0 || app.canInvite());
  const onlyOne = () => { const people = app.roomPeople(); return people.length === 1 ? app.member(people[0].accountId) : null; };
  const callWords = () => 'Chamar ' + (onlyOne()?.name || 'a galera');
  async function callEveryone(h) {
    if (!app.roomPeople().length) { app.copyInvite(); return; }
    const told = await app.callEveryone();
    if (!told) return;
    h.called = onlyOne() ? 'Aviso enviado' : 'Galera avisada';
    draw(h);
    setTimeout(() => { h.called = ''; draw(h); }, 20_000);
  }

  // ---------- o convite para assistir, no lugar da imagem ----------
  // Fica dentro do .watch-overlay do bloco; na fileira de baixo só o botão aparece (call-stage.css).
  const PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.8v14.4c0 .8.9 1.3 1.6.9l11.3-7.2c.6-.4.6-1.3 0-1.7L8.6 3.9C7.9 3.5 7 4 7 4.8z"/></svg>';
  function invite(o) {
    const waiting = o.phase === 'loading', people = audience(o).filter((viewer) => viewer.sid !== state.me.sid);
    const symbol = el('span', { class: 'hl-play', ariaHidden: 'true' });
    symbol.innerHTML = PLAY;
    return el('div', { class: 'hl-convite' + (waiting ? ' abrindo' : '') }, face(o.member, o.sid),
      el('span', { class: 'hl-diz' }, el('b', { textContent: o.member.name + ' está ao vivo' }), el('small', { textContent: o.member.activity?.name || 'Compartilhando a tela' })),
      ...(people.length ? [el('span', { class: 'hl-quem', role: 'img', tip: sentence(list(people.map(nameOf))), ariaLabel: people.length + ' assistindo' }, faces(people))] : []),
      ...(waiting ? [el('span', { class: 'hl-girando', role: 'status' }, el('i', { ariaHidden: 'true' }), 'Abrindo')] : []),
      el('button', { type: 'button', class: 'watch-btn' + (waiting ? ' parar' : ''), ariaLabel: waiting ? 'Parar de assistir' : 'Assistir transmissão de ' + o.member.name,
        onclick: (e) => { e.stopPropagation(); app.setWatching(o.sid, !waiting); } }, ...(waiting ? [Icon('x', 18)] : [symbol, el('span', { textContent: 'Assistir' })])));
  }
  const inviteKey = (o) => JSON.stringify([o.phase, o.member.name, o.member.avatarUrl, o.member.activity?.name, audience(o).map((viewer) => [viewer.sid, viewer.member.avatarUrl])]);

  // ---------- menu Ajustes ----------
  let panel = null; // { h, node, anchor, live }
  function closePanel(refocus) {
    if (!panel) return;
    const { node, h, anchor } = panel;
    panel = null;
    Motion.fadeCopy?.(node);
    node.remove();
    h?.tile.classList.remove('hl-menu');
    if (h) { draw(h); stay(h, LEAVE); announce(h); }
    if (refocus) (h?.island && $('[data-k="ajustes"]', h.island) || anchor)?.focus?.({ preventScroll: true });
  }
  function togglePanel(h, anchor) {
    if (panel) { const same = panel.h === h; closePanel(); if (same) return; }
    panel = { h, anchor, sheet: touch() && matchMedia('(max-width: 640px)').matches };
    h?.tile.classList.add('hl-menu');
    if (h) { h.notice = null; stay(h, IDLE); draw(h); }
    buildPanel(true);
    if (h) draw(h);
  }
  // Compartilhar tela no navegador ou no celular, antes de transmitir: o mesmo menu, e escolher a qualidade já começa.
  const startPanel = (anchor) => togglePanel(null, anchor);
  // O palco é redesenhado a toda hora: o menu só é refeito quando muda algo dele, e nunca com uma lista aberta ou o volume na mão.
  const busy = () => !!$('select:focus, .hl-fader:active', panel.node);
  // A minha transmissão parou por fora (a barra do navegador, a janela fechada): o menu dela não vale mais.
  const stale = () => !!panel?.h?.o.self && !state.local.screen;
  const rebuildPanel = () => { if (panel && !busy()) buildPanel(); };
  const panelKey = (o) => o && JSON.stringify([state.sharePreset, app.ownStreamSound(), app.streamSound(o.accountId), state.streamVolume[o.accountId], app.getWatchQuality(o.sid), state.deafened, note(o), viewersOf(o).length > 0]);
  function row(item, { checked, run, radio }) {
    const node = el('button', { type: 'button', class: 'hp-perfil' + (checked ? ' atual' : ''), data: { k: item.key, preset: item.key }, onclick: run },
      el('span', { class: 'hp-ico' }, Icon(item.icon, 19)), el('span', { class: 'hp-texto' }, el('b', { textContent: item.name }), el('small', { textContent: item.about })),
      el('span', { class: 'hp-num' }, (item.upTo ? 'até ' : '') + item.size, ...(item.fps ? [el('i', { textContent: ' / ' + item.fps })] : [])));
    if (radio) { node.setAttribute('role', 'radio'); node.setAttribute('aria-checked', String(checked)); node.tabIndex = checked ? 0 : -1; }
    return node;
  }
  function choices(items, current, choose, radio = true) {
    const box = el('div', { class: 'hp-lista', role: radio ? 'radiogroup' : 'group', ariaLabel: 'Qualidade' }, ...items.map((item) => row(item, { checked: item.key === current, run: () => choose(item.key), radio })));
    box.addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], rows = [...box.children];
      if (!step) return;
      e.preventDefault(); rows[(rows.indexOf(document.activeElement) + step + rows.length) % rows.length].focus();
    });
    return box;
  }
  const line = (title, about, control) => el('label', { class: 'hp-linha' }, el('span', { class: 'hp-texto' }, el('b', { textContent: title }), ...(about ? [el('small', { textContent: about })] : [])), control);
  function soundSwitch(on, enabled, toggle) {
    const input = el('input', { type: 'checkbox', class: 'ds-switch', data: { k: 'som' }, checked: on });
    input.disabled = !enabled;
    input.onchange = () => { toggle(); refresh(); rebuildPanel(); };
    return input;
  }
  const action = (icon, text, run, cls = '') => el('button', { type: 'button', class: 'hp-acao ' + cls, data: { k: text }, onclick: () => { closePanel(); run(); } }, Icon(icon, 17), el('span', { textContent: text }));
  function sharerPanel(o) {
    const mine = app.ownStreamSound();
    // Outra fonte de som só vale na próxima tela: o "Trocar tela" acende para dizer isso.
    const swap = o && !app.phone && action('refresh', 'Trocar tela', app.switchScreen);
    const source = app.soundSource(!!o, (later) => { if (swap) swap.classList.toggle('chama', later); placePanel(); });
    const sound = el('div', { class: 'hp-som' }, ...(o ? [line('Som da transmissão', !mine ? 'Esta tela está sem som' : mine.muted ? 'Ninguém está ouvindo' : 'Quem assiste está ouvindo', soundSwitch(!!mine && !mine.muted, !!mine, app.toggleShareMute))] : []), ...(source ? [source] : []));
    return [choices(profiles(), state.sharePreset, (key) => {
      if (o) { app.setSharePreset(key); refresh(); rebuildPanel(); } else { closePanel(); app.setSharePreset(key); app.startShare(); }
    }, !!o),
    ...(sound.childNodes.length ? [sound] : []),
    o ? el('div', { class: 'hp-pe' }, swap, action('stop', 'Parar', app.stopShare, 'parar'))
      : el('p', { class: 'hp-dica', textContent: app.shareTip })];
  }
  function viewerPanel(o) {
    const sound = app.streamSound(o.accountId), muted = silent(o), slider = volume(o, 'volume-menu');
    return [choices(watchModes(), app.getWatchQuality(o.sid), (key) => { app.setWatchQuality(o.sid, key); refresh(); rebuildPanel(); }),
      el('div', { class: 'hp-som' }, line('Som da transmissão', sound.locked ? 'Ensurdecido pelo servidor' : state.deafened && muted ? 'Ligue para ouvir mesmo ensurdecido' : 'Só para você', soundSwitch(!muted, !sound.locked, () => app.toggleStreamMute(o.accountId))),
        el('label', { class: 'hp-linha' }, el('b', { class: 'hp-vol', textContent: 'Volume' }), slider, el('span', { class: 'hp-pct', textContent: slider.value + '%' }))),
      el('div', { class: 'hp-pe um' }, action('eyeOff', 'Parar de assistir', () => app.setWatching(o.sid, false)))];
  }
  function headline(o) {
    if (!o) return [el('strong', { textContent: 'Compartilhar tela' })];
    const now = app.streamNow(o.sid), text = now?.numbers || (o.self && !viewersOf(o).length ? 'Ninguém assistindo' : 'Medindo');
    return [el('strong', { textContent: 'Ajustes' }), el('span', { class: 'hp-agora' + (tight(o) ? ' ajustada' : ''), textContent: text, ...(now?.line ? { tip: now.line } : {}) })];
  }
  function buildPanel(fresh) {
    const { h } = panel, o = h?.o || null, focused = panel.node?.contains(document.activeElement) && document.activeElement.dataset.k, top = panel.node?.scrollTop || 0;
    const node = el('div', { class: 'hl-painel' + (fresh ? ' chega' : '') + (panel.sheet ? ' folha' : ''), role: 'dialog', ariaLabel: o ? 'Ajustes da transmissão' : 'Compartilhar tela', tabIndex: -1 },
      el('div', { class: 'hp-topo' }, ...headline(o)), ...(o && note(o) ? [el('p', { class: 'hp-nota', textContent: note(o) })] : []), ...(o && !o.self ? viewerPanel(o) : sharerPanel(o)));
    // Refeito, começa no lugar em que estava: quem o abriu pode ter saído da tela no meio tempo.
    if (panel.node) { node.style.cssText = panel.node.style.cssText; if (panel.node.dataset.lado) node.dataset.lado = panel.node.dataset.lado; panel.node.replaceWith(node); } else (document.fullscreenElement || document.body).append(node);
    panel.node = apart(node);
    panel.key = panelKey(o);
    node.scrollTop = top;
    placePanel();
    if (focused) $(`[data-k="${focused}"]`, node)?.focus({ preventScroll: true }); else if (fresh) node.focus({ preventScroll: true });
  }
  // Abre para o lado que tem espaço, sem cobrir o botão que o abriu.
  function placePanel() {
    if (!panel?.node || panel.sheet) return;
    const { node, h, anchor } = panel, gear = h?.island && $('[data-k="ajustes"]', h.island);
    const target = [anchor, gear].find((item) => item?.getBoundingClientRect().height);
    if (!target) return;
    const r = target.getBoundingClientRect(), w = node.offsetWidth, height = node.offsetHeight, below = r.bottom + 10 + height < innerHeight - 8;
    node.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    node.style.top = Math.max(8, Math.min(innerHeight - height - 8, below ? r.bottom + 10 : r.top - height - 10)) + 'px';
    node.dataset.lado = below ? 'baixo' : 'cima';
  }
  document.addEventListener('pointerdown', (e) => {
    if (!panel || e.target.closest?.('.hl-painel, [data-k="ajustes"], #sc-screen, #btn-share')) return;
    // Como folha do celular, o toque fora só fecha: não aciona o que está atrás dela.
    if (panel.sheet) {
      const swallow = (click) => { click.preventDefault(); click.stopPropagation(); };
      addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', swallow, { capture: true }), 500);
    }
    closePanel();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel) { e.stopImmediatePropagation(); closePanel(true); } }, true);
  document.addEventListener('fullscreenchange', () => closePanel());
  addEventListener('resize', () => { placePanel(); measure(); });

  // ---------- a imagem sem faixas pretas ----------
  // O bloco em destaque fica do tamanho exato da imagem, e a plateia encosta nele.
  let sized = '';
  function measure() {
    const stage = $('#stage'), h = [...huds.values()].find((item) => item.o.focus);
    if (!stage || !h || !h.tile.isConnected || document.fullscreenElement) return;
    const video = $('video', h.tile), photo = $('.stream-preview .sp-img', h.tile), strip = $('#stage-strip');
    const ratio = video?.srcObject && video.videoWidth ? video.videoWidth / video.videoHeight : photo?.naturalWidth ? photo.naturalWidth / photo.naturalHeight : 16 / 9;
    const css = getComputedStyle(stage), pad = (...sides) => sides.reduce((sum, side) => sum + (parseFloat(css['padding' + side]) || 0), 0);
    const wide = stage.clientWidth - pad('Left', 'Right'), tall = stage.clientHeight - pad('Top', 'Bottom') - (strip.classList.contains('hidden') ? 0 : strip.offsetHeight + (parseFloat(css.rowGap) || 0));
    if (!(wide > 0)) return;
    const w = Math.floor(Math.min(wide, Math.max(tall, 120) * ratio)), key = w + 'x' + Math.round(w / ratio);
    if (key === sized) return;
    sized = key;
    stage.style.setProperty('--caixa-w', w + 'px'); stage.style.setProperty('--caixa-h', Math.round(w / ratio) + 'px');
    placePanel();
  }
  if (window.ResizeObserver) new ResizeObserver(() => measure()).observe($('#stage'));

  // ---------- plateia ----------
  function crowd() {
    const stage = $('#stage'), strip = $('#stage-strip'), h = [...huds.values()].find((item) => item.o.focus);
    stage.toggleAttribute('data-plateia', !!h);
    const seeing = new Set(h ? entryOf(h.o).viewers || [] : []);
    let shown = 0;
    for (const tile of strip.children) {
      const person = tile.dataset.key?.startsWith('user-'), sid = person && tile.dataset.key.slice(5);
      tile.classList.toggle('assiste', !!h && person && (sid === h.o.sid || seeing.has(sid)));
      // Quem transmite não é plateia. O quadro fica com a câmera ligada e na chamada privada, que não tem a lista da sala ao
      // lado: são os casos em que só ele mostra a câmera e o microfone desligado.
      const owner = !!h && person && sid === h.o.sid && !tile.classList.contains('cam-on') && !app.inPrivate();
      tile.classList.toggle('no-palco', owner);
      if (!owner) shown++;
    }
    strip.classList.toggle('hidden', !shown);
    light();
  }
  // A luz da plateia é a cor da própria imagem: uma amostra de 8×5 pontos de vez em quando, com peso maior para as cores vivas
  // (a média simples de um jogo quase sempre dá cinza).
  const sample = document.createElement('canvas'); sample.width = 8; sample.height = 5;
  let pen = null, hue = null;
  function light() {
    const h = [...huds.values()].find((item) => item.o.focus);
    if (!h || document.hidden || !viewersOf(h.o).length || $('#stage-strip').classList.contains('hidden')) return;
    const video = $('video', h.tile), photo = $('.stream-preview .sp-img', h.tile), image = video?.srcObject && video.videoWidth ? video : photo?.naturalWidth ? photo : null;
    if (!image) return;
    try {
      pen ||= sample.getContext('2d', { willReadFrequently: true });
      pen.drawImage(image, 0, 0, 8, 5);
      const next = vividHue(pen.getImageData(0, 0, 8, 5).data);
      if (hue !== null && Math.abs(((next - hue + 540) % 360) - 180) < 14) return; // mudança pequena não vale redesenhar
      hue = next;
      $('#stage').style.setProperty('--tela', `hsl(${Math.round(hue)} 52% 46%)`);
    } catch {}
  }
  function vividHue(data) {
    let x = 0, y = 0, weight = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]], max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
      if (chroma < 12) continue;
      const angle = (max === r ? ((g - b) / chroma) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4) * Math.PI / 3, w = chroma * chroma * max;
      x += Math.cos(angle) * w; y += Math.sin(angle) * w; weight += w;
    }
    return weight ? (Math.atan2(y, x) * 180 / Math.PI + 360) % 360 : 265; // sem cor viva: o roxo do Resenhex
  }

  // ---------- ligação com o palco ----------
  let ticking = 0, ticks = 0;
  function paintClock(h) {
    const time = h.island && $('.hl-vivo time', h.island), now = clock(h);
    if (time && time.textContent !== now) time.textContent = now;
  }
  function tick() {
    for (const h of huds.values()) {
      if (!h.island || h.tile.classList.contains('hl-some') || document.hidden) continue;
      paintClock(h);
    }
    if (++ticks % 3 === 0) light();
  }
  // Uma vez a cada desenho do palco: `list` tem uma entrada por tela, já no lugar dela.
  function sync(entries) {
    const seen = new Set(entries.map((o) => o.tile));
    for (const [tile, h] of huds) if (!seen.has(tile)) { for (const timer of ['quietTimer', 'goneTimer', 'openTimer', 'comeTimer']) clearTimeout(h[timer]); huds.delete(tile); if (panel?.h === h) closePanel(); }
    for (const o of entries) {
      let h = huds.get(o.tile);
      if (!h) {
        huds.set(o.tile, h = { tile: o.tile, queue: [], key: '', phase: '', called: '', woke: 0 });
        for (const type of ['resize', 'loadedmetadata']) $('video', o.tile).addEventListener(type, () => measure());
      }
      const from = h.phase, guest = h.guest;
      h.o = o; h.phase = o.phase;
      const card = o.phase !== 'playing' && o.stage && $('.hl-convite', o.tile)?.getBoundingClientRect();
      h.guest = card?.height ? card.top + card.height / 2 : o.phase === 'playing' ? null : guest;
      if (panel?.h === h && o.phase !== 'playing') closePanel();
      draw(h);
      arrivals(h);
      if (o.phase === 'playing' && from !== 'playing' && h.island) {
        open(h);
        // O convite do meio sobe e vira a cápsula.
        const r = guest && h.island.getBoundingClientRect();
        if (r?.height && !calm()) h.island.animate?.([{ transform: `translateY(${guest - r.top - r.height / 2}px) scale(1.35)`, opacity: .5 }, { transform: 'none', opacity: 1 }], { duration: 460, easing: 'cubic-bezier(.22, 1, .36, 1)' });
      }
    }
    // O menu de compartilhar aberto antes de transmitir perde o sentido quando a tela já está no ar.
    if (panel && !panel.h && state.local.screen) closePanel();
    if (stale()) closePanel();
    if (panel?.h && panelKey(panel.h.o) !== panel.key) rebuildPanel();
    crowd();
    measure();
    if (huds.size && !ticking) ticking = setInterval(tick, 1000);
    else if (!huds.size && ticking) { clearInterval(ticking); ticking = 0; sized = ''; }
  }
  // Depois de cada medição (a cada 1,5 s): só os números, sem redesenhar o palco.
  function refresh() {
    if (stale()) closePanel();
    for (const h of huds.values()) draw(h);
    if (!panel?.h || !panel.node) return;
    const o = panel.h.o;
    if (panelKey(o) !== panel.key && !busy()) { buildPanel(); return; }
    const [, numbers] = headline(o), old = $('.hp-agora', panel.node);
    if (old && numbers && (old.textContent !== numbers.textContent || old.className !== numbers.className)) old.replaceWith(numbers);
  }
  // A engrenagem ou o botão de tela da barra da chamada: o menu da minha transmissão.
  function openOwn(anchor) {
    const h = [...huds.values()].find((item) => item.o.self && item.o.phase === 'playing');
    if (h) togglePanel(h, anchor);
    return !!h;
  }
  // De outro lugar (clique direito, tela cheia do celular): encosta na engrenagem, se ela estiver à vista, ou em quem pediu.
  function openFor(sid, anchor) {
    const h = [...huds.values()].find((item) => item.o.sid === sid);
    if (h) togglePanel(h, h.island?.getBoundingClientRect().height ? null : anchor);
  }

  return { sync, refresh, invite, inviteKey, openOwn, openFor, startPanel, close: () => closePanel(), isOpen: () => !!panel, _vividHue: vividHue };
};
