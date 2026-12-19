/*
 * Floripa Agora — servidor
 * Fotos postadas por quem está em Florianópolis, no lugar onde a pessoa está agora.
 * Node.js >= 22.13, sem dependências externas (usa node:sqlite embutido).
 *   node server.js   → http://localhost:3000
 * Variáveis: PORT, DATA_DIR, ADMIN_APELIDO, ADMIN_SENHA, TRUST_PROXY, LIMITE_GEOJSON,
 *            OCULTAR_COM_DENUNCIAS (padrão 3), POSTS_POR_DIA (padrão 30)
 */
'use strict';
process.removeAllListeners('warning'); // silencia aviso "SQLite is experimental"
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const geo = require('./lib/geo');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FOTOS_DIR = path.join(DATA_DIR, 'fotos');
const PUBLIC_DIR = path.join(__dirname, 'public');
const OCULTAR_COM = Number(process.env.OCULTAR_COM_DENUNCIAS) || 3;
const POSTS_POR_DIA = Number(process.env.POSTS_POR_DIA) || 30;
const FOTO_MAX_IDADE_MS = 10 * 60 * 1000;     // a localização precisa ter sido lida há no máximo 10 min
const PRECISAO_MAX_M = 1000;                   // GPS com erro maior que isso é recusado
const FOTO_MAX_BYTES = 3 * 1024 * 1024;
const MINI_MAX_BYTES = 300 * 1024;
const SESSAO_DIAS = 60;

if (process.env.LIMITE_GEOJSON) geo.carregarLimite(process.env.LIMITE_GEOJSON);

