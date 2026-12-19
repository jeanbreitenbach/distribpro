/* Floripa Agora — interface */
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CENTRO = [-27.60, -48.50];

const estado = {
  token: localStorage.getItem('token') || '',
  usuario: null,
  pos: null,          // { lat, lng, precisao, em }
  local: null,        // { dentro, bairro, regiao }
  ordem: 'recentes',
  feed: [],
  tela: 'feed',
};

/* ---------------- API ---------------- */
async function api(metodo, url, corpo) {
  const r = await fetch(url, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', ...(estado.token ? { Authorization: 'Bearer ' + estado.token } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  const dados = await r.json().catch(() => ({}));
  if (r.status === 401 && estado.token && !url.startsWith('/api/login')) { sairLocal(); }
  if (!r.ok) throw new Error(dados.erro || 'Algo deu errado. Tente de novo.');
  return dados;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2800);
}

function tempo(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) { const d = Math.floor(s / 86400); return `há ${d} dia${d > 1 ? 's' : ''}`; }
  return new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
}

/* ---------------- Localização ---------------- */
let vigia = null;
function iniciarGPS() {
  if (!('geolocation' in navigator)) { mostrarLocal('GPS indisponível', true); return; }
  if (vigia !== null) navigator.geolocation.clearWatch(vigia);
  vigia = navigator.geolocation.watchPosition(async p => {
    const novo = { lat: p.coords.latitude, lng: p.coords.longitude, precisao: p.coords.accuracy, em: Date.now() };
    const mudou = !estado.pos || Math.abs(novo.lat - estado.pos.lat) + Math.abs(novo.lng - estado.pos.lng) > 0.0015;
    estado.pos = novo;
    if (mudou || !estado.local) {
      try { estado.local = await api('GET', `/api/local?lat=${novo.lat}&lng=${novo.lng}`); } catch { /* sem rede */ }
    }
    atualizarLocal();
  }, e => {
    estado.pos = null;
    mostrarLocal(e.code === 1 ? 'Permita a localização' : 'Sem sinal de GPS', true);
    atualizarAvisoPostar(e.code === 1
      ? 'Para postar, permita o acesso à localização nas configurações do navegador.'
      : 'Não conseguimos ler o GPS. Tente ao ar livre.');
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
}
function mostrarLocal(txt, ruim) { $('#txtLocal').textContent = txt; $('#chipLocal').classList.toggle('fora', !!ruim); }
function atualizarLocal() {
  const l = estado.local;
  if (!l) return mostrarLocal('Localizando…');
  mostrarLocal(l.dentro ? l.bairro : 'Fora de Florianópolis', !l.dentro);
  atualizarAvisoPostar();
  if (meuPino) meuPino.setLatLng([estado.pos.lat, estado.pos.lng]);
}

/* ---------------- Navegação ---------------- */
function irPara(tela) {
  estado.tela = tela;
  document.querySelectorAll('.tela').forEach(t => t.classList.toggle('ativa', t.id === 'tela-' + tela));
  document.querySelectorAll('.abas [data-tela]').forEach(b => b.classList.toggle('on', b.dataset.tela === tela));
  if (tela === 'mapa') abrirMapa();
  if (tela === 'perfil') carregarPerfil();
  if (tela === 'feed') carregarFeed();
}
document.querySelectorAll('.abas [data-tela]').forEach(b => b.addEventListener('click', () => irPara(b.dataset.tela)));
document.querySelectorAll('[data-fechar]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
$('#chipLocal').addEventListener('click', () => { estado.local = null; mostrarLocal('Localizando…'); iniciarGPS(); });

/* ---------------- Feed ---------------- */
function paramsFeed(extra = {}) {
  const p = new URLSearchParams({ periodo: $('#fPeriodo').value, ordem: estado.ordem, ...extra });
  const b = $('#fBairro').value;
  if (b.startsWith('r:')) p.set('regiao', b.slice(2)); else if (b) p.set('bairro', b);
  if (estado.ordem === 'perto' && estado.pos) { p.set('lat', estado.pos.lat); p.set('lng', estado.pos.lng); }
  return p;
}
function cartao(p) {
  return `<article class="card" data-id="${esc(p.id)}">
    <button class="foto" data-abrir="${esc(p.id)}" aria-label="Abrir foto de ${esc(p.bairro)}"><img src="${esc(p.mini)}" alt="Foto em ${esc(p.bairro)}" loading="lazy"></button>
    <div class="info">
      <div class="linha">
        <div><span class="bairro">📍 ${esc(p.bairro)}</span>
          <div class="meta">@${esc(p.autor)} · ${tempo(p.criadoEm)}${p.distanciaKm != null ? ` · ${String(p.distanciaKm).replace('.', ',')} km` : ''}</div></div>
        <button class="curtir${p.curti ? ' on' : ''}" data-curtir="${esc(p.id)}" aria-label="Curtir">${p.curti ? '♥' : '♡'} ${p.curtidas}</button>
      </div>
      ${p.legenda ? `<p class="legenda">${esc(p.legenda)}</p>` : ''}
    </div>
  </article>`;
}
async function carregarFeed(mais = false) {
  const el = $('#feed');
  if (estado.ordem === 'perto' && !estado.pos) {
    el.innerHTML = `<div class="vazio"><b>📍</b>Permita a localização para ver as fotos perto de você.</div>`;
    $('#maisFeed').hidden = true; return;
  }
  const extra = mais && estado.feed.length ? { antes: estado.feed[estado.feed.length - 1].criadoEm } : {};
  try {
    const { posts } = await api('GET', '/api/posts?' + paramsFeed(extra));
    estado.feed = mais ? estado.feed.concat(posts) : posts;
    el.innerHTML = estado.feed.length ? estado.feed.map(cartao).join('')
      : `<div class="vazio"><b>🌊</b>Nenhuma foto por aqui ainda.<br>Seja a primeira pessoa a postar!</div>`;
    $('#maisFeed').hidden = estado.ordem === 'perto' || posts.length < 30;
  } catch (e) { el.innerHTML = `<div class="vazio"><b>⚠️</b>${esc(e.message)}</div>`; }
}
document.querySelectorAll('[data-ordem]').forEach(b => b.addEventListener('click', () => {
  estado.ordem = b.dataset.ordem;
  document.querySelectorAll('[data-ordem]').forEach(x => x.classList.toggle('on', x === b));
  carregarFeed();
}));
$('#fPeriodo').addEventListener('change', () => carregarFeed());
$('#fBairro').addEventListener('change', () => carregarFeed());
$('#maisFeed').addEventListener('click', () => carregarFeed(true));

// Cliques em fotos e curtidas (em qualquer lista)
document.addEventListener('click', async e => {
  const abrir = e.target.closest('[data-abrir]');
  if (abrir) return abrirPost(abrir.dataset.abrir);
  const curtir = e.target.closest('[data-curtir]');
  if (curtir) {
    if (!estado.usuario) return pedirLogin('Entre para curtir fotos.');
    try {
      const { post } = await api('POST', `/api/posts/${curtir.dataset.curtir}/curtir`);
      document.querySelectorAll(`[data-curtir="${CSS.escape(post.id)}"]`).forEach(b => {
        b.classList.toggle('on', post.curti); b.textContent = `${post.curti ? '♥' : '♡'} ${post.curtidas}`;
      });
      const i = estado.feed.findIndex(p => p.id === post.id); if (i >= 0) estado.feed[i] = { ...estado.feed[i], ...post, distanciaKm: estado.feed[i].distanciaKm };
    } catch (err) { toast(err.message); }
  }
});

async function carregarBairros() {
  try {
    const { bairros } = await api('GET', '/api/bairros');
    const regioes = [...new Set(bairros.map(b => b.regiao))];
    $('#fBairro').innerHTML = '<option value="">Toda Floripa</option>' + regioes.map(r =>
      `<optgroup label="${esc(r)}"><option value="r:${esc(r)}">${esc(r)} (todos)</option>` +
      bairros.filter(b => b.regiao === r).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
        .map(b => `<option value="${esc(b.nome)}">${esc(b.nome)}${b.ultimas24h ? ` · ${b.ultimas24h} hoje` : ''}</option>`).join('') + '</optgroup>').join('');
  } catch { /* mantém só "Toda Floripa" */ }
}

/* ---------------- Mapa ---------------- */
let mapa = null, camada = null, meuPino = null;
const tiles = () => L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
async function abrirMapa() {
  if (!mapa) {
    mapa = L.map('mapa', { zoomControl: false }).setView(CENTRO, 11);
    L.control.zoom({ position: 'bottomright' }).addTo(mapa);
    tiles().addTo(mapa);
    camada = L.layerGroup().addTo(mapa);
    $('#mPeriodo').addEventListener('change', carregarMapa);
  }
  setTimeout(() => mapa.invalidateSize(), 50);
  if (estado.pos && !meuPino) meuPino = L.marker([estado.pos.lat, estado.pos.lng], { icon: L.divIcon({ className: '', html: '<div class="eu-pino"></div>', iconSize: [16, 16] }), interactive: false, zIndexOffset: 1000 }).addTo(mapa);
  carregarMapa();
}
async function carregarMapa() {
  try {
    const { posts } = await api('GET', `/api/posts?mapa=1&limite=500&periodo=${$('#mPeriodo').value}`);
    camada.clearLayers();
    for (const p of posts) {
      const icone = L.divIcon({ className: '', html: `<div class="pino"><img src="${esc(p.mini)}" alt=""></div>`, iconSize: [44, 44], iconAnchor: [22, 22] });
      L.marker([p.lat, p.lng], { icon: icone, title: p.bairro }).on('click', () => abrirPost(p.id)).addTo(camada);
    }
    if (!posts.length) toast('Nenhuma foto nesse período.');
  } catch (e) { toast(e.message); }
}

/* ---------------- Ver post ---------------- */
let miniMapa = null;
async function abrirPost(id, empurrar = true) {
  const dlg = $('#dlgPost');
  try {
    const { post: p } = await api('GET', '/api/posts/' + encodeURIComponent(id));
    $('#postTitulo').textContent = '📍 ' + p.bairro;
    $('#postCorpo').innerHTML = `
      <img class="foto-grande" src="${esc(p.foto)}" alt="Foto em ${esc(p.bairro)}">
      <div class="linha">
        <div class="meta">@${esc(p.autor)} · ${tempo(p.criadoEm)} · ${new Date(p.criadoEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</div>
        <button class="curtir${p.curti ? ' on' : ''}" data-curtir="${esc(p.id)}">${p.curti ? '♥' : '♡'} ${p.curtidas}</button>
      </div>
      ${p.legenda ? `<p class="legenda">${esc(p.legenda)}</p>` : ''}
      <div class="mini-mapa" id="miniMapa"></div>
      <div class="meta">${p.aproximado ? 'Localização aproximada (~400 m).' : 'Localização exata de onde a foto foi postada.'}</div>
      <div class="acoes">
        <button class="btn sec pequeno" data-acao="compartilhar">Compartilhar</button>
        ${p.meu || estado.usuario?.admin ? '<button class="btn perigo pequeno" data-acao="apagar">Apagar</button>' : ''}
        ${!p.meu ? '<button class="btn perigo pequeno" data-acao="denunciar">Denunciar</button>' : ''}
      </div>`;
    $('#postCorpo').onclick = e => {
      const a = e.target.closest('[data-acao]')?.dataset.acao;
      if (a === 'compartilhar') compartilhar(p);
      if (a === 'apagar') apagar(p);
      if (a === 'denunciar') denunciar(p);
    };
    if (!dlg.open) dlg.showModal();
    if (empurrar && location.pathname !== '/p/' + p.id) history.pushState({ post: p.id }, '', '/p/' + p.id);
    requestAnimationFrame(() => {
      if (miniMapa) miniMapa.remove();
      miniMapa = L.map('miniMapa', { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false })
        .setView([p.lat, p.lng], p.aproximado ? 14 : 15);
      tiles().addTo(miniMapa);
      if (p.aproximado) L.circle([p.lat, p.lng], { radius: 400, color: '#0b7a75' }).addTo(miniMapa);
      else L.circleMarker([p.lat, p.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#0b7a75', fillOpacity: 1 }).addTo(miniMapa);
    });
  } catch (e) { toast(e.message); if (location.pathname.startsWith('/p/')) history.replaceState(null, '', '/'); }
}
$('#dlgPost').addEventListener('close', () => { if (location.pathname.startsWith('/p/')) history.pushState(null, '', '/'); });
window.addEventListener('popstate', () => {
  const m = /^\/p\/([\w-]+)$/.exec(location.pathname);
  if (m) abrirPost(m[1], false); else if ($('#dlgPost').open) $('#dlgPost').close();
});
async function compartilhar(p) {
  const url = location.origin + '/p/' + p.id;
  try {
    if (navigator.share) await navigator.share({ title: 'Floripa Agora — ' + p.bairro, text: p.legenda || `Agora em ${p.bairro}`, url });
    else { await navigator.clipboard.writeText(url); toast('Link copiado!'); }
  } catch { /* cancelado */ }
}
async function apagar(p) {
  if (!confirm('Apagar esta foto? Não dá para desfazer.')) return;
  try { await api('DELETE', '/api/posts/' + p.id); $('#dlgPost').close(); toast('Foto apagada.'); recarregarTela(); }
  catch (e) { toast(e.message); }
}
async function denunciar(p) {
  if (!estado.usuario) return pedirLogin('Entre para denunciar.');
  const motivo = prompt('Por que essa foto deve ser removida? (ex.: conteúdo impróprio, expõe alguém, não é em Floripa)');
  if (!motivo || !motivo.trim()) return;
  try { await api('POST', `/api/posts/${p.id}/denunciar`, { motivo }); toast('Obrigado! A denúncia foi registrada.'); }
  catch (e) { toast(e.message); }
}
function recarregarTela() { irPara(estado.tela); }

/* ---------------- Postar ---------------- */
let fotoPronta = null; // { foto, mini, url }
function atualizarAvisoPostar(msgErro) {
  const av = $('#postLocal'); if (!av) return;
  const l = estado.local;
  let ok = false;
  if (msgErro) { av.className = 'aviso ruim'; av.textContent = '📍 ' + msgErro; }
  else if (!estado.pos || !l) { av.className = 'aviso'; av.textContent = '📍 Confirmando sua localização…'; }
  else if (!l.dentro) { av.className = 'aviso ruim'; av.textContent = '📍 Você está fora de Florianópolis. Só dá para postar de dentro da cidade.'; }
  else if (estado.pos.precisao > 1000) { av.className = 'aviso ruim'; av.textContent = `📍 GPS impreciso (±${Math.round(estado.pos.precisao)} m). Tente ao ar livre.`; }
  else { ok = true; av.className = 'aviso ok'; av.textContent = `📍 Você está em ${l.bairro} (±${Math.round(estado.pos.precisao)} m)`; }
  $('#btnPublicar').disabled = !(ok && fotoPronta);
}
$('#btnPostar').addEventListener('click', () => {
  if (!estado.usuario) return pedirLogin('Entre para postar fotos.');
  limparPostar();
  if (!estado.pos) iniciarGPS();
  atualizarAvisoPostar();
  $('#dlgPostar').showModal();
});
function limparPostar() {
  if (fotoPronta) URL.revokeObjectURL(fotoPronta.url);
  fotoPronta = null; $('#arqFoto').value = ''; $('#legenda').value = ''; $('#aproximado').checked = false;
  $('#previa').hidden = true; $('#previa').removeAttribute('src'); $('#areaFoto').classList.remove('tem-foto'); $('#erroPostar').textContent = '';
}
/** Reduz a foto e regrava em JPEG. Isso também remove os metadados (EXIF) do arquivo original. */
async function redimensionar(arquivo, lado, qualidade) {
  let img;
  try { img = await createImageBitmap(arquivo, { imageOrientation: 'from-image' }); }
  catch {
    img = await new Promise((ok, falha) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => falha(new Error('Não foi possível ler essa imagem.')); i.src = URL.createObjectURL(arquivo); });
  }
  const w = img.width, h = img.height, f = Math.min(1, lado / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * f); c.height = Math.round(h * f);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', qualidade);
}
$('#arqFoto').addEventListener('change', async e => {
  const arq = e.target.files[0]; if (!arq) return;
  $('#erroPostar').textContent = '';
  if (!arq.type.startsWith('image/')) { $('#erroPostar').textContent = 'Escolha uma imagem.'; return; }
  // A ideia é mostrar o lugar agora: fotos antigas da galeria não valem.
  if (Date.now() - arq.lastModified > 60 * 60 * 1000) { $('#erroPostar').textContent = 'Essa foto é antiga. Tire uma foto agora, no lugar onde você está.'; e.target.value = ''; return; }
  try {
    $('#txtFoto').textContent = 'Preparando a foto…';
    const [foto, mini] = await Promise.all([redimensionar(arq, 1600, 0.82), redimensionar(arq, 480, 0.72)]);
    if (fotoPronta) URL.revokeObjectURL(fotoPronta.url);
    fotoPronta = { foto, mini, url: URL.createObjectURL(arq) };
    $('#previa').src = foto; $('#previa').hidden = false; $('#areaFoto').classList.add('tem-foto');
  } catch (err) { $('#erroPostar').textContent = err.message; }
  finally { $('#txtFoto').textContent = '📷 Toque para tirar a foto'; atualizarAvisoPostar(); }
});
$('#formPostar').addEventListener('submit', async e => {
  e.preventDefault();
  if (!fotoPronta || !estado.pos) return;
  const btn = $('#btnPublicar'); btn.disabled = true; btn.textContent = 'Publicando…'; $('#erroPostar').textContent = '';
  try {
    const { post } = await api('POST', '/api/posts', {
      foto: fotoPronta.foto, mini: fotoPronta.mini, legenda: $('#legenda').value,
      lat: estado.pos.lat, lng: estado.pos.lng, precisao: estado.pos.precisao, localizacaoEm: estado.pos.em,
      aproximado: $('#aproximado').checked,
    });
    $('#dlgPostar').close(); limparPostar();
    toast(`Foto publicada em ${post.bairro}! 🎉`);
    estado.ordem = 'recentes'; document.querySelectorAll('[data-ordem]').forEach(x => x.classList.toggle('on', x.dataset.ordem === 'recentes'));
    irPara('feed');
  } catch (err) { $('#erroPostar').textContent = err.message; }
  finally { btn.textContent = 'Publicar'; atualizarAvisoPostar(); }
});

/* ---------------- Conta ---------------- */
let modoCadastro = false;
function pedirLogin(msg) {
  $('#entrarSub').textContent = msg || 'Entre para postar e curtir fotos.';
  $('#erroEntrar').textContent = ''; definirModo(false); $('#dlgEntrar').showModal(); $('#apelido').focus();
}
function definirModo(cad) {
  modoCadastro = cad;
  $('#entrarTitulo').textContent = cad ? 'Criar conta' : 'Entrar';
  $('#btnEntrar').textContent = cad ? 'Criar conta' : 'Entrar';
  $('#trocaModo').textContent = cad ? 'Já tem conta? Entrar' : 'Não tem conta? Criar agora';
  $('#senha').autocomplete = cad ? 'new-password' : 'current-password';
}
$('#trocaModo').addEventListener('click', () => definirModo(!modoCadastro));
$('#formEntrar').addEventListener('submit', async e => {
  e.preventDefault();
  $('#erroEntrar').textContent = '';
  try {
    const r = await api('POST', modoCadastro ? '/api/cadastro' : '/api/login', { apelido: $('#apelido').value.trim(), senha: $('#senha').value });
    estado.token = r.token; localStorage.setItem('token', r.token);
    await carregarUsuario();
    $('#dlgEntrar').close(); $('#senha').value = '';
    toast(`Olá, @${estado.usuario.apelido}!`);
    recarregarTela();
  } catch (err) { $('#erroEntrar').textContent = err.message; }
});
async function carregarUsuario() {
  if (!estado.token) { estado.usuario = null; return; }
  try { estado.usuario = (await api('GET', '/api/eu')).usuario; if (!estado.usuario) sairLocal(); } catch { /* offline */ }
}
function sairLocal() { estado.token = ''; estado.usuario = null; localStorage.removeItem('token'); }

async function carregarPerfil() {
  const el = $('#perfil');
  await carregarUsuario();
  const u = estado.usuario;
  if (!u) {
    el.innerHTML = `<div class="painel"><h2>Floripa Agora</h2>
      <p class="sub">Veja o que está acontecendo em cada canto da Ilha e do Continente, em fotos postadas por quem está lá agora.</p>
      <p class="sub">Para postar, você precisa estar em Florianópolis e permitir a localização.</p>
      <div class="acoes" style="margin-top:12px"><button class="btn" data-acao="entrar">Entrar ou criar conta</button></div></div>`;
    el.onclick = e => { if (e.target.closest('[data-acao="entrar"]')) pedirLogin(); };
    return;
  }
  const { posts } = await api('GET', `/api/posts?autor=${encodeURIComponent(u.apelido)}&periodo=tudo&limite=60`);
  el.innerHTML = `<div class="painel">
      <h2>@${esc(u.apelido)}${u.admin ? ' <small class="meta">(moderação)</small>' : ''}</h2>
      <div class="numeros"><div><b>${u.posts}</b><span class="meta">fotos</span></div><div><b>${u.curtidas}</b><span class="meta">curtidas</span></div></div>
      <div class="grade">${posts.map(p => `<button data-abrir="${esc(p.id)}" aria-label="${esc(p.bairro)}"><img src="${esc(p.mini)}" alt="" loading="lazy"></button>`).join('')}</div>
      ${posts.length ? '' : '<p class="sub">Você ainda não postou. Toque no 📷 para começar.</p>'}
    </div>
    ${u.admin ? '<div class="painel" id="moderacao"><h2>Moderação</h2><p class="sub">Carregando…</p></div>' : ''}
    <div class="painel acoes">
      <button class="btn sec" data-acao="sair">Sair</button>
      <button class="btn perigo" data-acao="apagar-conta">Apagar minha conta</button>
    </div>`;
  el.onclick = async e => {
    const a = e.target.closest('[data-acao]'); if (!a) return;
    if (a.dataset.acao === 'sair') { await api('POST', '/api/sair').catch(() => {}); sairLocal(); carregarPerfil(); toast('Até logo!'); }
    if (a.dataset.acao === 'apagar-conta') {
      const senha = prompt('Isso apaga a sua conta e TODAS as suas fotos. Digite sua senha para confirmar:');
      if (!senha) return;
      try { await api('DELETE', '/api/eu', { senha }); sairLocal(); carregarPerfil(); toast('Conta apagada.'); } catch (err) { toast(err.message); }
    }
    if (a.dataset.acao === 'liberar') { await api('POST', `/api/moderacao/${a.dataset.id}/liberar`).catch(err => toast(err.message)); carregarModeracao(); }
    if (a.dataset.acao === 'remover') {
      if (!confirm('Apagar esta foto definitivamente?')) return;
      await api('DELETE', `/api/posts/${a.dataset.id}`).catch(err => toast(err.message)); carregarModeracao();
    }
  };
  if (u.admin) carregarModeracao();
}
async function carregarModeracao() {
  const el = $('#moderacao'); if (!el) return;
  const { posts } = await api('GET', '/api/moderacao');
  el.innerHTML = '<h2>Moderação</h2>' + (posts.length ? posts.map(p => `<div class="mod">
      <img src="${esc(p.miniDados || p.mini)}" alt="">
      <div><b>${esc(p.bairro)}</b> · @${esc(p.autor)} <span class="meta">${p.oculto ? '· oculta' : ''} · ${p.denuncias} denúncia(s)</span>
        <div class="meta">${p.motivos.map(esc).join(' · ')}</div>
        <div class="acoes" style="margin-top:6px"><button class="btn sec pequeno" data-acao="liberar" data-id="${esc(p.id)}">Manter</button>
        <button class="btn perigo pequeno" data-acao="remover" data-id="${esc(p.id)}">Apagar</button></div></div></div>`).join('')
    : '<p class="sub">Nada para revisar. 👌</p>');
}

/* ---------------- Início ---------------- */
(async function iniciar() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  await carregarUsuario();
  carregarBairros();
  iniciarGPS();
  carregarFeed();
  const m = /^\/p\/([\w-]+)$/.exec(location.pathname);
  if (m) abrirPost(m[1], false);
})();
