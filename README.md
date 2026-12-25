# Gravatela

**Página da ferramenta:** https://biazin.com.br/ferramentas/gravatela/

Grava a tela do Windows junto com o áudio que sai do PC (o que toca nos alto-falantes ou no fone) e salva em `.mp4` (H.264 + AAC).

- Escolha a tela (ou todas juntas) e o dispositivo de saída de áudio. Para gravar só um pedaço da tela, use **Escolher área…** e arraste o mouse. Esc cancela.
- O microfone pode entrar junto: é misturado ao áudio do PC na mesma faixa. Use fone de ouvido, senão o microfone capta o som das caixas e ele sai duplicado no vídeo.
- **Redução de ruído do microfone**, ligada por padrão: mantém a voz e corta ventoinha, teclado e chiado. Desligue para gravar música ou instrumento, porque ela corta tudo o que não é voz. O áudio do PC nunca é filtrado.
- Dá para pausar e continuar. O tempo pausado não entra no vídeo.
- Atalhos globais, que funcionam com a janela minimizada: **Ctrl+Shift+F9** grava e para, **Ctrl+Shift+F10** pausa e continua.
- O cursor do mouse aparece no vídeo (dá para desligar).
- Usa a placa de vídeo para codificar quando há uma (NVIDIA NVENC, Intel Quick Sync ou AMD AMF). Sem placa, usa a CPU (x264).
- Ao começar a gravar, a janela minimiza. Um ícone na bandeja mostra o tempo de gravação, e clicar nele para a gravação.
- As gravações vão para `Vídeos\Gravatela`, com nome `Gravatela_AAAA-MM-DD_HH-MM-SS.mp4`.

Só Windows 10/11 (64 bits). Há também uma **versão web**: https://gravatela.biazin.com.br (veja [abaixo](#versão-web)).

## Uso

Baixe o `Gravatela.exe` na página de [Releases](../../releases) e abra. Não precisa instalar nada.

Linha de comando (mesmo executável ou `python app.py`):

```
Gravatela.exe --listar                   telas, saídas de áudio, microfones e codificadores
Gravatela.exe --gravar 30                grava 30 s da tela principal com o áudio padrão
Gravatela.exe --gravar 30 --sem-audio --tela 1 --fps 60 --codificador cpu --saida C:\video.mp4
Gravatela.exe --gravar 30 --microfone --regiao 100,100,1280,720
Gravatela.exe --gravar 30 --microfone --sem-reducao-ruido
Gravatela.exe --versao
```

O `.exe` não abre console, então a linha de comando dele não imprime nada. Para ver a saída, rode `python app.py`.

## Como funciona

| Parte | Arquivo | O que faz |
|---|---|---|
| Tela | `gravatela/tela.py` | BitBlt do GDI numa DIB section (ctypes) e desenha o cursor com `DrawIconEx` |
| Áudio | `gravatela/audio.py` | WASAPI via PyAudioWPatch: loopback (áudio do PC) e microfone, PCM 16 bits |
| Ruído | `gravatela/ruido.py` | RNNoise pelo filtro `arnndn` do FFmpeg, só no microfone |
| Codificador | `gravatela/codificador.py` | PyAV: H.264 + AAC, com o mixer das fontes de áudio |
| Gravador | `gravatela/gravador.py` | Threads de captura de tela, callbacks de áudio e uma thread de codificação; pausa |
| Atalhos | `gravatela/atalhos.py` | `RegisterHotKey` + `WM_HOTKEY` no `nativeEvent` da janela |
| Área | `gravatela/selecao.py` | Camada escura sobre cada monitor para arrastar o retângulo |
| Janela | `gravatela/interface.py` | PySide6, com ícone na bandeja |

**Sincronia.** Vídeo e áudio levam o instante de captura (`perf_counter`). O vídeo usa `pts = instante × fps`. Um quadro que chega cedo demais é descartado.

