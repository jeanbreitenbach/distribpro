/* Teste de fumaça da interface no celular: cria conta, posta uma foto com o GPS na Lagoa da Conceição,
 * vê no feed, abre a foto, o mapa e o perfil; e confere que de São José não dá para postar.
 * Requer Playwright. Rodar: node tests/ui.smoke.js   (SCREENSHOTS=pasta para salvar imagens) */
'use strict';
let chromium, devices;
try { ({ chromium, devices } = require('playwright')); } catch { console.log('Playwright não instalado — teste de interface ignorado.'); process.exit(0); }
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'floripa-ui-'));
const PORTA = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORTA}`;
const FOTOS = process.env.SCREENSHOTS;
const ICONE = path.join(__dirname, '..', 'public', 'icons', 'icone-512.png');

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORTA), DATA_DIR: DIR }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(ok => srv.stdout.on('data', d => { if (String(d).includes('rodando em')) ok(); }));
  const browser = await chromium.launch();
  const erros = [];
  const novoCtx = async coords => {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], geolocation: { ...coords, accuracy: 15 }, permissions: ['geolocation'], locale: 'pt-BR' });
    await ctx.route(/tile\.openstreetmap\.org/, r => r.fulfill({ status: 200, contentType: 'image/png', body: fs.readFileSync(path.join(__dirname, '..', 'public', 'vendor', 'leaflet', 'images', 'layers.png')) }));
    const page = await ctx.newPage();
    page.on('pageerror', e => erros.push(e.message));
    page.on('console', m => { if (m.type() === 'error') erros.push(m.text()); });
    return { ctx, page };
  };
  const print = async (page, nome) => { if (FOTOS) await page.screenshot({ path: path.join(FOTOS, nome + '.png') }); };
  try {
    const { ctx, page } = await novoCtx({ latitude: -27.6025, longitude: -48.4720 });
    await page.goto(BASE);
    await page.getByText('Nenhuma foto por aqui').waitFor();
    await page.locator('#txtLocal', { hasText: 'Lagoa da Conceição' }).waitFor();

    // Postar sem conta pede login → cria conta
    await page.click('#btnPostar');
    await page.click('#trocaModo');
    await page.fill('#apelido', 'manezinho');
    await page.fill('#senha', 'segredo1');
    await page.click('#btnEntrar');
    await page.getByText('Olá, @manezinho!').waitFor();

    await page.click('#btnPostar');
    await page.locator('#postLocal', { hasText: 'Você está em Lagoa da Conceição' }).waitFor();
    await page.setInputFiles('#arqFoto', ICONE);
    await page.locator('#previa:not([hidden])').waitFor();
    await page.fill('#legenda', 'Fim de tarde na Lagoa 🌅');
    await print(page, '1-postar');
    await page.click('#btnPublicar');
    await page.getByText('Foto publicada em Lagoa da Conceição').waitFor();
    await page.locator('.card', { hasText: 'Fim de tarde na Lagoa' }).waitFor();
    await page.click('.card .curtir');
    await page.locator('.card .curtir.on', { hasText: '1' }).waitFor();
    await print(page, '2-feed');

    await page.click('.card .foto');
    await page.locator('#dlgPost[open] .foto-grande').waitFor();
    assert.match(page.url(), /\/p\/[\w-]+$/);
    await print(page, '3-post');
    await page.click('#dlgPost [data-fechar]');

    await page.click('[data-tela="mapa"]');
    await page.locator('.pino img').waitFor();
    await print(page, '4-mapa');

    await page.click('[data-tela="perfil"]');
    await page.locator('#perfil .grade img').waitFor();
    await print(page, '5-perfil');

    // Rolagem horizontal no celular indica layout quebrado
    for (const t of ['feed', 'perfil']) {
      await page.click(`[data-tela="${t}"]`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'estouro horizontal em ' + t);
    }
    await ctx.close();

    // Em São José não pode postar
    const fora = await novoCtx({ latitude: -27.5960, longitude: -48.6150 });
    await fora.page.goto(BASE);
    await fora.page.locator('#txtLocal', { hasText: 'Fora de Florianópolis' }).waitFor();
    assert.ok(await fora.page.locator('.card', { hasText: 'Fim de tarde na Lagoa' }).isVisible(), 'quem está fora ainda vê o feed');
    await fora.page.evaluate(async () => { localStorage.setItem('token', (await (await fetch('/api/cadastro', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apelido: 'visitante', senha: 'segredo1' }) })).json()).token); });
    await fora.page.reload();
    await fora.page.click('#btnPostar');
    await fora.page.locator('#postLocal', { hasText: 'fora de Florianópolis' }).waitFor();
    await fora.page.setInputFiles('#arqFoto', ICONE);
    await fora.page.locator('#previa:not([hidden])').waitFor();
    assert.equal(await fora.page.isDisabled('#btnPublicar'), true);
    await print(fora.page, '6-fora');
    await fora.ctx.close();

    assert.deepEqual(erros, [], 'erros no console');
    console.log('Interface OK');
  } catch (e) {
    console.error('FALHOU:', e.message, erros); process.exitCode = 1;
  } finally {
    await browser.close(); srv.kill(); fs.rmSync(DIR, { recursive: true, force: true });
  }
})();
