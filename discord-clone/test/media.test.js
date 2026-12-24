const test = require('node:test');
const assert = require('node:assert/strict');
const { applyPatch } = require('../public/state-patch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { io } = require('socket.io-client');
const policy = require('../public/media-policy');
const { PNG } = require('pngjs');

test('stream overlay includes resolution, FPS, Mbps and codec for every viewer count', () => {
  const first = { width: 1920, height: 1080, fps: 30, bitrate: 2_000_000, codec: 'VP8' };
  assert.equal(policy.formatVideoStats([first]), '1920×1080 · 30 fps · 2,0 Mbps · VP8');
  assert.equal(policy.formatVideoStats([first, { width: 1280, height: 720, fps: 24, bitrate: 1_000_000, codec: 'VP8' }], true), '720–1080p · 24–30 fps · 3,0 Mbps total · VP8');
  assert.match(policy.formatVideoStats([{ ...first, bitrate: null }]), /Medindo Mbps/);
  assert.equal(policy.formatVideoStats([{ ...first, fps: 57.4, sourceFps: 58.2 }]), '1920×1080 · 57 fps · captura 58 fps · 2,0 Mbps · VP8');
});

test('the 60 fps profile asks the screen capture for 64 fps and keeps the encoder at 60', () => {
  const movement = policy.presets.p1080_60;
  assert.equal(policy.captureFps(movement.fps), 64);
  assert.equal(policy.screenEncoding(movement, 8_000_000, {}).maxFramerate, 60);
  assert.equal(policy.encoding(movement, 8_000_000).maxFramerate, 60);
  // A 30 fps a captura já chega perto do pedido; acima disso o codificador descartaria quadros.
  assert.equal(policy.captureFps(policy.presets.p1080.fps), 30);
  assert.equal(policy.captureFps(5), 5);
});

test('upload budget counts actual viewers, reserves voice, and stays within the cap', () => {
  const peers = Array.from({ length: 5 }, (_, i) => ({ sid: i, watching: i < 2 }));
  const rates = policy.allocate(10, peers, { screen: true, camera: true });
  assert.ok([...rates.values()].reduce((sum, rate) => sum + rate.screen + rate.camera, 0) + 5 * 80_000 <= 8_500_000);
  assert.equal(rates.get(4).screen, 0);
  const many = policy.allocate(10, peers.map((p) => ({ ...p, watching: true })), { screen: true, camera: true });
  assert.ok(rates.get(0).screen > many.get(0).screen);
  const low = policy.allocate(1, Array.from({ length: 20 }, (_, sid) => ({ sid, watching: true })), { screen: true, camera: true });
  assert.ok([...low.values()].every((rate) => rate.screen === 0 && rate.camera === 0));
});

test('automatic quality stops at the last step that still lowers the resolution, so it comes back sooner', () => {
  // Economia (720p): 720 → 540 → 360. Um quarto degrau seria 360 de novo e só atrasaria a volta.
  const heights = policy.stepHeights(policy.presets.p720, {});
  assert.deepEqual(heights, [720, 540, 360, 360]);
  let state = {};
  for (let at = 0; at <= 30_000; at += 1500) state = policy.adapt(state, { active: true, strained: true, heights }, at);
  assert.equal(state.level, 2, 'stays on 360p instead of counting phantom steps');
  let back = null;
  for (let at = 31_500; at <= 120_000 && back == null; at += 1500) {
    state = policy.adapt(state, { active: true, strained: false, heights }, at);
    if (state.level === 0) back = at;
  }
  assert.ok(back - 31_500 <= 24_000, `720p again ${back - 31_500} ms after the strain ended (two real steps)`);
  // Uma miniatura de 360p não tem para onde descer.
  const thumb = policy.stepHeights(policy.presets.auto, { maxHeight: 360 });
  state = {};
  for (let at = 0; at <= 30_000; at += 1500) state = policy.adapt(state, { active: true, strained: true, heights: thumb }, at);
  assert.equal(state.level || 0, 0);
  // Sem degraus informados, segue como antes.
  state = {};
  for (let at = 0; at <= 30_000; at += 1500) state = policy.adapt(state, { active: true, strained: true }, at);
  assert.equal(state.level, 3);
});

test('automatic quality steps resolution down after persistent strain and back up only with headroom', () => {
  let state = policy.adapt({}, { active: true, strained: true }, 0);
  state = policy.adapt(state, { active: true, strained: true }, 3999);
  assert.equal(state.level, 0);
  state = policy.adapt(state, { active: true, strained: true }, 4000);
  assert.equal(state.level, 1);
  state = policy.adapt(state, { active: true, strained: true }, 9999);
  assert.equal(state.level, 1, 'a new step waits for another 4 s of strain and 6 s since the last change');
  state = policy.adapt(state, { active: true, strained: true }, 10000);
  assert.equal(state.level, 2);
  state = policy.adapt(state, { active: true, strained: false }, 11000);
  state = policy.adapt(state, { active: true, strained: false, headroom: false }, 30000);
  assert.equal(state.level, 2, 'no step up while the estimate cannot carry the higher step');
  state = policy.adapt(state, { active: true, strained: false }, 30000);
  assert.equal(state.level, 1);
  state = policy.adapt(state, { active: false, strained: true }, 31000);
  assert.equal(state.badSince, null);
  assert.equal(state.level, 1);
  assert.equal(policy.strained({ reason: 'bandwidth' }), true);
  assert.equal(policy.strained({ reason: 'cpu' }), true);
  assert.equal(policy.strained({ reason: 'none', sentFps: 12, sourceFps: 30, targetFps: 30 }), true);
  assert.equal(policy.strained({ reason: 'none', sentFps: 25, sourceFps: 30, targetFps: 30 }), false);
  assert.equal(policy.strained({ reason: 'none', sentFps: 1, sourceFps: 2, targetFps: 30 }), false, 'a static screen is not strain');
  assert.equal(policy.strained({ reason: 'none', sentFps: 3, sourceFps: 60, targetFps: 5 }), false, 'background viewers only expect 5 fps');
  assert.equal(policy.encoding(policy.presets.auto, 2e6, 1).scaleResolutionDownBy, 1.5);
});

// Escada do Movimento numa simulação: o FPS enviado e o tempo de codificação acompanham os pixels do
// degrau atual, como num codificador no limite. capacity = FPS que ele faz em 1080p.
const STEPS_60 = [1080, 900, 720];
function simulateLadder(state, { capacity, encode1080 = 1000 / capacity, available, canProbe = true, sourceFps = 60 }, from, to, trace = []) {
  for (let at = from; at <= to; at += 1500) {
    const pixels = (1080 / STEPS_60[state.level || 0]) ** 2;
    const level = state.level || 0;
    state = policy.ladder(state, { active: true, sentFps: Math.min(sourceFps, capacity * pixels), sourceFps, targetFps: 60, heights: STEPS_60,
      encodeMs: encode1080 / pixels, available, upBitrate: level ? policy.screenTarget(policy.presets.p1080_60, { maxHeight: 1080 }, level - 1).bitrate : 0, canProbe }, at);
    trace.push(STEPS_60[state.level]);
  }
  return state;
}

test('Movimento keeps 1080p down to 25 fps and steps down one step at a time: 900p, then 720p', () => {
  assert.deepEqual(policy.presets.p1080_60.steps, STEPS_60);
  // 59, 50, 30 e 26 fps em 1080p ficam em 1080p: o Full HD vale mais.
  for (const capacity of [59, 50, 30, 26]) assert.equal(simulateLadder({}, { capacity }, 0, 60_000).level, 0, `${capacity} fps`);
  // 22 fps em 1080p: desce para 900p (≈32 fps) quando a média de ~6 s fica abaixo de 25, e fica, porque
  // o 1080p previsto não chega a 35 fps.
  const trace = [];
  let state = simulateLadder({}, { capacity: 22 }, 0, 120_000, trace);
  assert.deepEqual(trace.slice(0, 4), [1080, 1080, 1080, 900], 'four samples (~6 s) averaging below 25 fps');
  assert.equal(state.level, 1);
  assert.ok(!trace.slice(3).includes(1080), 'no futile climbs');
  // 15 fps em 1080p: primeiro 900p (22 fps, ainda pouco), confere, e então 720p.
  const steps = [];
  state = simulateLadder({}, { capacity: 15 }, 0, 12_000, steps);
  assert.equal(STEPS_60[state.level], 720);
  assert.ok(steps.indexOf(900) < steps.indexOf(720), `one step at a time (${steps.join(' ')})`);
  assert.equal(simulateLadder({}, { capacity: 5 }, 0, 60_000).level, 2, '720p is the last step');
  // As duas sequências do teste combinado: a internet oscila e volta (fica), ou cai de vez (troca no
  // quarto valor ruim, ~6 s depois de começar a cair).
  const run = (values) => { let st = {}; return values.map((fps, i) => (st = policy.ladder(st, { active: true, sentFps: fps, sourceFps: 60, targetFps: 60, heights: STEPS_60 }, i * 1500)).level || 0); };
  assert.ok(run([50, 53, 54, 55, 45, 31, 33, 32, 31, 22, 15, 27, 45, 50]).every((level) => level === 0), 'a dip that comes back keeps 1080p');
  assert.deepEqual(run([50, 53, 54, 55, 45, 31, 33, 32, 31, 22, 15, 27, 22]).slice(-2), [0, 1], 'a real drop goes to 900p');
  // Um tranco de uma ou duas amostras não derruba, uma engasgada isolada a 1 fps também não (a mediana a
  // ignora; a média trocaria), e quando o FPS já está voltando não troca.
  assert.ok(run([60, 60, 60, 5, 5, 60, 60, 60]).every((level) => level === 0));
  assert.ok(run([60, 60, 60, 30, 28, 26, 1, 30, 31]).every((level) => level === 0), 'one reading at 1 fps');
  assert.ok(run([60, 60, 60, 30, 20, 18, 26, 40, 50]).every((level) => level === 0), 'already recovering');
  // Engasgos repetidos descem.
  assert.equal(run([60, 60, 60, 30, 1, 28, 1]).at(-1), 1, 'repeated freezes');
  // Quem chama pode segurar a descida (outro espectador acabou de descer); a medição continua.
  const waiting = policy.ladder({ level: 0, fps: [20, 20, 20], changedAt: -Infinity }, { active: true, sentFps: 20, sourceFps: 60, targetFps: 60, heights: STEPS_60, canStepDown: false }, 0);
  assert.deepEqual([waiting.level, waiting.fps], [0, [20, 20, 20, 20]]);
  // Jogo rodando a 22 fps e tela parada não são culpa da resolução.
  assert.equal(simulateLadder({}, { capacity: 22, sourceFps: 22 }, 0, 60_000).level, 0);
  assert.equal(simulateLadder({}, { capacity: 3, sourceFps: 3 }, 0, 60_000).level, 0);
  // Bloco de 540p: não há degrau abaixo dele.
  assert.equal(policy.ladder({ level: 2 }, { active: true, sentFps: 60, sourceFps: 60, targetFps: 60, heights: [540, 540, 540] }, 0).level, 0);
});

test('Movimento climbs back when the upper step fits, and backs off from a failed climb', () => {
  // O jogo ficou leve (codificador de placa de vídeo: 3 ms em 720p) e há banda: 720p → 900p → 1080p em ~15 s.
  const trace = [];
  let state = simulateLadder({ level: 2 }, { capacity: 600, encode1080: 6.75, available: 20e6 }, 0, 40_000, trace);
  assert.equal(state.level, 0);
  assert.ok(trace.indexOf(1080) <= 10, `1080p again within ~15 s (${trace.join(' ')})`);
  // Sem banda para o degrau de cima (4,5 Mbps para voltar ao 1080p60), não tenta.
  assert.equal(simulateLadder({ level: 1 }, { capacity: 600, encode1080: 6.75, available: 3e6 }, 0, 60_000).level, 1);
  // Outro espectador já está tentando subir: espera a vez.
  assert.equal(simulateLadder({ level: 1 }, { capacity: 600, encode1080: 6.75, canProbe: false }, 0, 60_000).level, 1);
  // A previsão diz que cabe, mas 1080p só faz 20 fps (por exemplo, a banda real é menor): volta para 900p
  // e espera 15 s para tentar de novo; na segunda falha, 30 s.
  const climbs = [];
  state = { level: 1 };
  for (let at = 0; at <= 120_000; at += 1500) {
    const before = state.level;
    state = policy.ladder(state, { active: true, sentFps: state.level === 0 ? 20 : 60, sourceFps: 60, targetFps: 60, heights: STEPS_60, encodeMs: 6 }, at);
    if (before === 1 && state.level === 0) climbs.push(at);
  }
  assert.equal(state.level, 1);
  assert.ok(climbs.length >= 3, `retries (${climbs.join(', ')})`);
  assert.ok(climbs[1] - climbs[0] < climbs[2] - climbs[1], 'the wait grows after each failure');
  assert.equal(state.failures[0].count, climbs.length);
  // A folga melhorou (codificação 25% mais rápida): tenta de novo sem esperar.
  const waiting = { ...state, fps: [60, 60, 60, 60], changedAt: 112_500, probe: null };
  const retried = policy.ladder(waiting, { active: true, sentFps: 60, sourceFps: 60, targetFps: 60, heights: STEPS_60, encodeMs: 4 }, 121_500);
  assert.equal(retried.level, 0);
  // Firme no degrau de cima por 15 s: a falha é esquecida.
  let kept = retried;
  for (let at = 123_000; at <= 136_500; at += 1500) kept = policy.ladder(kept, { active: true, sentFps: 60, sourceFps: 60, targetFps: 60, heights: STEPS_60, encodeMs: 4 }, at);
  assert.equal(kept.level, 0);
  assert.equal(kept.failures[0], undefined);
  // Parar de enviar limpa a medição, sem mudar o degrau.
  const paused = policy.ladder({ ...kept, level: 2 }, { active: false, heights: STEPS_60 }, 1e6);
  assert.deepEqual([paused.level, paused.fps], [2, []]);
});

test('mobile viewers get a hardware-decodable screen codec unless the preset already offers one', () => {
  const text = ['video/AV1', 'video/VP9', 'video/VP8', 'video/H264'];
  assert.deepEqual(policy.screenCodecs(policy.presets.p1080, []), text, 'text presets prefer AV1, then VP9');
  assert.deepEqual(policy.screenCodecs(policy.presets.p1080, ['video/H264']), ['video/H264', 'video/AV1', 'video/VP9', 'video/VP8']);
  assert.deepEqual(policy.screenCodecs(policy.presets.p1080, ['video/H264', 'video/VP9']), ['video/VP9', 'video/AV1', 'video/VP8', 'video/H264']);
  assert.deepEqual(policy.screenCodecs(policy.presets.auto, ['video/H264']), ['video/H264', 'video/AV1', 'video/VP9', 'video/VP8']);
  assert.deepEqual(policy.screenCodecs(policy.presets.auto, ['video/evil']), policy.presets.auto.codecs);
  assert.deepEqual(policy.screenCodecs(policy.presets.p1080_60, []), ['video/H264', 'video/VP8']);
  // Depois que o processador não deu conta do AV1, o VP8 vem primeiro, inclusive para quem entra depois.
  assert.deepEqual(policy.screenCodecs(policy.presets.auto, [], 'video/VP8'), ['video/VP8', 'video/AV1', 'video/VP9', 'video/H264']);
  assert.deepEqual(policy.screenCodecs(policy.presets.auto, ['video/H264'], 'video/VP8'), ['video/H264', 'video/VP8', 'video/AV1', 'video/VP9']);
  assert.deepEqual(policy.viewerDemand({ width: 844, height: 390, pixelRatio: 3, codecs: ['video/H264'] }), { mode: 'auto', maxHeight: 1080, background: false, codecs: ['video/H264'] });
});

test('H.264 goes to the profiles the graphics card encodes: Main, then Baseline and High, Constrained Baseline last', () => {
  const h264 = (profile, mode = 1) => ({ mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: `level-asymmetry-allowed=1;packetization-mode=${mode};profile-level-id=${profile}` });
  const [cbp, base, main, high, single] = [h264('42e01f'), h264('42001f'), h264('4d001f'), h264('64001f'), h264('4d001f', 0)];
  const vp8 = { mimeType: 'video/VP8', clockRate: 90000 };
  // Medido no Windows (Electron 44, RTX 4060 Ti, 1080p60 a 6 Mbps): 42e01f vai para o OpenH264 (36,4 dB,
  // 81% de CPU); 42001f, 4d001f e 64001f vão para a placa pelo Media Foundation (39,4 / 40,2 / 40,3 dB, 24%).
  assert.deepEqual([vp8, single, cbp, base, high, main].sort((a, b) => policy.h264Rank(a) - policy.h264Rank(b)), [vp8, main, base, high, cbp, single]);
  assert.deepEqual([main, base, high].map(policy.hardwareH264), [true, true, true]);
  assert.deepEqual([cbp, single, vp8].map(policy.hardwareH264), [false, false, false]);
  const movimento = ['video/H264', 'video/VP8'];
  assert.equal(policy.pickCodec([cbp, base, main, vp8], movimento), main);
  assert.equal(policy.pickCodec([cbp, base, main, vp8], movimento, [main.sdpFmtpLine]), base, 'skips a profile that fell back to software on this connection');
  assert.equal(policy.pickCodec([cbp, vp8], movimento, [cbp.sdpFmtpLine]), cbp, 'with nothing better it stays on H.264');
  assert.equal(policy.pickCodec([vp8, base], ['video/VP8', 'video/H264']), vp8);
  assert.equal(policy.pickCodec([{ mimeType: 'video/AV1', clockRate: 90000 }], movimento), undefined);
});

test('viewer demand follows the displayed image, pixel density and selected mode', () => {
  assert.deepEqual(policy.viewerDemand({ width: 640, height: 500 }), { mode: 'auto', maxHeight: 360, background: false });
  assert.equal(policy.viewerDemand({ width: 640, height: 500, pixelRatio: 2 }).maxHeight, 720);
  assert.deepEqual(policy.viewerDemand({ mode: 'source', width: 480, height: 300 }), { mode: 'source', maxHeight: 1080, background: false });
  assert.deepEqual(policy.viewerDemand({ mode: 'source', width: 160, height: 90 }), { mode: 'auto', maxHeight: 180, background: false }, 'a thumbnail does not take bandwidth from the big stream');
  assert.deepEqual(policy.viewerDemand({ mode: 'source' }), { mode: 'source', maxHeight: 1080, background: false }, 'before the video has a size');
  assert.equal(policy.viewerDemand({ mode: 'economy', width: 1920, height: 1080 }).maxHeight, 720);
  assert.equal(policy.screenTarget(policy.presets.p1080_60, { background: true }).fps, 5);
});

test('watching starts in Mais nitidez on a computer and Automática on a phone; only Mais nitidez gets the full 30 Mbps', () => {
  assert.equal(policy.defaultWatchMode(false), 'source');
  assert.equal(policy.defaultWatchMode(true), 'auto');
  const motion = policy.presets.p1080_60;
  assert.deepEqual(policy.screenTarget(motion, { mode: 'source', maxHeight: 1080 }), { height: 1080, fps: 60, bitrate: 30_000_000 });
  assert.deepEqual(policy.screenTarget(motion, { mode: 'auto', maxHeight: 1080 }), { height: 1080, fps: 60, bitrate: 8_000_000 });
  assert.equal(policy.screenTarget(motion, { mode: 'source', maxHeight: 1080, background: true }).height, 360, 'a hidden page still saves');
  // Três pessoas em Mais nitidez no limite padrão: cada uma com a imagem cheia.
  const peers = ['a', 'b', 'c'].map((sid) => ({ sid, watching: true, demand: { mode: 'source', maxHeight: 1080 } }));
  const rates = policy.allocate(policy.DEFAULT_UPLOAD, peers, { screen: true, screenAudio: true, preset: motion });
  assert.deepEqual([...rates.values()].map((r) => r.screen), [30_000_000, 30_000_000, 30_000_000]);
});

test('the upload limit defaults to 200 Mbps, replaces the old saved default once and keeps what the person chose', () => {
  assert.equal(policy.uploadLimit(null), 200);
  assert.equal(policy.uploadLimit('50', false), 200, 'saved by 2.9.0 or older without a choice');
  assert.equal(policy.uploadLimit('50', true), 50, 'chosen after the change');
  assert.deepEqual(['3', '5', '10', '20', '100'].map((v) => policy.uploadLimit(v, false)), [3, 5, 10, 20, 100]);
  assert.equal(policy.uploadLimit('99999'), 1000);
  assert.equal(policy.uploadLimit('lixo'), 200);
});

test('on Windows, Movimento leaves the frame rate control to the graphics card; software encoders keep the motion hint', () => {
  const { p1080_60, p1080, phone720 } = policy.presets;
  assert.equal(policy.screenHint(p1080_60, { windows: true }), '');
  assert.equal(policy.screenHint(p1080_60, { windows: true, software: true }), 'motion');
  assert.equal(policy.screenHint(p1080_60, { windows: false }), 'motion');
  assert.equal(policy.screenHint(p1080, { windows: true }), 'detail');
  assert.equal(policy.screenHint(phone720, { windows: true }), 'motion');
});

test('allocation gives unused thumbnail bandwidth to larger viewers, reserves screen audio and ignores browser estimates', () => {
  const peers = [{ sid: 'small', watching: true, demand: { maxHeight: 360 } }, { sid: 'large', watching: true, demand: { maxHeight: 1080 } }];
  const rates = policy.allocate(5, peers, { screen: true, screenAudio: true });
  assert.equal(rates.get('small').screen, policy.screenTarget(policy.presets.auto, peers[0].demand).bitrate);
  assert.ok(rates.get('large').screen > 3_000_000);
  assert.ok(rates.get('small').screen + rates.get('large').screen + 2 * 176_000 <= 4_250_000);
  // A estimativa do navegador não limita o codificador: limitar impediria a própria estimativa de subir.
  const estimated = policy.allocate(5, peers.map((p) => ({ ...p, capacity: 300_000 })), { screen: true, screenAudio: true });
  assert.deepEqual(estimated.get('small'), rates.get('small'));
  assert.deepEqual(estimated.get('large'), rates.get('large'));
  const stepped = policy.allocate(5, [{ ...peers[1], level: 1 }], { screen: true });
  assert.equal(stepped.get('large').target.height, 720);
  assert.ok(stepped.get('large').screen < rates.get('large').screen);
  assert.equal(policy.allocate(10, [{ sid: 'idle', watching: false }], { screen: true }).get('idle').screen, 0);
  assert.ok(policy.screenTarget(policy.presets.auto, { maxHeight: 180, background: true }).bitrate >= 150_000);
});

test('screen, camera and transport allocations stay within the shared ceiling and each viewer target', () => {
  for (const upload of [1, 3, 10, 100]) for (const count of [1, 3, 20]) {
    const peers = Array.from({ length: count }, (_, i) => ({ sid: String(i), watching: i % 2 === 0, level: i % 4, demand: { maxHeight: i % 2 ? 360 : 1080 } }));
    const rates = policy.allocate(upload, peers, { screen: true, screenAudio: true, camera: true });
    const reserved = peers.reduce((sum, p) => sum + 80_000 + (p.watching ? 96_000 : 0), 0);
    const total = [...rates.values()].reduce((sum, rate) => sum + rate.screen + rate.camera, 0);
    assert.ok(total <= Math.max(0, upload * 850_000 - reserved));
    for (const p of peers) {
      const rate = rates.get(p.sid);
      assert.ok(rate.screen <= (p.watching ? policy.screenTarget(policy.presets.auto, p.demand, p.level).bitrate : 0));
      assert.ok(rate.camera <= 1_200_000);
    }
  }
});

test('encoding keeps the requested FPS under low bandwidth, scales in fixed steps and never upscales', () => {
  const text = policy.screenEncoding(policy.presets.auto, 400_000, { maxHeight: 1080 }, { height: 1080 });
  const motion = policy.screenEncoding(policy.presets.p1080_60, 400_000, { maxHeight: 1080 }, { height: 1080 });
  assert.equal(text.maxFramerate, 30);
  assert.equal(motion.maxFramerate, 60);
  assert.equal(text.scaleResolutionDownBy, 1);
  assert.equal(text.maxBitrate, 400_000);
  assert.equal(policy.screenEncoding(policy.presets.auto, 2e6, { maxHeight: 1080 }, { height: 1080 }, 1).scaleResolutionDownBy, 1.5);
  assert.equal(policy.screenEncoding(policy.presets.auto, 2e6, { maxHeight: 1080 }, { height: 1080 }, 3).scaleResolutionDownBy, 3);
  assert.equal(policy.screenEncoding(policy.presets.p1080, 2e6, { maxHeight: 1080 }, { height: 1080 }, 2).scaleResolutionDownBy, 1, 'Nitidez keeps its resolution');
  assert.equal(policy.screenEncoding(policy.presets.auto, 4e6, { mode: 'source' }, { height: 720 }).scaleResolutionDownBy, 1);
  assert.deepEqual(policy.screenEncoding(policy.presets.auto, 1e6, { maxHeight: 1080, background: true }, { height: 1080 }), { maxBitrate: 1e6, maxFramerate: 5, scaleResolutionDownBy: 3, active: true });
  assert.equal(policy.screenEncoding(policy.presets.auto, 0, {}, { height: 1080 }).active, false);
});

test('adaptive steps descend from the viewer request through 720/540/360 and only for adaptive presets', () => {
  const heights = (preset, demand) => [0, 1, 2, 3, 4].map((level) => policy.screenTarget(preset, demand, level).height);
  assert.deepEqual(heights(policy.presets.auto, { maxHeight: 1080 }), [1080, 720, 540, 360, 360]);
  // Texto: blocos médios recebem a imagem inteira (reduzir no envio borra as letras); só miniaturas recebem menos.
  assert.deepEqual(heights(policy.presets.auto, { maxHeight: 540 }), [1080, 720, 540, 360, 360]);
  assert.deepEqual(heights(policy.presets.auto, { maxHeight: 720 }), [1080, 720, 540, 360, 360]);
  assert.deepEqual(heights(policy.presets.auto, { maxHeight: 360 }), [360, 360, 360, 360, 360]);
  assert.deepEqual(heights(policy.presets.auto, { maxHeight: 180 }), [180, 180, 180, 180, 180]);
  assert.deepEqual(heights(policy.presets.auto, { maxHeight: 1080, background: true }), [360, 360, 360, 360, 360]);
  assert.deepEqual(heights(policy.presets.auto, { mode: 'economy', maxHeight: 720 }), [720, 540, 360, 360, 360]);
  assert.deepEqual(heights(policy.presets.p720, { maxHeight: 1080 }), [720, 540, 360, 360, 360]);
  assert.deepEqual(heights(policy.presets.p1080, { maxHeight: 1080 }), [1080, 1080, 1080, 1080, 1080]);
  // Movimento: 1080p é o alvo; quando os quadros caem, 900p e depois 720p, o último degrau. Cada bloco segue seu tamanho.
  assert.deepEqual(heights(policy.presets.p1080_60, { maxHeight: 1080 }), [1080, 900, 720, 720, 720]);
  assert.deepEqual(heights(policy.presets.p1080_60, { maxHeight: 720 }), [720, 720, 720, 720, 720]);
  assert.deepEqual(heights(policy.presets.p1080_60, { maxHeight: 540 }), [540, 540, 540, 540, 540]);
  assert.equal(policy.presets.p1080_60.degradation, 'maintain-framerate-and-resolution');
  for (const level of [0, 1, 2, 3]) assert.equal(policy.screenTarget(policy.presets.auto, { maxHeight: 1080 }, level).fps, 30);
  for (const level of [0, 1, 2, 3]) assert.equal(policy.screenTarget(policy.presets.p1080_60, { maxHeight: 1080 }, level).fps, 60);
});

test('a CPU-bound AV1/VP9 encoder falls back to VP8 only after 5 s of sustained limitation', () => {
  assert.equal(policy.cpuFallback('video/AV1'), 'video/VP8');
  assert.equal(policy.cpuFallback('video/VP9'), 'video/VP8');
  assert.equal(policy.cpuFallback('video/VP8'), null);
  assert.equal(policy.cpuFallback('video/H264'), null);
  let cpu = policy.cpuStrain({}, { limited: true, codec: 'video/AV1' }, 1000);
  assert.deepEqual(cpu, { since: 1000, fallback: false });
  cpu = policy.cpuStrain(cpu, { limited: true, codec: 'video/AV1' }, 5999);
  assert.equal(cpu.fallback, false);
  cpu = policy.cpuStrain(cpu, { limited: true, codec: 'video/AV1' }, 6000);
  assert.equal(cpu.fallback, true);
  assert.deepEqual(policy.cpuStrain(cpu, { limited: false, codec: 'video/AV1' }, 6500), { since: null, fallback: false }, 'a short spike resets the timer');
  assert.deepEqual(policy.cpuStrain({}, { limited: true, codec: 'video/VP8' }, 0), { since: null, fallback: false }, 'nothing lighter than VP8');
});

test('encoder load separates light text from games and videos with the measured numbers', () => {
  // Medições do laboratório (Electron 44, 1080p30): texto em AV1 usa ~22% da taxa e ~10 ms por quadro;
  // jogo em AV1 levava 30–40 ms por quadro; jogo em VP8 usava toda a taxa com ~16 ms por quadro.
  assert.deepEqual(policy.encoderLoad({ reason: 'none', encodeMs: 10, fps: 30, bitrate: 870_000, target: 4_000_000 }), { cpu: false, heavy: false });
  assert.deepEqual(policy.encoderLoad({ reason: 'none', encodeMs: 38, fps: 30, bitrate: 3_300_000, target: 4_000_000 }), { cpu: true, heavy: true });
  assert.deepEqual(policy.encoderLoad({ reason: 'none', encodeMs: 16, fps: 30, bitrate: 3_950_000, target: 4_000_000 }), { cpu: false, heavy: true });
  assert.deepEqual(policy.encoderLoad({ reason: 'cpu', encodeMs: 12, fps: 30 }), { cpu: true, heavy: true });
  assert.equal(policy.encoderLoad({ reason: 'none', encodeMs: 30, fps: 5 }).cpu, false, 'background viewers only need 5 fps');
  assert.equal(policy.encoderLoad({ reason: 'none', bitrate: null, target: 4e6 }).heavy, false, 'no sample yet');
  // Conteúdo pesado num perfil de texto: cada bloco volta a receber o seu tamanho.
  const motion = { ...policy.presets.auto, motion: true };
  assert.deepEqual([0, 1, 2].map((level) => policy.screenTarget(motion, { maxHeight: 540 }, level).height), [540, 360, 360]);
  assert.equal(policy.screenTarget(motion, { maxHeight: 1080 }).height, 1080);
  assert.deepEqual(policy.sustained({}, true, 0), { since: 0, reached: false });
  assert.deepEqual(policy.sustained({ since: 0 }, true, 5000), { since: 0, reached: true });
});

// Trecho de SDP como o Chrome gera: áudio, câmera (mid 1) e tela (mid 2), com H.264 42001f/42e01f, VP8 e RTX.
const answerSdp = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=mid:0', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1',
  ...['1', '2'].flatMap((mid) => [`m=video 9 UDP/TLS/RTP/SAVPF 108 109 102 103 96 97`, `a=mid:${mid}`,
    'a=rtpmap:108 H264/90000', 'a=fmtp:108 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f', 'a=rtpmap:109 rtx/90000', 'a=fmtp:109 apt=108',
    'a=rtpmap:102 H264/90000', 'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f', 'a=rtpmap:103 rtx/90000', 'a=fmtp:103 apt=102',
    'a=rtpmap:96 VP8/90000', 'a=rtpmap:97 rtx/90000', 'a=fmtp:97 apt=96']), ''].join('\r\n');

