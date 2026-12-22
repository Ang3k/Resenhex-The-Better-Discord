# Transmissão de tela na qualidade máxima (21/12/2026)

O pedido: melhorar FPS e nitidez da transmissão com provas medidas, deixar "Mais nitidez" como padrão e liberar muito mais internet de envio.

Tudo aqui compara a versão no ar (**2.9.0**, "hoje") com esta ("nova"), as duas com as configurações padrão de cada uma, no perfil Movimento · 1080p / 60.

## Resumo

Com uma pessoa assistindo e internet boa, a imagem que chega fica quase igual à original (VMAF de 65,7 para 97,3, numa nota de 0 a 100) e quase nenhum quadro se perde (0,1%). Em internet de 10 ou 20 Mbps também melhora. Em 5 Mbps e na cena pesada a 10 Mbps a nitidez empata, porque não há mais internet para usar, mas a transmissão congela menos.

![O mesmo quadro: original, versão no ar e versão nova](transmissao-maxima-2026-12-21/lado-a-lado.png)

O mesmo quadro do jogo nas três colunas, recorte de 320×240 ampliado 2×. Repare na madeira e nas pedras. O VMAF foi calculado em 48 quadros seguidos de cada transmissão, com o jogo em movimento.

| Internet | VMAF hoje | VMAF nova |
|---|---|---|
| 100 Mbps | 65,7 | **97,3** |
| 10 Mbps | 70,2 | **80,5** |

## Medições

### Uma pessoa assistindo (3 rodadas de cada)

| Internet de quem transmite | Versão | Nitidez (dB) | Nitidez nos 3 primeiros s | FPS (pior rodada) | Quadros perdidos | Congelamentos | Mbps por pessoa |
|---|---|---|---|---|---|---|---|
| Fibra, 100 Mbps | hoje | 31,9 | 30,8 | 58,9 (57,1) | 1,8% | 0 | 7,9 |
|  | **nova** | **39,6** | 31,6 | **59,9** (59,9) | 0,1% | 0 | 28,1 |
| 20 Mbps | hoje | 31,3 | 30,1 | 57,6 (55,9) | 3,9% | 1 (0,2 s) | 8,0 |
|  | **nova** | **35,7** | 32,3 | **60,0** (60,0) | 0,0% | 0 | 14,3 |
| 10 Mbps | hoje | 29,9 | 30,4 | 54,8 (51,9) | 8,4% | 4 (1,4 s) | 5,3 |
|  | **nova** | **31,9** | 31,4 | **60,0** (59,9) | 0,1% | 0 | 7,0 |
| 5 Mbps | hoje | 28,2 | 25,7 | 60,2 (60,0) | 0,0% | 6 (1,5 s) | 3,5 |
|  | **nova** | **28,4** | 26,7 | **59,9** (59,8) | 0,2% | 2 (0,9 s) | 3,6 |

### Três pessoas assistindo (5 rodadas de cada na fibra, 3 em 40 Mbps; valores por pessoa)

| Internet de quem transmite | Versão | Compressão (QP) | FPS (pior rodada) | Quadros perdidos | Congelamentos | Mbps por pessoa |
|---|---|---|---|---|---|---|
| Fibra, 100 Mbps | hoje | 36,9 | 54,0 (40,3) | 8,6% | 12 (2,7 s) | 7,9 |
|  | **nova** | **34,8** | **54,0** (43,5) | 9,0% | 17 (5,3 s) | 9,8 |
| 40 Mbps | hoje | 36,8 | 58,7 (55,7) | 1,8% | 1 (0,2 s) | 7,8 |
|  | **nova** | **36,4** | **59,5** (58,7) | 0,7% | 0 | 7,8 |

### Situações difíceis (uma pessoa, 3 rodadas de cada; 2 na queda da fibra)

