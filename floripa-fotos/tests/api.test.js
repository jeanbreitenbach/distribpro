/* Testes de ponta a ponta da API. Rodar com:  npm test
 * Sobe o servidor numa porta livre com uma pasta de dados temporária. */
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const geo = require('../lib/geo');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'floripa-test-'));
let PORTA, srv;
const portaLivre = () => new Promise(ok => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
async function req(metodo, url, corpo, token) {
  const r = await fetch(`http://127.0.0.1:${PORTA}${url}`, { method: metodo, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  const buf = Buffer.from(await r.arrayBuffer()); let json; try { json = JSON.parse(buf); } catch { json = {}; }
  return { status: r.status, json, buf, headers: r.headers };
}
const cadastrar = async (apelido, senha = 'segredo1') => (await req('POST', '/api/cadastro', { apelido, senha })).json.token;

// JPEG mínimo com um bloco EXIF (APP1) contendo um texto que não pode chegar ao servidor
const EXIF = Buffer.from('Exif\0\0GPS-SECRETO-27.6');
const seg = (m, dados) => Buffer.concat([Buffer.from([0xFF, m]), Buffer.from([(dados.length + 2) >> 8, (dados.length + 2) & 255]), dados]);
const jpeg = Buffer.concat([Buffer.from([0xFF, 0xD8]), seg(0xE0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'binary')), seg(0xE1, EXIF), seg(0xDB, Buffer.alloc(65)), Buffer.from([0xFF, 0xDA, 0, 2, 1, 2, 3, 0xFF, 0xD9])]);
const FOTO = 'data:image/jpeg;base64,' + jpeg.toString('base64');
const LAGOA = { lat: -27.6025, lng: -48.4720 }, JURERE = { lat: -27.4395, lng: -48.4990 }, KOBRASOL = { lat: -27.5960, lng: -48.6150 };
const post = (token, extra = {}) => req('POST', '/api/posts', { foto: FOTO, mini: FOTO, ...LAGOA, precisao: 20, localizacaoEm: Date.now(), legenda: 'Pôr do sol', ...extra }, token);

const T = {};
before(async () => {
  PORTA = await portaLivre();
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORTA), DATA_DIR: DIR, ADMIN_APELIDO: 'moderador', ADMIN_SENHA: 'admin123', OCULTAR_COM_DENUNCIAS: '2' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let erro = ''; srv.stderr.on('data', d => { erro += d; });
  await new Promise((ok, falha) => { srv.stdout.on('data', d => { if (String(d).includes('rodando em')) ok(); }); srv.on('exit', c => falha(new Error('servidor saiu ' + c + erro))); });
  T.ana = await cadastrar('ana'); T.bia = await cadastrar('bia'); T.caio = await cadastrar('caio');
  T.admin = (await req('POST', '/api/login', { apelido: 'moderador', senha: 'admin123' })).json.token;
});
after(() => { srv.kill('SIGTERM'); fs.rmSync(DIR, { recursive: true, force: true }); });

test('geografia: dentro e fora de Florianópolis', () => {
  assert.equal(geo.localizar(LAGOA).bairro, 'Lagoa da Conceição');
  assert.equal(geo.localizar(JURERE).bairro, 'Jurerê');
  assert.equal(geo.localizar({ lat: -27.5890, lng: -48.5790 }).regiao, 'Continente');
  for (const fora of [KOBRASOL, { lat: -27.6450, lng: -48.6700 }, { lat: -27.4950, lng: -48.6550 }, { lat: -23.55, lng: -46.63 }, { lat: 'x', lng: 1 }])
    assert.equal(geo.localizar(fora).dentro, false, JSON.stringify(fora));
});

test('cadastro e login', async () => {
  assert.equal((await req('POST', '/api/cadastro', { apelido: 'ANA', senha: '123456' })).status, 409, 'apelido sem diferenciar maiúsculas');
  assert.equal((await req('POST', '/api/cadastro', { apelido: 'a', senha: '123456' })).status, 400);
  assert.equal((await req('POST', '/api/cadastro', { apelido: 'novo', senha: '123' })).status, 400);
  assert.equal((await req('POST', '/api/login', { apelido: 'ana', senha: 'errada' })).status, 401);
  const r = await req('POST', '/api/login', { apelido: 'ana', senha: 'segredo1' });
  assert.equal(r.status, 200); assert.ok(r.json.token);
  assert.equal((await req('GET', '/api/eu', undefined, r.json.token)).json.usuario.apelido, 'ana');
  await req('POST', '/api/sair', undefined, r.json.token);
  assert.equal((await req('GET', '/api/eu', undefined, r.json.token)).json.usuario, null);
});

test('postar exige login, Floripa, GPS recente e preciso', async () => {
  assert.equal((await post()).status, 401);
  const fora = await post(T.ana, KOBRASOL);
  assert.equal(fora.status, 403); assert.match(fora.json.erro, /Florianópolis/);
  assert.equal((await post(T.ana, { localizacaoEm: Date.now() - 20 * 60e3 })).status, 400);
  assert.equal((await post(T.ana, { precisao: 5000 })).status, 400);
  assert.equal((await post(T.ana, { foto: 'data:image/png;base64,iVBORw0KGgo=' })).status, 400);
  assert.equal((await post(T.ana, { foto: 'data:image/jpeg;base64,' + Buffer.from('nao e jpeg').toString('base64') })).status, 400);
});

let idLagoa, idJurere;
test('postar foto: bairro, metadados removidos e posição aproximada', async () => {
  const r = await post(T.ana);
  assert.equal(r.status, 201);
  assert.equal(r.json.post.bairro, 'Lagoa da Conceição');
  assert.equal(r.json.post.autor, 'ana');
  idLagoa = r.json.post.id;
  const foto = await req('GET', r.json.post.foto);
  assert.equal(foto.status, 200); assert.equal(foto.headers.get('content-type'), 'image/jpeg');
  assert.ok(!foto.buf.includes('GPS-SECRETO'), 'EXIF deve ser removido');
  assert.ok(foto.buf.includes('JFIF'), 'cabeçalho JFIF mantido');
  assert.deepEqual([...foto.buf.subarray(-2)], [0xFF, 0xD9]);

  const ap = await post(T.bia, { ...JURERE, aproximado: true, legenda: '<script>x</script>' });
  assert.equal(ap.status, 201); idJurere = ap.json.post.id;
  assert.equal(ap.json.post.aproximado, true);
  assert.notEqual(ap.json.post.lat, JURERE.lat, 'ponto exato não é guardado');
  assert.ok(geo.distanciaKm(ap.json.post, JURERE) < 0.4);
});

test('feed: filtros, perto de mim e curtidas', async () => {
  const todos = (await req('GET', '/api/posts')).json.posts;
  assert.equal(todos.length, 2);
  assert.equal(todos[0].id, idJurere, 'mais recente primeiro');
  assert.deepEqual((await req('GET', '/api/posts?bairro=Jurerê')).json.posts.map(p => p.id), [idJurere]);
  assert.deepEqual((await req('GET', '/api/posts?regiao=Leste')).json.posts.map(p => p.id), [idLagoa]);
  const perto = (await req('GET', `/api/posts?ordem=perto&lat=${LAGOA.lat}&lng=${LAGOA.lng}`)).json.posts;
  assert.equal(perto[0].id, idLagoa); assert.ok(perto[0].distanciaKm < 0.1); assert.ok(perto[1].distanciaKm > 15);
  assert.equal((await req('GET', '/api/posts?autor=bia')).json.posts.length, 1);

  assert.equal((await req('POST', `/api/posts/${idLagoa}/curtir`)).status, 401);
  let c = await req('POST', `/api/posts/${idLagoa}/curtir`, undefined, T.bia);
  assert.equal(c.json.post.curtidas, 1); assert.equal(c.json.post.curti, true);
  c = await req('POST', `/api/posts/${idLagoa}/curtir`, undefined, T.bia);
  assert.equal(c.json.post.curtidas, 0, 'curtir de novo desfaz');
  await req('POST', `/api/posts/${idLagoa}/curtir`, undefined, T.caio);
  assert.equal((await req('GET', '/api/eu', undefined, T.ana)).json.usuario.curtidas, 1);

  const b = (await req('GET', '/api/bairros')).json.bairros;
  assert.equal(b.find(x => x.nome === 'Lagoa da Conceição').ultimas24h, 1);
});

test('só o autor (ou moderação) apaga', async () => {
  assert.equal((await req('DELETE', `/api/posts/${idLagoa}`, undefined, T.bia)).status, 403);
  const extra = (await post(T.caio)).json.post;
  assert.equal((await req('DELETE', `/api/posts/${extra.id}`, undefined, T.caio)).status, 200);
  assert.equal((await req('GET', extra.foto)).status, 404);
});

test('denúncias ocultam o post e a moderação decide', async () => {
  assert.equal((await req('POST', `/api/posts/${idJurere}/denunciar`, { motivo: 'x' }, T.bia)).status, 400, 'não denuncia o próprio');
  assert.equal((await req('POST', `/api/posts/${idJurere}/denunciar`, { motivo: '' }, T.ana)).status, 400);
  await req('POST', `/api/posts/${idJurere}/denunciar`, { motivo: 'impróprio' }, T.ana);
  await req('POST', `/api/posts/${idJurere}/denunciar`, { motivo: 'impróprio' }, T.ana); // repetida não conta
  assert.equal((await req('GET', `/api/posts/${idJurere}`)).status, 200);
  await req('POST', `/api/posts/${idJurere}/denunciar`, { motivo: 'não é aqui' }, T.caio);
  assert.equal((await req('GET', `/api/posts/${idJurere}`)).status, 404, 'oculto após 2 denúncias');
  assert.equal((await req('GET', `/fotos/${idJurere}.jpg`)).status, 404);
  assert.equal((await req('GET', '/api/moderacao', undefined, T.ana)).status, 403);
  const mod = (await req('GET', '/api/moderacao', undefined, T.admin)).json.posts;
  assert.equal(mod[0].id, idJurere); assert.equal(mod[0].oculto, true); assert.deepEqual(mod[0].motivos.sort(), ['impróprio', 'não é aqui']);
  assert.match(mod[0].miniDados, /^data:image\/jpeg;base64,/);
  await req('POST', `/api/moderacao/${idJurere}/liberar`, undefined, T.admin);
  assert.equal((await req('GET', `/api/posts/${idJurere}`)).status, 200);
});

test('apagar conta remove as fotos', async () => {
  const t = await cadastrar('temporario');
  const p = (await post(t)).json.post;
  assert.equal((await req('DELETE', '/api/eu', { senha: 'errada' }, t)).status, 401);
  assert.equal((await req('DELETE', '/api/eu', { senha: 'segredo1' }, t)).status, 200);
  assert.equal((await req('GET', `/api/posts/${p.id}`)).status, 404);
  assert.equal((await req('POST', '/api/login', { apelido: 'temporario', senha: 'segredo1' })).status, 401);
});

test('páginas e segurança', async () => {
  const r = await req('GET', '/p/qualquer');
  assert.equal(r.status, 200); assert.match(r.buf.toString(), /Floripa Agora/);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await req('GET', '/../server.js')).status, 404);
  assert.equal((await req('GET', '/%2e%2e/server.js')).status, 404);
  assert.equal((await req('GET', '/vendor/leaflet/leaflet.js')).status, 200);
});