test('the start bitrate goes only on the H.264 payloads of the chosen video sections, once', () => {
  const sdp = policy.startBitrate(answerSdp, { 2: 5400 });
  const sections = sdp.split('\r\nm=');
  assert.equal(sections[0] + sections[1] + sections[2], answerSdp.split('\r\nm=').slice(0, 3).join(''), 'session, audio and camera untouched');
  assert.match(sections[3], /a=fmtp:108 [^\r]*profile-level-id=42e01f;x-google-start-bitrate=5400\r\n/);
  assert.match(sections[3], /a=fmtp:102 [^\r]*profile-level-id=42001f;x-google-start-bitrate=5400\r\n/);
  assert.equal((sections[3].match(/x-google-start-bitrate/g) || []).length, 2, 'not on RTX, not on VP8');
  assert.equal(policy.startBitrate(sdp, { 2: 5400 }), sdp, 'idempotent');
  assert.equal(policy.startBitrate(answerSdp, {}), answerSdp);
  assert.equal(policy.startBitrate(answerSdp.replace(/\r\n/g, '\n'), { 2: 5400 }), sdp.replace(/\r\n/g, '\n'));
});

test('the bandwidth ceiling goes only on the chosen video sections, before the attributes', () => {
  const sdp = policy.bandwidthCeiling(answerSdp, { 2: 60_000 });
  const sections = sdp.split('\r\nm=');
  assert.equal(sections[0] + sections[1] + sections[2], answerSdp.split('\r\nm=').slice(0, 3).join(''), 'session, audio and camera untouched');
  assert.match(sections[3], /^video [^\r]*\r\nb=AS:60000\r\na=mid:2\r\n/);
  assert.equal(policy.bandwidthCeiling(sdp, { 2: 60_000 }), sdp, 'idempotent');
  assert.equal(policy.bandwidthCeiling(sdp, { 2: 60_001 }), sdp.replace('b=AS:60000', 'b=AS:60001'), 'a new value replaces the old one');
  // Como o Chrome escreve de verdade: a linha c= vem antes, e o b= dela fica entre c= e a=.
  const real = answerSdp.replace('a=mid:2', 'c=IN IP4 0.0.0.0\r\na=mid:2');
  assert.match(policy.bandwidthCeiling(real, { 2: 60_000 }), /c=IN IP4 0\.0\.0\.0\r\nb=AS:60000\r\na=mid:2/);
  assert.equal(policy.bandwidthCeiling(answerSdp, {}), answerSdp);
  assert.equal(policy.bandwidthCeiling(answerSdp, { 0: 60_000 }), answerSdp, 'never on audio');
  assert.equal(policy.bandwidthCeiling(answerSdp.replace(/\r\n/g, '\n'), { 2: 60_000 }), sdp.replace(/\r\n/g, '\n'));
});

