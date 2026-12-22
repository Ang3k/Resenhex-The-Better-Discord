# Auditoria do site e proposta nova (22/12/2026)

Páginas olhadas: inicial, `/baixar`, `/privacidade`, `/compartilhar-tela`, tela de entrar e endereço que não existe, no computador e no celular. A proposta está na branch `claude/site-premium`, sem deploy e sem push. Para comparar com o que está no ar: servidor `resenhex-site-premium` (porta 3430, `artifacts/site-premium-2026-12-22/servidor.js`), com o botão "No ar | Proposta".

## O que foi achado e o que a proposta faz

| Achado no site no ar | Na proposta |
|---|---|
| A inicial mostra um desenho do app antigo: cinza, letras no lugar das fotos, joguinho de blocos | Fotos do app 3.0 de verdade, com a partida em movimento dentro da transmissão |
| `/baixar` não mostra o app | O app aberto ao lado dos botões; no Android, dois celulares |
| Parecem dois sites: fonte, botões, largura e topo mudam de uma página para outra | Um estilo só (`public/site.css`): mesmo topo, rodapé, títulos e botões em todas |
| (Mantido) O site no ar mostra o app já na primeira tela | A janela inteira, com o jogo em movimento, cabe na primeira tela sem rolar: computador a partir de 1024 px, notebook baixo (1366 × 650) e celular (390 × 690) |
| Cinco seções iguais em ziguezague na inicial | Cada seção tem o seu desenho |
| Dois botões roxos iguais no `/baixar`, sem dizer qual escolher | Microsoft Store recomendada em roxo; o .exe fica ao lado, mais discreto |
| Quem está no Windows não consegue ver o app de Linux | Abas Windows, Linux e Android (`/baixar#linux` abre direto) |
| Android aparece com "0 MB" | "198 KB" |
| Motivos para confiar escondidos | Código aberto, sem anúncio, sem rastreador e Microsoft Store logo abaixo do botão |
| Endereço errado mostra "Cannot GET" numa página branca | Página própria: "Essa página saiu da call" (`404.html`) |
| Linhas em volta de quase todos os cartões | Separação só pelo tom |
| Privacidade é uma parede de texto | Resumo de quatro pontos e índice ao lado; o texto da política não mudou |
| No celular o topo perde o "Baixar" | "Baixar" e "Entrar" ficam sempre no topo |

## Peso

- Visita nova à inicial: 148 KB de imagens (antes 37 KB). O vídeo do jogo (1,7 MB) só baixa com a janela na tela e não baixa com economia de dados ou movimento reduzido.
- Quem já tem conta não baixa nenhuma imagem nova, e o estilo ficou 9 KB menor.

## Antes de publicar

1. O texto da política ainda diz que vale para "Windows e Android". Falta o Linux.
2. A Microsoft Store tem uma versão do app mais antiga que a 1.5.0. Vale mandar o pacote novo antes de recomendar a Store.
3. A partida mostrada é de Forza Horizon, da Microsoft. Num site permanente, é mais seguro usar imagem de um jogo com permissão clara.
