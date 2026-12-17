/* MML — app de registo. Ecrãs. A lógica (numeração, stock, regras) está em nucleo.js. */
(function () {
  'use strict';
  const N = window.MML, S = N.S, I = N.I;
  const $ = s => document.querySelector(s);
  const TARA_CAIXA = '0.80';   // P104: peso de cada caixa vazia da colheita, por defeito (equipa da colheita, 2026-12-06); muda-se no ecrã
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k === 'onclick' || k === 'onchange' || k === 'oninput') e[k] = v; else if (k === 'html') e.innerHTML = v; else e.setAttribute(k, v === true ? '' : v);
    });
    kids.flat(Infinity).forEach(k => { if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k))); });
    return e;
  }
  let temporizador;
  function aviso(msg, tipo) {
    const a = $('#aviso'); a.textContent = msg; a.className = tipo || 'erro';
    clearTimeout(temporizador); temporizador = setTimeout(() => { a.className = ''; }, tipo === 'ok' ? 3000 : 8000);
  }

  // ------------------------------------------------------------ armazenamento no aparelho (IndexedDB)
  // D284: a app nunca trabalha «só em memória» (os registos perder-se-iam ao fechar): ou o aparelho guarda, ou a app não abre para registar.
  // Só os testes e as capturas (?teste=1, ?ver=) podem funcionar sem disco.
  const SEM_AUTO = /[?&](teste=1|ver=)/.test(location.search);
  const erroUtilizador = (msg, extra) => Object.assign(new Error(msg), { utilizador: true }, extra);
  const BDL = {
    db: null, mem: {},
    abrir() {   // true = o disco do aparelho abriu; false = o browser recusou. Sem prazo: um tablet lento espera, nunca avança sem disco.
      return new Promise(res => {
        const demora = setTimeout(() => { const e = $('#ecra'); if (e && !e.children.length) e.replaceChildren(h('div', { class: 'info' }, 'A abrir o armazenamento do aparelho… pode demorar um pouco. Não fechar a app.')); }, 3000);
        const longa = setTimeout(() => ecraJanela('O aparelho está a demorar a abrir o armazenamento', 'Esperar mais um pouco ou tocar em «Tentar de novo». A app nunca regista sem o armazenamento do aparelho: o que se registasse perdia-se.', 'Tentar de novo', () => location.reload()), 20000);
        let feito = false;
        const fim = db => { if (feito) return; feito = true; clearTimeout(demora); clearTimeout(longa); this.db = db || null; res(!!db); };   // a decisão é definitiva: nunca passa de memória a disco a meio
        if (SEM_AUTO) setTimeout(() => fim(null), 3000);   // só nos testes e capturas: sem disco avança (a app a sério nunca)
        try {
          const rq = indexedDB.open('mml', 1);
          rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
          rq.onsuccess = () => { rq.result.onversionchange = () => rq.result.close(); fim(rq.result); };
          rq.onerror = () => fim(null);
        } catch (e) { fim(null); }
      });
    },
    ler(k) {
      if (!this.db) return Promise.resolve(this.mem[k]);
      return new Promise(res => { const rq = this.db.transaction('kv').objectStore('kv').get(k); rq.onsuccess = () => res(rq.result); rq.onerror = () => res(undefined); });
    },
    gravar(k, v) {
      if (S.janelaPerdida) return Promise.resolve();   // a janela que perdeu a vez não grava nada (nem listas, nem pasta): nunca recua o que a outra gravou
      if (!this.db) { this.mem[k] = v; return Promise.resolve(); }
      return new Promise((res, rej) => { const tx = this.db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
    },
    // grava vários valores NUMA só transação (tudo ou nada: os registos e o contador nunca ficam desencontrados) e, se vier `sessao`, só
    // se ninguém tomou conta da app entretanto (a janela que perdeu a vez nunca grava por cima da outra)
    gravarLote(pares, sessao) {
      if (!this.db) { pares.forEach(([k, v]) => { this.mem[k] = v; }); return Promise.resolve(); }
      return new Promise((res, rej) => {
        const tx = this.db.transaction('kv', 'readwrite'), st = tx.objectStore('kv');
        const escrever = () => pares.forEach(([k, v]) => st.put(v, k));
        if (sessao) {
          const g = st.get('sessao');
          g.onsuccess = () => { if (g.result !== sessao) { rej(erroUtilizador('Esta janela foi substituída por outra.', { janela: true })); tx.abort(); } else escrever(); };
        } else escrever();
        tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('A gravação foi cancelada.'));
      });
    }
  };
  async function persistir() {
    if (S.janelaPerdida) throw erroUtilizador('Esta janela foi substituída por outra: usar a outra janela.', { janela: true });
    try { await BDL.gravarLote([['registos', S.registos], ['cont', S.cont], ['cfg', S.cfg]], S.sessao); }
    catch (e) { if (e.janela) perderJanela(); throw e; }
  }
  // D284: uma só janela da app de cada vez (Web Locks). Duas janelas (o ícone e um separador do Chrome) guardavam cada uma a lista inteira e a última
  // a gravar apagava os registos da outra. A janela nova pede a vez ANTES de ler o que está no disco; se estiver ocupada, só toma conta quando o
  // utilizador o diz, e lê tudo de novo do disco (nunca grava o que tem em memória). A «sessão» no disco apanha também os browsers sem Web Locks.
  function tomarJanela() {   // true se esta janela ficou com a app
    if (SEM_AUTO || !(navigator.locks && navigator.locks.request)) return Promise.resolve(true);   // nos testes e capturas (?teste=1, ?ver=) abrem-se muitas janelas: sem bloqueio
    const pedir = () => new Promise(res => {
      navigator.locks.request('mml-janela', { ifAvailable: true }, lock => { if (!lock) { res(false); return undefined; } res(true); return new Promise(() => {}); }).catch(perderJanela);
    });
    return pedir().then(tem => tem || new Promise(r => setTimeout(r, 800)).then(pedir));   // 2.ª tentativa: o bloqueio da janela que acabou de recarregar pode demorar a largar-se
  }
  function tomarPorAssalto() {
    return new Promise(res => {
      navigator.locks.request('mml-janela', { steal: true }, () => { res(); return new Promise(() => {}); }).catch(perderJanela);
    });
  }
  async function lerEstado() {   // tudo o que a app tem de seu vem do disco; ao mesmo tempo, esta janela passa a ser a «sessão» válida
    S.janelaPerdida = false;
    S.sessao = N.uuid(); await BDL.gravar('sessao', S.sessao);
    S.cfg = (await BDL.ler('cfg')) || null;
    S.registos = (await BDL.ler('registos')) || [];
    S.cont = Object.assign({ evt: 0, bat: 0, col: {}, emb: {}, doc: {} }, (await BDL.ler('cont')) || {});
  }
  function ecraJanela(titulo, texto, botao, fn) {
    const e = $('#ecra'); if (!e) return;
    e.replaceChildren(h('h2', {}, titulo), h('div', { class: 'info' }, texto), h('button', { class: 'btn', type: 'button', onclick: fn }, botao));
  }
  async function usarEstaJanela() {   // toma a vez e recarrega: a janela volta a ler tudo do disco e arranca limpa (sem edições, fotos ou temporizadores antigos)
    try { await tomarPorAssalto(); location.reload(); }
    catch (e) { console.error(e); aviso(e.utilizador ? e.message : 'Não consegui tomar conta da app: ' + e.message); }
  }
  function perderJanela() {
    if (S.janelaPerdida) return;
    S.janelaPerdida = true;
    ecraJanela('Esta janela foi substituída', 'A app foi aberta noutra janela e é nela que se regista. Nada do que está guardado se perdeu. Fechar esta janela; ou tocar em «Usar esta janela» para voltar a trabalhar aqui (a outra fica parada).', 'Usar esta janela', usarEstaJanela);
  }

  // ------------------------------------------------------------ pasta de sincronização (D198, D199)
  // Nos PCs (Chrome/Edge) a app liga-se UMA vez à pasta MML_Sincronizacao do OneDrive: envia para «Enviar» e lê as listas de «Listas»
  // sozinha. O browser guarda a ligação; se voltar a pedir licença (sessão nova), basta um toque em «Retomar a ligação à pasta».
  // Sem esta função (telemóvel, tablet): «Enviar» pela partilha para a pasta Enviar e «Atualizar listas» com o ficheiro da pasta Listas.
  const PASTA = { h: null, ok: false, pode: typeof window.showDirectoryPicker === 'function' && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) };   // no telemóvel o OneDrive não se liga a pastas (prova de 2026-12-01)
  async function pastaPermissao(pedir) {
    if (!PASTA.h) return false;
    try {
      let p = await PASTA.h.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted' && pedir) p = await PASTA.h.requestPermission({ mode: 'readwrite' });
      PASTA.ok = p === 'granted';
    } catch (e) { PASTA.ok = false; }
    return PASTA.ok;
  }
  async function escolherPasta() {
    try {
      const pasta = await window.showDirectoryPicker({ id: 'mml-sinc', mode: 'readwrite' });
      try { await pasta.getDirectoryHandle('Enviar'); await pasta.getDirectoryHandle('Listas'); } catch (e) {
        aviso('Esta pasta não tem «Enviar» e «Listas». Escolher a pasta MML_Sincronizacao, no OneDrive.'); return false;
      }
      PASTA.h = pasta; PASTA.ok = true; await BDL.gravar('pasta', pasta);
      await lerListasPasta(true);
      aviso(`Ligada à pasta ${pasta.name}: a app envia e recebe as listas sozinha.`, 'ok');
      return true;
    } catch (e) { if (e.name !== 'AbortError') aviso('Não consegui ligar à pasta: ' + e.message); return false; }
  }
  async function desligarPasta() { PASTA.h = null; PASTA.ok = false; await BDL.gravar('pasta', null); aviso('A app deixou de usar a pasta.', 'ok'); }
  async function carregarListas(d) {   // listas novas (da pasta ou de um ficheiro escolhido): guardam-se e gravam-se as confirmações (P83)
    N.carregarDados(d); await BDL.gravar('dados', d); await persistir();
  }
  async function lerListasPasta(mostrarErro) {   // true se trouxe listas mais recentes do que as do aparelho
    if (!PASTA.ok) return false;
    try {
      const f = await (await (await PASTA.h.getDirectoryHandle('Listas')).getFileHandle('mml_dados.json')).getFile();
      const d = JSON.parse(await f.text());
      if (S.dados && String(d.gerado_em) <= String(S.dados.gerado_em)) return false;
      await carregarListas(d); return true;
    } catch (e) { if (mostrarErro) aviso(e.utilizador ? e.message : 'Não consegui ler as listas da pasta Listas: ' + e.message); return false; }
  }
  async function enviarParaPasta(nome, texto) {
    const fh = await (await PASTA.h.getDirectoryHandle('Enviar')).getFileHandle(nome, { create: true });
    const w = await fh.createWritable(); await w.write(texto); await w.close();
  }
  function escolherFicheiroListas(depois) {   // telemóvel e tablet: o ficheiro mml_dados.json da pasta Listas (app do OneDrive)
    const f = h('input', { type: 'file' });   // sem filtro: no Android o OneDrive pode não dizer que é .json (o ficheiro confere-se ao ler)
    f.onchange = async () => {
      try { const d = JSON.parse(await f.files[0].text()); await carregarListas(d); aviso(`Listas de ${dataHora(d.gerado_em)} carregadas.`, 'ok'); (depois || inicio)(); }
      catch (e) { aviso(e.utilizador ? e.message : 'Não consegui ler o ficheiro: ' + e.message); }
    };
    return f;
  }
  // D250: listas automáticas pelo endereço do fluxo «MML Listas» (Configuração). GET simples, sem cabeçalhos (sem pedido prévio de CORS).
  // Ao abrir, ao voltar à app, depois de enviar e de 15 em 15 min com rede: em silêncio. Só o toque em «Atualizar listas» mostra o erro.
  let lendoLink = false;
  async function lerListasLink(mostrarErro) {   // 'novas' | 'iguais' | 'erro' | '' (sem endereço, sem rede ou já a ler)
    if (!S.cfg || !S.cfg.listas || lendoLink || (navigator.onLine === false && !mostrarErro)) return '';
    lendoLink = true;
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
    try {
      const r = await fetch(S.cfg.listas, { cache: 'no-store', signal: ac.signal });
      if (!r.ok) { const e = new Error(`O endereço das listas respondeu com o erro ${r.status}.`); e.utilizador = true; throw e; }
      const d = N.lerListasLink(await r.text());
      if (S.dados && String(d.gerado_em) <= String(S.dados.gerado_em)) return 'iguais';
      await carregarListas(d); return 'novas';
    } catch (e) {
      if (mostrarErro) aviso(e.utilizador ? e.message : 'Não consegui trazer as listas pelo endereço (' + (e.name === 'AbortError' ? 'sem resposta em 30 s' : 'sem rede ou endereço errado') + ').');
      return 'erro';
    } finally { clearTimeout(t); lendoLink = false; }
  }
  async function verListasLink() {   // em segundo plano: só redesenha o início (nunca um formulário a meio)
    if (await lerListasLink() === 'novas') { aviso(`Listas atualizadas (de ${dataHora(S.dados.gerado_em)}).`, 'ok'); if (emInicio && !edicao) inicio(); else mostrarFaixa(); }
  }
  async function atualizarListas() {
    if (S.cfg && S.cfg.listas) {
      aviso('A trazer as listas…', 'ok');
      const r = await lerListasLink(true);
      if (r === 'novas' || r === 'iguais') { aviso(r === 'novas' ? `Listas atualizadas (de ${dataHora(S.dados.gerado_em)}).` : `Já são as listas mais recentes (de ${dataHora(S.dados.gerado_em)}).`, 'ok'); return inicio(); }
      return ecra('Atualizar listas', h('div', { class: 'info' }, 'Não foi possível trazer as listas pelo endereço (rede ou fluxo). Pode escolher-se o ficheiro mml_dados.json da pasta MML_Sincronizacao › Listas (app do OneDrive).'),
        campo('Ficheiro mml_dados.json da pasta Listas', escolherFicheiroListas()), btn('Tentar outra vez', atualizarListas, 'sec'));
    }
    if (PASTA.h && (PASTA.ok || await pastaPermissao(true))) {
      const novo = await lerListasPasta(true);
      if (S.dados) aviso(novo ? `Listas atualizadas (de ${dataHora(S.dados.gerado_em)}).` : `Já são as listas mais recentes da pasta (de ${dataHora(S.dados.gerado_em)}).`, 'ok');
      return inicio();
    }
    escolherFicheiroListas().click();
  }
  function idadeTexto(hrs) { return hrs >= 48 ? `${Math.floor(hrs / 24)} dias` : `${Math.floor(hrs)} h`; }

  // ------------------------------------------------------------ campos
  const campo = (rotulo, el, ajuda) => h('div', {}, h('label', {}, rotulo, ajuda ? h('small', {}, ' · ' + ajuda) : null), el);
  // pesos de um saco: cada peso com o seu nome por cima e os dois lado a lado, também no telemóvel (D290)
  const linhaPesos = (titulo, r) => h('div', { class: 'cartao' }, h('div', { class: 't' }, titulo), h('div', { class: 'dois' }, campo('Cheio (bruto), kg', r.b), campo('Vazio (tara), kg', r.t)));
  const inp = (tipo, v, attrs) => h('input', Object.assign({ type: tipo, value: v == null ? '' : v }, tipo === 'number' ? { inputmode: 'decimal', step: 'any', min: '0' } : {}, attrs || {}));
  function sel(opcoes, v, vazio) {   // opcoes: [[valor, texto, grupo?]]
    const s = h('select', {});
    if (vazio != null) s.append(h('option', { value: '' }, vazio));
    const grupos = {};
    opcoes.forEach(([val, txt, grp]) => {
      const o = h('option', { value: val }, txt);
      if (grp) { (grupos[grp] = grupos[grp] || s.appendChild(h('optgroup', { label: grp }))).append(o); } else s.append(o);
    });
    if (v != null) s.value = v;
    return s;
  }
  function selLote(tipos, v, vazio, filtro) {
    const minha = (S.cfg || {}).fazenda;
    const ls = Object.values(I.lote).filter(l => (!tipos || tipos.includes(l.Lote_Tipo_ID)) && (!filtro || filtro(l)))
      .sort((a, b) => ((b.Fazenda_ID === minha) - (a.Fazenda_ID === minha)) || a.Fazenda_ID.localeCompare(b.Fazenda_ID) || a.Lote_ID.localeCompare(b.Lote_ID));
    return sel(ls.map(l => [l.Lote_ID, N.nomeLote(l.Lote_ID), (I.faz[l.Fazenda_ID] || {}).Fazenda_Nome || l.Fazenda_ID]), v, vazio == null ? 'Escolher…' : vazio);
  }
  const selPessoa = (v, vazio) => sel(Object.values(I.colab).sort((a, b) => String(a.Nome).localeCompare(String(b.Nome), 'pt')).map(c => [c.N_Mec, `${c.Nome} (${c.N_Mec})`]), v, vazio || 'Escolher…');
  const selEquip = (filtro, vazio) => sel(Object.values(I.equip).filter(filtro || (() => true)).map(e => [e.Equipamento_ID, N.rotuloEquip(e.Equipamento_ID)]), null, vazio || 'Escolher…');
  const btn = (txt, fn, cls) => h('button', { class: 'btn ' + (cls || ''), onclick: fn, type: 'button' }, txt);

  // ------------------------------------------------------------ caixa de pesquisa nas listas longas (D170): filtra ao escrever por nome, código, espécie e TaxID
  const MIN_PESQUISA = 10;
  const semAcentos = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  function textoPesquisa(o) {
    const v = o.value || '', partes = [o.text, v], it = I.item[v] || I.item[v.split('|')[2] || ''];
    const esp = it && I.esp[it.Especie_ID];
    if (esp) partes.push(esp.Nome_Comum_PT, esp.Nome_Cientifico, esp.NCBI_TaxID);
    const l = I.lote[v]; if (l) partes.push((I.faz[l.Fazenda_ID] || {}).Fazenda_Nome);
    if (I.esp[v]) partes.push(I.esp[v].Nome_Cientifico, I.esp[v].NCBI_TaxID);
    return semAcentos(partes.filter(x => x != null && x !== '').join(' '));
  }
  // o texto da caixa diz o que se pesquisa nesta lista (pedido do Luís, 2026-12-01): pessoas, máquinas, locais, produtos…
  function textoCaixa(s) {
    const conta = {}; let comEspecie = false;
    Array.from(s.options).forEach(o => { const v = o.value || ''; if (!v) return;
      const it = I.item[v] || I.item[v.split('|')[2] || ''];
      const k = I.colab[v] ? 'pessoa' : I.equip[v] ? 'maquina' : I.lote[v] ? 'local' : it ? 'produto' : I.esp[v] ? 'especie' : I.ativ[v] ? 'atividade' : I.arvore[v] ? 'arvore' : 'outro';
      if (it && it.Especie_ID) comEspecie = true;
      conta[k] = (conta[k] || 0) + 1; });
    const k = Object.keys(conta).sort((a, b) => conta[b] - conta[a])[0];
    return '🔍 ' + ({ pessoa: 'nome ou n.º mecanográfico', maquina: 'código ou nome da máquina', local: 'código ou nome do local (ou fazenda)',
      produto: comEspecie ? 'produto, código, espécie ou TaxID' : 'nome ou código do produto', especie: 'nome da espécie ou TaxID',
      atividade: 'código ou nome da atividade', arvore: 'código da árvore' }[k] || 'pesquisar') + '…';
  }
  function ligarPesquisa(s) {
    s.dataset.pesq = '1';
    const caixa = h('input', { type: 'search', class: 'pesq', placeholder: textoCaixa(s), autocomplete: 'off' });
    let snap = [];
    const fotografar = () => { snap = Array.from(s.options).map(o => ({ o, g: o.parentElement && o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label : null, t: textoPesquisa(o) })); };
    caixa.oninput = () => {
      if (!snap.length || Array.from(s.options).some(o => !snap.some(x => x.o === o))) fotografar();   // a lista foi refeita por outro campo
      const termos = semAcentos(caixa.value).split(/\s+/).filter(Boolean), antes = s.value, grupos = {};
      const vis = snap.filter(x => !x.o.value || termos.every(t => x.t.includes(t)));
      s.replaceChildren(...vis.map(x => { if (!x.g) return x.o; if (!grupos[x.g]) { grupos[x.g] = h('optgroup', { label: x.g }); grupos[x.g].dataset.novo = '1'; return grupos[x.g].appendChild(x.o) && grupos[x.g]; } grupos[x.g].append(x.o); return null; }).filter(Boolean));
      const comValor = vis.filter(x => x.o.value);
      if (antes && vis.some(x => x.o.value === antes)) s.value = antes;
      else if (comValor.length === 1) { s.value = comValor[0].o.value; if (s.onchange) s.onchange(); }
      else s.value = '';
      caixa.title = `${comValor.length} de ${snap.filter(x => x.o.value).length}`;
    };
    s.before(caixa);
  }
  function ligarPesquisas() {
    document.querySelectorAll('#ecra select:not([data-pesq])').forEach(s => { if (s.options.length > MIN_PESQUISA && s.parentElement) ligarPesquisa(s); });
  }

  // ------------------------------------------------------------ navegação
  // Editar (D169): cada ecrã que grava diz quem é (marcar); ao gravar guardam-se os valores dos campos, por ordem, e quantas linhas «+» se acrescentaram.
  // Para editar reabre-se o mesmo ecrã com o mesmo argumento e repõem-se os valores pela mesma ordem (cada lista refaz as seguintes, como à mão).
  let atual = null, edicao = null, navegacoes = 0;
  // Ecrãs que ganharam campos: um registo guardado pela app anterior repõe-se com os campos novos vazios (por defeito) no sítio certo.
  const CAMPOS_ANTIGOS = { colheita: [9, c => [...c.slice(0, 6), { v: '' }, { v: TARA_CAIXA }, ...c.slice(6)]] };   // P104 (D232): n.º de caixas e tara
  function marcar(chave, arg) { atual = { chave, arg: arg == null ? null : arg, mais: {} }; }
  const camposEcra = () => Array.from(document.querySelectorAll('#ecra input:not(.pesq):not([type=file]), #ecra select, #ecra textarea:not(.pesq)'));   // D203: as fotografias repõem-se à parte
  const botoesMais = () => Array.from(document.querySelectorAll('#ecra button')).filter(b => /^\+/.test(b.textContent.trim()));
  document.addEventListener('click', ev => {
    const b = ev.target.closest && ev.target.closest('#ecra button');
    if (b && atual && /^\+/.test(b.textContent.trim())) { const k = b.textContent.trim(); atual.mais[k] = (atual.mais[k] || 0) + 1; }
  }, true);
  function capturar() {
    return { chave: atual && atual.chave, arg: atual && atual.arg, mais: Object.assign({}, atual && atual.mais),
      campos: camposEcra().map(e => e.type === 'checkbox' ? { c: e.checked } : { v: e.value }) };
  }
  function restaurar(ui) {
    const conv = CAMPOS_ANTIGOS[ui.chave];
    if (conv && ui.campos.length === conv[0]) ui = Object.assign({}, ui, { campos: conv[1](ui.campos) });
    const falta = Object.assign({}, ui.mais);
    const carregarMais = () => botoesMais().forEach(b => { const k = b.textContent.trim(); while (falta[k] > 0) { falta[k]--; b.onclick(); } });
    carregarMais();
    for (let i = 0; i < ui.campos.length; i++) {
      const e = camposEcra()[i], x = ui.campos[i];
      if (!e) break;
      if ('c' in x) e.checked = x.c; else if (e.value !== x.v) e.value = x.v;
      if (e.readOnly) e.dataset.fixo = '1';
      if (e.onchange) e.onchange(); if (e.oninput) e.oninput();
      carregarMais();
    }
    atual.mais = Object.assign({}, ui.mais);
  }
  let emInicio = false;
  const listasAntigas = () => { const i = S.dados ? N.idadeListasHoras() : null; return i != null && i > N.LISTAS_ANTIGAS_H; };
  // D203 (P91): fotografias do problema. Cada fotografia reduz-se no aparelho (lado maior FOTO_LADO px, JPEG) antes de se guardar.
  const FOTO_LADO = 1280, FOTO_QUALIDADE = 0.72;
  const GUIA_FOTOS = 'Fotografar o problema, nunca pessoas. Máquina: 1) inteira, com a matrícula ou a placa; 2) o defeito de perto; 3) o contador. '
    + 'Edifício, cano, porta ou lâmpada: 1) o sítio, de longe; 2) o problema, de perto.';
  let fotosWidget = null;   // o bloco de fotografias do ecrã aberto (para repor as fotografias ao editar)
  async function reduzirFoto(ficheiro) {
    const url = URL.createObjectURL(ficheiro);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Não consegui abrir esta fotografia (é uma imagem?).')); i.src = url; });
      const k = Math.min(1, FOTO_LADO / Math.max(img.naturalWidth, img.naturalHeight)), cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(img.naturalWidth * k)); cv.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
      return cv.toDataURL('image/jpeg', FOTO_QUALIDADE);
    } finally { URL.revokeObjectURL(url); }
  }
  function blocoFotos() {
    const fotos = [], gal = h('div', {}), cont = h('div', { class: 'mut', style: 'font-size:14px' });
    const entrada = camara => {
      const i = h('input', { type: 'file', accept: 'image/*', style: 'display:none' });
      if (camara) i.setAttribute('capture', 'environment'); else i.multiple = true;
      i.onchange = async () => {
        const fs = Array.from(i.files || []); i.value = '';
        for (const f of fs) {
          if (fotos.length >= N.MAX_FOTOS) { aviso(`No máximo ${N.MAX_FOTOS} fotografias por registo.`); break; }
          try { fotos.push(await reduzirFoto(f)); } catch (e) { aviso(e.message); }
        }
        pintar();
      };
      return i;
    };
    const inCam = entrada(true), inGal = entrada(false);
    const bCam = h('button', { class: 'btn sec peq', type: 'button', onclick: () => inCam.click() }, '📷 Tirar fotografia');
    const bGal = h('button', { class: 'btn sec peq', type: 'button', onclick: () => inGal.click() }, '🖼 Escolher do aparelho');
    function pintar() {
      gal.replaceChildren(...fotos.map((d, i) => h('span', { class: 'foto', style: 'display:inline-block;position:relative;margin:6px 6px 0 0' },
        h('img', { src: d, alt: `fotografia ${i + 1}`, style: 'height:90px;border-radius:6px;border:1px solid #ccc;display:block' }),
        h('button', { type: 'button', title: 'tirar esta fotografia', style: 'position:absolute;top:2px;right:2px;border:0;border-radius:12px;background:#fff;color:var(--err);font-size:16px;cursor:pointer',
          onclick: () => { fotos.splice(i, 1); pintar(); } }, '✕'))));
      cont.textContent = `${fotos.length} de ${N.MAX_FOTOS} fotografias`;
      bCam.disabled = bGal.disabled = fotos.length >= N.MAX_FOTOS;
    }
    pintar();
    fotosWidget = { fotos, repor: lista => { fotos.splice(0, fotos.length, ...(lista || []).filter(x => x.dados).map(x => 'data:image/jpeg;base64,' + x.dados)); pintar(); } };
    return { fotos, elementos: [h('div', { style: 'margin-top:10px;font-weight:bold' }, 'Fotografias (opcional, até ' + N.MAX_FOTOS + ')'), h('div', { class: 'info' }, GUIA_FOTOS),
      h('div', {}, bCam, ' ', bGal), inCam, inGal, gal, cont] };
  }
  function ecra(titulo, ...conteudo) {
    navegacoes++;
    fotosWidget = null;
    if (edicao && navegacoes > edicao.nav) { N.repor(edicao.ret); edicao = null; aviso('Edição cancelada: o registo ficou como estava.', 'ok'); }
    const manterPosicao = $('#titulo').textContent === (titulo || 'Mamaland · Registo');   // o mesmo ecrã a refazer-se (ex.: «Registos» depois de apagar) fica onde estava
    $('#titulo').textContent = titulo || 'Mamaland · Registo';
    $('#voltar').hidden = !titulo;
    const m = $('#ecra'); m.replaceChildren(...conteudo.flat(Infinity).filter(Boolean));   // listas dentro de listas (ex.: «Enviados», melhoria 17)
    if (!manterPosicao) window.scrollTo(0, 0);   // D284: ao mudar de ecrã a página volta ao topo (estava dentro de um comentário)
    const n = S.dados ? N.porEnviar().length : 0, fb = S.dados ? N.enviadosForaDaBD() : { espera: [], rejeitados: [] }, nc = fb.espera.length, nr = fb.rejeitados.length;
    mostrarFaixa();
    $('#estado').innerHTML = S.cfg ? `${S.cfg.tablet} · ${N.nomePessoa(S.cfg.n_mec).split(' ')[0] || ''}<br>${nr ? '<b>⚠ ' + nr + ' rejeitado(s)</b>' : n ? n + ' por enviar' : nc ? nc + ' por confirmar' : 'tudo confirmado'}${S.dados && S.dados.gerado_em ? (listasAntigas() ? `<br><b>⚠ listas de há ${idadeTexto(N.idadeListasHoras())}</b>` : '<br>listas de ' + String(S.dados.gerado_em).slice(8, 10) + '/' + String(S.dados.gerado_em).slice(5, 7) + ' ' + String(S.dados.gerado_em).slice(11, 16)) : ''}` : '';
    emInicio = false;
  }
  async function registar(fn, repetir) {
    try {
      const ui = capturar(), r = fn();
      if (ui.chave) r.ui = ui;
      edicao = null;   // gravado: o antigo (se era uma edição) fica substituído por este
      await persistir();
      sucesso(r, repetir);
    } catch (e) {
      if (e.utilizador) aviso(e.message); else { aviso('Erro inesperado: ' + e.message); throw e; }
    }
  }
  // D192: alerta que NÃO impede de gravar. Mostra a situação, sugere uma observação (a mesma do ecrã) e deixa guardar ou voltar a corrigir.
  function registarComAlerta(alerta, obs, fn, repetir) {
    document.querySelectorAll('#alerta-registo').forEach(x => x.remove());
    const txt = alerta();
    if (!txt) return registar(fn, repetir);
    const nota = h('textarea', { class: 'pesq', placeholder: 'motivo (opcional)' });
    nota.value = obs.value; nota.oninput = () => { obs.value = nota.value; }; obs.oninput = () => { nota.value = obs.value; };
    const cx = h('div', { class: 'cartao', id: 'alerta-registo' }, h('div', { class: 't' }, 'Atenção'), h('div', { class: 's' }, txt),
      campo('Observação', nota, 'opcional: quem souber o motivo escreve-o aqui'),
      btn('Guardar', () => registar(fn, repetir)), btn('Voltar e corrigir', () => cx.remove(), 'sec'));
    $('#ecra').append(cx); cx.scrollIntoView();
  }
  function sucesso(r, repetir) {
    const seg = r.tipo === 'seguimento';   // mudança de estado (GES-04): não há código a escrever nem «registo igual» (D247)
    const codigos = seg ? [] : r.codigos || (r.codigo ? [r.codigo] : []);
    ecra('Registo guardado',
      h('div', { class: 'cartao' }, h('div', { class: 't' }, '✔ ' + r.resumo), h('div', { class: 's' }, 'Guardado neste aparelho. Enviar no fim do dia em «Os meus registos».')),
      codigos.length ? h('div', { class: 'info' }, r.tipo === 'guia' ? 'Número da guia: escrever no papel que segue com a mercadoria.' :
        r.tipo === 'divisao' ? 'Escrever já cada código no seu saco novo, pela ordem em que se pesaram. A etiqueta vem depois, do escritório:' :
        r.tipo === 'embalagem' ? 'Escrever estes códigos nas embalagens (um por saco ou caixa):' :
        r.tipo === 'enxertia' ? 'Escrever este código na etiqueta do tabuleiro ou do lote de mudas enxertadas:' : r.tipo === 'garfos' ? 'Escrever este código nos garfos (ou no saco que os guarda):' : r.tipo === 'inventario_mudas' ? 'Escrever este código na etiqueta do tabuleiro ou do lote de mudas contado:' :
        r.tipo === 'entrada_cofre' ? 'Escrever este código no saco das sementes (ou num papel junto dos rizomas):' : r.tipo === 'material' ? 'Escrever este código na guia ou na fatura recebida e arquivá-la:' : r.tipo === 'pedido_material' ? 'Número do pedido (para perguntar por ele ou referir na receção):' : r.tipo === 'sementes_arvore' ? 'Escrever este código na etiqueta do saco (ou pedir ao escritório a etiqueta com QR) e levar o saco para o cofre:' : 'Escrever este código na ficha e na placa do lote:') : null,
      codigos.map(c => h('div', { class: 'codigo' }, c)),
      r.diferenca != null && Math.abs(r.diferenca) > 5 ? h('div', { class: 'info' }, `Diferença de ${N.fmt(r.diferenca)} L em relação ao saldo do sistema: comunicar à chefia hoje.`) : null,
      r.tipo === 'guia' ? btn('Imprimir guia', () => imprimirGuia(r)) : null,
      seg ? btn(r.seg_k === 'RQ' ? 'Pedidos de material' : 'Avarias em aberto', () => listaSeg(r.seg_k || 'AV')) : null,
      repetir && !seg ? btn('Novo registo igual', repetir, r.tipo === 'guia' ? 'sec' : '') : null, btn('Início', inicio, 'sec'));
  }

  // ------------------------------------------------------------ início
  function inicio() {
    if (!S.dados) return semDados();
    if (!S.cfg || !S.cfg.tablet) return configuracao();
    if (precisaQuem()) return quemRegista();
    const nProc = N.stockPara('PRO-02').length, nEmb = N.stockPara('PRO-03').length, nGuias = N.guiasAbertas().length, nEnv = N.porEnviar().length, nGuiasM = N.guiasDeMudas().length, nFer = N.ferramentasFora().length, nAbertos = k => new Set(((k === 'AV' ? N.seguimento().avarias : N.seguimento().requisicoes) || []).filter(l => !((N.seguimento().fechados || {})[k] || []).includes(l.estado)).map(l => l.id)).size, nAv = nAbertos('AV'), nRq = nAbertos('RQ');   // D246, D248
    const fora = N.enviadosForaDaBD(), nConf = fora.espera.length;
    const tile = (ic, txt, sub, fn, cls) => h('button', { class: 'tile ' + (cls || ''), onclick: fn }, h('span', { class: 'ic' }, ic), h('span', {}, txt, h('br'), h('small', {}, sub)));
    ecra('', avisoEnviados(),
      PASTA.h && !PASTA.ok ? h('div', { class: 'cartao' }, h('div', { class: 't' }, 'A app está ligada à pasta de sincronização, mas o browser pede licença outra vez.'),
        btn('Retomar a ligação à pasta', async () => { if (await pastaPermissao(true)) { await lerListasPasta(true); aviso('Ligação à pasta retomada.', 'ok'); } inicio(); })) : null,
      listasAntigas() ? h('div', { class: 'info' }, `As listas deste aparelho são de há ${idadeTexto(N.idadeListasHoras())} (${dataHora(S.dados.gerado_em)}). Tocar em «Atualizar listas». `
        + 'Se continuarem antigas, o PC do escritório pode estar desligado: avisar o escritório. Os registos ficam guardados neste aparelho.') : null,
      linhaQuem(), linhaEstado(),
      h('h2', {}, 'O meu dia'),   // D250: o que se usa todos os dias fica em cima (exemplo aprovado em trabalho/app_10c)
      h('div', { class: 'grelha' },
        tile('📤', 'Os meus registos', fora.rejeitados.length ? `${fora.rejeitados.length} rejeitado(s): Corrigir` : nEnv ? `${nEnv} por enviar` : nConf ? `${nConf} à espera de confirmação` : 'tudo confirmado na BD', registos, nEnv || fora.semRecibo.length || fora.rejeitados.length ? 'aviso' : ''),
        tile('🔄', 'Atualizar listas', S.cfg.listas ? 'pelo endereço (também sozinho)' : PASTA.ok ? 'da pasta (também sozinho)' : 'ficheiro da pasta Listas', atualizarListas, listasAntigas() ? 'aviso' : ''),
        tile('📝', 'Outra atividade', 'campo, viveiro, oficina…', atividade),
        tile('⚠️', 'Reportar problema', 'avaria, lâmpada, cano, porta…', () => atividade('MNT-04'))),   // D202: só reporta; a manutenção faz a triagem
      h('h2', {}, 'Produção'),   // ícones: um por botão, sem repetidos (Luís, 2026-12-10, app 2026-12-10b)
      h('div', { class: 'grelha' },
        tile('🧺', 'Colheita', 'cacau, banana e outros frutos', colheita, 'dest'),
        tile('🔥', 'Processamento', nProc ? `${nProc} à espera` : 'quebra, fermentação, secagem', processamento),
        tile('📦', 'Embalagem', nEmb ? `${nEmb} por embalar` : 'sacos e caixas', embalagem),
        tile('⚖️', 'Dividir saco', 'um saco em sacos mais pequenos', dividir)),
      h('h2', {}, 'Viveiro e indústria'),
      h('div', { class: 'grelha' },
        tile('🌱', 'Mudas', nGuiasM ? `${nGuiasM} guia(s) de mudas a caminho` : 'cofre, semear, carregar, plantar', mudas, nGuiasM ? 'aviso' : 'dest'),
        tile('🌿', 'Biopot', 'substrato, tubos e sementeira', biopot),
        tile('🌳', 'Enxertia', 'garfo na muda (CCN51)', enxertia),
        tile('✂️', 'Garfos recebidos', 'entrada de garfos comprados', garfos),
        tile('🧪', 'Biofertilizante', 'charume e produto feito', biofertilizante)),
      h('h2', {}, 'Avarias e manutenção'),   // D248
      h('div', { class: 'grelha' },
        tile('🛠️', 'Avarias em aberto', nAv ? `${nAv} em aberto` : 'estado no escritório', () => avariasAbertas())),   // D248
      h('h2', {}, 'Armazém e inventários'),   // melhoria 22: dois botões; por baixo, LOG-04 (contagem), VIV-03 (mudas) e CAM-08 (árvores); D245: Receber material
      h('div', { class: 'grelha' },
        tile('🙋', 'Pedir material', 'peças, ferramentas, consumíveis', pedirMaterial),   // D246
        tile('📋', 'Pedidos de material', nRq ? `${nRq} em aberto` : 'estado no escritório', () => pedidosAbertos()),   // D246, D248
        tile('🛒', 'Receber material', 'compra SAP, guia interna, avulsa', material),
        tile('🧮', 'Contagem de armazém', 'ferramentas e materiais', () => contagem('armazem')),
        tile('🌾', 'Inventário biológico', 'sementes, mudas e árvores', inventarioBio),
        tile('🧰', 'Ferramentas do dia', nFer ? `${nFer} por devolver` : 'entregar e receber (FRM-ARM-03)', ferramentas, nFer ? 'aviso' : ''),   // D234
        tile('📊', 'Stock', 'o que há e onde', stock)),   // D250: Stock passa para «Armazém»
      h('h2', {}, 'Transporte e combustível'),
      h('div', { class: 'grelha' },
        tile('🚚', 'Guia de transporte', 'expedir mudas, cacau, materiais', guia),
        tile('🎁', 'Entregar sacos', 'oferta ou venda, sem guia', entregarSacos),
        tile('📥', 'Receber guia', nGuias ? `${nGuias} por receber` : 'conferir à chegada', receber, nGuias ? 'aviso' : ''),
        tile('⛽', 'Combustível', 'abastecer, encher, conferir', combustivel)),
      h('h2', {}, 'Aparelho'),
      h('div', { class: 'grelha' },
        tile('⚙️', 'Configuração', `dados de ${String(S.dados.gerado_em).slice(0, 10)}`, configuracao)));
    emInicio = true;
  }
  // D250 (D): uma linha com o estado dos registos e a idade das listas; tocar leva a «Os meus registos». Enviar continua a ser decisão da pessoa.
  function quandoListas() {
    const g = String(S.dados.gerado_em || '');
    if (!g) return '';
    if (listasAntigas()) return ` · ⚠ listas de há ${idadeTexto(N.idadeListasHoras())}`;
    return ' · listas ' + (g.slice(0, 10) === N.hoje() ? 'de hoje, ' + g.slice(11, 16) : `de ${g.slice(8, 10)}/${g.slice(5, 7)} ${g.slice(11, 16)}`);
  }
  function linhaEstado() {
    const n = N.porEnviar().length, f = N.enviadosForaDaBD(), q = quandoListas();
    const [cls, txt] = f.rejeitados.length ? ['mal', `⚠ ${f.rejeitados.length} registo(s) rejeitado(s): tocar aqui para corrigir`]
      : n ? ['aviso', `📤 ${n} registo(s) por enviar: tocar aqui para enviar`]
      : f.espera.length ? ['espera', `⏳ ${f.espera.length} à espera de confirmação da BD`] : ['ok', '✔ Tudo confirmado na BD'];
    return h('button', { class: 'linha-estado ' + cls, type: 'button', id: 'linha-estado', onclick: registos }, txt + q);
  }
  // D250 (B): quem está a registar à vista, com «Mudar»; uma vez por dia, ao abrir, a app pergunta (com a pessoa de ontem já escolhida)
  function linhaQuem() {
    return h('div', { class: 'linha-quem', id: 'linha-quem' }, 'A registar: ', h('b', {}, `${S.cfg.n_mec} · ${N.nomePessoa(S.cfg.n_mec)}`), ' ',
      h('button', { class: 'btn sec peq', type: 'button', onclick: () => quemRegista(true) }, 'Mudar'));
  }
  const precisaQuem = () => !!(S.cfg && S.cfg.tablet && S.cfg.quem_em !== N.hoje());
  function quemRegista(mudar) {
    const pes = selPessoa(S.cfg.n_mec);
    ecra(mudar ? 'Quem regista' : '',
      h('h1', {}, 'Quem regista hoje neste aparelho?'),
      h('div', { class: 'info' }, `Os registos ficam com o número de quem os faz. Aparelho ${S.cfg.tablet}.`),
      campo('Quem regista', pes),
      btn('Continuar', async () => {
        if (!pes.value) return aviso('Escolher a pessoa.');
        S.cfg = Object.assign({}, S.cfg, { n_mec: pes.value, quem_em: N.hoje() }); await persistir(); inicio();
      }));
  }
  function semDados() {
    ecra('', h('h1', {}, 'Primeira utilização'),
      h('div', { class: 'info' }, 'Falta carregar as listas (lotes, produtos, pessoas). Estão na pasta MML_Sincronizacao, no OneDrive (partilhada pelo escritório).'),
      PASTA.pode ? [h('h2', {}, 'Neste PC'), h('div', { class: 's' }, 'Ligar a app à pasta MML_Sincronizacao uma vez: depois envia e recebe as listas sozinha.'),
        btn('Ligar à pasta MML_Sincronizacao', async () => { if (await escolherPasta() && S.dados) inicio(); })] : null,
      h('h2', {}, PASTA.pode ? 'Ou escolher o ficheiro' : 'Escolher o ficheiro'),
      campo('Ficheiro mml_dados.json da pasta Listas', escolherFicheiroListas()));
  }
  function configuracao() {
    const c = S.cfg || {};
    const tab = sel(S.dados.tabelas.Dispositivo.filter(d => d.Dispositivo_ID !== 'T00' && N.sim(d.Ativo == null ? 'S' : d.Ativo)).map(d => [d.Dispositivo_ID, `${d.Dispositivo_ID} · ${d.Descricao || ''}`]), c.tablet, 'Escolher…');
    const pes = selPessoa(c.n_mec);
    const faz = sel(S.dados.tabelas.Fazenda.map(f => [f.Fazenda_ID, f.Fazenda_Nome]), c.fazenda, 'Todas');
    const f = escolherFicheiroListas(configuracao);
    const env = inp('password', c.envio || '', { placeholder: 'https://… (do fluxo «MML Enviar»)', autocomplete: 'off' });   // S3b (D218): fica só neste aparelho
    const lis = inp('password', c.listas || '', { placeholder: 'https://… (do fluxo «MML Listas»)', autocomplete: 'off' });   // D250: fica só neste aparelho
    ecra('Configuração',
      h('div', { class: 'info' }, 'Cada aparelho tem o seu número (T01, T02…). Dois aparelhos nunca podem usar o mesmo: os códigos dos registos dependem dele.'),
      campo('Este aparelho', tab), campo('Quem regista', pes), campo('Fazenda habitual', faz, 'aparece primeiro nas listas'),
      campo('Envio automático (endereço)', env, 'se estiver preenchido, «Enviar» manda o ficheiro sozinho quando houver rede; vazio = como até agora'),
      campo('Listas automáticas (endereço)', lis, 'se estiver preenchido, as listas chegam sozinhas quando houver rede; vazio = «Atualizar listas» com o ficheiro'),
      btn('Guardar', async () => {
        if (!tab.value || !pes.value) return aviso('Escolher o aparelho e a pessoa.');
        if (env.value.trim() && !N.enderecoEnvioValido(env.value)) return aviso('O endereço do envio automático não é válido: copiar outra vez o endereço do fluxo (começa por https://).');
        if (lis.value.trim() && !N.enderecoEnvioValido(lis.value)) return aviso('O endereço das listas automáticas não é válido: copiar outra vez o endereço do fluxo «MML Listas» (começa por https://).');
        if (c.tablet && c.tablet !== tab.value && S.registos.some(r => !r.enviado)) return aviso('Há registos por enviar feitos como ' + c.tablet + ': enviar primeiro.');
        const novaLis = lis.value.trim() && lis.value.trim() !== c.listas;
        S.cfg = Object.assign({}, c, { tablet: tab.value, n_mec: pes.value, fazenda: faz.value, envio: env.value.trim() || undefined, listas: lis.value.trim() || undefined, quem_em: N.hoje() });   // D250: guarda os outros campos
        await persistir(); aviso('Configuração guardada.', 'ok'); inicio();
        if (novaLis) { const r = await lerListasLink(true); if (r === 'novas' || r === 'iguais') { aviso(`Listas automáticas ligadas (listas de ${dataHora(S.dados.gerado_em)}).`, 'ok'); if (emInicio) inicio(); } }
      }),
      h('h2', {}, 'Dados (listas e stock)'),
      h('div', { class: 'cartao' }, h('div', { class: 't' }, `Dados de ${String(S.dados.gerado_em).slice(0, 16).replace('T', ' ')}`),
        h('div', { class: 's' }, `Esquema ${S.dados.esquema} · ${S.dados.tabelas.Lote.length} locais · ${S.dados.tabelas.Item.length} produtos e materiais · app ${N.VERSAO_APP}`)),
      campo('Atualizar com um ficheiro mml_dados.json mais recente', f, 'da pasta Listas (MML_Sincronizacao, no OneDrive)'),
      h('h2', {}, 'Sincronização (pasta MML_Sincronizacao)'),
      PASTA.pode ? h('div', { class: 'cartao' },
        h('div', { class: 't' }, PASTA.h ? `Ligada à pasta ${PASTA.h.name}${PASTA.ok ? '' : ' (o browser pede licença: «Retomar» no início)'}` : 'Não ligada'),
        h('div', { class: 's' }, PASTA.h ? '«Enviar» põe o ficheiro na pasta Enviar e as listas chegam sozinhas da pasta Listas.' : 'Ligar para enviar e receber as listas sozinha (só neste PC).'),
        PASTA.h ? btn('Desligar da pasta', async () => { await desligarPasta(); configuracao(); }, 'sec peq') : btn('Ligar à pasta MML_Sincronizacao', async () => { await escolherPasta(); configuracao(); }))
        : h('div', { class: 'info' }, 'Neste aparelho: «Enviar» → escolher o OneDrive → pasta MML_Sincronizacao › Enviar. Para as listas: «Atualizar listas» → OneDrive → MML_Sincronizacao › Listas › mml_dados.json.'),
      h('div', { class: 'mut' }, `Identificador deste aparelho: ${String(S.aparelho || '').slice(0, 8)}`));
  }

  // ------------------------------------------------------------ colheita
  function colheita() {
    marcar('colheita');
    const esp = N.especiesComFruto();
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(N.locaisColheita()), esp: sel(esp.map(e => [e.Especie_ID, e.Nome, e.rota ? 'Produtos principais' : 'Outros frutos'])),
      vari: sel([], null, 'Escolher…'), q: inp('number'), peso: inp('number'), ncx: inp('number', '', { step: '1', min: '0' }), tara: inp('number', TARA_CAIXA, { step: '0.01', min: '0' }),
      arv: inp('number', '', { step: '1' }), ordem: inp('number', '', { step: '1', readonly: true, tabindex: '-1' }), obs: h('textarea', {}) };
    // P104 (D232): pesa-se com as caixas; a app mostra a conta e grava o pesado, as caixas e o líquido
    const conta = h('div', { class: 'mut' });
    const fazerConta = () => { const b = N.num(c.peso.value), n = N.num(c.ncx.value) || 0, t = N.num(c.tara.value) || 0;
      conta.textContent = b == null ? 'Peso dos frutos = peso pesado − n.º de caixas × peso de cada caixa.'
        : b - n * t <= 0 ? `⚠ As caixas (${n} × ${N.fmt(t, 2)} kg) pesam o mesmo ou mais do que o peso pesado: conferir os números.`
        : `Peso dos frutos = ${N.fmt(b - n * t, 2)} kg` + (n ? ` (${N.fmt(b, 2)} − ${n} × ${N.fmt(t, 2)})` : ' (sem caixas)'); };
    c.peso.oninput = c.ncx.oninput = c.tara.oninput = fazerConta;
    const cxVar = campo('Tipo (variedade)', c.vari, 'uma colheita = um só tipo'), rotQ = h('label', {}), cxPeso = campo('Peso pesado (kg)', c.peso, 'com as caixas, se foi pesado');
    const cxCaixas = h('div', {}, h('div', { class: 'dois' }, campo('N.º de caixas na balança', c.ncx, '0 ou vazio se não se usaram'), campo('Peso de cada caixa (kg)', c.tara, 'caixa vazia')), conta);
    const cod = h('div', { class: 'codigo' }, '—');
    function atualizar() {
      const e = esp.find(x => x.Especie_ID === c.esp.value), it = e && I.item[e.Item_ID];
      const vs = S.dados.tabelas.Variedade.filter(v => v.Especie_ID === c.esp.value);
      if (c.vari.dataset.esp !== c.esp.value) { c.vari.replaceChildren(h('option', { value: '' }, 'Escolher…'), ...vs.map(v => h('option', { value: v.Variedade_ID }, v.Nome_Oficial))); c.vari.dataset.esp = c.esp.value; }
      cxVar.hidden = !vs.length;
      rotQ.textContent = it ? (it.Unidade_ID === 'kg' ? 'Peso colhido (kg)' : `Quantidade colhida (${it.Nome.toLowerCase()}, ${it.Unidade_ID})`) : 'Quantidade';
      cxPeso.hidden = cxCaixas.hidden = !it || it.Unidade_ID === 'kg';
      // D200: com n.º do tipo (cacau, banana) o código acaba no tipo; sem ele, no n.º de ordem (fixo só ao editar: mantém o n.º do registo antigo)
      const tc = N.tipoColheita(c.esp.value, c.vari.value);   // D205: sem variedades, o n.º da espécie (maracujá 501)
      if (!c.ordem.dataset.fixo) c.ordem.value = c.lote.value && !tc ? N.proximaColheitaLivre(c.data.value, c.lote.value) : '';
      const dia = String(c.data.value || '').replace(/-/g, '');
      cod.textContent = !c.lote.value || !c.data.value ? '—' : tc ? `COL-${dia}-${c.lote.value}-${tc}`
        : vs.length && !c.vari.value ? `COL-${dia}-${c.lote.value}-(escolher o tipo)` : N.codigoColheita(c.data.value, c.lote.value, N.num(c.ordem.value) || N.proximaColheitaLivre(c.data.value, c.lote.value));
    }
    [c.esp, c.lote, c.data, c.vari].forEach(x => { x.onchange = atualizar; });
    c.ordem.oninput = atualizar;
    ecra('Colheita',
      h('div', { class: 'dois' }, campo('Data', c.data), campo('Produto', c.esp)), campo('Lote (talhão)', c.lote, 'uma colheita = um só lote'), cxVar,
      h('div', { class: 'dois' }, h('div', {}, rotQ, c.q), cxPeso), cxCaixas, campo('N.º de árvores colhidas', c.arv, 'opcional'), h('div', { hidden: true }, c.ordem),   // melhoria 3: o n.º de ordem já está no código; fica escondido (a edição mantém-no)
      campo('Observações', c.obs), h('label', {}, 'Código desta colheita'), cod,
      btn('Guardar colheita', () => registar(() => N.colheita({ data: c.data.value, lote: c.lote.value, especie: c.esp.value, variedade: c.vari.value, quantidade: c.q.value,
        peso_bruto: c.peso.value, n_caixas: c.ncx.value, tara_caixa: c.tara.value, n_arvores: c.arv.value, ordem: c.ordem.value, obs: c.obs.value }), colheita)));
    atualizar(); fazerConta();
  }

  // ------------------------------------------------------------ processamento
  // lista de lotes de produção à espera (processamento e embalagem, D170): pesquisa por código ou talhão, filtro de datas, mais recentes primeiro
  const filtroDias = { mem: 'todas' };
  function listaEspera(titulo, ajuda, lista, cartao) {
    const dataDe = s => String(s.batch.Data_Criacao || '').slice(0, 10) || (String(s.batch.Codigo_Externo || '').match(/^COL-(\d{4})(\d\d)(\d\d)/) || []).slice(1).join('-');
    lista = lista.slice().sort((a, b) => dataDe(b).localeCompare(dataDe(a)) || String(b.batch.Codigo_Externo).localeCompare(String(a.batch.Codigo_Externo)));
    const q = h('input', { type: 'search', class: 'pesq', placeholder: '🔍 código, talhão ou produto…', autocomplete: 'off' });
    const dias = sel([['0', 'Hoje'], ['7', 'Últimos 7 dias'], ['30', 'Últimos 30 dias'], ['todas', 'Todas as datas']], filtroDias.mem);
    dias.dataset.pesq = '1';
    const caixa = h('div', {}), conta = h('div', { class: 'mut' });
    const mostrar = () => {
      filtroDias.mem = dias.value;
      const lim = dias.value === 'todas' ? '' : (() => { const d = new Date(); d.setDate(d.getDate() - Number(dias.value)); return `${d.getFullYear()}-${N.pad(d.getMonth() + 1, 2)}-${N.pad(d.getDate(), 2)}`; })();
      const termos = semAcentos(q.value).split(/\s+/).filter(Boolean);
      const vis = lista.filter(s => (!lim || dataDe(s) >= lim) && termos.every(t => semAcentos([s.batch.Codigo_Externo, s.batch.Batch_Codigo, s.batch.Lote_Origem_ID, s.Lote_ID, N.nomeItem(s.Item_ID)].join(' ')).includes(t)));
      conta.textContent = `${vis.length} de ${lista.length}`;
      caixa.replaceChildren(...(vis.length ? vis.map(cartao) : [h('div', { class: 'info' }, 'Nada com este filtro. Escolher «Todas as datas» ou apagar a pesquisa.')]));
    };
    q.oninput = mostrar; dias.onchange = mostrar;
    ecra(titulo, h('div', { class: 'mut' }, ajuda), h('div', { class: 'dois' }, q, dias), conta, caixa);
    mostrar();
  }
  function processamento() {
    const lista = N.stockPara('PRO-02');
    if (!lista.length) return ecra('Processamento', h('div', { class: 'info' }, 'Não há nada à espera de processamento. Primeiro regista-se a colheita.'), btn('Registar colheita', colheita));
    listaEspera('Processamento', 'Escolher o que foi processado. A app sabe qual é a etapa seguinte.', lista,
      s => h('div', { class: 'cartao', onclick: () => etapa(s), style: 'cursor:pointer' }, h('div', { class: 't' }, s.batch.Codigo_Externo || s.batch.Batch_Codigo, h('span', { class: 'etq' }, 'a seguir: ' + s.etapa.Etapa)),
        h('div', { class: 's' }, `${N.nomeItem(s.Item_ID)} · ${N.fmt(s.Qtd, 3)} ${I.item[s.Item_ID].Unidade_ID} · em ${N.nomeLote(s.Lote_ID)}`)));
  }
  function etapa(s) {
    marcar('etapa', { b: s.Batch_GUID, l: s.Lote_ID });
    const et = s.etapa, quebra = /quebra/i.test(et.Etapa), seca = /secagem/i.test(et.Etapa), tipos = String(et.Lote_Tipos || '').split(',');
    // D190: uma etapa com código próprio (Separação) pesa a entrada e o resíduo; a saída é a diferença (não se escreve)
    const sep = !!et.Prefixo_Codigo, res = et.Item_Residuo_ID || (quebra ? 'MAT-RES-001' : ''), nomeRes = res ? N.nomeItem(res) : '';
    const c = { ini: inp('date', N.hoje(), { max: N.hoje() }), fim: inp('date', N.hoje(), { max: N.hoje() }), local: selLote(tipos, tipos.includes(I.lote[s.Lote_ID].Lote_Tipo_ID) ? s.Lote_ID : null),
      ent: inp('number', sep ? Math.floor(s.Qtd * 1000 + 1e-6) / 1000 : ''), peso: inp('number'), casca: inp('number'), tara: inp('number'), dest: selLote(['CMP'], null, 'Não foi para uma cuba', sep ? l => N.cubaDoResiduo(l.Lote_ID, res) : null), hum: inp('number'), obs: h('textarea', {}) };
    // P80 (D195): na separação o refugo pesa-se no recipiente e pesa-se o recipiente vazio (tara); a app mostra a conta
    const conta = h('div', { class: 'info' });
    const fazerConta = () => { const b = N.num(c.casca.value), t = N.num(c.tara.value), e = N.num(c.ent.value);
      const rf = b > 0 && t != null && t < b ? Math.round((b - t) * 1000) / 1000 : b === 0 ? 0 : null;
      conta.replaceChildren(rf == null ? 'Refugo = peso bruto − tara. Selecionado = entrada − refugo.' : `Refugo = ${N.fmt(rf, 3)} kg · selecionado = ${e != null ? N.fmt(e - rf, 3) : '…'} kg (entrada − refugo)`); };
    if (sep) { c.casca.oninput = c.tara.oninput = c.ent.oninput = fazerConta; fazerConta(); }
    ecra(et.Etapa,
      h('div', { class: 'cartao' }, h('div', { class: 't' }, s.batch.Codigo_Externo || s.batch.Batch_Codigo),
        h('div', { class: 's' }, sep ? `Há ${N.fmt(s.Qtd, 3)} ${I.item[s.Item_ID].Unidade_ID} de ${N.nomeItem(s.Item_ID)} desta colheita. A app dá o código ${et.Prefixo_Codigo}- ao guardar.`
          : `Entra: ${N.fmt(s.Qtd, 3)} ${I.item[s.Item_ID].Unidade_ID} de ${N.nomeItem(s.Item_ID)} (tudo o que há)`)),
      h('div', { class: 'dois' }, campo('Começou em', c.ini), campo('Acabou em', c.fim)), campo('Onde', c.local, et.Notas || ''),
      sep ? campo('Peso à entrada (kg): é o peso seco da colheita', c.ent, 'só se baixa se separarem agora uma parte da colheita') : campo(`Peso à saída (kg) de ${N.nomeItem(et.Item_Saida_ID).toLowerCase()}`, c.peso),
      res && sep ? [h('div', { class: 'dois' }, campo(`${nomeRes}: peso bruto (kg)`, c.casca, 'pesado na balança com o recipiente; 0 se não houve'),
          campo('Tara do recipiente (kg)', c.tara, 'o recipiente vazio; 0 se não se usou')), conta, campo(`O ${nomeRes.toLowerCase().split(' ')[0]} foi para`, c.dest)]
        : res ? h('div', { class: 'dois' }, campo(`${nomeRes} (kg)`, c.casca, 'se foi pesada'), campo(`${quebra ? 'A casca' : 'O ' + nomeRes.toLowerCase().split(' ')[0]} foi para`, c.dest)) : null,
      seca ? campo('Humidade final (%)', c.hum, 'se foi medida') : null, campo('Observações', c.obs),
      btn('Guardar ' + et.Etapa.toLowerCase(), () => registar(() => N.processar({ batch: s.Batch_GUID, lote_stock: s.Lote_ID, data: c.ini.value, data_fim: c.fim.value, local: c.local.value,
        peso_entrada: c.ent.value, peso_saida: c.peso.value, residuo_destino: c.dest.value, humidade: c.hum.value, obs: c.obs.value,
        ...(sep ? { residuo_bruto: c.casca.value, residuo_tara: c.tara.value } : { residuo_kg: c.casca.value }),
        codigo_fixo: edicao ? edicao.ret.registo.codigo : null }), processamento)));
  }

  // ------------------------------------------------------------ embalagem
  function embalagem(jaEmbaladas) {
    jaEmbaladas = jaEmbaladas === true;
    const tudo = N.paraEmbalar(true), esg = tudo.filter(s => s.esgotado), lista = tudo.filter(s => !!s.esgotado === jaEmbaladas);
    const outra = jaEmbaladas ? btn('Ver o que está por embalar', () => embalagem(), 'sec') : esg.length ? btn(`Já toda embalada (${esg.length}): juntar um saco ou uma caixa`, () => embalagem(true), 'sec') : null;
    if (!lista.length) return ecra('Embalagem', h('div', { class: 'info' }, 'Não há produto pronto para embalar.'), outra);
    listaEspera('Embalagem', 'Escolher o que vai ser embalado. Um saco ou uma caixa leva produto de uma só colheita (no cacau, de uma só separação SEP-).', lista,
      s => h('div', { class: 'cartao', onclick: () => embalar(s), style: 'cursor:pointer' }, h('div', { class: 't' }, s.batch.Codigo_Externo || s.batch.Batch_Codigo, h('span', { class: 'etq' }, s.etapa.Prefixo_Codigo === 'CX' ? 'caixas' : 'sacos')),
        h('div', { class: 's' }, `${N.nomeItem(s.Item_ID)} · ${s.esgotado ? 'já toda embalada' : N.fmt(s.Qtd, 3) + ' kg por embalar'} · em ${N.nomeLote(s.Lote_ID)}`)));
    if (outra) $('#ecra').append(outra);
  }
  function embalar(s) {
    marcar('embalar', { b: s.Batch_GUID, l: s.Lote_ID });
    const nome = s.etapa.Prefixo_Codigo === 'CX' ? 'caixa' : 'saco', data = inp('date', N.hoje(), { max: N.hoje() }), obs = h('textarea', {}), linhas = h('div', {}), resto = h('div', { class: 'info' });
    const rows = [];
    function calc() {
      const t = rows.reduce((a, r) => a + Math.max(0, (N.num(r.b.value) || 0) - (N.num(r.t.value) || 0)), 0);
      const fica = s.Qtd - t;
      resto.textContent = `Embalado agora: ${N.fmt(t)} kg · ${fica < -0.0005 ? `${N.fmt(-fica, 3)} kg a mais do que havia` : `fica por embalar: ${N.fmt(fica)} kg`}`;
      resto.style.borderLeftColor = t > s.Qtd + 0.0005 ? 'var(--err)' : 'var(--o)';
    }
    function mais() {
      const r = { b: inp('number', '', { placeholder: 'kg' }), t: inp('number', rows.length ? rows[rows.length - 1].t.value : '', { placeholder: 'kg' }) };
      r.b.oninput = r.t.oninput = calc; rows.push(r);
      linhas.append(linhaPesos(`${nome} ${rows.length}`, r));
    }
    mais();
    const guarda = selLote(['ARM', 'IND', 'SEC'], N.armazemDe(s.Lote_ID) || s.Lote_ID, 'Escolher…');
    const dados = () => ({ batch: s.Batch_GUID, lote_stock: s.Lote_ID, data: data.value, embalagens: rows.map(r => ({ bruto: r.b.value, tara: r.t.value })), guardado: guarda.value, obs: obs.value,
      codigos_fixos: edicao ? edicao.ret.registo.codigos : null });
    ecra('Embalar ' + (s.batch.Codigo_Externo || ''), h('div', { class: 'cartao' }, h('div', { class: 't' }, N.nomeItem(s.Item_ID)), h('div', { class: 's' }, `${s.esgotado ? 'já toda embalada' : N.fmt(s.Qtd, 3) + ' kg por embalar'} · em ${N.nomeLote(s.Lote_ID)}`)),
      campo('Data', data), h('label', {}, `Peso de cada ${nome}`, h('small', {}, ' · bruto (cheio) e tara (vazio), em kg')), linhas,
      h('button', { class: 'btn sec peq', type: 'button', onclick: () => { mais(); calc(); } }, `+ outro ${nome}`), resto,
      campo(`Guardado em`, guarda, `onde ficam os ${nome}s; por defeito o armazém da fazenda`), campo('Observações', obs),
      btn('Guardar embalagem', () => registarComAlerta(() => N.alertaEmbalar(dados()), obs, () => N.embalar(dados()), () => embalagem())));
    calc();
  }

  // ------------------------------------------------------------ dividir um saco (D255) e entregar sacos sem guia (D283)
  function dividir() {
    const lista = N.embalagensEmStock();
    if (!lista.length) return ecra('Dividir saco', h('div', { class: 'info' }, 'Não há sacos em stock neste aparelho. Se o saco foi feito noutro aparelho, atualizar primeiro as listas.'));
    listaEspera('Dividir saco', 'Escolher o saco que se vai abrir.', lista,
      s => h('div', { class: 'cartao', onclick: () => dividirUm(s), style: 'cursor:pointer' }, h('div', { class: 't' }, s.batch.Codigo_Externo),
        h('div', { class: 's' }, `${N.nomeItem(s.Item_ID)} · ${N.fmt(s.Qtd, 3)} kg · em ${N.nomeLote(s.Lote_ID)}`)));
  }
  function dividirUm(s) {
    marcar('dividir', { b: s.Batch_GUID, l: s.Lote_ID });
    const nome = /^CX-/.test(s.batch.Codigo_Externo) ? 'caixa' : 'saco', data = inp('date', N.hoje(), { max: N.hoje() }), obs = h('textarea', {}), linhas = h('div', {}), resto = h('div', { class: 'info' }), rows = [];
    function calc() {
      const t = rows.reduce((a, r) => a + Math.max(0, (N.num(r.b.value) || 0) - (N.num(r.t.value) || 0)), 0), fica = s.Qtd - t;
      resto.textContent = `Tirado agora: ${N.fmt(t, 3)} kg · ${fica < -0.0005 ? `${N.fmt(-fica, 3)} kg a mais do que havia` : `ficam ${N.fmt(Math.max(0, fica), 3)} kg no ${s.batch.Codigo_Externo}`}`;
      resto.style.borderLeftColor = fica < -0.0005 ? 'var(--err)' : 'var(--o)';
    }
    function mais() {
      const r = { b: inp('number', '', { placeholder: 'kg' }), t: inp('number', rows.length ? rows[rows.length - 1].t.value : '', { placeholder: 'kg' }) };
      r.b.oninput = r.t.oninput = calc; rows.push(r);
      linhas.append(linhaPesos(`${nome} ${rows.length}`, r));
    }
    mais();
    const guarda = selLote(['ARM', 'IND', 'SEC', 'FAZ'], s.Lote_ID, 'Escolher…');
    const dados = () => ({ batch: s.Batch_GUID, lote_stock: s.Lote_ID, data: data.value, embalagens: rows.map(r => ({ bruto: r.b.value, tara: r.t.value })), guardado: guarda.value, obs: obs.value,
      codigos_fixos: edicao ? edicao.ret.registo.codigos : null });
    ecra('Dividir ' + s.batch.Codigo_Externo, h('div', { class: 'cartao' }, h('div', { class: 't' }, N.nomeItem(s.Item_ID)), h('div', { class: 's' }, `${N.fmt(s.Qtd, 3)} kg · em ${N.nomeLote(s.Lote_ID)}`)),
      campo('Data', data), h('label', {}, `Peso de cada ${nome} ${nome === 'caixa' ? 'nova' : 'novo'}`, h('small', {}, ' · bruto (cheio) e tara (vazio), em kg')), linhas,
      h('button', { class: 'btn sec peq', type: 'button', onclick: () => { mais(); calc(); } }, nome === 'caixa' ? '+ outra caixa' : '+ outro saco'), resto,
      campo('Guardado em', guarda, 'por defeito, onde já está o de origem'), campo('Observações', obs, 'sem nomes de pessoas'),
      btn('Guardar divisão', () => registarComAlerta(() => N.alertaDividir(dados()), obs, () => N.dividir(dados()), () => dividir())));
    calc();
  }
  function entregarSacos() {
    const ss = N.embalagensEmStock();
    if (!ss.length) return ecra('Entregar sacos', h('div', { class: 'info' }, 'Não há sacos em stock neste aparelho. Se foram feitos noutro aparelho, atualizar primeiro as listas.'));
    marcar('entregarSacos');
    const locais = [...new Set(ss.map(s => s.Lote_ID))].sort();
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), tipo: sel(Object.entries(N.ENTREGAS), null, 'Oferta ou venda?'), lote: sel(locais.map(l => [l, N.nomeLote(l)]), locais.length === 1 ? locais[0] : null, 'Escolher…'),
      quem: inp('text', '', { placeholder: 'pessoa ou entidade', autocomplete: 'off' }), papel: inp('text', '', { placeholder: 'n.º do papel, se houver' }), obs: h('textarea', {}) };
    const linhas = [], dL = h('div', {}), total = h('div', { class: 'info' }), lembrar = h('div', { class: 'info' }, 'Se a venda leva guia de transporte, não registar aqui: usar «Guia de transporte», que já tira os sacos do stock.');
    const doLocal = () => ss.filter(s => s.Lote_ID === c.lote.value);
    const conta = () => { const ids = new Set(linhas.map(x => x.value).filter(Boolean)), q = doLocal().filter(s => ids.has(s.Batch_GUID)); total.textContent = `Saem ${q.length} saco(s) inteiro(s) · ${N.fmt(q.reduce((a, s) => a + s.Qtd, 0), 3)} kg`; };
    const opcoes = () => doLocal().map(s => [s.Batch_GUID, s.rotulo]);
    const vazio = () => (c.lote.value ? 'Escolher o saco…' : 'Escolher primeiro onde estão');
    function mais() { const x = sel(opcoes(), null, vazio()); x.onchange = conta; linhas.push(x); dL.append(h('div', { class: 'cartao' }, x)); }
    c.lote.onchange = () => { linhas.forEach(x => { const v = x.value; x.replaceChildren(...sel(opcoes(), v, vazio()).childNodes); x.value = opcoes().some(o => o[0] === v) ? v : ''; }); conta(); };
    c.tipo.onchange = () => { lembrar.hidden = c.tipo.value !== 'VENDA'; };
    mais(); conta(); c.tipo.onchange();
    ecra('Entregar sacos', h('div', { class: 'info' }, 'Sacos que saem sem guia de transporte. Sai sempre o saco inteiro; para dar só uma parte, dividir primeiro o saco.'),
      h('div', { class: 'dois' }, campo('Data', c.data), campo('Oferta ou venda', c.tipo)), lembrar, campo('Onde estão os sacos', c.lote),
      h('h2', {}, 'Sacos'), dL, h('button', { class: 'btn sec peq', type: 'button', onclick: mais }, '+ outro saco'), total,
      campo('Quem recebe', c.quem, 'opcional; fica só na base de dados'), campo('Papel assinado', c.papel, 'opcional'), campo('Observações', c.obs, 'sem nomes de pessoas'),
      btn('Guardar entrega', () => registar(() => N.entregarSacos({ data: c.data.value, tipo: c.tipo.value, lote: c.lote.value, sacos: linhas.map(x => x.value), destinatario: c.quem.value, papel: c.papel.value, obs: c.obs.value }), entregarSacos)));
  }

  // ------------------------------------------------------------ guia de transporte
  // modo 'mudas' (D214, Mudas › Carregar): só mudas, da estufa ou do viveiro para a fazenda (FAZ: ficam lá até serem plantadas)
  // D222 (S10): quadro para assinar com o dedo (ou o rato). Vazio = sem assinatura (opcional, D192). Devolve a imagem em JPEG (fundo branco).
  function quadroAssinatura(titulo, ajuda) {
    const cv = h('canvas', { width: 600, height: 180, style: 'width:100%;max-width:600px;height:auto;border:1px solid #bbb;border-radius:8px;background:#fff;touch-action:none' });
    const cx = cv.getContext('2d'); let riscou = false, ant = null;
    const limpar = () => { cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.strokeStyle = '#111'; cx.lineWidth = 3; cx.lineCap = 'round'; riscou = false; };
    const ponto = e => { const b = cv.getBoundingClientRect(); return [(e.clientX - b.left) * cv.width / b.width, (e.clientY - b.top) * cv.height / b.height]; };
    cv.onpointerdown = e => { ant = ponto(e); cv.setPointerCapture(e.pointerId); };
    cv.onpointermove = e => { if (!ant) return; const p = ponto(e); cx.beginPath(); cx.moveTo(...ant); cx.lineTo(...p); cx.stroke(); ant = p; riscou = true; };
    cv.onpointerup = cv.onpointercancel = () => { ant = null; };
    limpar();
    return { el: h('div', { style: 'margin-top:8px' }, h('label', {}, titulo, h('small', {}, ' · ' + (ajuda || 'opcional'))), cv,
      h('div', {}, h('button', { class: 'btn sec peq', type: 'button', onclick: limpar }, 'Limpar'))), valor: () => riscou ? cv.toDataURL('image/jpeg', 0.6) : '' };
  }
  function guia(modo) {
    const soMudas = modo === 'mudas';
    marcar('guia', soMudas ? 'mudas' : null);
    const c = { num: inp('text', N.proximoDocumento('GT', false), { readonly: true }), papel: h('input', { type: 'checkbox', style: 'width:auto;min-height:0' }), data: inp('date', N.hoje(), { max: N.hoje() }),
      ori: soMudas ? selLote(null, null, 'Escolher…', l => N.stockMudas().some(s => s.Lote_ID === l.Lote_ID)) : selLote(null), tipoDest: sel([['i', 'Outro local da Mamaland'], ['e', 'Fora da Mamaland (cliente, porto…)']], 'i'),
      destL: soMudas ? selLote(['FAZ', 'EST', 'VIV']) : selLote(null), destT: inp('text', '', { placeholder: 'nome do destino' }), ent: inp('text', '', { placeholder: 'cliente ou entidade' }), fin: sel([['Interno', 'Interno'], ['Venda', 'Venda'], ['Processamento', 'Processamento']], 'Interno'),
      eq: selEquip(e => e.Matricula, 'Outra viatura'), mat: inp('text', '', { placeholder: 'matrícula' }), mot: selPessoa(null, 'Motorista de fora'), transp: inp('text', '', { placeholder: 'transportador / motorista de fora' }),
      hora: inp('time'), obs: h('textarea', {}) };
    const stockDiv = h('div', {}), livres = h('div', {}), linhasS = [], linhasL = [];
    const asE = quadroAssinatura('Assinatura de quem faz a guia'), asM = quadroAssinatura('Assinatura do motorista', 'opcional; o motorista assina ao levar a carga');
    const cxAs = h('div', {}, h('h2', {}, 'Assinaturas (guia interna)'), asE.el, asM.el);
    const cxDL = campo('Destino', c.destL), cxDT = h('div', { class: 'dois' }, campo('Destino', c.destT), campo('Cliente / entidade', c.ent)), cxMat = campo('Matrícula', c.mat), cxTr = campo('Transportador', c.transp);
    function vis() { const i = c.tipoDest.value === 'i'; cxDL.hidden = !i; cxAs.hidden = !i; cxDT.hidden = i; if (!i && c.fin.value === 'Interno') c.fin.value = 'Venda'; if (i) c.fin.value = 'Interno'; cxMat.hidden = !!c.eq.value; cxTr.hidden = !!c.mot.value; }
    function carregarStock() {
      linhasS.length = 0;
      const bat = N.batches(), ss = N.saldos().filter(s => s.Lote_ID === c.ori.value && I.item[s.Item_ID] && (!soMudas || I.item[s.Item_ID].Item_Tipo_ID === 'MUD'));
      if (soMudas && c.ori.value && !c.destL.value) {   // por defeito a «Fazenda em geral» da mesma fazenda
        const faz = Object.values(I.lote).find(l => l.Lote_Tipo_ID === 'FAZ' && l.Fazenda_ID === (I.lote[c.ori.value] || {}).Fazenda_ID);
        if (faz) c.destL.value = faz.Lote_ID;
      }
      stockDiv.replaceChildren(...(ss.length ? ss.map(s => {
        const q = inp('number', '', { placeholder: '0' }); linhasS.push({ s, q });
        const b = bat[s.Batch_GUID];
        return h('div', { class: 'linha' }, h('div', {}, h('b', {}, (b ? (b.Codigo_Externo || b.Batch_Codigo) + ' · ' : '') + N.nomeItem(s.Item_ID)), h('div', { class: 'mut' }, `há ${N.fmt(s.Qtd, 3)} ${I.item[s.Item_ID].Unidade_ID}`)), q);
      }) : [h('div', { class: 'mut' }, c.ori.value ? 'Não há stock registado neste local. Usar «Outros artigos».' : 'Escolher primeiro a origem.')]));
    }
    function maisLivre() {
      const r = { d: inp('text', '', { placeholder: 'o que é' }), q: inp('number', '', { placeholder: 'qtd' }), u: sel(S.dados.tabelas.Unidade_Medida.map(u => [u.Unidade_ID, u.Unidade_ID]), 'un') };
      linhasL.push(r); livres.append(h('div', { class: 'tres', style: 'margin-top:6px' }, r.d, r.q, r.u));
    }
    c.ori.onchange = carregarStock; c.tipoDest.onchange = c.eq.onchange = c.mot.onchange = vis;
    // melhoria 5: número automático e fixo; só uma guia já feita no bloco de papel leva o número do bloco (MML-GT-NNN, D155).
    // A caixa vem antes do número: ao editar repõe-se primeiro a caixa e depois o número gravado.
    c.papel.onchange = () => { c.num.readOnly = !c.papel.checked; c.num.value = c.papel.checked ? 'MML-GT-' : N.proximoDocumento('GT', false); };
    maisLivre();
    ecra(soMudas ? 'Carregar mudas' : 'Guia de transporte', soMudas ? h('div', { class: 'info' }, 'Mudas que saem da estufa ou do viveiro para a fazenda. Ficam na fazenda («Fazenda em geral») até serem plantadas: o lote do campo escolhe-se em Mudas › Plantar.')
      : h('div', { class: 'mut' }, 'Mudas, cacau, materiais e ferramentas que saem de um local. As mudas ficam em stock no destino até serem plantadas (Mudas › Plantar).'),
      h('label', { style: 'display:flex;gap:10px;align-items:center' }, c.papel, 'Passar para a app uma guia já feita no bloco de papel'),
      h('div', { class: 'dois' }, campo('🔒 N.º da guia', c.num, 'a app dá-o; só muda se a guia for do bloco em papel (MML-GT-NNN)'), campo('Data', c.data)), campo('Origem', c.ori),
      campo('Para onde vai', c.tipoDest), cxDL, cxDT, h('div', { class: 'dois' }, campo('Finalidade', c.fin), campo('Hora de saída', c.hora)),
      h('h2', {}, 'Transporte'), campo('Viatura', c.eq), cxMat, campo('Motorista', c.mot), cxTr,
      h('h2', {}, 'O que vai · do stock da origem'), stockDiv,
      h('h2', {}, 'Fora do inventário (só no papel da guia)'), h('div', { class: 'mut' }, 'Não mexe no stock. Para o que não está registado, ex.: ferramenta emprestada.'),
      livres, h('button', { class: 'btn sec peq', type: 'button', onclick: maisLivre }, '+ outro artigo'),
      campo('Observações', c.obs), cxAs,
      btn('Guardar guia', () => registar(() => N.guia({ assinaturas: c.tipoDest.value === 'i' ? { E: asE.valor(), M: asM.valor() } : {}, numero: c.num.value, data: c.data.value, origem: c.ori.value, destino_lote: c.tipoDest.value === 'i' ? c.destL.value : '', destino_texto: c.destT.value, entidade: c.ent.value,
        finalidade: c.fin.value, equipamento: c.eq.value, matricula: c.mat.value, motorista: c.mot.value, transportador: c.transp.value, hora_saida: c.hora.value, obs: c.obs.value,
        linhas_stock: linhasS.map(l => ({ Item_ID: l.s.Item_ID, Batch_GUID: l.s.Batch_GUID, qtd: l.q.value })), linhas_livres: linhasL.map(l => ({ descricao: l.d.value, qtd: l.q.value, unidade: l.u.value })) }), () => guia(modo))));
    vis(); carregarStock();
  }
  // Imprimir guia (D170; desenho de 2026-12-06 = o da guia do escritório, rev. 02): feita no aparelho, sem rede. Uma folha A4 com duas vias
  // (motorista e entrega) e linha de corte; com mais de 6 produtos, cada via numa folha. QR só com o n.º da guia (D221).
  // O nome do PDF (título da página ao imprimir) segue a regra do SharePoint: AAAAMMDD_<n.º da guia>.
  function imprimirGuia(r) {
    const d = r.tabelas.Documento[0], ls = r.tabelas.Documento_Linha;
    if (!d) return aviso('Este registo não tem guia.');
    const destino = d.Lote_Destino_ID ? N.nomeLote(d.Lote_Destino_ID) : [d.Destino_Texto, d.Entidade].filter(Boolean).join(' · ');
    const pessoa = n => n ? `${N.nomePessoa(n)} (${n})` : '';
    const viatura = [d.Equipamento_ID ? N.nomeEquip(d.Equipamento_ID) : '', d.Matricula].filter(Boolean).join(' · ');
    const dataPt = String(d.Data || '').split('-').reverse().join('/');
    const qr = N.qrSvg(d.Numero, '#173C30');
    const meia = ls.length <= 6;
    const c = (t, v, cl) => h('div', { class: 'c' + (cl ? ' ' + cl : '') }, h('small', {}, t), h('div', { class: 'v' }, v || ''));
    const sec = (n, t) => h('h2', {}, h('i', {}, n), t);
    const via = (titulo, nota) => h('div', { class: 'via' + (meia ? ' meia' : '') },
      h('div', { class: 'top' }, h('img', { src: 'logo.png', alt: 'Mamaland' }),
        h('div', { class: 'tit' }, h('div', { class: 'nv' }, titulo), h('b', {}, 'GUIA DE TRANSPORTE'), h('div', { class: 'sub' }, 'Produtos agrícolas, plantas e materiais'))),
      h('div', { class: 'id' }, h('div', { class: 'cx n' }, h('small', {}, 'N.º da guia'), h('b', {}, d.Numero)),
        h('div', { class: 'cx' }, h('small', {}, 'Data'), h('b', {}, dataPt)), h('div', { class: 'cx' }, h('small', {}, 'Hora de saída'), h('b', {}, d.Hora_Saida || '')),
        h('div', { class: 'qr', html: qr })),
      sec(1, 'Origem e destino'),
      h('div', { class: 'g g3' }, c('Origem', N.nomeLote(d.Lote_Origem_ID)), c('Destino', destino), c('Finalidade', d.Finalidade)),
      sec(2, 'Transporte'),
      h('div', { class: 'g g3' }, c('Viatura', viatura), c('Motorista', pessoa(d.Motorista_N_Mec) || d.Transportador), c('Responsável pela expedição', pessoa(d.Expedido_Por))),
      sec(3, 'Produtos transportados'),
      h('table', {}, h('tr', {}, h('th', { style: 'width:6%' }, 'N.º'), h('th', {}, 'Produto'), h('th', { class: 'r', style: 'width:13%' }, 'Qtd.'), h('th', { style: 'width:7%' }, 'Un.'), h('th', { style: 'width:15%' }, 'Recebido')),
        ls.map(l => h('tr', {}, h('td', {}, l.N_Linha), h('td', {}, l.Descricao + (l.Item_ID ? '' : ' (fora do inventário)')), h('td', { class: 'r' }, N.fmt(l.Quantidade, 3)), h('td', {}, l.Unidade_ID || ''), h('td', {}, ''))),
        Array.from({ length: Math.max(0, (meia ? 3 : 8) - ls.length) }, () => h('tr', { class: 'vazia' }, h('td', {}), h('td', {}), h('td', {}), h('td', {}), h('td', {})))),
      d.Observacao ? h('div', { class: 'obs' }, h('b', {}, 'Observações: '), d.Observacao) : null,
      h('div', { class: 'assin' }, [['Expedição', 'Expedido', pessoa(d.Expedido_Por)], ['Motorista', 'Motorista', pessoa(d.Motorista_N_Mec) || d.Transportador], ['Receção', 'Recebido', '']].map(([t, p, nome]) => {
        const img = N.assinaturaDe(r, p);   // D222: a assinatura feita no aparelho
        return h('div', { class: 'cx' }, h('small', {}, t), h('div', { class: 'ass' }, img ? h('img', { src: img }) : null), h('div', { class: 'nm' }, nome || 'Nome, data e hora')); })),
      h('div', { class: 'rod' }, h('span', {}, `Mamaland Angola · Guia de transporte · feita no aparelho ${d.Dispositivo_ID || ''}`), h('span', {}, nota)));
    const folha = h('div', { class: 'folha gt' }, via('VIA DO MOTORISTA', 'Acompanha a mercadoria; mostrar quando pedida.'),
      meia ? h('div', { class: 'corte' }, '✂ cortar aqui') : null, via('VIA DA ENTREGA', 'Fica com quem recebe.'));
    const imprimir = () => {
      const antes = document.title;
      document.title = `${String(d.Data || '').replace(/-/g, '')}_${d.Numero}`;
      window.addEventListener('afterprint', () => { document.title = antes; }, { once: true });
      window.print();
    };
    ecra('Imprimir guia', h('div', { class: 'nao-imprimir info' }, 'Ao gravar em PDF, o nome já vem certo: ' + `${String(d.Data || '').replace(/-/g, '')}_${d.Numero}.pdf`),
      h('div', { class: 'gt-ver' }, folha), h('div', { class: 'nao-imprimir' }, btn('Imprimir', imprimir), btn('Voltar aos meus registos', registos, 'sec')));
  }
  function receber() {
    const lista = N.guiasAbertas();
    if (!lista.length) return ecra('Receber guia', h('div', { class: 'info' }, 'Não há guias por receber. Se a guia foi feita noutro aparelho, atualizar primeiro os dados (Configuração).'));
    ecra('Receber guia', podeLerQR() ? btn('📷 Ler o QR da guia', () => lerQR(txt => {
      const d = N.guiaDoQR(txt);
      if (d) return receberUma(d);
      aviso(`A guia do QR (${String(txt).split('|')[0]}) não está por receber neste aparelho. Se foi feita noutro aparelho, atualizar primeiro os dados.`); receber();
    }, receber)) : null, ...lista.map(d => h('div', { class: 'cartao', onclick: () => receberUma(d), style: 'cursor:pointer' }, h('div', { class: 't' }, d.Numero), h('div', { class: 's' },
      `${String(d.Data).slice(0, 10)} · ${N.nomeLote(d.Lote_Origem_ID)} → ${N.nomeLote(d.Lote_Destino_ID)} · ${(d.linhas || []).length} linhas`))));
  }
  // P95 (D232): ler um QR com a câmara, dentro da app e sem bibliotecas de fora (BarcodeDetector do browser: Chrome/Edge no Android).
  // Num aparelho sem leitor o botão não aparece e escolhe-se a guia na lista, como antes.
  const podeLerQR = () => typeof window.BarcodeDetector === 'function' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  function lerQR(aoLer, voltar) {
    const video = h('video', { playsinline: '', muted: '', autoplay: '', style: 'width:100%;max-height:60vh;background:#000;border-radius:8px' });
    let parado = false, fluxo = null;
    const parar = () => { parado = true; if (fluxo) fluxo.getTracks().forEach(t => t.stop()); };
    ecra('Ler o QR da guia', h('div', { class: 'mut' }, 'Apontar a câmara ao QR da guia (no canto de cima da folha).'), video, btn('Cancelar', () => { parar(); voltar(); }, 'sec'));
    const det = new window.BarcodeDetector({ formats: ['qr_code'] });
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(s => { fluxo = s; video.srcObject = s; return video.play(); }).then(() => {
      const ciclo = () => {
        if (parado) return;
        if (!document.body.contains(video)) return parar();   // saiu do ecrã por outro caminho: desliga a câmara
        det.detect(video).then(r => { if (r.length && !parado) { parar(); aoLer(r[0].rawValue); } else setTimeout(ciclo, 250); }).catch(() => setTimeout(ciclo, 500));
      };
      ciclo();
    }).catch(e => { parar(); aviso('Não foi possível abrir a câmara: ' + (e && e.message || e)); voltar(); });
  }
  function receberUma(d) {
    marcar('receberUma', d.Documento_GUID);
    const data = inp('date', N.hoje(), { max: N.hoje() }), hora = inp('time'), obs = h('textarea', {}), qs = {}, asR = quadroAssinatura('Assinatura de quem recebe');
    ecra('Receber ' + d.Numero, h('div', { class: 'cartao' }, h('div', { class: 't' }, `${N.nomeLote(d.Lote_Origem_ID)} → ${N.nomeLote(d.Lote_Destino_ID)}`), h('div', { class: 's' }, 'Guia de ' + String(d.Data).slice(0, 10))),
      h('div', { class: 'dois' }, campo('Data de chegada', data), campo('Hora de chegada', hora)), h('h2', {}, 'Conferir: o que chegou'),
      (d.linhas || []).map(l => { qs[l.Linha_GUID] = inp('number', l.Quantidade); return h('div', { class: 'linha' }, h('div', {}, h('b', {}, l.Descricao || N.nomeItem(l.Item_ID)), h('div', { class: 'mut' }, `expedido: ${N.fmt(l.Quantidade, 3)} ${l.Unidade_ID || ''}`)), qs[l.Linha_GUID]); }),
      campo('Observações', obs, 'faltas, danos'), asR.el,
      btn('Confirmar receção', () => registar(() => N.receberGuia({ documento: d.Documento_GUID, data: data.value, hora_chegada: hora.value, obs: obs.value, assinatura: asR.valor(),
        recebido: Object.fromEntries(Object.entries(qs).map(([k, e]) => [k, e.value])) }))));
  }

  // ------------------------------------------------------------ ferramentas do dia (FRM-ARM-03, D234)
  // Entregar (manhã): uma linha por material com a pessoa que o leva e a assinatura dela; a fiel assina a entrega.
  // Devolver (fim do dia): cada linha fica OK, estragado ou não voltou; quem devolve assina e a fiel assina a receção.
  // Quem tem o quê: o que ainda está fora. O empréstimo não mexe no stock (D212 (3)).
  function ferramentas(aba) {
    aba = typeof aba === 'string' ? aba : 'e';
    marcar('ferramentas', aba);
    const nFora = N.ferramentasFora().length;
    const tabs = h('div', { class: 'tabs' }, [['e', '🧰 Entregar'], ['d', '↩️ Devolver' + (nFora ? ` (${nFora})` : '')], ['q', '👥 Quem tem o quê']]
      .map(([k, t]) => h('button', { class: aba === k ? 'on' : '', onclick: () => ferramentas(k) }, t)));
    const data = inp('date', N.hoje(), { max: N.hoje() }), hora = inp('time'), obs = h('textarea', {}), asF = quadroAssinatura('Assinatura da fiel de armazém');
    const ajudaReporta = `Material estragado ou que não voltou: chamar ${N.quemReporta()} para o reportar em «⚠ Reportar problema».`;
    if (aba === 'e') {
      const minha = (S.cfg || {}).fazenda, arms = N.armazens();
      const arm = selLote(['ARM'], (arms.find(l => l.Fazenda_ID === minha) || arms.find(l => l.Lote_ID === 'ARM-002') || {}).Lote_ID || null);
      const caixa = h('div', {}), linhas = [];
      const opcoes = () => N.ferramentasDoArmazem(arm.value).map(i => [i.Item_ID, `${i.Nome}${i.Qtd ? ` · há ${N.fmt(i.Qtd, 3)}` : ''}`, N.TIPOS_FERRAMENTA.includes(i.Tipo) ? ((I.itemTipo[i.Tipo] || {}).Nome || 'Ferramentas') : 'Outro material do armazém']);
      function maisLinha() {
        const l = { item: sel(opcoes(), null, 'Escolher…'), desc: inp('text', '', { placeholder: 'o que é (fora do catálogo)' }), q: inp('number', 1), p: selPessoa(null, 'Quem leva…'),
          as: quadroAssinatura('Assinatura de quem leva') };
        l.item.append(h('option', { value: '__outro' }, 'Outro (escrever)'));
        const cxDesc = campo('Material fora do catálogo', l.desc); cxDesc.hidden = true;
        l.item.onchange = () => { cxDesc.hidden = l.item.value !== '__outro'; };
        linhas.push(l);
        caixa.append(h('div', { class: 'cartao' }, h('div', { class: 't' }, `Linha ${linhas.length}`), campo('Material', l.item), cxDesc,
          h('div', { class: 'dois' }, campo('Quantidade', l.q), campo('Pessoa', l.p)), l.as.el));
        ligarPesquisas();
      }
      arm.onchange = () => linhas.forEach(l => { const v = l.item.value; l.item.replaceChildren(...sel(opcoes(), null, 'Escolher…').childNodes, h('option', { value: '__outro' }, 'Outro (escrever)')); l.item.value = v; });
      const dados = () => ({ data: data.value, hora: hora.value, armazem: arm.value, obs: obs.value, assinatura_fiel: asF.valor(),
        linhas: linhas.map(l => ({ Item_ID: l.item.value === '__outro' ? '' : l.item.value, descricao: l.item.value === '__outro' ? l.desc.value : '', qtd: l.q.value, n_mec: l.p.value, assinatura: l.as.valor() })) });
      maisLinha();
      ecra('Ferramentas do dia', tabs, h('div', { class: 'info' }, 'Folha do dia (FRM-ARM-03): uma linha por material, com a pessoa que o leva. A pessoa assina na linha; a fiel assina no fim. Não mexe no stock.'),
        h('div', { class: 'dois' }, campo('Data', data), campo('Hora', hora)), campo('Armazém', arm),
        h('h2', {}, 'O que sai e quem leva'), caixa, h('button', { class: 'btn sec peq', type: 'button', onclick: maisLinha }, '+ outra linha'),
        campo('Observações', obs), asF.el,
        btn('Guardar entrega', () => registarComAlerta(() => N.alertaEntregarFerramentas(dados()), obs, () => N.entregarFerramentas(dados()), () => ferramentas('e'))));
      return;
    }
    const fora = N.ferramentasFora();
    if (aba === 'q') {
      const porPessoa = {};
      fora.forEach(x => (porPessoa[x.linha.N_Mec] = porPessoa[x.linha.N_Mec] || []).push(x));
      return ecra('Ferramentas do dia', tabs, fora.length ? h('div', { class: 'mut' }, `${fora.length} linha(s) por devolver. ${ajudaReporta}`) : h('div', { class: 'info' }, 'Está tudo devolvido.'),
        Object.keys(porPessoa).sort((a, b) => N.nomePessoa(a).localeCompare(N.nomePessoa(b), 'pt')).map(n => h('div', { class: 'cartao' },
          h('div', { class: 't' }, `${N.nomePessoa(n)} (${n})`),
          porPessoa[n].map(x => h('div', { class: 's', style: x.estado ? 'color:var(--err)' : '' },
            `${N.fmt(Number(x.linha.Quantidade) - x.devolvida, 3)} × ${x.linha.Descricao || N.nomeItem(x.linha.Item_ID)} · desde ${String(x.doc.Data).slice(0, 10)} · ${x.doc.Numero}${x.estado ? ' · NÃO VOLTOU' : ''}`)))));
    }
    if (!fora.length) return ecra('Ferramentas do dia', tabs, h('div', { class: 'info' }, 'Não há ferramentas por devolver. Se a entrega foi feita noutro aparelho, atualizar primeiro as listas.'));
    const ls = fora.map(x => {
      const ent = Number(x.linha.Quantidade), est = sel(N.ESTADOS_DEVOLUCAO, null, '— ainda não'), q = inp('number', ent > 1 ? ent : ''), o = inp('text', '', { placeholder: 'observação (opcional)' }),
        as = quadroAssinatura('Assinatura de quem devolve');
      const cxQ = campo('Quantas voltaram', q, `entregues: ${N.fmt(ent, 3)}${x.devolvida ? `; já voltaram ${N.fmt(x.devolvida, 3)}` : ''}`); cxQ.hidden = !(ent > 1);
      return { x, est, q, o, as, el: h('div', { class: 'cartao' }, h('div', { class: 't' }, `${x.linha.Descricao || N.nomeItem(x.linha.Item_ID)} · ${N.fmt(ent, 3)}`),
        h('div', { class: 's', style: x.estado ? 'color:var(--err)' : '' }, `${N.nomePessoa(x.linha.N_Mec)} (${x.linha.N_Mec}) · ${x.doc.Numero} de ${String(x.doc.Data).slice(0, 10)}${x.estado ? ' · estava como NÃO VOLTOU' : ''}`),
        h('div', { class: 'dois' }, campo('Como voltou', est), cxQ), o, as.el) };
    });
    const dados = () => ({ data: data.value, hora: hora.value, obs: obs.value, assinatura_fiel: asF.valor(),
      linhas: ls.map(l => ({ Linha_GUID: l.x.linha.Linha_GUID, estado: l.est.value, qtd: l.q.value, obs: l.o.value, assinatura: l.as.valor() })) });
    ecra('Ferramentas do dia', tabs, h('div', { class: 'info' }, 'Escolher como voltou cada linha. As linhas sem estado ficam por devolver. ' + ajudaReporta),
      h('div', { class: 'dois' }, campo('Data', data), campo('Hora', hora)),
      h('button', { class: 'btn sec peq', type: 'button', onclick: () => ls.forEach(l => { if (!l.est.value) l.est.value = 'OK'; }) }, 'Marcar as outras como «Voltou bem»'),
      ls.map(l => l.el), campo('Observações', obs), asF.el,
      btn('Guardar devolução', () => registarComAlerta(() => N.alertaDevolverFerramentas(dados()), obs, () => N.devolverFerramentas(dados()), () => ferramentas('q'))));
  }

  // ------------------------------------------------------------ combustível
  function combustivel(aba) {
    aba = typeof aba === 'string' ? aba : 'a';
    marcar('combustivel', aba);
    const grupo = l => ({ BID: 'Bidões', ARM: 'Armazéns' })[l.Lote_Tipo_ID] || 'Depósitos';
    const locais = N.locaisCombustivel().map(l => [l.Lote_ID, N.nomeLote(l.Lote_ID), grupo(l)]);
    const destinos = N.locaisCombustivel(true).map(l => [l.Lote_ID, N.nomeLote(l.Lote_ID), grupo(l)]), combs = N.combustiveis().map(i => [i.Item_ID, i.Nome]);
    const tabs = h('div', { class: 'tabs' }, [['a', '⛽ Abastecer'], ['e', '📥 Encher / receber'], ['c', '📏 Conferir']].map(([k, t]) => h('button', { class: aba === k ? 'on' : '', onclick: () => combustivel(k) }, t)));
    const data = inp('date', N.hoje(), { max: N.hoje() }), obs = h('textarea', {});
    const saldoTxt = l => l ? `no sistema: ${N.fmt(N.saldoCombustivel(l))} L` : '';
    if (aba === 'a') {
      const c = { ori: sel(locais, null, 'Escolher…'), comb: sel(combs), eq: selEquip(null, 'Sem máquina (bidão, roçadoras…)'), fin: inp('text', '', { placeholder: 'para que foi' }), l: inp('number'), cont: inp('number'),
        op: selPessoa(null, '—'), hora: inp('time'), cheio: h('input', { type: 'checkbox', style: 'width:auto;min-height:0' }) };
      const cxFin = campo('Finalidade', c.fin, 'obrigatório sem máquina'), inf = h('div', { class: 'mut' });
      const rotC = h('label', {}), ultC = h('div', { class: 'mut' });
      const contTxt = () => {   // melhoria 2: obrigatório nas máquinas com conta-km ou conta-horas; diz a última leitura conhecida
        const u = c.eq.value ? N.unidadeContador(c.eq.value) : '', ult = u ? N.ultimoContador(c.eq.value, data.value) : null;
        rotC.replaceChildren(u ? `Leitura do ${N.nomeContador(u)} (${u})` : 'Conta-km ou conta-horas', h('small', {}, u ? ' · obrigatório' : ' · opcional (esta máquina não tem)'));
        ultC.textContent = ult ? `Última leitura conhecida: ${N.fmt(ult.valor)} ${u} (${ult.data})` : '';
      };
      c.eq.onchange = () => { cxFin.hidden = !!c.eq.value; contTxt(); }; data.onchange = contTxt; c.ori.onchange = () => { inf.textContent = saldoTxt(c.ori.value); };
      contTxt();
      ecra('Combustível', tabs, h('div', { class: 'dois' }, campo('Data', data), campo('Hora', c.hora)), campo('De onde saiu', c.ori), inf, h('div', { class: 'dois' }, campo('Combustível', c.comb), campo('Litros', c.l)),
        campo('Máquina ou viatura', c.eq), cxFin, h('div', { class: 'dois' }, h('div', {}, rotC, c.cont, ultC), campo('Operador', c.op)),
        h('label', { style: 'display:flex;gap:10px;align-items:center' }, c.cheio, 'Depósito da máquina ficou cheio'), campo('Observações', obs),
        btn('Guardar abastecimento', () => registar(() => N.abastecer({ data: data.value, hora: c.hora.value, origem: c.ori.value, combustivel: c.comb.value, equipamento: c.eq.value, finalidade: c.fin.value,
          litros: c.l.value, contador: c.cont.value, operador: c.op.value, cheio: c.cheio.checked, obs: obs.value }), () => combustivel('a'))));
    } else if (aba === 'e') {
      const c = { dest: sel(destinos, null, 'Escolher…'), comb: sel(combs), l: inp('number'), de: sel([['f', 'Do fornecedor (posto, camião)'], ['d', 'De outro depósito ou bidão']], 'f'), oriT: inp('text', '', { placeholder: 'nome do fornecedor' }),
        oriL: sel(locais, null, 'Escolher…'), dt: sel(S.dados.tabelas.Documento_Tipo.filter(t => ['GT', 'GS', 'FAT'].includes(t.Documento_Tipo_ID)).map(t => [t.Documento_Tipo_ID, t.Nome]), 'GT'), dn: inp('text', '', { placeholder: 'n.º impresso' }), ld: inp('number') };
      const cxT = campo('Fornecedor', c.oriT), cxL = campo('Depósito de origem', c.oriL);
      const vis = () => { cxT.hidden = c.de.value !== 'f'; cxL.hidden = c.de.value === 'f'; }; c.de.onchange = vis;
      ecra('Combustível', tabs, campo('Data', data), campo('Onde entrou', c.dest), h('div', { class: 'dois' }, campo('Combustível', c.comb), campo('Litros recebidos', c.l, 'medidos')), campo('Veio', c.de), cxT, cxL,
        h('h2', {}, 'Guia ou fatura (obrigatório)'), h('div', { class: 'dois' }, campo('Documento', c.dt), campo('Número', c.dn)), campo('Litros escritos no documento', c.ld, 'se forem diferentes'), campo('Observações', obs),
        btn('Guardar entrada', () => registar(() => N.entradaCombustivel({ data: data.value, destino: c.dest.value, combustivel: c.comb.value, litros: c.l.value, litros_documento: c.ld.value,
          origem_lote: c.de.value === 'd' ? c.oriL.value : '', origem_texto: c.oriT.value, doc_tipo: c.dt.value, doc_numero: c.dn.value, obs: obs.value }), () => combustivel('e'))));
      vis();
    } else {
      const loc = sel(locais, null, 'Escolher…'), l = inp('number'), inf = h('div', { class: 'info' }, 'Escolher o depósito, o bidão ou o armazém.');
      loc.onchange = () => { inf.textContent = `Saldo ${saldoTxt(loc.value)}. Medir o que lá está e escrever os litros.`; };
      ecra('Combustível', tabs, campo('Data', data), campo('Depósito ou bidão', loc), inf, campo('Litros medidos', l), campo('Observações', obs),
        btn('Guardar conferência', () => registar(() => N.conferencia({ data: data.value, local: loc.value, litros: l.value, obs: obs.value }), () => combustivel('c'))));
    }
  }

  // ------------------------------------------------------------ fluxos guiados (Biopot em 3 passos e biofertilizante): usam a mesma gravação da «Outra atividade»
  // Cada bloco é uma linha de movimento. doStock = escolher entre o que há em stock (com ou sem lote de produção, em qualquer local).
  const ultimoGuiado = {};   // D239: a data e o local do último registo de cada ecrã guiado, para o seguinte
  function guiado(cfg) {
    marcar(cfg.chave);
    const maqs = cfg.maquina ? Object.values(I.equip).filter(cfg.maquina) : [];
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(cfg.lotes, cfg.loteDefeito || null, 'Escolher…'), eq: cfg.maquina ? selEquip(cfg.maquina) : null,
      op: cfg.maquina ? selPessoa(null, 'Operador…') : null, hi: inp('time'), hf: inp('time'), obs: h('textarea', {}),
      aprox: cfg.aproximado ? h('input', { type: 'checkbox', style: 'width:auto;min-height:0' }) : null,
      nt: cfg.tabuleiros ? inp('number', '', { step: '1', placeholder: 'n.º de tabuleiros' }) : null,
      tl: cfg.tabuleiros ? inp('number', '6', { step: '1' }) : null, tc: cfg.tabuleiros ? inp('number', '8', { step: '1' }) : null };
    if (c.eq && maqs.length === 1) c.eq.value = maqs[0].Equipamento_ID;
    const ult = ultimoGuiado[cfg.chave];
    if (ult) { c.data.value = ult.data; if ([...c.lote.options].some(o => o.value === ult.lote)) c.lote.value = ult.lote; }
    const horas = h('div', { class: 'mut' });
    c.hi.onchange = c.hf.onchange = () => { const x = N.horasEntre(c.hi.value, c.hf.value); horas.textContent = x == null ? (c.hi.value && c.hf.value ? 'A hora de fim tem de ser depois da de início.' : '') : `Horas de trabalho: ${N.fmt(x, 1)} h`; };
    const semStock = [];
    const blocos = cfg.blocos.map(b => {
      const its = N.itensPara(cfg.atividade, b.tipo).filter(b.filtro);
      const r = { b, item: sel(its.map(i => [i.Item_ID, `${i.Nome} (${i.Unidade_ID})`]), its.length === 1 ? its[0].Item_ID : null, 'Escolher…'), q: inp('number', '', { placeholder: b.unidade ? `quantidade (${b.unidade})` : 'quantidade' }), st: null };
      if (b.doStock) {
        const bat = N.batches(), ss = N.saldos().filter(x => x.Qtd > 0 && I.item[x.Item_ID] && b.filtro(I.item[x.Item_ID]) && I.perm.has(`${cfg.atividade}|${b.tipo}|${I.item[x.Item_ID].Item_Tipo_ID}`));
        r.item = null;
        r.st = sel(ss.map(x => [`${x.Batch_GUID}|${x.Lote_ID}|${x.Item_ID}`, `${N.rotuloStock(x, bat)}`]), ss.length === 1 && !b.opc ? `${ss[0].Batch_GUID}|${ss[0].Lote_ID}|${ss[0].Item_ID}` : null,
          ss.length ? (ss.some(x => x.Batch_GUID) ? 'Escolher o lote de produção…' : 'Escolher de onde sai…') : 'Não há stock deste produto');
        if (!ss.length && !b.opc) semStock.push(b);
      }
      if (b.destino) r.dest = selLote(b.destino, null, 'Local de destino…');
      r.q.oninput = () => { r.q.dataset.mexido = '1'; };
      return r;
    });
    const valorBloco = r => r.st ? r.st.value : r.item.value;
    const itemBloco = r => r.st ? r.st.value.split('|')[2] : r.item.value;
    blocos.forEach(r => {   // mudas da mesma espécie das sementes escolhidas
      if (r.b.mesmaEspecieDe == null) return;
      const fonte = blocos[r.b.mesmaEspecieDe], todas = Array.from(r.item.options).map(o => [o.value, o.text]);
      const ajustar = () => {
        const esp = (I.item[itemBloco(fonte)] || {}).Especie_ID, ok = todas.filter(([v]) => !v || !esp || (I.item[v] || {}).Especie_ID === esp);
        r.item.replaceChildren(...ok.map(([v, t]) => h('option', { value: v }, t)));
        if (ok.filter(([v]) => v).length === 1) r.item.value = ok.find(([v]) => v)[0];
      };
      const antes = fonte.st ? fonte.st.onchange : null;
      (fonte.st || fonte.item).onchange = () => { if (antes) antes(); ajustar(); };
      ajustar();
    });
    const porTab = () => {   // sementeira: tubos e mudas = tabuleiros × alvéolos (editável)
      const n = N.num(c.nt.value), tot = n && N.num(c.tl.value) && N.num(c.tc.value) ? n * N.num(c.tl.value) * N.num(c.tc.value) : null;
      blocos.filter(r => r.b.porTabuleiro && !r.q.dataset.mexido).forEach(r => { r.q.value = tot == null ? '' : tot; });
    };
    if (c.nt) c.nt.oninput = c.tl.oninput = c.tc.oninput = porTab;
    const caixa = r => h('div', { class: 'cartao' }, h('div', { class: 't' }, r.b.rotulo, r.b.opc ? h('span', { class: 'etq' }, 'se houver') : null), r.b.nota ? h('div', { class: 'mut' }, r.b.nota) : null,
      r.st || r.item, h('div', { style: 'margin-top:8px' }, r.q), r.dest ? h('div', { style: 'margin-top:8px' }, r.dest) : null);
    const aviso0 = !semStock.length ? null : cfg.semStockCofre ? h('div', { class: 'info' }, h('b', {}, `Não há ${semStock.map(b => b.rotulo.toLowerCase()).join(' nem ')} em stock. `),
      'Tudo entra primeiro no cofre de sementes (D214).', h('div', {}, h('button', { class: 'btn sec peq', type: 'button', onclick: entradaCofre }, 'Entrada no cofre'))) :
      h('div', { class: 'info' }, h('b', {}, `Não há ${semStock.map(b => b.rotulo.toLowerCase()).join(' nem ')} em stock. `),
      'Dar entrada primeiro: «Contagem de stock» › lote novo (o que já existe) ou, se foi comprado, «Outra atividade» › Receção e compras.',
      h('div', {}, h('button', { class: 'btn sec peq', type: 'button', onclick: contagem }, 'Contagem de stock'), h('button', { class: 'btn sec peq', type: 'button', onclick: atividade }, 'Outra atividade')));
    ecra(cfg.titulo, cfg.passo ? h('div', { class: 'etq', style: 'margin:0 0 6px' }, cfg.passo) : null, h('div', { class: 'info' }, cfg.info), aviso0,
      h('div', { class: 'dois' }, campo('Data', c.data), campo(cfg.rotuloLote || 'Onde', c.lote)),
      h('div', { class: 'dois' }, campo('Hora de início', c.hi), campo('Hora de fim', c.hf)), horas,
      c.eq ? [h('h2', {}, cfg.rotuloMaquina || 'Máquina'), c.eq, h('div', { style: 'margin-top:8px' }, c.op)] : [],
      c.nt ? [h('h2', {}, 'Tabuleiros'), h('div', { class: 'tres' }, campo('Tabuleiros', c.nt), campo('Linhas', c.tl, 'por defeito 6'), campo('Colunas', c.tc, 'por defeito 8'))] : [],
      blocos.map(caixa), c.aprox ? h('label', { style: 'display:flex;gap:10px;align-items:center' }, c.aprox, 'Quantidades aproximadas (não foram pesadas)') : null,
      campo('Observações', c.obs),
      btn('Guardar ' + cfg.titulo.toLowerCase(), () => registar(() => {
        const falta = blocos.filter(r => !r.b.opc && (!valorBloco(r) || !(N.num(r.q.value) > 0)));
        if (falta.length) throw Object.assign(new Error(`Falta preencher: ${falta.map(r => r.b.rotulo.toLowerCase()).join(', ')} (o quê e a quantidade).`), { utilizador: true });
        if (c.hi.value && c.hf.value && N.horasEntre(c.hi.value, c.hf.value) == null) throw Object.assign(new Error('A hora de fim tem de ser depois da hora de início.'), { utilizador: true });
        const ap = c.aprox && c.aprox.checked ? 'Quantidades aproximadas' : '';
        const movimentos = blocos.filter(r => valorBloco(r) && N.num(r.q.value) > 0).map(r => {
          const [bg, lt, it] = r.st ? r.st.value.split('|') : ['', '', r.item.value];
          return { tipo: r.b.tipo, item: it, batch: bg, qtd: r.q.value, lote: r.st ? lt : (r.dest && r.dest.value) || '', obs: ap };
        });
        const principal = blocos.find(r => r.b.principal && valorBloco(r));
        const medicoes = c.nt && N.num(c.nt.value) > 0 ? [{ parametro: 'VIV_N_TABULEIROS', valor: c.nt.value }, { parametro: 'VIV_ALVEOLOS', valor: N.num(c.tl.value) * N.num(c.tc.value) }].filter(m => I.param[m.parametro] && N.num(m.valor) > 0) : [];
        const feito = N.atividade({ atividade: cfg.atividade, ecra_proprio: !!cfg.ecraProprio, data: c.data.value, lote: c.lote.value, obs: [cfg.passo, ap, c.obs.value].filter(Boolean).join('. '), movimentos, medicoes,
          hora_ini: c.hi.value, hora_fim: c.hf.value, quantidade: principal ? principal.q.value : '',
          maquinas: c.eq && c.eq.value ? [{ equipamento: c.eq.value, operador: c.op.value, horas: N.horasEntre(c.hi.value, c.hf.value) }] : [] });
        ultimoGuiado[cfg.chave] = { data: c.data.value, lote: c.lote.value };
        return feito;
      }, () => cfg.volta())));
  }
  const tipoItem = (...ts) => i => ts.includes(i.Item_Tipo_ID);
  // Biopot em 3 passos (D167): ① substrato na betoneira → ② tubos na máquina Biopot → ③ sementeira nos tabuleiros, na estufa
  function biopot() {
    marcar(null);
    const tile = (ic, txt, sub, fn) => h('button', { class: 'tile', onclick: fn }, h('span', { class: 'ic' }, ic), h('span', {}, txt, h('br'), h('small', {}, sub)));
    ecra('Biopot', h('div', { class: 'info' }, 'Três passos, cada um com o seu registo: o substrato faz-se na betoneira, os tubos na máquina Biopot e a sementeira nos tabuleiros, na estufa.'),
      h('div', { class: 'grelha' }, tile('①', 'Substrato', 'betoneira: composto, substrato, fibra', substrato), tile('②', 'Tubos', 'máquina Biopot: substrato → tubos', tubos),
        tile('③', 'Sementeira', 'tubos + sementes → mudas', sementeira)));
  }
  function substrato() {
    guiado({ chave: 'substrato', passo: 'Passo ① Substrato', titulo: 'Substrato', atividade: 'VIV-01', lotes: ['IND', 'VIV', 'EST'], loteDefeito: 'IND-001', rotuloLote: 'Onde se fez', volta: substrato,
      maquina: e => e.Classe_ID === 'EI' && e.Tipo_ID === 'BT', rotuloMaquina: 'Betoneira', aproximado: true,
      info: 'O que entrou na betoneira e quanto substrato saiu. Se não se pesou, escrever o que se estima e marcar «aproximadas».',
      blocos: [{ rotulo: 'Composto da cuba', tipo: 'CONSUMO', filtro: i => i.Item_ID === 'ACAB-001', doStock: true, opc: true, nota: 'Escolher o lote de composto (a cuba de onde veio).' },
        { rotulo: 'Substrato comprado', tipo: 'CONSUMO', filtro: i => i.Item_ID === 'MAT-PRO-002', opc: true },
        { rotulo: 'Fibra de coco', tipo: 'CONSUMO', filtro: i => i.Item_ID === 'MAT-PRO-004', opc: true },
        { rotulo: 'Terra', tipo: 'CONSUMO', filtro: i => i.Item_ID === 'MAT-INP-010', opc: true },
        { rotulo: 'Substrato feito', tipo: 'PRODUCAO', filtro: i => i.Item_ID === 'MAT-INP-009', unidade: 'kg' }] });
  }
  function tubos() {
    guiado({ chave: 'tubos', passo: 'Passo ② Tubos', titulo: 'Tubos Biopot', atividade: 'VIV-01', lotes: ['IND', 'VIV', 'EST'], loteDefeito: 'IND-001', rotuloLote: 'Onde se fez', volta: tubos,
      maquina: e => /^EI-BP/.test(e.Equipamento_ID), rotuloMaquina: 'Máquina Biopot',
      info: 'O substrato gasto e os tubos feitos. Os tubos são todos o mesmo artigo (Tubo Biopot), sem lote de produção.',
      blocos: [{ rotulo: 'Substrato gasto', tipo: 'CONSUMO', filtro: i => i.Item_ID === 'MAT-INP-009', unidade: 'kg' },
        { rotulo: 'Tubos feitos', tipo: 'PRODUCAO', filtro: i => i.Item_ID === 'SEMI-003', unidade: 'un', principal: true },
        { rotulo: 'Tubos rejeitados', tipo: 'PERDA', filtro: i => i.Item_ID === 'SEMI-003', unidade: 'un', opc: true }] });
  }
  function sementeira() {
    guiado({ chave: 'sementeira', passo: 'Passo ③ Sementeira', titulo: 'Sementeira', atividade: 'VIV-01', lotes: ['EST', 'VIV'], loteDefeito: 'EST-001', rotuloLote: 'Estufa onde ficam as mudas', volta: sementeira,
      tabuleiros: true,
      info: 'Os tubos vão para os tabuleiros e recebem as sementes; nasce um lote de mudas. O lote das sementes liga a árvore-mãe à muda e passa-lhe o tipo (ex.: Forasteiro): escolher sempre o certo. Lotes diferentes podem partilhar o tabuleiro, cada um nas suas filas marcadas (pauzinho com o código da etiqueta); faz-se um registo por lote de sementes.',
      blocos: [{ rotulo: 'Sementes usadas', tipo: 'CONSUMO', filtro: tipoItem('SEM'), doStock: true },
        { rotulo: 'Tubos usados', tipo: 'CONSUMO', filtro: i => i.Item_ID === 'SEMI-003', doStock: true, porTabuleiro: true, nota: 'Escolher de onde saíram os tubos (normalmente a zona industrial).' },
        { rotulo: 'Mudas (lote novo)', tipo: 'PRODUCAO', filtro: i => i.Item_Tipo_ID === 'MUD' && !/enxertad/i.test(i.Nome), porTabuleiro: true, mesmaEspecieDe: 0, principal: true, nota: 'Uma muda por tubo semeado.' }] });
  }
  function biofertilizante() {
    guiado({ chave: 'biofertilizante', titulo: 'Biofertilizante', atividade: 'BIO-05', lotes: ['IND', 'CHR', 'DEP'], rotuloLote: 'Onde foi preparado', volta: biofertilizante,
      info: 'O que entrou (charume e outros materiais) e o que saiu (sólido ou líquido). A receita ainda não está fixada: registar o que se usou de facto.',
      blocos: [{ rotulo: 'Charume ou produto usado', tipo: 'CONSUMO', filtro: tipoItem('ACAB'), doStock: true, opc: true },
        { rotulo: 'Outro material usado', tipo: 'CONSUMO', filtro: tipoItem('MAT-INP'), opc: true },
        { rotulo: 'Biofertilizante produzido', tipo: 'PRODUCAO', filtro: i => ['ACAB-003', 'ACAB-004'].includes(i.Item_ID) }] });
  }

  // ------------------------------------------------------------ Mudas (D214, S4 da D212): cofre → semear → carregar → plantar; contar e morreram
  function mudas() {
    marcar(null);
    const nG = N.guiasDeMudas().length;
    const tile = (ic, txt, sub, fn, cls) => h('button', { class: 'tile ' + (cls || ''), onclick: fn }, h('span', { class: 'ic' }, ic), h('span', {}, txt, h('br'), h('small', {}, sub)));
    ecra('Mudas', h('div', { class: 'info' }, 'Tudo começa no cofre de sementes (também os rizomas). Do cofre semeia-se no pote, na estufa ou no lote; as mudas carregam-se para a fazenda e plantam-se no lote do campo.'),
      h('div', { class: 'grelha' },
        tile('①', 'Entrada no cofre', 'sementes e rizomas: compra, oferta, ação social', entradaCofre),
        tile('①b', 'Sementes das nossas árvores', 'laboratório: frutos de 1 árvore-mãe → cofre', sementesArvore),
        tile('②', 'Semear', 'no pote, na estufa ou no lote', semear),
        tile('③', 'Carregar', 'da estufa para a fazenda (guia)', () => guia('mudas')),
        tile('④', 'Plantar', nG ? `${nG} guia(s) a caminho` : 'no lote do campo', plantar, nG ? 'aviso' : 'dest'),
        tile('⑤', 'Contar', 'quantas mudas há', () => contagem('mudas')),
        tile('⑥', 'Morreram', 'mudas ainda não plantadas', morreram)));
  }
  function entradaCofre() {
    marcar('entradaCofre');
    const sem = Object.values(I.item).filter(i => i.Item_Tipo_ID === 'SEM' && N.sim(i.Ativo == null ? 'S' : i.Ativo)).sort((a, b) => a.Nome.localeCompare(b.Nome, 'pt'));
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(['CFS']), item: sel(sem.map(i => [i.Item_ID, `${i.Nome} (${i.Unidade_ID})`]), null, 'Escolher…'),
      q: inp('number', '', { placeholder: 'quantidade' }), ori: sel(N.ORIGENS_COFRE.map(o => [o, o]), null, 'Escolher…'), forn: inp('text', '', { placeholder: 'fornecedor, pessoa ou comunidade' }),
      dt: sel(S.dados.tabelas.Documento_Tipo.filter(t => ['GT', 'GS', 'FAT'].includes(t.Documento_Tipo_ID)).map(t => [t.Documento_Tipo_ID, t.Nome]), 'FAT'), dn: inp('text', '', { placeholder: 'n.º impresso' }), obs: h('textarea', {}) };
    const cxDoc = h('div', {}, h('h2', {}, 'Guia ou fatura'), h('div', { class: 'mut' }, 'Obrigatório na compra; numa oferta ou ação social só se houver papel.'), h('div', { class: 'dois' }, campo('Documento', c.dt), campo('Número', c.dn)));
    ecra('Entrada no cofre', h('div', { class: 'info' }, 'Sementes e rizomas que chegam de fora (compra, oferta ou ação social) entram sempre no cofre de sementes, mesmo que fiquem no chão à espera. Cada entrada fica com um código.'),
      campo('Data', c.data), campo('Cofre', c.lote), campo('Sementes ou rizomas', c.item, 'os rizomas estão como «Sementes de …»'), campo('Quantidade', c.q),
      h('div', { class: 'dois' }, campo('Origem', c.ori), campo('De quem', c.forn)), cxDoc, campo('Observações', c.obs),
      btn('Guardar entrada', () => registar(() => N.entradaCofre({ data: c.data.value, lote: c.lote.value, item: c.item.value, qtd: c.q.value, origem: c.ori.value, fornecedor: c.forn.value,
        doc_tipo: c.dt.value, doc_numero: c.dn.value, obs: c.obs.value }), entradaCofre)));
  }
  // S9 (D221): sementes das nossas árvores. No laboratório: 1 árvore-mãe = 1 lote de sementes; cada fruto com o n.º de sementes; 1 etiqueta por lote → cofre da Tchiela
  function sementesArvore() {
    marcar('sementesArvore');
    const arvs = Object.values(I.arvore).sort((a, b) => a.Arvore_ID.localeCompare(b.Arvore_ID));
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), col: inp('date', '', { max: N.hoje() }),
      arv: sel(arvs.map(a => [a.Arvore_ID, `${a.Arvore_ID}${a.Codigo_Etiqueta ? ' · ' + a.Codigo_Etiqueta : ''}${I.esp[a.Especie_ID] ? ' · ' + I.esp[a.Especie_ID].Nome_Comum_PT : ''}`, a.Lote_ID || '']), null, 'Escolher a árvore-mãe…'),
      item: sel([], null, '—'), lote: selLote(['CFS'], N.COFRE_SEMENTES), rej: inp('number', '', { placeholder: '0', step: '1' }), lab: inp('text', '', { placeholder: 'ex.: ETIQLAB-038 (se houver)' }), obs: h('textarea', {}) };
    const frutos = [], dF = h('div', {}), tot = h('div', { class: 'mut' });
    const soma = () => { const s = frutos.reduce((a, f) => a + (N.num(f.sementes.value) || 0), 0), r = N.num(c.rej.value) || 0;
      tot.textContent = `${frutos.length} fruto(s) · ${N.fmt(s)} sementes contadas${r ? ` − ${N.fmt(r)} rejeitadas = ${N.fmt(s - r)} para o cofre` : ''}`; };
    const maisFruto = () => { const f = { sementes: inp('number', '', { placeholder: 'n.º de sementes', step: '1' }), peso: inp('number', '', { placeholder: 'peso do fruto (g), se pesado' }) };
      f.sementes.oninput = soma; frutos.push(f); dF.append(h('div', { class: 'cartao' }, h('b', {}, `Fruto ${frutos.length}`), h('div', { class: 'dois' }, f.sementes, f.peso))); soma(); };
    c.arv.onchange = () => { const ss = N.sementesDaArvore(c.arv.value); c.item.replaceChildren(...(ss.length ? ss : []).map(i => h('option', { value: i.Item_ID }, `${i.Nome} (${i.Unidade_ID})`)),
      ...(ss.length ? [] : [h('option', { value: '' }, c.arv.value ? 'Não há sementes desta espécie na biblioteca' : '—')])); };
    c.rej.oninput = soma; maisFruto();
    ecra('Sementes das nossas árvores', h('div', { class: 'info' }, 'No laboratório: os frutos de uma árvore-mãe fazem um lote de sementes. Registar cada fruto com o n.º de sementes. No fim, o código do lote vai na etiqueta do saco, que segue para o cofre.'),
      campo('Data do registo', c.data), campo('Árvore-mãe', c.arv), campo('Sementes', c.item), campo('Data da colheita dos frutos', c.col, 'se for outro dia'),
      h('h2', {}, 'Frutos'), dF, h('button', { class: 'btn sec peq', type: 'button', onclick: maisFruto }, '+ fruto'), tot,
      campo('Sementes rejeitadas', c.rej, 'as que não servem (ficam como perda)'), campo('Cofre', c.lote), campo('Código da etiqueta do laboratório', c.lab, 'opcional'), campo('Observações', c.obs),
      btn('Guardar lote de sementes', () => registar(() => N.sementesArvore({ data: c.data.value, colheita: c.col.value, arvore: c.arv.value, item: c.item.value, lote: c.lote.value,
        rejeitadas: c.rej.value, etiqueta_lab: c.lab.value, obs: c.obs.value, frutos: frutos.map(f => ({ sementes: f.sementes.value, peso: f.peso.value })) }), sementesArvore)));
  }
  function semear() {
    marcar(null);
    const op = (n, t, s, fn) => h('div', { class: 'cartao', onclick: fn, style: 'cursor:pointer' }, h('div', { class: 't' }, `${n} ${t}`), h('div', { class: 's' }, s));
    ecra('Semear', h('div', { class: 'info' }, 'As sementes (ou rizomas) saem sempre do cofre. Escolher onde se semeia.'),
      op('②a', 'No pote (Biopot)', 'tubos + sementes nos tabuleiros, na estufa → mudas', sementeira),
      op('②b', 'Na estufa ou no viveiro', 'em saco ou em canteiro → mudas', semearEstufa),
      op('②c', 'No lote do campo', 'sementeira direta: não há mudas; as plantas contam-se depois como árvores (contagem de árvores)', semearLote));
  }
  function semearEstufa() {
    guiado({ chave: 'semearEstufa', titulo: 'Semear na estufa', atividade: 'VIV-01', lotes: ['EST', 'VIV'], loteDefeito: 'EST-001', rotuloLote: 'Estufa ou viveiro onde ficam as mudas', volta: semearEstufa,
      semStockCofre: true, info: 'Em saco ou em canteiro. As sementes saem do cofre; nasce um lote de mudas na estufa, com o tipo das sementes (ex.: Forasteiro). Mudas = n.º de sacos ou de lugares semeados. Um registo por lote de sementes; lotes diferentes em filas marcadas.',
      blocos: [{ rotulo: 'Sementes usadas', tipo: 'CONSUMO', filtro: tipoItem('SEM'), doStock: true },
        { rotulo: 'Sacos usados', tipo: 'CONSUMO', filtro: i => i.Item_ID === 'MAT-PRO-001', doStock: true, opc: true },
        { rotulo: 'Mudas (lote novo)', tipo: 'PRODUCAO', filtro: i => i.Item_Tipo_ID === 'MUD' && !/enxertad/i.test(i.Nome), mesmaEspecieDe: 0, principal: true }] });
  }
  function semearLote() {
    guiado({ chave: 'semearLote', titulo: 'Semear no lote', atividade: 'CAM-02', ecraProprio: true, lotes: ['PLT', 'CLT', 'CST'], rotuloLote: 'Lote do campo', volta: semearLote,
      semStockCofre: true, info: 'Sementeira direta no lote do campo: as sementes (ou rizomas) saem do cofre. Não fica stock de mudas; as plantas contam-se depois na contagem de árvores (CAM-08).',
      blocos: [{ rotulo: 'Sementes ou rizomas semeados', tipo: 'CONSUMO', filtro: tipoItem('SEM'), doStock: true, principal: true }] });
  }
  // Plantar (CAM-02): mudas da fazenda ou da estufa → lote do campo. As guias a caminho recebem-se aqui com um toque («Chegou tudo»).
  function plantar() {
    marcar('plantar');
    const bat = N.batches(), ss = N.stockMudas();
    const opcoes = ss.map(s => [`${s.Batch_GUID}|${s.Lote_ID}`, N.rotuloStock(s, bat), N.nomeLote(s.Lote_ID)]);
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(['PLT', 'CLT', 'CST']), nt: inp('number', '', { step: '1' }), hi: inp('time'), hf: inp('time'), obs: h('textarea', {}) };
    const linhas = [], dL = h('div', {});
    function mais() {
      const r = { st: sel(opcoes, null, ss.length ? 'Escolher as mudas…' : 'Não há mudas em stock'), q: inp('number', '', { placeholder: 'quantas se plantaram' }) };
      linhas.push(r); dL.append(h('div', { class: 'cartao' }, r.st, h('div', { style: 'margin-top:8px' }, r.q)));
    }
    mais();
    const guias = N.guiasDeMudas();
    const caixaGuias = guias.length ? [h('h2', {}, 'Mudas a caminho (guias por receber)'),
      h('div', { class: 'mut' }, 'Se as mudas da guia já chegaram, receber primeiro: passam a estar na lista de cima. Se faltou alguma, usar «Conferir».'),
      guias.map(d => h('div', { class: 'cartao' }, h('div', { class: 't' }, `${d.Numero} · ${N.nomeLote(d.Lote_Origem_ID)} → ${N.nomeLote(d.Lote_Destino_ID)}`),
        h('div', { class: 's' }, (d.linhas || []).map(l => `${N.fmt(l.Quantidade, 3)} ${l.Descricao || N.nomeItem(l.Item_ID)}`).join(' · ')),
        h('button', { class: 'btn peq', type: 'button', onclick: async () => {
          try { N.receberTudo(d.Documento_GUID, c.data.value); await persistir(); aviso(`Guia ${d.Numero} recebida.`, 'ok'); plantar(); } catch (e) { aviso(e.message); }
        } }, 'Chegou tudo: receber'), h('button', { class: 'btn sec peq', type: 'button', onclick: () => receberUma(d) }, 'Conferir')))] : null;
    ecra('Plantar', h('div', { class: 'info' }, 'Plantação e reposição de falhas no lote do campo. As mudas saem do sítio onde estão (fazenda ou estufa). Se há mais mudas do que o sistema diz, contar primeiro (Mudas › Contar).'),
      caixaGuias, h('h2', {}, 'Plantação'), h('div', { class: 'dois' }, campo('Data', c.data), campo('Lote do campo', c.lote)),
      h('h2', {}, 'Mudas plantadas'), dL, h('button', { class: 'btn sec peq', type: 'button', onclick: mais }, '+ outras mudas'),
      h('div', { class: 'tres' }, campo('Trabalhadores', c.nt), campo('Hora de início', c.hi), campo('Hora de fim', c.hf)), campo('Observações', c.obs),
      btn('Guardar plantação', () => registar(() => N.plantar({ data: c.data.value, lote: c.lote.value, n_trab: c.nt.value, hora_ini: c.hi.value, hora_fim: c.hf.value, obs: c.obs.value,
        linhas: linhas.map(r => { const [b, l] = String(r.st.value).split('|'); return { batch: b, lote_origem: l, qtd: r.q.value }; }) }), plantar)));
  }
  function morreram() {
    marcar('morreram');
    const bat = N.batches(), ss = N.stockMudas();
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), st: sel(ss.map(s => [`${s.Batch_GUID}|${s.Lote_ID}`, N.rotuloStock(s, bat), N.nomeLote(s.Lote_ID)]), null, ss.length ? 'Escolher o lote de mudas…' : 'Não há mudas em stock'),
      q: inp('number', '', { placeholder: 'quantas morreram' }), causa: inp('text', '', { placeholder: 'ex.: seca, fungo, partiram no transporte' }), obs: h('textarea', {}) };
    ecra('Morreram', h('div', { class: 'info' }, 'Mudas que morreram antes de serem plantadas (na estufa, no viveiro ou na fazenda). Depois de plantadas são árvores: as mortas contam-se na contagem de árvores.'),
      campo('Data', c.data), campo('Mudas', c.st), h('div', { class: 'dois' }, campo('Quantas morreram', c.q), campo('Causa', c.causa)), campo('Observações', c.obs),
      btn('Guardar', () => registar(() => { const [b, l] = String(c.st.value).split('|');
        return N.morreram({ data: c.data.value, batch: b, lote: l, qtd: c.q.value, causa: c.causa.value, obs: c.obs.value }); }, morreram)));
  }

  // ------------------------------------------------------------ enxertia do cacau (D160)
  function garfos() {
    marcar('garfos');
    const it = I.item['GAR-001'], vars = (S.dados.tabelas.Variedade || []).filter(v => !it || v.Especie_ID === it.Especie_ID);
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(['ARM', 'CFS', 'DEP', 'VIV'], null, 'Escolher…'), vari: sel(vars.map(v => [v.Variedade_ID, v.Nome_Oficial]), vars.some(v => v.Variedade_ID === 'VAR-0004') ? 'VAR-0004' : null, 'Escolher…'),
      q: inp('number', '', { placeholder: 'n.º de garfos' }), forn: inp('text', '', { placeholder: 'nome do fornecedor' }),
      dt: sel(S.dados.tabelas.Documento_Tipo.filter(t => ['GT', 'GS', 'FAT'].includes(t.Documento_Tipo_ID)).map(t => [t.Documento_Tipo_ID, t.Nome]), 'GS'), dn: inp('text', '', { placeholder: 'n.º impresso' }), obs: h('textarea', {}) };
    ecra('Garfos recebidos', h('div', { class: 'info' }, 'Os garfos são os ramos que se enxertam nas mudas. Cada entrada fica com um código, o fornecedor e a variedade, e depende de uma guia ou fatura.'),
      campo('Data', c.data), campo('Onde ficam guardados', c.lote), h('div', { class: 'dois' }, campo('Variedade (clone)', c.vari), campo('Garfos recebidos', c.q)), campo('Fornecedor', c.forn),
      h('h2', {}, 'Guia ou fatura (obrigatório)'), h('div', { class: 'dois' }, campo('Documento', c.dt), campo('Número', c.dn)), campo('Observações', c.obs),
      btn('Guardar garfos recebidos', () => registar(() => N.garfos({ data: c.data.value, lote: c.lote.value, variedade: c.vari.value, qtd: c.q.value, fornecedor: c.forn.value,
        doc_tipo: c.dt.value, doc_numero: c.dn.value, obs: c.obs.value }), garfos)));
  }

  // ------------------------------------------------------------ receber material e ferramentas (D245)
  // Os campos de cada linha existem sempre (escondidos quando não se aplicam): a edição repõe-nos pela ordem do ecrã.
  function material() {
    marcar('material');
    const O = N.ORIGENS_MATERIAL, arts = N.artigosMaterial(), unids = S.dados.tabelas.Unidade_Medida.map(u => [u.Unidade_ID, u.Unidade_ID]);
    const optsArt = arts.map(i => [i.Item_ID, N.semCodigo(i.Item_ID) ? `➕ ${i.Nome}` : `${i.Nome} (${i.Item_ID})`, (I.itemTipo[i.Item_Tipo_ID] || {}).Nome_App || i.Item_Tipo_ID]);
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), arm: selLote(['ARM'], null, 'Escolher…'), ori: sel(Object.entries(O).map(([k, o]) => [k, o.nome]), 'interna'),
      forn: inp('text', ''), dt: sel([], null), dn: inp('text', '', { placeholder: 'n.º impresso' }), ne: inp('text', '', { placeholder: 'opcional: NE do SAP ou FP_0038' }), obs: h('textarea', {}) };
    const linhas = [], caixa = h('div', {});
    const cxForn = campo('Fornecedor', c.forn), cxNe = campo('N.º da NE ou da requisição (FP)', c.ne, 'opcional: o escritório marca o pedido entregue'), tDoc = h('h2', {}, '');
    function vis() {
      const o = O[c.ori.value];
      cxForn.querySelector('label').firstChild.textContent = o.quem;
      const docs = S.dados.tabelas.Documento_Tipo.filter(t => o.docs.includes(t.Documento_Tipo_ID)), ant = c.dt.value;
      c.dt.replaceChildren(...docs.map(t => h('option', { value: t.Documento_Tipo_ID }, t.Nome)));
      if (o.docs.includes(ant)) c.dt.value = ant;
      tDoc.textContent = o.obrig ? 'Guia ou fatura (obrigatório)' : 'Fatura (se houver)';
      cxNe.hidden = c.ori.value === 'avulsa';
    }
    function maisLinha() {
      const l = { art: sel(optsArt, null, 'Escolher o artigo…'), q: inp('number', '', { placeholder: 'chegou' }), u: sel(unids, 'un'), qd: inp('number', '', { placeholder: 'opcional' }),
        d: inp('text', '', { placeholder: 'o que é, como vem na guia' }), sap: inp('text', '', { placeholder: 'opcional' }) };
      const cxD = campo('O que é (artigo sem código)', l.d);
      l.art.onchange = () => {
        const sc = N.semCodigo(l.art.value), it = I.item[l.art.value];
        cxD.hidden = !sc; l.u.disabled = !sc;
        if (!sc && it) l.u.value = it.Unidade_ID; else if (sc && !l.u.value) l.u.value = 'un';
      };
      linhas.push(l);
      caixa.append(h('div', { class: 'cartao' }, h('div', { class: 't' }, `Artigo ${linhas.length}`), campo('Artigo', l.art, 'se não estiver na lista, escolher o «➕ … sem código» do tipo'), cxD,
        h('div', { class: 'tres' }, campo('Quantidade que chegou', l.q), campo('Unidade', l.u), campo('Quantidade na guia', l.qd, 'só se for diferente')),
        campo('Código SAP', l.sap, 'opcional')));
      l.art.onchange();
    }
    c.ori.onchange = vis;
    const dados = () => ({ data: c.data.value, armazem: c.arm.value, origem: c.ori.value, fornecedor: c.forn.value, doc_tipo: c.dt.value, doc_numero: c.dn.value, ne: c.ne.value,
      obs: c.obs.value, linhas: linhas.map(l => ({ item: l.art.value, qtd: l.q.value, unidade: l.u.value, qtd_doc: l.qd.value, descricao: l.d.value, sap: l.sap.value })) });
    maisLinha();
    ecra('Receber material', h('div', { class: 'info' }, 'Material e ferramentas que chegam ao armazém: compra no SAP, guia interna ou compra avulsa. Uma linha por artigo. '
      + 'Se o artigo não estiver na lista, escolher o «➕ … sem código» do tipo e escrever o que é: o escritório dá-lhe o código.'),
      h('div', { class: 'dois' }, campo('Data', c.data), campo('Armazém', c.arm)), campo('De onde vem', c.ori), cxForn,
      tDoc, h('div', { class: 'dois' }, campo('Documento', c.dt), campo('Número', c.dn)), cxNe,
      h('h2', {}, 'O que chegou'), caixa, h('button', { class: 'btn sec peq', type: 'button', onclick: maisLinha }, '+ outro artigo'),
      campo('Observações', c.obs),
      btn('Guardar material recebido', () => registarComAlerta(() => N.alertaMaterial(dados()), c.obs, () => N.receberMaterial(dados()), material)));
    vis();
  }
  // ------------------------------------------------------------ pedir material (D246)
  // Os campos de cada linha existem sempre (escondidos quando não se aplicam): a edição repõe-nos pela ordem do ecrã.
  function pedirMaterial() {
    marcar('pedirMaterial');
    const arts = N.artigosMaterial().filter(i => !N.semCodigo(i.Item_ID)), unids = S.dados.tabelas.Unidade_Medida.map(u => [u.Unidade_ID, u.Unidade_ID]);
    const optsArt = arts.map(i => [i.Item_ID, `${i.Nome} (${i.Item_ID})`, (I.itemTipo[i.Item_Tipo_ID] || {}).Nome_App || i.Item_Tipo_ID]);
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(null, null, 'Escolher…'), eq: selEquip(null, '— nenhuma (não é para uma máquina)'),
      uso: inp('text', '', { placeholder: 'opcional: para que é' }), obs: h('textarea', {}) };
    const linhas = [], caixa = h('div', {});
    function maisLinha() {
      const l = { art: sel(optsArt, null, '➕ Não está na lista (escrever)'), d: inp('text', '', { placeholder: 'o que é preciso' }), q: inp('number', ''), u: sel(unids, 'un'),
        ref: inp('text', '', { placeholder: 'opcional' }), marca: inp('text', '', { placeholder: 'opcional' }) };
      const cxD = campo('O que é', l.d, 'nome, medida, modelo');
      l.art.onchange = () => { const it = I.item[l.art.value]; cxD.hidden = !!it; l.u.disabled = !!it; if (it) l.u.value = it.Unidade_ID; };
      linhas.push(l);
      caixa.append(h('div', { class: 'cartao' }, h('div', { class: 't' }, `Artigo ${linhas.length}`), campo('Artigo', l.art, 'se não estiver na lista, deixar «➕» e escrever o que é'), cxD,
        h('div', { class: 'dois' }, campo('Quantidade', l.q), campo('Unidade', l.u)),
        h('div', { class: 'dois' }, campo('Referência', l.ref, 'opcional'), campo('Marca', l.marca, 'opcional'))));
      l.art.onchange();
    }
    // editar (D169): o pedido mantém o número que já tinha (como as guias)
    const dados = () => ({ numero: edicao && edicao.ret.registo.tipo === 'pedido_material' ? edicao.ret.registo.codigo : '', data: c.data.value, lote: c.lote.value, equip: c.eq.value, uso: c.uso.value, obs: c.obs.value,
      linhas: linhas.map(l => ({ item: l.art.value, descricao: l.d.value, qtd: l.q.value, unidade: l.u.value, referencia: l.ref.value, marca: l.marca.value })) });
    maisLinha();
    ecra('Pedir material', h('div', { class: 'info' }, 'Material, peças ou ferramentas que fazem falta. O pedido vai para o escritório na sincronização; '
      + 'o Luís trata da requisição e o estado aparece em «Pedidos de material». Uma linha por artigo.'),
      h('div', { class: 'dois' }, campo('Data', c.data), campo('Onde é preciso', c.lote)),
      campo('Para que máquina', c.eq, 'opcional'), campo('Para que é', c.uso, 'opcional'),
      h('h2', {}, 'O que é preciso'), caixa, h('button', { class: 'btn sec peq', type: 'button', onclick: maisLinha }, '+ outro artigo'),
      campo('Observações', c.obs),
      btn('Enviar pedido', () => registar(() => N.pedirMaterial(dados()), pedirMaterial)));
  }
  // ------------------------------------------------------------ problemas e pedidos em aberto (D246)
  // D248: avarias e pedidos de material em ecrãs separados (o mesmo seguimento por baixo)
  function avariasAbertas(filtro) { return listaSeg('AV', filtro); }
  function pedidosAbertos(filtro) { return listaSeg('RQ', filtro); }
  function listaSeg(K, filtro) {
    marcar(K === 'AV' ? 'avariasAbertas' : 'pedidosAbertos', filtro || null);
    const seg = N.seguimento(), F = seg.fechados || {}, ver = filtro || 'abertos', voltar = x => listaSeg(K, x);
    const porEnviar = id => S.registos.some(r => r.tipo === 'seguimento' && !(S.dados.eventos_recentes || []).includes(r.tabelas.Evento[0].Evento_GUID)
      && String(r.tabelas.Evento[0].Documento_Ref).startsWith(id + ' '));
    const grupo = (lista, k) => {
      const m = new Map();
      for (const l of lista || []) { if (!m.has(l.id)) m.set(l.id, []); m.get(l.id).push(l); }
      return [...m.entries()].map(([id, ls]) => ({ id, k, ls, aberto: ls.some(l => !(F[k] || []).includes(l.estado)) }))
        .filter(g => ver === 'todos' || g.aberto).sort((a, b) => String(b.ls[0].data).localeCompare(String(a.ls[0].data)));
    };
    const cartaoG = g => {
      const l0 = g.ls[0], estados = [...new Set(g.ls.map(l => l.estado))].join(' / ');
      const titulo = g.k === 'AV' ? `${l0.objeto}` : g.ls.map(l => `${N.fmt(N.num(l.qtd) || 0, 3)} ${l.unidade || ''} ${l.descricao}`.trim()).slice(0, 3).join(' · ') + (g.ls.length > 3 ? ` (+${g.ls.length - 3})` : '');
      const sub = [g.id, l0.fp || l0.pm || l0.evt || '', g.k === 'AV' ? l0.local : '', `desde ${N.dataCurta ? N.dataCurta(l0.data) : l0.data}`].filter(Boolean).join(' · ');
      return h('div', { class: 'cartao', onclick: () => mudarSeg(g) }, h('div', { class: 't' }, titulo),
        h('div', { class: 's' }, sub), l0.reincide ? h('div', { class: 's' }, `↩ Pode ser a mesma avaria da ${l0.reincide}`) : '', h('div', { class: 's' }, h('b', {}, estados), porEnviar(g.id) ? ' · ⏳ mudança por sincronizar' : ''));
    };
    const gs = K === 'AV' ? grupo(seg.avarias, 'AV') : grupo(seg.requisicoes, 'RQ');
    ecra(K === 'AV' ? 'Avarias em aberto' : 'Pedidos de material', h('div', { class: 'info' }, seg.gerado_em ? `Estado no escritório em ${String(seg.gerado_em).replace('T', ' ').slice(0, 16)}. `
      + 'Tocar num cartão para mudar o estado ou deixar um comentário; a mudança segue na sincronização.' : 'Ainda não há dados do seguimento: sincronizar primeiro.'),
      h('div', { class: 'dois' }, btn(ver === 'abertos' ? '✔ Em aberto' : 'Em aberto', () => voltar('abertos'), ver === 'abertos' ? '' : 'sec'),
        btn(ver === 'todos' ? '✔ Também os fechados (30 dias)' : 'Também os fechados (30 dias)', () => voltar('todos'), ver === 'todos' ? '' : 'sec')),
      h('h2', {}, `${K === 'AV' ? 'Problemas reportados' : 'Pedidos'} (${gs.length})`), gs.length ? gs.map(cartaoG) : h('div', { class: 's' }, 'Nenhum.'),
      btn(K === 'AV' ? 'Reportar problema novo' : 'Pedir material', K === 'AV' ? () => atividade('MNT-04') : () => pedirMaterial(), 'sec'),
      btn('Início', inicio, 'sec'));
  }
  function mudarSeg(g) {
    marcar('mudarSeg', g.id);   // fora do ABRIR: uma mudança de estado não se edita (apagar e registar de novo)
    const seg = N.seguimento(), opc = ((seg.da_app || {})[g.k] || []).map(e => [e, e]);
    const chk = g.ls.map(l => ({ l, c: h('input', { type: 'checkbox', style: 'width:auto;min-height:0', checked: !(seg.fechados[g.k] || []).includes(l.estado) }) }));
    const c = { novo: sel(opc, null, '— só comentário'), com: h('textarea', {}) };
    ecra(g.id, h('div', { class: 'info' }, g.k === 'AV' ? `${g.ls[0].objeto} · ${g.ls[0].local}` : (g.ls[0].fp || g.ls[0].pm || '')),
      h('h2', {}, g.k === 'AV' ? 'Problema' : 'Linhas'),
      chk.map(({ l, c: x }) => h('label', { class: 'cartao' }, x, ` ${g.k === 'AV' ? l.descricao : `${N.fmt(N.num(l.qtd) || 0, 3)} ${l.unidade || ''} ${l.descricao}`} · `, h('b', {}, l.estado))),
      campo('Estado novo', c.novo, 'opcional'), campo('Comentário', c.com, 'obrigatório para anular'),
      btn('Guardar', () => registar(() => N.mudarSeguimento({ id: g.id, linhas: chk.filter(x => x.c.checked).map(x => String(x.l.linha)), novo: c.novo.value,
        comentario: c.com.value, lote: g.ls[0].lote }), () => listaSeg(g.k))),
      btn('Voltar', () => listaSeg(g.k), 'sec'));
  }
  function enxertia() {
    marcar('enxertia');
    const bat = N.batches(), tipo = s => (I.item[s.Item_ID] || {}).Item_Tipo_ID;
    const ss = N.saldos().filter(s => s.Batch_GUID);
    const opc = lista => lista.map(s => [`${s.Batch_GUID}|${s.Lote_ID}`, N.rotuloStock(s, bat)]);
    const pe = ss.filter(s => tipo(s) === 'MUD' && !/enxertad/i.test((I.item[s.Item_ID] || {}).Nome || '')), gr = ss.filter(s => tipo(s) === 'GAR');
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(['VIV', 'EST'], null, 'Escolher…'), pe: sel(opc(pe), null, pe.length ? 'Escolher as mudas…' : 'Não há mudas em stock'),
      gr: sel(opc(gr), null, gr.length ? 'Escolher os garfos…' : 'Não há garfos em stock: registar primeiro «Garfos recebidos»'), n: inp('number', '', { placeholder: 'plantas enxertadas' }),
      gu: inp('number', '', { placeholder: 'garfos usados' }), gp: inp('number', '', { placeholder: 'garfos estragados' }), obs: h('textarea', {}) };
    const divide = v => { const [b, l] = String(v).split('|'); return { b: b || '', l: l || '' }; };
    // D239: o tipo do porta-enxerto (Forasteiro, Trinitário, Criollo ou genérico) escolhe-se primeiro, só entre os que há em stock
    c.tipo = sel([], null, 'Todos os tipos');
    const espGarfo = () => (I.item[(bat[divide(c.gr.value).b] || {}).Item_ID] || {}).Especie_ID || ((I.item[(gr[0] || {}).Item_ID] || {}).Especie_ID) || '';
    const tipos = () => {
      const esp = espGarfo(), antes = c.tipo.value, ts = N.tiposPortaEnxerto(esp);
      c.tipo.replaceChildren(h('option', { value: '*' }, 'Todos os tipos'), ...ts.map(t => h('option', { value: t.v || '-' }, `${t.nome} · ${N.fmt(t.qtd)} mudas`)));
      c.tipo.value = [...c.tipo.options].some(o => o.value === antes) ? antes : '*';
      filtrar();
    };
    const filtrar = () => {
      const esp = espGarfo(), v = c.tipo.value, antes = c.pe.value;
      const ok = pe.filter(s => (!esp || (I.item[s.Item_ID] || {}).Especie_ID === esp) && (v === '*' || ((bat[s.Batch_GUID] || {}).Variedade_ID || '-') === v));
      c.pe.replaceChildren(h('option', { value: '' }, ok.length ? 'Escolher as mudas…' : 'Não há mudas deste tipo em stock'), ...opc(ok).map(([val, t]) => h('option', { value: val }, t)));
      if (ok.some(s => `${s.Batch_GUID}|${s.Lote_ID}` === antes)) c.pe.value = antes;
    };
    c.tipo.onchange = filtrar; c.gr.onchange = tipos; tipos();
    ecra('Enxertia', h('div', { class: 'info' }, 'A muda no pote é o porta-enxerto (dá a raiz). O garfo é o ramo que se lhe junta (dá a variedade e o fruto). Ficam as duas origens registadas: a planta enxertada fica, por exemplo, «CCN51 sobre Forasteiro».'),
      campo('Data', c.data), campo('Onde se enxertou', c.lote), campo('Garfos usados', c.gr),
      campo('Tipo do porta-enxerto', c.tipo, 'só os tipos que há em stock; «genérico» = mudas de cacau sem tipo conhecido'), campo('Mudas usadas como porta-enxerto', c.pe),
      h('div', { class: 'dois' }, campo('Plantas enxertadas', c.n), campo('Garfos usados (un)', c.gu)), campo('Garfos estragados (se houve)', c.gp), campo('Observações', c.obs),
      btn('Guardar enxertia', () => registar(() => { const p = divide(c.pe.value), g = divide(c.gr.value);
        return N.enxertia({ data: c.data.value, lote: c.lote.value, porta_batch: p.b, porta_lote: p.l, garfo_batch: g.b, garfo_lote: g.l, enxertados: c.n.value, garfos_usados: c.gu.value,
          garfos_perdidos: c.gp.value, obs: c.obs.value }); }, enxertia)));
  }

  function mudasInv() {
    marcar('mudasInv');
    const mud = Object.values(I.item).filter(i => i.Item_Tipo_ID === 'MUD' && N.sim(i.Ativo == null ? 'S' : i.Ativo)).sort((a, b) => a.Nome.localeCompare(b.Nome, 'pt'));
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(['VIV', 'EST'], 'EST-001', 'Escolher…'), item: sel(mud.map(i => [i.Item_ID, i.Nome]), null, 'Escolher…'), vari: sel([], null, 'Não sei / não tem'),
      q: inp('number', '', { placeholder: 'n.º de mudas' }), est: h('input', { type: 'checkbox', style: 'width:auto;min-height:0' }), obs: h('textarea', {}) };
    c.item.onchange = () => { const e = (I.item[c.item.value] || {}).Especie_ID; c.vari.replaceChildren(h('option', { value: '' }, 'Não sei / não tem'), ...(S.dados.tabelas.Variedade || []).filter(v => v.Especie_ID === e).map(v => h('option', { value: v.Variedade_ID }, v.Nome_Oficial))); };
    ecra('Inventário de mudas', h('div', { class: 'info' }, 'Para pôr no sistema as mudas que já existem (porta-enxertos ou plantas já enxertadas). Cada contagem fica com um código. Escolher a variedade só se se souber (ex.: CCN51 nas já enxertadas).'),
      campo('Data da contagem', c.data), campo('Onde estão', c.lote), campo('Mudas', c.item), h('div', { class: 'dois' }, campo('Variedade', c.vari), campo('Quantidade', c.q)),
      h('label', { style: 'display:flex;gap:10px;align-items:center' }, c.est, 'Contagem aproximada (estimada)'), campo('Observações', c.obs),
      btn('Guardar inventário', () => registar(() => N.mudasInventario({ data: c.data.value, lote: c.lote.value, item: c.item.value, variedade: c.vari.value, qtd: c.q.value, estimado: c.est.checked, obs: c.obs.value }), mudasInv)));
  }
  // Contagem de stock (LOG-04, D165): escreve-se o que se contou; a diferença para o sistema fica registada (+ ou −).
  // filtro (melhoria 22): 'armazem' = ferramentas e materiais (tudo menos o vivo); 'sementes' = sementes e garfos; 'mudas' = recontar as mudas que já estão no sistema.
  // Juntos cobrem todos os tipos que o LOG-04 conta (o teste confere); sem filtro = tudo.
  const BIOLOGICO = ['SEM', 'GAR', 'MUD'];
  const CONTAGEM = {
    armazem: { titulo: 'Contagem de armazém', ok: t => !BIOLOGICO.includes(t), info: 'Ferramentas, materiais, combustível, fruto e produto embalado. Contar e escrever o que há; se for diferente do sistema, a diferença fica registada.' },
    sementes: { titulo: 'Inventário de sementes e garfos', ok: t => t === 'SEM' || t === 'GAR', info: 'Sementes nos cofres e garfos guardados: contar cada lote (código do saco, do frasco ou do molho).' },
    mudas: { titulo: 'Recontar mudas', ok: t => t === 'MUD', info: 'Mudas que já estão no sistema: escolher o lote de mudas e escrever quantas há; a diferença fica registada. Mudas que ainda não estão no sistema: usar «Pôr no sistema mudas que ainda não estão».' }
  };
  N.FILTROS_CONTAGEM = Object.fromEntries(Object.entries(CONTAGEM).map(([k, v]) => [k, v.ok]));   // para o teste de cobertura
  function contagem(filtro) {
    filtro = typeof filtro === 'string' && CONTAGEM[filtro] ? filtro : null;
    marcar('contagem', filtro);
    const cf = CONTAGEM[filtro] || { titulo: 'Contagem de stock', ok: () => true, info: 'Inventário de qualquer material, ferramenta ou produto. Contar e escrever o que há; se for diferente do sistema, a diferença fica registada.' };
    const itens = Object.values(I.item).filter(i => cf.ok(i.Item_Tipo_ID) && I.perm.has(`LOG-04|CORRECAO|${i.Item_Tipo_ID}`) && N.sim(i.Ativo == null ? 'S' : i.Ativo)).sort((a, b) => a.Nome.localeCompare(b.Nome, 'pt'));
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(null, null, 'Escolher…'),
      item: sel(itens.map(i => [i.Item_ID, `${i.Item_ID} · ${i.Nome} (${i.Unidade_ID || ''})`, (I.itemTipo[i.Item_Tipo_ID] || {}).Nome || i.Item_Tipo_ID]), null, 'Escolher…'),
      batch: sel([], null, 'Escolher…'), q: inp('number', '', { placeholder: 'quantidade contada', min: '0' }),
      est: h('input', { type: 'checkbox', style: 'width:auto;min-height:0' }), obs: h('textarea', {}) };
    const cxB = h('div', { hidden: true }, campo('Lote de produção contado', c.batch)), cxE = h('label', { style: 'display:flex;gap:10px;align-items:center', hidden: true }, c.est, 'Quantidade aproximada (estimada)');
    const sist = h('div', { class: 'info' }, 'Escolher o local e o material para ver o que o sistema tem.');
    const rast = () => { const it = I.item[c.item.value]; return !!it && N.sim((I.itemTipo[it.Item_Tipo_ID] || {}).Rastreado_por_Batch); };
    const ver = () => {
      cxE.hidden = c.batch.value !== '__novo';
      if (!c.item.value || !c.lote.value || (rast() && !c.batch.value)) { sist.textContent = 'Escolher o local e o material para ver o que o sistema tem.'; return; }
      const q = c.batch.value === '__novo' ? 0 : N.saldo(c.item.value, c.lote.value, rast() ? c.batch.value : '');
      sist.textContent = `No sistema: ${N.fmt(q, 3)} ${(I.item[c.item.value] || {}).Unidade_ID || ''}. Escrever o que se contou; a diferença fica registada.`;
    };
    const lotes = () => {
      const bat = N.batches(), ss = rast() ? N.saldos().filter(s => s.Item_ID === c.item.value && s.Lote_ID === c.lote.value && s.Batch_GUID) : [];
      cxB.hidden = !rast();
      c.batch.replaceChildren(h('option', { value: '' }, 'Escolher…'), ...ss.map(s => h('option', { value: s.Batch_GUID }, N.rotuloStock(s, bat))), h('option', { value: '__novo' }, 'Encontrado sem registo (lote novo)'));
      ver();
    };
    c.item.onchange = lotes; c.lote.onchange = lotes; c.batch.onchange = ver;
    const dados = () => ({ data: c.data.value, lote: c.lote.value, item: c.item.value, batch: c.batch.value, contado: c.q.value, estimado: c.est.checked, obs: c.obs.value });
    ecra(cf.titulo, h('div', { class: 'info' }, cf.info),
      h('div', { class: 'mut' }, h('b', {}, 'Contagem'), ' = o número no sistema estava errado (a coisa existe, contou-se mal antes). Regista-se aqui.'),
      h('div', { class: 'mut', style: 'margin-top:6px' }, h('b', {}, 'Baixa'), ' = a coisa deixou de existir (partiu, perdeu-se, morreu). Regista-se em «Outra atividade» › Inventário, com a causa.'),
      campo('Data da contagem', c.data), campo('Onde', c.lote), campo('Material ou produto', c.item), cxB, sist, campo('Quantidade contada', c.q), cxE, campo('Observações', c.obs),
      btn('Guardar contagem', () => registarComAlerta(() => N.alertaContagem(dados()), c.obs, () => N.contagem(dados()), () => contagem(filtro))));
  }
  // Inventário biológico (melhoria 22): ① sementes nos cofres (LOG-04), ② mudas nas estufas e viveiros (VIV-03), ③ árvores nos lotes e corredores (CAM-08)
  function inventarioBio() {
    const op = (n, t, s, fn) => h('div', { class: 'cartao', onclick: fn, style: 'cursor:pointer' }, h('div', { class: 't' }, `${n} ${t}`), h('div', { class: 's' }, s));
    ecra('Inventário biológico', h('div', { class: 'info' }, 'Escolher o que se vai contar.'),
      op('①', 'Sementes e garfos', 'contar cada lote de sementes nos cofres e de garfos guardados', () => contagem('sementes')),
      h('div', { class: 'mut' }, '② Mudas nas estufas e viveiros:'),
      op('②a', 'Recontar mudas que já estão no sistema', 'escolher o lote de mudas e escrever quantas há (a diferença fica registada)', () => contagem('mudas')),
      op('②b', 'Pôr no sistema mudas que ainda não estão', 'porta-enxertos ou já enxertadas, com a variedade se se souber (cada contagem fica com um código)', mudasInv),
      op('③', 'Árvores nos lotes e corredores', 'contagem das árvores vivas e mortas por lote e espécie (CAM-08)', () => atividade('CAM-08')));
  }
  // ------------------------------------------------------------ outra atividade (formulário pela biblioteca)
  function atividade(pre) {
    marcar('atividade');
    const ats = S.dados.tabelas.Atividade.filter(a => a.Ecra_App_ID && a.Ecra_App_ID !== 'VALID' && !N.SO_ECRA_PROPRIO[a.Atividade_ID]).sort((a, b) => a.Atividade_ID.localeCompare(b.Atividade_ID));
    const tipoNome = Object.fromEntries((S.dados.tabelas.Equipa_Tipo || []).map(t => [t.Equipa_Tipo_ID, t.Nome || t.Equipa_Tipo_ID]));
    const a = sel(ats.map(x => [x.Atividade_ID, `${x.Nome_App || x.Nome}`, tipoNome[x.Equipa_Tipo_ID] || x.Equipa_Tipo_ID]), null, 'Escolher…'), corpo = h('div', {});
    a.onchange = () => formAtividade(I.ativ[a.value], corpo);
    ecra(pre === 'MNT-04' ? 'Reportar problema' : 'Outra atividade', campo('Atividade', a), h('div', { class: 'mut' }, 'Plantação e sementeira no lote: no botão «Mudas» (D214). Enxertia: no botão «Enxertia».'), corpo);
    if (typeof pre === 'string' && I.ativ[pre]) { a.value = pre; a.onchange(); }   // ex.: Inventário biológico › Árvores = CAM-08
  }
  function formAtividade(at, corpo) {
    if (!at) return corpo.replaceChildren();
    const tipos = String(at.Lote_Tipos_Permitidos || '').split(',').filter(Boolean);
    const c = { data: inp('date', N.hoje(), { max: N.hoje() }), lote: selLote(tipos.length ? tipos : null), eq: sel(S.dados.tabelas.Equipa.map(e => [e.Equipa_ID, `${e.Equipa_ID} · ${e.Nome || ''}`]), null, '—'), q: inp('number'),
      nt: inp('number', '', { step: '1' }), hi: inp('time'), hf: inp('time'), obs: h('textarea', {}), oc: h('textarea', {}), octipo: sel(S.dados.tabelas.Ocorrencia_Tipo.filter(o => !(at.Atividade_ID === 'MNT-04' && o.Ocorrencia_Tipo_ID === 'FALTA_MATERIAL')).map(o => [o.Ocorrencia_Tipo_ID, o.Nome]), 'OUTRA'),
      oceq: !at.Sec_Equipamento && at.Sec_Ocorrencia ? selEquip(null, '— nenhuma (não é uma máquina)') : null };   // D202: sem secção de máquinas, a máquina escolhe-se no próprio problema
    let verReincide = null;   // D279: a pergunta da reincidência refaz-se quando a máquina ou a data mudam
    const movs = [], maqs = [], meds = [], dM = h('div', {}), dQ = h('div', {}), dD = h('div', {});
    const tm = N.tiposMovimento(at.Atividade_ID).filter(t => t !== 'CORRECAO');   // a correção de stock faz-se pela contagem (D165): aqui só somava
    function maisMov() {
      const r = { tipo: sel(tm.map(t => [t, (I.movTipo[t] || {}).Nome_App || t])), item: sel([], null, 'Escolher…'), batch: sel([], null, '—'), q: inp('number', '', { placeholder: 'qtd' }),
        obs: inp('text', '', { placeholder: 'causa (ex.: partiu-se, roubada, morreram com a seca)' }) };
      const cxB = h('div', { hidden: true }, r.batch), cxC = h('div', { hidden: true, style: 'margin-top:8px' }, h('label', {}, 'Causa da baixa', h('small', {}, ' · obrigatório')), r.obs);
      const itens = () => { cxC.hidden = !['PERDA', 'ABATE'].includes(r.tipo.value);   // melhoria 6: a baixa diz a causa
        r.item.replaceChildren(h('option', { value: '' }, 'Escolher…'), ...N.itensPara(at.Atividade_ID, r.tipo.value).map(i => h('option', { value: i.Item_ID }, `${i.Item_ID} · ${i.Nome} (${i.Unidade_ID})`))); lotes(); };
      const lotes = () => {
        const it = I.item[r.item.value], sinal = Number((I.movTipo[r.tipo.value] || {}).Sinal) || 1, rast = it && N.sim((I.itemTipo[it.Item_Tipo_ID] || {}).Rastreado_por_Batch);
        const bat = N.batches(), ss = rast && sinal < 0 ? N.saldos().filter(s => s.Item_ID === it.Item_ID && s.Lote_ID === c.lote.value && s.Batch_GUID) : [];
        cxB.hidden = !(rast && sinal < 0);
        r.batch.replaceChildren(h('option', { value: '' }, ss.length ? 'Escolher o lote de produção…' : 'Não há stock deste produto neste local'), ...ss.map(s => h('option', { value: s.Batch_GUID }, N.rotuloStock(s, bat))));
      };
      r.tipo.onchange = itens; r.item.onchange = lotes; itens(); movs.push(r);
      dM.append(h('div', { class: 'cartao' }, h('div', { class: 'dois' }, r.tipo, r.q), h('div', { style: 'margin-top:8px' }, r.item), cxB, cxC));
    }
    function maisMaq() {   // melhoria 12: rótulos claros, com a unidade do contador da máquina (km nas viaturas, h nos tratores e industriais)
      const r = { e: selEquip(null), op: selPessoa(null, 'Operador…'), hrs: inp('number', '', { placeholder: 'h' }), cont: inp('number', '', { placeholder: 'leitura' }) };
      const rotC = h('label', {}), ultC = h('div', { class: 'mut' });
      const un = () => {   // D284: a leitura do painel e as horas de trabalho são coisas diferentes (T05 trocou-as); na MNT-01 a oficina pede sempre a leitura
        const u = N.unidadeContador(r.e.value), ult = u && r.e.value ? N.ultimoContador(r.e.value) : null;
        rotC.replaceChildren(u ? `Leitura do ${N.nomeContador(u)} no fim (${u}), a do painel` : 'Conta-km ou conta-horas (leitura no fim)', h('small', {}, u && ['MNT-01', 'MNT-02'].includes(at.Atividade_ID) ? ' · a oficina pede-a' : ' · se tiver'));
        ultC.textContent = ult ? `Última leitura conhecida: ${N.fmt(ult.valor)} ${u} (${ult.data})` : '';
      };
      r.e.onchange = () => { un(); if (verReincide) verReincide(); }; un();
      maqs.push(r); dQ.append(h('div', { class: 'cartao' }, r.e, h('div', { style: 'margin-top:8px' }, campo('Operador', r.op)),
        h('div', { class: 'dois', style: 'margin-top:8px' }, campo('Horas que a máquina trabalhou neste trabalho', r.hrs, 'só o tempo deste trabalho (não a leitura do painel)'), h('div', {}, rotC, r.cont, ultC))));
    }
    // D220 (S6): só as famílias de medição da atividade (Familias_Medicao; vazio ou listas v2.8 = todas); «Outro parâmetro (todos)» nunca impede uma medição (D192)
    const lista = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean), famsAt = lista(at.Familias_Medicao), atrsAt = lista(at.Atributos_Arvore);
    const TODOS = '__todos', opcP = l => l.map(p => [p.Parametro_ID, `${p.Nome}${p.Unidade_ID ? ' (' + p.Unidade_ID + ')' : ''}`, p.Familia || '']);
    function maisMed() {
      const ps = S.dados.tabelas.Parametro_Medicao, daAt = famsAt.length ? ps.filter(p => famsAt.includes(p.Familia)) : ps;
      const r = { p: sel([...opcP(daAt), ...(daAt.length < ps.length ? [[TODOS, 'Outro parâmetro (todos)…']] : [])], null, 'Escolher…'), v: inp('number', '', { placeholder: 'valor' }),
        e: sel(S.dados.tabelas.Especie.map(e => [e.Especie_ID, e.Nome_Comum_PT]).sort((x, y) => x[1].localeCompare(y[1], 'pt')), null, 'Espécie (se for por espécie)') };
      r.p.onchange = () => { if (r.p.value === TODOS) r.p.replaceChildren(h('option', { value: '' }, 'Escolher…'), ...opcP(ps).map(([v, x]) => h('option', { value: v }, x))); };
      meds.push(r); dD.append(h('div', { class: 'cartao' }, h('div', { class: 'dois' }, r.p, r.v), h('div', { style: 'margin-top:8px' }, r.e)));
    }
    // Estado da máquina no fim do trabalho (Equipamento_Estado, Atributo «Estado»): ex.: avariada (AV) → em reparação (MN) → operacional (AT)
    const ests = [], dE = h('div', {}), arvs = [], dA = h('div', {});
    function maisEst() {
      if (!Object.keys(I.estEquip).length) return dE.replaceChildren(h('div', { class: 'info' }, 'As listas deste aparelho são antigas e não têm os estados das máquinas: atualizar as listas (Configuração).'));
      const r ={ e: selEquip(null, 'A máquina do trabalho (a 1.ª acima)'), v: sel(Object.values(I.estEquip).map(x => [x.Estado_ID, `${x.Nome} (${x.Estado_ID})`]), null, 'Como ficou…') };
      ests.push(r); dE.append(h('div', { class: 'cartao' }, h('div', { class: 'dois' }, r.e, r.v)));
    }
    // Estado da árvore (Arvore_Estado): árvores do local escolhido; o valor é uma lista quando o atributo a tem
    const arvoresDoLote = () => Object.values(I.arvore).filter(x => x.Lote_ID === c.lote.value).sort((x, y) => x.Arvore_ID.localeCompare(y.Arvore_ID));
    function maisArv() {
      const r = { a: sel([], null, 'Árvore…'), at: sel(Object.values(I.atributo).filter(x => x.Aplica_A === 'Arvore' && (!atrsAt.length || atrsAt.includes(x.Atributo_ID))).map(x => [x.Atributo_ID, x.Nome]), null, 'O que se regista…'), cx: h('div', { style: 'margin-top:8px' }), v: null };
      r.lotes = () => { const v = r.a.value; r.a.replaceChildren(h('option', { value: '' }, arvoresDoLote().length ? 'Árvore…' : 'Não há árvores registadas neste local'),
        ...arvoresDoLote().map(x => h('option', { value: x.Arvore_ID }, `${x.Arvore_ID}${x.Codigo_Etiqueta ? ' · ' + x.Codigo_Etiqueta : ''}${x.Especie_ID && I.esp[x.Especie_ID] ? ' · ' + I.esp[x.Especie_ID].Nome_Comum_PT : ''}`))); r.a.value = v; };
      r.at.onchange = () => { const lista = String((I.atributo[r.at.value] || {}).Lista_Valores || '').split(',').filter(Boolean);
        r.v = lista.length ? sel(lista.map(x => [x, x]), null, 'Valor…') : inp('text', '', { placeholder: 'valor' }); r.cx.replaceChildren(r.v); };
      r.lotes(); r.at.onchange(); arvs.push(r);
      dA.append(h('div', { class: 'cartao' }, h('div', { class: 'dois' }, r.a, r.at), r.cx));
    }
    const sec = (flag, titulo, div, mais, txt) => flag ? [h('h2', {}, titulo + (flag === 'O' ? ' (obrigatório)' : '')), div, h('button', { class: 'btn sec peq', type: 'button', onclick: mais }, txt)] : [];
    if (at.Sec_Movimento === 'O' && tm.length) maisMov(); if (at.Sec_Equipamento === 'O') maisMaq(); if (at.Sec_Medicao === 'O') maisMed();
    if (at.Sec_Estado_Equip === 'O') maisEst(); if (at.Sec_Estado_Arvore === 'O') maisArv();
    // P75 (D195): nas atividades de área já não há caixa «Área feita»: a área sai dos quadrados do desenho do lote (o campo fica escondido,
    // preenchido pelos quadrados). Num local sem desenho conta o local inteiro e não se grava área; à mão, só fora dos lotes (FAZ, ex.: CAM-07).
    const deArea = ['ha', 'm2'].includes(at.Unidade_Principal), rotQ = h('label', {}), cxQ = h('div', {}, rotQ, c.q);
    const quant = () => { const aMao = deArea && N.areaAMao(c.lote.value);
      cxQ.hidden = deArea && !aMao;
      rotQ.replaceChildren(deArea ? `Área feita (${at.Unidade_Principal})` : `Quantidade feita${at.Unidade_Principal ? ' (' + at.Unidade_Principal + ')' : ''}`,
        aMao ? h('small', {}, ' · trabalho fora dos lotes: escrever a área') : ''); };
    // D186 (ponto 10 do ensaio): desenho do lote com quadrados de 50 m; a área sai dos quadrados feitos hoje.
    // D186d: por defeito «início → fim» (toca-se onde começaram e onde acabaram, por linhas ou colunas, em vaivém ou não);
    // «um a um» para corrigir. Cinzento = já feito neste ciclo (BD + registos deste aparelho); verde = hoje; laranja = início.
    const dG = h('div', {});
    let escolhidos = new Set(), chkCiclo = null, inicio = null, ultima = null;
    const desenhar = () => {
      const g = deArea ? N.grelha(c.lote.value) : null;
      escolhidos = new Set(); chkCiclo = null; inicio = null; ultima = null; c.q.readOnly = false;
      if (deArea) c.q.value = '';   // a área é deste local: ao mudar de local não fica a do anterior
      if (!g) { dG.replaceChildren(deArea && c.lote.value && !N.areaAMao(c.lote.value) ? h('div', { class: 'info' }, 'Este local não tem desenho com quadrados: conta como feito o local inteiro e não se escreve a área.') : ''); return; }
      const SVGNS = 'http://www.w3.org/2000/svg', id = 'clip' + Math.random().toString(36).slice(2, 8);
      const el = (t, a) => { const e = document.createElementNS(SVGNS, t); Object.entries(a).forEach(([k, v]) => e.setAttribute(k, v)); return e; };
      const svg = el('svg', { viewBox: `0 0 ${g.largura} ${g.altura}`, class: 'grelha-lote', role: 'img', 'aria-label': `Desenho do lote ${c.lote.value}` });
      const d = g.aneis.map(r => 'M' + r.map(p => p.join(' ')).join('L') + 'Z').join(' ');
      const cp = el('clipPath', { id }); cp.append(el('path', { d, 'clip-rule': 'evenodd' }));
      const defs = el('defs', {}); defs.append(cp); svg.append(defs);
      const gq = el('g', { 'clip-path': `url(#${id})` }); svg.append(gq);
      const rects = {};
      const antes = () => (chkCiclo && chkCiclo.checked) ? new Set() : N.quadradosFeitos(c.lote.value, at.Atividade_ID);
      const info = h('div', { class: 'info' });
      const pintar = () => {
        const a0 = antes();
        Object.entries(rects).forEach(([cod, r]) => r.setAttribute('class', 'quad' + (cod === inicio ? ' inicio' : escolhidos.has(cod) ? ' hoje' : a0.has(cod) ? ' feito' : '')));
        opcoes.style.display = modo.value === 'faixa' ? '' : 'none'; guardaQ.value = [...escolhidos].sort().join(',');
        passo.replaceChildren(modo.value !== 'faixa' ? 'Toca em cada quadrado feito hoje (toca outra vez para o tirar).'
          : inicio ? 'Agora toca no quadrado onde acabaram.' : 'Toca no quadrado onde começaram e depois no quadrado onde acabaram.');
        const haHoje = N.areaQuadrados(c.lote.value, [...escolhidos]), nAnt = [...a0].filter(x => rects[x]).length;
        if (escolhidos.size) { c.q.value = at.Unidade_Principal === 'ha' ? haHoje : Math.round(haHoje * 10000); c.q.readOnly = true; } else c.q.readOnly = false;
        info.replaceChildren(`Área feita hoje: ${N.fmt(haHoje, 4)} ha (${escolhidos.size} quadrado(s)). Já feitos neste ciclo: ${nAnt} de ${g.quadrados.length} `
          + `(${N.fmt(N.areaQuadrados(c.lote.value, [...a0]), 4)} de ${N.fmt(g.area_ha, 4)} ha).`);
      };
      g.quadrados.forEach(q => {
        const cod = N.codQuadrado(q), r = el('rect', { x: q[3], y: q[4], width: g.lado, height: g.lado, class: 'quad' });
        r.addEventListener('click', () => {
          if (modo.value !== 'faixa') { ultima = null; if (escolhidos.has(cod)) escolhidos.delete(cod); else escolhidos.add(cod); pintar(); return; }
          if (!inicio) { inicio = cod; pintar(); return; }
          ultima = { ini: inicio, fim: cod, base: new Set(escolhidos) }; inicio = null; faixa();
        });
        rects[cod] = r; gq.append(r);
      });
      svg.append(el('path', { d, class: 'contorno', 'fill-rule': 'evenodd' }));
      // a última faixa refaz-se quando se muda o sentido, o vaivém ou o «recomeçar» (os já feitos no ciclo nunca entram no «hoje»)
      const faixa = () => {
        if (!ultima) return pintar();
        const a0 = antes(); escolhidos = new Set(ultima.base);
        N.quadradosFaixa(c.lote.value, ultima.ini, ultima.fim, sentido.value, vaivem.checked).forEach(k => { if (!a0.has(k)) escolhidos.add(k); });
        pintar();
      };
      const modo = sel([['faixa', 'Início → fim (onde começaram e onde acabaram)'], ['um', 'Um a um (tocar em cada quadrado)']], 'faixa');
      modo.onchange = () => { inicio = null; pintar(); };
      const sentido = sel([['linhas', 'Por linhas (horizontal)'], ['colunas', 'Por colunas (vertical)']], 'linhas');
      sentido.onchange = faixa;
      const vaivem = h('input', { type: 'checkbox', checked: true, onchange: faixa });
      const opcoes = h('div', {}, h('div', { class: 'dois' }, campo('Como trabalharam', sentido),
        h('label', { class: 'marca' }, vaivem, ' Em vaivém (uma linha para um lado, a seguinte para o outro); sem marca: sempre no mesmo sentido')));
      const passo = h('div', { class: 'info' });
      chkCiclo = h('input', { type: 'checkbox', onchange: faixa });
      // campo escondido com os quadrados de hoje: ao editar um registo (D169) repõe-se como os outros campos, pela ordem
      const guardaQ = h('input', { type: 'hidden' });
      guardaQ.onchange = () => { escolhidos = new Set(guardaQ.value ? guardaQ.value.split(',') : []); inicio = null; ultima = null; pintar(); };
      const faltam = () => { const a0 = antes(); ultima = null; inicio = null; g.quadrados.forEach(q => { const k = N.codQuadrado(q); if (!a0.has(k)) escolhidos.add(k); }); pintar(); };
      dG.replaceChildren(h('h2', {}, 'Quadrados do lote'), h('small', {}, 'Quadrados de 50 × 50 m; os da borda contam só a parte dentro do lote. '
          + 'Cinzento = já feito neste ciclo; verde = hoje; laranja = início escolhido.'), campo('Modo', modo), opcoes, passo, svg, info,
        h('div', { class: 'dois' }, h('button', { class: 'btn sec peq', type: 'button', onclick: faltam }, 'Escolher os que faltam'),
          h('button', { class: 'btn sec peq', type: 'button', onclick: () => { escolhidos = new Set(); inicio = null; ultima = null; c.q.value = ''; pintar(); } }, 'Limpar')),
        h('label', { class: 'marca' }, chkCiclo, ' Recomeçar o lote: ciclo novo (ex.: o capim voltou a crescer); o que estava feito deixa de contar'), guardaQ);
      pintar();
    };
    c.lote.onchange = () => { movs.forEach(r => r.item.onchange()); arvs.forEach(r => r.lotes()); quant(); desenhar(); };
    quant();
    desenhar();
    // melhorias 19 e 20: o que acontece às contagens de árvores e às mudas
    const AJUDA = {
      'CAM-08': 'Cada contagem é uma fotografia daquele dia: não soma nem tira stock. O n.º atual de árvores de um lote é a última contagem desse lote e espécie. Escrever as árvores vivas e, à parte, as mortas encontradas nesta contagem (o total sai por consulta).',
      'CAM-02': 'As mudas recebidas no lote ficam em stock no lote até serem plantadas: a plantação consome-as. Depois contam-se como árvores pela contagem de árvores (CAM-08), sem código por árvore; só as árvores especiais têm registo próprio.'
    };
    // D201 (P88): quem trabalhou (opcional). Cada pessoa numa etiqueta com ✕, sem repetidos; o n.º de trabalhadores sobe sozinho até ao n.º de
    // pessoas e pode ser maior (alerta «sem nome», não impede); nunca menor (recusa). O campo escondido guarda a lista para editar (D169).
    const pes = [], escP = selPessoa(null, 'Acrescentar pessoa…'), etiq = h('div', {}), guardaP = h('input', { type: 'hidden' });
    const pintarP = () => {
      guardaP.value = pes.join(',');
      etiq.replaceChildren(...pes.map(n => h('span', { class: 'etiq', style: 'display:inline-block;background:#fff;border:2px solid var(--g2);border-radius:16px;padding:4px 6px 4px 12px;margin:6px 6px 0 0;font-size:15px' },
        `${N.nomePessoa(n) || '?'} (${n}) `, h('button', { type: 'button', class: 'x', title: 'tirar', style: 'border:0;background:none;font-size:17px;color:var(--err);cursor:pointer;padding:0 4px',
          onclick: () => { pes.splice(pes.indexOf(n), 1); pintarP(); } }, '✕'))));
      const nt = N.num(c.nt.value);
      if (pes.length && (nt == null || nt < pes.length)) c.nt.value = pes.length;
    };
    escP.onchange = () => {
      const n = escP.value;
      if (!n) return;
      if (pes.includes(n)) aviso(`${N.nomePessoa(n) || n} já está na lista.`); else pes.push(n);
      escP.value = '';
      const cx = escP.previousElementSibling;
      // a pesquisa escolhe sozinha quando sobra um nome: a caixa limpa-se e perde o foco (no tablet fecha o teclado), para as letras que se
      // continuam a escrever não começarem outra pesquisa e acrescentarem outra pessoa sem querer; para a pessoa seguinte toca-se outra vez na caixa
      if (cx && cx.classList && cx.classList.contains('pesq')) { cx.value = ''; if (cx.oninput) cx.oninput(); cx.blur(); }
      pintarP();
    };
    guardaP.onchange = () => { pes.splice(0, pes.length, ...new Set(guardaP.value ? guardaP.value.split(',').filter(Boolean) : [])); pintarP(); };
    c.nt.onchange = () => {
      const nt = N.num(c.nt.value);
      if (pes.length && (nt == null || nt < pes.length)) { c.nt.value = pes.length; aviso(`O n.º de trabalhadores não pode ser menor do que as ${pes.length} pessoas escolhidas.`); }
    };
    const fts = at.Sec_Ocorrencia ? blocoFotos() : null;   // D203: fotografias do problema
    // D246: no «Reportar problema» o estado da máquina é uma pergunta opcional, só com máquina escolhida (no fim do formulário, para a edição
    // de um registo da app anterior repor os campos pela mesma ordem, D169); nas outras atividades fica a secção «Estado da máquina no fim»
    const mnt04 = at.Atividade_ID === 'MNT-04' && c.oceq, estAgora = mnt04 ? sel(Object.values(I.estEquip).map(x => [x.Estado_ID, `${x.Nome} (${x.Estado_ID})`]), null, '— não sei') : null;
    const cxAgora = mnt04 ? h('div', { hidden: true }, campo('Como está a máquina agora?', estAgora, 'opcional')) : '';
    if (mnt04) { const vis = () => { cxAgora.hidden = !c.oceq.value || !Object.keys(I.estEquip).length; if (cxAgora.hidden) estAgora.value = ''; }; const o = c.oceq.onchange; c.oceq.onchange = () => { if (o) o(); vis(); }; vis(); }
    // D279: a mesma avaria voltou? Só com uma avaria desta máquina resolvida há 30 dias ou menos; no fim do formulário, como o campo anterior (D169)
    const comReincide = ['MNT-04', 'MNT-02'].includes(at.Atividade_ID), reincide = comReincide ? sel([], null, '— não sei') : null;
    const cxReincide = comReincide ? h('div', { hidden: true }, campo('Esta máquina foi reparada há pouco tempo. É a mesma avaria que voltou?', reincide, 'opcional')) : '';
    if (comReincide) {
      verReincide = () => {
        const antes = reincide.value, l = N.avariasRecentes(c.oceq ? c.oceq.value : (maqs[0] ? maqs[0].e.value : ''), c.data.value);
        reincide.replaceChildren(h('option', { value: '' }, '— não sei'), ...(l.length ? [...l.map(x => h('option', { value: x.ref },
          `Sim, voltou: ${x.descricao.slice(0, 70)} (resolvida a ${x.fechada.slice(8, 10)}/${x.fechada.slice(5, 7)}, ${x.ref.split(' ')[0]})`)), h('option', { value: 'NAO' }, 'Não, é outro problema')] : []));
        reincide.value = [...reincide.options].some(o => o.value === antes) ? antes : '';
        cxReincide.hidden = !l.length;
      };
      if (c.oceq) { const o = c.oceq.onchange; c.oceq.onchange = () => { if (o) o(); verReincide(); }; }
      c.data.onchange = verReincide; verReincide();
    }
    corpo.replaceChildren(h('div', { class: 'info' }, at.Descricao || at.Nome), AJUDA[at.Atividade_ID] ? h('div', { class: 'info' }, AJUDA[at.Atividade_ID]) : '',
      h('div', { class: 'dois' }, campo('Data', c.data), campo('Equipa', c.eq)), campo('Onde', c.lote),
      // D202: reportar um problema (MNT-04) não é um trabalho: sem quantidade, pessoas nem horas
      ...(at.Atividade_ID === 'MNT-04' ? [] : [h('div', { class: 'dois' }, cxQ, campo('N.º de trabalhadores', c.nt)),
        campo('Quem trabalhou', escP, 'opcional · o n.º de trabalhadores acerta-se sozinho'), etiq, guardaP,
        dG,
        h('div', { class: 'dois' }, campo('Hora de início', c.hi), campo('Hora de fim', c.hf))]),
      ...sec(tm.length ? at.Sec_Movimento : '', 'Materiais e produtos', dM, maisMov, '+ material ou produto'), ...sec(at.Sec_Equipamento, 'Máquinas', dQ, maisMaq, '+ máquina'),
      ...sec(mnt04 ? '' : at.Sec_Estado_Equip, 'Estado da máquina no fim', dE, maisEst, '+ estado de outra máquina'),
      ...sec(at.Sec_Medicao, 'Medições', dD, maisMed, '+ medição'),
      ...sec(at.Sec_Estado_Arvore, 'Estado das árvores', dA, maisArv, '+ árvore'),
      ...(at.Sec_Ocorrencia ? [h('h2', {}, at.Sec_Ocorrencia === 'O' ? 'Problema ou avaria (obrigatório)' : 'Problema ou avaria (se houve)'), c.octipo,
        c.oceq ? h('div', { style: 'margin-top:8px' }, campo('Máquina ou equipamento', c.oceq, 'se for o caso')) : '',
        h('div', { style: 'margin-top:8px' }, campo(at.Atividade_ID === 'MNT-04' ? 'O que se passa e onde exatamente' : 'Descrição', c.oc)), ...(fts ? fts.elementos : [])] : []), campo('Observações', c.obs),
      cxAgora, cxReincide,
      btn('Guardar registo', () => registarComAlerta(() => [N.alertaPessoas(c.nt.value, pes.length), N.alertaMaquinas(maqs.map(r => ({ equipamento: r.e.value, contador: r.cont.value })), c.data.value, at.Atividade_ID),
        at.Atividade_ID === 'MNT-04' && fts && !fts.fotos.length ? 'Sem fotografias: uma fotografia do problema ajuda quem o vai resolver. Pode guardar assim.' : ''].filter(Boolean).join(' '),
      c.obs, () => N.atividade({ atividade: at.Atividade_ID, data: c.data.value, lote: c.lote.value, equipa: c.eq.value, quantidade: c.q.value, n_trab: c.nt.value, hora_ini: c.hi.value, pessoas: pes.slice(),
        fotos: fts ? fts.fotos.slice() : [],
        quadrados: [...escolhidos], ciclo_novo: !!(chkCiclo && chkCiclo.checked),
        hora_fim: c.hf.value, obs: c.obs.value, movimentos: movs.map(r => ({ tipo: r.tipo.value, item: r.item.value, batch: r.batch.value, qtd: r.q.value, obs: ['PERDA', 'ABATE'].includes(r.tipo.value) ? r.obs.value : '' })),
        maquinas: maqs.map(r => ({ equipamento: r.e.value, operador: r.op.value, horas: r.hrs.value, contador: r.cont.value })), medicoes: meds.map(r => ({ parametro: r.p.value, valor: r.v.value, especie: r.e.value })),
        estados_equip: mnt04 ? (c.oceq.value && estAgora.value ? [{ equipamento: c.oceq.value, valor: estAgora.value }] : [])
          : ests.map(r => ({ equipamento: r.e.value || (maqs[0] ? maqs[0].e.value : ''), valor: r.v.value })),
        estados_arvore: arvs.map(r => ({ arvore: r.a.value, atributo: r.at.value, valor: r.v ? r.v.value : '' })),
        ocorrencia: { tipo: c.octipo.value, descricao: c.oc.value, equipamento: c.oceq ? c.oceq.value : '' }, reincide: reincide ? reincide.value : '', causa_nas_baixas: true }), atividade)));
  }

  // ------------------------------------------------------------ stock e registos
  // melhoria 1: pesquisa por nome ou código e escolha do local; o código ao lado do nome (ex.: «FJ-019 · Tesoura de poda»)
  function stock() {
    const bat = N.batches(), por = {};
    N.saldos().forEach(s => { (por[s.Lote_ID] = por[s.Lote_ID] || []).push(s); });
    const ls = Object.keys(por).sort();
    const loc = sel(ls.map(l => [l, N.nomeLote(l), (I.faz[(I.lote[l] || {}).Fazenda_ID] || {}).Fazenda_Nome || '']), null, 'Todos os locais');
    loc.dataset.pesq = '1';   // a pesquisa geral do ecrã já faz o papel da caixa de pesquisa
    const pq = h('input', { type: 'search', class: 'pesq', placeholder: '🔍 material ou código (ex.: tesoura, FJ-019)…', autocomplete: 'off' }), lista = h('div', {});
    const linha = s => { const b = bat[s.Batch_GUID];
      return `${s.Item_ID} · ${N.nomeItem(s.Item_ID)}${b ? ' · ' + (b.Codigo_Externo || b.Batch_Codigo) : ''}: ${N.fmt(s.Qtd, 3)} ${(I.item[s.Item_ID] || {}).Unidade_ID || ''}`; };
    const mostrar = () => {
      const termos = semAcentos(pq.value).split(/\s+/).filter(Boolean);
      const cartoes = ls.filter(l => !loc.value || l === loc.value).map(l => {
        const ss = por[l].filter(s => termos.every(t => semAcentos(linha(s)).includes(t))).sort((a, b) => N.nomeItem(a.Item_ID).localeCompare(N.nomeItem(b.Item_ID), 'pt'));
        return ss.length ? h('div', { class: 'cartao' }, h('div', { class: 't' }, N.nomeLote(l)), ss.map(s => h('div', { class: 's' }, linha(s)))) : null;
      }).filter(Boolean);
      lista.replaceChildren(...(cartoes.length ? cartoes : [h('div', { class: 'info' }, ls.length ? 'Nada encontrado com estes filtros.' : 'Sem stock registado.')]));
    };
    pq.oninput = mostrar; loc.onchange = mostrar;
    ecra('Stock', h('div', { class: 'mut' }, `Dados de ${String(S.dados.gerado_em).slice(0, 16).replace('T', ' ')} mais os registos deste aparelho.`),
      campo('Local', loc), pq, lista);
    mostrar();
  }
  const dataHora = s => String(s || '').slice(0, 16).replace('T', ' ');
  // P74 e P83 (D195): avisa dos registos com o ficheiro criado que a BD ainda não confirmou: rejeitados e sem recibo
  function avisoEnviados() {
    const f = N.enviadosForaDaBD(), rej = N.rejeitadosDe(), pac = N.pacotesPorConfirmar();
    const hora = dataHora(S.dados.gerado_em), semRec = pac.filter(p => p.semRecibo), nEspera = pac.filter(p => !p.semRecibo).reduce((a, p) => a + p.registos.length, 0);
    return [
      f.ficheiros.map(x => { const rs = f.rejeitados.filter(r => rej[r.id] === x);
        return h('div', { class: 'cartao aviso-forte' }, h('div', { class: 't' }, `⚠ REJEITADO no escritório: ${rs.length} registo(s) NÃO estão na BD`),
          h('div', { class: 's' }, `Ficheiro ${x.ficheiro}. ${x.motivo ? 'Motivo: ' + x.motivo : ''}`),
          h('div', { class: 's' }, '«Corrigir» volta a pôr estes registos em «por enviar»: corrigir (Editar) ou apagar o registo indicado e enviar de novo. O stock deste aparelho continua a contá-los.'),
          h('button', { class: 'btn sec peq', type: 'button', onclick: async () => { try { const n = N.reabrir(x.ficheiro); await persistir(); const tr = N.codigosRenovados || [], nr = N.codigosNaoRenovados || [];
            if (nr.length) aviso(`${n} registo(s) de volta a «por enviar», mas o código ${nr.join(', ')} é repetido e não se pode trocar: apagar esse registo e refazê-lo.`);
            else aviso(`${n} registo(s) de volta a «por enviar»${tr.length ? '; código repetido trocado por um novo (' + tr.map(t => t.de + ' → ' + t.para).join(', ') + ')' : ''}.`, 'ok'); registos(); } catch (e) { aviso(e.message); } } }, 'Corrigir')); }),
      semRec.map(p => h('div', { class: 'cartao aviso-forte' }, h('div', { class: 't' }, `⚠ Sem confirmação da BD: ${p.registos.length} registo(s) do ficheiro criado a ${dataHora(p.enviado)}`),
        h('div', { class: 's' }, `As listas do escritório (de ${hora}) ainda não têm estes registos. Se o ficheiro já está na pasta Enviar, basta esperar que o escritório o importe. Se o ficheiro se perdeu, voltar a criá-lo: não fica nada repetido.`),
        h('button', { class: 'btn sec peq', type: 'button', onclick: () => reenviar(p.pacote) }, 'Voltar a criar o ficheiro'))),
      nEspera ? h('div', { class: 'info' }, `${nEspera} registo(s) com o ficheiro criado, à espera de o escritório os importar (as listas de ${hora} ainda não os têm).`) : null];
  }
  // P83 (D195): três grupos: por enviar (editam-se e apagam-se) → ficheiro criado, à espera da confirmação → confirmados na BD
  function registos() {
    const porEnv = N.porEnviar(), pacotes = N.pacotesPorConfirmar(), fe = N.enviadosForaDaBD();
    const conf = S.registos.filter(r => r.confirmado).slice(-30).reverse();
    const guiaBtn = r => r.tipo === 'guia' ? h('button', { class: 'btn sec peq', type: 'button', onclick: () => imprimirGuia(r) }, 'Imprimir guia') : null;
    const cartao = (r, etq, cls) => h('div', { class: 'cartao' }, h('div', { class: 't' }, r.resumo, h('span', { class: 'etq' + (cls ? ' ' + cls : '') }, etq)), h('div', { class: 's' }, r.criado_em.replace('T', ' ')), guiaBtn(r));
    ecra('Os meus registos', avisoEnviados(),
      porEnv.length ? [h('div', { class: 'info' }, `${porEnv.length} registos por enviar. Tocar em «Enviar»: a app cria o ficheiro, que vai para a pasta Enviar (MML_Sincronizacao, no OneDrive).`), btn(`Enviar ${porEnv.length} registos`, () => enviar())]
        : h('div', { class: 'info' }, 'Não há registos por enviar.'),
      h('h2', {}, '1. Por enviar'), porEnv.slice().reverse().map(r => h('div', { class: 'cartao' }, h('div', { class: 't' }, r.resumo), h('div', { class: 's' }, r.criado_em.replace('T', ' ')),
        h('button', { class: 'btn sec peq', type: 'button', onclick: () => editar(r) }, 'Editar'), guiaBtn(r),
        h('button', { class: 'btn perigo peq', type: 'button', onclick: async () => { if (!confirm('Apagar este registo?')) return; try { N.apagar(r.id); await persistir(); registos(); } catch (e) { aviso(e.message); } } }, 'Apagar'))),
      pacotes.length || fe.rejeitados.length ? [h('h2', {}, '2. Ficheiro criado, à espera da confirmação da BD'),
        h('div', { class: 'mut' }, 'Já não se editam nem se apagam neste aparelho (um erro corrige-se no escritório). Ficam confirmados quando este aparelho receber as listas do escritório com eles.'),
        pacotes.map(p => [h('div', { class: 'mut', style: 'margin-top:10px' }, `Ficheiro ${p.pacote || 'enviado com uma versão anterior da app'} · criado a ${dataHora(p.enviado)} · ${p.registos.length} registo(s)`),
          p.registos.map(r => cartao(r, p.semRecibo ? 'sem confirmação' : 'à espera')),
          p.semRecibo ? h('button', { class: 'btn sec peq', type: 'button', onclick: () => reenviar(p.pacote) }, 'Voltar a criar este ficheiro') : null]),
        fe.rejeitados.map(r => cartao(r, 'REJEITADO'))] : null,
      conf.length ? [h('h2', {}, '3. Confirmados na BD (últimos 30)'), conf.map(r => cartao(r, '✔ na BD', 'env'))] : null);
  }
  // Editar (D169): reabre o mesmo ecrã com os valores gravados; ao gravar, o novo substitui o antigo; ao sair sem gravar, o antigo volta.
  const ABRIR = {
    entradaCofre: () => entradaCofre(), sementesArvore: () => sementesArvore(), semearEstufa: () => semearEstufa(), semearLote: () => semearLote(), plantar: () => plantar(), morreram: () => morreram(),   // D214
    colheita: () => colheita(), guia: a => guia(a), combustivel: a => combustivel(a), ferramentas: a => ferramentas(a), garfos: () => garfos(), material: () => material(), pedirMaterial: () => pedirMaterial(), avariasAbertas: a => avariasAbertas(a), pedidosAbertos: a => pedidosAbertos(a), enxertia: () => enxertia(), mudasInv: () => mudasInv(),
    contagem: a => contagem(a), atividade: () => atividade(), substrato: () => substrato(), tubos: () => tubos(), sementeira: () => sementeira(), biofertilizante: () => biofertilizante(),
    etapa: a => { const s = N.stockPara('PRO-02').find(x => x.Batch_GUID === a.b && x.Lote_ID === a.l); if (!s) throw new Error('O lote de produção já não está à espera desta etapa.'); etapa(s); },
    embalar: a => { const s = N.paraEmbalar(true).find(x => x.Batch_GUID === a.b && x.Lote_ID === a.l); if (!s) throw new Error('O produto já não está por embalar.'); embalar(s); },
    dividir: a => { const s = N.embalagensEmStock().find(x => x.Batch_GUID === a.b && x.Lote_ID === a.l); if (!s) throw new Error('O saco de origem já não tem stock neste local.'); dividirUm(s); }, entregarSacos: () => entregarSacos(),
    receberUma: g => { const d = N.guiasAbertas().find(x => x.Documento_GUID === g); if (!d) throw new Error('A guia já não está por receber.'); receberUma(d); }
  };
  function editar(r) {
    let ret;
    try { ret = N.retirar(r.id); } catch (e) { return aviso(e.message); }
    const ui = ret.registo.ui;
    try {
      if (!ABRIR[ui.chave]) throw new Error('Este tipo de registo não se edita: apagar e registar de novo.');
      ABRIR[ui.chave](ui.arg);
      edicao = { ret, nav: navegacoes };
      restaurar(ui);
      if (fotosWidget && (ret.registo.fotos || []).length) fotosWidget.repor(ret.registo.fotos);   // D203
      $('#titulo').textContent = 'Editar · ' + $('#titulo').textContent;
      $('#ecra').prepend(h('div', { class: 'info' }, `A editar: ${ret.registo.resumo}. Ao gravar, substitui o registo antigo. Para desistir, tocar em «Início».`));
    } catch (e) { N.repor(ret); edicao = null; aviso(e.message); registos(); }
  }
  // P83 (D195): ao criar o ficheiro, os registos passam logo a «ficheiro criado» (já não se editam nem se apagam: se o ficheiro chegar ao
  // escritório, entram na BD). Não se pergunta se ficou guardado: a confirmação vem da BD, nas listas novas.
  async function enviar(regs) {
    let pacote;
    try { pacote = N.exportar(regs); } catch (e) { return aviso(e.message); }
    const nome = N.nomeExportacao(), texto = JSON.stringify(pacote), ids = pacote.registos.map(r => r.id);
    const ficheiro = new File([texto], nome, { type: 'application/json' });
    N.marcarEnviados(ids, nome);
    const gravado = persistir();   // grava em paralelo: a partilha tem de começar logo a seguir ao toque
    let partilhado = false, naPasta = false, automatico = false;
    if (S.cfg && S.cfg.envio && navigator.onLine !== false) {   // S3b (D218): envio automático pelo fluxo; se falhar, segue pelos caminhos de sempre
      const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
      try {
        const r = await fetch(N.urlEnvio(S.cfg.envio, nome), { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: texto, signal: ac.signal });
        automatico = r.ok;
        if (!r.ok) aviso(`O envio automático falhou (resposta ${r.status}): o ficheiro vai pela pasta, pela partilha ou pelas Transferências.`);
      } catch (e) { aviso('Sem envio automático (' + (e.name === 'AbortError' ? 'sem resposta em 30 s' : e.message) + '): o ficheiro vai pela pasta, pela partilha ou pelas Transferências.'); }
      finally { clearTimeout(t); }
    }
    if (automatico) naPasta = true;
    else if (PASTA.h && (PASTA.ok || await pastaPermissao(true))) {   // D199: no PC ligado à pasta, o ficheiro vai direto para Enviar
      try { await enviarParaPasta(nome, texto); naPasta = true; } catch (e) { aviso('Não consegui escrever na pasta Enviar (' + e.message + '): o ficheiro vai pela partilha ou pelas Transferências.'); }
    }
    if (!naPasta && navigator.canShare && navigator.canShare({ files: [ficheiro] })) {
      try { await navigator.share({ files: [ficheiro], title: nome }); partilhado = true; } catch (e) { /* cancelado: segue para o download */ }
    }
    if (!naPasta && !partilhado) { const a = h('a', { href: URL.createObjectURL(ficheiro), download: nome }); document.body.append(a); a.click(); a.remove(); }
    await gravado;
    ecra('Ficheiro criado', h('div', { class: 'cartao' }, h('div', { class: 't' }, '✔ ' + nome), h('div', { class: 's' }, `${ids.length} registos`)),
      h('div', { class: naPasta ? 'cartao' : 'info' }, automatico ? 'O ficheiro foi enviado sozinho para a pasta Enviar (OneDrive). O escritório importa-o e a confirmação chega com as listas novas.'
        : naPasta ? 'O ficheiro foi para a pasta Enviar (OneDrive). O escritório importa-o sozinho e as listas novas chegam a este PC sozinhas, normalmente em menos de meia hora.'
        : partilhado ? 'O ficheiro foi entregue à aplicação escolhida: confirmar que fica na pasta MML_Sincronizacao › Enviar, no OneDrive.'
        : 'O ficheiro ficou nas Transferências deste aparelho. Pô-lo na pasta MML_Sincronizacao › Enviar, no OneDrive.'),
      h('div', { class: 'info' }, 'Estes registos já não se editam nem se apagam neste aparelho. Ficam «confirmados» quando o escritório os importar e este aparelho receber as listas novas. Se o ficheiro se perder, a app avisa e deixa voltar a criá-lo, sem repetir nada.'),
      btn('Início', inicio), btn('Os meus registos', registos, 'sec'));
    verListasLink();   // D250: com o endereço das listas, aproveita a rede para trazer as listas (e confirmações) mais recentes
  }
  // «Voltar a criar o ficheiro» (P83): os mesmos registos, com os mesmos identificadores, num ficheiro novo; o importador não grava duas vezes
  function reenviar(nomePacote) {
    const p = N.pacotesPorConfirmar().find(x => x.pacote === nomePacote);
    if (!p) return aviso('Este ficheiro já não tem registos à espera de confirmação.');
    if (!confirm(`Voltar a criar o ficheiro com os ${p.registos.length} registo(s) que a BD ainda não confirmou?\n\nSão os mesmos registos: se o ficheiro antigo também chegar ao escritório, não fica nada repetido (a BD reconhece-os e não os grava duas vezes).`)) return;
    return enviar(p.registos);
  }

  // ------------------------------------------------------------ arranque
  async function arrancar() {
    $('#voltar').onclick = inicio;
    new MutationObserver(ligarPesquisas).observe($('#ecra'), { childList: true, subtree: true });
    if (!(await BDL.abrir())) {   // D284: sem disco não se regista (os registos perder-se-iam ao fechar)
      if (SEM_AUTO) BDL.semDisco = true;
      else return ecraJanela('Este aparelho não deixa guardar', 'O browser não deixou a app guardar os registos neste aparelho, por isso a app não abre para registar: o que se registasse perdia-se ao fechar. Usar o Chrome normal (não a janela anónima) e tentar de novo.', 'Tentar de novo', () => location.reload());
    }
    if (!(await tomarJanela())) return ecraJanela('A app já está aberta noutra janela', 'Registar em duas janelas ao mesmo tempo apaga registos. Fechar a outra janela (ou o separador do Chrome) e abrir de novo; ou tocar em «Usar esta janela» e a outra fica parada. Nada do que está guardado se perde.', 'Usar esta janela', usarEstaJanela);
    return arrancarDepoisDaJanela();
  }
  async function arrancarDepoisDaJanela() {
    S.arrancou = true;
    await lerEstado();
    let d = await BDL.ler('dados'), novos = false;
    if (location.protocol.startsWith('http')) {   // há um mml_dados.json ao lado e é mais recente: atualiza as listas (sem rede fica com os guardados)
      try { const r = await fetch('mml_dados.json', { cache: 'no-store' }); if (r.ok) { const n = await r.json(); if (!d || String(n.gerado_em) > String(d.gerado_em)) { novos = !!d; d = n; await BDL.gravar('dados', d); } } } catch (e) { /* sem ficheiro ao lado: pede-se ao utilizador */ }
    }
    if (d) { try { if (N.carregarDados(d) && S.cfg) await persistir(); } catch (e) { aviso(e.message); } }   // P83: grava as confirmações que as listas trazem
    S.aparelho = await BDL.ler('aparelho');   // D199: identificador deste aparelho, gerado na 1.ª abertura; vai em cada ficheiro enviado
    if (!S.aparelho) { S.aparelho = N.uuid(); await BDL.gravar('aparelho', S.aparelho); }
    PASTA.h = PASTA.pode ? (await BDL.ler('pasta')) || null : null;
    if (PASTA.h && await pastaPermissao(false) && await lerListasPasta()) novos = true;
    const verPasta = async () => {   // com a pasta ligada, as listas novas chegam sozinhas (de 5 em 5 minutos e ao voltar à app)
      if (PASTA.ok && await lerListasPasta()) { aviso(`Listas atualizadas (de ${dataHora(S.dados.gerado_em)}).`, 'ok'); if (emInicio && !edicao) inicio(); }
    };
    setInterval(verPasta, 5 * 60e3);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') verPasta(); });
    const semAuto = /[?&](teste=1|ver=)/.test(location.search);   // nos testes e nas capturas não se vai à rede nem se pergunta «Quem regista»
    if (!semAuto) {   // D250: listas pelo endereço ao abrir, ao voltar à app e de 15 em 15 min
      setInterval(verListasLink, 15 * 60e3);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') verListasLink(); });
      window.addEventListener('online', verListasLink);
    }
    if (/[?&]teste=1/.test(location.search) && S.dados) {   // verificação automática dos ecrãs (testes/test_app.py)
      S.cfg = { tablet: 'T01', n_mec: String(S.dados.tabelas.Colaborador[0].N_Mec), fazenda: '', quem_em: N.hoje() };
      const res = [];
      for (const [nome, fn] of [['inicio', inicio], ['colheita', colheita], ['processamento', processamento], ['embalagem', embalagem], ['dividir', dividir], ['entregar-sacos', entregarSacos], ['guia', guia], ['receber', receber],
        ['combustivel-a', () => combustivel('a')], ['combustivel-e', () => combustivel('e')], ['combustivel-c', () => combustivel('c')], ['ferramentas-e', () => ferramentas('e')], ['ferramentas-d', () => ferramentas('d')], ['ferramentas-q', () => ferramentas('q')], ['atividade', atividade], ['biopot', biopot], ['substrato', substrato], ['tubos', tubos], ['sementeira', sementeira], ['enxertia', enxertia], ['garfos', garfos], ['material', material], ['pedir-material', pedirMaterial], ['avarias-abertas', () => avariasAbertas()], ['pedidos-abertos', () => pedidosAbertos()],['inventario-mudas', mudasInv], ['contagem', contagem], ['contagem-armazem', () => contagem('armazem')], ['contagem-sementes', () => contagem('sementes')], ['contagem-mudas', () => contagem('mudas')], ['inventario-bio', inventarioBio], ['cam08', () => atividade('CAM-08')], ['biofertilizante', biofertilizante], ['stock', stock],
        ['mudas', mudas], ['entrada-cofre', entradaCofre], ['sementes-arvore', sementesArvore], ['atividade-cam08', () => atividade('CAM-08')], ['atividade-bio02', () => atividade('BIO-02')], ['semear', semear], ['semear-estufa', semearEstufa], ['semear-lote', semearLote], ['carregar', () => guia('mudas')], ['plantar', plantar], ['morreram', morreram],   // D214
        ['registos', registos], ['configuracao', configuracao]]) {
        try { fn(); res.push(`${nome}:${/\[object /.test($('#ecra').textContent) ? 'ERRO [object] no ecrã' : $('#ecra').children.length}`); } catch (e) { res.push(`${nome}:ERRO ${e.message}`); }
      }
      try {   // todos os formulários de atividade abrem e nenhum mostra «[object …]» (lista dentro de lista, melhorias 7 e 17)
        atividade(); const s = $('#ecra select'), mal = [];
        for (const o of s.options) { if (o.value) { s.value = o.value; s.onchange(); if (/\[object |null|undefined/.test($('#ecra').textContent)) mal.push(o.value); } }
        res.push(`formularios-atividade:${mal.length ? 'ERRO [object]/null em ' + mal.join(',') : 'ok'}`);
      } catch (e) { res.push('formularios-atividade:ERRO ' + e.message); }
      try {   // quadrados do lote (D186): o CAM-03 num lote com desenho mostra a grelha; 3 toques preenchem e bloqueiam a área
        atividade('CAM-03');
        const lq = Object.keys(S.dados.grelhas || {}).find(l => (I.lote[l] || {}).Lote_Tipo_ID === 'PLT' && N.grelha(l).quadrados.length >= 3);
        const sl = [...document.querySelectorAll('#ecra select')].find(x => [...x.options].some(o => o.value === lq));
        if (!lq || !sl) throw new Error('sem lote com desenho no formulário');
        sl.value = lq; sl.onchange();
        const rs = [...document.querySelectorAll('#ecra svg.grelha-lote rect.quad')];
        if (rs.length !== N.grelha(lq).quadrados.length) throw new Error(`${rs.length} quadrados no ecrã, esperados ${N.grelha(lq).quadrados.length}`);
        const modo = [...document.querySelectorAll('#ecra select')].find(x => [...x.options].some(o => o.value === 'faixa'));
        if (!modo || modo.value !== 'faixa') throw new Error('o modo «início → fim» não vem escolhido por defeito');
        const clicar = r => r.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        const campoQ = () => [...document.querySelectorAll('#ecra input[type=number]')].find(x => x.readOnly);
        // início → fim (D186d): o 1.º e o último quadrado do desenho; o resultado tem de ser o da função N.quadradosFaixa
        const cods = N.grelha(lq).quadrados.map(N.codQuadrado), a0 = N.quadradosFeitos(lq, 'CAM-03');
        clicar(rs[0]);
        const comInicio = document.querySelectorAll('#ecra rect.quad.inicio').length === 1;
        clicar(rs[rs.length - 1]);
        const fx = N.quadradosFaixa(lq, cods[0], cods[cods.length - 1], 'linhas', true).filter(k => !a0.has(k));
        const eFx = N.areaQuadrados(lq, fx), cF = campoQ();
        const bomF = comInicio && fx.length > 0 && cF && Math.abs(N.num(cF.value) - eFx) < 1e-9 && document.querySelectorAll('#ecra rect.quad.hoje').length === fx.length;
        // um a um: limpar e 3 toques
        [...document.querySelectorAll('#ecra button')].find(x => x.textContent.trim() === 'Limpar').onclick();
        modo.value = 'um'; modo.onchange();
        rs.slice(0, 3).forEach(clicar);
        const esperado = N.areaQuadrados(lq, cods.slice(0, 3));
        // editar (D169): reabre-se o ecrã e repõem-se os campos; os 3 quadrados voltam a verde e a área fica bloqueada
        const ui = capturar(); atividade('CAM-03'); restaurar(ui);
        const c3 = campoQ();
        const bom = c3 && Math.abs(N.num(c3.value) - esperado) < 1e-9 && document.querySelectorAll('#ecra rect.quad.hoje').length === 3;
        res.push(`quadrados:${bom && bomF ? 'ok' : 'ERRO ' + (!bomF ? `início → fim (${fx.length} esperados, ${document.querySelectorAll('#ecra rect.quad.hoje').length} no ecrã)` : 'um a um: área ' + (c3 ? c3.value + ' em vez de ' + esperado : 'sem campo bloqueado'))}`);
      } catch (e) { res.push('quadrados:ERRO ' + e.message); }
      try {   // caixa de pesquisa (D170): aparece nas listas longas e filtra
        guia(); await new Promise(r => setTimeout(r, 0));
        const cx = $('#ecra input.pesq'), s = cx && cx.nextElementSibling, n0 = s ? s.options.length : 0;
        if (!cx) throw new Error('sem caixa de pesquisa na guia');
        cx.value = 'ARM-003'; cx.oninput();
        res.push(`pesquisa:${s.options.length < n0 && s.value === 'ARM-003' ? 'ok' : 'ERRO filtro ' + s.options.length + '/' + n0}`);
      } catch (e) { res.push('pesquisa:ERRO ' + e.message); }
      try {   // imprimir guia e editar (D169, D170): grava uma guia pelo ecrã, imprime, edita e desiste
        const antes = S.registos.length; guia(); await new Promise(r => setTimeout(r, 0));
        const ss = Array.from(document.querySelectorAll('#ecra select'));
        const ori = ss.find(x => Array.from(x.options).some(o => o.value === 'ARM-003')); ori.value = 'ARM-003'; ori.onchange();
        const livre = Array.from(document.querySelectorAll('#ecra input[placeholder="o que é"]'))[0], ql = Array.from(document.querySelectorAll('#ecra input[placeholder="qtd"]'))[0];
        const dt = Array.from(document.querySelectorAll('#ecra input[placeholder="nome do destino"]'))[0], tipo = ss.find(x => Array.from(x.options).some(o => o.value === 'e'));
        tipo.value = 'e'; tipo.onchange(); dt.value = 'Destino TESTE'; livre.value = 'Ferramenta emprestada TESTE'; ql.value = '2';
        await registar(() => N.guia({ data: N.hoje(), origem: 'ARM-003', destino_lote: '', destino_texto: dt.value, finalidade: 'Interno', linhas_livres: [{ descricao: livre.value, qtd: ql.value, unidade: 'un' }] }));
        const r = S.registos[S.registos.length - 1];
        if (S.registos.length !== antes + 1 || !r.ui || r.ui.chave !== 'guia') throw new Error('a guia não ficou gravada com os campos');
        imprimirGuia(r); if (!$('#ecra .folha')) throw new Error('sem folha de impressão'); if (!$('#ecra .folha .qr svg')) throw new Error('guia sem QR');
        editar(r); const dt2 = Array.from(document.querySelectorAll('#ecra input[placeholder="nome do destino"]'))[0];
        if (!dt2 || dt2.value !== 'Destino TESTE' || S.registos.includes(r)) throw new Error('editar não repôs os campos');
        inicio(); if (!S.registos.includes(r)) throw new Error('desistir de editar perdeu o registo');
        S.registos.splice(S.registos.indexOf(r), 1); await persistir();
        res.push('imprimir-editar:ok');
      } catch (e) { res.push('imprimir-editar:ERRO ' + e.message); }
      try {   // melhoria 17: a lista «Enviados» mostra os cartões e não «[object HTMLDivElement]»
        const env = { id: 'teste-env', tipo: 'atividade', criado_em: N.agora(), resumo: 'Registo enviado TESTE', enviado: true, tabelas: {} };
        S.registos.push(env); registos(); const txt = $('#ecra').textContent; S.registos.splice(S.registos.indexOf(env), 1);
        res.push(`enviados:${/object HTML/.test(txt) ? 'ERRO object HTML' : txt.includes('Registo enviado TESTE') ? 'ok' : 'ERRO sem o cartão'}`);
      } catch (e) { res.push('enviados:ERRO ' + e.message); }
      try {   // melhoria 7: o MNT-02 mostra o estado da máquina e a avaria como obrigatórios
        atividade(); const s = $('#ecra select'); s.value = 'MNT-02'; s.onchange(); const txt = $('#ecra').textContent;
        const falta = ['Estado da máquina no fim (obrigatório)', 'Problema ou avaria (obrigatório)'].filter(x => !txt.includes(x));
        res.push(`mnt02:${falta.length ? 'ERRO falta ' + falta.join(' e ') + ' [' + s.value + ']' : 'ok'}`);
      } catch (e) { res.push('mnt02:ERRO ' + e.message); }
      try {   // D279: a pergunta da reincidência só aparece com uma avaria resolvida há pouco, grava-se e repõe-se ao editar
        const seg0 = S.dados.seguimento, eq = Object.keys(I.equip).find(e => /^EP-TA-/.test(e)), outra = Object.keys(I.equip).find(e => /^EL-RC-/.test(e));
        S.dados.seguimento = { avarias: [{ id: 'AV-TESTE-01', linha: '1', objeto: `${eq} · TESTE`, descricao: 'TESTE fuga', estado: 'Resolvido', mudou_em: N.hoje() }], fechados: { AV: ['Resolvido', 'Anulada'] } };
        try {
          const lista = t => Array.from(document.querySelectorAll('#ecra select')).find(x => Array.from(x.options).some(o => o.value === t));
          const perg = () => Array.from(document.querySelectorAll('#ecra label')).find(l => l.textContent.startsWith('Esta máquina foi reparada')), vis = () => !perg().closest('[hidden]');
          atividade('MNT-04'); const m = lista(eq);
          if (vis()) throw new Error('aparece sem máquina');
          m.value = outra; m.onchange(); if (vis()) throw new Error('aparece noutra máquina');
          m.value = eq; m.onchange(); if (!vis()) throw new Error('não aparece');
          lista('NAO').value = 'AV-TESTE-01 L1';
          const lo = Array.from(document.querySelectorAll('#ecra label')).find(l => l.textContent.startsWith('Onde')).parentElement.querySelector('select'); lo.value = 'FAZ-001'; lo.onchange();
          await registar(() => N.atividade({ atividade: 'MNT-04', data: N.hoje(), lote: 'FAZ-001', reincide: lista('NAO').value, ocorrencia: { tipo: 'OUTRA', descricao: 'TESTE', equipamento: eq } }));
          const r = S.registos[S.registos.length - 1];
          try {
            if (r.tabelas.Evento[0].Documento_Ref !== 'Reincidência de AV-TESTE-01 L1') throw new Error('não gravou: ' + r.tabelas.Evento[0].Documento_Ref);
            editar(r); if (!lista('NAO') || lista('NAO').value !== 'AV-TESTE-01 L1') throw new Error('editar não repôs a resposta');
            inicio();
          } finally { const i = S.registos.indexOf(r); if (i >= 0) S.registos.splice(i, 1); await persistir(); }
          atividade('MNT-02'); const q = Array.from(document.querySelectorAll('#ecra select')).filter(x => Array.from(x.options).some(o => o.value === eq))[0];
          q.value = eq; q.onchange(); if (!vis()) throw new Error('não aparece na reparação (MNT-02)');
          res.push('reincidencia:ok');
        } finally { S.dados.seguimento = seg0; }
      } catch (e) { res.push('reincidencia:ERRO ' + e.message); }
      try {   // D201: quem trabalhou — 2 pessoas → n.º 2, sem repetidos; baixar para 1 volta a 2. D202: «Reportar problema» sem pessoas nem horas, com a máquina
        atividade(); const s = $('#ecra select'); s.value = 'CAM-03'; s.onchange();
        const escP = Array.from(document.querySelectorAll('#ecra select')).find(x => Array.from(x.options).some(o => o.textContent === 'Acrescentar pessoa…'));
        const ns = Object.keys(I.colab).slice(0, 2);
        [ns[0], ns[1], ns[0]].forEach(n => { escP.value = n; escP.onchange(); });
        const nt = Array.from(document.querySelectorAll('#ecra label')).find(l => l.textContent.startsWith('N.º de trabalhadores')).parentElement.querySelector('input');
        const ok1 = nt.value === '2' && document.querySelectorAll('#ecra .etiq').length === 2;
        nt.value = '1'; nt.onchange();
        const ok2 = nt.value === '2';
        // escrever um n.º mecanográfico letra a letra (só enquanto a caixa tem o foco): entra uma pessoa e a caixa fica vazia e sem foco
        ligarPesquisas();   // a caixa de pesquisa liga-se pelo MutationObserver, que só corre depois deste código síncrono
        const cx = escP.previousElementSibling, n3 = String(Object.keys(I.colab)[2]); cx.focus();
        for (const ch of n3) { if (document.activeElement !== cx) break; cx.value += ch; cx.oninput(); }
        const ok4 = document.querySelectorAll('#ecra .etiq').length === 3 && nt.value === '3' && cx.value === '' && document.activeElement !== cx;
        const dbg = `pesq=${cx.classList.contains('pesq')} etiq=${document.querySelectorAll('#ecra .etiq').length} nt=${nt.value} caixa=${cx.value.length} foco=${document.activeElement === cx}`;
        atividade('MNT-04'); const txt = $('#ecra').textContent;
        const ok3 = !txt.includes('N.º de trabalhadores') && txt.includes('Máquina ou equipamento') && txt.includes('Problema ou avaria (obrigatório)');
        res.push(`pessoas:${ok1 && ok2 && ok3 && ok4 ? 'ok' : 'ERRO ' + [ok1, ok2, ok3, ok4].join('/') + ` [${dbg}]`}`);
      } catch (e) { res.push('pessoas:ERRO ' + e.message); }
      try {   // D203: uma imagem grande reduz-se para JPEG com o lado maior 1280 px; o «Reportar problema» mostra os botões e a miniatura
        const cv = document.createElement('canvas'); cv.width = 3000; cv.height = 1500; cv.getContext('2d').fillRect(0, 0, 100, 100);
        const blob = await new Promise(res => cv.toBlob(res, 'image/png'));
        const d = await reduzirFoto(blob);
        const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = d; });
        atividade('MNT-04'); const txt = $('#ecra').textContent;
        fotosWidget.repor([{ dados: d.split(',')[1] }]);
        const ok = d.startsWith('data:image/jpeg;base64,/9j/') && img.naturalWidth === 1280 && img.naturalHeight === 640 && txt.includes('📷 Tirar fotografia')
          && txt.includes('nunca pessoas') && document.querySelectorAll('#ecra .foto img').length === 1 && $('#ecra').textContent.includes('1 de 4 fotografias');
        res.push(`fotos:${ok ? 'ok' : 'ERRO ' + [d.slice(0, 30), img.naturalWidth, img.naturalHeight].join('/')}`);
      } catch (e) { res.push('fotos:ERRO ' + e.message); }
      try {   // melhoria 3 (D180): o n.º de ordem da colheita não se vê, mas editar mantém o mesmo código COL
        const lt = Object.values(I.lote).find(l => l.Lote_Tipo_ID === 'PLT').Lote_ID, esp = N.especiesComFruto().find(x => !(S.dados.tabelas.Variedade || []).some(v => v.Especie_ID === x.Especie_ID));
        colheita(); const ss = Array.from(document.querySelectorAll('#ecra select'));
        const sE = ss.find(x => Array.from(x.options).some(o => o.value === esp.Especie_ID)), sL = ss.find(x => Array.from(x.options).some(o => o.value === lt));
        sE.value = esp.Especie_ID; sE.onchange(); sL.value = lt; sL.onchange();
        const q = Array.from(document.querySelectorAll('#ecra input[type=number]'))[0]; q.value = '7';
        if (Array.from(document.querySelectorAll('#ecra label')).some(l => /ordem/i.test(l.textContent) && l.offsetParent)) throw new Error('o n.º de ordem ainda se vê');
        await registar(() => N.colheita({ data: N.hoje(), lote: lt, especie: esp.Especie_ID, quantidade: '7', ordem: Array.from(document.querySelectorAll('#ecra input[readonly]'))[0].value }));
        const r = S.registos[S.registos.length - 1], cod = r.codigo;
        editar(r); q.value = '8';
        const q2 = Array.from(document.querySelectorAll('#ecra input[type=number]'))[0]; q2.value = '8';
        await registar(() => N.colheita({ data: N.hoje(), lote: lt, especie: esp.Especie_ID, quantidade: q2.value, ordem: Array.from(document.querySelectorAll('#ecra input[readonly]'))[0].value }));
        const r2 = S.registos[S.registos.length - 1];
        res.push(`colheita-editar:${r2.codigo === cod && !S.registos.includes(r) ? 'ok' : 'ERRO ' + cod + ' passou a ' + r2.codigo}`);
        S.registos.splice(S.registos.indexOf(r2), 1); await persistir();
      } catch (e) { res.push('colheita-editar:ERRO ' + e.message); }
      try {   // melhoria 22 (D180): todos os tipos que o LOG-04 conta chegam-se pela página inicial (armazém, sementes e garfos, mudas)
        const fora = (S.dados.tabelas.Item_Tipo || []).map(t => t.Item_Tipo_ID).filter(t => I.perm.has(`LOG-04|CORRECAO|${t}`) && !Object.values(N.FILTROS_CONTAGEM).some(ok => ok(t)));
        res.push(`inventarios-cobertura:${fora.length ? 'ERRO sem caminho: ' + fora.join(',') : 'ok'}`);
      } catch (e) { res.push('inventarios-cobertura:ERRO ' + e.message); }
      try {   // D192: embalar mais do que havia mostra o alerta, aceita observação e grava na mesma
        const s = N.paraEmbalar(true).find(x => x.esgotado);
        if (!s) throw new Error('não há nenhum lote já todo embalado nos dados de teste');
        embalagem(true); const temLista = $('#ecra').textContent.includes(s.batch.Codigo_Externo);
        embalar(s);
        const nAntes = S.registos.length, ns = Array.from(document.querySelectorAll('#ecra input[type=number]')); ns[0].value = '60'; ns[1].value = '1';
        const botao = t => Array.from(document.querySelectorAll('#ecra button')).find(b => b.textContent === t);
        botao('Guardar embalagem').onclick();
        const cx = $('#alerta-registo'), mostrou = !!cx && S.registos.length === nAntes, nota = cx.querySelector('textarea'); nota.value = 'TESTE motivo'; nota.oninput();
        await botao('Guardar').onclick(); await new Promise(z => setTimeout(z, 200));
        const r = S.registos[S.registos.length - 1], gravou = S.registos.length === nAntes + 1 && r.tabelas.Evento[0].Observacao === 'TESTE motivo' && Number(r.tabelas.Movimento[0].Quantidade) === -59;
        res.push(`embalar-alerta:${temLista && mostrou && gravou ? 'ok' : `ERRO lista ${temLista}, alerta ${mostrou}, gravou ${gravou}`}`);
        if (gravou) { S.registos.splice(S.registos.indexOf(r), 1); await persistir(); }
      } catch (e) { res.push('embalar-alerta:ERRO ' + e.message); }
      try {   // dividir um saco e entregar: alerta acima do saldo, editar mantém os códigos e as escolhas, a entrega tira o saco do stock
        const botao = t => Array.from(document.querySelectorAll('#ecra button')).find(b => b.textContent === t), esperar = () => new Promise(z => setTimeout(z, 200)), ult = () => S.registos[S.registos.length - 1];
        const s = N.embalagensEmStock()[0], nAntes = S.registos.length;
        if (!s) throw new Error('não há sacos nos dados de teste');
        const pesos = v => { const ns = Array.from(document.querySelectorAll('#ecra input[type=number]')); v.forEach((x, i) => { ns[i].value = x; ns[i].oninput(); }); };
        dividir(); const temLista = $('#ecra').textContent.includes(s.batch.Codigo_Externo);
        dividirUm(s); pesos([s.Qtd + 101, 1]); botao('Guardar divisão').onclick();
        const alerta = !!$('#alerta-registo') && S.registos.length === nAntes;
        dividirUm(s); botao('+ outro saco').click(); pesos([0.3, 0.1, 0.4, 0.1]); await botao('Guardar divisão').onclick(); await esperar();
        const r = ult(), cods = r.codigos.join(), gravou = S.registos.length === nAntes + 1 && r.codigos.length === 2 && r.codigos.every(x => $('#ecra').textContent.includes(x));
        editar(r); const reposto = Array.from(document.querySelectorAll('#ecra input[type=number]')).map(x => x.value).join() === '0.3,0.1,0.4,0.1';
        await botao('Guardar divisão').onclick(); await esperar();
        const r2 = ult(), editou = r2 !== r && r2.codigos.join() === cods && S.registos.length === nAntes + 1;
        entregarSacos(); const nb = r2.tabelas.Batch[0].Batch_GUID, campos = () => Array.from(document.querySelectorAll('#ecra select'));
        campos()[0].value = 'VENDA'; campos()[0].onchange(); campos()[1].value = s.Lote_ID; campos()[1].onchange(); campos()[2].value = nb; campos()[2].onchange();
        await botao('Guardar entrega').onclick(); await esperar();
        const e1 = ult(), vendeu = e1.tipo === 'entrega' && !N.embalagensEmStock().some(x => x.Batch_GUID === nb);
        editar(e1); const voltou = campos()[0].value === 'VENDA' && campos()[1].value === s.Lote_ID && campos()[2].value === nb;
        await botao('Guardar entrega').onclick(); await esperar();
        const certo = temLista && alerta && gravou && reposto && editou && vendeu && voltou && S.registos.length === nAntes + 2;
        res.push(`dividir-entregar:${certo ? 'ok' : `ERRO lista ${temLista}, alerta ${alerta}, gravou ${gravou}, reposto ${reposto}, editou ${editou}, vendeu ${vendeu}, voltou ${voltou}, ${$('#ecra').textContent.slice(0, 80)}`}`);
        S.registos.splice(nAntes); await persistir();
      } catch (e) { res.push('dividir-entregar:ERRO ' + e.message); }
      try {   // melhoria 9 (D180): um registo de um ficheiro rejeitado aparece como REJEITADO e «Corrigir» volta a pô-lo por enviar
        const rj = { id: 'teste-rej', tipo: 'atividade', criado_em: N.agora(), resumo: 'Registo rejeitado TESTE', enviado: N.agora(), app: N.VERSAO_APP,
          tabelas: { Evento: [{ Evento_GUID: 'teste-rej-ev', Data: N.hoje() }], Movimento: [], Batch: [], Evento_Equipamento: [], Documento: [] }, atualizar: { Documento: [] } };
        const antesRej = S.dados.rejeitados; S.registos.push(rj); S.dados.rejeitados = [{ ficheiro: 'MML_registos_T01_TESTE.json', dispositivo: 'T01', motivo: 'TESTE', registos: ['teste-rej'] }];
        inicio(); const txt = $('#ecra').textContent, btnC = Array.from(document.querySelectorAll('#ecra button')).find(b => b.textContent === 'Corrigir');
        const okAviso = txt.includes('REJEITADO no escritório') && !!btnC;
        const n = N.reabrir('MML_registos_T01_TESTE.json');
        res.push(`rejeitado-corrigir:${okAviso && n === 1 && rj.enviado === false ? 'ok' : 'ERRO aviso ' + okAviso + ', reabertos ' + n}`);
        S.registos.splice(S.registos.indexOf(rj), 1); S.dados.rejeitados = antesRej; await persistir();
      } catch (e) { res.push('rejeitado-corrigir:ERRO ' + e.message); }
      try {   // P83 (D195): ficheiro criado → sem confirmação (listas mais recentes do que o ficheiro) → confirmado quando as listas o trazem
        const ev = { Evento_GUID: 'teste-p83-ev', Data: N.hoje() };
        const r = { id: 'teste-p83', tipo: 'atividade', criado_em: N.agora(), resumo: 'Recibo TESTE', enviado: false, app: N.VERSAO_APP,
          tabelas: { Evento: [ev], Movimento: [], Batch: [], Medicao: [], Evento_Equipamento: [], Ocorrencia: [], Equipamento_Estado: [], Arvore_Estado: [], Documento: [], Documento_Linha: [] }, atualizar: { Documento: [], Documento_Linha: [] } };
        S.registos.push(r); N.marcarEnviados([r.id], 'MML_registos_T01_P83.json'); r.enviado = '2000-01-01T00:00:00';   // criado antes destas listas
        registos(); const t1 = $('#ecra').textContent, temBotao = Array.from(document.querySelectorAll('#ecra button')).some(b => b.textContent === 'Voltar a criar este ficheiro');
        const fechado = (() => { try { N.apagar(r.id); return false; } catch (e) { return true; } })();
        I.recentes.add(ev.Evento_GUID); const n = N.confirmarRecibos(); I.recentes.delete(ev.Evento_GUID);
        registos(); const t2 = $('#ecra').textContent, vivo = N.registosVivos().includes(r);
        res.push(`recibo:${t1.includes('Sem confirmação da BD') && temBotao && fechado && n === 1 && r.confirmado && t2.includes('Confirmados na BD') && !vivo ? 'ok'
          : `ERRO aviso ${t1.includes('Sem confirmação da BD')}, botão ${temBotao}, fechado ${fechado}, confirmados ${n}, vivo ${vivo}`}`);
        S.registos.splice(S.registos.indexOf(r), 1); await persistir();
      } catch (e) { res.push('recibo:ERRO ' + e.message); }
      try {   // P84 (D195): a faixa da versão nova só deixa atualizar com tudo enviado e confirmado na BD
        const pe = { id: 'teste-p84', tipo: 'atividade', criado_em: N.agora(), resumo: 'P84 TESTE', enviado: false, tabelas: { Evento: [] }, atualizar: { Documento: [] } };
        versaoNova = 'TESTE'; S.registos.push(pe); mostrarFaixa();
        const bF = t => [...document.querySelectorAll('#faixa button')].some(b => b.textContent.includes(t));
        const bloq = !$('#faixa').hidden && $('#faixa').textContent.includes('por enviar') && !bF('Atualizar a app') && bF('Atualizar listas') && $('#faixa').textContent.includes('Nunca apagar os dados');   // D250
        S.registos.splice(S.registos.indexOf(pe), 1); mostrarFaixa();
        const livre = bF('Atualizar a app') === N.podeAtualizar().ok;
        versaoNova = null; mostrarFaixa();
        res.push(`atualizacao:${bloq && livre && $('#faixa').hidden ? 'ok' : `ERRO bloqueada ${bloq}, livre ${livre}`}`);
      } catch (e) { res.push('atualizacao:ERRO ' + e.message); }
      try {   // D250: «O meu dia» é o 1.º grupo (4 botões), Stock em «Armazém», Configuração em «Aparelho»; linha de estado e «A registar»
        inicio();
        const hs = [...document.querySelectorAll('#ecra h2')].map(x => x.textContent), grupo = t => { const h2 = [...document.querySelectorAll('#ecra h2')].find(x => x.textContent === t);
          return h2 ? [...h2.nextElementSibling.querySelectorAll('.tile')].map(b => b.children[1].firstChild.textContent) : []; };
        const dia = grupo('O meu dia').join(','), arm = grupo('Armazém e inventários'), apa = grupo('Aparelho').join(','), av = grupo('Avarias e manutenção').join(',');
        const est = $('#linha-estado'), quem = $('#linha-quem');
        const pe = { id: 'teste-d250', tipo: 'atividade', criado_em: N.agora(), resumo: 'D250 TESTE', enviado: false, app: N.VERSAO_APP,
          tabelas: { Evento: [], Movimento: [], Batch: [], Medicao: [], Evento_Equipamento: [], Ocorrencia: [], Equipamento_Estado: [], Arvore_Estado: [], Documento: [], Documento_Linha: [] }, atualizar: { Documento: [], Documento_Linha: [] } };
        S.registos.push(pe); inicio(); const estEnv = $('#linha-estado').textContent; S.registos.splice(S.registos.indexOf(pe), 1);
        const erros = [hs[0] === 'O meu dia' || 'grupo 1: ' + hs[0], dia === 'Os meus registos,Atualizar listas,Outra atividade,Reportar problema' || 'o meu dia: ' + dia,
          arm[arm.length - 1] === 'Stock' || 'stock: ' + arm.join(','), apa === 'Configuração' || 'aparelho: ' + apa, av === 'Avarias em aberto' || 'avarias: ' + av,
          !hs.includes('Outros') || 'ainda há «Outros»', !!est && /Tudo confirmado|à espera|rejeitado|por enviar/.test(est.textContent) || 'sem linha de estado',
          /1 registo\(s\) por enviar/.test(estEnv) || 'linha de estado com 1 por enviar: ' + estEnv,
          !!quem && quem.textContent.includes(S.cfg.n_mec) && quem.textContent.includes('Mudar') || 'sem linha «A registar»'].filter(x => x !== true);
        const guardado = S.cfg; S.cfg = Object.assign({}, S.cfg, { quem_em: '2000-01-01' }); inicio();
        const perguntou = $('#ecra').textContent.includes('Quem regista hoje neste aparelho?') && $('#ecra select').value === String(guardado.n_mec);
        S.cfg = guardado; configuracao();
        const cfgOk = [...document.querySelectorAll('#ecra label')].some(l => l.textContent.startsWith('Listas automáticas (endereço)'));
        if (!perguntou) erros.push('pergunta diária não apareceu com a pessoa de ontem'); if (!cfgOk) erros.push('Configuração sem «Listas automáticas»');
        res.push(`inicio-10c:${erros.length ? 'ERRO ' + erros.join('; ') : 'ok'}`);
      } catch (e) { res.push('inicio-10c:ERRO ' + e.message); }
      document.title = 'MML-TESTE ' + res.join(' | ');
      return;
    }
    const ver = (location.search.match(/[?&]ver=(\w+)/) || [])[1];   // só para capturas de ecrã nos testes: ?ver=colheita
    if (ver && S.dados) { S.cfg = Object.assign(S.cfg || { tablet: 'T01', n_mec: String(S.dados.tabelas.Colaborador[0].N_Mec), fazenda: 'CDBC' }, { quem_em: N.hoje() }); return ({ inicio, colheita, guia, combustivel, embalagem, processamento, stock, biopot, substrato, tubos, sementeira, registos }[ver] || inicio)(); }
    inicio();
    if (novos) aviso(`Listas atualizadas (dados de ${String(S.dados.gerado_em).slice(0, 16).replace('T', ' ')}).`, 'ok');
    verListasLink();
    if (BDL.semDisco) aviso('Atenção: este browser não está a deixar guardar no aparelho. Os registos perdem-se ao fechar. Usar o Chrome normal (não a janela anónima).');
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    ligarAtualizacoes();
  }
  // ------------------------------------------------------------ atualizações da app (P84, D195)
  // O service worker (sw.js) abre a versão em uso e descarrega a nova inteira; a app só passa para a nova quando se toca em
  // «Atualizar a app», e o botão só aparece com tudo enviado e confirmado na BD (D181). Fechar e abrir a app não muda de versão.
  let versaoNova = null;
  function mostrarFaixa() {
    const f = $('#faixa'); if (!f) return;
    if (!versaoNova || !S.dados) { f.hidden = true; f.replaceChildren(); return; }
    const p = N.podeAtualizar(), falta = [p.porEnviar && p.porEnviar + ' por enviar', p.porConfirmar && p.porConfirmar + ' por confirmar', p.rejeitados && p.rejeitados + ' rejeitado(s)'].filter(Boolean);
    f.hidden = false;
    f.replaceChildren(h('b', {}, `Há uma versão nova da app (${versaoNova}). `),
      ...(p.ok ? [h('span', {}, 'Está tudo confirmado na BD: pode atualizar-se agora.'), btn('Atualizar a app', atualizarApp)]
        : [h('span', {}, `Atualiza-se quando todos os registos estiverem enviados e confirmados na BD (faltam: ${falta.join(', ')}).`),
          h('div', {}, btn('🔄 Atualizar listas', atualizarListas, 'sec peq'), h('small', {}, ' é isto que traz a confirmação. ')),
          h('div', { class: 'faixa-nunca' }, 'Nunca apagar os dados da página nem desinstalar a app: os registos por enviar perdem-se.')]));
  }
  function atualizarApp() {
    const c = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!c || !N.podeAtualizar().ok) return aviso('Ainda não se pode atualizar: enviar os registos e esperar a confirmação da BD.');
    aviso('A atualizar a app…', 'ok');
    c.postMessage('ativar');   // o sw.js passa a usar a versão nova e responde «ativada»: a página recarrega
  }
  function ligarAtualizacoes() {
    if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
    const sw = navigator.serviceWorker, perguntar = () => { if (sw.controller) sw.controller.postMessage('versao'); };
    sw.addEventListener('message', ev => {
      const m = ev.data || {};
      if (m.tipo === 'versao') { versaoNova = m.em_uso !== m.nova ? m.nova : null; mostrarFaixa(); }
      if (m.tipo === 'ativada') location.reload();
    });
    sw.addEventListener('controllerchange', perguntar);   // um service worker novo tomou conta: pode trazer versão nova
    const procurar = () => sw.getRegistration().then(reg => reg && reg.update()).then(perguntar).catch(() => {});   // D250: ao voltar à app e de 30 em 30 min
    sw.register('sw.js', { updateViaCache: 'none' }).then(reg => reg.update()).catch(() => {});
    sw.ready.then(perguntar);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') procurar(); });
    setInterval(procurar, 30 * 60e3);
  }
  window.addEventListener('error', e => aviso('Erro: ' + e.message));
  arrancar();
})();
