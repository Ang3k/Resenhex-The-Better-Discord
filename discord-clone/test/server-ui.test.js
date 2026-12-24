const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

// Run the real UI scripts against a deterministic socket contract, without opening
// a browser, contacting a website or granting microphone/camera permissions.
const publicDir = path.join(__dirname, '..', 'public');
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
const userId = 'a'.repeat(16);
const person = { id: userId, name: 'Ana', color: '#5865f2', roles: [], online: true, timeoutUntil: 0 };
const code = 'a'.repeat(24);
const snapshot = (id, name, servers) => ({ serverId: id, serverName: name, ownerId: userId, serverIcon: null, servers,
  roles: [{ id: 'everyone', name: '@everyone', perms: [] }], channels: id ? [{ id: id + '-chat', name: 'geral', type: 'text', topic: '', categoryId: 'text', private: false, allowedRoles: [] }] : [],
  categories: id ? [{ id: 'text', name: 'Texto' }] : [], members: id ? [person] : [], people: [person], voice: [], bans: [], myPerms: id ? ['ADMIN', 'MANAGE_CHANNELS', 'SEND_MESSAGES', 'CONNECT', 'STREAM', 'KICK', 'BAN', 'MANAGE_ROLES', 'TIMEOUT', 'MUTE_MEMBERS'] : [] });

async function ui(t, invited = false, options = {}) {
  const errors = [];
  const console = new VirtualConsole(); console.on('jsdomError', (error) => errors.push(error));
  const dom = new JSDOM(fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8'), {
    url: 'https://resenhex.test/' + (invited ? '?invite=' + code : '') + (options.hash || ''), runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console,
  });
  const w = dom.window;
  Object.defineProperty(w.navigator, 'userAgent', { value: options.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  if (options.name) w.localStorage.setItem('name', options.name);
  if (options.token) w.localStorage.setItem('token', options.token);
  for (const [key, value] of Object.entries(options.storage || {})) w.localStorage.setItem(key, value);
  if (options.desktop) w.resenhexDesktop = { onPushToTalk() {}, setPushToTalk() {} };
  // Include the pre-paint decision and the landing script, in the HTML's real order.
  for (const script of w.document.querySelectorAll('script:not([src]):not([type="importmap"]):not([type="application/ld+json"])')) w.eval(script.textContent);
  const events = [], handlers = new Map();
  const servers = [];
  let current = snapshot(null, '', servers);
  const push = () => handlers.get('state')?.(structuredClone(current));
  const socket = {
    connected: false, active: false,
    // Como no socket.io, cada evento pode ter mais de um ouvinte (o app e a prévia da transmissão ouvem o connect).
    on(event, handler) { const before = handlers.get(event); handlers.set(event, before ? (payload) => { const out = before(payload); handler(payload); return out; } : handler); },
    connect() { this.connected = true; }, disconnect() { this.connected = false; }, timeout() { return this; },
    emit(event, payload, callback) {
      events.push({ event, payload });
      queueMicrotask(() => {
        let result = { ok: true };
        if (event === 'auth') {
          if (payload.token && options.expiredToken) { callback?.({ error: 'Sessão expirada.' }); return; }
          if (payload.mode === 'register' && payload.confirmPassword !== payload.password) { callback?.({ error: 'As senhas não coincidem.' }); return; }
          result = { token: 'fake-ui-token', accountId: userId, sid: 'ui-socket', iceServers: [], permNames: {}, maxUploadMb: 25, gifKey: options.gifKey };
          callback?.(result); handlers.get('social')?.({ friends: [], incoming: [], outgoing: [], blocked: [], dms: [] }); push(); return;
        }
        if (event === 'server:create') {
          const id = 'server-' + (servers.length + 1);
          servers.push({ id, name: payload.name, icon: null, owner: true });
          current = snapshot(id, payload.name, servers); result = { id }; push();
        } else if (event === 'server:select') {
          const server = servers.find((s) => s.id === payload.id);
          current = snapshot(server.id, server.name, servers); push();
        } else if (event === 'server:delete') {
          servers.splice(servers.findIndex((s) => s.id === payload.id), 1);
          current = snapshot(servers[0]?.id || null, servers[0]?.name || '', servers); push();
        } else if (options.reply?.[event]) result = options.reply[event](payload);
        else if (event === 'server:invite') result = { code, name: current.serverName };
        else if (event === 'server:join') {
          if (!servers.some((s) => s.id === 'invited')) servers.push({ id: 'invited', name: 'Turma convidada', icon: null, owner: false });
          current = snapshot('invited', 'Turma convidada', servers); result = { id: 'invited' }; push();
        } else if (event === 'chat:unread') result = { unread: {} };
        else if (event === 'chat:history') result = { messages: [] };
        callback?.(null, result);
      });
    },
  };
  w.io = () => socket;
  w.structuredClone = structuredClone;
  // Sem `mouse`, a página se comporta como no celular (toque): hasMouse() é falso.
  w.matchMedia = (query) => ({ matches: !!options.mouse && query === '(hover: hover) and (pointer: fine)', addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.Element.prototype.scrollTo = function () {};
  w.Element.prototype.scrollIntoView = function () {};
  w.HTMLMediaElement.prototype.pause = function () {};
  w.HTMLMediaElement.prototype.load = function () {};
  let releaseConfig;
  const configReady = options.deferConfig ? new Promise((resolve) => { releaseConfig = resolve; }) : Promise.resolve();
  w.fetch = async (url) => {
    if (url === '/config') await configReady;
    return { json: async () => url === '/config' ? { hasOwner: options.hasOwner ?? true, passwordRequired: false, maxUploadMb: 25, mailEnabled: options.mailEnabled ?? false, ...(options.siteUrl && { siteUrl: options.siteUrl }) } : { id: 'invited', name: 'Turma convidada', members: 3, icon: null } };
  };
  let copied = '';
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (text) => { copied = text; } } });
  w.RTCPeerConnection = class {}; // todo navegador atual tem; quem testa a conexão põe a sua
  options.setup?.(w);
  for (const file of ['compat.js', 'motion.js', 'finish.js', 'icons.js', 'format.js', 'sounds.js', 'notify-sounds.js', 'media-policy.js', 'keybinds.js', 'settings.js', 'site-calls.js', 'site-health.js', 'lab-tela.js', 'photo-editor.js', 'share-audio.js', 'media-session.js', 'media-sfu.js', 'stream-preview.js', 'mobile-stream.js', 'android-screen.js', 'stream-zoom.js', 'stream-hud.js', 'changelog.js', 'confetti.js', 'channel-navigation.js', 'music.js', 'mudae.js', 'mudae-icones.js', 'mudae-troca.js', 'mudae-cristal.js', 'mudae-medalhas.js', 'mudae-forja.js', 'mudae-poderes.js', 'mudae-salao.js', 'dm-call.js', 'state-patch.js', 'voice-message.js', 'poll.js', 'gif-picker.js', 'emoji-picker.js', 'lightbox.js', 'voice-fx.js', 'feedback.js', 'clip-model.js', 'clip-buffer.js', 'clip-screen.js', 'clip-render.js', 'clip-ui.js', 'sound-trimmer.js', 'app.js', 'landing.js']) w.eval(fs.readFileSync(path.join(publicDir, file), 'utf8'));
  w.localStorage.setItem('seenVersion', w.APP_VERSION);
  t.after(() => { dom.window.close(); assert.deepEqual(errors.map((e) => e.message), []); });
  await settle();
  const d = w.document;
  const clickText = async (text) => { const element = [...d.querySelectorAll('button, a')].find((el) => el.textContent.trim() === text); assert.ok(element, 'Control missing: ' + text); element.click(); await settle(); };
  async function register(confirmPassword = 'test-only') {
    if (d.documentElement.classList.contains('show-landing')) d.querySelector('.ld-hero .ld-open').click();
    if (d.querySelector('#login-submit').textContent !== 'Criar conta') d.querySelector('#login-switch').click();
    d.querySelector('#login-name').value = 'Ana';
    d.querySelector('#login-password').value = 'test-only';
    d.querySelector('#login-confirm-password').value = confirmPassword;
    d.querySelector('#login-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  }
  return { w, d, events, clickText, register, releaseConfig, deliver: (event, payload) => handlers.get(event)?.(payload),
    setSnapshot: (next) => { current = structuredClone(next); push(); }, get copied() { return copied; } };
}

test('Propor Melhorias: envia a sugestão autenticada uma vez e confirma só após a resposta', async (t) => {
  const requests = [];
  let complete;
  const app = await ui(t, false, { setup(w) {
    const original = w.fetch;
    w.fetch = (url, request) => {
      if (url !== '/feedback') return original(url, request);
      requests.push(request);
      return new Promise((resolve) => { complete = resolve; });
    };
  } });
  await app.register();
  const button = app.d.querySelector('#btn-feedback');
  button.focus(); button.click();
  const input = app.d.querySelector('#feedback-message');
  const form = app.d.querySelector('#feedback-form');
  const send = app.d.querySelector('#feedback-send');
  assert.equal(send.disabled, true);
  input.value = '  Busca no histórico  ';
  input.dispatchEvent(new app.w.Event('input'));
  assert.equal(send.disabled, false);
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true }));
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].body), { message: 'Busca no histórico', channel: 'email' });
  assert.equal(requests[0].headers['x-token'], 'fake-ui-token');
  assert.equal(send.disabled, true);
  assert.equal(app.d.querySelector('#feedback-success').classList.contains('hidden'), true);
  complete({ ok: true, json: async () => ({ ok: true }) }); await settle();
  assert.equal(input.value, '');
  assert.equal(app.d.querySelector('#feedback-success').classList.contains('hidden'), false);
  assert.equal(app.d.activeElement.id, 'feedback-done');
  app.d.querySelector('#feedback-done').click();
  assert.equal(app.d.querySelector('#feedback').classList.contains('hidden'), true);
  assert.equal(app.d.querySelector('#app').inert, undefined);
  assert.equal(app.d.activeElement, button);
});

test('Propor Melhorias: erro preserva a ideia, inclusive ao fechar e abrir novamente', async (t) => {
  const app = await ui(t, false, { setup(w) {
    const original = w.fetch;
    w.fetch = async (url, request) => url === '/feedback'
      ? { ok: false, json: async () => ({ error: 'Aguarde dez minutos para enviar outra.' }) }
      : original(url, request);
  } });
  await app.register();
  app.d.querySelector('#btn-feedback').click();
  const input = app.d.querySelector('#feedback-message');
  input.value = 'Minha sugestão'; input.dispatchEvent(new app.w.Event('input'));
  app.d.querySelector('#feedback-form').dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.match(app.d.querySelector('#feedback-status').textContent, /Aguarde dez minutos/);
  assert.equal(input.value, 'Minha sugestão');
  assert.equal(app.d.querySelector('#feedback-success').classList.contains('hidden'), true);
  app.d.querySelector('.feedback-cancel').click();
  app.d.querySelector('#btn-settings').click(); await settle();
  app.d.querySelector('#settings-feedback').click();
  assert.equal(input.value, 'Minha sugestão');
  assert.equal(app.d.querySelector('#settings').inert, true);
  app.d.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(app.d.querySelector('#feedback').classList.contains('hidden'), true);
  assert.equal(app.d.querySelector('#settings').classList.contains('hidden'), false);
  assert.equal(app.d.querySelector('#settings').inert, undefined);
});

async function voicePreviewApp(t, options = {}) {
  const captures = [], played = [], effects = [], destinations = [];
  let capture;
  let sequence = 0;
  const track = () => ({ kind: 'audio', enabled: true, readyState: 'live', id: 'track-' + ++sequence,
    stop() { this.readyState = 'ended'; }, clone() { return track(); }, getSettings: () => ({}) });
  class Stream {
    constructor(tracks = [track()]) { this.tracks = tracks; this.id = 'stream-' + ++sequence; }
    getTracks() { return this.tracks; }
    getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio'); }
    getVideoTracks() { return []; }
  }
  const node = () => ({ gain: { value: 1 }, connect(next) { return next; }, disconnect() {} });
  const app = await ui(t, false, {
    mouse: options.mouse, storage: { noiseMode: 'off', ...options.storage }, reply: { 'voice:join': () => ({ peers: [] }), ...options.reply },
    setup(w) {
      capture = async () => { const stream = new Stream(); captures.push(stream); return stream; };
      Object.defineProperty(w.navigator, 'mediaDevices', { value: {
        getUserMedia: () => capture(), enumerateDevices: async () => options.devices || [],
        addEventListener() {}, removeEventListener() {},
      } });
      w.MediaStream = Stream;
      w.AudioContext = class {
        constructor() { this.state = 'running'; this.destination = node(); }
        createGain() { return node(); }
        createMediaStreamSource() { return node(); }
        createMediaStreamDestination() { const stream = new Stream(); destinations.push(stream); return { ...node(), stream }; }
        createAnalyser() { return { ...node(), fftSize: 1024, getFloatTimeDomainData(data) { data.fill(0.1); }, getByteTimeDomainData(data) { data.fill(128); } }; }
      };
      w.HTMLMediaElement.prototype.play = async function () { played.push(this); };
      if (options.output) w.HTMLMediaElement.prototype.setSinkId = async function (id) { this.sinkId = id; };
      options.setup?.(w); // por último: o teste pode trocar qualquer peça acima
    },
  });
  await app.register();
  app.w.Sounds.play = () => {};
  app.w.VoiceFx.create = async (ctx, id) => {
    await options.effectReady;
    const effect = { id, input: node(), output: node(), destroyed: false, blocked: false,
      setBlocked(value) { this.blocked = !!value; },
      async set(next) { this.id = next; }, destroy() { this.destroyed = true; } };
    effects.push(effect);
    return effect;
  };
  const state = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]);
  state.myPerms.push('SPEAK');
  state.categories.push({ id: 'voice', name: 'Voz' });
  state.channels.push({ id: 'room-1', name: 'Sala 1', type: 'voice', categoryId: 'voice', allowedRoles: [] });
  state.voice.push({ accountId: userId, sid: 'ui-socket', channel: 'room-1' });
  app.setSnapshot(state); await settle();
  app.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();
  return { ...app, captures, played, effects, destinations, Stream, setCapture(fn) { capture = fn; } };
}

