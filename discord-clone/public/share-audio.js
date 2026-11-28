// Som da transmissão de tela no navegador. Quem escolhe o som é o seletor do próprio navegador, e
// ele só oferece som em alguns casos: o Chrome e o Edge do Windows e do Mac mandam o som da tela,
// de uma janela e de uma aba; o Chrome do Linux só o de uma aba (o som do PC fica desligado no
// Chromium do Linux); o Firefox e o Safari nunca mandam som. Para esses casos a pessoa escolhe
// aqui um dispositivo de som do PC (a saída do computador vista como entrada: "Mixagem estéreo"
// no Windows, "Monitor of…" no Linux, um cabo virtual), que vai junto com a tela.
// O app de Windows e o de Android têm a própria escolha de som e não passam por aqui.
window.ShareAudio = (() => {
  const KEY = 'shareAudioDevice';
  // Nomes que costumam ser a saída do PC, e não um microfone.
  const LOOPBACK = /monitor|stereo mix|mixagem est|mezcla est|what u hear|o que voc[eê] ouve|wave out|loopback|cable output|vb-audio|voicemeeter|blackhole|soundflower|virtual|som do pc|som_do_pc|remap/i;
  // Linux com o Chrome: o Chromium esconde os "Monitor of…" da lista de entradas, mas mostra uma
  // cópia deles feita com o module-remap-source (vale no PulseAudio e no PipeWire). Some ao
  // reiniciar o PC.
  const LINUX_COMMAND = 'pactl load-module module-remap-source master="$(pactl get-default-sink).monitor" source_name=som_do_pc source_properties=device.description=Som_do_PC';

  // 'full': o seletor do navegador oferece o som da tela e das janelas; 'tab': só o de uma aba;
  // 'none': nenhum som.
  function support(nav = navigator) {
    const ua = String(nav?.userAgent || '');
    if (/Firefox\//.test(ua)) return 'none';
    if (/Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua)) return 'none';
    if (/Linux/.test(ua) && !/Android|CrOS/.test(ua)) return 'tab';
    return 'full';
  }
  function browserName(nav = navigator) {
    const ua = String(nav?.userAgent || '');
    if (/Firefox\//.test(ua)) return 'Firefox';
    if (/Edg\//.test(ua)) return 'Edge';
    if (/Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua)) return 'Safari';
    return 'Chrome';
  }
  const linux = (nav = navigator) => /Linux/.test(String(nav?.userAgent || '')) && !/Android|CrOS/.test(String(nav?.userAgent || ''));

  function load(storage = localStorage) {
    try {
      const saved = JSON.parse(storage.getItem(KEY) || 'null');
      return saved && typeof saved.id === 'string' && saved.id ? { id: saved.id, label: String(saved.label || '') } : null;
    } catch { return null; }
  }
  function save(device, storage = localStorage) {
    try {
      if (device) storage.setItem(KEY, JSON.stringify({ id: device.id, label: device.label || '' }));
      else storage.removeItem(KEY);
    } catch { /* sem armazenamento: vale só até recarregar */ }
  }

  // Entradas de som para a lista: a saída do PC primeiro, depois os microfones. Fora as entradas
  // "Padrão" e "Comunicação" do Chrome, que repetem outra da lista.
  function inputs(devices, micId = '') {
    const all = (devices || []).filter((d) => d.kind === 'audioinput' && d.deviceId);
    // Microfone "Padrão do sistema": o Chrome diz qual é no nome da entrada "default" ("Padrão - Microfone (…)").
    const fallback = !micId || micId === 'default' ? all.find((d) => d.deviceId === 'default') : null;
    const defaultName = fallback?.label?.replace(/^[^-]+ - /, '') || '';
    const isMic = (d) => micId && micId !== 'default' ? d.deviceId === micId : !!defaultName && d.label === defaultName;
    const list = all.filter((d) => !['default', 'communications'].includes(d.deviceId))
      .map((d, i) => ({ id: d.deviceId, label: d.label || `Entrada de som ${i + 1}`, named: !!d.label, loopback: LOOPBACK.test(d.label || ''), mic: isMic(d) }));
    return [...list.filter((d) => d.loopback), ...list.filter((d) => !d.loopback)];
  }

  // Abre o dispositivo escolhido. O ID pode mudar (outro navegador, cookies apagados): então vale
  // o mesmo nome. Sem processamento de voz: é som do PC, não fala.
  async function open(mediaDevices, device) {
    let id = device.id;
    const list = await mediaDevices.enumerateDevices?.().catch(() => []) || [];
    const inputsNow = list.filter((d) => d.kind === 'audioinput');
    if (inputsNow.length && !inputsNow.some((d) => d.deviceId === id)) {
      const same = device.label && inputsNow.find((d) => d.label === device.label);
      if (!same) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
      id = same.deviceId;
    }
    const stream = await mediaDevices.getUserMedia({ audio: {
      deviceId: { exact: id }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 },
    } });
    const track = stream.getAudioTracks()[0];
    if (!track) throw Object.assign(new Error('no track'), { name: 'NotReadableError' });
    return track;
  }

  // O que dizer quando o navegador não mandou som, para a pessoa saber o que fazer.
  function missingNotice(kind, surface, nav = navigator) {
    const name = browserName(nav);
    const pick = 'Para mandar o som do PC, escolha um som em Compartilhar tela › Som da transmissão.';
    if (kind === 'none') return `O ${name} não manda o som da tela. ${pick}`;
    if (kind === 'tab' && surface !== 'browser') return `No Linux, o ${name} só manda o som de uma aba. ${pick}`;
    if (surface === 'browser') return 'A aba foi sem som. Na janela do navegador, ligue "Compartilhar áudio da guia" antes de transmitir.';
    return 'A tela foi sem som. Na janela do navegador, ligue "Compartilhar áudio" antes de transmitir.';
  }

  // Explicação no menu, conforme o navegador.
  function browserHint(kind, nav = navigator) {
    const name = browserName(nav);
    if (kind === 'none') return `O ${name} não manda som da tela: escolha o som do PC nesta lista.`;
    if (kind === 'tab') return `No Linux, o ${name} só manda o som de uma aba.`;
    return 'Ligue "Compartilhar áudio" na janela do navegador.';
  }

  return { support, browserName, linux, load, save, inputs, open, missingNotice, browserHint, LINUX_COMMAND, LOOPBACK };
})();