| Internet de quem transmite | Versão | Nitidez (dB) | Nitidez nos 3 primeiros s | FPS (pior rodada) | Quadros perdidos | Congelamentos | Mbps por pessoa |
|---|---|---|---|---|---|---|---|
| Wi‑Fi com 0,3% de perda (50 Mbps) | hoje | 30,6 | 30,1 | 56,6 (56,0) | 5,2% | 1 (0,2 s) | 8,9 |
|  | **nova** | **36,7** | 29,5 | **61,6** (59,8) | 0,0% | 1 (0,3 s) | 21,2 |
| Wi‑Fi com 1% de perda (50 Mbps) | hoje | 30,4 | 28,2 | 59,0 (57,1) | 1,7% | 2 (0,4 s) | 7,3 |
|  | **nova** | **34,4** | 32,0 | **60,2** (60,1) | 0,0% | 0 | 13,0 |
| Fibra que cai a 8 Mbps por 2 s e volta | hoje | 29,0 | 29,9 | 54,4 (53,8) | 9,3% | 3 (2,2 s) | 4,4 |
|  | **nova** | **34,1** | 31,5 | **59,9** (59,8) | 0,0% | 3 (1,2 s) | 17,9 |
| Cena pesada, fibra | hoje | 27,1 | 24,7 | 58,3 (57,6) | 2,6% | 0 | 8,0 |
|  | **nova** | **39,1** | 26,9 | **60,1** (59,9) | 0,0% | 0 | 29,9 |
| Cena pesada, 10 Mbps | hoje | 26,6 | 25,3 | 57,7 (53,9) | 4,0% | 1 (0,5 s) | 7,0 |
|  | **nova** | **26,7** | 25,7 | **59,4** (59,1) | 0,8% | 0 | 7,0 |

QP é a compressão da imagem: quanto menor, mais nítida. Congelamentos somam todas as rodadas. FPS um pouco acima de 60 é quadro atrasado que chegou dentro do trecho medido.

### Com três pessoas na fibra, onde os quadros somem

Na tabela acima, três pessoas na fibra parecem empatar em FPS e congelar um pouco mais na versão nova (17 contra 12). Separando o caminho de cada quadro nas mesmas rodadas:

| Três pessoas, fibra (5 rodadas) | Hoje | Nova |
|---|---|---|
| Quadros que **não saíram** de quem transmite | 2,2% | **0,1%** |
| Quadros perdidos pela internet simulada | 0 | 0 |
| Quadros que saíram e não apareceram nas janelas que assistem | 6,4% | 8,9% |

O que falta some em quem assiste, e as três janelas que assistem rodam neste mesmo computador, junto com a que transmite. Nas rodadas ruins, cada quadro levava de 60 a 115 ms para ser aberto; na melhor, de 8 a 18. Acontece com as duas versões, e com uma janela só o mesmo computador mostra 28 Mbps a 59,9 fps. Ou seja: **este laboratório não prova se três pessoas, cada uma no seu computador, veem melhora de FPS**. Ele prova que o envio melhorou. Falta a prova numa chamada de verdade.

A qualidade também sobe com o tempo. Numa transmissão de 85 s para três pessoas na fibra, cada uma foi de 5–8 Mbps no começo para 13–19 em 30 s e **22–23 em 1 minuto**, com 0,02% dos quadros sem sair. Hoje cada uma fica parada em 8. (Foi uma rodada só.)

## O que estava segurando a qualidade

1. **O teto era 8 Mbps.** Um jogo em 1080p a 60 quadros não cabe nisso sem borrar. A nota VMAF (0 a 100, compara com o original) por taxa, na mesma chamada: 8 Mbps = 77 · 12 = 87 · 20 = 95 · **30 = 99,5** · 40 = 98,5. Acima de 30 não melhora. (O número muda com o trecho do jogo, por isso difere um pouco do resumo.)
2. **O Chromium jogava quadros fora.** No Windows, a dica `contentHint = 'motion'` entrega o controle de taxa do H.264 da placa a um programa do Chromium que descarta quadros. Em 5 de 8 transmissões, de 3,7% a 5,3% dos quadros nunca saíam. Sem a dica, quem controla é a placa: 0 de 8.
3. **A internet era medida só até 5 Mbps.** Sem saber até onde testar, o Chromium para em 5 Mbps e sobe ~8% por segundo. Levaria uns 20 s para chegar a 30.
4. **Depois de um aperto, a qualidade não voltava.** O Chromium sobe uns 40 kbps por segundo depois de uma queda (issue 589656810 do WebRTC, sem correção). Dois segundos de internet ruim custavam minutos de imagem ruim.
5. **Com várias pessoas assistindo, uma tirava da outra.** Cada conexão mede a internet como se fosse a única.