test('quem entra logo depois conecta: a oferta que chega enquanto ainda entramos é respondida', async (t) => {
  let releaseMedia;
  const pcs = [];
  const app = await voicePreviewApp(t, {
    // O voice:join já respondeu (estamos na sala para o servidor); o voice:media ainda não.
    reply: { 'voice:media': () => new Promise((resolve) => { releaseMedia = resolve; }) },
    setup(w) {
      w.RTCPeerConnection = class {
        constructor() { this.signalingState = 'stable'; this.connectionState = 'new'; this.senders = []; this.remote = []; this.candidates = []; pcs.push(this); }
        addTrack(track) { const sender = { track }; this.senders.push(sender); return sender; }
        getTransceivers() { return []; } getSenders() { return this.senders; } getReceivers() { return []; }
        async setRemoteDescription(d) { this.remote.push(d.type); this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'; }
        async setLocalDescription() { this.localDescription = { type: 'answer', sdp: 'local' }; this.signalingState = 'stable'; }
        async addIceCandidate(c) { this.candidates.push(c.candidate); } async getStats() { return new Map(); } close() { this.signalingState = 'closed'; } restartIce() {}
      };
    },
  });
  await settle();
  // B entrou logo depois de nós e já mandou a oferta e um candidato.
  app.deliver('signal', { from: 'peer-b', data: { description: { type: 'offer', sdp: 'remote-offer' } } });
  app.deliver('signal', { from: 'peer-b', data: { candidate: { candidate: 'c1' } } });
  // C também ofereceu, mas saiu antes de a chamada começar aqui: nada de conexão com quem já foi.
  app.deliver('signal', { from: 'peer-c', data: { description: { type: 'offer', sdp: 'remote-offer' } } });
  app.deliver('voice:peer-left', { id: 'peer-c' });
  await settle();
  assert.equal(pcs.length, 0, 'nothing connects before the call starts');
  releaseMedia({ transport: 'p2p' });
  await settle(); await settle();
  assert.equal(pcs.length, 1);
  assert.deepEqual(pcs[0].remote, ['offer']);
  assert.deepEqual(pcs[0].candidates, ['c1']);
  const answers = app.events.filter((e) => e.event === 'signal' && e.payload.to === 'peer-b');
  assert.deepEqual(answers.map((e) => e.payload.data.description?.type), ['answer']);
});

test('som da tela de quem transmite em estéreo: a resposta pede stereo=1 só na seção dele, e a voz fica mono', async (t) => {
  const pcs = [];
  const audio = (mid, msid) => [`m=audio 9 UDP/TLS/RTP/SAVPF 111`, `a=mid:${mid}`, ...(msid ? [`a=msid:${msid}`] : []), 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1'];
  const sdp = (...sections) => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', ...sections.flat(), ''].join('\r\n');
  let refuseMunging = false;
  const app = await voicePreviewApp(t, {
    setup(w) {
      w.RTCPeerConnection = class {
        constructor() { this.signalingState = 'stable'; this.connectionState = 'new'; this.senders = []; this.local = []; pcs.push(this); }
        addTrack(track) { const sender = { track }; this.senders.push(sender); return sender; }
        getTransceivers() { return []; } getSenders() { return this.senders; } getReceivers() { return []; }
        async setRemoteDescription(d) { this.remoteDescription = d; this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'; }
        async createAnswer() { return { type: 'answer', sdp: sdp(audio('0', 'my-mic t'), audio('1')) }; }
        async createOffer() { return { type: 'offer', sdp: sdp(audio('0', 'my-mic t'), audio('1')) }; }
        async setLocalDescription(d) {
          if (d && refuseMunging && d.sdp.includes('stereo')) throw Object.assign(new Error('munging'), { name: 'InvalidModificationError' });
          d ||= await (this.signalingState === 'have-remote-offer' ? this.createAnswer() : this.createOffer());
          this.local.push(d.sdp); this.localDescription = d; this.signalingState = 'stable';
        }
        async addIceCandidate() {} async getStats() { return new Map(); } close() { this.signalingState = 'closed'; } restartIce() {}
      };
    },
  });
  await settle();
  // B transmite a tela com som: a oferta traz a voz dele (mid 0) e o som da tela (mid 1).
  const offer = { type: 'offer', sdp: sdp(audio('0', 'b-mic m'), audio('1', 'b-screen s')) };
  app.deliver('signal', { from: 'peer-b', data: { description: offer, video: { screen: 'b-screen' } } });
  await settle(); await settle();
  const [voice, screen] = pcs[0].local.at(-1).split('\r\nm=').slice(1);
  assert.match(screen, /a=fmtp:111 minptime=10;useinbandfec=1;stereo=1/);
  assert.doesNotMatch(voice, /stereo/);
  const sent = app.events.filter((e) => e.event === 'signal' && e.payload.to === 'peer-b').at(-1);
  assert.match(sent.payload.data.description.sdp, /stereo=1/, 'the answer that goes to B asks for stereo, so B encodes in stereo');
  // A nossa própria renegociação (câmera, recuperação) mantém o pedido.
  await pcs[0].onnegotiationneeded();
  assert.match(pcs[0].local.at(-1).split('\r\nm=')[2], /stereo=1/);
  // Sem tela com som: a descrição fica como o navegador fez.
  app.deliver('signal', { from: 'peer-c', data: { description: { type: 'offer', sdp: sdp(audio('0', 'c-mic m')) }, video: {} } });
  await settle(); await settle();
  assert.doesNotMatch(pcs[1].local.at(-1), /stereo/);
  // Navegador que recusa a descrição alterada: responde do jeito de antes, em mono.
  refuseMunging = true;
  app.deliver('signal', { from: 'peer-b', data: { description: offer, video: { screen: 'b-screen' } } });
  await settle(); await settle();
  assert.doesNotMatch(pcs[0].local.at(-1), /stereo/);
  assert.equal(app.events.filter((e) => e.event === 'signal' && e.payload.to === 'peer-b' && e.payload.data.description?.type === 'answer').length, 2, 'still answered');
});

test('a sala passa para conexão direta enquanto ainda entramos pelo SFU: a troca vale quando a entrada termina', async (t) => {
  const pcs = [], rooms = [];
  let releaseMedia, mediaCalls = 0;
  const app = await voicePreviewApp(t, {
    reply: {
      'voice:join': () => ({ peers: ['peer-b'] }),
      // A primeira entrada recebe o SFU; quando ela volta, a sala já é P2P.
      'voice:media': () => (++mediaCalls === 1 ? new Promise((resolve) => { releaseMedia = resolve; }) : { transport: 'p2p' }),
    },
    setup(w) {
      w.RTCPeerConnection = class {
        constructor() { this.signalingState = 'stable'; this.connectionState = 'new'; this.senders = []; pcs.push(this); }
        addTrack(track) { const sender = { track }; this.senders.push(sender); return sender; }
        getTransceivers() { return []; } getSenders() { return this.senders; } getReceivers() { return []; }
        async setRemoteDescription() {} async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'local' }; }
        async addIceCandidate() {} async getStats() { return new Map(); } close() { this.signalingState = 'closed'; } restartIce() {}
      };
      // O LiveKit está de pé (quem não o alcançou foi outra pessoa): a entrada pelo SFU dá certo.
      class Room {
        constructor() {
          rooms.push(this); this.state = 'connected'; this.engine = { serverVersion: '1.13.8' }; this.remoteParticipants = new Map();
          this.localParticipant = { permissions: { canPublish: true, canPublishSources: [] }, trackPublications: new Map(), videoTrackPublications: new Map(),
            async publishTrack(track, options) { return { source: options.source, track: { mediaStreamTrack: track } }; }, async unpublishTrack() {} };
        }
        on() {} async connect() {} async disconnect() { this.disconnected = true; }
      }
      w.LivekitClient = { Room, VideoPreset: class {}, Track: { Source: { Microphone: 'microphone', Camera: 'camera', ScreenShare: 'screen_share', ScreenShareAudio: 'screen_share_audio' } }, RoomEvent: {}, DisconnectReason: {} };
    },
  });
  await settle();
  app.deliver('media:switch', { transport: 'p2p' }); // chega enquanto o voice:media ainda não respondeu
  releaseMedia({ transport: 'sfu', url: 'wss://sfu.test', token: 't' });
  await settle(); await settle(); await settle();
  assert.equal(app.events.filter((e) => e.event === 'voice:join').length, 2, 'joined again once the first join finished');
  assert.equal(mediaCalls, 2);
  assert.ok(rooms[0].disconnected, 'left the SFU');
  assert.equal(pcs.length, 1, 'a direct connection to the person in the room');
});

test('servidor de mídia que falha depois de entrar: a conexão direta liga com quem já estava na sala', async (t) => {
  const pcs = [], errors = [];
  let mediaCalls = 0;
  const app = await voicePreviewApp(t, {
    reply: {
      'voice:join': () => ({ peers: ['peer-b'] }),
      'voice:media': () => (++mediaCalls === 1 ? { transport: 'sfu', url: 'wss://sfu.test', token: 't' } : { transport: 'p2p' }),
    },
    setup(w) {
      w.RTCPeerConnection = class {
        constructor() { this.signalingState = 'stable'; this.connectionState = 'new'; this.senders = []; this.remote = []; pcs.push(this); }
        addTrack(track) { const sender = { track }; this.senders.push(sender); return sender; }
        getTransceivers() { return []; } getSenders() { return this.senders; } getReceivers() { return []; }
        async setRemoteDescription(d) { this.remote.push(d.type); } async setLocalDescription() { this.localDescription = { type: 'answer', sdp: 'local' }; }
        async addIceCandidate() {} async getStats() { return new Map(); } close() { this.signalingState = 'closed'; } restartIce() {}
      };
      // O SFU aceita a sala (B já estava lá), mas o microfone não sai: a entrada cai para P2P.
      class Room {
        constructor() {
          this.state = 'connected'; this.engine = { serverVersion: '1.13.8' };
          this.remoteParticipants = new Map([['peer-b', { identity: 'peer-b', trackPublications: new Map() }]]);
          this.localParticipant = { permissions: { canPublish: true, canPublishSources: [] }, trackPublications: new Map(), videoTrackPublications: new Map(),
            async publishTrack() { throw new Error('publication of local track timed out, no response from server'); }, async unpublishTrack() {} };
        }
        on() {} async connect() {} async disconnect() {}
      }
      w.LivekitClient = { Room, VideoPreset: class {}, Track: { Source: { Microphone: 'microphone', Camera: 'camera', ScreenShare: 'screen_share', ScreenShareAudio: 'screen_share_audio' } }, RoomEvent: {}, DisconnectReason: {} };
      w.console.error = (...args) => errors.push(args.map(String).join(' '));
    },
  });
  await settle(); await settle(); await settle();
  assert.equal(mediaCalls, 2, 'fell back to direct connections');
  assert.equal(pcs.length, 1, 'a real connection to the person already in the room');
  app.deliver('signal', { from: 'peer-b', data: { description: { type: 'offer', sdp: 'remote-offer' } } });
  await settle(); await settle();
  assert.deepEqual(pcs[0].remote, ['offer']);
  assert.deepEqual(errors.filter((e) => /sinaliza/.test(e)), []);
});

test('chosen effects appear in the call menu and swap the musical voices without replacing capture', async (t) => {
  const app = await voicePreviewApp(t), d = app.d;
  d.querySelector('#sc-mic-devices').click(); await settle();
  d.querySelector('#voice-fx-toggle').click();
  for (const id of ['esquilo', 'gigante', 'radio', 'telefone', 'megafone', 'banheiro', 'caverna', 'alien', 'robo', 'fantasma', 'bebado', 'autotune', 'acordes', 'coral']) assert.ok(d.querySelector(`.vfx-chip[data-fx="${id}"]`), id);
  for (const id of ['monstro', 'walkie-talkie', 'robo-musical']) assert.equal(d.querySelector(`.vfx-chip[data-fx="${id}"]`), null);
  d.querySelector('.vfx-chip[data-fx="acordes"]').click(); await settle();
  const captures = app.captures.length;
  assert.equal(app.effects.at(-1).id, 'acordes');
  d.querySelector('.vfx-chip[data-fx="coral"]').click(); await settle();
  assert.equal(app.effects.at(-1).id, 'coral');
  assert.equal(app.captures.length, captures);
  assert.match(d.querySelector('.device-effect-current').textContent, /Coral/);
});

test('teste de voz no menu: ouve os efeitos, silencia a chamada e libera o microfone ao fechar', async (t) => {
  const app = await voicePreviewApp(t);
  const d = app.d;
  const mainTrack = app.captures[0].getAudioTracks()[0];
  assert.equal(mainTrack.enabled, true);
  d.querySelector('#sc-mic-devices').click(); await settle();
  const preview = d.querySelector('#voice-fx-preview');
  assert.equal(d.querySelector('#voice-fx-options').classList.contains('hidden'), true);
  assert.equal(preview.textContent, 'Ouvir minha voz');
  preview.click(); await settle();
  assert.equal(preview.textContent, 'Parar de ouvir');
  assert.equal(preview.getAttribute('aria-pressed'), 'true');
  assert.equal(mainTrack.enabled, false, 'o áudio do teste não sai pelo microfone da chamada');
  assert.equal(app.played.at(-1).srcObject, app.captures[1]);

  d.querySelector('#voice-fx-toggle').click();
  assert.equal(d.querySelector('#voice-fx-toggle').getAttribute('aria-expanded'), 'true');
  d.querySelector('.vfx-chip[data-fx="radio"]').click(); await settle();
  assert.equal(app.effects.at(-1).id, 'radio');
  assert.equal(app.captures[1].getAudioTracks()[0].readyState, 'ended');
  assert.equal(app.played.at(-1).srcObject.getAudioTracks()[0].enabled, true);
  const count = app.captures.length;
  d.querySelector('.vfx-chip[data-fx="robo"]').click(); await settle();
  assert.equal(app.effects.at(-1).id, 'robo');
  assert.match(d.querySelector('.device-effect-current').textContent, /Robô/);
  assert.equal(app.captures.length, count, 'trocar entre efeitos mantém a captura do teste');
  const processedCallTrack = app.destinations[0].getAudioTracks()[0];
  assert.equal(processedCallTrack.enabled, false);
  assert.equal(processedCallTrack.readyState, 'live');

  const monitoredAudio = app.played.at(-1), monitoredTrack = monitoredAudio.srcObject.getAudioTracks()[0];
  d.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(monitoredAudio.srcObject, null);
  assert.equal(monitoredTrack.readyState, 'ended');
  assert.equal(processedCallTrack.enabled, true, 'o microfone processado da chamada volta sem desligar o efeito');
  assert.equal(d.querySelector('#context-menu').classList.contains('hidden'), true);
  assert.equal(d.querySelector('#voice-fx-preview').getAttribute('aria-pressed'), 'false');
  assert.equal(d.querySelector('#voice-fx-test').textContent, 'Ouvir minha voz');
  d.querySelector('#sc-mic-devices').click(); await settle();
  d.querySelector('#voice-fx-toggle').click();
  d.querySelector('.vfx-chip[data-fx="none"]').click(); await settle();
  assert.equal(app.captures.at(-1).getAudioTracks()[0].enabled, true, 'o microfone volta ao estado anterior depois do teste');
});

test('painel de áudio compacto preserva dispositivos, volume e troca durante a escuta', async (t) => {
  const app = await voicePreviewApp(t, {
    output: true, storage: { micDeviceId: 'missing-mic' }, devices: [
      { kind: 'audioinput', deviceId: 'default', label: 'Padrão duplicado' },
      { kind: 'audioinput', deviceId: 'communications', label: 'Comunicações duplicado' },
      { kind: 'audioinput', deviceId: 'mic-1', label: 'Microfone USB' },
      { kind: 'audioinput', deviceId: 'mic-2', label: 'Microfone Webcam' },
      ...Array.from({ length: 7 }, (_, i) => ({ kind: 'audiooutput', deviceId: 'speaker-' + i, label: 'Saída ' + i })),
    ],
  });
  const d = app.d;
  d.querySelector('#sc-mic-devices').click(); await settle();
  const menu = d.querySelector('#context-menu');
  const mic = menu.querySelector('select[data-device="micDeviceId"]');
  const output = menu.querySelector('select[data-device="speakerDeviceId"]');
  assert.equal(menu.querySelectorAll('select').length, 2);
  assert.equal(mic.options.length, 4, 'padrão, dois microfones e o salvo desconectado');
  assert.equal(mic.selectedOptions[0].disabled, true);
  assert.equal(output.options.length, 8, 'todas as saídas continuam disponíveis sem aumentar o painel');
  const arrow = new app.w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
  mic.dispatchEvent(arrow);
  assert.equal(arrow.defaultPrevented, false, 'as setas continuam funcionando dentro do seletor');

  d.querySelector('#voice-fx-preview').click(); await settle();
  const previousAudio = app.played.at(-1);
  let resolveDevice;
  let deferDevice = true;
  app.setCapture(() => {
    if (deferDevice) { deferDevice = false; return new Promise(resolve => { resolveDevice = resolve; }); }
    const stream = new app.Stream(); app.captures.push(stream); return Promise.resolve(stream);
  });
  mic.value = 'mic-1'; mic.dispatchEvent(new app.w.Event('change', { bubbles: true })); await settle();
  assert.equal(app.captures[0].getAudioTracks()[0].enabled, false, 'a chamada continua muda enquanto o novo dispositivo abre');
  const replacement = new app.Stream(); app.captures.push(replacement); resolveDevice(replacement); await settle();
  assert.equal(previousAudio.srcObject, null);
  assert.equal(app.w.localStorage.getItem('micDeviceId'), 'mic-1');
  assert.equal(mic.value, 'mic-1');
  assert.equal(menu.classList.contains('hidden'), false);
  assert.equal(d.querySelector('#voice-fx-preview').getAttribute('aria-pressed'), 'true', 'a escuta usa o novo microfone');
  output.value = 'speaker-3'; output.dispatchEvent(new app.w.Event('change', { bubbles: true })); await settle();
  assert.equal(app.played.at(-1).sinkId, 'speaker-3');
  const volume = menu.querySelector('input[type="range"]');
  volume.value = '35'; volume.dispatchEvent(new app.w.Event('input', { bubbles: true }));
  assert.equal(app.w.localStorage.getItem('outputVolume'), '35');
  assert.equal(volume.style.getPropertyValue('--fill'), '35%');
  d.querySelector('#voice-fx-preview').click(); await settle();

  app.setCapture(async () => { throw new Error('Microfone indisponível'); });
  mic.value = 'mic-2'; mic.dispatchEvent(new app.w.Event('change', { bubbles: true })); await settle();
  assert.equal(mic.value, 'mic-1', 'falhas preservam o microfone que estava funcionando');
  assert.equal(mic.disabled, false);
});

test('teste de voz: fechar enquanto abre o microfone cancela o retorno e as configurações continuam funcionando', async (t) => {
  const app = await voicePreviewApp(t);
  const d = app.d;
  d.querySelector('#sc-mic-devices').click(); await settle();
  app.setCapture(async () => { throw new Error('Sem permissão'); });
  d.querySelector('#voice-fx-preview').click(); await settle();
  assert.equal(d.querySelector('#voice-fx-preview').textContent, 'Ouvir minha voz');
  assert.equal(d.querySelector('#voice-fx-preview').disabled, false);
  assert.equal(app.captures[0].getAudioTracks()[0].enabled, true, 'uma falha no teste não deixa a chamada muda');
  let resolveCapture;
  app.setCapture(() => new Promise(resolve => { resolveCapture = resolve; }));
  d.querySelector('#voice-fx-preview').click(); await settle();
  assert.equal(d.querySelector('#voice-fx-preview').disabled, true);
  d.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const cancelled = new app.Stream();
  resolveCapture(cancelled); await settle();
  assert.equal(cancelled.getAudioTracks()[0].readyState, 'ended');
  assert.equal(app.played.length, 0);
  assert.equal(app.captures[0].getAudioTracks()[0].enabled, true);

  app.setCapture(async () => { const stream = new app.Stream(); app.captures.push(stream); return stream; });
  d.querySelector('#sc-mic-devices').click(); await settle();
  await app.clickText('Configurações de voz');
  d.querySelector('#voice-fx-test').click(); await settle();
  assert.equal(d.querySelector('#voice-fx-test').textContent, 'Parar de ouvir');
  assert.equal(app.captures[0].getAudioTracks()[0].enabled, false);
  d.querySelector('.vfx-card[data-fx="radio"]').click(); await settle();
  assert.equal(app.effects.at(-1).id, 'radio');
  const audio = app.played.at(-1), track = audio.srcObject.getAudioTracks()[0];
  d.querySelector('#voice-fx-test').click(); await settle();
  assert.equal(audio.srcObject, null);
  assert.equal(track.readyState, 'ended');
  assert.equal(app.captures[0].getAudioTracks()[0].enabled, true);
});

test('removed character voices reset old preferences and never contact the desktop AI bridge', async (t) => {
  for (const oldPreference of ['ai', 'ai:naruto-br']) {
    let bridgeCalls = 0;
    const app = await voicePreviewApp(t, { storage: { voiceFx: oldPreference }, setup(w) {
      w.resenhexDesktop = { onPushToTalk() {}, setPushToTalk() {}, voiceAi: {
        status: () => { bridgeCalls++; throw new Error('Removed engine must not start'); },
        onState: () => { bridgeCalls++; },
      } };
    } });
    assert.equal(app.w.localStorage.getItem('voiceFx'), 'none');
    assert.equal(app.w.VoiceAI, undefined);
    assert.equal(app.effects.length, 0, 'old AI preference enters the call with normal voice');
    app.d.querySelector('#btn-settings').click(); await settle();
    const grid = app.d.querySelector('#voice-fx-grid');
    assert.equal(grid.children.length, 15, 'fourteen standard voices plus off');
    assert.equal(grid.querySelector('[data-fx="none"]').getAttribute('aria-checked'), 'true');
    assert.equal(grid.querySelector('[data-fx="ai"], [data-fx^="ai:"]'), null);
    assert.equal(app.d.querySelector('#voice-ai-panel'), null);
    app.d.querySelector('#settings-close').click(); await settle();
    app.d.querySelector('#sc-mic-devices').click(); await settle();
    assert.equal(app.d.querySelector('.vfx-chip[data-fx="ai"], .vfx-chip[data-fx^="ai:"]'), null);
    assert.equal(bridgeCalls, 0, 'even an older installed desktop bridge remains unused');
  }
});

test('standard voice effects preserve mute during local preview and effect changes', async (t) => {
  const app = await voicePreviewApp(t, { storage: { voiceFx: 'robo' } });
  const effect = app.effects[0], track = app.destinations[0].getAudioTracks()[0];
  assert.equal(effect.id, 'robo'); assert.equal(effect.blocked, false); assert.equal(track.enabled, true);
  app.d.querySelector('#sc-mic').click(); await settle();
  assert.equal(effect.blocked, true); assert.equal(track.enabled, false);
  app.d.querySelector('#btn-settings').click(); await settle();
  app.d.querySelector('#voice-fx-test').click(); await settle();
  assert.equal(app.effects.at(-1).id, 'robo'); assert.equal(app.effects.at(-1).blocked, false);
  assert.equal(effect.blocked, true); assert.equal(track.enabled, false);
  app.d.querySelector('.vfx-card[data-fx="coral"]').click(); await settle();
  assert.equal(app.effects.at(-1).id, 'coral');
  app.d.querySelector('#voice-fx-test').click(); await settle();
  assert.equal(app.effects.at(-1).destroyed, true);
  assert.equal(track.enabled, false); assert.equal(effect.blocked, true);
  app.d.querySelector('#sc-mic').click(); await settle();
  assert.equal(track.enabled, true); assert.equal(effect.blocked, false);
});

test('CLIPAR: "Pode clipar meu áudio" começa ligado, vai no estado de voz e desligar avisa a chamada', async (t) => {
  const app = await voicePreviewApp(t);
  const states = () => app.events.filter((e) => e.event === 'voice:state').map((e) => e.payload);
  assert.ok(states().length, 'mandou o estado de voz');
  assert.equal(states().at(-1).allowClips, true);
  assert.equal(app.d.querySelector('#sc-clip').classList.contains('hidden'), false, 'botão claquete na barra da chamada');
  assert.equal(app.d.querySelector('#sc-screen').nextElementSibling.id, 'sc-clip', 'logo depois de compartilhar tela');
  assert.ok(app.events.some((e) => e.event === 'clip:list'), 'pede os clipes da chamada ao entrar');
  app.d.querySelector('#btn-settings').click(); await settle();
  const toggle = app.d.querySelector('#allow-clips');
  assert.ok(toggle.closest('#page-voice'), 'fica em Voz e vídeo');
  assert.equal(toggle.closest('.mouse-only'), null, 'aparece também no celular');
  assert.equal(toggle.checked, true);
  toggle.checked = false; toggle.dispatchEvent(new app.w.Event('change', { bubbles: true })); await settle();
  app.d.querySelector('#settings-save').click(); await settle();
  assert.equal(states().at(-1).allowClips, false);
  assert.equal(app.w.localStorage.getItem('allowClips'), '0');
  // Sem chamada, o botão some.
  app.d.querySelector('#sc-leave').click(); await settle();
  assert.equal(app.d.querySelector('#sc-clip').classList.contains('hidden'), true);
});

test('standard voice effects preserve push-to-talk and mute when changing microphone', async (t) => {
  const app = await voicePreviewApp(t, { storage: { voiceFx: 'robo', ptt: JSON.stringify({ enabled: true, code: 'Backquote', label: '`' }) } });
  const effect = app.effects[0], track = app.destinations[0].getAudioTracks()[0];
  assert.equal(effect.blocked, true); assert.equal(track.enabled, false);
  app.d.dispatchEvent(new app.w.KeyboardEvent('keydown', { code: 'Backquote', bubbles: true })); await settle();
  assert.equal(effect.blocked, false); assert.equal(track.enabled, true);
  app.d.dispatchEvent(new app.w.KeyboardEvent('keyup', { code: 'Backquote', bubbles: true })); await settle();
  assert.equal(effect.blocked, true); assert.equal(track.enabled, false);
  app.d.querySelector('#sc-mic').click();
  app.d.querySelector('#sc-mic-devices').click(); await settle();
  const mic = app.d.querySelector('select[data-device="micDeviceId"]');
  mic.value = ''; mic.dispatchEvent(new app.w.Event('change', { bubbles: true })); await settle();
  assert.equal(app.effects.at(-1).blocked, true); assert.equal(app.destinations.at(-1).getAudioTracks()[0].enabled, false);
});

// Entrada na chamada com o microfone (ou o navegador) dando problema. `mic` faz o papel do getUserMedia e
// `passTime` faz passar os segundos de espera que a página marcou, sem esperar de verdade.
async function joinWithMic(t, mic, options = {}) {
  const pcs = [], waits = new Map();
  const app = await voicePreviewApp(t, { ...options, reply: { 'voice:join': () => ({ peers: options.peers || ['peer-b'] }), 'voice:media': () => ({ transport: 'p2p' }) },
    setup(w) {
      const later = w.setTimeout.bind(w), cancel = w.clearTimeout.bind(w);
      w.setTimeout = (run, ms, ...args) => { const id = later(run, ms, ...args); if (ms >= 1000) waits.set(id, run); return id; };
      w.clearTimeout = (id) => { waits.delete(id); cancel(id); };
      w.navigator.mediaDevices.getUserMedia = () => mic(w);
      w.RTCPeerConnection = class {
        constructor() { this.signalingState = 'stable'; this.connectionState = 'new'; this.senders = []; pcs.push(this); }
        addTrack(track) { const sender = { track, getParameters: () => ({ encodings: [{}] }), async setParameters() {}, async replaceTrack(next) { this.track = next; } }; this.senders.push(sender); return sender; }
        getTransceivers() { return []; } getSenders() { return this.senders; } getReceivers() { return []; }
        async setLocalDescription() { this.localDescription = { type: 'offer', sdp: 'local' }; } async getStats() { return new Map(); }
        close() { this.signalingState = 'closed'; } restartIce() {}
      };
      options.setup?.(w);
    } });
  const toast = () => { const node = app.d.querySelector('#toast'); return node.classList.contains('hidden') ? '' : node.textContent; };
  return { ...app, pcs, toast, sent: () => pcs.at(-1)?.senders[0]?.track,
    joined: () => app.events.filter((e) => e.event === 'voice:join').length - app.events.filter((e) => e.event === 'voice:leave').length > 0,
    async passTime() { const due = [...waits.values()]; waits.clear(); for (const run of due) run(); await settle(); } };
}

test('microfone que o navegador não responde: a pessoa entra ouvindo e a voz entra quando ele abre', async (t) => {
  let allow;
  const app = await joinWithMic(t, () => new Promise((resolve) => { allow = resolve; }));
  assert.equal(app.pcs.length, 0, 'quem responde rápido ao pedido entra já com a voz');
  await app.passTime();
  assert.equal(app.joined(), true, 'a chamada não espera o microfone para sempre');
  assert.equal(app.pcs.length, 1, 'conecta com quem já estava na sala');
  assert.match(app.toast(), /microfone/i);

  const mic = new app.Stream(); allow(mic); await settle();
  assert.equal(app.sent(), mic.getAudioTracks()[0], 'a voz passa a sair sem entrar de novo');
  assert.equal(mic.getAudioTracks()[0].enabled, true);
  assert.equal(app.events.filter((e) => e.event === 'voice:join').length, 1);
});

test('microfone que abre depois de a pessoa sair da chamada é desligado', async (t) => {
  let allow;
  const app = await joinWithMic(t, () => new Promise((resolve) => { allow = resolve; }));
  await app.passTime();
  app.d.querySelector('#btn-leave').click(); await settle();
  const mic = new app.Stream(); allow(mic); await settle();
  assert.equal(mic.getAudioTracks()[0].readyState, 'ended');
});

test('navegador que recusa o microfone no processamento de 48 kHz: a voz vai direto, sem travar a entrada', async (t) => {
  let mic;
  const app = await joinWithMic(t, async (w) => (mic = new w.MediaStream()), { storage: { noiseMode: 'ai' }, setup(w) {
    // Como o Firefox com o som do sistema em 44,1 kHz: cada contexto só aceita trilhas na taxa dele.
    const Original = w.AudioContext;
    w.AudioContext = class extends Original {
      constructor(options) { super(options); this.sampleRate = options?.sampleRate || 44100; }
      createMediaStreamSource(stream) {
        if (this.sampleRate !== 44100) throw new w.DOMException('Connecting AudioNodes from AudioContexts with different sample-rate is currently not supported.', 'NotSupportedError');
        return super.createMediaStreamSource(stream);
      }
    };
  } });
  assert.equal(app.joined(), true);
  assert.equal(app.sent(), mic.getAudioTracks()[0]);
  assert.match(app.toast(), /supressão de ruído/i);
});

test('entrada que falha no navegador avisa e tira a pessoa da sala, em vez de deixar muda e surda', async (t) => {
  const app = await joinWithMic(t, async (w) => new w.MediaStream(), { setup(w) {
    w.RTCPeerConnection = class { constructor() { throw new w.DOMException('WebRTC desligado', 'InvalidStateError'); } };
  } });
  assert.equal(app.joined(), false);
  assert.match(app.toast(), /chamada/i);
});

test('trocar o efeito enquanto o microfone não abre: o pedido negado não deixa a voz com o efeito errado', async (t) => {
  const asks = [];
  const app = await joinWithMic(t, () => new Promise((resolve, reject) => { asks.push({ resolve, reject }); }));
  await app.passTime();
  app.d.querySelector('#sc-mic-devices').click(); await settle();
  app.d.querySelector('#voice-fx-toggle').click();
  app.d.querySelector('.vfx-chip[data-fx="robo"]').click(); await settle();
  assert.equal(asks.length, 2, 'a troca pede o microfone de novo');
  const mic = new app.Stream(); asks[0].resolve(mic); await settle();
  asks[1].reject(new app.w.DOMException('negado', 'NotAllowedError')); await settle();
  assert.equal(app.w.localStorage.getItem('voiceFx'), 'none', 'a troca não aconteceu');
  assert.equal(app.sent(), mic.getAudioTracks()[0], 'o microfone que abriu entra na chamada, sem o efeito');
  assert.equal(mic.getAudioTracks()[0].enabled, true);
});

test('sem microfone, o botão mostra e o clique pede de novo, sem deixar a pessoa muda', async (t) => {
  let deny = true, mic;
  const app = await joinWithMic(t, async (w) => { if (deny) throw new w.DOMException('negado', 'NotAllowedError'); return (mic = new w.MediaStream()); });
  const buttons = ['#btn-mute', '#sc-mic'].map((id) => app.d.querySelector(id));
  for (const button of buttons) { assert.equal(button.classList.contains('off'), true); assert.match(button.dataset.tip, /Sem microfone/); }
  buttons[0].click(); await settle();
  assert.match(app.toast(), /microfone/i, 'negado de novo: avisa');
  assert.equal(buttons[0].classList.contains('off'), true);
  deny = false; buttons[1].click(); await settle();
  assert.equal(app.sent(), mic.getAudioTracks()[0]);
  assert.equal(mic.getAudioTracks()[0].enabled, true);
  for (const button of buttons) { assert.equal(button.classList.contains('off'), false); assert.equal(button.dataset.tip, 'Silenciar'); }
});

test('microfone negado depois de a pessoa sair não mostra aviso de chamada', async (t) => {
  let deny;
  const app = await joinWithMic(t, () => new Promise((resolve, reject) => { deny = reject; }));
  await app.passTime();
  app.d.querySelector('#btn-leave').click(); await settle();
  app.d.querySelector('#toast').classList.add('hidden');
  deny(new app.w.DOMException('negado', 'NotAllowedError')); await settle();
  assert.equal(app.toast(), '');
});

test('som da chamada bloqueado pelo navegador: avisa e o próximo clique liga', async (t) => {
  let blocked = true; const playing = [];
  const app = await joinWithMic(t, async (w) => new w.MediaStream());
  app.w.HTMLMediaElement.prototype.play = async function () { if (blocked) throw new app.w.DOMException('bloqueado', 'NotAllowedError'); playing.push(this.srcObject); };
  const voice = new app.Stream();
  app.pcs[0].ontrack({ track: voice.getAudioTracks()[0], streams: [voice] }); await settle();
  assert.match(app.toast(), /som/i);
  blocked = false;
  app.d.body.click(); await settle();
  assert.deepEqual(playing, [voice]);
});

test('medidor de voz que falha não derruba a chamada', async (t) => {
  const app = await joinWithMic(t, async (w) => new w.MediaStream(), { setup(w) {
    w.AudioContext.prototype.createMediaStreamSource = () => { throw new w.DOMException('taxas diferentes', 'NotSupportedError'); };
  } });
  assert.equal(app.joined(), true);
  assert.equal(app.pcs.length, 1);
});

test('navegador sem WebRTC avisa na entrada, mesmo com a sala vazia', async (t) => {
  const app = await joinWithMic(t, async (w) => new w.MediaStream(), { peers: [], setup(w) { delete w.RTCPeerConnection; } });
  assert.equal(app.joined(), false);
  assert.match(app.toast(), /navegador/i);
});

test('pedido do microfone ignorado não prende a voz: nem nesta chamada, nem na seguinte', async (t) => {
  const asks = [];
  const app = await joinWithMic(t, () => new Promise((resolve, reject) => { asks.push({ resolve, reject }); }));
  await app.passTime();
  const button = app.d.querySelector('#btn-mute');
  button.click(); await settle();
  button.click(); await settle();
  assert.equal(asks.length, 3, 'cada clique pede de novo: é o que traz de volta a janelinha escondida');
  const first = new app.Stream(); asks[0].resolve(first); await settle();
  assert.equal(app.sent(), first.getAudioTracks()[0], 'o primeiro que abre entra, mesmo com os outros sem resposta');
  const spare = new app.Stream(); asks[1].resolve(spare); await settle();
  assert.equal(spare.getAudioTracks()[0].readyState, 'ended', 'o que sobra é desligado');
  assert.equal(app.sent(), first.getAudioTracks()[0]);

  app.d.querySelector('#btn-leave').click(); await settle();
  app.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();
  await app.passTime();
  button.click(); await settle();
  app.d.querySelector('#btn-leave').click(); await settle();
  app.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();
  await app.passTime();
  const last = new app.Stream(); asks.at(-1).resolve(last); await settle();
  assert.equal(app.sent(), last.getAudioTracks()[0], 'um pedido esquecido na chamada anterior não segura a voz desta');
  assert.equal(first.getAudioTracks()[0].readyState, 'ended');
});

test('trocar o efeito sem responder ao pedido do microfone desiste sozinho e avisa', async (t) => {
  const asks = [];
  const app = await joinWithMic(t, () => new Promise((resolve) => { asks.push(resolve); }));
  await app.passTime();
  app.d.querySelector('#sc-mic-devices').click(); await settle();
  app.d.querySelector('#voice-fx-toggle').click();
  app.d.querySelector('.vfx-chip[data-fx="robo"]').click(); await settle();
  await app.passTime();
  assert.match(app.toast(), /trocar o efeito/i);
  assert.equal(app.w.localStorage.getItem('voiceFx'), 'none');
  const tardy = new app.Stream(); asks[1](tardy); await settle();
  assert.equal(tardy.getAudioTracks()[0].readyState, 'ended', 'a resposta tardia não deixa um microfone ligado à toa');
  const mic = new app.Stream(); asks[0](mic); await settle();
  assert.equal(app.sent(), mic.getAudioTracks()[0], 'o pedido da entrada continua valendo');
});

test('trocar o efeito com internet lenta: o microfone já abriu, então a troca espera o preparo', async (t) => {
  let ready;
  const app = await joinWithMic(t, async (w) => new w.MediaStream(), { effectReady: new Promise((resolve) => { ready = resolve; }) });
  app.d.querySelector('#sc-mic-devices').click(); await settle();
  app.d.querySelector('#voice-fx-toggle').click();
  app.d.querySelector('.vfx-chip[data-fx="robo"]').click(); await settle();
  await app.passTime();
  assert.doesNotMatch(app.toast(), /Não foi possível/);
  ready(); await settle();
  assert.equal(app.sent(), app.destinations.at(-1).getAudioTracks()[0]);
  assert.equal(app.w.localStorage.getItem('voiceFx'), 'robo');
});

test('efeito trocado com o microfone atrasado: o efeito escolhido entra por cima da voz que já saía', async (t) => {
  const asks = [];
  const app = await joinWithMic(t, () => new Promise((resolve) => { asks.push(resolve); }));
  await app.passTime();
  app.d.querySelector('#sc-mic-devices').click(); await settle();
  app.d.querySelector('#voice-fx-toggle').click();
  app.d.querySelector('.vfx-chip[data-fx="robo"]').click(); await settle();
  const mic = new app.Stream(); asks[0](mic); await settle();
  assert.equal(app.sent(), mic.getAudioTracks()[0]);
  asks[1](new app.Stream()); await settle();
  assert.equal(app.sent(), app.destinations.at(-1).getAudioTracks()[0], 'a voz passa pelo efeito');
  assert.equal(app.w.localStorage.getItem('voiceFx'), 'robo');
  assert.equal(mic.getAudioTracks()[0].readyState, 'ended');
});

test('microfone que sumiu no meio da chamada: o botão mostra e o clique pede de novo', async (t) => {
  let answer; const every = [];
  const app = await joinWithMic(t, (w) => answer(w), { setup(w) {
    answer = async () => new w.MediaStream();
    const original = w.setInterval.bind(w);
    w.setInterval = (run, ms, ...args) => { if (ms === 1000) every.push(run); return original(run, ms, ...args); };
  } });
  const button = app.d.querySelector('#btn-mute');
  assert.equal(button.classList.contains('off'), false);
  answer = async (w) => { throw new w.DOMException('sumiu', 'NotFoundError'); };
  app.sent().stop();
  for (const run of every) run(); await settle();
  assert.equal(button.classList.contains('off'), true);
  assert.match(button.dataset.tip, /Sem microfone/);
  const back = new app.Stream(); answer = async () => back;
  button.click(); await settle();
  assert.equal(app.sent(), back.getAudioTracks()[0]);
  assert.equal(button.classList.contains('off'), false);
});

test('preparo da voz demorado, com o microfone já aberto, não manda conferir a permissão', async (t) => {
  let ready;
  const app = await joinWithMic(t, async (w) => new w.MediaStream(), { storage: { voiceFx: 'robo' }, effectReady: new Promise((resolve) => { ready = resolve; }) });
  await app.passTime();
  assert.equal(app.joined(), true);
  assert.match(app.toast(), /preparando/i);
  assert.doesNotMatch(app.toast(), /permissão/i);
  ready(); await settle();
  assert.equal(app.sent(), app.destinations.at(-1).getAudioTracks()[0]);
});

test('silenciado e sem microfone: um clique só ativa e pede o microfone', async (t) => {
  let deny = true, mic;
  const app = await joinWithMic(t, async (w) => { if (deny) throw new w.DOMException('negado', 'NotAllowedError'); return (mic = new w.MediaStream()); }, { storage: { selfMuted: 'true' } });
  const button = app.d.querySelector('#btn-mute');
  if (!app.events.some((e) => e.event === 'voice:join' && e.payload.muted)) assert.fail('o teste precisa entrar silenciado');
  deny = false; button.click(); await settle();
  assert.equal(app.sent(), mic?.getAudioTracks()[0]);
  assert.equal(mic.getAudioTracks()[0].enabled, true);
  assert.equal(button.classList.contains('off'), false);
});

test('medidor que falha na troca do microfone não vira aviso falso nem deixa cópia ligada', async (t) => {
  let allow; const copies = [];
  const app = await joinWithMic(t, () => new Promise((resolve) => { allow = resolve; }), { setup(w) {
    w.AudioContext.prototype.createMediaStreamSource = () => { throw new w.DOMException('taxas diferentes', 'NotSupportedError'); };
  } });
  await app.passTime();
  const mic = new app.Stream(), track = mic.getAudioTracks()[0], clone = track.clone;
  track.clone = () => { const copy = clone(); copies.push(copy); return copy; };
  allow(mic); await settle();
  assert.equal(app.sent(), track);
  assert.doesNotMatch(app.toast(), /não entrou/);
  assert.deepEqual(copies.filter((copy) => copy.readyState === 'live'), []);
});

test('transmissões simultâneas usam grade, alternam destaque e preservam os players', async (t) => {
  const app = await ui(t, false, {
    storage: { noiseMode: 'off' }, reply: { 'voice:join': () => ({ peers: [] }) },
    setup(w) {
      Object.defineProperty(w.navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) } });
    },
  });
  await app.register();
  app.w.Sounds.play = () => {};
  const s = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]);
  s.categories.push({ id: 'voice', name: 'Voz' });
  s.channels.push({ id: 'room-1', name: 'Sala 1', type: 'voice', categoryId: 'voice', allowedRoles: [] });
  s.members.push({ ...person, id: 'b'.repeat(16), name: 'Bruno' }, { ...person, id: 'c'.repeat(16), name: 'Clara' });
  s.voice = s.members.map((m, i) => ({ accountId: m.id, sid: i ? 'remote-' + i : 'ui-socket', channel: 'room-1', sharing: i > 0 }));
  s.voice[1].voiceFx = 'robo';
  app.setSnapshot(s); await settle();
  app.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();
  const stage = app.d.querySelector('#stage');
  const primary = app.d.querySelector('#stage-primary');
  const strip = app.d.querySelector('#stage-strip');
  const first = primary.querySelector('[data-key="screen-remote-1"]');
  const second = primary.querySelector('[data-key="screen-remote-2"]');
  const video = first.querySelector('video');
  assert.equal(stage.dataset.layout, 'streams');
  assert.equal(primary.querySelectorAll('.screen').length, 2);
  assert.equal(stage.querySelectorAll('.focus').length, 0);
  assert.equal(strip.querySelectorAll('.tile').length, 3);
  const participant = stage.querySelector('[data-key="user-remote-1"]');
  assert.equal(participant.querySelector('.label .voice-fx-indicator'), null, 'o nome fica livre do indicador');
  assert.equal(participant.querySelector('.tile-badges .voice-fx-indicator'), null, 'o efeito fica fora dos selos à esquerda');
  assert.equal(participant.querySelector('.tile-fx .voice-fx-indicator').dataset.tip, 'Efeito de voz: Robô');
  assert.equal(app.d.querySelector('.voice-user .voice-fx-indicator'), null, 'a lista lateral não mostra o efeito');
  assert.equal(app.d.querySelector('#stage-summary').textContent, '2 transmissões');
  first.click();
  assert.equal(stage.dataset.layout, 'focus');
  assert.equal(primary.children.length, 1);
  assert.equal(primary.firstElementChild, first);
  assert.equal(second.parentElement, strip);
  second.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(primary.firstElementChild, second);
  assert.equal(stage.querySelectorAll('.focus').length, 1);
  app.d.querySelector('#stage-grid').click();
  assert.equal(stage.dataset.layout, 'streams');
  assert.equal(primary.firstElementChild, first, 'a grade mantém a ordem dos participantes');
  assert.equal(first.querySelector('video'), video, 'trocar o layout reutiliza o player');
  app.d.querySelector('#stage-focus').click();
  assert.equal(primary.firstElementChild, first);
  s.voice[1].sharing = false;
  s.voice[1].voiceFx = 'caverna';
  app.setSnapshot(s); await settle();
  assert.equal(participant.querySelector('.tile-fx .voice-fx-indicator').dataset.tip, 'Efeito de voz: Caverna', 'o detalhe acompanha a troca do efeito');
  assert.equal(stage.querySelector('[data-key="screen-remote-1"]'), null);
  assert.equal(primary.firstElementChild, second, 'quando a tela destacada encerra, destaca a restante');
  app.d.querySelector('#stage-grid').click();
  assert.equal(stage.dataset.layout, 'streams', 'a grade também funciona com uma tela');
  s.voice[2].sharing = false;
  s.voice[1].voiceFx = 'none';
  app.setSnapshot(s); await settle();
  assert.equal(participant.querySelector('.voice-fx-indicator'), null);
  assert.equal(participant.classList.contains('voice-fx-active'), false);
  assert.equal(app.d.querySelector('.voice-user .voice-fx-indicator'), null, 'o indicador some ao desligar o efeito');
  assert.equal(stage.dataset.layout, 'people');
  assert.equal(app.d.querySelector('#stage-toolbar').classList.contains('hidden'), true);
  assert.equal(primary.querySelectorAll('.tile').length, 3);
  assert.equal(app.events.filter((e) => e.event === 'screen:watch').length, 0, 'o layout não altera as assinaturas de vídeo');
});

