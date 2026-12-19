# Floripa Agora — fotos de onde você está, em Florianópolis

App web (instalável no celular) em que as pessoas postam fotos **do lugar onde estão naquele momento**, só dentro de Florianópolis. Cada foto aparece no feed e no mapa com o bairro.

**Sem dependências:** só precisa do Node.js 22.13 ou superior. O banco (SQLite) já vem embutido no Node e o mapa (Leaflet) está na pasta `public/vendor`.

## Como rodar

```bash
cd floripa-fotos
node server.js
```

Abra http://localhost:3000. Para testar no celular na mesma rede Wi-Fi, o navegador só libera GPS e câmera em **HTTPS** (ou em `localhost`), então publique o app ou use um túnel HTTPS.

## O que o app faz

- **Feed** com as fotos mais recentes ou **perto de mim** (ordenadas pela distância), com filtro por período (24 h, 7 dias, 30 dias, tudo), por região (Centro, Continente, Norte, Leste, Sul) ou por bairro.
- **Mapa** da cidade com a miniatura de cada foto no ponto onde foi postada.
- **Postar**: abre a câmera, mostra em que bairro você está e publica. Legenda opcional (até 280 caracteres).
- **Curtidas**, **compartilhar link** da foto (`/p/<id>`), **denunciar**.
- **Perfil** com suas fotos, curtidas recebidas, sair e apagar a conta (apaga também todas as fotos).
- Tema claro e escuro conforme o celular.

## Regras para postar (conferidas no servidor)

| Regra | Detalhe |
|---|---|
| Estar em Florianópolis | O ponto precisa cair dentro do município (Ilha ou Continente). São José, Palhoça e Biguaçu ficam de fora. |
| Localização de agora | A leitura do GPS precisa ter no máximo 10 minutos. |
| GPS confiável | Precisão de até 1 km; com sinal pior o app pede para tentar ao ar livre. |
| Foto de agora | O app não aceita foto da galeria com mais de 1 hora (conferido no celular). |
| Limite | 30 fotos por dia por pessoa (`POSTS_POR_DIA`) e no máximo 10 por minuto. |

> Nenhuma regra feita no navegador impede 100% quem falsifica o GPS de propósito. As denúncias e a moderação cobrem esses casos.

## Privacidade

- A foto é reduzida no celular (até 1600 px) e o servidor **remove os metadados EXIF** (que guardam o GPS exato, o modelo do aparelho e a data).
- Opção **“mostrar só a localização aproximada”**: o ponto é arredondado para uma grade de ~400 m **antes de ser salvo**; o ponto exato nunca fica guardado.
- Senhas guardadas com scrypt. Sessão expira em 60 dias.

## Moderação

- Com **3 denúncias** de pessoas diferentes (`OCULTAR_COM_DENUNCIAS`) a foto sai do ar automaticamente.
- O administrador vê no **Perfil → Moderação** as fotos denunciadas e ocultas, com os motivos, e escolhe **Manter** (volta ao ar) ou **Apagar**. Ele também pode apagar qualquer foto.
- O administrador é criado ao iniciar o servidor a partir de `ADMIN_APELIDO` e `ADMIN_SENHA`.

## Limite do município

Por padrão a cidade é reconhecida por uma aproximação: a lista de bairros em `lib/geo.js` (centro aproximado de cada um, raio de 2,5 km) mais faixas que excluem os municípios vizinhos do outro lado das baías. Para usar o **limite oficial**, baixe a malha do município do IBGE (código 4205407) em GeoJSON e aponte `LIMITE_GEOJSON` para o arquivo; aí o app passa a usar o polígono. O bairro continua vindo da lista.

## Variáveis de ambiente

| Variável | Padrão | Para quê |
|---|---|---|
| `PORT` | 3000 | Porta HTTP |
| `DATA_DIR` | `./data` | Banco e fotos (use um disco persistente em produção) |
| `ADMIN_APELIDO`, `ADMIN_SENHA` | — | Conta de moderação |
| `TRUST_PROXY` | — | `1` atrás de proxy (Render, Fly, Nginx) para limitar tentativas pelo IP real |
| `LIMITE_GEOJSON` | — | Polígono oficial do município |
| `OCULTAR_COM_DENUNCIAS` | 3 | Denúncias para tirar a foto do ar |
| `POSTS_POR_DIA` | 30 | Limite de fotos por pessoa em 24 h |

## Publicar

Precisa de um servidor Node com **disco persistente** (as fotos ficam em `DATA_DIR`). Por exemplo, no Render: novo *Web Service* com *Root Directory* `floripa-fotos`, comando `node server.js`, um disco montado em `/var/data` e `DATA_DIR=/var/data`, `TRUST_PROXY=1`, `ADMIN_APELIDO` e `ADMIN_SENHA`. Também há um `Dockerfile` (dados em `/data`).

## Testes

```bash
npm test          # API: regras de localização, EXIF, feed, curtidas, denúncias, moderação, conta
npm run test:ui   # interface no celular com Playwright (posta na Lagoa e tenta postar de São José)
```

## Estrutura

```
server.js          servidor HTTP, banco, regras e API
lib/geo.js         bairros, limite do município e distâncias
public/            app (HTML, CSS, JS), manifest, service worker, ícones e Leaflet
tests/             testes da API e da interface
```