## O que mudou

| Onde | Mudança |
|---|---|
| `media-policy.js` | Movimento vai até **30 Mbps** por pessoa em "Mais nitidez" e segue em 8 na Automática e no servidor de mídia |
| `media-policy.js` | "Mais nitidez" é o padrão no computador. Celular segue na Automática: 30 Mbps são ~225 MB por minuto de dados móveis. Miniatura (menos de 270 pontos de altura) também |
| `app.js`, `index.html` | Limite de upload padrão: 50 → **200 Mbps**, com opções de 500 e 1000 |
| `screenHint` | Sem a dica "motion" quando é a placa que codifica, no Windows. No processador ela continua |
| `bandWatch` | Medidor: se a estimativa da internet não comporta a qualidade pedida, pede um teste. O primeiro sai de 1 a 2 s depois de começar; quando não adianta, espera cada vez mais (5 a 80 s) |
| `bandwidthCeiling` | O teste em si: informa ao navegador um teto (`b=AS`), e ele manda uma rajada curta para medir até lá |
| `uplinkWatch` | Um orçamento só para a subida com 2 ou mais pessoas: começa nos 8 Mbps por pessoa de sempre, cresce enquanto cabe, recua quando apertam juntas |
| `desktop/main.js` | Opção do Chromium contra o começo travado no Wi‑Fi com perda (explicada mais abaixo). Só vale com versão nova do app |
| `startTurn` (`media-session.js`) | Quem começa a assistir no mesmo instante entra em fila (0,7 s entre um e outro, no máximo 2,1 s) |

Quem já escolheu um limite de upload (10, 20, 100…) continua com ele. Só o 50 antigo, que era gravado sozinho, vira 200.

## Três pessoas assistindo: o que deu errado no caminho

A primeira versão disto era **pior** que a de hoje com três pessoas em 40 Mbps (47 e 40 fps contra 59 e 55). As causas, achadas e corrigidas uma a uma:

- **As três testavam a internet no mesmo instante** e uma estragava a medida da outra: com teto alto, 23 de 27 partidas começaram em 4 Mbps ou menos (ou ainda sem medida) numa subida de 40. Daí a fila de entrada; com ela, 27 de 27 começaram limpas.
- **A medida inicial às vezes sai errada**, mesmo com uma pessoa só (3 Mbps numa internet de 10 ou 40). O medidor agora testa de novo 1 s depois.
- **A nota pesava no computador do laboratório.** Calcular a nitidez quadro a quadro com quatro janelas abertas atrasava quem assistia. As medições com três pessoas passaram a ser sem nota: fps, Mbps, congelamentos e QP (compressão; menor é melhor).

Também foi testado e **descartado**: um freio que mandava menos quando havia fila no navegador (depois de uma queda, a imagem ficava pior que a de hoje por uns 7 s), um começo com taxa mais baixa (aumentava a espera do primeiro quadro) e taxa inicial de 11 Mbps (perto do teto, o Chromium a ignora e recomeça de 0,3).

## Começo travado no Wi‑Fi ruim (defeito que já existia)

Num Wi‑Fi que perde 1% dos pacotes, a transmissão às vezes começa com uns 5 s quase parados. Se um pacote se perde logo no começo, o Chromium conclui que a internet só aguenta o que passou até ali, que era só a voz (~0,3 Mbps), e leva uns 6 s para subir de novo. A primeira imagem fica presa nesse gargalo.

| Quem transmite | Começos travados (Wi‑Fi com 1% de perda) |
|---|---|
| Hoje (2.9.0) | 12 de 27 |
| Nova, só o site | 23 de 55 |
| Nova, se o teto de banda já fosse na abertura (descartado) | 18 de 24 |
| **Nova, com a opção no app do Windows/Linux** | **0 de 28** |

