# Gera os sons da chamada (entrar, sair, mutar, ensurdecer, transmissão, enquete) em public/sfx/chamada.
# São as mesmas notas dos bipes antigos, com corpo: um toque macio no ataque, harmônicos que somem antes da nota e uma
# sala pequena. Opção "A" escolhida pelo dono em 22/12/2026, entre três. Tudo sintetizado aqui, sem gravação de ninguém.
# Uso: py -X utf8 tools/sons-chamada.py  (precisa de numpy, scipy e do ffmpeg no PATH). O sorteio é fixo: sai sempre igual.
# Com --wav PASTA, grava só os WAV (para medir ou comparar).
import os, subprocess, sys, tempfile
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, lfilter, sosfilt

SR = 48000
rng = np.random.default_rng(7)
C4, E4, G4, A4, D5, E5, Fs5, G5, A5, B5, D6 = 261.63, 329.63, 392.0, 440.0, 587.33, 659.26, 739.99, 784, 880.0, 987.77, 1174.66


def tempo(d): return np.arange(int(SR * d)) / SR
def filtro(x, f, tipo, o=2): return sosfilt(butter(o, f, tipo, fs=SR, output='sos'), x, axis=0)
def abafa(x, f): return filtro(x, f, 'low')


def mistura(*partes):  # (início em s, som mono ou estéreo)
    n = max(int(SR * at) + len(x) for at, x in partes)
    out = np.zeros((n, 2))
    for at, x in partes:
        x = x if x.ndim == 2 else np.stack([x, x], 1)
        i = int(SR * at)
        out[i:i + len(x)] += x
    return out


def lado(x, p):  # -1 esquerda .. 1 direita
    a = (p + 1) * np.pi / 4
    return np.stack([x * np.cos(a), x * np.sin(a)], 1) * np.sqrt(2)


def ataque(n, s):
    k = max(2, int(SR * s))
    w = np.ones(n)
    w[:min(k, n)] = 0.5 - 0.5 * np.cos(np.pi * np.arange(min(k, n)) / k)
    return w


def solta(x, s=.012):  # o fim desce suave, sem estalo
    k = int(SR * s)
    x = x.copy()
    x[-k:] = (x[-k:].T * (0.5 + 0.5 * np.cos(np.pi * np.arange(k) / k))).T
    return x


def nota(f, d, brilho=.2, corpo=.25, atk=.004):
    t = tempo(d)
    some = lambda dc: .72 * np.exp(-6.9 * t / dc) + .28 * np.exp(-3.2 * t / dc)
    x = np.sin(2 * np.pi * f * t) * some(d * .95) + .35 * np.sin(2 * np.pi * f * 1.0018 * t + .4) * some(d * .9)
    x += brilho * np.sin(2 * np.pi * 2 * f * t) * np.exp(-6.9 * t / (d * .42)) + brilho * .35 * np.sin(2 * np.pi * 3.01 * f * t) * np.exp(-6.9 * t / (d * .22))
    x += corpo * np.sin(np.pi * f * t) * np.exp(-6.9 * t / (d * .45))
    return solta(x * ataque(len(x), atk))


def feltro(v, f, d=.012):  # o toque: um sopro curtinho de ruído
    x = filtro(rng.standard_normal(int(SR * (d + .02))), [f * .55, f * 1.6], 'band') * np.exp(-6.9 * tempo(d + .02) / d)
    return v * x * ataque(len(x), .0008)


def tecla(f, d, v=1, brilho=.2, corpo=.25, p=0):
    return lado(v * nota(f, d, brilho, corpo) + np.pad(feltro(.10 * v, f * 3.2), (0, int(SR * d) - int(SR * .032)))[:int(SR * d)], p)


def sala(x, seg, molhado, corte=4200, pre=.006):
    n = int(SR * seg)
    t = np.arange(n) / SR
    ir = np.stack([rng.standard_normal(n), rng.standard_normal(n)], 1) * np.exp(-6.9 * t / seg)[:, None]
    ir = filtro(filtro(ir, corte, 'low'), 260, 'high')
    ir /= np.sqrt((ir ** 2).sum(0))
    r = np.stack([fftconvolve(x[:, c], ir[:, c]) for c in (0, 1)], 1)
    p = int(SR * pre)
    y = np.zeros((len(r) + p, 2))
    y[:len(x)] += x
    y[p:] += molhado * r
    return y


