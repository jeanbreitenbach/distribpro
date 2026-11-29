#!/usr/bin/env bash
# Gera o catálogo como site estático (sem servidor), pronto para publicar no Netlify, GitHub Pages etc.
#
# Uso:   ./site/build.sh
# Saída: site/saida/catalogo/            (pasta do site)
#        site/saida/catalogo-site.zip    (o mesmo, compactado: arraste em https://app.netlify.com/drop)
#
# Os preços vêm de android/precos.json (a mesma tabela do app). Para atualizar preços ou produtos,
# edite android/precos.json e/ou lib/catalogo.js e rode o script de novo.
set -euo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
RAIZ="$(dirname "$AQUI")"
SITE="$AQUI/saida/catalogo"
rm -rf "$AQUI/saida"; mkdir -p "$SITE/catalogo/img"

cp "$RAIZ/public/catalogo/catalogo.css" "$RAIZ/public/catalogo/catalogo.js" "$SITE/"
cp "$RAIZ/lib/catalogo.js" "$SITE/catalogo-dados.js"
cp "$RAIZ/public/catalogo/img/"*.jpg "$SITE/catalogo/img/"
cp "$RAIZ/android/res/mipmap-xxxhdpi/ic_launcher.png" "$SITE/icone.png"

node -e '
  const fs = require("fs"); const [html, precos, saida] = process.argv.slice(1);
  let s = fs.readFileSync(html, "utf8");
  const fixos = JSON.stringify(JSON.parse(fs.readFileSync(precos, "utf8")));
  const meta = [
    `<meta property="og:title" content="Mayrink Distribuidora · Catálogo">`,
    `<meta property="og:description" content="Pães de queijo, empanados e mix congelados. Peça orçamento ou faça seu pedido pelo WhatsApp.">`,
    `<meta property="og:type" content="website">`,
    `<link rel="icon" href="icone.png" type="image/png">`,
    `<link rel="apple-touch-icon" href="icone.png">`].join("\n");
  s = s.replace("/catalogo/catalogo.css", "catalogo.css")
       .replace(/<link rel="icon"[^>]*>/, meta)
       .replace(`<script src="/catalogo-dados.js"`, `<script>window.CATALOGO_SEM_API = true; window.CATALOGO_BASE = ""; window.CATALOGO_PRECOS_FIXOS = ${fixos};</script>\n<script src="catalogo-dados.js"`)
       .replace("/catalogo/catalogo.js", "catalogo.js");
  if (/(src|href)="\//.test(s)) { console.error("Ainda há caminhos absolutos no index.html"); process.exit(1); }
  fs.writeFileSync(saida, s);
' "$RAIZ/public/catalogo.html" "$RAIZ/android/precos.json" "$SITE/index.html"

# Cabeçalhos do Netlify: fotos em cache por 1 dia, páginas e scripts sempre conferidos
cat > "$SITE/_headers" <<'EOF'
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: same-origin
/catalogo/img/*
  Cache-Control: public, max-age=86400
/*.js
  Cache-Control: no-cache
/*.css
  Cache-Control: no-cache
EOF

(cd "$SITE" && zip -q -r "$AQUI/saida/catalogo-site.zip" .)
echo "Site gerado: $SITE"
echo "Pacote para o Netlify Drop: $AQUI/saida/catalogo-site.zip ($(du -h "$AQUI/saida/catalogo-site.zip" | cut -f1))"