/* ================= Banco ================= */
fs.mkdirSync(FOTOS_DIR, { recursive: true });
const sql = new DatabaseSync(path.join(DATA_DIR, 'floripa.db'));
sql.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS usuarios (
    id TEXT PRIMARY KEY, apelido TEXT NOT NULL UNIQUE COLLATE NOCASE, hash TEXT NOT NULL,
    admin INTEGER NOT NULL DEFAULT 0, criado_em INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessoes (
    token TEXT PRIMARY KEY, usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE, expira_em INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY, usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    lat REAL NOT NULL, lng REAL NOT NULL, aproximado INTEGER NOT NULL, bairro TEXT NOT NULL, regiao TEXT NOT NULL,
    legenda TEXT NOT NULL DEFAULT '', criado_em INTEGER NOT NULL, oculto INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS posts_data ON posts(criado_em DESC);
  CREATE INDEX IF NOT EXISTS posts_bairro ON posts(bairro, criado_em DESC);
  CREATE TABLE IF NOT EXISTS curtidas (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    PRIMARY KEY (post_id, usuario_id));
  CREATE TABLE IF NOT EXISTS denuncias (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    motivo TEXT NOT NULL, criado_em INTEGER NOT NULL, PRIMARY KEY (post_id, usuario_id));`);

const uid = () => crypto.randomBytes(9).toString('base64url');
const agora = () => Date.now();

/* ================= Senhas e sessões ================= */
function hashSenha(senha) {
  const sal = crypto.randomBytes(16);
  return sal.toString('hex') + ':' + crypto.scryptSync(senha, sal, 32).toString('hex');
}
function conferirSenha(senha, guardado) {
  const [sal, h] = guardado.split(':');
  const calc = crypto.scryptSync(senha, Buffer.from(sal, 'hex'), 32);
  return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex'));
}
function novaSessao(usuarioId) {
  const token = crypto.randomBytes(32).toString('base64url');
  sql.prepare('INSERT INTO sessoes (token, usuario_id, expira_em) VALUES (?,?,?)').run(token, usuarioId, agora() + SESSAO_DIAS * 864e5);
  return token;
}
function usuarioDaRequisicao(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) return null;
  return sql.prepare(`SELECT u.id, u.apelido, u.admin FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
                      WHERE s.token = ? AND s.expira_em > ?`).get(m[1], agora()) || null;
}

// Administrador definido por variável de ambiente (criado/atualizado ao iniciar).
if (process.env.ADMIN_APELIDO && process.env.ADMIN_SENHA) {
  const u = sql.prepare('SELECT id FROM usuarios WHERE apelido = ?').get(process.env.ADMIN_APELIDO);
  if (u) sql.prepare('UPDATE usuarios SET admin = 1, hash = ? WHERE id = ?').run(hashSenha(process.env.ADMIN_SENHA), u.id);
  else sql.prepare('INSERT INTO usuarios (id, apelido, hash, admin, criado_em) VALUES (?,?,?,1,?)').run(uid(), process.env.ADMIN_APELIDO, hashSenha(process.env.ADMIN_SENHA), agora());
}
sql.prepare('DELETE FROM sessoes WHERE expira_em < ?').run(agora());

/* ================= Limite de tentativas (memória) ================= */
const tentativas = new Map();
function limitar(chave, max, janelaMs) {
  const t = agora(), lista = (tentativas.get(chave) || []).filter(x => t - x < janelaMs);
  lista.push(t); tentativas.set(chave, lista);
  return lista.length > max;
}
setInterval(() => { const t = agora(); for (const [k, v] of tentativas) if (v.every(x => t - x > 36e5)) tentativas.delete(k); }, 6e5).unref();
const ipDe = req => (process.env.TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;

/* ================= Fotos ================= */
/** Lê "data:image/jpeg;base64,..." e devolve o JPEG sem metadados EXIF/XMP (que podem conter GPS exato e dados do aparelho). */
function jpegLimpo(dataUrl, maxBytes) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Erro(400, 'A foto precisa ser enviada em JPEG.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > maxBytes) throw new Erro(413, 'A foto é grande demais.');
  if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) throw new Erro(400, 'Arquivo de foto inválido.');
  const partes = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xFF) throw new Erro(400, 'Arquivo de foto inválido.');
    const marca = buf[i + 1];
    if (marca === 0xDA) { partes.push(buf.subarray(i)); break; }        // início dos dados da imagem: copia o resto
    const tam = buf.readUInt16BE(i + 2);
    if (tam < 2 || i + 2 + tam > buf.length) throw new Erro(400, 'Arquivo de foto inválido.');
    const ehMetadado = (marca >= 0xE1 && marca <= 0xEF && marca !== 0xE2) || marca === 0xFE; // APP1..APP15 (menos o perfil de cor ICC) e comentários
    if (!ehMetadado) partes.push(buf.subarray(i, i + 2 + tam));
    i += 2 + tam;
  }
  if (partes.length < 2) throw new Erro(400, 'Arquivo de foto inválido.');
  return Buffer.concat(partes);
}
const arquivoFoto = (id, tipo) => path.join(FOTOS_DIR, `${id}${tipo === 'mini' ? '-mini' : ''}.jpg`);

/* ================= Utilidades HTTP ================= */
class Erro extends Error { constructor(status, msg) { super(msg); this.status = status; } }
function json(res, status, corpo) {
  const txt = JSON.stringify(corpo);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(txt);
}
function lerCorpo(req, limite = 5 * 1024 * 1024) {
  return new Promise((ok, falha) => {
    let tam = 0; const partes = [];
    req.on('data', c => { tam += c.length; if (tam > limite) { falha(new Erro(413, 'Envio grande demais.')); req.destroy(); } else partes.push(c); });
    req.on('end', () => { if (!partes.length) return ok({}); try { ok(JSON.parse(Buffer.concat(partes).toString('utf8'))); } catch { falha(new Erro(400, 'JSON inválido.')); } });
    req.on('error', falha);
  });
}
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
function servirArquivo(res, arquivo, cache) {
  fs.stat(arquivo, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(arquivo)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': cache });
    fs.createReadStream(arquivo).pipe(res);
  });
}

/* ================= Posts ================= */
const SELECT_POST = `SELECT p.id, p.lat, p.lng, p.aproximado, p.bairro, p.regiao, p.legenda, p.criado_em, p.oculto,
    u.apelido AS autor, p.usuario_id,
    (SELECT COUNT(*) FROM curtidas c WHERE c.post_id = p.id) AS curtidas,
    (SELECT COUNT(*) FROM denuncias d WHERE d.post_id = p.id) AS denuncias,
    EXISTS(SELECT 1 FROM curtidas c WHERE c.post_id = p.id AND c.usuario_id = :eu) AS curti
  FROM posts p JOIN usuarios u ON u.id = p.usuario_id`;
function formatar(p, eu) {
  const out = {
    id: p.id, lat: p.lat, lng: p.lng, aproximado: !!p.aproximado, bairro: p.bairro, regiao: p.regiao, legenda: p.legenda,
    criadoEm: p.criado_em, autor: p.autor, curtidas: p.curtidas, curti: !!p.curti, meu: !!eu && eu.id === p.usuario_id,
    foto: `/fotos/${p.id}.jpg`, mini: `/fotos/${p.id}-mini.jpg`,
  };
  if (eu && eu.admin) { out.denuncias = p.denuncias; out.oculto = !!p.oculto; }
  return out;
}
const PERIODOS = { '24h': 864e5, '7d': 7 * 864e5, '30d': 30 * 864e5, tudo: Infinity };

function listarPosts(q, eu) {
  const cond = ['p.oculto = 0'], par = { eu: eu ? eu.id : '' };
  const periodo = PERIODOS[q.periodo] ?? PERIODOS['7d'];
  if (periodo !== Infinity) { cond.push('p.criado_em >= :desde'); par.desde = agora() - periodo; }
  if (q.bairro) { cond.push('p.bairro = :bairro'); par.bairro = String(q.bairro); }
  if (q.regiao) { cond.push('p.regiao = :regiao'); par.regiao = String(q.regiao); }
  if (q.autor) { cond.push('u.apelido = :autor'); par.autor = String(q.autor); }
  if (q.antes) { cond.push('p.criado_em < :antes'); par.antes = Number(q.antes); }
  const limite = Math.min(Math.max(Number(q.limite) || 30, 1), q.mapa ? 500 : 60);
  const perto = q.ordem === 'perto' && Number.isFinite(Number(q.lat)) && Number.isFinite(Number(q.lng));
  // Ordenar por distância: pega os mais recentes do período e ordena em memória (volume de uma cidade cabe tranquilo).
  const linhas = sql.prepare(`${SELECT_POST} WHERE ${cond.join(' AND ')} ORDER BY p.criado_em DESC LIMIT ${perto ? 2000 : limite}`).all(par);
  let posts = linhas.map(p => formatar(p, eu));
  if (perto) {
    const ref = { lat: Number(q.lat), lng: Number(q.lng) };
    posts.forEach(p => { p.distanciaKm = Math.round(geo.distanciaKm(ref, p) * 10) / 10; });
    posts.sort((a, b) => a.distanciaKm - b.distanciaKm || b.criadoEm - a.criadoEm);
    posts = posts.slice(0, limite);
  }
  return posts;
}
function buscarPost(id, eu, incluirOculto = false) {
  const p = sql.prepare(`${SELECT_POST} WHERE p.id = :id`).get({ id, eu: eu ? eu.id : '' });
  if (!p || (p.oculto && !incluirOculto)) throw new Erro(404, 'Post não encontrado.');
  return p;
}

function criarPost(corpo, eu) {
  const lat = Number(corpo.lat), lng = Number(corpo.lng), precisao = Number(corpo.precisao), lidoEm = Number(corpo.localizacaoEm);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Erro(400, 'Não recebemos a sua localização. Permita o acesso ao GPS e tente de novo.');
  if (!Number.isFinite(lidoEm) || Math.abs(agora() - lidoEm) > FOTO_MAX_IDADE_MS) throw new Erro(400, 'A localização está desatualizada. Atualize o GPS e poste de novo.');
  if (!Number.isFinite(precisao) || precisao > PRECISAO_MAX_M) throw new Erro(400, 'O sinal de GPS está fraco demais para confirmar onde você está. Tente ao ar livre.');
  const local = geo.localizar({ lat, lng });
  if (!local.dentro) throw new Erro(403, 'Você precisa estar em Florianópolis para postar.');
  const legenda = String(corpo.legenda || '').trim().slice(0, 280);
  const aproximado = !!corpo.aproximado;
  const desde = agora() - 864e5;
  const n = sql.prepare('SELECT COUNT(*) AS n FROM posts WHERE usuario_id = ? AND criado_em >= ?').get(eu.id, desde).n;
  if (n >= POSTS_POR_DIA) throw new Erro(429, `Limite de ${POSTS_POR_DIA} fotos por dia atingido.`);
  const foto = jpegLimpo(corpo.foto, FOTO_MAX_BYTES);
  const mini = jpegLimpo(corpo.mini, MINI_MAX_BYTES);
  const id = uid();
  fs.writeFileSync(arquivoFoto(id), foto);
  fs.writeFileSync(arquivoFoto(id, 'mini'), mini);
  // Guarda só a posição que será mostrada: se a pessoa pediu "aproximada", o ponto exato nunca é salvo.
  const latG = aproximado ? geo.aproximar(lat) : Math.round(lat * 1e5) / 1e5;
  const lngG = aproximado ? geo.aproximar(lng) : Math.round(lng * 1e5) / 1e5;
  sql.prepare(`INSERT INTO posts (id, usuario_id, lat, lng, aproximado, bairro, regiao, legenda, criado_em) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, eu.id, latG, lngG, aproximado ? 1 : 0, local.bairro, local.regiao, legenda, agora());
  return formatar(buscarPost(id, eu), eu);
}
function apagarPost(id) {
  sql.prepare('DELETE FROM posts WHERE id = ?').run(id);
  for (const t of ['foto', 'mini']) fs.rm(arquivoFoto(id, t), { force: true }, () => {});
}

