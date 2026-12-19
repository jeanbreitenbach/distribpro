/*
 * Geografia de Florianópolis: bairros (centro aproximado de cada um) e a regra
 * que decide se um ponto está dentro do município.
 *
 * A regra padrão é uma aproximação: o ponto precisa estar a até RAIO_KM do centro
 * de algum bairro e fora das faixas dos municípios vizinhos (São José, Biguaçu e
 * Palhoça, do outro lado das baías). Para usar o limite oficial, coloque o polígono
 * do IBGE em GeoJSON no arquivo apontado por LIMITE_GEOJSON (ver README).
 */
'use strict';
const fs = require('node:fs');

// [nome, latitude, longitude, região]
const BAIRROS = [
  // Centro e entorno
  ['Centro', -27.5954, -48.5480, 'Centro'],
  ['Agronômica', -27.5790, -48.5360, 'Centro'],
  ['José Mendes', -27.6080, -48.5420, 'Centro'],
  ['Prainha', -27.6010, -48.5430, 'Centro'],
  ['Saco dos Limões', -27.6110, -48.5300, 'Centro'],
  ['Trindade', -27.5880, -48.5220, 'Centro'],
  ['Pantanal', -27.6050, -48.5190, 'Centro'],
  ['Carvoeira', -27.6000, -48.5250, 'Centro'],
  ['Serrinha', -27.5980, -48.5300, 'Centro'],
  ['Santa Mônica', -27.5900, -48.5090, 'Centro'],
  ['Córrego Grande', -27.5970, -48.5050, 'Centro'],
  ['Itacorubi', -27.5800, -48.4990, 'Centro'],
  ['João Paulo', -27.5640, -48.5120, 'Centro'],
  ['Monte Verde', -27.5560, -48.5020, 'Centro'],
  ['Saco Grande', -27.5450, -48.4980, 'Centro'],
  // Continente
  ['Estreito', -27.5880, -48.5780, 'Continente'],
  ['Balneário', -27.5800, -48.5830, 'Continente'],
  ['Coqueiros', -27.6020, -48.5770, 'Continente'],
  ['Itaguaçu', -27.6130, -48.5830, 'Continente'],
  ['Abraão', -27.6060, -48.5900, 'Continente'],
  ['Bom Abrigo', -27.6150, -48.5900, 'Continente'],
  ['Capoeiras', -27.5960, -48.5940, 'Continente'],
  ['Coloninha', -27.5920, -48.5870, 'Continente'],
  ['Jardim Atlântico', -27.5790, -48.5940, 'Continente'],
  ['Monte Cristo', -27.5880, -48.6000, 'Continente'],
  ['Canto', -27.5880, -48.5700, 'Continente'],
  // Norte da Ilha
  ['Cacupé', -27.5250, -48.5250, 'Norte'],
  ['Santo Antônio de Lisboa', -27.5080, -48.5190, 'Norte'],
  ['Sambaqui', -27.4920, -48.5300, 'Norte'],
  ['Ratones', -27.4800, -48.4850, 'Norte'],
  ['Daniela', -27.4520, -48.5300, 'Norte'],
  ['Jurerê', -27.4400, -48.4960, 'Norte'],
  ['Jurerê Internacional', -27.4380, -48.5080, 'Norte'],
  ['Canasvieiras', -27.4290, -48.4600, 'Norte'],
  ['Cachoeira do Bom Jesus', -27.4290, -48.4330, 'Norte'],
  ['Ponta das Canas', -27.3970, -48.4360, 'Norte'],
  ['Lagoinha', -27.3880, -48.4230, 'Norte'],
  ['Praia Brava', -27.3980, -48.4130, 'Norte'],
  ['Ingleses', -27.4350, -48.3950, 'Norte'],
  ['Santinho', -27.4600, -48.3800, 'Norte'],
  ['Vargem Grande', -27.4650, -48.4400, 'Norte'],
  ['Vargem Pequena', -27.4850, -48.4550, 'Norte'],
  ['Vargem do Bom Jesus', -27.4450, -48.4250, 'Norte'],
  ['Rio Vermelho', -27.4950, -48.4150, 'Norte'],
  // Leste
  ['Moçambique', -27.5150, -48.4050, 'Leste'],
  ['Barra da Lagoa', -27.5750, -48.4250, 'Leste'],
  ['Lagoa da Conceição', -27.6000, -48.4690, 'Leste'],
  ['Canto da Lagoa', -27.6080, -48.4800, 'Leste'],
  ['Costa da Lagoa', -27.5600, -48.4620, 'Leste'],
  ['Retiro da Lagoa', -27.5850, -48.4700, 'Leste'],
  ['Praia Mole', -27.6040, -48.4330, 'Leste'],
  ['Joaquina', -27.6290, -48.4490, 'Leste'],
  // Sul da Ilha
  ['Costeira do Pirajubaé', -27.6350, -48.5300, 'Sul'],
  ['Carianos', -27.6620, -48.5450, 'Sul'],
  ['Tapera', -27.6950, -48.5600, 'Sul'],
  ['Rio Tavares', -27.6420, -48.4850, 'Sul'],
  ['Fazenda do Rio Tavares', -27.6550, -48.5050, 'Sul'],
  ['Campeche', -27.6750, -48.4850, 'Sul'],
  ['Morro das Pedras', -27.7100, -48.5000, 'Sul'],
  ['Armação', -27.7500, -48.5050, 'Sul'],
  ['Lagoa do Peri', -27.7300, -48.5200, 'Sul'],
  ['Pântano do Sul', -27.7800, -48.5100, 'Sul'],
  ['Açores', -27.7900, -48.5250, 'Sul'],
  ['Solidão', -27.7950, -48.5350, 'Sul'],
  ['Saquinho', -27.8050, -48.5400, 'Sul'],
  ['Ribeirão da Ilha', -27.7200, -48.5620, 'Sul'],
  ['Alto Ribeirão', -27.7100, -48.5500, 'Sul'],
  ['Caieira da Barra do Sul', -27.7900, -48.5650, 'Sul'],
  ['Naufragados', -27.8300, -48.5600, 'Sul'],
].map(([nome, lat, lng, regiao]) => ({ nome, lat, lng, regiao }));

