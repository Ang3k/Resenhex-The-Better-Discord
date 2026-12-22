window.MediaSfu = function ({ state, renderStage, applyAudio, watchSpeaking, unwatchSpeaking, closePeer, notice, onLost, tuneReceiver }) {
  let room = null, generation = 0, profile = '', topLadder = null;
  const queues = new Map(), samples = new Map(), layouts = new Map();
  const active = () => state.mediaTransport === 'sfu';
  const sdk = () => window.LivekitClient;
  const profileSignature = () => JSON.stringify([state.sharePreset, state.uploadMbps, !!state.local.screen, !!state.local.camera]);
  let sdkLoading;
  function loadSdk() {
    if (sdk()) return Promise.resolve();
    sdkLoading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = '/vendor/livekit-client.js';
      script.onload = resolve;
      script.onerror = () => { sdkLoading = null; script.remove(); reject(new Error('O módulo de mídia não carregou. Recarregue o Resenhex.')); };
      document.head.append(script);
    });
    return sdkLoading;
  }
  const source = (kind, track) => kind === 'microphone' ? sdk().Track.Source.Microphone : kind === 'camera' ? sdk().Track.Source.Camera : track.kind === 'audio' ? sdk().Track.Source.ScreenShareAudio : sdk().Track.Source.ScreenShare;
  // Protocol TrackSource numbers: camera 1, microphone 2, screen 3, screen audio 4.
  function allowed(value) {
    const permission = room?.localParticipant.permissions;
    return !!permission?.canPublish && (!permission.canPublishSources?.length || permission.canPublishSources.includes(value));
  }
  const canPublish = (kind) => allowed(kind === 'microphone' ? 2 : kind === 'camera' ? 1 : 3);
  const sourceNumber = (src) => ({ camera: 1, microphone: 2, screen_share: 3, screen_share_audio: 4 })[src] || 0;
  function peer(participant) {
    const sid = participant.identity;
    if (!state.peers.has(sid)) state.peers.set(sid, { sid, participant, remote: { screen: null, camera: null }, remoteIds: {}, senders: { screen: [], camera: [] }, stats: {}, adaptation: {},
      pc: { get connectionState() { return room?.state === 'connected' ? 'connected' : 'disconnected'; }, signalingState: 'stable', close() { this.signalingState = 'closed'; }, restartIce() {}, getSenders: () => [], getReceivers: () => [] } });
    return state.peers.get(sid);
  }
  const isScreen = (publication) => [sdk().Track.Source.ScreenShare, sdk().Track.Source.ScreenShareAudio].includes(publication.source);
  function subscribed(track, publication, participant) {
    const p = peer(participant), native = track.mediaStreamTrack;
    if (publication.source === sdk().Track.Source.Microphone) {
      p.micStream = new MediaStream([native]);
      p.audioEl ||= new Audio(); p.audioEl.autoplay = true; p.audioEl.srcObject = p.micStream;
      if (state.speakerDeviceId && p.audioEl.setSinkId) p.audioEl.setSinkId(state.speakerDeviceId).catch(() => {});
      p.audioEl.play().catch(() => {});
      unwatchSpeaking(p.sid); watchSpeaking(p.sid, p.micStream);
    } else {
      const kind = isScreen(publication) ? 'screen' : 'camera';
      if (kind === 'screen' && native.kind === 'video') tuneReceiver?.(track.receiver);
      p.remote[kind] ||= new MediaStream();
      p.remote[kind].addTrack(native);
      p.remoteIds[kind] = p.remote[kind].id;
    }
    renderStage(); applyAudio();
  }
  function unsubscribed(track, publication, participant) {
    const p = state.peers.get(participant.identity);
    if (!p) return;
    if (publication.source === sdk().Track.Source.Microphone) {
      if (p.audioEl) p.audioEl.srcObject = null;
      p.micStream = null; unwatchSpeaking(p.sid);
    } else {
      const kind = isScreen(publication) ? 'screen' : 'camera';
      p.remote[kind]?.removeTrack(track.mediaStreamTrack);
      if (!p.remote[kind]?.getTracks().length) p.remote[kind] = null;
    }
    renderStage(); applyAudio();
  }
  function subscriptions(isWatching, demand) {
    if (!room) return;
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        const wanted = !isScreen(publication) || isWatching(participant.identity);
        if (publication.isSubscribed !== wanted) publication.setSubscribed(wanted);
        // Cameras: small in the grid, full quality only when highlighted.
        if (publication.source === sdk().Track.Source.Camera && wanted) {
          const height = state.pinned === 'user-' + participant.identity ? 720 : 360;
          const size = publication.dimensions || { width: 16, height: 9 };
          publication.setVideoDimensions({ width: Math.round(height * size.width / size.height), height });
        }
        if (publication.source === sdk().Track.Source.ScreenShare && wanted) {
          const quality = demand(participant.identity);
          const size = publication.dimensions || { width: 16, height: 9 };
          publication.setVideoDimensions({ width: Math.round(quality.maxHeight * size.width / size.height), height: quality.maxHeight });
          publication.setVideoFPS(quality.background ? 5 : quality.mode === 'economy' ? 15 : 60);
          publication.setEnabled(!quality.background);
        }
      }
    }
  }
  let refreshSubscriptions = () => {};
  async function connect(credentials) {
    disconnect();
    const epoch = generation;
    await loadSdk();
    if (epoch !== generation) throw new Error('A chamada foi encerrada.');
    // Deferred negotiation avoids reconfiguring a pre-offer PeerConnection in
    // Chromium/Electron. Publisher and subscriber transports stay constant
    // regardless of the number of people in the room.
    const current = new (sdk().Room)({ singlePeerConnection: false, adaptiveStream: false, dynacast: true, stopLocalTrackOnUnpublish: false, disconnectOnPageLeave: true });
    room = current;
    const E = sdk().RoomEvent;
    const guard = (fn) => (...args) => { if (room === current && epoch === generation) fn(...args); };
    current.on(E.ParticipantConnected, guard((p) => { peer(p); refreshSubscriptions(); renderStage(); }));
    current.on(E.ParticipantDisconnected, guard((p) => { closePeer(p.identity); renderStage(); }));
    current.on(E.TrackPublished, guard(() => refreshSubscriptions()));
    current.on(E.TrackSubscribed, guard(subscribed));
    current.on(E.TrackUnsubscribed, guard(unsubscribed));
    current.on(E.TrackMuted, guard(() => { renderStage(); applyAudio(); }));
    current.on(E.TrackUnmuted, guard(() => { renderStage(); applyAudio(); }));
    current.on(E.ParticipantPermissionsChanged, guard((_old, participant) => {
      if (participant !== current.localParticipant) return;
      if (canPublish('microphone') && state.micStream) publish('microphone', state.micStream).catch(() => notice('Não foi possível restaurar o microfone. Entre novamente na chamada.'));
      // The server mutes forbidden tracks but cannot unmute them; restore our own
      // once moderation allows the source again. Self-mute stays in applyAudio.
      for (const publication of current.localParticipant.trackPublications.values()) {
        if (publication.isMuted && publication.track && allowed(sourceNumber(publication.source))) publication.unmute().then(applyAudio, () => {});
      }
    }));
    current.on(E.Reconnecting, guard(() => notice('Reconectando ao servidor de mídia…')));
    current.on(E.Reconnected, guard(() => { refreshSubscriptions(); notice('Conexão com o servidor de mídia restabelecida.'); }));
    current.on(E.Disconnected, guard((reason) => {
      if (reason === sdk().DisconnectReason?.CLIENT_INITIATED) return;
      if (onLost) onLost(); else notice('A conexão de mídia terminou. Saia e entre novamente na chamada.');
    }));
    await current.connect(credentials.url, credentials.token, { autoSubscribe: false, rtcConfig: { bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' } });
    if (epoch !== generation || room !== current) { await current.disconnect(false); throw new Error('A chamada foi encerrada.'); }
    for (const p of current.remoteParticipants.values()) peer(p);
    refreshSubscriptions();
    if (canPublish('microphone')) await publish('microphone', state.micStream);
    if (window.resenhexDesktop?.mediaCapabilities) state.gpuCapabilities = await window.resenhexDesktop.mediaCapabilities().catch(() => null);
    renderStage(); applyAudio();
  }
  function disconnect() {
    generation++; profile = ''; state.sfuPath = null; topLadder = null;
    const previous = room; room = null; queues.clear(); samples.clear(); layouts.clear();
    // As pessoas que vieram do SFU saem junto. Se a sala seguir por conexão direta, cada uma ganha uma
    // conexão de verdade (getPeer), em vez de ficar com a de mentira do SFU.
    for (const [sid, p] of state.peers) if (p.participant) closePeer(sid);
    previous?.disconnect(false).catch(() => {});
  }
  function enqueue(kind, task) {
    const current = room, epoch = generation;
    const next = (queues.get(kind) || Promise.resolve()).catch(() => {}).then(() => {
      if (current !== room || epoch !== generation) throw new Error('A chamada mudou.');
      return task(current, epoch);
    });
    queues.set(kind, next);
    next.finally(() => { if (queues.get(kind) === next) queues.delete(kind); }).catch(() => {});
    return next;
  }
  const canSend = (mime) => !!RTCRtpSender.getCapabilities?.('video')?.codecs.some((c) => c.mimeType.toLowerCase() === mime);
  // AV1/VP9 em camada única (uma camada por envio) exige LiveKit 1.13.7 ou mais novo. Em servidores
  // antigos o SDK publicaria SVC e forçaria contentHint "motion", o que tira as ferramentas de texto.
  function oneLayerSvc() {
    const [major = 0, minor = 0, patch = 0] = String(room?.engine?.serverVersion || '').split('.').map(Number);
    return major > 1 || (major === 1 && (minor > 13 || (minor === 13 && patch >= 7)));
  }
  // Como cada fonte é publicada (docs/relatorios/TRANSMISSAO-2026-10-14.md):
  // - tela com texto: uma camada só, em AV1 com as ferramentas de conteúdo de tela. Todo espectador
  //   recebe 1080p e o navegador dele reduz para o tamanho do bloco, o que deixa o texto bem mais
  //   nítido do que camadas menores. Quem não decodifica AV1 recebe a versão VP8 (backupCodec);
  // - tela com movimento (1080p/60): a camada cheia e uma de 540p no mesmo FPS, para miniaturas e
  //   conexões fracas. A versão anterior tinha camadas de 720p a 600 kbps/20 fps e 360p a 150 kbps/10 fps,
  //   e era a de 720p que chegava a quase todo bloco que não estava em tela cheia;
  // - câmera: 720p e 360p a 30 fps.
  function options(kind, track) {
    const S = sdk(), preset = MediaPolicy.presets[state.sharePreset];
    const settings = track.getSettings(), screen = kind === 'screen';
    const cap = Math.max(300_000, (Number(state.uploadMbps) || 10) * 850_000 - (state.local.camera ? 1_200_000 : 0) - 176_000);
    const height = settings.height || (screen ? preset.height : 720), aspect = (settings.width || height * 16 / 9) / height;
    const layer = (h, maxBitrate, fps) => new S.VideoPreset(Math.round(h * aspect), h, maxBitrate, fps);
    const base = { source: source(kind, track), audioPreset: { maxBitrate: kind === 'microphone' ? 64000 : 96000 }, dtx: kind === 'microphone', forceStereo: kind === 'screen' };
    if (!screen) {
      const bitrate = Math.min(1_200_000, cap);
      return { ...base, videoCodec: 'vp8', backupCodec: false, simulcast: true, videoSimulcastLayers: height > 360 ? [layer(360, Math.min(450_000, bitrate / 2), 30)] : [],
        videoEncoding: { maxBitrate: bitrate, maxFramerate: 30 }, degradationPreference: 'balanced' };
    }
    const top = { maxBitrate: Math.min(preset.sfuBitrate || preset.bitrate, cap), maxFramerate: preset.fps };
    if (preset.hint === 'detail') {
      const codec = canSend('video/av1') ? 'av1' : canSend('video/vp9') ? 'vp9' : null;
      if (codec && oneLayerSvc()) return { ...base, videoCodec: codec, backupCodec: { codec: 'vp8', encoding: top }, simulcast: true, scalabilityMode: 'L1T1', screenShareSimulcastLayers: [], screenShareEncoding: top, degradationPreference: preset.degradation };
      return { ...base, videoCodec: 'vp8', backupCodec: false, simulcast: false, screenShareEncoding: top, degradationPreference: preset.degradation };
    }
    return { ...base, videoCodec: canSend('video/h264') ? 'h264' : 'vp8', backupCodec: false, simulcast: true,
      screenShareSimulcastLayers: height > 540 ? [layer(540, Math.min(1_500_000, top.maxBitrate / 3), preset.fps)] : [], screenShareEncoding: top, degradationPreference: preset.degradation };
  }
  // O SDK põe a taxa inicial (x-google-start-bitrate) no primeiro H.264 da oferta, que no Chrome é o
  // perfil 42001f, mas o LiveKit negocia o 42e01f e a taxa se perde: a tela em H.264 começava a
  // ~300 kbps e levava mais de 30 s para chegar a 3 Mbps. Só durante esta publicação, o 42e01f
  // (packetization-mode=1) vem primeiro entre os H.264; o resto da lista fica na mesma ordem.
  function h264First() {
    const codecs = RTCRtpReceiver.getCapabilities?.('video')?.codecs || [];
    const rank = (c) => c.mimeType.toLowerCase() !== 'video/h264' ? 0 : /profile-level-id=42e01f/i.test(c.sdpFmtpLine || '') && /packetization-mode=1/.test(c.sdpFmtpLine || '') ? 1 : 2;
    const h264 = codecs.filter(rank).sort((a, b) => rank(a) - rank(b));
    let next = 0;
    return codecs.map((c) => (rank(c) ? h264[next++] : c));
  }
  async function publishTrack(current, track, opts) {
    if (opts.videoCodec !== 'h264' || !globalThis.RTCRtpTransceiver?.prototype.setCodecPreferences) return current.localParticipant.publishTrack(track, opts);
    const addTransceiver = RTCPeerConnection.prototype.addTransceiver;
    RTCPeerConnection.prototype.addTransceiver = function (what, init) {
      const transceiver = addTransceiver.call(this, what, init);
      if (what === track || (what?.id && what.id === track.id)) try { transceiver.setCodecPreferences(h264First()); } catch {}
      return transceiver;
    };
    try { return await current.localParticipant.publishTrack(track, opts); }
    finally { RTCPeerConnection.prototype.addTransceiver = addTransceiver; }
  }
  // "maintain-framerate-and-resolution" é recente; se o navegador recusar, o padrão para movimento
  // seria "balanced", que derrubava o FPS nas medições. Nesse caso fica "maintain-framerate".
  async function confirmDegradation(publication, wanted) {
    if (wanted !== 'maintain-framerate-and-resolution' || !publication?.track?.sender) return;
    if (publication.track.sender.getParameters().degradationPreference !== wanted) await publication.track.setDegradationPreference('maintain-framerate');
  }
  // What forces a new publication (codec, layers, frame rate); bitrate alone does not.
  function layout(opts) {
    const screen = opts.source === sdk().Track.Source.ScreenShare;
    const top = screen ? opts.screenShareEncoding : opts.videoEncoding, layers = (screen ? opts.screenShareSimulcastLayers : opts.videoSimulcastLayers) || [];
    return { key: JSON.stringify([opts.videoCodec, layers.map((l) => [l.width, l.height, l.encoding.maxFramerate]), top.maxFramerate, opts.degradationPreference]),
      bitrates: [...layers.map((l) => l.encoding.maxBitrate), top.maxBitrate] };
  }
  // Changes only the bitrates on the live sender, so viewers keep the video.
  async function retune(track, bitrates) {
    const sender = track.sender;
    if (!sender) return false;
    const unlock = await track.senderLock?.lock?.();
    try {
      const params = sender.getParameters(), encodings = params.encodings || [];
      if (encodings.length !== bitrates.length) return false;
      const order = encodings.map((_, i) => i).sort((a, b) => (encodings[b].scaleResolutionDownBy || 1) - (encodings[a].scaleResolutionDownBy || 1));
      order.forEach((index, rank) => { encodings[index].maxBitrate = bitrates[rank]; if (track.encodings?.[index]) track.encodings[index].maxBitrate = bitrates[rank]; });
      await sender.setParameters(params);
      return true;
    } finally { unlock?.(); }
  }
  function publish(kind, stream) {
    return enqueue(kind, async (current, epoch) => {
      if (!canPublish(kind)) { if (kind === 'microphone') return; throw new Error('Você não tem permissão para transmitir.'); }
      for (const track of stream.getTracks()) {
        const src = source(kind, track);
        const existing = [...current.localParticipant.trackPublications.values()].find((p) => p.source === src);
        if (existing?.track) await existing.track.replaceTrack(track, true);
        else {
          const opts = options(kind, track);
          const publication = await publishTrack(current, track, opts);
          if (track.kind === 'video') { layouts.set(kind, layout(opts).key); await confirmDegradation(publication, opts.degradationPreference); }
        }
        // O LiveKit religa a trilha ao trocar de fonte: a transmissão silenciada continua calada.
        if (kind === 'screen' && track.kind === 'audio') track.enabled = !state.shareMuted;
        if (current !== room || epoch !== generation) throw new Error('A chamada mudou.');
      }
      // Changing from a source with audio to one without it removes the old audio.
      if (kind === 'screen' && !stream.getAudioTracks().length) {
        const audio = [...current.localParticipant.trackPublications.values()].find((p) => p.source === sdk().Track.Source.ScreenShareAudio);
        if (audio?.track) await current.localParticipant.unpublishTrack(audio.track, false);
      }
      if (kind !== 'microphone' && current.localParticipant.videoTrackPublications.size <= 1) profile = profileSignature();
    });
  }
  function tune() {
    if (!room || queues.has('screen') || queues.has('camera')) return;
    const signature = profileSignature();
    if (signature === profile) return;
    profile = signature;
    for (const kind of ['screen', 'camera']) {
      enqueue(kind, async (current) => {
        const src = kind === 'screen' ? sdk().Track.Source.ScreenShare : sdk().Track.Source.Camera;
        const publication = [...current.localParticipant.trackPublications.values()].find((p) => p.source === src);
        const track = state.local[kind]?.getVideoTracks()[0];
        if (!publication?.track || !track) return;
        const opts = options(kind, track), next = layout(opts);
        // Camera on/off or a new upload limit only moves bitrates: no flicker for viewers.
        if (publication.track.mediaStreamTrack === track && layouts.get(kind) === next.key && await retune(publication.track, next.bitrates).catch(() => false)) return;
        await current.localParticipant.unpublishTrack(publication.track, false);
        await confirmDegradation(await publishTrack(current, track, opts), opts.degradationPreference);
        layouts.set(kind, next.key);
      }).catch(() => { profile = ''; if (room) notice('Não foi possível atualizar os limites de vídeo. Tentaremos novamente.'); });
    }
  }
  function stop(kind) {
    if (!room) return Promise.resolve();
    return enqueue(kind, async (current) => {
      for (const p of [...current.localParticipant.trackPublications.values()]) {
        if (kind === 'screen' ? isScreen(p) : p.source === sdk().Track.Source.Camera) await current.localParticipant.unpublishTrack(p.track, false);
      }
    });
  }
  function measurement(report, r) {
    const old = samples.get(r.id), bytes = r.bytesSent ?? r.bytesReceived;
    samples.set(r.id, { bytes, timestamp: r.timestamp });
    return { width: r.frameWidth, height: r.frameHeight, fps: r.framesPerSecond, bitrate: old && r.timestamp > old.timestamp ? (bytes - old.bytes) * 8000 / (r.timestamp - old.timestamp) : null, codec: report.get(r.codecId)?.mimeType?.split('/')[1] || '',
      sourceFps: report.get(r.mediaSourceId)?.framesPerSecond };
  }
  // Escada do Movimento no SFU: a camada de cima (1080p60) desce para 900p e 720p quando os quadros
  // caem (processador ou banda) e volta quando há folga, com a regra do P2P (MediaPolicy.ladder). A de
  // 540p fica como está: é a das miniaturas e de quem tem pouca banda. Sem isso, o 1080p60 do SFU
  // ficava a ~38 fps num codificador que não dá conta das duas camadas.
  async function climbTopLayer(track, report) {
    const preset = MediaPolicy.presets[state.sharePreset], sender = track?.sender, source = track?.mediaStreamTrack?.getSettings?.().height;
    if (!preset?.steps || !sender || !(source > 0)) { topLadder = null; return; }
    const params = sender.getParameters(), encodings = params.encodings || [];
    if (encodings.length < 2) return;
    const scale = (e) => e.scaleResolutionDownBy || 1;
    const top = encodings.reduce((best, e, i) => (scale(e) < scale(encodings[best]) ? i : best), 0);
    const lowest = Math.max(...encodings.map((e) => source / scale(e)).filter((h, i) => i !== top));
    const heights = preset.steps.map((h) => Math.min(source, h)).filter((h) => h > lowest + 1);
    if (heights.length < 2) return;
    if (topLadder?.sender !== sender) topLadder = { sender, state: {}, encode: {}, lowHalf: false, changedAt: -Infinity };
    const low = encodings.findIndex((e, i) => i !== top && source / scale(e) === lowest);
    const layer = (index) => { let found = null; report.forEach((s) => { if (s.type === 'outbound-rtp' && s.kind === 'video' && (encodings[index].rid ? s.rid === encodings[index].rid : !found)) found = s; }); return found; };
    // Tempo de codificação por quadro de uma camada, entre esta amostra e a anterior.
    const encodeTime = (key, s) => {
      const previous = topLadder.encode[key];
      topLadder.encode[key] = s && { time: s.totalEncodeTime, frames: s.framesEncoded };
      return s && previous && s.framesEncoded > previous.frames ? (s.totalEncodeTime - previous.time) / (s.framesEncoded - previous.frames) * 1000 : null;
    };
    const r = layer(top), lowStats = low >= 0 ? layer(low) : null;
    if (!r) return;
    const encodeMs = encodeTime('top', r), lowMs = encodeTime('low', lowStats);
    let available = null;
    report.forEach((s) => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded' && Number.isFinite(s.availableOutgoingBitrate)) available = s.availableOutgoingBitrate; });
    const now = performance.now(), before = topLadder.state, level = before.level || 0;
    const others = encodings.reduce((sum, e, i) => sum + (i === top || e.active === false ? 0 : e.maxBitrate || 0), 0);
    const upBitrate = level ? MediaPolicy.screenTarget(preset, {}, level - 1).bitrate + others : 0;
    // As camadas dividem o mesmo tempo por quadro no codificador em software. O custo previsto do 1080p
    // inclui o 540p (pela metade quando ele está a 30 fps), e a escada decide com esse total.
    const share = Number.isFinite(lowMs) && encodings[low]?.active !== false ? lowMs * (topLadder.lowHalf ? .5 : 1) : 0;
    let next = MediaPolicy.ladder(before, { active: encodings[top].active !== false && Number.isFinite(r.framesPerSecond),
      sentFps: r.framesPerSecond, sourceFps: report.get(r.mediaSourceId)?.framesPerSecond, targetFps: preset.fps, heights,
      encodeMs: Number.isFinite(encodeMs) ? encodeMs + share : encodeMs, available, upBitrate }, now);
    // Antes de baixar o 1080p, o 540p vai a 30 fps quando o limite é o processador (ele custa ~1/3 do
    // tempo de cada quadro). Ele volta a 60 fps com o 1080p de volta e folga para as duas camadas.
    const cpu = r.qualityLimitationReason === 'cpu' || (Number.isFinite(encodeMs) && encodeMs + share >= 800 / preset.fps);
    let lowHalf = topLadder.lowHalf;
    if ((next.level || 0) > level && !lowHalf && low >= 0 && cpu) { next = { ...before, fps: [], changedAt: now }; lowHalf = true; }
    else if (lowHalf && !(next.level || 0) && now - topLadder.changedAt >= 10_000 && Number.isFinite(encodeMs) && Number.isFinite(lowMs) && encodeMs + lowMs <= 900 / preset.fps) lowHalf = false;
    topLadder.state = next;
    const wanted = Math.ceil(source / heights[Math.min(next.level || 0, heights.length - 1)] * 100) / 100;
    const lowFps = lowHalf ? Math.round(preset.fps / 2) : preset.fps;
    if (Math.abs(scale(encodings[top]) - wanted) < .01 && (low < 0 || (encodings[low].maxFramerate || preset.fps) === lowFps)) return;
    if (lowHalf !== topLadder.lowHalf) topLadder.changedAt = now;
    topLadder.lowHalf = lowHalf;
    const unlock = await track.senderLock?.lock?.();
    try {
      const params = sender.getParameters();
      if (!params.encodings?.[top]) return;
      params.encodings[top].scaleResolutionDownBy = wanted;
      if (low >= 0 && params.encodings[low]) params.encodings[low].maxFramerate = lowFps;
      await sender.setParameters(params);
    } finally { unlock?.(); }
  }
  async function stats({ render = true } = {}) {
    const current = room;
    if (!current) return;
    const own = [];
    // Caminho da mídia até o servidor: UDP direto é o esperado. TCP ou TURN costuma indicar a porta
    // UDP do LiveKit fechada no firewall da nuvem e deixa a transmissão travando (deploy/SFU.md).
    const mic = [...current.localParticipant.trackPublications.values()].find((p) => p.source === sdk().Track.Source.Microphone);
    let transport = null;
    try { transport = await mic?.track?.getRTCStatsReport?.(); } catch { /* sem estatísticas nesta amostra */ }
    transport?.forEach((r) => {
      if (r.type !== 'candidate-pair' || !r.nominated || r.state !== 'succeeded') return;
      const local = transport.get(r.localCandidateId);
      const path = local?.candidateType === 'relay' ? 'relay' : local?.protocol === 'tcp' ? 'tcp' : 'udp';
      if (path !== 'udp' && state.sfuPath !== path) notice(path === 'relay' ? 'A mídia está passando por retransmissão (TURN) até o servidor. A qualidade pode cair.' : 'A mídia está indo por TCP até o servidor de mídia. A porta UDP 7882 pode estar bloqueada.');
      state.sfuPath = path;
    });
    for (const p of current.localParticipant.trackPublications.values()) {
      if (p.source !== sdk().Track.Source.ScreenShare) continue;
      const report = await p.track?.getRTCStatsReport();
      report?.forEach((r) => {
        if (r.type === 'outbound-rtp' && r.kind === 'video') {
          own.push(measurement(report, r));
          state.videoEncoder = r.powerEfficientEncoder === true ? 'Codificação eficiente por hardware' : r.encoderImplementation ? `Codificador: ${r.encoderImplementation}` : 'Codificador não informado pelo navegador';
          if (r.qualityLimitationReason === 'cpu') state.videoEncoder += ' · limitado pelo processador';
        }
      });
      if (report) await climbTopLayer(p.track, report).catch(() => {});
    }
    if (current !== room) return;
    state.sfuVideoStats = own;
    const tile = render && document.querySelector(`[data-key="screen-${state.me?.sid}"]`);
    if (tile) { const output = tile.querySelector('.stats'); if (output) output.textContent = MediaPolicy.formatVideoStats(own, true); const health = tile.querySelector('.stream-health'); if (health) health.textContent = 'SFU · Um envio para todos os espectadores'; }
    for (const participant of current.remoteParticipants.values()) {
      const p = peer(participant); p.stats.path = { udp: 'Servidor de mídia (SFU) · UDP', tcp: 'Servidor de mídia (SFU) · TCP, mais lento', relay: 'Servidor de mídia (SFU) · via TURN' }[state.sfuPath] || 'Servidor de mídia (SFU)';
      for (const publication of participant.trackPublications.values()) {
        if (publication.source !== sdk().Track.Source.ScreenShare || !publication.track) continue;
        const report = await publication.track.getRTCStatsReport();
        report?.forEach((r) => {
          if (r.type === 'inbound-rtp' && r.kind === 'video') {
            p.stats.video = MediaPolicy.formatVideoStats([measurement(report, r)]);
            const output = render && document.querySelector(`[data-key="screen-${p.sid}"] .stats`); if (output) output.textContent = p.stats.video;
          }
        });
      }
    }
  }
  function configureSubscriptions(callback) { refreshSubscriptions = callback; }
  return { active, connect, disconnect, publish, stop, tune, subscriptions, configureSubscriptions, stats };
};