// ---------- controles da transmissão por cima da imagem (stream-hud.js) ----------
async function hudApp(t, options = {}) {
  const shared = [];
  const app = await joinWithMic(t, async (w) => new w.MediaStream(), { mouse: true, peers: ['remote-1'], ...options, setup(w) {
    w.navigator.mediaDevices.getDisplayMedia = async () => { const screen = app0.screen(); shared.push(screen); return screen; };
    options.setup?.(w);
  } });
  const app0 = { screen(audio = true) {
    const video = { kind: 'video', id: 'screen-video-' + Math.random(), readyState: 'live', enabled: true, muted: false, stop() { this.readyState = 'ended'; }, getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }), async applyConstraints() {}, addEventListener() {} };
    const sound = { kind: 'audio', id: 'screen-audio-' + Math.random(), readyState: 'live', enabled: true, muted: false, stop() { this.readyState = 'ended'; }, clone() { return { ...this }; }, getSettings: () => ({}), addEventListener() {} };
    const tracks = audio ? [video, sound] : [video];
    return { id: 'screen-stream-' + Math.random(), getTracks: () => tracks, getVideoTracks: () => tracks.filter((x) => x.kind === 'video'), getAudioTracks: () => tracks.filter((x) => x.kind === 'audio'), removeTrack() {}, addTrack() {} };
  } };
  const s = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]);
  s.myPerms.push('SPEAK');
  s.categories.push({ id: 'voice', name: 'Voz' });
  s.channels.push({ id: 'room-1', name: 'Sala 1', type: 'voice', categoryId: 'voice', allowedRoles: [] });
  s.members.push({ ...person, id: 'b'.repeat(16), name: 'Bruno' }, { ...person, id: 'c'.repeat(16), name: 'Clara' });
  s.voice = s.members.map((m, i) => ({ accountId: m.id, sid: i ? 'remote-' + i : 'ui-socket', channel: 'room-1', sharing: false, viewers: [] }));
  const show = async () => { app.setSnapshot(s); await settle(); };
  await show();
  const $ = (selector) => app.d.querySelector(selector);
  return { ...app, s, show, shared, screen: app0.screen, $, asked: (event) => app.events.filter((e) => e.event === event).map((e) => e.payload), named: (text) => [...app.d.querySelectorAll('.hl-painel button, .hl-ilha button')].find((b) => (b.getAttribute('aria-label') || b.textContent).trim() === text) };
}