test('the internet meter tests again after a squeeze, and gives up slowly when the internet really is that', () => {
  const at = (watch, now, available, extra = {}) => policy.bandWatch(watch, { active: true, available, wanted: 30e6, rtt: .03, ceiling: 60e6, ...extra }, now);
  let watch = at(undefined, 0, 60e6);
  assert.equal(watch.ask, false, 'room to spare: nothing to test');
  watch = at(watch, 1500, 7e6);
  assert.equal(watch.ask, false, 'it just fell');
  const queued = at(watch, 3000, 7e6, { rtt: .2 });
  assert.equal(queued.ask, false, 'packets are queued: still settling');
  assert.equal(at(queued, 4500, 7e6).ask, false, 'the queue just drained');
  assert.equal(at(queued, 6000, 7e6).ask, true);
  watch = at(watch, 4500, 7e6);
  assert.equal(watch.ask, true, 'it fell without a queue and stopped falling: a hiccup of the computer');
  watch = at(watch, 5000, 14e6);
  assert.equal(watch.ask, false, 'the result is still coming');
  watch = at(watch, 6000, 14e6);
  assert.equal(watch.ask, true, 'it worked: test the next step right away');
  watch = at(watch, 10_500, 40e6);
  assert.deepEqual([watch.ask, watch.fails], [false, 0], 'it fits again: stop');
  // Medida errada do começo: 3 Mbps logo depois de entrar testa de novo sem esperar; o mesmo valor mais tarde, não.
  assert.equal(at(undefined, 0, 3e6).ask, false, 'the first test is still running');
  assert.equal(at(at(undefined, 0, 3e6), 1500, 3e6).ask, true);
  assert.equal(at(at(undefined, 0, 6e6), 1500, 6e6).ask, false, 'close to the starting rate: normal');
  assert.equal(at(at(at(undefined, 0, 60e6), 6000, 60e6), 7500, 3e6).ask, false);
  // Conexão que acabou de abrir, ainda sem teto: o primeiro teste sai depois de 1 s, sem esperar os 3 s de calma.
  assert.equal(at(at(undefined, 0, 7e6, { ceiling: 0 }), 900, 7e6, { ceiling: 0 }).ask, false);
  assert.equal(at(at(undefined, 0, 7e6, { ceiling: 0 }), 1500, 7e6, { ceiling: 0 }).ask, true);
  // Encostado no teto que nós mesmos pusemos: a internet aguenta mais, testa sem esperar.
  assert.equal(at(at(undefined, 0, 24e6, { ceiling: 24e6 }), 1500, 24e6, { ceiling: 24e6 }).ask, true);
  // Internet que é aquilo mesmo: os testes rareiam até um a cada 80 s.
  let slow = at(undefined, 0, 8e6), asks = [];
  for (let now = 1500; now <= 300_000; now += 1500) { slow = at(slow, now, 8e6); if (slow.ask) asks.push(now); }
  assert.ok(asks.length >= 5 && asks.length <= 8, `${asks.length} tests in 5 min`);
  assert.ok(asks.at(-1) - asks.at(-2) >= 80_000);
  // Com os pacotes em fila (ida e volta subiu), com outro teste em andamento ou sem ninguém assistindo, não testa.
  assert.equal(at(at(undefined, 0, 8e6), 9000, 8e6, { rtt: .2 }).ask, false);
  assert.equal(at(at(undefined, 0, 8e6), 9000, 8e6, { canProbe: false }).ask, false);
  assert.equal(at(at(undefined, 0, 8e6), 9000, 8e6, { active: false }).ask, false);
});

test('several viewers share one upload budget that grows while it fits and backs off when they squeeze together', () => {
  assert.equal(policy.uplinkBudget({}, 1), Infinity, 'a single viewer is left to the browser');
  assert.equal(policy.uplinkBudget({}, 3), 24e6, '8 Mbps each, as always');
  assert.equal(policy.uplinkBudget({ known: 48e6 }, 2), 38.4e6, 'or what the first viewer already proved');
  // Simulação: três pessoas querendo 30 Mbps e uma subida de "link". O teste de cada conexão mede ~60% dela.
  const run = (link, seconds, slow = {}) => {
    // Antes da transmissão a chamada já mediu a ida e volta sem fila.
    let uplink = policy.uplinkWatch({}, ['a', 'b', 'c'].map((sid) => ({ sid, available: 60e6, sent: 0, rtt: .03, share: 8e6, wanted: 30e6 })), -1500); const history = [];
    for (let now = 0; now <= seconds * 1000; now += 1500) {
      const budget = policy.uplinkBudget(uplink, 3), share = Math.min(30e6, budget / 3), squeezed = share * 3 > link;
      const viewers = ['a', 'b', 'c'].map((sid) => {
        const room = slow[sid] || (squeezed ? link / 3 * .85 : 60e6), sent = Math.min(share, room);
        return { sid, available: Math.min(room, Math.max(share, link * .6)), sent, rtt: squeezed ? .2 : .03, share, wanted: 30e6, tested: !!slow[sid] };
      });
      uplink = policy.uplinkWatch(uplink, viewers, now);
      history.push({ now, budget: policy.uplinkBudget(uplink, 3), squeezed });
    }
    return history;
  };
  const fast = run(200e6, 30);
  assert.equal(fast.at(-1).budget, 90e6, 'fast internet: everyone gets the full 30 Mbps');
  assert.ok(fast.find((x) => x.budget === 90e6).now <= 18_000);
  const narrow = run(40e6, 300);
  assert.ok(narrow.at(-1).budget > 30e6 && narrow.at(-1).budget < 46e6, `stays around the 40 Mbps link (${narrow.at(-1).budget})`);
  assert.ok(narrow.slice(-100).filter((x) => x.squeezed).length <= 10, 'and rarely goes over it');
  // Só uma pessoa com internet lenta: as outras duas sobem do mesmo jeito.
  assert.ok(run(200e6, 30, { b: 4e6 }).at(-1).budget / 3 > 27e6);
  // A divisão respeita o orçamento, e o limite de upload escolhido continua valendo.
  const peers = ['a', 'b', 'c'].map((sid) => ({ sid, watching: true, demand: { mode: 'source', maxHeight: 1080 } }));
  const options = { screen: true, preset: policy.presets.p1080_60 };
  assert.deepEqual([...policy.allocate(200, peers, { ...options, uplink: 36e6 }).values()].map((x) => x.screen), [12e6, 12e6, 12e6]);
  assert.ok([...policy.allocate(10, peers, { ...options, uplink: 36e6 }).values()].every((x) => x.screen < 3e6));
});

// Oferta de quem transmite como o Chrome gera: voz (mid 0), tela (mid 1) e som da tela (mid 2), com RED.
const shareOffer = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 63 111', 'a=mid:0', 'a=msid:mic-stream mic-track', 'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=mid:1', 'a=msid:screen-stream video-track', 'a=rtpmap:96 VP8/90000',
  'm=audio 9 UDP/TLS/RTP/SAVPF 63 111', 'a=mid:2', 'a=msid:screen-stream audio-track', 'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', ''].join('\r\n');

