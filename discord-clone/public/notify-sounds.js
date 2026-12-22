// Som das mensagens: os sons para escolher, o volume, quando tocar e o som próprio de cada um (Notificações e sons).
// Tudo gerado na hora com Web Audio e no mesmo volume (~-17,5 LUFS em 100%, o dos avisos do Windows; o Alerta, mais).
// O som próprio fica guardado só neste aparelho (IndexedDB), nunca vai para o servidor.
window.NotifySounds = (() => {
  const clamp = (value, fallback) => (Number.isFinite(value) ? Math.min(200, Math.max(0, value)) : fallback);
  const stored = (key, fallback) => { const v = localStorage.getItem(key); return v === null ? fallback : clamp(Number(v), fallback); };

  // Uma nota com harmônicos que somem antes dela. hold: quanto fica no volume cheio antes de sumir.
  // partials: [múltiplo, volume, fração da duração]
  function note(c, out, { freq, to = freq, start, dur, vol = 1, attack = 0.004, hold = 0, type = 'sine', partials = [[1, 1, 1]] }) {
    for (const [ratio, level, share] of partials) {
      const osc = c.createOscillator(), gain = c.createGain(), end = start + dur * share;
      osc.type = type;
      osc.frequency.setValueAtTime(freq * ratio, start);
      if (to !== freq) osc.frequency.exponentialRampToValueAtTime(to * ratio, start + dur * share * 0.45);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(vol * level, start + attack);
      if (hold) gain.gain.setValueAtTime(vol * level, start + attack + hold * share);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain).connect(out);
      osc.start(start); osc.stop(end + 0.02);
      osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    }
  }
  const WOOD = [[1, 1, 1], [3.93, 0.28, 0.22], [9.2, 0.06, 0.08]];
  const GLASS = [[1, 1, 1], [1.003, 0.5, 0.9], [2.76, 0.16, 0.35], [5.4, 0.05, 0.15]];
  const KNOCK = [[1, 1, 1], [1.59, 0.45, 0.5], [2.9, 0.22, 0.25]];
  const BRIGHT = [[1, 1, 1], [2, 0.35, 0.8], [3, 0.22, 0.6]];

  // gain: o acerto que deixa todos na mesma altura (medido em 22/12/2026).
  const SOUNDS = {
    sino: { label: 'Sino', desc: 'O de sempre, mais alto', icon: 'message' },
    gota: { label: 'Gota', desc: 'Curto e leve', icon: 'waves', gain: 0.42, draw: (c, out, t) => {
      note(c, out, { freq: 520, to: 1180, start: t, dur: 0.24, hold: 0.03 });
      note(c, out, { freq: 700, to: 1570, start: t + 0.13, dur: 0.38, hold: 0.04, vol: 0.9 });
    } },
    marimba: { label: 'Marimba', desc: 'Três notas de madeira', icon: 'music', gain: 0.46, draw: (c, out, t) => {
      [[784, 0], [1047, 0.1], [1319, 0.2]].forEach(([freq, at], i) => note(c, out, { freq, start: t + at, dur: i === 2 ? 0.5 : 0.3, attack: 0.002, partials: WOOD }));
    } },
    cristal: { label: 'Cristal', desc: 'Agudo, atravessa o barulho', icon: 'gem', gain: 0.22, draw: (c, out, t) => {
      [[1319, 0, 0.5], [1976, 0.09, 0.6], [2637, 0.18, 1]].forEach(([freq, at, dur]) => note(c, out, { freq, start: t + at, dur, partials: GLASS }));
    } },
    toque: { label: 'Toque', desc: 'Duas batidas secas', icon: 'activity', gain: 0.56, draw: (c, out, t) => {
      note(c, out, { freq: 620, start: t, dur: 0.24, attack: 0.002, partials: KNOCK });
      note(c, out, { freq: 830, start: t + 0.13, dur: 0.42, attack: 0.002, partials: KNOCK });
    } },
    alerta: { label: 'Alerta', desc: 'O mais chamativo', icon: 'alert', gain: 0.36, draw: (c, out, t) => {
      for (const at of [0, 0.36]) {
        note(c, out, { freq: 988, start: t + at, dur: 0.18, hold: 0.06, partials: BRIGHT });
        note(c, out, { freq: 1319, start: t + at + 0.11, dur: 0.32, hold: 0.1, partials: BRIGHT });
      }
    } },
    custom: { label: 'Seu som', desc: 'Um áudio ou vídeo seu', icon: 'upload' },
  };
  const DEFAULT = 'sino';

  const saved = localStorage.getItem('notifySound');
  const state = {
    notifySound: Object.hasOwn(SOUNDS, saved) ? saved : DEFAULT,
    notifyVolume: stored('notifyVolume', 100),
    ringVolume: stored('ringVolume', 100),
    notifyWhen: localStorage.getItem('notifyWhen') === 'all' ? 'all' : 'mentions',
  };
  Sounds.ringVolume = state.ringVolume / 100;

  // ---------------- o som próprio ----------------
  function store(mode, run) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('resenhex-notificacoes', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('sons');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('sons', mode), request = run(tx.objectStore('sons'));
        tx.oncomplete = () => { db.close(); resolve(request.result); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  }
  async function saveCustom(blob, name) {
    try { await store('readwrite', (sons) => sons.put(blob, 'mensagem')); }
    catch { throw new Error('Não deu para guardar o som neste aparelho. Veja se há espaço livre.'); }
    localStorage.setItem('notifySoundName', name);
  }
  const customName = () => localStorage.getItem('notifySoundName') || '';

  // O áudio enviado vai para a altura dos outros sons: mede o trecho mais forte de 0,4 s, sem deixar estourar.
  function levelOf(data, rate) {
    const size = Math.max(1, Math.round(rate * 0.4)), hop = Math.max(1, size >> 2);
    let loudest = 0, peak = 0;
    for (let from = 0; from === 0 || from + size <= data.length; from += hop) {
      let sum = 0;
      for (let i = from; i < Math.min(data.length, from + size); i++) { sum += data[i] * data[i]; peak = Math.max(peak, Math.abs(data[i])); }
      loudest = Math.max(loudest, sum / size);
    }
    return { rms: Math.sqrt(loudest), peak };
  }

  // Passa reto até 0,6 e daí em diante segura: no volume máximo nada estoura. A entrada vem dividida por RANGE.
  const RANGE = 3;
  const LIMIT = Float32Array.from({ length: 1537 }, (_, i) => {
    const x = (i / 768 - 1) * RANGE, a = Math.abs(x);
    return Math.sign(x) * (a < 0.6 ? a : 0.6 + 0.35 * Math.tanh((a - 0.6) / 0.35));
  });

  let playing = null; // a pré-escuta nova corta a anterior
  let last = 0;
  function start(id, volume, always) {
    if (!(volume > 0)) return;
    Sounds.through((c, out, at) => {
      playing?.();
      const bus = c.createGain(), limiter = c.createWaveShaper();
      limiter.curve = LIMIT;
      bus.connect(limiter).connect(out);
      const off = () => { bus.disconnect(); limiter.disconnect(); };
      const timer = setTimeout(off, 9_500);
      playing = () => { clearTimeout(timer); playing = null; bus.gain.setTargetAtTime(0, c.currentTime, 0.01); setTimeout(off, 80); };
      const synth = (name) => {
        const { draw, gain } = SOUNDS[name];
        bus.gain.value = (draw ? gain * volume : volume) / RANGE;
        if (draw) draw(c, bus, at); else Sounds.chime(c, bus, 'mention', at);
      };
      if (id !== 'custom') { synth(id); return; }
      const mine = playing;
      store('readonly', (sons) => sons.get('mensagem')).then((blob) => blob.arrayBuffer()).then((bytes) => c.decodeAudioData(bytes)).then((buffer) => {
        if (playing !== mine) return;
        const { rms, peak } = levelOf(buffer.getChannelData(0), buffer.sampleRate);
        const source = c.createBufferSource();
        source.buffer = buffer;
        bus.gain.value = Math.min(0.13 / rms * volume, RANGE / peak) / RANGE;
        source.connect(bus);
        source.onended = () => source.disconnect();
        source.start();
      }).catch(() => { if (playing === mine) { at = c.currentTime + 0.01; synth(DEFAULT); } }); // o som sumiu do aparelho: toca o de sempre
    }, { seconds: id === 'custom' ? 9 : 2, always });
  }

  return {
    SOUNDS, customName, saveCustom,
    read: () => ({ ...state }),
    apply(values) {
      for (const key of Object.keys(state)) { state[key] = values[key]; localStorage.setItem(key, state[key]); }
      Sounds.ringVolume = state.ringVolume / 100;
    },
    // direct: menção ou mensagem direta. As outras só tocam com "Todas as mensagens", e no máximo uma a cada 2 s.
    message(direct = true) {
      if (!direct && (state.notifyWhen !== 'all' || performance.now() - last < 2_000)) return;
      last = performance.now();
      start(state.notifySound, state.notifyVolume / 100, false);
    },
    preview: (id, volume) => start(id, volume / 100, true),
    previewRing: (volume) => Sounds.through((c, out, at) => Sounds.chime(c, out, 'ring', at, volume / 100), { seconds: 2, always: true }),
  };
})();