test('assistir: o convite abre a tela, e a cápsula mostra tempo, plateia e ajustes', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  s.voice[1].sharing = true; s.voice[1].sharedAt = Date.now() - 65_000; s.voice[1].viewers = ['remote-2'];
  await app.show();
  const tile = $('[data-key="screen-remote-1"]');
  assert.match(tile.querySelector('.hl-convite').textContent, /Bruno está ao vivo/);
  assert.equal(tile.querySelector('.hl-convite .hl-quem').dataset.tip, 'Clara', 'o convite diz quem já está vendo');
  assert.equal(tile.querySelector('.hl-ilha'), null, 'sem imagem não há cápsula');
  assert.equal($('#stage-toolbar').classList.contains('hidden'), true, 'com o mouse, a grade fica na cápsula');
  // Clicar em qualquer parte da imagem parada abre a transmissão, sem mexer no destaque.
  tile.querySelector('.watch-overlay').click(); await settle();
  assert.deepEqual(app.asked('screen:watch').map(({ target, watching }) => ({ target, watching })), [{ target: 'remote-1', watching: true }]);
  assert.equal($('#stage').dataset.layout, 'focus');
  s.voice[1].viewers = ['ui-socket', 'remote-2'];
  await app.show();
  assert.match(tile.querySelector('.hl-convite').textContent, /Abrindo/);
  const screen = app.screen();
  app.pcs[0].ontrack({ track: screen.getVideoTracks()[0], streams: [screen] }); await settle();
  const island = tile.querySelector('.hl-ilha');
  assert.ok(island, 'com a imagem chegando, aparece a cápsula');
  assert.match(island.querySelector('time').textContent, /^01:0\d$/);
  assert.equal(island.querySelector('.hl-dono b').textContent, 'Bruno');
  assert.equal(island.querySelector('.hl-quem').dataset.tip, 'Clara e você');
  // A plateia: quem vê fica aceso; quem transmite não é plateia.
  assert.equal($('#stage-strip [data-key="user-remote-2"]').classList.contains('assiste'), true);
  assert.equal($('#stage-strip [data-key="user-ui-socket"]').classList.contains('assiste'), true);
  assert.equal($('#stage-strip [data-key="user-remote-1"]').classList.contains('no-palco'), true);
  // Clicar na cápsula não é clicar na tela.
  island.click();
  assert.equal($('#stage').dataset.layout, 'focus');
  app.named('Ajustes da transmissão').click(); await settle();
  assert.ok($('.hl-painel'), 'a engrenagem abre os ajustes');
  $('.hl-painel [data-preset="economy"]').click(); await settle();
  assert.equal($('.hl-painel [data-preset="economy"]').getAttribute('aria-checked'), 'true');
  $('.hl-painel .ds-switch').click(); await settle();
  assert.equal(app.w.localStorage.getItem('streamMuted'), JSON.stringify(['b'.repeat(16)]), 'silencia só para mim');
  assert.ok(island.querySelector('.hl-semsom'), 'a cápsula mostra que está sem som');
  app.d.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal($('.hl-painel:not(.leaving)'), null, 'Esc fecha o menu');
  assert.ok(app.d.activeElement.closest('.hl-ilha'), 'o foco volta para a engrenagem');
  app.named('Parar de assistir').click(); await settle();
  assert.deepEqual({ ...app.asked('screen:watch').at(-1) }, { target: 'remote-1', watching: false });
});

test('transmitir: escolher a qualidade já começa, a cápsula chama a galera, avisa quem chegou e para', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  $('#sc-screen').click(); await settle();
  assert.match($('.hl-painel').textContent, /Compartilhar tela/);
  assert.deepEqual([...app.d.querySelectorAll('.hl-painel .hp-perfil b')].map((b) => b.textContent), ['Movimento', 'Nitidez', 'Economia', 'Automática']);
  $('.hl-painel [data-preset="p1080_60"]').click(); await settle();
  assert.equal(app.shared.length, 1);
  assert.equal($('.hl-painel:not(.leaving)'), null);
  assert.equal(app.asked('voice:state').at(-1).sharing, true);
  assert.ok(app.asked('voice:state').at(-1).sharedFor >= 0, 'vai junto há quanto tempo está no ar, para o relógio não zerar numa reconexão');
  s.voice[0].sharing = true; s.voice[0].sharedAt = Date.now();
  await app.show();
  const island = $('[data-key="screen-ui-socket"] .hl-ilha');
  assert.match(island.textContent, /Ao vivo/);
  assert.match(island.querySelector('.hl-texto').textContent, /^Movimento · 1080p \/ 60$/);
  // Ninguém assistindo: um botão chama quem está na sala.
  const call = [...island.querySelectorAll('button')].find((b) => b.textContent === 'Chamar a galera');
  call.click(); await settle();
  assert.equal(app.asked('screen:call').length, 1);
  assert.match(island.textContent, /Galera avisada/);
  s.voice[0].viewers = ['remote-1'];
  await app.show();
  assert.match(island.textContent, /Bruno está assistindo/);
  await app.passTime();
  assert.equal(island.querySelector('.hl-quem').dataset.tip, 'Bruno');
  assert.doesNotMatch(island.textContent, /Galera avisada|Chamar a galera/);
  // Silenciar o som da minha transmissão, pelos ajustes.
  app.named('Ajustes da transmissão').click(); await settle();
  assert.match($('.hl-painel').textContent, /Quem assiste está ouvindo/);
  $('.hl-painel .ds-switch').click(); await settle();
  assert.match($('.hl-painel').textContent, /Ninguém está ouvindo/);
  assert.equal(app.shared[0].getAudioTracks()[0].enabled, false);
  app.named('Parar').click(); await settle();
  assert.equal(app.asked('voice:state').at(-1).sharing, false);
  assert.equal(app.shared[0].getVideoTracks()[0].readyState, 'ended');
});

test('a cápsula fica guardada na ilha pequena: passar o mouse, dar zoom e arrastar não a chamam', async (t) => {
  const app = await hudApp(t), { s, $, w } = app;
  Object.assign(s.voice[1], { sharing: true, viewers: ['ui-socket'], sharedAt: Date.now() });
  await app.show();
  const screen = app.screen();
  app.pcs[0].ontrack({ track: screen.getVideoTracks()[0], streams: [screen] }); await settle();
  const tile = $('[data-key="screen-remote-1"]'), video = tile.querySelector('video'), island = tile.querySelector('.hl-ilha');
  const box = (left, top, width, height) => () => ({ left, top, width, height, right: left + width, bottom: top + height });
  tile.getBoundingClientRect = box(100, 100, 1000, 560); island.getBoundingClientRect = box(450, 112, 300, 50);
  const small = tile.querySelector('.hl-aba'); small.getBoundingClientRect = box(575, 110, 50, 30);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const move = (x, y, more = {}) => video.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, ...more }));
  const out = () => tile.classList.contains('hl-some'), open = () => tile.classList.contains('hl-perto');
  assert.ok(tile.classList.contains('hl-aberta'), 'no começo ela se apresenta sozinha');
  for (let i = 0; i < 3; i++) await app.passTime();
  assert.equal(out(), true, 'e depois vira a ilha pequena');
  assert.ok(small.querySelector('i') && small.querySelector('svg'), 'com o ponto de ao vivo e a engrenagem');
  assert.equal(small.textContent, 'Ajustes', 'e a palavra, que aparece de perto');

  move(600, 400); move(300, 250); await wait(250);
  assert.equal(out(), true, 'mexer o mouse na imagem não a chama');
  move(600, 125); move(600, 300); await wait(250);
  assert.equal(out(), true, 'nem passar pela ilha a caminho de outro lugar');
  move(600, 190); await wait(250);
  assert.equal(out(), true, 'nem parar perto dela');
  assert.ok(Number(tile.querySelector('.hl-traco').style.getPropertyValue('--perto')) > .5, 'mas ela mostra a palavra');
  move(600, 125, { buttons: 1 }); await wait(250);
  assert.equal(out(), true, 'nem arrastar a imagem até lá');
  move(600, 300);
  video.dispatchEvent(new w.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: 600, clientY: 125 }));
  move(600, 126); await wait(250);
  assert.equal(out(), true, 'nem dar zoom perto dele');
  await wait(400);
  tile.classList.remove('sz-awake');
  tile.dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientX: 500, clientY: 300 }));
  assert.equal(tile.classList.contains('sz-awake'), false, 'a barra de zoom também não volta só de mexer');

  move(600, 300); move(600, 125); await wait(250);
  assert.deepEqual([out(), open()], [false, true], 'parar nela abre a cápsula');
  await app.passTime();
  assert.deepEqual([out(), open()], [false, true], 'com o mouse parado em cima, sem mexer, continua aberta');
  // Quem foi direto clicar na engrenagem encontra a cápsula já aberta: o clique vale para os Ajustes, não para o botão que caiu ali.
  const menu = () => app.d.querySelector('.hl-painel:not(.leaving)');
  const press = (node) => node.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 600, clientY: 125 }));
  press(island.querySelector('[data-k="grade"]')); await settle();
  assert.deepEqual([!!menu(), $('#stage').dataset.layout], [true, 'focus'], 'clicar logo em seguida abre os Ajustes');
  app.d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
  assert.equal(!!menu(), false);
  move(560, 140); await wait(900);
  assert.equal(open(), true, 'com o mouse nela, continua aberta');
  move(600, 400); await wait(900);
  assert.deepEqual([out(), open()], [true, false], 'ao sair, ela volta para a ilha pequena');
  assert.equal(tile.querySelector('.hl-traco').style.getPropertyValue('--perto'), '0.00', 'que volta ao tamanho dele');
  tile.querySelector('.hl-traco').click();
  assert.deepEqual([open(), !!menu()], [true, true], 'clicar nela abre a cápsula e já os Ajustes');
  assert.equal($('#stage').dataset.layout, 'focus');
});

test('a ilha pequena mostra a definição e o fps que estão chegando, e acompanha quando mudam', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  Object.assign(s.voice[1], { sharing: true, viewers: ['ui-socket'], sharedAt: Date.now() });
  await app.show();
  const screen = app.screen(), track = screen.getVideoTracks()[0];
  app.pcs[0].ontrack({ track, streams: [screen] }); await settle();
  const small = $('[data-key="screen-remote-1"] .hl-aba'), shown = () => [...small.querySelectorAll('.hl-mede span')].map((node) => node.textContent);
  assert.deepEqual(shown(), ['', ''], 'antes de medir ela não inventa número');
  let at = 1000;
  const measure = async (frameWidth, frameHeight, framesPerSecond) => {
    app.pcs[0].getReceivers = () => [{ track, getStats: async () => { at += 1500; return new Map([['in', { id: 'in', type: 'inbound-rtp', kind: 'video', timestamp: at, bytesReceived: at * 500, framesDecoded: at, packetsReceived: at, packetsLost: 0, framesPerSecond, frameWidth, frameHeight }]]); } }];
    await new Promise((done) => setTimeout(done, 1700));
  };
  await measure(1920, 1080, 59);
  assert.deepEqual(shown(), ['1080p', '60 fps']);
  await measure(1280, 720, 41);
  assert.deepEqual(shown(), ['720p', '41 fps']);
  await measure(1280, 720, undefined);
  assert.deepEqual(shown(), ['720p', ''], 'imagem parada, sem quadro novo, fica só a definição');
});

test('sala com duas telas: cada uma tem a sua cápsula, e o alfinete destaca', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  Object.assign(s.voice[1], { sharing: true, viewers: ['ui-socket'], sharedAt: Date.now() });
  Object.assign(s.voice[2], { sharing: true, sharedAt: Date.now() });
  await app.show();
  const screen = app.screen();
  app.pcs[0].ontrack({ track: screen.getVideoTracks()[0], streams: [screen] }); await settle();
  assert.equal($('#stage').dataset.layout, 'streams');
  assert.equal(app.d.querySelectorAll('.hl-ilha').length, 1);
  assert.equal(app.d.querySelectorAll('.assiste').length, 0, 'sem tela em destaque não há plateia acesa');
  app.named('Destacar esta tela').click(); await settle();
  assert.equal($('#stage').dataset.layout, 'focus');
  assert.equal($('#stage-primary').firstElementChild.dataset.key, 'screen-remote-1');
  assert.ok($('#stage-strip [data-key="screen-remote-2"] .watch-btn'), 'a outra tela continua na fileira de baixo');
  app.named('Ver em grade').click(); await settle();
  assert.equal($('#stage').dataset.layout, 'streams');
  // Em destaque, uma tela que ainda não abri não tem cápsula: a barra mostra o caminho de volta para a grade.
  app.named('Destacar esta tela').click(); await settle();
  $('#stage-strip [data-key="screen-remote-2"]').click(); await settle();
  assert.equal($('#stage-primary').firstElementChild.dataset.key, 'screen-remote-2');
  assert.equal($('#stage-toolbar').classList.contains('hidden'), false);
  $('#stage-grid').click(); await settle();
  assert.equal($('#stage').dataset.layout, 'streams');
  assert.equal($('#stage-toolbar').classList.contains('hidden'), true);
});

test('menu Ajustes aberto: alguém chegar não o tira do lugar, e o aviso espera ele fechar', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  $('#sc-screen').click(); await settle();
  $('.hl-painel [data-preset="p1080_60"]').click(); await settle();
  s.voice[0].sharing = true; s.voice[0].sharedAt = Date.now();
  await app.show();
  app.named('Ajustes da transmissão').click(); await settle();
  $('.hl-painel').style.left = '120px'; $('.hl-painel').style.top = '90px';
  s.voice[0].viewers = ['remote-1'];
  await app.show();
  assert.ok($('.hl-ilha [data-k="ajustes"]'), 'a engrenagem continua ali');
  assert.deepEqual([$('.hl-painel').style.left, $('.hl-painel').style.top], ['120px', '90px'], 'refeito no mesmo lugar');
  $('.hl-ilha [data-k="ajustes"]').click(); await settle();
  assert.equal($('.hl-painel:not(.leaving)'), null);
  assert.match($('.hl-ilha').textContent, /Bruno está assistindo/);
});

test('parar de compartilhar pela barra do navegador fecha o menu Ajustes', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  $('#sc-screen').click(); await settle();
  $('.hl-painel [data-preset="p1080_60"]').click(); await settle();
  s.voice[0].sharing = true; s.voice[0].sharedAt = Date.now();
  await app.show();
  app.named('Ajustes da transmissão').click(); await settle();
  app.shared[0].getVideoTracks()[0].onended(); await settle();
  assert.equal($('.hl-painel:not(.leaving)'), null);
  assert.equal(app.asked('voice:state').at(-1).sharing, false);
});

test('celular em tela cheia: tocar no menu Ajustes não mexe na imagem', async (t) => {
  const app = await hudApp(t, { mouse: false, setup(w) {
    const media = w.matchMedia;
    w.matchMedia = (query) => ({ ...media(query), matches: query === '(pointer: coarse)' });
  } }), { s, $ } = app;
  Object.assign(s.voice[1], { sharing: true, viewers: ['ui-socket'], sharedAt: Date.now() });
  await app.show();
  const screen = app.screen();
  app.pcs[0].ontrack({ track: screen.getVideoTracks()[0], streams: [screen] }); await settle();
  const tile = $('[data-key="screen-remote-1"]');
  tile.querySelector('video').click(); await settle();
  assert.ok(tile.classList.contains('immersive'));
  Object.defineProperty(app.d, 'fullscreenElement', { configurable: true, get: () => tile });
  tile.querySelector('.imm-bar [aria-label="Qualidade para assistir"]').click(); await settle();
  let held = 0;
  tile.setPointerCapture = () => { held++; };
  tile.querySelector('.hl-painel .hp-perfil').dispatchEvent(new app.w.MouseEvent('pointerdown', { bubbles: true }));
  assert.equal(held, 0, 'o dedo é do menu, não da imagem');
  tile.querySelector('video').dispatchEvent(new app.w.MouseEvent('pointerdown', { bubbles: true }));
  assert.equal(held, 1);
});

test('chamar para ver a tela: com uma pessoa só na sala, o botão usa o nome dela', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  s.voice = s.voice.slice(0, 2);
  await app.show();
  $('#sc-screen').click(); await settle();
  $('.hl-painel [data-preset="p1080_60"]').click(); await settle();
  s.voice[0].sharing = true; s.voice[0].sharedAt = Date.now();
  await app.show();
  const call = $('.hl-ilha .hl-chama');
  assert.equal(call.textContent, 'Chamar Bruno');
  call.click(); await settle();
  assert.equal($('.hl-ilha .hl-chama').textContent, 'Aviso enviado');
});