test('screen audio asks for Opus stereo only in its own section, never on the voice', () => {
  // Medido no Electron 44: sem stereo=1 na descrição local de quem recebe, o som da tela chegava mono.
  const mids = policy.audioMids(shareOffer, 'screen-stream');
  assert.deepEqual([...mids], ['2'], 'the video section and the voice are not screen audio');
  assert.deepEqual([...policy.audioMids(shareOffer, 'other')], []);
  assert.deepEqual([...policy.audioMids(shareOffer, null)], []);
  // A resposta de quem assiste usa os mesmos mids.
  const answer = shareOffer.replace(/a=msid:[^\r]*\r\n/g, '');
  const stereo = policy.opusStereo(answer, mids);
  const sections = stereo.split('\r\nm=');
  assert.match(sections[3], /a=fmtp:111 minptime=10;useinbandfec=1;stereo=1\r\n/);
  assert.match(sections[3], /a=fmtp:63 111\/111\r\n/, 'RED untouched');
  assert.equal(sections[0] + sections[1] + sections[2], answer.split('\r\nm=').slice(0, 3).join(''), 'voice and video untouched');
  assert.equal(policy.opusStereo(stereo, mids), stereo, 'idempotent');
  assert.equal(policy.opusStereo(answer, new Set()), answer);
  assert.equal(policy.opusStereo(answer.replace(/\r\n/g, '\n'), mids), stereo.replace(/\r\n/g, '\n'));
});

test('sender mutation queue preserves order after a rejected operation', async () => {
  const peer = {}, order = [];
  const first = policy.enqueue(peer, async () => { await new Promise((r) => setTimeout(r, 10)); order.push('first'); throw Error('unsupported'); });
  const second = policy.enqueue(peer, async () => { order.push('second'); });
  await assert.rejects(first);
  await second;
  assert.deepEqual(order, ['first', 'second']);
});

