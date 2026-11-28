import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ler = (caminho: string) => readFileSync(new URL(caminho, import.meta.url), "utf-8");

const PAGINAS = ["../index.html", "../public/sobre/index.html"];
const BEACON = "https://static.cloudflareinsights.com/beacon.min.js";
const TOKEN = "07ce467865ed4b0e8a87bada084cf299";

// Todas as tags <script ...> com src (as de dados, como o ld+json, nao carregam codigo).
function scriptsComSrc(html: string): string[] {
  return [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/g)].map((m) => m[1]);
}

for (const pagina of PAGINAS) {
  test(`beacon do Cloudflare Web Analytics em ${pagina}`, () => {
    const html = ler(pagina);
    const tags = [...html.matchAll(/<script\b[^>]*beacon\.min\.js[^>]*><\/script>/g)].map((m) => m[0]);
    assert.equal(tags.length, 1, "uma só tag do beacon");
    assert.match(tags[0], /\bdefer\b/);
    assert.ok(tags[0].includes(`src="${BEACON}"`));
    const m = tags[0].match(/data-cf-beacon='([^']+)'/);
    assert.ok(m, "atributo data-cf-beacon");
    assert.deepEqual(JSON.parse(m[1]), { token: TOKEN });
  });

  test(`nenhum outro script externo em ${pagina}`, () => {
    const html = ler(pagina);
    const externos = scriptsComSrc(html).filter((s) => /^(https?:)?\/\//.test(s));
    assert.deepEqual(externos, [BEACON]);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)(?![^>]*type=["']application\/ld\+json["'])[^>]*>/, "sem script embutido (CSP)");
    assert.doesNotMatch(html, /\son[a-z]+=["']/i, "sem manipulador inline");
  });
}

test("CSP do netlify.toml libera só o necessário para o beacon", () => {
  const toml = ler("../netlify.toml");
  const csp = toml.match(/Content-Security-Policy = "([^"]+)"/)?.[1];
  assert.ok(csp, "CSP definida");
  const diretivas = new Map(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([nome, ...v]) => [nome, v]));
  assert.deepEqual(diretivas.get("script-src"), ["'self'", "https://static.cloudflareinsights.com"]);
  assert.deepEqual(diretivas.get("connect-src"), ["'self'", "https://cloudflareinsights.com"]);
  assert.deepEqual(diretivas.get("style-src"), ["'self'"], "estilo inline continua proibido");
  assert.ok(!csp.includes("unsafe-inline") && !csp.includes("unsafe-eval"));
  // Só o domínio do beacon aparece como origem externa.
  const externas = csp.match(/https?:\/\/[^\s;]+/g) ?? [];
  assert.deepEqual(externas.sort(), ["https://cloudflareinsights.com", "https://static.cloudflareinsights.com"]);
});

test("portão não mexe no beacon (script e envio são de outro domínio)", () => {
  const portao = ler("../netlify/edge-functions/portao.ts");
  assert.doesNotMatch(portao, /cloudflareinsights/i);
  // A landing indexável, onde o beacon roda sem cookie, segue livre.
  assert.ok(portao.includes("sobre\\/index"));
});