test('chamada privada com a conversa embaixo: a tela abre sozinha quando a imagem chega', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  const [me, bruno] = s.members, dm = 'dm-' + [me.id, bruno.id].sort().join('-');
  app.deliver('social', { friends: [bruno], incoming: [], outgoing: [], blocked: [], dms: [{ id: dm, userId: bruno.id }] }); await settle();
  s.voice = [];
  s.call = { serverId: null, dm: true, perms: ['SPEAK'], myPerms: ['SPEAK'], channel: { id: dm, name: 'Bruno', type: 'voice' }, members: [me, bruno],
    voice: [me, bruno].map((m, i) => ({ accountId: m.id, sid: i ? 'remote-1' : 'ui-socket', channel: dm, sharing: !!i, sharedAt: i ? Date.now() : null, viewers: [] })) };
  app.deliver('dm:ring', { dm, from: bruno.id }); await settle();
  $('#incoming-call .ic-btn.accept').click(); await settle();
  await app.show();
  assert.ok($('#main').classList.contains('dm-call'), 'a chamada fica em cima e a conversa embaixo');
  $('[data-key="screen-remote-1"] .watch-btn').click(); await settle();
  assert.equal(app.asked('screen:watch').at(-1).quality.background, false, 'a tela está à vista: nada de qualidade de segundo plano');
  s.call.voice[1].viewers = ['ui-socket'];
  await app.show();
  assert.match($('.hl-convite').textContent, /Abrindo/);
  const screen = app.screen(false), video = screen.getVideoTracks()[0];
  video.muted = true;
  app.pcs.at(-1).ontrack({ track: video, streams: [screen] }); await settle();
  video.muted = false; video.onunmute(); await settle();
  assert.equal($('.hl-convite'), null, 'não fica preso no Abrindo');
  assert.ok($('.hl-ilha'));
  assert.equal($('#stage-strip [data-key="user-remote-1"]').classList.contains('no-palco'), false, 'na privada, é no quadro dele que aparece se está mudo');
  assert.equal($('#stage-strip [data-key="user-remote-1"]').classList.contains('assiste'), true, 'e aceso: apagado é quem não está vendo');
});

test('quem é chamado para ver a tela recebe um aviso com o botão Assistir', async (t) => {
  const app = await hudApp(t), { s, $ } = app;
  Object.assign(s.voice[1], { sharing: true, sharedAt: Date.now() });
  await app.show();
  app.deliver('screen:call', { sid: 'remote-1' });
  assert.match($('#toast').textContent, /Bruno está te chamando pra ver a tela/);
  $('#toast button').click(); await settle();
  assert.equal(app.asked('screen:watch').at(-1).target, 'remote-1');
  assert.equal($('#toast').classList.contains('hidden'), true);
  // Quem já assiste, ou quem não está mais na sala com essa pessoa, não recebe o aviso.
  s.voice[1].viewers = ['ui-socket'];
  await app.show();
  app.deliver('screen:call', { sid: 'remote-1' });
  app.deliver('screen:call', { sid: 'ninguém' });
  assert.equal($('#toast').classList.contains('hidden'), true);
  // Aviso usado tarde: a tela já saiu do ar.
  s.voice[1].viewers = [];
  await app.show();
  app.deliver('screen:call', { sid: 'remote-1' });
  s.voice[1].sharing = false;
  await app.show();
  const asked = app.asked('screen:watch').length;
  $('#toast button').click(); await settle();
  assert.equal(app.asked('screen:watch').length, asked);
});

test('tempo de call acompanha entrada, navegação e reconexão, e zera ao sair', async (t) => {
  let now = 1_800_000_000_000;
  let nextTimer = 0;
  const timers = new Map();
  const app = await ui(t, false, {
    storage: { noiseMode: 'off' }, reply: { 'voice:join': () => ({ peers: [] }) },
    setup(w) {
      w.Date.now = () => now;
      w.setInterval = (run, delay) => { const id = ++nextTimer; timers.set(id, { run, delay }); return id; };
      w.clearInterval = (id) => timers.delete(id);
      Object.defineProperty(w.navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) } });
    },
  });
  await app.register();
  app.w.Sounds.play = () => {};
  const s = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]);
  const room = { id: 'room-1', name: 'Sala 1', type: 'voice', categoryId: 'voice', allowedRoles: [] };
  s.categories.push({ id: 'voice', name: 'Voz' });
  s.channels.push(room);
  app.setSnapshot(s); await settle();
  const panel = app.d.querySelector('#voice-panel');
  const timer = app.d.querySelector('#btn-return-call [data-call-time]');
  const headerTimer = () => app.d.querySelector('#header-title [data-call-time]');
  const tick = (ms) => {
    now += ms;
    for (const { run, delay } of [...timers.values()]) if (delay === 1000) run();
  };
  assert.equal(panel.classList.contains('hidden'), true);
  app.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();
  assert.equal(panel.classList.contains('hidden'), false);
  assert.equal(timer.textContent, '00:00');
  tick(65_000);
  assert.equal(timer.textContent, '01:05');
  assert.equal(timer.dateTime, 'PT65S');
  assert.equal(headerTimer()?.textContent, '01:05', 'o palco mostra o tempo no cabeçalho');
  app.d.querySelector('[data-channel-id="server-1-chat"] .channel-entry').click(); await settle();
  app.d.querySelector('#btn-mute').click();
  tick(35_000);
  assert.equal(timer.textContent, '01:40');
  assert.equal(headerTimer(), null, 'fora do palco o tempo fica no botão de voltar à chamada');
  assert.equal(app.d.querySelector('#btn-return-call').classList.contains('hidden'), false);
  app.setSnapshot({ ...snapshot('server-2', 'Outra turma', []), call: {
    serverId: s.serverId, serverName: s.serverName, channel: room, members: s.members,
    voice: [], myPerms: s.myPerms, soundboard: [],
  } }); await settle();
  tick(3_500_000);
  assert.equal(timer.textContent, '01:00:00', 'trocar de servidor mantém a chamada e o contador');
  app.deliver('disconnect', 'transport close');
  assert.equal(panel.classList.contains('hidden'), true);
  now += 5000;
  app.deliver('connect'); await settle();
  assert.equal(panel.classList.contains('hidden'), false);
  assert.equal(timer.textContent, '01:00:05', 'reconectar preserva o início da chamada');
  app.d.querySelector('#btn-leave').click();
  assert.equal(panel.classList.contains('hidden'), true);
  tick(5000);
  assert.equal(timer.textContent, '00:00');
  app.setSnapshot(s); await settle();
  app.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();
  assert.equal(timer.textContent, '00:00');
  tick(1000);
  assert.equal(timer.textContent, '00:01', 'uma nova chamada começa do zero');
  await settle(); // o microfone de mentira não tem trilha: o vigia ainda tenta reabrir
});

// Pedido de 20/11: quem sempre entra na call mutado abria o app e entrava com o microfone aberto.
test('microfone e fone ficam como a pessoa deixou, de uma vez que abre o app para a outra', async (t) => {
  const open = async (storage) => {
    const app = await ui(t, false, {
      storage: { noiseMode: 'off', ...storage }, reply: { 'voice:join': () => ({ peers: [] }) },
      setup(w) { Object.defineProperty(w.navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) } }); },
    });
    await app.register();
    app.w.Sounds.play = () => {};
    const s = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]);
    s.categories.push({ id: 'voice', name: 'Voz' });
    s.channels.push({ id: 'room-1', name: 'Sala 1', type: 'voice', categoryId: 'voice', allowedRoles: [] });
    s.myPerms.push('SPEAK');
    app.setSnapshot(s); await settle();
    return app;
  };
  const last = (app, event) => app.events.filter((e) => e.event === event).at(-1)?.payload;

  // Primeira vez: tudo aberto. Muta e ensurdece fora da call, como quem se prepara antes de entrar.
  const first = await open({});
  // O botão de baixo diz o que o clique vai fazer ("Silenciar" quando o microfone está aberto).
  const tip = (app, id) => app.d.querySelector(id).dataset.tip;
  assert.equal(tip(first, '#sc-mic'), 'Silenciar');
  first.d.querySelector('#btn-mute').click();
  assert.equal(first.w.localStorage.getItem('selfMuted'), 'true');
  first.d.querySelector('#btn-deafen').click();
  assert.equal(first.w.localStorage.getItem('selfDeafened'), 'true');
  // Tirar a surdez pelo microfone abre os dois, e isso também fica guardado.
  first.d.querySelector('#btn-mute').click();
  assert.equal(first.w.localStorage.getItem('selfMuted'), 'false');
  assert.equal(first.w.localStorage.getItem('selfDeafened'), 'false');
  first.d.querySelector('#btn-mute').click();

  // O app abre de novo (mesmo aparelho): continua mutado e entra na sala assim, já na entrada.
  const again = await open({ selfMuted: first.w.localStorage.getItem('selfMuted'), selfDeafened: first.w.localStorage.getItem('selfDeafened') });
  assert.equal(tip(again, '#sc-mic'), 'Ativar microfone', 'o botão já abre mutado');
  assert.equal(tip(again, '#sc-deaf'), 'Ensurdecer');
  again.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();
  assert.deepEqual({ ...last(again, 'voice:join') }, { channel: 'room-1', serverId: 'server-1', muted: true, deafened: false, mediaVersion: 1 });
  assert.equal(last(again, 'voice:state').muted, true);

  // Ensurdecido também volta ensurdecido (e mudo, porque quem não ouve não fala).
  const deaf = await open({ selfMuted: 'false', selfDeafened: 'true' });
  assert.equal(tip(deaf, '#sc-deaf'), 'Desativar surdez');
  deaf.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();
  assert.equal(last(deaf, 'voice:join').muted, true);
  assert.equal(last(deaf, 'voice:join').deafened, true);
});

// Pedido de 12/11: escolher o minuto do vídeo no DJ, para a sala toda.
test('DJ: arrastar a linha do tempo leva a sala para o ponto e a foto de quem mudou pula na barra e some', async (t) => {
  const app = await ui(t, false, {
    storage: { noiseMode: 'off' }, reply: { 'voice:join': () => ({ peers: [] }), 'music:control': () => ({ at: 0 }) },
    setup(w) { Object.defineProperty(w.navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) } }); },
  });
  await app.register();
  app.w.Sounds.play = () => {};
  const s = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]);
  const room = { id: 'room-1', name: 'Sala 1', type: 'voice', categoryId: 'voice', allowedRoles: [] };
  s.categories.push({ id: 'voice', name: 'Voz' });
  s.channels.push(room);
  s.myPerms.push('SPEAK', 'MUSIC');
  app.setSnapshot(s); await settle();
  app.d.querySelector('[data-channel-id="room-1"] .channel-entry').click(); await settle();

  const maria = { id: 'b'.repeat(16), name: 'Maria', color: '#e91e63', roles: [], online: true, timeoutUntil: 0 };
  const track = { id: 't1', videoId: 'ePjtnSPFWK8', title: 'Evidências', author: 'Chitãozinho & Xororó', duration: 281, live: false, by: maria.id, byName: 'Maria', alt: false };
  const play = (music) => app.setSnapshot({ ...s, members: [...s.members, maria], call: {
    serverId: s.serverId, serverName: s.serverName, channel: room, members: [...s.members, maria], voice: [], myPerms: s.myPerms, soundboard: [], music,
  } });
  const at = (seconds, marks, extra = {}) => ({ current: track, queue: [], startedAt: Date.now() - seconds * 1000, pausedAt: null, held: false,
    marks, last: null, now: Date.now(), ...extra });
  // Maria mudou para 3:00 há 3 s; o Caio, há um minuto (o balão dele já sumiu).
  const mariaWhen = Date.now() - 3000;
  const old = { by: 'c'.repeat(16), name: 'Caio', at: 60, when: Date.now() - 60_000 };
  const maria3 = { by: maria.id, name: 'Maria', at: 180, when: mariaWhen };
  play(at(30, [old, maria3])); await settle();
  app.d.querySelector('#sc-music').click(); await settle();

  const panel = app.d.querySelector('#dj-panel');
  const bar = panel.querySelector('.dj-bar');
  const elapsed = () => panel.querySelector('.dj-elapsed').textContent;
  assert.equal(bar.getAttribute('role'), 'slider');
  assert.equal(bar.getAttribute('aria-valuemax'), '281');
  assert.equal(elapsed(), '0:30');
  // O balão de quem mudou, no ponto escolhido, com a foto (aqui, a inicial) dentro. Quem abre o painel
  // depois vê o balão no ponto da animação em que ele está para todo mundo (3 s dos 4,5 s).
  const mark = panel.querySelector('.dj-mark');
  assert.equal(panel.querySelectorAll('.dj-mark').length, 1);
  assert.equal(mark.getAttribute('aria-label'), 'Maria pulou para 3:00');
  assert.equal(mark.style.left, (180 / 281) * 100 + '%');
  assert.equal(mark.querySelector('.avatar.dj-mark-photo').textContent, 'M');
  assert.ok(mark.classList.contains('newest'));
  assert.ok(Math.abs(parseInt(mark.style.animationDelay, 10) + 3000) < 300, mark.style.animationDelay);

  // Arrastar: só a minha barra se mexe; o pulo vai para a sala quando eu solto.
  bar.getBoundingClientRect = () => ({ left: 100, width: 281, top: 0, height: 16, right: 381, bottom: 16 });
  const pointer = (type, x) => bar.dispatchEvent(new app.w.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x }));
  const seeks = () => app.events.filter((e) => e.event === 'music:control').map((e) => ({ ...e.payload }));
  pointer('pointerdown', 160);
  pointer('pointermove', 220);
  assert.equal(elapsed(), '2:00');
  assert.equal(bar.querySelector('.dj-hover-time').textContent, '2:00');
  assert.ok(bar.classList.contains('dragging'));
  assert.deepEqual(seeks(), []);
  pointer('pointerup', 220);
  assert.deepEqual(seeks(), [{ action: 'seek', trackId: 't1', seconds: 120 }]);
  assert.equal(bar.classList.contains('dragging'), false);
  assert.equal(elapsed(), '2:00', 'o ponto escolhido fica na barra até o servidor confirmar');

  // O servidor confirma: a sala vai para 2:00 e o meu balão pula na frente do da Maria.
  play(at(120, [old, maria3, { by: userId, name: 'Ana', at: 120, when: Date.now() }])); await settle();
  const labels = () => [...app.d.querySelectorAll('#dj-panel .dj-mark')].map((m) => m.getAttribute('aria-label') + (m.classList.contains('newest') ? ' (na frente)' : ''));
  assert.deepEqual(labels(), ['Maria pulou para 3:00', 'Ana pulou para 2:00 (na frente)']);
  assert.ok(Math.abs(parseInt(app.d.querySelector('#dj-panel .dj-mark.newest').style.animationDelay, 10)) < 300, 'o meu começa do zero');
  // Passados os 4,5 s do balão da Maria, ele sai; o meu continua até completar os dele.
  await new Promise((r) => setTimeout(r, Math.max(0, mariaWhen + 4500 - Date.now()) + 600));
  assert.deepEqual(labels(), ['Ana pulou para 2:00 (na frente)']);

  // Setas: 5 s por toque; o pulo vai uma vez só, quando a pessoa para de apertar.
  play(at(120, [])); await settle();
  const slider = app.d.querySelector('#dj-panel .dj-bar');
  const key = (k) => slider.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  key('ArrowRight'); key('ArrowRight');
  assert.equal(app.d.querySelector('#dj-panel .dj-elapsed').textContent, '2:10');
  assert.equal(seeks().length, 1);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(seeks().length, 2);
  assert.equal(Math.round(seeks()[1].seconds), 130);

  // Live não tem linha do tempo para mexer.
  play({ ...at(10, []), current: { ...track, id: 't2', duration: null, live: true } }); await settle();
  const live = app.d.querySelector('#dj-panel .dj-bar');
  assert.ok(live.classList.contains('locked'));
  assert.equal(live.getAttribute('aria-disabled'), 'true');
  live.dispatchEvent(new app.w.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 150 }));
  live.dispatchEvent(new app.w.MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 150 }));
  assert.equal(seeks().length, 2);
  assert.equal(app.d.querySelector('#dj-panel .dj-mark'), null);
});

test('aesthetic chat: deleting messages uses app confirmation and preserves Shift shortcut', async (t) => {
  const app = await ui(t);
  await app.register();
  app.deliver('state', snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]));
  await settle();
  app.deliver('chat:message', { channel: 'server-1-chat', msg: { id: 'audit-message', authorId: userId, text: 'Mensagem de teste', ts: Date.now() } });
  await settle();
  const remove = app.d.querySelector('[data-id="audit-message"] .msg-actions .danger');
  assert.ok(remove);
  remove.click();
  assert.equal(app.d.querySelector('.confirm-card h2').textContent, 'Apagar mensagem');
  assert.equal(app.events.filter(e => e.event === 'chat:delete').length, 0);
  app.d.querySelector('.confirm-actions .btn-ghost').click(); await settle();
  assert.equal(app.d.querySelector('.confirm-overlay'), null);
  assert.equal(app.events.filter(e => e.event === 'chat:delete').length, 0);
  remove.click(); app.d.querySelector('.confirm-actions .btn-danger').click(); await settle();
  assert.deepEqual(app.events.filter(e => e.event === 'chat:delete').map(e => ({ ...e.payload })), [{ channel: 'server-1-chat', id: 'audit-message' }]);
  remove.dispatchEvent(new app.w.MouseEvent('click', { bubbles: true, shiftKey: true })); await settle();
  assert.equal(app.d.querySelector('.confirm-overlay'), null);
  assert.equal(app.events.filter(e => e.event === 'chat:delete').length, 2);
});

test('aesthetic chat: emoji popup stays within viewport and selection enters composer', async (t) => {
  const app = await ui(t);
  await app.register();
  app.deliver('state', snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]));
  await settle();
  Object.defineProperty(app.w, 'innerWidth', { value: 320, configurable: true });
  Object.defineProperty(app.w, 'innerHeight', { value: 240, configurable: true });
  const picker = app.d.querySelector('#emoji-picker');
  picker.getBoundingClientRect = () => ({ width: 304, height: 200 });
  app.d.querySelector('#btn-emoji').getBoundingClientRect = () => ({ right: 310, top: 180, bottom: 220 });
  app.d.querySelector('#btn-emoji').click();
  assert.equal(picker.style.left, '8px');
  assert.equal(picker.style.top, '32px');
  assert.ok(picker.querySelector('.ep-search'));
  assert.equal(picker.querySelector('.ep-section-title').textContent, 'Frequentes');
  const emoji = picker.querySelector('.ep-emoji').textContent;
  picker.querySelector('.ep-emoji').click();
  assert.ok(app.d.querySelector('#chat-input').value.includes(emoji));
  assert.equal(picker.classList.contains('hidden'), true);
});

