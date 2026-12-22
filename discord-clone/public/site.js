// Peças comuns das páginas públicas: o jogo em movimento dentro da janela do app e os dados dos apps publicados.
window.Site = (() => {
  const calm = () => document.documentElement.dataset.reduceMotion === 'true' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // O vídeo só é baixado quando a janela está na tela, e para fora dela. Com movimento reduzido ou economia de dados, fica a foto.
  function playGame(frame, root = null) {
    if (!frame || frame.dataset.ready || calm() || navigator.connection?.saveData || !('IntersectionObserver' in window)) return;
    frame.dataset.ready = '1';
    let video = null;
    new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return video?.pause();
      if (!video) {
        video = document.createElement('video');
        Object.assign(video, { src: '/site/jogo.mp4', muted: true, loop: true, playsInline: true, tabIndex: -1 });
        video.setAttribute('aria-hidden', 'true');
        video.addEventListener('playing', () => video.classList.add('on'), { once: true });
        frame.querySelector('.st-live').prepend(video);
      }
      video.play().catch(() => {});
    }, { root, threshold: 0.1 }).observe(frame);
  }

  // Tamanho para ler: abaixo de 1 MB vai em KB (o app de Android tem 198 KB).
  const size = (bytes) => bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${Math.round(bytes / 1048576)} MB`;
  const apps = () => fetch('/download/info', { cache: 'no-cache' }).then((res) => res.ok ? res.json() : null).catch(() => null);
  return { calm, playGame, size, apps };
})();