**Mixer.** Cada fonte de áudio é convertida para 48 kHz estéreo e escrita na linha do tempo pela hora em que chegou. As fontes são somadas e limitadas a 16 bits. O mixer espera 0,5 s antes de entregar cada trecho ao AAC, para dar tempo de todas as fontes chegarem.

**Redução de ruído.** É o RNNoise, uma rede neural pequena que separa voz de ruído, rodando no próprio PC pelo filtro `arnndn` do FFmpeg (já incluído no PyAV). O microfone passa por ela depois da conversão para 48 kHz e antes da soma. O filtro atrasa o som em 10 ms, e o mixer desconta esse atraso. Em testes com voz sintetizada e ruído somado, o ruído nas pausas caiu de 25 a 36 dB e o nível da voz mudou menos de 0,5 dB até 4 kHz. Usa cerca de 1% a 2% de um núcleo da CPU. Precisa do PyAV 19.1 ou mais novo: até o FFmpeg 9.0.2, um defeito do filtro deixava passar o ruído da segunda gravação em diante.

**Relógio da placa de som.** O relógio da placa nunca bate exatamente com o do PC. Se a fonte passa mais de 100 ms à frente do relógio, o mixer corta só o excesso, para o som não ir atrasando em relação ao vídeo numa gravação longa.

**Silêncio.** O WASAPI em loopback não entrega pacote nenhum enquanto nada toca no PC. Quando o relógio passa mais de 100 ms à frente do ponto em que a fonte parou, ela recomeça na posição do relógio. O trecho que nenhuma fonte cobriu sai como silêncio.

**Pausa.** O tempo pausado é descontado do relógio da gravação. Na pausa, a tela não é capturada e os pacotes de áudio são descartados.

**Área.** O Qt trabalha em coordenadas lógicas, já divididas pela escala do Windows. A área escolhida vira pixels físicos assim: a origem do monitor (GDI) mais a posição local vezes o `devicePixelRatio`.

**Fila.** Se a codificação não acompanha a captura, a fila segura até ~1 s de quadros, limitada a 512 MB. Passando disso, descarta quadros de vídeo. O áudio nunca é descartado.

## Desenvolvimento

```
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe app.py
.venv\Scripts\python.exe tests\rodar_todos.py
build.bat
```

- **Testes.** Os testes gravam a tela de verdade por alguns segundos, mas não tocam som. As preferências vão para um `.ini` temporário (`GRAVATELA_CONFIG`), nunca para o registro do usuário.
- **Teste do atalho.** Um dos testes abre por 2 s uma janela de verdade. Ele confere se o atalho fica registrado no Windows, se a mensagem chega à janela e se fechar a janela libera o atalho.
- **Build.** O `build.bat` roda a suíte, gera `dist\Gravatela.exe` e executa `Gravatela.exe --autoverificacao`. Essa autoverificação grava 2 s num arquivo temporário, com 1 s de pausa no meio, e confere a duração do vídeo e do áudio. Também confere se a redução de ruído funciona dentro do `.exe`. O log fica em `%TEMP%\gravatela_autoverificacao.log`.
- **Versão.** A versão fica em quatro lugares: `gravatela/__init__.py`, `versao.txt`, `Gravatela.manifest` e `web/package.json`. Os testes do desktop e da web conferem se batem.

## Versão web

https://gravatela.biazin.com.br. A pasta é `web/`: Vite + TypeScript, site estático no Netlify (projeto `gravatela-212`; o endereço `gravatela-212.netlify.app` redireciona para o domínio).

A gravação acontece inteira no navegador, com `getDisplayMedia` + `MediaRecorder`. Nenhum vídeo passa por servidor.

**No celular** (iPhone, iPad e Android, detectados pelo navegador) a gravação é **só pelo microfone**, em M4A ou WebM. A captura de tela não existe no iOS e é instável no Android, então a tela e o áudio do PC ficam só no computador. Não testei em aparelho real: a verificação foi com o navegador simulando um celular, e com a API de captura removida para imitar o iOS.

