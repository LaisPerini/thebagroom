// Admin: aba "Consultas de Frete" — quem calculou o frete na página de uma bolsa (bolsa, CEP, cidade, horário).
// Também marca este aparelho como da admin, para que as visitas dela ao site (mesmo sem login) não sejam contadas.
// Usa o supabaseClient e a lista "bolsas" do admin.html.
(function () {
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const quando = iso => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
  const cepFmt = c => String(c || '').replace(/^(\d{5})(\d{3})$/, '$1-$2');
  const rotulo = b => b ? (b.marca && !String(b.nome || '').toLowerCase().startsWith(String(b.marca).toLowerCase()) ? `${b.marca} ${b.nome}` : (b.nome || b.slug)) : '';
  let carregou = false;

  async function marcarAparelho() {
    try {
      const { data } = await supabaseClient.rpc('is_admin');
      if (data === true) localStorage.setItem('tbr:nao-contar', '1');
    } catch (_) {}
  }

  async function nomesBolsas() {
    try { if (typeof bolsas !== 'undefined' && Array.isArray(bolsas) && bolsas.length) return bolsas; } catch (_) {}
    const { data } = await supabaseClient.from('bolsas').select('id,slug,nome,marca');
    return data || [];
  }

  async function carregar() {
    $('cfStatus').textContent = 'Carregando consultas...';
    const desde = new Date(Date.now() - 90 * 864e5).toISOString();
    const [{ data, error }, lista] = await Promise.all([
      supabaseClient.from('consultas_frete').select('*').gte('criado_em', desde).order('criado_em', { ascending: false }).limit(500),
      nomesBolsas()
    ]);
    if (error) { $('cfStatus').textContent = 'Não foi possível carregar: ' + error.message; return; }
    const consultas = data || [];
    const ids = [...new Set(consultas.map(c => c.cliente_auth_id).filter(Boolean))];
    let pessoas = {};
    if (ids.length) {
      const { data: cad } = await supabaseClient.from('validacao_clientes')
        .select('auth_user_id,usuario_auth_id,nome_completo,celular')
        .or(`auth_user_id.in.(${ids.join(',')}),usuario_auth_id.in.(${ids.join(',')})`);
      (cad || []).forEach(p => { [p.auth_user_id, p.usuario_auth_id].forEach(id => { if (id) pessoas[id] = p; }); });
    }
    const porSlug = Object.fromEntries(lista.map(b => [b.slug, b]));
    carregou = true;
    $('cfStatus').textContent = '';
    render(consultas, porSlug, pessoas);
  }

  function render(consultas, porSlug, pessoas) {
    const hojeSP = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    $('cfHoje').textContent = String(consultas.filter(c => new Date(c.criado_em).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) === hojeSP).length);
    $('cfSemana').textContent = String(consultas.filter(c => Date.now() - new Date(c.criado_em) < 7 * 864e5).length);
    const cont = {};
    consultas.filter(c => Date.now() - new Date(c.criado_em) < 30 * 864e5).forEach(c => { cont[c.bolsa_slug] = (cont[c.bolsa_slug] || 0) + 1; });
    const top = Object.entries(cont).sort((a, b) => b[1] - a[1])[0];
    $('cfTop').textContent = top ? `${rotulo(porSlug[top[0]]) || top[0]} (${top[1]})` : '—';

    $('cfLista').innerHTML = consultas.length ? consultas.map(c => {
      const p = c.cliente_auth_id ? pessoas[c.cliente_auth_id] : null;
      const fone = p?.celular ? String(p.celular).replace(/\D/g, '') : '';
      const cliente = p
        ? `${esc(p.nome_completo || 'Cliente')}${fone ? ` · <a href="https://wa.me/${fone.length <= 11 ? '55' + fone : fone}" target="_blank" rel="noopener">WhatsApp</a>` : ''}`
        : (c.cliente_auth_id ? 'Logada (sem cadastro)' : '<span style="color:#8a847a">Não logada</span>');
      return `<tr>
        <td data-label="Quando">${quando(c.criado_em)}</td>
        <td data-label="Bolsa"><a href="/aluguel/${encodeURIComponent(c.bolsa_slug)}.html" target="_blank" rel="noopener">${esc(rotulo(porSlug[c.bolsa_slug]) || c.bolsa_slug)}</a></td>
        <td data-label="Cidade">${esc([c.cidade, c.uf].filter(Boolean).join(' — ') || '—')}</td>
        <td data-label="CEP">${esc(cepFmt(c.cep))}</td>
        <td data-label="Cliente">${cliente}</td>
        <td data-label="Aparelho">${esc(c.aparelho || '—')}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="6" class="message">Nenhuma consulta ainda. Elas aparecem aqui quando alguém calcula o frete na página de uma bolsa.</td></tr>';
  }

  function iniciar() {
    marcarAparelho();
    document.querySelectorAll('.nav button[data-panel="consultasFrete"]').forEach(b => b.addEventListener('click', () => carregar()));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar, { once: true });
  else iniciar();
})();
