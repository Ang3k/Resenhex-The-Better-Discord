// Sons do app. Os da chamada são arquivos curtos de public/sfx/chamada (tools/sons-chamada.py) e o soundboard toca
// gravações CC0 de public/sfx/board (tools/sons.js), os dois com a versão sintetizada de reserva se um arquivo falhar.
// Os outros (menções, toque de ligação, Mudae) são gerados na hora com Web Audio. A escolha e o volume do som das
// mensagens ficam em notify-sounds.js.
window.Sounds = (() => {
  let ctx = null;
  let callBus = null; // saída única da chamada, quando ligada (ver callOutput no app.js)
  const destination = () => callBus || ctx.destination;
  let enabled = localStorage.getItem('sounds') !== 'false';
  let boardOutput = null;
  let boardEpoch = 0;
  const customBuffers = new Map();

  // Cada som é uma sequência de notas: [frequência em Hz, início em s, duração em s].
  // De join a pollEnd (menos message), só tocam se o arquivo de public/sfx/chamada não chegar.
  const PRESETS = {
    join: [[587, 0, 0.1], [880, 0.09, 0.14]],
    leave: [[880, 0, 0.1], [587, 0.09, 0.14]],
    mute: [[440, 0, 0.07], [330, 0.06, 0.09]],
    unmute: [[330, 0, 0.07], [440, 0.06, 0.09]],
    deafen: [[392, 0, 0.08], [262, 0.07, 0.12]],
    undeafen: [[262, 0, 0.08], [392, 0.07, 0.12]],
    stream: [[523, 0, 0.08], [659, 0.07, 0.08], [784, 0.14, 0.12]],
    message: [[740, 0, 0.07]],
    // Enquete na chamada: abriu (duas notas) e acabou (subida curta, o resultado).
    pollOpen: [[659, 0, 0.08], [880, 0.08, 0.12]],
    pollEnd: [[784, 0, 0.08], [988, 0.09, 0.08], [1319, 0.18, 0.22]],
    // Salão do Mudae: tique da roleta, revelação por raridade, casamento e a fanfarra do lendário.
    mudaeTick: [[1568, 0, 0.025]],
    mudaeCommon: [[523, 0, 0.1], [659, 0.07, 0.14]],
    mudaeRare: [[587, 0, 0.09], [740, 0.07, 0.09], [880, 0.14, 0.18]],
    mudaeEpic: [[523, 0, 0.09], [659, 0.07, 0.09], [784, 0.14, 0.09], [1047, 0.21, 0.3]],
    mudaeLegendary: [[523, 0, 0.11], [659, 0.1, 0.11], [784, 0.2, 0.11], [1047, 0.3, 0.16], [784, 0.47, 0.09], [1047, 0.56, 0.55], [1319, 0.56, 0.55], [1568, 0.7, 0.45]],
    mudaeClaim: [[880, 0, 0.08], [1175, 0.08, 0.08], [1760, 0.16, 0.26]],
    // Forja: o fogo subindo (notas graves que sobem) e a batida do martelo na bigorna (metal curto e agudo).
    mudaeForge: [[98, 0, 0.22], [131, 0.12, 0.24], [175, 0.26, 0.26], [262, 0.42, 0.32]],
    mudaeHammer: [[1760, 0, 0.03], [2489, 0, 0.05], [880, 0.01, 0.09]],
    // Superpoderes: usar um poder (um brilho que sobe), o cadeado travando (clique e batida grave),
    // a corda do Laço (subida rápida) e o poder ganho (fanfarra curta).
    mudaePower: [[784, 0, 0.07], [1175, 0.06, 0.09], [1568, 0.13, 0.18]],
    mudaeLock: [[1245, 0, 0.03], [311, 0.02, 0.07], [233, 0.07, 0.12]],
    mudaeLasso: [[392, 0, 0.06], [587, 0.05, 0.06], [880, 0.1, 0.06], [1319, 0.15, 0.12]],
    mudaeUnlock: [[659, 0, 0.1], [880, 0.09, 0.1], [1319, 0.18, 0.12], [1760, 0.3, 0.4], [1319, 0.3, 0.4]],
    // Gacha 3D: o botão da máquina, a cápsula quicando, balançando, travando (lendário) e abrindo.
    gachaClack: [[196, 0, 0.035], [147, 0.12, 0.035], [196, 0.24, 0.035], [147, 0.36, 0.035]],
    gachaBounce: [[262, 0, 0.06]],
    gachaWobble: [[392, 0, 0.05], [349, 0.09, 0.07]],
    gachaLock: [[1047, 0, 0.05], [1047, 0.12, 0.05], [1047, 0.24, 0.05], [1568, 0.4, 0.2]],
    gachaPop: [[784, 0, 0.04], [1568, 0.03, 0.12]],
  };

  // Sons de notificação com timbre de sino de vidro: cada nota soma alguns harmônicos que somem
  // mais rápido que a fundamental, passa por um filtro que tira o brilho áspero e ganha um eco curto.
  // [frequência em Hz, início em s, duração do decaimento em s, volume relativo]
  const CHIMES = {
    mention: [[784, 0, 0.32, 0.8], [1175, 0.085, 0.75, 1]],
    // Chamada privada: o toque de quem recebe (duas subidas, como um telefone) e a espera de quem liga.
    ring: [[659, 0, 0.3, 0.75], [988, 0.14, 0.55, 0.9], [659, 0.62, 0.3, 0.75], [988, 0.76, 0.75, 0.9]],
    ringback: [[523, 0, 0.9, 0.45], [659, 0.02, 0.9, 0.3]],
  };
  const PARTIALS = [[1, 1, 1], [2, 0.22, 0.45], [3, 0.07, 0.3], [4.2, 0.03, 0.18]]; // [múltiplo, volume, fração do decaimento]

  // Mensagem e ligação saem na altura dos avisos do Windows (~-17,5 LUFS; até 22/12/2026 eram -30 e -33, muito baixas).
  const CHIME_GAIN = { mention: 0.29, ring: 0.33 };
  let ringVolume = 1; // Notificações e sons > Volume do toque de ligação

  function chime(c, out, name, at, volume = 1) {
    if (!(volume > 0)) return;
    const notes = CHIMES[name], bus = c.createGain();
    bus.gain.value = (CHIME_GAIN[name] || 0.07) * volume;
    const lowpass = c.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 4200;
    lowpass.Q.value = 0.5;
    const echo = c.createDelay(0.5);
    echo.delayTime.value = 0.13;
    const feedback = c.createGain();
    feedback.gain.value = 0.22;
    const echoTone = c.createBiquadFilter();
    echoTone.type = 'lowpass';
    echoTone.frequency.value = 2200;
    bus.connect(lowpass).connect(out);
    lowpass.connect(echo).connect(echoTone).connect(feedback).connect(echo);
    echoTone.connect(out);
    let end = at;
    for (const [freq, start, decay, level] of notes) {
      for (const [ratio, vol, share] of PARTIALS) {
        const t0 = at + start;
        const t1 = t0 + Math.max(0.06, decay * share);
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.frequency.value = freq * ratio;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(vol * level, t0 + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, t1);
        osc.connect(gain).connect(bus);
        osc.start(t0);
        osc.stop(t1 + 0.02);
        osc.onended = () => { osc.disconnect(); gain.disconnect(); };
        end = Math.max(end, t1);
      }
    }
    // Desliga a cadeia depois que o eco some.
    const silence = c.createConstantSource();
    silence.offset.value = 0;
    silence.connect(out);
    silence.start(at);
    silence.stop(end + 1);
    silence.onended = () => { for (const node of [silence, bus, lowpass, echo, feedback, echoTone]) node.disconnect(); };
    return end + 1;
  }

  // Cristal errante, quando aparece no Salão: sininhos de vento que chegam baixinho, vão crescendo até ~45% do som
  // e somem devagar (a curva que o dono desenhou em 16/11, no espírito do aviso do cookie dourado). Cada sininho é
  // um seno quase puro, com ataque macio e cauda de 1,2 a 2 s, então eles se encostam e viram um brilho só; as notas
  // (mi maior pentatônica) sobem de leve até o pico. O sorteio é fixo, então o som sai igual toda vez.
  // Gravação aprovada: artifacts/som-cristal-cookie-2026-11-16/dourado.wav (render4.html), -26,5 LUFS.
  const CRYSTAL_S = 3.6; // duração da curva, em s
  const CRYSTAL_PEAK = 1.6; // onde fica o pico, em s
  const CRYSTAL_SCALE = [2217, 2637, 2960, 3322, 3951, 4435, 5274, 5920, 6645]; // dó#7 a sol#8
  const smoothStep = (u) => u * u * u * (u * (u * 6 - 15) + 10);
  const CRYSTAL_CURVE = Float32Array.from({ length: 512 }, (_, i) => {
    const x = i / 511 * CRYSTAL_S;
    return x < CRYSTAL_PEAK ? smoothStep(x / CRYSTAL_PEAK) : 1 - smoothStep((x - CRYSTAL_PEAK) / (CRYSTAL_S - CRYSTAL_PEAK));
  });
  const seeded = (seed) => { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); };
  // [início em s, frequência em Hz, cauda em s, volume relativo] de cada sininho. Mais juntos perto do pico.
  const CRYSTAL_TINKS = (() => {
    const r = seeded(3), list = [], count = 30, top = CRYSTAL_SCALE.length - 1;
    for (let i = 0; i < count; i++) {
      const u = (i + r() * 0.8) / count;
      const t = u < 0.62 ? CRYSTAL_PEAK * Math.pow(u / 0.62, 0.8) : CRYSTAL_PEAK + (CRYSTAL_S * 0.82 - CRYSTAL_PEAK) * ((u - 0.62) / 0.38);
      const win = Math.floor(Math.min(1, t / CRYSTAL_PEAK) * (CRYSTAL_SCALE.length - 4));
      const f = CRYSTAL_SCALE[Math.min(top, win + Math.floor(r() * 4))] * (1 + (r() - 0.5) * 0.004);
      list.push([t, f, 1.2 + r() * 0.8, 0.5 + r() * 0.5]);
    }
    return list;
  })();
  const CRYSTAL_END = Math.max(CRYSTAL_S, ...CRYSTAL_TINKS.map(([t, , decay]) => t + decay));
  // Sala macia (ruído já filtrado, sumindo em 1,2 s), montada uma vez por contexto de áudio.
  const crystalRooms = new WeakMap();
  function crystalRoom(c) {
    let buffer = crystalRooms.get(c);
    if (!buffer) {
      const r = seeded(7), len = Math.round(c.sampleRate * 1.2);
      buffer = c.createBuffer(1, len, c.sampleRate);
      const d = buffer.getChannelData(0);
      let y = 0;
      for (let i = 0; i < len; i++) { y += 0.25 * ((r() * 2 - 1) - y); d[i] = y * Math.pow(1 - i / len, 2.5); }
      crystalRooms.set(c, buffer);
    }
    const room = c.createConvolver();
    room.normalize = true;
    room.buffer = buffer;
    return room;
  }
  function crystal(c, out, at) {
    const curve = c.createGain();
    curve.gain.setValueAtTime(0, at);
    curve.gain.setValueCurveAtTime(CRYSTAL_CURVE, at, CRYSTAL_S);
    const level = c.createGain();
    level.gain.value = 0.0488;
    const lowpass = c.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 9000;
    lowpass.Q.value = 0.5;
    const room = crystalRoom(c);
    const wet = c.createGain();
    wet.gain.value = 0.3;
    curve.connect(level).connect(lowpass).connect(out);
    lowpass.connect(room).connect(wet).connect(out);
    for (const [start, freq, decay, vol] of CRYSTAL_TINKS) {
      const t0 = at + start;
      for (const [ratio, part] of freq < 3000 ? [[1, 1], [2, 0.05]] : [[1, 1]]) {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.frequency.value = freq * ratio;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, part * vol), t0 + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + decay * (ratio > 1 ? 0.4 : 1));
        osc.connect(gain).connect(curve);
        osc.start(t0);
        osc.stop(t0 + decay + 0.02);
        osc.onended = () => { osc.disconnect(); gain.disconnect(); };
      }
    }
    // Desliga a cadeia depois que o último sininho e a sala acabam.
    const silence = c.createConstantSource();
    silence.offset.value = 0;
    silence.connect(out);
    silence.start(at);
    silence.stop(at + CRYSTAL_END + 1.3);
    silence.onended = () => { for (const node of [silence, curve, level, lowpass, room, wet]) node.disconnect(); };
  }
  const SPECIAL = { mudaeCrystal: crystal };

  // ---------------- arquivos (public/sfx/board) ----------------
  const bytes = new Map(); // url -> Promise<ArrayBuffer>
  const decoded = new WeakMap(); // AudioContext -> Map(url -> Promise<AudioBuffer>)
  const fetchBytes = (url) => {
    if (!bytes.has(url)) {
      const request = fetch(url).then((r) => { if (!r.ok) throw new Error('Som indisponível'); return r.arrayBuffer(); });
      request.catch(() => bytes.delete(url));
      bytes.set(url, request);
    }
    return bytes.get(url);
  };
  // O áudio decodificado vale para um contexto; a saída da chamada pode trocar o contexto.
  function fileBuffer(c, url) {
    let cache = decoded.get(c);
    if (!cache) decoded.set(c, cache = new Map());
    if (!cache.has(url)) {
      const buffer = fetchBytes(url).then((b) => c.decodeAudioData(b.slice(0)));
      buffer.catch(() => cache.delete(url));
      cache.set(url, buffer);
    }
    return cache.get(url);
  }
  const boardUrl = (id) => `sfx/board/${id}.mp3`;
  const CALL = ['join', 'leave', 'mute', 'unmute', 'deafen', 'undeafen', 'stream', 'pollOpen', 'pollEnd'];
  const callUrl = (name) => `sfx/chamada/${name}.mp3`;
  // Baixa os sons antes de precisar, para tocarem na hora: o de entrar ao abrir o app, o resto ao entrar numa chamada.
  const preloadJoin = () => { fetchBytes(callUrl('join')); };
  const preloadCall = () => { for (const url of [...CALL.map(callUrl), ...Object.keys(BOARD).map(boardUrl)]) fetchBytes(url); };

  function play(name) {
    if (!enabled || !(PRESETS[name] || CHIMES[name] || SPECIAL[name])) return;
    try {
      ctx ||= new AudioContext(); touch();
      if (ctx.state === 'suspended') ctx.resume();
      if (CALL.includes(name)) callSound(name); else synth(name);
    } catch {
      // Sem áudio disponível: ignora.
    }
  }

  // Sem o arquivo em 0,4 s (primeira vez numa rede ruim, sem internet), toca as notas sintetizadas: um som de mutar
  // atrasado confunde mais do que ajuda.
  function callSound(name) {
    const c = ctx;
    let done = false;
    const once = (fn) => () => { if (!done) { done = true; clearTimeout(late); fn(); } };
    const reserve = once(() => synth(name));
    const late = setTimeout(reserve, 400);
    fileBuffer(c, callUrl(name)).then((buffer) => once(() => {
      const source = c.createBufferSource(), data = buffer.getChannelData(0);
      let lead = 0; // alguns navegadores deixam no começo o silêncio que o MP3 acrescenta
      while (lead < data.length && Math.abs(data[lead]) < 1e-4) lead++;
      source.buffer = buffer;
      source.connect(c === ctx ? destination() : c.destination); // a chamada pode ter trocado o contexto nesse meio tempo
      source.onended = () => source.disconnect();
      source.start(0, Math.max(0, lead / buffer.sampleRate - 0.003));
    })()).catch(reserve);
  }

  function synth(name) {
    const notes = PRESETS[name];
    try {
      const now = ctx.currentTime + 0.01;
      if (CHIMES[name]) { chime(ctx, destination(), name, now, name === 'ring' ? ringVolume : 1); return; }
      if (SPECIAL[name]) { SPECIAL[name](ctx, destination(), now); return; }
      for (const [freq, start, dur] of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0, now + start);
        gain.gain.linearRampToValueAtTime(0.12, now + start + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
        osc.connect(gain).connect(destination());
        osc.start(now + start);
        osc.stop(now + start + dur + 0.02);
      }
    } catch {
      // Sem áudio disponível: ignora.
    }
  }

  // Os sons de toque (ui-sounds.js) tocam pela mesma saída: draw(contexto, saída, quando). Se o contexto foi aberto só
  // por eles, fecha sozinho depois de 12 s parado, para não ficar um áudio ligado à toa fora da chamada.
  // seconds: quanto o som dura, no máximo (até 10). always: toca mesmo com os sons desligados (o "Ouvir" das configurações).
  let tapCtx = null, tapTimer = null;
  function through(draw, { seconds = 1, always = false } = {}) {
    if (!enabled && !always) return;
    try {
      if (!ctx) ctx = tapCtx = new AudioContext();
      lastUse = Math.max(lastUse, performance.now() - 10_000 + seconds * 1000); // seguram o contexto só enquanto tocam
      if (ctx.state === 'suspended') ctx.resume();
      draw(ctx, destination(), ctx.currentTime + 0.005);
      clearTimeout(tapTimer);
      if (ctx === tapCtx) tapTimer = setTimeout(() => { if (ctx && ctx === tapCtx) release(); }, 12_000);
    } catch {
      // Sem áudio disponível: ignora.
    }
  }

  // Repete um som até a função devolvida ser chamada (o toque de uma chamada).
  let loops = 0; // toques em repetição (chamada privada tocando)
  function loop(name, every) {
    play(name);
    loops++;
    const timer = setInterval(() => play(name), every);
    let on = true;
    return () => { clearInterval(timer); if (on) { on = false; loops--; } };
  }

  // Fora da chamada, o app fecha os contextos de áudio parados (ver releaseCallAudio no app.js). release(c):
  // deixa de usar o contexto c, que o app fecha; release(): fecha o próprio. Com ele, saem os sons decodificados
  // nele (o soundboard chega a ~50 MB). O próximo som cria outro contexto. Devolve false se ainda há som nele.
  let lastUse = 0;
  const touch = () => { lastUse = performance.now(); };
  function release(c) {
    if (!ctx || (c && ctx !== c)) return true;
    if (callBus || loops || performance.now() - lastUse < 10_000) return false;
    const old = ctx;
    ctx = null;
    if (!c) old.close().catch(() => {});
    return true;
  }

  // ---------------- efeitos sonoros (soundboard) ----------------
  // Cada efeito é sintetizado aqui mesmo (osciladores + ruído), sem arquivos de áudio.
  const BOARD = {
    grilo: { label: 'Grilo', emoji: '🦗' },
    trovao: { label: 'Trovão', emoji: '⛈️' },
    aplausos: { label: 'Aplausos', emoji: '👏' },
    badumtss: { label: 'Ba dum tss', emoji: '🥁' },
    buzina: { label: 'Buzina', emoji: '📯' },
    fail: { label: 'Fracasso', emoji: '🎺' },
    vitoria: { label: 'Vitória', emoji: '🏆' },
    suspense: { label: 'Suspense', emoji: '😱' },
  };

  function noiseBuffer(c, seconds, brown = false) {
    const buf = c.createBuffer(1, Math.ceil(c.sampleRate * seconds), c.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < d.length; i++) {
      const white = Math.random() * 2 - 1;
      if (brown) { last = (last + 0.02 * white) / 1.02; d[i] = last * 3.5; } else d[i] = white;
    }
    return buf;
  }

  function tone(c, out, { type = 'sine', freq, to, start, dur, vol = 0.3, attack = 0.01 }) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, start);
    if (to) o.frequency.exponentialRampToValueAtTime(to, start + dur);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g).connect(out);
    o.start(start);
    o.stop(start + dur + 0.05);
    o.onended = () => { o.disconnect(); g.disconnect(); };
    return o;
  }

  function noise(c, out, { start, dur, vol = 0.3, filter = 'bandpass', freq = 1000, q = 1, brown = false, attack = 0.005 }) {
    const src = c.createBufferSource();
    src.buffer = noiseBuffer(c, dur + 0.1, brown);
    const f = c.createBiquadFilter();
    f.type = filter;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(f).connect(g).connect(out);
    src.start(start);
    src.stop(start + dur + 0.1);
    src.onended = () => { src.disconnect(); f.disconnect(); g.disconnect(); };
  }

  const SYNTH = {
    grilo(c, out, t) {
      // "cri-cri-cri": pulsos agudos em trios, repetidos
      for (let chirp = 0; chirp < 6; chirp++) {
        const base = t + chirp * 0.42 + (chirp % 2) * 0.05;
        for (let p = 0; p < 4; p++) tone(c, out, { freq: 3900 + p * 75, to: 3500, start: base + p * 0.035, dur: 0.032, vol: 0.1, attack: 0.005 });
      }
    },
    trovao(c, out, t) {
      noise(c, out, { start: t, dur: 0.35, vol: 0.5, filter: 'lowpass', freq: 1800, attack: 0.002 });
      noise(c, out, { start: t + 0.05, dur: 3.2, vol: 0.9, filter: 'lowpass', freq: 260, brown: true, attack: 0.08 });
      noise(c, out, { start: t + 0.9, dur: 2.2, vol: 0.6, filter: 'lowpass', freq: 160, brown: true, attack: 0.3 });
    },
    aplausos(c, out, t) {
      for (let i = 0; i < 48; i++) {
        const at = t + i * .048 + Math.random() * .06;
        noise(c, out, { start: at, dur: 0.045 + Math.random() * 0.04, vol: 0.09 + Math.random() * 0.13, freq: 950 + Math.random() * 1700, q: 0.7, attack: .002 });
      }
      noise(c, out, { start: t + .1, dur: 2.4, vol: .045, filter: 'bandpass', freq: 1800, q: .5, attack: .2 });
    },
    badumtss(c, out, t) {
      tone(c, out, { freq: 180, to: 90, start: t, dur: 0.18, vol: 0.5 });
      tone(c, out, { freq: 140, to: 70, start: t + 0.2, dur: 0.22, vol: 0.5 });
      noise(c, out, { start: t + 0.45, dur: 1.2, vol: 0.2, filter: 'highpass', freq: 4000, attack: 0.005 });
      tone(c, out, { freq: 90, to: 50, start: t + 0.45, dur: 0.3, vol: 0.5 });
    },
    buzina(c, out, t) {
      for (const [start, dur] of [[0, 0.25], [0.32, 0.25], [0.64, 0.9]]) {
        for (const f of [440, 466, 554]) tone(c, out, { type: 'sawtooth', freq: f, start: t + start, dur, vol: 0.08, attack: 0.02 });
      }
    },
    fail(c, out, t) {
      // "wah wah wah waaah" do trombone triste
      [[311, 0], [294, 0.5], [277, 1.0]].forEach(([f, s]) => tone(c, out, { type: 'sawtooth', freq: f, start: t + s, dur: 0.45, vol: 0.12, attack: 0.05 }));
      const o = tone(c, out, { type: 'sawtooth', freq: 262, to: 240, start: t + 1.5, dur: 1.4, vol: 0.12, attack: 0.05 });
      const lfo = c.createOscillator();
      const depth = c.createGain();
      lfo.frequency.value = 6;
      depth.gain.value = 6;
      lfo.connect(depth).connect(o.frequency);
      lfo.start(t + 1.5);
      lfo.stop(t + 3);
      lfo.onended = () => { lfo.disconnect(); depth.disconnect(); };
    },
    vitoria(c, out, t) {
      [[523, 0, 0.14], [659, 0.15, 0.14], [784, 0.3, 0.14], [1047, 0.45, 0.6]].forEach(([f, s, d]) => {
        tone(c, out, { type: 'square', freq: f, start: t + s, dur: d, vol: 0.08 });
        tone(c, out, { type: 'triangle', freq: f / 2, start: t + s, dur: d, vol: 0.12 });
      });
    },
    suspense(c, out, t) {
      // "dun dun duuun"
      [[0, 0.35], [0.45, 0.35], [0.9, 1.6]].forEach(([s, d], i) => {
        const f = i === 2 ? 98 : 110;
        tone(c, out, { type: 'sawtooth', freq: f, start: t + s, dur: d, vol: 0.18, attack: 0.02 });
        tone(c, out, { type: 'sawtooth', freq: f * 1.5, start: t + s, dur: d, vol: 0.1, attack: 0.02 });
      });
    },
  };

  function stopBoard() {
    boardEpoch++;
    if (!boardOutput) return;
    const current = boardOutput; boardOutput = null;
    current.gain.gain.cancelScheduledValues(ctx.currentTime);
    current.gain.gain.setTargetAtTime(0, ctx.currentTime, .01);
    setTimeout(() => { current.gain.disconnect(); current.filter.disconnect(); current.compressor.disconnect(); }, 60);
  }
  // Gravações já chegam niveladas: só um limitador de segurança, sem tirar o brilho (natural = true).
  // Os sons sintetizados e os enviados pelos servidores passam pelo filtro e compressor de sempre.
  function output(volume, natural = false) {
    const gain = ctx.createGain(), filter = ctx.createBiquadFilter(), compressor = ctx.createDynamicsCompressor();
    filter.type = 'lowpass'; filter.frequency.value = natural ? 20000 : 9500;
    if (natural) { compressor.threshold.value = -4; compressor.knee.value = 4; compressor.ratio.value = 8; }
    else { compressor.threshold.value = -12; compressor.knee.value = 8; compressor.ratio.value = 12; }
    compressor.attack.value = .003; compressor.release.value = .12;
    gain.gain.setValueAtTime(Math.min(1, Math.max(0, Number(volume) || 0)) * .8, ctx.currentTime);
    filter.connect(compressor).connect(gain).connect(destination());
    boardOutput = { gain, filter, compressor };
    return filter;
  }
  function playBoard(id, volume = 1) {
    if (!SYNTH[id] || volume <= 0) return false;
    try {
      ctx ||= new AudioContext(); touch();
      if (ctx.state === 'suspended') ctx.resume();
      stopBoard();
      const epoch = boardEpoch, c = ctx;
      fileBuffer(c, boardUrl(id)).then((buffer) => {
        if (epoch !== boardEpoch || c !== ctx) return;
        const source = c.createBufferSource();
        source.buffer = buffer;
        source.connect(output(volume, true));
        source.onended = () => { source.disconnect(); if (epoch === boardEpoch) stopBoard(); };
        source.start(c.currentTime + 0.01);
      }).catch(() => {
        // Sem o arquivo (offline, por exemplo): a versão sintetizada.
        if (epoch !== boardEpoch || c !== ctx) return;
        SYNTH[id](c, output(volume), c.currentTime + 0.02);
        setTimeout(() => { if (epoch === boardEpoch) stopBoard(); }, 5000);
      });
      return true;
    } catch { return false; }
  }

  async function playCustom(url, volume, token) {
    if (volume <= 0 || !/^\/servers\/[a-f0-9]{16}\/sounds\/[a-f0-9]{16}$/.test(url)) return false;
    ctx ||= new AudioContext(); touch();
    stopBoard(); const epoch = boardEpoch;
    if (ctx.state === 'suspended') await ctx.resume();
    if (epoch !== boardEpoch) return false;
    if (!customBuffers.has(url)) {
      if (customBuffers.size >= 32) customBuffers.delete(customBuffers.keys().next().value);
      customBuffers.set(url, fetch(url, { headers: { 'x-token': token } }).then((r) => {
        if (!r.ok) throw new Error('Não foi possível carregar o efeito sonoro.');
        return r.arrayBuffer();
      }).then((bytes) => ctx.decodeAudioData(bytes)));
    }
    let buffer;
    try { buffer = await customBuffers.get(url); }
    catch (error) { customBuffers.delete(url); throw error; }
    if (epoch !== boardEpoch) return false;
    if (buffer.duration > 8.01) throw new Error('Efeito sonoro muito longo.');
    const source = ctx.createBufferSource(); source.buffer = buffer;
    source.connect(output(volume));
    source.onended = () => { source.disconnect(); if (epoch === boardEpoch) stopBoard(); };
    source.start(); return true;
  }

  // Efeito sonoro em duas etapas: decodeFile lê o arquivo inteiro (áudio ou vídeo) e encodeClip
  // gera o WAV só do trecho escolhido na janela de recorte.
  const MAX_SOURCE_MB = 50, MAX_SOURCE_SECONDS = 5 * 60;

  // A duração vem dos metadados antes de decodificar: um vídeo longo ocuparia muita memória.
  // NaN quando o navegador não lê os metadados; aí quem decide é a decodificação.
  function mediaDuration(file) {
    const url = URL.createObjectURL(file), media = document.createElement('audio');
    return new Promise((resolve) => {
      const done = (value) => { clearTimeout(timer); media.removeAttribute('src'); media.load(); URL.revokeObjectURL(url); resolve(value); };
      const timer = setTimeout(() => done(NaN), 10000);
      media.onloadedmetadata = () => done(media.duration);
      media.onerror = () => done(NaN);
      media.preload = 'metadata'; media.src = url;
    });
  }

  // Qualquer áudio ou vídeo que o navegador decodifique (MP3, WAV, OGG, M4A, MP4, WEBM…) vira o som em mono.
  async function decodeFile(file) {
    if (!file) throw new Error('Escolha um áudio ou vídeo.');
    if (file.size > MAX_SOURCE_MB * 1024 * 1024) throw new Error(`Escolha um arquivo de até ${MAX_SOURCE_MB} MB.`);
    const seconds = await mediaDuration(file);
    if (seconds > MAX_SOURCE_SECONDS) throw new Error('Escolha um arquivo de até 5 minutos.');
    ctx ||= new AudioContext(); touch();
    let decoded;
    try { decoded = await ctx.decodeAudioData(await file.arrayBuffer()); }
    catch {
      throw new Error(/^video\//.test(file.type) || /\.(mp4|webm|mov|mkv)$/i.test(file.name || '')
        ? 'Não deu para tirar o som desse vídeo. Ele pode estar sem áudio ou num formato que o navegador não lê.'
        : 'Formato não suportado. Tente MP3, WAV, OGG, M4A ou MP4.');
    }
    if (!decoded.length || decoded.numberOfChannels > 8) throw new Error('Não foi possível ler esse arquivo.');
    if (decoded.duration > MAX_SOURCE_SECONDS + 1) throw new Error('Escolha um arquivo de até 5 minutos.');
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
    const pcm = new Float32Array(decoded.length);
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      let sample = 0;
      for (const data of channels) sample += data[i];
      pcm[i] = sample / channels.length; peak = Math.max(peak, Math.abs(pcm[i]));
    }
    if (peak < .0001) throw new Error('Esse arquivo está sem som. Escolha outro.');
    return { pcm, peak, sampleRate: decoded.sampleRate, duration: decoded.duration };
  }

  // Corta o trecho [start, end] em segundos e manda um WAV mono de 48 kHz (até 8 s), com o volume normalizado.
  function encodeClip({ pcm, sampleRate }, start, end) {
    const rate = 48000, length = Math.max(1, Math.min(8 * rate, Math.floor((end - start) * rate))), samples = new Float32Array(length);
    let peak = 0;
    for (let i = 0; i < length; i++) {
      const position = start * sampleRate + i * sampleRate / rate, index = Math.floor(position), fraction = position - index;
      samples[i] = (pcm[index] || 0) * (1 - fraction) + (pcm[Math.min(index + 1, pcm.length - 1)] || 0) * fraction;
      peak = Math.max(peak, Math.abs(samples[i]));
    }
    if (peak < .0001) throw new Error('Esse trecho está sem som. Escolha outra parte.');
    const bytes = new ArrayBuffer(44 + length * 2), view = new DataView(bytes);
    const text = (at, value) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)); };
    text(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, length * 2, true);
    for (let i = 0; i < length; i++) {
      const fade = Math.min(1, i / 240, (length - 1 - i) / 240);
      view.setInt16(44 + i * 2, Math.round(samples[i] * .75 / peak * fade * 32767), true);
    }
    return { blob: new Blob([bytes], { type: 'audio/wav' }), duration: length / rate };
  }

  // Passa a tocar no contexto e na saída do app (a referência que tira o som do Resenhex da
  // transmissão); route(null, null) volta para a saída normal.
  // O contexto próprio dos sons, trocado pelo da chamada, fecha 15 s depois (o som mais longo tem 8 s);
  // antes ele ficava aberto até fechar o app.
  function route(context, node) {
    if (context && ctx && ctx !== context) { const old = ctx; setTimeout(() => old.close().catch(() => {}), 15_000); }
    if (context) ctx = context;
    callBus = node;
  }

  return {
    play,
    through,
    chime,
    set ringVolume(v) { ringVolume = v; },
    loop,
    route,
    release,
    preloadJoin, preloadCall,
    board: BOARD,
    playBoard,
    playCustom, decodeFile, encodeClip, stopBoard,
    get enabled() { return enabled; },
    set enabled(v) {
      enabled = !!v;
      localStorage.setItem('sounds', enabled);
    },
  };
})();