/* ================= Rotas ================= */
const exigirLogin = eu => { if (!eu) throw new Erro(401, 'Entre na sua conta para continuar.'); return eu; };
const exigirAdmin = eu => { if (!eu || !eu.admin) throw new Erro(403, 'Somente administradores.'); return eu; };
const APELIDO_RE = /^[\p{L}\p{N}_.]{3,24}$/u;

async function api(req, res, url) {
  const eu = usuarioDaRequisicao(req);
  const rota = `${req.method} ${url.pathname}`;
  const q = Object.fromEntries(url.searchParams);
  let m;

  if (rota === 'GET /api/health') return json(res, 200, { ok: true });

  if (rota === 'POST /api/cadastro' || rota === 'POST /api/login') {
    if (limitar('auth:' + ipDe(req), 20, 15 * 6e4)) throw new Erro(429, 'Muitas tentativas. Espere alguns minutos.');
    const { apelido = '', senha = '' } = await lerCorpo(req, 10e3);
    const ap = String(apelido).trim(), sn = String(senha);
    if (rota === 'POST /api/cadastro') {
      if (!APELIDO_RE.test(ap)) throw new Erro(400, 'O apelido deve ter de 3 a 24 letras, números, ponto ou _.');
      if (sn.length < 6) throw new Erro(400, 'A senha deve ter pelo menos 6 caracteres.');
      if (sql.prepare('SELECT 1 FROM usuarios WHERE apelido = ?').get(ap)) throw new Erro(409, 'Esse apelido já está em uso.');
      const id = uid();
      sql.prepare('INSERT INTO usuarios (id, apelido, hash, criado_em) VALUES (?,?,?,?)').run(id, ap, hashSenha(sn), agora());
      return json(res, 201, { token: novaSessao(id), usuario: { apelido: ap, admin: false } });
    }
    const u = sql.prepare('SELECT * FROM usuarios WHERE apelido = ?').get(ap);
    if (!u || !conferirSenha(sn, u.hash)) throw new Erro(401, 'Apelido ou senha incorretos.');
    return json(res, 200, { token: novaSessao(u.id), usuario: { apelido: u.apelido, admin: !!u.admin } });
  }
  if (rota === 'POST /api/sair') {
    const m2 = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (m2) sql.prepare('DELETE FROM sessoes WHERE token = ?').run(m2[1]);
    return json(res, 200, { ok: true });
  }
  if (rota === 'GET /api/eu') {
    if (!eu) return json(res, 200, { usuario: null });
    const st = sql.prepare(`SELECT COUNT(*) AS posts, COALESCE(SUM((SELECT COUNT(*) FROM curtidas c WHERE c.post_id = p.id)),0) AS curtidas
                            FROM posts p WHERE p.usuario_id = ?`).get(eu.id);
    return json(res, 200, { usuario: { apelido: eu.apelido, admin: !!eu.admin, posts: st.posts, curtidas: st.curtidas } });
  }
  if (rota === 'DELETE /api/eu') { // apagar a conta e tudo o que a pessoa postou
    exigirLogin(eu);
    const { senha = '' } = await lerCorpo(req, 10e3);
    const u = sql.prepare('SELECT hash FROM usuarios WHERE id = ?').get(eu.id);
    if (!conferirSenha(String(senha), u.hash)) throw new Erro(401, 'Senha incorreta.');
    for (const p of sql.prepare('SELECT id FROM posts WHERE usuario_id = ?').all(eu.id)) apagarPost(p.id);
    sql.prepare('DELETE FROM usuarios WHERE id = ?').run(eu.id);
    return json(res, 200, { ok: true });
  }

  if (rota === 'GET /api/bairros') {
    const cont = Object.fromEntries(sql.prepare('SELECT bairro, COUNT(*) AS n FROM posts WHERE oculto = 0 AND criado_em >= ? GROUP BY bairro').all(agora() - 864e5).map(r => [r.bairro, r.n]));
    return json(res, 200, { bairros: geo.BAIRROS.map(b => ({ ...b, ultimas24h: cont[b.nome] || 0 })), centro: geo.CENTRO });
  }
  if (rota === 'GET /api/local') return json(res, 200, geo.localizar({ lat: q.lat, lng: q.lng }));

  if (rota === 'GET /api/posts') return json(res, 200, { posts: listarPosts(q, eu) });
  if (rota === 'POST /api/posts') {
    exigirLogin(eu);
    if (limitar('post:' + eu.id, 10, 6e4)) throw new Erro(429, 'Calma! Espere um pouco antes de postar de novo.');
    const corpo = await lerCorpo(req, 6 * 1024 * 1024);
    return json(res, 201, { post: criarPost(corpo, eu) });
  }
  if ((m = /^GET \/api\/posts\/([\w-]+)$/.exec(rota))) return json(res, 200, { post: formatar(buscarPost(m[1], eu, eu?.admin), eu) });
  if ((m = /^DELETE \/api\/posts\/([\w-]+)$/.exec(rota))) {
    exigirLogin(eu);
    const p = buscarPost(m[1], eu, true);
    if (p.usuario_id !== eu.id && !eu.admin) throw new Erro(403, 'Você só pode apagar as suas fotos.');
    apagarPost(p.id);
    return json(res, 200, { ok: true });
  }
  if ((m = /^POST \/api\/posts\/([\w-]+)\/curtir$/.exec(rota))) {
    exigirLogin(eu);
    const p = buscarPost(m[1], eu);
    if (p.curti) sql.prepare('DELETE FROM curtidas WHERE post_id = ? AND usuario_id = ?').run(p.id, eu.id);
    else sql.prepare('INSERT OR IGNORE INTO curtidas (post_id, usuario_id) VALUES (?,?)').run(p.id, eu.id);
    return json(res, 200, { post: formatar(buscarPost(p.id, eu), eu) });
  }
  if ((m = /^POST \/api\/posts\/([\w-]+)\/denunciar$/.exec(rota))) {
    exigirLogin(eu);
    const p = buscarPost(m[1], eu);
    if (p.usuario_id === eu.id) throw new Erro(400, 'Você não pode denunciar a sua própria foto.');
    const { motivo = '' } = await lerCorpo(req, 10e3);
    const mot = String(motivo).trim().slice(0, 200);
    if (!mot) throw new Erro(400, 'Conte o motivo da denúncia.');
    sql.prepare('INSERT OR IGNORE INTO denuncias (post_id, usuario_id, motivo, criado_em) VALUES (?,?,?,?)').run(p.id, eu.id, mot, agora());
    const n = sql.prepare('SELECT COUNT(*) AS n FROM denuncias WHERE post_id = ?').get(p.id).n;
    if (n >= OCULTAR_COM) sql.prepare('UPDATE posts SET oculto = 1 WHERE id = ?').run(p.id);
    return json(res, 200, { ok: true });
  }

  // Moderação
  if (rota === 'GET /api/moderacao') {
    exigirAdmin(eu);
    const posts = sql.prepare(`${SELECT_POST} WHERE p.oculto = 1 OR EXISTS(SELECT 1 FROM denuncias d WHERE d.post_id = p.id) ORDER BY p.oculto DESC, p.criado_em DESC LIMIT 200`).all({ eu: eu.id })
      // fotos ocultas não são servidas em /fotos, então a miniatura vai embutida para quem modera
      .map(p => ({ ...formatar(p, eu), motivos: sql.prepare('SELECT motivo FROM denuncias WHERE post_id = ?').all(p.id).map(r => r.motivo),
        miniDados: p.oculto ? 'data:image/jpeg;base64,' + fs.readFileSync(arquivoFoto(p.id, 'mini')).toString('base64') : undefined }));
    return json(res, 200, { posts });
  }
  if ((m = /^POST \/api\/moderacao\/([\w-]+)\/liberar$/.exec(rota))) {
    exigirAdmin(eu);
    buscarPost(m[1], eu, true);
    sql.prepare('UPDATE posts SET oculto = 0 WHERE id = ?').run(m[1]);
    sql.prepare('DELETE FROM denuncias WHERE post_id = ?').run(m[1]);
    return json(res, 200, { ok: true });
  }

  throw new Erro(404, 'Rota não encontrada.');
}

const SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(self), camera=(self)',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https://*.tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};

const servidor = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEGURANCA)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    let m;
    if (req.method === 'GET' && (m = /^\/fotos\/([\w-]+?)(-mini)?\.jpg$/.exec(url.pathname))) {
      const p = sql.prepare('SELECT oculto FROM posts WHERE id = ?').get(m[1]);
      if (!p || p.oculto) { res.writeHead(404); return res.end(); }
      return servirArquivo(res, arquivoFoto(m[1], m[2] ? 'mini' : 'foto'), 'public, max-age=86400');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Erro(405, 'Método não permitido.');
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const arq = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!arq.startsWith(PUBLIC_DIR + path.sep)) throw new Erro(404, 'Não encontrado');
    // Página do app para qualquer rota sem extensão (ex.: /p/abc → abre o post)
    const destino = path.extname(arq) ? arq : path.join(PUBLIC_DIR, 'index.html');
    return servirArquivo(res, destino, /\/vendor\//.test(rel) ? 'public, max-age=604800' : 'no-cache');
  } catch (e) {
    if (!(e instanceof Erro)) console.error(e);
    if (!res.headersSent) json(res, e.status || 500, { erro: e instanceof Erro ? e.message : 'Erro interno.' });
  }
});

servidor.listen(PORT, () => console.log(`Floripa Agora rodando em http://localhost:${PORT}`));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { servidor.close(); sql.close(); process.exit(0); });
