/*
 * Fumaça do Gravatela web num Chrome/Edge headless de verdade (CDP).
 *
 *   node scripts/fumaca.mjs                       contra o `vite preview` (http://localhost:4180)
 *   node scripts/fumaca.mjs --url=https://...     contra o site publicado
 *   node scripts/fumaca.mjs --so-pagina           só carrega a página (sem gravar)
 *   node scripts/fumaca.mjs --celular             simula um Android sem API de captura de tela:
 *                                                 o modo celular tem de gravar só o microfone
 *
 * O navegador abre com tela e microfone falsos (--use-fake-*-for-media-stream), então a
 * gravação acontece de verdade sem pedir nada a ninguém. Confere: versão na tela, sem
 * violação de CSP, gravação com pausa (o arquivo baixado tem a duração sem a pausa),
 * áudio no arquivo, redução de ruído pedida (ou não) ao microfone conforme a opção e
 * gravação de uma área (o arquivo tem o tamanho da área).
 * Os arquivos baixados são conferidos pelo PyAV do .venv da raiz (scripts/sondar.py).
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { get } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=").slice(1).join("=");
const URL_APP = (arg("url") ?? "http://localhost:4180").replace(/\/?$/, "/");
const SO_PAGINA = process.argv.includes("--so-pagina");
const CELULAR = process.argv.includes("--celular");
const UA_CELULAR = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const versao = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const chrome = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((c) => existsSync(c));
if (!chrome) {
  console.log("Nenhum Chrome/Edge encontrado; defina CHROME=caminho.");
  process.exit(2);
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const falhas = [];
const ok = (cond, msg) => {
  console.log(`${cond ? "ok    " : "FALHOU"} ${msg}`);
  if (!cond) falhas.push(msg);
};

// Pasta nova a cada rodada: a da anterior pode seguir travada pelo Chrome que acabou de fechar.
const perfil = mkdtempSync(join(tmpdir(), "gravatela-fumaca-perfil-"));
const downloads = mkdtempSync(join(tmpdir(), "gravatela-fumaca-"));
// Porta sorteada: outra instância do Chrome na mesma porta faz a fumaça falar com o navegador errado.
const porta = 9400 + Math.floor(Math.random() * 500);
const nav = spawn(chrome, ["--headless=new", `--remote-debugging-port=${porta}`, `--user-data-dir=${perfil}`, "--no-first-run",
  "--no-default-browser-check", "--disable-component-update", "--window-size=1280,900",
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required",
  "about:blank"], { stdio: "ignore" });
let alvo;
for (let i = 0; i < 50 && !alvo; i++) {
  try {
    alvo = (await (await fetch(`http://127.0.0.1:${porta}/json`)).json()).find((t) => t.type === "page");
  } catch { /* abrindo */ }
  await espera(200);
}
if (!alvo) throw new Error("não conectou ao navegador");
const ws = new WebSocket(alvo.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pend = new Map();
const erros = [];
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pend.has(m.id)) {
    const p = pend.get(m.id);
    pend.delete(m.id);
    m.error ? p.no(new Error(m.error.message)) : p.ok(m.result);
  } else if (m.method === "Runtime.exceptionThrown") {
    erros.push("exceção: " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  } else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") {
    erros.push("log: " + m.params.entry.text);
  }
});
const cdp = (method, params = {}, ms = 20000) => new Promise((res, no) => {
  const id = ++seq;
  const t = setTimeout(() => {
    pend.delete(id);
    no(new Error(`${method}: sem resposta`));
  }, ms);
  pend.set(id, { ok: (v) => (clearTimeout(t), res(v)), no: (e) => (clearTimeout(t), no(e)) });
  ws.send(JSON.stringify({ id, method, params }));
});
const avaliar = async (expr) => {
  const r = await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const aguardar = async (expr, ms = 30000) => {
  for (const fim = Date.now() + ms; Date.now() < fim; await espera(150)) {
    try {
      if (await avaliar(expr)) return true;
    } catch { /* página trocando */ }
  }
  return false;
};
const clicar = (id) => avaliar(`document.getElementById(${JSON.stringify(id)}).click()`);

/** Espera um download novo terminar e devolve o caminho. */
async function baixado(antes) {
  for (let i = 0; i < 100; i++) {
    const novos = readdirSync(downloads).filter((f) => !antes.includes(f) && !f.endsWith(".crdownload") && !f.endsWith(".tmp"));
    if (novos.length) return join(downloads, novos[0]);
    await espera(200);
  }
  return null;
}

/** { duracao, streams: [{ codec_type, codec_name, width, height }] } */
function sondar(arquivo) {
  const raiz = fileURLToPath(new URL("../..", import.meta.url));
  const python = process.env.PYTHON ?? join(raiz, ".venv", "Scripts", "python.exe");
  return JSON.parse(execFileSync(python, [join(raiz, "web", "scripts", "sondar.py"), arquivo], { encoding: "utf8" }));
}

try {
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Log.enable");
  await cdp("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  if (arg("url")) {
    // Site publicado: sem o cookie do portão, robô leva a página do desafio e arquivo leva 403.
    // O fetch do Node sempre manda sec-fetch-mode: cors; para simular uma navegação, https.get.
    const html = await new Promise((res, no) => {
      get(URL_APP, { headers: { accept: "text/html", "sec-fetch-mode": "navigate" } }, (r) => {
        let corpo = "";
        r.setEncoding("utf8");
        r.on("data", (d) => (corpo += d));
        r.on("end", () => res(corpo));
      }).on("error", no);
    });
    ok(/Verificando que você não é um robô/.test(html), "portão anti-robô na entrada");
    const js = await fetch(new URL("assets/", URL_APP), { headers: { "sec-fetch-mode": "cors" } });
    ok(js.status === 403, `arquivo sem passe recusado (${js.status})`);
  }
  if (CELULAR) {
    await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp("Emulation.setUserAgentOverride", { userAgent: UA_CELULAR });
    // iOS e a maioria dos navegadores móveis não têm getDisplayMedia: tira a API para imitar.
    await cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: "try { delete MediaDevices.prototype.getDisplayMedia; } catch (e) {}",
    });
  }
  await cdp("Page.navigate", { url: URL_APP });
  // O portão (se houver) resolve a prova de trabalho e recarrega sozinho.
  ok(await aguardar("!!document.getElementById('versao')?.textContent", 60000), "app carregou (portão resolvido, se houver)");
  ok(await avaliar("document.getElementById('versao').textContent") === versao, `versão ${versao} na tela`);
  ok(await avaliar("!document.getElementById('bt-gravar').disabled"), "botão Gravar habilitado");
  if (CELULAR) console.log(`       (estado na tela: "${await avaliar("document.getElementById('estado').textContent")}")`);
  const mp4 = await avaliar("MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.640028,mp4a.40.2')");
  console.log(`       (navegador ${mp4 ? "grava MP4" : "não grava MP4; vai WebM"})`);

  if (CELULAR && !SO_PAGINA) {
    // Celular: só microfone. Sem opções de tela, grava, pausa e confere um arquivo só de áudio.
    ok(await avaliar("document.body.classList.contains('celular')"), "celular: modo detectado");
    ok(await avaliar("getComputedStyle(document.getElementById('painel-opcoes')).display === 'none'"), "celular: sem opções de tela");
    const antes = readdirSync(downloads);
    await clicar("bt-gravar");
    ok(await aguardar("document.getElementById('tempo').classList.contains('gravando')", 15000), "gravação do microfone começou");
    await espera(1200);
    ok(await avaliar("!document.getElementById('niveis').hidden"), "medidor do microfone visível");
    await clicar("bt-pausar");
    ok(await aguardar("document.getElementById('tempo').textContent.includes('pausado')", 3000), "pausou");
    await espera(1200);
    await clicar("bt-pausar");
    await espera(1000);
    await clicar("bt-gravar");
    ok(await aguardar("!document.getElementById('painel-resultado').hidden", 15000), "gravação pronta");
    const arquivo = await baixado(antes);
    ok(!!arquivo, `arquivo baixado (${arquivo})`);
    if (arquivo) {
      ok(/Gravatela_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.(m4a|webm)$/.test(arquivo), "nome com extensão de áudio");
      const s = sondar(arquivo);
      const tipos = s.streams.map((x) => `${x.codec_type}:${x.codec_name}`);
      console.log(`       ${tipos.join(", ")}; ${s.duracao.toFixed(2)} s`);
      ok(tipos.length === 1 && tipos[0].startsWith("audio:"), "arquivo só de áudio (sem vídeo)");
      ok(s.duracao > 1.8 && s.duracao < 3.2, `duração ~2,2 s, sem a pausa de 1,2 s (${s.duracao.toFixed(2)} s)`);
    }
  }

  if (!SO_PAGINA && !CELULAR) {
    // 0) A opção só vale com o microfone ligado, e a página repassa a escolha ao navegador.
    await avaliar(`(() => { const md = navigator.mediaDevices, original = md.getUserMedia.bind(md); window.__ruido = [];
      md.getUserMedia = async (c) => { const f = await original(c);
        window.__ruido.push([c.audio.noiseSuppression, f.getAudioTracks()[0].getSettings().noiseSuppression]); return f; }; })()`);
    ok(await avaliar(`(() => { const m = document.getElementById('ck-microfone'), r = document.getElementById('ck-ruido');
      const troca = (v) => { m.checked = v; m.dispatchEvent(new Event('change')); return r.disabled; };
      return r.checked && troca(false) === true && troca(true) === false; })()`), "redução de ruído ligada por padrão e só com microfone");
    // Uma gravação curta com a redução desligada; a gravação 1, abaixo, vai com ela ligada.
    const marcarRuido = (v) => avaliar(`(() => { const r = document.getElementById('ck-ruido');
      r.checked = ${v}; r.dispatchEvent(new Event('change')); })()`);
    await marcarRuido(false);
    const antesRuido = readdirSync(downloads);
    await clicar("bt-gravar");
    ok(await aguardar("document.getElementById('tempo').classList.contains('gravando')", 15000), "gravou sem redução de ruído");
    await espera(700);
    await clicar("bt-gravar");
    await aguardar("!document.getElementById('painel-resultado').hidden", 15000);
    await baixado(antesRuido);
    await marcarRuido(true);

    // 1) Tela + "áudio do PC" + microfone falsos, com uma pausa de 1,5 s no meio.
    await avaliar(`(() => { for (const [id, v] of [['ck-audio-pc', true], ['ck-microfone', true], ['ck-area', false]]) {
      const c = document.getElementById(id); c.checked = v; c.dispatchEvent(new Event('change')); } })()`);
    let antes = readdirSync(downloads);
    await clicar("bt-gravar");
    ok(await aguardar("document.getElementById('tempo').classList.contains('gravando')", 15000), "gravação começou");
    await espera(1500);
    ok(await avaliar("!document.getElementById('niveis').hidden"), "medidores de nível visíveis");
    await clicar("bt-pausar");
    ok(await aguardar("document.getElementById('tempo').textContent.includes('pausado')", 3000), "pausou");
    await espera(1500);
    await clicar("bt-pausar");
    ok(await aguardar("!document.getElementById('tempo').textContent.includes('pausado')", 3000), "continuou");
    await espera(1500);
    await clicar("bt-gravar");
    ok(await aguardar("!document.getElementById('painel-resultado').hidden", 15000), "gravação pronta");
    const info = await avaliar("document.getElementById('info-resultado').textContent");
    console.log(`       ${info}`);
    const arquivo = await baixado(antes);
    ok(!!arquivo, `arquivo baixado (${arquivo})`);
    if (arquivo) {
      ok(/Gravatela_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.(mp4|webm)$/.test(arquivo), "nome no padrão do desktop");
      const s = sondar(arquivo);
      const tipos = s.streams.map((x) => `${x.codec_type}:${x.codec_name}`);
      console.log(`       ${tipos.join(", ")}; ${s.duracao.toFixed(2)} s`);
      ok(tipos.some((t) => t.startsWith("video:")), "arquivo tem vídeo");
      ok(tipos.some((t) => t.startsWith("audio:")), "arquivo tem áudio (mixer)");
      ok(s.duracao > 2.2 && s.duracao < 4.0, `duração ~3 s, sem a pausa de 1,5 s (${s.duracao.toFixed(2)} s)`);
    }

    const ruido = JSON.stringify(await avaliar("window.__ruido"));
    ok(ruido === "[[false,false],[true,true]]", `redução de ruído [pedida, aplicada] desligada e ligada: ${ruido}`);

    // 2) Só uma área: arrasta sobre a prévia e confere o tamanho do vídeo.
    await avaliar(`(() => { const c = document.getElementById('ck-area'); c.checked = true; c.dispatchEvent(new Event('change'));
      const m = document.getElementById('ck-microfone'); m.checked = false; m.dispatchEvent(new Event('change')); })()`);
    antes = readdirSync(downloads);
    await clicar("bt-gravar");
    ok(await aguardar("!document.getElementById('acoes-area').hidden && document.getElementById('previa').videoWidth > 0", 15000),
      "modo de escolher área");
    const g = await avaliar(`(() => { const r = document.getElementById('camada').getBoundingClientRect();
      const v = document.getElementById('previa'); return { x: r.left, y: r.top, w: r.width, h: r.height, vw: v.videoWidth, vh: v.videoHeight }; })()`);
    // Arrasta do centro-esquerda até 40% x 40% da prévia.
    const p1 = { x: g.x + g.w * 0.1, y: g.y + g.h * 0.1 };
    const p2 = { x: g.x + g.w * 0.5, y: g.y + g.h * 0.5 };
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: p1.x, y: p1.y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2, button: "left" });
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: p2.x, y: p2.y, button: "left" });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: p2.x, y: p2.y, button: "left", clickCount: 1 });
    ok(await aguardar("!document.getElementById('bt-comecar').disabled", 3000), "área escolhida arrastando");
    const texto = await avaliar("document.getElementById('tamanho-area').textContent");
    const [, aw, ah] = /(\d+) x (\d+)/.exec(texto) ?? [];
    console.log(`       ${texto} (vídeo de origem ${g.vw}x${g.vh})`);
    await clicar("bt-comecar");
    ok(await aguardar("document.getElementById('tempo').classList.contains('gravando')", 10000), "gravação da área começou");
    await espera(2000);
    await clicar("bt-gravar");
    ok(await aguardar("!document.getElementById('painel-resultado').hidden", 15000), "gravação da área pronta");
    const arquivoArea = await baixado(antes);
    ok(!!arquivoArea, "arquivo da área baixado");
    if (arquivoArea) {
      const v = sondar(arquivoArea).streams.find((x) => x.codec_type === "video");
      ok(v && String(v.width) === aw && String(v.height) === ah, `vídeo com o tamanho da área (${v?.width}x${v?.height})`);
    }
  }

  // Com --use-fake-device-for-media-stream o Chrome simula a captura de tela como se fosse uma
  // câmera e esbarra no camera=() da Permissions-Policy. A página nunca pede câmera; num
  // navegador normal esse aviso não aparece.
  // O Cloudflare Web Analytics só aceita o domínio publicado: em localhost o envio dele é recusado por CORS.
  const relevantes = erros.filter((e) => !/Permissions policy violation: camera is not allowed/.test(e)
    && (arg("url") || !/cloudflareinsights\.com|net::ERR_FAILED/.test(e)));
  const csp = relevantes.filter((e) => /Content Security Policy|Refused|Permissions policy/.test(e));
  ok(csp.length === 0, `sem violação de CSP/permissão${csp.length ? ": " + csp.join(" | ") : ""}`);
  const outros = relevantes.filter((e) => !csp.includes(e));
  ok(outros.length === 0, `sem erro de console${outros.length ? ": " + outros.join(" | ") : ""}`);
} catch (e) {
  ok(false, "roteiro: " + e.message);
  if (erros.length) console.log("Erros do navegador:", erros);
} finally {
  const saiu = nav.exitCode !== null ? Promise.resolve(true) : new Promise((r) => nav.once("exit", () => r(true)));
  cdp("Browser.close").catch(() => undefined);
  if (!await Promise.race([saiu, espera(5000)])) {
    // No Windows, kill() só derruba o processo pai; o Chrome deixa filhos rodando.
    try {
      if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(nav.pid), "/T", "/F"], { stdio: "ignore" });
      else nav.kill();
    } catch { /* algum processo já tinha saído */ }
  }
  ws.close();
  for (const pasta of [downloads, perfil]) {
    try {
      rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (e) {
      console.log(`       (não deu para apagar ${pasta}: ${e.code})`);
    }
  }
}
console.log(falhas.length ? `\n${falhas.length} FALHA(S)` : "\nFUMAÇA OK");
process.exit(falhas.length ? 1 : 0);