test('GIF: botão só com chave, painel busca no KLIPY e o GIF escolhido vai como mensagem', async (t) => {
  const semChave = await ui(t);
  await semChave.register();
  assert.equal(semChave.d.querySelector('#btn-gif').classList.contains('hidden'), true);

  const pedidos = [];
  const media = (n) => ({ url: `https://static.klipy.com/ii/x/${n}`, width: 200, height: 100 });
  const item = (slug) => ({ id: 1, slug, title: 'Gato ' + slug, type: 'gif', file: { sm: { gif: media(slug + '-sm.gif'), webp: media(slug + '-sm.webp') }, md: { gif: media(slug + '.gif'), webp: media(slug + '.webp') } } });
  const app = await ui(t, false, {
    gifKey: 'chave-ui',
    setup(w) {
      const original = w.fetch;
      w.fetch = async (url) => {
        if (!String(url).startsWith('https://api.klipy.com/')) return original(url);
        pedidos.push(String(url));
        return { ok: true, status: 200, json: async () => ({ result: true, data: { data: [item('a'), item('b'), { type: 'ad' }], has_next: false } }) };
      };
    },
  });
  await app.register();
  app.deliver('state', snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]));
  await settle();
  const btn = app.d.querySelector('#btn-gif');
  assert.equal(btn.classList.contains('hidden'), false);
  btn.click(); await settle();
  const picker = app.d.querySelector('#gif-picker');
  assert.equal(picker.classList.contains('hidden'), false);
  assert.equal(picker.querySelector('.gif-search').placeholder, 'Pesquisar no KLIPY');
  assert.match(pedidos[0], /^https:\/\/api\.klipy\.com\/api\/v1\/chave-ui\/gifs\/trending\?/);
  assert.match(pedidos[0], new RegExp('customer_id=' + userId));
  assert.equal(picker.querySelectorAll('.gif-item').length, 2);

  // Fechar e abrir de novo não gasta outra busca.
  btn.click(); btn.click(); await settle();
  assert.equal(pedidos.length, 1);

  picker.querySelectorAll('.gif-item')[1].click(); await settle();
  assert.equal(picker.classList.contains('hidden'), true);
  const sent = app.events.filter((e) => e.event === 'chat:send').at(-1).payload;
  assert.deepEqual({ ...sent.gif }, { slug: 'b', title: 'Gato b', url: 'https://static.klipy.com/ii/x/b.gif', webp: 'https://static.klipy.com/ii/x/b.webp', width: 200, height: 100 });
  assert.equal(sent.channel, 'server-1-chat');

  // Mensagem com GIF aparece como imagem do tamanho certo.
  app.deliver('chat:message', { channel: 'server-1-chat', msg: { id: 'm-gif', authorId: userId, text: '', ts: Date.now(), gif: sent.gif } });
  await settle();
  const img = app.d.querySelector('[data-id="m-gif"] .att-gif img');
  assert.ok(img, 'GIF não apareceu na conversa');
  assert.equal(img.getAttribute('src'), 'https://static.klipy.com/ii/x/b.webp');
  assert.equal(img.width, 200);
});

test('first visit shows the home; login, back and forward preserve the chosen screen and focus', async (t) => {
  const app = await ui(t, false, { mouse: true });
  const root = app.d.documentElement;
  assert.equal(root.classList.contains('show-landing'), true);
  assert.equal(app.events.some((e) => e.event === 'auth'), false);
  assert.equal(app.d.querySelector('.ld-hero .ld-download').classList.contains('hidden'), false);
  app.d.querySelector('.ld-login').click(); await settle();
  assert.equal(root.classList.contains('show-landing'), false);
  assert.equal(app.w.location.hash, '#entrar');
  assert.equal(app.d.querySelector('#login-submit').textContent, 'Entrar');
  assert.equal(app.d.activeElement.id, 'login-name');
  app.d.querySelector('#login-back').click(); await settle();
  assert.equal(app.w.location.hash, '');
  assert.equal(root.classList.contains('show-landing'), true);
  assert.equal(app.d.activeElement.className, 'ld-login');
  app.w.history.forward(); await settle();
  assert.equal(root.classList.contains('show-landing'), false);
  assert.equal(app.d.querySelector('#login-submit').textContent, 'Entrar');
});

test('browser CTA opens registration; switching forms updates deep links and preserves back navigation', async (t) => {
  const app = await ui(t);
  app.d.querySelector('.ld-hero .ld-open').click(); await settle();
  assert.equal(app.w.location.hash, '#criar-conta');
  assert.equal(app.d.querySelector('#login-confirm-password').required, true);
  app.d.querySelector('#login-switch').click(); await settle();
  assert.equal(app.w.location.hash, '#entrar');
  assert.equal(app.d.querySelector('#login-confirm-password').required, false);
  app.d.querySelector('#login-back').click(); await settle();
  assert.equal(app.d.documentElement.classList.contains('show-landing'), true);
});

test('direct registration opens with focus (only with a mouse) and can return home without adding a history entry', async (t) => {
  for (const mouse of [true, false]) {
    const app = await ui(t, false, { hash: '#criar-conta', mouse });
    assert.equal(app.d.documentElement.classList.contains('show-landing'), false);
    assert.equal(app.d.querySelector('#login-submit').textContent, 'Criar conta');
    // No toque o teclado não abre sozinho, para o cartão aparecer inteiro.
    assert.equal(app.d.activeElement.id, mouse ? 'login-name' : '');
    const entries = app.w.history.length;
    app.d.querySelector('#login-back').click(); await settle();
    assert.equal(app.d.documentElement.classList.contains('show-landing'), true);
    assert.equal(app.w.history.length, entries);
  }
});

test('returning visitors, desktop and invitations bypass the home; saved sessions authenticate automatically', async (t) => {
  for (const options of [{ name: 'Ana' }, { desktop: true }, { token: 'saved-token' }, { token: 'expired', expiredToken: true }]) {
    const app = await ui(t, false, options);
    assert.equal(app.d.documentElement.classList.contains('show-landing'), false);
    assert.equal(app.d.documentElement.dataset.landing, undefined);
    if (options.token) assert.equal(app.events.find((e) => e.event === 'auth').payload.token, options.token);
    if (options.expiredToken) {
      assert.equal(app.w.localStorage.getItem('token'), null);
      assert.equal(app.d.querySelector('#login').classList.contains('hidden'), false);
    } else if (options.token) assert.equal(app.d.querySelector('#app').classList.contains('hidden'), false);
  }
  const invited = await ui(t, true);
  assert.equal(invited.d.documentElement.classList.contains('show-landing'), false);
  assert.equal(invited.d.documentElement.dataset.landing, undefined);
  assert.match(invited.d.querySelector('#login-notice').textContent, /Turma convidada/);
});

test('unsupported systems get the browser CTA as primary; download pages open the app directly', async (t) => {
  const app = await ui(t, false, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
  assert.equal(app.d.querySelector('.ld-hero .ld-download').classList.contains('hidden'), true);
  assert.equal(app.d.querySelector('.ld-hero .ld-open').classList.contains('ld-btn-light'), true);
  for (const file of ['baixar.html', 'privacidade.html']) {
    const page = new JSDOM(fs.readFileSync(path.join(publicDir, file), 'utf8'));
    assert.equal(page.window.document.querySelector('.dl-open').getAttribute('href'), '/#criar-conta');
    page.window.close();
  }
});

test('registration errors preserve the form so correcting the password can complete signup', async (t) => {
  const app = await ui(t);
  await app.register('different-password');
  assert.equal(app.d.querySelector('#login-submit').textContent, 'Criar conta');
  assert.equal(app.d.querySelector('#login-confirm-password').required, true);
  assert.equal(app.w.localStorage.getItem('token'), null);
  await app.register();
  assert.equal(app.d.querySelector('#app').classList.contains('hidden'), false);
  assert.equal(app.d.documentElement.classList.contains('show-landing'), false);
  assert.equal(app.d.documentElement.dataset.landing, undefined);
  assert.equal(app.w.location.hash, '');
  app.w.history.back(); await settle();
  assert.equal(app.d.documentElement.classList.contains('show-landing'), false);
});

test('late config respects the chosen form; an empty installation still starts with registration', async (t) => {
  const app = await ui(t, false, { deferConfig: true });
  app.d.querySelector('.ld-hero .ld-open').click();
  app.d.querySelector('#login-switch').click();
  app.releaseConfig(); await settle();
  assert.equal(app.d.querySelector('#login-submit').textContent, 'Entrar');
  const empty = await ui(t, false, { hash: '#entrar', hasOwner: false });
  assert.equal(empty.d.querySelector('#login-submit').textContent, 'Criar conta');
});

test('convite usa o endereço oficial mesmo com o app aberto no endereço antigo, e aceita links antigos', async (t) => {
  const app = await ui(t, false, { siteUrl: 'https://resenhex.com.br', setup(w) {
    // Como um app instalado: fica no endereço antigo em vez de mudar para o oficial.
    const original = w.matchMedia?.bind(w);
    w.matchMedia = (query) => (query.includes('standalone') ? { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : original(query));
  } });
  await app.register();
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
  app.d.querySelector('#new-server-name').value = 'Turma'; await app.clickText('Criar servidor');
  assert.equal(app.d.querySelector('#server-invite-link').value, 'https://resenhex.com.br/?invite=' + code);
  app.d.querySelector('#server-dialog .dialog-close').click();
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Entrar em um servidorCole o link que alguém enviou.');
  const input = app.d.querySelector('#server-invite-input');
  assert.match(input.placeholder, /^https:\/\/resenhex\.com\.br\/\?invite=/);
  for (const link of ['https://resenhex.duckdns.org/?invite=' + code, 'https://resenhex.com.br/?invite=' + code]) {
    input.value = link;
    input.form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
    assert.equal(app.d.querySelector('.invite-error')?.textContent || '', '', link);
  }
});

test('real UI registers without email, creates two servers, copies a scoped invite and restores drafts when switching', async (t) => {
  const app = await ui(t);
  await app.register();
  const auth = app.events.find((e) => e.event === 'auth').payload;
  assert.equal(auth.name, 'Ana'); assert.equal(auth.confirmPassword, 'test-only'); assert.equal(auth.email, undefined);
  assert.equal(app.d.querySelector('#app').classList.contains('hidden'), false);
  assert.equal(app.d.querySelector('#home-nav').classList.contains('hidden'), false);
  assert.match(app.d.querySelector('.server-welcome').textContent, /Entrar por convite/);
  assert.ok(app.d.querySelector('#btn-switch-server'), 'server switcher must be accessible when the rail is hidden on mobile');
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
  app.d.querySelector('#new-server-name').value = 'Turma um'; await app.clickText('Criar servidor');
  assert.equal(app.d.querySelector('#server-header span').textContent, 'Turma um');
  assert.equal(app.d.querySelector('#server-invite-link').value, 'https://resenhex.test/?invite=' + code);
  await app.clickText('Copiar link'); assert.equal(app.copied, 'https://resenhex.test/?invite=' + code);
  app.d.querySelector('#server-dialog .dialog-close').click();
  app.d.querySelector('#chat-input').value = 'rascunho da turma um';
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
  app.d.querySelector('#new-server-name').value = 'Turma dois'; await app.clickText('Criar servidor');
  app.d.querySelector('#server-dialog .dialog-close').click();
  assert.equal(app.d.querySelectorAll('#server-list .server-entry').length, 2);
  assert.equal(app.d.querySelector('#chat-input').value, '');
  app.d.querySelector('[data-server-id="server-1"]').click(); await settle();
  assert.equal(app.d.querySelector('#server-header span').textContent, 'Turma um');
  assert.equal(app.d.querySelector('#chat-input').value, 'rascunho da turma um');
  app.d.querySelector('#btn-switch-server').click(); await settle();
  assert.match(app.d.querySelector('#server-dialog').textContent, /Turma dois/);
  app.d.querySelector('#server-dialog .dialog-close').click();
  const oldAuthor = { ...person, id: 'b'.repeat(16), name: 'Amigo que saiu' };
  app.deliver('chat:message', { channel: 'server-1-chat', author: oldAuthor, msg: { id: 'historic', authorId: oldAuthor.id, text: 'mensagem preservada', ts: Date.now() } }); await settle();
  const author = app.d.querySelector('[data-id="historic"] .msg-author');
  assert.equal(author.textContent, 'Amigo que saiu');
  author.dispatchEvent(new app.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
  assert.doesNotMatch(app.d.querySelector('#context-menu').textContent, /Banir|Expulsar|Castigar/);
});

test('server deletion is available to the owner and requires typing its name before sending', async (t) => {
  const app = await ui(t); await app.register();
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
  app.d.querySelector('#new-server-name').value = 'Turma'; await app.clickText('Criar servidor');
  app.d.querySelector('#server-dialog .dialog-close').click();
  app.d.querySelector('#server-header').click(); await settle();
  await app.clickText('Configurações do servidor');
  assert.match(app.d.querySelector('#admin-nav').textContent, /Excluir servidor/);
  await app.clickText('Excluir servidor');
  const input = app.d.querySelector('#delete-server-name');
  const submit = app.d.querySelector('#server-dialog button[type="submit"]');
  assert.equal(submit.disabled, true);
  input.value = 'errado'; input.dispatchEvent(new app.w.Event('input')); assert.equal(submit.disabled, true);
  await app.clickText('Cancelar');
  assert.equal(app.events.some((e) => e.event === 'server:delete'), false);
  await app.clickText('Excluir servidor');
  const confirmed = app.d.querySelector('#delete-server-name');
  confirmed.value = 'Turma'; confirmed.dispatchEvent(new app.w.Event('input'));
  app.d.querySelector('#server-dialog button[type="submit"]').click(); await settle();
  const deleted = app.events.find((e) => e.event === 'server:delete').payload;
  assert.equal(deleted.id, 'server-1'); assert.equal(deleted.name, 'Turma');
  assert.equal(app.d.querySelector('#server-dialog'), null);
  assert.equal(app.d.querySelectorAll('#server-list .server-entry').length, 0);
  assert.equal(app.d.querySelector('#server-settings').classList.contains('hidden'), true);
});

test('invite survives registration, shows the right preview, and joins only after acceptance', async (t) => {
  const app = await ui(t, true);
  assert.match(app.d.querySelector('#login-notice').textContent, /Turma convidada/);
  await app.register();
  assert.equal(app.events.some((e) => e.event === 'server:join'), false);
  assert.match(app.d.querySelector('#server-dialog').textContent, /3 membros/);
  await app.clickText('Entrar no servidor');
  assert.equal(app.events.find((e) => e.event === 'server:join').payload.code, code);
  assert.equal(app.d.querySelector('#server-header span').textContent, 'Turma convidada');
  assert.equal(app.w.location.search, '');
});

test('the call soundboard opens the dedicated upload dialog; ordinary members cannot manage sounds', async (t) => {
  const app = await ui(t); await app.register();
  const s = snapshot('1'.repeat(16), 'Turma', [{ id: '1'.repeat(16), name: 'Turma', owner: true }]);
  s.myPerms.push('MANAGE_SOUNDBOARD', 'SOUNDBOARD');
  app.deliver('state', s); await settle();
  app.d.querySelector('#sc-sounds').click();
  const add = app.d.querySelector('.sb-add'); assert.equal(add.disabled, false);
  assert.equal(app.d.querySelectorAll('.sb-preview').length, 8);
  add.click(); await settle();
  assert.ok(app.d.querySelector('.sound-dialog-card[aria-modal="true"]'));
  assert.match(app.d.querySelector('.sound-limit-note').textContent, /8 segundos/);
  assert.equal(app.d.querySelector('.sound-dialog-card button[type=submit]').disabled, true);
  assert.equal(app.d.querySelector('#app').inert, true);
  app.d.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
  assert.equal(app.d.querySelector('.sound-dialog-card'), null);
  assert.equal(!!app.d.querySelector('#app').inert, false);
  app.deliver('state', { ...s, ownerId: 'b'.repeat(16), myPerms: ['SOUNDBOARD', 'CONNECT'] }); await settle();
  app.d.querySelector('#sc-sounds').click(); assert.equal(app.d.querySelector('.sb-add').disabled, true);
});

test('profile background drafts cancel, discard, retry uploads and remove without changing the banner', async (t) => {
  const app = await ui(t); await app.register();
  const { d, w } = app;
  const s = snapshot('1'.repeat(16), 'Turma', [{ id: '1'.repeat(16), name: 'Turma', owner: true }]);
  const me = { ...person, backgroundUrl: '/avatars/previous.gif', backgroundCrop: { x: .5, y: .5, zoom: 1 }, bannerUrl: '/avatars/banner.gif' };
  s.members = [me]; s.people = [me];
  app.deliver('state', s); await settle();
  const requests = [], revoked = [], edits = [];
  let serial = 0, failUpload = true, result = null;
  w.URL.createObjectURL = () => 'blob:https://resenhex.test/' + ++serial;
  w.URL.revokeObjectURL = (url) => revoked.push(url);
  w.PhotoEditor.edit = async (options) => { edits.push(options); return result; };
  w.fetch = async (url, options) => {
    assert.equal(url, '/profile/background');
    requests.push(options);
    if (failUpload) throw new Error('offline');
    me.backgroundUrl = options.method === 'DELETE' ? null : '/avatars/saved.gif';
    me.backgroundCrop = options.method === 'DELETE' ? null : JSON.parse(options.headers['x-background-crop']);
    app.deliver('state', structuredClone(s));
    return { ok: true, json: async () => ({ backgroundUrl: me.backgroundUrl, backgroundCrop: me.backgroundCrop }) };
  };
  const select = async () => {
    const picker = d.querySelector('#profile-background-file');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new w.File(['gif'], 'background.gif', { type: 'image/gif' })] });
    picker.dispatchEvent(new w.Event('change', { bubbles: true })); await settle();
  };
  d.querySelector('#btn-settings').click(); await settle();
  const hint = d.querySelector('#profile-background-status').textContent;
  await select(); // Cancelar o editor restaura a dica e não cria alterações pendentes.
  assert.equal(d.querySelector('#profile-background-status').textContent, hint);
  assert.equal(d.querySelector('#settings-savebar').classList.contains('hidden'), true);

  const crop = { x: .2, y: .8, zoom: 1.5 }, blob = new w.Blob(['gif'], { type: 'image/gif' });
  result = { blob, crop, frame: crop };
  await select();
  assert.equal(edits.at(-1).kind, 'background');
  const draftUrl = d.querySelector('#profile-background').value;
  assert.match(draftUrl, /^blob:/);
  assert.equal(requests.length, 0);
  assert.equal(d.querySelector('#profile-preview-bg img').getAttribute('src'), draftUrl);
  assert.equal(d.querySelector('#profile-background-thumb img').getAttribute('src'), draftUrl);
  d.querySelector('#settings-discard').click(); await settle();
  assert.equal(d.querySelector('#profile-preview-bg img').getAttribute('src'), me.backgroundUrl);
  assert.equal(d.querySelector('#profile-background-thumb img').getAttribute('src'), me.backgroundUrl);
  assert.ok(revoked.includes(draftUrl));

  await select();
  const retryUrl = d.querySelector('#profile-background').value;
  d.querySelector('#settings-save').click(); await settle();
  assert.match(d.querySelector('#settings-status').textContent, /Não foi possível enviar o fundo/);
  assert.equal(d.querySelector('#profile-background').value, retryUrl);
  assert.equal(revoked.includes(retryUrl), false);
  failUpload = false;
  d.querySelector('#settings-save').click(); await settle();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].method, 'POST');
  assert.equal(requests[1].body, blob);
  assert.deepEqual(JSON.parse(requests[1].headers['x-background-crop']), crop);
  assert.equal(d.querySelector('#profile-background').value, '/avatars/saved.gif');
  assert.ok(revoked.includes(retryUrl));
  assert.equal(d.querySelector('#settings-savebar').classList.contains('hidden'), true);
  assert.equal(d.querySelector('#profile-preview-banner img').getAttribute('src'), me.bannerUrl);

  d.querySelector('#profile-background-remove').click(); await settle();
  assert.equal(d.querySelector('.profile-preview').classList.contains('has-bg'), false);
  assert.equal(requests.length, 2);
  d.querySelector('#settings-discard').click(); await settle();
  assert.equal(d.querySelector('#profile-preview-bg img').getAttribute('src'), '/avatars/saved.gif');
  d.querySelector('#profile-background-remove').click(); await settle();
  d.querySelector('#settings-save').click(); await settle();
  assert.equal(requests.at(-1).method, 'DELETE');
  assert.equal(me.backgroundUrl, null);
  assert.equal(me.backgroundCrop, null);
  assert.equal(d.querySelector('#profile-preview-bg img'), null);
  assert.equal(d.querySelector('#profile-background-thumb img'), null);
  assert.equal(d.querySelector('#profile-banner-thumb img').getAttribute('src'), me.bannerUrl);
  assert.equal(d.querySelector('#profile-preview-banner img').getAttribute('src'), me.bannerUrl);
});

