// Front-end do Resenhex (plataforma de chat e voz inspirada no Discord).
// Chat de texto via Socket.IO; voz, câmera e tela via WebRTC em malha (cada pessoa
// conecta diretamente com as outras da sala; o servidor só repassa a sinalização).
// Cargos e moderação são validados no servidor; aqui só escondemos o que a pessoa não pode usar.
(() => {
  const $ = (sel) => document.querySelector(sel);
  // Direto por websocket: começar por requisições HTTP e só depois trocar dobra os pedidos quando todo mundo volta
  // junto (publicação). Se o websocket não passar (proxy de empresa), tenta as requisições HTTP.
  const socket = io({ autoConnect: false, transports: ['websocket', 'polling'], tryAllTransports: true });

  // Perfis de transmissão de tela. "hint" diz ao codificador o tipo de conteúdo e
  // "degradation" decide o que sacrificar quando falta internet: nitidez ou fluidez.
  const SHARE_PRESETS = MediaPolicy.presets;
  // App de Android 1.4.0+: transmite a tela do celular, com perfis próprios (public/android-screen.js).
  const PHONE_SHARE = !!window.AndroidScreen?.available;
  const sharePresetEntries = () => MediaPolicy.sharePresetKeys(PHONE_SHARE).map((key) => [key, SHARE_PRESETS[key]]);

  const NOISE_MODES = {
    ai: 'IA avançada (recomendado)',
    'ai-lite': 'IA leve (para computadores mais fracos)',
    browser: 'Padrão do navegador',
    off: 'Desligada',
  };

  // Posição do overlay em frações da tela (0 = esquerda/topo, 1 = direita/embaixo). Antes era um dos quatro cantos.
  function overlayPosition(saved) {
    const unit = (value) => typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
    if (unit(saved.x) !== null && unit(saved.y) !== null) return { overlayX: unit(saved.x), overlayY: unit(saved.y) };
    const corner = { 'top-left': [0, 0], 'top-right': [1, 0], 'bottom-left': [0, 1], 'bottom-right': [1, 1] }[saved.corner] || [0, 0.5];
    return { overlayX: corner[0], overlayY: corner[1] };
  }
  // Aparência do overlay: opacidade em % (20 a 100), nomes, quem aparece (todos, sem mutados, só quem fala) e fotos animadas.
  function overlayLook(saved) {
    const opacity = Number(saved.opacity);
    return {
      overlayOpacity: Number.isFinite(opacity) ? Math.min(100, Math.max(20, Math.round(opacity * 100))) : 70,
      overlayNames: saved.names !== false,
      overlayShow: ['all', 'unmuted', 'speaking'].includes(saved.show) ? saved.show : 'all',
      overlayAnimated: saved.animated !== false,
    };
  }
  // O que vai para o overlay (a mesma forma que desktop/lib/overlay-layout.js valida).
  const overlayStyle = (values) => ({ opacity: values.overlayOpacity / 100, names: values.overlayNames, show: values.overlayShow, animated: values.overlayAnimated });
  function savedJson(key, fallback) {
    try { const value = JSON.parse(localStorage.getItem(key)); return value ?? fallback; } catch { return fallback; }
  }
  const appearance = savedJson('appearance', {});
  const savedVoiceFx = localStorage.getItem('voiceFx');
  const initialVoiceFx = VoiceFx.valid(savedVoiceFx) ? savedVoiceFx : 'none';
  if (savedVoiceFx && savedVoiceFx !== initialVoiceFx) localStorage.setItem('voiceFx', initialVoiceFx);
  const historyPending = new Set(); // canais cujo histórico ainda está a caminho (a lista só entra quando ele chega)
  const state = {
    me: null, // { accountId, sid }
    presence: 'online', // o status que eu escolhi: online | idle | dnd | invisible
    statusText: '', // minha frase de status
    server: null, // último 'state' do servidor: roles, channels, members, voice, myPerms, bans, ownerId
    permNames: {},
    maxUploadMb: 50,
    gifKey: null, // chave do KLIPY; sem ela o botão de GIF fica escondido
    messages: {}, // idDoCanal -> mensagens (carregadas sob demanda)
    messageAuthors: new Map(), // identidade pública de quem escreveu, mesmo depois de sair do servidor
    unread: {}, // idDoCanal -> { unread, mentions }
    textChannel: null,
    view: 'chat', // 'chat' | 'voice'
    voiceChannel: null,
    callStartedAt: null,
    // Microfone e fone ficam como a pessoa deixou da última vez, neste aparelho (saveVoicePrefs).
    muted: localStorage.getItem('selfMuted') === 'true',
    deafened: localStorage.getItem('selfDeafened') === 'true',
    micStream: null,
    local: { screen: null, camera: null }, // meus streams de vídeo
    sharePreset: MediaPolicy.sharePresetFor(localStorage.getItem('sharePreset'), PHONE_SHARE),
    sharePaused: false,
    allowClips: localStorage.getItem('allowClips') !== '0', // CLIPAR: "Pode clipar meu áudio e minha tela"
    callPip: localStorage.getItem('callPip') !== '0', // app do Android: janelinha da call ao sair do app
    clips: [], // clipes da chamada atual (24 h, só para quem estava nela)
    uploadMbps: MediaPolicy.uploadLimit(localStorage.getItem('uploadMbps'), localStorage.getItem('uploadDefault') === String(MediaPolicy.DEFAULT_UPLOAD)),
    cameraDeviceId: localStorage.getItem('cameraDeviceId') || '',
    voiceFx: initialVoiceFx, // modificador de voz (voice-fx.js)
    voiceChatOpen: localStorage.getItem('voiceChatOpen') === '1', // chat da sala aberto ao lado da chamada
    lastTextChannel: null, // para onde o chat volta ao fechar o chat da sala
    outputVolume: Math.min(100, Math.max(0, Number(localStorage.getItem('outputVolume') ?? 100))),
    shareAudio: localStorage.getItem('shareAudio') !== 'false',
    shareMuted: false, // o som da minha transmissão está calado (a tela segue); volta ao normal na próxima
    shareAudioDevice: window.ShareAudio?.load() || null, // no navegador: o som da transmissão vem deste dispositivo ({ id, label })
    cameraPreview: localStorage.getItem('cameraPreview') !== 'false', // prévia local antes de ligar a câmera
    // Espelho só na própria tela (como um espelho de verdade); quem está na chamada sempre vê sem espelho.
    // Desligar ajuda quem mostra jogo, papel ou texto pela câmera.
    mirrorCamera: localStorage.getItem('mirrorCamera') !== 'false',
    showStreamStats: localStorage.getItem('showStreamStatsDefault') !== 'visible-v2' || localStorage.getItem('showStreamStats') !== 'false',
    theme: ['dark', 'midnight', 'contrast'].includes(appearance.theme) ? appearance.theme : 'dark',
    density: appearance.density === 'compact' ? 'compact' : 'comfortable',
    fontSize: Math.min(20, Math.max(14, Number(appearance.fontSize) || 16)),
    reduceMotion: appearance.reduceMotion === true,
    mediaHealth: '',
    captureBusy: false,
    peers: new Map(), // sid -> conexão WebRTC com cada participante da sala
    micDeviceId: localStorage.getItem('micDeviceId') || '',
    speakerDeviceId: localStorage.getItem('speakerDeviceId') || '',
    // Supressão de ruído: 'ai' (GTCRN), 'ai-lite' (RNNoise), 'browser' (do navegador) ou 'off'.
    noiseMode: NOISE_MODES[localStorage.getItem('noiseMode')] ? localStorage.getItem('noiseMode') : localStorage.getItem('noiseSuppression') === 'false' ? 'off' : 'ai',
    lastAiMode: localStorage.getItem('lastAiMode') === 'ai-lite' ? 'ai-lite' : 'ai',
    echoCancellation: localStorage.getItem('echoCancellation') !== 'false',
    // Sensibilidade de entrada: abaixo do limite (em dB) o microfone fica fechado.
    sensAuto: localStorage.getItem('sensAuto') !== 'false',
    sensThreshold: Number(localStorage.getItem('sensThreshold') || -50),
    // Efeitos sonoros (soundboard) tocados pelos outros
    sbMuted: localStorage.getItem('sbMuted') === 'true',
    sbVolume: Number(localStorage.getItem('sbVolume') ?? 0.6),
    ptt: savedJson('ptt', { enabled: false, code: 'Backquote', label: '`' }),
    pttHeld: false,
    keybinds: Keybinds.load(), // ação -> combinação (keybinds.js)
    notify: localStorage.getItem('notify') !== 'false',
    showActivity: localStorage.getItem('showActivity') !== 'false', // "Jogando agora" (app de desktop)
    localVolume: savedJson('localVolume', {}), // accountId -> 0..1
    localMuted: new Set(savedJson('localMuted', [])),
    speaking: new Set(), // sids
    // Overlay de voz em jogos (só no app de desktop): ligado por padrão, no meio da tela à esquerda.
    overlayEnabled: savedJson('overlay', {}).enabled !== false,
    ...overlayPosition(savedJson('overlay', {})),
    ...overlayLook(savedJson('overlay', {})),
    editing: null, // id da mensagem sendo editada
    replyTo: null, // mensagem sendo respondida
    pending: [], // anexos do rascunho
    voiceSnapshot: null, // para tocar sons quando alguém entra/sai da sala
    removed: false,
    showMembers: localStorage.getItem('showMembers') !== 'false',
    pinned: null, // bloco fixado no palco da chamada ('screen-<sid>' ou 'user-<sid>')
    stageGrid: false, // permite manter a grade mesmo com uma única transmissão
    streamVolume: savedJson('streamVolume', {}), // accountId -> 0..1 (áudio da transmissão)
    streamMuted: new Set(savedJson('streamMuted', [])),
    streamHeardDeaf: new Set(), // accountIds das transmissões ligadas no próprio bloco enquanto ensurdecido
    hiddenStreams: new Set(), // sids das transmissões que parei de assistir
    collapsed: new Set(savedJson('collapsed', [])), // categorias recolhidas
    home: false, // true = tela Início (amigos e mensagens diretas)
    serverChannel: null, // último canal do servidor aberto, para voltar do Início
    social: { friends: [], incoming: [], outgoing: [], blocked: [], dms: [] }, // enviado pelo servidor
    friendsTab: 'online', // 'online' | 'all' | 'pending' | 'blocked' | 'add'
    friendsSearch: '',
    friendsAdd: '',
    friendsNote: '', // resultado do último pedido enviado na aba "Adicionar amigo"
  };

  let audioCtx = null;
  // Chamada que continua quando a conexão cai (veja "a chamada continua quando a conexão cai").
  let callTarget = null; // canal da chamada da pessoa: entrando, dentro ou esperando a conexão voltar
  let heldMic = null; // { stream, key }: microfone guardado para a volta à chamada
  let androidTitle = { channel: null, name: '' }; // título da notificação da call no Android
  const analysers = new Map(); // sid -> { analyser, source, data }
  let nicknameDialog = null;

  // ---------------- utilidades ----------------
  function toast(text, kind = 'error') {
    const node = $('#toast');
    node.replaceChildren(Icon(kind === 'error' ? 'alert' : 'info', 18), el('span', { textContent: text }));
    node.className = kind;
    Motion.replay(node); // recomeça a entrada quando um aviso substitui outro
    clearTimeout(toast.t);
    toast.t = setTimeout(() => node.classList.add('hidden'), 4500);
  }

  // Emite um evento e espera a resposta; mostra o erro, se houver.
  function call(event, payload = {}) {
    return new Promise((resolve) => {
      if (!socket.connected) { toast('Você está desconectado. Tente novamente quando a conexão voltar.'); return resolve(null); }
      socket.timeout(10000).emit(event, payload, (error, res) => {
        if (error) { toast('A operação demorou mais que o esperado. Verifique a conexão antes de tentar novamente.'); return resolve(null); }
        if (res?.error) {
          toast(res.error);
          return resolve(null);
        }
        resolve(res);
      });
    });
  }

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'style') Object.assign(node.style, v);
      else if (k === 'data') Object.assign(node.dataset, v);
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'tip') node.dataset.tip = v;
      else if (k.startsWith('aria')) node.setAttribute(k.replace(/^aria([A-Z])/, (_, c) => 'aria-' + c.toLowerCase()), v);
      else node[k] = v;
    }
    node.append(...children.flat().filter((c) => c != null && c !== false));
    return node;
  }

  const initials = (name) => name.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();

  function avatar(member, cls = '', sid = '') {
    const node = el('div', {
      class: 'avatar ' + cls,
      style: { background: member.color || '#5865f2' },
      data: sid ? { sid } : {},
    });
    setAvatarContents(node, member.avatarUrl, member.name, member.avatarCrop);
    return node;
  }

  // ---------------- presença (online, ausente, não perturbe, invisível) ----------------
  const PRESENCE = {
    online: { label: 'Online', hint: '' },
    idle: { label: 'Ausente', hint: 'Mostra que você saiu por um tempo.' },
    dnd: { label: 'Não perturbe', hint: 'Silencia os sons e avisos de mensagens.' },
    invisible: { label: 'Invisível', hint: 'Você aparece offline, mas continua usando tudo.' },
    offline: { label: 'Offline', hint: '' },
  };
  // Para mim vale o que eu escolhi (inclusive "invisível"); para os outros, o que o servidor manda.
  const presenceOf = (m) => {
    if (!m) return 'offline';
    if (m.id === state.me?.accountId) return state.presence === 'invisible' || m.online !== false ? state.presence || 'online' : 'offline';
    return m.status || (m.online ? 'online' : 'offline');
  };
  const presenceLabel = (m) => PRESENCE[presenceOf(m)].label;
  const statusTextOf = (m) => (m?.id === state.me?.accountId ? state.statusText : m?.statusText) || '';
  // "Jogando agora": o jogo que o app do Windows reconheceu ({ name, since }), igual para todo mundo.
  const playingText = (m) => (m?.activity ? 'Jogando ' + m.activity.name : '');
  // Na lista de membros e nos amigos: com o ícone e o nome do jogo em destaque.
  const playingLine = (m, cls) => el('div', { class: cls + ' playing' }, Icon('gamepad', 13), el('span', {}, 'Jogando ', el('strong', { textContent: m.activity.name })));
  function playingSince(since) {
    const minutes = Math.floor((Date.now() - since) / 60000);
    if (minutes < 1) return 'Começou agora';
    if (minutes < 60) return 'Há ' + minutes + ' min';
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    return 'Há ' + hours + ' h' + (rest ? ' ' + rest + ' min' : '');
  }
  const statusDot = (m, cls = 'status') => el('span', { class: cls + ' ' + presenceOf(m), role: 'img', tip: presenceLabel(m), ariaLabel: presenceLabel(m) });

  function setAvatarContents(node, url, name, crop) {
    const key = (url || '') + ':' + (name || '') + ':' + JSON.stringify(crop || null);
    if (node.dataset.avatarKey === key) return;
    node.dataset.avatarKey = key;
    if (url) {
      const image = el('img', { src: url, alt: '', decoding: 'async', draggable: false });
      window.PhotoEditor?.style(image, crop);
      image.onerror = () => { if (image.parentNode === node) node.replaceChildren(initials(name || '?')); };
      node.replaceChildren(image);
    } else node.replaceChildren(initials(name || '?'));
  }

  // Recorta o centro da imagem num quadrado de 256 px e devolve um PNG (data URL).
  // Usado na foto de perfil e no ícone do servidor; o servidor confere o arquivo de novo.
  async function cropToSquarePng(file, size = 256) {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 8 * 1024 * 1024) throw new Error('type');
    const bitmap = await createImageBitmap(file);
    try {
      if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 40_000_000) throw new Error('image-size');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const side = Math.min(bitmap.width, bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
      return canvas.toDataURL('image/png');
    } finally {
      bitmap.close();
    }
  }

  // Ícone do servidor na faixa lateral e na aba do navegador.
  const DEFAULT_FAVICON = document.querySelector('link[rel=icon]')?.href;
  // Banner do perfil. PNG/JPG/WebP chegam recortados pelo editor; GIF vai inteiro com o enquadramento (crop).
  // A imagem é um <img> dentro do banner para o enquadramento valer em qualquer tamanho de tela.
  function setBannerContents(node, url, crop) {
    const key = (url || '') + ':' + JSON.stringify(crop || null);
    if (node.dataset.bannerKey === key) return;
    node.dataset.bannerKey = key;
    node.querySelector(':scope > .profile-banner-image')?.remove();
    if (!url) return;
    const image = el('img', { class: 'profile-banner-image', src: url, alt: '', decoding: 'async', draggable: false });
    window.PhotoEditor?.style(image, crop);
    image.onerror = () => image.remove();
    node.prepend(image);
  }
  // Fundo do perfil, atrás do nome e das informações (`node` é a camada, `host` o cartão inteiro).
  // O tom médio do topo da imagem pinta o anel da foto e a borda do status, para combinarem com o fundo.
  function setBackgroundContents(node, host, url, crop) {
    const key = (url || '') + ':' + JSON.stringify(crop || null);
    if (node.dataset.bgKey === key) return;
    node.dataset.bgKey = key;
    node.querySelector(':scope > .profile-bg-image')?.remove();
    host.classList.toggle('has-bg', !!url);
    host.style.removeProperty('--pc-surface');
    if (!url) return;
    const image = el('img', { class: 'profile-bg-image', src: url, alt: '', decoding: 'async', draggable: false });
    window.PhotoEditor?.style(image, crop);
    image.onload = () => { const tone = topTone(image); if (tone && node.dataset.bgKey === key) host.style.setProperty('--pc-surface', tone); };
    image.onerror = () => { image.remove(); if (node.dataset.bgKey === key) host.classList.remove('has-bg'); };
    node.prepend(image);
  }
  function topTone(image) {
    try {
      const canvas = el('canvas', { width: 8, height: 3 }), ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0, image.naturalWidth, image.naturalHeight * .3, 0, 0, 8, 3);
      const data = ctx.getImageData(0, 0, 8, 3).data, sum = [0, 0, 0];
      for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c];
      // Escurece como o véu que fica por cima do fundo.
      return `rgb(${sum.map((total) => Math.round(total / (data.length / 4) * .45)).join(', ')})`;
    } catch { return null; }
  }

  function renderServerIcon() {
    const url = state.server?.serverIcon || '';
    const key = state.server?.serverId + ':' + url + ':' + serverName();
    if (renderServerIcon.key === key) return;
    renderServerIcon.key = key;
    const node = document.querySelector('#rail-server .rail-icon.server-icon');
    if (node) {
      node.classList.toggle('has-image', !!url);
      setAvatarContents(node, url, serverName());
      node.closest('.rail-item').dataset.tip = serverName();
    }
    const link = document.querySelector('link[rel=icon]');
    if (link) link.href = url || DEFAULT_FAVICON;
  }

  const formatUntil = (ts) => new Date(ts).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  // Preenche os ícones declarados no HTML (data-icon / data-logo).
  for (const node of document.querySelectorAll('[data-icon]')) node.prepend(Icon(node.dataset.icon, Number(node.dataset.size) || 20));
  for (const node of document.querySelectorAll('[data-logo]')) node.append(Icon.logo(Number(node.dataset.logo)));

  // Controles deslizantes: o trecho à esquerda do marcador fica colorido (controls.css desenha até --fill).
  // Os das configurações são pintados pelo settings.js; aqui ficam os criados depois (menus, cartões, palco).
  const paintRange = (range) => range.style.setProperty('--fill', `${((range.value - (range.min || 0)) / ((range.max || 100) - (range.min || 0))) * 100}%`);
  document.addEventListener('input', (e) => { if (e.target.type === 'range') paintRange(e.target); }, true);
  new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches('input[type=range]')) paintRange(node);
      else node.querySelectorAll('input[type=range]').forEach(paintRange);
    }
  }).observe(document.body, { childList: true, subtree: true });

  // Em tela cheia o navegador só desenha o bloco que está nela, e menus e dicas abriam invisíveis.
  // A dica vira popover: a camada do topo fica por cima da tela cheia. Menus precisam de clique, e o
  // Chrome deixa inerte tudo que está fora da tela cheia (o popover aparecia, mas o clique atravessava
  // para o vídeo e o zoom). Por isso eles entram no próprio bloco enquanto abertos e voltam ao lugar
  // ao fechar; o bloco e o zoom ignoram o que vem deles (FLOATING_MENUS).
  const FLOATING_MENUS = '#context-menu, #context-submenu';
  const fullscreenHomes = new Map(); // menu -> marcador do lugar dele na página
  function intoFullscreen(node) {
    const full = document.fullscreenElement;
    if (!full || full.contains(node)) return;
    if (!fullscreenHomes.has(node)) { const mark = document.createComment(node.id); node.before(mark); fullscreenHomes.set(node, mark); }
    full.append(node);
  }
  function leaveFullscreen(node) {
    const mark = fullscreenHomes.get(node);
    if (!mark) return;
    fullscreenHomes.delete(node);
    mark.replaceWith(node);
  }
  function overFullscreen(node) {
    const full = document.fullscreenElement;
    if (!full || full.contains(node) || !node.showPopover) return;
    node.popover = 'manual';
    if (!node.matches(':popover-open')) node.showPopover();
  }
  function leaveTopLayer(node) {
    if (!node.popover) return;
    if (node.matches(':popover-open')) node.hidePopover();
    node.removeAttribute('popover');
  }

  // Dicas flutuantes (tooltip) para qualquer elemento com data-tip.
  let tipTarget = null;
  function showTip(target) {
    const tip = $('#tooltip');
    tipTarget = target;
    tip.textContent = target.dataset.tip;
    const pos = target.dataset.tipPos || 'top';
    tip.className = pos;
    overFullscreen(tip);
    const r = target.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    let x = r.left + r.width / 2 - t.width / 2;
    let y = r.top - t.height - 8;
    if (pos === 'right') { x = r.right + 12; y = r.top + r.height / 2 - t.height / 2; }
    if (pos === 'bottom') y = r.bottom + 8;
    tip.style.left = Math.max(4, Math.min(x, innerWidth - t.width - 4)) + 'px';
    tip.style.top = Math.max(4, y) + 'px';
  }
  function hideTip() {
    tipTarget = null;
    const tip = $('#tooltip');
    tip.classList.add('hidden'); // mantém o lado da seta enquanto a dica esmaece
    if (tip.popover) Motion.afterHide(tip, () => leaveTopLayer(tip));
  }
  document.addEventListener('mouseover', (e) => {
    // No toque o navegador simula o mouse a cada toque, e a dica ficava presa na tela depois do toque.
    if (!hasMouse()) return;
    const target = e.target.closest?.('[data-tip]');
    if (target === tipTarget) return;
    if (target && target.dataset.tip) showTip(target);
    else hideTip();
  });
  document.addEventListener('mousedown', hideTip, true);
  const refreshTip = (node) => { if (tipTarget === node) showTip(node); };

  // Datas no estilo do Discord: "Hoje às 18:14", "Ontem às 09:02", "27/09/2026 18:14".
  const hhmm = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dayKey = (ts) => new Date(ts).toDateString();
  function formatStamp(ts) {
    const today = new Date();
    const yesterday = new Date(today.getTime() - 86400000);
    if (dayKey(ts) === today.toDateString()) return 'Hoje às ' + hhmm(ts);
    if (dayKey(ts) === yesterday.toDateString()) return 'Ontem às ' + hhmm(ts);
    return new Date(ts).toLocaleDateString('pt-BR') + ' ' + hhmm(ts);
  }
  const formatDay = (ts) => new Date(ts).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });

  const isTyping = (target) => target && (target.matches?.('input, textarea, select') || target.isContentEditable);

  // ---------------- cargos e permissões (espelho do servidor) ----------------
  const serverMember = (id) => state.server?.members.find((m) => m.id === id);
  const person = (id) => {
    const global = state.server?.people?.find((m) => m.id === id) || state.messageAuthors.get(id);
    if (global) return global;
    const local = serverMember(id);
    return local && { ...local, name: local.username || local.name, nickname: null };
  };
  const member = (id) => (state.home ? person(id) : serverMember(id)) || person(id);
  const meMember = () => serverMember(state.me.accountId) || person(state.me.accountId);
  const roleIdx = (id) => state.server.roles.findIndex((r) => r.id === id);
  const roleById = (id) => state.server.roles.find((r) => r.id === id);
  const isOwner = (id) => id === state.server.ownerId;
  const hasPerm = (p) => state.server?.myPerms.includes(p);
  const timedOut = (m) => m && m.timeoutUntil > Date.now();
  const canSend = () => hasPerm('SEND_MESSAGES') && !timedOut(meMember());
  const canVideo = () => callPerm('STREAM') && !timedOut(callMe());

  function topPos(m) {
    if (isOwner(m.id)) return Infinity;
    return Math.max(0, ...m.roles.map(roleIdx));
  }

  const iOutrank = (target) => state.server.members.some((m) => m.id === target.id) && !isOwner(target.id) && topPos(meMember()) > topPos(target);
  const canActOn = (target) => target.id === state.me.accountId || iOutrank(target);

  // Cor do nome = cor do cargo colorido mais alto.
  function nameColor(m) {
    if (!m) return '';
    let best = null;
    for (const id of m.roles) {
      const i = roleIdx(id);
      const r = state.server.roles[i];
      if (r?.color && (!best || i > best.i)) best = { i, color: r.color };
    }
    return best?.color || '';
  }

  // Cargo "exibido separadamente" mais alto, usado para agrupar a lista de membros.
  function hoistRole(m) {
    let best = null;
    for (const id of m.roles) {
      const i = roleIdx(id);
      if (state.server.roles[i]?.hoist && (!best || i > best.i)) best = { i, role: state.server.roles[i] };
    }
    return best;
  }

  // A chamada pode ser de outro servidor (dá para navegar sem sair dela): tudo que é da chamada
  // vem de state.server.call, que o servidor manda junto com o estado.
  const callInfo = () => (state.voiceChannel && state.server?.call?.channel.id === state.voiceChannel ? state.server.call : null);
  const voiceEntries = (channel) => (channel && channel === callInfo()?.channel.id ? callInfo().voice : state.server.voice).filter((v) => v.channel === channel);
  const voiceEntry = (sid) => (callInfo()?.voice || state.server.voice).find((v) => v.sid === sid);
  const callChannelName = () => callInfo()?.channel.name || channelById(state.voiceChannel)?.name || '';
  const callMember = (id) => callInfo()?.members.find((m) => m.id === id) || member(id);
  const callMe = () => callMember(state.me.accountId);
  const callPerm = (p) => (callInfo() ? callInfo().myPerms.includes(p) : hasPerm(p));
  const callSounds = () => callInfo()?.soundboard || state.server.soundboard || [];
  const inCallServer = () => !callInfo() || callInfo().serverId === state.server.serverId;
  // DJ da chamada (music.js): fila de músicas do YouTube tocando junto para a sala.
  const dj = MusicDJ({ state, el, Icon, toast, call, callInfo, callPerm, callMe, callMember, avatar, timedOut, callChannelName, pin: (key, force) => togglePin(key, force) });
  // Chamada nas conversas privadas (dm-call.js): toque, mensagem de chamada e quem ainda não entrou.
  const dmCall = DmCallUI({ state, el, Icon, avatar, person: (id) => person(id), call, toast, Sounds,
    join: (dm, opts) => startDmCall(dm, opts), openDm: (dm) => openDm(dm), openProfile: (id, anchor) => openProfile(id, anchor) });
  // Enquetes do chat da chamada (poll.js): a mensagem no chat, o formulário e o cartão por cima da chamada.
  const polls = PollUI({ state, el, Icon, avatar, member: (id) => callMember(id), call, toast, Sounds, Motion, canManage: () => hasPerm('MANAGE_MESSAGES') });
  polls.onCallChange(() => { renderCallPoll(); renderCallFloat(); });
  // Conversa privada: id "dm-<conta>-<conta>". Aparece como um canal de texto, com a outra pessoa em "peer".
  const isDm = (id) => typeof id === 'string' && id.startsWith('dm-');
  const dmPeerId = (id) => id.slice(3).split('-').find((x) => x !== state.me?.accountId);
  function channelById(id) {
    const c = state.server.channels.find((ch) => ch.id === id);
    if (c || !isDm(id)) return c;
    const peer = person(dmPeerId(id));
    return peer ? { id, type: 'dm', name: peer.name, allowedRoles: [], peer } : undefined;
  }
  const inDm = () => isDm(state.textChannel);
  // 'friend' | 'incoming' | 'outgoing' | 'blocked' | 'none'
  function relation(id) {
    const s = state.social;
    return s.friends.includes(id) ? 'friend' : s.incoming.includes(id) ? 'incoming' : s.outgoing.includes(id) ? 'outgoing' : s.blocked.includes(id) ? 'blocked' : 'none';
  }
  // Pode escrever no chat aberto? Num canal depende do cargo; numa conversa privada, de ainda serem amigos.
  // Conversa que começou pelo Propor Melhorias (suggestion): dá para responder mesmo sem amizade.
  const canWrite = () => (inDm() ? !!member(dmPeerId(state.textChannel)) && (state.social.friends.includes(dmPeerId(state.textChannel))
    || !!state.social.dms.find((d) => d.id === state.textChannel)?.suggestion) : canSend());

  const fmtCtx = { member: (id) => member(id), role: (id) => roleById(id), onUser: (id, e) => (e.type === 'contextmenu' ? openMemberMenu(id, e) : (e.stopPropagation(), openProfile(id, e.currentTarget || e.target))) };
  // Mudae (mudae.js): cards de personagem, harem e o botão de casar nas respostas do bot.
  const mudae = MudaeUI({ state, el, Icon, call, member, avatar, nameColor, Format, fmtCtx, openProfile: (id, anchor) => openProfile(id, anchor),
    openImage: (url) => openLightbox({ url, noReferrer: true }), openChannel: (id) => openTextChannel(id), renderMessages: (end) => renderMessages(end), keepBottom: () => keepBottom(),
    openTrade: (id) => mudaeTrade.open(id), openForja: (tab) => salon.openForja(tab), medalSvg: (...args) => mudaeForge.medalSvg(...args) });
  // Trocas do Mudae (mudae-troca.js): o painel que as duas pessoas veem e os avisos com botão.
  const mudaeTrade = MudaeTrade({ state, el, Icon, call, onSocket: (event, handler) => socket.on(event, handler), member, avatar, nameColor, toast, ui: mudae, Sounds });
  // Salão do Mudae (mudae-salao.js): a tela própria dos canais com mudae: true. Quem prefere o Mudae
  // original liga o modo simplificado: o canal vira um chat comum, com os cards completos no chat.
  const mudaeSimple = () => { try { return localStorage.getItem('mudaeSimples') === '1'; } catch { return false; } };
  function setMudaeSimple(on) {
    try { localStorage.setItem('mudaeSimples', on ? '1' : '0'); } catch { /* sem armazenamento: vale até recarregar */ }
    simpleFallback = on;
    render();
  }
  let simpleFallback = null;
  const salonMode = () => !(simpleFallback ?? mudaeSimple());
  // Cristal errante (mudae-cristal.js): voa por cima do Salão; no modo simplificado vira uma linha com "💎 Pegar".
  const mudaeCrystals = MudaeCrystals({ el, call, onSocket: (event, handler) => socket.on(event, handler), Sounds, ui: mudae, member,
    reducedMotion: () => reducedMotion(), addLiveLine: (channel, data) => addLiveLine(channel, data) });
  // Forja do Salão (mudae-forja.js): as abas Forja (medalhas) e Poderes, e a faixa do nível IV para todos.
  const mudaeForge = MudaeForge({ el, call, onSocket: (event, handler) => socket.on(event, handler), ui: mudae, Sounds,
    reducedMotion: () => reducedMotion(), toast, member });
  const salon = MudaeSalon({ state, el, Icon, call, onSocket: (event, handler) => socket.on(event, handler), member, avatar, nameColor, toast,
    confirmDialog: (opts) => confirmDialog(opts), openProfile: (id, anchor) => openProfile(id, anchor), openImage: (url) => openLightbox({ url, noReferrer: true }),
    openChannel: (id) => openTextChannel(id), closeProfile: () => closeProfile(), setSimple: (on) => setMudaeSimple(on), ui: mudae, Sounds, trade: mudaeTrade,
    crystals: mudaeCrystals, forge: mudaeForge });
  // Os rolls do Mudae voltaram: o servidor só avisa quem gastou todos na janela de 30 minutos que acabou.
  // Aparece um aviso no canto (com "Rolar", que leva ao Salão daquele servidor), toca o som de destravar
  // e, com a janela fora de foco, sai também a notificação do sistema.
  socket.on('mudae:rolls-back', (d) => {
    if (!d?.serverId || !d.channel || !state.me) return;
    const here = d.serverId === state.server.serverId;
    if (here) salon.refreshStatus();
    const where = here || !d.serverName ? 'no Salão' : `no Salão de ${d.serverName}`;
    const rolls = `${d.rolls} ${d.rolls === 1 ? 'roll' : 'rolls'} ${where}`;
    const go = async () => {
      if (d.serverId !== state.server.serverId && !(await switchServer(d.serverId))) return;
      if (state.home) leaveHome();
      openTextChannel(d.channel);
    };
    Sounds.play('mudaeUnlock');
    showRollsBack(rolls, go);
    if (!state.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    const n = new Notification('Seus rolls do Mudae voltaram!', { body: `${rolls}. Bora rolar?`, tag: 'mudae-rolls-' + d.serverId, silent: true });
    n.onclick = () => { window.focus(); window.resenhexDesktop?.focus(); go(); n.close(); };
  });
  function showRollsBack(text, go) {
    let box = document.getElementById('clip-notices'); // a mesma pilha de avisos do canto (Clipar)
    if (!box) { box = el('div', { id: 'clip-notices', ariaLive: 'polite' }); document.body.append(box); }
    box.querySelector('.mudae-rolls-notice')?.remove(); // um aviso só, o mais novo
    const hide = () => { clearTimeout(timer); notice.classList.add('leaving'); setTimeout(() => notice.remove(), 200); };
    const notice = el('div', { class: 'clip-notice mudae-rolls-notice', role: 'status' },
      el('span', { class: 'mudae-rolls-icon', ariaHidden: 'true' }, Icon('dice', 24)),
      el('div', { class: 'clip-notice-text' }, el('strong', { textContent: 'Seus rolls voltaram!' }), el('small', { textContent: text })),
      el('button', { type: 'button', class: 'clip-download primary', onclick: () => { hide(); go(); } }, Icon('dice', 16), el('span', { textContent: 'Rolar' })),
      el('button', { type: 'button', class: 'clip-notice-close', ariaLabel: 'Fechar aviso', onclick: () => hide() }, Icon('x', 14)));
    let timer = setTimeout(hide, 15_000);
    notice.addEventListener('mouseenter', () => clearTimeout(timer));
    notice.addEventListener('mouseleave', () => { timer = setTimeout(hide, 6_000); });
    box.append(notice);
  }
  // Linha ao vivo do Mudae (o cristal): entra no chat de quem está no Salão e não é gravada no servidor.
  // A linha do fim troca a do cristal (mesmo id); um chat:history novo do canal apaga as duas.
  function addLiveLine(channel, data) {
    const list = state.messages[channel];
    if (!list) return;
    const msg = { id: 'live-' + data.crystal.id, authorId: null, bot: 'mudae', ts: Date.now(), live: true, mudae: data };
    const i = list.findIndex((m) => m.id === msg.id);
    if (i >= 0) list[i] = { ...msg, ts: list[i].ts };
    else list.push(msg);
    if (channel === state.textChannel) renderMessages();
  }
  // No modo simplificado, quem está com o canal do Salão aberto também está "no Salão" (o cristal chega para ela).
  // Sair vem antes de entrar: o servidor recebe na ordem e não pode tirar a pessoa do Salão que ela acabou de abrir.
  let simpleSalon = null;
  function leaveSimpleSalon(next) {
    if (!simpleSalon || simpleSalon === next) return;
    simpleSalon = null;
    mudaeCrystals.detach();
    call('mudae:presence', { channel: null });
  }
  function joinSimpleSalon(id) {
    if (!id || simpleSalon === id) return;
    simpleSalon = id;
    mudaeCrystals.attach(null, id);
    call('mudae:presence', { channel: id, simple: true });
  }

  function mentionsMe(msg) {
    const m = msg.mentions;
    if (!m || !state.me || msg.authorId === state.me.accountId) return false;
    const mine = meMember();
    return m.everyone || m.users.includes(state.me.accountId) || (mine && m.roles.some((r) => mine.roles.includes(r)));
  }

  // ---------------- login / cadastro ----------------
  let config = { passwordRequired: false, hasOwner: true };
  let loginMode = 'login';
  let pendingInviteCode = new URLSearchParams(location.search).get('invite') || '';
  let pendingInvitePreview = null;
  let inviteShown = false;
  // Links dos e-mails: #confirmar=TOKEN e #redefinir=TOKEN. O token fica só na memória e o endereço
  // vira #nova-senha ou #entrar, para ele não ficar no histórico do navegador.
  // Chegada de um endereço antigo do site (#transferir=CÓDIGO): o servidor devolve a sessão e as
  // preferências daquele navegador, e a página recarrega já com elas.
  {
    const moved = /^#transferir=([0-9a-f]{64})$/.exec(location.hash);
    if (moved) {
      history.replaceState(null, '', location.pathname + location.search);
      postJson('/session/claim', { code: moved[1] }).then((res) => {
        for (const [key, value] of Object.entries(res.prefs || {})) if (key !== 'token' && localStorage.getItem(key) === null) localStorage.setItem(key, value);
        if (res.token && !localStorage.getItem('token')) localStorage.setItem('token', res.token);
        location.reload();
      });
    }
  }
  let resetToken = null;
  let confirmToken = null;
  {
    const link = /^#(confirmar|redefinir)=([0-9a-f]{64})$/.exec(location.hash);
    if (link) {
      if (link[1] === 'redefinir') resetToken = link[2]; else confirmToken = link[2];
      const next = resetToken ? '#nova-senha' : localStorage.getItem('token') ? '' : '#entrar';
      history.replaceState(null, '', location.pathname + location.search + next);
    }
  }
  const AUTH_HASHES = { '#criar-conta': 'register', '#entrar': 'login', '#esqueci': 'forgot', '#nova-senha': 'reset' };
  const EMAIL_PATTERN = /^[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z0-9-]{2,}$/i;

  // Modos do cartão: 'login', 'register', 'forgot' (pedir o link) e 'reset' (criar a senha nova pelo link).
  function setLoginMode(mode) {
    if (mode === 'reset' && !resetToken) mode = 'forgot';
    if (mode === 'forgot' && !config.mailEnabled) mode = 'login';
    loginMode = mode;
    const card = mode === 'forgot' ? '#forgot-form' : mode === 'reset' ? '#reset-form' : '#login-form';
    for (const id of ['#login-form', '#forgot-form', '#reset-form']) $(id).classList.toggle('hidden', id !== card);
    const register = mode === 'register';
    $('#login-title').textContent = register ? 'Criar uma conta' : 'Bem-vindo de volta!';
    $('#login-subtitle').textContent = !register ? 'Entre com sua conta.'
      : config.mailEnabled ? 'Escolha seu nome de usuário e crie uma senha. O e-mail é opcional.'
      : 'Escolha seu nome de usuário, crie uma senha e confirme. Sem e-mail.';
    $('#login-submit').textContent = register ? 'Criar conta' : 'Entrar';
    $('#login-switch-text').textContent = register ? 'Já tem uma conta?' : 'Precisa de uma conta?';
    $('#login-switch').textContent = register ? 'Entrar' : 'Registre-se';
    $('#login-color-label').classList.toggle('hidden', !register);
    $('#confirm-password-label').classList.toggle('hidden', !register);
    $('#login-confirm-password').required = register;
    $('#login-password').autocomplete = register ? 'new-password' : 'current-password';
    $('#login-email-label').classList.toggle('hidden', !register || !config.mailEnabled);
    $('#login-forgot').classList.toggle('hidden', mode !== 'login' || !config.mailEnabled);
  }

  function showLogin(notice, mode = 'login') {
    document.documentElement.classList.remove('booting', 'in-app');
    setLoginMode(mode);
    $('#login-name').value = localStorage.getItem('name') || '';
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
    const message = notice || (pendingInvitePreview ? `Você recebeu um convite para ${pendingInvitePreview.name}. Entre ou crie sua conta para aceitar.` : '');
    $('#login-notice').textContent = message;
    $('#login-notice').classList.toggle('hidden', !message);
    $('#login-notice').classList.toggle('info', !notice && !!message);
  }

  $('#login-switch').onclick = (e) => {
    e.preventDefault();
    setLoginMode(loginMode === 'login' ? 'register' : 'login');
    if (/^#(entrar|criar-conta)$/.test(location.hash)) {
      history.replaceState(history.state, '', loginMode === 'register' ? '#criar-conta' : '#entrar');
    }
  };
  // A página inicial (landing.js) abre o cartão em "Entrar" ou "Criar conta".
  window.addEventListener('resenhex:auth-mode', (e) => {
    setLoginMode(config.hasOwner ? e.detail : 'register');
    // No celular o teclado só abre quando a pessoa toca no campo: assim o cartão aparece inteiro.
    if (hasMouse()) $('#login-name').focus();
  });

  $('#login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    authenticate({
      mode: loginMode,
      name: $('#login-name').value.trim(),
      password: $('#login-password').value,
      confirmPassword: $('#login-confirm-password').value,
      color: $('#login-color').value,
      email: (loginMode === 'register' && $('#login-email').value.trim()) || undefined,
    });
  });

  // opts.reconnect: a conexão caiu e voltou; entra de novo em silêncio, busca o que
  // chegou nesse meio tempo e volta para a chamada em que a pessoa estava.
  function authenticate(payload, opts = {}) {
    // "active" = o Socket.IO já está conectando/reconectando; chamar connect() de novo
    // mandaria um segundo pedido de conexão e o servidor derrubaria a sessão.
    if (!socket.connected && !socket.active) socket.connect();
    socket.emit('auth', { ...payload, serverId: localStorage.getItem('serverId'), invite: pendingInviteCode, version: window.APP_VERSION, patches: 1 }, (res) => {
      if (res.error) {
        if (payload.token) localStorage.removeItem('token');
        setConnBanner(null);
        endCall(); // sem sessão, não há chamada para voltar
        showLogin(undefined, payload.token ? 'login' : payload.mode);
        return toast(res.error);
      }
      sessionReady = true;
      localStorage.setItem('token', res.token);
      if (payload.name) localStorage.setItem('name', payload.name);
      state.me = { accountId: res.accountId, sid: res.sid, name: res.name, since: res.since, email: res.email || null, emailVerified: !!res.emailVerified };
      if (typeof res.mailEnabled === 'boolean') config.mailEnabled = res.mailEnabled;
      state.presence = res.presence || 'online';
      state.statusText = res.statusText || '';
      state.permNames = res.permNames;
      state.iceServers = res.iceServers;
      state.maxUploadMb = res.maxUploadMb;
      state.gifKey = res.gifKey || null;
      $('#settings').classList.toggle('site-owner', !!res.siteOwner); // libera "Chamadas agora" nas Configurações
      if (res.dev) window.setFeedbackDev?.(res.dev); // bolinha do dev no Propor Melhorias
      $('#btn-gif').classList.toggle('hidden', !state.gifKey);
      // O servidor foi atualizado depois que esta página abriu: o código novo só vem recarregando.
      $('#update-banner').classList.toggle('hidden', !res.version || res.version === window.APP_VERSION);
      $('#login-password').value = '';
      $('#login-confirm-password').value = '';
      $('#login-email').value = '';
      $('#login').classList.add('hidden');
      $('#app').classList.remove('hidden');
      document.documentElement.classList.add('in-app'); // visual.css só vale com a conta aberta
      Sounds.preloadJoin();
      document.documentElement.classList.remove('booting');
      document.documentElement.classList.remove('show-landing');
      delete document.documentElement.dataset.landing;
      if (/^#(entrar|criar-conta|esqueci|nova-senha)$/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
      // Conta nova não vê as Novidades da versão atual: a boas-vindas toma o lugar delas.
      if (payload.mode === 'register') {
        welcomePending = true;
        try { localStorage.setItem('seenVersion', window.APP_VERSION); } catch {}
        // Quem já começou a mexer no app antes de ela aparecer não é interrompido. Com convite, ela vem depois dele.
        if (!pendingInviteCode) for (const type of ['click', 'keydown']) document.addEventListener(type, () => { welcomePending = false; }, { capture: true, once: true });
      }
      if (!opts.reconnect) setTimeout(showChangelogIfNew, 600);
      if (nowPlaying) syncNowPlaying();
      if (opts.reconnect) {
        // Descarta o histórico em cache: as mensagens perdidas vêm na próxima leitura.
        state.messages = {};
        $('#messages').dataset.channel = '';
        setConnBanner(null, true); // "Conectado de novo" no lugar do aviso de queda (antes: um aviso embaixo)
        resumeCall();
        // A sessão nova não sabe que a pessoa está no Salão simplificado (o cristal só chega para quem está).
        if (simpleSalon) call('mudae:presence', { channel: simpleSalon, simple: true });
      }
      call('chat:unread').then((r) => {
        if (!r) return;
        state.unread = r.unread;
        // O canal aberto na tela não conta como "não lido".
        if (chatShown() && state.unread[state.textChannel]) markRead(state.textChannel);
        if (state.server) render();
      });
      if (state.server) render();
    });
  }

  $('#update-reload').onclick = () => location.reload();

  // back: a conexão voltou de verdade (a faixa fica verde no mesmo lugar em que avisou a queda).
  function setConnBanner(text, back = false) {
    const banner = $('#conn-banner');
    clearTimeout(setConnBanner.timer);
    const wasDown = !banner.classList.contains('hidden') && !banner.classList.contains('ok');
    if (!text && back && wasDown) {
      // A conexão voltou: a faixa fica verde por um instante antes de sumir.
      banner.replaceChildren(Icon('check', 16), el('span', { textContent: 'Conectado de novo' }));
      banner.classList.add('ok');
      setConnBanner.timer = setTimeout(() => { banner.classList.add('hidden'); banner.classList.remove('ok'); }, 1800);
      return;
    }
    banner.classList.remove('ok');
    banner.replaceChildren(...(text ? [Icon('refresh', 16), el('span', { textContent: text })] : []));
    banner.classList.toggle('hidden', !text);
  }

  // Pedidos antes do login (recuperação de senha), por HTTP.
  async function postJson(url, body) {
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return await response.json();
    } catch {
      return { error: 'Não foi possível conectar. Confira a internet e tente de novo.' };
    }
  }
  function authStatus(node, text, ok = false) {
    node.textContent = text;
    node.classList.toggle('hidden', !text);
    node.classList.toggle('info', ok);
  }

  $('#forgot-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = $('#forgot-submit');
    if (button.disabled) return;
    const email = $('#forgot-email').value.trim();
    if (!EMAIL_PATTERN.test(email)) { authStatus($('#forgot-status'), 'Digite um e-mail válido.'); return $('#forgot-email').focus(); }
    button.disabled = true;
    const res = await postJson('/password/forgot', { email });
    button.disabled = false;
    if (res.error) return authStatus($('#forgot-status'), res.error);
    authStatus($('#forgot-status'), 'Se houver uma conta com esse e-mail confirmado, enviamos um link para criar uma senha nova. Confira também a caixa de spam.', true);
  });

  $('#reset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = $('#reset-submit');
    if (button.disabled) return;
    const next = $('#reset-password').value;
    const confirm = $('#reset-confirm').value;
    if (next.length < 4) { authStatus($('#reset-status'), 'A nova senha precisa ter pelo menos 4 caracteres.'); return $('#reset-password').focus(); }
    if (next !== confirm) { authStatus($('#reset-status'), 'As senhas não coincidem.'); return $('#reset-confirm').focus(); }
    button.disabled = true;
    const res = await postJson('/password/reset', { token: resetToken, next, confirm });
    button.disabled = false;
    if (res.error) return authStatus($('#reset-status'), res.error);
    resetToken = null;
    authStatus($('#reset-status'), '');
    $('#reset-form').reset();
    localStorage.setItem('name', res.name);
    $('#login-name').value = res.name;
    history.replaceState(null, '', location.pathname + location.search);
    authenticate({ token: res.token });
    toast('Senha nova salva. Os outros aparelhos saíram da conta.', 'info');
  });

  // Aberto num endereço antigo, no navegador: leva para o endereço oficial com a sessão e as preferências.
  // Os apps (Windows, Android ou instalado) ficam onde estão até a versão nova deles.
  function moveToSite(siteUrl) {
    let site;
    try { site = new URL(siteUrl); } catch { return false; }
    if (site.origin === location.origin || window.resenhexDesktop || window.ResenhexAndroid || window.matchMedia?.('(display-mode: standalone)').matches) return false;
    document.documentElement.classList.add('moving');
    const target = site.origin + location.pathname + location.search;
    // Link de e-mail aberto no endereço antigo: segue com o link, sem levar a sessão.
    if (resetToken || confirmToken) {
      location.replace(target + (resetToken ? '#redefinir=' + resetToken : '#confirmar=' + confirmToken));
      return true;
    }
    const prefs = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== 'token') prefs[key] = localStorage.getItem(key);
    }
    postJson('/session/transfer', { token: localStorage.getItem('token'), prefs })
      .then((res) => location.replace(target + (res.code ? '#transferir=' + res.code : '')));
    return true;
  }

  async function confirmEmail(token) {
    const res = await postJson('/email/confirm', { token });
    const text = res.error || 'E-mail confirmado. Se esquecer a senha, dá para criar uma nova por ele.';
    toast(text, res.error ? undefined : 'info');
    if (!localStorage.getItem('token')) authStatus($('#login-notice'), text, !res.error);
  }

  Promise.all([fetch('/config').then((r) => r.json()), pendingInviteCode ? fetch('/invites/' + encodeURIComponent(pendingInviteCode)).then((r) => r.json()).catch(() => ({ error: 'Não foi possível consultar o convite. Tente novamente.' })) : null]).then(([c, invite]) => {
    if (c.siteUrl && moveToSite(c.siteUrl)) return;
    config = c;
    pendingInvitePreview = invite && !invite.error ? invite : null;
    const requestedMode = AUTH_HASHES[location.hash] || loginMode;
    setLoginMode(c.hasOwner ? requestedMode : 'register');
    if (invite) {
      $('#login-notice').textContent = invite.error || `Convite para ${invite.name}. Entre ou crie sua conta para aceitar.`;
      $('#login-notice').classList.remove('hidden');
      $('#login-notice').classList.toggle('info', !invite.error);
    }
    $('#login-name').value = localStorage.getItem('name') || '';
    if (confirmToken) confirmEmail(confirmToken);
    confirmToken = null;
    const token = localStorage.getItem('token');
    // Quem abriu um link de senha nova cria a senha antes, mesmo com uma sessão guardada neste navegador.
    if (token && !resetToken) authenticate({ token });
    else document.documentElement.classList.remove('booting');
  }).catch(() => showLogin('Não foi possível conectar. Recarregue a página para tentar novamente.'));

  socket.on('removed', ({ reason }) => {
    state.removed = true;
    localStorage.removeItem('token');
    leaveVoice(false);
    endCall();
    showLogin(reason);
  });

  // Se a conexão cair, o app tenta voltar sozinho, sem recarregar a página. A chamada fica guardada
  // (microfone aberto e o serviço da call no Android ligado) e volta junto com a conexão.
  let reconnecting = false;
  let rejoinVoice = null;
  let socketDrops = 0; // quedas da conexão desde que a página abriu
  let sessionReady = false; // conectado e autenticado
  socket.on('disconnect', (reason) => {
    socketDrops++;
    sessionReady = false;
    if (reason === 'io client disconnect' || state.removed || !state.me) return;
    reconnecting = true;
    holdCall();
    setConnBanner('Conexão perdida. Tentando reconectar…');
  });
  // Publicação: o servidor avisa antes de reiniciar e diz por quanto tempo espalhar a volta (server.js, 6 ms por
  // pessoa online, até 30 s). Cada um volta num momento sorteado desse intervalo, e não todos no mesmo segundo.
  const RECONNECT = { delay: 1000, max: 5000, jitter: 0.5 }; // o padrão do socket.io
  let spreadReconnect = false;
  socket.on('dev:status', ({ online } = {}) => window.setFeedbackDev?.({ online: !!online }));
  socket.on('server:restart', ({ spreadMs } = {}) => {
    const spread = Math.min(30_000, Number(spreadMs) || 0);
    if (spread < 2000) return;
    spreadReconnect = true;
    socket.io.reconnectionDelay(spread / 2).reconnectionDelayMax(spread).randomizationFactor(1);
  });
  // O servidor recusou a conexão (muitas do mesmo endereço): o socket.io não tenta de novo sozinho nesse caso.
  socket.on('connect_error', (error) => {
    if (socket.active) return; // erro de rede: o socket.io já está tentando de novo
    if (state.me) setConnBanner(error.message); else toast(error.message);
    setTimeout(() => { if (!socket.connected && !socket.active) socket.connect(); }, 30_000 + Math.random() * 30_000);
  });
  socket.on('connect', () => {
    if (spreadReconnect) {
      spreadReconnect = false;
      socket.io.reconnectionDelay(RECONNECT.delay).reconnectionDelayMax(RECONNECT.max).randomizationFactor(RECONNECT.jitter);
    }
    const token = localStorage.getItem('token');
    if (!reconnecting || state.removed || !token) return;
    reconnecting = false;
    authenticate({ token }, { reconnect: true });
  });

  socket.on('notice', (text) => toast(text, 'info'));
  // A senha foi trocada em outro aparelho: esta sessão não vale mais.
  socket.on('session:ended', (reason) => {
    state.removed = true;
    localStorage.removeItem('token');
    toast(reason, 'info');
    setTimeout(() => location.reload(), 2500);
  });
  socket.on('server:removed', ({ reason }) => toast(reason, 'info'));

  // ---------------- estado do servidor ----------------
  socket.on('state', (s) => {
    const switching = state.server && state.server.serverId !== s.serverId;
    if (switching) {
      nicknameDialog?.close(true);
      saveComposerDraft();
      // A chamada continua ao trocar de servidor; só a tela volta para o chat do servidor novo.
      if (state.view === 'voice') state.view = 'chat';
      state.home = !s.serverId;
      state.textChannel = null;
      state.serverChannel = null;
      state.editing = state.replyTo = null;
      closeProfile();
      closeMenu();
      clearDraft();
      $('#server-settings').classList.add('hidden');
      lastRender.clear();
      $('#messages').dataset.channel = '';
    }
    state.server = s;
    if (soundUploadSession?.serverId && (soundUploadSession.serverId !== s.serverId || !hasPerm('MANAGE_SOUNDBOARD'))) soundUploadSession.close();
    if (!state.me) return;
    if (!s.serverId) state.home = true;
    if (s.serverId) localStorage.setItem('serverId', s.serverId); else localStorage.removeItem('serverId');
    const textChannels = s.channels.filter((c) => c.type === 'text');
    // O chat aberto pode ser o de uma sala de voz.
    if (!state.home && !s.channels.some((c) => c.id === state.textChannel)) state.textChannel = textChannels[0]?.id || null;
    if (switching) restoreComposerDraft(state.textChannel);
    syncCall();
    if (pendingInviteCode && !inviteShown) { inviteShown = true; showInviteAcceptance(pendingInviteCode, pendingInvitePreview); }
  });
  // Aviso pequeno: só uma sala de voz ou o perfil de alguém mudou (public/state-patch.js).
  socket.on('state:patch', (patch) => {
    if (!state.me || !StatePatch.applyPatch(state.server, patch, state.me.accountId)) return;
    syncCall();
  });

  // O que depende de quem está nas salas e de como: roda a cada estado novo e a cada aviso pequeno.
  function syncCall() {
    // Fecha conexões com quem saiu da nossa sala.
    for (const sid of state.peers.keys()) {
      const v = voiceEntry(sid);
      if (!v || v.channel !== state.voiceChannel) closePeer(sid);
    }
    playVoiceSounds();
    applyAudio();
    syncScreenSubscriptions();
    streamPreview.prune();
    streamPreview.sync();
    tuneSenders();
    render();
  }

  // Sons quando alguém entra, sai ou começa a transmitir na minha sala.
  function playVoiceSounds() {
    const prev = state.voiceSnapshot;
    if (!state.voiceChannel) {
      state.voiceSnapshot = null;
      return;
    }
    const others = voiceEntries(state.voiceChannel).filter((v) => v.sid !== state.me.sid);
    const snap = { channel: state.voiceChannel, sids: new Set(others.map((v) => v.sid)), live: new Set(others.filter((v) => v.sharing).map((v) => v.sid)) };
    state.voiceSnapshot = snap;
    if (!prev || prev.channel !== snap.channel) return;
    if ([...snap.sids].some((sid) => !prev.sids.has(sid))) Sounds.play('join');
    else if ([...prev.sids].some((sid) => !snap.sids.has(sid))) Sounds.play('leave');
    else if ([...snap.live].some((sid) => !prev.live.has(sid))) Sounds.play('stream');
  }

  // ---------------- renderização ----------------
  // Devolve true se o valor mudou desde a última chamada com a mesma chave. Usado para
  // pular o redesenho de listas que não mudaram (o estado chega a cada mute/unmute).
  const lastRender = new Map();
  function changed(key, value) {
    const sig = JSON.stringify(value);
    if (lastRender.get(key) === sig) return false;
    lastRender.set(key, sig);
    return true;
  }

  function render() {
    if (!state.server || !state.me || !meMember()) return;
    syncOverlay();
    const me = member(state.me.accountId);
    $('#me-name').textContent = me.name;
    $('#me-name').style.color = nameColor(me);
    setAvatarContents($('#me-avatar'), me.avatarUrl, me.name, me.avatarCrop);
    $('#me-avatar').style.background = me.color;
    $('#me-sub').textContent = state.statusText || (state.voiceChannel ? 'Em chamada' : PRESENCE[state.presence].label);
    $('#me-status').className = 'status ' + state.presence;
    $('#profile-server-identity').classList.toggle('hidden', !state.server.serverId);
    $('#profile-server-label').textContent = serverName();
    $('#profile-server-display').textContent = meMember().name;
    $('#profile-preview-chat-name').textContent = meMember().name;
    syncVoiceChat();
    // Entrar numa chamada a partir do Início leva de volta para o servidor.
    if (state.home && state.view === 'voice' && state.voiceChannel && !isDm(state.voiceChannel)) leaveHome();
    const salonOpen = !state.home && state.view === 'chat' && !!channelById(state.textChannel)?.mudae && salonMode();
    $('#app').classList.toggle('hide-members', !state.showMembers || state.home || salonOpen || voiceChatShown());
    $('#btn-members').classList.toggle('hidden', state.home || salonOpen);
    $('#btn-members').classList.toggle('active', state.showMembers);
    $('#rail-home').classList.toggle('active', state.home);
    Finish.light($('#sidebar'), state.home ? '' : state.server.serverIcon, '#8e2fd8'); // a barra pega a cor do servidor
    renderServerRail();
    $('#server-header').classList.toggle('hidden', state.home);
    $('#server-nav').classList.toggle('hidden', state.home);
    $('#home-nav').classList.toggle('hidden', !state.home);
    $('#btn-members').dataset.tip = state.showMembers ? 'Ocultar lista de membros' : 'Mostrar lista de membros';
    renderChannels();
    renderHomeNav();
    renderMembers();
    renderMain();
    renderControls();
    dmCall.syncRingback(state.voiceChannel ? callInfo() : null);
    dj.render();
    updateTitle();
    // Só redesenha as configurações se algo delas mudou; senão perderia o que está sendo editado.
    $('#server-header span').textContent = serverName();
    renderServerIcon();
    if (profileFor) renderProfile();
    const settingsKey = JSON.stringify([state.server.serverName, state.server.roles, state.server.channels, state.server.categories, state.server.bans, state.server.myPerms, state.server.soundboard, state.server.emojis,
      state.server.members.map((m) => [m.id, m.name, m.color, m.avatarUrl, m.avatarCrop, m.roles, m.online])]);
    if (!$('#server-settings').classList.contains('hidden') && settingsKey !== render.settingsKey) renderServerSettings();
    render.settingsKey = settingsKey;
  }

  function updateTitle() {
    renderVoiceChatButton(); // a bolinha de mensagem nova do chat da sala acompanha as não lidas
    const entries = Object.entries(state.unread).filter(([id]) => channelById(id));
    const serverMentions = entries.filter(([id]) => !isDm(id)).reduce((n, [, u]) => n + u.mentions, 0);
    const dmMessages = entries.filter(([id]) => isDm(id)).reduce((n, [, u]) => n + u.mentions, 0);
    const badge = $('#server-badge');
    if (badge) {
      badge.textContent = serverMentions > 99 ? '99+' : String(serverMentions);
      badge.classList.toggle('hidden', !serverMentions);
    }
    // No Início, a bolinha soma mensagens diretas novas e pedidos de amizade.
    const homeCount = dmMessages + state.social.incoming.length;
    const homeBadge = $('#home-badge');
    homeBadge.textContent = homeCount > 99 ? '99+' : String(homeCount);
    homeBadge.classList.toggle('hidden', !homeCount);
    $('#nav-home-badge').textContent = homeBadge.textContent;
    $('#nav-home-badge').classList.toggle('hidden', !homeCount);
    const mentions = serverMentions + dmMessages;
    const peer = state.home && channelById(state.textChannel)?.name;
    const where = state.home ? (peer ? '@' + peer : 'Amigos')
      : state.view === 'voice' && state.voiceChannel ? callChannelName() : '#' + (channelById(state.textChannel)?.name || '');
    document.title = (mentions ? `(${mentions}) ` : entries.length ? '• ' : '') + (state.home ? `${where} | Resenhex` : `${where} | ${serverName()} | Resenhex`);
  }

  const composerDrafts = new Map();
  function saveComposerDraft() {
    if (!state.textChannel) return;
    const draft = { value: $('#chat-input').value, pending: state.pending, replyTo: state.replyTo };
    if (draft.value || draft.pending.length || draft.replyTo) composerDrafts.set(state.textChannel, draft);
    else composerDrafts.delete(state.textChannel);
  }
  function restoreComposerDraft(id) {
    const draft = composerDrafts.get(id);
    $('#chat-input').value = draft?.value || '';
    state.pending = draft?.pending || [];
    state.replyTo = draft?.replyTo || null;
    autoresize();
  }

  function openTextChannel(id) {
    saveComposerDraft();
    if (state.textChannel !== id) {
      state.editing = null;
      state.replyTo = null;
    }
    state.home = false;
    state.textChannel = id;
    restoreComposerDraft(id);
    state.view = 'chat';
    markRead(id);
    render();
    closePanels();
    if (hasMouse()) $('#chat-input').focus();
  }

  // ---------------- chat da sala de voz ----------------
  // Na chamada de servidor, o chat da própria sala abre ao lado do palco (para mandar links a quem está ali).
  function voiceChatShown() {
    return state.view === 'voice' && !!state.voiceChannel && !isDm(state.voiceChannel) && state.textChannel === state.voiceChannel;
  }
  function chatShown() {
    return state.view === 'chat' || voiceChatShown();
  }
  // Troca o chat aberto guardando o rascunho; lembra o último canal de texto para a volta.
  function switchChatChannel(id) {
    if (state.textChannel === id) return;
    saveComposerDraft();
    if (channelById(state.textChannel)?.type === 'text') state.lastTextChannel = state.textChannel;
    state.editing = state.replyTo = null;
    state.textChannel = id;
    restoreComposerDraft(id);
  }
  function lastTextChannel() {
    const texts = state.server.channels.filter((c) => c.type === 'text');
    return texts.some((c) => c.id === state.lastTextChannel) ? state.lastTextChannel : texts[0]?.id || null;
  }
  function toggleVoiceChat(open = !voiceChatShown()) {
    if (!state.voiceChannel || isDm(state.voiceChannel)) return;
    state.voiceChatOpen = open;
    localStorage.setItem('voiceChatOpen', open ? '1' : '');
    if (open) {
      switchChatChannel(state.voiceChannel);
      markRead(state.voiceChannel);
    } else switchChatChannel(lastTextChannel());
    render();
    if (open && hasMouse()) $('#chat-input').focus();
  }
  // Fora da chamada, o chat de uma sala de voz abre como um canal comum.
  function openVoiceChat(id) {
    if (state.voiceChannel === id) {
      state.view = 'voice';
      closePanels();
      toggleVoiceChat(true);
    } else openTextChannel(id);
  }
  // Quem deixou o chat da sala aberto encontra ele aberto na próxima chamada.
  function syncVoiceChat() {
    if (state.home || state.view !== 'voice' || !state.voiceChannel || isDm(state.voiceChannel) || !channelById(state.voiceChannel)) return;
    if (state.voiceChatOpen && state.textChannel !== state.voiceChannel) {
      switchChatChannel(state.voiceChannel);
      markRead(state.voiceChannel);
    }
  }
  function renderVoiceChatButton() {
    const button = $('#btn-voice-chat');
    const show = state.view === 'voice' && !!state.voiceChannel && !isDm(state.voiceChannel) && !state.home;
    button.classList.toggle('hidden', !show);
    if (!show) return;
    const open = voiceChatShown();
    const unread = !open && state.unread[state.voiceChannel];
    button.classList.toggle('active', open);
    button.classList.toggle('has-unread', !!unread);
    button.dataset.tip = open ? 'Fechar o chat da sala' : unread ? 'Mensagens novas no chat da sala' : 'Abrir o chat da sala';
    button.setAttribute('aria-label', button.dataset.tip);
    button.setAttribute('aria-pressed', String(open));
    refreshTip(button);
  }
  $('#btn-voice-chat').onclick = () => toggleVoiceChat();

  // Início: a tela de amigos (sem conversa aberta) e a lista de mensagens diretas.
  function goHome() {
    saveComposerDraft();
    if (!state.home) state.serverChannel = state.textChannel;
    state.home = true;
    state.textChannel = null;
    restoreComposerDraft(null);
    state.editing = null;
    state.replyTo = null;
    if (state.view === 'voice') state.view = 'chat';
    render();
    closePanels();
  }

  function leaveHome() {
    saveComposerDraft();
    const texts = state.server.channels.filter((c) => c.type === 'text');
    state.home = false;
    state.textChannel = state.server.channels.some((c) => c.id === state.serverChannel) ? state.serverChannel : texts[0]?.id || null;
    restoreComposerDraft(state.textChannel);
    state.editing = null;
    state.replyTo = null;
  }

  function goServer() {
    if (!state.server.serverId) return openServerPicker();
    if (!state.home) return;
    leaveHome();
    markRead(state.textChannel);
    render();
    closePanels();
  }

  function serverIcon(name, url) {
    const icon = el('span', { class: 'rail-icon server-icon' + (url ? ' has-image' : '') });
    setAvatarContents(icon, url, name);
    return icon;
  }

  function renderServerRail() {
    const servers = state.server.servers || [];
    const callServer = state.voiceChannel ? callInfo()?.serverId : null;
    if (!changed('servers', [servers, state.server.serverId, state.home, callServer])) return;
    $('#server-list').replaceChildren(...servers.map((server) => {
      const selected = server.id === state.server.serverId;
      return el('button', { type: 'button', id: selected ? 'rail-server' : '', class: 'rail-item server-entry' + (selected && !state.home ? ' active' : ''),
        ariaLabel: server.name, ariaCurrent: selected && !state.home ? 'true' : 'false', data: { tip: server.name, tipPos: 'right', serverId: server.id },
        onclick: () => switchServer(server.id) }, el('span', { class: 'rail-pill' }), serverIcon(server.name, server.icon),
      server.id === callServer ? el('span', { class: 'rail-call', ariaHidden: 'true' }, Icon('volume', 12)) : null,
      selected ? el('span', { id: 'server-badge', class: 'badge rail-badge hidden' }) : null);
    }));
    $('#nav-to-server .channel-name').textContent = state.server.serverId ? 'Voltar ao servidor' : 'Criar ou entrar em servidor';
  }

  async function switchServer(id) {
    if (id === state.server.serverId) { goServer(); return true; }
    if (!guardLeave()) return false;
    const result = await call('server:select', { id });
    if (result) { closePanels(); refreshServerUnread(); }
    return !!result;
  }

  // "Voltar para a chamada": se ela for de outro servidor, abre esse servidor primeiro.
  async function returnToCall() {
    if (isDm(state.voiceChannel)) { openDm(state.voiceChannel); return; }
    const serverId = callInfo()?.serverId;
    if (serverId && serverId !== state.server.serverId && !(await switchServer(serverId))) return;
    if (!state.voiceChannel) return;
    if (state.home) leaveHome();
    state.view = 'voice';
    render();
  }

  function refreshServerUnread() {
    const serverId = state.server.serverId;
    call('chat:unread').then((result) => {
      if (!result || state.server.serverId !== serverId) return;
      state.unread = result.unread;
      render();
    });
  }

  let serverDialogClose = null;
  // Janela dos fluxos de servidor. "icon" mostra um selo acima do título; tone: 'danger' deixa o selo vermelho.
  function serverDialog(title, subtitle = '', { icon = '', tone = '' } = {}) {
    serverDialogClose?.();
    const opener = document.activeElement;
    const body = el('div');
    const close = () => {
      Motion.leave(overlay);
      document.removeEventListener('keydown', onKey, true);
      if (serverDialogClose === close) serverDialogClose = null;
      if (opener?.isConnected) opener.focus();
    };
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key !== 'Tab') return;
      const fields = [...overlay.querySelectorAll('button:not(:disabled), input:not(:disabled)')];
      if (!fields.length) return;
      const first = fields[0], last = fields.at(-1);
      if (event.shiftKey && (document.activeElement === first || !overlay.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !overlay.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    const overlay = el('div', { id: 'server-dialog', class: 'modal', role: 'dialog', ariaModal: 'true', ariaLabelledby: 'server-dialog-title',
      onmousedown: (event) => { if (event.target === overlay) close(); } },
    el('section', { class: 'server-dialog' + (tone ? ' tone-' + tone : '') },
      el('button', { type: 'button', class: 'dialog-close', ariaLabel: 'Fechar', onclick: close }, Icon('x', 20)),
      el('header', { class: 'dialog-head' },
        icon ? el('span', { class: 'dialog-hero' }, Icon(icon, 28)) : null,
        el('h2', { id: 'server-dialog-title', textContent: title }), subtitle ? el('p', { textContent: subtitle }) : null),
      body));
    document.body.append(overlay);
    document.addEventListener('keydown', onKey, true);
    serverDialogClose = close;
    queueMicrotask(() => overlay.querySelector('input, .server-choice, .btn-primary, button')?.focus());
    return { body, close, overlay };
  }

  // Opção clicável dos diálogos: selo com ícone, texto e seta.
  const serverChoice = (media, title, sub, onclick) => el('button', { type: 'button', class: 'server-choice', onclick }, media,
    el('span', { class: 'choice-text', textContent: title }, sub ? el('small', { textContent: sub }) : null), el('span', { class: 'choice-chev' }, Icon('chevronRight', 18)));
  const choiceIcon = (name, tone) => el('span', { class: 'choice-icon ' + tone }, Icon(name, 22));

  function openServerPicker() {
    const dialog = serverDialog('Seus servidores', 'Escolha um servidor ou adicione um novo.');
    dialog.body.append(el('div', { class: 'choice-list' },
      ...(state.server.servers || []).map((server) => {
        const choice = serverChoice(serverIcon(server.name, server.icon), server.name,
          server.id === state.server.serverId ? 'Servidor atual' : server.owner ? 'Seu servidor' : 'Participante',
          async () => { if (await switchServer(server.id)) dialog.close(); });
        choice.classList.toggle('current', server.id === state.server.serverId);
        return choice;
      }),
      serverChoice(choiceIcon('plus', 'green'), 'Adicionar servidor', 'Crie um novo ou entre por convite.', openAddServer)));
  }

  function openAddServer() {
    if (!guardLeave()) return;
    const dialog = serverDialog('Seu próximo encontro', 'Crie um espaço para sua turma ou entre usando um convite.', { icon: 'sparkles' });
    dialog.body.append(el('div', { class: 'choice-list' },
      serverChoice(choiceIcon('plus', 'brand'), 'Criar meu servidor', 'Dê um nome e convide seus amigos.', openCreateServer),
      serverChoice(choiceIcon('link', 'green'), 'Entrar em um servidor', 'Cole o link que alguém enviou.', openJoinServer)));
  }

  function openCreateServer() {
    const dialog = serverDialog('Criar seu servidor', 'Canais, cargos e chamadas próprios para sua turma. Você pode personalizar tudo depois.');
    const input = el('input', { id: 'new-server-name', maxLength: 32, minLength: 2, required: true, placeholder: 'Ex.: Resenha dos amigos', autocomplete: 'off' });
    const submit = el('button', { type: 'submit', class: 'btn-primary', textContent: 'Criar servidor' });
    // Prévia do ícone: as iniciais aparecem enquanto a pessoa digita o nome.
    const preview = el('span', { class: 'rail-icon server-icon create-preview' }, Icon('plus', 28));
    input.oninput = () => {
      const name = input.value.trim();
      preview.classList.toggle('filled', !!name);
      preview.replaceChildren(name ? initials(name) : Icon('plus', 28));
    };
    dialog.body.append(el('div', { class: 'create-preview-wrap' }, preview), el('form', { onsubmit: async (event) => {
      event.preventDefault();
      if (!guardLeave()) return;
      submit.disabled = true;
      const result = await call('server:create', { name: input.value.trim() });
      submit.disabled = false;
      if (!result) return;
      dialog.close(); closePanels(); refreshServerUnread();
      toast('Servidor criado! Agora é só chamar a turma.', 'info');
      await copyInvite();
    } }, el('label', { htmlFor: input.id, textContent: 'NOME DO SERVIDOR' }), input,
    el('div', { class: 'dialog-actions' }, el('button', { type: 'button', class: 'secondary', textContent: 'Voltar', onclick: openAddServer }), submit)));
  }

  // Endereço oficial do site (PUBLIC_URL, vem no /config). Os convites usam ele mesmo quando o app de Windows ou de
  // Android ainda abre o endereço antigo (resenhex.duckdns.org), para o link que a pessoa manda ser sempre o novo.
  const siteOrigin = () => { try { return new URL(config.siteUrl).origin; } catch { return location.origin; } };
  const inviteLink = (code) => siteOrigin() + '/?invite=' + code;
  // Links colados de qualquer endereço deste Resenhex valem, inclusive os antigos do duckdns.
  const INVITE_ORIGINS = () => new Set([location.origin, siteOrigin(), 'https://resenhex.duckdns.org']);

  function codeFromInvite(value) {
    const text = value.trim();
    if (/^[\w-]{24}$/.test(text)) return text;
    try {
      const url = new URL(text);
      if (!INVITE_ORIGINS().has(url.origin)) throw new Error('origin');
      const code = url.searchParams.get('invite');
      if (/^[\w-]{24}$/.test(code || '')) return code;
    } catch {}
    throw new Error('Cole um link de convite deste Resenhex ou o código do convite.');
  }

  function openJoinServer() {
    const dialog = serverDialog('Entrar em um servidor', 'Cole o convite para ver o servidor antes de entrar.', { icon: 'link' });
    const input = el('input', { id: 'server-invite-input', required: true, placeholder: siteOrigin() + '/?invite=…', autocomplete: 'off' });
    const note = el('p', { class: 'invite-error', role: 'alert' });
    input.oninput = () => { note.textContent = ''; };
    dialog.body.append(el('form', { onsubmit: (event) => {
      event.preventDefault();
      try { showInviteAcceptance(codeFromInvite(input.value)); } catch (error) { note.textContent = error.message; input.focus(); }
    } }, el('label', { htmlFor: input.id, textContent: 'LINK OU CÓDIGO DO CONVITE' }), input, note,
    el('p', { class: 'dialog-hint' }, 'Os convites são assim: ', el('code', { textContent: siteOrigin() + '/?invite=AbC…' })),
    el('div', { class: 'dialog-actions' }, el('button', { type: 'button', class: 'secondary', textContent: 'Voltar', onclick: openAddServer }),
      el('button', { type: 'submit', class: 'btn-primary', textContent: 'Ver convite' }))));
  }

  function clearPendingInvite() {
    pendingInviteCode = '';
    pendingInvitePreview = null;
    const url = new URL(location.href); url.searchParams.delete('invite');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }

  async function showInviteAcceptance(code, preview = null) {
    const dialog = serverDialog('Convite para sua próxima resenha', 'Carregando o servidor…');
    if (!preview) {
      try { preview = await (await fetch('/invites/' + encodeURIComponent(code))).json(); }
      catch { preview = { error: 'Não foi possível consultar o convite. Confira sua conexão.' }; }
    }
    if (!dialog.overlay.isConnected) return;
    dialog.overlay.querySelector('.dialog-head > p')?.remove();
    const dismiss = () => {
      const first = code === pendingInviteCode;
      if (first) clearPendingInvite();
      dialog.close();
      if (first && welcomePending) setTimeout(showWelcome, 400);
    };
    if (preview.error) {
      dialog.body.append(el('p', { class: 'invite-error', role: 'alert', textContent: preview.error }),
        el('div', { class: 'dialog-actions' }, el('button', { type: 'button', class: 'btn-primary', textContent: 'Fechar', onclick: dismiss })));
      return;
    }
    const already = state.server.servers.some((server) => server.id === preview.id);
    const join = el('button', { type: 'button', class: 'btn-primary', textContent: already ? 'Abrir servidor' : 'Entrar no servidor', onclick: async () => {
      if (!guardLeave()) return;
      join.disabled = true;
      const result = await call('server:join', { code });
      join.disabled = false;
      if (!result) return;
      dismiss(); closePanels(); refreshServerUnread();
      if (!already) toast(`Você entrou em ${preview.name}!`, 'info');
    } });
    dialog.body.append(el('div', { class: 'invite-identity' }, serverIcon(preview.name, preview.icon), el('strong', { class: 'invite-name', textContent: preview.name }),
      el('p', {}, el('span', { class: 'invite-dot' }), `${preview.members} ${preview.members === 1 ? 'membro' : 'membros'} · ${already ? 'Você já participa' : 'Você foi convidado'}`)),
    el('div', { class: 'dialog-actions' }, el('button', { type: 'button', class: 'secondary', textContent: 'Agora não', onclick: dismiss }), join));
    join.focus();
  }

  function openInviteLink(invite) {
    const dialog = serverDialog('Chame seus amigos', `Convide a turma para ${invite.name}. É só compartilhar este link.`, { icon: 'userPlus' });
    const input = el('input', { id: 'server-invite-link', readOnly: true, value: inviteLink(invite.code), ariaLabel: 'Link de convite', onclick: (event) => event.target.select() });
    const copy = el('button', { type: 'button', class: 'btn-primary invite-copy', textContent: 'Copiar link', onclick: async () => {
      try {
        await navigator.clipboard.writeText(input.value);
        copy.textContent = 'Copiado!';
        copy.classList.add('copied');
        clearTimeout(copy.reset);
        copy.reset = setTimeout(() => { copy.textContent = 'Copiar link'; copy.classList.remove('copied'); }, 2200);
      } catch { input.focus(); input.select(); toast('O navegador não permitiu copiar automaticamente. Copie o link selecionado.', 'info'); }
    } });
    dialog.body.append(el('label', { htmlFor: input.id, textContent: 'LINK DO SERVIDOR' }), el('div', { class: 'invite-field' }, input, copy),
      el('p', { class: 'invite-note' }, Icon('info', 16), el('span', { textContent: 'O convite não expira. Quem receber pode criar uma conta e entrar neste servidor.' })));
    if (hasPerm('ADMIN')) dialog.body.append(el('button', { type: 'button', class: 'invite-revoke', textContent: 'Revogar este link e gerar outro', onclick: async () => {
      if (!await confirmDialog({ title: 'Revogar o convite atual?', text: 'O link antigo vai parar de funcionar. Quem já entrou permanece no servidor.', confirm: 'Gerar novo convite' })) return;
      const next = await call('server:invite', { rotate: true });
      if (next) { input.value = inviteLink(next.code); copy.textContent = 'Copiar link'; copy.classList.remove('copied'); toast('Novo convite criado. O anterior foi revogado.', 'info'); }
    } }));
  }

  async function leaveCurrentServer() {
    if (!guardLeave()) return;
    if (!await confirmDialog({ title: `Sair de ${serverName()}?`, text: 'Para voltar, você precisará de um convite. Suas mensagens diretas e seus outros servidores continuam disponíveis.', confirm: 'Sair do servidor' })) return;
    if (await call('server:leave')) refreshServerUnread();
  }

  function deleteCurrentServer() {
    if (!isOwner(state.me.accountId) || !guardLeave()) return;
    const id = state.server.serverId, name = serverName();
    const dialog = serverDialog('Excluir servidor', 'Esta ação é permanente e não pode ser desfeita.', { icon: 'trash', tone: 'danger' });
    const input = el('input', { id: 'delete-server-name', required: true, autocomplete: 'off', spellcheck: false, placeholder: name });
    const submit = el('button', { type: 'submit', class: 'btn-danger', disabled: true }, Icon('trash', 16), 'Excluir servidor');
    const field = el('div', { class: 'confirm-field' }, input, el('span', { class: 'confirm-ok', ariaHidden: 'true' }, Icon('check', 16)));
    input.oninput = () => {
      submit.disabled = input.value !== name;
      field.classList.toggle('match', input.value === name);
    };
    const members = state.server.members.length, channels = state.server.channels.length;
    const losses = ['Canais, grupos e cargos', 'Mensagens, arquivos e anexos', 'Convites (os links param de funcionar)', 'Chamadas em andamento são encerradas'];
    dialog.body.append(
      el('div', { class: 'delete-summary' },
        el('div', { class: 'delete-target' }, serverIcon(name, state.server.serverIcon),
          el('div', {}, el('strong', { textContent: name }),
            el('small', { textContent: `${members} ${members === 1 ? 'membro' : 'membros'} · ${channels} ${channels === 1 ? 'canal' : 'canais'}` }))),
        el('div', { class: 'delete-list-title', textContent: 'SERÁ APAGADO' }),
        el('ul', { class: 'delete-list' }, losses.map((text) => el('li', {}, Icon('x', 14), el('span', { textContent: text })))),
        el('p', { class: 'delete-keep' }, Icon('info', 15), el('span', { textContent: 'Contas, amizades e mensagens diretas dos membros continuam intactas.' }))),
      el('form', { onsubmit: async (event) => {
      event.preventDefault();
      if (submit.disabled || input.value !== name) return;
      submit.disabled = true;
      input.disabled = true;
      const result = await call('server:delete', { id, name: input.value });
      if (result) { dialog.close(); refreshServerUnread(); }
      else { input.disabled = false; submit.disabled = input.value !== name; input.focus(); }
    } },
      el('label', { htmlFor: input.id, class: 'confirm-label' }, 'Digite ', el('strong', { textContent: name }), ' para confirmar'), field,
      el('div', { class: 'dialog-actions' },
        el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancelar', onclick: dialog.close }), submit)));
  }

  $('#btn-add-server').onclick = openAddServer;
  $('#btn-switch-server').onclick = openServerPicker;

  function openDm(id) {
    saveComposerDraft();
    if (state.textChannel !== id) {
      state.editing = null;
      state.replyTo = null;
    }
    if (!state.home) state.serverChannel = state.textChannel;
    state.home = true;
    state.textChannel = id;
    restoreComposerDraft(id);
    state.view = 'chat';
    markRead(id);
    render();
    closePanels();
    if (hasMouse()) $('#chat-input').focus();
  }

  const openChat = (id) => (isDm(id) ? openDm(id) : channelById(id)?.type === 'voice' ? openVoiceChat(id) : openTextChannel(id));

  // Abre (ou cria) a conversa privada com um amigo.
  async function messageUser(userId) {
    const res = await call('dm:open', { userId });
    if (res) openDm(res.id);
  }

  async function closeDm(id) {
    if (state.textChannel === id) goHome();
    await call('dm:close', { id });
  }

  $('#rail-home').onclick = goHome;
  $('#rail-server').onclick = goServer;
  $('#nav-friends').onclick = goHome;
  $('#nav-to-home').onclick = goHome;
  $('#nav-to-server').onclick = goServer;
  for (const node of [$('#rail-home'), $('#rail-server')]) { node.tabIndex = 0; node.setAttribute('role', 'button'); node.onkeydown = (e) => { if (['Enter', ' '].includes(e.key)) { e.preventDefault(); node.click(); } }; }

  // Lista de conversas privadas na lateral do Início.
  function renderHomeNav() {
    const s = state.server;
    if (!changed('home-nav', [state.social, state.unread, state.home, state.textChannel, state.voiceChannel, state.social.dms.map((d) => dmCall.ringing(d.id)), s.people, s.members.map((m) => [m.id, m.name, m.color, m.avatarUrl, m.avatarCrop, m.online])])) return;
    $('#nav-friends').classList.toggle('active', state.home && !state.textChannel);
    const pending = state.social.incoming.length;
    $('#friends-badge').textContent = String(pending);
    $('#friends-badge').classList.toggle('hidden', !pending);
    const dms = state.social.dms.slice();
    if (inDm() && !dms.some((d) => d.id === state.textChannel)) dms.unshift({ id: state.textChannel, userId: dmPeerId(state.textChannel) });
    const rows = dms.map((dm) => {
      const peer = member(dm.userId);
      if (!peer) return null;
      const u = state.unread[dm.id];
      return el('li', {
        class: 'channel dm' + (state.home && state.textChannel === dm.id ? ' active' : '') + (u ? ' unread' : ''),
        onclick: () => openDm(dm.id),
        oncontextmenu: (e) => openMemberMenu(peer.id, e),
      }, el('div', { class: 'avatar-wrap' }, avatar(peer, 'small'), statusDot(peer)),
      el('span', { class: 'channel-name', textContent: peer.name }),
      state.voiceChannel === dm.id || dmCall.ringing(dm.id)
        ? el('span', { class: 'dm-call-flag' + (dmCall.ringing(dm.id) ? ' ringing' : ''), tip: state.voiceChannel === dm.id ? 'Em chamada' : 'Ligando para você' }, Icon('phone', 14))
        : null,
      u?.mentions ? el('span', { class: 'badge', textContent: u.mentions > 99 ? '99+' : String(u.mentions) }) : null,
      el('button', { type: 'button', class: 'dm-close', tip: 'Fechar conversa', ariaLabel: 'Fechar conversa com ' + peer.name, onclick: (e) => { e.stopPropagation(); closeDm(dm.id); } }, Icon('x', 14)));
    }).filter(Boolean);
    $('#dm-list').replaceChildren(...rows);
    $('#dm-empty').classList.toggle('hidden', rows.length > 0);
  }

  const channelNavigation = window.ChannelNavigation({
    state, el, Icon, call, toast, hasPerm,
    refresh: () => { lastRender.delete('channels'); renderChannels(); },
    open: (c) => c.type === 'text' ? openTextChannel(c.id) : (state.voiceChannel === c.id ? (state.view = 'voice', render()) : joinVoice(c.id)),
    openChat: (c) => openVoiceChat(c.id),
    voiceUsers: channelVoiceUsers, createChannel: openCreateChannel,
    editChannel: (id) => { if (guardLeave()) openChannelSettings(id); },
    deleteChannel, markRead, guard: () => guardLeave(),
    confirm: (options) => confirmDialog(options), action: (...args) => menuItem(...args),
    invite: () => copyInvite(),
    menu: (event, items) => {
      closeMenu();
      const box = $('#context-menu');
      box.style.width = '';
      box.replaceChildren(...items);
      const rect = event.currentTarget.getBoundingClientRect();
      showMenuAt(event.type === 'contextmenu' ? event.clientX : rect.left, event.type === 'contextmenu' ? event.clientY : rect.bottom);
      box.querySelector('button')?.focus();
    },
  });

  $('#server-nav').addEventListener('contextmenu', (event) => channelNavigation.listMenu(event));

  function renderChannels() {
    const s = state.server;
    if (!s || channelNavigation.dragging) return;
    if (!changed('channels', [s.channels, s.categories, s.voice, s.music, state.me.accountId,
      s.members.map((m) => [m.id, m.name, m.color, m.avatarUrl, m.avatarCrop, m.serverMuted, m.serverDeafened, m.timeoutUntil]),
      state.unread, state.textChannel, state.view, state.voiceChannel, [...state.collapsed], [...state.localMuted], s.myPerms])) return;
    const slide = Finish.slide('#channel-groups .channel.active', (node) => node.dataset.channelId || node.textContent);
    channelNavigation.render();
    slide();
  }

  function channelVoiceUsers(c) {
    if (c.type !== 'voice') return null;
    return el('ul', { class: 'voice-users' }, voiceEntries(c.id).map((v) => {
        const m = member(v.accountId);
        if (!m) return null;
        const flags = el('span', { class: 'flags' });
        if (v.sharing) flags.append(el('span', { class: 'live clickable', textContent: 'AO VIVO', tip: 'Ver a transmissão', onclick: (e) => { e.stopPropagation(); openLiveStream(c.id, v.sid); } }));
        if (v.camera) flags.append(el('span', { tip: 'Câmera ligada' }, Icon('camera', 16)));
        if (state.localMuted.has(m.id)) flags.append(el('span', { tip: 'Mutado para você' }, Icon('volumeX', 16)));
        if (m.serverMuted || timedOut(m)) flags.append(el('span', { class: 'server-flag', tip: timedOut(m) ? 'De castigo' : 'Silenciado pelo servidor' }, Icon('micOff', 16)));
        else if (v.muted) flags.append(el('span', { tip: 'Mutado' }, Icon('micOff', 16)));
        if (m.serverDeafened) flags.append(el('span', { class: 'server-flag', tip: 'Ensurdecido pelo servidor' }, Icon('headphonesOff', 16)));
        else if (v.deafened) flags.append(el('span', { tip: 'Ensurdecido' }, Icon('headphonesOff', 16)));
        return el('li', {
          class: 'voice-user',
          onclick: (e) => { e.stopPropagation(); openProfile(m.id, e.currentTarget); },
          oncontextmenu: (e) => openMemberMenu(m.id, e),
        }, avatar(m, 'small' + (state.speaking.has(v.sid) ? ' speaking' : ''), v.sid), el('span', { class: 'name', textContent: m.name }), flags);
    }), dj.voiceRow(c.id));
  }

  // Clicar no "AO VIVO" entra na chamada (se preciso), começa a assistir e fixa aquela tela.
  async function openLiveStream(channelId, sid) {
    if (state.voiceChannel !== channelId) await joinVoice(channelId);
    if (state.voiceChannel !== channelId) return;
    if (sid !== state.me.sid && !isWatching(sid)) setWatching(sid, true);
    state.view = 'voice';
    closePanels();
    state.pinned = 'screen-' + sid;
    render();
  }

  const memberOnline = new Map(); // id -> online na última lista (para acender quem acabou de entrar)
  function renderMembers() {
    const s = state.server;
    if (!changed('members', [s.members, s.roles, s.ownerId, s.voice.map((v) => [v.accountId, v.channel, v.sharing]), s.channels.map((c) => [c.id, c.name])])) return;
    const list = $('#member-list');
    list.innerHTML = '';
    const groups = new Map(); // chave -> { title, pos, members }
    for (const m of state.server.members) {
      let key, title, pos;
      if (!m.online) { key = 'offline'; title = 'Offline'; pos = -2; }
      else {
        const h = hoistRole(m);
        if (h) { key = h.role.id; title = h.role.name; pos = h.i; }
        else { key = 'online'; title = 'Online'; pos = -1; }
      }
      if (!groups.has(key)) groups.set(key, { title, pos, members: [] });
      groups.get(key).members.push(m);
    }
    for (const g of [...groups.values()].sort((a, b) => b.pos - a.pos)) {
      list.append(el('div', { class: 'category' }, g.title, el('span', { class: 'count', textContent: g.members.length })));
      g.members.sort((a, b) => a.name.localeCompare(b.name));
      for (const m of g.members) {
        const v = state.server.voice.find((x) => x.accountId === m.id);
        let sub = '';
        if (timedOut(m)) sub = 'De castigo até ' + formatUntil(m.timeoutUntil);
        else if (v?.sharing) sub = 'Transmitindo em ' + (channelById(v.channel)?.name || 'um canal de voz');
        else if (m.activity) sub = playingLine(m, 'sub');
        else if (v) sub = 'Em ' + (channelById(v.channel)?.name || 'um canal de voz');
        else sub = statusTextOf(m);
        const cameOnline = memberOnline.get(m.id) === false && !!m.online;
        memberOnline.set(m.id, !!m.online);
        list.append(el('div', {
          class: 'member' + (m.online ? '' : ' offline') + (cameOnline ? ' came-online' : ''),
          onclick: (e) => { e.stopPropagation(); openProfile(m.id, e.currentTarget); },
          oncontextmenu: (e) => openMemberMenu(m.id, e),
        }, el('div', { class: 'avatar-wrap' }, avatar(m), statusDot(m)),
        el('div', { class: 'member-info' },
          el('div', { class: 'member-name', style: { color: nameColor(m) } }, el('span', { textContent: m.name }),
            isOwner(m.id) ? el('span', { class: 'owner-crown', tip: 'Dono do servidor' }, Icon('crown', 14)) : null),
          typeof sub !== 'string' ? sub : sub ? el('div', { class: 'sub', textContent: sub }) : null)));
      }
    }
  }

  // Faixa no topo do chat da conversa privada: alguém ligando ou uma chamada acontecendo.
  // No chat da sala de voz, o lugar dela vira o cabeçalho do painel lateral.
  const renderDmCallBanner = (c) => $('#dm-call-banner-slot').replaceChildren(c?.type === 'dm' ? dmCall.banner(c.id) || '' : voiceChatShown() ? voiceChatHead(c) : '');
  const voiceChatHead = (c) => el('div', { class: 'vc-head' }, Icon('message', 18),
    el('div', { class: 'vc-head-text' }, el('strong', { textContent: 'Chat da sala' }), el('span', { textContent: c.name })),
    el('button', { type: 'button', class: 'icon-btn vc-close', ariaLabel: 'Fechar o chat da sala', tip: 'Fechar o chat', onclick: () => toggleVoiceChat(false) }, Icon('x', 18)));

  // Botões de chamada de voz e de vídeo no cabeçalho de uma conversa privada.
  function renderDmCallTools(c) {
    // Chamada privada continua só entre amigos (a conversa do Propor Melhorias é só por mensagem).
    const show = c?.type === 'dm' && canWrite() && state.social.friends.includes(dmPeerId(c.id)) && state.voiceChannel !== c.id;
    for (const [id, video] of [['#btn-dm-call', false], ['#btn-dm-video', true]]) {
      const button = $(id);
      button.classList.toggle('hidden', !show);
      if (show) button.onclick = () => startDmCall(c.id, { video });
    }
  }

  function setHeader(icon, text, sub) {
    $('#header-title').replaceChildren(Icon(icon, 24), el('span', { class: 'title-text', textContent: text }),
      sub ? el('span', { class: 'title-sub', textContent: sub, title: sub }) : '');
  }

  function renderMain() {
    syncVoiceChat();
    const inVoiceView = state.view === 'voice' && state.voiceChannel;
    const friendsPage = state.home && !state.textChannel;
    // Chamada privada vista da própria conversa: a chamada fica em cima e o chat continua embaixo.
    const dmSplit = !inVoiceView && isDm(state.voiceChannel) && state.home && state.textChannel === state.voiceChannel;
    const voiceChat = voiceChatShown();
    $('#btn-return-call').classList.toggle('hidden', !state.voiceChannel || !!inVoiceView || dmSplit);
    $('#chat-view').classList.toggle('hidden', (!!inVoiceView && !voiceChat) || friendsPage);
    $('#main').classList.toggle('voice-chat', voiceChat);
    renderVoiceChatButton();
    $('#friends-view').classList.toggle('hidden', !friendsPage);
    $('#voice-view').classList.toggle('hidden', !inVoiceView && !dmSplit);
    $('#main').classList.toggle('dm-call', dmSplit);
    $('#voice-view').classList.toggle('dm-call-full', !!inVoiceView && isDm(state.voiceChannel));
    renderCallFloat();
    renderDmCallTools(friendsPage || inVoiceView ? null : channelById(state.textChannel));
    if (dmSplit) renderStage();
    if (friendsPage || inVoiceView) {
      $('#btn-salon').classList.add('hidden');
      $('#main').classList.remove('salon-mode');
      $('#salon-view').classList.add('hidden');
      leaveSimpleSalon(null);
      salon.sync(null);
    }
    if (friendsPage) {
      setHeader('users', 'Amigos');
      renderFriends();
      return;
    }
    if (inVoiceView) {
      const n = voiceEntries(state.voiceChannel).length;
      setHeader(isDm(state.voiceChannel) ? 'phone' : 'volume', callChannelName(), `${n} ${n === 1 ? 'pessoa' : 'pessoas'} na chamada`);
      $('#header-title').append(callClock());
      renderStage();
      if (!voiceChat) return;
    }
    const c = channelById(state.textChannel);
    const salonChannel = !inVoiceView && !friendsPage && c?.mudae && salonMode() ? c : null;
    const simpleChannel = !inVoiceView && !friendsPage && c?.mudae && !salonChannel ? c : null;
    $('#btn-salon').classList.toggle('hidden', !c?.mudae || !!salonChannel || inVoiceView || friendsPage);
    $('#main').classList.toggle('salon-mode', !!salonChannel);
    $('#salon-view').classList.toggle('hidden', !salonChannel);
    leaveSimpleSalon(simpleChannel?.id || null);
    salon.sync(salonChannel);
    joinSimpleSalon(simpleChannel?.id || null);
    if (!c) return $('#header-title').replaceChildren();
    if (inVoiceView) { /* o cabeçalho continua sendo o da chamada */ }
    else if (c.type === 'dm') {
      $('#header-title').replaceChildren(
        el('div', { class: 'avatar-wrap' }, avatar(c.peer, 'small'), statusDot(c.peer)),
        el('span', { class: 'title-text', textContent: c.peer.name }),
        el('span', { class: 'title-sub', textContent: playingText(c.peer) || statusTextOf(c.peer) || presenceLabel(c.peer) }));
    } else setHeader(c.mudae ? 'dice' : c.type === 'voice' ? 'volume' : 'hash', c.name,
      c.topic || (c.mudae ? 'Salão do Mudae' : c.type === 'voice' ? 'Chat da sala de voz' : c.private ? 'Canal privado' : ''));
    if (!state.messages[c.id]) {
      state.messages[c.id] = [];
      historyPending.add(c.id);
      call('chat:history', { channel: c.id }).then((res) => {
        historyPending.delete(c.id);
        if (!res) return;
        for (const author of res.authors || []) state.messageAuthors.set(author.id, author);
        mudae.sync(res.now);
        state.messages[c.id] = res.messages;
        salon.onHistory(c.id);
        if (state.textChannel === c.id) { renderMessages(true); Motion.replay($('#messages')); renderDmCallBanner(c); }
      });
    }
    $('#notify-banner').classList.toggle('hidden', !('Notification' in window) || Notification.permission !== 'default' || !!localStorage.getItem('notifyDismissed'));
    renderDmCallBanner(c);
    renderComposer();
    renderMessages();
  }

  // ---------------- mensagens ----------------
  const msgNodes = new Map(); // id -> { sig, epoch, node }
  const extraNodes = new Map(); // boas-vindas e divisores de data, por chave

  function cachedNode(key, build) {
    if (!extraNodes.has(key)) extraNodes.set(key, build());
    return extraNodes.get(key);
  }

  const welcomeNode = (c) => cachedNode('welcome:' + c.id + ':' + c.name, () => (c.type === 'voice'
    ? el('div', { class: 'welcome' },
      el('div', { class: 'welcome-icon' }, Icon('volume', 42)),
      el('h2', { textContent: 'Chat de ' + c.name }),
      el('p', { textContent: 'Mande links e recados para quem está na sala. As mensagens ficam aqui para quem chegar depois.' }))
    : c.type === 'dm'
    ? el('div', { class: 'welcome' },
      el('div', { class: 'dm-welcome-avatar' }, avatar(c.peer)),
      el('h2', { textContent: c.name }),
      el('p', { textContent: `Este é o começo da sua conversa privada com ${c.name}.` }))
    : el('div', { class: 'welcome' },
      el('div', { class: 'welcome-icon' }, Icon('hash', 42)),
      el('h2', { textContent: `Bem-vindo(a) a #${c.name}!` }),
      el('p', { textContent: `Este é o começo do canal #${c.name}.` }))));

  const dayNode = (ts) => cachedNode('day:' + dayKey(ts), () => el('div', { class: 'day-divider' }, el('span', { textContent: formatDay(ts) })));
  let stickToBottom = true;
  $('#messages').addEventListener('scroll', () => {
    const box = $('#messages');
    stickToBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  });
  const keepBottom = () => {
    if (stickToBottom) $('#messages').scrollTop = $('#messages').scrollHeight;
  };
  // Quando o teclado do celular abre, a lista encolhe sem disparar rolagem: quem estava no fim continua no fim.
  let messagesHeight = 0;
  new ResizeObserver(([entry]) => {
    const height = entry.contentRect.height;
    if (height === messagesHeight) return;
    messagesHeight = height;
    keepBottom();
  }).observe($('#messages'));

  // Só reconstrói as mensagens que mudaram, para não reiniciar vídeos/áudios tocando.
  function renderMessages(scrollToEnd = false) {
    if (!chatShown()) return;
    const box = $('#messages');
    const channel = channelById(state.textChannel);
    if (!channel) return;
    const firstPaint = box.dataset.channel !== state.textChannel;
    if (firstPaint) {
      box.innerHTML = '';
      msgNodes.clear();
      box.dataset.channel = state.textChannel;
      scrollToEnd = true;
      if (!historyPending.has(state.textChannel)) Motion.replay(box);
    }
    const list = state.messages[state.textChannel] || [];
    // O que vale para todas as mensagens (membros, cargos, permissões...): comparado à parte, uma vez por
    // mensagem, em vez de entrar no texto da assinatura de cada uma (que chega a 300 por canal).
    const epoch = JSON.stringify([state.server.members.map((m) => [m.id, m.name, m.color, m.avatarUrl, m.avatarCrop, m.roles]), [...new Set(list.map((msg) => msg.authorId))].map((id) => state.messageAuthors.get(id)), state.server.roles.map((r) => [r.id, r.name, r.color]),
      hasPerm('MANAGE_MESSAGES'), canWrite(), inDm(), state.replyTo?.id, dayKey(Date.now()), salon.channel === state.textChannel, state.voiceChannel]);
    const nodes = [welcomeNode(channel)];
    let prev = null;
    for (const msg of list) {
      const newDay = !prev || dayKey(prev.ts) !== dayKey(msg.ts);
      if (newDay) nodes.push(dayNode(msg.ts));
      const continued = msg.call || prev?.call ? false : msg.bot
        ? !!(prev?.bot && !newDay && !msg.command && !msg.ephemeral && !prev.ephemeral && msg.ts - prev.ts < 5 * 60 * 1000)
        : !!(prev && !newDay && !msg.replyTo && !prev.bot && prev.authorId === msg.authorId && (msg.authorId || prev.authorName === msg.authorName) && msg.ts - prev.ts < 5 * 60 * 1000);
      const replied = msg.replyTo ? list.find((m) => m.id === msg.replyTo) || null : null;
      const sig = JSON.stringify([msg, continued, state.editing === msg.id, replied && [replied.text, replied.authorId, !!replied.attachments]]);
      let entry = msgNodes.get(msg.id);
      if (!entry || entry.sig !== sig || entry.epoch !== epoch) {
        // Só a mensagem que acabou de chegar entra deslizando; histórico e reconstruções aparecem direto.
        const arriving = !entry && !firstPaint && Date.now() - msg.ts < 15000;
        const before = entry?.reactions;
        entry = { sig, epoch, reactions: reactionCounts(msg), node: msg.call
          ? dmCall.messageNode(msg, { channel: state.textChannel, time: hhmm(msg.ts), stamp: formatStamp(msg.ts) })
          : buildMessage(msg, continued, replied, msg.replyTo && !replied) };
        if (arriving) {
          const node = entry.node;
          // A sua sobe da caixa com a mola (o voo); a dos outros desliza.
          node.classList.add('msg-new');
          if (msg.authorId && msg.authorId === state.me.accountId) node.classList.add('msg-mine');
          node.addEventListener('animationend', () => node.classList.remove('msg-new', 'msg-mine'), { once: true });
        }
        // O pouso: a reação que acabou de chegar cai no chip com um pulo.
        if (before) for (const [emoji, n] of Object.entries(entry.reactions)) {
          if (n <= (before[emoji] || 0)) continue;
          const chip = [...entry.node.querySelectorAll('.reaction[data-emoji]')].find((c) => c.dataset.emoji === emoji);
          if (!chip) continue;
          chip.classList.add('react-pop');
          chip.addEventListener('animationend', () => chip.classList.remove('react-pop'), { once: true });
        }
        msgNodes.set(msg.id, entry);
      }
      nodes.push(entry.node);
      prev = msg;
    }
    const wanted = new Set(nodes);
    for (const child of [...box.children]) if (!wanted.has(child)) child.remove();
    for (const [id, entry] of msgNodes) if (!wanted.has(entry.node)) msgNodes.delete(id);
    for (const [key, node] of extraNodes) if (!wanted.has(node) && !node.isConnected) extraNodes.delete(key);
    nodes.forEach((node, i) => {
      if (box.children[i] !== node) box.insertBefore(node, box.children[i] || null);
    });
    if (scrollToEnd) stickToBottom = true;
    keepBottom();
  }

  const reactionCounts = (msg) => Object.fromEntries(Object.entries(msg.reactions || {}).map(([emoji, users]) => [emoji, users.length]));

  function buildMessage(msg, continued, replied, replyMissing) {
    const bot = msg.bot === 'mudae';
    const author = bot ? null : member(msg.authorId);
    const name = bot ? 'Mudae' : author?.name || msg.authorName || 'Usuário removido';
    const mine = !bot && msg.authorId === state.me.accountId;
    const row = el('div', {
      class: 'msg' + (continued ? ' continued' : '') + (mentionsMe(msg) && !inDm() ? ' mentioned' : '') + (state.replyTo?.id === msg.id ? ' replying' : '') + (msg.ephemeral ? ' ephemeral' : ''),
      data: { id: msg.id },
    });
    if (bot) row.append(mudae.invocation(msg) || '');
    const openMenu = (e) => author && (e.type === 'contextmenu' ? openMemberMenu(author.id, e) : (e.stopPropagation(), openProfile(author.id, e.currentTarget)));

    if (replied || replyMissing) {
      const ra = replied && member(replied.authorId);
      row.append(el('div', { class: 'reply-ref', onclick: () => replied && jumpTo(replied.id) },
        el('span', { class: 'reply-curve' }),
        replied
          ? [el('span', { class: 'reply-author', style: { color: nameColor(ra) }, textContent: '@' + (ra?.name || replied.authorName || '?') }),
            el('span', { class: 'reply-snippet', textContent: Format.plain(replied.text, fmtCtx) || (replied.poll ? polls.preview(replied) : replied.voice ? '🎤 Mensagem de áudio' : 'Clique para ver o anexo') })]
          : el('span', { class: 'reply-snippet', textContent: 'Mensagem original apagada' })));
    }

    const body = el('div', { class: 'msg-body' });
    if (continued) {
      row.append(el('span', { class: 'hover-time', textContent: hhmm(msg.ts), tip: formatStamp(msg.ts) }));
    } else {
      const av = bot ? mudae.botAvatar() : avatar(author || { name, color: msg.authorColor });
      av.onclick = openMenu;
      av.oncontextmenu = openMenu;
      row.append(av);
      body.append(el('div', {},
        el('span', { class: 'msg-author' + (bot ? ' bot' : ''), style: { color: nameColor(author) || msg.authorColor || '' }, textContent: name, onclick: openMenu, oncontextmenu: openMenu }),
        bot ? el('span', { class: 'bot-tag', textContent: 'BOT' }) : null,
        el('span', { class: 'msg-time', textContent: formatStamp(msg.ts), tip: new Date(msg.ts).toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'short' }) })));
    }

    if (bot) body.append(...mudae.body(msg, salon.channel === state.textChannel ? salon : null));
    else if (state.editing === msg.id) {
      const input = el('textarea', { class: 'msg-edit', value: Format.toDisplay(msg.text, fmtCtx), maxLength: 4000, rows: 1 });
      input.onkeydown = async (e) => {
        if (e.key === 'Escape') { state.editing = null; renderMessages(); }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const text = Format.toRaw(input.value.trim(), state.server.members, state.server.roles, state.server.emojis || []);
          state.editing = null;
          if (text !== msg.text && (text || msg.attachments?.length)) await call('chat:edit', { channel: state.textChannel, id: msg.id, text });
          renderMessages();
        }
      };
      input.oninput = () => autoresize(input);
      body.append(input, el('div', { class: 'muted-text', textContent: 'Esc para cancelar • Enter para salvar' }));
      setTimeout(() => { autoresize(input); input.focus(); input.setSelectionRange(input.value.length, input.value.length); });
    } else if (msg.text) {
      const onlyEmoji = /^(\p{Extended_Pictographic}|\p{Emoji_Component}|<:\w{2,32}:[0-9a-f]{16}>|\s){1,20}$/u.test(msg.text) && !/\d/.test(msg.text.replace(/<:\w+:[0-9a-f]+>/g, ''));
      body.append(el('div', { class: 'msg-text' + (onlyEmoji ? ' jumbo' : '') }, Format.render(msg.text, fmtCtx),
        msg.edited ? el('span', { class: 'edited', textContent: ' (editado)', tip: formatStamp(msg.edited) }) : null));
    }

    if (msg.poll) body.append(polls.body(msg, state.textChannel));
    if (msg.gif) body.append(gifNode(msg.gif));
    if (msg.attachments?.length) body.append(msg.voice ? voiceMessageNode(msg) : attachmentsNode(msg.attachments));
    if (msg.embeds?.length) body.append(el('div', { class: 'embeds' }, msg.embeds.map((e) => embedNode(e, msg))));

    const reactions = Object.entries(msg.reactions || {});
    if (reactions.length) {
      body.append(el('div', { class: 'reactions' },
        reactions.map(([emoji, users]) => el('button', {
          class: 'reaction' + (users.includes(state.me.accountId) ? ' mine' : ''),
          tip: users.map((id) => member(id)?.name || '?').join(', '),
          data: { emoji },
          onclick: () => react(msg.id, emoji),
        }, el('span', { class: 'reaction-glyph' }, reactionGlyph(emoji)), el('span', { textContent: String(users.length) }))),
        canWrite() ? el('button', { class: 'reaction add', tip: 'Adicionar reação', ariaLabel: 'Adicionar reação', onclick: (e) => openEmojiPicker(e.currentTarget, (em) => react(msg.id, em)) }, Icon('smilePlus', 16)) : null));
    }
    row.append(body);
    // Só para quem pediu ou só ao vivo (o cristal): não existe no servidor, então não dá para responder, reagir ou apagar.
    if (msg.ephemeral || msg.live) return row;

    const actions = el('div', { class: 'msg-actions' });
    const action = (label, icon, onclick, cls = '') => el('button', { class: cls, tip: label, ariaLabel: label, onclick }, Icon(icon, 20));
    if (canWrite()) {
      actions.append(action('Adicionar reação', 'smilePlus', (e) => openEmojiPicker(e.currentTarget, (em) => react(msg.id, em))));
      actions.append(action('Responder', 'reply', () => startReply(msg)));
    }
    const canEdit = mine && canWrite() && !msg.voice && !msg.poll;
    if (canEdit) actions.append(action('Editar', 'pencil', () => { state.editing = msg.id; renderMessages(); }));
    const canDelete = mine || (!inDm() && hasPerm('MANAGE_MESSAGES'));
    if (canDelete) actions.append(action('Apagar (Shift+clique apaga sem perguntar)', 'trash', (e) => deleteMessage(msg, e.shiftKey), 'danger'));
    if (actions.childElementCount) row.append(actions);
    // No toque, o toque longo abre a folha de ações com o mesmo que a barra oferece.
    row.sheet = { msg, canWrite: canWrite(), canEdit, canDelete };
    return row;
  }

  async function deleteMessage(msg, skipConfirm = false) {
    const channel = state.textChannel;
    if (skipConfirm || await confirmDialog({ title: 'Apagar mensagem', text: 'Quer apagar esta mensagem? Esta ação não pode ser desfeita.', confirm: 'Apagar' })) call('chat:delete', { channel, id: msg.id });
  }

  // ---------------- folha de ações da mensagem (toque longo, estilo Discord) ----------------
  const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];
  let messageSheet = null;
  function closeMessageSheet() {
    if (!messageSheet) return;
    const { node, row } = messageSheet;
    messageSheet = null;
    row.classList.remove('sheet-target');
    Motion.leave(node);
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const area = el('textarea', { value: text, readOnly: true, style: { position: 'fixed', opacity: '0' } });
      document.body.append(area); area.select();
      try { document.execCommand('copy'); } finally { area.remove(); }
    }
    toast('Texto copiado.', 'info');
  }
  function openMessageSheet(row) {
    const { msg, canWrite: write, canEdit, canDelete } = row.sheet;
    closeMessageSheet();
    const run = (fn) => () => { closeMessageSheet(); fn(); };
    const item = (label, icon, fn, cls = '') => el('button', { type: 'button', class: 'sheet-item ' + cls, onclick: run(fn) }, Icon(icon, 20), el('span', { textContent: label }));
    const mineReactions = new Set(Object.entries(msg.reactions || {}).filter(([, users]) => users.includes(state.me.accountId)).map(([emoji]) => emoji));
    const panel = el('div', { class: 'sheet-panel' },
      el('div', { class: 'sheet-grip' }),
      write ? el('div', { class: 'sheet-reactions' },
        QUICK_REACTIONS.map((emoji) => el('button', { type: 'button', class: 'sheet-reaction' + (mineReactions.has(emoji) ? ' mine' : ''), ariaLabel: 'Reagir com ' + emoji, onclick: run(() => react(msg.id, emoji)) }, emoji)),
        el('button', { type: 'button', class: 'sheet-reaction more', ariaLabel: 'Mais reações', onclick: run(() => openEmojiPicker($('#btn-emoji'), (em) => react(msg.id, em))) }, Icon('smilePlus', 22))) : null,
      el('div', { class: 'sheet-list' },
        write ? item('Responder', 'reply', () => startReply(msg)) : null,
        msg.text ? item('Copiar texto', 'copy', () => copyText(Format.toDisplay(msg.text, fmtCtx))) : null,
        canEdit && msg.text != null ? item('Editar mensagem', 'pencil', () => { state.editing = msg.id; renderMessages(); }) : null,
        canDelete ? item('Apagar mensagem', 'trash', () => deleteMessage(msg), 'danger') : null));
    const node = el('div', { id: 'msg-sheet', role: 'dialog', ariaModal: 'true', ariaLabel: 'Ações da mensagem', onclick: (e) => { if (e.target === node) closeMessageSheet(); } }, panel);
    document.body.append(node);
    row.classList.add('sheet-target');
    messageSheet = { node, row };
    navigator.vibrate?.(10);
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && messageSheet) closeMessageSheet(); });
  // Toque longo numa mensagem: abre a folha (e não a seleção de texto do Android). Rolar ou soltar antes cancela.
  {
    const box = $('#messages');
    let press = null, suppressClickUntil = 0;
    const cancel = () => { if (press) clearTimeout(press.timer); press = null; };
    box.addEventListener('pointerdown', (e) => {
      if (hasMouse() || e.button > 0) return;
      const row = e.target.closest('.msg');
      if (!row?.sheet || e.target.closest('textarea, input, .msg-edit')) return;
      cancel();
      press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => {
        press = null;
        if (!row.isConnected) return;
        suppressClickUntil = Date.now() + 700;
        openMessageSheet(row);
      }, 450) };
    });
    box.addEventListener('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancel(); });
    for (const type of ['pointerup', 'pointercancel', 'scroll']) box.addEventListener(type, cancel, { passive: true });
    box.addEventListener('contextmenu', (e) => { if (!hasMouse() && e.target.closest('.msg')) e.preventDefault(); });
    box.addEventListener('click', (e) => { if (Date.now() < suppressClickUntil) { e.preventDefault(); e.stopPropagation(); } }, true);
  }

  // Foto com miniatura (enviada a partir da 2.7.0): o navegador escolhe entre a miniatura e a original pelo
  // tamanho que a foto ocupa na tela (srcset). A miniatura tem o lado menor de 900 px, o bastante para o maior
  // espaço do chat (400×300, ou o quadro de 293×284 do mosaico) em telas de até 3× de densidade; nas mais
  // densas, e no visualizador, vale a original. Uma foto de 12 MP decodificada ocupa 48 MB; a miniatura, ~4 MB.
  function photoSource(a, tile) {
    if (!a.mini?.url || !(a.w > 0 && a.h > 0 && a.mini.w > 0)) return { src: a.url };
    const r = a.w / a.h;
    const width = Math.round(tile ? Math.max(293, 284 * r) : Math.min(400, 300 * r));
    return { srcset: `${a.mini.url} ${a.mini.w}w, ${a.url} ${a.w}w`, sizes: width + 'px', src: a.mini.url };
  }

  // Várias fotos na mesma mensagem viram um mosaico (como no Discord); o resto fica embaixo.
  function attachmentsNode(attachments) {
    const images = attachments.filter((a) => a.type.startsWith('image/'));
    const others = attachments.filter((a) => !a.type.startsWith('image/'));
    const gallery = images.length > 1 ? el('div', { class: 'att-gallery n-' + Math.min(images.length, 5) + (images.length > 4 ? ' many' : '') },
      images.map((a) => el('button', { type: 'button', class: 'att-tile', ariaLabel: 'Abrir ' + a.name, onclick: () => openLightbox(a) },
        el('img', { ...photoSource(a, true), alt: a.name, loading: 'lazy', draggable: false, onload: keepBottom })))) : null;
    return el('div', { class: 'attachments' }, gallery, (images.length === 1 ? images : []).concat(others).map(attachmentNode));
  }

  function attachmentNode(a) {
    if (a.type.startsWith('image/')) {
      const img = el('img', { ...photoSource(a, false), alt: a.name, loading: 'lazy', onclick: () => openLightbox(a), onload: keepBottom });
      return el('div', { class: 'att-image' }, img);
    }
    if (a.type.startsWith('video/')) return el('video', { class: 'att-video', src: a.url, controls: true, preload: 'metadata', onloadedmetadata: keepBottom });
    const file = el('a', { class: 'att-file', href: a.url, download: a.name },
      el('span', { class: 'att-icon' }, Icon(a.type.startsWith('audio/') ? 'music' : 'file', 30)),
      el('div', { class: 'att-info' }, el('div', { class: 'att-name', textContent: a.name }), el('div', { class: 'muted-text', textContent: formatSize(a.size) })),
      el('span', { class: 'att-dl', tip: 'Baixar' }, Icon('download', 22)));
    if (a.type.startsWith('audio/')) return el('div', { class: 'att-audio' }, file, el('audio', { src: a.url, controls: true, preload: 'none' }));
    return file;
  }

  // GIF do KLIPY: carrega direto da CDN deles, no tamanho certo desde o início (a lista não pula).
  function gifNode(gif) {
    const scale = Math.min(1, 400 / gif.width, 300 / gif.height);
    const img = el('img', { src: gif.webp || gif.url, alt: gif.title || 'GIF', loading: 'lazy', width: Math.round(gif.width * scale), height: Math.round(gif.height * scale), onload: keepBottom, onclick: () => openLightbox({ url: gif.url }) });
    img.onerror = () => { if (gif.webp && img.src !== gif.url) img.src = gif.url; };
    return el('div', { class: 'att-gif' }, img, el('span', { class: 'gif-badge', textContent: 'GIF' }));
  }

  // Cartão de prévia de um link (título, descrição e imagem), montado pelo servidor.
  function embedNode(e, msg) {
    const open = { href: e.url, target: '_blank', rel: 'noopener noreferrer' };
    const remove = msg.authorId === state.me.accountId && !msg.ephemeral
      ? el('button', { type: 'button', class: 'embed-remove', tip: 'Remover prévia', ariaLabel: 'Remover prévia', onclick: () => call('chat:suppressEmbeds', { channel: state.textChannel, id: msg.id }) }, Icon('x', 14))
      : null;
    const picture = (cls) => {
      const img = el('img', { src: e.image, alt: '', loading: 'lazy', draggable: false, onload: keepBottom });
      const media = e.kind === 'video'
        ? el('a', { class: cls, ...open, ariaLabel: 'Assistir no YouTube' }, img, el('span', { class: 'embed-play' }, Icon('play', 24)))
        : el('button', { type: 'button', class: cls, ariaLabel: 'Ampliar imagem', onclick: () => openLightbox({ url: e.image, name: e.title }) }, img);
      img.onerror = () => media.remove();
      return media;
    };
    if (e.kind === 'image') return el('div', { class: 'embed embed-image' }, picture('embed-media'), remove);
    const card = el('article', { class: 'embed kind-' + e.kind + (e.image && e.large ? ' large' : '') },
      el('div', { class: 'embed-body' },
        e.siteName ? el('div', { class: 'embed-site', textContent: e.siteName }) : null,
        e.author ? el('div', { class: 'embed-author', textContent: e.author }) : null,
        e.title ? el('a', { class: 'embed-title', ...open, textContent: e.title }) : null,
        e.description ? el('p', { class: 'embed-desc', textContent: e.description }) : null,
        e.image && e.large ? picture('embed-media') : null),
      e.image && !e.large ? picture('embed-thumb') : null, remove);
    if (e.color) card.style.setProperty('--embed-color', e.color);
    return card;
  }

  // O visualizador percorre as imagens do canal aberto (anexos, GIFs e prévias de imagem).
  const lightbox = window.Lightbox({ el, Icon, root: $('#lightbox') });
  function channelMedia() {
    const list = [];
    for (const m of state.messages[state.textChannel] || []) {
      const who = member(m.authorId)?.name || '';
      for (const a of m.attachments || []) if (a.type.startsWith('image/')) list.push({ url: a.url, name: a.name, meta: [who, formatSize(a.size)].filter(Boolean).join(' · ') });
      if (m.gif) list.push({ url: m.gif.url, thumb: m.gif.webp, name: m.gif.title || 'GIF', meta: who });
      for (const e of m.embeds || []) if (e.image && e.kind !== 'video') list.push({ url: e.image, name: e.title || 'Imagem do link', meta: who });
    }
    return list;
  }
  function openLightbox(a) {
    const all = channelMedia();
    const i = all.findIndex((item) => item.url === a.url);
    if (i < 0) return lightbox.open([{ url: a.url, name: a.name || 'Imagem', noReferrer: a.noReferrer }], 0);
    // Perto da foto aberta: a faixa de miniaturas não carrega o histórico inteiro.
    const from = Math.max(0, i - 50);
    lightbox.open(all.slice(from, i + 51), i - from);
  }

  function jumpTo(id) {
    const node = $('#messages').querySelector(`[data-id="${id}"]`);
    if (!node) return;
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.remove('flash');
    void node.offsetWidth;
    node.classList.add('flash');
  }

  const react = (id, emoji) => { window.UISounds?.play('react'); return call('chat:react', { channel: state.textChannel, id, emoji }); };

  function startReply(msg) {
    state.replyTo = msg;
    renderComposer();
    renderMessages();
    $('#chat-input').focus();
  }

  // ---------------- caixa de mensagem ----------------
  function autoresize(input = $('#chat-input')) {
    if (!input.clientWidth) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 240) + 'px';
    input.style.overflowY = input.scrollHeight > input.clientHeight ? 'auto' : 'hidden';
  }

  // GIF escolhido vai sozinho, como no Discord: o texto digitado continua na caixa.
  const gifPicker = window.GifPicker({
    el, Icon,
    getKey: () => state.gifKey,
    getUserId: () => state.me?.accountId || '',
    onPick: async (gif) => {
      const payload = { channel: state.textChannel, gif, replyTo: state.replyTo?.id };
      if (state.replyTo) { state.replyTo = null; renderComposer(); renderMessages(); }
      await call('chat:send', payload);
      if (hasMouse()) $('#chat-input').focus();
    },
  });
  let voiceRec = null; // mensagem de áudio sendo gravada: { channel, replyTo, session, sending }
  function renderComposer() {
    const c = channelById(state.textChannel);
    const input = $('#chat-input');
    const me = meMember();
    if (inDm()) {
      input.disabled = !canWrite();
      input.placeholder = input.disabled ? 'Você só pode conversar em privado com amigos.' : 'Conversar com @' + (c?.name || '');
    } else if (timedOut(me)) {
      input.disabled = true;
      input.placeholder = '⏳ Você está de castigo até ' + formatUntil(me.timeoutUntil);
    } else if (!hasPerm('SEND_MESSAGES')) {
      input.disabled = true;
      input.placeholder = 'Você não tem permissão para enviar mensagens.';
    } else {
      input.disabled = false;
      // No canal do Mudae o chat também aceita os comandos do bot, como no Discord. Texto curto: cabe numa linha
      // no chat estreito ao lado do Salão (o mesmo tamanho de "Conversar em #canal").
      input.placeholder = c?.mudae ? 'Converse ou use $w, $h…' : (c?.type === 'voice' ? 'Conversar em ' : 'Conversar em #') + (c?.name || '');
    }
    $('#btn-attach').disabled = input.disabled;
    const attachLabel = !inDm() && c?.type === 'voice' ? 'Enviar arquivo ou criar enquete' : 'Enviar arquivo';
    $('#btn-attach').setAttribute('aria-label', attachLabel);
    $('#btn-attach').dataset.tip = attachLabel;
    $('#btn-emoji').disabled = input.disabled;
    $('#btn-gif').disabled = input.disabled;
    $('#btn-voice-msg').disabled = input.disabled;
    if (input.disabled) gifPicker.close();
    if (voiceRec && (voiceRec.channel !== state.textChannel || input.disabled)) cancelVoiceRecording();

    const reply = state.replyTo;
    $('#reply-bar').classList.toggle('hidden', !reply);
    if (reply) {
      const ra = member(reply.authorId);
      $('#reply-text').replaceChildren('Respondendo a ', el('strong', { style: { color: nameColor(ra) }, textContent: ra?.name || reply.authorName || '?' }));
    }

    const bar = $('#attachments-bar');
    bar.classList.toggle('hidden', !state.pending.length);
    bar.replaceChildren(...state.pending.map((p) => el('div', { class: 'pending' + (p.uploading ? ' uploading' : '') },
      p.preview ? el('img', { src: p.preview, alt: '' }) : el('div', { class: 'att-icon' }, Icon('file', 48)),
      el('div', { class: 'pending-name', textContent: p.name }),
      el('div', { class: 'muted-text', textContent: p.uploading ? 'enviando…' : formatSize(p.size) }),
      el('button', { type: 'button', class: 'pending-remove', tip: 'Remover anexo', ariaLabel: 'Remover anexo', onclick: () => removePending(p) }, Icon('trash', 18)))));
    autoresize(input);
  }

  function removePending(p) {
    state.pending = state.pending.filter((x) => x !== p);
    if (p.preview) URL.revokeObjectURL(p.preview);
    renderComposer();
  }

  // A foto guarda a própria imagem original? Animada (PNG/WebP), ou com perfil de cor que não é sRGB (as
  // fotos de iPhone em Display P3): a miniatura mudaria o movimento ou a cor, então fica só a original.
  function keepOriginalOnly(head, type) {
    const text = (from, to) => String.fromCharCode(...head.subarray(from, to));
    const has = (s) => { for (let i = 0; i + s.length <= head.length; i++) { let ok = true; for (let j = 0; j < s.length && ok; j++) ok = head[i + j] === s.charCodeAt(j); if (ok) return true; } return false; };
    if (type === 'image/png') return has('acTL') || has('iCCP');
    if (type === 'image/webp') return text(12, 16) === 'VP8X' && (head[20] & 0x22) !== 0; // animada ou com perfil de cor
    if (!has('ICC_PROFILE')) return false;
    return !(has('sRGB') || has('s\0R\0G\0B'));
  }

  // Miniatura de uma foto, feita aqui antes de enviar (lado menor de 900 px). Devolve null quando a foto já é
  // pequena, é animada, tem outro perfil de cor, ou o navegador não sabe fazer.
  async function photoMini(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return null;
    try {
      if (keepOriginalOnly(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()), file.type)) return null;
      let bitmap;
      try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { bitmap = await createImageBitmap(file); }
      const { width: w, height: h } = bitmap;
      const scale = 900 / Math.min(w, h);
      if (scale * scale > 0.8) { bitmap.close(); return null; } // já é pequena: a miniatura quase não economizaria
      const tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
      const small = await createImageBitmap(bitmap, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'high' });
      bitmap.close();
      const canvas = new OffscreenCanvas(tw, th);
      canvas.getContext('2d').drawImage(small, 0, 0);
      small.close();
      let blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
      if (blob.type !== 'image/webp') blob = file.type === 'image/jpeg' ? await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 }) : null;
      return blob?.type === 'image/webp' || blob?.type === 'image/jpeg' ? { blob, w, h } : null;
    } catch {
      return null;
    }
  }

  async function uploadFiles(files) {
    if (!canWrite()) return toast('Você não pode enviar arquivos agora.');
    for (const file of files) {
      if (state.pending.length >= 10) return toast('No máximo 10 arquivos por mensagem.');
      if (file.size > state.maxUploadMb * 1024 * 1024) {
        toast(`"${file.name}" é maior que ${state.maxUploadMb} MB.`);
        continue;
      }
      const item = { name: file.name || 'imagem.png', size: file.size, uploading: true, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null };
      state.pending.push(item);
      renderComposer();
      const mini = photoMini(file);
      fetch('/upload', {
        method: 'POST',
        headers: { 'x-token': localStorage.getItem('token'), 'x-filename': encodeURIComponent(item.name), 'content-type': 'application/octet-stream', 'x-server-id': state.server.serverId || '', 'x-channel-id': state.textChannel || '' },
        body: file,
      })
        .then((r) => r.json().catch(() => ({ error: 'Falha no envio (' + r.status + ')' })))
        .catch(() => ({ error: 'Falha no envio' }))
        // A miniatura sobe depois da original e antes de liberar o envio; se falhar, a foto vai só com a original.
        .then(async (res) => {
          const m = !res.error && await mini;
          if (m) await fetch('/upload/' + res.id + '/mini', { method: 'POST', headers: { 'x-token': localStorage.getItem('token'), 'x-image-size': m.w + 'x' + m.h, 'content-type': 'application/octet-stream' }, body: m.blob }).catch(() => {});
          return res;
        })
        .then((res) => {
          const current = state.pending.includes(item);
          if (!current && ![...composerDrafts.values()].some((draft) => draft.pending.includes(item))) return;
          if (res.error) {
            toast(res.error);
            if (current) removePending(item);
            for (const draft of composerDrafts.values()) draft.pending = draft.pending.filter((p) => p !== item);
            return;
          }
          Object.assign(item, res, { uploading: false });
          if (current) renderComposer();
        });
    }
  }

  async function sendMessage() {
    const input = $('#chat-input');
    const text = input.value.trim();
    if (state.pending.some((p) => p.uploading)) return toast('Espere os arquivos terminarem de enviar.', 'info');
    if (!text && !state.pending.length) return;
    // Comandos do DJ (/play, /pular…) não viram mensagem.
    if (text.startsWith('/') && !state.pending.length && dj.command(text)) {
      input.value = '';
      autoresize();
      closeAutocomplete();
      return;
    }
    const mudaeCmd = !inDm() && !state.pending.length && mudae.isCommand(text);
    // No Salão, o harem ($mm, $mma…), os rankings ($top, $obra, $topserv) abrem a aba deles em vez de virar mensagem.
    const salonTab = mudaeCmd && salon.channel === state.textChannel && /^\$(mm|mma|mms|mmr|harem|top|obra|topserv)(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (salonTab) {
      const cmd = salonTab[1].toLowerCase();
      const arg = (salonTab[2] || '').trim();
      if (cmd === 'top' || (cmd === 'obra' && arg)) salon.openChars(arg);
      else if (cmd === 'topserv') salon.openRanking();
      else if (cmd !== 'obra') {
        const raw = Format.toRaw(text, state.server.members, state.server.roles);
        salon.openHarem(/<@(\w+)>/.exec(raw)?.[1] || state.me.accountId, { mma: 'name', mms: 'series', mmr: 'recent' }[cmd] || null);
      }
      if (cmd !== 'obra' || arg) {
        input.value = '';
        autoresize();
        closeAutocomplete();
        return;
      }
    }
    // Divórcio, presente e kakera não têm volta: confirma antes de enviar.
    const ask = mudaeCmd && mudae.confirmFor(text);
    if (ask && !await confirmDialog(ask)) return;
    const draft = { value: input.value, pending: state.pending, replyTo: state.replyTo };
    const payload = {
      channel: state.textChannel,
      text: Format.toRaw(text, state.server.members, state.server.roles, state.server.emojis || []),
      attachments: state.pending.map((p) => p.id),
      replyTo: state.replyTo?.id,
    };
    input.value = '';
    state.pending = [];
    state.replyTo = null;
    autoresize();
    renderComposer();
    renderMessages();
    window.UISounds?.play('send');
    const res = await call('chat:send', payload);
    if (res?.ephemeral) mudae.ephemeral(payload.channel, res.ephemeral);
    if (!res && (state.textChannel !== payload.channel || !input.value)) {
      // Deu erro: devolve o rascunho.
      if (state.textChannel === payload.channel) {
        input.value = draft.value;
        state.pending = draft.pending;
        state.replyTo = draft.replyTo;
        autoresize();
        renderComposer();
      } else composerDrafts.set(payload.channel, draft);
      return;
    }
    draft.pending.forEach((p) => p.preview && URL.revokeObjectURL(p.preview));
  }

  $('#chat-form').addEventListener('submit', (e) => e.preventDefault());
  // No chat de uma sala de voz, o "+" também cria enquete; nos outros, abre direto a escolha de arquivo.
  $('#btn-attach').onclick = (e) => {
    const channel = state.textChannel;
    if (inDm() || channelById(channel)?.type !== 'voice') { $('#file-input').click(); return; }
    const menu = $('#context-menu');
    menu.replaceChildren(
      menuItem('Enviar arquivo', 'upload', () => $('#file-input').click()),
      menuItem('Criar enquete', 'poll', () => polls.openCreator(channel)));
    const r = e.currentTarget.getBoundingClientRect();
    showMenuAt(r.left, r.top - menu.offsetHeight - 8);
    menu.style.top = Math.max(8, r.top - menu.offsetHeight - 8) + 'px';
    menu.querySelector('button')?.focus();
  };
  $('#file-input').onchange = (e) => {
    uploadFiles([...e.target.files]);
    e.target.value = '';
  };
  $('#btn-emoji').onclick = (e) => openEmojiPicker(e.currentTarget, (emoji, item) => insertAtCursor(item?.custom ? ':' + item.name + ': ' : emoji));

  // ---------------- mensagem de áudio ----------------
  // O microfone grava enquanto o painel vermelho está aberto no lugar do campo; Enter (ou a seta) envia e Esc descarta.
  // Trocar de conversa descarta a gravação, para o áudio nunca cair no lugar errado.
  const voiceMessages = VoiceMessage({ el, Icon, setSinkId });
  $('#btn-voice-msg').classList.toggle('hidden', !voiceMessages.supported());
  function showVoiceBar(on) {
    $('#composer').classList.toggle('recording', on);
    $('#voice-rec').classList.toggle('hidden', !on);
    $('#voice-rec').classList.remove('sending');
    $('#voice-rec-status').textContent = '';
    if (!on) return;
    $('#voice-rec-time').textContent = '0:00';
    $('#voice-rec-meter').replaceChildren(...Array.from({ length: 40 }, () => el('span')));
  }
  async function startVoiceRecording() {
    if (voiceRec || !canWrite()) return;
    const rec = voiceRec = { channel: state.textChannel, replyTo: state.replyTo?.id, session: null, sending: false };
    showVoiceBar(true);
    $('#voice-rec-status').textContent = 'Abrindo o microfone…';
    $('#voice-rec-send').focus();
    const meter = $('#voice-rec-meter');
    try {
      const session = await voiceMessages.record({
        deviceId: state.micDeviceId,
        onTick: (seconds, level) => {
          $('#voice-rec-time').textContent = voiceMessages.clock(seconds);
          const bar = meter.firstElementChild;
          if (!bar) return;
          bar.style.transform = `scaleY(${Math.max(0.11, level).toFixed(3)})`;
          meter.append(bar); // a onda anda da direita para a esquerda
        },
        onLimit: () => { toast('O áudio chegou a 5 minutos e foi enviado.', 'info'); sendVoiceRecording(); },
      });
      if (voiceRec !== rec) return session.cancel(); // descartado enquanto o microfone abria
      rec.session = session;
      $('#voice-rec-status').textContent = '';
    } catch {
      if (voiceRec === rec) { voiceRec = null; showVoiceBar(false); }
      toast('Não deu para usar o microfone. Confira a permissão do microfone para o Resenhex.');
    }
  }
  function cancelVoiceRecording() {
    if (!voiceRec || voiceRec.sending) return;
    voiceRec.session?.cancel();
    voiceRec = null;
    showVoiceBar(false);
    $('#chat-input').focus();
  }
  async function sendVoiceRecording() {
    const rec = voiceRec;
    if (!rec?.session || rec.sending) return;
    rec.sending = true;
    $('#voice-rec').classList.add('sending');
    $('#voice-rec-status').textContent = 'Enviando…';
    const audio = await rec.session.stop();
    try {
      if (audio.duration < 0.7) throw new Error('Áudio muito curto. Fale um pouco mais antes de enviar.');
      const up = await fetch('/upload', {
        method: 'POST',
        headers: { 'x-token': localStorage.getItem('token'), 'x-filename': encodeURIComponent(audio.name), 'content-type': 'application/octet-stream', 'x-server-id': state.server.serverId || '', 'x-channel-id': rec.channel || '' },
        body: audio.blob,
      }).then((r) => r.json()).catch(() => ({ error: 'Não deu para enviar o áudio. Confira a conexão.' }));
      if (up.error) throw new Error(up.error);
      const sent = await call('chat:send', { channel: rec.channel, text: '', attachments: [up.id], replyTo: rec.replyTo, voice: { duration: Math.round(audio.duration * 10) / 10, waveform: audio.waveform } });
      if (sent && state.replyTo?.id === rec.replyTo) { state.replyTo = null; renderComposer(); }
    } catch (error) {
      toast(error.message);
    } finally {
      if (voiceRec === rec) voiceRec = null;
      showVoiceBar(false);
      if (state.textChannel === rec.channel) $('#chat-input').focus();
    }
  }
  $('#btn-voice-msg').onclick = startVoiceRecording;
  $('#voice-rec-cancel').onclick = cancelVoiceRecording;
  $('#voice-rec-send').onclick = sendVoiceRecording;
  $('#voice-rec').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelVoiceRecording(); }
    if (e.key === 'Enter') { e.preventDefault(); sendVoiceRecording(); }
  });
  // O player da mensagem: o primeiro anexo é o áudio.
  const voiceMessageNode = (msg) => voiceMessages.player({ url: msg.attachments[0].url, duration: msg.voice.duration, waveform: msg.voice.waveform });

  $('#btn-gif').onclick = (e) => gifPicker.toggle(e.currentTarget);
  $('#reply-cancel').onclick = () => { state.replyTo = null; renderComposer(); renderMessages(); };

  function insertAtCursor(text) {
    const input = $('#chat-input');
    const start = input.selectionStart ?? input.value.length;
    input.value = input.value.slice(0, start) + text + input.value.slice(input.selectionEnd ?? start);
    input.focus();
    input.setSelectionRange(start + text.length, start + text.length);
    autoresize();
  }

  // Colar print (Ctrl+V) e arrastar arquivos para o chat.
  $('#chat-input').addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    uploadFiles(files);
  });
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  $('#chat-view').addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    dragDepth++;
    $('#drop-overlay').classList.remove('hidden');
  });
  $('#chat-view').addEventListener('dragleave', () => {
    if (--dragDepth <= 0) { dragDepth = 0; $('#drop-overlay').classList.add('hidden'); }
  });
  $('#chat-view').addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  $('#chat-view').addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('#drop-overlay').classList.add('hidden');
    uploadFiles([...e.dataTransfer.files]);
  });

  // Autocompletar menções ao digitar "@".
  let ac = null; // { items, index, start }
  function updateAutocomplete() {
    const input = $('#chat-input');
    const before = input.value.slice(0, input.selectionStart);
    const slash = /^\/(\S*)$/.exec(before);
    if (slash) {
      const commands = dj.suggestions(slash[1]);
      if (!commands.length) return closeAutocomplete();
      ac = { items: commands, index: 0, start: 0, title: 'COMANDOS DO DJ' };
      return renderAutocomplete();
    }
    const dollar = !inDm() && /^\$(\S*)$/.exec(before);
    if (dollar) {
      const commands = mudae.suggestions(dollar[1]);
      if (!commands.length) return closeAutocomplete();
      ac = { items: commands, index: 0, start: 0, title: 'COMANDOS DO MUDAE' };
      return renderAutocomplete();
    }
    const m = /(^|\s)@([^\s@]{0,32})$/.exec(before);
    if (!m) return closeAutocomplete();
    const q = m[2].toLowerCase();
    const items = [];
    for (const mem of state.server.members) {
      if (mem.name.toLowerCase().includes(q) || (mem.username || '').toLowerCase().includes(q)) items.push({ insert: '@' + (mem.username || mem.name), label: mem.name, note: mem.nickname ? '@' + mem.username : '', color: nameColor(mem), member: mem });
    }
    for (const r of inDm() ? [] : state.server.roles.slice(1)) {
      if (r.name.toLowerCase().includes(q)) items.push({ insert: '@' + r.name, label: '@' + r.name, color: r.color, note: 'cargo' });
    }
    if (hasPerm('MENTION_EVERYONE') && !inDm()) {
      if ('everyone'.startsWith(q)) items.push({ insert: '@everyone', label: '@everyone', note: 'avisa todo mundo' });
      if ('here'.startsWith(q)) items.push({ insert: '@here', label: '@here', note: 'avisa todo mundo' });
    }
    items.sort((a, b) => Number(!a.label.toLowerCase().replace('@', '').startsWith(q)) - Number(!b.label.toLowerCase().replace('@', '').startsWith(q)));
    if (!items.length) return closeAutocomplete();
    ac = { items: items.slice(0, 8), index: 0, start: before.length - m[2].length - 1 };
    renderAutocomplete();
  }

  function renderAutocomplete() {
    const box = $('#autocomplete');
    box.classList.remove('hidden');
    box.replaceChildren(el('div', { class: 'menu-section', textContent: ac.title || 'MEMBROS E CARGOS' }), ...ac.items.map((item, i) => el('button', {
      type: 'button',
      class: 'ac-item' + (i === ac.index ? ' active' : ''),
      onmousedown: (e) => { e.preventDefault(); applyAutocomplete(item); },
    }, item.member ? avatar(item.member, 'small') : el('span', { class: 'ac-at' }, Icon(item.icon || (item.command ? 'disc' : 'at'), 18)),
    el('span', { style: { color: item.color || '' }, textContent: item.label }),
    item.hint ? el('span', { class: 'ac-hint', textContent: item.hint }) : null,
    item.note ? el('span', { class: 'muted-text', textContent: item.note }) : null)));
  }

  function closeAutocomplete() {
    ac = null;
    $('#autocomplete').classList.add('hidden');
  }

  function applyAutocomplete(item) {
    const input = $('#chat-input');
    const end = input.selectionStart;
    input.value = input.value.slice(0, ac.start) + item.insert + ' ' + input.value.slice(end);
    const pos = ac.start + item.insert.length + 1;
    input.setSelectionRange(pos, pos);
    closeAutocomplete();
    input.focus();
  }

  $('#chat-input').addEventListener('keydown', (e) => {
    if (ac) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        ac.index = (ac.index + (e.key === 'ArrowDown' ? 1 : -1) + ac.items.length) % ac.items.length;
        return renderAutocomplete();
      }
      // Com o comando do Mudae já inteiro na caixa ("$w", "$dk") e sem nada a completar, o Enter envia direto;
      // o Tab continua completando.
      const item = ac.items[ac.index];
      const whole = e.key === 'Enter' && item?.command && item.args === false && e.target.value.trim().toLowerCase() === item.insert;
      if (whole) closeAutocomplete();
      else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        return applyAutocomplete(item);
      }
      if (e.key === 'Escape') return closeAutocomplete();
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      return sendMessage();
    }
    if (e.key === 'Escape' && state.replyTo) {
      state.replyTo = null;
      renderComposer();
      renderMessages();
    }
    // Seta para cima edita a última mensagem, como no Discord.
    if (e.key === 'ArrowUp' && !e.target.value && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const mine = (state.messages[state.textChannel] || []).filter((m) => m.authorId === state.me.accountId);
      if (!mine.length) return;
      e.preventDefault();
      state.editing = mine[mine.length - 1].id;
      renderMessages();
    }
  });

  let lastTyping = 0;
  $('#chat-input').addEventListener('input', () => {
    autoresize();
    updateAutocomplete();
    if (Date.now() - lastTyping > 2000 && $('#chat-input').value) {
      lastTyping = Date.now();
      socket.emit('typing', { channel: state.textChannel });
    }
  });
  $('#chat-input').addEventListener('blur', () => setTimeout(closeAutocomplete, 100));

  // O chat da chamada muda de largura; rascunho e placeholder acompanham o espaço disponível.
  let composerWidth = 0;
  new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width;
    if (width === composerWidth) return;
    composerWidth = width;
    if (width) autoresize();
  }).observe($('#chat-input'));

  // ---------------- seletor de emoji ----------------
  const emojiPicker = window.EmojiPicker({ el, Icon, root: $('#emoji-picker'), getCustom: () => state.server?.emojis || [] });
  function openEmojiPicker(anchor, onPick) {
    if (emojiPicker.isOpen() && emojiPicker.anchor === anchor) return emojiPicker.close();
    emojiPicker.anchor = anchor;
    emojiPicker.open(anchor, onPick);
  }
  // Reação com emoji do servidor (<:nome:id>) vira imagem; as outras ficam como texto.
  const reactionGlyph = (key) => {
    const m = /^<:(\w+):([0-9a-f]{16})>$/.exec(key);
    if (!m) return key;
    const img = el('img', { class: 'custom-emoji', src: '/emojis/' + m[2], alt: ':' + m[1] + ':', draggable: false });
    img.onerror = () => img.replaceWith(':' + m[1] + ':');
    return img;
  };

  // ---------------- não lidas e notificações ----------------
  const isViewing = (channel) => chatShown() && state.textChannel === channel && document.visibilityState === 'visible' && document.hasFocus();

  function markRead(channel) {
    if (!channel) return;
    if (state.unread[channel] && socket.connected) {
      delete state.unread[channel];
      renderChannels();
      renderHomeNav();
      updateTitle();
    }
    socket.emit('chat:read', { channel }, () => {});
  }

  window.addEventListener('focus', () => { if (state.me && chatShown()) markRead(state.textChannel); });
  document.addEventListener('visibilitychange', () => {
    if (state.me && document.visibilityState === 'visible' && chatShown()) markRead(state.textChannel);
  });

  function notify(msg, channel) {
    if (!state.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    const author = (isDm(channel) ? person(msg.authorId) : serverMember(msg.authorId) || person(msg.authorId))?.name || 'Alguém';
    const n = new Notification(isDm(channel) ? `${author} (mensagem direta)` : `${author} em ${channelById(channel)?.type === 'voice' ? '' : '#'}${channelById(channel)?.name || ''}`, {
      body: Format.plain(msg.text, fmtCtx).slice(0, 200) || (msg.poll ? polls.preview(msg) : msg.gif ? 'GIF' : msg.voice ? '🎤 Mensagem de áudio' : '📎 Anexo'),
      tag: channel,
      silent: true,
    });
    n.onclick = () => {
      window.focus();
      window.resenhexDesktop?.focus();
      openChat(channel);
      n.close();
    };
  }

  $('#notify-enable').onclick = async () => {
    const result = await Notification.requestPermission();
    state.notify = result === 'granted';
    localStorage.setItem('notify', state.notify);
    $('#notify-banner').classList.add('hidden');
    if (state.notify) toast('Notificações ativadas!', 'info');
  };
  $('#notify-dismiss').onclick = () => {
    localStorage.setItem('notifyDismissed', '1');
    $('#notify-banner').classList.add('hidden');
  };

  // ---------------- chat (eventos) ----------------
  socket.on('chat:message', ({ channel, msg, author }) => {
    if (author) state.messageAuthors.set(author.id, author);
    if (msg.bot) mudae.sync(msg.ts);
    if (msg.bot) queueMicrotask(() => salon.onMessage(channel, msg));
    state.messages[channel]?.push(msg);
    if (msg.poll) polls.onMessage(channel, msg);
    if (msg.authorId !== state.me?.accountId) {
      if (isViewing(channel)) markRead(channel);
      else {
        const u = (state.unread[channel] ||= { unread: true, mentions: 0 });
        const direct = mentionsMe(msg);
        if (direct) u.mentions++;
        // "Não perturbe" conta a menção, mas não toca som nem mostra aviso.
        if (!msg.call && state.presence !== 'dnd') {
          if (direct || !msg.bot) NotifySounds.message(direct);
          if (direct) notify(msg, channel);
        }
        renderChannels();
        renderHomeNav();
        updateTitle();
      }
    }
    // A conversa que acabou de receber mensagem sobe para o topo da lista.
    const dm = isDm(channel) && state.social.dms.find((d) => d.id === channel);
    if (dm) {
      dm.last = msg.ts;
      state.social.dms.sort((a, b) => b.last - a.last);
      renderHomeNav();
    }
    if (channel === state.textChannel && msg.call) renderMain();
    else if (channel === state.textChannel) renderMessages(msg.authorId === state.me?.accountId || msg.by === state.me?.accountId);
  });

  socket.on('chat:update', ({ channel, msg }) => {
    const list = state.messages[channel];
    const i = list ? list.findIndex((m) => m.id === msg.id) : -1;
    if (i >= 0) list[i] = msg;
    if (msg.poll) polls.onUpdate(channel, msg);
    if (channel === state.textChannel) msg.call ? renderMain() : renderMessages();
    if (msg.bot) salon.onUpdate(channel, msg);
  });

  socket.on('chat:delete', ({ channel, id }) => {
    polls.onDelete(channel, id);
    if (state.messages[channel]) state.messages[channel] = state.messages[channel].filter((m) => m.id !== id);
    if (state.replyTo?.id === id) {
      state.replyTo = null;
      renderComposer();
    }
    if (channel === state.textChannel) renderMessages();
  });

  const typers = new Map();
  socket.on('typing', ({ channel, name }) => {
    typers.set(name, { channel, until: Date.now() + 3000 });
    renderTyping();
    setTimeout(renderTyping, 3100);
  });
  function renderTyping() {
    const now = Date.now();
    const names = [...typers].filter(([, t]) => t.until > now && t.channel === state.textChannel).map(([n]) => n);
    const box = $('#typing');
    if (!names.length) { box.replaceChildren(); return; }
    // Os três pontinhos só existem enquanto alguém digita (a animação infinita vai embora junto com eles).
    let text = box.querySelector('.typing-text');
    if (!text) box.replaceChildren(el('span', { class: 'typing-dots', ariaHidden: 'true' }, el('i'), el('i'), el('i')), text = el('span', { class: 'typing-text' }));
    text.textContent = names.join(', ') + (names.length > 1 ? ' estão' : ' está') + ' digitando…';
  }

  // Palco de voz: telas em grade ou uma em destaque, com miniaturas em uma faixa horizontal.
  $('#stage-grid').onclick = () => {
    state.pinned = null;
    state.stageGrid = true;
    renderStage();
  };
  $('#stage-focus').onclick = () => {
    const screens = [...$('#stage').querySelectorAll('.tile.screen')];
    const tile = screens.find((t) => t.dataset.sid !== state.me.sid && isWatching(t.dataset.sid)) || screens[0];
    if (tile) togglePin(tile.dataset.key, true);
  };
  // Chamada privada em cima do chat: botão de tela cheia (ou de voltar ao chat) na barra da chamada.
  function renderDmCallSize() {
    const dm = !!callInfo()?.dm;
    const full = state.view === 'voice';
    const button = $('#sc-chat');
    button.classList.toggle('hidden', !dm);
    $('#sc-music').classList.toggle('hidden', dm); // sem DJ no privado
    if (!dm) return;
    setControlIcon(button, full ? 'message' : 'maximize', 22);
    button.dataset.tip = full ? 'Voltar ao chat' : 'Ampliar a chamada';
    button.setAttribute('aria-label', button.dataset.tip);
    refreshTip(button);
  }
  $('#sc-chat').onclick = () => {
    if (!isDm(state.voiceChannel)) return;
    if (state.view === 'voice') openDm(state.voiceChannel);
    else { state.view = 'voice'; render(); }
  };

  // Divisor entre a chamada e o chat: arrastar (ou setas, com foco) muda a altura, guardada no navegador.
  const DM_CALL_MIN = 200;
  function setDmCallHeight(px, persist = false) {
    const room = $('#main').clientHeight - 60 - 220; // cabeçalho e um mínimo de chat embaixo
    const height = Math.round(Math.max(DM_CALL_MIN, Math.min(px, Math.max(DM_CALL_MIN, room))));
    $('#main').style.setProperty('--dm-call-h', height + 'px');
    $('#dm-call-resizer').setAttribute('aria-valuenow', String(height));
    if (persist) try { localStorage.setItem('dmCallHeight', String(height)); } catch { /* sem armazenamento */ }
    return height;
  }
  {
    let saved = NaN;
    try { saved = Number(localStorage.getItem('dmCallHeight')); } catch { /* sem armazenamento */ }
    if (saved >= DM_CALL_MIN) $('#main').style.setProperty('--dm-call-h', saved + 'px');
    const handle = $('#dm-call-resizer');
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      const top = $('#voice-view').getBoundingClientRect().top;
      const move = (ev) => setDmCallHeight(ev.clientY - top);
      const up = (ev) => {
        handle.removeEventListener('pointermove', move);
        handle.classList.remove('dragging');
        setDmCallHeight(ev.clientY - top, true);
        renderStage();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up, { once: true });
      handle.addEventListener('pointercancel', up, { once: true });
    });
    handle.addEventListener('keydown', (e) => {
      const step = { ArrowUp: -24, ArrowDown: 24 }[e.key];
      if (!step) return;
      e.preventDefault();
      setDmCallHeight($('#voice-view').getBoundingClientRect().height + step, true);
    });
  }

  // Efeito do modificador de voz que a pessoa está usando (o servidor só repassa o nome).
  function fxPreset(v) {
    return v.voiceFx && v.voiceFx !== 'none' && VoiceFx.valid(v.voiceFx) ? VoiceFx.PRESETS[v.voiceFx] : null;
  }

  function voiceFxIndicator(v) {
    const preset = fxPreset(v);
    if (!preset) return null;
    const label = 'Efeito de voz: ' + preset.label;
    return el('span', { class: 'voice-fx-indicator', tip: label, ariaLabel: label, role: 'img', textContent: 'FX' });
  }

  // A chegada: o bloco de quem entra cresce com a mola e um anel com o degradê da marca se abre (motion.css).
  // Quem entra na sala vê os blocos de quem já estava chegando em sequência.
  function arrive(tile, order) {
    const delay = Math.min(order, 6) * 40;
    tile.style.setProperty('--arrive-delay', delay + 'ms');
    tile.classList.add('tile-arrive');
    setTimeout(() => { tile.classList.remove('tile-arrive'); tile.style.removeProperty('--arrive-delay'); }, 1100 + delay);
  }

  function renderStage() {
    let arrivals = 0;
    const stage = $('#stage');
    const primary = $('#stage-primary');
    const strip = $('#stage-strip');
    const wanted = new Set();
    const settleTiles = Finish.reflow(stage, JSON.stringify([state.voiceChannel, state.view, state.pinned, state.stageGrid, voiceEntries(state.voiceChannel).map((v) => [v.sid, !!v.sharing])]));

    for (const v of voiceEntries(state.voiceChannel)) {
      const m = callMember(v.accountId);
      if (!m) continue;
      const self = v.sid === state.me.sid;
      const remote = self ? state.local : state.peers.get(v.sid)?.remote || {};
      if (!v.sharing) state.hiddenStreams.delete(v.sid);
      if (v.sharing) {
        const key = 'screen-' + v.sid;
        wanted.add(key);
        let tile = stage.querySelector(`[data-key="${key}"]`);
        if (!tile) {
          tile = el('div', { class: 'tile screen', data: { key, sid: v.sid } }, el('video', { autoplay: true, playsInline: true }),
            el('div', { class: 'paused-overlay hidden' }, Icon('pause', 44), el('div', { class: 'paused-title', textContent: 'Transmissão pausada' }),
              el('div', { class: 'muted-text', textContent: 'A captura foi interrompida temporariamente. Restaure a fonte ou escolha outra tela.' })),
            el('div', { class: 'watch-overlay hidden' }),
            el('div', { class: 'stats' }), el('div', { class: 'stream-health' }), el('div', { class: 'label' }), el('div', { class: 'tile-controls' }));
          setupTile(tile);
          tile.oncontextmenu = (e) => { if (e.target.closest(FLOATING_MENUS)) e.preventDefault(); else openStreamMenu(tile, e); };
          primary.append(tile);
        }
        const hidden = !self && !isWatching(v.sid);
        const waiting = !hidden && !self && (!remote.screen || remote.screen.getVideoTracks()[0]?.muted);
        // Tela do próprio celular: a prévia mostraria a tela dentro dela mesma (espelho infinito). Como no
        // Discord, fica um aviso com o botão de parar.
        const phoneSelf = self && !!state.local.screen?.androidScreen;
        tile.querySelector('.paused-overlay').classList.toggle('hidden', !v.paused || hidden || phoneSelf);
        const watch = tile.querySelector('.watch-overlay');
        watch.classList.toggle('hidden', !hidden && !waiting && !phoneSelf);
        const watchState = phoneSelf ? (v.paused ? 'phone-paused' : 'phone') : hidden ? 'idle' : waiting ? 'loading' : 'playing';
        if (watch.dataset.state !== watchState) {
          watch.dataset.state = watchState;
          watch.replaceChildren();
          if (phoneSelf) watch.append(Icon(v.paused ? 'pause' : 'screen', 36),
            el('div', { class: 'paused-title', textContent: v.paused ? 'O app transmitido saiu da tela' : 'Você está transmitindo a tela do celular' }),
            el('div', { class: 'muted-text', textContent: v.paused ? 'A transmissão volta quando ele voltar.' : 'Quem está na call vê o que aparece na sua tela. Para parar, toque abaixo ou use a notificação.' }),
            el('button', { class: 'watch-btn', onclick: (e) => { e.stopPropagation(); stopVideo('screen'); } }, Icon('stop', 18), el('span', { textContent: 'Parar transmissão' })));
          else if (hidden || waiting) watch.append(hidden ? Icon('screen', 36) : el('span', { class: 'watch-spinner', ariaHidden: 'true' }),
            el('div', { class: 'paused-title', textContent: hidden ? 'Tela de ' + m.name : 'Conectando à transmissão…' }),
            el('div', { class: 'muted-text', textContent: hidden ? 'Entre para assistir e ouvir a tela compartilhada.' : 'A voz continua conectada. Você pode parar e tentar novamente.' }),
            // Nas miniaturas o botão diz só "Assistir"; o nome acessível é sempre o completo.
            el('button', { class: 'watch-btn', ariaLabel: hidden ? 'Assistir transmissão' : 'Parar de assistir', onclick: (e) => { e.stopPropagation(); setWatching(v.sid, hidden); } },
              ...(hidden ? [Icon('eye', 18), el('span', { class: 'wb-long', ariaHidden: 'true' }, 'Assistir transmissão'), el('span', { class: 'wb-short', ariaHidden: 'true' }, 'Assistir')] : ['Parar de assistir'])));
        }
        const video = tile.querySelector('video');
        const src = hidden || phoneSelf ? null : remote.screen || null;
        // Quem para de assistir continua vendo o último quadro até a próxima foto chegar, sem as medições
        // da transmissão (elas só são atualizadas enquanto se assiste).
        if (hidden && video.srcObject && !self) streamPreview.keep(v.sid, video);
        if (hidden) for (const info of tile.querySelectorAll('.stats, .stream-health')) if (info.textContent) info.textContent = '';
        streamPreview.paint(tile, v.sid, !self && (hidden || waiting));
        if (video.srcObject !== src) {
          video.srcObject = src;
          setSinkId(video);
          if (src) video.play().catch(() => { if (video.srcObject === src) mediaNotice('O navegador pausou a reprodução. Clique no vídeo para retomar.'); });
        }
        video.onclick = () => video.play().catch(() => {});
        // Como no bloco de cada pessoa: a etiqueta só é refeita quando o texto dela muda.
        const screenLabel = tile.querySelector('.label');
        const screenLabelText = self ? `Sua transmissão · ${SHARE_PRESETS[state.sharePreset].label}` : 'Tela de ' + m.name;
        const silent = self && !!ownStreamSound()?.muted;
        const screenLabelKey = JSON.stringify([!!v.paused, screenLabelText, silent]);
        if (screenLabel.dataset.key !== screenLabelKey) {
          screenLabel.dataset.key = screenLabelKey;
          screenLabel.replaceChildren(
            el('span', { class: 'live-pill' + (v.paused ? ' paused' : '') }, v.paused ? 'PAUSADO' : 'AO VIVO'),
            Icon('screen', 16), el('span', { class: 'label-name', textContent: screenLabelText }), ...(silent ? [el('span', { class: 'label-silent' }, Icon('volumeX', 16), 'Sem som')] : []));
          screenLabel.querySelector('.ico').style.color = '#fff';
        }
        tile.setAttribute('aria-label', self ? 'Destacar sua transmissão' : 'Destacar tela de ' + m.name);
        renderTileControls(tile, { kind: 'screen', self, sid: v.sid, accountId: m.id, hidden });
      }

      const key = 'user-' + v.sid;
      wanted.add(key);
      let tile = stage.querySelector(`[data-key="${key}"]`);
      if (!tile) {
        tile = el('div', {
          class: 'tile',
          data: { key, sid: v.sid },
          style: { '--tile': m.color },
          oncontextmenu: (e) => openMemberMenu(m.id, e),
        }, avatar(m, '', v.sid), el('video', { class: 'cam hidden' + (self ? ' mirror' : ''), autoplay: true, playsInline: true, muted: true }),
        el('div', { class: 'tile-badges' }), el('div', { class: 'tile-fx' }), el('div', { class: 'label' }), el('div', { class: 'tile-controls' }));
        setupTile(tile);
        primary.append(tile);
        arrive(tile, arrivals++);
      }
      const cam = tile.querySelector('video.cam');
      const camStream = v.camera ? remote.camera : null;
      if (cam.srcObject !== camStream) cam.srcObject = camStream;
      cam.classList.toggle('hidden', !camStream);
      setAvatarContents(tile.querySelector('.avatar'), m.avatarUrl, m.name, m.avatarCrop);
      Finish.light(tile, m.avatarUrl, m.color);
      tile.querySelector('.avatar').style.background = m.color;
      tile.querySelector('.avatar').classList.toggle('hidden', !!camStream);
      tile.classList.toggle('speaking', state.speaking.has(v.sid));
      const silenced = m.serverMuted || timedOut(m);
      const micOff = silenced || v.muted, deaf = m.serverDeafened || v.deafened;
      tile.style.setProperty('--tile', m.color);
      tile.classList.toggle('cam-on', !!camStream);
      tile.classList.toggle('mic-off', micOff);
      tile.classList.toggle('voice-fx-active', !!fxPreset(v));
      // Estado de cada pessoa em selos no canto: dá para ler mesmo nas miniaturas.
      const badge = (cls, label, content) => el('span', { class: 'tb ' + cls, tip: label, ariaLabel: label, role: 'img' }, content);
      const badges = [
        v.sharing ? badge('live', self ? 'Você está transmitindo a tela' : m.name + ' está transmitindo a tela', 'AO VIVO') : null,
        micOff ? badge('off', silenced ? 'Silenciado pelo servidor' : 'Microfone desligado', Icon('micOff', 14)) : null,
        deaf ? badge('off', m.serverDeafened ? 'Ensurdecido pelo servidor' : 'Som desligado', Icon('headphonesOff', 14)) : null,
      ].filter(Boolean);
      const badgeBox = tile.querySelector('.tile-badges');
      const badgeKey = JSON.stringify([v.sharing, micOff, silenced, deaf, v.voiceFx]);
      if (badgeBox.dataset.key !== badgeKey) {
        badgeBox.dataset.key = badgeKey;
        badgeBox.replaceChildren(...badges);
        tile.querySelector('.tile-fx').replaceChildren(...[voiceFxIndicator(v)].filter(Boolean));
      }
      const labelKey = JSON.stringify([m.name, self, !!camStream]);
      const label = tile.querySelector('.label');
      if (label.dataset.key !== labelKey) {
        label.dataset.key = labelKey;
        label.replaceChildren(...[
          el('span', { class: 'speak-bars', ariaHidden: 'true' }, el('i'), el('i'), el('i')),
          camStream ? el('span', { class: 'label-cam', tip: 'Câmera ligada' }, Icon('camera', 14)) : null,
          el('span', { class: 'label-name', textContent: m.name + (self ? ' (você)' : '') }),
        ].filter(Boolean));
      }
      tile.setAttribute('aria-description', [micOff ? 'microfone desligado' : '', deaf ? 'som desligado' : '', camStream ? 'câmera ligada' : '', v.sharing ? 'transmitindo a tela' : ''].filter(Boolean).join(', '));
      tile.setAttribute('aria-label', 'Destacar ' + m.name);
      renderTileControls(tile, { kind: 'user', self, sid: v.sid, accountId: m.id, camera: !!camStream });
    }
    const djTile = dj.stageTile(stage);
    if (djTile) wanted.add(djTile);
    const pendingTile = dmCall.pendingTile(stage, callInfo());
    if (pendingTile) wanted.add(pendingTile);
    renderDmCallSize();
    // Sozinho numa sala de servidor: em vez de um palco vazio, um convite para chamar a galera.
    const entries = voiceEntries(state.voiceChannel);
    const alone = !isDm(state.voiceChannel) && entries.length === 1 && entries[0].sid === state.me.sid && !entries[0].sharing && !djTile && !pendingTile;
    let aloneCard = $('#stage-alone');
    if (alone && !aloneCard) stage.append(aloneCard = stageAloneCard());
    else if (!alone) aloneCard?.remove();
    stage.toggleAttribute('data-alone', alone);

    for (const tile of stage.querySelectorAll('.tile')) {
      if (!wanted.has(tile.dataset.key)) tile.remove();
    }

    // Duas ou mais telas dividem o palco; nunca recebem destaque ao mesmo tempo.
    if (state.pinned && !wanted.has(state.pinned)) state.pinned = null;
    const tiles = [...wanted].map((key) => stage.querySelector(`[data-key="${key}"]`)).filter(Boolean);
    const screens = tiles.filter((t) => t.classList.contains('screen'));
    const focusKey = state.pinned || (!state.stageGrid && screens.length === 1 ? screens[0].dataset.key : null);
    const mainTiles = focusKey ? tiles.filter((t) => t.dataset.key === focusKey) : screens.length ? screens : tiles;
    const thumbnails = [...screens, ...tiles.filter((t) => !t.classList.contains('screen'))].filter((t) => !mainTiles.includes(t));
    const active = document.activeElement;
    const place = (parent, children) => children.forEach((tile, i) => {
      if (parent.children[i] !== tile) parent.insertBefore(tile, parent.children[i] || null);
    });
    place(primary, mainTiles);
    place(strip, thumbnails);
    if (active?.closest('.tile') && document.activeElement !== active && active.isConnected) active.focus({ preventScroll: true });
    strip.classList.toggle('hidden', !thumbnails.length);
    stage.dataset.layout = focusKey ? 'focus' : screens.length ? 'streams' : 'people';
    primary.style.setProperty('--stage-columns', screens.length > 4 ? 3 : Math.min(2, mainTiles.length) || 1);
    primary.style.setProperty('--stage-count', mainTiles.length || 1);
    $('#stage-toolbar').classList.toggle('hidden', !screens.length && !state.pinned);
    $('#stage-summary').textContent = screens.length ? `${screens.length} ${screens.length === 1 ? 'transmissão' : 'transmissões'}` : 'Participante em destaque';
    $('#stage-grid').setAttribute('aria-pressed', String(!focusKey));
    $('#stage-focus').setAttribute('aria-pressed', String(!!focusKey));
    $('#stage-focus').disabled = !screens.length;
    for (const t of tiles) {
      t.classList.toggle('pinned', t.dataset.key === state.pinned);
      t.classList.toggle('focus', t.dataset.key === focusKey);
      t.setAttribute('aria-pressed', String(t.dataset.key === focusKey));
    }
    // Zoom (stream-zoom.js) na tela em destaque ou em tela cheia, no computador.
    for (const t of tiles) {
      if (t.classList.contains('screen')) streamZoom.sync(t, !mobileStream.touch && !!t.querySelector('video').srcObject && (t.classList.contains('focus') || document.fullscreenElement === t));
    }
    applyAudio();
    syncViewerQuality();
    mobileStream.sync();
    renderCallFloat();
    settleTiles();
  }

  function stageAloneCard() {
    const action = (label, icon, onclick, cls = '') => el('button', { type: 'button', class: 'sa-btn ' + cls, onclick }, Icon(icon, 18), el('span', { textContent: label }));
    return el('div', { id: 'stage-alone', role: 'status' },
      el('div', { class: 'sa-icon', ariaHidden: 'true' }, Icon('users', 26)),
      el('strong', { textContent: 'Você é o primeiro aqui' }),
      el('p', { textContent: 'Chame a galera: com o convite, a pessoa entra no servidor e já encontra a sala.' }),
      el('div', { class: 'sa-actions' },
        action('Convidar pessoas', 'userPlus', () => copyInvite(), 'primary'),
        canVideo() && (navigator.mediaDevices?.getDisplayMedia || PHONE_SHARE) ? action('Compartilhar tela', 'screenShare', (e) => openShareMenu(e.currentTarget)) : null,
        action('Abrir o chat da sala', 'message', () => toggleVoiceChat(true), 'chat')));
  }

  // ---------------- controles dos blocos da chamada (estilo Discord) ----------------
  function setupTile(tile) {
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.addEventListener('keydown', (e) => {
      if (e.target !== tile || !['Enter', ' '].includes(e.key)) return;
      e.preventDefault();
      togglePin(tile.dataset.key);
    });
    // Clique fixa/solta; clique duplo abre em tela cheia.
    tile.addEventListener('click', (e) => {
      if (e.target.closest('.tile-controls, .watch-btn, .imm-bar, .sz-hud, .sz-mini, ' + FLOATING_MENUS)) return;
      if (streamZoom.consumeClick(tile)) return;
      if (mobileStream.handleTap(tile)) return;
      togglePin(tile.dataset.key);
    });
    tile.addEventListener('dblclick', (e) => {
      if (mobileStream.touch || e.target.closest('.tile-controls, .watch-btn, .sz-hud, .sz-mini, ' + FLOATING_MENUS)) return;
      // Na tela em destaque o clique duplo é do zoom; a tela cheia fica no botão e no menu.
      if (streamZoom.dblclick(tile, e)) return;
      togglePin(tile.dataset.key, true);
      toggleFullscreen(tile);
    });
  }

  function togglePin(key, forcePin = false) {
    state.pinned = forcePin || state.pinned !== key ? key : null;
    state.stageGrid = !state.pinned;
    renderStage();
  }

  function toggleFullscreen(tile) {
    // No celular, a tela compartilhada abre no modo imersivo (zoom por pinça, controles por toque).
    if (mobileStream.touch && tile.classList.contains('screen')) return mobileStream.isOpen() ? mobileStream.close() : mobileStream.open(tile);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else tile.requestFullscreen?.().catch(() => {});
  }

  async function togglePip(video) {
    try {
      if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      toast('Seu navegador não permitiu abrir em janela flutuante.');
    }
  }

  // Som de uma transmissão assistida. Ensurdecer cala a transmissão também, mas o botão de som dela a liga
  // de novo (só ela, as vozes seguem caladas) até a surdez acabar. Quem foi ensurdecido pelo servidor não liga.
  function streamSound(accountId) {
    if (callMe()?.serverDeafened) return { muted: true, locked: true, label: 'Ensurdecido pelo servidor' };
    const muted = state.streamMuted.has(accountId) || (state.deafened && !state.streamHeardDeaf.has(accountId));
    return { muted, label: !muted ? 'Silenciar transmissão' : state.deafened ? 'Ouvir a transmissão mesmo ensurdecido' : 'Ativar som da transmissão' };
  }

  function setStreamVolume(accountId, value) {
    state.streamVolume[accountId] = value;
    if (value > 0) {
      state.streamMuted.delete(accountId);
      if (state.deafened) state.streamHeardDeaf.add(accountId);
    }
    localStorage.setItem('streamVolume', JSON.stringify(state.streamVolume));
    localStorage.setItem('streamMuted', JSON.stringify([...state.streamMuted]));
    applyAudio();
  }

  function toggleStreamMute(accountId) {
    const sound = streamSound(accountId);
    if (sound.locked) return;
    if (sound.muted) {
      state.streamMuted.delete(accountId);
      if (state.deafened) state.streamHeardDeaf.add(accountId);
    } else if (state.deafened) state.streamHeardDeaf.delete(accountId);
    else state.streamMuted.add(accountId);
    localStorage.setItem('streamMuted', JSON.stringify([...state.streamMuted]));
    applyAudio();
    renderStage();
  }

  // Som da minha transmissão: calar aqui cala para todo mundo que assiste, sem parar a tela. null: ela foi sem som.
  function ownStreamSound() {
    if (!state.local.screen?.getAudioTracks().length) return null;
    const muted = state.shareMuted;
    return { muted, label: muted ? 'Ativar som da sua transmissão' : 'Silenciar sua transmissão', icon: muted ? 'volumeX' : 'volume' };
  }
  function toggleShareMute() {
    state.shareMuted = !state.shareMuted;
    applyAudio();
    renderStage();
  }

  // Botões que aparecem ao passar o mouse sobre um bloco.
  function renderTileControls(tile, o) {
    const pinned = state.pinned === tile.dataset.key;
    const sound = streamSound(o.accountId), muted = sound.muted;
    const vol = state.streamVolume[o.accountId] ?? 1;
    const mine = o.kind === 'screen' && o.self ? ownStreamSound() : null;
    const sig = JSON.stringify([o, pinned, sound, mine, !!document.fullscreenElement]);
    if (tile.dataset.ctl === sig) return;
    tile.dataset.ctl = sig;
    const box = tile.querySelector('.tile-controls');
    const btn = (label, icon, onclick, cls = '') => el('button', { class: 'tc-btn ' + cls, tip: label, ariaLabel: label, onclick: (e) => { e.stopPropagation(); onclick(e); } }, Icon(icon, 18));
    const video = o.kind === 'screen' ? tile.querySelector('video') : tile.querySelector('video.cam');
    const items = [];
    if (o.kind === 'screen' && !o.self && !o.hidden) {
      const slider = el('input', { type: 'range', class: 'tc-slider', min: 0, max: 100, value: Math.round((muted ? 0 : vol) * 100), ariaLabel: 'Volume da transmissão' });
      slider.oninput = (e) => { e.stopPropagation(); setStreamVolume(o.accountId, slider.value / 100); };
      slider.onclick = (e) => e.stopPropagation();
      items.push(el('div', { class: 'tc-volume' },
        btn(sound.label, muted ? 'volumeX' : 'volume', () => toggleStreamMute(o.accountId), 'tc-mute' + (muted ? ' off' : '') + (sound.locked ? ' locked' : '')), slider));
      slider.disabled = !!sound.locked;
    }
    if (o.kind === 'screen' && o.self) {
      if (mine) items.push(btn(mine.label, mine.icon, toggleShareMute, 'tc-mute' + (mine.muted ? ' off' : '')));
      items.push(btn('Qualidade / trocar tela', 'settings', (e) => openShareMenu(e.currentTarget), 'tc-quality'));
    }
    if (o.kind === 'screen' && !o.self && !o.hidden) {
      items.push(btn('Qualidade para assistir', 'settings', (e) => openWatchQualityMenu(o.sid, e.currentTarget), 'tc-quality'));
    }
    items.push(btn(pinned ? 'Desafixar' : 'Fixar', pinned ? 'pinOff' : 'pin', () => togglePin(tile.dataset.key), 'tc-pin' + (pinned ? ' active' : '')));
    if ((o.kind === 'screen' && !o.hidden) || o.camera) {
      if (document.pictureInPictureEnabled) items.push(btn('Abrir em janela flutuante', 'pip', () => togglePip(video), 'tc-pip'));
      items.push(btn(document.fullscreenElement ? 'Sair da tela cheia' : 'Tela cheia', document.fullscreenElement ? 'minimize' : 'maximize', () => toggleFullscreen(tile), 'tc-full'));
    }
    if (o.kind === 'screen' && !o.self && !o.hidden) {
      items.push(btn('Parar de assistir', 'eyeOff', () => { setWatching(o.sid, false); }, 'tc-stop'));
    }
    box.replaceChildren(...items);
  }
  document.addEventListener('fullscreenchange', () => { if (state.view === 'voice') renderStage(); });

  // Clique direito numa transmissão: as mesmas opções num menu.
  function openStreamMenu(tile, e) {
    e.preventDefault();
    e.stopPropagation();
    const v = voiceEntry(tile.dataset.sid);
    const m = v && member(v.accountId);
    if (!m) return;
    const self = v.sid === state.me.sid;
    const hidden = !self && !isWatching(v.sid);
    const pinned = state.pinned === tile.dataset.key;
    const menu = $('#context-menu');
    const items = [el('div', { class: 'menu-section as-is', textContent: self ? 'Sua transmissão' : 'Transmissão de ' + m.name })];
    if (!self && !hidden) {
      const sound = streamSound(m.id);
      const vol = Math.round((sound.muted ? 0 : state.streamVolume[m.id] ?? 1) * 100);
      const label = el('span', { textContent: `Volume da transmissão: ${vol}%` });
      const range = el('input', { type: 'range', min: 0, max: 100, value: vol });
      range.oninput = () => {
        label.textContent = `Volume da transmissão: ${range.value}%`;
        setStreamVolume(m.id, range.value / 100);
        tile.dataset.ctl = '';
        renderStage();
      };
      range.disabled = !!sound.locked;
      items.push(el('div', { class: 'menu-range' }, label, range));
      if (!sound.locked) items.push(menuItem(sound.label, sound.muted ? 'volume' : 'volumeX', () => toggleStreamMute(m.id)));
      items.push(menuItem('Qualidade para assistir', 'settings', () => openWatchQualityMenu(v.sid, tile)));
    }
    const mine = self && ownStreamSound();
    if (mine) items.push(menuItem(mine.label, mine.muted ? 'volume' : 'volumeX', toggleShareMute));
    items.push(menuItem(pinned ? 'Desafixar' : 'Fixar', pinned ? 'pinOff' : 'pin', () => togglePin(tile.dataset.key)));
    if (!hidden) {
      if (document.pictureInPictureEnabled) items.push(menuItem('Abrir em janela flutuante', 'pip', () => togglePip(tile.querySelector('video'))));
      items.push(menuItem('Tela cheia', 'maximize', () => toggleFullscreen(tile)));
    }
    if (!self) {
      items.push(el('div', { class: 'menu-sep' }), hidden
        ? menuItem('Assistir transmissão', 'eye', () => { setWatching(v.sid, true); })
        : menuItem('Parar de assistir', 'eyeOff', () => { setWatching(v.sid, false); }, 'danger'));
    }
    menu.replaceChildren(...items);
    showMenuAt(e.clientX, e.clientY);
  }

  // Troca o ícone só quando ele muda: a animação de ligar/desligar (motion.css) toca uma vez por
  // clique, e não a cada nova renderização.
  function setControlIcon(button, name, size = 20, label = '') {
    const key = `${name}:${size}:${label}`;
    if (button.dataset.iconKey === key) return;
    const svg = Icon(name, size);
    if (button.dataset.iconKey) svg.classList.add('ico-swap');
    button.dataset.iconKey = key;
    button.replaceChildren(svg, label);
  }

  // ---------------- Cartão flutuante da chamada (celular) ----------------
  // Como no Discord do celular: fora da tela da chamada aparece um cartão com a sala, quem está nela e os
  // botões de microfone, fone e desligar. Dá para arrastar ou arremessar até qualquer canto (fica lembrado)
  // e, arrastando até o X que aparece embaixo, escondê-lo sem sair da chamada. Um toque no cartão abre a
  // chamada, crescendo até ela. Só aparece no layout de celular (call-float.css). No app do Android, o mesmo
  // cartão vira a janelinha por cima dos outros apps (html.android-pip), com quem fala em destaque.
  const CALL_FLOAT_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  let callFloat = null;
  let callFloatBin = null;
  let callFloatControls = { micOff: false, forcedMute: false, deaf: false, serverDeaf: false };
  let callFloatHiddenIn = null; // chamada em que a pessoa escondeu o cartão; ele volta depois de abrir a chamada
  let heldCallName = ''; // sala da chamada guardada durante uma queda da conexão: o cartão mostra "Reconectando…"
  const callFloatSpoke = new Map(); // sid -> última vez que falou: quem fica em destaque
  let callFloatFeature = { sid: '', at: 0 };
  let callFloatMenuTimer = 0; // os botões por cima do cartão somem sozinhos
  let callFloatShown = ''; // sid da transmissão que o cartão mostrava: se ela acabar, passa para a próxima
  const callFloatAutoWatch = new Set(); // telas que as setas começaram a assistir: param ao trocar de novo
  const inAndroidPip = () => document.documentElement.classList.contains('android-pip');

  function callFloatCorner() {
    try { const saved = localStorage.getItem('callFloatCorner'); if (CALL_FLOAT_CORNERS.includes(saved)) return saved; } catch {}
    return 'top-right';
  }

  function buildCallFloat() {
    // O poster transparente evita o botão de play cinza que o WebView do Android desenha enquanto o vídeo
    // muda de tamanho (a janelinha mudando de formato, por exemplo).
    const video = el('video', { autoplay: true, playsInline: true, muted: true, disablePictureInPicture: true,
      poster: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' });
    video.muted = true; // o som da transmissão já toca pelo bloco dela na chamada
    video.addEventListener('resize', () => { syncAndroidPip(); renderCallFloat(); }); // o cartão e a janelinha acompanham o formato da tela
    // Um toque mostra os botões por cima (como a janelinha do Android); voltar à chamada fica no meio deles.
    const open = el('button', { type: 'button', class: 'cf-open', onclick: () => showCallFloatMenu() },
      el('span', { class: 'cf-screen hidden' }, video,
        el('span', { class: 'cf-loading', ariaHidden: 'true' }, el('span', { class: 'cf-spinner big' })),
        el('span', { class: 'cf-live live-pill' }, 'AO VIVO'),
        el('span', { class: 'cf-screen-name' }),
        el('span', { class: 'cf-talker', ariaHidden: 'true' })),
      el('span', { class: 'cf-head' },
        el('span', { class: 'cf-dot', ariaHidden: 'true' }),
        el('span', { class: 'cf-name' }),
        el('time', { class: 'call-time', data: { callTime: '' } }),
        el('span', { class: 'cf-held-label', textContent: 'Reconectando…' })),
      el('span', { class: 'cf-feature' }, el('span', { class: 'cf-feature-face' }), el('span', { class: 'cf-feature-name' })),
      el('span', { class: 'cf-people' }),
      el('span', { class: 'cf-status' }),
      el('span', { class: 'cf-self hidden', ariaHidden: 'true' }));
    const menuButton = (cls, label, icon, action) => el('button', { type: 'button', class: cls, ariaLabel: label, tabIndex: -1,
      onclick: (e) => { e.stopPropagation(); action(); } }, icon ? Icon(icon, cls.includes('expand') ? 26 : 20) : null);
    const mic = menuButton('cf-btn cf-mic', 'Silenciar', null, () => { $('#btn-mute').click(); showCallFloatMenu(true); });
    const deaf = menuButton('cf-btn cf-deaf', 'Ensurdecer', null, () => { $('#btn-deafen').click(); showCallFloatMenu(true); });
    const leave = menuButton('cf-btn cf-leave', 'Desconectar', 'phone', () => { hideCallFloatMenu(); leaveCall(); });
    // Tocar fora dos botões (no escuro) esconde os botões de novo.
    const menu = el('div', { class: 'cf-menu', onclick: (e) => { if (e.target === e.currentTarget) hideCallFloatMenu(); } },
      menuButton('cf-menu-expand', 'Voltar à chamada', 'maximize', () => { hideCallFloatMenu(); openCallFromFloat(); }),
      menuButton('cf-menu-close', 'Esconder o cartão (a chamada continua)', 'x', () => { hideCallFloatMenu(); dismissCallFloat(node); }),
      menuButton('cf-menu-prev', 'Transmissão anterior', 'chevronLeft', () => { switchCallFloatStream(-1); showCallFloatMenu(true); }),
      menuButton('cf-menu-next', 'Próxima transmissão', 'chevronRight', () => { switchCallFloatStream(1); showCallFloatMenu(true); }),
      el('div', { class: 'cf-menu-actions' }, mic, deaf, leave));
    // Enquete aberta na sala: um selo no cartão; tocar nele abre a chamada, onde está o cartão da enquete.
    const pollBadge = el('button', { type: 'button', class: 'cf-poll hidden', onclick: (e) => { e.stopPropagation(); hideCallFloatMenu(); openCallFromFloat(); } },
      Icon('poll', 13), el('span', {}));
    const node = el('div', { id: 'call-float', class: 'hidden', role: 'group', ariaLabel: 'Chamada em andamento', data: { corner: callFloatCorner() } },
      open, pollBadge, menu);
    document.body.append(node);
    dragCallFloat(node);
    // Nos cantos de baixo, o cartão acompanha a altura da caixa de mensagem (texto longo, resposta, anexo).
    const follow = () => placeCallFloat(node);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(follow).observe($('#composer'));
    addEventListener('resize', follow);
    return node;
  }

  // Os botões por cima do cartão: aparecem com um toque e somem sozinhos depois de 3 s sem mexer (como no
  // Android). Mexer num botão conta o tempo de novo.
  function showCallFloatMenu(keep = false) {
    if (!callFloat || inAndroidPip()) return;
    if (!keep && callFloat.classList.contains('menu-open')) { hideCallFloatMenu(); return; }
    callFloat.classList.add('menu-open');
    callFloat.querySelectorAll('.cf-menu button').forEach((b) => { b.tabIndex = 0; });
    clearTimeout(callFloatMenuTimer);
    callFloatMenuTimer = setTimeout(() => {
      // Andando pelos botões com o teclado, eles ficam.
      if (callFloat?.querySelector('.cf-menu').contains(document.activeElement) && document.activeElement.matches(':focus-visible')) return showCallFloatMenu(true);
      hideCallFloatMenu();
    }, 3000);
  }
  function hideCallFloatMenu() {
    clearTimeout(callFloatMenuTimer);
    if (!callFloat?.classList.contains('menu-open')) return;
    const hadFocus = callFloat.querySelector('.cf-menu').contains(document.activeElement);
    callFloat.classList.remove('menu-open');
    callFloat.querySelectorAll('.cf-menu button').forEach((b) => { b.tabIndex = -1; });
    if (hadFocus) callFloat.querySelector('.cf-open').focus({ preventScroll: true });
  }

  // As transmissões da chamada que dá para ver no cartão (as de todo mundo, menos a sua).
  const callFloatStreams = () => voiceEntries(state.voiceChannel).filter((v) => v.sharing && v.sid !== state.me.sid && callMember(v.accountId));

  // As setas: passa para a transmissão anterior ou a próxima (começa a assistir, se preciso) e fixa ela, para a
  // chamada abrir nela também.
  function switchCallFloatStream(step) {
    const list = callFloatStreams();
    if (!list.length) return;
    const pinned = state.pinned?.startsWith('screen-') ? state.pinned.slice('screen-'.length) : '';
    const current = list.findIndex((v) => v.sid === (callFloatShown || pinned));
    const next = list[current < 0 ? (step > 0 ? 0 : list.length - 1) : (current + step + list.length) % list.length];
    if (!isWatching(next.sid)) { setWatching(next.sid, true); callFloatAutoWatch.add(next.sid); }
    // A tela que as próprias setas abriram para de chegar (economiza a internet do celular); a que a pessoa
    // escolheu assistir na chamada continua.
    const previous = callFloatShown || pinned;
    if (previous && previous !== next.sid && callFloatAutoWatch.delete(previous) && isWatching(previous)) setWatching(previous, false);
    state.pinned = 'screen-' + next.sid;
    state.stageGrid = false;
    callFloatShown = next.sid;
    renderCallFloat();
    if (state.view === 'voice') renderStage();
    const name = callFloat?.querySelector('.cf-screen-name');
    if (name) { name.classList.remove('switched'); void name.offsetWidth; name.classList.add('switched'); }
  }

  function placeCallFloat(node) {
    const composer = $('#composer');
    const rect = composer?.getClientRects().length ? composer.getBoundingClientRect() : null;
    node.style.setProperty('--cf-bottom', rect && rect.height ? Math.max(0, Math.round(innerHeight - rect.top)) + 'px' : '0px');
  }

  const reducedMotion = () => document.documentElement.dataset.reduceMotion === 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Tocar no cartão abre a chamada, e o cartão cresce até virar a tela dela (como no Discord). Sem a API de
  // transição do navegador, ou com menos movimento pedido, a troca é direta.
  function openCallFromFloat() {
    closePanels();
    callFloatAutoWatch.clear(); // na chamada aberta, o que está sendo assistido passa a ser escolha da pessoa
    const voiceView = $('#voice-view');
    if (!document.startViewTransition || reducedMotion() || !callFloat || inAndroidPip()) { returnToCall(); return; }
    callFloat.style.viewTransitionName = 'call-float';
    document.documentElement.classList.add('cf-expanding');
    const transition = document.startViewTransition(async () => {
      callFloat.style.viewTransitionName = '';
      await returnToCall();
      if (!voiceView.classList.contains('hidden')) voiceView.style.viewTransitionName = 'call-float';
    });
    transition.finished.finally(() => {
      voiceView.style.viewTransitionName = '';
      document.documentElement.classList.remove('cf-expanding');
    });
  }

  // O X que aparece embaixo enquanto o cartão é arrastado: soltar em cima dele esconde o cartão.
  function callFloatTarget() {
    callFloatBin ||= document.body.appendChild(el('div', { id: 'call-float-bin', ariaHidden: 'true' },
      el('span', { class: 'cfb-ring' }, Icon('x', 22))));
    return callFloatBin;
  }
  function dropCallFloatTarget() {
    const bin = callFloatBin;
    callFloatBin = null;
    if (bin) Motion.leave(bin);
  }

  // Arrastar: o cartão segue o dedo e, ao soltar, desliza até o canto para onde foi jogado (a velocidade do
  // gesto conta, não só o ponto onde o dedo saiu). Solto em cima do X, some. Um arrasto não vira toque.
  function dragCallFloat(node) {
    let start = null, moved = false, over = false, samples = [];
    const binCenter = () => {
      const r = callFloatTarget().querySelector('.cfb-ring').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };
    node.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || inAndroidPip()) return;
      start = { x: e.clientX, y: e.clientY, id: e.pointerId };
      moved = false;
      over = false;
      samples = [{ x: e.clientX, y: e.clientY, t: e.timeStamp }];
    });
    node.addEventListener('pointermove', (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      if (!moved) {
        moved = true;
        node.setPointerCapture?.(e.pointerId);
        node.classList.add('dragging');
        hideCallFloatMenu();
        callFloatTarget();
      }
      samples.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
      while (samples.length > 2 && e.timeStamp - samples[0].t > 100) samples.shift();
      // Perto do X (pelo dedo, com folga para não piscar na borda): ele cresce e fica vermelho, e o cartão encolhe
      // e gruda logo acima dele, sem cobri-lo (com um toque de vibração). Longe, o cartão segue o dedo.
      const bin = binCenter();
      const dist = Math.hypot(e.clientX - bin.x, e.clientY - bin.y);
      const near = over ? dist < 132 : dist < 104;
      if (near !== over) {
        over = near;
        callFloatBin.classList.toggle('active', near);
        node.classList.toggle('over-bin', near);
        if (near) navigator.vibrate?.(12);
      }
      // O deslocamento vai em translate (e não em transform): assim o encolher do scale não tira o cartão do lugar.
      if (near) {
        const cx = node.offsetLeft + node.offsetWidth / 2, cy = node.offsetTop + node.offsetHeight / 2;
        node.style.translate = `${bin.x - cx}px ${bin.y - 44 - node.offsetHeight * .3 - cy}px`;
      } else node.style.translate = `${dx}px ${dy}px`;
    });
    const end = (e) => {
      if (!start || e.pointerId !== start.id) return;
      start = null;
      if (!moved) return;
      const bin = callFloatBin ? binCenter() : null;
      dropCallFloatTarget();
      node.classList.remove('dragging');
      if (over && bin) { dismissCallFloat(node, bin); return; }
      node.classList.remove('over-bin');
      const before = node.getBoundingClientRect();
      // Para onde o gesto apontava: o centro do cartão mais um quarto de segundo na velocidade do dedo.
      const first = samples[0], last = samples.at(-1);
      const dt = Math.max(16, last.t - first.t);
      const vx = e.type === 'pointercancel' ? 0 : (last.x - first.x) / dt, vy = e.type === 'pointercancel' ? 0 : (last.y - first.y) / dt;
      const cx = before.left + before.width / 2 + vx * 250, cy = before.top + before.height / 2 + vy * 250;
      const corner = `${cy < innerHeight / 2 ? 'top' : 'bottom'}-${cx < innerWidth / 2 ? 'left' : 'right'}`;
      try { localStorage.setItem('callFloatCorner', corner); } catch {}
      node.style.translate = '';
      node.dataset.corner = corner;
      // Sai de onde o dedo soltou e desliza até o canto, com um leve passo além se foi arremessado.
      const after = node.getBoundingClientRect();
      node.animate?.([{ translate: `${before.left - after.left}px ${before.top - after.top}px` }, { translate: '0px 0px' }],
        { duration: reducedMotion() ? 0 : 320, easing: 'cubic-bezier(.2, .9, .3, 1.15)' });
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
    // O toque que terminou um arrasto não aperta botão nenhum.
    node.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
  }

  // Esconde o cartão até a pessoa abrir a chamada de novo: ele afunda no X. A chamada continua.
  function dismissCallFloat(node, bin = null) {
    callFloatHiddenIn = state.voiceChannel || callTarget;
    hideCallFloatMenu();
    // Pelo X dos botões (sem o X do arrasto): o cartão só encolhe e some onde está.
    bin ||= { x: node.offsetLeft + node.offsetWidth / 2, y: node.offsetTop + node.offsetHeight / 2 };
    const done = () => {
      node.classList.remove('over-bin');
      node.style.translate = '';
      renderCallFloat();
    };
    // Do lugar em que está (arrastado e encolhido) até o centro do X, sem as transformações do arrasto.
    const tx = bin.x - (node.offsetLeft + node.offsetWidth / 2), ty = bin.y - (node.offsetTop + node.offsetHeight / 2);
    const fly = reducedMotion() ? null : node.animate?.([
      { translate: node.style.translate || '0px 0px', scale: getComputedStyle(node).scale, opacity: 1 },
      { translate: `${tx}px ${ty}px`, scale: '.2', opacity: 0 },
    ], { duration: 200, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' });
    if (fly) fly.finished.then(() => { done(); fly.cancel(); }, done);
    else done();
    let told = false;
    try { told = localStorage.getItem('callFloatHideTip') === '1'; localStorage.setItem('callFloatHideTip', '1'); } catch {}
    if (!told) toast('A chamada continua. Para voltar a ela, toque no botão verde lá em cima.', 'info');
  }

  // Quem aparece em destaque na janelinha: quem falou por último entre os outros. Fica pelo menos 1,5 s, para
  // não pular de um para outro numa conversa rápida; sem ninguém falando ainda, o primeiro da sala; sozinho, você.
  function callFloatFeatured(entries) {
    const others = entries.filter((v) => v.sid !== state.me.sid);
    if (!others.length) return entries[0] || null;
    const now = performance.now();
    for (const v of others) if (state.speaking.has(v.sid)) callFloatSpoke.set(v.sid, now);
    const latest = others.filter((v) => callFloatSpoke.has(v.sid)).sort((a, b) => callFloatSpoke.get(b.sid) - callFloatSpoke.get(a.sid))[0];
    let pick = others.find((v) => v.sid === callFloatFeature.sid);
    if (!pick || (latest && latest !== pick && !state.speaking.has(pick.sid) && now - callFloatFeature.at >= 1500)) pick = latest || pick || others[0];
    if (pick.sid !== callFloatFeature.sid) callFloatFeature = { sid: pick.sid, at: now };
    return pick;
  }

  // Microfone ou fone desligado de alguém da chamada: o do servidor (vermelho) vale mais que o da pessoa.
  function callFloatFlag(v, m) {
    if (m.serverDeafened) return { icon: 'headphonesOff', server: true, label: 'ensurdecido pelo servidor' };
    if (v.deafened) return { icon: 'headphonesOff', server: false, label: 'ensurdecido' };
    if (m.serverMuted || timedOut(m)) return { icon: 'micOff', server: true, label: 'silenciado pelo servidor' };
    if (v.muted) return { icon: 'micOff', server: false, label: 'silenciado' };
    return null;
  }

  function callFloatFace(v, m, cls = '') {
    const flag = callFloatFlag(v, m);
    const node = avatar(m, cls, v.sid);
    node.classList.toggle('speaking', state.speaking.has(v.sid));
    return el('span', { class: 'cf-face' }, node,
      ...(flag ? [el('span', { class: 'cf-flag' + (flag.server ? ' server' : '') }, Icon(flag.icon, 10))] : []));
  }

  // O cartão da enquete por cima da chamada (poll.js monta; aqui só entra no lugar).
  function renderCallPoll() {
    const view = $('#voice-view');
    const next = polls.callCard();
    const old = $('#call-poll:not(.leaving)');
    if (!next) { if (old) Motion.leave(old); return; }
    if (!old) { view.append(next); return; }
    // Quem votou pelo teclado continua no mesmo botão depois da contagem nova.
    const focused = old.contains(document.activeElement) ? [...old.querySelectorAll('button')].indexOf(document.activeElement) : -1;
    old.replaceWith(next);
    if (focused >= 0) next.querySelectorAll('button')[focused]?.focus({ preventScroll: true });
  }

  function renderCallFloat() {
    if (!state.me) return;
    if (state.voiceChannel) heldCallName = ''; // voltou à chamada (ou entrou em outra)
    const held = !state.voiceChannel && !!callTarget && !!heldCallName;
    if (!state.voiceChannel && !held) { callFloatHiddenIn = null; callFloatSpoke.clear(); }
    let live = state.voiceChannel ? callFloatStream() : null;
    // A transmissão que estava no cartão acabou: passa sozinha para a próxima que ainda está no ar.
    if (!live && callFloatShown && state.voiceChannel) {
      const others = callFloatStreams();
      if (!others.some((v) => v.sid === callFloatShown) && others.length) { callFloatShown = ''; switchCallFloatStream(1); return; }
    }
    if (live) callFloatShown = live.entry.sid;
    if (!state.voiceChannel) { callFloatShown = ''; callFloatAutoWatch.clear(); }
    const pip = inAndroidPip();
    const inVoiceView = state.view === 'voice' && state.voiceChannel;
    if (inVoiceView) callFloatHiddenIn = null; // abriu a chamada: o cartão escondido volta na próxima saída
    const dmSplit = !inVoiceView && isDm(state.voiceChannel) && state.home && state.textChannel === state.voiceChannel;
    const dismissed = !!callFloatHiddenIn && callFloatHiddenIn === (state.voiceChannel || callTarget);
    const show = (!!state.voiceChannel || held) && (pip || (!inVoiceView && !dmSplit && !dismissed));
    if (!show) {
      if (callFloat) { hideCallFloatMenu(); callFloat.classList.add('hidden'); renderCallFloatScreen(null); }
      syncAndroidPip(live);
      return;
    }
    callFloat ||= buildCallFloat();
    callFloat.classList.remove('hidden');
    callFloat.classList.toggle('held', held);
    placeCallFloat(callFloat);
    // Chamada privada: o nome do amigo no lugar do nome da sala (o servidor já manda a conversa com o nome dele).
    const room = held ? heldCallName : callChannelName() || 'Chamada';
    callFloat.querySelector('.cf-name').textContent = room;
    callFloat.querySelector('.cf-open').setAttribute('aria-label', (held ? 'Reconectando à chamada: ' : 'Chamada: ') + room + '. Toque para ver os botões.');
    callFloat.classList.toggle('multi', !held && !!state.voiceChannel && callFloatStreams().length > 1);
    const pollBadge = callFloat.querySelector('.cf-poll');
    const pollOpen = !held && !pip && polls.hasOpenCallPoll();
    pollBadge.classList.toggle('hidden', !pollOpen);
    callFloat.classList.toggle('has-poll', pollOpen);
    if (pollOpen) {
      const text = polls.myCallVote() ? 'Enquete: você votou' : 'Enquete: toque para votar';
      pollBadge.lastChild.textContent = text;
      pollBadge.setAttribute('aria-label', text + '. Abre a chamada.');
    }
    updateCallTime();
    const { micOff, forcedMute, deaf, serverDeaf } = callFloatControls;
    const mic = callFloat.querySelector('.cf-mic');
    setControlIcon(mic, micOff ? 'micOff' : 'mic', 18);
    mic.classList.toggle('off', micOff && !forcedMute);
    mic.classList.toggle('locked', forcedMute);
    mic.setAttribute('aria-label', forcedMute ? 'Silenciado pelo servidor' : micOff ? 'Ativar microfone' : 'Silenciar');
    const deafen = callFloat.querySelector('.cf-deaf');
    setControlIcon(deafen, deaf ? 'headphonesOff' : 'headphones', 18);
    deafen.classList.toggle('off', deaf && !serverDeaf);
    deafen.classList.toggle('locked', serverDeaf);
    deafen.setAttribute('aria-label', serverDeaf ? 'Ensurdecido pelo servidor' : deaf ? 'Desativar surdez' : 'Ensurdecer');
    // Na janelinha não há botões à vista: um selo vermelho avisa que o seu microfone ou o seu fone está desligado.
    const self = callFloat.querySelector('.cf-self');
    const selfIcon = deaf ? 'headphonesOff' : micOff ? 'micOff' : '';
    self.classList.toggle('hidden', !selfIcon);
    callFloat.classList.toggle('self-off', !!selfIcon);
    if (selfIcon && self.dataset.icon !== selfIcon) { self.dataset.icon = selfIcon; self.replaceChildren(Icon(selfIcon, 13)); }
    renderCallFloatScreen(live);
    renderCallFloatPeople(held);
    syncAndroidPip(live);
  }

  // Quem está na sala: até 4 fotos (quem fala sempre entre elas, com o anel verde), "+N", o microfone cortado
  // de quem está mudo e, embaixo, quem está falando. Na janelinha, quem fala aparece grande no meio.
  function renderCallFloatPeople(held) {
    const people = callFloat.querySelector('.cf-people');
    const status = callFloat.querySelector('.cf-status');
    const face = callFloat.querySelector('.cf-feature-face');
    const featureName = callFloat.querySelector('.cf-feature-name');
    if (held) {
      if (people.dataset.key !== 'held') {
        people.dataset.key = 'held';
        people.replaceChildren(el('span', { class: 'cf-spinner', ariaHidden: 'true' }));
        face.dataset.key = 'held';
        face.replaceChildren(el('span', { class: 'cf-spinner big', ariaHidden: 'true' }));
        featureName.replaceChildren('Reconectando…');
      }
      status.textContent = 'A conexão caiu. Voltando…';
      status.classList.remove('talking');
      renderCallFloatTalker(null);
      return;
    }
    const entries = voiceEntries(state.voiceChannel).filter((v) => callMember(v.accountId));
    const feature = callFloatFeatured(entries);
    // Quem está em destaque fica grande no meio; a fileira de baixo mostra os outros.
    const row = entries.filter((v) => v !== feature);
    let shown = row.slice(0, 4);
    const talker = row.find((v) => state.speaking.has(v.sid) && v.sid !== state.me.sid);
    if (talker && !shown.includes(talker)) shown = [...shown.slice(0, 3), talker];
    // Numa chamada privada tocando, o amigo: em destaque na janelinha e, no cartão, apagado ao lado da sua foto.
    const ringing = !!callInfo()?.ringing && entries.length < 2;
    const friend = ringing ? callMember(callInfo().peerId) : null;
    const flagKey = (v) => { const f = callFloatFlag(v, callMember(v.accountId)); return f ? f.icon + f.server : ''; };
    const waiting = null; // o amigo que ainda não atendeu aparece grande, com "Chamando…"
    const key = JSON.stringify([shown.map((v) => { const m = callMember(v.accountId); return [v.sid, m.name, m.avatarUrl, m.color, flagKey(v)]; }), row.length,
      waiting ? [waiting.name, waiting.avatarUrl, waiting.color] : '']);
    if (people.dataset.key !== key) {
      people.dataset.key = key;
      people.replaceChildren(...shown.map((v) => callFloatFace(v, callMember(v.accountId))),
        ...(row.length > shown.length ? [el('span', { class: 'cf-more', textContent: '+' + (row.length - shown.length) })] : []),
        ...(waiting ? [el('span', { class: 'cf-face cf-waiting', title: `Chamando ${waiting.name}` }, avatar(waiting))] : []));
    }
    // Em destaque (janelinha): a foto grande de quem fala e o nome; tocando, o amigo.
    const m = friend || (feature && callMember(feature.accountId));
    const featureKey = m ? JSON.stringify([feature?.sid || '', m.name, m.avatarUrl, m.color, feature ? flagKey(feature) : '', ringing]) : '';
    if (face.dataset.key !== featureKey) {
      face.dataset.key = featureKey;
      if (!m) { face.replaceChildren(); featureName.replaceChildren(); }
      else if (friend) { // o nome do amigo já está no alto da janelinha
        face.replaceChildren(el('span', { class: 'cf-face' }, avatar(friend)));
        featureName.replaceChildren(el('span', { class: 'cf-feature-text cf-calling', textContent: 'Chamando…' }));
      }
      else {
        face.replaceChildren(callFloatFace(feature, m));
        const flag = callFloatFlag(feature, m);
        featureName.replaceChildren(el('span', { class: 'cf-feature-text', textContent: m.name }),
          ...(flag ? [el('span', { class: 'cf-feature-flag' + (flag.server ? ' server' : ''), ariaLabel: flag.label }, Icon(flag.icon, 12))] : []));
      }
    }
    // Embaixo das fotos (cartão): quem está falando agora; sem ninguém falando, quantos estão na chamada.
    const talking = entries.filter((v) => v.sid !== state.me.sid && state.speaking.has(v.sid)).map((v) => callMember(v.accountId).name);
    const text = ringing ? 'Chamando…'
      : talking.length === 1 ? `${talking[0]} está falando`
      : talking.length === 2 ? `${talking[0]} e ${talking[1]} estão falando`
      : talking.length ? `${talking.length} pessoas falando`
      : entries.length < 2 ? 'Só você na chamada' : `${entries.length} pessoas na chamada`;
    if (status.textContent !== text) status.textContent = text;
    status.classList.toggle('talking', !!talking.length);
    renderCallFloatTalker(talker || entries.find((v) => v.sid !== state.me.sid && state.speaking.has(v.sid)));
  }

  // Assistindo a uma transmissão: a foto de quem fala aparece no canto da tela, com o anel verde.
  function renderCallFloatTalker(talker) {
    const slot = callFloat.querySelector('.cf-talker');
    const m = talker && callMember(talker.accountId);
    const key = m ? talker.sid + m.avatarUrl + m.color : '';
    slot.classList.toggle('on', !!m);
    if (slot.dataset.key === key) return;
    slot.dataset.key = key;
    if (m) { const node = avatar(m, 'speaking', talker.sid); slot.replaceChildren(node); }
  }

  // Laço de quem fala (100 ms): o cartão acompanha sem redesenhar o resto. Também roda enquanto alguém fala
  // fora do destaque, para a troca acontecer quando o tempo mínimo do destaque passar.
  function callFloatSpeakingTick(changed) {
    if (!callFloat || callFloat.classList.contains('hidden') || !state.voiceChannel) return;
    const waiting = [...state.speaking].some((sid) => sid !== state.me.sid && sid !== callFloatFeature.sid);
    if (changed || waiting) renderCallFloatPeople(false);
  }

  // A janelinha do Android precisa saber o que mostrar: com uma transmissão, o formato da tela (largura e altura
  // do vídeo); o microfone e o fone para os botões; e se a pessoa quer a janelinha (Voz e vídeo).
  function syncAndroidPip(live = state.voiceChannel ? callFloatStream() : null) {
    const app = window.AndroidApp;
    if (!app?.pip) return;
    const { micOff: muted, deaf: deafened } = callFloatControls;
    let width = 16, height = 9;
    if (live) {
      // O vídeo do cartão ou o do palco da chamada, o que já souber o tamanho.
      const video = [...document.querySelectorAll('video')].find((v) => v.srcObject === live.stream && v.videoWidth && v.videoHeight);
      if (video) { width = video.videoWidth; height = video.videoHeight; }
    }
    const streams = state.voiceChannel ? callFloatStreams().length : 0;
    app.pipState({ stream: !!live, muted, deafened, width, height, enabled: state.callPip, streams });
  }

  // A transmissão que você assiste, em miniatura no cartão (como no Discord do celular): a fixada ou a
  // primeira que você está assistindo. A sua própria não aparece. Sem imagem ainda, o cartão mostra as fotos.
  function callFloatStream() {
    const pinned = state.pinned?.startsWith('screen-') ? state.pinned.slice('screen-'.length) : null;
    const watched = voiceEntries(state.voiceChannel).filter((v) => v.sharing && v.sid !== state.me.sid && isWatching(v.sid) && callMember(v.accountId));
    // Escolhida pelas setas e ainda chegando: o cartão espera por ela (carregando) em vez de mostrar outra.
    // (O pedido para assistir pode ainda estar a caminho: vale a lista de quem transmite, não a de quem já assiste.)
    const chosen = callFloatShown && callFloatShown === pinned && callFloatStreams().find((v) => v.sid === pinned);
    if (chosen) {
      const stream = state.peers.get(chosen.sid)?.remote?.screen;
      const track = stream?.getVideoTracks()[0];
      const showing = callFloat?.querySelector('.cf-screen video')?.srcObject === stream;
      return { entry: chosen, stream: track?.readyState === 'live' && (!track.muted || showing) ? stream : null };
    }
    for (const v of [...watched.filter((w) => w.sid === pinned), ...watched]) {
      const stream = state.peers.get(v.sid)?.remote?.screen;
      const track = stream?.getVideoTracks()[0];
      // Sem imagem ainda (muted), espera chegar; depois que apareceu, pausas curtas da imagem não trocam o
      // cartão (nem o formato da janelinha do Android) de um lado para o outro.
      const showing = callFloat?.querySelector('.cf-screen video')?.srcObject === stream;
      if (track?.readyState === 'live' && (!track.muted || showing)) return { entry: v, stream };
    }
    return null;
  }

  function renderCallFloatScreen(live) {
    if (!callFloat) return;
    const screen = callFloat.querySelector('.cf-screen');
    const video = screen.querySelector('video');
    const src = live?.stream || null;
    if (video.srcObject !== src) {
      video.srcObject = src;
      if (src) video.play().catch(() => {});
    }
    callFloat.classList.toggle('with-screen', !!live);
    screen.classList.toggle('hidden', !live);
    screen.classList.toggle('loading', !!live && !src);
    if (!live) return;
    // O cartão tem o formato da tela: 248 px de largura deitada; em pé, 220 px de altura.
    const ratio = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
    callFloat.style.setProperty('--cf-ratio', String(ratio));
    callFloat.style.setProperty('--cf-w', (ratio >= 1 ? 248 : Math.max(110, Math.round(220 * ratio))) + 'px');
    const paused = !!live.entry.paused;
    screen.classList.toggle('paused', paused);
    const pill = screen.querySelector('.cf-live');
    pill.classList.toggle('paused', paused);
    pill.textContent = paused ? 'PAUSADA' : 'AO VIVO';
    screen.querySelector('.cf-screen-name').textContent = 'Tela de ' + callMember(live.entry.accountId).name;
  }

  function renderControls() {
    polls.syncCall();
    const me = callMe();
    const inVoice = !!state.voiceChannel;
    const forcedMute = me.serverMuted || timedOut(me) || !callPerm('SPEAK');
    const noMic = micMissing();
    const micOff = state.muted || state.deafened || forcedMute || noMic;
    syncAndroidCall(micOff);
    const deaf = state.deafened || me.serverDeafened;
    callFloatControls = { micOff, forcedMute, deaf: !!deaf, serverDeaf: !!me.serverDeafened };
    renderCallFloat();
    $('#voice-panel').classList.toggle('hidden', !inVoice);
    const roomName = inVoice ? `${callChannelName()} / ${callInfo()?.serverName || serverName()}` : '';
    $('#voice-room-name').textContent = roomName;
    $('#voice-room-name').setAttribute('aria-label', 'Voltar à chamada: ' + roomName);

    const mute = $('#btn-mute');
    setControlIcon(mute, micOff ? 'micOff' : 'mic');
    mute.classList.toggle('off', micOff && !forcedMute);
    mute.classList.toggle('locked', forcedMute);
    mute.dataset.tip = forcedMute ? 'Silenciado pelo servidor' : noMic ? 'Sem microfone. Clique para ligar' : micOff ? 'Ativar microfone' : 'Silenciar';
    refreshTip(mute);
    const deafen = $('#btn-deafen');
    setControlIcon(deafen, deaf ? 'headphonesOff' : 'headphones');
    deafen.classList.toggle('off', state.deafened && !me.serverDeafened);
    deafen.classList.toggle('locked', !!me.serverDeafened);
    deafen.dataset.tip = me.serverDeafened ? 'Ensurdecido pelo servidor' : deaf ? 'Desativar surdez' : 'Ensurdecer';
    refreshTip(deafen);

    const video = {
      camera: { btn: $('#btn-camera'), sc: $('#sc-cam'), label: 'Câmera', on: 'Desligar câmera', off: 'Ligar câmera', icon: 'camera', iconOff: 'cameraOff' },
      screen: { btn: $('#btn-share'), sc: $('#sc-screen'), label: 'Tela', on: 'Qualidade / parar transmissão', off: 'Compartilhar tela', icon: 'screenShare', iconOff: 'screenShare' },
    };
    for (const [kind, v] of Object.entries(video)) {
      const active = !!state.local[kind];
      const disabled = !active && !canVideo();
      const tip = active ? v.on : disabled ? 'Sem permissão para vídeo' : v.off;
      setControlIcon(v.btn, v.icon, 18, v.label);
      setControlIcon(v.sc, active || kind === 'screen' ? v.icon : v.iconOff, 24);
      for (const b of [v.btn, v.sc]) {
        b.classList.toggle('on', active);
        b.disabled = disabled;
        b.dataset.tip = tip;
        refreshTip(b);
      }
    }
    const aiOn = state.noiseMode === 'ai' || state.noiseMode === 'ai-lite';
    const nb = $('#btn-noise');
    setControlIcon(nb, 'waves');
    nb.classList.toggle('active', aiOn);
    nb.dataset.tip = aiOn ? 'Supressão de ruído por IA: ligada' : 'Supressão de ruído por IA: desligada';
    refreshTip(nb);
    const scDeaf = $('#sc-deaf');
    setControlIcon(scDeaf, deaf ? 'headphonesOff' : 'headphones', 24);
    scDeaf.classList.toggle('off', deaf);
    scDeaf.dataset.tip = deafen.dataset.tip;
    refreshTip(scDeaf);
    const scClip = $('#sc-clip');
    scClip.classList.toggle('hidden', !inVoice);
    scClip.classList.toggle('off', inVoice && deaf);
    const clipCount = state.clips.length ? ` · ${state.clips.length} ${state.clips.length === 1 ? 'clipe' : 'clipes'}` : '';
    scClip.dataset.tip = (deaf ? 'Ligue o fone para clipar' : 'Clipar últimos 30 s (Alt+C)') + clipCount;
    scClip.setAttribute('aria-label', scClip.dataset.tip);
    refreshTip(scClip);
    const scSb = $('#sc-sounds');
    setControlIcon(scSb, state.sbMuted ? 'volumeX' : 'music', 24);
    scSb.classList.toggle('off', state.sbMuted);
    scSb.dataset.tip = state.sbMuted ? 'Efeitos sonoros (silenciados)' : 'Efeitos sonoros';
    refreshTip(scSb);
    const scMic = $('#sc-mic');
    setControlIcon(scMic, micOff ? 'micOff' : 'mic', 24);
    scMic.classList.toggle('off', micOff);
    scMic.dataset.tip = mute.dataset.tip;
    refreshTip(scMic);
  }

  // ---------------- amigos ----------------
  socket.on('social', (social) => {
    state.social = social;
    if (state.me && state.server) render();
  });

  async function friendRequest(payload) {
    const res = await call('friend:request', payload);
    if (res) toast(res.status === 'friends' ? `Você e ${res.name} agora são amigos!` : `Pedido de amizade enviado para ${res.name}.`, 'info');
    return res;
  }
  const acceptFriend = (m) => call('friend:accept', { id: m.id }).then((res) => res && toast(`Você e ${m.name} agora são amigos!`, 'info'));
  const declineFriend = (m) => call('friend:decline', { id: m.id });
  const unblockUser = (m) => call('friend:unblock', { id: m.id });
  async function removeFriend(m) {
    if (await confirmDialog({ title: `Remover ${m.name}`, text: `${m.name} sai da sua lista de amigos. A conversa continua salva, mas vocês só voltam a trocar mensagens privadas depois de serem amigos de novo.`, confirm: 'Remover amigo' })) call('friend:remove', { id: m.id });
  }
  async function blockUser(m) {
    if (await confirmDialog({ title: `Bloquear ${m.name}`, text: 'Vocês deixam de ser amigos, e a pessoa não poderá mais enviar pedidos de amizade nem mensagens privadas para você. Você pode desbloquear quando quiser.', confirm: 'Bloquear' })) call('friend:block', { id: m.id });
  }

  // Ações sociais de uma pessoa, usadas no menu do clique direito e no botão "⋯" da lista de amigos.
  function socialMenuItems(m) {
    const rel = relation(m.id);
    return [
      rel === 'friend' ? menuAction('Enviar mensagem', 'message', () => messageUser(m.id)) : null,
      rel === 'none' ? menuAction('Adicionar amigo', 'userPlus', () => friendRequest({ id: m.id })) : null,
      rel === 'incoming' ? menuAction('Aceitar pedido de amizade', 'check', () => acceptFriend(m)) : null,
      rel === 'incoming' ? menuAction('Recusar pedido de amizade', 'x', () => declineFriend(m)) : null,
      rel === 'outgoing' ? menuAction('Cancelar pedido de amizade', 'x', () => declineFriend(m)) : null,
      rel === 'friend' ? menuAction('Remover amigo', 'userMinus', () => removeFriend(m), 'danger') : null,
      rel === 'blocked' ? menuAction('Desbloquear', 'ban', () => unblockUser(m)) : menuAction('Bloquear', 'ban', () => blockUser(m), 'danger'),
    ];
  }

  const FRIEND_TABS = [['online', 'Online'], ['all', 'Todos'], ['pending', 'Pendentes'], ['blocked', 'Bloqueados']];
  const friendStatus = (m) => {
    const v = voiceOf(m);
    if (!m.online) return 'Offline';
    if (v) return 'Em ' + (channelById(v.channel)?.name || 'um canal de voz');
    if (m.activity) return playingLine(m, 'friend-sub');
    return statusTextOf(m) || presenceLabel(m);
  };

  function friendButton(icon, label, onclick, cls = '') {
    return el('button', { type: 'button', class: 'friend-btn ' + cls, tip: label, ariaLabel: label, onclick: (e) => { e.stopPropagation(); onclick(e); } }, Icon(icon, 20));
  }

  function friendRow(m, sub, actions, onclick) {
    const row = el('div', { class: 'friend-row' + (onclick ? ' clickable' : ''), onclick, oncontextmenu: (e) => openMemberMenu(m.id, e) },
      el('div', { class: 'avatar-wrap' }, avatar(m), statusDot(m)),
      el('div', { class: 'friend-info' },
        el('div', { class: 'friend-name', style: { color: nameColor(m) || '' }, textContent: m.name }),
        typeof sub === 'string' ? el('div', { class: 'friend-sub', textContent: sub }) : sub),
      el('div', { class: 'friend-actions' }, actions));
    Finish.light(row, m.avatarUrl, m.color);
    return row;
  }

  function friendMoreButton(m) {
    return friendButton('moreHorizontal', 'Mais', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      openMemberMenu(m.id, { preventDefault() {}, stopPropagation() {}, clientX: r.left, clientY: r.bottom + 6 });
    });
  }

  function friendsSection(title, rows) {
    return [el('div', { class: 'friends-section', textContent: `${title} — ${rows.length}` }), ...rows];
  }

  function friendsEmpty(title, text) {
    return el('div', { class: 'friends-empty' }, el('div', { class: 'friends-empty-icon' }, Icon('users', 44)), el('strong', { textContent: title }), el('span', { textContent: text }));
  }

  // Monta a lista da aba atual (a caixa de busca fica fora, para não perder o foco ao digitar).
  function friendsList() {
    const { friends, incoming, outgoing, blocked } = state.social;
    const byName = (a, b) => a.name.localeCompare(b.name);
    const people = (ids) => ids.map(member).filter(Boolean).sort(byName);
    const q = state.friendsSearch.trim().toLowerCase();
    const search = (list) => (q ? list.filter((m) => m.name.toLowerCase().includes(q)) : list);
    const tab = state.friendsTab;
    if (tab === 'online' || tab === 'all') {
      const all = people(friends);
      if (!all.length && !state.server.servers.length && !q) {
        const welcome = friendsEmpty('Sua turma começa aqui', 'Crie um servidor para seus amigos ou entre usando um convite.');
        welcome.classList.add('server-welcome');
        welcome.append(el('div', { class: 'server-welcome-actions' },
          el('button', { type: 'button', class: 'btn-primary', textContent: 'Criar meu servidor', onclick: openCreateServer }),
          el('button', { type: 'button', class: 'secondary', textContent: 'Entrar por convite', onclick: openJoinServer })));
        return [welcome];
      }
      const list = search(tab === 'online' ? all.filter((m) => m.online) : all);
      if (!list.length) {
        if (q) return [friendsEmpty('Ninguém encontrado', 'Nenhum amigo com esse nome.')];
        return [tab === 'online'
          ? friendsEmpty('Ninguém online agora', all.length ? 'Seus amigos aparecem aqui quando entrarem.' : 'Você ainda não tem amigos. Use "Adicionar amigo" ou clique em alguém na lista de membros.')
          : friendsEmpty('Nenhum amigo ainda', 'Use "Adicionar amigo" ou clique em alguém na lista de membros do servidor.')];
      }
      return friendsSection(tab === 'online' ? 'Online' : 'Todos os amigos', list.map((m) => friendRow(m, friendStatus(m),
        [friendButton('message', 'Enviar mensagem', () => messageUser(m.id)), friendMoreButton(m)], () => messageUser(m.id))));
    }
    if (tab === 'pending') {
      const inRows = people(incoming).map((m) => friendRow(m, 'Pedido de amizade recebido',
        [friendButton('check', 'Aceitar', () => acceptFriend(m), 'accept'), friendButton('x', 'Recusar', () => declineFriend(m), 'decline')]));
      const outRows = people(outgoing).map((m) => friendRow(m, 'Pedido de amizade enviado', [friendButton('x', 'Cancelar pedido', () => declineFriend(m), 'decline')]));
      if (!inRows.length && !outRows.length) return [friendsEmpty('Nenhum pedido pendente', 'Pedidos de amizade enviados e recebidos aparecem aqui.')];
      return [...(inRows.length ? friendsSection('Recebidos', inRows) : []), ...(outRows.length ? friendsSection('Enviados', outRows) : [])];
    }
    const rows = people(blocked).map((m) => friendRow(m, 'Bloqueado', [el('button', { type: 'button', class: 'friend-text-btn', textContent: 'Desbloquear', onclick: (e) => { e.stopPropagation(); unblockUser(m); } })]));
    return rows.length ? friendsSection('Bloqueados', rows) : [friendsEmpty('Ninguém bloqueado', 'Quem você bloquear aparece aqui, e você pode desbloquear quando quiser.')];
  }

  function friendsAddForm() {
    const input = el('input', { id: 'friends-add-input', type: 'text', maxLength: 32, autocomplete: 'off', placeholder: 'Digite o nome de usuário', value: state.friendsAdd, ariaLabel: 'Nome de usuário' });
    const submit = el('button', { type: 'submit', class: 'friends-add-submit', textContent: 'Enviar pedido de amizade', disabled: !state.friendsAdd.trim() });
    const note = el('div', { class: 'friends-add-note' + (state.friendsNote ? ' ok' : ''), role: 'status', textContent: state.friendsNote });
    input.oninput = () => { state.friendsAdd = input.value; state.friendsNote = ''; submit.disabled = !input.value.trim(); note.textContent = ''; note.className = 'friends-add-note'; };
    const form = el('form', { class: 'friends-add', onsubmit: async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      submit.disabled = true;
      const res = await friendRequest({ name });
      if (res) {
        state.friendsAdd = '';
        state.friendsNote = res.status === 'friends' ? `Você e ${res.name} agora são amigos!` : `Pedido enviado para ${res.name}.`;
      }
      // A lista de amigos já foi redesenhada quando o servidor respondeu: refaz o formulário com o estado novo.
      renderFriends(true);
      document.getElementById('friends-add-input')?.focus();
    } },
    el('h2', { textContent: 'Adicionar amigo' }),
    el('p', { textContent: 'Digite o nome de usuário da pessoa. Você também pode clicar em alguém na lista de membros e escolher "Adicionar amigo".' }),
    el('div', { class: 'friends-add-box' }, input, submit), note);
    return form;
  }

  function renderFriends(force = false) {
    const { incoming } = state.social;
    const s = state.server;
    if (!changed('friends', [state.friendsTab, state.social, s.people, s.members.map((m) => [m.id, m.name, m.color, m.avatarUrl, m.avatarCrop, m.online, m.roles]), s.roles.map((r) => [r.id, r.color]),
      s.voice.map((v) => [v.accountId, v.channel]), s.channels.map((c) => [c.id, c.name])]) && !force) return;
    const focused = document.activeElement?.id;
    const tabs = $('#friends-tabs');
    tabs.replaceChildren(
      ...FRIEND_TABS.map(([key, label]) => el('button', {
        type: 'button', role: 'tab', ariaSelected: String(state.friendsTab === key), class: 'ft-tab' + (state.friendsTab === key ? ' active' : ''),
        onclick: () => { state.friendsTab = key; renderFriends(); },
      }, label, key === 'pending' && incoming.length ? el('span', { class: 'badge', textContent: String(incoming.length) }) : null)),
      el('button', {
        type: 'button', role: 'tab', ariaSelected: String(state.friendsTab === 'add'), class: 'ft-tab add' + (state.friendsTab === 'add' ? ' active' : ''),
        onclick: () => { state.friendsTab = 'add'; renderFriends(); },
      }, 'Adicionar amigo'));

    const body = $('#friends-body');
    if (state.friendsTab === 'add') body.replaceChildren(friendsAddForm());
    else {
      const list = el('div', { class: 'friends-list' }, friendsList());
      const parts = [list];
      if (['online', 'all'].includes(state.friendsTab)) {
        const box = el('input', { id: 'friends-search', type: 'search', placeholder: 'Buscar amigo', value: state.friendsSearch, autocomplete: 'off', ariaLabel: 'Buscar amigo' });
        box.oninput = () => { state.friendsSearch = box.value; list.replaceChildren(...friendsList()); };
        parts.unshift(el('div', { class: 'friends-search' }, box, Icon('search', 18)));
      }
      body.replaceChildren(...parts);
    }
    if (focused === 'friends-search' || focused === 'friends-add-input') {
      const field = document.getElementById(focused);
      if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); }
    }
  }

  // ---------------- menu de membro (clique direito) ----------------
  function closeMenu() {
    if (micTestScope === 'menu') stopMicTest();
    const menu = $('#context-menu');
    if (!menu.classList.contains('hidden') && $('#server-header').classList.contains('open')) $('#server-header').dataset.closedAt = Date.now();
    Motion.fadeCopy(menu);
    menu.classList.add('hidden');
    leaveFullscreen(menu);
    menu.classList.remove('member-menu', 'status-menu', 'device-menu', 'audio-device-menu', 'sheet-menu');
    menu.style.width = '';
    closeSubmenu();
    $('#server-header').classList.remove('open');
  }
  // Entrar ou sair da tela cheia muda o lugar dos botões: o menu e a dica abertos ficariam soltos.
  document.addEventListener('fullscreenchange', () => { closeMenu(); hideTip(); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#context-menu, #context-submenu')) {
      // A folha do celular fica sobre um véu: o toque fora só fecha, sem acionar o que está atrás.
      const sheet = $('#context-menu').matches('.sheet-menu:not(.hidden)');
      closeMenu();
      if (sheet) { e.preventDefault(); e.stopPropagation(); }
    }
    if (!e.target.closest('#emoji-picker')) $('#emoji-picker').classList.add('hidden');
  }, true);
  const feedback = createFeedback({ token: () => localStorage.getItem('token'), prepare: () => { closeMenu(); closeProfile(); } });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeMenu();
    $('#emoji-picker').classList.add('hidden');
    $('#lightbox').classList.add('hidden');
    if (!$('#create-channel').classList.contains('hidden')) return closeCreateChannel();
    if (document.querySelector('.confirm-overlay:not(.leaving)')) return;
    if (!$('#changelog').classList.contains('hidden')) return closeChangelog();
    if (adminOpen()) closeServerSettings();
    else if (!$('#settings').classList.contains('hidden')) $('#settings-close').click();
  });

  // Clicar no fundo escuro fecha a janela (as configurações de usuário são salvas).
  for (const id of ['#server-settings', '#create-channel']) {
    $(id).addEventListener('mousedown', (e) => {
      if (e.target !== e.currentTarget) return;
      if (id === '#server-settings') closeServerSettings();
      else closeCreateChannel();
    });
  }

  const menuItem = (label, icon, onclick, cls = '') => el('button', { class: 'menu-item ' + cls, onclick: async () => { closeMenu(); await onclick(); } },
    el('span', { textContent: label }), icon ? Icon(icon, 18) : null);
  $('#context-menu').addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    if (e.target.closest('select, input, textarea')) return;
    const items = [...e.currentTarget.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled)')]
      .filter((item) => !item.closest('.hidden'));
    if (!items.length) return;
    e.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  });

  // ---------------- novidades (changelog) ----------------
  // Janela no estilo do "Novidades" do Discord: versões à esquerda, detalhes à direita.
  // Abre sozinha uma vez quando chega uma versão nova (guardado neste navegador).
  const CHANGE_KINDS = {
    new: { label: 'NOVIDADES', cls: 'new' },
    improved: { label: 'MELHORIAS', cls: 'improved' },
    fixed: { label: 'CORREÇÕES', cls: 'fixed' },
    inside: { label: 'POR DENTRO', cls: 'inside' }, // o que mudou por baixo, para os curiosos
  };
  const formatReleaseDate = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });

  // A novidade principal da versão pode ganhar uma cena animada logo abaixo do topo. As cenas ficam no arquivo
  // da própria função (a do DJ mora no music.js), feitas com as peças de verdade dela.
  function showcase(release) {
    const make = release.demo && window.NovidadesDemos?.[release.demo.id];
    if (!make) return null;
    return el('figure', { class: 'cl-showcase' }, make({ el, Icon, avatar, me: meMember() }),
      el('figcaption', {}, el('strong', { textContent: release.demo.title }), ' ', release.demo.caption));
  }

  // Um item das Novidades: o que vem antes do primeiro ": " (se for curto) vira o título, em destaque, e o resto fica embaixo.
  // Comandos ($daily, /playlist) saem em estilo de código, para a vista achar o que é comando no meio do texto.
  function changelogItem(text) {
    const colon = text.indexOf(': ');
    const head = colon > 2 && colon <= 70 ? text.slice(0, colon) : '';
    const body = head ? text.slice(colon + 2) : text;
    const parts = body.split(/(\$[a-zA-Z]\w*|(?<![\w/])\/[a-z]{2,}\b)/).map((part, k) => (k % 2 ? el('code', { class: 'cl-cmd', textContent: part }) : part));
    return el('li', {}, head ? el('strong', { class: 'cl-item-title', textContent: head }) : null, el('span', { class: 'cl-item-text' }, ...parts));
  }

  let confettiTimer = null;
  function openChangelog(version = window.APP_VERSION) {
    const list = window.CHANGELOG || [];
    const release = list.find((r) => r.version === version) || list[0];
    if (!release) return;
    try { localStorage.setItem('seenVersion', window.APP_VERSION); } catch {}
    const box = $('#changelog');
    const nav = el('nav', { class: 'cl-versions', ariaLabel: 'Versões' },
      el('div', { class: 'cl-versions-title', textContent: 'VERSÕES' }),
      list.map((r, i) => el('button', {
        type: 'button', class: 'cl-version' + (r === release ? ' active' : ''), onclick: () => openChangelog(r.version),
      }, el('span', { class: 'cl-dot' + (i === 0 ? ' current' : '') }),
      el('span', { class: 'cl-version-text' },
        el('strong', {}, 'v' + r.version, i === 0 ? el('span', { class: 'cl-badge', textContent: 'ATUAL' }) : null),
        el('small', { textContent: r.name })))));
    const body = el('div', { class: 'cl-body' },
      el('div', { class: 'cl-hero' + (release.celebrate ? ' celebrate' : '') },
        el('div', { class: 'cl-hero-glow' }),
        el('div', { class: 'cl-hero-top' },
          el('span', { class: 'cl-pill', textContent: 'v' + release.version }),
          el('span', { class: 'cl-date', textContent: formatReleaseDate(release.date) })),
        el('h2', { id: 'changelog-title', textContent: release.name }),
        el('p', { textContent: release.summary })),
      showcase(release),
      release.sections.map((sec) => el('section', { class: 'cl-section ' + CHANGE_KINDS[sec.kind].cls },
        el('h3', {}, el('span', { textContent: CHANGE_KINDS[sec.kind].label })),
        el('ul', {}, sec.items.map(changelogItem)))),
      el('p', { class: 'cl-footnote', textContent: 'Ideias e bugs são bem-vindos no chat.' }));
    const oldNav = box.querySelector('.cl-versions');
    box.querySelector('.cl-card').replaceChildren(
      el('button', { type: 'button', class: 'cl-close', ariaLabel: 'Fechar novidades', tip: 'Fechar', onclick: closeChangelog }, Icon('x', 20)),
      nav, body);
    box.classList.remove('hidden');
    // Trocar de versão não volta a faixa de abas para o começo, e a aba escolhida fica à vista (no celular a faixa rola de lado).
    if (oldNav) { nav.scrollLeft = oldNav.scrollLeft; nav.scrollTop = oldNav.scrollTop; }
    nav.querySelector('.cl-version.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    body.scrollTop = 0;
    // Versão marco (a 1.0): confete estourando dos cantos do topo.
    box.querySelector('.confetti-layer')?.remove();
    clearTimeout(confettiTimer);
    // Espera a janela terminar de abrir para os canhões saírem do lugar certo.
    if (release.celebrate) confettiTimer = setTimeout(() => body.isConnected && window.Confetti?.burst(box, body.querySelector('.cl-hero').getBoundingClientRect()), 200);
  }
  function closeChangelog() { $('#changelog').classList.add('hidden'); }

  // Conta recém-criada: em vez das Novidades de uma versão que a pessoa nunca viu, uma boas-vindas curta com o
  // que fazer primeiro. Quem chegou por convite vê depois de responder ao convite.
  let welcomePending = false;
  function showWelcome() {
    welcomePending = false;
    const firstName = (meMember()?.name || state.me.name || '').split(/\s/)[0];
    const step = (icon, tone, title, text, action) => el('div', { class: 'welcome-step' },
      el('span', { class: 'choice-icon ' + tone }, Icon(icon, 20)),
      el('div', { class: 'welcome-text' }, el('strong', { textContent: title }), el('p', { textContent: text })),
      action ? el('button', { type: 'button', class: 'secondary welcome-action', textContent: action[0], onclick: () => { dialog.close(); action[1](); } }) : null);
    const server = state.server.serverId && !state.home ? serverName() : (state.server.servers || [])[0]?.name;
    const windows = /Windows/i.test(navigator.userAgent);
    const android = !!window.ResenhexAndroid || /Android/i.test(navigator.userAgent);
    const linux = !android && /Linux/i.test(navigator.userAgent) && !/CrOS|Mobile/i.test(navigator.userAgent);
    const app = window.resenhexDesktop
      ? step('gamepad', 'green', 'Jogando agora', 'Quando você abrir um jogo, a galera vê o que você está jogando. Dá para desligar nas Configurações.')
      : window.ResenhexAndroid ? step('phone', 'green', 'Call com a tela bloqueada', 'No app, a chamada continua com o celular no bolso. Silenciar e sair ficam na notificação.')
        : windows ? step('download', 'green', 'Baixe o app do Windows', 'Mute dentro do jogo, veja quem fala por cima dele e mostre para a galera o que você está jogando.', ['Baixar', () => window.open('/baixar', '_blank', 'noopener')])
          : android ? step('download', 'green', 'Baixe o app do Android', 'Fique na call com a tela bloqueada e receba os avisos no celular.', ['Baixar', () => window.open('/baixar', '_blank', 'noopener')])
            : linux ? step('download', 'green', 'Baixe o app do Linux', 'Transmita a tela com o som do computador e fale com o push-to-talk com o jogo aberto.', ['Baixar', () => window.open('/baixar', '_blank', 'noopener')])
              : null;
    // O passo do app fica de fora no Mac, que não tem app.
    const dialog = serverDialog(`Bem-vindo(a) ao Resenhex, ${firstName}!`, `Seu canto para conversar, jogar e fazer call com a galera. ${app ? 'Três' : 'Duas'} coisas para começar:`, { icon: 'sparkles' });
    dialog.body.append(el('div', { class: 'welcome-steps' },
      server
        ? step('volume', 'brand', `Você já está em ${server}`, 'Entre numa sala de voz para falar com a turma, ou mande um oi no chat.')
        : step('users', 'brand', 'Monte a sua turma', 'Crie um servidor e mande o convite no grupo, ou entre pelo link que te mandaram.', ['Criar servidor', () => $('#btn-add-server').click()]),
      step('pencil', 'pink', 'Deixe o perfil com a sua cara', 'Foto, banner, fundo e um Sobre mim para a galera te conhecer.', ['Editar perfil', () => { closePanels(); preferences.open('profile'); }]),
      app),
    el('div', { class: 'dialog-actions' }, el('button', { type: 'button', class: 'btn-primary', textContent: 'Bora!', onclick: () => dialog.close() })));
  }
  function showChangelogIfNew() {
    if (pendingInviteCode || document.getElementById('server-dialog')) return;
    if (welcomePending) return showWelcome();
    let seen = null;
    try { seen = localStorage.getItem('seenVersion'); } catch {}
    if (seen !== window.APP_VERSION && $('#settings').classList.contains('hidden') && !adminOpen()) openChangelog();
  }
  $('#changelog').addEventListener('mousedown', (e) => e.target === e.currentTarget && closeChangelog());
  $('#settings-version').replaceChildren(`Resenhex v${window.APP_VERSION} · `, el('u', { textContent: 'Novidades' }));
  $('#settings-version').onclick = () => openChangelog();

  // Menu do servidor (clicar no nome "Resenha").
  $('#server-header').onclick = () => {
    const header = $('#server-header');
    if (Date.now() - Number(header.dataset.closedAt || 0) < 300) return; // o clique fechou o menu
    // Grupos separados como no Discord: convite em destaque, administração, geral e, por último, a ação destrutiva.
    const sep = () => el('div', { class: 'menu-sep' });
    const items = [menuItem('Convidar amigos', 'userPlus', copyInvite, 'accent'),
      menuItem('Editar nome no servidor', 'pencil', openNicknameEditor), sep()];
    if (canAdmin()) items.push(menuItem('Configurações do servidor', 'settings', () => openServerSettings()));
    if (hasPerm('MANAGE_CHANNELS')) items.push(menuItem('Criar canal', 'plusCircle', () => openCreateChannel('text')),
      menuItem('Criar grupo de canais', 'hash', () => channelNavigation.editGroup()));
    if (items.length > 2) items.push(sep());
    items.push(menuItem('Criar ou entrar em servidor', 'plus', openAddServer),
      menuItem(`Novidades · v${window.APP_VERSION}`, 'sparkles', () => openChangelog()),
      menuItem('Configurações de usuário', 'userCog', () => $('#btn-settings').click()), sep());
    if (isOwner(state.me.accountId)) items.push(menuItem('Excluir servidor', 'trash', deleteCurrentServer, 'danger'));
    else items.push(menuItem('Sair do servidor', 'logout', leaveCurrentServer, 'danger'));
    const menu = $('#context-menu');
    menu.replaceChildren(...items);
    header.classList.add('open');
    const r = header.getBoundingClientRect();
    menu.style.width = (r.width - 16) + 'px';
    showMenuAt(r.left + 8, r.bottom + 8);
  };

  async function copyInvite() {
    const invite = await call('server:invite');
    if (invite) openInviteLink(invite);
  }

  // Menu de status (clique no cartão do usuário, embaixo à esquerda).
  async function setPresence(change) {
    const before = { presence: state.presence, statusText: state.statusText };
    Object.assign(state, change);
    render(); renderProfileIfOpen();
    const res = await call('presence', change);
    if (!res) { Object.assign(state, before); render(); renderProfileIfOpen(); return false; }
    state.presence = res.presence; state.statusText = res.statusText;
    render(); renderProfileIfOpen();
    return true;
  }
  const renderProfileIfOpen = () => { if (profileFor && !$('#profile-card').classList.contains('hidden')) renderProfile(); };

  function openStatusMenu(x, y) {
    const menu = $('#context-menu');
    const item = (key) => el('button', { type: 'button', class: 'menu-item status-item' + (state.presence === key ? ' current' : ''), role: 'menuitemradio', ariaChecked: String(state.presence === key),
      onclick: () => { closeMenu(); if (state.presence !== key) setPresence({ presence: key }); } },
      el('span', { class: 'status-glyph ' + key }),
      el('span', { class: 'status-item-text' }, el('span', { class: 'status-item-label', textContent: PRESENCE[key].label }),
        PRESENCE[key].hint ? el('small', { textContent: PRESENCE[key].hint }) : null),
      state.presence === key ? Icon('check', 16) : null);
    menu.replaceChildren(
      el('div', { class: 'menu-section', textContent: 'STATUS' }),
      ...['online', 'idle', 'dnd', 'invisible'].map(item),
      el('div', { class: 'menu-sep' }),
      menuAction(state.statusText ? 'Editar frase de status' : 'Definir frase de status', 'message', openStatusTextEditor),
      ...(state.statusText ? [menuAction('Limpar frase de status', 'x', () => setPresence({ statusText: '' }), 'danger')] : []));
    menu.classList.add('member-menu', 'status-menu');
    menu.style.width = '280px';
    showMenuAt(x, y);
  }
  const meCard = $('#me-card');
  // O clique fora fecha o menu antes deste clique chegar: o estado é lido no pointerdown.
  const statusMenuOpen = () => !$('#context-menu').classList.contains('hidden') && $('#context-menu').classList.contains('status-menu');
  meCard.onpointerdown = () => { meCard.dataset.menuWasOpen = statusMenuOpen() ? '1' : ''; };
  meCard.onclick = (e) => {
    e.stopPropagation();
    if (meCard.dataset.menuWasOpen) { meCard.dataset.menuWasOpen = ''; return closeMenu(); }
    const r = meCard.getBoundingClientRect();
    openStatusMenu(r.left, r.top - 8 - 330);
    const menu = $('#context-menu');
    menu.style.top = Math.max(8, r.top - menu.offsetHeight - 8) + 'px';
  };
  meCard.onkeydown = (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    meCard.dataset.menuWasOpen = statusMenuOpen() ? '1' : '';
    meCard.click();
    $('#context-menu .status-item.current')?.focus();
  };

  const STATUS_IDEAS = ['🎮 Jogando', '🎧 Ouvindo música', '📚 Estudando', '💻 Trabalhando', '⏳ Já volto', '🍿 Vendo um filme'];
  function openStatusTextEditor() {
    const me = member(state.me?.accountId);
    if (!me) return;
    nicknameDialog?.close(true); closeMenu(); closeProfile();
    const returnFocus = document.activeElement;
    const roots = [$('#app'), $('#settings'), $('#server-settings')].map((root) => [root, root.inert]);
    roots.forEach(([root]) => { root.inert = true; });
    let busy = false, closed = false;
    const input = el('input', { id: 'status-text-input', type: 'text', maxLength: 80, autocomplete: 'off', value: state.statusText, placeholder: 'O que você está fazendo?' });
    const count = el('span', { class: 'status-count' });
    const previewText = el('small', { class: 'status-preview-text' });
    const previewDot = el('span', { class: 'status ' + state.presence });
    const error = el('p', { class: 'nickname-status', role: 'status', ariaLive: 'polite' });
    const refresh = () => {
      const value = input.value.trim();
      previewText.textContent = value || PRESENCE[state.presence].label;
      previewText.classList.toggle('empty', !value);
      count.textContent = [...input.value].length + '/80';
    };
    input.oninput = () => { error.textContent = ''; refresh(); };
    const close = (force = false) => {
      if (closed || (busy && !force)) return;
      closed = true; Motion.leave(overlay); roots.forEach(([root, inert]) => { root.inert = inert; });
      document.removeEventListener('keydown', onKey, true); nicknameDialog = null; returnFocus?.focus();
    };
    const cancel = el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancelar', onclick: () => close() });
    const clear = el('button', { type: 'button', class: 'nickname-reset', textContent: 'Limpar frase', onclick: () => { input.value = ''; refresh(); input.focus(); } });
    const save = el('button', { type: 'submit', class: 'btn-primary', textContent: 'Salvar' });
    const ideas = el('div', { class: 'status-ideas' }, STATUS_IDEAS.map((idea) => el('button', { type: 'button', class: 'status-idea', textContent: idea,
      onclick: () => { input.value = idea; refresh(); input.focus(); } })));
    const form = el('form', { class: 'nickname-card status-card', role: 'dialog', ariaModal: 'true', ariaLabelledby: 'status-title', onsubmit: async (event) => {
      event.preventDefault(); if (busy) return;
      busy = true; input.disabled = cancel.disabled = clear.disabled = save.disabled = true; error.textContent = 'Salvando…';
      try {
        const ok = await setPresence({ statusText: input.value });
        if (closed) return;
        if (!ok) { error.textContent = 'A frase não foi salva. Confira o aviso e tente novamente.'; return; }
        busy = false; close(); toast(input.value.trim() ? 'Frase de status atualizada.' : 'Frase de status removida.', 'info');
      } finally { busy = false; input.disabled = cancel.disabled = clear.disabled = save.disabled = false; }
    } },
    el('div', { class: 'nickname-heading' }, Icon('message', 24), el('h2', { id: 'status-title', textContent: 'Frase de status' })),
    el('p', { class: 'nickname-subtitle', textContent: 'Aparece embaixo do seu nome para amigos e membros dos servidores.' }),
    el('div', { class: 'nickname-preview' }, el('div', { class: 'avatar-wrap' }, avatar(me), previewDot), el('div', {}, el('strong', { textContent: me.name }), previewText)),
    el('label', { htmlFor: input.id }, el('span', { class: 'status-label-row' }, 'O QUE VOCÊ ESTÁ FAZENDO?', count), input),
    ideas, clear, error,
    el('div', { class: 'confirm-actions' }, cancel, save));
    const overlay = el('div', { class: 'confirm-overlay nickname-overlay', onmousedown: (event) => { if (event.target === overlay) close(); } }, form);
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
      if (event.key === 'Tab') {
        const controls = [...form.querySelectorAll('input, button')].filter((control) => !control.disabled);
        const first = controls[0], last = controls.at(-1);
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    refresh();
    nicknameDialog = { close }; document.body.append(overlay); document.addEventListener('keydown', onKey, true); input.focus(); input.select();
  }

  function openNicknameEditor() {
    const me = serverMember(state.me?.accountId);
    if (!me || !state.server.serverId) return;
    nicknameDialog?.close(true); closeMenu(); closeProfile();
    const serverId = state.server.serverId, username = me.username || me.name, returnFocus = document.activeElement;
    const roots = [$('#app'), $('#settings'), $('#server-settings')].map((root) => [root, root.inert]);
    roots.forEach(([root]) => { root.inert = true; });
    let busy = false, closed = false;
    const name = el('input', { id: 'server-nickname', type: 'text', maxLength: 32, autocomplete: 'off', value: me.nickname || '', placeholder: username });
    const display = el('strong', { textContent: me.name });
    const previewAvatar = avatar(me);
    const error = el('p', { class: 'nickname-status', role: 'status', ariaLive: 'polite' });
    const refresh = () => {
      const value = name.value.trim() || username;
      display.textContent = value;
      setAvatarContents(previewAvatar, me.avatarUrl, value, me.avatarCrop);
    };
    name.oninput = () => { error.textContent = ''; refresh(); };
    const close = (force = false) => {
      if (closed || (busy && !force)) return;
      closed = true; Motion.leave(overlay); roots.forEach(([root, inert]) => { root.inert = inert; });
      document.removeEventListener('keydown', onKey, true); nicknameDialog = null; returnFocus?.focus();
    };
    const cancel = el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancelar', onclick: () => close() });
    const reset = el('button', { type: 'button', class: 'nickname-reset', textContent: 'Usar nome de usuário', onclick: () => { name.value = ''; refresh(); name.focus(); } });
    const save = el('button', { type: 'submit', class: 'btn-primary', textContent: 'Salvar nome' });
    const form = el('form', { class: 'nickname-card', role: 'dialog', ariaModal: 'true', ariaLabelledby: 'nickname-title', onsubmit: async (event) => {
      event.preventDefault(); if (busy) return;
      busy = true; name.disabled = cancel.disabled = reset.disabled = save.disabled = true; error.textContent = 'Salvando…';
      try {
        const result = await call('member:nickname', { serverId, nickname: name.value });
        if (closed) return;
        if (!result) { error.textContent = 'O nome não foi salvo. Confira o aviso e tente novamente.'; return; }
        busy = false; close(); toast('Nome atualizado neste servidor.', 'info');
      } finally { busy = false; name.disabled = cancel.disabled = reset.disabled = save.disabled = false; }
    } },
    el('div', { class: 'nickname-heading' }, Icon('pencil', 24), el('h2', { id: 'nickname-title', textContent: 'Editar nome no servidor' })),
    el('p', { class: 'nickname-subtitle', textContent: 'Escolha como você aparece em ' + serverName() + '.' }),
    el('div', { class: 'nickname-preview' }, previewAvatar, el('div', {}, display, el('small', { textContent: 'Nome de usuário: ' + username }))),
    el('label', { htmlFor: name.id, textContent: 'NOME NO SERVIDOR' }, name),
    el('p', { class: 'nickname-hint', textContent: 'Até 32 caracteres. Deixe em branco para usar seu nome de usuário.' }), reset, error,
    el('div', { class: 'confirm-actions' }, cancel, save));
    const overlay = el('div', { class: 'confirm-overlay nickname-overlay', onmousedown: (event) => { if (event.target === overlay) close(); } }, form);
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
      if (event.key === 'Tab') {
        const controls = [...form.querySelectorAll('input, button')].filter((control) => !control.disabled);
        const first = controls[0], last = controls.at(-1);
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    nicknameDialog = { close }; document.body.append(overlay); document.addEventListener('keydown', onKey, true); name.focus(); name.select();
  }

  $('#btn-members').onclick = () => {
    state.showMembers = !state.showMembers;
    localStorage.setItem('showMembers', state.showMembers);
    render();
    refreshTip($('#btn-members'));
  };

  // Janela "Criar canal"
  function openCreateChannel(type, categoryId = null) {
    if (!hasPerm('MANAGE_CHANNELS') || !guardLeave()) return;
    const form = $('#create-channel-form');
    form.previousFocus = document.activeElement;
    form.reset();
    form.querySelector(`input[name=ctype][value=${type}]`).checked = true;
    const select = channelNavigation.categorySelect(categoryId);
    select.id = 'create-channel-group';
    $('#create-channel-group').replaceWith(select);
    const updateGroup = () => { $('#create-channel-sub').textContent = 'em ' + select.selectedOptions[0].textContent; };
    select.onchange = updateGroup;
    updateGroup();
    $('#create-channel-roles').classList.add('hidden');
    $('#create-channel-role-list').replaceChildren(...state.server.roles.slice(1).map((r) => {
      const box = el('input', { type: 'checkbox' });
      box.dataset.role = r.id;
      return el('label', { class: 'chip selectable' }, box, el('span', { class: 'dot', style: { background: r.color || '#99aab5' } }), r.name);
    }));
    $('#create-channel').classList.remove('hidden');
    $('#create-channel-name').focus();
  }
  const closeCreateChannel = () => {
    if ($('#create-channel-form').busy) return;
    $('#create-channel').classList.add('hidden');
    const previous = $('#create-channel-form').previousFocus;
    if (previous?.isConnected && previous.getClientRects().length) previous.focus();
    else $('#server-header').focus();
  };
  $('#create-channel-close').onclick = closeCreateChannel;
  $('#create-channel-cancel').onclick = closeCreateChannel;
  $('#create-channel-private').onchange = (e) => $('#create-channel-roles').classList.toggle('hidden', !e.target.checked);
  $('#create-channel-name').oninput = (e) => {
    // Canais de texto usam nomes-com-hifen, como no Discord.
    if ($('#create-channel-form').ctype.value !== 'voice') e.target.value = e.target.value.toLowerCase().replace(/\s/g, '-');
  };
  $('#create-channel-form').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.busy) return;
    const type = form.ctype.value;
    const allowedRoles = $('#create-channel-private').checked
      ? [...$('#create-channel-role-list').querySelectorAll('input:checked')].map((b) => b.dataset.role) : [];
    form.busy = true;
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    let res;
    try {
      res = await call('channel', { action: 'create', type, name: $('#create-channel-name').value, allowedRoles,
        private: $('#create-channel-private').checked, categoryId: $('#create-channel-group').value || null, topic: $('#create-channel-topic').value });
    } finally { form.busy = false; submit.disabled = false; }
    if (!res) return;
    closeCreateChannel();
    if (type !== 'voice') openTextChannel(res.id);
  };
  $('#create-channel').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeCreateChannel(); }
    if (e.key !== 'Tab') return;
    const focusable = [...e.currentTarget.querySelectorAll('button, input, select, textarea')].filter((n) => !n.disabled && n.getClientRects().length);
    const first = focusable[0], last = focusable.at(-1);
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // ---------------- perfil e ações de um membro (estilo Discord) ----------------
  // Clique: cartão de perfil. Clique direito ou "⋯": menu de ações com submenus.
  const TIMEOUTS = [['60 segundos', 1], ['5 minutos', 5], ['10 minutos', 10], ['1 hora', 60], ['1 dia', 1440], ['1 semana', 10080]];
  const modAction = (m, action, value) => call('mod', { action, target: m.id, value });
  const voiceOf = (m) => state.server.voice.find((x) => x.accountId === m.id);
  const sameCall = (m) => { const v = voiceOf(m); return !!v && !!state.voiceChannel && v.channel === state.voiceChannel; };
  const sortedRoles = (m) => m.roles.map((id) => roleById(id)).filter(Boolean).sort((a, b) => roleIdx(b.id) - roleIdx(a.id));

  function setLocalMute(m, on) {
    on ? state.localMuted.add(m.id) : state.localMuted.delete(m.id);
    localStorage.setItem('localMuted', JSON.stringify([...state.localMuted]));
    applyAudio();
    render();
  }
  function setLocalVolume(m, value) {
    state.localVolume[m.id] = value;
    localStorage.setItem('localVolume', JSON.stringify(state.localVolume));
    applyAudio();
  }
  function mention(m) {
    if (!chatShown()) { state.view = 'chat'; render(); }
    if (state.home && !state.textChannel) return messageUser(m.id);
    insertAtCursor('@' + (m.username || m.name) + ' ');
  }
  async function kickMember(m) {
    if (await confirmDialog({ title: `Expulsar ${m.name}`, text: `${m.name} vai sair do servidor, mas pode entrar de novo com a mesma conta.`, confirm: 'Expulsar' })) modAction(m, 'kick');
  }
  async function banMember(m) {
    if (await confirmDialog({ title: `Banir ${m.name}`, text: `${m.name} não vai conseguir entrar mais no servidor. Dá para desfazer em Configurações do servidor → Banimentos.`, confirm: 'Banir' })) modAction(m, 'ban');
  }

  // ----- Submenu (fica fora do menu principal para não ser cortado pela rolagem) -----
  let submenuTimer = null;
  function closeSubmenu() {
    clearTimeout(submenuTimer);
    const sub = $('#context-submenu');
    sub.classList.add('hidden');
    leaveFullscreen(sub);
    document.querySelectorAll('#context-menu .menu-item.sub-open').forEach((n) => n.classList.remove('sub-open'));
  }
  function menuSub(label, icon, build) {
    const item = el('button', { type: 'button', class: 'menu-item has-sub' },
      el('span', { class: 'mi-label' }, icon ? Icon(icon, 18) : null, el('span', { textContent: label })), el('span', { class: 'mi-chev' }, Icon('chevronDown', 16)));
    const open = () => {
      clearTimeout(submenuTimer);
      const sub = $('#context-submenu');
      if (item.classList.contains('sub-open') && !sub.classList.contains('hidden')) return;
      closeSubmenu();
      item.classList.add('sub-open');
      sub.replaceChildren(...build());
      sub.classList.remove('hidden');
      intoFullscreen(sub);
      const r = item.getBoundingClientRect();
      const w = sub.offsetWidth, h = sub.offsetHeight;
      const left = r.right + 6 + w > innerWidth - 8 ? r.left - w - 6 : r.right + 6;
      sub.style.left = Math.max(8, left) + 'px';
      sub.style.top = Math.max(8, Math.min(r.top - 6, innerHeight - h - 8)) + 'px';
    };
    item.addEventListener('mouseenter', open);
    item.addEventListener('mouseleave', () => { submenuTimer = setTimeout(closeSubmenu, 250); });
    item.addEventListener('click', (e) => { e.stopPropagation(); open(); });
    return item;
  }
  $('#context-submenu').addEventListener('mouseenter', () => clearTimeout(submenuTimer));
  $('#context-submenu').addEventListener('mouseleave', () => { submenuTimer = setTimeout(closeSubmenu, 250); });

  // Item com marcação à direita (como "Silenciar no servidor ✓" no Discord).
  const menuToggle = (label, icon, on, onclick, cls = '') => el('button', { type: 'button', class: 'menu-item toggle ' + cls, role: 'menuitemcheckbox', ariaChecked: String(on), onclick: async () => { closeMenu(); await onclick(); } },
    el('span', { class: 'mi-label' }, icon ? Icon(icon, 18) : null, el('span', { textContent: label })), el('span', { class: 'mi-check' + (on ? ' on' : '') }));
  const menuAction = (label, icon, onclick, cls = '') => el('button', { type: 'button', class: 'menu-item ' + cls, onclick: async () => { closeMenu(); await onclick(); } },
    el('span', { class: 'mi-label' }, icon ? Icon(icon, 18) : null, el('span', { textContent: label })));

  function openMemberMenu(accountId, e) {
    e.preventDefault();
    e.stopPropagation();
    const m = member(accountId);
    if (!m) return;
    closeProfile();
    const menu = $('#context-menu');
    const self = m.id === state.me.accountId;
    const v = voiceOf(m);
    const sep = () => el('div', { class: 'menu-sep' });
    const groups = [];

    groups.push([
      menuAction('Perfil', 'userCog', () => openProfile(m.id, { x: e.clientX, y: e.clientY })),
      self && !state.home ? menuAction('Editar nome no servidor', 'pencil', openNicknameEditor) : null,
      !self && canSend() && !state.home ? menuAction('Mencionar', 'at', () => mention(m)) : null,
    ]);
    if (!self) groups.push(socialMenuItems(m));

    if (!self) {
      const local = [];
      if (sameCall(m)) {
        const vol = Math.round((state.localVolume[m.id] ?? 1) * 100);
        const label = el('span', { textContent: `${vol}%` });
        const range = el('input', { type: 'range', min: 0, max: 100, value: vol, ariaLabel: 'Volume do usuário' });
        range.oninput = () => { label.textContent = range.value + '%'; setLocalVolume(m, range.value / 100); };
        local.push(el('div', { class: 'menu-range' }, el('div', { class: 'menu-range-head' }, el('span', { textContent: 'Volume do usuário' }), label), range));
      }
      local.push(menuToggle('Mutar para mim', 'volumeX', state.localMuted.has(m.id), () => setLocalMute(m, !state.localMuted.has(m.id))));
      groups.push(local);
    }

    const actOn = canActOn(m);
    const mod = [];
    if (hasPerm('MUTE_MEMBERS') && actOn) {
      mod.push(menuToggle('Silenciar no servidor', 'micOff', !!m.serverMuted, () => modAction(m, 'serverMute', !m.serverMuted), 'danger-check'));
      mod.push(menuToggle('Ensurdecer no servidor', 'headphonesOff', !!m.serverDeafened, () => modAction(m, 'serverDeafen', !m.serverDeafened), 'danger-check'));
    }
    if (hasPerm('MOVE_MEMBERS') && actOn && v) {
      const others = state.server.channels.filter((c) => c.type === 'voice' && c.id !== v.channel);
      if (others.length) mod.push(menuSub('Mover para', 'volume', () => others.map((c) => menuAction(c.name, 'volume', () => modAction(m, 'move', c.id)))));
      mod.push(menuAction('Desconectar da voz', 'phone', () => modAction(m, 'disconnect'), 'danger'));
    }
    if (hasPerm('TIMEOUT') && !self && iOutrank(m)) {
      mod.push(timedOut(m)
        ? menuAction('Remover castigo', 'refresh', () => modAction(m, 'timeout', 0))
        : menuSub(`Castigar ${m.name}`, 'pause', () => [el('div', { class: 'menu-section', textContent: 'NÃO FALA NEM ESCREVE POR' }), ...TIMEOUTS.map(([label, min]) => menuAction(label, null, () => modAction(m, 'timeout', min)))]));
    }
    if (hasPerm('MANAGE_ROLES') && actOn && state.server.roles.length > 1) {
      mod.push(menuSub('Cargos', 'crown', () => {
        const myTop = topPos(meMember());
        return state.server.roles.slice(1).map((r, i) => ({ r, i: i + 1 })).reverse().map(({ r, i }) => {
          const current = member(m.id) || m;
          const has = current.roles.includes(r.id);
          const box = el('input', { type: 'checkbox', class: 'ds-check', checked: has, disabled: i >= myTop });
          box.onchange = () => {
            const now = member(m.id) || m;
            modAction(m, 'setRoles', box.checked ? [...now.roles, r.id] : now.roles.filter((x) => x !== r.id));
          };
          return el('label', { class: 'menu-check' + (i >= myTop ? ' disabled' : '') }, el('span', { class: 'dot', style: { background: r.color || '#99aab5' } }), el('span', { class: 'grow', textContent: r.name }), box);
        });
      }));
    }
    if (mod.length) groups.push(mod);

    const danger = [];
    if (hasPerm('KICK') && !self && iOutrank(m)) danger.push(menuAction(`Expulsar ${m.name}`, 'x', () => kickMember(m), 'danger'));
    if (hasPerm('BAN') && !self && iOutrank(m)) danger.push(menuAction(`Banir ${m.name}`, 'lock', () => banMember(m), 'danger'));
    if (danger.length) groups.push(danger);

    const items = [];
    for (const g of groups.map((list) => list.filter(Boolean)).filter((list) => list.length)) {
      if (items.length) items.push(sep());
      items.push(...g);
    }
    menu.replaceChildren(...items);
    menu.classList.add('member-menu');
    showMenuAt(e.clientX, e.clientY);
  }

  // ----- Cartão de perfil -----
  let profileFor = null;
  function closeProfile() {
    profileFor = null;
    $('#profile-card').classList.add('hidden');
  }
  function openProfile(accountId, anchor) {
    const m = member(accountId);
    if (!m) return;
    closeMenu();
    profileFor = { id: accountId, anchor };
    renderProfile();
    placeProfile(anchor);
  }
  // Abre ao lado do que foi clicado (à esquerda da lista de membros, à direita do chat).
  function placeProfile(anchor) {
    const card = $('#profile-card');
    const w = card.offsetWidth, h = card.offsetHeight;
    let x, y;
    if (anchor instanceof Element) {
      const r = anchor.getBoundingClientRect();
      x = r.left > innerWidth / 2 ? r.left - w - 12 : r.right + 12;
      y = r.top - 12;
    } else {
      x = anchor.x + 12;
      y = anchor.y - 40;
    }
    card.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + 'px';
    card.style.top = Math.max(8, Math.min(y, innerHeight - h - 8)) + 'px';
  }
  function renderProfile() {
    const card = $('#profile-card');
    const m = profileFor && member(profileFor.id);
    if (!m) return closeProfile();
    const self = m.id === state.me.accountId;
    const v = voiceOf(m);
    const room = v && channelById(v.channel);
    const color = m.color || '#5865f2';
    const presence = [presenceOf(m), room && presenceOf(m) !== 'offline' ? 'Em ' + room.name : presenceLabel(m)];
    const statusText = statusTextOf(m);
    const canManageRoles = hasPerm('MANAGE_ROLES') && canActOn(m);
    const myTop = topPos(meMember());
    const roles = sortedRoles(m);
    const removeRole = (r) => modAction(m, 'setRoles', m.roles.filter((x) => x !== r.id));

    const roleChips = roles.map((r) => el('span', { class: 'pc-role' },
      el('span', { class: 'dot', style: { background: r.color || '#99aab5' } }), el('span', { textContent: r.name }),
      canManageRoles && roleIdx(r.id) < myTop ? el('button', { type: 'button', class: 'pc-role-x', ariaLabel: 'Tirar o cargo ' + r.name, tip: 'Tirar cargo', onclick: () => removeRole(r) }, Icon('x', 12)) : null));
    const addable = canManageRoles ? state.server.roles.slice(1).filter((r) => !m.roles.includes(r.id) && roleIdx(r.id) < myTop) : [];
    if (addable.length) {
      roleChips.push(el('button', { type: 'button', class: 'pc-role add', tip: 'Adicionar cargo', ariaLabel: 'Adicionar cargo', onclick: (e) => {
        e.stopPropagation();
        const menu = $('#context-menu');
        menu.replaceChildren(el('div', { class: 'menu-section', textContent: 'ADICIONAR CARGO' }),
          ...addable.slice().reverse().map((r) => el('button', { type: 'button', class: 'menu-item', onclick: () => { closeMenu(); modAction(m, 'setRoles', [...m.roles, r.id]); } },
            el('span', { class: 'mi-label' }, el('span', { class: 'dot', style: { background: r.color || '#99aab5' } }), el('span', { textContent: r.name })))));
        menu.classList.add('member-menu');
        const rect = e.currentTarget.getBoundingClientRect();
        showMenuAt(rect.left, rect.bottom + 6);
      } }, Icon('plus', 14)));
    }

    const voiceBox = !self && sameCall(m) ? (() => {
      const vol = Math.round((state.localVolume[m.id] ?? 1) * 100);
      const value = el('span', { class: 'pc-vol-value', textContent: vol + '%' });
      const range = el('input', { type: 'range', min: 0, max: 100, value: vol, ariaLabel: 'Volume de ' + m.name });
      range.oninput = () => { value.textContent = range.value + '%'; setLocalVolume(m, range.value / 100); };
      return el('div', { class: 'pc-section' },
        el('div', { class: 'pc-label', textContent: 'VOLUME PARA VOCÊ' }),
        el('div', { class: 'pc-volume' }, Icon('volume', 18), range, value),
        el('label', { class: 'pc-switch' }, el('span', { textContent: 'Mutar para mim' }),
          (() => { const t = el('input', { type: 'checkbox', class: 'ds-switch', checked: state.localMuted.has(m.id) }); t.onchange = () => setLocalMute(m, t.checked); return t; })()));
    })() : null;

    const actions = [];
    if (self) actions.push(el('button', { type: 'button', class: 'pc-btn primary', onclick: () => { closeProfile(); $('#btn-settings').click(); } }, Icon('pencil', 16), 'Editar perfil'),
      el('button', { type: 'button', class: 'pc-btn', onclick: (e) => {
        // O menu abre colado ao cartão (do lado que tiver espaço), alinhado ao botão; o perfil continua aberto.
        const b = e.currentTarget.getBoundingClientRect(), c = card.getBoundingClientRect();
        openStatusMenu(0, 0);
        // offsetWidth/Height: o tamanho real, sem a escala da animação de entrada.
        const menu = $('#context-menu'), w = menu.offsetWidth, h = menu.offsetHeight;
        showMenuAt(c.left - w - 8 >= 8 ? c.left - w - 8 : c.right + 8, b.bottom - h);
      } }, el('span', { class: 'status-glyph ' + presence[0] }), 'Mudar status'));
    else {
      const rel = relation(m.id);
      const social = (icon, label, run, primary = true) => actions.push(el('button', { type: 'button', class: 'pc-btn' + (primary ? ' primary' : ''), onclick: () => { closeProfile(); run(); } }, Icon(icon, 16), label));
      if (rel === 'friend') social('message', 'Enviar mensagem', () => messageUser(m.id));
      else if (rel === 'none') social('userPlus', 'Adicionar amigo', () => friendRequest({ id: m.id }));
      else if (rel === 'incoming') social('check', 'Aceitar pedido', () => acceptFriend(m));
      else if (rel === 'outgoing') social('x', 'Cancelar pedido', () => declineFriend(m), false);
      else social('ban', 'Desbloquear', () => unblockUser(m), false);
      if (canSend() && !state.home) actions.push(el('button', { type: 'button', class: 'pc-btn', onclick: () => { closeProfile(); mention(m); } }, Icon('at', 16), 'Mencionar'));
      if (!sameCall(m)) actions.push(el('button', { type: 'button', class: 'pc-btn', onclick: () => { setLocalMute(m, !state.localMuted.has(m.id)); renderProfile(); } },
        Icon(state.localMuted.has(m.id) ? 'volume' : 'volumeX', 16), state.localMuted.has(m.id) ? 'Desmutar para mim' : 'Mutar para mim'));
    }

    card.style.setProperty('--pc-color', color);
    Finish.light(card, m.avatarUrl, m.color);
    // O banner é reaproveitado enquanto for o mesmo: refazê-lo reiniciaria a animação de um GIF a cada atualização.
    let banner = card.querySelector(':scope > .pc-banner');
    const bannerKey = m.id + '|' + (m.bannerUrl || '') + '|' + JSON.stringify(m.bannerCrop || null);
    if (!banner || banner.dataset.key !== bannerKey) {
      banner = el('div', { class: 'pc-banner', data: { key: bannerKey } },
        el('div', { class: 'pc-top-actions' },
          el('button', { type: 'button', class: 'pc-icon-btn', tip: 'Mais', ariaLabel: 'Mais ações', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); openMemberMenu(m.id, { preventDefault() {}, stopPropagation() {}, clientX: r.left, clientY: r.bottom + 6 }); } }, el('span', { class: 'kebab', textContent: '⋯' }))));
    }
    setBannerContents(banner, m.bannerUrl, m.bannerCrop);
    // O fundo também fica montado, para o GIF não recomeçar a cada atualização do perfil.
    const background = card.querySelector(':scope > .pc-bg') || el('div', { class: 'pc-bg', ariaHidden: true });
    setBackgroundContents(background, card, m.backgroundUrl, m.backgroundCrop);
    let avatarRow = card.querySelector(':scope > .pc-avatar-row');
    if (!avatarRow) avatarRow = el('div', { class: 'pc-avatar-row' }, el('div', { class: 'pc-avatar' }, avatar(m), el('span', { class: 'pc-status' })));
    setAvatarContents(avatarRow.querySelector('.avatar'), m.avatarUrl, m.name, m.avatarCrop);
    avatarRow.querySelector('.avatar').style.background = m.color;
    const status = avatarRow.querySelector('.pc-status'); status.className = 'pc-status ' + presence[0]; status.dataset.tip = presence[1];
    // Keep animated images mounted while the rest of the profile updates.
    for (const child of [...card.children]) if (child !== banner && child !== background && child !== avatarRow) child.remove();
    if (banner.parentNode !== card) card.prepend(banner);
    if (background.parentNode !== card) banner.after(background);
    if (avatarRow.parentNode !== card) card.append(avatarRow);
    card.append(
      el('div', { class: 'pc-body' },
        el('div', { class: 'pc-name', textContent: m.name, style: { color: nameColor(m) || '' } }),
        m.nickname ? el('div', { class: 'pc-username', textContent: 'Nome de usuário: ' + m.username }) : null,
        statusText ? el('div', { class: 'pc-status-text' + (self ? ' editable' : ''), tip: self ? 'Editar frase de status' : undefined, onclick: self ? () => { closeProfile(); openStatusTextEditor(); } : undefined }, statusText) : null,
        el('div', { class: 'pc-tags' },
          isOwner(m.id) ? el('span', { class: 'pc-tag owner' }, Icon('crown', 12), 'Dono do servidor') : null,
          el('span', { class: 'pc-tag ' + presence[0] }, el('span', { class: 'pc-dot ' + presence[0] }), presence[1]),
          m.serverMuted ? el('span', { class: 'pc-tag warn' }, Icon('micOff', 12), 'Silenciado') : null,
          m.serverDeafened ? el('span', { class: 'pc-tag warn' }, Icon('headphonesOff', 12), 'Ensurdecido') : null),
        timedOut(m) ? el('div', { class: 'pc-timeout' }, Icon('pause', 14), el('span', { textContent: 'De castigo até ' + formatUntil(m.timeoutUntil) })) : null,
        el('div', { class: 'pc-panel' },
          m.activity ? el('div', { class: 'pc-section' }, el('div', { class: 'pc-label', textContent: 'JOGANDO AGORA' }),
            el('div', { class: 'pc-playing' }, el('span', { class: 'pc-playing-icon' }, Icon('gamepad', 22)),
              el('div', { class: 'pc-playing-text' }, el('strong', { textContent: m.activity.name }), el('span', { textContent: playingSince(m.activity.since) })))) : null,
          m.bio ? el('div', { class: 'pc-section' }, el('div', { class: 'pc-label', textContent: 'SOBRE MIM' }), el('div', { class: 'pc-bio' }, Format.render(m.bio, fmtCtx)))
            : self ? el('button', { type: 'button', class: 'pc-bio-add', onclick: () => { closeProfile(); closePanels(); preferences.open('profile').then(() => $('#profile-bio').focus()); } }, Icon('pencil', 14), 'Escrever o seu Sobre mim') : null,
          m.since ? el('div', { class: 'pc-section' }, el('div', { class: 'pc-label', textContent: 'MEMBRO DESDE' }),
            el('div', { class: 'pc-since' }, el('span', { class: 'pc-server-mini', textContent: initials(serverName()) }), new Date(m.since).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' }))) : null,
          el('div', { class: 'pc-section' }, el('div', { class: 'pc-label', textContent: roles.length ? `CARGOS — ${roles.length}` : 'CARGOS' }),
            el('div', { class: 'pc-roles' }, roleChips.length ? roleChips : el('span', { class: 'muted-text', textContent: 'Sem cargos' }))),
          state.home ? null : salon.profileSection(m.id, () => profileFor?.id === m.id && renderProfile()),
          voiceBox),
        actions.length ? el('div', { class: 'pc-actions' }, actions) : null));
    card.classList.remove('hidden');
  }
  document.addEventListener('mousedown', (e) => {
    if (!profileFor || e.target.closest('#profile-card, #context-menu, #context-submenu, .confirm-overlay')) return;
    closeProfile();
    // No toque o cartão fica sobre um véu escuro: tocar fora só fecha o cartão, sem abrir o link ou o perfil que está atrás.
    if (!hasMouse()) {
      const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
      document.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => document.removeEventListener('click', swallow, true), 400);
    }
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && profileFor) closeProfile(); });

  // offsetWidth/Height: o tamanho real do menu. O retângulo da tela ainda está na escala da animação
  // de entrada, e com ele o menu passava alguns pixels da borda (no celular, cortado do lado direito).
  function showMenuAt(x, y) {
    const menu = $('#context-menu');
    menu.classList.remove('hidden');
    intoFullscreen(menu);
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
  }

  // ---------------- configurações do servidor e do canal (estilo Discord) ----------------
  // Uma tela cheia com menu lateral. Edições de nome, cor, permissões e acesso ficam num
  // rascunho: a barra "alterações não salvas" aparece e só "Salvar alterações" envia.
  const PERM_INFO = {
    ADMIN: ['Administrador', 'Dá todas as permissões e ignora as restrições dos canais. Cuidado: é uma permissão perigosa.'],
    MANAGE_ROLES: ['Gerenciar cargos', 'Permite criar, editar e apagar cargos abaixo do cargo mais alto do membro, e dar ou tirar esses cargos.'],
    MANAGE_CHANNELS: ['Gerenciar canais', 'Permite criar, renomear, tornar privados e excluir canais.'],
    KICK: ['Expulsar membros', 'Permite remover membros do servidor. Eles podem entrar de novo.'],
    BAN: ['Banir membros', 'Permite banir membros de forma permanente e ver a lista de banimentos.'],
    TIMEOUT: ['Castigar membros', 'Quem está de castigo não envia mensagens, não fala e não transmite por um tempo.'],
    SEND_MESSAGES: ['Enviar mensagens', 'Permite enviar mensagens, arquivos e reações nos canais de texto.'],
    MANAGE_MESSAGES: ['Gerenciar mensagens', 'Permite apagar mensagens de outros membros.'],
    MUDAE: ['Usar o Mudae', 'Permite rodar personagens ($w, $h, $m), casar com eles e ver haréns nos canais de texto.'],
    MANAGE_MUDAE: ['Gerenciar o Mudae', 'Permite liberar as cartas de quem saiu do servidor, na aba Ranking do Salão. As cartas voltam para a roleta.'],
    MENTION_EVERYONE: ['Mencionar @everyone e @here', 'Permite notificar todo mundo do servidor de uma vez.'],
    CONNECT: ['Conectar', 'Permite entrar nos canais de voz.'],
    SPEAK: ['Falar', 'Permite falar nos canais de voz. Sem ela, o membro só escuta.'],
    STREAM: ['Vídeo', 'Permite ligar a câmera e compartilhar a tela nos canais de voz.'],
    SOUNDBOARD: ['Usar efeitos sonoros', 'Permite tocar os efeitos do soundboard (grilo, trovão…) na chamada.'],
    MANAGE_SOUNDBOARD: ['Gerenciar efeitos sonoros', 'Permite adicionar e remover os efeitos personalizados deste servidor.'],
    MANAGE_EMOJIS: ['Gerenciar emojis', 'Permite adicionar, renomear e remover os emojis próprios deste servidor.'],
    MUSIC: ['Usar o DJ', 'Permite pedir músicas do YouTube na chamada e pausar, pular ou parar o DJ para a sala toda.'],
    MUTE_MEMBERS: ['Silenciar e ensurdecer membros', 'Permite silenciar ou ensurdecer outras pessoas para todo o servidor.'],
    MOVE_MEMBERS: ['Mover membros', 'Permite mover e desconectar membros entre canais de voz.'],
  };
  const PERM_GROUPS = [
    ['Permissões gerais do servidor', ['ADMIN', 'MANAGE_ROLES', 'MANAGE_CHANNELS', 'MANAGE_SOUNDBOARD', 'MANAGE_EMOJIS']],
    ['Permissões de membros', ['KICK', 'BAN', 'TIMEOUT']],
    ['Permissões de canais de texto', ['SEND_MESSAGES', 'MANAGE_MESSAGES', 'MENTION_EVERYONE', 'MUDAE', 'MANAGE_MUDAE']],
    ['Permissões de canais de voz', ['CONNECT', 'SPEAK', 'STREAM', 'SOUNDBOARD', 'MUSIC', 'MUTE_MEMBERS', 'MOVE_MEMBERS']],
  ];
  const ROLE_COLORS = ['#1abc9c', '#2ecc71', '#3498db', '#9b59b6', '#e91e63', '#f1c40f', '#e67e22', '#e74c3c', '#95a5a6', '#607d8b',
    '#11806a', '#1f8b4c', '#206694', '#71368a', '#ad1457', '#c27c0e', '#a84300', '#992d22', '#979c9f', '#546e7a'];
  const SERVER_PAGES = [
    { id: 'overview', label: 'Visão geral', icon: 'settings', perm: null },
    { id: 'roles', label: 'Cargos', icon: 'crown', perm: 'MANAGE_ROLES' },
    { id: 'channels', label: 'Canais', icon: 'hash', perm: 'MANAGE_CHANNELS' },
    { id: 'soundboard', label: 'Efeitos sonoros', icon: 'music', perm: 'MANAGE_SOUNDBOARD' },
    { id: 'emojis', label: 'Emojis', icon: 'smile', perm: 'MANAGE_EMOJIS' },
    { id: 'members', label: 'Membros', icon: 'users', perm: null },
    { id: 'bans', label: 'Banimentos', icon: 'lock', perm: 'BAN', group: 'MODERAÇÃO' },
  ];
  const ADMIN_PERMS = ['ADMIN', 'MANAGE_ROLES', 'MANAGE_CHANNELS', 'MANAGE_SOUNDBOARD', 'MANAGE_EMOJIS', 'BAN', 'KICK', 'TIMEOUT'];
  const admin = { mode: 'server', page: 'overview', channelId: null, roleId: null, roleTab: 'display', draft: null, base: null, draftKey: null, search: {}, busy: false };
  const serverName = () => state.server?.serverName || 'Resenha';
  const canAdmin = () => ADMIN_PERMS.some(hasPerm);
  const adminOpen = () => !$('#server-settings').classList.contains('hidden');
  const dirty = () => !!admin.draft && JSON.stringify(admin.draft) !== JSON.stringify(admin.base);

  // Rascunho do editor atual. Se ninguém mexeu, acompanha o que chega do servidor.
  function useDraft(key, fromServer) {
    const base = fromServer();
    if (admin.draftKey !== key || !dirty()) {
      admin.draftKey = key;
      admin.base = base;
      admin.draft = structuredClone(base);
    } else {
      admin.base = base;
    }
    return admin.draft;
  }
  function resetDraft() {
    admin.draft = admin.base ? structuredClone(admin.base) : null;
    renderServerSettings(true);
  }
  // Com alterações pendentes, sair da tela não é permitido: a barra chacoalha, como no Discord.
  function guardLeave() {
    if (!dirty()) return true;
    const bar = $('#admin-savebar');
    bar.classList.remove('shake');
    void bar.offsetWidth;
    bar.classList.add('shake');
    return false;
  }
  function clearDraft() {
    admin.draft = admin.base = admin.draftKey = null;
  }
  function go(update) {
    if (!guardLeave()) return;
    clearDraft();
    Object.assign(admin, update);
    renderServerSettings(true);
    $('#settings-body').scrollTop = 0;
  }

  function openServerSettings(page) {
    if (!canAdmin()) return;
    clearDraft();
    Object.assign(admin, { mode: 'server', page: page || 'overview', roleId: null, roleTab: 'display', search: {} });
    $('#server-settings').classList.remove('hidden');
    renderServerSettings(true);
  }
  function openChannelSettings(id, page = 'overview') {
    if (!hasPerm('MANAGE_CHANNELS')) return;
    clearDraft();
    Object.assign(admin, { mode: 'channel', channelId: id, page, search: {} });
    $('#server-settings').classList.remove('hidden');
    renderServerSettings(true);
  }
  function closeServerSettings() {
    if (!guardLeave()) return false;
    clearDraft();
    $('#server-settings').classList.add('hidden');
    return true;
  }
  $('#server-settings-close').onclick = () => closeServerSettings();

  // Confirmação dentro do app (no lugar do confirm() do navegador).
  function confirmDialog({ title, text, confirm = 'Confirmar', danger = true }) {
    return new Promise((resolve) => {
      const done = (value) => { Motion.leave(overlay); document.removeEventListener('keydown', onKey, true); resolve(value); };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(true); }
      };
      const overlay = el('div', { class: 'confirm-overlay', onmousedown: (e) => e.target === overlay && done(false) },
        el('div', { class: 'confirm-card', role: 'alertdialog', ariaModal: 'true' },
          el('h2', { textContent: title }),
          el('p', { textContent: text }),
          el('div', { class: 'confirm-actions' },
            el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancelar', onclick: () => done(false) }),
            el('button', { type: 'button', class: danger ? 'btn-danger' : 'btn-primary', textContent: confirm, onclick: () => done(true) }))));
      document.body.append(overlay);
      document.addEventListener('keydown', onKey, true);
      overlay.querySelector('.confirm-actions button:last-child').focus();
    });
  }

  // Interruptor no estilo Discord.
  function toggle(checked, onchange, disabled = false, label = '') {
    const input = el('input', { type: 'checkbox', class: 'ds-switch', checked, disabled, ariaLabel: label });
    input.onchange = () => onchange(input.checked);
    return input;
  }

  function pageHead(title, description, ...actions) {
    return el('div', { class: 'admin-head' },
      el('div', {}, el('h1', { textContent: title }), description ? el('p', { class: 'section-description', textContent: description }) : null),
      actions.length ? el('div', { class: 'admin-head-actions' }, actions) : null);
  }
  function searchBox(key, placeholder, onInput) {
    const input = el('input', { type: 'search', class: 'admin-search', placeholder, value: admin.search[key] || '', ariaLabel: placeholder });
    input.oninput = () => { admin.search[key] = input.value; onInput(); };
    return input;
  }
  const matches = (text, key) => !admin.search[key] || text.toLowerCase().includes(admin.search[key].trim().toLowerCase());
  const membersWith = (roleId) => state.server.members.filter((m) => m.roles.includes(roleId));

  function renderServerSettings(force = false) {
    if (!state.server || !adminOpen()) return;
    if (!canAdmin()) { clearDraft(); return $('#server-settings').classList.add('hidden'); }
    const body = $('#settings-body');
    // Não redesenha embaixo de quem está digitando (o rascunho guarda o valor, mas o foco se perderia).
    if (!force && body.contains(document.activeElement) && document.activeElement.matches('input[type=text], input[type=search], input:not([type]), textarea, select')) return;
    if (admin.mode === 'channel' && !channelById(admin.channelId)) { admin.mode = 'server'; admin.page = 'channels'; clearDraft(); }
    if (admin.mode === 'server') {
      const page = SERVER_PAGES.find((p) => p.id === admin.page);
      if (!page || (page.perm && !hasPerm(page.perm))) admin.page = 'overview';
    }
    const scroll = body.scrollTop;
    renderAdminNav();
    const content = admin.mode === 'channel' ? channelPage() : {
      overview: overviewPage, roles: rolesPage, channels: channelsPage, soundboard: soundboardPage, emojis: emojisPage, members: membersPage, bans: bansPage,
    }[admin.page]();
    body.replaceChildren(content);
    body.scrollTop = scroll;
    renderSavebar();
  }

  function renderAdminNav() {
    const nav = $('#admin-nav');
    const navButton = (label, icon, active, onclick, cls = '') => el('button', { type: 'button', ariaLabel: label, class: (active ? 'active ' : '') + cls, onclick }, icon ? Icon(icon, 18) : null, el('span', { textContent: label }));
    if (admin.mode === 'channel') {
      const c = channelById(admin.channelId);
      nav.replaceChildren(
        el('div', { class: 'admin-nav-title' }, Icon(c.type === 'text' ? 'hash' : 'volume', 16), el('span', { textContent: c.name })),
        el('div', { class: 'settings-nav-label', textContent: c.type === 'text' ? 'CANAL DE TEXTO' : 'CANAL DE VOZ' }),
        el('nav', { ariaLabel: 'Seções do canal' },
          navButton('Visão geral', 'settings', admin.page === 'overview', () => go({ page: 'overview' })),
          navButton('Permissões', 'lock', admin.page === 'permissions', () => go({ page: 'permissions' }))),
        el('div', { class: 'settings-nav-bottom' },
          canAdmin() ? navButton('Voltar ao servidor', 'chevronDown', false, () => go({ mode: 'server', page: 'channels' }), 'admin-back') : null,
          navButton('Excluir canal', 'trash', false, () => deleteChannel(c), 'danger')));
      return;
    }
    const items = [];
    let group = null;
    for (const p of SERVER_PAGES) {
      if (p.perm && !hasPerm(p.perm)) continue;
      if (p.group && p.group !== group) items.push(el('div', { class: 'settings-nav-label', textContent: (group = p.group) }));
      items.push(navButton(p.label, p.icon, admin.page === p.id, () => go({ page: p.id, roleId: null })));
    }
    nav.replaceChildren(
      el('div', { class: 'admin-nav-title' }, el('span', { textContent: serverName().toUpperCase() })),
      el('div', { class: 'settings-nav-label', textContent: 'CONFIGURAÇÕES DO SERVIDOR' }),
      el('nav', { ariaLabel: 'Seções do servidor' }, items),
      ...(isOwner(state.me.accountId) ? [el('div', { class: 'settings-nav-bottom' },
        navButton('Excluir servidor', 'trash', false, deleteCurrentServer, 'danger'))] : []));
  }

  function renderSavebar() {
    const bar = $('#admin-savebar');
    const show = dirty();
    bar.classList.toggle('hidden', !show);
    bar.querySelector('#admin-save').disabled = admin.busy;
  }
  $('#admin-reset').onclick = () => resetDraft();
  $('#admin-savebar').addEventListener('animationend', (e) => e.animationName === 'savebar-shake' && $('#admin-savebar').classList.remove('shake'));
  $('#admin-save').onclick = () => saveDraft();

  async function saveDraft() {
    if (!dirty() || admin.busy) return;
    const d = admin.draft;
    admin.busy = true;
    renderSavebar();
    let res;
    try {
      if (admin.draftKey === 'server') {
        const iconChanged = d.icon !== admin.base.icon;
        res = await call('server:update', { name: d.name, ...(iconChanged ? { icon: d.icon || null } : {}) });
      }
      else if (admin.draftKey.startsWith('role:')) res = await call('role', { action: 'update', id: d.id, name: d.name, color: d.color, hoist: d.hoist, perms: d.perms });
      else if (admin.draftKey.startsWith('channel:')) res = await call('channel', { action: 'update', id: d.id, name: d.name,
        private: d.private, allowedRoles: d.private ? d.allowedRoles : [], categoryId: d.categoryId, topic: d.topic });
    } finally {
      admin.busy = false;
    }
    if (!res) return renderSavebar();
    // O servidor já mandou o estado novo antes da confirmação: o rascunho vira a base.
    admin.draftKey = null;
    toast('Alterações salvas', 'info');
    renderServerSettings(true);
  }

  // ----- Visão geral -----
  function overviewPage() {
    const d = useDraft('server', () => ({ name: serverName(), icon: state.server.serverIcon || '' }));
    const s = state.server;
    const owner = member(s.ownerId);
    const name = el('input', { type: 'text', value: d.name, maxLength: 32, disabled: !hasPerm('ADMIN'), ariaLabel: 'Nome do servidor' });
    name.oninput = () => { d.name = name.value; renderSavebar(); };
    const stat = (value, label, icon) => el('div', { class: 'admin-stat' }, Icon(icon, 20), el('strong', { textContent: String(value) }), el('span', { textContent: label }));
    return el('section', {},
      pageHead('Visão geral do servidor', 'Informações básicas do servidor e de quem está nele.'),
      serverIconEditor(d),
      el('div', { class: 'admin-field' },
        el('label', { class: 'admin-label', textContent: 'NOME DO SERVIDOR' }), name,
        hasPerm('ADMIN') ? null : el('span', { class: 'hint', textContent: 'Só administradores podem mudar o nome e o ícone.' })),
      el('div', { class: 'admin-stats' },
        stat(s.members.length, 'membros', 'users'),
        stat(s.members.filter((m) => m.online).length, 'online agora', 'signal'),
        stat(s.channels.length, 'canais', 'hash'),
        stat(s.roles.length - 1, 'cargos', 'crown')),
      owner ? el('div', { class: 'setting-group admin-owner' },
        el('h3', { textContent: 'Dono do servidor' }),
        el('div', { class: 'admin-member-line' }, avatar(owner), el('span', { class: 'grow', textContent: owner.name }), Icon('crown', 16))) : null);
  }

  // Ícone grande clicável, como no Discord: "ALTERAR ÍCONE" ao passar o mouse.
  function serverIconEditor(d) {
    const canEdit = hasPerm('ADMIN');
    const preview = el('div', { class: 'server-icon-big' + (d.icon ? ' has-image' : '') });
    setAvatarContents(preview, d.icon, d.name || serverName());
    const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true });
    const status = el('span', { class: 'hint icon-status' });
    file.onchange = async () => {
      const chosen = file.files[0];
      file.value = '';
      if (!chosen) return;
      status.textContent = 'Preparando a imagem…';
      try {
        d.icon = await cropToSquarePng(chosen);
        status.textContent = '';
        renderServerSettings(true);
      } catch {
        status.textContent = 'Use uma imagem PNG, JPG, WebP ou GIF de até 8 MB.';
      }
    };
    const pick = () => canEdit && file.click();
    return el('div', { class: 'server-icon-editor' },
      el('button', { type: 'button', class: 'server-icon-button', disabled: !canEdit, ariaLabel: 'Alterar ícone do servidor', onclick: pick },
        preview, canEdit ? el('span', { class: 'server-icon-hover' }, Icon('camera', 20), el('span', { textContent: 'ALTERAR ÍCONE' })) : null),
      canEdit ? el('div', { class: 'server-icon-actions' },
        el('strong', { textContent: 'Ícone do servidor' }),
        el('span', { class: 'hint', textContent: 'Aparece na faixa de servidores e na aba do navegador. Use uma imagem quadrada de pelo menos 256×256; o centro é recortado.' }),
        el('div', { class: 'row-actions' },
          el('button', { type: 'button', class: 'btn-primary small', textContent: 'Enviar imagem', onclick: pick }),
          d.icon ? el('button', { type: 'button', class: 'link-btn', textContent: 'Remover', onclick: () => { d.icon = ''; renderServerSettings(true); } }) : null),
        status) : null,
      file);
  }

  // ----- Cargos -----
  function rolesPage() {
    if (admin.roleId && roleById(admin.roleId)) return roleEditor();
    admin.roleId = null;
    const roles = state.server.roles;
    const myTop = topPos(meMember());
    const list = el('div', { class: 'admin-table' });
    const fill = () => {
      const rows = [...roles].reverse().filter((r) => r.id !== 'everyone' && matches(r.name, 'roles'));
      list.replaceChildren(
        el('div', { class: 'admin-table-head' }, el('span', { class: 'grow', textContent: `CARGOS — ${roles.length - 1}` }), el('span', { class: 'col-members', textContent: 'MEMBROS' }), el('span', { class: 'col-actions' })),
        ...rows.map((r) => {
          const count = membersWith(r.id).length;
          const locked = roleIdx(r.id) >= myTop;
          return el('div', { class: 'admin-row clickable', tabIndex: 0, onclick: () => go({ roleId: r.id, roleTab: 'display' }), onkeydown: (e) => e.key === 'Enter' && go({ roleId: r.id, roleTab: 'display' }) },
            el('span', { class: 'role-shield', style: { color: r.color || '#99aab5' } }, Icon('crown', 18)),
            el('span', { class: 'grow role-name', textContent: r.name }, locked ? el('span', { class: 'admin-badge', textContent: 'acima de você' }) : null),
            el('span', { class: 'col-members' }, el('span', { textContent: String(count) }), Icon('users', 16)),
            el('span', { class: 'col-actions' }, el('button', { type: 'button', class: 'icon-btn', tip: 'Editar', ariaLabel: 'Editar ' + r.name, onclick: (e) => { e.stopPropagation(); go({ roleId: r.id, roleTab: 'display' }); } }, Icon('pencil', 16))));
        }),
        ...(rows.length ? [] : [el('div', { class: 'admin-empty', textContent: 'Nenhum cargo encontrado.' })]));
    };
    fill();
    const everyone = roleById('everyone');
    return el('section', {},
      pageHead('Cargos', 'Use cargos para organizar os membros e definir o que cada um pode fazer. O cargo mais alto da lista manda nos de baixo.'),
      el('button', { type: 'button', class: 'admin-callout clickable', onclick: () => go({ roleId: 'everyone', roleTab: 'permissions' }) },
        el('span', { class: 'callout-icon' }, Icon('users', 22)),
        el('span', { class: 'grow' }, el('strong', { textContent: 'Permissões padrão' }), el('small', { textContent: `@everyone · vale para todos os membros do servidor (${everyone.perms.length} permissões)` })),
        Icon('chevronDown', 18)),
      el('div', { class: 'admin-toolbar' },
        searchBox('roles', 'Pesquisar cargos', fill),
        el('button', { type: 'button', class: 'btn-primary', textContent: 'Criar cargo', onclick: createRole })),
      list,
      el('p', { class: 'hint', textContent: 'Membros usam a cor do cargo mais alto que tiverem.' }));
  }

  async function createRole() {
    if (!guardLeave()) return;
    const res = await call('role', { action: 'create', name: 'novo cargo', color: '#99aab5', perms: [] });
    if (res) go({ roleId: res.id, roleTab: 'display' });
  }

  function roleEditor() {
    const roles = state.server.roles;
    const role = roleById(admin.roleId);
    const i = roleIdx(role.id);
    const editable = i < topPos(meMember());
    const everyone = role.id === 'everyone';
    const d = useDraft('role:' + role.id, () => ({ id: role.id, name: role.name, color: role.color || '', hoist: !!role.hoist, perms: [...role.perms] }));
    if (everyone && admin.roleTab === 'display') admin.roleTab = 'permissions';

    // Coluna com os cargos (como no Discord), para pular de um para outro.
    const side = el('div', { class: 'role-side' },
      el('div', { class: 'role-side-head' },
        el('button', { type: 'button', class: 'link-btn', onclick: () => go({ roleId: null }) }, el('span', { class: 'back-arrow', textContent: '←' }), 'VOLTAR'),
        el('button', { type: 'button', class: 'icon-btn', tip: 'Criar cargo', ariaLabel: 'Criar cargo', onclick: createRole }, Icon('plus', 16))),
      [...roles].reverse().map((r) => el('button', {
        type: 'button', class: 'role-side-item' + (r.id === role.id ? ' active' : ''),
        onclick: () => r.id !== role.id && go({ roleId: r.id }),
      }, el('span', { class: 'dot', style: { background: r.color || '#99aab5' } }), el('span', { textContent: r.id === 'everyone' ? '@everyone' : r.name }))));

    const tabs = el('div', { class: 'admin-tabs', role: 'tablist' },
      [['display', 'Exibição'], ['permissions', 'Permissões'], ['members', `Gerenciar membros (${membersWith(role.id).length})`]]
        .filter(([id]) => !everyone || id === 'permissions')
        .map(([id, label]) => el('button', { type: 'button', role: 'tab', class: admin.roleTab === id ? 'active' : '', textContent: label, onclick: () => { admin.roleTab = id; renderServerSettings(true); } })));

    const more = editable && !everyone ? el('div', { class: 'role-hierarchy' },
      el('button', { type: 'button', class: 'icon-btn', tip: 'Subir na hierarquia', ariaLabel: 'Subir na hierarquia', disabled: i + 1 >= topPos(meMember()), onclick: () => call('role', { action: 'move', id: role.id, dir: 1 }) }, el('span', { textContent: '▲' })),
      el('button', { type: 'button', class: 'icon-btn', tip: 'Descer na hierarquia', ariaLabel: 'Descer na hierarquia', disabled: i <= 1, onclick: () => call('role', { action: 'move', id: role.id, dir: -1 }) }, el('span', { textContent: '▼' }))) : null;

    let panel;
    if (admin.roleTab === 'display') panel = roleDisplayTab(role, d, editable);
    else if (admin.roleTab === 'permissions') panel = rolePermsTab(role, d, editable, everyone);
    else panel = roleMembersTab(role, editable);

    return el('section', { class: 'role-layout' }, side,
      el('div', { class: 'role-main' },
        el('div', { class: 'role-main-head' },
          el('h2', { textContent: 'EDITAR CARGO — ' + (everyone ? '@everyone' : d.name || role.name).toUpperCase() }), more),
        !editable ? el('div', { class: 'admin-notice' }, Icon('lock', 16), el('span', { textContent: 'Este cargo está no mesmo nível ou acima do seu cargo mais alto, então você só pode vê-lo.' })) : null,
        tabs, panel));
  }

  function roleDisplayTab(role, d, editable) {
    const name = el('input', { type: 'text', value: d.name, maxLength: 32, disabled: !editable, ariaLabel: 'Nome do cargo' });
    name.oninput = () => { d.name = name.value; renderSavebar(); };
    const setColor = (c) => { d.color = c; renderServerSettings(true); };
    const custom = el('input', { type: 'color', value: d.color || '#99aab5', disabled: !editable, ariaLabel: 'Cor personalizada' });
    custom.oninput = () => { d.color = custom.value; renderSavebar(); swatches.querySelectorAll('.swatch').forEach((s) => s.classList.remove('selected')); customWrap.classList.add('selected'); };
    const customWrap = el('label', { class: 'swatch big custom' + (d.color && !ROLE_COLORS.includes(d.color) ? ' selected' : ''), tip: 'Cor personalizada', style: { background: d.color && !ROLE_COLORS.includes(d.color) ? d.color : '' } }, custom, Icon('pencil', 14));
    const swatches = el('div', { class: 'swatches' },
      el('button', { type: 'button', class: 'swatch big default' + (!d.color ? ' selected' : ''), tip: 'Padrão (sem cor)', disabled: !editable, onclick: () => setColor('') }),
      customWrap,
      el('div', { class: 'swatch-grid' }, ROLE_COLORS.map((c) => el('button', { type: 'button', class: 'swatch' + (d.color === c ? ' selected' : ''), style: { background: c }, ariaLabel: 'Cor ' + c, disabled: !editable, onclick: () => setColor(c) }))));
    const preview = el('div', { class: 'role-preview' }, avatar(meMember()),
      el('div', {}, el('strong', { textContent: meMember().name, style: { color: d.color || 'var(--text-strong)' } }), el('span', { textContent: 'É assim que o nome aparece com esse cargo.' })));
    return el('div', { class: 'admin-panel' },
      el('div', { class: 'admin-field' }, el('label', { class: 'admin-label', textContent: 'NOME DO CARGO *' }), name),
      el('div', { class: 'admin-divider' }),
      el('div', { class: 'admin-field' }, el('label', { class: 'admin-label', textContent: 'COR DO CARGO *' }),
        el('span', { class: 'hint', textContent: 'Membros usam a cor do cargo mais alto que tiverem.' }), swatches, preview),
      el('div', { class: 'admin-divider' }),
      el('label', { class: 'admin-switch-row' },
        el('span', {}, el('strong', { textContent: 'Exibir membros deste cargo separadamente dos outros membros online' }),
          el('small', { textContent: 'Cria um grupo próprio para o cargo na lista de membros.' })),
        toggle(d.hoist, (v) => { d.hoist = v; renderSavebar(); }, !editable, 'Exibir separadamente')),
      editable ? el('div', { class: 'admin-danger-zone' },
        el('div', {}, el('strong', { textContent: 'Excluir cargo' }), el('small', { textContent: 'Tira o cargo de todos os membros e dos canais privados.' })),
        el('button', { type: 'button', class: 'btn-danger-outline', textContent: 'Excluir cargo', onclick: () => deleteRole(role) })) : null);
  }

  async function deleteRole(role) {
    const ok = await confirmDialog({ title: `Excluir o cargo "${role.name}"`, text: `Tem certeza? ${membersWith(role.id).length} membro(s) vão perder esse cargo. Não dá para desfazer.`, confirm: 'Excluir cargo' });
    if (!ok) return;
    if (await call('role', { action: 'delete', id: role.id })) { clearDraft(); admin.roleId = null; renderServerSettings(true); }
  }

  function rolePermsTab(role, d, editable, everyone) {
    const box = el('div', { class: 'perm-groups' });
    const fill = () => {
      box.replaceChildren(...PERM_GROUPS.map(([title, keys]) => {
        const rows = keys.filter((k) => state.permNames[k] && matches(PERM_INFO[k][0] + ' ' + PERM_INFO[k][1], 'perms'));
        if (!rows.length) return null;
        return el('div', { class: 'perm-group' }, el('h3', { class: 'admin-label', textContent: title.toUpperCase() }),
          rows.map((k) => {
            const has = d.perms.includes(k);
            const cantGive = !has && !hasPerm(k);
            return el('label', { class: 'admin-switch-row perm-row' + (k === 'ADMIN' ? ' dangerous' : '') },
              el('span', {}, el('strong', { textContent: PERM_INFO[k][0] }), el('small', { textContent: PERM_INFO[k][1] }),
                cantGive && editable ? el('small', { class: 'perm-lock', textContent: 'Você não pode dar uma permissão que não tem.' }) : null),
              toggle(has, (v) => {
                d.perms = v ? [...d.perms, k] : d.perms.filter((p) => p !== k);
                renderSavebar();
              }, !editable || cantGive, PERM_INFO[k][0]));
          }));
      }).filter(Boolean));
      if (!box.childElementCount) box.append(el('div', { class: 'admin-empty', textContent: 'Nenhuma permissão encontrada.' }));
    };
    fill();
    return el('div', { class: 'admin-panel' },
      everyone ? el('div', { class: 'admin-notice info' }, Icon('users', 16), el('span', { textContent: 'Isso vale para todos os membros. Tire uma permissão daqui para restringir quem não tem outro cargo com ela.' })) : null,
      el('div', { class: 'admin-toolbar' },
        searchBox('perms', 'Pesquisar permissões', fill),
        editable ? el('button', { type: 'button', class: 'link-btn', textContent: 'Limpar permissões', onclick: () => { d.perms = []; fill(); renderSavebar(); } }) : null),
      box);
  }

  function roleMembersTab(role, editable) {
    const withRole = membersWith(role.id);
    const setRole = (m, on) => call('mod', { action: 'setRoles', target: m.id, value: on ? [...m.roles, role.id] : m.roles.filter((r) => r !== role.id) });
    const list = el('div', { class: 'admin-list' });
    const fill = () => list.replaceChildren(...withRole.filter((m) => matches(m.name, 'roleMembers')).map((m) => el('div', { class: 'admin-member-line' },
      avatar(m), el('span', { class: 'grow', textContent: m.name, style: { color: nameColor(m) } }),
      editable ? el('button', { type: 'button', class: 'icon-btn', tip: 'Remover membro', ariaLabel: 'Tirar o cargo de ' + m.name, onclick: () => setRole(m, false) }, Icon('x', 16)) : null)),
    ...(withRole.length ? [] : [el('div', { class: 'admin-empty', textContent: 'Ninguém tem este cargo ainda.' })]));
    fill();
    const others = state.server.members.filter((m) => !m.roles.includes(role.id)).sort((a, b) => a.name.localeCompare(b.name));
    const pick = el('select', { ariaLabel: 'Membro para adicionar' }, el('option', { value: '', textContent: 'Escolha um membro…' }), others.map((m) => el('option', { value: m.id, textContent: m.name })));
    return el('div', { class: 'admin-panel' },
      el('div', { class: 'admin-toolbar' },
        searchBox('roleMembers', 'Pesquisar membros', fill),
        editable && others.length ? el('div', { class: 'admin-add' }, pick,
          el('button', { type: 'button', class: 'btn-primary', textContent: 'Adicionar membro', onclick: () => pick.value && setRole(member(pick.value), true) })) : null),
      list);
  }

  // ----- Canais -----
  function channelsPage() {
    const wrap = el('div', { class: 'admin-stack' });
    const fill = () => wrap.replaceChildren(channelNavigation.adminList(admin.search.channels || ''));
    fill();
    return el('section', {},
      pageHead('Canais e grupos', 'Organize texto e voz juntos. Arraste para ordenar ou use o menu ⋯ de cada item.'),
      el('div', { class: 'admin-toolbar' },
        searchBox('channels', 'Pesquisar canais', fill),
        el('button', { type: 'button', class: 'btn-secondary', textContent: 'Criar grupo', onclick: () => channelNavigation.editGroup() }),
        el('button', { type: 'button', class: 'btn-primary', textContent: 'Criar canal', onclick: () => openCreateChannel('text') })),
      wrap);
  }

  async function deleteChannel(c) {
    if (!guardLeave()) return;
    const ok = await confirmDialog({
      title: `Excluir ${c.type === 'text' ? '#' : ''}${c.name}`,
      text: c.type === 'text' ? 'Tem certeza? Todas as mensagens e arquivos deste canal serão apagados para sempre.' : 'Tem certeza? Quem estiver no canal será desconectado.',
      confirm: 'Excluir canal',
    });
    if (!ok) return;
    if (await call('channel', { action: 'delete', id: c.id })) {
      clearDraft();
      if (admin.mode === 'channel') {
        if (canAdmin() && hasPerm('MANAGE_CHANNELS')) Object.assign(admin, { mode: 'server', page: 'channels' });
        else return $('#server-settings').classList.add('hidden');
      }
      renderServerSettings(true);
      toast('Canal excluído', 'info');
    }
  }

  // ----- Configurações de um canal -----
  function channelPage() {
    const c = channelById(admin.channelId);
    const d = useDraft('channel:' + c.id, () => ({ id: c.id, name: c.name, categoryId: c.categoryId, topic: c.topic,
      private: c.private, allowedRoles: [...c.allowedRoles] }));
    if (admin.page === 'permissions') {
      const roles = state.server.roles.slice(1).reverse();
      const roleList = d.private ? el('div', { class: 'setting-group' },
        el('h3', { textContent: 'Quem pode acessar este canal?' }),
        el('span', { class: 'hint', textContent: 'Escolha os cargos. Administradores sempre veem todos os canais.' }),
        el('div', { class: 'admin-list' }, roles.map((r) => {
          const box = el('input', { type: 'checkbox', class: 'ds-check', checked: d.allowedRoles.includes(r.id) });
          box.onchange = () => { d.allowedRoles = box.checked ? [...d.allowedRoles, r.id] : d.allowedRoles.filter((id) => id !== r.id); renderSavebar(); };
          return el('label', { class: 'admin-member-line clickable' }, box,
            el('span', { class: 'dot', style: { background: r.color || '#99aab5' } }),
            el('span', { class: 'grow', textContent: r.name }),
            el('span', { class: 'muted-text', textContent: `${membersWith(r.id).length} membro(s)` }));
        })),
        d.allowedRoles.length ? null : el('div', { class: 'admin-notice' }, Icon('lock', 16), el('span', { textContent: 'Nenhum cargo escolhido: só administradores vão ver este canal. Marque pelo menos um cargo ou desligue "Canal privado".' }))) : null;
      return el('section', {},
        pageHead('Permissões do canal', 'Controle quem pode ver este canal.'),
        el('div', { class: 'setting-group' },
          el('label', { class: 'admin-switch-row' },
            el('span', {}, el('strong', {}, Icon('lock', 16), ' Canal privado'),
              el('small', { textContent: 'Ao tornar o canal privado, só os cargos escolhidos (e administradores) conseguem ver e entrar nele.' })),
            toggle(d.private, (v) => { d.private = v; renderServerSettings(true); }, false, 'Canal privado'))),
        roleList);
    }
    const name = el('input', { type: 'text', value: d.name, maxLength: 64, ariaLabel: 'Nome do canal' });
    const group = channelNavigation.categorySelect(d.categoryId, (id) => { d.categoryId = id; renderSavebar(); });
    const topic = el('textarea', { value: d.topic, maxLength: 512, rows: 3, ariaLabel: 'Descrição do canal',
      placeholder: 'Para que serve este canal?', oninput: (e) => { d.topic = e.target.value; renderSavebar(); } });
    // Canais de texto viram minúsculas com hífens, como no Discord: mostra o resultado enquanto digita.
    const preview = el('span', { class: 'hint' });
    const showPreview = () => {
      const shown = d.name.trim().toLowerCase().replace(/\s+/g, '-');
      preview.textContent = c.type === 'text' && shown !== d.name ? `Vai aparecer como #${shown}` : '';
    };
    name.oninput = () => { d.name = name.value; showPreview(); renderSavebar(); };
    showPreview();
    return el('section', {},
      pageHead('Visão geral', c.type === 'text' ? 'Canal de texto: mensagens, imagens, arquivos e reações.' : 'Canal de voz: voz, câmera e compartilhamento de tela.'),
      el('div', { class: 'admin-field' }, el('label', { class: 'admin-label', textContent: 'NOME DO CANAL' }),
        el('div', { class: 'input-prefix' }, Icon(c.type === 'text' ? 'hash' : 'volume', 18), name),
        preview),
      el('div', { class: 'admin-field' }, el('label', { class: 'admin-label', textContent: 'GRUPO DE CANAIS' }), group,
        el('span', { class: 'hint', textContent: 'Mover de grupo mantém as permissões, as mensagens e a chamada.' })),
      el('div', { class: 'admin-field' }, el('label', { class: 'admin-label', textContent: 'DESCRIÇÃO DO CANAL' }), topic,
        el('span', { class: 'hint', textContent: 'Até 512 caracteres. Aparece no cabeçalho do chat e ao passar o mouse sobre o canal.' })),
      el('div', { class: 'admin-divider' }),
      el('div', { class: 'admin-field' }, el('label', { class: 'admin-label', textContent: 'ACESSO' }),
        el('button', { type: 'button', class: 'admin-callout clickable', onclick: () => go({ page: 'permissions' }) },
          el('span', { class: 'callout-icon' }, Icon(d.private ? 'lock' : 'users', 20)),
          el('span', { class: 'grow' }, el('strong', { textContent: d.private ? 'Canal privado' : 'Todos os membros podem ver' }),
            el('small', { textContent: d.private ? 'Visível para: ' + (d.allowedRoles.map((id) => roleById(id)?.name).filter(Boolean).join(', ') || 'somente administradores') : 'Clique para tornar este canal privado.' })),
          Icon('chevronDown', 18))));
  }

  // ----- Membros -----
  function membersPage() {
    const list = el('div', { class: 'admin-table' });
    const fill = () => {
      const rows = [...state.server.members].sort((a, b) => (b.online - a.online) || topPos(b) - topPos(a) || a.name.localeCompare(b.name)).filter((m) => matches(m.name, 'members'));
      list.replaceChildren(
        el('div', { class: 'admin-table-head' }, el('span', { class: 'grow', textContent: `MEMBROS — ${rows.length}` }), el('span', { class: 'col-roles', textContent: 'CARGOS' }), el('span', { class: 'col-actions' })),
        ...rows.map((m) => el('div', { class: 'admin-row', oncontextmenu: (e) => openMemberMenu(m.id, e) },
          el('span', { class: 'member-cell' }, avatar(m),
            el('span', { class: 'member-cell-text' },
              el('span', { class: 'role-name', textContent: m.name, style: { color: nameColor(m) } }, isOwner(m.id) ? Icon('crown', 14) : null),
              el('small', { textContent: m.online ? 'Online' : 'Offline' }))),
          el('span', { class: 'col-roles' }, m.roles.length
            ? [...m.roles].sort((a, b) => roleIdx(b) - roleIdx(a)).map((id) => roleById(id)).filter(Boolean).map((r) => el('span', { class: 'role-pill' }, el('span', { class: 'dot', style: { background: r.color || '#99aab5' } }), r.name))
            : el('span', { class: 'muted-text', textContent: 'Sem cargos' })),
          el('span', { class: 'col-actions' },
            m.id === state.me.accountId ? null : el('button', { type: 'button', class: 'icon-btn', tip: 'Ações', ariaLabel: 'Ações para ' + m.name, onclick: (e) => openMemberMenu(m.id, e) }, el('span', { class: 'kebab', textContent: '⋯' }))))));
    };
    fill();
    return el('section', {},
      pageHead('Membros', 'Veja quem está no servidor, os cargos de cada um e as ações de moderação (clique em ⋯).'),
      el('div', { class: 'admin-toolbar' }, searchBox('members', 'Pesquisar membros', fill)),
      list);
  }

  // ----- Banimentos -----
  function bansPage() {
    const bans = state.server.bans;
    const list = el('div', { class: 'admin-table' });
    const fill = () => {
      const rows = bans.filter((b) => matches(b.name, 'bans'));
      list.replaceChildren(...rows.map((b) => el('div', { class: 'admin-row' },
        el('span', { class: 'member-cell' }, el('div', { class: 'avatar', style: { background: '#4e5058' }, textContent: initials(b.name) }), el('span', { class: 'role-name', textContent: b.name })),
        el('span', { class: 'col-actions wide' }, el('button', { type: 'button', class: 'btn-danger-outline', textContent: 'Revogar banimento',
          onclick: async () => { if (await confirmDialog({ title: `Revogar o banimento de ${b.name}?`, text: 'A pessoa vai poder entrar no servidor de novo.', confirm: 'Revogar', danger: false })) call('mod', { action: 'unban', target: b.id }); } })))),
      ...(rows.length ? [] : [el('div', { class: 'admin-empty', textContent: 'Nenhum banimento encontrado.' })]));
    };
    fill();
    return el('section', {},
      pageHead('Banimentos', 'Quem foi banido não consegue mais entrar no servidor com a própria conta.'),
      bans.length ? el('div', { class: 'admin-toolbar' }, searchBox('bans', 'Pesquisar banimentos', fill)) : null,
      bans.length ? list : el('div', { class: 'admin-empty big' }, Icon('lock', 40), el('strong', { textContent: 'Nenhum banimento' }), el('span', { textContent: 'Quando alguém for banido, vai aparecer aqui.' })));
  }

  // ---------------- áudio local ----------------
  window.addEventListener('voicefx:error', () => {
    toast('O efeito de voz falhou; sua voz voltou ao normal.');
    if (state.voiceChannel) sendVoiceState();
  });
  // onOpen: o microfone abriu; o que falta é preparar a voz (supressão de ruído e efeito).
  async function getMicStream(options = state, onOpen = null) {
    const ai = options.noiseMode === 'ai' || options.noiseMode === 'ai-lite';
    const constraints = {
      audio: {
        deviceId: options.micDeviceId ? { exact: options.micDeviceId } : undefined,
        channelCount: 1,
        echoCancellation: options.echoCancellation,
        // Com a IA ligada, o filtro do navegador fica desligado: processar duas vezes piora a voz.
        noiseSuppression: options.noiseMode === 'browser',
        autoGainControl: true,
      },
    };
    const raw = await navigator.mediaDevices.getUserMedia(constraints);
    onOpen?.();
    const fx = VoiceFx.valid(options.voiceFx) && options.voiceFx !== 'none';
    if (!ai && !fx) return raw;
    try {
      return await processMic(raw, options);
    } catch (err) {
      // O Firefox pode recusar um microfone que não está em 48 kHz (o som do sistema em 44,1 kHz, por exemplo).
      console.warn('O navegador não deixou processar o microfone:', err);
      toast('Este navegador não deixou ligar a supressão de ruído nem o efeito de voz; sua voz vai normal.');
      return raw;
    }
  }
  // Trilha silenciosa para manter a negociação WebRTC igual para todos: quem está sem microfone só ouve.
  function silentMic() {
    const silence = getAudioCtx().createMediaStreamDestination().stream;
    silence.listenOnly = true;
    return silence;
  }

  // O navegador pode nunca responder ao pedido do microfone: no Firefox e no Zen, clicar fora da janelinha do
  // pedido só a esconde, e ele fica no ar. Sem este limite, a pessoa clicava na sala e nada acontecia. Passado
  // o tempo, ela entra só ouvindo, e a voz entra sozinha quando o microfone abrir (bringMic).
  // No app de Android, o pedido é uma janela do sistema, e o serviço da call precisa dele já respondido.
  const MIC_WAIT = 5000, SWAP_WAIT = 20_000;
  const waitsForMic = () => !window.AndroidApp?.available;
  async function micForCall() {
    const failed = (err) => {
      console.warn('Microfone indisponível:', err);
      toast('Microfone indisponível — você entrou só para ouvir.');
    };
    let open = false, timer;
    const opening = getMicStream({ ...state }, () => { open = true; }); // as opções de agora: trocar o efeito na espera é outro pedido
    const limit = waitsForMic() ? [new Promise((resolve) => { timer = setTimeout(resolve, MIC_WAIT); })] : [];
    try {
      const mic = await Promise.race([opening, ...limit]);
      if (mic) return mic;
    } catch (err) {
      failed(err);
      return silentMic();
    } finally {
      clearTimeout(timer);
    }
    toast(open ? 'Só ouvindo por enquanto: preparando seu microfone.' : 'Só ouvindo: seu microfone ainda não abriu. Confira a permissão.');
    const silence = silentMic();
    bringMic(silence, opening, failed);
    return silence;
  }
  // O microfone pedido em `opening` entra na chamada quando abrir, no lugar de `mic` (a trilha silenciosa ou um
  // microfone que parou). Com vários pedidos no ar, vale o primeiro que abrir; os outros são desligados.
  function bringMic(mic, opening, failed) {
    const waiting = () => !mic.voice && (capturing(mic) || state.micStream === mic); // não saiu, e nada entrou no lugar
    opening.then((stream) => {
      if (!waiting()) return releaseMic(stream);
      mic.voice = mic.late = stream;
      useLateMic();
    }, (err) => { if (waiting()) failed(err); });
  }
  // Põe na chamada o microfone que abriu depois da entrada. Se ela ainda está em andamento, fica para o fim dela.
  function useLateMic() {
    const mic = state.micStream, late = mic?.late;
    if (!late || joining || !state.voiceChannel) return;
    mic.late = null;
    restartMic(state, { ready: late }).then(() => {
      sendVoiceState();
      if (!selfSilent()) toast('Seu microfone abriu: agora te ouvem.', 'info');
    }, () => {
      mic.voice = null;
      if (state.micStream === mic) mediaNotice('Seu microfone abriu, mas não entrou na chamada. Saia e entre de novo.');
    });
  }
  // Na chamada sem microfone (negado, sem resposta ou desconectado): o botão aparece cortado, e o clique pede de
  // novo. É o clique que traz de volta a janelinha escondida do navegador, então ele pede mesmo com outro no ar.
  const micMissing = () => !!state.voiceChannel && !!state.micStream && (!!state.micStream.listenOnly || !capturing(state.micStream));
  function askMicAgain() {
    bringMic(state.micStream, getMicStream({ ...state }), (err) => {
      console.warn('Microfone indisponível:', err);
      toast(err?.name === 'NotAllowedError' ? 'Seu microfone não abriu. Libere o microfone para este site no navegador.' : 'Seu microfone não abriu. Confira se ele está conectado.');
    });
  }

  // ---------------- supressão de ruído por IA (estilo Krisp) ----------------
  // O microfone passa por uma rede neural numa thread de áudio separada (AudioWorklet)
  // antes de ir para a chamada: fica só a voz. Tudo roda no seu computador.
  const noise = { ctx: null, lib: null, wasm: {}, modules: new Set(), pipes: new Map() };
  const NOISE_FILES = {
    ai: { worklet: 'gtcrn/workletProcessor.js', load: (lib) => lib.loadGtcrn({ url: '/vendor/noise/gtcrn.wasm' }), Node: 'GtcrnWorkletNode' },
    'ai-lite': { worklet: 'rnnoise/workletProcessor.js', load: (lib) => lib.loadRnnoise({ url: '/vendor/noise/rnnoise.wasm', simdUrl: '/vendor/noise/rnnoise_simd.wasm' }), Node: 'RnnoiseWorkletNode' },
  };

  // Microfone → (supressão de ruído por IA) → (modificador de voz) → chamada, tudo num contexto de 48 kHz.
  // Se uma etapa falhar, as outras seguem; sem nenhuma, volta o microfone direto.
  async function processMic(raw, options) {
    const mode = options.noiseMode, ai = mode === 'ai' || mode === 'ai-lite';
    const fxId = VoiceFx.valid(options.voiceFx) && options.voiceFx !== 'none' ? options.voiceFx : null;
    // Os modelos trabalham a 48 kHz (a taxa do Opus), então o contexto é criado nessa taxa.
    if (!noise.ctx) {
      noise.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      noise.ctx.addEventListener?.('statechange', keepCallAudio);
    }
    if (noise.ctx.state === 'suspended') noise.ctx.resume().catch(() => {});
    const source = noise.ctx.createMediaStreamSource(raw);
    // Converte para mono antes da IA: o modelo processa um canal só e, se o microfone
    // chegasse em estéreo, o canal vazio na saída cortaria o volume da voz pela metade (-6 dB).
    const mono = noise.ctx.createGain();
    mono.channelCount = 1;
    mono.channelCountMode = 'explicit';
    source.connect(mono);
    let tail = mono, node = null, fx = null;
    if (ai) {
      try {
        const f = NOISE_FILES[mode];
        noise.lib ||= await import('/vendor/noise/index.js');
        if (!noise.modules.has(mode)) {
          await noise.ctx.audioWorklet.addModule('/vendor/noise/' + f.worklet);
          noise.modules.add(mode);
        }
        noise.wasm[mode] ||= await f.load(noise.lib);
        node = new noise.lib[f.Node](noise.ctx, { maxChannels: 1, wasmBinary: noise.wasm[mode] });
        tail = tail.connect(node);
      } catch (err) {
        console.warn('Supressão de ruído por IA indisponível:', err);
        toast('Não consegui ligar a supressão de ruído por IA neste navegador; usando o microfone normal.');
      }
    }
    if (fxId) {
      try {
        fx = await VoiceFx.create(noise.ctx, fxId);
        fx.setBlocked?.(true);
        tail.connect(fx.input);
        tail = fx.output;
      } catch (err) {
        console.warn('Modificador de voz indisponível:', err);
        toast('Não consegui ligar o modificador de voz neste navegador; sua voz vai normal.');
      }
    }
    if (tail === mono) {
      source.disconnect();
      mono.disconnect();
      return raw;
    }
    const dest = noise.ctx.createMediaStreamDestination();
    dest.channelCount = 1;
    tail.connect(dest);
    const out = dest.stream;
    noise.pipes.set(out, { raw, source, mono, node, fx, dest });
    return out;
  }

  // Para o microfone e desmonta a supressão de ruído e o modificador de voz ligados a ele.
  function releaseMic(stream) {
    if (!stream) return;
    stream.getTracks().forEach((t) => t.stop());
    if (stream.late) releaseMic(stream.late); // abriu tarde e não chegou a entrar na chamada
    const pipe = noise.pipes.get(stream);
    if (!pipe) return;
    pipe.raw.getTracks().forEach((t) => t.stop());
    pipe.source.disconnect();
    pipe.mono.disconnect();
    pipe.node?.disconnect();
    pipe.node?.destroy?.();
    pipe.fx?.destroy();
    noise.pipes.delete(stream);
  }

  // Troca o microfone (outro dispositivo ou outra supressão) sem derrubar a chamada.
  // fresh: solta a captura atual antes de abrir a nova. Enquanto alguma trilha dela vive (o medidor
  // usa uma cópia), o navegador reaproveita a mesma captura, e uma captura que o Android silenciou
  // continuaria muda; só uma aberta do zero, com o app na tela, volta a ter voz.
  // ready: um microfone já aberto, para usar no lugar de abrir outro.
  let micTurn = Promise.resolve(); // uma troca por vez: duas juntas deixavam a conexão sem trilha
  async function restartMic(options = state, { fresh = false, ready = null } = {}) {
    if (!state.voiceChannel) return;
    const from = state.micStream;
    if (fresh) {
      attachGate(null);
      releaseMic(from);
    }
    const next = ready || await answeredMic({ ...options });
    const turn = micTurn.then(() => putMic(from, next));
    micTurn = turn.catch(() => {});
    return turn;
  }
  // Pedido sem resposta não pode prender quem espera a troca (as configurações ficavam em "Salvando…" para sempre).
  // O limite é só da resposta do navegador: com o microfone aberto, a preparação da voz leva o tempo que precisar.
  function answeredMic(options) {
    return new Promise((resolve, reject) => {
      let timer;
      const opening = getMicStream(options, () => clearTimeout(timer));
      if (waitsForMic()) timer = setTimeout(() => {
        opening.then(releaseMic, () => {});
        reject(new Error('O navegador não respondeu ao pedido do microfone.'));
      }, SWAP_WAIT);
      opening.then(resolve, reject).finally(() => clearTimeout(timer));
    });
  }
  async function putMic(from, next) {
    const old = state.micStream;
    const blocked = !state.me || !state.server || selfSilent();
    next.getAudioTracks().forEach((track) => { track.enabled = !blocked; });
    noise.pipes.get(next)?.fx?.setBlocked?.(blocked);
    // O microfone que abriu atrasado (voice) pode ter entrado enquanto este abria: a troca pedida vale mais que ele.
    if (!old || !state.voiceChannel || (old !== from && old !== from.voice)) { releaseMic(next); throw new Error('A chamada mudou durante a troca do microfone. Tente novamente.'); }
    const replaced = [];
    try {
      if (sfu.active()) await sfu.publish('microphone', next);
      for (const peer of state.peers.values()) {
        await MediaPolicy.enqueue(peer, async () => {
          if (peer.pc.signalingState === 'closed') return;
          const sender = peer.pc.getSenders().find((item) => old.getTracks().includes(item.track));
          if (sender) { const track = sender.track; await sender.replaceTrack(next.getAudioTracks()[0]); replaced.push({ sender, track }); }
        });
      }
      if (state.micStream !== old || !state.voiceChannel) throw new Error('A chamada foi encerrada.');
    } catch (error) {
      if (sfu.active() && state.micStream === old) await sfu.publish('microphone', old).catch(() => {});
      await Promise.allSettled(replaced.map(({ sender, track }) => sender.replaceTrack(state.micStream === old ? track : null)));
      releaseMic(next);
      throw error;
    }
    state.micStream = next;
    releaseMic(old);
    meterMic(next);
    applyAudio();
    renderControls();
  }
  // O medidor faz o círculo verde de quem fala e o corte de sensibilidade. Sem ele, a chamada segue.
  function meterMic(stream) {
    try {
      unwatchSpeaking(state.me.sid);
      watchSpeaking(state.me.sid, stream);
      attachGate(stream);
    } catch (error) { console.warn('Medidor de voz indisponível:', error); }
  }

  // Troca o efeito do modificador de voz. Entre dois efeitos a troca é na hora; ligar ou
  // desligar refaz o microfone (sem efeito, a voz não passa pelo processamento nem ganha atraso).
  async function setVoiceFx(id) {
    if (!VoiceFx.valid(id) || id === state.voiceFx) return;
    const previous = state.voiceFx;
    state.voiceFx = id;
    localStorage.setItem('voiceFx', id);
    if (state.voiceChannel) {
      const pipe = noise.pipes.get(state.micStream);
      try {
        if (pipe?.fx && id !== 'none') await pipe.fx.set(id);
        else await restartMic();
      } catch {
        state.voiceFx = previous;
        localStorage.setItem('voiceFx', previous);
        toast('Não foi possível trocar o efeito de voz.', 'error');
      }
      sendVoiceState();
    }
    renderControls();
  }

  function setNoiseMode(mode) {
    if (!NOISE_MODES[mode] || mode === state.noiseMode) return;
    state.noiseMode = mode;
    if (mode === 'ai' || mode === 'ai-lite') {
      state.lastAiMode = mode;
      localStorage.setItem('lastAiMode', mode);
    }
    localStorage.setItem('noiseMode', mode);
    renderControls();
    return restartMic();
  }

  function getAudioCtx() {
    if (!audioCtx) {
      audioCtx = new AudioContext();
      audioCtx.addEventListener?.('statechange', keepCallAudio);
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  }
  // Fora da chamada, os contextos de áudio dela são fechados: a supressão de ruído por IA guardava ~17 MB de
  // WASM, e os sons decodificados ficavam presos até fechar o app. Espera 30 s (uma volta rápida para a
  // chamada reaproveita tudo) e só fecha o que nada mais usa; a próxima chamada, o teste de microfone ou o
  // próximo som criam de novo, como na primeira vez.
  let audioRelease = null;
  function scheduleAudioRelease() {
    clearTimeout(audioRelease);
    audioRelease = setTimeout(releaseCallAudio, 30_000);
  }
  function releaseCallAudio() {
    audioRelease = null;
    if (state.voiceChannel || callTarget || joining || micTest || micTestStarting || callOutput.bus || analysers.size || noise.pipes.size || gate.meter) return;
    if (noise.ctx) {
      noise.ctx.close().catch(() => {});
      noise.ctx = null;
      noise.modules.clear();
      noise.wasm = {};
    }
    if (audioCtx && Sounds.release(audioCtx)) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    if (!Sounds.release() || audioCtx) scheduleAudioRelease(); // algum som ainda tocava: tenta de novo depois
  }

  // Na chamada, um contexto de áudio suspenso ou interrompido pelo sistema (outro app, ligação) volta.
  function keepCallAudio() {
    if (!callTarget) return;
    for (const ctx of [audioCtx, noise.ctx]) if (ctx && ['suspended', 'interrupted'].includes(ctx.state)) ctx.resume().catch(() => {});
  }

  // ---------------- saída única da chamada ----------------
  // Quando a transmissão leva o som do computador e o navegador não sabe deixar o som do Resenhex
  // de fora (Windows 10, por exemplo), tudo que a chamada toca passa por uma saída única do Web
  // Audio: vozes, transmissões assistidas, efeitos e sons da interface. Essa saída é a referência
  // que o OwnAudio subtrai da captura. Os <audio> e <video> continuam tocando, mudos: o Chrome só
  // entrega o áudio do WebRTC ao Web Audio assim.
  const callOutput = { bus: null, routes: new Map(), filters: new Map() };
  function routeAudio(key, element, stream, muted, volume) {
    const track = callOutput.bus ? stream?.getAudioTracks()[0] : null;
    let route = callOutput.routes.get(key);
    if (route && route.track !== track) { dropRoute(key); route = null; }
    if (!track) { element.muted = muted; element.volume = volume; return; }
    if (!route) {
      const ctx = callOutput.bus.context;
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      const gain = ctx.createGain();
      source.connect(gain).connect(callOutput.bus);
      callOutput.routes.set(key, route = { track, source, gain });
    }
    route.gain.gain.value = muted ? 0 : volume;
    element.muted = true;
  }
  function dropRoute(key) {
    const route = callOutput.routes.get(key);
    if (!route) return;
    route.source.disconnect(); route.gain.disconnect();
    callOutput.routes.delete(key);
  }
  function openCallOutput() {
    if (callOutput.bus) return true;
    const ctx = getAudioCtx();
    // Sem como levar o Web Audio ao alto-falante escolhido, as vozes ficam onde estão; fora da
    // saída padrão, elas nem chegam à captura do som do computador.
    if (state.speakerDeviceId && !ctx.setSinkId) return false;
    if (state.speakerDeviceId) ctx.setSinkId(state.speakerDeviceId).catch(() => {});
    callOutput.bus = ctx.createGain();
    callOutput.bus.connect(ctx.destination);
    Sounds.route(ctx, callOutput.bus);
    applyAudio();
    return true;
  }
  function closeCallOutput() {
    const bus = callOutput.bus;
    if (!bus) return;
    callOutput.bus = null;
    Sounds.route(null, null);
    applyAudio(); // devolve o som aos elementos antes de desligar a saída
    for (const key of [...callOutput.routes.keys()]) dropRoute(key);
    bus.disconnect();
  }
  const ownAudio = {
    // Troca o som do computador da transmissão por uma versão sem o som do Resenhex.
    async clean(stream) {
      const audio = stream.getAudioTracks()[0];
      if (!audio || !window.OwnAudio || !window.AudioWorkletNode || !window.Worker || !openCallOutput()) return false;
      try {
        const filter = await OwnAudio.create(callOutput.bus.context, callOutput.bus, audio);
        stream.removeTrack(audio);
        stream.addTrack(filter.track);
        callOutput.filters.set(filter.track, filter);
        return true;
      } catch {
        return false; // sem filtro: a captura segue como veio
      } finally {
        if (!callOutput.filters.size) closeCallOutput();
      }
    },
    // Desliga os filtros que não estão mais na transmissão atual.
    sync(stream) {
      const live = new Set(stream?.getAudioTracks() || []);
      for (const [track, filter] of callOutput.filters) if (!live.has(track)) { filter.stop(); callOutput.filters.delete(track); }
      if (!callOutput.filters.size) closeCallOutput();
    },
  };

  // Estou impedido de falar agora? (mudo, surdo, servidor, castigo ou push-to-talk solto)
  function selfSilent() {
    const me = callMe();
    return state.muted || state.deafened || !!me?.serverDeafened || !!me?.serverMuted || timedOut(me) || !callPerm('SPEAK')
      || (state.ptt.enabled && !state.pttHeld)
      || !!micTestScope // testando ou trocando o microfone do teste: os outros não te ouvem
      || (!state.ptt.enabled && !gate.open); // abaixo da sensibilidade de entrada
  }

  // ---------------- sensibilidade de entrada ----------------
  // Mede o microfone por uma cópia da trilha (a original é desligada quando o "portão" fecha).
  // repeats: leituras iguais seguidas; lastTick: hora da última medida (o timer pode atrasar).
  const gate = { open: true, meter: null, level: -100, floor: -60, lastLoud: 0, repeats: 0, lastTick: 0 };
  function levelMeter(stream) {
    const track = stream.getAudioTracks()[0];
    if (!track) return null;
    const copy = track.clone();
    const ctx = getAudioCtx();
    let source;
    try { source = ctx.createMediaStreamSource(new MediaStream([copy])); }
    catch (error) { copy.stop(); throw error; } // a cópia sozinha manteria o microfone ligado depois da chamada
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    return {
      ctx,
      read() {
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (const x of data) sum += x * x;
        return 20 * Math.log10(Math.sqrt(sum / data.length) + 1e-6);
      },
      stop() { source.disconnect(); copy.stop(); },
    };
  }
  function attachGate(stream) {
    gate.meter?.stop();
    gate.meter = null; // se o novo falhar, o antigo, já parado, leria silêncio e cortaria a voz
    gate.open = true;
    // Mede o microfone bruto (antes da IA), como a sensibilidade do Discord: a fala abre o
    // corte mesmo quando a supressão já limpou o ruído.
    gate.meter = stream ? levelMeter(noise.pipes.get(stream)?.raw || stream) : null;
    gate.lastLoud = gate.lastTick = performance.now();
    gate.repeats = 0;
  }
  // Limite automático: acompanha o ruído de fundo e abre ~12 dB acima dele.
  const gateThreshold = () => (state.sensAuto ? Math.min(-25, Math.max(-65, gate.floor + 12)) : state.sensThreshold);
  function updateGate() {
    if (!gate.meter) return;
    const now = performance.now();
    const level = gate.meter.read();
    // O corte só fecha o microfone com uma medida confiável. Um microfone de verdade nunca repete o
    // mesmo valor: repetido é o medidor parado ou o Android entregando silêncio absoluto. Contexto
    // de áudio parado ou timer atrasado também não medem a voz. Na dúvida, a voz passa.
    gate.repeats = level === gate.level ? gate.repeats + 1 : 0;
    const trusted = gate.meter.ctx.state === 'running' && gate.repeats < 8 && now - gate.lastTick < 1000;
    gate.lastTick = now;
    gate.level = level;
    if (trusted) {
      gate.floor = level < gate.floor ? gate.floor * 0.7 + level * 0.3 : gate.floor + 0.02; // sobe devagar, desce rápido
      // No mínimo manual (-80 dB) o corte fica desligado: microfone sempre aberto.
      if (level > gateThreshold() || (!state.sensAuto && state.sensThreshold <= -80)) gate.lastLoud = now;
    } else gate.lastLoud = now;
    // Com a página escondida (aba, outro app) ou o app de Android fora da tela (tela bloqueada) o
    // timer pode espaçar ou parar, e o corte ficaria fechado entre as leituras: o microfone fica aberto.
    // A queued Bêbado syllable must reach the receiver before the sensitivity
    // gate closes. Hard mute/PTT still blocks immediately in applyAudio().
    const fxTail = noise.pipes.get(state.micStream)?.fx?.tailSeconds || 0;
    const open = micInBackground() || now - gate.lastLoud < 400 + Math.min(4, fxTail) * 1000;
    if (open !== gate.open) {
      gate.open = open;
      applyAudio();
    }
  }
  const micInBackground = () => document.hidden || !!window.AndroidApp?.backgrounded;
  setInterval(updateGate, 50);

  // Aplica mudo/surdo (meu, do servidor e local) em tudo que toca ou transmite.
  function applyAudio() {
    noise.pipes.get(micTest?.stream)?.fx?.setBlocked?.(false);
    const blocked = !state.me || !state.server || selfSilent();
    noise.pipes.get(state.micStream)?.fx?.setBlocked?.(blocked);
    state.micStream?.getAudioTracks().forEach((t) => (t.enabled = !blocked));
    state.local.screen?.getAudioTracks().forEach((t) => (t.enabled = !state.shareMuted));
    if (micTest) routeAudio('mic-test', micTest.audio, micTest.stream, false, 1);
    if (!state.server || !state.me) return;
    const me = callMe();
    if (!me) return;
    const iCantHear = state.deafened || me.serverDeafened;
    if (iCantHear) Sounds.stopBoard();

    for (const [sid, p] of state.peers) {
      const v = voiceEntry(sid);
      const silent = iCantHear || !v || v.silenced || state.localMuted.has(v.accountId);
      const volume = v ? state.localVolume[v.accountId] ?? 1 : 1;
      if (p.audioEl) routeAudio('voice-' + sid, p.audioEl, p.micStream, silent, volume * state.outputVolume / 100);
      // Áudio da transmissão tem volume próprio, separado da voz (como no Discord).
      const video = document.querySelector(`[data-key="screen-${sid}"] video`);
      if (video) {
        routeAudio('screen-' + sid, video, video.srcObject,
          !v || state.localMuted.has(v.accountId) || streamSound(v.accountId).muted || !isWatching(sid),
          (v ? state.streamVolume[v.accountId] ?? 1 : 1) * state.outputVolume / 100);
      } else dropRoute('screen-' + sid);
    }
    // O próprio áudio da tela não deve voltar para quem está compartilhando.
    const own = document.querySelector(`[data-key="screen-${state.me.sid}"] video`);
    if (own) own.muted = true;
  }

  function sendVoiceState() {
    const me = callMe();
    socket.emit('voice:state', {
      muted: state.muted || state.deafened,
      deafened: state.deafened || !!me?.serverDeafened,
      sharing: !!state.local.screen,
      paused: !!state.local.screen && state.sharePaused,
      camera: !!state.local.camera,
      voiceFx: noise.pipes.get(state.micStream)?.fx?.id || null, // os outros veem um selo com o efeito
      allowClips: state.allowClips,
    });
    streamPreview.sync();
  }

  function setSinkId(node) {
    if (state.speakerDeviceId && node.setSinkId) node.setSinkId(state.speakerDeviceId).catch(() => {});
  }

  // Indicador de quem está falando (círculo verde). Mede o som que sai (o meu, depois da IA e do corte) ou o que
  // chega (o dos outros) com a mesma régua, então todo mundo vê o mesmo verde: aceso é porque estão ouvindo.
  function watchSpeaking(sid, stream) {
    if (!stream.getAudioTracks().length) return;
    const ctx = getAudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096; // ~85 ms por leitura de 100 ms: um som curto não passa entre duas leituras
    source.connect(analyser);
    analysers.set(sid, { analyser, source, data: new Float32Array(analyser.fftSize) });
    clipStreams.set(sid, { stream, accountId: null });
    clipSync();
  }

  function unwatchSpeaking(sid) {
    const clipped = clipStreams.get(sid)?.accountId;
    clipStreams.delete(sid);
    if (clipped && ![...clipStreams.values()].some((c) => c.accountId === clipped)) clipBuffer.untrack(clipped);
    analysers.get(sid)?.source.disconnect();
    analysers.delete(sid);
    loudness.delete(sid);
    lastLoud.delete(sid);
    state.speaking.delete(sid);
  }

  // Mantém o círculo verde por um instante depois da última sílaba, para não piscar entre palavras.
  const lastLoud = new Map(); // sid -> hora do último som
  // A partir daqui já dá para ouvir (quarto quieto fica perto de -70 dB). Antes o verde só acendia acima de -30 dB,
  // e o microfone abre a partir de -58 dB: um barbeador ou a fala baixa chegavam aos outros sem o verde acender.
  const SPEAKING_DB = -55;
  const loudness = new Map(); // sid -> volume da última leitura (dB), para as barrinhas ao lado do nome
  let speakingDirty = false; // anel de quem fala por aplicar (a página estava escondida)

  // ---------------- CLIPAR: os últimos 30 s da chamada ----------------
  // Cada voz que a chamada ouve também vai para um anel de 30 s por conta (clip-buffer.js). Nada sai
  // do aparelho até alguém clipar; quem desliga "Pode clipar meu áudio" some do anel na hora.
  const clipBuffer = window.ClipBuffer({ getCtx: getAudioCtx });
  // E a tela: a fixada, senão a que estou assistindo, senão a minha. Só de quem deixa clipar.
  const clipScreen = window.ClipScreen();
  const clipStreams = new Map(); // sid -> { stream, accountId }
  const callVoices = () => (callInfo()?.voice || state.server?.voice || []).filter((v) => !v.channel || v.channel === state.voiceChannel);
  const clipProfile = (accountId) => {
    const m = callMember(accountId) || {};
    return { name: m.nickname || m.name || 'Alguém', color: m.color, avatarUrl: m.avatarUrl || null, avatarCrop: m.avatarCrop || null };
  };
  function clipSync() {
    if (!state.voiceChannel) return;
    for (const [sid, entry] of clipStreams) {
      const accountId = sid === state.me?.sid ? state.me.accountId : voiceEntry(sid)?.accountId;
      if (!accountId || entry.accountId === accountId) continue;
      entry.accountId = accountId;
      clipBuffer.track(accountId, entry.stream, clipProfile(accountId)).catch(() => {});
    }
    const states = new Map();
    for (const v of callVoices()) {
      if (v.accountId === state.me?.accountId) continue;
      states.set(v.accountId, { muted: !!v.muted, silenced: !!v.silenced, allowClips: v.allowClips !== false, speaking: state.speaking.has(v.sid) });
    }
    if (state.me) states.set(state.me.accountId, { muted: selfSilent(), silenced: false, allowClips: state.allowClips, speaking: state.speaking.has(state.me.sid) });
    clipBuffer.sample(states);
    clipScreenSync();
  }
  function clipScreenSync() {
    const meSid = state.me?.sid;
    const sharing = voiceEntries(state.voiceChannel).filter((v) => v.sharing);
    const allowed = (v) => (v.sid === meSid ? state.allowClips : v.allowClips !== false);
    const trackOf = (v) => {
      const stream = v.sid === meSid ? state.local.screen : isWatching(v.sid) ? state.peers.get(v.sid)?.remote?.screen : null;
      const track = stream?.getVideoTracks()[0];
      return track?.readyState === 'live' ? track : null;
    };
    for (const v of sharing) if (!allowed(v)) clipScreen.forget(v.accountId);
    const pinned = state.pinned?.startsWith('screen-') ? state.pinned.slice('screen-'.length) : null;
    const rank = (v) => (v.sid === pinned ? 0 : v.sid === meSid ? 2 : 1);
    const pick = sharing.filter((v) => allowed(v) && trackOf(v)).sort((a, b) => rank(a) - rank(b))[0];
    // A minha tela vinda do app de Android grava no rolo leve (o celular já está no limite com a transmissão).
    const light = !!pick && pick.sid === meSid && !!trackOf(pick)?.androidScreen;
    clipScreen.follow(pick ? { accountId: pick.accountId, track: trackOf(pick), name: clipProfile(pick.accountId).name, light } : null);
  }
  const clipUi = window.ClipUI({
    el, Icon, toast, call, token: () => localStorage.getItem('token') || '', buffer: clipBuffer, model: window.ClipModel, render: window.ClipRender,
    audioCtx: getAudioCtx,
    nameOf: (id) => (id === state.me?.accountId ? 'Você' : clipProfile(id).name),
    // "Pode clipar meu áudio" mudado pela janela do Clipar: igual a mudar em Voz e vídeo.
    setAllowClips: (on) => {
      state.allowClips = !!on;
      localStorage.setItem('allowClips', state.allowClips ? '1' : '0');
      const box = $('#allow-clips');
      if (box) box.checked = state.allowClips;
      if (state.voiceChannel) { sendVoiceState(); clipSync(); }
    },
    loadImage: (url) => new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = url; }),
    getContext: () => {
      const byAccount = new Map(callVoices().map((v) => [v.accountId, v]));
      return {
        selfId: state.me?.accountId, selfAllow: state.allowClips, localMuted: state.localMuted, deafened: state.deafened || !!callMe()?.serverDeafened,
        allowNow: (id) => byAccount.get(id)?.allowClips !== false, silencedNow: (id) => !!byAccount.get(id)?.silenced,
        channelName: callInfo()?.dm ? 'Chamada' : callChannelName() || 'Chamada', channelId: state.voiceChannel,
      };
    },
  });
  async function startClip() {
    const takeSnapshot = async () => {
      const shot = await clipBuffer.snapshot();
      return { ...shot, screen: clipScreen.snapshot(shot.takenAt, shot.seconds) };
    };
    if (!state.voiceChannel || !await clipUi.start(takeSnapshot)) return;
    const button = $('#sc-clip');
    button.classList.add('clipping');
    setTimeout(() => button.classList.remove('clipping'), 1000);
    window.resenhexDesktop?.focus?.(); // pelo atalho global, o corte aparece mesmo com o jogo na frente
  }
  // Acabou a chamada (ou trocou de sala): o áudio, a lista e um corte aberto eram daquela chamada.
  let clipChannel = null;
  function clipEnd() {
    clipBuffer.stop();
    clipScreen.stop();
    clipStreams.clear();
    clipChannel = null;
    state.clips = [];
    clipUi.setList([]);
    clipUi.discard();
  }
  async function loadClips() {
    const res = await call('clip:list');
    if (!res || !state.voiceChannel) return;
    state.clips = res.clips || [];
    clipUi.setList(state.clips);
    render();
  }

  setInterval(() => {
    if (state.voiceChannel) clipSync();
    if (!state.server || !analysers.size) return;
    let changed = false;
    const now = performance.now();
    for (const [sid, { analyser, data }] of analysers) {
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const x of data) sum += x * x;
      const db = 20 * Math.log10(Math.sqrt(sum / data.length) + 1e-9);
      loudness.set(sid, db);
      const v = voiceEntry(sid);
      const muted = sid === state.me?.sid
        ? selfSilent()
        : !v || v.muted || v.silenced || state.localMuted.has(v.accountId);
      if (db > SPEAKING_DB && !muted) lastLoud.set(sid, now);
      const speaking = !muted && now - (lastLoud.get(sid) || 0) < 300;
      if (speaking !== state.speaking.has(sid)) {
        speaking ? state.speaking.add(sid) : state.speaking.delete(sid);
        changed = true;
      }
    }
    if (changed) syncOverlay(); // o overlay dos jogos acompanha mesmo com a página escondida
    // Página escondida (aba em segundo plano, app de Android fora da tela): ninguém vê o anel, então a página não se
    // redesenha; ao voltar, atualiza de uma vez. Só perder o foco não conta: numa segunda tela o anel continua informando.
    if (changed) speakingDirty = true;
    if (!micInBackground()) callFloatSpeakingTick(changed);
    if (speakingDirty && !micInBackground()) {
      speakingDirty = false;
      document.querySelectorAll('.avatar[data-sid]').forEach((node) => node.classList.toggle('speaking', state.speaking.has(node.dataset.sid)));
      document.querySelectorAll('#stage .tile[data-key^="user-"]').forEach((node) => node.classList.toggle('speaking', state.speaking.has(node.dataset.key.slice(5))));
    }
    if (state.speaking.size && !micInBackground()) Finish.bars([...document.querySelectorAll('#stage .tile.speaking .speak-bars')].map((node) => [node, loudness.get(node.closest('.tile').dataset.key.slice(5)) ?? -100]));
  }, 100);

  // ---------------- overlay de voz em jogos (app de desktop) ----------------
  // O app mostra a lista da chamada por cima do jogo (desktop/lib/overlay.js). Daqui vai só o resumo,
  // e só quando muda: quem está na sala, quem fala e quem está mutado ou ensurdecido.
  const desktopOverlay = window.resenhexDesktop?.overlay;
  let overlaySent = '';
  function overlaySnapshot() {
    if (!state.voiceChannel || !state.me || !state.server) return null;
    const users = voiceEntries(state.voiceChannel).flatMap((v) => {
      const m = member(v.accountId);
      if (!m) return [];
      return [{
        id: v.sid, name: m.name, color: m.color || '#5865f2', avatarUrl: m.avatarUrl || '', avatarCrop: m.avatarCrop || null,
        speaking: state.speaking.has(v.sid), muted: !!v.muted, deafened: !!v.deafened,
        serverMuted: !!m.serverMuted || timedOut(m), serverDeafened: !!m.serverDeafened,
      }];
    });
    return users.length ? { users, style: overlayStyle(state) } : null;
  }
  function syncOverlay() {
    if (!desktopOverlay) return;
    const snapshot = overlaySnapshot();
    const key = JSON.stringify(snapshot);
    if (key === overlaySent) return;
    overlaySent = key;
    desktopOverlay.setState(snapshot);
  }
  const syncOverlayConfig = () => desktopOverlay?.configure({ enabled: state.overlayEnabled, x: state.overlayX, y: state.overlayY });
  syncOverlayConfig();

  // ---------------- voz (WebRTC) ----------------
  let joining = false;
  // Sinais que chegam depois que o servidor nos pôs na sala e antes de a chamada começar aqui (quem
  // entrou logo depois de nós já mandou a oferta). Ficam guardados e são aplicados ao começar.
  let earlySignals = null;
  // Troca de transporte da sala (media:switch) que chegou no meio de uma entrada: vale quando ela termina.
  let switchAfterJoin = null;
  let callTimeTimer = null;

  function callElapsed() {
    const seconds = state.callStartedAt == null ? 0 : Math.max(0, Math.floor((Date.now() - state.callStartedAt) / 1000));
    const hours = Math.floor(seconds / 3600);
    const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
    if (hours) parts.unshift(hours);
    return { text: parts.map((part) => String(part).padStart(2, '0')).join(':'), iso: `PT${seconds}S` };
  }

  // O tempo aparece no cabeçalho da chamada e no botão "Em chamada"; todos marcados com data-call-time.
  function updateCallTime() {
    const { text, iso } = callElapsed();
    for (const timer of document.querySelectorAll('[data-call-time]')) {
      if (timer.textContent !== text) timer.textContent = text;
      timer.dateTime = iso;
    }
  }

  function callClock() {
    const { text, iso } = callElapsed();
    return el('span', { class: 'call-clock', title: 'Há quanto tempo você está nesta chamada' },
      // Recém-conectado: o ponto dá dois "pings" (motion), e não a cada nova renderização do cabeçalho.
      el('span', { class: 'call-clock-dot' + (state.callStartedAt && Date.now() - state.callStartedAt < 1500 ? ' ping' : ''), 'aria-hidden': 'true' }),
      el('time', { class: 'call-time', textContent: text, dateTime: iso, data: { callTime: '' }, 'aria-label': 'Tempo de chamada' }));
  }

  function startCallTime(startedAt) {
    state.callStartedAt = startedAt ?? Date.now();
    clearInterval(callTimeTimer);
    updateCallTime();
    // Recalcula pelo relógio para acompanhar abas em segundo plano sem acumular atraso.
    callTimeTimer = setInterval(updateCallTime, 1000);
  }

  function stopCallTime() {
    clearInterval(callTimeTimer);
    callTimeTimer = null;
    state.callStartedAt = null;
    updateCallTime();
  }
  document.addEventListener('visibilitychange', updateCallTime);

  // ---------------- a chamada continua quando a conexão cai ----------------
  // Do toque em "entrar" até a pessoa sair de vez, ela está na chamada, inclusive enquanto a conexão
  // cai e volta (rede oscilando, servidor reiniciando): o microfone fica aberto e o app de Android
  // mantém o serviço da call. Com o celular bloqueado, o Android não deixa abrir o microfone de novo
  // nem religar o serviço com ele; se a chamada acabasse a cada queda, a pessoa voltava ouvindo todo
  // mundo e ninguém a ouvia.
  let rejoinGiveUp = null;
  const REJOIN_LIMIT = 5 * 60_000; // tanto tempo sem conexão e a pessoa sai da chamada
  const micKey = () => JSON.stringify([state.micDeviceId, state.noiseMode, state.echoCancellation, state.voiceFx]);
  const capturing = (stream) => !!stream?.getAudioTracks().some((t) => t.readyState === 'live');

  function holdMic(stream) {
    if (!stream || heldMic?.stream === stream) return;
    dropHeldMic();
    heldMic = { stream, key: micKey() };
  }
  // Devolve o microfone guardado se ele ainda captura com as mesmas opções; senão o solta.
  function takeHeldMic() {
    const held = heldMic;
    heldMic = null;
    if (!held) return null;
    if (held.key === micKey() && capturing(held.stream) && capturing(noise.pipes.get(held.stream)?.raw || held.stream)) return held.stream;
    releaseMic(held.stream);
    return null;
  }
  function dropHeldMic() {
    const held = heldMic;
    heldMic = null;
    if (held) releaseMic(held.stream);
  }

  // A conexão caiu no meio da chamada: guarda a chamada para voltar a ela com a conexão.
  function holdCall() {
    if (!state.voiceChannel) return; // entrando: joinVoice percebe a queda e guarda a chamada
    heldCallName = callChannelName() || 'Chamada'; // o cartão e a janelinha mostram "Reconectando…"
    awaitRejoin({ channel: state.voiceChannel, serverId: callInfo()?.serverId, view: state.view, startedAt: state.callStartedAt });
    leaveVoice(false, false, { rejoin: true });
  }
  function awaitRejoin(rejoin) {
    rejoinVoice = rejoin;
    clearTimeout(rejoinGiveUp);
    rejoinGiveUp = setTimeout(() => {
      if (!rejoinVoice || joining || state.voiceChannel) return;
      endCall();
      toast('A conexão não voltou a tempo e você saiu da chamada.', 'info');
    }, REJOIN_LIMIT);
  }
  // A conexão voltou (e a sessão também): entra de novo na chamada guardada, com o mesmo microfone.
  function resumeCall() {
    const rejoin = rejoinVoice;
    if (!rejoin || joining || state.voiceChannel || !sessionReady) return;
    rejoinVoice = null;
    clearTimeout(rejoinGiveUp);
    joinVoice(rejoin.channel, { keepView: rejoin.view !== 'voice', serverId: rejoin.serverId, startedAt: rejoin.startedAt, silent: true });
  }
  // A pessoa saiu de vez (ou não há chamada para voltar): solta o microfone e desliga o serviço da call.
  function endCall() {
    if (clipChannel && !state.voiceChannel) clipEnd(); // a volta da chamada desistiu
    callTarget = null;
    heldCallName = '';
    rejoinVoice = null;
    clearTimeout(rejoinGiveUp);
    dropHeldMic();
    micWatch.tries = [];
    micWatch.silentRetried = false;
    syncAndroidCall();
  }

  // opts.keepView: entra na chamada sem trocar a tela (usado ao reconectar).
  async function joinVoice(channel, opts = {}) {
    if (joining) return; // clique duplo ou entrada já em andamento
    if (!window.RTCPeerConnection) return toast('Este navegador está com as chamadas desligadas (WebRTC). Ligue nas configurações dele ou use o app do Resenhex.');
    joining = true;
    callTarget = channel;
    const drops = socketDrops;
    let mic = null, joined = false;
    // A conexão caiu durante a entrada: a chamada fica guardada e volta com a conexão.
    const dropped = () => drops !== socketDrops || !socket.connected;
    // A pessoa saiu (pela notificação do Android) enquanto entrava.
    const abandoned = () => callTarget !== channel;
    try {
      if (state.voiceChannel) leaveVoice(true, false, { rejoin: true }); // trocar de sala mantém o microfone
      mic = takeHeldMic() || await micForCall();
      state.micStream = mic;
      // Microfone aberto e o app ainda na tela: o app de Android já liga o serviço da call.
      syncAndroidCall();
      if (abandoned() || dropped()) return;
      // opts.serverId: sala de outro servidor (reconectar ou ser movido enquanto olha outro servidor).
      // O microfone e o fone já vão na entrada: os outros nunca veem a pessoa chegar desmutada por um instante.
      const voice = { muted: state.muted || state.deafened, deafened: state.deafened, mediaVersion: 1 };
      const res = await call('voice:join', isDm(channel) ? { dm: channel, silent: !!opts.silent, ...voice } : { channel, serverId: opts.serverId ?? state.server.serverId, ...voice });
      if (abandoned() || dropped() || !res) return;
      joined = true;
      if (res.iceServers) state.iceServers = res.iceServers; // senha do retransmissor nova a cada entrada
      earlySignals = [];
      const media = await call('voice:media');
      if (abandoned() || dropped() || !media) return;
      state.mediaTransport = media.transport;
      startVoice(channel, media.transport === 'sfu' ? [] : res.peers, opts);
      const early = earlySignals;
      earlySignals = null;
      if (media.transport !== 'sfu') for (const signal of early) onSignal(signal);
      if (media.transport === 'sfu') {
        try { await sfu.connect(media); }
        catch (error) {
          // A rede não alcançou o servidor de mídia: a sala segue por conexão direta (P2P).
          const direct = state.voiceChannel === channel && await call('voice:media', { fallback: true });
          if (direct?.transport !== 'p2p') { leaveVoice(); toast(error.message || 'Não foi possível conectar ao servidor de mídia.', 'error'); return; }
          sfu.disconnect();
          state.mediaTransport = 'p2p';
          // Quem ainda estava no SFU recebe media:switch, reconecta e negocia com a gente.
          if (state.voiceChannel === channel) for (const sid of res.peers) getPeer(sid);
        }
      }
      if (opts.video) startVideo('camera');
    } catch (error) {
      // Sem isto, a pessoa ficava na sala sem ouvir e sem falar (ou nem entrava), e nada na tela dizia por quê.
      console.error('A entrada na chamada falhou:', error);
      if (!abandoned() && !dropped()) toast('Não consegui abrir a chamada. Tente de novo; se continuar, recarregue a página.');
      if (state.voiceChannel) leaveVoice();
    } finally {
      joining = false;
      earlySignals = null;
      if (!state.voiceChannel) {
        if (state.micStream === mic) state.micStream = null;
        if (!abandoned() && dropped()) {
          // A sessão antiga caiu com a sala junto; a volta entra de novo com o mesmo microfone.
          holdMic(mic);
          awaitRejoin({ channel, serverId: opts.serverId, view: opts.keepView ? state.view : 'voice', startedAt: opts.startedAt });
          resumeCall(); // a conexão pode ter voltado enquanto esperava
        } else {
          if (joined && socket.connected) socket.emit('voice:leave');
          if (mic && heldMic?.stream !== mic) releaseMic(mic);
          if (!abandoned()) endCall(); // não deu para entrar: a chamada acabou
        }
      }
      // A entrada pode ter conectado ao SFU mesmo com a sala já em P2P (quem não alcançou o SFU foi
      // outra pessoa): sem isso, a pessoa ficava sozinha no SFU, sem ouvir ninguém.
      const pending = switchAfterJoin;
      switchAfterJoin = null;
      if (pending && state.voiceChannel === channel) switchMedia(pending);
      useLateMic();
    }
  }

  function startVoice(channel, peers, opts = {}) {
    state.voiceChannel = channel;
    rejoinVoice = null; // entrou: nenhuma volta pendente vale mais
    clearTimeout(rejoinGiveUp);
    state.pinned = null;
    state.stageGrid = false;
    state.voiceSnapshot = null;
    startCallTime(opts.startedAt);
    // A chamada privada aparece em cima do chat da conversa; a de servidor ocupa a tela.
    if (!opts.keepView && isDm(channel)) openDm(channel);
    else if (!opts.keepView) { state.view = 'voice'; closePanels(); }
    Sounds.play('join');
    Sounds.preloadCall(); // os sons da chamada e os efeitos já ficam prontos para tocar na hora
    micTurn = Promise.resolve(); // uma troca presa na chamada anterior não segura as desta
    meterMic(state.micStream);
    applyAudio();
    // Quem entra inicia a conexão com todos que já estavam na sala.
    for (const sid of peers) getPeer(sid);
    sendVoiceState();
    if (clipChannel !== channel) clipEnd(); // trocou de sala; reconectar na mesma sala continua o mesmo áudio (D12)
    clipChannel = channel;
    clipUi.prepare();
    loadClips();
    render();
  }

  // No app de Android, a chamada liga um serviço com notificação fixa que mantém a call viva com a
  // tela bloqueada. Ele fica ligado de quando o microfone abre até a pessoa sair de vez, inclusive
  // durante uma queda da conexão. Os botões da notificação silenciam o microfone ou saem da chamada.
  function syncAndroidCall(micOff = state.muted || state.deafened) {
    if (!window.AndroidApp?.available) return;
    const channel = callTarget;
    const active = !!channel && !!(state.micStream || heldMic);
    if (active) {
      // Durante a volta à chamada o nome da sala pode faltar: fica o último, sem mexer na notificação.
      const name = isDm(channel) ? 'Chamada privada' : (state.voiceChannel === channel && callChannelName()) || channelById(channel)?.name;
      if (name || androidTitle.channel !== channel) androidTitle = { channel, name: name || 'Sala de voz' };
    }
    window.AndroidApp.callState(active, active ? androidTitle.name : '', micOff);
  }
  window.AndroidApp?.onCallAction((action) => {
    if (action === 'leave') leaveCall();
    else if (action === 'mute' && callTarget) $('#btn-mute').click();
    else if (action === 'deafen' && callTarget) $('#btn-deafen').click();
    // As setas da janelinha (APK 1.4.1+): a transmissão anterior ou a próxima.
    else if ((action === 'prev' || action === 'next') && state.voiceChannel) switchCallFloatStream(action === 'next' ? 1 : -1);
  });
  // Abrir a janelinha fecha menus e folhas abertos (eles ficariam por cima dela ao voltar) e desenha o cartão.
  window.AndroidApp?.onPip((on) => {
    if (on) { closeMenu(); hideTip(); }
    renderCallFloat();
  });
  // "Sair da call" da notificação vale também entrando ou esperando a conexão voltar.
  function leaveCall() {
    if (state.voiceChannel) leaveVoice();
    else endCall();
  }

  // rejoin: a pessoa volta logo (queda da conexão, troca de sala): o microfone e o serviço da call ficam.
  function leaveVoice(notify = true, sound = true, { rejoin = false } = {}) {
    if (!state.voiceChannel) return;
    if (micTestScope === 'menu') stopMicTest(false);
    Sounds.stopBoard();
    cameraPreviewSession?.close();
    stopVideo('screen', false);
    stopVideo('camera', false);
    sfu.disconnect();
    state.mediaTransport = null;
    state.videoEncoder = '';
    for (const sid of [...state.peers.keys()]) closePeer(sid);
    if (rejoin) holdMic(state.micStream);
    else releaseMic(state.micStream);
    state.micStream = null;
    attachGate(null);
    unwatchSpeaking(state.me.sid);
    if (rejoin) clipBuffer.pause(); // reconexão, troca P2P/SFU ou troca de sala: a entrada decide se o áudio continua
    else clipEnd();
    state.voiceChannel = null;
    state.voiceSnapshot = null;
    stopCallTime();
    state.view = 'chat';
    if (sound) Sounds.play('leave');
    if (notify && socket.connected) socket.emit('voice:leave');
    if (!rejoin) { endCall(); scheduleAudioRelease(); }
    render();
  }

  // ---------------- o microfone segue vivo na chamada ----------------
  // Microfone que parou de capturar (fone desconectado, captura encerrada ou em silêncio absoluto com
  // o app na tela) é reaberto sozinho; processamento da voz (IA ou efeito) que travou dá lugar ao
  // microfone direto. Com limite de tentativas, para não ficar pedindo o microfone sem parar.
  const micWatch = { tries: [], busy: false, clock: -1, clockAt: 0, meterClock: -1, meterClockAt: 0, silentSince: 0, silentRetried: false };
  // No celular, silêncio absoluto é o sistema cortando o microfone; no computador costuma ser o botão
  // de mudo do headset, e aí não há o que reabrir.
  const mobileCapture = !!window.AndroidApp?.available || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  function micRecoveryAllowed(now) {
    micWatch.tries = micWatch.tries.filter((time) => now - time < 120_000);
    return micWatch.tries.length < 3 && (!micWatch.tries.length || now - micWatch.tries.at(-1) > 10_000);
  }
  async function recoverMic(bypass) {
    micWatch.busy = true;
    micWatch.tries.push(performance.now());
    const stuck = bypass ? noise.ctx : null;
    try {
      if (bypass) {
        // O contexto travado fica para trás; a voz segue direto até a próxima entrada na chamada.
        noise.ctx = null;
        noise.modules.clear();
        await restartMic({ ...state, noiseMode: state.noiseMode === 'off' ? 'off' : 'browser', voiceFx: 'none' });
        stuck?.close().catch(() => {});
        mediaNotice('O processamento da sua voz travou. Seu microfone seguiu direto, sem a supressão por IA e sem efeito, até você entrar de novo na chamada.');
        sendVoiceState();
      } else {
        try { await restartMic(state, { fresh: true }); }
        catch (error) {
          // O microfone escolhido sumiu (fone desconectado): segue pelo padrão, sem mudar a escolha salva.
          if (!state.micDeviceId || !['NotFoundError', 'OverconstrainedError'].includes(error?.name)) throw error;
          await restartMic({ ...state, micDeviceId: '' });
        }
      }
    } catch {
      if (bypass && !noise.ctx) noise.ctx = stuck;
      mediaNotice('Seu microfone parou de captar e não voltou sozinho. Saia e entre de novo na chamada.');
    } finally {
      micWatch.busy = false;
      micWatch.clockAt = micWatch.meterClockAt = performance.now();
      if (state.voiceChannel) renderControls();
    }
  }
  // A senha do retransmissor vale de 24 a 30 h (server/turn.js) e chega no login e a cada entrada na sala.
  // Numa chamada mais longa, o app pede outra quando faltam menos de 6 h, para uma reconexão não ficar sem ele.
  setInterval(() => {
    const relay = (state.iceServers || []).find((server) => /^\d+:/.test(server.username || ''));
    if (!state.voiceChannel || !relay || !socket.connected || Number(relay.username.split(':')[0]) * 1000 - Date.now() > 6 * 3600_000) return;
    socket.timeout(10000).emit('ice:servers', {}, (error, res) => { if (!error && res?.iceServers) state.iceServers = res.iceServers; });
  }, 30 * 60_000);
  setInterval(() => {
    const stream = state.micStream;
    if (!state.voiceChannel || !stream || stream.listenOnly || joining || micWatch.busy) return;
    keepCallAudio();
    const now = performance.now();
    const pipe = noise.pipes.get(stream);
    const raw = (pipe?.raw || stream).getAudioTracks()[0];
    // Processamento travado: o relógio do contexto dele parou de andar com a página na tela (escondida,
    // o navegador pode pausar o áudio dela de propósito).
    let stalled = false;
    if (pipe && noise.ctx) {
      if (noise.ctx.currentTime !== micWatch.clock || document.hidden) { micWatch.clock = noise.ctx.currentTime; micWatch.clockAt = now; }
      stalled = now - micWatch.clockAt > 3000;
    }
    // Silêncio absoluto com o medidor funcionando: nenhum microfone de verdade entrega zero puro.
    // Com o app na tela não é corte do Android; reabrir o microfone resolve (uma vez por chamada).
    const meter = gate.meter?.ctx;
    if (meter && meter.currentTime !== micWatch.meterClock) { micWatch.meterClock = meter.currentTime; micWatch.meterClockAt = now; }
    const silent = !!meter && meter.state === 'running' && now - micWatch.meterClockAt < 1500 && gate.level <= -119;
    if (!silent || !mobileCapture || micInBackground()) micWatch.silentSince = 0;
    else micWatch.silentSince ||= now;
    const deaf = micWatch.silentSince && now - micWatch.silentSince > 4000 && !micWatch.silentRetried;
    const ended = !raw || raw.readyState === 'ended';
    if (!(ended || stalled || deaf) || !micRecoveryAllowed(now)) return;
    if (deaf) micWatch.silentRetried = true;
    recoverMic(stalled && !ended);
  }, 1000);

  // Estado do serviço da call contado pelo app de Android (APK 1.3.1+).
  let callServiceProblem = '';
  let micSilenced = false; // o Android está entregando silêncio no lugar do microfone (APK 1.3.2+)
  // Uma captura que o Android silenciou continua muda mesmo com o app de volta na tela: só uma
  // captura nova, aberta com o app na tela, volta a ter voz.
  let reopenTimer = null;
  function reopenSilencedMic() {
    clearTimeout(reopenTimer);
    reopenTimer = setTimeout(() => {
      if (!micSilenced || !state.voiceChannel || joining || micWatch.busy || micInBackground()) return;
      if (micRecoveryAllowed(performance.now())) recoverMic(false);
    }, 1000);
  }
  window.AndroidApp?.onCallService?.((status) => {
    micSilenced = !!status.silenced;
    const problem = !callTarget || !status.requested ? ''
      : status.silenced ? 'O Android pausou seu microfone com a tela bloqueada. Abra o Resenhex para voltar a falar.'
      : status.error ? 'O Android não deixou manter o microfone com a tela bloqueada. Abra o Resenhex e libere o uso da bateria para ele.'
      : '';
    if (problem && problem !== callServiceProblem) mediaNotice(problem);
    callServiceProblem = problem;
    if (micSilenced) reopenSilencedMic();
  });
  // App de Android saindo ou voltando para a tela (tela bloqueada, outro app).
  window.AndroidApp?.onAppVisibility?.((visible) => {
    if (!callTarget) return;
    keepCallAudio();
    const now = performance.now();
    micWatch.clockAt = micWatch.meterClockAt = now;
    // Fora da tela, o corte de sensibilidade abre já: o próximo timer pode demorar.
    if (!visible && state.voiceChannel && !gate.open) { gate.open = true; gate.lastLoud = now; applyAudio(); }
    if (visible) {
      micWatch.silentRetried = false; // de volta à tela, o microfone mudo pode ser reaberto de novo
      if (micSilenced) reopenSilencedMic();
      if (state.voiceChannel) renderControls(); // reafirma a call para o app (refaz o serviço se ele caiu)
    }
  });
  // No navegador do celular a captura também pode voltar muda da segunda tela.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) micWatch.silentRetried = false; });

  // Ligar ou atender numa conversa privada (com a câmera já ligada, na chamada de vídeo).
  function startDmCall(dm, opts = {}) {
    if (state.voiceChannel === dm) { openDm(dm); return Promise.resolve(); }
    return joinVoice(dm, { video: !!opts.video });
  }
  socket.on('dm:ring', (ring) => { dmCall.onRing(ring); render(); });
  socket.on('dm:ring:stop', (ring) => { dmCall.onRingStop(ring); render(); });

  // O servidor de mídia caiu: a sala inteira passa para conexão direta (P2P) e cada um reconecta.
  socket.on('media:switch', ({ transport }) => {
    if (joining) switchAfterJoin = transport;
    else switchMedia(transport);
  });
  function switchMedia(transport) {
    if (!state.voiceChannel || joining || state.mediaTransport === transport) return;
    mediaNotice('O servidor de mídia caiu. Passando a chamada para conexão direta…');
    joinVoice(state.voiceChannel, { keepView: state.view !== 'voice', serverId: callInfo()?.serverId, startedAt: state.callStartedAt, silent: true });
  }

  socket.on('voice:force-leave', ({ reason }) => {
    leaveVoice(false);
    toast(reason, 'info');
  });

  socket.on('voice:force-move', ({ channel, serverId, by }) => {
    const keepView = !!serverId && serverId !== state.server.serverId;
    joinVoice(channel, { serverId, keepView }).then(() => {
      if (state.voiceChannel === channel) toast(`${by} moveu você para ${callChannelName() || 'outro canal'}.`, 'info');
    });
  });

  socket.on('voice:stop-share', () => {
    stopVideo('screen', false);
    stopVideo('camera', false);
    toast('Você não pode mais usar vídeo.');
  });

  // Ids dos meus streams de vídeo, enviados junto da negociação para o outro lado
  // saber qual trilha é tela e qual é câmera.
  const videoIds = () => ({ screen: state.local.screen?.id, camera: state.local.camera?.id });

  // O Firefox e o Zen podem bloquear o som que a página toca sozinha: a chamada conectava muda, sem aviso.
  // O próximo clique ou tecla, em qualquer lugar, liga o som de todos.
  let soundBlocked = false;
  function playVoice(peer) {
    peer.audioEl.play().catch((error) => {
      if (error?.name !== 'NotAllowedError' || soundBlocked) return;
      soundBlocked = true;
      toast('O navegador bloqueou o som da chamada. Clique em qualquer lugar para ouvir.');
      const resume = () => {
        for (const type of ['click', 'keydown']) document.removeEventListener(type, resume, true);
        soundBlocked = false;
        for (const other of state.peers.values()) if (other.audioEl) playVoice(other);
      };
      for (const type of ['click', 'keydown']) document.addEventListener(type, resume, true);
    });
  }

  function getPeer(sid) {
    let peer = state.peers.get(sid);
    if (peer) return peer;

    const pc = new RTCPeerConnection({ iceServers: firstIceServers() });
    peer = {
      pc,
      polite: state.me.sid < sid, // "perfect negotiation": o educado cede em caso de colisão
      makingOffer: false,
      ignoreOffer: false,
      settingRemoteAnswer: false,
      micStream: null,
      audioEl: null,
      remote: { screen: null, camera: null },
      remoteIds: { screen: null, camera: null },
      senders: { screen: [], camera: [] },
      sid,
      adaptation: {},
      stats: {},
      recoveryAttempts: 0,
    };
    state.peers.set(sid, peer);

    for (const track of state.micStream.getTracks()) preferAudioCodecs(pc, pc.addTrack(track, state.micStream));
    if (state.local.camera) addVideoTracks(peer, 'camera');

    peer.negotiate = pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await applyLocalDescription(peer);
        socket.emit('signal', { to: sid, data: { description: pc.localDescription, video: videoIds() } });
      } catch (err) {
        console.error(err);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) socket.emit('signal', { to: sid, data: { candidate } });
    };

    pc.onconnectionstatechange = () => {
      connectionChanged(peer);
      if (pc.connectionState === 'connected') tuneSenders();
      renderDiagnostics();
    };

    pc.ontrack = ({ track, streams, receiver }) => {
      const stream = streams[0] || new MediaStream([track]);
      const kind = stream.id === peer.remoteIds.camera ? 'camera'
        : stream.id === peer.remoteIds.screen || track.kind === 'video' ? 'screen' : 'mic';
      if (kind !== 'mic') {
        if (kind === 'screen') mobileStream.tuneReceiver(receiver);
        peer.remote[kind] = stream;
        // Fora da chamada, só o cartão flutuante (renderStage já o redesenha): a tela escolhida pelas setas
        // sai do "carregando" quando chega.
        const refresh = () => { if (state.view === 'voice') renderStage(); else renderCallFloat(); };
        track.onmute = track.onunmute = refresh;
        stream.onremovetrack = () => {
          if (!stream.getTracks().length && peer.remote[kind] === stream) {
            peer.remote[kind] = null;
            renderStage();
          }
        };
        refresh();
        return;
      }
      peer.micStream = stream;
      if (!peer.audioEl) {
        peer.audioEl = new Audio();
        peer.audioEl.autoplay = true;
        setSinkId(peer.audioEl);
      }
      peer.audioEl.srcObject = stream;
      playVoice(peer);
      applyAudio();
      unwatchSpeaking(sid);
      watchSpeaking(sid, stream);
    };

    return peer;
  }

  // Descrição local com o som da tela da outra pessoa em estéreo (MediaPolicy.opusStereo); a voz
  // continua mono. Sem som de tela chegando, fica como sempre foi. Um navegador que não aceita a
  // descrição alterada segue em mono; se a negociação mudou no meio, quem chamou trata como antes.
  async function applyLocalDescription(peer) {
    const { pc } = peer;
    const mids = MediaPolicy.audioMids(pc.remoteDescription?.sdp, peer.remoteIds.screen);
    if (!mids.size) return pc.setLocalDescription();
    const answering = pc.signalingState === 'have-remote-offer';
    const description = await (answering ? pc.createAnswer() : pc.createOffer());
    try { await pc.setLocalDescription({ type: description.type, sdp: MediaPolicy.opusStereo(description.sdp, mids) }); }
    catch (error) {
      if (pc.signalingState !== (answering ? 'have-remote-offer' : 'stable')) throw error;
      await pc.setLocalDescription();
    }
  }

  function closePeer(sid) {
    const peer = state.peers.get(sid);
    if (!peer) return;
    clearTimeout(peer.recoveryTimer);
    peer.pc.close();
    if (peer.audioEl) peer.audioEl.srcObject = null;
    dropRoute('voice-' + sid);
    dropRoute('screen-' + sid);
    unwatchSpeaking(sid);
    state.peers.delete(sid);
  }

  socket.on('signal', (signal) => onSignal(signal));
  async function onSignal({ from, data }) {
    if (sfu.active()) return;
    if (!state.voiceChannel) { earlySignals?.push({ from, data }); return; }
    const peer = getPeer(from);
    const { pc } = peer;
    try {
      if (data.description) {
        // Uma resposta ainda sendo aplicada não conta como colisão; sem isso,
        // uma oferta que chega logo depois da resposta seria descartada.
        const readyForOffer = !peer.makingOffer && (pc.signalingState === 'stable' || peer.settingRemoteAnswer);
        const offerCollision = data.description.type === 'offer' && !readyForOffer;
        peer.ignoreOffer = !peer.polite && offerCollision;
        if (peer.ignoreOffer) return;
        peer.remoteIds = { screen: data.video?.screen || null, camera: data.video?.camera || null };
        peer.settingRemoteAnswer = data.description.type === 'answer';
        try {
          await pc.setRemoteDescription(remoteDescription(peer, data.description));
        } finally {
          peer.settingRemoteAnswer = false;
        }
        if (data.description.type === 'offer') {
          await applyLocalDescription(peer);
          socket.emit('signal', { to: from, data: { description: pc.localDescription, video: videoIds() } });
        }
        tuneSenders();
      } else if (data.candidate) {
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (err) {
          if (!peer.ignoreOffer) throw err;
        }
      }
    } catch (err) {
      console.error('Erro de sinalização:', err);
    }
  }

  socket.on('sound', ({ sound, from }) => {
    if (!state.voiceChannel || state.deafened || callMe()?.serverDeafened || state.sbMuted || state.localMuted.has(from)) return;
    const custom = callSounds().find((s) => s.id === sound);
    if (custom) Sounds.playCustom(custom.url, state.sbVolume, localStorage.getItem('token')).catch((error) => toast(error.message));
    else Sounds.playBoard(sound, state.sbVolume);
    const b = custom ? { label: custom.name, emoji: '🔊' } : Sounds.board[sound];
    if (b && from !== state.me.accountId) toast(`${callMember(from)?.name || 'Alguém'} tocou ${b.emoji} ${b.label}`, 'info');
  });

  function setSbMuted(v) {
    state.sbMuted = v;
    localStorage.setItem('sbMuted', v);
    if (v) Sounds.stopBoard();
    renderControls();
  }

  let soundUploadSession = null;
  function openSoundUpload() {
    if (!hasPerm('MANAGE_SOUNDBOARD') || !state.server.serverId) return;
    if ((state.server.soundboard || []).length >= 32) return toast('O servidor já tem 32 efeitos personalizados. Remova um para adicionar outro.');
    const serverId = state.server.serverId;
    openSoundDialog({
      serverId, title: 'Adicionar efeito sonoro', subtitle: 'Um som com a cara de ' + serverName() + '.',
      note: 'Escolha até 8 segundos de qualquer áudio ou vídeo. Disponível para a turma nos canais de voz.',
      nameLabel: 'NOME DO EFEITO', placeholder: 'Ex.: risada da turma', submitText: 'Adicionar ao servidor', saving: 'Adicionando o efeito ao servidor…',
      async save(clip, name) {
        const response = await fetch('/servers/' + serverId + '/sounds', { method: 'POST', headers: { 'x-token': localStorage.getItem('token'), 'x-sound-name': encodeURIComponent(name) }, body: clip.blob });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || 'Não foi possível adicionar o efeito.');
      },
      done() {
        toast('Efeito sonoro adicionado ao servidor!', 'info');
        if (adminOpen() && admin.page === 'soundboard') renderServerSettings(true);
      },
    });
  }
  // Escolher um áudio ou vídeo, recortar até 8 s e dar um nome. save(clip, nome) guarda; done() vem depois de fechar.
  function openSoundDialog({ serverId = null, title, subtitle, note, nameLabel, placeholder, submitText, saving, save, done }) {
    soundUploadSession?.close();
    const focus = document.activeElement;
    const roots = [$('#app'), $('#settings'), $('#server-settings')].map((element) => [element, element.inert]);
    roots.forEach(([element]) => { element.inert = true; });
    // Qualquer áudio ou vídeo: o arquivo inteiro é lido uma vez e o recorte escolhe até 8 s dele.
    let source = null, trimmer = null, autoName = '', epoch = 0, busy = false, closed = false;
    const status = el('p', { class: 'sound-status', role: 'status', ariaLive: 'polite' });
    const name = el('input', { id: 'sound-upload-name', type: 'text', maxLength: 32, required: true, placeholder, autocomplete: 'off' });
    const file = el('input', { id: 'sound-upload-file', type: 'file', accept: 'audio/*,video/*,.mp3,.wav,.ogg,.m4a,.mp4,.webm,.mov', hidden: true });
    const chosen = el('strong', { textContent: 'Escolha um áudio ou vídeo' });
    const details = el('small', { textContent: 'MP3, WAV, OGG, M4A, MP4 ou WEBM · até 50 MB' });
    const audio = el('audio', { preload: 'none', hidden: true, volume: state.sbVolume });
    const trimSlot = el('div');
    const preview = el('div', { class: 'sound-preview hidden' }, el('div', { class: 'sound-preview-title' }, Icon('headphones', 16), 'Pré-escuta · só você ouve'), trimSlot, audio);
    const fileIcon = el('span', { style: { display: 'contents' } }), fileName = el('span', { class: 'sound-file-name' }), fileLength = el('small');
    const change = el('button', { type: 'button', class: 'sound-file-change', textContent: 'Trocar', ariaLabel: 'Trocar arquivo', onclick: () => file.click() });
    const fileField = el('div', { class: 'sound-file-field hidden' }, el('span', { class: 'sound-field-label', textContent: 'ARQUIVO' }),
      el('div', { class: 'sound-file-row' }, fileIcon, fileName, fileLength, change));
    const submit = el('button', { type: 'submit', class: 'btn-primary', textContent: submitText, disabled: true });
    const choose = el('button', { type: 'button', class: 'sound-dropzone', onclick: () => file.click() },
      el('span', { class: 'sound-upload-icon' }, Icon('upload', 28)), chosen, details, el('span', { textContent: 'Selecionar arquivo', class: 'sound-select-label' }));
    const readyText = () => (source?.duration > SoundTrimmer.MAX ? 'Escolha o trecho e dê um nome ao som.' : 'Confira a pré-escuta e dê um nome ao som.');
    const isVideo = (selected) => /^video\//.test(selected.type) || /\.(mp4|webm|mov|mkv)$/i.test(selected.name || '');
    async function selectFile(selected) {
      if (!selected || busy) return;
      const current = ++epoch; source = null; submit.disabled = true;
      trimmer?.destroy(); trimmer = null; trimSlot.replaceChildren();
      preview.classList.add('hidden'); fileField.classList.add('hidden'); choose.classList.remove('hidden');
      chosen.textContent = selected.name || 'Arquivo selecionado';
      status.textContent = isVideo(selected) ? 'Tirando o som do vídeo…' : 'Lendo o áudio…';
      try {
        const result = await Sounds.decodeFile(selected);
        if (closed || current !== epoch) return;
        source = result;
        setSinkId(audio);
        trimmer = SoundTrimmer.create({ el, Icon, source, audio, encode: Sounds.encodeClip, onChange: () => { status.textContent = readyText(); }, onError: (message) => { status.textContent = message; } });
        trimSlot.replaceChildren(trimmer.node);
        // O nome sugerido acompanha a troca de arquivo até a pessoa escrever o dela.
        if (!name.value || name.value === autoName) name.value = autoName = (selected.name || 'Meu som').replace(/\.[^.]+$/, '').slice(0, 32);
        fileIcon.replaceChildren(Icon(isVideo(selected) ? 'clapperboard' : 'music', 18));
        fileName.textContent = fileName.title = selected.name || 'Arquivo selecionado';
        fileLength.textContent = SoundTrimmer.clock(result.duration);
        choose.classList.add('hidden'); preview.classList.remove('hidden'); fileField.classList.remove('hidden');
        submit.disabled = false; status.textContent = readyText();
      } catch (error) { if (!closed && current === epoch) status.textContent = error.message || 'Não foi possível ler esse arquivo.'; }
    }
    file.onchange = () => { selectFile(file.files[0]); file.value = ''; };
    const close = () => {
      if (busy || closed) return; closed = true; epoch++; trimmer?.destroy(); source = null;
      Motion.leave(overlay); roots.forEach(([element, inert]) => { element.inert = inert; });
      document.removeEventListener('keydown', onKey, true); soundUploadSession = null; focus?.focus();
    };
    const cancel = el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancelar', onclick: close });
    const form = el('form', { class: 'sound-dialog-card', role: 'dialog', ariaModal: 'true', ariaLabelledby: 'sound-upload-title', onsubmit: async (event) => {
      event.preventDefault(); if (!source || !trimmer || busy) return;
      let clip;
      try { const { start, end } = trimmer.range(); clip = Sounds.encodeClip(source, start, end); }
      catch (error) { status.textContent = error.message; return; }
      busy = true; submit.disabled = change.disabled = cancel.disabled = name.disabled = true; trimmer.stop(); trimSlot.inert = true;
      status.textContent = saving;
      try {
        await save(clip, name.value.trim());
        busy = false; close(); done();
      } catch (error) { status.textContent = error.message || 'Confira a conexão e tente novamente.'; }
      finally { busy = false; submit.disabled = change.disabled = cancel.disabled = name.disabled = false; trimSlot.inert = false; }
    } },
    el('div', { class: 'sound-dialog-head' }, el('span', { class: 'sound-dialog-emblem' }, Icon('music', 28)),
      el('div', {}, el('h2', { id: 'sound-upload-title', textContent: title }), el('p', { textContent: subtitle }))),
    el('div', { class: 'sound-limit-note' }, Icon('info', 16), note),
    choose, file, preview, fileField, el('label', { htmlFor: name.id, textContent: nameLabel }, name), status,
    el('div', { class: 'confirm-actions' }, cancel, submit));
    // Soltar um arquivo em qualquer ponto da janela também serve, antes ou depois de escolher.
    form.ondragover = (event) => { event.preventDefault(); choose.classList.add('dragging'); };
    form.ondragleave = (event) => { if (!form.contains(event.relatedTarget)) choose.classList.remove('dragging'); };
    form.ondrop = (event) => { event.preventDefault(); choose.classList.remove('dragging'); selectFile(event.dataTransfer.files[0]); };
    const overlay = el('div', { class: 'confirm-overlay sound-upload-overlay', onmousedown: (event) => { if (event.target === overlay) close(); } }, form);
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
      if (event.key === 'Tab') {
        const nodes = [...form.querySelectorAll('button, input:not([hidden]), [tabindex="0"]')].filter((n) => !n.disabled && !n.closest('.hidden'));
        const first = nodes[0], last = nodes.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    soundUploadSession = { serverId, close };
    document.body.append(overlay); document.addEventListener('keydown', onKey, true); choose.focus();
  }

  function soundboardPage() {
    const sounds = state.server.soundboard || [];
    return el('section', {}, pageHead('Efeitos sonoros', 'Os sons desta turma ficam disponíveis no painel de efeitos das chamadas.'),
      el('div', { class: 'sound-upload' }, el('strong', { textContent: `${sounds.length} de 32 efeitos personalizados` }),
        el('p', { class: 'section-description', textContent: 'Envie um áudio ou vídeo e escolha até 8 segundos dele. A pré-escuta toca só para você.' }),
        el('button', { type: 'button', class: 'btn-primary', onclick: openSoundUpload }, Icon('plus', 18), 'Adicionar efeito sonoro')),
      el('div', { class: 'server-sound-list' }, sounds.length ? sounds.map((sound) => el('div', { class: 'server-sound-row' },
        Icon('music', 22), el('div', { class: 'sound-title' }, el('strong', { textContent: sound.name }), el('small', { textContent: sound.duration.toFixed(1).replace('.', ',') + ' segundos' })),
        el('button', { type: 'button', class: 'btn-ghost', ariaLabel: 'Pré-escutar ' + sound.name, onclick: () => Sounds.playCustom(sound.url, state.sbVolume, localStorage.getItem('token')).catch((error) => toast(error.message)) }, Icon('headphones', 16), 'Ouvir'),
        el('button', { type: 'button', class: 'btn-ghost danger', ariaLabel: 'Remover ' + sound.name, onclick: async () => {
          if (await confirmDialog({ title: 'Remover efeito sonoro', text: `Remover “${sound.name}” do servidor?`, confirm: 'Remover' })) await call('sound:remove', { id: sound.id });
        } }, Icon('trash', 16), 'Remover'))) : el('p', { class: 'section-description', textContent: 'Ainda não há efeitos personalizados. Adicione o primeiro som da turma.' })));
  }

  // Emojis do servidor: PNG/JPG/WebP viram um PNG quadrado de 128 px; GIF vai como está (até 512 KB).
  const MAX_EMOJIS = 50;
  const emojiName = (fileName) => (fileName || 'emoji').replace(/\.[^.]+$/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32).padEnd(2, '_');
  async function uploadEmojis(files) {
    const serverId = state.server.serverId;
    let added = 0;
    for (const file of files) {
      if ((state.server.emojis || []).length + added >= MAX_EMOJIS) { toast(`O servidor já tem ${MAX_EMOJIS} emojis.`); break; }
      try {
        let body;
        if (file.type === 'image/gif') {
          if (file.size > 512 * 1024) throw new Error(`“${file.name}” passa de 512 KB. Use um GIF menor.`);
          body = file;
        } else body = await (await fetch(await cropToSquarePng(file, 128))).blob();
        let name = emojiName(file.name);
        const taken = new Set((state.server.emojis || []).map((e) => e.name.toLowerCase()));
        for (let i = 2; taken.has(name.toLowerCase()); i++) name = emojiName(file.name).slice(0, 29) + '_' + i;
        const response = await fetch('/servers/' + serverId + '/emojis', { method: 'POST', headers: { 'x-token': localStorage.getItem('token'), 'x-emoji-name': encodeURIComponent(name) }, body });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'Não foi possível adicionar o emoji.');
        added++;
      } catch (error) { toast(error.message || 'Não foi possível adicionar o emoji.'); }
    }
    if (added) toast(added === 1 ? 'Emoji adicionado ao servidor!' : `${added} emojis adicionados ao servidor!`, 'info');
  }

  function emojisPage() {
    const emojis = state.server.emojis || [];
    const input = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', multiple: true, hidden: true });
    input.onchange = () => { const files = [...input.files]; input.value = ''; uploadEmojis(files); };
    const drop = el('button', { type: 'button', class: 'emoji-dropzone', disabled: emojis.length >= MAX_EMOJIS, onclick: () => input.click(),
      ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('dragging'); },
      ondragleave: (e) => e.currentTarget.classList.remove('dragging'),
      ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('dragging'); uploadEmojis([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'))); } },
    el('span', { class: 'sound-upload-icon' }, Icon('upload', 26)), el('strong', { textContent: 'Enviar emojis' }),
    el('small', { textContent: 'PNG, JPG, WebP ou GIF · fica quadrado, 128 px · arraste vários de uma vez' }));
    const row = (emoji) => {
      const name = el('input', { type: 'text', value: emoji.name, maxLength: 32, spellcheck: false, ariaLabel: 'Nome do emoji ' + emoji.name });
      const commit = async () => {
        const next = name.value.trim();
        if (next === emoji.name) return;
        if (!await call('emoji:rename', { id: emoji.id, name: next })) name.value = emoji.name;
        else toast('Emoji renomeado para :' + next + ':', 'info');
      };
      name.onkeydown = (e) => { if (e.key === 'Enter') name.blur(); if (e.key === 'Escape') { name.value = emoji.name; name.blur(); } };
      name.onblur = commit;
      return el('div', { class: 'server-emoji-row' },
        el('img', { src: emoji.url, alt: '', class: 'server-emoji-img', draggable: false }),
        el('label', { class: 'server-emoji-name' }, el('span', { textContent: ':' }), name, el('span', { textContent: ':' })),
        el('button', { type: 'button', class: 'btn-ghost danger', ariaLabel: 'Remover ' + emoji.name, onclick: async () => {
          if (await confirmDialog({ title: 'Remover emoji', text: `Remover :${emoji.name}: do servidor? Mensagens antigas mostram só o nome.`, confirm: 'Remover' })) await call('emoji:remove', { id: emoji.id });
        } }, Icon('trash', 16), 'Remover'));
    };
    return el('section', {}, pageHead('Emojis', 'Emojis com a cara de ' + serverName() + '. Todo mundo do servidor pode usar nas mensagens e reações.'),
      el('div', { class: 'sound-upload emoji-upload' }, el('strong', { textContent: `${emojis.length} de ${MAX_EMOJIS} emojis` }),
        el('p', { class: 'section-description', textContent: 'Na mensagem, escreva :nome: ou escolha pelo seletor de emojis, na aba do servidor.' }), drop, input),
      emojis.length ? el('div', { class: 'server-emoji-list' }, emojis.map(row))
        : el('p', { class: 'section-description', textContent: 'Ainda não há emojis próprios. Envie o primeiro da turma.' }));
  }

  function openSoundboard(anchor) {
    const menu = $('#context-menu');
    const allowed = callPerm('SOUNDBOARD') && !timedOut(callMe());
    const makeCard = (id, s) => el('div', { class: 'sb-card' }, el('button', {
      class: 'sb-btn', disabled: !allowed, tip: allowed ? 'Tocar para a sala' : 'Sem permissão para efeitos sonoros',
      ariaLabel: 'Tocar ' + s.label + ' para a sala', onclick: () => call('sound:play', { sound: id }),
    }, el('span', { class: 'sb-emoji', textContent: s.emoji }), el('span', { textContent: s.label })),
    el('button', { type: 'button', class: 'sb-preview', ariaLabel: 'Pré-escutar ' + s.label, onclick: () => {
      if (s.url) Sounds.playCustom(s.url, state.sbVolume, localStorage.getItem('token')).catch((error) => toast(error.message));
      else Sounds.playBoard(id, state.sbVolume);
    } }, Icon('headphones', 12), 'Ouvir'));
    const grid = el('div', { class: 'sb-grid' }, Object.entries(Sounds.board).map(([id, s]) => makeCard(id, s)));
    const custom = callSounds();
    const customGrid = el('div', { class: 'sb-grid' }, custom.map((s) => makeCard(s.id, { label: s.name, emoji: '🔊', url: s.url })));
    const vol = el('input', { type: 'range', min: 0, max: 100, value: Math.round(state.sbVolume * 100) });
    const volLabel = el('span', { textContent: `Volume dos efeitos: ${vol.value}%` });
    vol.oninput = () => {
      state.sbVolume = vol.value / 100;
      volLabel.textContent = `Volume dos efeitos: ${vol.value}%`;
      localStorage.setItem('sbVolume', state.sbVolume);
    };
    menu.replaceChildren(el('div', { class: 'menu-section', textContent: 'EFEITOS SONOROS' }), grid,
      el('div', { class: 'menu-section', textContent: 'DO SERVIDOR' }),
      custom.length ? customGrid : el('p', { class: 'sb-empty', textContent: 'Adicione o primeiro som da sua turma.' }),
      el('button', { type: 'button', class: 'sb-add', disabled: !hasPerm('MANAGE_SOUNDBOARD'),
        tip: hasPerm('MANAGE_SOUNDBOARD') ? 'Enviar um áudio de até 8 segundos' : 'Requer a permissão Gerenciar efeitos sonoros',
        onclick: () => { closeMenu(); openSoundUpload(); } }, Icon('plus', 18), 'Adicionar efeito sonoro'),
      el('div', { class: 'menu-sep' }), el('div', { class: 'menu-range' }, volLabel, vol),
      menuItem('Parar pré-escuta', 'headphones', () => Sounds.stopBoard()),
      menuItem(state.sbMuted ? 'Ativar efeitos sonoros dos outros' : 'Silenciar efeitos sonoros', state.sbMuted ? 'volume' : 'volumeX', () => setSbMuted(!state.sbMuted)));
    menu.style.width = '320px';
    // No celular os efeitos abrem como folha embaixo, na largura da tela, por cima dos botões da chamada.
    menu.classList.toggle('sheet-menu', !hasMouse() && matchMedia('(max-width:640px)').matches);
    const r = anchor.getBoundingClientRect();
    menu.classList.remove('hidden');
    showMenuAt(r.left + r.width / 2 - 160, r.top - menu.offsetHeight - 8);
  }

  // CLIPAR: clipe novo na chamada (inclusive o meu): entra na lista e aparece o aviso para baixar.
  socket.on('clip:new', (clip) => {
    if (!state.voiceChannel || !clip?.id) return;
    state.clips = [clip, ...state.clips.filter((c) => c.id !== clip.id)];
    clipUi.setList(state.clips);
    clipUi.showNotice(clip);
    render();
  });
  // Quem clipou trocou o título: muda na lista de todo mundo que recebeu o clipe.
  socket.on('clip:update', (clip) => {
    if (!state.voiceChannel || !clip?.id) return;
    state.clips = state.clips.map((c) => (c.id === clip.id ? { ...c, ...clip } : c));
    clipUi.update(clip);
  });
  socket.on('voice:peer-left', ({ id }) => {
    if (earlySignals) earlySignals = earlySignals.filter((signal) => signal.from !== id); // saiu antes de a chamada começar aqui
    closePeer(id);
    if (state.view === 'voice') renderStage();
  });

  // ---------------- câmera e compartilhamento de tela ----------------
  // Codec preferido para cada tipo: VP9 tem ferramentas para conteúdo de tela (texto nítido
  // com pouca banda); H.264 costuma ter codificação por hardware (leve para quem está jogando).
  // Voz: RED manda cada pedacinho de áudio duas vezes, então a fala não "picota" quando
  // a internet perde pacotes. Se o outro lado não suportar, a negociação cai para Opus.
  function preferAudioCodecs(pc, sender) {
    const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
    const caps = window.RTCRtpReceiver?.getCapabilities?.('audio');
    if (!transceiver?.setCodecPreferences || !caps) return;
    const red = caps.codecs.filter((c) => c.mimeType.toLowerCase() === 'audio/red');
    const opus = caps.codecs.filter((c) => c.mimeType.toLowerCase() === 'audio/opus');
    if (!opus.length) return;
    try {
      transceiver.setCodecPreferences([...red, ...opus, ...caps.codecs.filter((c) => !red.includes(c) && !opus.includes(c))]);
    } catch {}
  }

  // Usa o primeiro codec da lista que o navegador suportar (nem todo Chromium tem H.264).
  // A lista inteira vale como ordem de preferência: quem não decodifica o primeiro (AV1) negocia o
  // segundo (VP9), e não o primeiro codec que o navegador listar. Os demais continuam negociados,
  // para dar para trocar de codec depois sem renegociar (encodings[0].codec).
  // No H.264, os perfis que a placa de vídeo codifica vêm antes (MediaPolicy.h264Rank): o Constrained
  // Baseline (42e01f) cai no OpenH264, no processador, mesmo com NVIDIA, AMD ou Intel.
  function preferCodec(pc, sender, mimes) {
    const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
    const caps = window.RTCRtpReceiver?.getCapabilities?.('video');
    if (!transceiver?.setCodecPreferences || !caps) return;
    const usable = (c, mime) => c.mimeType.toLowerCase() === mime.toLowerCase()
      // VP9 perfil 0 e AV1 perfil 0 (main) são os que todo mundo codifica; os outros são de 10/12 bits ou 4:4:4.
      && (mime !== 'video/VP9' || !c.sdpFmtpLine || c.sdpFmtpLine.includes('profile-id=0'))
      && (mime !== 'video/AV1' || !c.sdpFmtpLine || !/(^|;)profile=[1-9]/.test(c.sdpFmtpLine));
    const first = mimes.flatMap((mime) => caps.codecs.filter((c) => usable(c, mime)).sort((a, b) => MediaPolicy.h264Rank(a) - MediaPolicy.h264Rank(b)));
    if (!first.length) return;
    try {
      transceiver.setCodecPreferences([...first, ...caps.codecs.filter((c) => !first.includes(c))]);
    } catch {}
  }

  // A conexão com o servidor de mídia caiu (reinício do SFU, rede): entra de novo na mesma chamada.
  // Se cair várias vezes seguidas, sai de vez em vez de ficar tentando para sempre.
  let mediaLosses = [];
  function recoverMedia() {
    if (!state.voiceChannel || joining || !socket.connected) return; // a reconexão do socket já refaz a chamada
    const now = Date.now();
    mediaLosses = mediaLosses.filter((t) => now - t < 60_000);
    if (mediaLosses.length >= 3) { leaveVoice(); toast('A conexão com a chamada caiu várias vezes. Entre de novo quando a internet estabilizar.', 'error'); return; }
    mediaLosses.push(now);
    mediaNotice('A conexão com a chamada caiu. Reconectando…');
    heldCallName = callChannelName() || 'Chamada';
    joinVoice(state.voiceChannel, { keepView: state.view !== 'voice', serverId: callInfo()?.serverId, startedAt: state.callStartedAt, silent: true });
  }
  const sfu = MediaSfu({ state, renderStage, applyAudio, watchSpeaking, unwatchSpeaking, closePeer, notice: (message) => mediaNotice(message), onLost: recoverMedia, tuneReceiver: (receiver) => mobileStream.tuneReceiver(receiver) });
  const { isWatching, setWatching, getWatchQuality, setWatchQuality, syncViewerQuality, addVideoTracks, syncScreenSubscriptions, videoBitrates, remoteDescription, tuneSenders, applySharePreset, setSharePreset, captureScreen, watchScreenTrack, switchScreen, startVideo, stopVideo, connectionChanged, renderDiagnostics, updateStreamStats, mediaNotice, firstIceServers, labStats } = MediaSession({ state, socket, call, el, toast, voiceEntry, member: callMember, render, renderStage, sendVoiceState, preferCodec, ownAudio, sfu });
  // Prévia da transmissão para quem está na chamada sem assistir: a última foto da tela de quem transmite.
  const streamPreview = StreamPreview({ state, socket, el, voiceEntry, roomEntries: () => voiceEntries(state.voiceChannel), onPreview: () => { if (state.view === 'voice') renderStage(); } });
  const streamZoom = StreamZoom({ el, Icon, syncViewerQuality });
  const mobileStream = MobileStream({ state, el, Icon, toast, member: callMember, voiceEntry, syncViewerQuality, openWatchQualityMenu, toggleStreamMute, streamSound, togglePip });

  function openWatchQualityMenu(sid, anchor) {
    const menu = $('#context-menu');
    menu.replaceChildren(el('div', { class: 'menu-section', textContent: 'QUALIDADE PARA ASSISTIR' }),
      ...Object.entries(MediaPolicy.watchModes).map(([key, mode]) => el('button', {
        class: 'menu-item preset' + (key === getWatchQuality(sid) ? ' selected' : ''),
        onclick: () => { closeMenu(); setWatchQuality(sid, key); },
      }, el('div', { textContent: mode.label }), el('div', { class: 'muted-text', textContent: mode.desc }))),
      el('div', { class: 'menu-tip', textContent: 'A qualidade acompanha sua reprodução. Em segundo plano o vídeo economiza recursos e o áudio continua.' }));
    const rect = anchor.getBoundingClientRect();
    menu.classList.remove('hidden');
    showMenuAt(rect.left, rect.top - menu.offsetHeight - 8);
  }

  // Leva vozes, transmissões e efeitos para a saída de áudio escolhida.
  function syncSpeaker() {
    for (const peer of state.peers.values()) if (peer.audioEl) setSinkId(peer.audioEl);
    if (micTest) setSinkId(micTest.audio);
    document.querySelectorAll('#stage video').forEach(setSinkId);
    if (callOutput.bus) audioCtx.setSinkId?.(state.speakerDeviceId || '').catch(() => {});
    applyAudio();
  }

  // Menu de dispositivos da chamada: microfone e saída (audio) ou câmera (video).
  async function openDeviceMenu(kind, anchor) {
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) || [];
    const menu = $('#context-menu');
    const width = kind === 'audio' ? 320 : 280;
    const positionMenu = () => {
      const rect = anchor.getBoundingClientRect(), top = (anchor.closest('#stage-controls') || anchor).getBoundingClientRect().top;
      showMenuAt(rect.left + rect.width / 2 - width / 2, top - menu.offsetHeight - 8);
    };
    const choices = (deviceKind, key, fallback, apply, compact = false) => {
      // "default"/"communications" do Chrome repetem um aparelho real; "Padrão do sistema" já cobre.
      const found = devices.filter((d) => d.kind === deviceKind && d.deviceId && !['default', 'communications'].includes(d.deviceId));
      const current = ['default', 'communications'].includes(state[key]) ? '' : state[key];
      const options = [{ id: '', label: 'Padrão do sistema' }, ...found.map((d, i) => ({ id: d.deviceId, label: d.label || `${fallback} ${i + 1}` }))];
      if (current && !options.some((o) => o.id === current)) options.push({ id: current, label: 'Dispositivo salvo (desconectado)', missing: true });
      if (compact) {
        const label = deviceKind === 'audioinput' ? 'Microfone' : 'Saída de áudio';
        const select = el('select', { class: 'device-select', ariaLabel: label, data: { device: key } },
          options.map((o) => el('option', { value: o.id, textContent: o.label, disabled: !!o.missing })));
        select.value = current;
        select.title = options.find((o) => o.id === current)?.label || label;
        select.onchange = async () => {
          const option = options.find((o) => o.id === select.value);
          if (!option || option.missing) return;
          select.disabled = true;
          const testing = deviceKind === 'audioinput' && micTestScope === 'menu';
          if (testing) stopMicTest(false, 'menu');
          try { await apply(option.id, option.label); }
          finally {
            select.value = ['default', 'communications'].includes(state[key]) ? '' : state[key];
            select.title = options.find((o) => o.id === select.value)?.label || label;
            select.disabled = false;
          }
          if (testing && menu.contains(select) && !menu.classList.contains('hidden') && state.voiceChannel) await startMicTest('menu', false);
        };
        return [el('label', { class: 'device-field' },
          el('span', { class: 'device-field-label' }, Icon(deviceKind === 'audioinput' ? 'mic' : 'headphones', 14), el('span', { textContent: label })), select)];
      }
      return options.map((o) => el('button', {
        type: 'button', class: 'menu-item device-item' + (o.id === current ? ' current' : '') + (o.missing ? ' missing' : ''), role: 'menuitemradio', ariaChecked: String(o.id === current),
        onclick: async () => { closeMenu(); if (o.id !== current && !o.missing) await apply(o.id, o.label); },
      }, el('span', { class: 'device-name', textContent: o.label }), o.id === current ? Icon('check', 16) : null));
    };
    const items = [];
    if (kind === 'audio') {
      const fields = choices('audioinput', 'micDeviceId', 'Microfone', async (id, label) => {
        if (state.voiceChannel) {
          try { await restartMic({ ...state, micDeviceId: id }); }
          catch { toast('Não foi possível usar esse microfone. O anterior continua ligado.', 'error'); return; }
        }
        state.micDeviceId = id;
        localStorage.setItem('micDeviceId', id);
        toast('Microfone: ' + label, 'info');
      }, true);
      if ('setSinkId' in HTMLMediaElement.prototype) {
        fields.push(...choices('audiooutput', 'speakerDeviceId', 'Saída', (id, label) => {
          state.speakerDeviceId = id;
          localStorage.setItem('speakerDeviceId', id);
          syncSpeaker();
          toast('Saída de áudio: ' + label, 'info');
        }, true));
      }
      items.push(el('div', { class: 'device-head' }, Icon('waves', 18), el('strong', { textContent: 'Áudio da chamada' })),
        el('div', { class: 'device-fields' }, fields));
      const vol = el('input', { type: 'range', min: 0, max: 100, value: state.outputVolume, ariaLabel: 'Volume da chamada' });
      const value = el('span', { textContent: state.outputVolume + '%' });
      vol.style.setProperty('--fill', state.outputVolume + '%');
      vol.oninput = () => {
        state.outputVolume = Number(vol.value);
        value.textContent = vol.value + '%';
        vol.style.setProperty('--fill', vol.value + '%');
        localStorage.setItem('outputVolume', vol.value);
        applyAudio();
      };
      items.push(el('div', { class: 'menu-range' }, el('div', { class: 'menu-range-head' }, el('span', { textContent: 'Volume da chamada' }), value), vol));
      const fxCurrent = el('span', { class: 'device-effect-current' });
      const updateCurrentFx = () => {
        const preset = VoiceFx.choice(state.voiceFx);
        fxCurrent.dataset.active = String(state.voiceFx !== 'none');
        fxCurrent.replaceChildren(voicePresetIcon(preset, 'device-effect-emoji'), el('span', { textContent: preset.label }));
      };
      updateCurrentFx();
      // Modificador de voz: troca na hora, com o menu aberto para experimentar outros.
      const chips = VoiceFx.options().map(([id, p]) => el('button', {
        type: 'button', class: 'vfx-chip' + (id === VoiceFx.selection(state.voiceFx) ? ' selected' : ''), role: 'menuitemradio', ariaChecked: String(id === VoiceFx.selection(state.voiceFx)), tip: p.desc,
        onclick: async () => {
          chips.forEach((chip) => { chip.disabled = true; });
          try {
            await setVoiceFx(id);
            if (micTestScope === 'menu') await updateMicTestFx(state.voiceFx);
            for (const chip of chips) {
              chip.classList.toggle('selected', chip.dataset.fx === VoiceFx.selection(state.voiceFx));
              chip.setAttribute('aria-checked', String(chip.dataset.fx === VoiceFx.selection(state.voiceFx)));
            }
            updateCurrentFx();
          } catch (error) { toast(error.message, 'error'); } finally {
            chips.forEach((chip) => { chip.disabled = micTestStarting; });
          }
        },
        data: { fx: id },
      }, voicePresetIcon(p, 'vfx-chip-icon'), el('span', { textContent: p.label })));
      const fxOptions = el('div', { id: 'voice-fx-options', class: 'device-effect-options hidden' }, el('div', { class: 'vfx-chips' }, chips));
      const fxToggle = el('button', {
        type: 'button', id: 'voice-fx-toggle', class: 'device-effects-toggle', ariaExpanded: 'false', ariaControls: 'voice-fx-options',
        onclick: () => {
          const open = fxOptions.classList.toggle('hidden') === false;
          fxToggle.setAttribute('aria-expanded', String(open));
          positionMenu();
        },
      }, el('span', { class: 'device-effects-label' }, Icon('sparkles', 16), el('span', { textContent: 'Efeitos de voz' })), fxCurrent, Icon('chevronDown', 16));
      items.push(el('div', { class: 'device-effects' }, fxToggle, fxOptions));
      items.push(el('button', {
        type: 'button', id: 'voice-fx-preview', class: 'vfx-preview', ariaPressed: 'false', onclick: () => toggleMicTest('menu'),
      }, Icon('headphones', 16), el('span', { textContent: 'Ouvir minha voz' })),
      el('p', { class: 'vfx-preview-note', textContent: 'Use fone. Durante o teste, seu microfone fica mudo na chamada.' }));
      items.push(el('div', { class: 'device-footer' }, menuItem('Configurações de voz', 'settings', () => { closePanels(); preferences.open('voice'); })));
    } else {
      items.push(el('div', { class: 'menu-section', textContent: 'CÂMERA' }), ...choices('videoinput', 'cameraDeviceId', 'Câmera', async (id, label) => {
        state.cameraDeviceId = id;
        localStorage.setItem('cameraDeviceId', id);
        // Com a câmera ligada, reabre já no aparelho novo.
        if (state.local.camera) { stopVideo('camera'); await startVideo('camera'); }
        toast('Câmera: ' + label, 'info');
      }));
      if (state.voiceChannel && canVideo()) items.push(el('div', { class: 'menu-sep' }),
        menuItem(state.local.camera ? 'Desligar câmera' : 'Ligar câmera', state.local.camera ? 'cameraOff' : 'camera', () => $('#btn-camera').click()));
      items.push(el('div', { class: 'menu-sep' }), menuItem('Configurações de vídeo', 'settings', () => { closePanels(); preferences.open('voice'); }));
    }
    closeMenu();
    menu.style.width = width + 'px';
    menu.classList.add('device-menu');
    menu.classList.toggle('audio-device-menu', kind === 'audio');
    menu.replaceChildren(...items);
    // Abre acima da barra inteira da chamada (não por cima dela).
    menu.classList.remove('hidden');
    positionMenu();
    menu.querySelector('.device-select, .device-item.current, .device-item')?.focus();
  }

  if (window.DesktopApp?.available) window.DesktopApp.shareQuality = { presets: Object.fromEntries(sharePresetEntries()), current: () => state.sharePreset, set: setSharePreset };
  // O app do Windows troca a transmissão sozinho quando a partida abre ou acaba.
  if (window.DesktopApp) window.DesktopApp.follow = { switch: (message) => switchScreen(message), stop: () => { if (state.local.screen) { stopVideo('screen'); mediaNotice('A janela transmitida fechou e não voltou. A transmissão parou.'); } } };

  function openShareMenu(anchor) {
    const menu = $('#context-menu');
    const live = !!state.local.screen;
    // No app, a qualidade fica na própria janela de escolha (como no Go Live): vai direto para ela.
    if (!live && window.DesktopApp?.available) { startVideo('screen'); return; }
    if (!live && !navigator.mediaDevices?.getDisplayMedia && !PHONE_SHARE) {
      // Sem https o navegador esconde a captura; no celular (Chrome Android, Safari do iPhone) ela não existe.
      // O app de Android transmite a tela a partir do 1.4.0.
      const why = window.AndroidScreen?.outdated
        ? `Atualize o app do Resenhex para transmitir a tela do celular: abra ${location.host}/baixar e instale a versão nova.`
        : !window.isSecureContext
        ? `A transmissão de tela só funciona em conexão segura. Abra o site por https://${location.host}${location.pathname} e tente de novo.`
        : mobileStream.touch
          ? (window.ResenhexAndroid ? 'Este celular não permite transmitir a tela.' : 'Navegadores de celular não permitem transmitir a tela. No Android, o app do Resenhex transmite.') + ' Pelo celular você pode assistir às transmissões em tela cheia (pince para aproximar) e ligar a câmera.'
          : 'Este navegador não permite transmitir a tela. Use o Chrome, Edge ou Firefox atualizado no computador (navegadores embutidos em outros apps não funcionam).';
      menu.replaceChildren(el('div', { class: 'menu-section', textContent: 'COMPARTILHAR TELA' }),
        el('div', { class: 'menu-tip', textContent: why }),
        ...(state.local.camera || !canVideo() ? [] : [menuItem('Ligar câmera', 'camera', () => startVideo('camera'))]));
      const rect = anchor.getBoundingClientRect();
      // No celular o aviso abre como folha embaixo, sem vazar da gaveta de canais para cima do chat.
      menu.classList.toggle('sheet-menu', !hasMouse() && matchMedia('(max-width:640px)').matches);
      menu.classList.remove('hidden');
      showMenuAt(rect.left, rect.top - menu.offsetHeight - 8);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const placeMenu = () => showMenuAt(rect.left, rect.top - menu.offsetHeight - 8);
    const mine = live ? ownStreamSound() : null;
    // No navegador, a escolha do som fica aqui (no app, fica na janela de escolha da tela).
    const sound = !PHONE_SHARE && !window.DesktopApp?.available && window.ShareAudio ? shareSoundField(live, placeMenu) : null;
    menu.replaceChildren(
      el('div', { class: 'menu-section', textContent: live ? 'QUALIDADE DA TRANSMISSÃO' : 'COMPARTILHAR TELA' }),
      ...sharePresetEntries().map(([key, p]) => el('button', {
        class: 'menu-item preset' + (key === state.sharePreset ? ' selected' : ''),
        onclick: () => {
          closeMenu();
          setSharePreset(key);
          if (!live) startVideo('screen');
        },
      }, el('div', { textContent: p.label }), el('div', { class: 'muted-text', textContent: p.desc }))),
      ...(sound ? [el('div', { class: 'menu-sep' }), sound] : []),
      ...(live
        ? [el('div', { class: 'menu-sep' }),
          // No celular a fonte é escolhida na pergunta do Android: para trocar, para e transmite de novo.
          ...(mine ? [menuItem(mine.label, mine.muted ? 'volume' : 'volumeX', toggleShareMute)] : []),
          ...(PHONE_SHARE ? [] : [menuItem('Trocar tela/aplicativo', 'refresh', () => switchScreen())]),
          el('button', { class: 'menu-item danger', textContent: '⏹ Parar transmissão', onclick: () => { closeMenu(); stopVideo('screen'); } })]
        : [...(sound ? [el('div', { class: 'menu-sep' })] : []), el('div', { class: 'menu-tip', textContent: PHONE_SHARE
          ? 'O Android pergunta o que transmitir. Quem assiste vê o que aparece na sua tela' + (window.AndroidScreen.audioAvailable ? ' e ouve o som dos jogos e vídeos (nunca a call).' : '. Neste Android a tela vai sem som.')
          : 'Dica: para jogos, escolha "Tela inteira" e use o jogo em modo janela sem bordas. Se você compartilhar só uma janela e minimizá-la, a transmissão pausa.' })]));
    if (sound) menu.style.width = '300px';
    // No celular o menu abre como folha embaixo (igual ao aviso acima).
    menu.classList.toggle('sheet-menu', PHONE_SHARE && !hasMouse() && matchMedia('(max-width:640px)').matches);
    menu.classList.remove('hidden');
    placeMenu();
  }

  // Som da transmissão no navegador (share-audio.js): o do seletor do navegador, o de um
  // dispositivo de som do PC (a saída do computador vista como entrada) ou nenhum. Vale para a
  // próxima captura; com a transmissão no ar, ao trocar de tela.
  function shareSoundField(live, reposition) {
    const kind = ShareAudio.support();
    const linux = ShareAudio.linux();
    let inputs = [];
    const select = el('select', { id: 'share-sound-select', class: 'device-select', ariaLabel: 'Som da transmissão' });
    const hint = el('small', { class: 'share-sound-hint', role: 'status' });
    const help = el('div', { class: 'share-sound-help hidden' });
    const current = () => !state.shareAudio ? 'none' : state.shareAudioDevice ? 'device:' + state.shareAudioDevice.id : 'browser';
    const option = (value, textContent) => el('option', { value, textContent });
    function fill() {
      const pc = inputs.filter((input) => input.loopback), others = inputs.filter((input) => !input.loopback);
      const saved = state.shareAudioDevice;
      select.replaceChildren(...[
        option('browser', kind === 'none' ? `Pelo ${ShareAudio.browserName()} (vai sem som)` : 'Pelo navegador'),
        pc.length ? el('optgroup', { label: 'Som do PC' }, ...pc.map((input) => option('device:' + input.id, input.label))) : null,
        others.length ? el('optgroup', { label: 'Outras entradas de som' }, ...others.map((input) => option('device:' + input.id, input.mic ? `${input.label} (seu microfone)` : input.label))) : null,
        state.shareAudio && saved && !inputs.some((input) => input.id === saved.id) ? option('device:' + saved.id, `${saved.label || 'Dispositivo salvo'} (desconectado)`) : null,
        option('none', 'Sem som'),
      ].filter(Boolean));
      select.value = current();
      select.title = select.selectedOptions[0]?.textContent || '';
      describe();
    }
    function describe() {
      const value = current();
      const input = inputs.find((item) => 'device:' + item.id === value);
      const later = live ? ' Vale na próxima tela: use Trocar tela/aplicativo.' : '';
      hint.textContent = (value === 'none' ? 'A transmissão vai sem som.'
        : value === 'browser' ? ShareAudio.browserHint(kind)
        : input?.mic ? 'É o seu microfone: a sua voz vai duas vezes. Prefira o som do PC.'
        : input?.loopback ? 'Vai o som do PC. As vozes da chamada saem pelo filtro do Resenhex.'
        : input ? 'Vai o som desta entrada junto com a tela.'
        : 'Esse som não está ligado agora. A tela vai sem som até ele voltar.') + later;
      if (inputs.length && inputs.every((item) => !item.named)) hint.textContent += ' Permita o microfone para ver os nomes.';
      // Sem som do PC na lista e um navegador que não manda o dele: como conseguir um.
      const needsHelp = value === 'browser' && kind !== 'full' && !inputs.some((item) => item.loopback);
      help.classList.toggle('hidden', !needsHelp);
      if (!needsHelp) { help.replaceChildren(); return; }
      if (linux) {
        help.replaceChildren(
          el('p', { textContent: 'Para mandar o som do PC, rode este comando no terminal e escolha "Som_do_PC" na lista (vale até reiniciar o PC):' }),
          el('code', { textContent: ShareAudio.LINUX_COMMAND }),
          el('button', { type: 'button', class: 'share-sound-copy', onclick: async (event) => {
            event.stopPropagation();
            try { await navigator.clipboard.writeText(ShareAudio.LINUX_COMMAND); toast('Comando copiado. Cole no terminal e abra este menu de novo.', 'info'); }
            catch { toast('Não deu para copiar. Selecione o comando e copie.', 'error'); }
          } }, Icon('copy', 14), el('span', { textContent: 'Copiar comando' })),
          el('p', { textContent: 'Ou use o app do Resenhex para Linux, que manda o som do PC sem comando: ' },
            el('a', { href: '/baixar', target: '_blank', rel: 'noopener', textContent: 'baixar o app' })));
      } else if (/Mac OS X|Macintosh/.test(navigator.userAgent)) {
        help.replaceChildren(el('p', { textContent: 'No Mac, transmita pelo Chrome, que manda o som do PC, ou instale um cabo virtual de som e escolha ele aqui.' }));
      } else {
        help.replaceChildren(el('p', { textContent: 'Transmita pelo Chrome ou pelo Edge, que mandam o som do PC, ou ligue a "Mixagem estéreo" do Windows (Configurações › Som › Mais configurações de som › Gravação) e escolha ela aqui.' }));
      }
    }
    select.onchange = () => {
      const value = select.value;
      const input = inputs.find((item) => 'device:' + item.id === value);
      state.shareAudio = value !== 'none';
      if (value === 'none' || value === 'browser') state.shareAudioDevice = null;
      else if (input) state.shareAudioDevice = { id: input.id, label: input.named ? input.label : '' };
      localStorage.setItem('shareAudio', String(state.shareAudio));
      ShareAudio.save(state.shareAudioDevice);
      select.title = select.selectedOptions[0]?.textContent || '';
      describe();
      reposition?.();
    };
    navigator.mediaDevices?.enumerateDevices?.().then((devices) => {
      inputs = ShareAudio.inputs(devices, state.micDeviceId);
      fill();
      reposition?.();
    }, () => {});
    fill();
    return el('div', { class: 'device-field share-sound' },
      el('label', { class: 'device-field-label', htmlFor: 'share-sound-select' }, Icon('volume', 14), el('span', { textContent: 'Som da transmissão' })),
      select, hint, help);
  }

  // ---------------- botões ----------------
  // As transmissões ligadas durante a surdez voltam ao som normal quando ela acaba.
  let deafStreamHint = false;
  function setDeafened(on) {
    state.deafened = on;
    if (!on) state.streamHeardDeaf.clear();
    const watched = voiceEntries(state.voiceChannel).some((v) => v.sharing && v.sid !== state.me.sid && isWatching(v.sid));
    if (on && watched && !deafStreamHint) {
      deafStreamHint = true;
      toast(`A transmissão também ficou muda. Para ouvir só ela, ${hasMouse() ? 'clique' : 'toque'} no alto-falante da transmissão.`, 'info');
    }
    if (state.voiceChannel) renderStage();
  }

  // Microfone e fone valem também na próxima vez que o app abrir: quem sempre entra na call mutado não entra mais
  // com o microfone aberto depois de fechar o app. Fica só neste aparelho.
  function saveVoicePrefs() {
    localStorage.setItem('selfMuted', String(state.muted));
    localStorage.setItem('selfDeafened', String(state.deafened));
  }

  $('#btn-mute').onclick = () => {
    if (micMissing()) {
      askMicAgain();
      if (!state.muted && !state.deafened) return;
    }
    if (state.deafened) {
      setDeafened(false);
      state.muted = false;
    } else {
      state.muted = !state.muted;
    }
    saveVoicePrefs();
    Sounds.play(state.muted ? 'mute' : 'unmute');
    applyAudio();
    sendVoiceState();
    renderControls();
  };

  $('#btn-deafen').onclick = () => {
    setDeafened(!state.deafened);
    saveVoicePrefs();
    Sounds.play(state.deafened ? 'deafen' : 'undeafen');
    applyAudio();
    sendVoiceState();
    renderControls();
  };

  $('#btn-share').onclick = (e) => {
    if (!canVideo() && !state.local.screen) return;
    openShareMenu(e.currentTarget);
  };
  $('#btn-camera').onclick = () => (state.local.camera ? stopVideo('camera') : state.cameraPreview ? openCameraPreview() : startVideo('camera'));

  // Prévia local da câmera: a pessoa confere enquadramento e luz antes de a chamada ver.
  // A mesma captura vira a câmera da chamada (sem pedir o dispositivo de novo).
  let cameraPreviewSession = null;
  async function openCameraPreview() {
    if (cameraPreviewSession || !state.voiceChannel) return;
    const returnFocus = document.activeElement;
    let stream = null, closed = false, epoch = 0;
    const video = el('video', { class: 'campv-video', autoplay: true, muted: true, playsInline: true });
    const status = el('div', { class: 'campv-status' }, el('span', { class: 'campv-spinner' }), el('span', { textContent: 'Abrindo a câmera…' }));
    const select = el('select', { class: 'campv-select', ariaLabel: 'Câmera' });
    const always = el('input', { type: 'checkbox', checked: state.cameraPreview });
    const mirror = el('input', { type: 'checkbox', checked: state.mirrorCamera });
    const start = el('button', { type: 'button', class: 'btn-primary', disabled: true }, Icon('camera', 18), 'Ligar câmera');
    const stop = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; };
    const close = (keep = false) => {
      if (closed) return;
      closed = true; epoch++;
      if (!keep) stop();
      Motion.leave(overlay); document.removeEventListener('keydown', onKey, true);
      cameraPreviewSession = null; returnFocus?.focus?.();
    };
    async function open(deviceId) {
      const current = ++epoch;
      stop(); start.disabled = true;
      status.classList.remove('hidden', 'error');
      status.replaceChildren(el('span', { class: 'campv-spinner' }), el('span', { textContent: 'Abrindo a câmera…' }));
      try {
        const next = await navigator.mediaDevices.getUserMedia({ video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
        if (closed || current !== epoch) { next.getTracks().forEach((t) => t.stop()); return; }
        stream = next; video.srcObject = next;
        status.classList.add('hidden'); start.disabled = false;
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        const active = next.getVideoTracks()[0]?.getSettings().deviceId || deviceId;
        select.replaceChildren(...devices.map((d, i) => new Option(d.label || 'Câmera ' + (i + 1), d.deviceId, false, d.deviceId === active)));
        select.closest('.campv-device').classList.toggle('hidden', devices.length < 2);
      } catch (error) {
        if (closed || current !== epoch) return;
        status.classList.add('error');
        status.replaceChildren(Icon('cameraOff', 28), el('strong', { textContent: error.name === 'NotAllowedError' ? 'Câmera bloqueada' : 'Não deu para abrir a câmera' }),
          el('span', { textContent: error.name === 'NotAllowedError' ? 'Libere a câmera para este site no navegador e tente de novo.' : 'Ela pode estar em uso por outro programa. Feche-o ou escolha outra câmera.' }));
      }
    }
    select.onchange = () => { state.cameraDeviceId = select.value; localStorage.setItem('cameraDeviceId', select.value); open(select.value); };
    always.onchange = () => { state.cameraPreview = always.checked; localStorage.setItem('cameraPreview', always.checked); };
    mirror.onchange = () => {
      state.mirrorCamera = mirror.checked; localStorage.setItem('mirrorCamera', mirror.checked);
      document.documentElement.dataset.mirrorCamera = String(mirror.checked);
    };
    start.onclick = () => {
      const captured = stream;
      if (!captured) return;
      close(true);
      startVideo('camera', captured);
    };
    const card = el('div', { class: 'campv-card', role: 'dialog', ariaModal: 'true', ariaLabelledby: 'campv-title' },
      el('div', { class: 'campv-head' },
        el('div', {}, el('h2', { id: 'campv-title', textContent: 'Prévia da câmera' }), el('p', { textContent: 'Só você está vendo. Confira o enquadramento antes de ligar.' })),
        el('button', { type: 'button', class: 'campv-close', ariaLabel: 'Fechar', onclick: () => close() }, Icon('x', 20))),
      el('div', { class: 'campv-stage' }, video, status, el('span', { class: 'campv-badge' }, el('span', { class: 'campv-dot' }), 'Só você vê')),
      el('label', { class: 'campv-device hidden' }, Icon('camera', 16), select),
      el('label', { class: 'campv-always' }, mirror, el('span', { textContent: 'Espelhar a imagem para mim (os outros sempre veem sem espelho)' })),
      el('label', { class: 'campv-always' }, always, el('span', { textContent: 'Sempre mostrar esta prévia antes de ligar a câmera' })),
      el('div', { class: 'confirm-actions' }, el('button', { type: 'button', class: 'btn-ghost', textContent: 'Cancelar', onclick: () => close() }), start));
    const overlay = el('div', { class: 'confirm-overlay campv-overlay', onmousedown: (e) => { if (e.target === overlay) close(); } }, card);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
      if (e.key === 'Enter' && !start.disabled && e.target.tagName !== 'SELECT') { e.preventDefault(); start.click(); }
    };
    cameraPreviewSession = { close };
    document.body.append(overlay); document.addEventListener('keydown', onKey, true);
    start.focus();
    open(state.cameraDeviceId);
  }
  $('#btn-leave').onclick = () => leaveVoice();
  $('#sc-leave').onclick = () => leaveVoice();
  $('#sc-mic').onclick = () => $('#btn-mute').click();
  $('#sc-deaf').onclick = () => $('#btn-deafen').click();
  $('#sc-sounds').onclick = (e) => openSoundboard(e.currentTarget);
  $('#sc-music').onclick = (e) => dj.openPanel(e.currentTarget);
  $('#sc-clip').onclick = () => startClip();
  $('#sc-cam').onclick = () => $('#btn-camera').click();
  // Setinha ao lado (ou clique direito no botão): troca de dispositivo sem sair da chamada.
  $('#sc-mic-devices').onclick = (e) => openDeviceMenu('audio', e.currentTarget);
  $('#sc-cam-devices').onclick = (e) => openDeviceMenu('video', e.currentTarget);
  for (const [id, kind] of [['#sc-mic', 'audio'], ['#sc-deaf', 'audio'], ['#sc-cam', 'video'], ['#btn-mute', 'audio'], ['#btn-deafen', 'audio']]) {
    $(id).addEventListener('contextmenu', (e) => { e.preventDefault(); openDeviceMenu(kind, e.currentTarget); });
  }
  $('#sc-screen').onclick = (e) => {
    if (!canVideo() && !state.local.screen) return;
    openShareMenu(e.currentTarget);
  };

  // Ping da chamada (tempo de ida e volta até os outros participantes).
  async function updatePing() {
    const status = $('#vp-status');
    if (!state.voiceChannel) return;
    const rtts = [];
    for (const peer of state.peers.values()) {
      try {
        (await peer.pc.getStats()).forEach((r) => {
          if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && r.currentRoundTripTime != null) rtts.push(r.currentRoundTripTime * 1000);
        });
      } catch {}
    }
    const ms = rtts.length ? Math.round(Math.max(...rtts)) : null;
    status.classList.toggle('bad', ms != null && ms > 150 && ms <= 300);
    status.classList.toggle('awful', ms != null && ms > 300);
    status.dataset.tip = ms != null ? `Ping: ${ms} ms` : state.peers.size ? 'Conectando…' : 'Você está sozinho na sala';
    refreshTip(status);
  }
  setInterval(updatePing, 2000);

  // ---------------- atalhos de teclado ----------------
  // Aperta um botão da interface só se ele estiver na tela e habilitado (o atalho faz o mesmo que o clique).
  const press = (selector) => {
    const button = $(selector);
    if (!button || button.disabled || button.closest('.hidden, [hidden]')) return false;
    button.click();
    return true;
  };
  // Canais de texto na ordem da barra lateral (grupos recolhidos ficam de fora, como no Discord).
  function stepChannel(direction, unreadOnly = false) {
    if (state.home) return;
    const rows = [...document.querySelectorAll('#channel-groups .channel[data-channel-id]')]
      .filter((row) => channelById(row.dataset.channelId)?.type === 'text');
    if (!rows.length) return;
    const current = rows.findIndex((row) => row.dataset.channelId === state.textChannel);
    for (let i = 1; i <= rows.length; i++) {
      const row = rows[(current + direction * i + rows.length * (i + 1)) % rows.length];
      if (unreadOnly && !row.classList.contains('unread')) continue;
      openTextChannel(row.dataset.channelId);
      document.querySelector(`#channel-groups .channel[data-channel-id="${CSS.escape(row.dataset.channelId)}"]`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
  }
  function stepServer(direction) {
    const servers = state.server.servers || [];
    if (!servers.length) return;
    const current = state.home ? (direction > 0 ? -1 : servers.length) : servers.findIndex((server) => server.id === state.server.serverId);
    switchServer(servers[(current + direction + servers.length) % servers.length].id);
  }
  const KEY_ACTIONS = {
    toggleMute: () => press('#btn-mute'),
    toggleDeafen: () => press('#btn-deafen'),
    toggleCamera: () => state.voiceChannel && press('#btn-camera'),
    shareScreen: () => state.voiceChannel && press('#btn-share'),
    clip: () => state.voiceChannel && startClip(),
    toggleNoise: () => press('#btn-noise'),
    disconnect: () => state.voiceChannel && leaveVoice(),
    returnToCall: () => state.voiceChannel && returnToCall(),
    prevChannel: () => stepChannel(-1),
    nextChannel: () => stepChannel(1),
    prevUnread: () => stepChannel(-1, true),
    nextUnread: () => stepChannel(1, true),
    prevServer: () => stepServer(-1),
    nextServer: () => stepServer(1),
    toggleMembers: () => press('#btn-members'),
    emojiPicker: () => press('#btn-emoji'),
    upload: () => !$('#btn-attach').disabled && $('#file-input').click(),
    settings: () => preferences.open(),
    shortcuts: () => preferences.open('accessibility').then(() => $('#keybinds-group').scrollIntoView({ block: 'start' })),
  };
  const VOICE_ACTIONS = new Set(Keybinds.ACTIONS.filter((action) => action.group === 'Voz').map((action) => action.id));
  const REPEATABLE = new Set(Keybinds.ACTIONS.filter((action) => action.group === 'Navegação').map((action) => action.id));

  document.addEventListener('keydown', (e) => {
    if (!state.me) return;
    const combos = capturingKey ? [] : Keybinds.candidates(e);
    const action = Keybinds.ACTIONS.find((a) => state.keybinds[a.id] && combos.includes(state.keybinds[a.id]));
    if (action) {
      const { ctrl, alt, meta } = Keybinds.parse(state.keybinds[action.id]);
      // Tecla sem Ctrl/Alt dentro de um campo de texto é digitação, não atalho.
      const typing = isTyping(e.target) && !ctrl && !alt && !meta;
      // Com as configurações abertas só valem os atalhos de voz (o resto mexeria na tela por trás).
      const blocked = $('#app').inert && !VOICE_ACTIONS.has(action.id);
      if (!typing && !blocked) {
        e.preventDefault();
        if (!e.repeat || REPEATABLE.has(action.id)) KEY_ACTIONS[action.id]();
        return;
      }
    }
    // Push-to-talk: fala enquanto a tecla estiver pressionada (fora de campos de texto).
    if (state.ptt.enabled && e.code === state.ptt.code && !e.repeat && !isTyping(e.target) && !capturingKey) {
      e.preventDefault();
      state.pttHeld = true;
      applyAudio();
    }
  });
  document.addEventListener('keyup', (e) => {
    if (state.ptt.enabled && e.code === state.ptt.code && state.pttHeld) {
      state.pttHeld = false;
      applyAudio();
    }
  });
  window.addEventListener('blur', () => {
    if (!state.pttHeld) return;
    state.pttHeld = false;
    applyAudio();
  });
  // App de desktop: com o Resenhex em segundo plano, a tecla chega pelo gancho global do app.
  // Com a janela em foco, quem cuida da tecla são os eventos acima (e eles respeitam campos de texto).
  const desktopApp = window.resenhexDesktop;
  const syncDesktopPtt = () => desktopApp?.setPushToTalk(state.ptt);
  desktopApp?.onPushToTalk((pressed) => {
    if (!state.ptt.enabled || document.hasFocus() || state.pttHeld === pressed || capturingKey) return;
    state.pttHeld = pressed;
    applyAudio();
  });
  syncDesktopPtt();
  // "Jogando agora": o app avisa o jogo na frente e quando ele fecha; o servidor guarda por conexão, então vai de novo
  // a cada login (inclusive ao reconectar).
  let nowPlaying = null;
  const syncNowPlaying = () => { if (state.me && socket.connected) socket.emit('activity', state.showActivity && nowPlaying ? nowPlaying : null); };
  desktopApp?.nowPlaying?.onChange((game) => { nowPlaying = game; syncNowPlaying(); });
  // Microfone e áudio também valem com o app em segundo plano (versões do app que já têm o gancho).
  const syncDesktopKeybinds = () => desktopApp?.setKeybinds?.(Keybinds.ACTIONS
    .filter((action) => action.global && state.keybinds[action.id])
    .map((action) => ({ id: action.id, combo: state.keybinds[action.id] })));
  desktopApp?.onKeybind?.((id) => {
    if (document.hasFocus() || capturingKey || !state.me || !VOICE_ACTIONS.has(id)) return;
    KEY_ACTIONS[id]?.();
  });
  syncDesktopKeybinds();

  // ---------------- preferências e navegação ----------------
  let capturingKey = false;
  let captureKeyHandler = null;
  let micTestEpoch = 0;
  let cameraTestEpoch = 0;
  let cameraPreview = null;
  let avatarReadEpoch = 0;
  const PHOTO_HINT = 'Seu rosto nas conversas.';
  let pendingAvatar = null;
  let avatarSource = null;
  function setPendingAvatar(result) {
    if (pendingAvatar) URL.revokeObjectURL(pendingAvatar.url);
    pendingAvatar = result ? { ...result, url: URL.createObjectURL(result.blob) } : null;
    return pendingAvatar?.url || '';
  }
  async function saveAvatar(value, crop) {
    if (value && !pendingAvatar) throw new Error('Escolha a foto novamente antes de salvar.');
    const headers = { 'x-token': localStorage.getItem('token'), 'x-avatar-crop': crop || 'null' };
    const response = await fetch('/profile/avatar', value ? { method: 'POST', headers, body: pendingAvatar.blob } : { method: 'DELETE', headers });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'A foto não foi salva. Tente novamente.');
    $('#profile-avatar').value = body.avatarUrl || '';
    $('#profile-avatar-crop').value = body.avatarCrop ? JSON.stringify(body.avatarCrop) : '';
    setPendingAvatar(null); avatarSource = null;
  }
  // Banner e fundo do perfil: escolher, enquadrar, ver na prévia e enviar funcionam do mesmo jeito.
  // `field` é o nome no perfil (bannerUrl/bannerCrop) e nos campos #profile-<field>-*; `noun` vai nas mensagens.
  function profileImageDraft(field, noun, show) {
    const Noun = noun[0].toUpperCase() + noun.slice(1);
    const input = $('#profile-' + field), cropInput = $(`#profile-${field}-crop`), status = $(`#profile-${field}-status`), picker = $(`#profile-${field}-file`);
    const hint = status.textContent;
    const saved = () => ({ url: meMember()?.[field + 'Url'] || '', crop: meMember()?.[field + 'Crop'] ? JSON.stringify(meMember()[field + 'Crop']) : '' });
    let pending = null; // { blob, url, frame }: imagem escolhida e ainda não enviada
    let source = null; // arquivo original, para reajustar sem recortar o recorte
    let epoch = 0;
    const setPending = (result) => {
      if (pending) URL.revokeObjectURL(pending.url);
      pending = result ? { ...result, url: URL.createObjectURL(result.blob) } : null;
      return pending?.url || '';
    };
    async function edit(from, crop) {
      const mine = ++epoch;
      const previousStatus = status.textContent;
      preferences.setProcessing(true);
      status.textContent = `Preparando seu ${noun}…`;
      try {
        const result = await PhotoEditor.edit({ ...from, crop, kind: field });
        if (mine !== epoch || !preferences.isOpen()) return;
        if (!result) { status.textContent = previousStatus; return; }
        source = from;
        input.value = setPending(result);
        cropInput.value = result.crop ? JSON.stringify(result.crop) : '';
        status.textContent = `${Noun} pronto na prévia. Clique em Salvar alterações para usar no seu perfil.`;
        preferences.refresh();
      } catch (error) {
        if (mine === epoch) status.textContent = error.message || 'Não foi possível abrir essa imagem.';
      } finally {
        if (mine === epoch) preferences.setProcessing(false);
      }
    }
    $(`#profile-${field}-choose`).onclick = () => picker.click();
    picker.onchange = () => { const file = picker.files[0]; picker.value = ''; if (file) edit({ file }); };
    $(`#profile-${field}-adjust`).onclick = () => edit(source || { url: input.value }, pending?.frame || (cropInput.value ? JSON.parse(cropInput.value) : null));
    $(`#profile-${field}-remove`).onclick = () => {
      epoch++;
      setPending(null); source = null;
      input.value = ''; cropInput.value = '';
      status.textContent = `${Noun} removido da prévia. Salve para aplicar ou descarte para manter o ${noun} anterior.`;
      preferences.refresh();
    };
    return {
      read: () => ({ [field]: saved().url, [field + 'Crop']: saved().crop }),
      changed: (values) => values[field] !== saved().url || values[field + 'Crop'] !== saved().crop,
      preview(values) {
        if (values[field] === undefined) return;
        show(values[field], values[field + 'Crop'] ? JSON.parse(values[field + 'Crop']) : null);
        $(`[data-profile-media="${field}"]`).classList.toggle('is-empty', !values[field]);
        for (const action of ['remove', 'adjust']) $(`#profile-${field}-${action}`).disabled ||= !values[field] || input.disabled;
      },
      showSaved: () => show(input.value, meMember()[field + 'Crop']),
      // Fecha o editor pendente e volta a dica (ao salvar, descartar ou fechar).
      reset() { epoch++; picker.value = ''; status.textContent = hint; },
      discard() { setPending(null); source = null; },
      // Enviado por HTTP: as imagens são maiores que o limite das mensagens do socket.
      async save(values) {
        const value = values[field], headers = { 'x-token': localStorage.getItem('token'), [`x-${field}-crop`]: values[field + 'Crop'] || 'null' };
        if (value && !pending) throw new Error(`Escolha o ${noun} de novo antes de salvar.`);
        let res;
        try {
          res = await fetch('/profile/' + field, value ? { method: 'POST', headers, body: pending.blob } : { method: 'DELETE', headers });
        } catch { throw new Error(`Não foi possível enviar o ${noun}. Verifique a conexão e tente novamente.`); }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `O ${noun} não foi salvo. Tente novamente.`);
        input.value = body[field + 'Url'] || '';
        cropInput.value = body[field + 'Crop'] ? JSON.stringify(body[field + 'Crop']) : '';
        setPending(null); source = null;
      },
    };
  }
  const profileImages = [
    profileImageDraft('banner', 'banner', (url, crop) => {
      setBannerContents($('#profile-preview-banner'), url, crop);
      setBannerContents($('#profile-banner-thumb'), url, crop);
    }),
    profileImageDraft('background', 'fundo', (url, crop) => {
      setBackgroundContents($('#profile-preview-bg'), $('.profile-preview'), url, crop);
      setBannerContents($('#profile-background-thumb'), url, crop);
    }),
  ];
  const settingFields = {
    'profile-color': 'color', 'profile-avatar': 'avatar', 'profile-avatar-crop': 'avatarCrop', 'profile-banner': 'banner', 'profile-banner-crop': 'bannerCrop',
    'profile-background': 'background', 'profile-background-crop': 'backgroundCrop', 'mic-select': 'micDeviceId', 'speaker-select': 'speakerDeviceId',
    'camera-select': 'cameraDeviceId', 'noise-mode': 'noiseMode', 'echo-toggle': 'echoCancellation', 'voice-fx': 'voiceFx',
    'sens-auto': 'sensAuto', 'sens-range': 'sensThreshold', 'input-mode': 'inputMode',
    'ptt-code': 'pttCode', 'ptt-label': 'pttLabel', 'keybinds-data': 'keybinds', 'upload-select': 'uploadMbps',
    'share-preset': 'sharePreset', 'share-audio': 'shareAudio', 'allow-clips': 'allowClips', 'call-pip-toggle': 'callPip', 'stream-stats': 'showStreamStats', 'camera-preview-toggle': 'cameraPreview', 'camera-mirror-toggle': 'mirrorCamera',
    'sounds-toggle': 'sounds', 'ui-sounds-toggle': 'uiSounds', 'notify-toggle': 'notify', 'notify-sound': 'notifySound', 'notify-volume': 'notifyVolume', 'notify-when': 'notifyWhen', 'ring-volume': 'ringVolume', 'sb-toggle': 'soundboard', 'sb-volume': 'sbVolume',
    'output-volume': 'outputVolume', 'theme-select': 'theme', 'density-select': 'density',
    'font-size': 'fontSize', 'reduce-motion': 'reduceMotion', 'overlay-toggle': 'overlayEnabled', 'overlay-x': 'overlayX', 'overlay-y': 'overlayY',
    'overlay-show': 'overlayShow', 'overlay-names': 'overlayNames', 'overlay-animated': 'overlayAnimated', 'overlay-opacity': 'overlayOpacity',
    'activity-toggle': 'showActivity',
  };
  for (const [id, key] of Object.entries(settingFields)) {
    const field = document.getElementById(id);
    field.dataset.setting = key;
    if (field.type === 'range' || ['uploadMbps', 'overlayX', 'overlayY'].includes(key)) field.dataset.number = '';
  }
  // "Seus jogos" (app de Windows 1.4.8+): o que a lista de jogos não reconhece (um jogo pirata numa pasta qualquer,
  // um jogo novo, um emulador), a pessoa marca aqui entre os programas abertos. Vale no overlay, no "Jogando agora" e
  // na transmissão que segue a partida, e fica salvo no app (desktop/lib/my-games.js), não na conta.
  function setupMyGames(api) {
    if (!api) {
      $('#my-games-outdated').classList.remove('hidden');
      $('#my-games-add').remove();
      return;
    }
    const mineList = $('#my-games-list'), panel = $('#my-games-open'), addButton = $('#my-games-add');
    const openList = panel.querySelector('ul'), empty = panel.querySelector('.my-games-empty');
    const fileOf = (exe) => String(exe).split(/[\\/]/).pop();
    // O nome sugerido sai do título da janela, sem o que vem depois de " - " (o modo de jogo, o servidor…).
    const suggestName = (program) => (program.title.split(/\s[-–—|]\s/)[0].trim() || program.file.replace(/\.exe$/i, '')).slice(0, 60);
    let mine = [];
    let loading = null;

    function renderMine() {
      mineList.replaceChildren(...mine.map((game) => {
        const input = el('input', { type: 'text', class: 'my-game-name', value: game.name, maxLength: 60, spellcheck: false,
          ariaLabel: 'Nome do jogo ' + game.name, title: 'Clique para trocar o nome' });
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') input.blur();
          if (event.key === 'Escape') { event.stopPropagation(); input.value = game.name; input.blur(); }
        });
        input.addEventListener('change', async () => {
          const name = input.value.replace(/\s+/g, ' ').trim();
          if (!name || name === game.name) { input.value = game.name; return; }
          setMine(await api.add(game.exe, name));
        });
        return el('li', { class: 'my-game-row' },
          el('span', { class: 'my-game-icon' }, Icon('gamepad', 18)),
          el('span', { class: 'my-game-text' }, input, el('small', { textContent: fileOf(game.exe), title: game.exe })),
          el('button', { type: 'button', class: 'my-game-remove', tip: 'Remover', ariaLabel: 'Remover ' + game.name,
            onclick: async () => { setMine(await api.remove(game.exe)); if (!panel.classList.contains('hidden')) loadOpen(); } }, Icon('trash', 16)));
      }));
      mineList.hidden = !mine.length;
    }
    function setMine(list) {
      if (!Array.isArray(list)) return;
      mine = list;
      renderMine();
    }
    function renderOpen(programs) {
      openList.replaceChildren(...programs.map((program) => el('li', { class: 'my-game-row' },
        el('span', { class: 'my-game-icon' }, Icon(program.game ? 'check' : 'screen', 18)),
        el('span', { class: 'my-game-text' },
          el('span', { class: 'my-game-title', textContent: program.title || program.file }),
          el('small', { textContent: program.file, title: program.exe })),
        program.game
          ? el('span', { class: 'my-game-known', textContent: program.mine ? 'Adicionado' : 'Já reconhecido' })
          : el('button', { type: 'button', class: 'secondary overlay-action my-game-pick', ariaLabel: 'Adicionar ' + (program.title || program.file),
            onclick: async (event) => {
              event.currentTarget.disabled = true;
              setMine(await api.add(program.exe, suggestName(program)));
              loadOpen();
            } }, Icon('plus', 16), 'Adicionar'))));
      empty.classList.toggle('hidden', programs.length > 0);
    }
    // Lê os jogos adicionados e os programas abertos (a lista de abertos só aparece com o painel aberto).
    function loadOpen() {
      loading ||= api.list().then((data) => {
        if (!data) return;
        setMine(data.mine);
        renderOpen(Array.isArray(data.open) ? data.open : []);
      }).catch(() => {}).finally(() => { loading = null; });
      return loading;
    }
    addButton.onclick = () => {
      const show = panel.classList.contains('hidden');
      panel.classList.toggle('hidden', !show);
      addButton.setAttribute('aria-expanded', String(show));
      addButton.querySelector('.my-games-add-label').textContent = show ? 'Fechar' : 'Adicionar jogo';
      if (show) loadOpen();
    };
    $('#my-games-refresh').onclick = loadOpen;
    // Ao abrir a aba Jogos, a lista é lida de novo (o jogo pode ter sido aberto agora).
    const page = $('#page-overlay');
    new MutationObserver(() => { if (!page.classList.contains('hidden')) loadOpen(); })
      .observe(page, { attributes: true, attributeFilter: ['class'] });
    if (!page.classList.contains('hidden')) loadOpen();
  }

  // A opção da janelinha da call só existe no app do Android que deixa desligá-la (APK 1.3.4+).
  if (!window.AndroidApp?.pipOptional) $('#call-pip-group').remove();
  // A seção do overlay só existe no app de desktop (versões com o overlay).
  let placeOverlayPuck = () => {};
  let stopOverlayTest = () => {};
  if (desktopOverlay) setupMyGames(desktopApp.games);
  if (!desktopOverlay) { $('#tab-overlay').remove(); $('#page-overlay').remove(); }
  else if (!desktopApp.nowPlaying) $('#activity-group').remove(); // app sem o "Jogando agora"
  else {
    desktopOverlay.available().then((ok) => {
      if (ok) return;
      $('#overlay-toggle').disabled = true;
      $('#overlay-unavailable').classList.remove('hidden');
    }).catch(() => {});
    // O app anterior ao 1.1.4 não repassa a aparência ao overlay: as opções ficam travadas, com o aviso.
    if (!desktopOverlay.customizable) {
      $('#overlay-outdated').classList.remove('hidden');
      $('#overlay-look').querySelectorAll('input, button').forEach((field) => { field.disabled = true; });
    }
    // Teste com a chamada de verdade; fora dela, comigo falando e três exemplos. Sempre com a aparência do rascunho.
    const draftPosition = () => ({ x: Number($('#overlay-x').value), y: Number($('#overlay-y').value) });
    const draftStyle = () => overlayStyle({ overlayOpacity: Number($('#overlay-opacity').value), overlayNames: $('#overlay-names').checked,
      overlayShow: $('#overlay-show').value, overlayAnimated: $('#overlay-animated').checked });
    const testOverlay = () => {
      const me = meMember();
      const sample = overlaySnapshot() || { users: [
        { id: 'me', name: me.name, color: me.color || '#5865f2', avatarUrl: me.avatarUrl || '', avatarCrop: me.avatarCrop || null, speaking: true },
        { id: 'a', name: 'Amigo', color: '#faa61a' },
        { id: 'b', name: 'Amigo mutado', color: '#3ba55c', muted: true },
        { id: 'c', name: 'Amigo ensurdecido', color: '#eb459e', muted: true, deafened: true },
      ] };
      desktopOverlay.preview(draftPosition(), { ...sample, style: draftStyle() });
    };
    $('#overlay-test').onclick = testOverlay;
    // O teste some assim que a pessoa sai da aba do overlay (outra seção ou configurações fechadas).
    stopOverlayTest = () => { clearTimeout(lookTest); clearTimeout(keyTest); desktopOverlay.preview(null, null); };
    new MutationObserver(() => { if ($('#page-overlay').classList.contains('hidden')) stopOverlayTest(); })
      .observe($('#page-overlay'), { attributes: true, attributeFilter: ['class'] });
    // As opções da aparência mostram o overlay de verdade um instante, como ao soltar a lista na posição nova.
    let lookTest = 0, keyTest = 0;
    const testSoon = () => { clearTimeout(lookTest); lookTest = setTimeout(testOverlay, 400); };
    for (const id of ['overlay-names', 'overlay-animated']) $('#' + id).addEventListener('change', testSoon);
    $('#overlay-opacity').addEventListener('change', testSoon);

    // Quem aparece: três botões que valem por um campo (setas trocam a opção, como em botões de rádio).
    const showButtons = [...document.querySelectorAll('[data-overlay-show]')];
    const setShow = (value) => {
      $('#overlay-show').value = value;
      $('#overlay-show').dispatchEvent(new Event('input', { bubbles: true }));
      testSoon();
    };
    for (const button of showButtons) {
      button.onclick = () => setShow(button.dataset.overlayShow);
      button.onkeydown = (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = showButtons[(showButtons.indexOf(button) + step + showButtons.length) % showButtons.length];
        next.focus();
        setShow(next.dataset.overlayShow);
      };
    }

    // Posição: a listinha é arrastada numa miniatura da tela e encaixa nos cantos, nos meios das bordas e no centro.
    const stage = $('#overlay-stage'), puck = $('#overlay-puck');
    const STAGE_MARGIN = 8, SNAP = 0.06;
    const POSITION_NAMES = {
      '0,0': 'Canto superior esquerdo', '0.5,0': 'Topo da tela, no centro', '1,0': 'Canto superior direito',
      '0,0.5': 'Meio da tela, à esquerda', '0.5,0.5': 'Centro da tela', '1,0.5': 'Meio da tela, à direita',
      '0,1': 'Canto inferior esquerdo', '0.5,1': 'Embaixo, no centro', '1,1': 'Canto inferior direito',
    };
    const positionName = (x, y) => POSITION_NAMES[`${x},${y}`] || `Personalizada: ${Math.round(x * 100)}% da esquerda, ${Math.round(y * 100)}% do topo`;
    const free = () => ({ w: Math.max(1, stage.clientWidth - 2 * STAGE_MARGIN - puck.offsetWidth), h: Math.max(1, stage.clientHeight - 2 * STAGE_MARGIN - puck.offsetHeight) });
    const clamp01 = (value) => Math.min(1, Math.max(0, value));
    const snap = (value) => [0, 0.5, 1].find((point) => Math.abs(value - point) < SNAP) ?? Math.round(value * 100) / 100;
    // A lista em miniatura imita o overlay de verdade, com a aparência do rascunho: eu falando, um amigo calado,
    // um mutado e uma ensurdecida.
    let puckKey = null, puckStyle = overlayStyle(state);
    function fillPuck(style) {
      const me = state.me ? meMember() : null; // antes do login ainda não existe membro
      const key = (me ? [me.name, me.color, me.avatarUrl, JSON.stringify(me.avatarCrop)].join('|') : '') + JSON.stringify([style.show, style.animated]);
      puck.classList.toggle('names-off', !style.names);
      puck.style.setProperty('--mini-opacity', String(style.opacity));
      if (key === puckKey) return;
      puckKey = key;
      const row = (name, color, speaking, icons, self) => {
        const avatar = el('span', { class: 'mini-avatar', style: { background: color } });
        setAvatarContents(avatar, self ? me?.avatarUrl : '', name, self ? me?.avatarCrop : null);
        if (!style.animated) avatar.querySelectorAll('img').forEach(freezeImage);
        const badge = el('span', { class: 'mini-badge' }, ...icons.slice(-1).map((icon) => Icon(icon, 8)));
        return el('span', { class: 'mini-row' + (speaking ? ' speaking' : '') }, el('span', { class: 'mini-face' }, avatar, ...(icons.length ? [badge] : [])),
          el('span', { class: 'mini-label' }, name, ...icons.map((icon) => Icon(icon, 10))));
      };
      const rows = [
        [row(me?.name || 'Você', me?.color || '#5865f2', true, [], true), 'speaking'],
        [row('Amigo', '#faa61a', false, []), 'unmuted'],
        [row('Mutado', '#3ba55c', false, ['micOff']), 'all'],
        [row('Ensurdecida', '#eb459e', false, ['micOff', 'headphonesOff']), 'all'],
      ];
      // Cada exemplo aparece a partir do filtro mais aberto que o mostra.
      const level = { all: 0, unmuted: 1, speaking: 2 };
      puck.replaceChildren(...rows.filter(([, upTo]) => level[style.show] <= level[upTo]).map(([node]) => node));
    }
    placeOverlayPuck = (x, y, style = puckStyle) => {
      puckStyle = style;
      fillPuck(style);
      const room = free();
      puck.style.left = STAGE_MARGIN + x * room.w + 'px';
      puck.style.top = STAGE_MARGIN + y * room.h + 'px';
      $('#overlay-position-label').textContent = positionName(x, y);
      puck.setAttribute('aria-valuetext', positionName(x, y));
      // Guias tracejadas quando a lista encaixa no centro de um dos eixos.
      stage.querySelector('.overlay-guide.vertical').classList.toggle('show', x === 0.5);
      stage.querySelector('.overlay-guide.horizontal').classList.toggle('show', y === 0.5);
    };
    // A miniatura só tem tamanho com a seção aberta: reposiciona quando ela aparece ou muda de tamanho.
    new ResizeObserver(() => placeOverlayPuck(draftPosition().x, draftPosition().y)).observe(stage);
    const setPosition = (x, y) => {
      $('#overlay-x').value = String(x);
      $('#overlay-y').value = String(y);
      $('#overlay-x').dispatchEvent(new Event('input', { bubbles: true })); // o painel atualiza e chama placeOverlayPuck
    };
    let grab = null;
    stage.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || $('#overlay-x').disabled) return;
      const box = puck.getBoundingClientRect();
      const onPuck = !!event.target.closest('.overlay-puck');
      // Clicar fora da lista leva o centro dela até o clique.
      grab = { id: event.pointerId, dx: onPuck ? event.clientX - box.left : box.width / 2, dy: onPuck ? event.clientY - box.top : box.height / 2 };
      stage.setPointerCapture(event.pointerId);
      stage.classList.add('dragging');
      puck.focus({ preventScroll: true });
      event.preventDefault();
      drag(event);
    });
    function drag(event) {
      if (!grab || event.pointerId !== grab.id) return;
      const area = stage.getBoundingClientRect(), room = free();
      setPosition(snap(clamp01((event.clientX - area.left - grab.dx - STAGE_MARGIN) / room.w)), snap(clamp01((event.clientY - area.top - grab.dy - STAGE_MARGIN) / room.h)));
    }
    const drop = (event, test) => {
      if (!grab || event.pointerId !== grab.id) return;
      grab = null;
      stage.classList.remove('dragging');
      if (test) testOverlay(); // ao soltar, o overlay de verdade aparece um instante na posição nova
    };
    stage.addEventListener('pointermove', drag);
    stage.addEventListener('pointerup', (event) => drop(event, true));
    stage.addEventListener('pointercancel', (event) => drop(event, false));
    // Teclado: setas andam 5% (com Shift, 25%); Home volta ao padrão.
    puck.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 0.25 : 0.05;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const { x, y } = draftPosition();
      if (event.key === 'Home') setPosition(0, 0.5);
      else if (moves[event.key]) setPosition(Math.round(clamp01(x + moves[event.key][0]) * 100) / 100, Math.round(clamp01(y + moves[event.key][1]) * 100) / 100);
      else return;
      event.preventDefault();
      clearTimeout(keyTest);
      keyTest = setTimeout(testOverlay, 500);
    });
    $('#overlay-reset').onclick = () => { setPosition(0, 0.5); testOverlay(); };
  }
  $('#noise-mode').replaceChildren(...Object.entries(NOISE_MODES).map(([value, label]) => new Option(label, value)));
  $('#share-preset').replaceChildren(...sharePresetEntries().map(([value, p]) => new Option(p.label, value)));
  for (const id of ['mic-select', 'speaker-select', 'camera-select']) document.getElementById(id).replaceChildren(new Option('Padrão do sistema', ''));

  function readPreferences() {
    return { ...state, color: meMember()?.color || '#5865f2', bio: meMember()?.bio || '', avatar: meMember()?.avatarUrl || '', avatarCrop: meMember()?.avatarCrop ? JSON.stringify(meMember().avatarCrop) : '', ...Object.assign({}, ...profileImages.map((draft) => draft.read())), sounds: Sounds.enabled, uiSounds: window.UISounds?.enabled ?? true, ...NotifySounds.read(),
      soundboard: !state.sbMuted, sbVolume: Math.round(state.sbVolume * 100),
      inputMode: state.ptt.enabled ? 'ptt' : 'voice', pttCode: state.ptt.code, pttLabel: state.ptt.label,
      keybinds: JSON.stringify(state.keybinds) };
  }
  function previewAppearance(values) {
    Object.assign(document.documentElement.dataset, { theme: values.theme, density: values.density, reduceMotion: String(values.reduceMotion), streamStats: String(values.showStreamStats), mirrorCamera: String(values.mirrorCamera !== false) });
    document.documentElement.style.setProperty('--chat-size', values.fontSize + 'px');
    if (values.voiceFx !== undefined) renderVoiceFxGrid(values.voiceFx);
    if (values.notifySound !== undefined) renderSoundSettings(values);
    if (values.avatar !== undefined) {
      const crop = values.avatarCrop ? JSON.parse(values.avatarCrop) : null;
      setAvatarContents($('#profile-preview-avatar'), values.avatar, meMember()?.name, crop);
      setAvatarContents($('#profile-preview-chat-avatar'), values.avatar, meMember()?.name, crop);
      Finish.light($('.profile-preview'), values.avatar, meMember()?.color);
      setAvatarContents($('#profile-photo-thumb'), values.avatar, meMember()?.name, crop);
      $('#profile-photo-thumb').style.background = values.color;
      $('[data-profile-media="photo"]').classList.toggle('is-empty', !values.avatar);
      $('#profile-photo-remove').disabled ||= !values.avatar || $('#profile-avatar').disabled;
      $('#profile-photo-adjust').disabled ||= !values.avatar || $('#profile-avatar').disabled;
    }
    if (values.color) {
      // Amostras de cor: marca a escolhida; cor fora da paleta acende a amostra personalizada.
      const color = values.color.toLowerCase();
      let preset = false;
      for (const swatch of document.querySelectorAll('[data-profile-color]')) {
        const on = swatch.dataset.profileColor === color;
        preset ||= on;
        swatch.setAttribute('aria-pressed', String(on));
      }
      $('.profile-swatch-custom').classList.toggle('selected', !preset);
      $('.profile-swatch-custom').style.setProperty('--swatch', preset ? '' : color);
      $('#page-profile').style.setProperty('--pc-color', color);
    }
    for (const draft of profileImages) draft.preview(values);
    if (values.bio !== undefined) {
      const bio = values.bio.trim();
      $('#profile-bio-count').textContent = `${values.bio.length}/190`;
      $('#profile-bio-count').classList.toggle('near', values.bio.length >= 170);
      $('#profile-preview-bio').classList.toggle('hidden', !bio);
      $('#profile-preview-bio p').replaceChildren(Format.render(bio, fmtCtx));
    }
    if (values.overlayX !== undefined) placeOverlayPuck(values.overlayX, values.overlayY, overlayStyle(values));
    if (values.overlayShow !== undefined) {
      document.querySelectorAll('[data-overlay-show]').forEach((button, index) => {
        const on = button.dataset.overlayShow === values.overlayShow;
        button.setAttribute('aria-checked', String(on));
        button.tabIndex = on ? 0 : -1;
        if (on) button.parentElement.style.setProperty('--seg-index', String(index));
      });
      const hints = { all: 'Todo mundo que está na chamada.', unmuted: 'Esconde quem está mutado ou ensurdecido.', speaking: 'Só quem está falando, e some logo depois que para.' };
      const hint = $('#overlay-show-hint');
      if (hint) hint.textContent = hints[values.overlayShow] || hints.all;
    }
    if (values.overlayEnabled !== undefined) $('#overlay-stage')?.classList.toggle('is-off', !values.overlayEnabled);
  }
  previewAppearance(state);

  // Foto parada: troca a imagem pelo primeiro quadro (as fotos são do próprio site, então o canvas pode ler).
  function freezeImage(image) {
    const still = () => {
      if (image.dataset.still || !image.naturalWidth) return;
      try {
        const canvas = el('canvas', { width: image.naturalWidth, height: image.naturalHeight });
        canvas.getContext('2d').drawImage(image, 0, 0);
        image.dataset.still = '1';
        image.src = canvas.toDataURL('image/png');
      } catch { /* fica como veio */ }
    };
    if (image.complete) still(); else image.addEventListener('load', still, { once: true });
  }

  async function fillDevices() {
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) || [];
    for (const [id, kind] of [['mic-select', 'audioinput'], ['speaker-select', 'audiooutput'], ['camera-select', 'videoinput']]) {
      const select = document.getElementById(id), selected = select.value;
      const options = [new Option('Padrão do sistema', '')];
      devices.filter((device) => device.kind === kind).forEach((device, index) => options.push(new Option(device.label || `${kind === 'videoinput' ? 'Câmera' : kind === 'audioinput' ? 'Microfone' : 'Saída'} ${index + 1}`, device.deviceId)));
      if (selected && !options.some((option) => option.value === selected)) options.push(new Option('Dispositivo salvo (indisponível)', selected));
      select.replaceChildren(...options);
      select.value = selected;
    }
    $('#speaker-select').disabled = !('setSinkId' in HTMLMediaElement.prototype);
    $('#device-help').textContent = !('setSinkId' in HTMLMediaElement.prototype) ? 'Este navegador usa a saída de áudio escolhida no sistema.' : 'Dispositivos atualizados. Permita o microfone ou a câmera para ver os nomes completos.';
  }
  function stopCameraPreview() {
    cameraTestEpoch++;
    cameraPreview?.getTracks().forEach((track) => track.stop());
    cameraPreview = null;
    $('#camera-preview').srcObject = null;
    $('#camera-preview').classList.add('hidden');
    $('#camera-test').textContent = 'Testar câmera';
  }
  function stopSettingsTests() {
    avatarReadEpoch++;
    window.PhotoEditor?.cancel();
    preferences.setProcessing(false);
    $('#profile-photo-file').value = '';
    $('#profile-photo-status').textContent = PHOTO_HINT;
    for (const draft of profileImages) draft.reset();
    stopMicTest();
    stopCameraPreview();
    if (captureKeyHandler) document.removeEventListener('keydown', captureKeyHandler, true);
    captureKeyHandler = null;
    capturingKey = false;
    $('#ptt-key').textContent = $('#ptt-label').value;
    editingKeybind = null;
    $('#keybind-status').textContent = '';
    renderKeybindList();
  }
  function notificationHelp() {
    const permission = 'Notification' in window ? Notification.permission : 'unsupported';
    $('#notification-help').textContent = { granted: 'Quando te marcam ou te chamam no privado, com o Resenhex aberto.', denied: 'Bloqueado. Libere nas permissões deste site para receber.', default: 'O navegador precisa da sua permissão.', unsupported: 'Este navegador não oferece esse aviso.' }[permission];
    $('#notification-permission').disabled = permission !== 'default';
  }
  async function applyPreferences(values) {
    stopSettingsTests();
    const micChanged = ['micDeviceId', 'noiseMode', 'echoCancellation', 'voiceFx'].some((key) => values[key] !== state[key]);
    if (micChanged) {
      try { await restartMic({ ...state, ...values }); }
      catch { throw new Error('Não foi possível trocar o microfone. A chamada e o dispositivo anterior foram preservados.'); }
    }
    const avatarChanged = values.avatar !== (meMember().avatarUrl || '') || values.avatarCrop !== (meMember().avatarCrop ? JSON.stringify(meMember().avatarCrop) : '');
    if (avatarChanged) {
      try { await saveAvatar(values.avatar, values.avatarCrop); }
      catch (error) { if (micChanged) await restartMic(state).catch(() => {}); throw error; }
    }
    const bioChanged = values.bio.trim() !== (meMember().bio || '');
    if (values.color !== meMember().color || bioChanged) {
      const result = await call('profile', { color: values.color, ...(bioChanged ? { bio: values.bio } : {}) });
      if (!result) {
        if (micChanged) await restartMic(state).catch(() => mediaNotice('Confira o microfone antes de continuar.'));
        throw new Error('O perfil não foi salvo. Verifique a conexão e tente novamente.');
      }
      // O servidor limpa espaços e linhas em branco a mais: o campo mostra o que ficou salvo.
      $('#profile-bio').value = result.bio;
    }
    for (const draft of profileImages) {
      if (!draft.changed(values)) continue;
      try { await draft.save(values); }
      catch (error) {
        if (micChanged) await restartMic(state).catch(() => mediaNotice('Confira o microfone antes de continuar.'));
        throw error;
      }
    }
    for (const key of ['micDeviceId', 'speakerDeviceId', 'cameraDeviceId', 'noiseMode', 'echoCancellation', 'voiceFx', 'sensAuto', 'sensThreshold', 'uploadMbps', 'shareAudio', 'showStreamStats', 'cameraPreview', 'mirrorCamera', 'outputVolume', 'notify']) {
      state[key] = values[key]; localStorage.setItem(key, state[key]);
    }
    localStorage.setItem('showStreamStatsDefault', 'visible-v2');
    localStorage.setItem('uploadDefault', String(MediaPolicy.DEFAULT_UPLOAD)); // daqui em diante, 50 Mbps gravado é escolha (MediaPolicy.uploadLimit)
    state.ptt = { enabled: values.inputMode === 'ptt', code: values.pttCode, label: values.pttLabel };
    state.pttHeld = false;
    localStorage.setItem('ptt', JSON.stringify(state.ptt));
    syncDesktopPtt();
    state.keybinds = Keybinds.normalize(JSON.parse(values.keybinds || 'null'));
    localStorage.setItem('keybinds', JSON.stringify(state.keybinds));
    syncDesktopKeybinds();
    if (desktopOverlay) {
      for (const key of ['overlayEnabled', 'overlayX', 'overlayY', 'overlayShow', 'overlayNames', 'overlayAnimated', 'overlayOpacity']) state[key] = values[key];
      localStorage.setItem('overlay', JSON.stringify({ enabled: state.overlayEnabled, x: state.overlayX, y: state.overlayY, ...overlayStyle(state) }));
      syncOverlayConfig();
      syncOverlay(); // a aparência vai junto com a chamada
      if (values.showActivity !== state.showActivity) {
        localStorage.setItem('showActivity', state.showActivity = values.showActivity);
        syncNowPlaying();
      }
    }
    state.sbMuted = !values.soundboard; state.sbVolume = values.sbVolume / 100;
    localStorage.setItem('sbMuted', state.sbMuted); localStorage.setItem('sbVolume', state.sbVolume);
    Sounds.enabled = values.sounds;
    if (window.UISounds) UISounds.enabled = values.uiSounds;
    NotifySounds.apply(values);
    if (values.noiseMode === 'ai' || values.noiseMode === 'ai-lite') localStorage.setItem('lastAiMode', state.lastAiMode = values.noiseMode);
    for (const key of ['theme', 'density', 'fontSize', 'reduceMotion']) state[key] = values[key];
    localStorage.setItem('appearance', JSON.stringify({ theme: state.theme, density: state.density, fontSize: state.fontSize, reduceMotion: state.reduceMotion }));
    previewAppearance(state);
    setSharePreset(values.sharePreset);
    if (values.allowClips !== state.allowClips) {
      state.allowClips = values.allowClips;
      localStorage.setItem('allowClips', state.allowClips ? '1' : '0');
      if (state.voiceChannel) sendVoiceState();
    }
    if ('callPip' in values && values.callPip !== state.callPip) { // a opção só existe no app do Android
      state.callPip = values.callPip;
      localStorage.setItem('callPip', state.callPip ? '1' : '0');
    }
    syncSpeaker();
    if (micChanged && state.voiceChannel) sendVoiceState();
    renderControls();
    if (values.notify && (!('Notification' in window) || Notification.permission !== 'granted')) toast('Preferência salva. Libere as notificações no navegador para receber os avisos.', 'info');
  }
  const preferences = SettingsPanel({ read: readPreferences, apply: applyPreferences, preview: previewAppearance,
    onOpen: async () => {
      fillAccountPage();
      $('#profile-preview-name').textContent = meMember().username || meMember().name;
      $('#profile-preview-chat-name').textContent = meMember().name;
      $('#profile-preview-chat-time').textContent = formatStamp(Date.now()); // mesmo formato do chat ("Hoje às 06:43")
      setAvatarContents($('#profile-preview-avatar'), $('#profile-avatar').value, meMember().name, meMember().avatarCrop);
      setAvatarContents($('#profile-preview-chat-avatar'), $('#profile-avatar').value, meMember().name, meMember().avatarCrop);
      Finish.light($('.profile-preview'), $('#profile-avatar').value, meMember().color);
      setAvatarContents($('#profile-photo-thumb'), $('#profile-avatar').value, meMember().name, meMember().avatarCrop);
      $('#profile-photo-thumb').style.background = $('#profile-color').value;
      for (const draft of profileImages) draft.showSaved();
      $('#ptt-key').textContent = state.ptt.label;
      $('#keybinds-global-hint').classList.toggle('hidden', !desktopApp?.setKeybinds);
      renderKeybindList();
      $('#settings-server-link').classList.toggle('hidden', !canAdmin());
      notificationHelp();
      renderDiagnostics();
      drawMeter(-100, false);
      navigator.mediaDevices?.addEventListener('devicechange', fillDevices);
      await fillDevices();
    }, onClose: () => {
      stopOverlayTest();
      stopSettingsTests();
      for (const draft of profileImages) draft.discard();
      setPendingAvatar(null); avatarSource = null;
      // Ouvir devicechange mantém o serviço de câmeras do navegador aberto (dezenas de MB);
      // só vale enquanto a lista de dispositivos está na tela. Descartar chama onClose com o painel aberto.
      queueMicrotask(() => { if (!preferences.isOpen()) navigator.mediaDevices?.removeEventListener('devicechange', fillDevices); });
    } });
  $('#btn-settings').onclick = () => { closePanels(); preferences.open(); };
  $('#profile-name-edit').onclick = openNicknameEditor;
  // Banner, fundo e foto da prévia são atalhos para os botões "Escolher/Trocar" (mesmo rascunho, mesmo Salvar/Descartar).
  document.querySelectorAll('[data-profile-edit]').forEach((button) => { button.onclick = () => $(`#profile-${button.dataset.profileEdit}-choose`).click(); });
  document.querySelectorAll('[data-profile-color]').forEach((swatch) => {
    swatch.onclick = () => {
      $('#profile-color').value = swatch.dataset.profileColor;
      $('#profile-color').dispatchEvent(new Event('input', { bubbles: true }));
    };
  });
  $('#profile-photo-choose').onclick = () => $('#profile-photo-file').click();
  $('#profile-photo-remove').onclick = () => {
    avatarReadEpoch++;
    $('#profile-avatar').value = '';
    $('#profile-avatar-crop').value = '';
    setPendingAvatar(null); avatarSource = null;
    $('#profile-photo-status').textContent = 'Foto removida da prévia. Salve para aplicar ou descarte para manter a foto anterior.';
    preferences.refresh();
  };
  async function editProfilePhoto(source, crop) {
    const epoch = ++avatarReadEpoch;
    preferences.setProcessing(true);
    $('#profile-photo-status').textContent = 'Preparando sua foto…';
    try {
      const result = await PhotoEditor.edit({ ...source, crop });
      if (epoch !== avatarReadEpoch || !preferences.isOpen() || !result) return;
      avatarSource = source;
      $('#profile-avatar').value = setPendingAvatar(result);
      $('#profile-avatar-crop').value = result.crop ? JSON.stringify(result.crop) : '';
      $('#profile-photo-status').textContent = 'Foto pronta na prévia. Clique em Salvar alterações para usar no seu perfil.';
      preferences.refresh();
    } catch (error) {
      if (epoch === avatarReadEpoch) $('#profile-photo-status').textContent = error.message || 'Não foi possível abrir essa imagem.';
    } finally {
      if (epoch === avatarReadEpoch) preferences.setProcessing(false);
    }
  }
  $('#profile-photo-file').onchange = (event) => {
    const file = event.target.files[0]; event.target.value = '';
    if (file) editProfilePhoto({ file });
  };
  $('#profile-photo-adjust').onclick = () => {
    const crop = $('#profile-avatar-crop').value;
    editProfilePhoto(avatarSource || { url: $('#profile-avatar').value }, pendingAvatar?.frame || (crop ? JSON.parse(crop) : null));
  };
  $('#settings-server-link').onclick = () => { if (preferences.close()) openServerSettings(); };
  SiteCalls({ request: (event) => accountRequest(event, {}, 8000), el, avatar });
  SiteHealth({ request: (event) => accountRequest(event, {}, 8000), el });
  ScreenLab.init({ socket, request: (event, payload) => accountRequest(event, payload || {}, 8000), el, labStats, onCodec: () => tuneSenders() });
  $('#btn-logout').onclick = async () => { if (!preferences.close()) return; const result = await call('logout', { token: localStorage.getItem('token') }); if (result) { localStorage.removeItem('token'); location.reload(); } };
  function fillAccountPage() {
    const username = state.me?.name || meMember()?.username || meMember()?.name || '';
    $('#account-username').textContent = username;
    $('#account-password-user').value = username;
    const since = state.me?.since;
    $('#account-since').textContent = since ? new Date(since).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';
    $('#account-password-form').reset();
    $('#account-password-user').value = username;
    accountPasswordStatus('');
    $('#account-email-user').value = username;
    $('#account-email-input').value = state.me?.email || '';
    accountEmailStatus('');
    renderAccountEmail();
  }
  // Só a situação do e-mail: o aviso do servidor chega enquanto a pessoa digita e não pode apagar o campo.
  function renderAccountEmail() {
    $('#account-email-form').classList.toggle('hidden', !config.mailEnabled);
    const email = state.me?.email || null;
    const verified = !!state.me?.emailVerified;
    $('#account-email-state').className = 'account-email-state ' + (!email ? 'email-missing' : verified ? 'email-verified' : 'email-pending');
    $('#account-email-state-text').textContent = !email
      ? 'Sem e-mail, não dá para recuperar a conta se você esquecer a senha.'
      : verified ? `Confirmado: ${email}. Se esquecer a senha, use "Esqueci a senha" na tela de login.`
      : `Não confirmado: ${email}. Confirme pelo link do e-mail; se ele não chegou, reenvie.`;
    $('#account-email-resend').classList.toggle('hidden', !email || verified);
    $('#account-email-remove').classList.toggle('hidden', !email);
  }
  function accountPasswordStatus(text, kind = '') {
    const node = $('#account-password-status');
    node.textContent = text;
    node.className = 'hint' + (kind ? ' ' + kind : '');
  }
  function accountEmailStatus(text, kind = '') {
    const node = $('#account-email-status');
    node.textContent = text;
    node.className = 'hint' + (kind ? ' ' + kind : '');
  }
  // Pedido de Minha conta com a resposta na própria tela, e não num toast.
  function accountRequest(event, payload, ms = 15000) {
    return new Promise((resolve) => {
      if (!socket.connected) return resolve({ error: 'Você está desconectado. Tente de novo quando a conexão voltar.' });
      socket.timeout(ms).emit(event, payload, (error, res) => resolve(error ? { error: 'A operação demorou demais. Tente de novo.' } : res));
    });
  }
  $('#account-password-form').onsubmit = async (event) => {
    event.preventDefault();
    const next = $('#account-password-next').value;
    const confirm = $('#account-password-confirm').value;
    if (next.length < 4) { accountPasswordStatus('A nova senha precisa ter pelo menos 4 caracteres.', 'error'); return $('#account-password-next').focus(); }
    if (next !== confirm) { accountPasswordStatus('As senhas novas não coincidem.', 'error'); return $('#account-password-confirm').focus(); }
    const button = $('#account-password-save');
    if (button.disabled) return;
    button.disabled = true;
    accountPasswordStatus('Trocando a senha…');
    const result = await accountRequest('account:password', { next, confirm });
    button.disabled = false;
    if (result?.error) return accountPasswordStatus(result.error, 'error');
    $('#account-password-form').reset();
    $('#account-password-user').value = state.me?.name || '';
    accountPasswordStatus('Senha trocada. As outras sessões foram encerradas.', 'ok');
    toast('Senha trocada.', 'info');
  };
  async function saveAccountEmail(email) {
    if (email && !EMAIL_PATTERN.test(email)) { accountEmailStatus('Digite um e-mail válido.', 'error'); return $('#account-email-input').focus(); }
    const buttons = [$('#account-email-save'), $('#account-email-remove')];
    if (buttons[0].disabled) return;
    buttons.forEach((b) => { b.disabled = true; });
    accountEmailStatus(email ? 'Salvando…' : 'Removendo…');
    // O envio pelo Gmail pode levar alguns segundos.
    const res = await accountRequest('account:email', { email }, 25000);
    buttons.forEach((b) => { b.disabled = false; });
    if (res?.error) return accountEmailStatus(res.error, 'error');
    state.me.email = res.email;
    state.me.emailVerified = res.emailVerified;
    $('#account-email-input').value = res.email || '';
    renderAccountEmail();
    if (!email) accountEmailStatus('E-mail removido.', 'ok');
    else if (res.emailVerified) accountEmailStatus('Esse e-mail já está confirmado.', 'ok');
    else if (res.sent) accountEmailStatus('Enviamos um link de confirmação para o seu e-mail. Confira também a caixa de spam.', 'ok');
    else accountEmailStatus('E-mail salvo, mas não conseguimos enviar a confirmação agora. Tente reenviar daqui a pouco.', 'error');
  }
  $('#account-email-form').onsubmit = (event) => { event.preventDefault(); saveAccountEmail($('#account-email-input').value.trim()); };
  $('#account-email-remove').onclick = () => saveAccountEmail('');
  $('#account-email-resend').onclick = async () => {
    const button = $('#account-email-resend');
    if (button.disabled) return;
    button.disabled = true;
    const res = await accountRequest('account:email:resend', {}, 25000);
    button.disabled = false;
    if (res?.error) return accountEmailStatus(res.error, 'error');
    accountEmailStatus(res.sent ? 'Enviamos outro link de confirmação.' : 'Não conseguimos enviar agora. Tente de novo em alguns minutos.', res.sent ? 'ok' : 'error');
  };
  // O link de confirmação foi aberto (talvez em outro aparelho): atualiza a situação sem mexer no que está sendo digitado.
  socket.on('account:email', (info) => {
    if (!state.me) return;
    state.me.email = info.email;
    state.me.emailVerified = info.emailVerified;
    renderAccountEmail();
    if (info.signup) toast(info.sent
      ? `Enviamos um link para ${info.email}. Confirme o e-mail para poder recuperar a senha se esquecer.`
      : 'Não conseguimos enviar o e-mail de confirmação. Reenvie em Configurações > Minha conta.', info.sent ? 'info' : 'error');
  });
  $('#notification-permission').onclick = async () => { if ('Notification' in window) { await Notification.requestPermission(); notificationHelp(); } };
  $('#camera-test').onclick = async () => {
    if (cameraPreview) return stopCameraPreview();
    const epoch = ++cameraTestEpoch;
    $('#camera-test').disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: $('#camera-select').value ? { exact: $('#camera-select').value } : undefined }, audio: false });
      if (epoch !== cameraTestEpoch || !preferences.isOpen()) return stream.getTracks().forEach((track) => track.stop());
      cameraPreview = stream;
      $('#camera-preview').srcObject = stream;
      $('#camera-preview').classList.remove('hidden');
      $('#camera-test').textContent = 'Parar prévia';
      await fillDevices();
    } catch { toast('Não foi possível acessar essa câmera. Verifique as permissões e tente outro dispositivo.'); }
    finally { $('#camera-test').disabled = false; }
  };
  $('#ptt-key').onclick = () => {
    if (capturingKey) return;
    capturingKey = true;
    $('#ptt-key').textContent = 'Aperte uma tecla…';
    captureKeyHandler = (event) => {
      event.preventDefault(); event.stopImmediatePropagation();
      document.removeEventListener('keydown', captureKeyHandler, true);
      captureKeyHandler = null; capturingKey = false;
      if (event.key !== 'Escape') { $('#ptt-code').value = event.code; $('#ptt-label').value = event.code === 'Space' ? 'Espaço' : event.key.length === 1 ? event.key.toUpperCase() : event.key; }
      $('#ptt-key').textContent = $('#ptt-label').value;
      preferences.refresh();
    };
    document.addEventListener('keydown', captureKeyHandler, true);
  };
  // Lista editável de atalhos. O rascunho fica em #keybinds-data (JSON) e entra no Salvar/Descartar das configurações.
  let editingKeybind = null;
  const draftKeybinds = () => {
    try { return Keybinds.normalize(JSON.parse($('#keybinds-data').value || 'null')); } catch { return { ...Keybinds.DEFAULTS }; }
  };
  const keyCaps = (combo) => (combo ? Keybinds.parts(combo).map((part) => el('kbd', { textContent: part })) : [el('span', { class: 'keybind-empty', textContent: 'Sem atalho' })]);
  function renderKeybindList() {
    const binds = draftKeybinds();
    let group = null;
    const rows = [];
    for (const action of Keybinds.ACTIONS) {
      if (action.group !== group) { group = action.group; rows.push(el('div', { class: 'keybind-group-title', textContent: group })); }
      const editing = editingKeybind === action.id;
      const changedFromDefault = binds[action.id] !== Keybinds.DEFAULTS[action.id];
      rows.push(el('div', { class: 'shortcut-row keybind-row' + (editing ? ' editing' : '') },
        el('span', { textContent: action.label }),
        el('span', { class: 'keybind-actions' },
          changedFromDefault && !editing ? el('button', { type: 'button', class: 'keybind-undo', ariaLabel: `Voltar ao padrão: ${Keybinds.format(Keybinds.DEFAULTS[action.id]) || 'sem atalho'}`,
            data: { tip: 'Voltar ao padrão' }, onclick: () => setKeybind(action.id, Keybinds.DEFAULTS[action.id]) }, Icon('refresh', 14)) : null,
          el('button', { type: 'button', class: 'keybind-key', ariaLabel: `Alterar atalho: ${action.label}`, data: { action: action.id },
            onclick: () => startKeybindCapture(action.id) },
          ...(editing ? [el('span', { class: 'keybind-wait', textContent: 'Aperte a combinação…' })] : keyCaps(binds[action.id]))))));
    }
    $('#keybind-list').replaceChildren(...rows);
    if (editingKeybind) $(`#keybind-list [data-action="${editingKeybind}"]`)?.focus();
  }
  function setKeybind(id, combo) {
    const binds = draftKeybinds();
    const other = Keybinds.actionFor(binds, combo, id);
    if (other) binds[other.id] = '';
    binds[id] = combo;
    $('#keybinds-data').value = JSON.stringify(binds);
    const action = Keybinds.ACTIONS.find((a) => a.id === id);
    $('#keybind-status').textContent = other ? `${Keybinds.format(combo)} saiu de "${other.label}" e agora é de "${action.label}".`
      : combo ? '' : `"${action.label}" ficou sem atalho.`;
    editingKeybind = null;
    renderKeybindList();
    preferences.refresh();
  }
  function startKeybindCapture(id) {
    if (capturingKey) return;
    capturingKey = true;
    editingKeybind = id;
    $('#keybind-status').textContent = '';
    renderKeybindList();
    const finish = () => {
      document.removeEventListener('keydown', captureKeyHandler, true);
      document.removeEventListener('pointerdown', cancelOnClick, true);
      captureKeyHandler = null; capturingKey = false;
    };
    const cancelOnClick = () => { finish(); editingKeybind = null; renderKeybindList(); };
    captureKeyHandler = (event) => {
      event.preventDefault(); event.stopImmediatePropagation();
      const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      if (plain && event.key === 'Escape') { cancelOnClick(); return; }
      if (plain && (event.key === 'Backspace' || event.key === 'Delete')) { finish(); setKeybind(id, ''); return; }
      const combo = Keybinds.fromEvent(event);
      if (!combo) return; // só modificadores por enquanto: espera a tecla principal
      const { code, ctrl, alt, meta } = Keybinds.parse(combo);
      if (Keybinds.needsModifier(code) && !ctrl && !alt && !meta) {
        $('#keybind-status').textContent = `Use ${Keybinds.format(combo)} junto com Ctrl ou Alt, senão ela dispara enquanto você digita.`;
        return;
      }
      if (state.ptt.enabled && combo === state.ptt.code) {
        $('#keybind-status').textContent = 'Essa tecla já é a do push-to-talk.';
        return;
      }
      finish();
      setKeybind(id, combo);
    };
    document.addEventListener('keydown', captureKeyHandler, true);
    // Clicar em outro lugar cancela; o próprio clique do botão já passou.
    setTimeout(() => { if (editingKeybind === id) document.addEventListener('pointerdown', cancelOnClick, true); });
  }
  $('#keybinds-reset').onclick = () => {
    if (capturingKey) return;
    $('#keybinds-data').value = JSON.stringify(Keybinds.DEFAULTS);
    editingKeybind = null;
    $('#keybind-status').textContent = 'Atalhos voltaram ao padrão. Salve para aplicar.';
    renderKeybindList();
    preferences.refresh();
  };

  const dbToPct = (db) => Math.max(0, Math.min(100, ((db + 80) / 80) * 100));
  function drawMeter(db, open) {
    const threshold = $('#sens-auto').checked ? gateThreshold() : Number($('#sens-range').value);
    $('#mic-meter-fill').style.transform = `scaleX(${dbToPct(db) / 100})`;
    $('#mic-meter-fill').classList.toggle('closed', !open);
    $('#sens-mark').style.left = dbToPct(threshold) + '%';
  }
  setInterval(() => { if (!micTest && preferences.isOpen() && gate.meter) drawMeter(gate.level, gate.open); }, 100);

  function closePanels() {
    $('#app').classList.remove('channels-open', 'members-open');
    $('#sidebar-backdrop').classList.add('hidden');
    $('#btn-channels').setAttribute('aria-expanded', 'false');
  }
  $('#btn-channels').onclick = () => {
    const open = !$('#app').classList.contains('channels-open'); closePanels();
    $('#app').classList.toggle('channels-open', open); $('#sidebar-backdrop').classList.toggle('hidden', !open);
    $('#btn-channels').setAttribute('aria-expanded', String(open));
  };
  $('#sidebar-backdrop').onclick = closePanels;
  // No celular o dock fica por cima da gaveta dos canais: a lista reserva a altura dele.
  new ResizeObserver(([entry]) => document.documentElement.style.setProperty('--dock-h', Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.offsetHeight) + 'px')).observe($('#dock'));
  $('#btn-members').onclick = () => {
    if (matchMedia('(max-width:1100px)').matches) { const open = !$('#app').classList.contains('members-open'); closePanels(); $('#app').classList.toggle('members-open', open); $('#sidebar-backdrop').classList.toggle('hidden', !open); }
    else { state.showMembers = !state.showMembers; localStorage.setItem('showMembers', state.showMembers); render(); }
  };
  $('#btn-salon').onclick = () => setMudaeSimple(false);
  $('#btn-return-call').onclick = () => returnToCall();
  $('#voice-room-name').onclick = () => { closePanels(); returnToCall(); };
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closePanels(); });

  // ---------------- botão Voltar do celular ----------------
  // No toque (app Android e navegador do celular), cada camada aberta ganha uma entrada no histórico: o Voltar
  // fecha a camada de cima em vez de sair da página. Fechar pela interface consome a entrada que sobrou.
  // As camadas vão da mais alta para a mais baixa; "close" fecha só aquela.
  const isShown = (sel) => { const node = $(sel); return !!node && !node.classList.contains('hidden'); };
  const openDialogs = () => [...document.querySelectorAll('body > .confirm-overlay:not(.leaving), body > #server-dialog:not(.leaving), body > [role="dialog"][aria-modal="true"]:not(.hidden, .leaving)')]
    .filter((node) => !node.matches('#msg-sheet, #settings, #server-settings, #create-channel, #lightbox, #changelog, #emoji-picker, #gif-picker, #profile-card, #feedback'));
  const dismissDialog = (node) => {
    const target = node.contains(document.activeElement) ? document.activeElement : node;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  };
  const backLayers = [
    { open: () => feedback.isOpen(), close: () => feedback.close() },
    { open: () => lightbox.isOpen(), close: () => lightbox.close() },
    { open: () => !!messageSheet, close: () => closeMessageSheet() },
    { open: () => openDialogs().length, count: () => openDialogs().length, close: () => dismissDialog(openDialogs().at(-1)) },
    { open: () => isShown('#create-channel'), close: () => closeCreateChannel() },
    { open: () => isShown('#context-menu') || $('#server-header').classList.contains('open'), close: () => closeMenu() },
    { open: () => emojiPicker.isOpen(), close: () => emojiPicker.close() },
    { open: () => gifPicker.isOpen(), close: () => gifPicker.close() },
    { open: () => isShown('#profile-card'), close: () => closeProfile() },
    { open: () => isShown('#changelog'), close: () => closeChangelog() },
    { open: () => adminOpen(), close: () => closeServerSettings() },
    { open: () => isShown('#settings'), close: () => $('#settings-close').click() },
    { open: () => voiceChatShown() && matchMedia('(max-width:1000px)').matches, close: () => toggleVoiceChat(false) },
    { open: () => $('#app').classList.contains('channels-open') || $('#app').classList.contains('members-open'), close: () => closePanels() },
  ];
  const openLayerCount = () => backLayers.reduce((sum, layer) => sum + (layer.count ? layer.count() : layer.open() ? 1 : 0), 0);
  const historyDepth = () => history.state?.resenhexLayers || 0;
  let backSyncQueued = false, backExpected = 0;
  function syncBackLayers() {
    backSyncQueued = false;
    if (hasMouse() || backExpected) return;
    try { syncBackHistory(); } catch {} // a janela pode ter sido fechada no meio (ex.: fim dos testes)
  }
  function syncBackHistory() {
    const open = openLayerCount(), depth = historyDepth();
    if (open > depth) {
      const { resenhexStream, ...base } = history.state || {};
      for (let i = depth + 1; i <= open; i++) history.pushState({ ...base, resenhexLayers: i }, '');
    } else if (open < depth && !history.state?.resenhexStream) {
      backExpected++;
      history.go(open - depth);
    }
  }
  const queueBackSync = () => { if (!backSyncQueued) { backSyncQueued = true; requestAnimationFrame(syncBackLayers); } };
  new MutationObserver(queueBackSync).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  addEventListener('popstate', () => {
    if (backExpected) { backExpected--; queueBackSync(); return; }
    if (hasMouse()) return;
    const depth = historyDepth();
    for (let guard = 0; guard < 8; guard++) {
      const open = openLayerCount();
      if (open <= depth) break;
      backLayers.find((layer) => layer.open())?.close();
      if (openLayerCount() >= open) break; // a camada não fechou (ex.: alterações não salvas); não insiste
    }
    queueBackSync();
  });
  // Existing rows contain a separate edit button. Keep their actions keyboard-accessible.
  function keyboardRows() {
    for (const node of document.querySelectorAll('.channel:not(.grouped-channel), .voice-user, .member')) {
      node.tabIndex = 0; node.setAttribute('role', 'button');
      node.onkeydown = (event) => { if (event.target === node && ['Enter', ' '].includes(event.key)) { event.preventDefault(); node.click(); } };
    }
  }
  new MutationObserver(keyboardRows).observe($('#sidebar'), { childList: true, subtree: true });
  new MutationObserver(keyboardRows).observe($('#member-list'), { childList: true, subtree: true });

  // Botão rápido (painel de voz): liga/desliga a supressão por IA, como o do Krisp.
  $('#btn-noise').onclick = () => {
    const on = state.noiseMode === 'ai' || state.noiseMode === 'ai-lite';
    setNoiseMode(on ? 'off' : state.lastAiMode);
    toast(on ? 'Supressão de ruído desligada' : 'Supressão de ruído por IA ligada', 'info');
  };

  // Modificador de voz nas configurações: cartões dos efeitos (o valor vai no campo escondido #voice-fx).
  function voicePresetIcon(preset, className) {
    return el('span', { class: className, ariaHidden: 'true', textContent: preset.emoji });
  }
  function renderVoiceFxGrid(value = $('#voice-fx').value) {
    const grid = $('#voice-fx-grid');
    const options = VoiceFx.options(), key = JSON.stringify(options), selected = VoiceFx.selection(value);
    const viewKey = JSON.stringify([key, selected]);
    if (grid.dataset.view === viewKey) return;
    grid.dataset.view = viewKey;
    if (grid.dataset.catalog !== key) {
      grid.dataset.catalog = key;
      grid.replaceChildren(...options.map(([id, p]) => el('button', { type: 'button', class: 'vfx-card', role: 'radio', data: { fx: id }, onclick: () => pickVoiceFx(id) },
        voicePresetIcon(p, 'vfx-emoji'), el('strong', { textContent: p.label }), el('small', { textContent: p.desc }))));
    }
    for (const card of grid.children) {
      const on = card.dataset.fx === selected;
      card.disabled = false;
      card.classList.toggle('selected', on);
      card.setAttribute('aria-checked', String(on));
      card.tabIndex = on ? 0 : -1;
    }
  }
  async function pickVoiceFx(id) {
    if (!VoiceFx.valid(id)) return;
    $('#voice-fx').value = id;
    $('#voice-fx').dispatchEvent(new Event('input', { bubbles: true }));
    renderVoiceFxGrid(id);
    // Durante o teste, o efeito novo já toca.
    if (micTestScope === 'settings') updateMicTestFx(id);
  }
  $('#voice-fx-grid').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const cards = [...$('#voice-fx-grid').children].filter((card) => !card.disabled), i = cards.findIndex((c) => c.dataset.fx === VoiceFx.selection($('#voice-fx').value));
    if (!cards.length) return;
    const next = cards[(i + step + cards.length) % cards.length];
    pickVoiceFx(next.dataset.fx);
    next.focus();
  });
  $('#voice-fx-test').onclick = () => toggleMicTest('settings');

  // Notificações e sons: cada som é uma linha (ouvir, nome, volume). Escolher um som ou mexer no volume já
  // toca, com o que está na tela, antes mesmo de salvar.
  const SOUND_PREVIEW = Object.fromEntries(Object.entries({
    'notify-volume': ['notify-sound-test', (volume) => NotifySounds.preview($('#notify-sound').value, volume)],
    'ring-volume': ['ring-test', (volume) => NotifySounds.previewRing(volume)],
    'sb-volume': ['sb-test', (volume) => Sounds.playBoard('badumtss', volume / 100)],
  }).map(([id, [tileId, play]]) => [id, () => {
    const volume = Number(document.getElementById(id).value), tile = document.getElementById(tileId);
    if (!volume) return;
    play(volume);
    tile.classList.remove('playing'); void tile.offsetWidth; tile.classList.add('playing'); // o ícone pulsa a cada toque
  }]));
  const touched = (field) => field.dispatchEvent(new Event('input', { bubbles: true }));
  function renderSoundSettings(values) {
    const grid = $('#notify-sound-grid'), mine = NotifySounds.customName(), chosen = NotifySounds.SOUNDS[values.notifySound];
    if (!grid.children.length) {
      grid.replaceChildren(...Object.entries(NotifySounds.SOUNDS).map(([id, s]) => el('button', { type: 'button', class: 'sound-pick', role: 'radio', data: { sound: id }, onclick: () => pickNotifySound(id) },
        Icon(s.icon, 16), el('span', { textContent: s.label }))));
    }
    for (const pick of grid.children) {
      const on = pick.dataset.sound === values.notifySound;
      pick.setAttribute('aria-checked', String(on));
      pick.tabIndex = on ? 0 : -1;
    }
    const custom = values.notifySound === 'custom', tile = $('#notify-sound-test .tile-icon');
    if (tile.dataset.sound !== values.notifySound) { tile.dataset.sound = values.notifySound; tile.replaceChildren(Icon(custom ? 'music' : chosen.icon, 20)); }
    $('#notify-sound-name').textContent = custom ? mine : chosen.label;
    $('#notify-sound-desc').textContent = custom ? 'O seu som, só neste aparelho.' : chosen.desc + '.';
    $('#notify-sound-change').classList.toggle('hidden', !custom);
    document.querySelectorAll('[data-notify-when]').forEach((button, index) => {
      const on = button.dataset.notifyWhen === values.notifyWhen;
      button.setAttribute('aria-checked', String(on));
      button.tabIndex = on ? 0 : -1;
      if (on) button.parentElement.style.setProperty('--seg-index', String(index));
    });
    $('#notify-when-hint').textContent = values.notifyWhen === 'all' ? 'Toda mensagem nova, menos as do Mudae.' : 'Quando te marcam ou te chamam no privado.';
    for (const [id, silent] of [['notify-volume', !values.notifyVolume], ['ring-volume', !values.ringVolume], ['sb-volume', !values.soundboard || !values.sbVolume]]) {
      document.getElementById(id).closest('.vol').classList.toggle('silent', silent);
    }
    $('#page-notifications').classList.toggle('sounds-off', !values.sounds);
  }
  function pickNotifySound(id) {
    if (id === 'custom' && !NotifySounds.customName()) return chooseNotifySound();
    $('#notify-sound').value = id;
    touched($('#notify-sound'));
    SOUND_PREVIEW['notify-volume']();
  }
  const chooseNotifySound = () => openSoundDialog({
    title: 'O seu som das mensagens', subtitle: 'Só você ouve, neste aparelho.',
    note: 'Escolha até 8 segundos de qualquer áudio ou vídeo. Um som curto cansa menos.',
    nameLabel: 'NOME DO SOM', placeholder: 'Ex.: chegou mensagem', submitText: 'Usar este som', saving: 'Guardando o som…',
    save: (clip, name) => NotifySounds.saveCustom(clip.blob, name),
    done: () => pickNotifySound('custom'),
  });
  $('#notify-sound-change').onclick = chooseNotifySound;
  for (const tile of document.querySelectorAll('.sound-tile')) tile.addEventListener('animationend', () => tile.classList.remove('playing'));
  $('#notify-sound-test').onclick = SOUND_PREVIEW['notify-volume'];
  $('#ring-test').onclick = SOUND_PREVIEW['ring-volume'];
  $('#sb-test').onclick = SOUND_PREVIEW['sb-volume'];
  for (const [id, play] of Object.entries(SOUND_PREVIEW)) document.getElementById(id).addEventListener('change', play);
  // O alto-falante silencia e, clicado de novo, volta ao volume de antes. (No soundboard ele é a própria opção de ouvir.)
  for (const button of document.querySelectorAll('.vol-mute[data-vol]')) {
    let before = 100;
    button.onclick = () => {
      const field = document.getElementById(button.dataset.vol), value = Number(field.value);
      if (value) before = value;
      field.value = value ? 0 : before;
      touched(field);
      SOUND_PREVIEW[field.id]();
    };
  }
  const arrowPick = (buttons, pick) => (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const list = [...buttons()], next = list[(list.indexOf(event.target.closest('button')) + step + list.length) % list.length];
    next.focus();
    pick(next);
  };
  const setNotifyWhen = (button) => { $('#notify-when').value = button.dataset.notifyWhen; touched($('#notify-when')); };
  for (const button of document.querySelectorAll('[data-notify-when]')) {
    button.onclick = () => setNotifyWhen(button);
    button.onkeydown = arrowPick(() => document.querySelectorAll('[data-notify-when]'), setNotifyWhen);
  }
  $('#notify-sound-grid').addEventListener('keydown', arrowPick(() => $('#notify-sound-grid').children, (next) => {
    if (next.dataset.sound !== 'custom' || NotifySounds.customName()) pickNotifySound(next.dataset.sound);
  }));

  // Teste local compartilhado pelas configurações e pelo menu de efeitos da chamada.
  let micTest = null;
  let micTestScope = null;
  let micTestStarting = false;
  function updateMicTestButtons() {
    $('#mic-test').disabled = $('#voice-fx-test').disabled = micTestStarting;
    $('#mic-test').textContent = micTestStarting ? 'Preparando…' : micTest ? 'Parar teste' : 'Testar microfone';
    $('#voice-fx-test').textContent = micTestStarting ? 'Preparando…' : micTest ? 'Parar de ouvir' : 'Ouvir minha voz';
    const preview = $('#voice-fx-preview');
    if (!preview) return;
    const active = micTest?.scope === 'menu';
    preview.disabled = micTestStarting;
    preview.classList.toggle('active', active);
    preview.setAttribute('aria-pressed', String(active));
    preview.setAttribute('aria-busy', String(micTestStarting));
    preview.replaceChildren(Icon(active ? 'stop' : 'headphones', 16), el('span', { textContent: micTestStarting ? 'Preparando…' : active ? 'Parar de ouvir' : 'Ouvir minha voz' }));
    $('#context-menu').querySelectorAll('.vfx-chip').forEach((chip) => { chip.disabled = micTestStarting; });
  }
  function stopMicTest(announce = true, nextScope = null) {
    micTestEpoch++;
    micTestScope = nextScope;
    micTestStarting = !!nextScope;
    updateMicTestButtons();
    if (!micTest) { applyAudio(); return; }
    const wasInCall = !!state.voiceChannel;
    cancelAnimationFrame(micTest.raf);
    dropRoute('mic-test');
    micTest.audio.pause();
    micTest.audio.srcObject = null;
    micTest.analyserSource?.disconnect();
    releaseMic(micTest.stream);
    micTest = null;
    updateMicTestButtons();
    $('#mic-meter-fill').style.transform = 'scaleX(0)';
    applyAudio();
    if (announce && wasInCall) toast('Teste encerrado: seu microfone voltou na chamada.', 'info');
    if (!wasInCall) scheduleAudioRelease();
  }
  async function updateMicTestFx(id) {
    const scope = micTestScope;
    if (!scope) return;
    const session = micTest;
    const pipe = noise.pipes.get(session?.stream);
    if (pipe?.fx && id !== 'none') {
      try { await pipe.fx.set(id); }
      catch {
        if (micTest === session) { stopMicTest(false); toast('Não foi possível testar esse efeito de voz.', 'error'); }
      }
    } else {
      stopMicTest(false);
      await startMicTest(scope, false);
    }
  }
  function toggleMicTest(scope) {
    if (micTestScope) return stopMicTest();
    return startMicTest(scope);
  }
  async function startMicTest(scope, announce = true) {
    const epoch = ++micTestEpoch;
    micTestScope = scope;
    micTestStarting = true;
    updateMicTestButtons();
    applyAudio();
    const options = scope === 'settings' ? { ...state, noiseMode: $('#noise-mode').value, echoCancellation: $('#echo-toggle').checked, micDeviceId: $('#mic-select').value, voiceFx: $('#voice-fx').value } : { ...state };
    let stream, session;
    try {
      stream = await getMicStream(options);
      const visible = scope === 'settings' ? preferences.isOpen() : !!state.voiceChannel && !$('#context-menu').classList.contains('hidden') && !!$('#voice-fx-preview');
      if (epoch !== micTestEpoch || !visible) { releaseMic(stream); return; }
      if (scope === 'settings') fillDevices();
      const audio = new Audio();
      audio.srcObject = stream;
      setSinkId(audio);
      session = micTest = { scope, stream, audio, fxId: options.voiceFx, analyserSource: null, raf: 0 };
      applyAudio();
      await audio.play();
      if (epoch !== micTestEpoch || micTest !== session) return;
      if (announce && state.voiceChannel) toast('Durante o teste você fica mudo na chamada.', 'info');
      if (scope === 'settings') {
        const ctx = getAudioCtx(), analyser = ctx.createAnalyser();
        session.analyserSource = ctx.createMediaStreamSource(stream);
        analyser.fftSize = 1024;
        session.analyserSource.connect(analyser);
        const fdata = new Float32Array(analyser.fftSize);
        const tick = () => {
          if (micTest !== session) return;
          analyser.getFloatTimeDomainData(fdata);
          let sum = 0;
          for (const x of fdata) sum += x * x;
          const db = 20 * Math.log10(Math.sqrt(sum / fdata.length) + 1e-6);
          drawMeter(db, db > ($('#sens-auto').checked ? gateThreshold() : Number($('#sens-range').value)));
          session.raf = requestAnimationFrame(tick);
        };
        tick();
      }
    } catch {
      if (epoch === micTestEpoch) {
        if (micTest === session) stopMicTest(false);
        else releaseMic(stream);
        toast('Não foi possível ouvir o microfone. Verifique as permissões e a saída de áudio.', 'error');
      }
    } finally {
      if (epoch === micTestEpoch) {
        micTestStarting = false;
        if (!micTest) micTestScope = null;
        updateMicTestButtons();
        applyAudio();
      }
    }
  }
  $('#mic-test').onclick = () => toggleMicTest('settings');

  // No app Android, um link com target="_blank" dispara o beforeunload antes do app cancelar a navegação
  // (o link abre fora e a página continua). Lá, sair da call é desnecessário: se o app fechar de verdade,
  // o socket cai e o servidor tira a pessoa da sala.
  window.addEventListener('beforeunload', () => { if (!window.ResenhexAndroid) leaveVoice(true, false); });
  $('#noise-mode').replaceChildren(...Object.entries(NOISE_MODES).map(([value, label]) => new Option(label, value)));
})();