**Portão anti-robô.** É uma Edge Function do Netlify (`web/netlify/edge-functions/portao.ts`, a mesma do ValidaURL). Quem chega sem o cookie `gt_passe` recebe uma página em que o navegador resolve uma prova de trabalho (~1 s) e ganha o cookie, que vale 7 dias e só para aquele navegador. Pedido de arquivo sem o cookie leva 403. Não usa serviço de terceiros. O app também fica fora dos buscadores (`robots.txt` e `noindex`). O segredo fica na variável `PORTAO_SEGREDO` do Netlify; sem ela, o site publicado responde 500 de propósito. A versão web tem quase tudo do desktop: áudio do PC, microfone mixado (WebAudio), pausa, área da tela, fluidez, cursor e redução de ruído do microfone.

**Página de apresentação (SEO).** A única parte indexável é a landing estática https://gravatela.biazin.com.br/sobre/ (`web/public/sobre/`, com JSON-LD `WebApplication` + `FAQPage`). Ela, o `robots.txt` (`Allow: /sobre/`, `Disallow: /`) e o `sitemap.xml` passam pelo portão sem cookie; o resto continua protegido e com `X-Robots-Tag: noindex`, que agora é posto pelo próprio portão (um cabeçalho em `/*` no `netlify.toml` também cairia na landing).

**Histórico da web.** 0.3.0: versão web. 0.4.0: portão anti-robô e domínio próprio. 0.4.1: landing indexável `/sobre/`, `sitemap.xml` e `robots.txt` com `Allow: /sobre/`. 0.5.0: modo celular (só microfone). 0.6.0: opção de ligar e desligar a redução de ruído do microfone. Ajustes de hospedagem sem mudar a versão (que acompanha a do desktop): a CSP libera o Cloudflare Web Analytics (sem cookie) injetado pelo Netlify, o `robots.txt` libera o `sitemap.xml`, e a `/sobre/` ganhou imagem de compartilhamento (`og:image`, `/sobre/og.png`, 1200x630) liberada no portão para os robôs.

**Diferenças em relação ao desktop:**
- **Áudio do PC:**
  - No Chrome e no Edge, só vem quando você escolhe **Tela inteira** (ou uma aba) e marca **Compartilhar áudio do sistema**.
  - No Firefox e no Safari, não vem.
- **Atalhos:** Ctrl+Shift+F9 e F10 só funcionam com a aba do Gravatela em foco.
- **Formato:** MP4 (H.264/AAC) no Chrome e no Edge; WebM onde o navegador não grava MP4.
- **Redução de ruído:** é a do próprio navegador (`noiseSuppression`), não o RNNoise. No celular fica sempre ligada.
- **Área:** é recortada com `MediaStreamTrackProcessor`. No Firefox, que não tem essa API, o recorte vai por `<canvas>`, e a aba precisa ficar visível durante a gravação.
- **Memória:** a gravação fica na memória até você parar.

```
cd web
npm install
npm test               funções puras (node --test)
npm run typecheck
npm run build
npm run preview        http://localhost:4180 (mesmos cabeçalhos do netlify.toml)
npm run fumaca         Chrome headless com tela e microfone falsos: grava com pausa e uma área e confere os arquivos com o PyAV do .venv da raiz
netlify deploy --build --prod
```

## Licença

MIT. O executável inclui o FFmpeg (via PyAV), que é LGPL/GPL, e o x264, que é GPL. O modelo da redução de ruído (`recursos/rnnoise.rnnn`) é o original do [RNNoise](https://github.com/xiph/rnnoise), da Xiph.Org, sob licença BSD de 3 cláusulas: veja [recursos/rnnoise-LICENCA.txt](recursos/rnnoise-LICENCA.txt).

## Código de conduta

Veja [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Visibilidade para agentes de IA

`web/public/llms.txt` descreve o programa para assistentes de IA (padrão llmstxt.org). O portão deixa passar só `/llms.txt`, `/robots.txt`, `/sitemap.xml` e `/sobre/`; `robots.txt` libera os rastreadores de IA conhecidos para essas páginas.
