// Sons do app. Os da interface são gerados na hora com Web Audio; o soundboard toca gravações CC0 de
// public/sfx/board (geradas por tools/sons.js), com a versão sintetizada de reserva se um arquivo falhar.
window.Sounds = (() => {
  let ctx = null;
  let callBus = null; // saída única da chamada, quando ligada (ver callOutput no app.js)
  const destination = () => callBus || ctx.destination;
  let enabled = localStorage.getItem('sounds') !== 'false';
  let boardOutput = null;
  let boardEpoch = 0;
  const customBuffers = new Map();

  // Um instrumento só para o app inteiro: uma tecla de madeira macia com um fundo de vidro. Cada nota tem o toque
  // (uma batida grave e curta, que dá o "clique bom" no dedo), o corpo (dois senos quase iguais, um de cada lado,
  // que abrem o som) e uma sala pequena. As notas são todas de mi maior pentatônica, a mesma do cristal do Mudae,
  // então dois avisos seguidos combinam. O desenho conta o que houve: abrir sobe e clareia, fechar desce e abafa.
  // Cada som: notes = [frequência em Hz, início em s, cauda em s, força]; soft = ataque em s (padrão, quase na hora);
  // tone = brilho em Hz (dois valores: o brilho anda de um até o outro); room = quanto de sala; body = timbre.
  const [E3, B3, E4, FS4, GS4, B4, CS5, E5, FS5, GS5, B5, CS6, E6, FS6, GS6, B6] =
    [164.8, 246.9, 329.6, 370, 415.3, 493.9, 554.4, 659.3, 740, 830.6, 987.8, 1108.7, 1318.5, 1480, 1661.2, 1975.5];
  const TUNES = {
    // Chamada: entrar sobe, sair desce com as mesmas notas.
    join: { tone: 3400, room: 0.3, notes: [[B4, 0, 0.34, 0.75], [E5, 0.09, 0.62, 1]] },
    leave: { tone: 2300, room: 0.24, notes: [[E5, 0, 0.24, 0.7], [B4, 0.09, 0.46, 1]] },
    // Microfone: fechado soa abafado e seco; aberto soa claro.
    mute: { tone: 1250, room: 0.06, notes: [[GS4, 0, 0.12, 0.8], [E4, 0.06, 0.2, 1]] },
    unmute: { tone: 3600, room: 0.12, notes: [[E4, 0, 0.12, 0.75], [GS4, 0.06, 0.3, 1]] },
    // Ensurdecer: a mesma ideia, com o som inteiro mergulhando (e voltando à tona).
    deafen: { tone: [2600, 320], room: 0.16, notes: [[E4, 0, 0.16, 0.8], [B3, 0.075, 0.22, 0.9], [E3, 0.15, 0.4, 1]] },
    undeafen: { tone: [420, 3600], room: 0.2, notes: [[E3, 0, 0.16, 0.9], [B3, 0.07, 0.2, 0.85], [E4, 0.14, 0.46, 1]] },
    // Alguém começou a transmitir: três degraus sobre um fundo que acende.
    stream: { tone: [1800, 4200], room: 0.34, notes: [[E4, 0, 0.8, 0.35], [E5, 0, 0.26, 0.7], [GS5, 0.085, 0.3, 0.8], [B5, 0.17, 0.75, 1]] },
    message: { tone: 3000, room: 0.2, notes: [[GS5, 0, 0.3, 1]] },
    // Menção: precisa furar a conversa sem assustar. Quinta aberta em vidro, com cauda.
    mention: { body: 'glass', tone: 4600, room: 0.42, notes: [[E5, 0, 0.36, 0.8], [B5, 0.095, 0.95, 1], [E6, 0.1, 0.6, 0.22]] },
    // Chamada privada: o toque de quem recebe (uma frase curta, que repete) e a espera de quem liga.
    ring: { body: 'glass', tone: 4200, room: 0.36, notes: [[E5, 0, 0.4, 0.8], [GS5, 0.15, 0.4, 0.85], [B5, 0.3, 0.7, 1], [E5, 0.72, 0.4, 0.75], [GS5, 0.87, 0.4, 0.85], [CS6, 1.02, 0.95, 1], [E4, 0, 0.9, 0.3], [CS5, 0.72, 0.9, 0.25]] },
    ringback: { tone: 1700, room: 0.3, soft: 0.09, notes: [[E4, 0, 1.1, 0.8], [B4, 0.03, 1.1, 0.7], [GS4, 0.55, 1.1, 0.6]] },
    // Enquete na chamada: abriu (duas notas) e acabou (subida curta, o resultado).
    pollOpen: { tone: 3400, room: 0.24, notes: [[FS5, 0, 0.22, 0.75], [B5, 0.085, 0.45, 1]] },
    pollEnd: { body: 'glass', tone: 4200, room: 0.32, notes: [[E5, 0, 0.22, 0.7], [GS5, 0.08, 0.22, 0.75], [B5, 0.16, 0.26, 0.85], [E6, 0.24, 0.7, 1]] },
    // Salão do Mudae: tique da roleta, revelação por raridade (quanto mais raro, mais vidro e mais notas),
    // casamento e a fanfarra do lendário.
    mudaeTick: { tone: 3800, room: 0, notes: [[E6, 0, 0.05, 1]] },
    mudaeCommon: { tone: 2600, room: 0.2, notes: [[B4, 0, 0.2, 0.8], [E5, 0.075, 0.34, 1]] },
    mudaeRare: { tone: 3600, room: 0.28, notes: [[E5, 0, 0.22, 0.75], [FS5, 0.075, 0.22, 0.85], [B5, 0.15, 0.5, 1]] },
    mudaeEpic: { body: 'glass', tone: 4400, room: 0.36, notes: [[E5, 0, 0.24, 0.7], [GS5, 0.075, 0.24, 0.75], [B5, 0.15, 0.28, 0.85], [E6, 0.225, 0.85, 1], [B4, 0.225, 0.8, 0.3]] },
    mudaeLegendary: { body: 'glass', tone: 5000, room: 0.45, notes: [[E5, 0, 0.3, 0.7], [GS5, 0.1, 0.3, 0.75], [B5, 0.2, 0.3, 0.8], [E6, 0.3, 0.45, 0.95], [B5, 0.47, 0.3, 0.7], [E6, 0.57, 1.4, 1], [GS6, 0.6, 1.3, 0.6], [B5, 0.57, 1.3, 0.55], [E5, 0.57, 1.5, 0.5], [E4, 0.57, 1.5, 0.45], [B6, 0.78, 1, 0.28]] },
    mudaeClaim: { body: 'glass', tone: 4600, room: 0.4, notes: [[B5, 0, 0.2, 0.75], [E6, 0.085, 0.24, 0.85], [GS6, 0.17, 0.75, 1], [E5, 0.17, 0.7, 0.35]] },
    // Forja: o fogo subindo (notas graves que sobem) e a batida do martelo na bigorna (metal curto).
    mudaeForge: { tone: [500, 2200], room: 0.3, soft: 0.04, notes: [[82.4, 0, 0.4, 1], [E3, 0.12, 0.4, 0.9], [B3, 0.26, 0.4, 0.8], [E4, 0.42, 0.65, 0.8]] },
    mudaeHammer: { body: 'metal', tone: 5200, room: 0.22, notes: [[GS5, 0, 0.26, 1], [E4, 0, 0.12, 0.6]] },
    // Superpoderes: usar um poder (um brilho que sobe), o cadeado travando (clique e batida grave),
    // a corda do Laço (subida rápida) e o poder ganho (fanfarra curta).
    mudaePower: { body: 'glass', tone: [2400, 5200], room: 0.38, notes: [[GS5, 0, 0.22, 0.7], [CS6, 0.065, 0.26, 0.8], [FS6, 0.13, 0.65, 1]] },
    mudaeLock: { body: 'metal', tone: 2600, room: 0.12, notes: [[B5, 0, 0.06, 0.5], [E4, 0.03, 0.14, 0.8], [B3, 0.08, 0.26, 1]] },
    mudaeLasso: { tone: [1800, 4600], room: 0.24, notes: [[FS4, 0, 0.12, 0.7], [CS5, 0.05, 0.12, 0.8], [FS5, 0.1, 0.14, 0.9], [CS6, 0.15, 0.42, 1]] },
    mudaeUnlock: { body: 'glass', tone: 4800, room: 0.42, notes: [[E5, 0, 0.28, 0.7], [GS5, 0.09, 0.28, 0.75], [B5, 0.18, 0.3, 0.85], [E6, 0.3, 1.1, 1], [GS6, 0.32, 0.9, 0.4], [E5, 0.3, 1.1, 0.4]] },
    // Gacha 3D: o botão da máquina, a cápsula quicando, balançando, travando (lendário) e abrindo.
    gachaClack: { tone: 1500, room: 0.08, notes: [[E3, 0, 0.09, 1], [B3, 0.12, 0.08, 0.8], [E3, 0.24, 0.09, 1], [B3, 0.36, 0.08, 0.8]] },
    gachaBounce: { tone: 1500, room: 0.1, notes: [[B3, 0, 0.14, 1]] },
    gachaWobble: { tone: 2000, room: 0.12, notes: [[GS4, 0, 0.12, 0.8], [FS4, 0.09, 0.18, 1]] },
    gachaLock: { body: 'glass', tone: 3800, room: 0.28, notes: [[B5, 0, 0.12, 0.8], [B5, 0.12, 0.12, 0.85], [B5, 0.24, 0.12, 0.9], [E6, 0.4, 0.6, 1]] },
    gachaPop: { tone: 4000, room: 0.26, notes: [[B4, 0, 0.09, 0.8], [E6, 0.035, 0.4, 1]] },
  };
  // Timbres: [múltiplo da nota, volume, fração da cauda]. Os de cima somem antes, então a nota nasce clara e fica macia.
  const BODIES = {
    wood: [[2, 0.1, 0.36], [3.98, 0.12, 0.16], [9.2, 0.03, 0.06]],
    glass: [[2, 0.18, 0.5], [2.99, 0.08, 0.34], [5.42, 0.06, 0.2]],
    metal: [[2.76, 0.4, 0.62], [5.4, 0.16, 0.36], [8.9, 0.05, 0.2]],
  };
  const FELT = 2.2; // força do encostar da baqueta
  // Volume de cada som, acertado com medidor (LUFS do trecho mais alto): menção -23,5, entrar -25, mutar -27.
  const VOLUME = { join: 1.26, leave: 0.96, mute: 1.07, unmute: 1.06, deafen: 1.02, undeafen: 1.09, stream: 1.09, message: 0.86, mention: 1.36, ring: 1.18, ringback: 0.55, pollOpen: 1.1, pollEnd: 1.11, mudaeTick: 1, mudaeCommon: 1.01, mudaeRare: 1.13, mudaeEpic: 1.17, mudaeLegendary: 1.24, mudaeClaim: 1.13, mudaeForge: 1.51, mudaeHammer: 1.05, mudaePower: 0.93, mudaeLock: 1, mudaeLasso: 0.94, mudaeUnlock: 1.27, gachaClack: 1.22, gachaBounce: 1.07, gachaWobble: 1.01, gachaLock: 1.17, gachaPop: 1.12 };

  function tune(c, out, { notes, tone, room = 0, body = 'wood', soft = 0.005 }, vol, at) {
    const end = Math.max(...notes.map(([, start, decay]) => start + decay));
    const bus = c.createGain();
    bus.gain.value = vol;
    const lowpass = c.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.Q.value = 0.4;
    const [from, to] = Array.isArray(tone) ? tone : [tone, tone];
    lowpass.frequency.setValueAtTime(from, at);
    if (to !== from) lowpass.frequency.exponentialRampToValueAtTime(to, at + end * 0.45);
    bus.connect(lowpass).connect(out);
    const chain = [bus, lowpass];
    if (room) {
      const space = crystalRoom(c), wet = c.createGain();
      wet.gain.value = room * 1.6;
      lowpass.connect(space).connect(wet).connect(out);
      chain.push(space, wet);
    }
    // Um seno com ataque macio e cauda que some sozinha (nunca começa nem termina num estalo).
    const voice = (freq, t0, decay, level, { glide = 1, pan = 0, sag = false } = {}) => {
      const osc = c.createOscillator(), gain = c.createGain(), side = pan && c.createStereoPanner?.();
      osc.frequency.setValueAtTime(freq * glide, t0);
      if (glide !== 1) osc.frequency.exponentialRampToValueAtTime(freq, t0 + 0.03);
      if (sag) osc.frequency.linearRampToValueAtTime(freq * 0.9972, t0 + decay);
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(level, t0 + soft);
      if (sag) gain.gain.exponentialRampToValueAtTime(level * 0.38, t0 + soft + Math.min(0.09, decay * 0.3));
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(soft + 0.03, decay));
      osc.connect(gain);
      if (side) { side.pan.value = pan; gain.connect(side).connect(bus); } else gain.connect(bus);
      osc.start(t0);
      osc.stop(t0 + Math.max(soft + 0.03, decay) + 0.02);
      osc.onended = () => { osc.disconnect(); gain.disconnect(); if (side) side.disconnect(); };
    };
    for (const [freq, start, decay, level] of notes) {
      const t0 = at + start;
      // O corpo cai em duas fases (rápido, depois devagar) e a afinação cede um fio, como numa tecla de verdade.
      voice(freq * 0.9985, t0, decay, level * 0.55, { glide: 1.012, pan: -0.5, sag: soft < 0.02 });
      voice(freq * 1.0015, t0, decay * 0.92, level * 0.55, { glide: 1.012, pan: 0.5, sag: soft < 0.02 });
      for (const [ratio, part, share] of BODIES[body]) if (freq * ratio < 9000) voice(freq * ratio, t0, decay * share, level * part);
      if (soft >= 0.02) continue;
      // O toque: a batida grave e o encostar da baqueta (20 ms do ruído macio da sala, sem agudo).
      voice(Math.max(90, freq * 0.25), t0, 0.05, level * 0.34, { glide: 1.9 });
      const felt = c.createBufferSource(), tap = c.createGain(), dull = c.createBiquadFilter();
      crystalRoom(c);
      felt.buffer = crystalRooms.get(c);
      dull.type = 'bandpass';
      dull.frequency.value = Math.min(1700, freq * 1.6);
      dull.Q.value = 0.8;
      tap.gain.setValueAtTime(0, t0);
      tap.gain.linearRampToValueAtTime(level * FELT, t0 + 0.002);
      tap.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.028);
      felt.connect(dull).connect(tap).connect(bus);
      felt.start(t0, 0.02, 0.04);
      felt.onended = () => { felt.disconnect(); dull.disconnect(); tap.disconnect(); };
    }
    // Desliga a cadeia depois que a última nota e a sala acabam.
    const silence = c.createConstantSource();
    silence.offset.value = 0;
    silence.connect(out);
    silence.start(at);
    silence.stop(at + end + 1.3);
    silence.onended = () => { silence.disconnect(); for (const node of chain) node.disconnect(); };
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
  // Baixa os efeitos antes de precisar (ao entrar numa chamada), para tocarem na hora.
  const preloadBoard = () => { for (const id of Object.keys(BOARD)) fetchBytes(boardUrl(id)); };

  function play(name) {
    if (!enabled || !(TUNES[name] || SPECIAL[name])) return;
    try {
      ctx ||= new AudioContext(); touch();
      if (ctx.state === 'suspended') ctx.resume();
      synth(name);
    } catch {
      // Sem áudio disponível: ignora.
    }
  }

  function synth(name) {
    const now = ctx.currentTime + 0.01;
    if (SPECIAL[name]) SPECIAL[name](ctx, destination(), now);
    else tune(ctx, destination(), TUNES[name], 0.1 * (VOLUME[name] ?? 1), now);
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
    loop,
    route,
    release,
    preloadBoard,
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
