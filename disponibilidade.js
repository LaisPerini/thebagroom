/* Catálogo: filtro "Para quando?" — mostra só as bolsas livres para a data e o período escolhidos.
   Usa a mesma regra das páginas de cada bolsa: o período de uso + folga de envio e devolução
   (2 dias úteis de cada lado) não pode encostar em nenhuma reserva ou bloqueio. */
(function () {
  'use strict';

  const PRAZO_IDA = 2, PRAZO_VOLTA = 2;
  const STATUS = ['aguardando_pagamento', 'confirmada', 'em_preparacao', 'enviada', 'em_uso', 'devolucao_pendente', 'bloqueio_manual'];

  const $ = (id) => document.getElementById(id);
  const chave = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const local = (iso) => { const [a, m, d] = iso.split('-').map(Number); return new Date(a, m - 1, d); };
  const somar = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const fmt = (d) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

  function pascoa(ano) {
    const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    return new Date(ano, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
  }
  const cacheFeriados = {};
  function feriados(ano) {
    if (cacheFeriados[ano]) return cacheFeriados[ano];
    const p = pascoa(ano);
    return (cacheFeriados[ano] = new Set([
      `${ano}-01-01`, `${ano}-04-21`, `${ano}-05-01`, `${ano}-07-09`, `${ano}-09-07`, `${ano}-10-12`,
      `${ano}-11-02`, `${ano}-11-15`, `${ano}-11-20`, `${ano}-12-25`,
      chave(somar(p, -48)), chave(somar(p, -47)), chave(somar(p, -2)), chave(somar(p, 60))
    ]));
  }
  const util = (d) => d.getDay() !== 0 && d.getDay() !== 6 && !feriados(d.getFullYear()).has(chave(d));
  function utilAnterior(d) { let x = somar(d, -1); while (!util(x)) x = somar(x, -1); return x; }
  function proximoUtil(d) { let x = somar(d, 1); while (!util(x)) x = somar(x, 1); return x; }
  function voltarUteis(d, n) { let x = new Date(d), c = 0; while (c < n) { x = somar(x, -1); if (util(x)) c++; } return x; }
  function avancarUteis(d, n) { let x = new Date(d), c = 0; while (c < n) { x = somar(x, 1); if (util(x)) c++; } return x; }

  // Janela que a bolsa fica fora de casa: postagem antes do início até a volta pelo correio
  function janela(inicio, dias) {
    const ini = voltarUteis(utilAnterior(inicio), PRAZO_IDA);
    const fimUso = somar(inicio, dias);
    const fim = avancarUteis(proximoUtil(fimUso), PRAZO_VOLTA);
    return [ini, fim];
  }

  let ocupadas = null; // slug -> Set de datas bloqueadas
  async function carregarReservas() {
    if (ocupadas) return ocupadas;
    if (typeof aluguelSupabase === 'undefined' || !aluguelSupabase) throw new Error('sem conexão');
    const hoje = chave(new Date());
    const [{ data: bolsas, error: e1 }, { data: reservas, error: e2 }] = await Promise.all([
      aluguelSupabase.from('bolsas').select('id, slug'),
      aluguelSupabase.from('bolsa_reservas').select('bolsa_id, data_inicio, data_fim, status').gte('data_fim', hoje).in('status', STATUS)
    ]);
    if (e1 || e2) throw (e1 || e2);
    const porId = {};
    ocupadas = {};
    (bolsas || []).forEach((b) => { porId[b.id] = b.slug; ocupadas[b.slug] = new Set(); });
    (reservas || []).forEach((r) => {
      const slug = porId[r.bolsa_id];
      if (!slug) return;
      for (let d = local(r.data_inicio), f = local(r.data_fim); d <= f; d = somar(d, 1)) ocupadas[slug].add(chave(d));
    });
    return ocupadas;
  }

  function livre(slug, inicio, dias) {
    const datas = ocupadas[slug];
    if (!datas) return false; // bolsa fora da curadoria
    const [ini, fim] = janela(inicio, dias);
    for (let d = ini; d <= fim; d = somar(d, 1)) if (datas.has(chave(d))) return false;
    return true;
  }

  const slugDo = (card) => card.dataset.slug || card.dataset.bolsaSlug || ((card.getAttribute('href') || '').split('/').pop() || '').replace('.html', '');

  function marcarLinks(inicioISO, dias) {
    document.querySelectorAll('.grid .card[href]').forEach((card) => {
      try {
        const u = new URL(card.href, location.href);
        if (inicioISO) { u.searchParams.set('data', inicioISO); u.searchParams.set('dias', dias); }
        else { u.searchParams.delete('data'); u.searchParams.delete('dias'); }
        card.href = u.toString();
      } catch (e) { /* mantém o link */ }
    });
  }

  function contar() {
    const cards = Array.from(document.querySelectorAll('.grid .card'));
    const vis = cards.filter((c) => !c.classList.contains('oculto') && !c.classList.contains('fora-da-data'));
    const total = $('totalProdutos'); if (total) total.textContent = vis.length;
    const vazio = $('emptyResults'); if (vazio) vazio.style.display = vis.length ? 'none' : 'block';
    return vis.length;
  }

  function fecharPainel() { const p = $('tbrDataPainel'); if (p) p.hidden = true; const b = $('tbrDataBtn'); if (b) b.setAttribute('aria-expanded', 'false'); }

  async function aplicar(semRolar) {
    const campo = $('tbrDataInicio'), sel = $('tbrDataDias'), aviso = $('tbrDataAviso'), btn = $('tbrDataBtn'), resumo = $('tbrDataResumo');
    if (!campo.value) { aviso.textContent = 'Escolha a data em que você quer receber a bolsa.'; return; }
    const inicio = local(campo.value), dias = Number(sel.value) || 4;
    const minimo = somar(new Date(new Date().setHours(0, 0, 0, 0)), 3);
    if (inicio < minimo) { aviso.textContent = `Para essa data, fale com a curadoria pelo WhatsApp. Pelo site, a partir de ${fmt(minimo)}.`; return; }
    aviso.textContent = 'Consultando a agenda das bolsas…';
    try { await carregarReservas(); } catch (e) { aviso.textContent = 'Não foi possível consultar agora. Tente de novo em instantes.'; return; }
    aviso.textContent = '';
    document.querySelectorAll('.grid .card').forEach((card) => card.classList.toggle('fora-da-data', !livre(slugDo(card), inicio, dias)));
    marcarLinks(campo.value, dias);
    const n = contar();
    const fimUso = somar(inicio, dias);
    btn.innerHTML = `<span class="tbr-data-ico" aria-hidden="true"></span>${fmt(inicio)} · ${dias} dias`;
    btn.classList.add('ativo');
    resumo.hidden = false;
    resumo.querySelector('span').textContent = n
      ? `${n} ${n === 1 ? 'bolsa livre' : 'bolsas livres'} de ${fmt(inicio)} a ${fmt(fimUso)}`
      : `Nenhuma bolsa livre de ${fmt(inicio)} a ${fmt(fimUso)}. Tente outra data ou fale com a curadoria.`;
    fecharPainel();
    try { sessionStorage.setItem('tbrData', JSON.stringify({ d: campo.value, n: dias })); } catch (e) {}
    if (semRolar !== true) { const grade = document.querySelector('.grid'); if (grade) grade.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }

  function limpar() {
    document.querySelectorAll('.grid .card.fora-da-data').forEach((c) => c.classList.remove('fora-da-data'));
    marcarLinks(null);
    $('tbrDataInicio').value = '';
    $('tbrDataAviso').textContent = '';
    const btn = $('tbrDataBtn'); btn.innerHTML = '<span class="tbr-data-ico" aria-hidden="true"></span>Data'; btn.classList.remove('ativo');
    $('tbrDataResumo').hidden = true;
    contar(); fecharPainel();
    try { sessionStorage.removeItem('tbrData'); } catch (e) {}
  }

  function iniciar() {
    const btn = $('tbrDataBtn'), painel = $('tbrDataPainel'), campo = $('tbrDataInicio');
    if (!btn || !painel || !campo) return;
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    campo.min = chave(somar(hoje, 3));
    campo.max = chave(somar(hoje, 90));
    btn.addEventListener('click', () => {
      painel.hidden = !painel.hidden;
      btn.setAttribute('aria-expanded', String(!painel.hidden));
      if (!painel.hidden) carregarReservas().catch(() => {});
    });
    $('tbrDataAplicar').addEventListener('click', () => aplicar());
    $('tbrDataLimpar').addEventListener('click', limpar);
    $('tbrDataResumoLimpar').addEventListener('click', limpar);
    document.addEventListener('click', (e) => { if (!painel.hidden && !painel.contains(e.target) && !btn.contains(e.target)) fecharPainel(); });
    // o contador do site também passa a ignorar as bolsas fora da data
    if (typeof window.atualizarContador === 'function') { const orig = window.atualizarContador; window.atualizarContador = function () { orig.apply(this, arguments); contar(); }; }
    // volta para o catálogo com a mesma data
    try {
      const salvo = JSON.parse(sessionStorage.getItem('tbrData') || 'null');
      if (salvo && salvo.d && salvo.d >= campo.min) { campo.value = salvo.d; $('tbrDataDias').value = String(salvo.n); aplicar(true); }
    } catch (e) {}
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar, { once: true });
  else iniciar();
})();
