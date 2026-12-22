// Página /baixar: mostra a versão publicada do app de desktop e se adapta ao sistema de quem visita.
(() => {
  for (const node of document.querySelectorAll('[data-icon]')) node.prepend(Icon(node.dataset.icon, Number(node.dataset.size) || 20));
  for (const node of document.querySelectorAll('[data-logo]')) node.append(Icon.logo(Number(node.dataset.logo)));

  window.Site?.playGame(document.querySelector('[data-jogo]'));

  const button = document.getElementById('dl-button');
  if (!button) return; // /compartilhar-tela, /privacidade e 404: só precisam dos ícones e do vídeo
  const meta = document.getElementById('dl-meta');
  const platform = navigator.userAgentData?.platform || navigator.userAgent;
  const isWindows = /win/i.test(platform) && !/android|iphone|ipad/i.test(navigator.userAgent);
  const isAndroid = /android/i.test(navigator.userAgent);
  const isLinux = !isAndroid && /linux/i.test(navigator.userAgent) && !/CrOS/i.test(navigator.userAgent);
  // As abas trocam o sistema da página inteira; quem está no Windows também consegue ver os outros apps.
  const tabs = [...document.querySelectorAll('.dl-tabs a')];
  const showSystem = (name) => {
    document.documentElement.dataset.os = name;
    for (const tab of tabs) tab.setAttribute('aria-current', String(tab.dataset.tab === name));
  };
  showSystem(document.documentElement.dataset.os || 'windows');
  for (const tab of tabs) tab.addEventListener('click', (event) => {
    event.preventDefault();
    showSystem(tab.dataset.tab);
    history.replaceState(null, '', tab.hash);
  });
  if (!isWindows && !isAndroid && !isLinux) document.getElementById('dl-other-os').classList.remove('hidden');
  const disable = (link) => {
    link.classList.add('disabled');
    link.removeAttribute('href');
    link.lastElementChild.textContent = 'Você já está usando o app';
  };
  const linuxButton = document.getElementById('dl-linux');
  const debButton = document.getElementById('dl-deb');
  if (window.resenhexDesktop) {
    disable(button);
    disable(linuxButton);
    debButton.classList.add('hidden');
  }
  const inAndroidApp = !!window.ResenhexAndroid || matchMedia('(display-mode: standalone)').matches;

  const megabytes = Site.size;
  // O app de Android abre o site em tela cheia (modo standalone); lá dentro não faz sentido baixar de novo.
  const showAndroid = (android) => {
    const androidButton = document.getElementById('dl-android');
    if (!android) {
      androidButton.classList.add('disabled');
      androidButton.removeAttribute('href');
      document.getElementById('dl-android-soon').classList.remove('hidden');
      return;
    }
    androidButton.href = android.url;
    document.getElementById('dl-android-meta').textContent = `Versão ${android.version} · ${megabytes(android.size)} · Android 7 ou mais novo`;
    if (inAndroidApp) disable(androidButton);
  };
  // Linux: o AppImage é o botão principal e o .deb, o segundo (só quando a mesma versão foi enviada).
  const showLinux = (linux) => {
    if (window.resenhexDesktop) return;
    if (!linux) {
      for (const link of [linuxButton, debButton]) { link.classList.add('disabled'); link.removeAttribute('href'); }
      document.getElementById('dl-linux-soon').classList.remove('hidden');
      return;
    }
    linuxButton.href = linux.url;
    if (linux.deb) debButton.href = linux.deb.url;
    else debButton.classList.add('hidden');
    const sizes = linux.deb ? `AppImage ${megabytes(linux.size)}, .deb ${megabytes(linux.deb.size)}` : megabytes(linux.size);
    document.getElementById('dl-linux-meta').textContent = `Versão ${linux.version} · ${sizes} · Linux de 64 bits (x86_64)`;
  };
  // Os passos de instalação seguem o que a pessoa escolheu: instalador da Microsoft Store ou .exe direto.
  const showSteps = (mode) => {
    for (const step of document.querySelectorAll('[data-mode]')) step.hidden = step.dataset.mode !== mode;
  };

  // Dois botões: o .exe direto e a Microsoft Store (instalador da Microsoft, sem aviso do Windows).
  // Antes do .exe, uma janela avisa da tela "O Windows protegeu o computador" e oferece a Store.
  const storeButton = document.getElementById('dl-store');
  const dialog = document.getElementById('dl-exe-dialog');
  const confirm = document.getElementById('dl-exe-confirm');
  const dialogStore = document.getElementById('dl-exe-store');
  let warnBeforeExe = false;
  button.addEventListener('click', (event) => {
    if (!warnBeforeExe || !dialog.showModal) return showSteps('direct');
    event.preventDefault();
    dialog.showModal();
  });
  storeButton.addEventListener('click', () => showSteps('store'));
  confirm.addEventListener('click', () => { showSteps('direct'); dialog.close(); });
  dialogStore.addEventListener('click', () => { showSteps('store'); dialog.close(); });
  dialog.querySelector('.dl-dialog-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); }); // clique fora da janela

  const useStore = (store) => {
    showSteps('store');
    storeButton.href = dialogStore.href = store.installer;
    storeButton.classList.remove('hidden');
    document.getElementById('dl-store-note').classList.remove('hidden');
  };

  fetch('/download/info', { cache: 'no-cache' })
    .then((res) => res.ok ? res.json() : null)
    .then((info) => {
      showAndroid(info?.android);
      showLinux(info?.linux);
      if (window.resenhexDesktop) return;
      const windowsMeta = 'Windows 10 e 11 (64 bits)';
      if (info?.store) useStore(info.store);
      if (!info?.available) {
        if (info?.store) { button.classList.add('hidden'); meta.textContent = `Grátis · ${windowsMeta}`; return; }
        button.classList.add('disabled');
        button.removeAttribute('href');
        document.getElementById('dl-soon').classList.remove('hidden');
        return;
      }
      button.href = confirm.href = info.url;
      warnBeforeExe = !!info.store;
      meta.textContent = `Instalador .exe: versão ${info.version} · ${megabytes(info.size)} · ${windowsMeta}`;
    })
    .catch(() => {});
})();