def lufs(x):  # volume percebido: maior janela de 400 ms (BS.1770, curva K)
    x = np.concatenate([np.zeros((SR // 2, 2)), x, np.zeros((SR // 2, 2))])
    y = lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, .73248077421585], x, axis=0)
    y = lfilter([1, -2, 1], [1, -1.99004745483398, .99007225036621], y, axis=0)
    c = np.concatenate([[0], np.cumsum((y ** 2).sum(1))])
    w = int(.4 * SR)
    return -.691 + 10 * np.log10(((c[w:] - c[:-w]) / w).max() + 1e-12)


# Nome no sounds.js -> (volume em LUFS, o mesmo dos bipes antigos; receita). A ordem conta: o sorteio é um só.
SONS = {
    'join': (-29, lambda: sala(mistura((0, tecla(D5, .22, .8, p=-.18)), (.09, tecla(A5, .42, 1, p=.14))), .3, .10)),
    'leave': (-29.5, lambda: sala(mistura((0, tecla(A5, .20, .85, p=.14)), (.09, tecla(D5, .38, 1, .12, .4, p=-.18))), .3, .09, 3200)),
    'mute': (-31, lambda: sala(mistura((0, .85 * nota(A4, .1, .28, .08)), (.058, abafa(nota(E4, .16, .08, .15, .005), 900))), .14, .06, 2200)),
    'unmute': (-30.5, lambda: sala(mistura((0, abafa(tecla(E4, .13, .8, .1, .4), 1500)), (.06, tecla(A4, .30, 1, .4, .25))), .22, .09)),
    'deafen': (-30.5, lambda: sala(mistura((0, tecla(G4, .16, .9)), (.07, abafa(tecla(C4, .34, 1.2, .03, .8), 520))), .2, .05, 1200)),
    'undeafen': (-30, lambda: sala(mistura((0, abafa(tecla(C4, .15, 1, .05, .6), 700)), (.07, tecla(G4, .22, .8)), (.13, tecla(G5, .36, .5, .3))), .3, .12)),
    'stream': (-28.5, lambda: sala(mistura((0, tecla(D5, .22, .75, p=-.3)), (.07, tecla(Fs5, .24, .85, p=0)), (.14, tecla(A5, .34, 1, p=.25)), (.21, tecla(D6, .5, .45, .1, .1, p=0))), .4, .14)),
    'pollOpen': (-30, lambda: sala(mistura((0, tecla(E5, .2, .85, p=-.1)), (.085, tecla(A5, .4, 1, .3, p=.15))), .3, .11)),
    'pollEnd': (-27.5, lambda: sala(mistura((0, tecla(A5, .18, .7, p=-.2)), (.085, tecla(B5, .18, .75, p=.1)), (.18, tecla(D6, .6, .9, .15, .5, p=0)), (.18, tecla(Fs5, .5, .5, .1, .2, p=.2))), .4, .13)),
}


def pronto(receita, alvo):
    x = receita()
    m = np.abs(x).max(1)
    x = filtro(x[:np.where(m > m.max() * .008)[0][-1] + int(.03 * SR)], 45, 'high', 1)
    x = np.tanh(.6 * x / np.abs(x).max()) / .6
    x = x * 10 ** ((alvo - lufs(x)) / 20)
    teto = 10 ** (-13 / 20)
    x = x if np.abs(x).max() <= teto else np.tanh(x / teto) * teto
    return (np.clip(solta(x, .01), -1, 1) * 32767).astype(np.int16)


if __name__ == '__main__':
    wav = sys.argv[2] if len(sys.argv) == 3 and sys.argv[1] == '--wav' else None
    saida = wav or os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'sfx', 'chamada')
    os.makedirs(saida, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for nome, (alvo, receita) in SONS.items():
            x = pronto(receita, alvo)
            arquivo = os.path.join(wav or tmp, nome + '.wav')
            wavfile.write(arquivo, SR, x)
            if not wav:
                subprocess.run(['ffmpeg', '-y', '-v', 'error', '-i', arquivo, '-c:a', 'libmp3lame', '-b:a', '128k', '-map_metadata', '-1', os.path.join(saida, nome + '.mp3')], check=True)
            print(f'{nome:9} {len(x) / SR * 1000:4.0f} ms')
