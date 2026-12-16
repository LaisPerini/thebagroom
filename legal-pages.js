(() => {
 const main = document.querySelector('.tbr-legal'); if (!main) return;
 const st = document.createElement('style');
 st.textContent = `
.tbr-legal{width:min(820px,calc(100% - 40px))!important;margin:44px auto 80px!important;padding:0!important;background:none!important;border:0!important;border-radius:0!important;box-shadow:none!important}
.tbr-legal h1{font-family:'DM Serif Display',Georgia,serif!important;font-weight:400!important;font-size:clamp(36px,6vw,56px)!important;line-height:1.08!important;color:#111!important;margin:0 0 14px!important}
.tbr-legal h2{font-family:'DM Serif Display',Georgia,serif!important;font-weight:400!important;font-size:clamp(23px,3.4vw,28px)!important;line-height:1.2!important;color:#111!important;margin:40px 0 12px!important}
.tbr-legal h3{font:600 15px/1.5 Inter,Arial,sans-serif;color:#111;margin:22px 0 8px}
.tbr-legal p,.tbr-legal li{font:400 15px/1.75 Inter,Arial,sans-serif;color:#4f4f4f}
.tbr-legal strong{color:#111}
.tbr-legal ul,.tbr-legal ol{padding-left:20px;margin:10px 0;display:grid;gap:6px}
.tbr-legal a{color:#111;text-underline-offset:3px}
.tbr-legal .eyebrow,.tbr-legal .legal-eyebrow{font:600 11px/1.4 Inter,Arial,sans-serif!important;letter-spacing:.2em!important;text-transform:uppercase;color:#7a7268!important;margin:0 0 16px!important}
.tbr-legal .updated{font-size:13px!important;color:#7a7268!important;margin:0 0 30px!important}
.tbr-legal .legal-nav{display:flex;flex-wrap:wrap;gap:6px 22px;margin:0 0 34px;padding:0 0 14px;border-bottom:1px solid #eee5dc}
.tbr-legal .legal-nav a{font:600 11px/1.4 Inter,Arial,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#7a7268;text-decoration:none;padding:6px 0;border-bottom:1px solid transparent}
.tbr-legal .legal-nav a:hover{color:#111}
.tbr-legal .legal-nav a[aria-current="page"]{color:#111;border-bottom-color:#111}
.tbr-legal > p + p{margin-top:14px}
.tbr-legal .legal-index{margin:28px 0 8px;border:1px solid #eee5dc;background:#faf8f5}
.tbr-legal .legal-index summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between;align-items:center;padding:14px 18px;font:600 11px/1.4 Inter,Arial,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#111}
.tbr-legal .legal-index summary::-webkit-details-marker{display:none}
.tbr-legal .legal-index summary::after{content:'+';font:400 18px/1 Inter,Arial,sans-serif;color:#7a7268}
.tbr-legal .legal-index[open] summary::after{content:'–'}
.tbr-legal .legal-index nav{display:grid;gap:2px;padding:0 18px 14px}
.tbr-legal .legal-index nav a{font:400 14px/1.5 Inter,Arial,sans-serif;color:#4f4f4f;text-decoration:none;padding:5px 0;border-top:1px solid #f0ebe4}
.tbr-legal .legal-index nav a:first-child{border-top:0}
.tbr-legal .legal-index nav a:hover{color:#111}`;
 document.head.appendChild(st);
 const nav = document.createElement('nav'); nav.className = 'legal-nav'; nav.setAttribute('aria-label','Informações ao cliente');
 for (const [file,label] of [['termos-de-uso.html','Termos de uso'],['politica-de-privacidade.html','Privacidade'],['politica-de-cookies.html','Cookies'],['entrega-e-devolucao.html','Entrega e devolução'],['contrato-aluguel.html','Contrato de locação']]) { const a = document.createElement('a'); a.href = '/' + file; a.textContent = label; if (location.pathname.endsWith('/' + file)) a.setAttribute('aria-current','page'); nav.appendChild(a); }
 main.prepend(nav);
 const headings = [...main.querySelectorAll('h2')]; const details = document.createElement('details'); details.className = 'legal-index';
 const summary = document.createElement('summary'); summary.textContent = 'Nesta página'; details.appendChild(summary);
 const index = document.createElement('nav'); index.setAttribute('aria-label','Índice desta página');
 headings.forEach((heading,i) => { heading.id = 'secao-' + (i + 1); const a = document.createElement('a'); a.href = '#' + heading.id; a.textContent = heading.textContent; index.appendChild(a); });
 details.appendChild(index); if (headings[0]) headings[0].before(details);
})();
