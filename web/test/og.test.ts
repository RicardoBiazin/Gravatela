import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const aqui = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const html = readFileSync(aqui("../public/sobre/index.html"), "utf8");
const meta = (atributo: string, nome: string): string | undefined =>
  new RegExp(`<meta ${atributo}="${nome}" content="([^"]*)"`).exec(html)?.[1];

test("landing /sobre/ tem og:image absoluta apontando para PNG 1200x630 que existe em public/", () => {
  const url = meta("property", "og:image");
  assert.ok(url, "og:image presente");
  const u = new URL(url);
  assert.equal(u.origin, "https://gravatela.biazin.com.br");
  assert.ok(u.pathname.startsWith("/sobre/"), "dentro de /sobre/, que o portão libera");
  const arquivo = aqui("../public" + u.pathname);
  const png = readFileSync(arquivo);
  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG", "assinatura PNG");
  assert.equal(png.readUInt32BE(16), 1200, "largura");
  assert.equal(png.readUInt32BE(20), 630, "altura");
  assert.ok(statSync(arquivo).size < 300 * 1024, "menos de 300 KB");
  assert.equal(meta("property", "og:image:width"), "1200");
  assert.equal(meta("property", "og:image:height"), "630");
  assert.ok(meta("property", "og:image:alt"), "texto alternativo");
  assert.equal(meta("name", "twitter:card"), "summary_large_image");
  assert.equal(meta("name", "twitter:image"), url);
  for (const p of ["og:title", "og:description", "og:url", "og:type"]) assert.ok(meta("property", p), p);
});

test("portão deixa um robô baixar a imagem de compartilhamento sem cookie", async () => {
  const fonte = readFileSync(aqui("../netlify/edge-functions/portao.ts"), "utf8");
  const livres = /const LIVRES = (\/.+\/);/.exec(fonte)![1];
  const re = new RegExp(livres.slice(1, -1));
  const caminho = new URL(meta("property", "og:image")!).pathname;
  assert.ok(re.test(caminho), `${caminho} está em LIVRES`);
  assert.ok(!re.test(caminho + "x") && !re.test("/sobre/og.png/../x"), "só o arquivo exato");
});
