(function(){
 'use strict';
 const cache=new Map(),pending=new Map(),ttl=5*60*1000;
 const storageKey='tbr:freight:session:v2';
 const validQuote=data=>Array.isArray(data)&&data.some(item=>item?.name==='SEDEX'&&Number.isFinite(Number(item.price))&&Number(item.price)>0&&Number.isFinite(Number(item.delivery_time))&&Number(item.delivery_time)>0);
 // Short-lived functional cache, shared across product pages in this tab.
 // Storage is optional: private browsing/quota errors must not block shipping.
 try{
  const saved=JSON.parse(window.sessionStorage?.getItem(storageKey)||'[]');
  if(Array.isArray(saved))for(const [key,value] of saved.slice(-30)){
   if(/^\d{8}:\d{8}$/.test(key)&&value&&Number.isFinite(value.at)&&value.at<=Date.now()&&Date.now()-value.at<ttl&&validQuote(value.data))cache.set(key,value);
  }
 }catch(_){}
 function remember(key,data){
  cache.set(key,{at:Date.now(),data});
  for(const [entry,value] of cache)if(Date.now()-value.at>=ttl)cache.delete(entry);
  while(cache.size>30)cache.delete(cache.keys().next().value);
  try{window.sessionStorage?.setItem(storageKey,JSON.stringify([...cache]));}catch(_){}
 }
 async function quote(from,to){
  from=String(from).replace(/\D/g,'');to=String(to).replace(/\D/g,'');
  if(from.length!==8||to.length!==8)throw new Error('cep_invalido');
  const key=from+':'+to;
  const cached=cache.get(key);if(cached&&Date.now()-cached.at<ttl)return cached.data;
  if(pending.has(key))return pending.get(key);
  const request=(async()=>{
   const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),90000);
   try{
    const response=await fetch('https://zpyjnqkrsmgpwszqlcrs.supabase.co/functions/v1/frete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:{postal_code:from},to:{postal_code:to}}),signal:controller.signal});
    if(!response.ok)throw new Error('frete_http_'+response.status);
    const data=await response.json();if(!validQuote(data))throw new Error('frete_indisponivel');
    remember(key,data);return data;
   }finally{clearTimeout(timeout);pending.delete(key);}
  })();pending.set(key,request);return request;
 }
 window.tbrQuoteRoundTrip=(origin,destination)=>Promise.all([quote(origin,destination),quote(destination,origin)]);
 // O cálculo de frete roda no Supabase; esta chamada leve deixa a função pronta antes da cliente digitar o CEP.
 // Acordamos ele assim que a página da bolsa abre (e de novo quando a cliente toca no CEP),
 // para que a consulta já esteja rápida quando ela digitar.
 let acordado=0;
 function acordarServidor(){
  if(Date.now()-acordado<4*60*1000)return;acordado=Date.now();
  try{fetch('https://zpyjnqkrsmgpwszqlcrs.supabase.co/functions/v1/frete',{cache:'no-store'}).catch(()=>{});}catch(_){}
 }
 window.tbrAcordarFrete=acordarServidor;
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',acordarServidor,{once:true});else acordarServidor();
 document.addEventListener('focusin',e=>{if(e.target&&e.target.id==='cep')acordarServidor();});
 const addresses=new Map();
 window.validarCepEstadoSP=async function(cep){
  const key=String(cep).replace(/\D/g,'');if(key.length!==8)throw new Error('cep_invalido');
  if(addresses.has(key))return addresses.get(key);
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
  try{const response=await fetch('https://viacep.com.br/ws/'+key+'/json/',{signal:controller.signal});if(!response.ok)throw new Error('cep_indisponivel');const data=await response.json();if(data.erro)throw new Error('cep_nao_encontrado');addresses.set(key,data);return data;}finally{clearTimeout(timeout);}
 };
 const calculate=window.calcularFrete;let busy=false;
 if(calculate)window.calcularFrete=async function(){
  if(busy)return;busy=true;const button=document.querySelector('.btn-frete'),label=button?.textContent;
  if(button){button.disabled=true;button.textContent='Calculando frete…';button.setAttribute('aria-busy','true');}
  const slowNotice=setTimeout(()=>{if(button)button.textContent='Aguarde, iniciando consulta…';},12000);
  try{return await calculate.apply(this,arguments);}finally{clearTimeout(slowNotice);busy=false;if(button){button.disabled=false;button.textContent=label;button.removeAttribute('aria-busy');}}
 };
 // Consultas de frete: quando as opções de entrega aparecem, registra a bolsa, o CEP e a cidade
 // para a aba "Consultas de frete" do admin. Não registra no aparelho da admin (marcado ao abrir o admin)
 // nem quando a admin está logada (a função no Supabase ignora). Falhas aqui nunca atrapalham o frete.
 const registrados=new Set();
 function aparelho(){const ua=navigator.userAgent||'';return /iPad/.test(ua)?'iPad':/iPhone/.test(ua)?'iPhone':/Android/.test(ua)?'Android':'Computador';}
 function registrarConsulta(){
  try{
   if(window.localStorage?.getItem('tbr:nao-contar')==='1')return;
   if(/bot|crawler|spider|lighthouse/i.test(navigator.userAgent||''))return;
   const slug=typeof BOLSA_SLUG!=='undefined'?BOLSA_SLUG:'';
   const cep=String(document.getElementById('cep')?.value||'').replace(/\D/g,'');
   if(!slug||cep.length!==8||registrados.has(slug+':'+cep))return;
   registrados.add(slug+':'+cep);
   const end=addresses.get(cep)||{};
   const args={p_slug:slug,p_cep:cep,p_cidade:end.localidade||null,p_uf:end.uf||null,p_aparelho:aparelho()};
   const cliente=typeof aluguelSupabase!=='undefined'?aluguelSupabase:null;
   if(cliente&&cliente.rpc){cliente.rpc('registrar_consulta_frete',args).then(()=>{},()=>{});return;}
   const key='sb_publishable_48rLPZfPRNtRX1kpYm0aWg_aVI1Hi2b';
   fetch('https://zpyjnqkrsmgpwszqlcrs.supabase.co/rest/v1/rpc/registrar_consulta_frete',{method:'POST',headers:{'Content-Type':'application/json',apikey:key,Authorization:'Bearer '+key},body:JSON.stringify(args)}).catch(()=>{});
  }catch(_){}
 }
 function observarFrete(){
  const result=document.getElementById&&document.getElementById('freteResultado');if(!result||typeof MutationObserver==='undefined')return;
  new MutationObserver(()=>{if(result.querySelector('.frete-opcao'))registrarConsulta();}).observe(result,{attributes:true,childList:true});
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',observarFrete,{once:true});else observarFrete();
})();