const RAIO_KM = 2.5;
const CENTRO = { lat: -27.5954, lng: -48.5480 };

/** Distância em km entre dois pontos (fórmula de haversine). */
function distanciaKm(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function bairroMaisProximo(p) {
  let melhor = null, dist = Infinity;
  for (const b of BAIRROS) { const d = distanciaKm(p, b); if (d < dist) { dist = d; melhor = b; } }
  return { bairro: melhor, dist };
}

/* ---------- Limite oficial opcional (GeoJSON Polygon/MultiPolygon) ---------- */
let poligonos = null;
function carregarLimite(arquivo) {
  if (!arquivo) return;
  const g = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  const geom = g.type === 'FeatureCollection' ? g.features[0].geometry : g.type === 'Feature' ? g.geometry : g;
  if (geom.type === 'Polygon') poligonos = [geom.coordinates];
  else if (geom.type === 'MultiPolygon') poligonos = geom.coordinates;
  else throw new Error('LIMITE_GEOJSON precisa ser Polygon ou MultiPolygon');
}
function dentroDoAnel(p, anel) { // ray casting; anel em [lng, lat]
  let dentro = false;
  for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
    const [xi, yi] = anel[i], [xj, yj] = anel[j];
    if ((yi > p.lat) !== (yj > p.lat) && p.lng < (xj - xi) * (p.lat - yi) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}
function dentroDoPoligono(p) {
  return poligonos.some(([externo, ...buracos]) => dentroDoAnel(p, externo) && !buracos.some(b => dentroDoAnel(p, b)));
}

/* ---------- Regra aproximada ---------- */
function foraPelasFaixas({ lat, lng }) {
  if (lat > -27.37 || lat < -27.85 || lng < -48.62 || lng > -48.35) return true; // caixa geral
  if (lat > -27.565 && lng < -48.55) return true;                  // Biguaçu / Gov. Celso Ramos (norte da baía)
  if (lat < -27.64 && lng < -48.585) return true;                   // Palhoça (sul da baía)
  if (lat >= -27.64 && lng < -48.558) {                             // parte continental de Florianópolis
    if (lng < -48.607 || lat < -27.625 || lat > -27.565) return true; // além disso é São José
  }
  return false;
}

/**
 * Diz se o ponto está em Florianópolis e em qual bairro.
 * @returns {{dentro: boolean, bairro: string|null, regiao: string|null}}
 */
function localizar(p) {
  const lat = Number(p.lat), lng = Number(p.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { dentro: false, bairro: null, regiao: null };
  const ponto = { lat, lng };
  const { bairro, dist } = bairroMaisProximo(ponto);
  const dentro = poligonos ? dentroDoPoligono(ponto) : (!foraPelasFaixas(ponto) && dist <= RAIO_KM);
  return dentro ? { dentro, bairro: bairro.nome, regiao: bairro.regiao } : { dentro, bairro: null, regiao: null };
}

/** Arredonda para uma grade de ~400 m (quando a pessoa não quer mostrar o ponto exato). */
const aproximar = v => Math.round(v / 0.004) * 0.004;

module.exports = { BAIRROS, CENTRO, RAIO_KM, distanciaKm, localizar, carregarLimite, aproximar };