test('animated profile media stays mounted when presence and profile information update', async (t) => {
  const app = await ui(t); await app.register();
  const s = snapshot('1'.repeat(16), 'Turma', [{ id: '1'.repeat(16), name: 'Turma', owner: true }]);
  const me = { ...person, backgroundUrl: '/avatars/background.gif', bannerUrl: '/avatars/banner.gif', avatarUrl: '/avatars/photo.gif' };
  s.members = [me]; s.people = [me];
  app.deliver('state', s); await settle();
  app.d.querySelector('#member-list .member').click(); await settle();
  const card = app.d.querySelector('#profile-card');
  const background = card.querySelector('.profile-bg-image'), banner = card.querySelector('.profile-banner-image'), avatar = card.querySelector('.avatar img');
  assert.ok(background && banner && avatar);
  me.online = false; me.serverMuted = true;
  app.deliver('state', s); await settle();
  assert.equal(card.querySelector('.profile-bg-image'), background);
  assert.equal(card.querySelector('.profile-banner-image'), banner);
  assert.equal(card.querySelector('.avatar img'), avatar);
  assert.equal(card.querySelector('.pc-tag.warn').textContent, 'Silenciado');
  assert.ok(card.querySelector('.pc-status.offline'));
});

test('keyboard shortcuts follow Discord defaults, can be rebound in settings and resolve conflicts', async (t) => {
  const app = await ui(t);
  await app.register();
  const { d, w } = app;
  const key = (code, mods = {}, target = d.body) => {
    const event = new w.KeyboardEvent('keydown', { code, key: /^Key/.test(code) ? code.slice(3).toLowerCase() : code, bubbles: true, cancelable: true, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift });
    target.dispatchEvent(event);
    return event;
  };
  for (const name of ['Turma um', 'Turma dois']) {
    d.querySelector('#btn-add-server').click(); await settle();
    await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
    d.querySelector('#new-server-name').value = name; await app.clickText('Criar servidor');
    d.querySelector('#server-dialog .dialog-close').click();
  }
  // O som de mutar/ensurdecer mostra qual botão o atalho apertou (o fixture não tem permissão de falar).
  const played = [];
  w.Sounds.play = (name) => played.push(name);

  // Padrão do Discord: Ctrl+Shift+M muta, também com o foco na caixa de mensagem.
  assert.equal(key('KeyM', { ctrl: true, shift: true }, d.querySelector('#chat-input')).defaultPrevented, true);
  assert.deepEqual(played.splice(0), ['mute']);
  // Ctrl+Alt+↑/↓ troca de servidor.
  key('ArrowUp', { ctrl: true, alt: true }); await settle();
  assert.equal(d.querySelector('#server-header span').textContent, 'Turma um');
  key('ArrowDown', { ctrl: true, alt: true }); await settle();
  assert.equal(d.querySelector('#server-header span').textContent, 'Turma dois');

  // Ctrl+/ abre a lista de atalhos nas configurações.
  key('Slash', { ctrl: true }); await settle();
  assert.equal(d.querySelector('#settings').classList.contains('hidden'), false);
  assert.equal(d.querySelector('#page-accessibility').classList.contains('hidden'), false);
  const keyButton = (id) => d.querySelector(`#keybind-list [data-action="${id}"]`);
  assert.equal(keyButton('toggleMute').textContent, 'CtrlShiftM');
  assert.equal(keyButton('disconnect').textContent, 'Sem atalho');

  // Letra sozinha é recusada; Ctrl+Alt+M vira o novo atalho de mutar.
  keyButton('toggleMute').click(); await settle();
  key('KeyK'); await settle();
  assert.match(d.querySelector('#keybind-status').textContent, /Ctrl ou Alt/);
  key('KeyM', { ctrl: true, alt: true }); await settle();
  assert.equal(keyButton('toggleMute').textContent, 'CtrlAltM');
  assert.equal(d.querySelector('#settings-savebar').classList.contains('hidden'), false);

  // Conflito: dar Ctrl+Alt+M para ensurdecer tira o atalho de mutar.
  keyButton('toggleDeafen').click(); await settle();
  key('KeyM', { ctrl: true, alt: true }); await settle();
  assert.equal(keyButton('toggleDeafen').textContent, 'CtrlAltM');
  assert.equal(keyButton('toggleMute').textContent, 'Sem atalho');
  assert.match(d.querySelector('#keybind-status').textContent, /saiu de "Ativar ou desativar microfone"/);
  // Esc cancela a edição sem mudar nada.
  keyButton('disconnect').click(); await settle();
  key('Escape'); await settle();
  assert.equal(keyButton('disconnect').textContent, 'Sem atalho');
  assert.equal(d.querySelector('#settings').classList.contains('hidden'), false);

  d.querySelector('#settings-save').click(); await settle();
  const saved = JSON.parse(w.localStorage.getItem('keybinds'));
  assert.equal(saved.toggleMute, '');
  assert.equal(saved.toggleDeafen, 'Ctrl+Alt+KeyM');
  d.querySelector('#settings-close').click(); await settle();

  // O atalho antigo não faz mais nada; o novo ensurdece.
  played.length = 0;
  key('KeyM', { ctrl: true, shift: true });
  assert.deepEqual(played, []);
  key('KeyM', { ctrl: true, alt: true });
  assert.deepEqual(played, ['deafen']);

  // Restaurar padrões volta ao Ctrl+Shift+M.
  key('Comma', { ctrl: true }); await settle();
  d.querySelector('#keybinds-reset').click(); await settle();
  assert.equal(keyButton('toggleMute').textContent, 'CtrlShiftM');
  d.querySelector('#settings-save').click(); await settle();
  assert.equal(JSON.parse(w.localStorage.getItem('keybinds')).toggleMute, 'Ctrl+Shift+KeyM');
});

test('Mudae: card do roll com botão de casar, dono depois do claim e resposta só para quem pediu', async (t) => {
  const status = { command: '$tu', kind: 'status', rollsLeft: 3, rollsMax: 10, rollResetIn: 10 * 60_000, claimReady: true, claimResetIn: 0 };
  const app = await ui(t, false, { reply: { 'chat:send': (p) => (p.text === '$tu' ? { ephemeral: status } : { ok: true }) } });
  await app.register();
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
  app.d.querySelector('#new-server-name').value = 'Turma'; await app.clickText('Criar servidor');
  app.d.querySelector('#server-dialog .dialog-close').click();

  const now = Date.now();
  const card = { id: 176754, name: 'Frieren', series: 'Frieren: Beyond Journey’s End', image: 'https://s4.anilist.co/file/anilistcdn/character/large/b176754.png', value: 1149, rank: 15 };
  const roll = { id: 'roll1', authorId: null, bot: 'mudae', by: userId, command: '$w', ts: now, mudae: { kind: 'roll', card, ownerId: null, expires: now + 45_000, rollsLeft: 2 } };
  app.deliver('chat:message', { channel: 'server-1-chat', msg: roll }); await settle();
  const row = app.d.querySelector('[data-id="roll1"]');
  assert.equal(row.querySelector('.msg-author').textContent, 'Mudae');
  assert.equal(row.querySelector('.bot-tag').textContent, 'BOT');
  assert.match(row.querySelector('.mudae-invocation').textContent, /Ana\s*usou\s*\$w/);
  assert.equal(row.querySelector('.mudae-name').textContent, 'Frieren');
  assert.equal(row.querySelector('.mudae-img').src, card.image);
  assert.match(row.textContent, /2 rolls restantes/);
  assert.match(row.querySelector('.mudae-claim').textContent, /Casar\s*45s/);

  row.querySelector('.mudae-claim').click(); await settle();
  const last = () => JSON.parse(JSON.stringify(app.events.at(-1)));
  assert.deepEqual(last(), { event: 'mudae:claim', payload: { channel: 'server-1-chat', id: 'roll1' } });
  app.deliver('chat:update', { channel: 'server-1-chat', msg: { ...roll, mudae: { ...roll.mudae, ownerId: userId } } });
  app.deliver('chat:message', { channel: 'server-1-chat', msg: { id: 'wed', authorId: null, bot: 'mudae', by: userId, command: null, ts: now + 1, mudae: { kind: 'married', card, ownerId: userId } } });
  await settle();
  const owned = app.d.querySelector('[data-id="roll1"]');
  assert.ok(owned.querySelector('.mudae-card.owned'));
  assert.equal(owned.querySelector('.mudae-claim'), null);
  assert.match(owned.textContent, /Pertence a Ana/);
  const wed = app.d.querySelector('[data-id="wed"]');
  assert.ok(wed.classList.contains('continued'), 'o aviso de casamento fica colado no card');
  assert.match(wed.textContent, /Ana e Frieren agora são casados/);

  const input = app.d.querySelector('#chat-input');
  input.value = '$tu';
  input.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(last(), { event: 'chat:send', payload: { channel: 'server-1-chat', text: '$tu', attachments: [] } });
  const only = app.d.querySelector('.msg.ephemeral');
  assert.match(only.textContent, /Você tem 3 de 10 rolls nesta janela de 30 minutos\. Eles voltam em 10 min\./);
  assert.match(only.textContent, /pode casar/);
  assert.match(only.textContent, /Só você pode ver esta mensagem/);
  [...only.querySelectorAll('button')].find((b) => b.textContent === 'Ignorar').click(); await settle();
  assert.equal(app.d.querySelector('.msg.ephemeral'), null);
});

test('Salão do Mudae: tela própria com palco, mesa ao vivo, presença, álbum e volta ao chat comum', async (t) => {
  const album = { ownerId: userId, total: 1, value: 1149, favorite: null, chars: [] };
  const app = await ui(t, false, { reply: { 'mudae:presence': () => ({ ok: true, rollsLeft: 9, rollsMax: 10, rollResetIn: 600_000, claimReady: true, claimResetIn: 0 }), 'mudae:harem': () => album, 'mudae:profile': () => ({ summary: null }) } });
  await app.register();
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
  app.d.querySelector('#new-server-name').value = 'Turma'; await app.clickText('Criar servidor');
  app.d.querySelector('#server-dialog .dialog-close').click();
  const st = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', icon: null, owner: true }]);
  st.channels.push({ id: 'server-1-salon', name: 'salão-mudae', type: 'text', mudae: true, topic: '', categoryId: 'text', private: false, allowedRoles: [] });
  app.deliver('state', st); await settle();

  const entry = [...app.d.querySelectorAll('.channel-entry')].find((b) => b.textContent.includes('salão-mudae'));
  assert.match(entry.getAttribute('aria-label'), /^Salão do Mudae/);
  entry.click(); await settle();
  const last = (event) => JSON.parse(JSON.stringify(app.events.filter((e) => e.event === event).at(-1) || null));
  assert.deepEqual(last('mudae:presence').payload, { channel: 'server-1-salon' });
  assert.equal(app.d.querySelector('#salon-view').classList.contains('hidden'), false);
  assert.ok(app.d.querySelector('#main').classList.contains('salon-mode'));
  assert.ok(app.d.querySelector('#app').classList.contains('hide-members'), 'a coluna do chat fica no lugar da lista de membros');
  assert.deepEqual([...app.d.querySelectorAll('.salon-tab')].map((b) => b.textContent), ['Mesa', 'Meu harem', 'Forja', 'Poderes', 'Personagens', 'Desejos', 'Conquistas', 'Ranking']);
  assert.equal(app.d.querySelector('.salon-status-full').textContent.trim(), '9/10 rolls · casamento disponível');
  assert.ok(app.d.querySelector('.salon-status-full svg.mi-ring'), 'o anel desenhado no lugar do emoji');
  assert.equal(app.d.querySelector('.salon-status-short').textContent.trim(), '9/10 ·', 'versão curta para a faixa apertada');
  assert.ok(app.d.querySelector('.salon-status-short svg.mi-dice') && app.d.querySelector('.salon-status-short svg.mi-ring'));
  assert.match(app.d.querySelector('.salon-stage-caption').textContent, /Rode para começar/);
  assert.equal(app.d.querySelector('.salon-gacha'), null, 'o palco não cria a camada 3D');
  assert.equal(app.d.querySelector('.salon-stage canvas'), null, 'o fundo não usa canvas');

  // Um roll de outra pessoa chega com o palco livre: vai para o palco e para a mesa ao vivo.
  const now = Date.now();
  const card = { id: 176754, name: 'Frieren', series: 'Frieren', image: 'https://s4.anilist.co/x.png', value: 1149, rank: 15, rarity: 'legendary' };
  const friend = { ...person, id: 'c'.repeat(16), name: 'Caio' };
  const roll = { id: 'roll1', authorId: null, bot: 'mudae', by: friend.id, command: '$m', ts: now, mudae: { kind: 'roll', card, ownerId: null, revealAt: now - 400, priorityUntil: now + 2600, expires: now + 44_600, rollsLeft: 8 } };
  app.deliver('chat:message', { channel: 'server-1-salon', msg: roll }); await settle();
  assert.equal(app.d.querySelector('.salon-card-slot .salon-card-name').textContent, 'Frieren');
  assert.ok(app.d.querySelector('.salon-card-slot .salon-card').classList.contains('r-legendary'));
  const claim = app.d.querySelector('.salon-claim');
  assert.equal(claim.disabled, true, 'quem rodou ainda tem prioridade');
  assert.match(app.d.querySelector('.salon-claim-caption').textContent, /prioridade de/);
  assert.equal(app.d.querySelectorAll('.salon-live-strip .salon-card').length, 1);

  // Mesa ao vivo: mais dois rolls (um meu, outro de Caio) e a faixa só refaz o que mudou.
  const mine = { id: 'roll2', authorId: null, bot: 'mudae', by: userId, command: '$w', ts: now + 1, mudae: { kind: 'roll', card: { ...card, id: 2, name: 'Fern', rarity: 'common' }, ownerId: null, revealAt: now - 400, expires: now + 44_600, rollsLeft: 7 } };
  const theirs = { id: 'roll3', authorId: null, bot: 'mudae', by: friend.id, command: '$w', ts: now + 2, mudae: { kind: 'roll', card: { ...card, id: 3, name: 'Stark', rarity: 'common' }, ownerId: null, revealAt: now - 400, priorityUntil: now + 2600, expires: now + 44_600, rollsLeft: 6 } };
  app.deliver('chat:message', { channel: 'server-1-salon', msg: mine }); await settle();
  const firstNode = app.d.querySelector('.salon-live-strip .salon-card.live[data-id="roll1"]');
  app.deliver('chat:message', { channel: 'server-1-salon', msg: theirs }); await settle();
  const names = () => [...app.d.querySelectorAll('.salon-live-strip .salon-card-name')].map((n) => n.textContent);
  assert.deepEqual(names(), ['Stark', 'Fern', 'Frieren'], 'o mais novo vem primeiro');
  assert.equal(app.d.querySelector('.salon-live-strip .salon-card.live[data-id="roll1"]'), firstNode, 'o cartão que não mudou é o mesmo elemento');
  assert.equal(app.d.querySelector('.salon-live-filters'), null, 'a Mesa ao vivo não tem barra de filtros');
  assert.ok(app.d.querySelector('.mudae-roll-line'), 'no chat do Salão o roll vira uma linha');

  // Presença: a aba "No salão" mostra as pessoas com os rolls.
  app.deliver('mudae:presence', { channel: 'server-1-salon', people: [{ id: userId, rollsLeft: 9, rollsMax: 10, claimReady: true, rollResetIn: 1, claimResetIn: 1 }] }); await settle();
  assert.equal(app.d.querySelector('.salon-count').textContent, '1');
  [...app.d.querySelectorAll('.salon-side-tab')].find((b) => b.textContent.startsWith('No salão')).click(); await settle();
  assert.equal(app.d.querySelectorAll('#salon-people .salon-dots span.on').length, 9);
  assert.ok(app.d.querySelector('#chat-view').classList.contains('salon-people-open'));

  // $mm no chat do Salão abre o álbum em vez de postar.
  [...app.d.querySelectorAll('.salon-side-tab')].find((b) => b.textContent === 'Chat').click(); await settle();
  const input = app.d.querySelector('#chat-input');
  input.value = '$mm';
  input.dispatchEvent(new app.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(last('mudae:harem').payload, { ownerId: userId });
  assert.equal(app.events.some((e) => e.event === 'chat:send' && e.payload.text === '$mm'), false);
  assert.match(app.d.querySelector('.salon-album').textContent, /Seu harem/);

  // Voltar ao canal comum desmonta o Salão e devolve o chat inteiro.
  [...app.d.querySelectorAll('.salon-side-tab')].find((b) => b.textContent.startsWith('No salão')).click(); await settle();
  [...app.d.querySelectorAll('.channel-entry')].find((b) => b.textContent.includes('geral')).click(); await settle();
  assert.deepEqual(last('mudae:presence').payload, { channel: null });
  assert.equal(app.d.querySelector('#salon-view').classList.contains('hidden'), true);
  assert.equal(app.d.querySelector('#main').classList.contains('salon-mode'), false);
  assert.equal(app.d.querySelector('#chat-view').classList.contains('salon-people-open'), false);
  assert.equal(app.d.querySelector('#salon-side-tabs'), null);
});

test('Salão do Mudae: mesmo com WebGL disponível, o palco usa a revelação sem carregar 3D', async (t) => {
  const warnings = [];
  let webglContexts = 0;
  const app = await ui(t, false, {
    // A capacidade de usar WebGL não deve ativar a antiga cena nem tentar carregá-la.
    setup: (w) => {
      w.WebGL2RenderingContext = function WebGL2RenderingContext() {};
      w.console.warn = (...args) => warnings.push(args.map(String).join(' '));
      const getContext = w.HTMLCanvasElement.prototype.getContext;
      w.HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        if (String(kind).includes('webgl')) { webglContexts++; return null; }
        return getContext.call(this, kind, ...args);
      };
    },
    reply: { 'mudae:presence': () => ({ ok: true, rollsLeft: 9, rollsMax: 10, rollResetIn: 600_000, claimReady: true, claimResetIn: 0 }), 'mudae:profile': () => ({ summary: null }) },
  });
  await app.register();
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
  app.d.querySelector('#new-server-name').value = 'Turma'; await app.clickText('Criar servidor');
  app.d.querySelector('#server-dialog .dialog-close').click();
  const st = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', icon: null, owner: true }]);
  st.channels.push({ id: 'server-1-salon', name: 'salão-mudae', type: 'text', mudae: true, topic: '', categoryId: 'text', private: false, allowedRoles: [] });
  app.deliver('state', st); await settle();
  [...app.d.querySelectorAll('.channel-entry')].find((b) => b.textContent.includes('salão-mudae')).click(); await settle(); await settle();
  assert.equal(app.d.querySelector('.salon-stage').classList.contains('gacha'), false);
  assert.equal(app.d.querySelector('.salon-gacha'), null);
  assert.equal(webglContexts, 0, 'não solicita contexto WebGL');
  assert.equal(warnings.length, 0, 'não tenta importar a antiga cena 3D');

  const now = Date.now();
  const card = { id: 176754, name: 'Frieren', series: 'Frieren', image: 'https://s4.anilist.co/x.png', value: 1149, rank: 15, rarity: 'epic' };
  const roll = { id: 'roll1', authorId: null, bot: 'mudae', by: 'c'.repeat(16), command: '$m', ts: now, mudae: { kind: 'roll', card, ownerId: null, revealAt: now + 1500, priorityUntil: now + 4500, expires: now + 46_500, rollsLeft: 8 } };
  app.deliver('chat:message', { channel: 'server-1-salon', msg: roll }); await settle();
  assert.equal(app.d.querySelector('.salon-card-ghost'), null, 'sem cena 3D não há cápsula');
  assert.equal(app.d.querySelector('.salon-card-slot .salon-card-name').textContent, 'Frieren');
});