function mediaHarness() {
  let serial = 0;
  let clock = 0;
  const events = new Map(), calls = [], nodes = new Map();
  const track = (kind) => ({ id: `t${serial++}`, kind, readyState: 'live', constraints: [], settings: { height: 1080, width: 1920, frameRate: 30 },
    stop() { this.readyState = 'ended'; }, getSettings() { return this.settings; }, async applyConstraints(value) { this.constraints.push(value); this.settings = { height: value.height?.max || 1080, width: value.width?.max || 1920, frameRate: value.frameRate?.max || 30 }; } });
  const makeSender = (t) => ({ track: t, params: { encodings: [{}] }, changes: [], async replaceTrack(next) { this.track = next; },
    getParameters() { return structuredClone(this.params); }, async setParameters(params) { this.params = structuredClone(params); this.changes.push(structuredClone(params)); } });
  const stream = (tracks) => ({ id: `s${serial++}`, getTracks: () => [...tracks], getVideoTracks: () => tracks.filter((t) => t.kind === 'video'), getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'), addTrack: (t) => tracks.push(t), removeTrack: (t) => tracks.splice(tracks.indexOf(t), 1) });
  const microphone = track('audio');
  const screen = stream([track('video'), track('audio')]);
  // Um espectador com conexão própria (fake RTCPeerConnection), como o app cria para cada pessoa.
  const makePeer = (sid) => {
    const senders = [makeSender(microphone)];
    const transceivers = [];
    return { sid, adaptation: {}, stats: {}, remote: {}, senders: { screen: [], camera: [] }, pc: {
      signalingState: 'stable', connectionState: 'connected',
      report: new Map(), async getStats() { return this.report; }, getReceivers: () => [],
      getSenders: () => senders, getTransceivers: () => transceivers,
      addTrack(t) { const sender = makeSender(t); sender.getStats = async () => this.report; senders.push(sender); transceivers.push({ sender, receiver: { track: { kind: t.kind } } }); return sender; },
      removeTrack(sender) { sender.track = null; },
    } };
  };
  const peer = makePeer('viewer');
  const self = { viewers: [], sid: 'self' }, entries = {}, told = { count: 0 };
  const state = { me: { sid: 'self' }, local: { screen, camera: null }, sharePreset: 'auto', shareAudio: true, uploadMbps: 10, peers: new Map([['viewer', peer]]), voiceChannel: 'room', view: 'voice', stageOn: true };
  const notices = [];
  const domNode = { textContent: '', classList: { contains: () => true }, replaceChildren() {}, append() {} };
  const listeners = {};
  const context = { window: { addEventListener: (type, fn) => { listeners[type] = fn; } }, MediaPolicy: policy, document: { querySelector: (selector) => selector.startsWith('[data-key') ? nodes.get(selector) || null : domNode }, performance: { now: () => clock }, localStorage: { setItem() {} }, setInterval() {}, setTimeout(fn, delay) { const timer = setTimeout(fn, delay); timer.unref(); return timer; }, clearTimeout, console,
    navigator: { mediaDevices: { getDisplayMedia: async () => stream([track('video'), track('audio')]) } }, Sounds: { play() {} } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/media-session.js'), 'utf8'), context);
  const ownAudio = { cleaned: [], synced: [], works: true, async clean(s) { this.cleaned.push(s); return this.works; }, sync(s) { this.synced.push(s); } };
  const media = context.window.MediaSession({ state, socket: { on: (event, handler) => events.set(event, handler) }, call: async (event, payload) => { calls.push({ event, payload }); return {}; }, el: () => domNode, toast: (msg) => notices.push(msg), voiceEntry: (sid) => sid === 'self' ? self : entries[sid] || { channel: 'room' }, member: () => ({}), render() {}, renderStage() {}, sendVoiceState() {}, preferCodec() {}, ownAudio, firstConnectMs: 20, onStats() { told.count++; } });
  return { media, state, self, entries, told, peer, screen, microphone, notices, context, events, calls, nodes, ownAudio, track, stream, listeners, makePeer, clock: (value) => { clock = value; } };
}

async function settle(h) { for (let i = 0; i < 4; i++) { await h.peer.mediaQueue; await Promise.resolve(); } }

test('os números da minha transmissão e da que assisto ficam prontos para o menu Ajustes', async () => {
  const h = mediaHarness();
  assert.equal(h.media.streamNow('self'), null, 'antes de medir não há número');
  // Enviando: um espectador recebendo 1080p60, depois com um degrau a menos por falta de internet.
  h.state.sharePreset = 'p1080_60';
  h.self.viewers = ['viewer'];
  h.events.get('screen:quality')({ viewer: 'viewer', demand: { mode: 'source', maxHeight: 1080, background: false } });
  h.media.syncScreenSubscriptions(); await settle(h);
  const video = h.screen.getVideoTracks()[0].id;
  const send = async (at, height, reason) => {
    h.clock(at);
    h.peer.pc.report = new Map([
      ['source', { id: 'source', type: 'media-source', kind: 'video', trackIdentifier: video, framesPerSecond: 60 }],
      ['codec', { id: 'codec', type: 'codec', mimeType: 'video/H264' }],
      ['out', { id: 'out', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', timestamp: at, bytesSent: at * 1000, framesSent: at / 16, framesEncoded: at / 16, totalEncodeTime: at / 10_000,
        framesPerSecond: 60, frameWidth: height * 16 / 9, frameHeight: height, qualityLimitationReason: reason, powerEfficientEncoder: true, targetBitrate: 8e6 }],
    ]);
    await h.media.updateStreamStats(); await settle(h);
  };
  await send(1500, 1080, 'none'); await send(3000, 1080, 'none');
  assert.ok(h.told.count >= 2, 'quem desenha é avisado a cada medição');
  assert.deepEqual(JSON.parse(JSON.stringify(h.media.streamNow('self'))), { numbers: '1080p · 60 fps · 8,0 Mbps', height: 1080, fps: 60, slow: [], low: null, cause: null, line: '1920×1080 · 60 fps · captura 60 fps · 8,0 Mbps · H264' });
  h.peer.adaptation = { level: 1 };
  await send(4500, 900, 'bandwidth');
  assert.equal(h.media.streamNow('self').low, 900);
  assert.deepEqual([...h.media.streamNow('self').slow], ['viewer']);
  assert.equal(h.media.streamNow('self').cause, 'net');
  h.self.viewers = [];
  await send(6000, 900, 'none');
  assert.equal(h.media.streamNow('self'), null, 'sem ninguém assistindo não há número');

  // Recebendo a tela de outra pessoa.
  h.self.viewers = [];
  const incoming = h.track('video');
  h.peer.remote.screen = h.stream([incoming]);
  const receive = async (at, lost) => {
    h.clock(at);
    const report = new Map([
      ['codec', { id: 'codec', type: 'codec', mimeType: 'video/H264' }],
      ['in', { id: 'in', type: 'inbound-rtp', kind: 'video', codecId: 'codec', timestamp: at, bytesReceived: at * 500, framesDecoded: at / 16, packetsReceived: at, packetsLost: lost, framesPerSecond: 58, frameWidth: 1280, frameHeight: 720 }],
    ]);
    h.peer.pc.getReceivers = () => [{ track: incoming, getStats: async () => report }];
    h.peer.pc.report = new Map();
    h.nodes.set('[data-key="screen-viewer"]', { querySelector: () => ({ textContent: '' }) });
    await h.media.updateStreamStats(); await settle(h);
  };
  h.entries.viewer = { sid: 'viewer', sharing: true, viewers: ['self'] };
  await receive(10_000, 0); await receive(11_500, 0);
  assert.equal(h.media.streamNow('viewer').numbers, '720p · 58 fps · 4,0 Mbps');
  assert.equal(h.media.streamNow('viewer').low, null);
  await receive(13_000, 150); await receive(14_500, 300);
  assert.equal(h.media.streamNow('viewer').low, 720);
  assert.equal(h.media.streamNow('viewer').cause, 'net');
});

test('com alguém na Economia, a definição e o fps da minha transmissão são os de quem recebe melhor', async () => {
  const h = mediaHarness(), saver = h.makePeer('saver');
  h.state.peers.set('saver', saver);
  h.state.sharePreset = 'p1080_60';
  h.self.viewers = ['saver', 'viewer'];
  h.media.syncScreenSubscriptions(); await settle(h); await saver.mediaQueue;
  const video = h.screen.getVideoTracks()[0].id;
  for (const at of [1500, 3000]) {
    h.clock(at);
    for (const [peer, height, framesPerSecond] of [[saver, 720, 15], [h.peer, 1080, 60]]) peer.pc.report = new Map([
      ['source', { id: 'source', type: 'media-source', kind: 'video', trackIdentifier: video, framesPerSecond: 60 }],
      ['out', { id: 'out', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', timestamp: at, bytesSent: at * 1000, framesSent: at / 16, framesEncoded: at / 16, totalEncodeTime: at / 10_000, framesPerSecond, frameWidth: height * 16 / 9, frameHeight: height, qualityLimitationReason: 'none', powerEfficientEncoder: true, targetBitrate: 8e6 }],
    ]);
    await h.media.updateStreamStats(); await settle(h);
  }
  const { height, fps } = h.media.streamNow('self');
  assert.deepEqual([height, fps], [1080, 60]);
});

// Três pessoas assistindo, com as estimativas que o Chromium deu numa call de verdade: sobem devagar e caem um pouco
// a cada ~6 s, quase iguais nas três. Um teste da internet que dá certo dobra a estimativa daquela conexão.
async function threeWatching(estimates) {
  const h = mediaHarness();
  h.context.setTimeout = (fn) => setTimeout(fn, 0); // a espera de cada teste não é o assunto aqui
  Object.assign(h.state, { sharePreset: 'p1080_60', uploadMbps: 200 });
  const sids = Object.keys(estimates), probes = [], tested = new Set();
  h.state.peers.clear();
  for (const sid of sids) h.state.peers.set(sid, h.makePeer(sid));
  h.self.viewers = [...sids];
  for (const viewer of sids) h.events.get('screen:quality')({ viewer, demand: { mode: 'source', maxHeight: 1080, background: false } });
  h.media.syncScreenSubscriptions();
  const video = h.screen.getVideoTracks()[0].id;
  let at = 0, frames = 0;
  for (const [sid, peer] of h.state.peers) peer.negotiate = async () => { probes.push([at, sid]); tested.add(sid); };
  for (let i = 0; i < estimates[sids[0]].length; i++) {
    at = i * 1500; frames += 90; h.clock(at);
    for (const [sid, peer] of h.state.peers) peer.pc.report = new Map([
      ['transport', { id: 'transport', type: 'transport', selectedCandidatePairId: 'pair' }],
      ['pair', { id: 'pair', type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: .002, availableOutgoingBitrate: estimates[sid][i] * (tested.has(sid) ? 2 : 1) * 1e6 }],
      ['source', { id: 'source', type: 'media-source', kind: 'video', trackIdentifier: video, framesPerSecond: 60 }],
      ['codec', { id: 'codec', type: 'codec', mimeType: 'video/H264' }],
      ['out', { id: 'out', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', timestamp: at, bytesSent: frames * 12_000, framesSent: frames, framesEncoded: frames, totalEncodeTime: frames * .005,
        framesPerSecond: 60, frameWidth: 1920, frameHeight: 1080, qualityLimitationReason: 'none', powerEfficientEncoder: true, targetBitrate: 6e6 }],
    ]);
    await h.media.updateStreamStats();
    for (const peer of h.state.peers.values()) await peer.mediaQueue;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return { h, probes };
}

test('with several viewers every connection tests the internet in the first seconds, one at a time', async () => {
  // Medido: a primeira conexão só testava aos 15 s. Cada uma comparava a sua estimativa nova com a antiga das
  // outras, e duas quase iguais ficavam esperando uma pela outra.
  const { probes } = await threeWatching({
    a: [7.2, 7.5, 5.9, 6.5, 7.5, 8.4, 6.9, 7.8, 8.7, 7.0, 7.9],
    b: [7.2, 7.3, 6.3, 7.2, 8.0, 8.6, 7.2, 8.0, 8.7, 7.3, 8.0],
    c: [7.2, 7.2, 5.7, 6.3, 7.4, 8.3, 6.8, 7.7, 8.6, 7.1, 7.8],
  });
  const first = (sid) => probes.find(([, who]) => who === sid)?.[0] ?? Infinity;
  assert.ok(Math.max(first('a'), first('b'), first('c')) <= 7_500, `first tests: ${JSON.stringify(probes)}`);
  assert.equal(new Set(probes.map(([at]) => at)).size, probes.length, 'never two at the same time');
});

test('capture stays at the chosen preset while viewers resize; each viewer is scaled by its encoder', async () => {
  const h = mediaHarness();
  const track = h.screen.getVideoTracks()[0];
  await h.media.applySharePreset();
  assert.deepEqual(track.settings, { height: 1080, width: 1920, frameRate: 30 });
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const constraints = track.constraints.length;
  h.events.get('screen:quality')({ viewer: 'viewer', demand: { mode: 'auto', maxHeight: 360, background: true } });
  await settle(h);
  assert.equal(track.constraints.length, constraints, 'a viewer resize does not recapture the screen');
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video').params.encodings[0];
  assert.equal(video.scaleResolutionDownBy, 3);
  assert.equal(video.maxFramerate, 5);
  await h.media.setSharePreset('p720');
  await h.media.applySharePreset();
  assert.deepEqual(track.settings, { height: 720, width: 1280, frameRate: 30 });
  await h.media.setSharePreset('p1080_60');
  await h.media.applySharePreset();
  assert.deepEqual(track.settings, { height: 1080, width: 1920, frameRate: 64 }, 'the capture asks a little more than 60 (MediaPolicy.captureFps)');
  assert.equal(track.contentHint, 'motion');
  assert.equal(track.readyState, 'live');
});

test('quality arriving during sender tuning is applied and screen audio remains bounded', async () => {
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const mic = h.peer.pc.getSenders()[0];
  mic.params.encodings = [{}];
  let release, entered;
  const blocked = new Promise((r) => { entered = r; });
  const original = mic.setParameters;
  mic.setParameters = async function (params) { entered(); await new Promise((r) => { release = r; }); mic.setParameters = original; await original.call(this, params); };
  h.media.tuneSenders(); await blocked;
  h.events.get('screen:quality')({ viewer: 'viewer', demand: { mode: 'economy', maxHeight: 360, background: false } });
  release(); await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video').params.encodings[0];
  assert.equal(video.maxFramerate, 15);
  assert.equal(video.scaleResolutionDownBy, 3);
  assert.equal(h.peer.senders.screen.find((s) => s.track.kind === 'audio').params.encodings[0].maxBitrate, 96000);
  assert.equal(mic.params.encodings[0].maxBitrate, 64000);
});

test('ultrawide and portrait sources retain their aspect and fit the selected capture ceiling', async () => {
  for (const size of [{ width: 3440, height: 1440 }, { width: 900, height: 1600 }]) {
    const h = mediaHarness(), track = h.screen.getVideoTracks()[0];
    track.settings = { ...size, frameRate: 30 };
    h.self.viewers = ['viewer'];
    await h.media.applySharePreset();
    assert.ok(track.settings.width <= 1920 && track.settings.height <= 1080);
    assert.ok(Math.abs(track.settings.width / track.settings.height - size.width / size.height) < .01);
  }
});

test('unsupported per-viewer scaling retains bitrate/FPS without shrinking the shared capture', async () => {
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video');
  const original = video.setParameters;
  video.setParameters = async function (params) {
    if (params.encodings[0].scaleResolutionDownBy > 1) throw Object.assign(Error('unsupported'), { name: 'NotSupportedError' });
    return original.call(this, params);
  };
  h.events.get('screen:quality')({ viewer: 'viewer', demand: { mode: 'auto', maxHeight: 360, background: false } });
  await settle(h);
  assert.equal(video.scalingUnsupported, true);
  assert.ok(video.params.encodings[0].maxBitrate < 1e6);
  assert.equal(h.screen.getVideoTracks()[0].settings.height, 1080);
  assert.match(h.peer.mediaError, /resolução por espectador/);
});

test('a viewer reached through the relay gets the stream at up to 720p and 1.5 Mbps, and full quality again when direct', async () => {
  assert.deepEqual(policy.relayCap({ maxBitrate: 8e6, maxFramerate: 60, scaleResolutionDownBy: 1, active: true }, 1080), { maxBitrate: 1.5e6, maxFramerate: 60, scaleResolutionDownBy: 1.5, active: true });
  assert.equal(policy.relayCap({ maxBitrate: 1e6, scaleResolutionDownBy: 3 }, 1080).scaleResolutionDownBy, 3, 'a smaller step stays');
  assert.equal(policy.relayCap({ maxBitrate: 1e6 }, 720).scaleResolutionDownBy, 1, 'never upscales');
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const path = (type) => new Map([
    { id: 'transport', type: 'transport', selectedCandidatePairId: 'pair' },
    { id: 'pair', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'local', remoteCandidateId: 'remote', currentRoundTripTime: .05 },
    { id: 'local', type: 'local-candidate', candidateType: type },
    { id: 'remote', type: 'remote-candidate', candidateType: 'srflx' },
  ].map((r) => [r.id, r]));
  const video = () => h.peer.senders.screen.find((s) => s.track.kind === 'video').params.encodings[0];
  h.peer.pc.report = path('relay');
  await h.media.updateStreamStats(); await settle(h);
  assert.equal(h.peer.stats.path, 'Via retransmissão');
  assert.ok(video().maxBitrate <= 1.5e6, `relay bitrate ${video().maxBitrate}`);
  assert.equal(video().scaleResolutionDownBy, 1.5);
  h.peer.pc.report = path('host');
  await h.media.updateStreamStats(); await settle(h);
  assert.equal(h.peer.stats.path, 'Conexão direta');
  assert.equal(video().scaleResolutionDownBy, 1);
  assert.ok(video().maxBitrate > 1.5e6, `direct bitrate ${video().maxBitrate}`);
});

test('stats use the selected ICE path and do not downgrade a static screen from stale trouble', async () => {
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const screenTrack = h.screen.getVideoTracks()[0];
  const report = [
    { id: 'transport', type: 'transport', selectedCandidatePairId: 'selected' },
    { id: 'selected', type: 'candidate-pair', state: 'succeeded', nominated: true, availableOutgoingBitrate: 2e6, currentRoundTripTime: .05 },
    { id: 'old', type: 'candidate-pair', state: 'succeeded', nominated: true, availableOutgoingBitrate: 100_000, currentRoundTripTime: 1 },
    { id: 'source', type: 'media-source', trackIdentifier: screenTrack.id },
    { id: 'screen', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', bytesSent: 1000, framesSent: 10, timestamp: 100, qualityLimitationReason: 'bandwidth' },
  ];
  h.peer.pc.report = new Map(report.map((r) => [r.id, r]));
  await h.media.updateStreamStats();
  assert.equal(h.peer.estimate.bitrate, 2e6);
  assert.equal(h.peer.stats.rtt, .05);
  h.clock(6000); report[4].timestamp = 6100;
  await h.media.updateStreamStats();
  assert.equal(h.peer.adaptation.level, 0);
  assert.equal(h.peer.adaptation.badSince, null);
  // Uma tela que continua enviando, mas engasgada, desce um degrau de resolução e mantém o FPS.
  for (const at of [7000, 9000, 11000]) {
    h.clock(at); report[4] = { ...report[4], timestamp: at + 100, bytesSent: at * 100, framesSent: at };
    h.peer.pc.report = new Map(report.map((r) => [r.id, r]));
    await h.media.updateStreamStats();
  }
  assert.equal(h.peer.adaptation.level, 1);
  h.media.tuneSenders(); await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video').params.encodings[0];
  assert.equal(video.scaleResolutionDownBy, 1.5);
  assert.equal(video.maxFramerate, 30);
});

test('Movimento in the stats loop: 1080p holds at 30 fps, and at 20 fps goes to 900p at 60', async () => {
  const h = mediaHarness();
  h.state.sharePreset = 'p1080_60';
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const screenTrack = h.screen.getVideoTracks()[0];
  const report = (at, fps) => new Map([
    ['source', { id: 'source', type: 'media-source', trackIdentifier: screenTrack.id, framesPerSecond: 60 }],
    ['codec', { id: 'codec', type: 'codec', mimeType: 'video/H264' }],
    ['screen', { id: 'screen', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', bytesSent: at * 500, framesSent: at * fps / 1000,
      framesPerSecond: fps, timestamp: at, qualityLimitationReason: 'bandwidth' }],
  ]);
  const tick = async (from, to, fps) => { for (let at = from; at <= to; at += 1500) { h.clock(at); h.peer.pc.report = report(at, fps); await h.media.updateStreamStats(); } };
  await tick(1000, 40_000, 59);
  assert.equal(h.peer.adaptation.level, 0, '59 fps with the browser reporting a bandwidth limit keeps 1080p');
  await tick(41_500, 70_000, 30);
  assert.equal(h.peer.adaptation.level, 0, '30 fps keeps 1080p');
  await tick(71_500, 76_000, 20);
  assert.equal(h.peer.adaptation.level, 1, '~6 s at 20 fps steps down one step');
  h.media.tuneSenders(); await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video').params.encodings[0];
  assert.equal(video.scaleResolutionDownBy, 1.2, '1080p → 900p');
  assert.equal(video.maxFramerate, 60, '900p keeps trying 60 fps');
});

test('a CPU-bound AV1 screen switches viewers to VP8 without renegotiating, before reducing resolution', async () => {
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video');
  video.params.codecs = [{ mimeType: 'video/AV1', clockRate: 90000 }, { mimeType: 'video/VP8', clockRate: 90000 }];
  const screenTrack = h.screen.getVideoTracks()[0];
  const report = (at) => new Map([
    ['transport', { id: 'transport', type: 'transport', selectedCandidatePairId: 'pair' }],
    ['pair', { id: 'pair', type: 'candidate-pair', state: 'succeeded', nominated: true, availableOutgoingBitrate: 3e6, currentRoundTripTime: .02 }],
    ['source', { id: 'source', type: 'media-source', trackIdentifier: screenTrack.id, framesPerSecond: 30 }],
    ['codec', { id: 'codec', type: 'codec', mimeType: 'video/AV1' }],
    ['screen', { id: 'screen', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', bytesSent: at * 100, framesSent: at, framesPerSecond: 12, timestamp: at, qualityLimitationReason: 'cpu', encoderImplementation: 'libaom' }],
  ]);
  for (const at of [1000, 3000, 5500]) { h.clock(at); h.peer.pc.report = report(at); await h.media.updateStreamStats(); }
  assert.ok(!h.state.screenCodecFallback, 'a short CPU spike does not change the codec');
  assert.equal(h.peer.adaptation.level || 0, 0, 'no resolution step while the codec switch is pending');
  assert.match(h.state.videoEncoder, /libaom · AV1 · limitado pelo processador/);
  h.clock(6500); h.peer.pc.report = report(6500); await h.media.updateStreamStats(); await settle(h);
  assert.equal(h.state.screenCodecFallback, 'video/VP8');
  assert.equal(video.params.encodings[0].codec.mimeType, 'video/VP8', 'switched live through encodings[0].codec');
  assert.match(h.state.mediaHealth, /mais leve/);
  h.media.setSharePreset('p1080');
  assert.equal(h.state.screenCodecFallback, null, 'a new preset tries the sharper codec again');
});

test('H.264 starts on the Main profile and leaves a profile that lands on the software encoder, at most twice', async () => {
  const h = mediaHarness();
  h.state.sharePreset = 'p1080_60';
  const h264 = (profile) => ({ mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: `level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=${profile}` });
  const negotiated = [h264('42e01f'), h264('42001f'), h264('4d001f'), h264('64001f'), { mimeType: 'video/VP8', clockRate: 90000 }];
  const addTrack = h.peer.pc.addTrack.bind(h.peer.pc);
  h.peer.pc.addTrack = (track) => { const sender = addTrack(track); sender.params.codecs = structuredClone(negotiated); return sender; };
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video');
  const sending = () => video.params.encodings[0].codec?.sdpFmtpLine.match(/profile-level-id=(\w+)/)[1];
  assert.equal(sending(), '4d001f', 'Main even when the negotiation put Constrained Baseline first');
  const screenTrack = h.screen.getVideoTracks()[0];
  const report = (at, hardware) => new Map([
    ['source', { id: 'source', type: 'media-source', trackIdentifier: screenTrack.id, framesPerSecond: 60 }],
    ['codec', { id: 'codec', type: 'codec', mimeType: 'video/H264', sdpFmtpLine: video.params.encodings[0].codec.sdpFmtpLine }],
    ['screen', { id: 'screen', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', bytesSent: at * 900, framesSent: at * .06, framesPerSecond: 60,
      timestamp: at, qualityLimitationReason: 'none', powerEfficientEncoder: hardware, encoderImplementation: hardware ? 'MediaFoundationVideoEncodeAccelerator' : 'OpenH264' }],
  ]);
  let at = 0;
  const ticks = async (count, hardware) => { for (let i = 0; i < count; i++) { at += 1500; h.clock(at); h.peer.pc.report = report(at, hardware); await h.media.updateStreamStats(); } await settle(h); };
  await ticks(1, false);
  assert.equal(sending(), '4d001f', 'one sample is not enough');
  await ticks(1, false);
  assert.equal(sending(), '42001f', 'Main landed on OpenH264 (no free hardware session, for instance): Baseline next');
  await ticks(3, true);
  assert.equal(sending(), '42001f', 'stays on the profile the graphics card took');
  assert.match(h.state.videoEncoder, /hardware/);
  const second = mediaHarness();
  second.state.sharePreset = 'p1080_60';
  const addSecond = second.peer.pc.addTrack.bind(second.peer.pc);
  second.peer.pc.addTrack = (track) => { const sender = addSecond(track); sender.params.codecs = structuredClone(negotiated); return sender; };
  second.self.viewers = ['viewer']; second.media.syncScreenSubscriptions(); await settle(second);
  const other = second.peer.senders.screen.find((s) => s.track.kind === 'video');
  const otherReport = (stamp) => new Map([
    ['source', { id: 'source', type: 'media-source', trackIdentifier: second.screen.getVideoTracks()[0].id, framesPerSecond: 60 }],
    ['codec', { id: 'codec', type: 'codec', mimeType: 'video/H264', sdpFmtpLine: other.params.encodings[0].codec.sdpFmtpLine }],
    ['screen', { id: 'screen', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', bytesSent: stamp * 900, framesSent: stamp * .06, framesPerSecond: 60,
      timestamp: stamp, qualityLimitationReason: 'none', powerEfficientEncoder: false, encoderImplementation: 'OpenH264' }],
  ]);
  const seen = [];
  for (let stamp = 1500; stamp <= 30_000; stamp += 1500) {
    second.clock(stamp); second.peer.pc.report = otherReport(stamp); await second.media.updateStreamStats(); await settle(second);
    seen.push(other.params.encodings[0].codec.sdpFmtpLine.match(/profile-level-id=(\w+)/)[1]);
  }
  // Sem placa de vídeo livre: tenta Main, Baseline e High (duas trocas) e fica, sem ir para o 42e01f.
  assert.deepEqual([...new Set(seen)], ['4d001f', '42001f', '64001f']);
  assert.equal(seen.at(-1), '64001f');
  assert.match(second.state.videoEncoder, /OpenH264/);
});

test('a viewer who comes back starts the 5 s CPU and heavy-content counts over', async () => {
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video');
  video.params.codecs = [{ mimeType: 'video/AV1', clockRate: 90000 }, { mimeType: 'video/VP8', clockRate: 90000 }];
  const screenTrack = h.screen.getVideoTracks()[0];
  const report = (at) => new Map([
    ['source', { id: 'source', type: 'media-source', trackIdentifier: screenTrack.id, framesPerSecond: 30 }],
    ['codec', { id: 'codec', type: 'codec', mimeType: 'video/AV1' }],
    ['screen', { id: 'screen', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', bytesSent: at * 100, framesSent: at, framesPerSecond: 30, timestamp: at, qualityLimitationReason: 'cpu' }],
  ]);
  const sample = async (at) => { h.clock(at); h.peer.pc.report = report(at); await h.media.updateStreamStats(); await settle(h); };
  await sample(1000); // engasgou por um instante e o espectador fechou a transmissão
  h.self.viewers = []; h.media.syncScreenSubscriptions(); await settle(h);
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  await sample(600_000); // dez minutos depois, volta a assistir: o primeiro quadro-chave pesa
  assert.ok(!h.state.screenCodecFallback, 'one CPU-limited sample after coming back is not 5 s of strain');
  assert.ok(!h.state.screenMotion, 'nor 5 s of heavy content');
  for (const at of [601_500, 603_000, 604_500]) await sample(at);
  assert.ok(!h.state.screenCodecFallback);
  await sample(605_000);
  assert.equal(h.state.screenCodecFallback, 'video/VP8', 'a real 5 s strain still switches the codec');
});

test('a text preset sends full resolution to small tiles until the content turns out to be heavy', async () => {
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  h.events.get('screen:quality')({ viewer: 'viewer', demand: { mode: 'auto', maxHeight: 540, background: false } });
  await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video');
  assert.equal(video.params.encodings[0].scaleResolutionDownBy, 1, 'text: the viewer scales 1080p down better than the encoder');
  const screenTrack = h.screen.getVideoTracks()[0];
  const report = (at) => new Map([
    ['source', { id: 'source', type: 'media-source', trackIdentifier: screenTrack.id, framesPerSecond: 30 }],
    ['codec', { id: 'codec', type: 'codec', mimeType: 'video/VP8' }],
    ['screen', { id: 'screen', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', bytesSent: at * 490, framesSent: at * .03, framesEncoded: at * .03, totalEncodeTime: at * .03 * .012,
      framesPerSecond: 30, timestamp: at, qualityLimitationReason: 'none', targetBitrate: 4_000_000 }],
  ]);
  for (const at of [1000, 2500, 4000, 5500]) { h.clock(at); h.peer.pc.report = report(at); await h.media.updateStreamStats(); }
  assert.ok(!h.state.screenMotion, 'needs 5 s of a saturated encoder');
  for (const at of [7000, 8500]) { h.clock(at); h.peer.pc.report = report(at); await h.media.updateStreamStats(); }
  await settle(h);
  assert.equal(h.state.screenMotion, true);
  assert.equal(video.params.encodings[0].scaleResolutionDownBy, 2, 'heavy content: the small tile gets its own size again');
  assert.ok(!h.state.screenCodecFallback, '12 ms per frame is not a CPU limit');
  h.media.stopVideo('screen');
  assert.equal(h.state.screenMotion, null);
});

test('the 60 fps preset keeps resolution and frame rate, falling back to maintain-framerate where unsupported', async () => {
  const h = mediaHarness();
  h.state.sharePreset = 'p1080_60';
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  assert.equal(h.peer.senders.screen.find((s) => s.track.kind === 'video').params.degradationPreference, 'maintain-framerate-and-resolution');
  const old = mediaHarness();
  old.state.sharePreset = 'p1080_60';
  const addTrack = old.peer.pc.addTrack.bind(old.peer.pc);
  old.peer.pc.addTrack = (track) => {
    const sender = addTrack(track), set = sender.setParameters;
    sender.setParameters = async function (params) { if (params.degradationPreference === 'maintain-framerate-and-resolution') throw new TypeError('unknown enum value'); return set.call(this, params); };
    return sender;
  };
  old.self.viewers = ['viewer']; old.media.syncScreenSubscriptions(); await settle(old);
  const video = old.peer.senders.screen.find((s) => s.track.kind === 'video');
  assert.equal(video.params.degradationPreference, 'maintain-framerate');
  assert.equal(video.params.encodings[0].maxFramerate, 60);
  old.media.tuneSenders(); await settle(old);
  assert.equal(video.params.degradationPreference, 'maintain-framerate', 'later tuning does not retry the unsupported value');
});

test('a screen joining a call that only carried audio tells the encoder where to start, with a fixed value', async () => {
  const h = mediaHarness();
  h.state.sharePreset = 'p1080_60';
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const video = h.peer.senders.screen.find((s) => s.track.kind === 'video');
  h.peer.pc.getTransceivers().find((t) => t.sender === video).mid = '2';
  const offer = { type: 'offer', sdp: answerSdp };
  const ceiling = (sdp) => policy.bandwidthCeiling(sdp, { 2: 24_000 });
  assert.equal(h.media.remoteDescription(h.peer, offer), offer, 'the connection opens without a ceiling: with one, lossy Wi-Fi started frozen');
  const kbps = Math.round(h.media.videoBitrates().get('viewer').screen * .9 / 1000);
  assert.ok(kbps >= 3000, `90% of the viewer's screen budget (${kbps} kbps)`);
  const answer = h.media.remoteDescription(h.peer, { type: 'answer', sdp: answerSdp });
  assert.equal(answer.type, 'answer');
  assert.equal(answer.sdp, policy.startBitrate(answerSdp, { 2: kbps }));
  h.state.uploadMbps = 3;
  assert.equal(h.media.remoteDescription(h.peer, { type: 'answer', sdp: answerSdp }).sdp, answer.sdp, 'renegotiations keep the first value');
  h.peer.bandCeiling = 24_000; // o medidor pôs um teto (probeBand): vale nas ofertas e nas respostas
  assert.equal(h.media.remoteDescription(h.peer, offer).sdp, ceiling(answerSdp));
  assert.equal(h.media.remoteDescription(h.peer, { type: 'answer', sdp: answerSdp }).sdp, ceiling(answer.sdp));
  const warm = mediaHarness();
  warm.state.local.camera = warm.stream([warm.track('video')]);
  warm.self.viewers = ['viewer']; warm.media.syncScreenSubscriptions(); await settle(warm);
  const screenSender = warm.peer.senders.screen.find((s) => s.track.kind === 'video');
  warm.peer.pc.getTransceivers().find((t) => t.sender === screenSender).mid = '2';
  const plainAnswer = { type: 'answer', sdp: answerSdp };
  assert.equal(warm.media.remoteDescription(warm.peer, plainAnswer), plainAnswer, 'a camera already warmed the estimate');
  warm.state.local.screen = null;
  assert.equal(warm.media.remoteDescription(warm.peer, plainAnswer), plainAnswer, 'without a screen nothing changes');
});

test('viewers who join at the same moment start one after the other; whoever joins alone does not wait', async () => {
  const h = mediaHarness(), waits = [];
  h.context.setTimeout = (fn, ms) => { if (ms >= 700) waits.push(ms); fn(); };
  const others = ['b', 'c', 'd', 'e'].map((sid) => h.makePeer(sid));
  for (const peer of others) h.state.peers.set(peer.sid, peer);
  h.clock(5000);
  h.self.viewers = ['viewer', 'b', 'c', 'd', 'e'];
  h.media.syncScreenSubscriptions(); await settle(h); await Promise.all(others.map((peer) => peer.mediaQueue));
  assert.deepEqual(waits, [700, 1400, 2100, 2100], 'never more than 2.1 s');
  assert.ok(others.every((peer) => peer.senders.screen.some((sender) => sender.track?.kind === 'video')), 'everyone gets the screen');
  // Bem depois: quem sai e volta sozinho começa na hora.
  waits.length = 0; h.clock(60_000);
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await Promise.all(others.map((peer) => peer.mediaQueue));
  h.self.viewers = ['viewer', 'b']; h.media.syncScreenSubscriptions(); await others[0].mediaQueue;
  assert.deepEqual(waits, []);
});

test('Movimento with several viewers: a tile without steps goes to 30 fps first, so 1080p keeps its resolution', async () => {
  const h = mediaHarness();
  h.state.sharePreset = 'p1080_60';
  const small = h.makePeer('small');
  h.state.peers.set('small', small);
  h.self.viewers = ['viewer', 'small'];
  h.events.get('screen:quality')({ viewer: 'viewer', demand: { mode: 'auto', maxHeight: 1080, background: false } });
  h.events.get('screen:quality')({ viewer: 'small', demand: { mode: 'auto', maxHeight: 540, background: false } });
  h.media.syncScreenSubscriptions(); await settle(h); await small.mediaQueue;
  const screenTrack = h.screen.getVideoTracks()[0];
  const report = (at) => new Map([
    ['source', { id: 'source', type: 'media-source', trackIdentifier: screenTrack.id, framesPerSecond: 60 }],
    ['codec', { id: 'codec', type: 'codec', mimeType: 'video/H264' }],
    ['screen', { id: 'screen', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', codecId: 'codec', bytesSent: at * 500, framesSent: at * 20 / 1000, framesPerSecond: 20, timestamp: at }],
  ]);
  // Os dois engasgam juntos (20 fps de 60): o processador é um só.
  const levels = [];
  for (let at = 1000; at <= 13_000; at += 1500) {
    h.clock(at); h.peer.pc.report = report(at); small.pc.report = report(at);
    await h.media.updateStreamStats();
    levels.push([h.peer.adaptation.level || 0, !!small.adaptation.half]);
  }
  assert.deepEqual(levels[3], [0, true], 'the 540p tile (no steps below it) goes to 30 fps; 1080p stays');
  await settle(h); await small.mediaQueue;
  assert.equal(small.senders.screen.find((s) => s.track?.kind === 'video').params.encodings[0].maxFramerate, 30);
  assert.deepEqual(levels.at(-1), [1, true], `still strained: only then 1080p goes to 900p (${JSON.stringify(levels)})`);
});

test('a connection that dropped and came back by itself still recovers the next time it fails', async () => {
  const h = mediaHarness();
  const pc = h.peer.pc;
  pc.restarts = 0;
  pc.restartIce = () => { pc.restarts++; };
  // Queda curta: "disconnected" agenda uma tentativa; a conexão volta sozinha antes dela.
  pc.connectionState = 'disconnected'; h.media.connectionChanged(h.peer);
  assert.ok(h.peer.recoveryTimer, 'a recovery is scheduled');
  pc.connectionState = 'connected'; h.media.connectionChanged(h.peer);
  assert.equal(h.peer.recoveryTimer, null, 'the cancelled timer does not stay behind');
  // Queda longa depois: antes da correção, o timer cancelado bloqueava esta tentativa para sempre.
  pc.connectionState = 'failed'; h.media.connectionChanged(h.peer);
  assert.ok(h.peer.recoveryTimer);
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal(pc.restarts, 1, 'ICE restarted 2 s after failing');
  assert.equal(h.peer.recoveryAttempts, 1);
  assert.ok(h.peer.recoveryTimer, 'keeps trying while the person is in the call');
  // A internet voltou: tenta na hora.
  h.listeners.online();
  assert.equal(pc.restarts, 2);
  pc.connectionState = 'connected'; h.media.connectionChanged(h.peer);
  assert.deepEqual([h.peer.recoveryTimer, h.peer.recoveryAttempts], [null, 0]);
  h.listeners.online();
  assert.equal(pc.restarts, 2, 'connected peers are left alone');
});

test('connections start with UDP-only TURN and add TURN over TCP on the first ICE restart', async () => {
  const h = mediaHarness();
  h.state.iceServers = [{ urls: 'stun:stun.example:19302' }, { urls: ['turn:t.example:3478?transport=udp', 'turn:t.example:3478?transport=tcp'], username: 'u', credential: 'c' }];
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(h.media.firstIceServers()), [{ urls: ['stun:stun.example:19302'] }, { urls: ['turn:t.example:3478?transport=udp'], username: 'u', credential: 'c' }]);
  const pc = h.peer.pc;
  pc.restarts = 0; pc.configs = [];
  pc.restartIce = () => { pc.restarts++; };
  pc.setConfiguration = (config) => { pc.configs.push(plain(config)); };
  pc.connectionState = 'failed'; h.media.connectionChanged(h.peer);
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal(pc.restarts, 1);
  assert.deepEqual(pc.configs, [{ iceServers: plain(h.state.iceServers) }], 'the restart brings TURN over TCP');
  h.listeners.online();
  assert.equal(pc.restarts, 2);
  assert.equal(pc.configs.length, 1, 'the same servers are not applied again');
  // A senha do retransmissor foi renovada (public/app.js): o próximo reinício já usa a nova.
  h.state.iceServers = [h.state.iceServers[0], { ...h.state.iceServers[1], username: '1800000000:conta', credential: 'nova' }];
  pc.connectionState = 'failed';
  h.listeners.online();
  assert.equal(pc.restarts, 3);
  assert.deepEqual(pc.configs.at(-1), { iceServers: plain(h.state.iceServers) });
  clearTimeout(h.peer.recoveryTimer);
});

test('a connection still trying after the wait restarts with TURN over TCP, counting from when it started trying', async () => {
  const h = mediaHarness();
  h.state.iceServers = [{ urls: ['turn:t.example:3478?transport=udp', 'turn:t.example:3478?transport=tcp'], username: 'u', credential: 'c' }];
  const pc = h.peer.pc;
  pc.restarts = 0; pc.configs = [];
  pc.restartIce = () => { pc.restarts++; };
  pc.setConfiguration = (config) => { pc.configs.push(JSON.parse(JSON.stringify(config))); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Quem atende demora a responder: a conexão fica em "new" além da espera, e a contagem ainda não começou.
  pc.connectionState = 'new'; h.media.connectionChanged(h.peer);
  await wait(50);
  pc.connectionState = 'connecting'; h.media.connectionChanged(h.peer);
  await wait(5);
  assert.equal(pc.restarts, 0, 'the wait counts from "connecting"');
  // Rede que bloqueia UDP: segue tentando.
  await wait(50);
  assert.equal(pc.restarts, 1);
  assert.match(JSON.stringify(pc.configs), /transport=tcp/, 'the restart brings TURN over TCP');
  // O reinício volta a "connecting": não arma de novo.
  h.media.connectionChanged(h.peer);
  await wait(50);
  assert.equal(pc.restarts, 1);
  // Conexão que fechou a tempo fica como está.
  const other = mediaHarness(), quick = other.peer.pc;
  quick.restarts = 0; quick.restartIce = () => { quick.restarts++; };
  quick.connectionState = 'connecting'; other.media.connectionChanged(other.peer);
  quick.connectionState = 'connected'; other.media.connectionChanged(other.peer);
  await wait(50);
  assert.equal(quick.restarts, 0, 'a connection that closed is not restarted');
});

test('viewer resize and background requests are coalesced without stopping the subscribed audio', async () => {
  const h = mediaHarness();
  let width = 320;
  h.nodes.set('[data-key="screen-viewer"] video', { getBoundingClientRect: () => ({ width, height: width * 9 / 16 }), videoWidth: 1920, videoHeight: 1080, isConnected: true });
  // The receiver is subscribed to the other participant's stream.
  h.self.viewers = [];
  const entry = { channel: 'room', viewers: ['self'] };
  const socket = { connected: true, timeout: (ms) => {
    assert.equal(ms, 5000);
    return { emit: (event, payload, ack) => { h.calls.push({ event, payload }); ack(null, { ok: true }); } };
  } };
  // Harness voiceEntry is fixed; wire a second MediaSession with a receiver entry.
  const media = h.context.window.MediaSession({ state: h.state, socket, call: () => { throw Error('automatic requests must be quiet'); }, el: () => ({}), toast() {},
    voiceEntry: (sid) => sid === 'viewer' ? entry : h.self, member: () => ({}), render() {}, renderStage() {}, sendVoiceState() {}, preferCodec() {} });
  // Em Automática a qualidade acompanha o tamanho do bloco (no computador o padrão é "Mais nitidez").
  assert.equal(media.getWatchQuality('viewer'), 'source');
  media.setWatchQuality('viewer', 'auto');
  media.syncViewerQuality(); width = 640; media.syncViewerQuality();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].payload.quality.maxHeight, 360);
  h.context.document.hidden = true;
  media.syncViewerQuality(); await new Promise((r) => setTimeout(r, 300));
  assert.equal(h.calls[1].payload.quality.background, true);
  socket.connected = false; width = 960;
  media.syncViewerQuality(); await new Promise((r) => setTimeout(r, 300));
  assert.equal(h.calls.length, 2);
  socket.connected = true;
  media.syncViewerQuality(); await new Promise((r) => setTimeout(r, 300));
  assert.equal(h.calls[2].payload.quality.maxHeight, 540);
  assert.ok(h.calls.every((c) => c.event === 'screen:quality'));
});

test('watch/unwatch suspends both screen tracks while preserving the microphone', async () => {
  const h = mediaHarness();
  h.media.syncScreenSubscriptions(); await h.peer.mediaQueue;
  assert.equal(h.peer.senders.screen.length, 0);
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await h.peer.mediaQueue;
  assert.equal(h.peer.senders.screen.filter((s) => s.track).length, 2);
  h.self.viewers = []; h.media.syncScreenSubscriptions(); await h.peer.mediaQueue;
  assert.ok(h.peer.senders.screen.every((s) => s.track === null));
  assert.equal(h.microphone.readyState, 'live');
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await h.peer.mediaQueue;
  assert.equal(h.peer.senders.screen.filter((s) => s.track).length, 2);
});

test('a viewer who comes back after a switch to a source with sound also gets the sound', async () => {
  const h = mediaHarness();
  h.state.local.screen = h.stream([h.track('video')]); // uma janela, sem áudio
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  h.self.viewers = []; h.media.syncScreenSubscriptions(); await settle(h);
  h.context.navigator.mediaDevices.getDisplayMedia = async () => h.stream([h.track('video'), h.track('audio')]);
  await h.media.switchScreen(); // a tela inteira, com o som do computador
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  const sent = h.peer.senders.screen.map((s) => s.track);
  assert.deepEqual([...sent.map((t) => t?.kind)].sort(), ['audio', 'video']);
  assert.ok(sent.every((t) => h.state.local.screen.getTracks().includes(t) && t.readyState === 'live'));
});

test('someone who starts watching during a source switch gets the new source, not the stopped one', async () => {
  const h = mediaHarness();
  const other = h.makePeer('viewer2');
  h.state.peers.set('viewer2', other);
  h.self.viewers = ['viewer2']; h.media.syncScreenSubscriptions(); await settle(h); await other.mediaQueue;
  let release;
  policy.enqueue(other, () => new Promise((resolve) => { release = resolve; })); // viewer2 ainda ajustando o envio
  const switching = h.media.switchScreen();
  await new Promise((resolve) => setTimeout(resolve, 10));
  h.self.viewers = ['viewer', 'viewer2']; h.media.syncScreenSubscriptions(); await settle(h); // a troca já passou por "viewer"
  release(); await switching; await settle(h); await other.mediaQueue;
  for (const peer of [h.peer, other]) {
    const sent = peer.senders.screen.map((s) => s.track);
    assert.deepEqual([...sent.map((t) => `${t?.kind}:${t?.readyState}`)].sort(), ['audio:live', 'video:live'], peer.sid);
    assert.ok(sent.every((t) => h.state.local.screen.getTracks().includes(t)), peer.sid);
  }
});

test('source-switch failure keeps previous tracks alive and reports failure', async () => {
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await h.peer.mediaQueue;
  const sender = h.peer.senders.screen[0];
  const old = sender.track;
  sender.replaceTrack = async () => { throw Error('unsupported track'); };
  await h.media.switchScreen();
  assert.equal(h.state.local.screen, h.screen);
  assert.equal(old.readyState, 'live');
  assert.ok(h.notices.some((msg) => msg.includes('anterior foi mantida')));
});

test('closing the desktop picker is quiet on start and source switch; real denial is reported', async () => {
  const h = mediaHarness();
  const cancelled = Object.assign(new Error('closed'), { name: 'ShareCancelledError' });
  h.context.navigator.mediaDevices.getDisplayMedia = async () => { throw cancelled; };
  await h.media.switchScreen();
  assert.equal(h.state.local.screen, h.screen);
  assert.equal(h.screen.getVideoTracks()[0].readyState, 'live');
  assert.equal(h.state.captureBusy, false);
  h.media.stopVideo('screen');
  await h.media.startVideo('screen');
  assert.equal(h.state.local.screen, null);
  assert.equal(h.state.captureBusy, false);
  assert.deepEqual(h.notices, []);
  h.context.navigator.mediaDevices.getDisplayMedia = async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); };
  await h.media.startVideo('screen');
  assert.ok(h.notices.some((message) => message.includes('não autorizado')));
});

test('desktop app mixes are not filtered as call audio and dispose on stop and stale capture', async () => {
  const h = mediaHarness();
  h.media.stopVideo('screen');
  let cleaned = 0;
  const makeCapture = () => {
    const s = h.stream([h.track('video'), h.track('audio')]);
    s.desktopAudioMode = 'app';
    s.desktopAudioCleanup = () => { cleaned++; };
    return s;
  };
  h.context.navigator.mediaDevices.getDisplayMedia = async () => makeCapture();
  await h.media.startVideo('screen');
  assert.equal(h.state.shareAudioMode, 'app');
  assert.equal(h.ownAudio.cleaned.length, 0, 'chosen app audio bypasses call echo filtering');
  h.media.stopVideo('screen');
  assert.equal(cleaned, 1);
  let finish;
  h.context.navigator.mediaDevices.getDisplayMedia = () => new Promise(resolve => { finish = resolve; });
  const pending = h.media.startVideo('screen');
  h.state.voiceChannel = null;
  finish(makeCapture());
  await pending;
  assert.equal(cleaned, 2, 'a capture that finishes after leaving releases its mixer');
});

test('capture completing after leaving a room releases its tracks', async () => {
  const h = mediaHarness();
  h.media.stopVideo('screen');
  let resolve;
  h.context.navigator.mediaDevices.getDisplayMedia = () => new Promise((r) => { resolve = r; });
  const pending = h.media.startVideo('screen');
  h.media.stopVideo('screen'); h.state.voiceChannel = null;
  let stopped = 0;
  resolve({ getTracks: () => [{ stop() { stopped++; } }] });
  await pending;
  assert.equal(stopped, 1);
  assert.equal(h.state.local.screen, null);
});

test('server validates viewers and cleans subscriptions on stop, leave and disconnect', { timeout: 25000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resenhex-media-test-'));
  const port = 38000 + Math.floor(Math.random() * 10000), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_FILE: path.join(dir, 'data.json'), UPLOAD_DIR: path.join(dir, 'uploads'), ACCESS_PASSWORD: '', ACCESS_PASSWORD_B64: '' }, stdio: 'ignore' });
  const clients = [];
  const emit = (socket, event, payload = {}) => socket.timeout(3000).emitWithAck(event, payload);
  const until = async (check) => { for (let i = 0; i < 80; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 40)); } throw Error('condition timed out'); };
  try {
    await until(async () => { try { return (await fetch(base + '/config')).ok; } catch { return false; } });
    async function connect(name) {
      const socket = io(base, { autoConnect: false, reconnection: false });
      clients.push(socket);
      socket.on('state', (s) => { socket.snapshot = s; }); socket.on('state:patch', (p) => applyPatch(socket.snapshot, p));
      await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); socket.connect(); });
      const auth = await emit(socket, 'auth', { mode: 'register', name, password: 'test-only-2026', confirmPassword: 'test-only-2026' });
      assert.ok(auth.accountId);
      if (!auth.serverId) {
        const invite = await emit(clients[0], 'server:invite', {});
        assert.ok(!(await emit(socket, 'server:join', { code: invite.code })).error);
      }
      return socket;
    }
    const host = await connect('Host'), viewer = await connect('Viewer'), outsider = await connect('Elsewhere');
    const qualityEvents = [], outsiderQuality = [];
    host.on('screen:quality', (event) => qualityEvents.push(event));
    outsider.on('screen:quality', (event) => outsiderQuality.push(event));
    const avatar = 'data:image/png;base64,' + PNG.sync.write({ width: 32, height: 32, data: Buffer.alloc(4096, 200) }).toString('base64');
    assert.ok((await emit(host, 'profile', { avatar: 'data:image/svg+xml;base64,PHN2Zz4=' })).error);
    const profile = await emit(host, 'profile', { color: '#123456', avatar });
    assert.match(profile.avatarUrl, /^\/avatars\/[a-f0-9]{64}\.png$/);
    await until(() => viewer.snapshot.members.some((m) => m.name === 'Host' && m.avatarUrl === profile.avatarUrl));
    const response = await fetch(base + profile.avatarUrl);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^image\/png/);
    assert.equal(PNG.sync.read(Buffer.from(await response.arrayBuffer())).width, 32);
    // Another account can use the same image; removing one must not break the other.
    assert.equal((await emit(viewer, 'profile', { avatar })).avatarUrl, profile.avatarUrl);
    const edited = await emit(host, 'profile', { color: '#654321' });
    assert.equal(edited.avatarUrl, profile.avatarUrl);
    await until(() => {
      try { return Object.values(require('../server/store').readRoot(path.join(dir, 'data.db')).accounts).some((account) => account.name === 'Host' && '/avatars/' + account.avatar === profile.avatarUrl); } catch { return false; }
    });
    assert.equal((await emit(host, 'profile', { avatar: null })).avatarUrl, null);
    assert.equal((await fetch(base + profile.avatarUrl)).status, 200);
    assert.equal((await emit(viewer, 'profile', { avatar: null })).avatarUrl, null);
    assert.equal((await fetch(base + profile.avatarUrl)).status, 404);
    const rooms = host.snapshot.channels.filter((c) => c.type === 'voice');
    const room = rooms[0].id;
    await emit(host, 'voice:join', { channel: room });
    await emit(viewer, 'voice:join', { channel: room });
    await emit(outsider, 'voice:join', { channel: rooms[1].id });
    assert.ok((await emit(viewer, 'screen:watch', { target: host.id, watching: true })).error);
    await emit(host, 'voice:state', { sharing: true });
    assert.ok((await emit(outsider, 'screen:watch', { target: host.id, watching: true })).error);
    assert.ok((await emit(host, 'screen:watch', { target: host.id, watching: true })).error);
    assert.ok((await emit(viewer, 'screen:watch', { target: host.id, watching: 'yes' })).error);
    assert.ok((await emit(viewer, 'screen:watch', { target: host.id, watching: true, quality: { mode: 'auto', maxHeight: 9000, background: false } })).error);
    assert.ok((await emit(viewer, 'screen:quality', { target: host.id, quality: { mode: 'auto', maxHeight: 360, background: false } })).error);
    assert.ok((await emit(viewer, 'screen:watch', { target: host.id, watching: true })).ok);
    await until(() => host.snapshot.voice.find((v) => v.sid === host.id)?.viewers.length === 1);
    await until(() => qualityEvents.length === 1);
    assert.deepEqual(qualityEvents[0], { viewer: viewer.id, demand: { mode: 'auto', maxHeight: 1080, background: false } });
    const quality = { mode: 'economy', maxHeight: 360, background: true };
    assert.ok((await emit(outsider, 'screen:quality', { target: host.id, quality })).error);
    assert.ok((await emit(viewer, 'screen:quality', { target: host.id, quality: { ...quality, background: 'yes' } })).error);
    assert.ok((await emit(viewer, 'screen:quality', { target: host.id, quality })).ok);
    await until(() => qualityEvents.length === 2);
    assert.deepEqual(qualityEvents[1], { viewer: viewer.id, demand: quality });
    await emit(viewer, 'screen:quality', { target: host.id, quality });
    assert.equal(qualityEvents.length, 2);
    // Celulares informam os codecs que decodificam por hardware; só nomes conhecidos passam.
    assert.ok((await emit(viewer, 'screen:quality', { target: host.id, quality: { ...quality, codecs: ['video/evil'] } })).error);
    assert.ok((await emit(viewer, 'screen:quality', { target: host.id, quality: { ...quality, codecs: 'video/H264' } })).error);
    assert.ok((await emit(viewer, 'screen:quality', { target: host.id, quality: { ...quality, codecs: ['video/H264', 'video/H264'] } })).ok);
    await until(() => qualityEvents.length === 3);
    assert.deepEqual(qualityEvents[2].demand, { ...quality, codecs: ['video/H264'] });
    assert.ok((await emit(viewer, 'screen:quality', { target: host.id, quality })).ok);
    await until(() => qualityEvents.length === 4);
    assert.equal(outsiderQuality.length, 0);
    await emit(viewer, 'screen:watch', { target: host.id, watching: true });
    assert.equal(host.snapshot.voice.find((v) => v.sid === host.id).viewers.length, 1);
    await emit(viewer, 'screen:watch', { target: host.id, watching: false });
    await until(() => host.snapshot.voice.find((v) => v.sid === host.id)?.viewers.length === 0);
    await until(() => qualityEvents.at(-1)?.demand === null);
    assert.ok((await emit(viewer, 'screen:quality', { target: host.id, quality })).error);
    await emit(viewer, 'screen:watch', { target: host.id, watching: true });
    await emit(host, 'voice:state', { sharing: false });
    assert.equal(host.snapshot.voice.find((v) => v.sid === host.id).viewers.length, 0);
    await emit(host, 'voice:state', { sharing: true });
    await emit(viewer, 'screen:watch', { target: host.id, watching: true });
    await emit(viewer, 'voice:leave');
    await until(() => host.snapshot.voice.find((v) => v.sid === host.id)?.viewers.length === 0);
    await until(() => qualityEvents.at(-1)?.demand === null);
    await emit(viewer, 'voice:join', { channel: room });
    await emit(viewer, 'screen:watch', { target: host.id, watching: true });
    viewer.close();
    await until(() => host.snapshot.voice.find((v) => v.sid === host.id)?.viewers.length === 0);
  } finally {
    clients.forEach((client) => client.close());
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill(); await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('screen audio that carries the call is cleaned; excluded system audio and tab audio are not', async () => {
  const h = mediaHarness();
  h.media.stopVideo('screen');
  const capture = (videoSettings, audioSettings) => {
    const video = h.track('video'), audio = h.track('audio');
    video.settings = { ...video.settings, ...videoSettings };
    audio.settings = audioSettings;
    const stream = h.stream([video, audio]);
    h.context.navigator.mediaDevices.getDisplayMedia = async () => stream;
    return stream;
  };
  const cases = [
    [{ displaySurface: 'monitor' }, { deviceId: 'loopback', restrictOwnAudio: false }, true, 'filter'],
    [{ displaySurface: 'monitor' }, { deviceId: 'loopback', restrictOwnAudio: true }, false, 'native'],
    [{ displaySurface: 'monitor' }, { deviceId: 'loopbackWithoutChrome' }, false, 'native'],
    [{ displaySurface: 'browser' }, { deviceId: 'tab' }, false, 'tab'],
    [{ displaySurface: 'window' }, { deviceId: 'applicationLoopback:4321' }, false, 'app'],
  ];
  for (const [video, audio, cleaned, mode] of cases) {
    const stream = capture(video, audio);
    h.ownAudio.cleaned.length = 0;
    await h.media.startVideo('screen');
    assert.equal(h.ownAudio.cleaned.includes(stream), cleaned, JSON.stringify({ video, audio }));
    assert.equal(h.state.shareAudioMode, mode);
    assert.equal(h.ownAudio.synced.at(-1), stream, 'the filter follows the live capture');
    h.media.stopVideo('screen');
    assert.equal(h.ownAudio.synced.at(-1), null, 'stopping the share releases the filter');
    assert.equal(h.state.shareAudioMode, null);
  }
  assert.equal(h.notices.filter((text) => text.includes('pode sobrar um pouco')).length, 1, 'the filter notice is shown once');

  // Sem como filtrar, quem transmite fica sabendo que as vozes vão junto, a cada transmissão.
  h.ownAudio.works = false;
  for (let i = 0; i < 2; i++) {
    capture({ displaySurface: 'monitor' }, { deviceId: 'loopback' });
    h.notices.length = 0;
    await h.media.startVideo('screen');
    assert.equal(h.state.shareAudioMode, 'mixed');
    assert.match(h.state.mediaHealth, /vão junto/, 'mixed audio is announced');
    if (i === 0) assert.ok(h.notices.some((text) => text.includes('vão junto')), 'and shown');
    h.media.stopVideo('screen');
  }
});

test('the Windows app following the match: a closed game window waits for the switch back instead of ending the stream', async () => {
  const h = mediaHarness();
  h.media.stopVideo('screen');
  let hold = null, stopped = 0;
  h.context.window.DesktopApp = { captureScreen: (capture) => capture(), holdScreen: () => hold, shareStopped: () => { stopped++; } };
  await h.media.startVideo('screen');
  let video = h.state.local.screen.getVideoTracks()[0];
  video.readyState = 'ended'; video.onended();
  assert.equal(h.state.local.screen, null, 'without the app following, a closed window still ends the stream at once');
  assert.equal(stopped, 1, 'and the app is told');

  await h.media.startVideo('screen');
  const screen = h.state.local.screen;
  video = screen.getVideoTracks()[0];
  hold = Promise.resolve(true);
  video.readyState = 'ended'; video.onended();
  await hold;
  assert.equal(h.state.local.screen, screen, 'waits for the app to switch');
  assert.equal(h.state.sharePaused, true, 'viewers see the stream paused meanwhile');
  await h.media.switchScreen({ to: 'home', name: 'League of Legends' });
  assert.equal(h.state.local.screen, screen);
  assert.equal(screen.getVideoTracks()[0].readyState, 'live');
  assert.equal(h.state.sharePaused, false);
  assert.ok(h.notices.includes('A partida acabou. A transmissão voltou para League of Legends.'));

  // The switch failed and the previous window is already gone: nothing left to keep.
  screen.getVideoTracks()[0].readyState = 'ended';
  h.context.navigator.mediaDevices.getDisplayMedia = async () => { throw Object.assign(new Error('gone'), { name: 'NotReadableError' }); };
  await h.media.switchScreen({ to: 'game', name: 'Partida' });
  assert.equal(h.state.local.screen, null);
  assert.equal(h.state.captureBusy, false);
});

test('browser sound: window audio is asked for, retried without it when unknown, and a chosen device replaces the picker sound', async () => {
  const h = mediaHarness();
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/share-audio.js'), 'utf8'), h.context);
  h.media.stopVideo('screen');
  const asked = [];
  const devices = h.context.navigator.mediaDevices;
  const monitor = (stream) => { stream.getVideoTracks()[0].settings.displaySurface = 'monitor'; return stream; };

  // Chrome/Edge: o seletor oferece o som; numa janela, só o daquele app.
  devices.getDisplayMedia = async (options) => { asked.push(structuredClone(options)); return monitor(h.stream([h.track('video'), h.track('audio')])); };
  await h.media.startVideo('screen');
  assert.equal(asked[0].windowAudio, 'window');
  assert.equal(asked[0].systemAudio, 'include');
  assert.equal(asked[0].audio.restrictOwnAudio, true);
  h.media.stopVideo('screen');

  // Navegador que não conhece o valor "window": recusa antes do seletor, e vai de novo sem ele.
  asked.length = 0;
  devices.getDisplayMedia = async (options) => {
    asked.push(structuredClone(options));
    if (options.windowAudio) throw new TypeError("The provided value 'window' is not a valid enum value");
    return monitor(h.stream([h.track('video'), h.track('audio')]));
  };
  await h.media.startVideo('screen');
  assert.equal(asked.length, 2);
  assert.equal('windowAudio' in asked[1], false);
  assert.equal(h.state.local.screen.getAudioTracks().length, 1);
  h.media.stopVideo('screen');

  // Som escolhido no menu (a saída do PC): o seletor não oferece o dele, e o do dispositivo vai junto.
  asked.length = 0;
  const pcSound = h.track('audio');
  const opened = [];
  h.state.shareAudioDevice = { id: 'mix', label: 'Mixagem estéreo' };
  devices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'mix', label: 'Mixagem estéreo' }];
  devices.getUserMedia = async (constraints) => { opened.push(constraints); return h.stream([pcSound]); };
  devices.getDisplayMedia = async (options) => { asked.push(structuredClone(options)); return monitor(h.stream([h.track('video')])); };
  h.ownAudio.cleaned.length = 0;
  await h.media.startVideo('screen');
  assert.equal(asked[0].audio, false);
  assert.equal(asked[0].systemAudio, 'exclude');
  assert.equal('windowAudio' in asked[0], false);
  assert.deepEqual(JSON.parse(JSON.stringify(opened[0].audio.deviceId)), { exact: 'mix' });
  assert.deepEqual(h.state.local.screen.getAudioTracks(), [pcSound]);
  assert.equal(h.ownAudio.cleaned.length, 1, 'the call voices are filtered out of the computer sound');
  assert.equal(h.state.shareAudioMode, 'filter');
  h.media.stopVideo('screen');
  assert.equal(pcSound.readyState, 'ended', 'stopping the share closes the device');

  // O dispositivo sumiu: a tela vai sem som e a pessoa sabe por quê.
  devices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'mic', label: 'Microfone' }];
  h.notices.length = 0;
  await h.media.startVideo('screen');
  assert.equal(h.state.local.screen.getAudioTracks().length, 0);
  assert.ok(h.notices.some((text) => text.includes('"Mixagem estéreo" não está mais neste PC')), h.notices.join(' | '));
  h.media.stopVideo('screen');

  // Linux com o Chrome, sem som do seletor: o aviso diz como mandar o som do PC.
  h.state.shareAudioDevice = null;
  h.context.navigator.userAgent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
  devices.getDisplayMedia = async () => monitor(h.stream([h.track('video')]));
  h.notices.length = 0;
  await h.media.startVideo('screen');
  assert.ok(h.notices.some((text) => text.startsWith('No Linux, o Chrome só manda o som de uma aba')), h.notices.join(' | '));
  h.media.stopVideo('screen');

  // No app de Windows a escolha é do próprio app: nada de windowAudio nem do dispositivo do navegador.
  asked.length = 0;
  h.state.shareAudioDevice = { id: 'mix', label: 'Mixagem estéreo' };
  h.context.window.DesktopApp = { available: true, captureScreen: (capture) => capture() };
  devices.getDisplayMedia = async (options) => { asked.push(structuredClone(options)); return monitor(h.stream([h.track('video'), h.track('audio')])); };
  opened.length = 0;
  await h.media.startVideo('screen');
  assert.equal('windowAudio' in asked[0], false);
  assert.ok(asked[0].audio, 'the app still asks for its own sound');
  assert.equal(opened.length, 0);
  h.media.stopVideo('screen');
});

test('a muted own stream stays silent on the new source and comes back with sound on the next stream', async () => {
  const h = mediaHarness();
  h.self.viewers = ['viewer']; h.media.syncScreenSubscriptions(); await settle(h);
  h.state.shareMuted = true;
  const next = h.stream([h.track('video'), h.track('audio')]), sound = next.getAudioTracks()[0];
  let whenSent;
  for (const sender of h.peer.senders.screen) {
    const replace = sender.replaceTrack;
    sender.replaceTrack = function (track) { if (track === sound) whenSent = track.enabled; return replace.call(this, track); };
  }
  h.context.navigator.mediaDevices.getDisplayMedia = async () => next;
  await h.media.switchScreen(); await settle(h);
  assert.equal(whenSent, false, 'silenced before anyone receives it');
  assert.equal(h.state.local.screen.getAudioTracks()[0], sound);
  assert.equal(sound.enabled, false);
  assert.notEqual(h.state.local.screen.getVideoTracks()[0].enabled, false, 'the picture goes on');
  h.media.stopVideo('screen');
  assert.equal(h.state.shareMuted, false);
});
