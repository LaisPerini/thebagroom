// "Você também pode gostar": 4 bolsas parecidas no fim da página de cada bolsa.
// Os cartões vêm da própria vitrine (/aluguel.html), então toda bolsa nova da vitrine
// entra aqui sem cadastro extra. Os preços "a partir de" vêm do banco (mesma regra da vitrine).
// Parecida = mesma marca e faixa de preço próxima; categoria e cor só desempatam. O resto vem pela proximidade de preço.
(function () {
  'use strict';
  const api = 'https://zpyjnqkrsmgpwszqlcrs.supabase.co/rest/v1/';
  const key = 'sb_publishable_48rLPZfPRNtRX1kpYm0aWg_aVI1Hi2b';
  const atual = (location.pathname.match(/\/aluguel\/([^\/?#.]+)/) || [])[1];
  if (!atual || atual === 'bolsa') return;

  const brl = (v) => 'R$ ' + Math.round(Number(v)).toLocaleString('pt-BR');
  const norm = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  async function ler(tabela, query) {
    const r = await fetch(api + tabela + '?' + new URLSearchParams(query), { headers: { apikey: key }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(tabela);
    return r.json();
  }

  function estilo() {
    if (document.getElementById('tbr-related-css')) return;
    const s = document.createElement('style'); s.id = 'tbr-related-css';
    s.textContent = `
.tbr-related{max-width:1180px;margin:70px auto 40px;padding:0 20px}
.tbr-related h2{margin:0 0 6px;font-family:'DM Serif Display',Georgia,serif;font-weight:400;font-size:clamp(26px,4vw,34px);letter-spacing:0;color:#1a1714;text-align:center}
.tbr-related p.tbr-related-sub{margin:0 0 26px;text-align:center;font-size:13px;color:#7a7268}
.tbr-related-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}
.tbr-related a{display:block;color:#1a1714;text-decoration:none}
.tbr-related .tbr-rel-img{aspect-ratio:4/5;background:#f6f4f0;overflow:hidden}
.tbr-related .tbr-rel-img img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .5s ease}
.tbr-related a:hover .tbr-rel-img img{transform:scale(1.03)}
.tbr-related .tbr-rel-marca{display:block;margin-top:12px;font-size:10.5px;letter-spacing:.18em;text-transform:uppercase;color:#7a7268}
.tbr-related .tbr-rel-modelo{display:block;margin-top:3px;font-family:'DM Serif Display',Georgia,serif;font-size:18px;line-height:1.2}
.tbr-related .tbr-rel-preco{display:block;margin-top:5px;font-size:12.5px;color:#5f574e}
.tbr-related .tbr-rel-todas{display:block;width:max-content;margin:30px auto 0;padding-bottom:4px;border-bottom:1px solid #1a1714;font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:#1a1714;text-decoration:none}
@media(max-width:760px){.tbr-related{margin-top:50px}.tbr-related-grid{grid-template-columns:repeat(2,1fr);gap:14px}.tbr-related .tbr-rel-modelo{font-size:16px}}`;
    document.head.appendChild(s);
  }

  async function montar() {
    let html, bolsas, precos;
    try {
      [html, bolsas, precos] = await Promise.all([
        fetch('/aluguel.html', { signal: AbortSignal.timeout(15000) }).then((r) => r.ok ? r.text() : Promise.reject(new Error('vitrine'))),
        ler('bolsas', { select: 'id,slug,marca,categoria,cor,ativa', ativa: 'eq.true' }),
        ler('bolsa_precos', { select: 'bolsa_id,valor', ativo: 'eq.true' }),
      ]);
    } catch (_) { return; }

    const minimo = new Map();
    for (const p of precos) { const v = Number(p.valor); if (v > 0 && (!minimo.has(p.bolsa_id) || v < minimo.get(p.bolsa_id))) minimo.set(p.bolsa_id, v); }
    const info = new Map(bolsas.map((b) => [b.slug, { ...b, preco: minimo.get(b.id) || null }]));

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const cartoes = [...doc.querySelectorAll('a.card[data-bolsa-slug]')].map((a) => {
      const slug = a.getAttribute('data-bolsa-slug');
      const img = a.querySelector('.img-box img:not(.img-hover)');
      return {
        slug, href: '/aluguel/' + slug + '.html',
        img: img ? img.getAttribute('src') : '', alt: img ? img.getAttribute('alt') || '' : '',
        marca: (a.querySelector('.marca') || {}).textContent || a.getAttribute('data-marca') || '',
        modelo: (a.querySelector('.modelo') || {}).textContent || '',
        cor: a.getAttribute('data-cor') || '',
      };
    }).filter((c) => c.slug && c.img && info.has(c.slug));

    const eu = info.get(atual);
    const meuCartao = cartoes.find((c) => c.slug === atual);
    if (!eu && !meuCartao) return;
    const minhaMarca = norm(eu?.marca || meuCartao?.marca), minhaCat = norm(eu?.categoria), minhaCor = norm(eu?.cor || meuCartao?.cor), meuPreco = eu?.preco;

    const escolhidas = cartoes.filter((c) => c.slug !== atual).map((c) => {
      const b = info.get(c.slug);
      let nota = 0;
      if (minhaMarca && norm(b.marca || c.marca) === minhaMarca) nota += 3;
      let faixa = 0;
      if (meuPreco && b.preco) { const r = b.preco / meuPreco; faixa = r >= 0.6 && r <= 1.6 ? 2 : r >= 0.4 && r <= 2.5 ? 1 : 0; }
      nota += faixa;
      // Categoria e cor só desempatam entre bolsas de faixa de preço parecida.
      if (faixa && minhaCat && norm(b.categoria) === minhaCat) nota += 0.4;
      if (faixa && minhaCor && norm(b.cor || c.cor) === minhaCor) nota += 0.2;
      const dist = meuPreco && b.preco ? Math.abs(Math.log(b.preco / meuPreco)) : 9;
      return { c, b, nota, dist };
    }).sort((x, y) => y.nota - x.nota || x.dist - y.dist).reduce((lista, item) => {
      // No máximo 2 da mesma marca, para variar as sugestões.
      const marca = norm(item.b.marca || item.c.marca);
      if (lista.length < 4 && lista.filter((x) => norm(x.b.marca || x.c.marca) === marca).length < 2) lista.push(item);
      return lista;
    }, []);
    if (escolhidas.length < 2) return;

    estilo();
    const sec = document.createElement('section');
    sec.className = 'tbr-related'; sec.setAttribute('aria-label', 'Bolsas parecidas');
    const h = document.createElement('h2'); h.textContent = 'Você também pode gostar';
    const sub = document.createElement('p'); sub.className = 'tbr-related-sub'; sub.textContent = 'Outras bolsas da curadoria no mesmo estilo';
    const grid = document.createElement('div'); grid.className = 'tbr-related-grid';
    for (const { c, b } of escolhidas) {
      const a = document.createElement('a'); a.href = c.href;
      const box = document.createElement('div'); box.className = 'tbr-rel-img';
      const im = document.createElement('img'); im.src = c.img; im.alt = c.alt; im.loading = 'lazy'; im.decoding = 'async';
      box.appendChild(im);
      const m = document.createElement('span'); m.className = 'tbr-rel-marca'; m.textContent = c.marca.trim();
      const mo = document.createElement('span'); mo.className = 'tbr-rel-modelo'; mo.textContent = c.modelo.trim();
      a.append(box, m, mo);
      if (b.preco) { const p = document.createElement('span'); p.className = 'tbr-rel-preco'; p.textContent = 'A partir de ' + brl(b.preco); a.appendChild(p); }
      a.addEventListener('click', () => { try { window.gtag && window.gtag('event', 'select_item', { item_list_name: 'Você também pode gostar', items: [{ item_id: c.slug }] }); } catch (_) {} });
      grid.appendChild(a);
    }
    const todas = document.createElement('a'); todas.className = 'tbr-rel-todas'; todas.href = '/aluguel.html'; todas.textContent = 'Ver todas as bolsas';
    sec.append(h, sub, grid, todas);

    const produto = document.querySelector('.produto');
    const depois = document.querySelector('.tbr-reviews') || (produto && (produto.closest('.container') || produto));
    if (depois) depois.after(sec); else document.body.appendChild(sec);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montar, { once: true });
  else montar();
})();
