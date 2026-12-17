// Admin · GA4: funil de aluguel, de onde vêm as visitas, celular x computador e cidades.
// Usa os dados que a função ga4-dashboard já devolve (últimos 30 dias).
(function () {
  'use strict';
  const original = window.carregarGA4;
  const num = v => Number(v || 0);
  const fmt = v => num(v).toLocaleString('pt-BR');
  const CANAIS = {
    'Direct': 'Direto (link, digitou o site)', 'Organic Social': 'Redes sociais (Instagram etc.)', 'Organic Search': 'Busca no Google',
    'Referral': 'Outros sites', 'Paid Social': 'Anúncios em redes sociais', 'Paid Search': 'Anúncios no Google',
    'Email': 'E-mail', 'Organic Video': 'Vídeos (YouTube etc.)', 'Organic Shopping': 'Google Shopping', 'Unassigned': 'Não identificado',
    'Cross-network': 'Anúncios (várias redes)', 'Display': 'Anúncios em sites', 'SMS': 'SMS', 'Mobile Push Notifications': 'Notificações',
  };
  const APARELHOS = { mobile: 'Celular', desktop: 'Computador', tablet: 'Tablet', 'smart tv': 'TV' };
  const FUNIL = [
    ['view_item', 'Viram uma bolsa'],
    ['begin_checkout', 'Iniciaram o aluguel'],
    ['sign_up', 'Fizeram cadastro'],
    ['add_payment_info', 'Informaram o cartão'],
    ['purchase', 'Pagaram o aluguel'],
  ];

  function el(tag, css, text) { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text !== undefined) e.textContent = text; return e; }

  function lista(titulo, nota, linhas, limite) {
    const sec = el('section', 'margin-top:28px');
    sec.append(el('h3', '', titulo));
    if (nota) { const p = el('p', '', nota); p.className = 'message'; sec.append(p); }
    const max = Math.max(1, ...linhas.map(l => l.valor));
    const total = linhas.reduce((s, l) => s + l.valor, 0) || 1;
    if (!linhas.length) sec.append(el('p', '', 'Sem dados no período.'));
    let alvo = sec, resto = null;
    linhas.forEach((l, idx) => {
      if (limite && idx === limite) {
        resto = el('details', 'margin-top:12px');
        resto.append(el('summary', 'cursor:pointer;font-size:12px;color:var(--adm-gold,#a8824b);letter-spacing:.04em', `Ver mais (${linhas.length - limite})`));
        sec.append(resto); alvo = resto;
      }
      const item = el('div', 'padding:10px 0;border-bottom:1px solid var(--adm-line-soft,#2a2e35)');
      const cab = el('div', 'display:flex;gap:12px;justify-content:space-between;align-items:baseline');
      cab.append(el('span', 'font-size:13px;min-width:0;overflow-wrap:anywhere', l.nome));
      cab.append(el('strong', 'white-space:nowrap', `${fmt(l.valor)} · ${Math.round(l.valor / total * 100)}%`));
      const trilho = el('div', 'height:5px;background:#23272e;margin-top:7px;border-radius:3px;overflow:hidden');
      trilho.append(el('div', `height:5px;background:var(--adm-gold,#a8824b);width:${l.valor / max * 100}%`));
      item.append(cab, trilho); alvo.append(item);
    });
    return sec;
  }

  // Quais bolsas foram vistas: visualizações das páginas /aluguel/<bolsa> no período escolhido.
  function bolsasVistas(paginas) {
    const lista = typeof bolsas !== 'undefined' && Array.isArray(bolsas) ? bolsas : [];
    const porSlug = new Map(lista.map(b => [b.slug, b]));
    const totais = new Map();
    for (const p of paginas || []) {
      const m = String(p.pagePath || '').match(/^\/aluguel\/([^\/?#.]+)(?:\.html)?\/?$/);
      if (!m || m[1] === 'bolsa') continue;
      totais.set(m[1], (totais.get(m[1]) || 0) + num(p.screenPageViews));
    }
    const linhas = [...totais].map(([slug, v]) => {
      const b = porSlug.get(slug);
      const nome = b ? [b.marca && !String(b.nome || '').toLowerCase().includes(String(b.marca).toLowerCase()) ? b.marca : '', b.nome, b.cor ? `· ${b.cor}` : ''].filter(Boolean).join(' ') : slug;
      return { slug, nome, valor: v };
    }).sort((a, b) => b.valor - a.valor);
    const det = el('details', 'margin-top:10px');
    const sum = el('summary', 'cursor:pointer;font-size:12px;color:var(--adm-gold,#a8824b);letter-spacing:.04em;list-style-position:inside', `Ver quais bolsas (${linhas.length})`);
    det.append(sum);
    const box = el('div', 'margin-top:8px;padding:4px 12px 8px;background:#181b20;border-radius:4px');
    if (!linhas.length) box.append(el('p', 'font-size:12px;color:#9aa0a8', 'Nenhuma página de bolsa no período.'));
    const max = Math.max(1, ...linhas.map(l => l.valor));
    for (const l of linhas) {
      const item = el('div', 'padding:8px 0;border-bottom:1px solid #262a31');
      const cab = el('div', 'display:flex;gap:12px;justify-content:space-between;align-items:baseline');
      const a = el('a', 'font-size:12px;color:inherit;text-decoration:none;min-width:0;overflow-wrap:anywhere', l.nome);
      a.href = `/aluguel/${l.slug}.html`; a.target = '_blank'; a.rel = 'noopener';
      const sub = el('span', 'display:block;font-size:11px;color:#8b9099', `/aluguel/${l.slug}.html ↗`);
      const nomeBox = el('div', 'min-width:0'); nomeBox.append(a, sub);
      cab.append(nomeBox, el('strong', 'white-space:nowrap;font-size:13px', fmt(l.valor)));
      const trilho = el('div', 'height:4px;background:#23272e;margin-top:6px;border-radius:2px;overflow:hidden');
      trilho.append(el('div', `height:4px;background:var(--adm-gold,#a8824b);width:${l.valor / max * 100}%`));
      item.append(cab, trilho); box.append(item);
    }
    box.append(el('p', 'margin:8px 0 0;font-size:11px;color:#8b9099', 'Visualizações da página de cada bolsa no período escolhido (uma pessoa pode ver mais de uma vez).'));
    det.append(box);
    return det;
  }

  function funil(eventos, paginas) {
    const mapa = new Map((eventos || []).map(e => [e.eventName, num(e.eventCount)]));
    if (!mapa.has('purchase') && mapa.has('rental_confirmed')) mapa.set('purchase', mapa.get('rental_confirmed'));
    const sec = el('section', 'margin-top:28px');
    sec.append(el('h3', '', 'Funil de aluguel'));
    const nota = el('p', '', (typeof gaPeriodoTexto==='function'?gaPeriodoTexto(typeof ga4Data!=='undefined'?ga4Data:null):'Últimos 30 dias')+' · quantas vezes cada etapa aconteceu. A seta mostra quantos seguiram para a etapa seguinte.');
    nota.className = 'message'; sec.append(nota);
    const topo = Math.max(1, mapa.get('view_item') || 0);
    FUNIL.forEach(([ev, nome], i) => {
      const v = mapa.get(ev) || 0;
      const item = el('div', 'padding:12px 0;border-bottom:1px solid var(--adm-line-soft,#2a2e35)');
      const cab = el('div', 'display:flex;gap:12px;justify-content:space-between;align-items:baseline');
      cab.append(el('span', 'font-size:13px', `${i + 1}. ${nome}`));
      cab.append(el('strong', 'white-space:nowrap', fmt(v)));
      const trilho = el('div', 'height:8px;background:#23272e;margin-top:7px;border-radius:4px;overflow:hidden');
      trilho.append(el('div', `height:8px;background:var(--adm-gold,#a8824b);width:${v / topo * 100}%`));
      item.append(cab, trilho);
      if (ev === 'view_item') item.append(bolsasVistas(paginas));
      if (i < FUNIL.length - 1) {
        const prox = mapa.get(FUNIL[i + 1][0]) || 0;
        const pct = v ? Math.round(prox / v * 100) : 0;
        const cor = !v ? '#8b9099' : pct >= 30 ? '#4caf7a' : pct >= 10 ? '#d7b46a' : '#ff6b6b';
        item.append(el('span', `display:block;margin-top:6px;font-size:12px;color:${cor}`, v ? `↓ ${pct}% seguiram para "${FUNIL[i + 1][1].toLowerCase()}"` : '↓ sem dados ainda'));
      }
      sec.append(item);
    });
    return sec;
  }

  function render() {
    const root = document.getElementById('gaContent');
    const d = typeof ga4Data !== 'undefined' ? ga4Data : null;
    if (!root?.querySelector('.ga-grid') || !d) return;
    root.querySelector('.tbr-ga-extras')?.remove();
    const box = el('div'); box.className = 'tbr-ga-extras';
    box.append(funil(d.funnelEvents, d.topPages));
    box.append(lista('De onde vêm as visitas', (typeof gaPeriodoTexto==='function'?gaPeriodoTexto(typeof ga4Data!=='undefined'?ga4Data:null):'Últimos 30 dias')+' · sessões por canal.',
      (d.sources || []).map(r => ({ nome: CANAIS[r.sessionDefaultChannelGroup] || r.sessionDefaultChannelGroup || 'Não identificado', valor: num(r.sessions) })).sort((a, b) => b.valor - a.valor)));
    box.append(lista('Celular ou computador', (typeof gaPeriodoTexto==='function'?gaPeriodoTexto(typeof ga4Data!=='undefined'?ga4Data:null):'Últimos 30 dias')+' · pessoas por tipo de aparelho.',
      (d.devices || []).map(r => ({ nome: APARELHOS[String(r.deviceCategory).toLowerCase()] || r.deviceCategory, valor: num(r.activeUsers) })).sort((a, b) => b.valor - a.valor)));
    box.append(lista('Cidades', (typeof gaPeriodoTexto==='function'?gaPeriodoTexto(typeof ga4Data!=='undefined'?ga4Data:null):'Últimos 30 dias')+' · as 10 cidades com mais pessoas.',
      (d.cities || []).map(r => ({ nome: r.city === '(not set)' ? 'Não identificada' : r.city, valor: num(r.activeUsers) })), 5));
    const grid = root.querySelector('.ga-grid');
    grid.after(box);
  }

  window.carregarGA4 = async function () { await original.apply(this, arguments); render(); };
})();