- **No site** não dá para resolver: a regra é interna do navegador. O que o site faz é não piorar, por isso o teto de banda só entra de 1 a 2 s depois.
- **No app** dá: `desktop/main.js` liga `WebRTC-Bwe-LossBasedBweV2/UseInStartPhase:false`, que tira esse estimador só dos 2 primeiros segundos. Vale para quem **transmite** pelo app, e só depois de uma versão nova dele.

Correção de percurso: no meio do trabalho eu tinha concluído que o defeito vinha do teto e que estava resolvido com "0 de 24". O simulador repetia sempre as mesmas perdas, e o resultado era coincidência. Agora cada lote sorteia perdas novas, iguais para hoje e nova; os números acima são todos com esse sorteio.

## O que custa e o que falta

**O que custa**

- **Mais internet.** Quem transmite para uma pessoa pode gastar até 30 Mbps, contra 8 hoje: ~13 GB por hora em vez de ~3,5, dos dois lados. Quem quiser menos escolhe um limite de upload ou a qualidade Automática.
- **Nitidez cheia só depois de alguns segundos.** Nos 3 primeiros segundos o ganho é pequeno (31,6 contra 30,8 dB na fibra), porque o teste da internet sai de 1 a 2 s depois de começar.
- **Atraso um pouco maior na fibra:** 142 ms contra 112, da captura até a tela. Nas outras internets ele empata ou diminui (5 Mbps: 144 contra 274).
- **Quem entra junto espera na fila** até 2,1 s para a imagem aparecer.
- **Quando a fibra cai de repente** ainda há ~1 s de engasgo. A diferença é que a qualidade volta em 8 a 13 s; hoje ela não voltou nos 20 s medidos depois da queda, em nenhuma das duas rodadas.

**O que falta**

- **A opção do app** só vale depois de publicar uma versão nova dos apps de Windows e Linux. Ela foi medida no Electron do laboratório, que é o mesmo do app. O app em si foi aberto em modo de desenvolvimento e liga a opção do mesmo jeito; uma transmissão pelo app instalado com ela ainda não foi feita. Comparada sem e com a opção em 20, 10, 5 e 100 Mbps e na queda da fibra (2 rodadas de cada), não houve diferença clara em FPS nem em congelamentos, e a nitidez ficou dentro da variação normal entre rodadas (de −0,3 a +0,5 dB; na queda, 33,1 e 34,6 contra 34,9 e 35,0).
- **Quem não consegue ligação direta** passa pelo retransmissor do servidor e segue em 720p e 1,5 Mbps, para não estourar a cota do servidor.
- **1440p** não foi tentado. Com 30 Mbps o 1080p já chega quase perfeito, então o próximo ganho de nitidez viria da resolução.

## Como foi medido

- Chamada de verdade, com o site rodando: uma janela transmite e outras assistem, no mesmo Electron do app, com RTX 4060 Ti (H.264 pela placa). A tela transmitida é uma gravação de jogo a 60 quadros por segundo.
- A internet é um simulador entre as conexões (velocidade, atraso, fila e perda de pacotes). Ida e volta de 30 ms, 40 ms nos 5 Mbps.
- **Nitidez (dB):** cada quadro recebido traz um número e é comparado com o mesmo quadro original (PSNR da luminância). +3 dB é metade do erro.
- **Quadros perdidos:** entre os que a captura entregou e os que apareceram para quem assiste.
- As rodadas alternam a ordem de hoje e nova, para o cansaço do computador não favorecer uma delas.
- Laboratório completo em `artifacts/transmissao-maxima-2026-12-21/` (fora do Git, ver o `LEIA.md`). Os números de cada rodada estão em [`transmissao-maxima-2026-12-21/medicoes.json`](transmissao-maxima-2026-12-21/medicoes.json).

**Limites:** tudo foi medido num computador só, que transmitia e assistia ao mesmo tempo, com internet simulada. Não houve teste com duas casas, com placa AMD ou Intel nem com o celular assistindo.