test('Mudae no modo simplificado: o Salão vira chat com cards completos que esperam o giro e a vez de quem rodou', async (t) => {
  const app = await ui(t, false, { storage: { mudaeSimples: '1' } });
  await app.register();
  app.d.querySelector('#btn-add-server').click(); await settle();
  await app.clickText('Criar meu servidorDê um nome e convide seus amigos.');
  app.d.querySelector('#new-server-name').value = 'Turma'; await app.clickText('Criar servidor');
  app.d.querySelector('#server-dialog .dialog-close').click();
  const st = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', icon: null, owner: true }]);
  st.channels.push({ id: 'server-1-salon', name: 'salão-mudae', type: 'text', mudae: true, topic: '', categoryId: 'text', private: false, allowedRoles: [] });
  app.deliver('state', st); await settle();
  [...app.d.querySelectorAll('.channel-entry')].find((b) => b.textContent.includes('salão-mudae')).click(); await settle();
  assert.equal(app.d.querySelector('#salon-view').classList.contains('hidden'), true, 'sem a tela do Salão');
  assert.equal(app.d.querySelector('#btn-salon').classList.contains('hidden'), false, 'com o botão para voltar ao Salão');
  // Continua contando como estar no Salão: é assim que o cristal chega no modo simplificado.
  assert.deepEqual(JSON.parse(JSON.stringify(app.events.filter((e) => e.event === 'mudae:presence').map((e) => e.payload))), [{ channel: 'server-1-salon', simple: true }]);

  const now = Date.now();
  const card = { id: 'g1', name: 'Geralt of Rivia', series: 'The Witcher', image: 'https://images.igdb.com/x.jpg', value: 900, rank: 4, rarity: 'legendary', source: 'g' };
  const roll = { id: 'r1', authorId: null, bot: 'mudae', by: 'c'.repeat(16), command: '$wg', ts: now, mudae: { kind: 'roll', card, ownerId: null, revealAt: now + 400, priorityUntil: now + 1000, expires: now + 45_400, rollsLeft: 5 } };
  app.deliver('chat:message', { channel: 'server-1-salon', msg: roll }); await settle();
  const button = () => app.d.querySelector('[data-id="r1"] .mudae-claim');
  assert.ok(app.d.querySelector('[data-id="r1"] .mudae-card'), 'card completo no chat, como no Mudae original');
  assert.equal(app.d.querySelector('[data-id="r1"] .mudae-series').textContent, 'The Witcher');
  assert.equal(app.d.querySelector('[data-id="r1"] .mudae-series [role="img"]').getAttribute('aria-label'), 'Jogos', 'o ícone da fonte fala o nome dela');
  assert.equal(app.d.querySelector('[data-id="r1"] .mudae-rarity-tag').textContent, 'Lendário');
  assert.match(button().textContent, /Girando…/);
  assert.equal(button().disabled, true);
  await new Promise((r) => setTimeout(r, 650));
  assert.match(button().textContent, /Vez de/);
  assert.equal(button().disabled, true);
  await new Promise((r) => setTimeout(r, 700));
  assert.match(button().textContent, /^Casar/);
  assert.equal(button().disabled, false);

  // Voltar ao Salão pelo botão do topo.
  app.d.querySelector('#btn-salon').click(); await settle();
  assert.equal(app.w.localStorage.getItem('mudaeSimples'), '0');
  assert.equal(app.d.querySelector('#salon-view').classList.contains('hidden'), false);
  assert.ok(app.d.querySelector('[data-id="r1"] .mudae-roll-line'), 'no Salão o roll vira linha compacta');
});

// Respostas falsas para as rotas de recuperação; guarda o corpo de cada pedido.
function recoveryFetch(replies) {
  const requests = [];
  return {
    requests,
    setup(w) {
      const original = w.fetch;
      w.fetch = async (url, request) => {
        if (!replies[url]) return original(url, request);
        requests.push({ url, body: JSON.parse(request.body) });
        return { json: async () => replies[url] };
      };
    },
  };
}

test('cadastro mostra o e-mail opcional com o aviso e envia o que foi digitado', async (t) => {
  const app = await ui(t, false, { hash: '#criar-conta', mailEnabled: true });
  const label = app.d.querySelector('#login-email-label');
  assert.equal(label.classList.contains('hidden'), false);
  assert.match(label.textContent, /opcional/);
  assert.match(label.textContent, /não dá para recuperar a conta/);
  assert.match(app.d.querySelector('#login-subtitle').textContent, /e-mail é opcional/);
  assert.equal(app.d.querySelector('#login-forgot').classList.contains('hidden'), true);
  app.d.querySelector('#login-email').value = ' ana@exemplo.com ';
  await app.register();
  assert.equal(app.events.find((e) => e.event === 'auth').payload.email, 'ana@exemplo.com');
});

test('sem envio de e-mail, o login não mostra o campo de e-mail nem o Esqueci a senha', async (t) => {
  const app = await ui(t, false, { hash: '#criar-conta' });
  assert.equal(app.d.querySelector('#login-email-label').classList.contains('hidden'), true);
  app.d.querySelector('#login-switch').click(); await settle();
  assert.equal(app.d.querySelector('#login-forgot').classList.contains('hidden'), true);
});

test('Esqueci a senha pede o e-mail, envia uma vez e mostra a mesma resposta para qualquer e-mail', async (t) => {
  const fake = recoveryFetch({ '/password/forgot': { ok: true } });
  const app = await ui(t, false, { hash: '#entrar', mailEnabled: true, setup: fake.setup });
  const link = app.d.querySelector('#login-forgot');
  assert.equal(link.classList.contains('hidden'), false);
  assert.equal(link.getAttribute('href'), '#esqueci');
  app.w.location.hash = '#esqueci'; await settle();
  assert.equal(app.d.querySelector('#forgot-form').classList.contains('hidden'), false);
  assert.equal(app.d.querySelector('#login-form').classList.contains('hidden'), true);
  const form = app.d.querySelector('#forgot-form');
  app.d.querySelector('#forgot-email').value = 'errado';
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.match(app.d.querySelector('#forgot-status').textContent, /e-mail válido/);
  assert.equal(fake.requests.length, 0);
  app.d.querySelector('#forgot-email').value = ' ana@exemplo.com ';
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true }));
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(fake.requests, [{ url: '/password/forgot', body: { email: 'ana@exemplo.com' } }]);
  assert.match(app.d.querySelector('#forgot-status').textContent, /Se houver uma conta com esse e-mail/);
});

test('link de senha nova abre Criar senha nova, tira o token do endereço e entra com a sessão nova', async (t) => {
  const token = 'c'.repeat(64);
  const fake = recoveryFetch({ '/password/reset': { ok: true, token: 'fake-ui-token', name: 'Ana' } });
  const app = await ui(t, false, { hash: '#redefinir=' + token, token: 'sessao-antiga', mailEnabled: true, setup: fake.setup });
  assert.equal(app.w.location.hash, '#nova-senha');
  assert.equal(app.d.documentElement.classList.contains('show-landing'), false);
  assert.equal(app.d.querySelector('#reset-form').classList.contains('hidden'), false);
  assert.equal(app.events.some((e) => e.event === 'auth'), false, 'não entra com a sessão guardada antes de criar a senha');
  const form = app.d.querySelector('#reset-form');
  app.d.querySelector('#reset-password').value = 'nova1';
  app.d.querySelector('#reset-confirm').value = 'nova2';
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.match(app.d.querySelector('#reset-status').textContent, /não coincidem/);
  assert.equal(fake.requests.length, 0);
  app.d.querySelector('#reset-confirm').value = 'nova1';
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true }));
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(fake.requests, [{ url: '/password/reset', body: { token, next: 'nova1', confirm: 'nova1' } }]);
  assert.deepEqual(app.events.find((e) => e.event === 'auth').payload.token, 'fake-ui-token');
  assert.equal(app.d.querySelector('#app').classList.contains('hidden'), false);
  assert.equal(app.w.location.hash, '');
});

test('link de confirmação confirma o e-mail e abre o login de quem não está conectado', async (t) => {
  const token = 'd'.repeat(64);
  const fake = recoveryFetch({ '/email/confirm': { ok: true } });
  const app = await ui(t, false, { hash: '#confirmar=' + token, mailEnabled: true, setup: fake.setup });
  await settle();
  assert.deepEqual(fake.requests, [{ url: '/email/confirm', body: { token } }]);
  assert.equal(app.w.location.hash, '#entrar');
  assert.equal(app.d.documentElement.classList.contains('show-landing'), false);
  assert.match(app.d.querySelector('#login-notice').textContent, /E-mail confirmado/);
});

test('Minha conta: adicionar o e-mail não pede a senha atual e mostra se está confirmado', async (t) => {
  const app = await ui(t, false, { mailEnabled: true, reply: {
    'account:email': (payload) => payload.email ? { ok: true, email: payload.email, emailVerified: false, sent: true } : { ok: true, email: null, emailVerified: false, sent: false },
    'account:email:resend': () => ({ ok: true, email: 'ana@exemplo.com', emailVerified: false, sent: true }),
  } });
  await app.register();
  app.d.querySelector('#btn-settings').click(); await settle();
  app.d.querySelector('#tab-account').click(); await settle();
  const form = app.d.querySelector('#account-email-form');
  const state = app.d.querySelector('#account-email-state');
  assert.equal(form.classList.contains('hidden'), false);
  assert.match(state.textContent, /não dá para recuperar a conta/);
  assert.equal(app.d.querySelector('#account-email-remove').classList.contains('hidden'), true);

  assert.equal(app.d.querySelector('#account-email-password'), null, 'sem campo de senha atual');
  assert.doesNotMatch(form.textContent, /senha atual/i);
  app.d.querySelector('#account-email-input').value = 'ana@exemplo.com';
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(app.events.find((e) => e.event === 'account:email').payload)), { email: 'ana@exemplo.com' });
  assert.match(app.d.querySelector('#account-email-status').textContent, /link de confirmação/);
  assert.match(state.textContent, /Não confirmado/);
  assert.equal(app.d.querySelector('#account-email-resend').classList.contains('hidden'), false);
  assert.equal(app.d.querySelector('#account-email-remove').classList.contains('hidden'), false);

  app.d.querySelector('#account-email-resend').click(); await settle();
  assert.match(app.d.querySelector('#account-email-status').textContent, /outro link/);

  // O link foi aberto em outro aparelho: o servidor avisa esta sessão.
  app.deliver('account:email', { email: 'ana@exemplo.com', emailVerified: true });
  await settle();
  assert.match(state.textContent, /Confirmado/);
  assert.equal(app.d.querySelector('#account-email-resend').classList.contains('hidden'), true);
});

test('Minha conta: sem envio de e-mail no servidor, a seção fica escondida', async (t) => {
  const app = await ui(t);
  await app.register();
  app.d.querySelector('#btn-settings').click(); await settle();
  app.d.querySelector('#tab-account').click(); await settle();
  assert.equal(app.d.querySelector('#account-email-form').classList.contains('hidden'), true);
});

test('cadastro com e-mail avisa se o link de confirmação saiu ou se é preciso reenviar', async (t) => {
  const app = await ui(t, false, { hash: '#criar-conta', mailEnabled: true });
  app.d.querySelector('#login-email').value = 'ana@exemplo.com';
  await app.register();
  app.deliver('account:email', { email: 'ana@exemplo.com', emailVerified: false, signup: true, sent: true });
  await settle();
  assert.match(app.d.querySelector('#toast').textContent, /Enviamos um link para ana@exemplo\.com/);
  app.deliver('account:email', { email: 'ana@exemplo.com', emailVerified: false, signup: true, sent: false });
  await settle();
  assert.match(app.d.querySelector('#toast').textContent, /Não conseguimos enviar.*Minha conta/);
  app.d.querySelector('#btn-settings').click(); await settle();
  app.d.querySelector('#tab-account').click(); await settle();
  const state = app.d.querySelector('#account-email-state').textContent;
  assert.match(state, /Não confirmado/);
  assert.doesNotMatch(state, /enviamos/i, 'não afirma que o e-mail saiu');
});

test('link de senha nova num navegador conectado: Pedir outro link e Voltar para o login trocam o cartão', async (t) => {
  const fake = recoveryFetch({ '/password/reset': { error: 'Este link expirou ou já foi usado. Peça outro em Esqueci a senha.' } });
  const app = await ui(t, false, { hash: '#redefinir=' + 'e'.repeat(64), token: 'sessao-antiga', mailEnabled: true, setup: fake.setup });
  assert.equal(app.d.querySelector('#reset-form').classList.contains('hidden'), false);
  app.w.location.hash = '#esqueci'; await settle();
  assert.equal(app.d.querySelector('#forgot-form').classList.contains('hidden'), false);
  assert.equal(app.d.querySelector('#reset-form').classList.contains('hidden'), true);
  app.w.location.hash = '#entrar'; await settle();
  assert.equal(app.d.querySelector('#login-form').classList.contains('hidden'), false);
  assert.equal(app.d.querySelector('#forgot-form').classList.contains('hidden'), true);
  assert.equal(app.events.some((e) => e.event === 'auth'), false);
});

test('Minha conta: trocar a senha não pede a senha atual', async (t) => {
  const app = await ui(t, false, { reply: { 'account:password': () => ({ ok: true }) } });
  await app.register();
  app.d.querySelector('#btn-settings').click(); await settle();
  app.d.querySelector('#tab-account').click(); await settle();
  const form = app.d.querySelector('#account-password-form');
  assert.equal(app.d.querySelector('#account-password-current'), null, 'sem campo de senha atual');
  assert.doesNotMatch(form.textContent, /senha atual/i);
  app.d.querySelector('#account-password-next').value = 'nova1';
  app.d.querySelector('#account-password-confirm').value = 'nova2';
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.match(app.d.querySelector('#account-password-status').textContent, /não coincidem/);
  assert.equal(app.events.some((e) => e.event === 'account:password'), false);
  app.d.querySelector('#account-password-confirm').value = 'nova1';
  form.dispatchEvent(new app.w.Event('submit', { bubbles: true, cancelable: true })); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(app.events.find((e) => e.event === 'account:password').payload)), { next: 'nova1', confirm: 'nova1' });
  assert.match(app.d.querySelector('#account-password-status').textContent, /Senha trocada/);
});

test('conta nova ganha a boas-vindas, que não aparece por cima de quem já começou a mexer', async (t) => {
  const app = await ui(t); await app.register();
  await new Promise((resolve) => setTimeout(resolve, 700));
  const dialog = app.d.querySelector('#server-dialog');
  assert.match(dialog.textContent, /Bem-vindo\(a\) ao Resenhex, Ana!/);
  assert.match(dialog.textContent, /Deixe o perfil com a sua cara/);
  await app.clickText('Bora!');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(app.d.querySelector('#server-dialog'), null);

  const busy = await ui(t); await busy.register();
  busy.d.querySelector('#btn-add-server').click();
  busy.d.querySelector('#server-dialog .dialog-close').click();
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(busy.d.querySelector('#server-dialog'), null);
});

test('enquete no chat da sala de voz: o + cria, a mensagem mostra as opções com a foto de quem votou e um toque vota', async (t) => {
  const app = await ui(t);
  await app.register();
  app.w.Sounds.play = () => {};
  const s = snapshot('server-1', 'Turma', [{ id: 'server-1', name: 'Turma', owner: true }]);
  s.categories.push({ id: 'voice', name: 'Voz' });
  s.channels.push({ id: 'room-1', name: 'Sala 1', type: 'voice', categoryId: 'voice', allowedRoles: [] });
  app.setSnapshot(s); await settle();
  const d = app.d;

  // No chat de texto comum, o + continua abrindo direto a escolha de arquivo.
  assert.equal(d.querySelector('#btn-attach').getAttribute('aria-label'), 'Enviar arquivo');
  d.querySelector('[aria-label="Abrir o chat de Sala 1"]').click(); await settle();
  assert.equal(d.querySelector('#btn-attach').getAttribute('aria-label'), 'Enviar arquivo ou criar enquete');
  d.querySelector('#btn-attach').click();
  const createItem = [...d.querySelectorAll('#context-menu .menu-item')].find((b) => b.textContent === 'Criar enquete');
  assert.ok(createItem);
  createItem.click(); await settle();
  const form = d.querySelector('.poll-creator');
  assert.ok(form);
  const inputs = form.querySelectorAll('.poll-input');
  inputs[0].value = 'Qual jogo?';
  inputs[1].value = 'Valorant';
  inputs[2].value = 'LoL';
  form.querySelector('.poll-duration input[value="0"]').click();
  form.querySelector('.btn-primary').click(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(app.events.find((e) => e.event === 'poll:create').payload)), { channel: 'room-1', question: 'Qual jogo?', options: ['Valorant', 'LoL'], duration: 0 });

  app.deliver('chat:message', { channel: 'room-1', msg: { id: 'poll-1', authorId: userId, text: '', ts: Date.now(),
    poll: { question: 'Qual jogo?', options: [{ text: 'Valorant', votes: [userId] }, { text: 'LoL', votes: [] }], endsAt: null, ended: null } } });
  await settle();
  const options = d.querySelectorAll('[data-id="poll-1"] .poll-option');
  assert.equal(options.length, 2);
  assert.equal(options[0].classList.contains('mine'), true);
  assert.equal(options[0].querySelectorAll('.poll-avatar').length, 1, 'a foto de quem votou');
  assert.equal(options[0].querySelector('.poll-count').textContent, '100%');
  assert.equal(d.querySelector('[data-id="poll-1"] .msg-actions [aria-label="Editar"]'), null, 'enquete não se edita');
  options[1].click(); await settle();
  assert.deepEqual({ ...app.events.find((e) => e.event === 'poll:vote').payload }, { channel: 'room-1', id: 'poll-1', option: 1 });
});

test('Novidades: a 2.7.5 mostra a cena do minuto no DJ e, sem animação, a foto parada no ponto escolhido', async (t) => {
  const app = await ui(t);
  const { d } = app;
  await app.register();
  // A versão mais recente tem outro conteúdo: a janela abre nela, e a cena do DJ é da 2.7.5.
  const pick = (v) => [...d.querySelectorAll('#changelog .cl-version')].find((b) => b.textContent.includes(v)).click();
  // Com animação, a cena começa com a música tocando, antes de alguém mexer na barra.
  d.querySelector('#settings-version').click(); await settle();
  pick('v2.7.5'); await settle();
  assert.equal(d.querySelector('#changelog .djd-stage .dj-elapsed').textContent, '0:42');
  assert.equal(d.querySelector('#changelog .djd-stage .dj-marks').children.length, 0);
  assert.match(d.querySelector('#changelog .djd-stage .dj-last').textContent, /^Bia colocou/);
  d.querySelector('#changelog .cl-close').click();
  d.documentElement.dataset.reduceMotion = 'true';
  d.querySelector('#settings-version').click(); await settle();
  pick('v2.7.5'); await settle();
  const showcase = d.querySelector('#changelog .cl-showcase');
  assert.ok(showcase, 'a 2.7.5 tem a cena');
  assert.match(showcase.querySelector('figcaption').textContent, /^Escolher o minuto no DJ\. Arraste a barra e solte/);
  const stage = showcase.querySelector('.djd-stage');
  assert.equal(stage.getAttribute('role'), 'img');
  assert.match(stage.getAttribute('aria-label'), /arrasta a linha do tempo do DJ/);
  assert.equal(stage.querySelectorAll('button, input, a, [tabindex]').length, 0, 'é só desenho: nada para clicar');
  assert.equal(stage.querySelector('.dj-elapsed').textContent, '2:51');
  assert.equal(stage.querySelector('.dj-total').textContent, '3:58');
  assert.equal(stage.querySelectorAll('.dj-mark').length, 1);
  assert.equal(stage.querySelector('.dj-mark').style.left, '72%');
  assert.equal(stage.querySelector('.dj-mark .avatar').textContent, 'A', 'a foto (ou a inicial) de quem está lendo');
  assert.equal(stage.querySelector('.dj-last').textContent, 'Ana pulou para 2:51');
  // Outra versão, sem cena: a janela não mostra nada no lugar.
  [...d.querySelectorAll('#changelog .cl-version')].find((b) => b.textContent.includes('v2.7.0')).click(); await settle();
  assert.equal(d.querySelector('#changelog .cl-showcase'), null);
});
