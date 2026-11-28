// O que só o app de Linux precisa: iniciar junto com o computador e avisar da versão nova no .deb.
//
// - Iniciar com o computador: no Linux o Electron não grava isso sozinho (app.setLoginItemSettings só
//   existe no Windows e no Mac). Vale o padrão do freedesktop: um arquivo .desktop em ~/.config/autostart,
//   que GNOME, KDE, XFCE e os outros abrem ao entrar na sessão.
// - Versão nova: o AppImage se atualiza sozinho pelo electron-updater. Quem instalou o .deb atualiza pelo
//   pacote (precisa da senha de administrador), então o app só confere o latest-linux.yml e avisa.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const AUTOSTART_FILE = 'resenhex.desktop';

function autostartDir(env = process.env, home = os.homedir()) {
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'autostart');
}

// Aspas do campo Exec (especificação do .desktop): dentro delas, " ` $ e \ vão com uma barra antes.
function quoteExec(value) {
  return '"' + String(value).replace(/["`$\\]/g, (char) => '\\' + char) + '"';
}

// exec: o AppImage (variável APPIMAGE, que o próprio AppImage define) ou o executável instalado pelo .deb.
function autostartEntry(exec) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Resenhex',
    'Comment=Chat e voz com os amigos',
    `Exec=${quoteExec(exec)} --startup`,
    'Icon=resenhex',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

function startupEnabled(dir = autostartDir()) {
  try { return /^Exec=.*--startup/m.test(fs.readFileSync(path.join(dir, AUTOSTART_FILE), 'utf8')); } catch { return false; }
}

function setStartup(enabled, { exec, dir = autostartDir() } = {}) {
  const file = path.join(dir, AUTOSTART_FILE);
  if (!enabled) { fs.rmSync(file, { force: true }); return false; }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, autostartEntry(exec));
  return true;
}

// A versão do latest-linux.yml (formato fixo do electron-builder), ou null.
function releaseVersion(yml) {
  const match = /^version:\s*'?([0-9]+(?:\.[0-9]+){2})'?\s*$/m.exec(String(yml || ''));
  return match ? match[1] : null;
}

// a > b, comparando "1.5.0" número por número.
function newerVersion(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

// Wayland com o portal do sistema: cada pedido de lista de telas abre a janela do próprio Linux, e ela
// devolve só o que a pessoa escolheu. Mesma regra do WebRTC (DesktopCapturer::IsRunningUnderWayland).
function usesScreenPortal(platform = process.platform, env = process.env) {
  return platform === 'linux' && /^wayland/.test(env?.XDG_SESSION_TYPE || '') && !!env?.WAYLAND_DISPLAY;
}

module.exports = { autostartDir, autostartEntry, quoteExec, startupEnabled, setStartup, releaseVersion, newerVersion, usesScreenPortal, AUTOSTART_FILE };
