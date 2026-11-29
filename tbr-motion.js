// The Bag Room — movimento e toque (todas as páginas, carregado pelo luxury-refresh.js)
// 1) cabeçalho que se recolhe ao descer no celular  2) barra de progresso nos carrosséis
// 3) galeria em tela cheia com zoom na página da bolsa
(function () {
  'use strict';
  if (/\/admin/.test(location.pathname)) return;
  const body = document.body;
  if (!body || window.__tbrMotion) return;
  window.__tbrMotion = true;
  const celular = matchMedia('(max-width: 760px)');

  /* ===== 1. Cabeçalho que some ao descer e volta ao subir ===== */
  let ultimoY = scrollY, pedido = false;
  const cabecalho = () => {
    pedido = false;
    const y = scrollY, delta = y - ultimoY;
    if (Math.abs(delta) < 8) return;
    const travar = !celular.matches || body.classList.contains('tbr-menu-open') || body.classList.contains('tbr-lb-on') || y < innerHeight * 0.5;
    body.classList.toggle('tbr-head-hide', !travar && delta > 0);
    ultimoY = y;
  };
  addEventListener('scroll', () => { if (!pedido) { pedido = true; requestAnimationFrame(cabecalho); } }, { passive: true });

  /* ===== 2. Barra de progresso nos carrosséis de arrastar ===== */
  function progresso(track) {
    if (track.dataset.tbrProgress) return;
    track.dataset.tbrProgress = '1';
    const barra = document.createElement('div');
    barra.className = 'tbr-progress';
    barra.setAttribute('aria-hidden', 'true');
    barra.innerHTML = '<i></i>';
    const depois = track.nextElementSibling && track.nextElementSibling.matches('[data-carousel-nav]') ? track.nextElementSibling : track;
    depois.after(barra);
    const atualizar = () => {
      const total = track.scrollWidth, visto = track.clientWidth;
      barra.hidden = total <= visto + 4;
      if (barra.hidden) return;
      const largura = Math.max(12, (visto / total) * 100);
      const fim = total - visto;
      const p = fim > 0 ? Math.min(1, Math.max(0, track.scrollLeft / fim)) : 0;
      barra.style.setProperty('--tbr-pw', largura + '%');
      barra.style.setProperty('--tbr-px', (p * (100 / largura) * (100 - largura)) + '%');
    };
    track.addEventListener('scroll', () => requestAnimationFrame(atualizar), { passive: true });
    addEventListener('resize', atualizar);
    atualizar();
    setTimeout(atualizar, 800);
  }
  const montarProgresso = () => document.querySelectorAll('.tbr-m-track, .tbr-m-grid, .journal-track, [data-progress]').forEach(progresso);

  /* ===== 3. Galeria em tela cheia com zoom ===== */
  let lb, trilho, contador, fotos = [], zoom = null;
  const SETA_E = '‹', SETA_D = '›';

  function criarGaleria() {
    lb = document.createElement('div');
    lb.className = 'tbr-lb';
    lb.setAttribute('role', 'dialog');
    lb.setAttribute('aria-modal', 'true');
    lb.setAttribute('aria-label', 'Fotos da bolsa');
    lb.innerHTML = '<div class="tbr-lb-top"><span class="tbr-lb-count"></span><button type="button" class="tbr-lb-close">Fechar <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M1 1l12 12M13 1L1 13" fill="none" stroke="currentColor" stroke-width="1.2"/></svg></button></div>'
      + '<div class="tbr-lb-track"></div>'
      + '<button type="button" class="tbr-lb-arrow prev" aria-label="Foto anterior">' + SETA_E + '</button><button type="button" class="tbr-lb-arrow next" aria-label="Próxima foto">' + SETA_D + '</button>'
      + '<div class="tbr-lb-hint">Toque duas vezes para ampliar</div>';
    document.body.appendChild(lb);
    trilho = lb.querySelector('.tbr-lb-track');
    contador = lb.querySelector('.tbr-lb-count');
    lb.querySelector('.tbr-lb-close').addEventListener('click', fechar);
    lb.querySelector('.prev').addEventListener('click', () => ir(atual() - 1));
    lb.querySelector('.next').addEventListener('click', () => ir(atual() + 1));
    trilho.addEventListener('scroll', () => requestAnimationFrame(contar), { passive: true });
    addEventListener('keydown', (e) => {
      if (!lb.classList.contains('open')) return;
      if (e.key === 'Escape') fechar();
      if (e.key === 'ArrowRight') ir(atual() + 1);
      if (e.key === 'ArrowLeft') ir(atual() - 1);
    });
  }

  const atual = () => Math.round(trilho.scrollLeft / Math.max(1, trilho.clientWidth));
  const contar = () => { contador.textContent = (atual() + 1) + ' / ' + fotos.length; };
  function ir(i) {
    if (zoom) desfazerZoom();
    i = (i + fotos.length) % fotos.length;
    trilho.scrollTo({ left: i * trilho.clientWidth, behavior: 'smooth' });
  }

  function abrir(lista, indice, teclado) {
    if (!lb) criarGaleria();
    fotos = lista;
    trilho.innerHTML = '';
    lista.forEach((src) => {
      const slide = document.createElement('div');
      slide.className = 'tbr-lb-slide';
      const img = document.createElement('img');
      img.src = src;
      img.alt = '';
      img.draggable = false;
      slide.appendChild(img);
      trilho.appendChild(slide);
      gestos(slide, img);
    });
    body.classList.add('tbr-lb-on');
    lb.classList.add('open');
    lb.querySelectorAll('.tbr-lb-arrow').forEach((b) => { b.hidden = lista.length < 2; });
    requestAnimationFrame(() => { trilho.scrollLeft = indice * trilho.clientWidth; contar(); if (teclado) lb.querySelector('.tbr-lb-close').focus({ preventScroll: true }); });
  }

  function fechar() {
    if (!lb) return;
    if (zoom) desfazerZoom();
    lb.classList.remove('open');
    body.classList.remove('tbr-lb-on');
  }

  function aplicar(img, z) { img.style.transform = 'translate(' + z.x + 'px,' + z.y + 'px) scale(' + z.s + ')'; }
  function limitar(img, z) {
    const w = img.offsetWidth, h = img.offsetHeight;
    z.x = Math.min(0, Math.max(w - w * z.s, z.x));
    z.y = Math.min(0, Math.max(h - h * z.s, z.y));
  }
  function ampliar(img, cx, cy, s) {
    const r = img.getBoundingClientRect();
    const px = (cx - r.left) / (r.width / img.offsetWidth);
    const py = (cy - r.top) / (r.height / img.offsetHeight);
    zoom = { img: img, s: s, x: 0, y: 0 };
    zoom.x = px - px * s;
    zoom.y = py - py * s;
    limitar(img, zoom);
    lb.classList.add('zoomed');
    aplicar(img, zoom);
  }
  function desfazerZoom() {
    if (!zoom) return;
    zoom.img.style.transform = '';
    zoom = null;
    lb.classList.remove('zoomed');
  }

  function gestos(slide, img) {
    const toques = new Map();
    let ultimoToque = 0, inicio = null, tipo = 'mouse';
    slide.addEventListener('dblclick', (e) => { e.preventDefault(); if (tipo === 'touch') return; if (zoom) desfazerZoom(); else ampliar(img, e.clientX, e.clientY, 2.5); });
    slide.addEventListener('pointerdown', (e) => {
      toques.set(e.pointerId, { x: e.clientX, y: e.clientY });
      tipo = e.pointerType;
      if (e.pointerType === 'touch') {
        const agora = Date.now();
        if (toques.size === 1 && agora - ultimoToque < 300) { e.preventDefault(); if (zoom) desfazerZoom(); else ampliar(img, e.clientX, e.clientY, 2.5); ultimoToque = 0; return; }
        ultimoToque = agora;
      }
      if (toques.size === 2) {
        const [a, b] = [...toques.values()];
        inicio = { d: Math.hypot(a.x - b.x, a.y - b.y), s: zoom ? zoom.s : 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      } else if (zoom) {
        inicio = { px: e.clientX, py: e.clientY, x: zoom.x, y: zoom.y };
        img.classList.add('tbr-dragging');
        slide.setPointerCapture && slide.setPointerCapture(e.pointerId);
      }
    });
    slide.addEventListener('pointermove', (e) => {
      if (!toques.has(e.pointerId)) return;
      toques.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (toques.size === 2 && inicio && inicio.d) {
        const [a, b] = [...toques.values()];
        const s = Math.min(4, Math.max(1, inicio.s * Math.hypot(a.x - b.x, a.y - b.y) / inicio.d));
        if (s <= 1.02) { desfazerZoom(); return; }
        if (!zoom) ampliar(img, inicio.cx, inicio.cy, s);
        img.classList.add('tbr-dragging');
        zoom.s = s; limitar(img, zoom); aplicar(img, zoom);
      } else if (zoom && inicio && inicio.px !== undefined) {
        zoom.x = inicio.x + (e.clientX - inicio.px);
        zoom.y = inicio.y + (e.clientY - inicio.py);
        limitar(img, zoom); aplicar(img, zoom);
      }
    });
    const soltar = (e) => {
      toques.delete(e.pointerId);
      if (toques.size === 0) { inicio = null; img.classList.remove('tbr-dragging'); }
    };
    slide.addEventListener('pointerup', soltar);
    slide.addEventListener('pointercancel', soltar);
  }

  // Intercepta o clique nas fotos da bolsa antes da galeria antiga
  document.addEventListener('click', (e) => {
    if (!body.classList.contains('tbr-product')) return;
    const img = e.target.closest && e.target.closest('#slider img, .slider img');
    if (!img) return;
    e.stopPropagation();
    e.preventDefault();
    const lista = [...img.parentElement.querySelectorAll('img')];
    abrir(lista.map((i) => i.currentSrc || i.src), Math.max(0, lista.indexOf(img)), e.detail === 0);
  }, true);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montarProgresso, { once: true });
  else montarProgresso();
  addEventListener('load', montarProgresso, { once: true });
})();
