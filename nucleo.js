/* MML — app de registo. Núcleo: estado, numeração, stock e construção dos registos (sem ecrãs).
   Corre no browser e no Node (testes). Cada registo é um conjunto de linhas das tabelas do esquema (Evento, Movimento, Batch,
   Medicao, Evento_Equipamento, Ocorrencia, Documento, Documento_Linha), pronto para o importador do escritório. */
(function (root) {
  'use strict';
  const N = {};
  N.VERSAO_APP = '2026-12-17b';   // igual à VERSAO de sw.js (o teste confere); cada registo guarda-a (P74)
  const S = N.S = { cfg: null, dados: null, registos: [], cont: { evt: 0, bat: 0, col: {}, emb: {}, doc: {} }, aparelho: '' };   // aparelho: identificador gerado na 1.ª abertura (D199)
  const I = N.I = {};
  const EPS = 1e-6;
  const pad = (n, k) => String(n).padStart(k, '0');
  N.pad = pad;
  N.uuid = function () {
    const c = root.crypto || (typeof require !== 'undefined' ? require('crypto').webcrypto : null);
    if (c && c.randomUUID) return c.randomUUID();
    const b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const x = Array.from(b, v => pad(v.toString(16), 2)).join('');
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
  };
  N.hoje = function () { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`; };
  N.agora = function () { const d = new Date(); return `${N.hoje()}T${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}:${pad(d.getSeconds(), 2)}`; };
  N.num = function (v) { if (v === '' || v == null) return null; const x = Number(String(v).replace(',', '.')); return isNaN(x) ? null : x; };
  N.fmt = function (v, casas) { if (v == null || v === '') return ''; return Number(v).toLocaleString('pt-PT', { maximumFractionDigits: casas == null ? 2 : casas }); };
  const r3 = x => Math.round(x * 1000) / 1000;
  function falha(msg) { const e = new Error(msg); e.utilizador = true; throw e; }
  function exigir(cond, msg) { if (!cond) falha(msg); }

  // ---------------------------------------------------------------- dados (bibliotecas e estado da BD)
  N.carregarDados = function (d) {
    exigir(d && d.formato === 'mml-dados/1', 'Este ficheiro não é um ficheiro de dados da app (mml_dados.json).');
    S.dados = d;
    const t = d.tabelas, mapa = (nome, chave) => Object.fromEntries((t[nome] || []).map(x => [String(x[chave]), x]));
    I.lote = mapa('Lote', 'Lote_ID'); I.item = mapa('Item', 'Item_ID'); I.itemTipo = mapa('Item_Tipo', 'Item_Tipo_ID');
    I.esp = mapa('Especie', 'Especie_ID'); I.vari = mapa('Variedade', 'Variedade_ID'); I.ativ = mapa('Atividade', 'Atividade_ID');
    I.equip = mapa('Equipamento', 'Equipamento_ID'); I.modelo = mapa('Modelo', 'Modelo_ID'); I.colab = mapa('Colaborador', 'N_Mec');
    I.param = mapa('Parametro_Medicao', 'Parametro_ID'); I.docTipo = mapa('Documento_Tipo', 'Documento_Tipo_ID');
    I.movTipo = mapa('Movimento_Tipo', 'Movimento_Tipo_ID'); I.faz = mapa('Fazenda', 'Fazenda_ID'); I.loteTipo = mapa('Lote_Tipo', 'Lote_Tipo_ID');
    I.atributo = mapa('Atributo_Estado', 'Atributo_ID'); I.estEquip = mapa('Estado_Equipamento', 'Estado_ID'); I.arvore = mapa('Arvore', 'Arvore_ID');
    I.perm = new Set((t.Atividade_Permissao || []).map(p => `${p.Atividade_ID}|${p.Movimento_Tipo_ID}|${p.Item_Tipo_ID}`));
    I.rotas = (t.Produto_Etapa || []).slice().sort((a, b) => a.Especie_ID.localeCompare(b.Especie_ID) || Number(a.Ordem) - Number(b.Ordem));
    I.recentes = new Set(d.eventos_recentes || []);
    I.docsUsados = new Set(d.documentos_usados || []);
    I.restricao = {};
    (t.Lote_Item_Permitido || []).forEach(x => { (I.restricao[x.Lote_ID] = I.restricao[x.Lote_ID] || new Set()).add(x.Item_ID); });
    return N.confirmarRecibos();   // P83: n.º de registos que estas listas confirmam (quem chama grava-os no aparelho)
  };
  N.nomeLote = id => { const l = I.lote[id]; return l ? `${id} · ${l.Nome || ''}`.trim() : (id || ''); };
  N.nomeItem = id => (I.item[id] || {}).Nome || id || '';
  N.nomePessoa = n => { const c = I.colab[String(n)]; return c ? c.Nome : (n ? String(n) : ''); };
  N.nomeEquip = id => {
    const e = I.equip[id]; if (!e) return id || '';
    const m = I.modelo[e.Modelo_ID] || {}, tp = ((S.dados.tabelas.Equipamento_Tipo || []).find(t => t.Classe_ID === e.Classe_ID && t.Tipo_ID === e.Tipo_ID) || {}).Nome;
    return [id, m.Marca || tp, m.Modelo && m.Modelo !== 'PENDENTE' ? m.Modelo : '', e.Matricula].filter(Boolean).join(' · ');
  };
  // D279: nas listas de escolha o tipo vem logo a seguir ao código («EL-RC-003 · Roçadora · Husqvarna · 555FX»), para não se trocar de máquina
  N.rotuloEquip = id => {
    const e = I.equip[id]; if (!e) return id || '';
    const m = I.modelo[e.Modelo_ID] || {}, tp = ((S.dados.tabelas.Equipamento_Tipo || []).find(t => t.Classe_ID === e.Classe_ID && t.Tipo_ID === e.Tipo_ID) || {}).Nome;
    return [id, String(tp || '').replace(/\s*\(.*\)$/, ''), m.Marca, m.Modelo && m.Modelo !== 'PENDENTE' ? m.Modelo : '', e.Matricula].filter(Boolean).join(' · ');
  };
  // armazém da mesma fazenda de um local (por defeito para guardar o produto embalado, D168)
  N.armazemDe = lote => { const l = I.lote[lote]; if (!l) return ''; if (l.Lote_Tipo_ID === 'ARM') return lote;
    const a = Object.values(I.lote).filter(x => x.Lote_Tipo_ID === 'ARM' && x.Fazenda_ID === l.Fazenda_ID).sort((x, y) => x.Lote_ID.localeCompare(y.Lote_ID))[0]; return a ? a.Lote_ID : ''; };
  N.horasEntre = (hi, hf) => { if (!hi || !hf) return null; const m = s => { const [h, mi] = s.split(':').map(Number); return h * 60 + mi; }; const d = m(hf) - m(hi); return d > 0 ? Math.round(d / 6) / 10 : null; };
  N.sim = v => ['S', 'TRUE', '1', 'SIM'].includes(String(v == null ? '' : v).toUpperCase());
  // conta-km ou conta-horas da máquina (Modelo.Unidade_Contador: h / km); '' = não tem (melhorias 2 e 12)
  N.unidadeContador = id => { const e = I.equip[id]; const u = e && (I.modelo[e.Modelo_ID] || {}).Unidade_Contador; return u === 'h' || u === 'km' ? u : ''; };
  N.nomeContador = u => u === 'km' ? 'conta-km' : u === 'h' ? 'conta-horas' : 'conta-km ou conta-horas';
  // última leitura conhecida: a do escritório (contadores.contador_equip) ou a dos registos deste aparelho, a mais recente.
  // Com `ate` (data do registo) só contam as leituras desse dia ou de antes: um abastecimento atrasado compara-se com o que havia nesse dia.
  N.ultimoContador = function (id, ate) {
    const of = ((S.dados.contadores || {}).contador_equip || {})[id];
    let melhor = of && (!ate || String(of.data || '') <= ate) ? { valor: Number(of.valor), data: String(of.data || '') } : null;
    N.registosVivos().forEach(r => { const ev = r.tabelas.Evento[0] || {};
      if (ate && String(ev.Data) > ate) return;
      r.tabelas.Evento_Equipamento.forEach(l => { const c = N.num(l.Contador);
        if (l.Equipamento_ID === id && c > 0 && (!melhor || String(ev.Data) >= melhor.data)) melhor = { valor: c, data: String(ev.Data) }; }); });
    return melhor;
  };
  // área do lote em ha; os corredores CLT sem área própria usam a do lote-pai (D175); null = sem área (regra N44 do validador)
  N.areaLote = function (id) {
    const l = I.lote[id]; if (!l) return null;
    let a = N.num(l.Area_ha);
    if (!a && l.Lote_Pai_ID) a = N.num((I.lote[l.Lote_Pai_ID] || {}).Area_ha);
    return a > 0 ? a : null;
  };
  // ---------------------------------------------------------------- quadrados do lote (D186, ponto 10 do ensaio)
  // A grelha vem feita do escritório (ferramentas/quadrados.py): grelha fixa UTM 33S; cada quadrado [coluna, linha, área_ha, x, y].
  N.grelha = function (lote) { return ((S.dados && S.dados.grelhas) || {})[lote] || null; };
  N.codQuadrado = q => `${q[0]}-${q[1]}`;
  // P75 (D195): a área escreve-se à mão só num local sem desenho que não é um lote (FAZ: trabalho fora dos lotes, ex.: CAM-07 para a comunidade)
  N.areaAMao = lote => !N.grelha(lote) && (I.lote[lote] || {}).Lote_Tipo_ID === 'FAZ';
  // quadrados já feitos neste lote e atividade desde o último «recomeçar»: os da BD e os registos deste aparelho ainda não importados
  N.quadradosFeitos = function (lote, atividade) {
    const k = `${lote}|${atividade}`, g = N.grelha(lote);
    let feitos = new Set(((S.dados && S.dados.quadrados_feitos) || {})[k] || []);
    const locais = N.registosVivos().flatMap(r => (r.tabelas && r.tabelas.Evento) || [])   // os confirmados já vêm nos quadrados_feitos
      .filter(e => e.Lote_ID === lote && e.Atividade_ID === atividade)
      .sort((a, b) => (String(a.Data) + String(a.Criado_Em)).localeCompare(String(b.Data) + String(b.Criado_Em)));
    locais.forEach(e => {
      if (e.Ciclo_Novo === 'S') feitos = new Set();
      const m = /^(\d+)m:(.+)$/.exec(String(e.Quadrados || ''));
      if (m && g && Number(m[1]) === g.lado) m[2].split(',').forEach(c => feitos.add(c));
    });
    return feitos;
  };
  // D186d: modo «início → fim». Toca-se no quadrado onde a equipa começou e no quadrado onde acabou; ficam feitos os quadrados
  // entre os dois, linha a linha (ou coluna a coluna) como no ecrã. Na 1.ª linha a equipa vai do início para o lado mais longe
  // (começa junto à borda mais próxima); em vaivém cada linha seguinte vai no sentido contrário, senão vão todas no mesmo sentido.
  // As linhas do meio contam inteiras; na última conta-se da borda de entrada até ao quadrado do fim.
  N.quadradosFaixa = function (lote, inicio, fim, sentido, vaivem) {
    const g = N.grelha(lote); if (!g) return [];
    const Q = Object.fromEntries(g.quadrados.map(q => [N.codQuadrado(q), q])), qi = Q[inicio], qf = Q[fim];
    if (!qi || !qf) return [];
    const col = sentido === 'colunas', chave = q => col ? q[3] : q[4], pos = q => col ? q[4] : q[3];
    const grupos = new Map();
    g.quadrados.forEach(q => { const k = chave(q); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(q); });
    const ks = [...grupos.keys()].sort((a, b) => a - b), i0 = ks.indexOf(chave(qi)), i1 = ks.indexOf(chave(qf));
    const pi = pos(qi), pf = pos(qf);
    if (i0 === i1) return grupos.get(ks[i0]).filter(q => pos(q) >= Math.min(pi, pf) && pos(q) <= Math.max(pi, pf)).map(N.codQuadrado);
    const l0 = grupos.get(ks[i0]).map(pos), dir0 = (pi - Math.min(...l0)) <= (Math.max(...l0) - pi) ? 1 : -1, passo = i1 > i0 ? 1 : -1;
    const fora = [];
    for (let k = i0, n = 0; ; k += passo, n++) {
      const d = vaivem && n % 2 ? -dir0 : dir0, linha = grupos.get(ks[k]);
      if (k === i0) fora.push(...linha.filter(q => d > 0 ? pos(q) >= pi : pos(q) <= pi));
      else if (k === i1) fora.push(...linha.filter(q => d > 0 ? pos(q) <= pf : pos(q) >= pf));
      else fora.push(...linha);
      if (k === i1) break;
    }
    return fora.map(N.codQuadrado);
  };
  // área (ha) de uma lista de quadrados; nunca mais do que a área do lote (regra N44)
  N.areaQuadrados = function (lote, codigos) {
    const g = N.grelha(lote); if (!g) return 0;
    const por = Object.fromEntries(g.quadrados.map(q => [N.codQuadrado(q), q[2]]));
    const soma = [...new Set(codigos)].reduce((s, c) => s + (por[c] || 0), 0);
    const max = N.areaLote(lote);
    return Math.round(Math.min(soma, max == null ? soma : max) * 10000) / 10000;
  };

  N.PAPEL_GT = /^MML-GT-\d{3}$/;   // guias dos blocos impressos (D155); as da app são MML-GT-Tnn-NNNN

  // registos locais que a BD ainda não tem (os que já estão no ficheiro de dados, ou que ele já confirmou, deixam de contar aqui)
  N.registosVivos = () => (S.registos || []).filter(r => !r.confirmado && !naBD(r));
  N.batches = function () {
    const m = {};
    (S.dados.batches || []).forEach(b => { m[b.Batch_GUID] = b; });
    S.registos.forEach(r => r.tabelas.Batch.forEach(b => { m[b.Batch_GUID] = b; }));
    return m;
  };
  function mapaSaldos() {   // todos os saldos, também os negativos (saída sem entrada registada, D74)
    const m = new Map(), soma = (i, l, b, q) => { const k = `${i}|${l}|${b || ''}`; m.set(k, (m.get(k) || 0) + q); };
    (S.dados.saldos || []).forEach(s => soma(s.Item_ID, s.Lote_ID, s.Batch_GUID, Number(s.Qtd)));
    (S.dados.esgotados || []).forEach(s => soma(s.Item_ID, s.Lote_ID, s.Batch_GUID, 0));   // já toda embalada (D192): existe, com saldo 0 ou negativo
    N.registosVivos().forEach(r => r.tabelas.Movimento.forEach(x => soma(x.Item_ID, x.Lote_ID, x.Batch_GUID, Number(x.Quantidade))));
    return m;
  }
  N.saldos = function () {   // o que há (só os positivos)
    const out = [];
    mapaSaldos().forEach((q, k) => { if (q > EPS) { const [i, l, b] = k.split('|'); out.push({ Item_ID: i, Lote_ID: l, Batch_GUID: b, Qtd: r3(q) }); } });
    return out;
  };
  N.saldo = (item, lote, batch) => { const q = mapaSaldos().get(`${item}|${lote}|${batch || ''}`) || 0; return Math.abs(q) > EPS ? r3(q) : 0; };
  N.rotuloStock = function (s, bat) {
    const b = (bat || N.batches())[s.Batch_GUID], it = I.item[s.Item_ID] || {};
    const cod = b ? (b.Codigo_Externo || b.Batch_Codigo) : '';
    const tipo = N.tipoDoLote(b, it);
    return `${cod ? cod + ' · ' : ''}${it.Nome || s.Item_ID}${tipo ? ' · ' + tipo : ''} · ${N.fmt(s.Qtd, 3)} ${it.Unidade_ID || ''} · em ${s.Lote_ID}`;
  };
  // D239: tipo de cacau (ou de outra espécie com tipos) de um lote de sementes ou de mudas: o da Variedade; sem ela, «genérico».
  // Nas mudas enxertadas: «CCN51 sobre Forasteiro» (o porta-enxerto vem da genealogia: Batch.Sobre_Variedade_ID, ou o lote consumido no registo local)
  N.nomeVariedade = v => (v && I.vari[v] ? I.vari[v].Nome_Oficial : '');
  N.tipoDoLote = function (b, it) {
    it = it || (b && I.item[b.Item_ID]) || {};
    if (!b || !['SEM', 'MUD'].includes(it.Item_Tipo_ID) || !N.temVariedades(it.Especie_ID)) return '';
    const v = N.nomeVariedade(b.Variedade_ID) || 'genérico';
    if (!/enxertad/i.test(it.Nome || '')) return v;
    const sobre = b.Sobre_Variedade_ID != null ? b.Sobre_Variedade_ID : N.porta(b) || '';   // porta-enxerto sem tipo conhecido = genérico
    return `${v} sobre ${N.nomeVariedade(sobre) || 'genérico'}`;
  };
  N.porta = function (b) {   // variedade do porta-enxerto de um lote enxertado feito neste aparelho ('' = genérico; null = não foi enxertado aqui)
    const r = (S.registos || []).find(x => x.tabelas.Batch.some(y => y.Batch_GUID === b.Batch_GUID));
    if (!r) return null;
    const bat = N.batches(), m = r.tabelas.Movimento.find(x => x.Movimento_Tipo_ID === 'CONSUMO' && (I.item[x.Item_ID] || {}).Item_Tipo_ID === 'MUD');
    return m && bat[m.Batch_GUID] ? bat[m.Batch_GUID].Variedade_ID || '' : null;
  };
  // D239: um lote novo de mudas herda o tipo das sementes (ou mudas) da mesma espécie de onde saiu, se for um só; tipos misturados ou sem tipo = genérico
  N.variedadeHerdada = function (itemNovo, consumidos) {
    const it = I.item[itemNovo] || {};
    if (it.Item_Tipo_ID !== 'MUD' || /enxertad/i.test(it.Nome || '')) return '';
    const bat = N.batches();
    const vs = consumidos.map(g => bat[g]).filter(b => b && ['SEM', 'MUD'].includes((I.item[b.Item_ID] || {}).Item_Tipo_ID) && I.item[b.Item_ID].Especie_ID === it.Especie_ID)
      .map(b => b.Variedade_ID || '');
    return vs.length && vs.every(v => v && v === vs[0]) ? vs[0] : '';
  };

  // ---------------------------------------------------------------- numeração (offline: cada tablet tem a sua sequência)
  function tablet() { exigir(S.cfg && S.cfg.tablet, 'Falta configurar o tablet (ecrã Configuração).'); return S.cfg.tablet; }
  function seq(tipo) {
    const base = ((S.dados.contadores || {})[tipo] || {})[tablet()] || 0;
    S.cont[tipo] = Math.max(S.cont[tipo] || 0, base) + 1;
    return S.cont[tipo];
  }
  N.proximaColheita = function (lote) {
    return Math.max(((S.dados.contadores || {}).col || {})[lote] || 0, S.cont.col[lote] || 0) + 1;
  };
  N.codigoColheita = (data, lote, ordem) => `COL-${data.replace(/-/g, '')}-${lote}-${pad(ordem, 3)}`;
  // D200: nas colheitas novas o fim do código é o n.º do tipo (Variedade.Codigo_Tipo: 001–004 cacau, 101–103 banana); sem n.º de tipo, o n.º de ordem
  N.codigoTipo = v => { const c = String(((I.vari || {})[v] || {}).Codigo_Tipo || '').trim(); return /^\d{3}$/.test(c) ? c : ''; };
  // D205: as espécies sem variedades têm o n.º na espécie (Especie.Codigo_Tipo; maracujá 501; faixas: 001–099 cacau, 101–199 banana, 501+ outras)
  N.codigoTipoEspecie = e => { const c = String(((I.esp || {})[e] || {}).Codigo_Tipo || '').trim(); return /^\d{3}$/.test(c) ? c : ''; };
  N.temVariedades = e => (S.dados.tabelas.Variedade || []).some(v => v.Especie_ID === e);
  N.tipoColheita = (e, v) => N.temVariedades(e) ? N.codigoTipo(v) : N.codigoTipoEspecie(e);
  N.codigosDeTipo = () => new Set([...(S.dados.tabelas.Variedade || []).map(v => N.codigoTipo(v.Variedade_ID)),
    ...(S.dados.tabelas.Especie || []).map(e => N.codigoTipoEspecie(e.Especie_ID))].filter(Boolean));
  // locais de colheita: os da atividade PRO-01 na biblioteca (PLT, MAT, CLT, CST…); sem lista, plantação ou mata
  N.locaisColheita = () => String(((I.ativ || {})['PRO-01'] || {}).Lote_Tipos_Permitidos || 'PLT,MAT').split(',').filter(Boolean);
  N.codigoColheitaUsado = cod => Object.values(N.batches()).some(b => b.Codigo_Externo === cod);
  // o n.º de ordem (frutos sem n.º de tipo) salta os números dos tipos e os códigos que já existem: nunca colide com uma colheita com tipo
  N.proximaColheitaLivre = function (data, lote) {
    const tipos = N.codigosDeTipo();
    let n = N.proximaColheita(lote);
    while (tipos.has(pad(n, 3)) || (data && N.codigoColheitaUsado(N.codigoColheita(data, lote, n)))) n++;
    return n;
  };
  // D200: SAC/SEP/CX-AAAAMMDD-TTNNNN (TT = n.º do aparelho; NNNN = contador do aparelho para esse prefixo, recomeça em cada ano).
  // Os já impressos (SAC-2026-0001…) ficam como estão; ao editar, um código antigo ou novo mantém-se (D149).
  N.codigoEmbalagemValido = (prefixo, cod) => new RegExp(`^${prefixo}-(\\d{4}-\\d{4}|\\d{8}-\\d{6})$`).test(String(cod || ''));
  function proximaEmbalagem(prefixo, data) {
    const ano = data.slice(0, 4), t = tablet(), k = `${prefixo}|${ano}|${t}`;
    S.cont.emb[k] = Math.max(((S.dados.contadores || {}).emb || {})[k] || 0, S.cont.emb[k] || 0) + 1;
    exigir(S.cont.emb[k] <= 9999, `O aparelho ${t} já usou os 9999 números ${prefixo} de ${ano}.`);
    return `${prefixo}-${data.replace(/-/g, '')}-${t.slice(1)}${pad(S.cont.emb[k], 4)}`;
  }
  N.proximoDocumento = function (tipo, consumir) {
    const k = `${tipo}|${tablet()}`, pre = (I.docTipo[tipo] || {}).Prefixo_Numero || `MML-${tipo}-`;
    const n = Math.max(((S.dados.contadores || {}).doc || {})[k] || 0, S.cont.doc[k] || 0) + 1;
    if (consumir) S.cont.doc[k] = n;
    return `${pre}${tablet()}-${pad(n, 4)}`;
  };
  // Marca como gasto o número que a guia levou (e só esse): editar uma guia mantém o número e não gasta outro.
  function usarDocumento(tipo, numero) {
    const k = `${tipo}|${tablet()}`, pre = (I.docTipo[tipo] || {}).Prefixo_Numero || `MML-${tipo}-`;
    const m = String(numero).toUpperCase().match(/-(T\d\d)-(\d+)$/);
    if (m && m[1] === tablet() && String(numero).toUpperCase().startsWith(String(pre).toUpperCase())) S.cont.doc[k] = Math.max(S.cont.doc[k] || 0, Number(m[2]));
  }
  function documentoLivre(tipo, numero) {
    const k = `${tipo}|${String(numero).trim().toUpperCase()}`;
    const local = S.registos.some(r => r.tabelas.Documento.some(d => `${d.Documento_Tipo_ID}|${String(d.Numero).toUpperCase()}` === k));
    exigir(!I.docsUsados.has(k) && !local, `O número ${numero} já foi usado noutro documento.`);
  }

  // ---------------------------------------------------------------- construção das linhas
  function novoRegisto(tipo, resumo) {
    return { id: N.uuid(), tipo, criado_em: N.agora(), resumo, enviado: false, esquema: S.dados.esquema, app: N.VERSAO_APP,
      tabelas: { Evento: [], Movimento: [], Batch: [], Medicao: [], Evento_Equipamento: [], Ocorrencia: [], Equipamento_Estado: [], Arvore_Estado: [], Evento_Colaborador: [], Evento_Foto: [], Documento_Assinatura: [], Documento: [], Documento_Linha: [] },
      atualizar: { Documento: [], Documento_Linha: [] } };
  }
  function evento(r, f) {
    exigir(f.Data && /^\d{4}-\d\d-\d\d$/.test(f.Data), 'Falta a data.');
    exigir(f.Data <= N.hoje(), 'A data não pode ser no futuro.');
    exigir(I.lote[f.Lote_ID], 'Falta escolher o local (lote).');
    const e = Object.assign({ Evento_GUID: N.uuid(), Evento_Codigo: `EVT-${tablet()}-${pad(seq('evt'), 6)}`, Estado_Tarefa: 'Concluída',
      Responsavel_N_Mec: S.cfg.n_mec || '', Criado_Em: N.agora(), Criado_Por: S.cfg.n_mec || '', Dispositivo_ID: tablet() }, f);
    Object.keys(e).forEach(k => { if (e[k] == null) e[k] = ''; });
    r.tabelas.Evento.push(e);
    return e;
  }
  function batch(r, ev, f) {
    const b = Object.assign({ Batch_GUID: N.uuid(), Batch_Codigo: `BAT-${tablet()}-${pad(seq('bat'), 6)}`, Evento_Criacao_GUID: ev.Evento_GUID,
      Estado: 'Ativo', Data_Criacao: ev.Data_Fim || ev.Data, Estimado: 'N' }, f);
    r.tabelas.Batch.push(b);
    return b;
  }
  function mov(r, ev, tipo, item, lote, qtd, extra, medido) {   // medido (D192): peso da balança; grava-se mesmo que passe do que havia
    const it = I.item[item];
    exigir(it, `Produto desconhecido: ${item}`);
    exigir(I.perm.has(`${ev.Atividade_ID}|${tipo}|${it.Item_Tipo_ID}`), `A atividade ${ev.Atividade_ID} não aceita «${(I.movTipo[tipo] || {}).Nome || tipo}» de ${it.Nome}.`);
    exigir(qtd && Math.abs(qtd) > EPS, `Falta a quantidade de ${it.Nome}.`);
    const rest = I.restricao[lote];
    if (rest && qtd > 0 && it.Item_Tipo_ID !== 'ACAB') exigir(rest.has(item), `${lote} não aceita ${it.Nome}.`);
    const rastreado = N.sim((I.itemTipo[it.Item_Tipo_ID] || {}).Rastreado_por_Batch);
    exigir(!rastreado || (extra && extra.Batch_GUID), `${it.Nome} precisa do lote de produção.`);
    if (qtd < 0 && !medido) {
      const disp = N.saldo(item, lote, extra && extra.Batch_GUID) + pendente(r, item, lote, extra && extra.Batch_GUID);
      exigir(!rastreado || disp + EPS >= -qtd, `Só há ${N.fmt(disp, 3)} ${it.Unidade_ID} de ${it.Nome} em ${lote}; não pode sair ${N.fmt(-qtd, 3)}.`);
    }
    const m = Object.assign({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Item_ID: item, Batch_GUID: '', Lote_ID: lote, Movimento_Tipo_ID: tipo,
      Quantidade: r3(qtd), Unidade_ID: it.Unidade_ID }, extra || {});
    r.tabelas.Movimento.push(m);
    return m;
  }
  function pendente(r, item, lote, b) {   // movimentos do registo em construção (ainda não guardado)
    return r.tabelas.Movimento.filter(m => m.Item_ID === item && m.Lote_ID === lote && m.Batch_GUID === (b || '')).reduce((a, m) => a + Number(m.Quantidade), 0);
  }
  function med(r, ev, param, valor, extra) {
    exigir(I.param[param], `Parâmetro desconhecido: ${param}`);
    r.tabelas.Medicao.push(Object.assign({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Lote_ID: ev.Lote_ID, Batch_GUID: '', Parametro_ID: param,
      Valor: valor }, extra || {}));
  }
  function guardar(r) { S.registos.push(r); return r; }
  // D222 (S10): assinaturas nas guias internas, com o dedo no ecrã (E = quem faz a guia, M = motorista, R = quem recebe). Opcionais (D192).
  // A imagem (JPEG) viaja no registo como as fotografias (r.fotos); o importador grava-a em MML_DB\Assinaturas.
  // D234 (FRM-ARM-03): F = a fiel de armazém, Lnn = quem levou o material da linha nn, Dnn = quem o devolveu (com a linha em Documento_Linha_GUID).
  N.PAPEIS_ASSINATURA = { E: 'Expedido', M: 'Motorista', R: 'Recebido', F: 'Fiel', L: 'Levou', D: 'Devolveu' };
  function assinar(r, ev, d, letra, nmec, dados, linha) {
    const x = String(dados || '').replace(/^data:image\/jpeg;base64,/, '');
    if (!x) return;
    exigir(x.startsWith('/9j/') && x.length <= N.MAX_FOTO_B64 && /^[A-Za-z0-9+/]+=*$/.test(x), 'A assinatura não ficou bem guardada: limpar e assinar outra vez.');
    const fic = `Assinaturas/${ev.Data.slice(0, 4)}/${ev.Data.slice(5, 7)}/${ev.Evento_Codigo}_${letra}.jpg`;
    r.tabelas.Documento_Assinatura.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Documento_GUID: d.Documento_GUID, Documento_Linha_GUID: linha || '', Papel: N.PAPEIS_ASSINATURA[letra[0]], N_Mec: nmec || '', Ficheiro: fic });
    (r.fotos = r.fotos || []).push({ ficheiro: fic, dados: x });
  }
  N.assinaturaDe = (r, papel) => { const l = ((r.tabelas || {}).Documento_Assinatura || []).find(a => a.Papel === papel), f = l && (r.fotos || []).find(x => x.ficheiro === l.Ficheiro);
    return f && f.dados ? 'data:image/jpeg;base64,' + f.dados : ''; };

  // ---------------------------------------------------------------- produtos: colheita -> processamento -> embalagem
  N.especiesComFruto = function () {
    const m = {};
    I.rotas.filter(e => Number(e.Ordem) === 1 && e.Item_Saida_ID).forEach(e => { m[e.Especie_ID] = e.Item_Saida_ID; });
    Object.values(I.item).forEach(i => { if (i.Item_Tipo_ID === 'PRI' && i.Especie_ID && !m[i.Especie_ID]) m[i.Especie_ID] = i.Item_ID; });
    const comRota = new Set(I.rotas.map(e => e.Especie_ID));
    return Object.keys(m).filter(e => I.esp[e]).map(e => ({ Especie_ID: e, Item_ID: m[e], Nome: I.esp[e].Nome_Comum_PT, rota: comRota.has(e) }))
      .sort((a, b) => (a.Especie_ID === 'ESP-0008' ? -1 : b.Especie_ID === 'ESP-0008' ? 1 : (b.rota - a.rota) || a.Nome.localeCompare(b.Nome, 'pt')));
  };
  N.colheita = function (f) {
    const esp = N.especiesComFruto().find(e => e.Especie_ID === f.especie);
    exigir(esp, 'Falta escolher o produto colhido.');
    const lote = I.lote[f.lote];
    exigir(lote && N.locaisColheita().includes(lote.Lote_Tipo_ID), `A colheita faz-se num local do tipo ${N.locaisColheita().join(', ')}.`);
    const it = I.item[esp.Item_ID], q = N.num(f.quantidade);
    exigir(q > 0, `Falta a quantidade colhida (${it.Unidade_ID}).`);
    // P104 (D232): pesa-se com as caixas; o peso dos frutos (líquido, como o histórico) = pesado − n.º de caixas × peso de cada caixa
    const bruto = N.num(f.peso_bruto), nCx = N.num(f.n_caixas) || 0, taraCx = N.num(f.tara_caixa);
    let peso = N.num(f.peso_kg);
    if (bruto != null && bruto > 0) {
      exigir(!(nCx > 0) || (taraCx != null && taraCx >= 0), 'Falta o peso de cada caixa (vazia).');
      peso = bruto - (nCx > 0 ? nCx * taraCx : 0);
      exigir(peso > 0, `As caixas (${nCx} × ${N.fmt(taraCx, 2)} kg) pesam o mesmo ou mais do que o peso pesado (${N.fmt(bruto, 2)} kg): conferir os números.`);
    }
    const temVar = (S.dados.tabelas.Variedade || []).some(v => v.Especie_ID === f.especie);
    exigir(!temVar || I.vari[f.variedade], 'Falta o tipo (variedade): uma colheita tem um só tipo.');
    // D200: com n.º do tipo o código é COL-AAAAMMDD-PLT-XXX-<tipo> (uma colheita por lote, dia e tipo); sem ele, o n.º de ordem
    const tipoCod = N.tipoColheita(f.especie, f.variedade);   // D205: sem variedades, o n.º da espécie
    const ordem = tipoCod ? 0 : (N.num(f.ordem) || N.proximaColheitaLivre(f.data, f.lote));
    const cod = tipoCod ? `COL-${f.data.replace(/-/g, '')}-${f.lote}-${tipoCod}` : N.codigoColheita(f.data, f.lote, ordem);
    exigir(!N.codigoColheitaUsado(cod), tipoCod
      ? `A colheita ${cod} já existe (mesmo lote, dia e tipo): é a mesma colheita. Editar essa em «Os meus registos» (se já foi enviada, pedir a correção ao escritório).`
      : `O código ${cod} já existe: mudar o n.º de ordem.`);
    const r = novoRegisto('colheita', `Colheita ${cod} · ${it.Nome} · ${N.fmt(q, 3)} ${it.Unidade_ID}`);
    const kg = it.Unidade_ID === 'kg' ? q : peso;
    const ev = evento(r, { Data: f.data, Atividade_ID: 'PRO-01', Lote_ID: f.lote, Equipa_ID: f.equipa || '', Quantidade_Executada: kg || q,
      Unidade_ID: kg ? 'kg' : it.Unidade_ID, N_Trabalhadores: N.num(f.n_trab) || '', Documento_Ref: cod, Observacao: f.obs || '' });
    const b = batch(r, ev, { Item_ID: it.Item_ID, Variedade_ID: temVar ? f.variedade : '', Lote_Origem_ID: f.lote, Codigo_Externo: cod });
    mov(r, ev, 'PRODUCAO', it.Item_ID, f.lote, q, { Batch_GUID: b.Batch_GUID });
    if (it.Unidade_ID !== 'kg' && peso > 0) med(r, ev, 'PRO_PESO_FRUTOS', peso, { Batch_GUID: b.Batch_GUID });
    // o que se pesou fica em Medição (P80); com listas sem estes parâmetros (biblioteca anterior à D232) grava-se só o líquido
    if (it.Unidade_ID !== 'kg' && peso > 0 && nCx > 0 && I.param.PRO_PESO_BRUTO_FRUTOS && I.param.PRO_N_CAIXAS && I.param.PRO_TARA_CAIXA) {
      med(r, ev, 'PRO_PESO_BRUTO_FRUTOS', bruto, { Batch_GUID: b.Batch_GUID });
      med(r, ev, 'PRO_N_CAIXAS', nCx, { Batch_GUID: b.Batch_GUID });
      med(r, ev, 'PRO_TARA_CAIXA', taraCx, { Batch_GUID: b.Batch_GUID });
    }
    if (N.num(f.n_arvores) > 0) med(r, ev, 'PRO_N_ARVORES', N.num(f.n_arvores), { Batch_GUID: b.Batch_GUID });
    if (ordem) S.cont.col[f.lote] = Math.max(S.cont.col[f.lote] || 0, ordem);
    r.codigo = cod;
    return guardar(r);
  };
  // etapa seguinte de um lote de produção, pela rota do produto (Produto_Etapa)
  // A etapa seguinte é a 1.ª da rota que consome o item e vem depois da etapa que deu o código ao Batch (D190: o cacau seco
  // com código COL- vai para a Separação; o separado, SEP-, vai para a Embalagem; um saco, SAC-, só para a expedição).
  N.etapaDe = function (itemEntrada, atividade, codigo) {
    const cands = I.rotas.filter(e => e.Item_Entrada_ID === itemEntrada);
    if (!cands.length) return null;
    const pre = String(codigo || '').split('-')[0];
    const feita = I.rotas.find(e => e.Especie_ID === cands[0].Especie_ID && e.Prefixo_Codigo && e.Prefixo_Codigo === pre);
    const seguinte = cands.find(e => !feita || (e.Especie_ID === feita.Especie_ID && Number(e.Ordem) > Number(feita.Ordem)));
    return seguinte && seguinte.Atividade_ID === atividade ? seguinte : null;
  };
  N.stockPara = function (atividade) {   // o que está à espera de uma etapa PRO-02 (processar) ou PRO-03 (embalar)
    const bat = N.batches();
    return N.saldos().filter(s => s.Batch_GUID && bat[s.Batch_GUID] && N.etapaDe(s.Item_ID, atividade, bat[s.Batch_GUID].Codigo_Externo))
      .filter(s => atividade !== 'PRO-03' || !/^(SAC|CX)-/.test(bat[s.Batch_GUID].Codigo_Externo || ''))
      .map(s => Object.assign({ batch: bat[s.Batch_GUID], etapa: N.etapaDe(s.Item_ID, atividade, bat[s.Batch_GUID].Codigo_Externo), rotulo: N.rotuloStock(s, bat) }, s));
  };
  // Embalar (D192): regista-se o que a balança deu, mesmo acima do que havia. `N.paraEmbalar(true)` traz também o que já foi todo embalado (saldo 0 ou negativo).
  N.paraEmbalar = function (comEsgotados) {
    const ha = N.stockPara('PRO-03');
    if (!comEsgotados) return ha;
    const bat = N.batches(), embalados = new Set((S.dados.esgotados || []).map(s => `${s.Item_ID}|${s.Lote_ID}|${s.Batch_GUID}`));
    N.registosVivos().forEach(r => {
      const pro3 = new Set(r.tabelas.Evento.filter(e => e.Atividade_ID === 'PRO-03').map(e => e.Evento_GUID));
      r.tabelas.Movimento.forEach(m => { if (Number(m.Quantidade) < 0 && pro3.has(m.Evento_GUID)) embalados.add(`${m.Item_ID}|${m.Lote_ID}|${m.Batch_GUID}`); });
    });
    const out = [];
    mapaSaldos().forEach((q, k) => {
      const [i, l, b] = k.split('|');
      if (q > EPS || !embalados.has(k) || !bat[b] || /^(SAC|CX)-/.test(bat[b].Codigo_Externo || '')) return;
      const etapa = N.etapaDe(i, 'PRO-03', bat[b].Codigo_Externo), s = { Item_ID: i, Lote_ID: l, Batch_GUID: b, Qtd: Math.abs(q) > EPS ? r3(q) : 0, esgotado: true };
      if (etapa) out.push(Object.assign({ batch: bat[b], etapa, rotulo: N.rotuloStock(s, bat) }, s));
    });
    return ha.concat(out);
  };
  // Alertas (D192): mostram a situação e sugerem uma observação; NUNCA impedem de gravar. A margem muda-se aqui, com o histórico.
  N.MARGEM_ALERTA = 0.02;   // 2 %, a mesma das guias de transporte (TOL_GUIA do validador)
  const somaLiquidos = emb => r3((emb || []).reduce((a, e) => a + Math.max(0, (N.num(e.bruto) || 0) - (N.num(e.tara) || 0)), 0));
  function entrouNoLote(s) {   // o que o lote tinha ao nascer: do escritório ou, se ainda não foi importado, dos registos deste aparelho
    let entrou = Number(s.batch.Entrou) || 0;
    if (!entrou) S.registos.forEach(r => r.tabelas.Movimento.forEach(m => { if (m.Batch_GUID === s.Batch_GUID && m.Movimento_Tipo_ID === 'PRODUCAO' && Number(m.Quantidade) > 0) entrou += Number(m.Quantidade); }));
    return entrou;
  }
  N.alertaEmbalar = function (f) {
    const s = N.paraEmbalar(true).find(x => x.Batch_GUID === f.batch && x.Lote_ID === f.lote_stock);
    if (!s) return '';
    const total = somaLiquidos(f.embalagens), entrou = entrouNoLote(s);
    if (total - s.Qtd <= N.MARGEM_ALERTA * (entrou || total)) return '';
    return `Havia ${N.fmt(Math.max(0, s.Qtd), 3)} kg por embalar e as embalagens de agora somam ${N.fmt(total, 3)} kg${s.Qtd < -EPS ? ` (antes já se tinham embalado ${N.fmt(-s.Qtd, 3)} kg a mais)` : ''}. A diferença pode vir de uma etapa anterior.`;
  };
  N.alertaContagem = function (f) {
    const b = N.batches()[f.batch], cont = N.num(f.contado);
    if (!b || cont == null || !/^(COL|SEP|SAC|CX)-/.test(b.Codigo_Externo || '')) return '';
    const sist = N.saldo(f.item, f.lote, f.batch), un = (I.item[f.item] || {}).Unidade_ID || '';
    if (!(sist - cont > N.MARGEM_ALERTA * sist)) return '';
    return `O sistema tem ${N.fmt(sist, 3)} ${un} de ${b.Codigo_Externo} e contaram-se ${N.fmt(cont, 3)} ${un}: faltam ${N.fmt(sist - cont, 3)} ${un}. Confirmar a contagem; se se souber o motivo da diferença, escrevê-lo na observação.`;
  };
  // cubas reservadas (Lote_Item_Permitido): na separação, o resíduo só vai para as cubas que o têm na lista (refugo do cacau: CMP-005 e 006, D191)
  N.cubaDoResiduo = (lote, item) => !Object.values(I.restricao).some(x => x.has(item)) || !!(I.restricao[lote] && I.restricao[lote].has(item));
  // a etapa seguinte não começa antes de a anterior acabar (a mesma regra do validador, N38): sem isto, o escritório recusava o ficheiro inteiro.
  // No Batch de uma separação, Data_Criacao é o início: pode ensacar-se enquanto ela dura (D191).
  function depoisDaAnterior(s, data) {
    const antes = String(s.batch.Data_Criacao || '').slice(0, 10);
    exigir(!antes || data >= antes, `A data (${data}) é anterior à da etapa anterior de ${s.batch.Codigo_Externo || s.batch.Batch_Codigo} (${antes}).`);
  }
  N.processar = function (f) {
    const s = N.stockPara('PRO-02').find(x => x.Batch_GUID === f.batch && x.Lote_ID === f.lote_stock);
    exigir(s, 'Falta escolher o que vai ser processado.');
    // etapa com código próprio (Separação do cacau, D190): pesam-se a entrada e o resíduo; a saída = entrada − resíduo.
    // P80 (D195): o refugo pesa-se no recipiente; pesa-se também o recipiente vazio (tara) e o refugo é bruto − tara.
    // (Sem residuo_bruto, o resíduo vem já líquido em residuo_kg: a quebra e os registos feitos com versões anteriores.)
    const et = s.etapa, sep = !!et.Prefixo_Codigo, comTara = sep && f.residuo_bruto != null;
    const resBruto = comTara ? N.num(f.residuo_bruto) : null, resTara = comTara ? N.num(f.residuo_tara) : null;
    const residuo = comTara ? (resBruto > 0 && resTara != null ? r3(resBruto - resTara) : 0) : N.num(f.residuo_kg != null ? f.residuo_kg : f.casca_kg) || 0;
    const itRes = et.Item_Residuo_ID || (/quebra/i.test(et.Etapa) ? 'MAT-RES-001' : '');
    const entrada = sep ? N.num(f.peso_entrada) : s.Qtd, saida = sep ? r3((entrada || 0) - residuo) : N.num(f.peso_saida);
    exigir(f.data_fim && f.data_fim >= f.data, 'A data de fim tem de ser igual ou depois da data de início.');
    depoisDaAnterior(s, f.data);
    if (sep) {
      const nomeRes = N.nomeItem(itRes).toLowerCase();
      exigir(entrada > 0, `Falta o peso à entrada da ${et.Etapa.toLowerCase()} (kg).`);
      exigir(entrada <= s.Qtd + EPS, `Entram ${N.fmt(entrada, 3)} kg e só há ${N.fmt(s.Qtd)} kg desta colheita.`);
      if (comTara) {
        exigir(resBruto != null && resBruto >= 0, `Falta o peso bruto do ${nomeRes} (kg): pesado na balança, com o recipiente. Se não houve, escrever 0.`);
        exigir(!(resBruto > 0) || (resTara != null && resTara >= 0), 'Falta a tara do recipiente do refugo (kg): o peso do recipiente vazio. Se se pesou sem recipiente, escrever 0.');
        exigir(!(resBruto > 0) || resTara < resBruto, 'A tara do recipiente tem de ser menor do que o peso bruto do refugo.');
      } else exigir(N.num(f.residuo_kg) != null, `Falta o peso de ${nomeRes} (kg), pesado na balança. Se não houve, escrever 0.`);
      exigir(residuo >= 0 && residuo < entrada, 'O refugo tem de ser menor do que o peso à entrada.');
      const dest = I.lote[f.residuo_destino];
      exigir(!(residuo > 0) || !dest || dest.Lote_Tipo_ID !== 'CMP' || N.cubaDoResiduo(f.residuo_destino, itRes), `${f.residuo_destino} não aceita ${N.nomeItem(itRes)}: só as cubas reservadas ao cacau.`);
    }
    exigir(saida > 0, `Falta o peso à saída da etapa «${et.Etapa}» (kg).`);
    exigir(!(residuo > 0) || itRes, `A etapa «${et.Etapa}» não tem resíduo.`);
    const tipos = String(et.Lote_Tipos || '').split(',');
    exigir(I.lote[f.local] && tipos.includes(I.lote[f.local].Lote_Tipo_ID), `A etapa «${et.Etapa}» faz-se num local do tipo ${et.Lote_Tipos}.`);
    const itE = I.item[s.Item_ID], itS = I.item[et.Item_Saida_ID];
    if (itE.Unidade_ID === 'kg') exigir(saida <= s.Qtd + 0.011, `Não pode sair mais (${N.fmt(saida)} kg) do que entrou (${N.fmt(s.Qtd)} kg).`);
    const cod = s.batch.Codigo_Externo || s.batch.Batch_Codigo;
    // ex.: SEP-2026-0007 (escreve-se na folha em papel); ao editar (D169) mantém o código que já tinha, como nos sacos (D149)
    const fixo = sep && N.codigoEmbalagemValido(et.Prefixo_Codigo, f.codigo_fixo) ? f.codigo_fixo : '';   // D200: SEP-AAAAMMDD-TTNNNN
    const novo = sep ? (fixo || proximaEmbalagem(et.Prefixo_Codigo, f.data)) : '';
    const r = novoRegisto('processamento', sep ? `${et.Etapa} ${novo} de ${cod} · entrada ${N.fmt(entrada, 3)} kg · ${N.nomeItem(itRes).toLowerCase()} ${N.fmt(residuo, 3)} kg`
      : `${et.Etapa} ${cod} · ${N.fmt(saida, 3)} kg de ${itS.Nome}`);
    const ev = evento(r, { Data: f.data, Data_Fim: f.data_fim, Atividade_ID: 'PRO-02', Lote_ID: f.local, Equipa_ID: f.equipa || '', Quantidade_Executada: sep ? entrada : saida,
      Unidade_ID: 'kg', Evento_Origem_GUID: s.batch.Evento_Criacao_GUID || '', Documento_Ref: novo || s.batch.Codigo_Externo || '', Observacao: `${et.Etapa}. ${f.obs || ''}`.trim() });
    mov(r, ev, 'CONSUMO', s.Item_ID, s.Lote_ID, -entrada, { Batch_GUID: s.Batch_GUID });
    const b = batch(r, ev, { Item_ID: itS.Item_ID, Variedade_ID: s.batch.Variedade_ID || '', Lote_Origem_ID: s.batch.Lote_Origem_ID || '',
      Codigo_Externo: novo || s.batch.Codigo_Externo || '', Data_Criacao: sep ? f.data : f.data_fim });
    mov(r, ev, 'PRODUCAO', itS.Item_ID, f.local, saida, { Batch_GUID: b.Batch_GUID });
    const loteRes = f.residuo_destino || f.casca_destino || f.local;
    if (residuo > 0) mov(r, ev, 'PRODUCAO', itRes, loteRes, residuo, { Lote_Origem_ID: s.batch.Lote_Origem_ID || '' });
    // P80: o que se pesou fica em Medição (o líquido do refugo é o movimento); com listas sem estes parâmetros (biblioteca < v2.23) grava-se só o líquido
    if (comTara && resBruto > 0 && I.param.RES_PESO_BRUTO && I.param.RES_TARA) {
      med(r, ev, 'RES_PESO_BRUTO', resBruto, { Lote_ID: loteRes }); med(r, ev, 'RES_TARA', resTara, { Lote_ID: loteRes });
    }
    if (N.num(f.humidade) != null) med(r, ev, 'HUM', N.num(f.humidade), { Batch_GUID: b.Batch_GUID });
    r.codigo = novo || cod;
    return guardar(r);
  };
  N.embalar = function (f) {
    const s = N.paraEmbalar(true).find(x => x.Batch_GUID === f.batch && x.Lote_ID === f.lote_stock);
    exigir(s, 'Falta escolher o que vai ser embalado.');
    const et = s.etapa, emb = (f.embalagens || []).map(e => ({ bruto: N.num(e.bruto), tara: N.num(e.tara) })).filter(e => e.bruto != null || e.tara != null);
    exigir(emb.length, 'Falta pelo menos uma embalagem com peso bruto e tara.');
    emb.forEach((e, i) => exigir(e.bruto > e.tara && e.tara > 0, `Embalagem ${i + 1}: o peso bruto tem de ser maior do que a tara, e a tara maior do que zero.`));
    const total = emb.reduce((a, e) => a + (e.bruto - e.tara), 0);
    depoisDaAnterior(s, f.data);
    // D192: o peso das embalagens é medido; não se recusa por passar do que havia (N.alertaEmbalar mostra-o e o validador dá aviso)
    const pre = et.Prefixo_Codigo || 'SAC', itS = I.item[et.Item_Saida_ID], col = s.batch.Codigo_Externo || s.batch.Batch_Codigo;
    const guarda = f.guardado || '';   // «Guardado em» (D168): o evento fica no local da embalagem; o saco nasce já no local onde fica guardado
    exigir(!guarda || I.lote[guarda], 'O local onde fica guardado não existe.');
    const r = novoRegisto('embalagem', '');
    r.codigos = [];
    // ao editar (D169), os sacos/caixas mantêm os códigos que já tinham (podem estar impressos); só os a mais levam número novo
    const fixos = (f.codigos_fixos || []).filter(x => N.codigoEmbalagemValido(pre, x));
    emb.forEach((e, i) => {
      const liq = r3(e.bruto - e.tara), cod = fixos[i] || proximaEmbalagem(pre, f.data);
      const ev = evento(r, { Data: f.data, Atividade_ID: 'PRO-03', Lote_ID: s.Lote_ID, Quantidade_Executada: liq, Unidade_ID: 'kg', Documento_Ref: cod,
        Evento_Origem_GUID: s.batch.Evento_Criacao_GUID || '', Observacao: f.obs || '' });
      const b = batch(r, ev, { Item_ID: itS.Item_ID, Variedade_ID: s.batch.Variedade_ID || '', Lote_Origem_ID: s.batch.Lote_Origem_ID || '', Codigo_Externo: cod });
      mov(r, ev, 'CONSUMO', s.Item_ID, s.Lote_ID, -liq, { Batch_GUID: s.Batch_GUID }, true);
      mov(r, ev, 'PRODUCAO', itS.Item_ID, guarda || s.Lote_ID, liq, { Batch_GUID: b.Batch_GUID });
      med(r, ev, 'EMB_PESO_BRUTO', e.bruto, { Batch_GUID: b.Batch_GUID });
      med(r, ev, 'EMB_TARA', e.tara, { Batch_GUID: b.Batch_GUID });
      r.codigos.push(cod);
    });
    r.resumo = `Embalagem de ${col}: ${r.codigos[0]}${r.codigos.length > 1 ? ' a ' + r.codigos[r.codigos.length - 1] : ''} · ${N.fmt(total)} kg${guarda && guarda !== s.Lote_ID ? ' · guardado em ' + guarda : ''}`;
    return guardar(r);
  };

  // ---------------------------------------------------------------- sacos já feitos: dividir e entregar sem guia
  // Os sacos e as caixas que há, e onde estão.
  N.embalagensEmStock = function () {
    const bat = N.batches();
    return N.saldos().filter(s => s.Batch_GUID && bat[s.Batch_GUID] && /^(SAC|CX)-/.test(bat[s.Batch_GUID].Codigo_Externo || ''))
      .map(s => Object.assign({ batch: bat[s.Batch_GUID], rotulo: N.rotuloStock(s, bat) }, s))
      .sort((a, b) => (a.batch.Codigo_Externo < b.batch.Codigo_Externo ? -1 : 1));
  };
  const embalagemEm = (b, l) => N.embalagensEmStock().find(x => x.Batch_GUID === b && x.Lote_ID === l);
  N.alertaDividir = function (f) {   // D192: mostra, nunca impede
    const s = embalagemEm(f.batch, f.lote_stock);
    if (!s) return '';
    const total = somaLiquidos(f.embalagens);
    if (total - s.Qtd <= N.MARGEM_ALERTA * (entrouNoLote(s) || total)) return '';
    return `O ${s.batch.Codigo_Externo} tinha ${N.fmt(s.Qtd, 3)} kg e os novos somam ${N.fmt(total, 3)} kg: ${N.fmt(total - s.Qtd, 3)} kg a mais.`;
  };
  // Dividir (D255): 1 embalagem (PRO-03) por saco novo, tirada do saco de origem, que fica como está (só o saldo desce). A colheita, o lote e
  // a variedade são os do saco de origem (N39). A observação do evento vai para o extrato do rastreio: nunca leva nomes de pessoas.
  N.dividir = function (f) {
    const s = embalagemEm(f.batch, f.lote_stock);
    exigir(s, 'Falta escolher o saco a dividir.');
    const emb = (f.embalagens || []).map(e => ({ bruto: N.num(e.bruto), tara: N.num(e.tara) })).filter(e => e.bruto != null || e.tara != null);
    exigir(emb.length, 'Falta pelo menos um saco novo com peso bruto e tara.');
    emb.forEach((e, i) => exigir(e.bruto > e.tara && e.tara > 0, `Saco novo ${i + 1}: o peso bruto tem de ser maior do que a tara, e a tara maior do que zero.`));
    depoisDaAnterior(s, f.data);
    const guarda = f.guardado || s.Lote_ID, origem = s.batch.Codigo_Externo, pre = origem.split('-')[0];
    exigir(I.lote[guarda], 'O local onde ficam guardados não existe.');
    const r = novoRegisto('divisao', ''), obs = String(f.obs || '').trim();
    r.codigos = [];
    const fixos = (f.codigos_fixos || []).filter(x => N.codigoEmbalagemValido(pre, x));   // ao editar mantêm-se: já podem estar escritos nos sacos (D149)
    emb.forEach((e, i) => {
      const liq = r3(e.bruto - e.tara), cod = fixos[i] || proximaEmbalagem(pre, f.data);
      const ev = evento(r, { Data: f.data, Atividade_ID: 'PRO-03', Lote_ID: s.Lote_ID, Quantidade_Executada: liq, Unidade_ID: 'kg', Documento_Ref: cod,
        Evento_Origem_GUID: s.batch.Evento_Criacao_GUID || '', Observacao: `Divisão do ${origem}.${obs ? ' ' + obs : ''}` });
      const b = batch(r, ev, { Item_ID: s.Item_ID, Variedade_ID: s.batch.Variedade_ID || '', Lote_Origem_ID: s.batch.Lote_Origem_ID || '', Codigo_Externo: cod });
      mov(r, ev, 'CONSUMO', s.Item_ID, s.Lote_ID, -liq, { Batch_GUID: s.Batch_GUID }, true);
      mov(r, ev, 'PRODUCAO', s.Item_ID, guarda, liq, { Batch_GUID: b.Batch_GUID });
      med(r, ev, 'EMB_PESO_BRUTO', e.bruto, { Batch_GUID: b.Batch_GUID });
      med(r, ev, 'EMB_TARA', e.tara, { Batch_GUID: b.Batch_GUID });
      r.codigos.push(cod);
    });
    const total = somaLiquidos(emb);
    r.resumo = `Divisão do ${origem}: ${emb.length} ${pre === 'CX' ? 'caixa(s) nova(s)' : 'saco(s) novo(s)'} · ${N.fmt(total, 3)} kg · ficam ${N.fmt(Math.max(0, s.Qtd - total), 3)} kg no de origem`;
    return guardar(r);
  };
  // Entregar sem guia (D283): sai o saldo todo de cada saco. O nome de quem recebe fica só na linha do movimento (D113, D255 (5)).
  N.ENTREGAS = { OFERTA: 'Oferta', VENDA: 'Venda' };
  N.entregarSacos = function (f) {
    exigir(N.ENTREGAS[f.tipo], 'Falta dizer se é oferta ou venda.');
    exigir(I.lote[f.lote], 'Falta escolher onde estão os sacos.');
    const ids = (f.sacos || []).filter(Boolean);
    exigir(ids.length, 'Falta escolher pelo menos um saco.');
    exigir(new Set(ids).size === ids.length, 'O mesmo saco está escolhido duas vezes.');
    const r = novoRegisto('entrega', ''), quem = String(f.destinatario || '').trim(), papel = String(f.papel || '').trim();
    const sacos = ids.map(b => { const s = embalagemEm(b, f.lote); exigir(s, 'Um dos sacos escolhidos já não está neste local.'); depoisDaAnterior(s, f.data); return s; });
    const ev = evento(r, { Data: f.data, Atividade_ID: 'LOG-02', Lote_ID: f.lote, Documento_Ref: papel, Observacao: f.obs || '' });
    sacos.forEach(s => mov(r, ev, f.tipo, s.Item_ID, f.lote, -s.Qtd, { Batch_GUID: s.Batch_GUID, Observacao: quem ? `${N.ENTREGAS[f.tipo]} a ${quem}` : '' }));
    r.resumo = `${N.ENTREGAS[f.tipo]}: ${sacos.map(s => s.batch.Codigo_Externo).join(', ')} · ${N.fmt(sacos.reduce((a, s) => a + s.Qtd, 0), 3)} kg · de ${f.lote}`;
    return guardar(r);
  };

  // ---------------------------------------------------------------- guias de transporte
  N.guia = function (f) {
    let numero = String(f.numero || '').trim().toUpperCase() || N.proximoDocumento('GT', false);
    // melhoria 5: o número é o automático; só uma guia já feita no bloco de papel leva o número do bloco, no formato MML-GT-NNN (D155)
    const daApp = numero.startsWith(`${(I.docTipo.GT || {}).Prefixo_Numero || 'MML-GT-'}${tablet()}-`.toUpperCase());
    exigir(daApp || N.PAPEL_GT.test(numero), `O número ${numero} não é válido: o automático é ${N.proximoDocumento('GT', false)}; uma guia do bloco de papel escreve-se MML-GT-NNN (3 algarismos, ex.: MML-GT-020).`);
    documentoLivre('GT', numero);
    exigir(I.lote[f.origem], 'Falta a origem.');
    const interno = !!f.destino_lote;
    exigir(interno ? I.lote[f.destino_lote] : String(f.destino_texto || '').trim(), 'Falta o destino.');
    exigir(!interno || f.destino_lote !== f.origem, 'A origem e o destino são o mesmo local.');
    const stock = (f.linhas_stock || []).map(l => Object.assign({}, l, { qtd: N.num(l.qtd) })).filter(l => l.qtd > 0);
    const livres = (f.linhas_livres || []).map(l => Object.assign({}, l, { qtd: N.num(l.qtd) })).filter(l => String(l.descricao || '').trim() && l.qtd > 0);
    exigir(stock.length + livres.length, 'A guia não tem produtos: indicar pelo menos uma quantidade.');
    const bat = N.batches(), r = novoRegisto('guia', `Guia ${numero} · ${f.origem} → ${interno ? f.destino_lote : f.destino_texto}`);
    const d = { Documento_GUID: N.uuid(), Documento_Tipo_ID: 'GT', Numero: numero, Data: f.data, Estado: interno ? 'Emitido' : 'Recebido',
      Finalidade: f.finalidade || (interno ? 'Interno' : 'Venda'), Lote_Origem_ID: f.origem, Lote_Destino_ID: interno ? f.destino_lote : '',
      Destino_Texto: interno ? '' : String(f.destino_texto).trim(), Entidade: f.entidade || '', Entidade_NIF: f.nif || '', Equipamento_ID: f.equipamento || '',
      Matricula: f.equipamento ? '' : (f.matricula || ''), Motorista_N_Mec: f.motorista || '', Transportador: f.transportador || '', Hora_Saida: f.hora_saida || '',
      Expedido_Por: S.cfg.n_mec || '', Observacao: f.obs || '', Criado_Em: N.agora(), Criado_Por: S.cfg.n_mec || '', Dispositivo_ID: tablet() };
    r.tabelas.Documento.push(d);
    const ev = evento(r, { Data: f.data, Hora_Inicio: f.hora_saida || '', Atividade_ID: 'LOG-02', Lote_ID: f.origem, Quantidade_Executada: 1, Unidade_ID: 'viagem',
      Documento_Ref: numero, Documento_GUID: d.Documento_GUID, Observacao: f.obs || '' });
    if (f.equipamento) r.tabelas.Evento_Equipamento.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Equipamento_ID: f.equipamento,
      Operador_N_Mec: f.motorista || '', Hora: f.hora_saida || '' });
    let n = 0;
    stock.forEach(l => {
      const it = I.item[l.Item_ID], b = bat[l.Batch_GUID];
      mov(r, ev, (!interno && d.Finalidade === 'Venda') ? 'VENDA' : 'TRANSF_SAI', l.Item_ID, f.origem, -l.qtd, { Batch_GUID: l.Batch_GUID || '' });
      r.tabelas.Documento_Linha.push({ Linha_GUID: N.uuid(), Documento_GUID: d.Documento_GUID, N_Linha: ++n, Item_ID: l.Item_ID,
        Descricao: `${it.Nome}${b ? ' ' + (b.Codigo_Externo || b.Batch_Codigo) : ''}`, Batch_GUID: l.Batch_GUID || '', Quantidade: l.qtd, Unidade_ID: it.Unidade_ID,
        Peso_kg: it.Unidade_ID === 'kg' ? l.qtd : (N.num(l.peso_kg) || '') });
    });
    livres.forEach(l => r.tabelas.Documento_Linha.push({ Linha_GUID: N.uuid(), Documento_GUID: d.Documento_GUID, N_Linha: ++n, Item_ID: '', Descricao: String(l.descricao).trim(),
      Batch_GUID: '', Quantidade: l.qtd, Unidade_ID: l.unidade || '', Peso_kg: N.num(l.peso_kg) || '' }));
    if (interno) { assinar(r, ev, d, 'E', S.cfg.n_mec, (f.assinaturas || {}).E); assinar(r, ev, d, 'M', f.motorista, (f.assinaturas || {}).M); }
    usarDocumento('GT', numero);
    r.codigo = numero;
    return guardar(r);
  };
  // P95 (D232): a guia por receber que um QR lido indica. O QR da app leva o n.º; o do escritório «n.º|data|Documento_GUID».
  N.guiaDoQR = function (texto) {
    const [num, , guid] = String(texto || '').trim().split('|');
    return N.guiasAbertas().find(d => (guid && d.Documento_GUID === guid) || (num && d.Numero === num.trim())) || null;
  };
  N.guiasAbertas = function () {
    const recebidas = new Set();
    S.registos.forEach(r => r.atualizar.Documento.forEach(u => { if (u.Estado === 'Recebido') recebidas.add(u.Documento_GUID); }));
    const out = (S.dados.guias_abertas || []).slice();
    N.registosVivos().forEach(r => r.tabelas.Documento.forEach(d => {
      if (['GT', 'GSM'].includes(d.Documento_Tipo_ID) && d.Estado === 'Emitido') out.push(Object.assign({}, d, { linhas: r.tabelas.Documento_Linha.filter(l => l.Documento_GUID === d.Documento_GUID) }));
    }));
    return out.filter(d => d.Lote_Destino_ID && !recebidas.has(d.Documento_GUID));
  };
  N.receberGuia = function (f) {
    const d = N.guiasAbertas().find(x => x.Documento_GUID === f.documento);
    exigir(d, 'Falta escolher a guia.');
    exigir(f.data >= String(d.Data).slice(0, 10), 'A receção não pode ser antes da data da guia.');
    const r = novoRegisto('rececao', `Receção da guia ${d.Numero} em ${d.Lote_Destino_ID}`);
    const ev = evento(r, { Data: f.data, Hora_Inicio: f.hora_chegada || '', Atividade_ID: 'LOG-02', Lote_ID: d.Lote_Destino_ID, Quantidade_Executada: 1, Unidade_ID: 'viagem',
      Documento_Ref: d.Numero, Documento_GUID: d.Documento_GUID, Observacao: f.obs || '' });
    (d.linhas || []).forEach(l => {
      const q = N.num((f.recebido || {})[l.Linha_GUID]);
      exigir(q != null && q >= 0, `Falta a quantidade recebida de «${l.Descricao || l.Item_ID}».`);
      exigir(q <= Number(l.Quantidade) + 0.0005, `Recebido (${q}) maior do que o expedido (${l.Quantidade}) em «${l.Descricao || l.Item_ID}».`);
      r.atualizar.Documento_Linha.push({ Linha_GUID: l.Linha_GUID, Quantidade_Recebida: q });
      if (l.Item_ID && q > 0) {   // entrada no destino, sem verificação de stock (o stock está em trânsito)
        const it = I.item[l.Item_ID];
        exigir(I.perm.has(`LOG-02|TRANSF_ENT|${it.Item_Tipo_ID}`), `Não é possível receber ${it.Nome} por esta via.`);
        r.tabelas.Movimento.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Item_ID: l.Item_ID, Batch_GUID: l.Batch_GUID || '', Lote_ID: d.Lote_Destino_ID,
          Movimento_Tipo_ID: 'TRANSF_ENT', Quantidade: r3(q), Unidade_ID: it.Unidade_ID });
      }
    });
    r.atualizar.Documento.push({ Documento_GUID: d.Documento_GUID, Estado: 'Recebido', Recebido_Por: S.cfg.n_mec || '', Recebido_Em: f.data, Hora_Chegada: f.hora_chegada || '' });
    assinar(r, ev, d, 'R', S.cfg.n_mec, f.assinatura);   // D222
    return guardar(r);
  };

  // ---------------------------------------------------------------- ferramentas do dia (FRM-ARM-03, D234)
  // A folha do dia é um Documento FAF com uma linha por material e a pessoa que o leva (Documento_Linha.N_Mec). De manhã: entrega (LOG-05),
  // a pessoa assina a linha (Lnn) e a fiel assina a entrega (F). Ao fim do dia: devolução, linha a linha OK / DAN / Não voltou, a pessoa
  // assina (Dnn) e a fiel também (F). O empréstimo não mexe no stock (D212 (3)): quem tem o quê sai das linhas ainda fora.
  N.TIPOS_FERRAMENTA = ['FJ', 'FO'];
  N.ESTADOS_DEVOLUCAO = [['OK', 'Voltou bem'], ['DAN', 'Voltou estragado'], ['Não voltou', 'Não voltou']];
  // D234: quem reporta a anomalia em «Reportar problema» vem das listas (App\config_app.json da BD), nunca do código (D113)
  N.quemReporta = () => { const n = String(((S.dados || {}).config || {}).reporta_ferramentas || ''); return (n && N.nomePessoa(n)) || 'quem reporta as avarias'; };
  N.armazens = () => Object.values(I.lote).filter(l => l.Lote_Tipo_ID === 'ARM');
  N.ferramentasDoArmazem = function (lote) {   // as ferramentas do catálogo (com o que o sistema tem no armazém) e o resto do stock do armazém
    const ss = N.saldos().filter(s => s.Lote_ID === lote && I.item[s.Item_ID]), noStock = new Map(ss.map(s => [s.Item_ID, s.Qtd]));
    const ids = new Set([...Object.values(I.item).filter(i => N.TIPOS_FERRAMENTA.includes(i.Item_Tipo_ID) && (i.Ativo == null || i.Ativo === '' || N.sim(i.Ativo))).map(i => i.Item_ID),
      ...ss.filter(s => !(I.itemTipo[I.item[s.Item_ID].Item_Tipo_ID] || {}).Rastreado_por_Batch || !N.sim(I.itemTipo[I.item[s.Item_ID].Item_Tipo_ID].Rastreado_por_Batch)).map(s => s.Item_ID)]);
    return [...ids].map(id => ({ Item_ID: id, Nome: I.item[id].Nome, Tipo: I.item[id].Item_Tipo_ID, Qtd: noStock.get(id) || 0 }))
      .sort((a, b) => (N.TIPOS_FERRAMENTA.includes(b.Tipo) - N.TIPOS_FERRAMENTA.includes(a.Tipo)) || a.Nome.localeCompare(b.Nome, 'pt'));
  };
  // Linhas ainda fora (sem estado ou «Não voltou»): das listas (o que a BD já tem) e dos registos deste aparelho, com as devoluções feitas aqui.
  N.ferramentasFora = function () {
    const docs = new Map();
    (S.dados.atribuicoes_abertas || []).forEach(d => docs.set(d.Documento_GUID, Object.assign({}, d, { linhas: (d.linhas || []).map(l => Object.assign({}, l)) })));
    N.registosVivos().forEach(r => r.tabelas.Documento.filter(d => d.Documento_Tipo_ID === 'FAF').forEach(d => {
      if (!docs.has(d.Documento_GUID)) docs.set(d.Documento_GUID, Object.assign({}, d, { linhas: r.tabelas.Documento_Linha.filter(l => l.Documento_GUID === d.Documento_GUID).map(l => Object.assign({}, l)) }));
    }));
    const upd = new Map();
    S.registos.slice().sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em))).forEach(r => (r.atualizar.Documento_Linha || []).forEach(u => upd.set(u.Linha_GUID, u)));
    const out = [];
    docs.forEach(d => d.linhas.forEach(l => {
      const u = upd.get(l.Linha_GUID), est = u ? u.Estado_Devolucao : (l.Estado_Devolucao || '');
      if (est && est !== 'Não voltou') return;
      out.push({ doc: d, linha: l, estado: est, devolvida: N.num(u ? u.Quantidade_Recebida : l.Quantidade_Recebida) || 0 });
    }));
    return out.sort((a, b) => String(a.doc.Data).localeCompare(String(b.doc.Data)) || (Number(a.linha.N_Linha) - Number(b.linha.N_Linha)));
  };
  N.alertaEntregarFerramentas = function (f) {
    const fora = new Set(N.ferramentasFora().map(x => `${x.linha.N_Mec}|${x.linha.Item_ID}`)), avisos = [];
    (f.linhas || []).forEach((l, i) => {
      const q = N.num(l.qtd);
      if (l.Item_ID && q > 0) { const ha = N.saldo(l.Item_ID, f.armazem); if (q > ha + EPS) avisos.push(`linha ${i + 1}: o sistema só tem ${N.fmt(ha, 3)} de ${N.nomeItem(l.Item_ID)} no armazém`); }
      if (l.Item_ID && fora.has(`${l.n_mec}|${l.Item_ID}`)) avisos.push(`linha ${i + 1}: ${N.nomePessoa(l.n_mec)} ainda tem ${N.nomeItem(l.Item_ID)} por devolver de outra folha`);
    });
    return avisos.length ? 'Confirmar: ' + avisos.join('; ') + '. Pode guardar-se na mesma.' : '';
  };
  N.entregarFerramentas = function (f) {
    exigir(I.lote[f.armazem] && I.lote[f.armazem].Lote_Tipo_ID === 'ARM', 'Falta escolher o armazém.');
    const linhas = (f.linhas || []).filter(l => l.Item_ID || String(l.descricao || '').trim() || N.num(l.qtd) || l.n_mec);
    exigir(linhas.length, 'A folha não tem linhas: indicar o material, a quantidade e a pessoa.');
    linhas.forEach((l, i) => {
      exigir(l.Item_ID || String(l.descricao || '').trim(), `Linha ${i + 1}: falta o material.`);
      exigir(N.num(l.qtd) > 0, `Linha ${i + 1}: falta a quantidade.`);
      exigir(l.n_mec && I.colab[String(l.n_mec)], `Linha ${i + 1}: falta a pessoa que leva o material.`);
    });
    const numero = N.proximoDocumento('FAF', false);
    const r = novoRegisto('ferramentas', `Ferramentas do dia ${numero} · ${linhas.length} linha(s) · ${f.armazem}`);
    const d = { Documento_GUID: N.uuid(), Documento_Tipo_ID: 'FAF', Numero: numero, Data: f.data, Estado: 'Emitido', Finalidade: 'Interno', Lote_Origem_ID: f.armazem,
      Expedido_Por: S.cfg.n_mec || '', Observacao: f.obs || '', Criado_Em: N.agora(), Criado_Por: S.cfg.n_mec || '', Dispositivo_ID: tablet() };
    r.tabelas.Documento.push(d);
    const ev = evento(r, { Data: f.data, Hora_Inicio: f.hora || '', Atividade_ID: 'LOG-05', Lote_ID: f.armazem, Documento_Ref: numero, Documento_GUID: d.Documento_GUID, Observacao: f.obs || '' });
    linhas.forEach((l, i) => {
      const it = I.item[l.Item_ID], dl = { Linha_GUID: N.uuid(), Documento_GUID: d.Documento_GUID, N_Linha: i + 1, Item_ID: l.Item_ID || '',
        Descricao: it ? it.Nome : String(l.descricao).trim(), Batch_GUID: '', Quantidade: r3(N.num(l.qtd)), Unidade_ID: it ? it.Unidade_ID : 'un', N_Mec: String(l.n_mec) };
      r.tabelas.Documento_Linha.push(dl);
      assinar(r, ev, d, 'L' + pad(i + 1, 2), dl.N_Mec, l.assinatura, dl.Linha_GUID);
    });
    assinar(r, ev, d, 'F', S.cfg.n_mec, f.assinatura_fiel);
    usarDocumento('FAF', numero);
    r.codigo = numero;
    return guardar(r);
  };
  N.alertaDevolverFerramentas = function (f) {
    const fora = new Map(N.ferramentasFora().map(x => [x.linha.Linha_GUID, x])), maus = [];
    (f.linhas || []).filter(l => l.estado).forEach(l => {
      const x = fora.get(l.Linha_GUID); if (!x) return;
      const q = N.num(l.qtd), falta = q != null && q < Number(x.linha.Quantidade) - EPS;
      if (l.estado !== 'OK' || falta) maus.push(`${N.nomeItem(x.linha.Item_ID) || x.linha.Descricao} (${N.nomePessoa(x.linha.N_Mec)}): ${l.estado === 'OK' && falta ? 'faltam ' + N.fmt(Number(x.linha.Quantidade) - q, 3) : l.estado === 'DAN' ? 'estragado' : 'não voltou'}`);
    });
    return maus.length ? `${maus.join('; ')}. Chamar ${N.quemReporta()} para reportar em «⚠ Reportar problema».` : '';
  };
  N.devolverFerramentas = function (f) {
    const fora = new Map(N.ferramentasFora().map(x => [x.linha.Linha_GUID, x]));
    const linhas = (f.linhas || []).filter(l => l.estado);
    exigir(linhas.length, 'Escolher o estado de pelo menos uma linha (voltou bem, voltou estragado ou não voltou).');
    exigir(f.data && f.data <= N.hoje(), 'Falta a data.');
    const porDoc = new Map();
    linhas.forEach(l => {
      const x = fora.get(l.Linha_GUID);
      exigir(x, 'Uma das linhas já não está por devolver: atualizar as listas.');
      exigir(N.ESTADOS_DEVOLUCAO.some(([k]) => k === l.estado), `Estado desconhecido: ${l.estado}`);
      exigir(f.data >= String(x.doc.Data).slice(0, 10), `A devolução não pode ser antes da entrega (${String(x.doc.Data).slice(0, 10)}).`);
      const q = l.estado === 'Não voltou' && (l.qtd === '' || l.qtd == null) ? x.devolvida : (l.qtd === '' || l.qtd == null ? Number(x.linha.Quantidade) : N.num(l.qtd));
      exigir(q != null && q >= 0, `Falta a quantidade devolvida de ${N.nomeItem(x.linha.Item_ID) || x.linha.Descricao}.`);
      exigir(q <= Number(x.linha.Quantidade) + EPS, `Devolvido (${q}) maior do que o entregue (${x.linha.Quantidade}) em ${N.nomeItem(x.linha.Item_ID) || x.linha.Descricao}.`);
      if (!porDoc.has(x.doc.Documento_GUID)) porDoc.set(x.doc.Documento_GUID, []);
      porDoc.get(x.doc.Documento_GUID).push({ l, x, q, estado: l.estado !== 'Não voltou' && q < Number(x.linha.Quantidade) - EPS ? 'Não voltou' : l.estado });   // faltam unidades: continua fora
    });
    const r = novoRegisto('ferramentas_dev', `Devolução de ferramentas · ${linhas.length} linha(s)`);
    porDoc.forEach(itens => {
      const d = itens[0].x.doc;
      const ev = evento(r, { Data: f.data, Hora_Inicio: f.hora || '', Atividade_ID: 'LOG-05', Lote_ID: d.Lote_Origem_ID, Documento_Ref: d.Numero, Documento_GUID: d.Documento_GUID, Observacao: f.obs || '' });
      itens.forEach(({ l, x, q, estado }) => {
        r.atualizar.Documento_Linha.push({ Linha_GUID: x.linha.Linha_GUID, Quantidade_Recebida: r3(q), Estado_Devolucao: estado, Observacao: String(l.obs || '').trim() });
        assinar(r, ev, d, 'D' + pad(Number(x.linha.N_Linha) || 0, 2), x.linha.N_Mec, l.assinatura, x.linha.Linha_GUID);
      });
      assinar(r, ev, d, 'F', S.cfg.n_mec, f.assinatura_fiel);
      const fechadas = new Set(itens.filter(i => i.estado !== 'Não voltou').map(i => i.x.linha.Linha_GUID));
      const aindaFora = N.ferramentasFora().filter(y => y.doc.Documento_GUID === d.Documento_GUID && !fechadas.has(y.linha.Linha_GUID));
      if (!aindaFora.length) r.atualizar.Documento.push({ Documento_GUID: d.Documento_GUID, Estado: 'Recebido', Recebido_Por: S.cfg.n_mec || '', Recebido_Em: f.data });
    });
    return guardar(r);
  };

  // ---------------------------------------------------------------- combustível
  // P46 (Luís, 2026-12-03): a gasolina de Mongo Macongo fica no armazém (ARM-003), sem bidões numerados. Um armazém recebe combustível
  // («Encher / receber»: todos os armazéns) e aparece para abastecer e conferir enquanto tiver combustível no sistema.
  N.locaisCombustivel = todosArmazens => Object.values(I.lote).filter(l => l.Lote_Tipo_ID === 'BID' || (l.Lote_Tipo_ID === 'DEP' && /ombust/i.test(l.Nome || ''))
    || (l.Lote_Tipo_ID === 'ARM' && (todosArmazens || N.saldoCombustivel(l.Lote_ID) > EPS)));
  N.combustiveis = () => Object.values(I.item).filter(i => i.Item_Tipo_ID === 'MAT-COM');
  N.abastecer = function (f) {
    const q = N.num(f.litros), it = I.item[f.combustivel];
    exigir(it, 'Falta escolher o combustível.');
    exigir(q > 0, 'Faltam os litros.');
    exigir(f.equipamento || String(f.finalidade || '').trim(), 'Indicar a máquina ou, se não houver, para que foi o combustível.');
    // melhoria 2: máquina com conta-km ou conta-horas → leitura obrigatória, > 0 e nunca abaixo da última conhecida (médias de consumo)
    const uc = f.equipamento ? N.unidadeContador(f.equipamento) : '', cont = N.num(f.contador);
    if (uc) {
      exigir(cont != null, `Falta a leitura do ${N.nomeContador(uc)} (${uc}) de ${f.equipamento}: é precisa para as médias de consumo.`);
      exigir(cont > 0, `A leitura do ${N.nomeContador(uc)} não pode ser 0.`);
      const ult = N.ultimoContador(f.equipamento, f.data);
      if (ult) exigir(cont + EPS >= ult.valor, `A leitura (${N.fmt(cont)} ${uc}) é menor do que a última conhecida de ${f.equipamento} (${N.fmt(ult.valor)} ${uc} em ${ult.data}). Confirmar o ${N.nomeContador(uc)}.`);
    }
    const r = novoRegisto('abastecimento', `Abastecimento: ${N.fmt(q)} L de ${it.Nome} · ${f.equipamento || f.finalidade} · de ${f.origem}`);
    const ev = evento(r, { Data: f.data, Hora_Inicio: f.hora || '', Atividade_ID: 'LOG-03', Lote_ID: f.origem, Quantidade_Executada: q, Unidade_ID: 'L', Observacao: f.obs || '' });
    mov(r, ev, 'CONSUMO', it.Item_ID, f.origem, -q, { Equipamento_ID: f.equipamento || '', Observacao: f.equipamento ? '' : String(f.finalidade).trim() });
    if (f.equipamento) r.tabelas.Evento_Equipamento.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Equipamento_ID: f.equipamento, Operador_N_Mec: f.operador || '',
      Hora: f.hora || '', Contador: N.num(f.contador) == null ? '' : N.num(f.contador), Deposito_Cheio: f.cheio ? 'S' : 'N' });
    return guardar(r);
  };
  N.entradaCombustivel = function (f) {
    const q = N.num(f.litros), it = I.item[f.combustivel];
    exigir(it, 'Falta escolher o combustível.');
    exigir(q > 0, 'Faltam os litros recebidos.');
    exigir(I.docTipo[f.doc_tipo] && String(f.doc_numero || '').trim(), 'Falta o tipo e o número da guia ou da fatura.');
    exigir(I.lote[f.destino], 'Falta o destino (depósito, bidão ou armazém).');
    const deDeposito = !!f.origem_lote;
    exigir(deDeposito || String(f.origem_texto || '').trim(), 'Falta a origem (fornecedor ou depósito).');
    exigir(!deDeposito || f.origem_lote !== f.destino, 'A origem e o destino são o mesmo.');
    if (I.lote[f.destino].Lote_Tipo_ID === 'BID') {
      const outro = N.saldos().find(s => s.Lote_ID === f.destino && I.item[s.Item_ID] && I.item[s.Item_ID].Item_Tipo_ID === 'MAT-COM' && s.Item_ID !== it.Item_ID);
      exigir(!outro, `O bidão ${f.destino} tem ${N.nomeItem(outro && outro.Item_ID)}: proibido misturar combustíveis.`);
    }
    documentoLivre(f.doc_tipo, f.doc_numero);
    const r = novoRegisto('combustivel', `Entrada de ${N.fmt(q)} L de ${it.Nome} em ${f.destino} · ${f.doc_tipo} ${f.doc_numero}`);
    const d = { Documento_GUID: N.uuid(), Documento_Tipo_ID: f.doc_tipo, Numero: String(f.doc_numero).trim(), Data: f.doc_data || f.data, Estado: 'Recebido', Finalidade: 'Interno',
      Lote_Origem_ID: deDeposito ? f.origem_lote : '', Origem_Texto: deDeposito ? '' : String(f.origem_texto).trim(), Lote_Destino_ID: f.destino,
      Recebido_Por: S.cfg.n_mec || '', Recebido_Em: f.data, Observacao: f.obs || '', Criado_Em: N.agora(), Criado_Por: S.cfg.n_mec || '', Dispositivo_ID: tablet() };
    r.tabelas.Documento.push(d);
    const qDoc = N.num(f.litros_documento) || q;
    r.tabelas.Documento_Linha.push({ Linha_GUID: N.uuid(), Documento_GUID: d.Documento_GUID, N_Linha: 1, Item_ID: it.Item_ID, Descricao: it.Nome, Batch_GUID: '',
      Quantidade: qDoc, Unidade_ID: 'L', Quantidade_Recebida: q });
    const ev = evento(r, { Data: f.data, Atividade_ID: 'LOG-03', Lote_ID: f.destino, Quantidade_Executada: q, Unidade_ID: 'L', Documento_Ref: `${f.doc_tipo} ${d.Numero}`,
      Documento_GUID: d.Documento_GUID, Observacao: f.obs || '' });
    if (deDeposito) { mov(r, ev, 'TRANSF_SAI', it.Item_ID, f.origem_lote, -q); mov(r, ev, 'TRANSF_ENT', it.Item_ID, f.destino, q); }
    else mov(r, ev, 'RECECAO', it.Item_ID, f.destino, q);
    return guardar(r);
  };
  N.saldoCombustivel = lote => N.saldos().filter(s => s.Lote_ID === lote && (I.item[s.Item_ID] || {}).Item_Tipo_ID === 'MAT-COM').reduce((a, s) => a + s.Qtd, 0);
  N.conferencia = function (f) {
    const q = N.num(f.litros);
    exigir(q != null && q >= 0, 'Faltam os litros medidos.');
    const teorico = N.saldoCombustivel(f.local);
    const r = novoRegisto('conferencia', `Conferência de ${f.local}: medidos ${N.fmt(q)} L (saldo no sistema ${N.fmt(teorico)} L)`);
    const ev = evento(r, { Data: f.data, Atividade_ID: 'LOG-04', Lote_ID: f.local, Quantidade_Executada: 1, Unidade_ID: 'un', Observacao: f.obs || '' });
    med(r, ev, 'NIVEL_FISICO', q);
    r.diferenca = r3(q - teorico);
    return guardar(r);
  };

  // ---------------------------------------------------------------- qualquer atividade (formulário genérico pela biblioteca)
  N.tiposMovimento = ativ => [...new Set((S.dados.tabelas.Atividade_Permissao || []).filter(p => p.Atividade_ID === ativ).map(p => p.Movimento_Tipo_ID))];
  N.itensPara = (ativ, tipo) => Object.values(I.item).filter(i => I.perm.has(`${ativ}|${tipo}|${i.Item_Tipo_ID}`)).sort((a, b) => a.Nome.localeCompare(b.Nome, 'pt'));
  // atividades que o formulário genérico não consegue gravar como o validador exige: só pelo ecrã guiado
  // VIV-06: precisa das duas origens (D160). CAM-02 (D214): a plantação tem uma só porta, Mudas › Plantar (e a sementeira direta, Mudas › Semear no lote)
  N.SO_ECRA_PROPRIO = { 'VIV-06': 'Enxertia', 'CAM-02': 'Mudas › Plantar', 'LOG-05': 'Ferramentas do dia', 'LOG-06': 'Pedir material' };   // D234, D246
  N.atividade = function (f) {
    const a = I.ativ[f.atividade];
    exigir(a, 'Falta escolher a atividade.');
    exigir(!N.SO_ECRA_PROPRIO[a.Atividade_ID] || f.ecra_proprio, `«${a.Nome}» regista-se no ecrã «${N.SO_ECRA_PROPRIO[a.Atividade_ID]}».`);
    const tipos = String(a.Lote_Tipos_Permitidos || '').split(',').filter(Boolean);
    exigir(I.lote[f.lote] && (!tipos.length || tipos.includes(I.lote[f.lote].Lote_Tipo_ID)), `«${a.Nome}» regista-se num local do tipo ${a.Lote_Tipos_Permitidos || 'qualquer'}.`);
    const movs = (f.movimentos || []).filter(m => m.item && N.num(m.qtd) > 0), maqs = (f.maquinas || []).filter(m => m.equipamento);
    const meds = (f.medicoes || []).filter(m => m.parametro && N.num(m.valor) != null);
    exigir(a.Sec_Movimento !== 'O' || movs.length, `«${a.Nome}» precisa de pelo menos um material ou produto.`);
    exigir(a.Sec_Equipamento !== 'O' || maqs.length, `«${a.Nome}» precisa de pelo menos uma máquina.`);
    // D284 (T05, 2026-12-15: a leitura do conta-horas foi escrita nas horas de trabalho): a oficina pede sempre a leitura nas revisões (MNT-01): não é obrigatória, mas a app avisa quando falta (N.alertaMaquinas);
    // as horas de uma tarefa (um dia) nunca passam de 24 (recusar o impossível, D192); uma leitura abaixo da última conhecida é só alerta (N.alertaMaquinas)
    maqs.forEach(m => {
      const u = N.unidadeContador(m.equipamento), hrs = N.num(m.horas), c = N.num(m.contador), nome = N.nomeContador(u);
      exigir(hrs == null || hrs <= 24, `Horas a mais em ${m.equipamento}: ${N.fmt(hrs)} h num só trabalho. Parece a leitura do ${u ? nome : 'conta-horas'}: escrevê-la no campo da leitura. Em «Horas que a máquina trabalhou» vai só o tempo deste trabalho.`);
    });
    exigir(a.Sec_Medicao !== 'O' || meds.length, `«${a.Nome}» precisa de pelo menos uma medição.`);
    // as mesmas obrigatoriedades do validador (N28): o que a app grava, o importador aceita
    const estE = (f.estados_equip || []).filter(x => x.equipamento && x.valor), estA = (f.estados_arvore || []).filter(x => x.arvore && x.atributo && String(x.valor || '').trim());
    const oc = f.ocorrencia && String(f.ocorrencia.descricao || '').trim() ? f.ocorrencia : null;
    exigir(a.Sec_Estado_Equip !== 'O' || Object.keys(I.estEquip).length, 'As listas deste aparelho são antigas (sem os estados das máquinas): atualizar as listas.');
    exigir(a.Sec_Estado_Equip !== 'O' || estE.length, `«${a.Nome}» precisa do estado da máquina no fim do trabalho.`);
    exigir(a.Sec_Ocorrencia !== 'O' || oc, `«${a.Nome}» precisa da descrição do problema ou da avaria.`);
    exigir(a.Sec_Estado_Arvore !== 'O' || estA.length, `«${a.Nome}» precisa do estado de pelo menos uma árvore.`);
    estE.forEach(x => { exigir(I.equip[x.equipamento], `A máquina ${x.equipamento} não existe.`); exigir(I.estEquip[x.valor], `O estado ${x.valor} não existe.`); });
    estA.forEach(x => {
      const arv = I.arvore[x.arvore], at = I.atributo[x.atributo];
      exigir(arv, `A árvore ${x.arvore} não existe.`);
      exigir(arv.Lote_ID === f.lote, `A árvore ${x.arvore} não é do local ${f.lote}.`);
      exigir(at && at.Aplica_A === 'Arvore', `O atributo ${x.atributo} não se aplica a árvores.`);
      const lista = String(at.Lista_Valores || '').split(',').filter(Boolean);
      exigir(!lista.length || lista.includes(String(x.valor).trim()), `«${at.Nome}» aceita só: ${lista.join(', ')}.`);
    });
    if (f.hora_ini && f.hora_fim) exigir(f.hora_fim >= f.hora_ini, 'A hora de fim é antes da hora de início.');
    // D201 (P88): quem trabalhou (opcional). A mesma pessoa só uma vez; o n.º de trabalhadores nunca é menor do que as pessoas escolhidas
    const pessoasTodas = (f.pessoas || []).map(x => String(x).trim()).filter(Boolean), pessoas = [...new Set(pessoasTodas)];
    exigir(pessoas.length === pessoasTodas.length, 'A mesma pessoa está escolhida duas vezes.');
    pessoas.forEach(n => exigir(I.colab[n], `O n.º mecanográfico ${n} não está na lista de colaboradores.`));
    if (pessoas.length && N.num(f.n_trab) == null) f = Object.assign({}, f, { n_trab: pessoas.length });
    exigir(!pessoas.length || N.num(f.n_trab) >= pessoas.length, `O n.º de trabalhadores (${N.num(f.n_trab)}) não pode ser menor do que as pessoas escolhidas (${pessoas.length}).`);
    // D203 (P91): fotografias do problema (opcionais, até N.MAX_FOTOS), JPEG em base64 já reduzidas pela app; só com a descrição do problema
    const fotos = (f.fotos || []).map(x => String(x || '').replace(/^data:image\/jpeg;base64,/, '')).filter(Boolean);
    exigir(!fotos.length || oc, 'As fotografias mostram o problema: escrever também a descrição do problema.');
    exigir(fotos.length <= N.MAX_FOTOS, `No máximo ${N.MAX_FOTOS} fotografias por registo.`);
    fotos.forEach((x, i) => exigir(x.startsWith('/9j/') && x.length <= N.MAX_FOTO_B64 && /^[A-Za-z0-9+/]+=*$/.test(x), `A fotografia ${i + 1} não é uma imagem JPEG preparada pela app: tirá-la outra vez.`));
    // D186: quadrados escolhidos no desenho do lote → a área sai deles (e fica guardada a lista, para o progresso)
    const quads = [...new Set((f.quadrados || []).filter(Boolean))];
    let quadTxt = '';
    if (quads.length) {
      const g = N.grelha(f.lote);
      exigir(g, `O lote ${f.lote} não tem desenho com quadrados.`);
      exigir(['ha', 'm2'].includes(a.Unidade_Principal), `«${a.Nome}» não se mede em área: os quadrados não servem aqui.`);
      const validos = new Set(g.quadrados.map(N.codQuadrado));
      const maus = quads.filter(c => !validos.has(c));
      exigir(!maus.length, `Quadrados que não são do lote ${f.lote}: ${maus.slice(0, 5).join(', ')}.`);
      const ha = N.areaQuadrados(f.lote, quads);
      f = Object.assign({}, f, { quantidade: a.Unidade_Principal === 'ha' ? ha : Math.round(ha * 10000) });
      quadTxt = `${g.lado}m:${quads.sort().join(',')}`;
    }
    exigir(!f.ciclo_novo || quads.length, '«Recomeçar o lote» precisa dos quadrados feitos hoje.');
    // P75 (D195): nas atividades de área a área sai só dos quadrados. Sem quadrados não se grava área (num local sem desenho, como os
    // corredores CLT, conta como feito o local inteiro), exceto fora dos lotes (local FAZ, ex.: mecanização para a comunidade, CAM-07)
    if (['ha', 'm2'].includes(a.Unidade_Principal) && !quads.length && !N.areaAMao(f.lote)) f = Object.assign({}, f, { quantidade: '' });
    const q = N.num(f.quantidade);
    // melhoria 10: área em ha, nunca acima da área do lote (a mesma regra do validador, N44)
    const area = ['ha', 'm2'].includes(a.Unidade_Principal) ? N.areaLote(f.lote) : null;
    if (area != null && q != null) exigir((a.Unidade_Principal === 'ha' ? q : q / 10000) <= area + EPS, `${N.fmt(q, 4)} ${a.Unidade_Principal} é mais do que a área do lote ${f.lote} (${N.fmt(area, 4)} ha).`);
    // melhoria 6: no formulário «Outra atividade» uma baixa (morreram, estragou, abate) diz sempre a causa (os ecrãs guiados, ex.: tubos rejeitados no Biopot, não)
    if (f.causa_nas_baixas) movs.forEach(m => { if (['PERDA', 'ABATE'].includes(m.tipo)) exigir(String(m.obs || '').trim(), `Falta a causa da baixa de ${N.nomeItem(m.item)} (ex.: partiu-se, roubada, morreram com a seca).`); });
    const r = novoRegisto('atividade', `${a.Nome_App || a.Nome} · ${f.lote}${q ? ' · ' + N.fmt(q) + ' ' + (a.Unidade_Principal || '') : ''}`);
    const ev = evento(r, { Data: f.data, Hora_Inicio: f.hora_ini || '', Hora_Fim: f.hora_fim || '', Atividade_ID: a.Atividade_ID, Lote_ID: f.lote, Equipa_ID: f.equipa || '',
      Quantidade_Executada: q == null ? '' : q, Unidade_ID: q == null ? '' : (a.Unidade_Principal || ''), N_Trabalhadores: N.num(f.n_trab) || '',
      Estado_Tarefa: f.estado || 'Concluída', Documento_Ref: f.documento || N.refReincidencia(f.reincide), Observacao: f.obs || '',
      Quadrados: quadTxt, Ciclo_Novo: quadTxt && f.ciclo_novo ? 'S' : '' });
    movs.forEach(m => {
      const it = I.item[m.item], sinal = Number((I.movTipo[m.tipo] || {}).Sinal) || 1, rastreado = N.sim((I.itemTipo[it.Item_Tipo_ID] || {}).Rastreado_por_Batch);
      let bg = m.batch || '';
      if (rastreado && !bg && sinal > 0) {   // o lote de origem só existe se o produto nasce aqui (colheita, cuba); um derivado de outros Batches herda-o pela genealogia (N15)
        const nasceAqui = m.tipo === 'PRODUCAO' && !movs.some(x => x.batch && (Number((I.movTipo[x.tipo] || {}).Sinal) || 1) < 0);
        const vari = N.variedadeHerdada(it.Item_ID, movs.filter(x => x.batch && (Number((I.movTipo[x.tipo] || {}).Sinal) || 1) < 0).map(x => x.batch));
        bg = batch(r, ev, { Item_ID: it.Item_ID, Variedade_ID: vari, Lote_Origem_ID: nasceAqui ? f.lote : '', Fornecedor: m.fornecedor || '' }).Batch_GUID;
      }
      mov(r, ev, m.tipo, m.item, m.lote || f.lote, sinal * N.num(m.qtd), { Batch_GUID: bg, Equipamento_ID: m.equipamento || '', Observacao: m.obs || '' });
    });
    maqs.forEach(m => r.tabelas.Evento_Equipamento.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Equipamento_ID: m.equipamento, Operador_N_Mec: m.operador || '',
      Contador: N.num(m.contador) == null ? '' : N.num(m.contador), Horas_Trabalhadas: N.num(m.horas) == null ? '' : N.num(m.horas),
      Horas_Paradas: N.num(m.paradas) == null ? '' : N.num(m.paradas), Horas_Avaria: N.num(m.avaria) == null ? '' : N.num(m.avaria) }));
    meds.forEach(m => med(r, ev, m.parametro, N.num(m.valor), { Especie_ID: m.especie || '' }));
    if (oc) r.tabelas.Ocorrencia.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID,
      Equipamento_ID: oc.equipamento || (maqs[0] || {}).equipamento || '', Ocorrencia_Tipo_ID: oc.tipo || 'OUTRA', Descricao: String(oc.descricao).trim(),
      Duracao_h: N.num(oc.horas) == null ? '' : N.num(oc.horas) });
    estE.forEach(x => r.tabelas.Equipamento_Estado.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Equipamento_ID: x.equipamento, Atributo: 'Estado', Valor: x.valor }));
    estA.forEach(x => r.tabelas.Arvore_Estado.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Arvore_ID: x.arvore, Atributo: x.atributo, Valor: String(x.valor).trim() }));
    pessoas.forEach(n => r.tabelas.Evento_Colaborador.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, N_Mec: Number(n) || n }));
    // D203: a linha Evento_Foto diz onde o importador grava a fotografia (pasta do mês do evento; nome = código do evento e ordem);
    // os dados vão no próprio registo (r.fotos) e saem do aparelho quando a BD confirma o registo
    fotos.forEach((x, i) => {
      const fic = `Fotos/${f.data.slice(0, 4)}/${f.data.slice(5, 7)}/${ev.Evento_Codigo}_${i + 1}.jpg`;
      r.tabelas.Evento_Foto.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Ordem: i + 1, Ficheiro: fic });
      (r.fotos = r.fotos || []).push({ ficheiro: fic, dados: x });
    });
    return guardar(r);
  };
  N.MAX_FOTOS = 4;
  N.MAX_FOTO_B64 = 2000000;   // ~1,5 MB por fotografia (a app reduz-as para ~200 kB)
  // D201: alerta que não impede: há trabalhadores sem nome
  N.alertaPessoas = function (nTrab, nPessoas) {
    const n = N.num(nTrab);
    return nPessoas && n != null && n > nPessoas ? `${n - nPessoas} trabalhador(es) sem nome: ${n} no total, ${nPessoas} escolhido(s) na lista. Pode guardar assim.` : '';
  };

  // ---------------------------------------------------------------- enxertia do cacau (D160): garfos comprados e enxertia
  // Garfos (ramos) comprados: entram com Batch próprio (fornecedor, variedade e guia ou fatura). É a «copa» da muda enxertada.
  N.garfos = function (f) {
    const it = I.item[f.item || 'GAR-001'], q = N.num(f.qtd);
    exigir(it && it.Item_Tipo_ID === 'GAR', 'Os garfos não estão na biblioteca: atualizar as listas.');
    exigir(q > 0, 'Faltam os garfos recebidos.');
    exigir(I.vari[f.variedade] && I.vari[f.variedade].Especie_ID === it.Especie_ID, 'Falta a variedade dos garfos (clone), da mesma espécie.');
    exigir(String(f.fornecedor || '').trim(), 'Falta o fornecedor dos garfos.');
    exigir(I.docTipo[f.doc_tipo] && String(f.doc_numero || '').trim(), 'Falta o tipo e o número da guia ou da fatura.');
    exigir(I.lote[f.lote] && ['ARM', 'CFS', 'DEP', 'VIV'].includes(I.lote[f.lote].Lote_Tipo_ID), 'Os garfos recebem-se num armazém, cofre, depósito ou viveiro.');
    documentoLivre(f.doc_tipo, f.doc_numero);
    const r = novoRegisto('garfos', `Garfos recebidos · ${N.fmt(q, 3)} ${it.Unidade_ID} de ${it.Nome} · ${f.doc_tipo} ${String(f.doc_numero).trim()}`);
    const d = { Documento_GUID: N.uuid(), Documento_Tipo_ID: f.doc_tipo, Numero: String(f.doc_numero).trim(), Data: f.doc_data || f.data, Estado: 'Recebido', Finalidade: 'Interno',
      Origem_Texto: String(f.fornecedor).trim(), Lote_Destino_ID: f.lote, Recebido_Por: S.cfg.n_mec || '', Recebido_Em: f.data, Observacao: f.obs || '',
      Criado_Em: N.agora(), Criado_Por: S.cfg.n_mec || '', Dispositivo_ID: tablet() };
    r.tabelas.Documento.push(d);
    const ev = evento(r, { Data: f.data, Atividade_ID: 'LOG-01', Lote_ID: f.lote, Quantidade_Executada: q, Unidade_ID: it.Unidade_ID, Documento_Ref: `${f.doc_tipo} ${d.Numero}`,
      Documento_GUID: d.Documento_GUID, Observacao: f.obs || '' });
    const b = batch(r, ev, { Item_ID: it.Item_ID, Variedade_ID: f.variedade, Lote_Origem_ID: '', Fornecedor: String(f.fornecedor).trim() });
    mov(r, ev, 'RECECAO', it.Item_ID, f.lote, q, { Batch_GUID: b.Batch_GUID });
    r.tabelas.Documento_Linha.push({ Linha_GUID: N.uuid(), Documento_GUID: d.Documento_GUID, N_Linha: 1, Item_ID: it.Item_ID, Descricao: it.Nome, Batch_GUID: b.Batch_GUID,
      Quantidade: q, Unidade_ID: it.Unidade_ID, Quantidade_Recebida: q });
    r.codigo = b.Batch_Codigo;
    return guardar(r);
  };
  // ---------------------------------------------------------------- receber material e ferramentas (D245)
  // Tudo o que chega ao armazém (Cabinda ou Tchiela): compra no SAP, guia interna (guia de saída do departamento fornecedor) ou compra avulsa.
  // 1 receção = 1 evento LOG-01 com uma linha por artigo; com documento, 1 Documento com as mesmas linhas. O artigo que ainda não tem
  // código entra como «<tipo>-999 sem código», com a descrição, a unidade e o código SAP na observação do movimento; o escritório dá-lhe
  // o código certo (ferramentas/codificar_artigos.py) e a regra N49 avisa enquanto houver entradas por codificar.
  N.TIPOS_MATERIAL = ['FJ', 'FO', 'MAT-INP', 'MAT-DEF', 'MAT-PRO', 'MAT-EST', 'MAT-IRR', 'MAT-SEG', 'MAT-PEC'];
  N.ORIGENS_MATERIAL = {
    sap: { nome: 'Compra no SAP', mov: 'COMPRA', docs: ['GS', 'FAT'], obrig: true, quem: 'Fornecedor' },
    interna: { nome: 'Guia interna (guia de saída de outro departamento)', mov: 'RECECAO', docs: ['GS'], obrig: true, quem: 'Departamento que enviou' },
    avulsa: { nome: 'Compra avulsa', mov: 'COMPRA', docs: ['FAT'], obrig: false, quem: 'Onde se comprou (loja, vendedor)' } };
  N.semCodigo = id => /-999$/.test(String(id || '')) && N.TIPOS_MATERIAL.includes((I.item[id] || {}).Item_Tipo_ID);
  N.artigosMaterial = () => Object.values(I.item).filter(i => N.TIPOS_MATERIAL.includes(i.Item_Tipo_ID) && i.Ativo !== 'N')
    .sort((a, b) => (N.TIPOS_MATERIAL.indexOf(a.Item_Tipo_ID) - N.TIPOS_MATERIAL.indexOf(b.Item_Tipo_ID)) || (N.semCodigo(b.Item_ID) - N.semCodigo(a.Item_ID))
      || String(a.Nome).localeCompare(String(b.Nome), 'pt'));   // por tipo; em cada tipo, o «sem código» primeiro
  N.textoSemCodigo = (descricao, unidade, sap) => [`Sem código: ${String(descricao).trim()}`, unidade, sap ? `SAP ${String(sap).trim()}` : ''].filter(Boolean).join(' · ');
  function linhasMaterial(f) {
    const unids = new Set((S.dados.tabelas.Unidade_Medida || []).map(u => u.Unidade_ID));
    return (f.linhas || []).filter(l => l.item || N.num(l.qtd) || String(l.descricao || '').trim()).map((l, i) => {
      const it = I.item[l.item], n = i + 1, q = N.num(l.qtd), qd = N.num(l.qtd_doc);
      exigir(it && N.TIPOS_MATERIAL.includes(it.Item_Tipo_ID), `Linha ${n}: falta escolher o artigo (ou o «sem código» do tipo).`);
      exigir(q > 0, `Linha ${n}: falta a quantidade recebida de ${it.Nome}.`);
      exigir(qd == null || qd > 0, `Linha ${n}: a quantidade da guia tem de ser maior do que zero (ou ficar vazia).`);
      const sc = N.semCodigo(it.Item_ID), un = sc ? (l.unidade || 'un') : it.Unidade_ID, desc = String(l.descricao || '').trim(), sap = String(l.sap || '').trim();
      exigir(!sc || desc, `Linha ${n}: escrever o que é o artigo sem código (como vem na guia).`);
      exigir(unids.has(un), `Linha ${n}: unidade desconhecida (${un}).`);
      return { it, q, qd, sc, un, desc, sap };
    });
  }
  // D192: a quantidade recebida diferente da da guia grava-se; o ecrã mostra o alerta antes
  N.alertaMaterial = function (f) {
    let ls; try { ls = linhasMaterial(f); } catch (e) { return ''; }
    const dif = ls.filter(l => l.qd != null && Math.abs(l.qd - l.q) > EPS).map(l => `${l.sc ? l.desc : l.it.Nome}: guia ${N.fmt(l.qd, 3)}, chegou ${N.fmt(l.q, 3)} ${l.un}`);
    return dif.length ? `A quantidade recebida não é a da guia (${dif.join('; ')}).` : '';
  };
  // ---------------------------------------------------------------- pedir material (D246)
  // 1 pedido = 1 Documento PM (número da app, MML-PM-Tnn-nnnn) + 1 evento LOG-06, sem movimentos (nada mexe no stock). Cada linha: artigo da
  // lista ou só a descrição; referência e marca na observação da linha; a máquina ou o uso na observação do documento («Para: …»).
  // A sincronização põe-no na Entrada do quadro das requisições; o Luís escolhe o caminho (seguimento_terreno.py).
  N.pedirMaterial = function (f) {
    exigir(I.lote[f.lote], 'Falta o local onde o material é preciso.');
    const unids = new Set((S.dados.tabelas.Unidade_Medida || []).map(u => u.Unidade_ID));
    const ls = (f.linhas || []).filter(l => l.item || N.num(l.qtd) || String(l.descricao || '').trim()).map((l, i) => {
      const it = l.item ? I.item[l.item] : null, n = i + 1, q = N.num(l.qtd), desc = String(l.descricao || '').trim();
      exigir(!l.item || it, `Linha ${n}: artigo desconhecido.`);
      exigir(it && !N.semCodigo(it.Item_ID) || desc, `Linha ${n}: escrever o que é preciso.`);
      exigir(q > 0, `Linha ${n}: falta a quantidade.`);
      const un = it && !N.semCodigo(it.Item_ID) ? it.Unidade_ID : (l.unidade || 'un');
      exigir(unids.has(un), `Linha ${n}: unidade desconhecida (${un}).`);
      const ref = String(l.referencia || '').trim(), marca = String(l.marca || '').trim();
      return { it, q, un, desc: desc || it.Nome, obs: [ref ? `Ref.: ${ref}` : '', marca ? `Marca: ${marca}` : ''].filter(Boolean).join(' · ') };
    });
    exigir(ls.length, 'Falta pelo menos um artigo com a quantidade.');
    exigir(!f.equip || I.equip[f.equip], 'Máquina desconhecida.');
    const uso = String(f.uso || '').trim(), para = [f.equip ? N.nomeEquip(f.equip) : '', uso].filter(Boolean).join(' · ');
    // editar: mantém o número do pedido (só um número deste aparelho, com o prefixo do PM)
    const pre = (I.docTipo.PM || {}).Prefixo_Numero || 'MML-PM-', ant = String(f.numero || '').trim().toUpperCase();
    const num = ant && ant.startsWith(pre.toUpperCase()) && new RegExp('-' + tablet() + '-\\d{4}$').test(ant) ? ant : N.proximoDocumento('PM');
    documentoLivre('PM', num);
    const r = novoRegisto('pedido_material', `Pedido de material ${num} · ${ls.length} artigo(s) · ${f.lote}`);
    const d = { Documento_GUID: N.uuid(), Documento_Tipo_ID: 'PM', Numero: num, Data: f.data, Estado: 'Pedido', Finalidade: 'Interno',
      Lote_Destino_ID: f.lote, Observacao: para ? `Para: ${para}` : '', Criado_Em: N.agora(), Criado_Por: S.cfg.n_mec || '', Dispositivo_ID: tablet() };
    r.tabelas.Documento.push(d);
    const ev = evento(r, { Data: f.data, Atividade_ID: 'LOG-06', Lote_ID: f.lote, Documento_Ref: `PM ${num}`, Documento_GUID: d.Documento_GUID,
      Observacao: [para ? `Para: ${para}` : '', f.obs].filter(Boolean).join('. ') });
    if (f.equip) r.tabelas.Evento_Equipamento.push({ Linha_GUID: N.uuid(), Evento_GUID: ev.Evento_GUID, Equipamento_ID: f.equip });
    ls.forEach((l, i) => r.tabelas.Documento_Linha.push({ Linha_GUID: N.uuid(), Documento_GUID: d.Documento_GUID, N_Linha: i + 1, Item_ID: l.it && !N.semCodigo(l.it.Item_ID) ? l.it.Item_ID : '',
      Descricao: l.desc, Batch_GUID: '', Quantidade: l.q, Unidade_ID: l.un, Quantidade_Recebida: '', Observacao: l.obs }));
    usarDocumento('PM', num);
    r.codigo = num;
    return guardar(r);
  };
  // ---------------------------------------------------------------- problemas e pedidos em aberto (D246)
  // A lista vem do seguimento (S.dados.seguimento, copiado pela sincronização). Uma mudança = 1 evento GES-04: Documento_Ref «AV-… L1,2»,
  // Observacao «Estado: <visto> → <novo>. <comentário>» (ou só o comentário). A sincronização só a aplica se o estado ainda for o que se viu.
  N.seguimento = () => S.dados.seguimento || {};
  // D279: reincidência. Ao reportar (MNT-04) ou reparar (MNT-02), se a máquina teve uma avaria resolvida há 30 dias ou menos, a app pergunta se é a
  // mesma que voltou. A resposta vai no Documento_Ref do evento (sem mudar o esquema); sem resposta, a sincronização sugere-a sozinha
  // (reincidencia() do seguimento_terreno.py, com as mesmas regras). Nunca impede de gravar; quem reabre é o escritório.
  N.DIAS_REINCIDENCIA = 30;
  N.SEM_REINCIDENCIA = 'Sem reincidência';
  N.refReincidencia = r => !r ? '' : r === 'NAO' ? N.SEM_REINCIDENCIA : `Reincidência de ${r}`;
  const so = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  function daMaquina(eq, objeto) {   // pelo código ou pela matrícula, se não for um marcador «(…)» nem estiver repetida no cadastro (D250)
    const e = I.equip[eq], txt = String(objeto || '');
    if (!e) return false;
    if (new RegExp(`(^|[^A-Z0-9-])${eq}(?![0-9])`).test(txt)) return true;
    const m = String(e.Matricula || ''), c = so(m);
    if (m.startsWith('(') || c.length < 4 || Object.values(I.equip).some(x => x !== e && so(x.Matricula) === c)) return false;
    return new RegExp(`(^|[^A-Za-z0-9])${c.split('').join('[\\s./-]*')}(?![A-Za-z0-9])`, 'i').test(txt);
  }
  N.avariasRecentes = function (eq, data) {   // [{ ref: 'AV-… L1', fechada, descricao }], a mais recente primeiro
    const ls = eq ? (N.seguimento().avarias || []).filter(l => daMaquina(eq, l.objeto)) : [], fechados = (N.seguimento().fechados || {}).AV || [];
    if (ls.some(l => !fechados.includes(l.estado))) return [];   // já há uma em aberto: o registo novo junta-se a essa
    const dias = l => Math.round((Date.parse(data || N.hoje()) - Date.parse(String(l.mudou_em).slice(0, 10))) / 864e5);
    return ls.filter(l => l.estado === 'Resolvido' && l.mudou_em && dias(l) >= 0 && dias(l) <= N.DIAS_REINCIDENCIA)
      .sort((a, b) => String(b.mudou_em).localeCompare(String(a.mudou_em)) || String(b.id).localeCompare(String(a.id)))
      .map(l => ({ ref: `${l.id} L${l.linha}`, fechada: String(l.mudou_em).slice(0, 10), descricao: l.descricao || '' }));
  };
  N.mudarSeguimento = function (f) {
    const seg = N.seguimento(), k = String(f.id || '').slice(0, 2), lista = k === 'AV' ? seg.avarias : seg.requisicoes;
    const linhas = (lista || []).filter(l => l.id === f.id && (f.linhas || []).includes(String(l.linha)));
    exigir(linhas.length, 'Escolher pelo menos uma linha.');
    const vistos = [...new Set(linhas.map(l => l.estado))];
    exigir(vistos.length === 1, 'As linhas escolhidas não estão no mesmo estado: mudar uma de cada vez.');
    const visto = vistos[0], novo = String(f.novo || ''), com = String(f.comentario || '').trim();
    exigir(novo || com, 'Escolher o estado novo ou escrever um comentário.');
    exigir(!novo || ((seg.da_app || {})[k] || []).includes(novo), 'Esse estado muda-se no escritório.');
    exigir(!novo || novo !== visto, `Já está «${visto}».`);
    exigir(novo !== 'Anulada' || com, 'Para anular, escrever o motivo no comentário.');
    const lote = I.lote[f.lote] ? f.lote : (k === 'AV' ? 'OFI-002' : 'ARM-001');
    const ref = `${f.id} L${linhas.map(l => l.linha).join(',')}`;
    const r = novoRegisto('seguimento', `${f.id}: ${novo ? `${visto} → ${novo}` : 'comentário'}`);
    const ev = evento(r, { Data: N.hoje(), Atividade_ID: 'GES-04', Lote_ID: lote, Documento_Ref: ref,
      Observacao: novo ? `Estado: ${visto} → ${novo}. ${com}`.trim() : com });
    r.codigo = ev.Evento_Codigo; r.seg_k = k;   // seg_k: o ecrã a que se volta (D248)
    return guardar(r);
  };
  // D246: o n.º do pedido que a receção refere: NE do SAP (só algarismos) ou FP da requisição (FP_0038), para a sincronização propor «Entregue»
  N.refPedido = v => { const s = String(v || '').trim(), fp = s.match(/^FP[\s_-]*0*(\d{1,4})$/i); return !s ? '' : fp ? `FP_${pad(Number(fp[1]), 4)}` : /^\d+$/.test(s) ? `NE ${s}` : s; };
  N.receberMaterial = function (f) {
    const o = N.ORIGENS_MATERIAL[f.origem];
    exigir(I.lote[f.armazem] && I.lote[f.armazem].Lote_Tipo_ID === 'ARM', 'Falta o armazém onde o material chegou.');
    exigir(o, 'Falta a origem: compra no SAP, guia interna ou compra avulsa.');
    const quem = String(f.fornecedor || '').trim(), dn = String(f.doc_numero || '').trim(), ne = N.refPedido(f.ne);
    exigir(quem, `Falta: ${o.quem.toLowerCase()}.`);
    exigir(!o.obrig || dn, f.origem === 'interna' ? 'Falta o número da guia.' : 'Falta o número da guia ou da fatura.');
    exigir(!dn || o.docs.includes(f.doc_tipo), 'Falta o tipo do documento.');
    if (dn) documentoLivre(f.doc_tipo, dn);
    const ls = linhasMaterial(f);
    exigir(ls.length, 'Falta pelo menos um artigo com a quantidade recebida.');
    const nSc = ls.filter(l => l.sc).length;
    const r = novoRegisto('material', `Material recebido em ${f.armazem} · ${ls.length} artigo(s)${nSc ? ` (${nSc} sem código)` : ''} · ${dn ? `${f.doc_tipo} ${dn}` : o.nome}`);
    const obsEv = [`Origem: ${o.nome}: ${quem}`, ne, f.obs].filter(Boolean).join('. ');
    let d = null;
    if (dn) {
      d = { Documento_GUID: N.uuid(), Documento_Tipo_ID: f.doc_tipo, Numero: dn, Data: f.doc_data || f.data, Estado: 'Recebido', Finalidade: 'Interno',
        Origem_Texto: quem, Entidade: o.mov === 'COMPRA' ? quem : '', Lote_Destino_ID: f.armazem, Recebido_Por: S.cfg.n_mec || '', Recebido_Em: f.data,
        Observacao: [ne, f.obs].filter(Boolean).join('. '), Criado_Em: N.agora(), Criado_Por: S.cfg.n_mec || '', Dispositivo_ID: tablet() };
      r.tabelas.Documento.push(d);
    }
    const ev = evento(r, { Data: f.data, Atividade_ID: 'LOG-01', Lote_ID: f.armazem, Documento_Ref: d ? `${f.doc_tipo} ${dn}` : '', Documento_GUID: d ? d.Documento_GUID : '',
      Observacao: obsEv });
    ls.forEach((l, i) => {
      const obs = l.sc ? N.textoSemCodigo(l.desc, l.un, l.sap) : (l.sap ? `SAP ${l.sap}` : '');
      mov(r, ev, o.mov, l.it.Item_ID, f.armazem, l.q, { Unidade_ID: l.un, Observacao: obs });
      if (d) r.tabelas.Documento_Linha.push({ Linha_GUID: N.uuid(), Documento_GUID: d.Documento_GUID, N_Linha: i + 1, Item_ID: l.it.Item_ID,
        Descricao: l.sc ? l.desc : l.it.Nome, Batch_GUID: '', Quantidade: l.qd != null ? l.qd : l.q, Unidade_ID: l.un, Quantidade_Recebida: l.q, Observacao: obs });
    });
    if (d) usarDocumento(f.doc_tipo, dn);
    r.codigo = ev.Evento_Codigo;
    return guardar(r);
  };

  // Enxertia (VIV-06): consome mudas porta-enxerto (a raiz) e garfos (a copa) e produz um Batch novo de mudas enxertadas, com a variedade do garfo.
  // As duas origens ficam ligadas pelos pais do Batch (genealogia): porta-enxerto -> sementes -> árvore-mãe; garfo -> fornecedor e variedade.
  // D239: tipos de porta-enxerto em stock (mudas não enxertadas da espécie): [{ v: Variedade_ID ('' = genérico), nome, qtd }], o genérico no fim
  N.tiposPortaEnxerto = function (especie) {
    const bat = N.batches(), soma = new Map();
    N.saldos().filter(s => s.Batch_GUID).forEach(s => {
      const it = I.item[s.Item_ID] || {};
      if (it.Item_Tipo_ID !== 'MUD' || /enxertad/i.test(it.Nome || '') || (especie && it.Especie_ID !== especie)) return;
      const v = (bat[s.Batch_GUID] || {}).Variedade_ID || '';
      soma.set(v, (soma.get(v) || 0) + s.Qtd);
    });
    return [...soma].map(([v, q]) => ({ v, nome: N.nomeVariedade(v) || 'Genérico (tipo desconhecido)', qtd: r3(q) }))
      .sort((a, b) => (a.v === '') - (b.v === '') || a.nome.localeCompare(b.nome, 'pt'));
  };
  N.enxertia = function (f) {
    const bat = N.batches(), bp = bat[f.porta_batch], bg = bat[f.garfo_batch], n = N.num(f.enxertados), gu = N.num(f.garfos_usados), gp = N.num(f.garfos_perdidos) || 0;
    exigir(I.ativ['VIV-06'], 'A atividade de enxertia não está na biblioteca: atualizar as listas.');
    exigir(I.lote[f.lote] && ['VIV', 'EST'].includes(I.lote[f.lote].Lote_Tipo_ID), 'A enxertia faz-se numa estufa ou num viveiro.');
    exigir(bp && (I.item[bp.Item_ID] || {}).Item_Tipo_ID === 'MUD', 'Falta escolher as mudas que servem de porta-enxerto.');
    exigir(bg && (I.item[bg.Item_ID] || {}).Item_Tipo_ID === 'GAR', 'Falta escolher os garfos.');
    exigir(n > 0, 'Falta o número de plantas enxertadas.');
    exigir(gu > 0, 'Falta o número de garfos usados.');
    exigir(bg.Variedade_ID, 'Os garfos escolhidos não têm variedade.');
    const esp = I.item[bp.Item_ID].Especie_ID;
    exigir(esp && esp === I.item[bg.Item_ID].Especie_ID, 'O garfo e o porta-enxerto têm de ser da mesma espécie.');
    const saida = Object.values(I.item).find(i => i.Item_Tipo_ID === 'MUD' && i.Especie_ID === esp && /enxertad/i.test(i.Nome) && N.sim(i.Ativo == null ? 'S' : i.Ativo));
    exigir(saida, 'Falta na biblioteca o item das mudas enxertadas desta espécie.');
    const r = novoRegisto('enxertia', `Enxertia · ${N.fmt(n, 3)} plantas ${I.vari[bg.Variedade_ID].Nome_Oficial} em ${f.lote}`);
    const ev = evento(r, { Data: f.data, Atividade_ID: 'VIV-06', Lote_ID: f.lote, Equipa_ID: f.equipa || '', Quantidade_Executada: n, Unidade_ID: 'un',
      N_Trabalhadores: N.num(f.n_trab) || '', Observacao: f.obs || '' });
    const nb = batch(r, ev, { Item_ID: saida.Item_ID, Variedade_ID: bg.Variedade_ID, Lote_Origem_ID: '' });
    mov(r, ev, 'CONSUMO', bp.Item_ID, f.porta_lote, -n, { Batch_GUID: bp.Batch_GUID });
    mov(r, ev, 'CONSUMO', bg.Item_ID, f.garfo_lote, -gu, { Batch_GUID: bg.Batch_GUID });
    if (gp > 0) mov(r, ev, 'PERDA', bg.Item_ID, f.garfo_lote, -gp, { Batch_GUID: bg.Batch_GUID });
    mov(r, ev, 'PRODUCAO', saida.Item_ID, f.lote, n, { Batch_GUID: nb.Batch_GUID });
    r.codigo = nb.Batch_Codigo;
    return guardar(r);
  };

  // Inventário de mudas (VIV-03, correção de stock): põe no stock as mudas que já existem (porta-enxerto ou já enxertadas), com Batch e, se se souber, a variedade.
  // A origem das que já existiam não é conhecida: o Batch fica sem pais e marcado como estimado quando a contagem é aproximada.
  N.mudasInventario = function (f) {
    const it = I.item[f.item], q = N.num(f.qtd);
    exigir(it && it.Item_Tipo_ID === 'MUD', 'Falta escolher as mudas.');
    exigir(q > 0, 'Falta o número de mudas contadas.');
    exigir(I.lote[f.lote] && ['VIV', 'EST'].includes(I.lote[f.lote].Lote_Tipo_ID), 'As mudas contam-se numa estufa ou num viveiro.');
    exigir(!f.variedade || (I.vari[f.variedade] && I.vari[f.variedade].Especie_ID === it.Especie_ID), 'A variedade não é da espécie destas mudas.');
    const r = novoRegisto('inventario_mudas', `Inventário de mudas · ${N.fmt(q, 3)} ${it.Nome} em ${f.lote}`);
    const ev = evento(r, { Data: f.data, Atividade_ID: 'VIV-03', Lote_ID: f.lote, Quantidade_Executada: q, Unidade_ID: 'un', Observacao: f.obs || 'Contagem inicial (origem anterior ao sistema)' });
    const b = batch(r, ev, { Item_ID: it.Item_ID, Variedade_ID: f.variedade || '', Lote_Origem_ID: '', Estimado: f.estimado ? 'S' : 'N' });
    mov(r, ev, 'CORRECAO', it.Item_ID, f.lote, q, { Batch_GUID: b.Batch_GUID });
    r.codigo = b.Batch_Codigo;
    return guardar(r);
  };

  // Contagem de stock (LOG-04, D165): regista-se o que se contou (o facto); a app grava a diferença para o que o sistema tem (CORRECAO, + ou −).
  // Sem diferença fica só o evento: prova de que se contou. Num item rastreado conta-se um lote de produção de cada vez;
  // «encontrado sem registo» (f.batch = '__novo') cria um Batch novo, sem pais (origem desconhecida), como no inventário de mudas.
  N.contagem = function (f) {
    const it = I.item[f.item], cont = N.num(f.contado);
    exigir(it, 'Falta escolher o material ou produto.');
    exigir(I.perm.has(`LOG-04|CORRECAO|${it.Item_Tipo_ID}`), `${it.Nome} não se conta no inventário.`);
    exigir(cont != null && cont >= 0, 'Falta a quantidade contada.');
    const rast = N.sim((I.itemTipo[it.Item_Tipo_ID] || {}).Rastreado_por_Batch), novo = f.batch === '__novo';
    exigir(!rast || f.batch, 'Escolher o lote de produção que se contou (ou «encontrado sem registo»).');
    exigir(!novo || cont > 0, 'Um lote encontrado sem registo tem de ter quantidade.');
    const sist = novo ? 0 : N.saldo(it.Item_ID, f.lote, rast ? f.batch : ''), dif = r3(cont - sist), un = it.Unidade_ID || '';
    const r = novoRegisto('contagem', `Contagem · ${it.Nome} em ${f.lote}: ${N.fmt(cont, 3)} ${un} (${Math.abs(dif) > EPS ? (dif > 0 ? '+' : '') + N.fmt(dif, 3) : 'certo'})`);
    const ev = evento(r, { Data: f.data, Atividade_ID: 'LOG-04', Lote_ID: f.lote, Quantidade_Executada: cont, Unidade_ID: un,
      Observacao: [`Contado ${N.fmt(cont, 3)} ${un}; no sistema ${N.fmt(sist, 3)} ${un}`, f.obs].filter(Boolean).join('. ') });
    if (Math.abs(dif) > EPS) {
      const bg = !rast ? '' : novo ? batch(r, ev, { Item_ID: it.Item_ID, Lote_Origem_ID: '', Estimado: f.estimado ? 'S' : 'N' }).Batch_GUID : f.batch;
      mov(r, ev, 'CORRECAO', it.Item_ID, f.lote, dif, { Batch_GUID: bg });
    }
    if (r.tabelas.Batch.length) r.codigo = r.tabelas.Batch[0].Batch_Codigo;
    return guardar(r);
  };

  // ---------------------------------------------------------------- mudas (D214, S4 da D212): cofre → semear → carregar → plantar; contar e morreram
  // Tudo o que se semeia ou planta entra primeiro no cofre de sementes (CFS), também os rizomas das ações sociais (Luís, 2026-12-05).
  // Entrada no cofre (LOG-01): compra (COMPRA, com guia ou fatura) ou oferta / ação social (RECECAO, documento opcional); cada entrada é um lote (Batch)
  // com a origem no Fornecedor (N23). As sementes das nossas árvores entram por N.sementesArvore (S9).
  N.ORIGENS_COFRE = ['Compra', 'Oferta', 'Ação social'];
  N.entradaCofre = function (f) {
    const it = I.item[f.item], q = N.num(f.qtd), quem = String(f.fornecedor || '').trim(), compra = f.origem === 'Compra';
    exigir(it && it.Item_Tipo_ID === 'SEM', 'Falta escolher as sementes (ou rizomas).');
    exigir(q > 0, 'Falta a quantidade recebida.');
    exigir(I.lote[f.lote] && I.lote[f.lote].Lote_Tipo_ID === 'CFS', 'As sementes e os rizomas entram num cofre de sementes.');
    exigir(N.ORIGENS_COFRE.includes(f.origem), 'Falta a origem: compra, oferta ou ação social.');
    exigir(quem, compra ? 'Falta o fornecedor.' : 'Falta quem deu (pessoa, comunidade ou entidade).');
    const dn = String(f.doc_numero || '').trim();
    exigir(!compra || (I.docTipo[f.doc_tipo] && dn), 'Uma compra precisa do tipo e do número da guia ou da fatura.');
    exigir(!dn || I.docTipo[f.doc_tipo], 'Falta o tipo do documento.');
    if (dn) documentoLivre(f.doc_tipo, dn);
    const r = novoRegisto('entrada_cofre', `Entrada no cofre · ${N.fmt(q, 3)} ${it.Unidade_ID} de ${it.Nome} · ${f.origem}`);
    let d = null;
    if (dn) {
      d = { Documento_GUID: N.uuid(), Documento_Tipo_ID: f.doc_tipo, Numero: dn, Data: f.data, Estado: 'Recebido', Finalidade: 'Interno',
        Origem_Texto: quem, Lote_Destino_ID: f.lote, Recebido_Por: S.cfg.n_mec || '', Recebido_Em: f.data, Observacao: f.obs || '',
        Criado_Em: N.agora(), Criado_Por: S.cfg.n_mec || '', Dispositivo_ID: tablet() };
      r.tabelas.Documento.push(d);
    }
    const ev = evento(r, { Data: f.data, Atividade_ID: 'LOG-01', Lote_ID: f.lote, Quantidade_Executada: q, Unidade_ID: it.Unidade_ID,
      Documento_Ref: d ? `${f.doc_tipo} ${dn}` : '', Documento_GUID: d ? d.Documento_GUID : '', Observacao: [`Origem: ${f.origem}`, f.obs].filter(Boolean).join('. ') });
    const b = batch(r, ev, { Item_ID: it.Item_ID, Lote_Origem_ID: '', Fornecedor: `${f.origem}: ${quem}` });
    mov(r, ev, compra ? 'COMPRA' : 'RECECAO', it.Item_ID, f.lote, q, { Batch_GUID: b.Batch_GUID });
    if (d) r.tabelas.Documento_Linha.push({ Linha_GUID: N.uuid(), Documento_GUID: d.Documento_GUID, N_Linha: 1, Item_ID: it.Item_ID, Descricao: it.Nome, Batch_GUID: b.Batch_GUID,
      Quantidade: q, Unidade_ID: it.Unidade_ID, Quantidade_Recebida: q });
    r.codigo = b.Batch_Codigo;
    return guardar(r);
  };
  // Sementes das nossas árvores (S9, D221; D215 (5)): os frutos de 1 árvore-mãe = 1 lote de sementes (Batch, Arvore_Origem_ID). No laboratório regista-se
  // cada fruto (Medicao FRU_N_SEMENTES com Amostra_N = n.º do fruto e, se pesado, FRU_PESO) e as sementes entram no cofre (VIV-04, PRODUCAO). As sementes
  // que não servem (rejeitadas) são PERDA no mesmo registo; a quantidade no cofre = soma das sementes − rejeitadas.
  N.COFRE_SEMENTES = 'CFS-002';   // Cofre de Sementes Tchiela (D215 (5))
  N.sementesDaArvore = function (arvore) {   // sementes da espécie da árvore (ex.: cacau → SEM-005)
    const a = I.arvore[arvore], esp = a && a.Especie_ID;
    return Object.values(I.item).filter(i => i.Item_Tipo_ID === 'SEM' && esp && i.Especie_ID === esp && N.sim(i.Ativo == null ? 'S' : i.Ativo));
  };
  N.sementesArvore = function (f) {
    const a = I.arvore[f.arvore];
    exigir(a, 'Falta escolher a árvore-mãe.');
    const it = I.item[f.item] || (N.sementesDaArvore(f.arvore).length === 1 ? N.sementesDaArvore(f.arvore)[0] : null);
    exigir(it && it.Item_Tipo_ID === 'SEM', 'Falta escolher as sementes (não há sementes da espécie desta árvore na biblioteca).');
    exigir(I.lote[f.lote] && I.lote[f.lote].Lote_Tipo_ID === 'CFS', 'As sementes entram num cofre de sementes.');
    const frutos = (f.frutos || []).map((x, i) => ({ n: i + 1, sem: N.num(x.sementes), peso: N.num(x.peso) })).filter(x => x.sem != null || x.peso != null);
    exigir(frutos.length, 'Falta pelo menos um fruto com o n.º de sementes.');
    frutos.forEach(x => exigir(x.sem != null && x.sem >= 0 && Number.isInteger(x.sem), `Fruto ${x.n}: falta o n.º de sementes (número inteiro).`));
    const total = frutos.reduce((s, x) => s + x.sem, 0), rej = N.num(f.rejeitadas) || 0;
    exigir(rej >= 0 && rej <= total, 'As sementes rejeitadas não podem ser mais do que as contadas.');
    exigir(total - rej > 0, 'Não fica nenhuma semente para o cofre.');
    const cod = String(f.etiqueta_lab || '').trim();
    exigir(!cod || !Object.values(N.batches()).some(b => b.Codigo_Externo === cod), `O código ${cod} já foi usado noutro lote de sementes.`);
    const r = novoRegisto('sementes_arvore', `Sementes da árvore ${a.Arvore_ID}${a.Codigo_Etiqueta ? ' (' + a.Codigo_Etiqueta + ')' : ''} · ${frutos.length} fruto(s) · ${N.fmt(total - rej)} sementes para o cofre`);
    const ev = evento(r, { Data: f.data, Atividade_ID: 'VIV-04', Lote_ID: f.lote, Quantidade_Executada: total - rej, Unidade_ID: it.Unidade_ID,
      Documento_Ref: cod, Observacao: [`Árvore-mãe ${a.Arvore_ID} (${a.Lote_ID})`, f.colheita ? `colhida a ${f.colheita}` : '', f.obs].filter(Boolean).join('. ') });
    const b = batch(r, ev, { Item_ID: it.Item_ID, Variedade_ID: a.Variedade_ID || '', Lote_Origem_ID: a.Lote_ID || '', Arvore_Origem_ID: a.Arvore_ID, Codigo_Externo: cod });   // D239: o tipo da árvore-mãe
    mov(r, ev, 'PRODUCAO', it.Item_ID, f.lote, total, { Batch_GUID: b.Batch_GUID });
    if (rej > 0) mov(r, ev, 'PERDA', it.Item_ID, f.lote, -rej, { Batch_GUID: b.Batch_GUID, Observacao: 'Rejeitadas no laboratório' }, true);
    frutos.forEach(x => {
      med(r, ev, 'FRU_N_SEMENTES', x.sem, { Batch_GUID: b.Batch_GUID, Arvore_ID: a.Arvore_ID, Amostra_N: x.n });
      if (x.peso > 0) med(r, ev, 'FRU_PESO', x.peso, { Batch_GUID: b.Batch_GUID, Arvore_ID: a.Arvore_ID, Amostra_N: x.n });
    });
    r.codigo = b.Batch_Codigo;
    return guardar(r);
  };
  const ehMuda = item => (I.item[item] || {}).Item_Tipo_ID === 'MUD';
  N.stockMudas = () => N.saldos().filter(s => ehMuda(s.Item_ID) && s.Batch_GUID);
  // guias por receber que levam mudas (para receber de uma vez no ecrã Plantar)
  N.guiasDeMudas = () => N.guiasAbertas().filter(d => (d.linhas || []).some(l => ehMuda(l.Item_ID)));
  // «Chegou tudo»: recebe a guia com as quantidades expedidas (a conferência linha a linha continua em «Receber guia»)
  N.receberTudo = function (documento, data, hora) {
    const d = N.guiasAbertas().find(x => x.Documento_GUID === documento);
    exigir(d, 'A guia já não está por receber.');
    return N.receberGuia({ documento, data: data || N.hoje(), hora_chegada: hora || '', obs: 'Chegou tudo (Mudas › Plantar)',
      recebido: Object.fromEntries((d.linhas || []).map(l => [l.Linha_GUID, l.Quantidade])) });
  };
  // Plantar (CAM-02): o lote do campo escolhe-se lá; as mudas saem do sítio onde estão (fazenda, estufa ou viveiro), lote de mudas a lote de mudas.
  // Não se planta mais do que o sistema tem: se houver mais mudas, conta-se primeiro (Mudas › Contar) — o validador recusa a saída sem entrada (N21).
  N.plantar = function (f) {
    const linhas = (f.linhas || []).filter(l => l.batch && N.num(l.qtd) > 0);
    exigir(linhas.length, 'Falta escolher as mudas plantadas e quantas.');
    const bat = N.batches();
    linhas.forEach(l => exigir(bat[l.batch] && ehMuda(bat[l.batch].Item_ID), 'Só se plantam mudas.'));
    const total = linhas.reduce((a, l) => a + N.num(l.qtd), 0);
    return N.atividade({ atividade: 'CAM-02', ecra_proprio: true, data: f.data, lote: f.lote, quantidade: total, n_trab: f.n_trab, pessoas: f.pessoas,
      hora_ini: f.hora_ini, hora_fim: f.hora_fim, obs: f.obs,
      movimentos: linhas.map(l => ({ tipo: 'CONSUMO', item: bat[l.batch].Item_ID, batch: l.batch, lote: l.lote_origem, qtd: l.qtd })) });
  };
  // Morreram (VIV-03 · PERDA): só mudas ainda não plantadas; depois de plantadas são árvores e acertam-se pela contagem CAM-08 (Luís, 2026-12-05)
  N.morreram = function (f) {
    const bat = N.batches(), b = bat[f.batch];
    exigir(b && ehMuda(b.Item_ID), 'Falta escolher o lote de mudas.');
    exigir(N.num(f.qtd) > 0, 'Falta quantas morreram.');
    exigir(String(f.causa || '').trim(), 'Falta a causa (ex.: seca, fungo, partiram no transporte).');
    return N.atividade({ atividade: 'VIV-03', data: f.data, lote: f.lote, quantidade: f.qtd, obs: f.obs, causa_nas_baixas: true,
      movimentos: [{ tipo: 'PERDA', item: b.Item_ID, batch: f.batch, lote: f.lote, qtd: f.qtd, obs: String(f.causa).trim() }] });
  };

  // ---------------------------------------------------------------- envio e recibo (P83, D195)
  // Cada registo passa por: por enviar (enviado = false) → ficheiro criado (enviado = data e hora; pacote = nome do ficheiro)
  // → confirmado na BD (confirmado = data das listas que o trazem). Com o ficheiro criado, o registo já não se edita nem se apaga
  // no aparelho (se o ficheiro chegar ao escritório, entrava na mesma); um ficheiro perdido volta a criar-se com os MESMOS
  // identificadores, e o importador não grava duas vezes o que já tem.
  // O recibo são as listas do escritório: depois de gravar, o importador volta a ler a BD e gera o mml_dados.json com os eventos
  // que lá estão (eventos_recentes: data ou importação nos últimos 120 dias). A confirmação fica guardada no registo.
  function naBD(r) { const evs = (r.tabelas && r.tabelas.Evento) || []; return evs.length > 0 && evs.every(e => I.recentes.has(e.Evento_GUID)); }
  N.confirmarRecibos = function () {
    const quando = String((S.dados && S.dados.gerado_em) || N.agora());
    let n = 0;
    (S.registos || []).forEach(r => {
      if (r.confirmado || !naBD(r)) return;
      if (!r.enviado) r.enviado = quando;   // já está na BD mas o aparelho dizia «por enviar» (versão antiga: «Não» depois de guardar o ficheiro)
      r.confirmado = quando; n++;
      (r.fotos || []).forEach(x => { delete x.dados; });   // D203: as fotografias já estão na BD: libertar o espaço no aparelho
    });
    return n;
  };
  N.porEnviar = () => S.registos.filter(r => !r.enviado);
  N.exportar = function (regs) {   // sem argumento: os registos por enviar; com uma lista: esses (voltar a criar um ficheiro perdido)
    regs = regs || N.porEnviar();
    exigir(regs.length, 'Não há registos por enviar.');
    return { formato: 'mml-registos/1', esquema: S.dados.esquema, app: N.VERSAO_APP, dados_de: S.dados.gerado_em, dispositivo: tablet(), aparelho: S.aparelho || '', utilizador: S.cfg.n_mec || '', exportado_em: N.agora(),
      n_registos: regs.length,
      registos: regs.map(r => ({ id: r.id, tipo: r.tipo, criado_em: r.criado_em, resumo: r.resumo, esquema: r.esquema || '', app: r.app || '', tabelas: r.tabelas, atualizar: r.atualizar, fotos: (r.fotos || []).filter(x => x.dados) })) };
  };
  // P74 e melhoria 9 (D180): rejeitados = os que o escritório pôs na lista «rejeitados» (Entrada\Rejeitados)
  N.rejeitadosDe = function () {   // id do registo -> ficheiro rejeitado (com o motivo)
    const m = {};
    (S.dados.rejeitados || []).filter(x => !x.dispositivo || !S.cfg || x.dispositivo === S.cfg.tablet).forEach(x => (x.registos || []).forEach(id => { m[id] = x; }));
    return m;
  };
  // D199: o escritório refaz as listas sozinho (de 10 em 10 minutos quando chega alguma coisa, de hora a hora sem novidades). Um ficheiro
  // pode levar algum tempo até à pasta Enviar (sem rede, OneDrive a sincronizar): só é «sem recibo» quando as listas são mais de
  // MARGEM_RECIBO_H horas mais recentes do que o ficheiro e ainda não o têm. Listas com mais de LISTAS_ANTIGAS_H horas: aviso.
  N.MARGEM_RECIBO_H = 1;
  N.LISTAS_ANTIGAS_H = 3;
  const somarHoras = (s, hrs) => { const d = new Date(String(s).slice(0, 19)); if (isNaN(d)) return String(s); d.setTime(d.getTime() + hrs * 3600e3);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}T${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}:${pad(d.getSeconds(), 2)}`; };
  N.idadeListasHoras = function (agora) {   // horas desde que o escritório gerou as listas deste aparelho (null sem listas)
    const g = new Date(String((S.dados && S.dados.gerado_em) || '').slice(0, 19)), a = agora ? new Date(agora) : new Date();
    return isNaN(g) ? null : Math.max(0, (a - g) / 3600e3);
  };
  // registos com o ficheiro criado que a BD ainda não confirmou: rejeitados, à espera e, dentro destes, «sem recibo»
  // (as listas deste aparelho são mais recentes do que o ficheiro e ainda não os têm: o ficheiro pode não ter chegado à pasta Enviar)
  N.enviadosForaDaBD = function () {
    const rej = N.rejeitadosDe(), ger = String(S.dados.gerado_em || '');
    const fora = S.registos.filter(r => r.enviado && !r.confirmado && !naBD(r));
    const rejeitados = fora.filter(r => rej[r.id]), espera = fora.filter(r => !rej[r.id]);
    return { rejeitados, espera, semRecibo: espera.filter(r => ger > somarHoras(r.enviado, N.MARGEM_RECIBO_H)), ficheiros: [...new Set(rejeitados.map(r => rej[r.id]))] };
  };
  // os registos à espera, por ficheiro (pacote): [{ pacote, registos, semRecibo }], o mais antigo primeiro
  N.pacotesPorConfirmar = function () {
    const f = N.enviadosForaDaBD(), sem = new Set(f.semRecibo), m = new Map();
    f.espera.forEach(r => { const k = r.pacote || ''; if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
    return [...m].map(([pacote, rs]) => ({ pacote, registos: rs, enviado: rs.map(r => String(r.enviado)).sort()[0], semRecibo: rs.some(r => sem.has(r)) }))
      .sort((a, b) => a.enviado.localeCompare(b.enviado));
  };
  // P84: a app só passa para uma versão nova com tudo enviado e confirmado na BD (D181)
  N.podeAtualizar = function () {
    const f = N.enviadosForaDaBD(), porEnviar = N.porEnviar().length;
    return { ok: !porEnviar && !f.espera.length && !f.rejeitados.length, porEnviar, porConfirmar: f.espera.length, rejeitados: f.rejeitados.length };
  };
  // «Corrigir» um ficheiro rejeitado: os registos dele que a BD não tem voltam a «por enviar» (editam-se ou apagam-se e enviam-se de novo)
  // D192: o que a app mede grava-se sempre; avisa (e deixa guardar com observação) quando falta a leitura do conta-horas na MNT-01 ou na MNT-02 (D289) ou quando está abaixo da última conhecida
  N.alertaMaquinas = function (maquinas, data, atividade) {
    return (maquinas || []).filter(m => m.equipamento).map(m => {
      const u = N.unidadeContador(m.equipamento), c = N.num(m.contador);
      if (!u) return '';
      if (c == null || c <= 0) return ['MNT-01', 'MNT-02'].includes(atividade) ? `Falta a leitura do ${N.nomeContador(u)} (${u}) de ${m.equipamento}: a oficina pede-a nas revisões e nas reparações (é o número do painel da máquina). Pode guardar sem ela.` : '';
      const ult = N.ultimoContador(m.equipamento, data);
      return ult && c + EPS < ult.valor ? `A leitura do ${N.nomeContador(u)} de ${m.equipamento} (${N.fmt(c)} ${u}) é menor do que a última conhecida (${N.fmt(ult.valor)} ${u} em ${ult.data}): confirmar o número do painel.` : '';
    }).filter(Boolean).join(' ');
  };
  N.reabrir = function (ficheiro) {
    const rej = N.rejeitadosDe(), rs = S.registos.filter(r => r.enviado && rej[r.id] && rej[r.id].ficheiro === ficheiro && !naBD(r));
    exigir(rs.length, 'Não há registos deste ficheiro para corrigir neste aparelho.');
    N.codigosRenovados = []; N.codigosNaoRenovados = [];
    rs.forEach(r => { r.enviado = false; delete r.pacote; const x = renovarCodigosRepetidos(r, (rej[r.id] || {}).motivo); N.codigosRenovados.push(...x.trocas); N.codigosNaoRenovados.push(...x.naoRenovaveis); });
    return rs.length;
  };
  // D284 (L33): rejeitado por «valor único repetido» (S06). O ficheiro de erros do escritório diz qual: `C S06 Evento.Evento_Codigo linha 24: Valor único
  // repetido (…) [EVT-T05-000027]`. Dá-se código novo, da sequência deste aparelho, só ao EVT-/BAT- do aparelho que aparece entre parêntesis retos
  // (se o texto vier cortado e não nomear nenhum código, aos EVT-). Um código natural repetido (COL-…, SAC-…, CX-…, D200) NÃO se troca: o registo
  // tem de ser apagado e refeito (fica em N.codigosNaoRenovados). Os registos ligam-se por GUID, por isso nada mais muda; o código antigo, onde
  // apareça escrito no próprio registo (resumo, código), troca-se pelo novo.
  function renovarCodigosRepetidos(r, motivo) {
    const txt = String(motivo || '');
    if (!/S06|repetid/i.test(txt)) return { trocas: [], naoRenovaveis: [] };
    const valores = [...txt.matchAll(/\[([^\]\n]+)\]/g)].map(m => m[1].trim());
    const evs = (r.tabelas && r.tabelas.Evento) || [], bats = (r.tabelas && r.tabelas.Batch) || [];
    const candidatos = [...evs.map(e => ({ l: e, c: 'Evento_Codigo', t: 'evt', pre: 'EVT' })), ...bats.map(b => ({ l: b, c: 'Batch_Codigo', t: 'bat', pre: 'BAT' }))]
      .filter(x => new RegExp(`^${x.pre}-${tablet()}-\\d{6}$`).test(String(x.l[x.c] || '')));
    const doRegisto = JSON.stringify(r.tabelas || {});
    const nomeados = valores.filter(v => doRegisto.includes(v));
    let alvo = candidatos.filter(x => nomeados.includes(x.l[x.c]));
    if (!valores.length) alvo = candidatos.filter(x => x.t === 'evt');   // o texto não nomeia nenhum código (veio cortado): o caso comum é o código do evento
    const naoRenovaveis = nomeados.filter(v => !alvo.some(x => x.l[x.c] === v));
    const trocas = [];
    alvo.forEach(x => { const antigo = x.l[x.c], novo = `${x.pre}-${tablet()}-${pad(seq(x.t), 6)}`; x.l[x.c] = novo; trocas.push({ de: antigo, para: novo }); });
    if (trocas.length) {
      ['codigo', 'resumo'].forEach(k => { if (typeof r[k] === 'string') trocas.forEach(t => { r[k] = r[k].split(t.de).join(t.para); }); });
      if (Array.isArray(r.codigos)) r.codigos = r.codigos.map(c => { const t = trocas.find(x => x.de === c); return t ? t.para : c; });
    }
    return { trocas, naoRenovaveis };
  }
  N.nomeExportacao = () => `MML_registos_${tablet()}_${N.agora().replace(/[-:]/g, '').replace('T', '_')}.json`;
// S3b (D218): envio automático por um fluxo Power Automate. O endereço (secreto) escreve-se em cada aparelho na Configuração, nunca no código.
// O fluxo só aceita nomes MML_registos_*.json e grava o ficheiro na pasta Enviar; a confirmação continua a vir das listas (D195).
N.enderecoEnvioValido = u => /^https:\/\/[^\s?#]+\?\S+$/.test(String(u || '').trim());
N.urlEnvio = (base, nome) => {
  const u = String(base || '').trim();
  if (!N.enderecoEnvioValido(u)) throw new Error('O endereço do envio automático não é válido (começa por https:// e tem «?»).');
  if (!/^MML_registos_[A-Za-z0-9_]+\.json$/.test(nome)) throw new Error('Nome de ficheiro inesperado: ' + nome);
  return u + '&nome=' + encodeURIComponent(nome);
};
// D250: listas automáticas por um fluxo Power Automate («MML Listas», gatilho HTTP, GET). O endereço (secreto) fica só no aparelho.
// O fluxo pode devolver o mml_dados.json tal e qual ou embrulhado ({"$content-type", "$content": base64}); o base64 lê-se como UTF-8 (nomes com acentos).
N.lerListasLink = function (resposta) {
  let d = resposta;
  if (typeof d === 'string') { try { d = JSON.parse(d.replace(/^﻿/, '')); } catch (e) { falha('O endereço das listas não devolveu um ficheiro de dados (resposta que não é JSON).'); } }
  if (d && typeof d === 'object' && typeof d.$content === 'string') {
    let txt;
    try { const bin = atob(d.$content), b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); txt = new TextDecoder('utf-8').decode(b); }
    catch (e) { falha('O endereço das listas devolveu um conteúdo ilegível.'); }
    return N.lerListasLink(txt);
  }
  exigir(d && d.formato === 'mml-dados/1' && d.gerado_em, 'O endereço das listas não devolveu o mml_dados.json (confirmar o fluxo «MML Listas»).');
  return d;
};
  N.marcarEnviados = (ids, pacote) => { const s = new Set(ids), quando = N.agora(); S.registos.forEach(r => { if (s.has(r.id)) { r.enviado = quando; r.pacote = pacote || ''; } }); };
  // registos deste aparelho que usam os lotes de produção ou os documentos criados por outro (D169: a recusa diz qual)
  const NOME_TIPO = { colheita: 'Colheita', processamento: 'Processamento', embalagem: 'Embalagem', divisao: 'Divisão de saco', entrega: 'Entrega de sacos', guia: 'Guia de transporte', rececao: 'Receção de guia', abastecimento: 'Abastecimento',
    combustivel: 'Entrada de combustível', conferencia: 'Conferência de combustível', atividade: 'Atividade', garfos: 'Garfos recebidos', enxertia: 'Enxertia',
    inventario_mudas: 'Inventário de mudas', contagem: 'Contagem de stock', entrada_cofre: 'Entrada no cofre', sementes_arvore: 'Sementes das nossas árvores', material: 'Material recebido' };
  N.nomeTipoRegisto = t => NOME_TIPO[t] || t;
  N.codigoRegisto = r => r.codigo || (r.codigos || [])[0] || ((r.tabelas.Evento[0] || {}).Evento_Codigo) || '';
  N.descreverRegisto = r => `${N.nomeTipoRegisto(r.tipo)} ${N.codigoRegisto(r)} de ${((r.tabelas.Evento[0] || {}).Data || r.criado_em.slice(0, 10))}, gravado a ${r.criado_em.replace('T', ' às ').slice(0, 19)}`;
  N.dependentes = function (id) {
    const o = S.registos.find(r => r.id === id);
    if (!o) return [];
    const bs = new Set(o.tabelas.Batch.map(b => b.Batch_GUID)), ds = new Set(o.tabelas.Documento.map(d => d.Documento_GUID));
    return S.registos.filter(r => r !== o && (r.tabelas.Movimento.some(m => m.Batch_GUID && bs.has(m.Batch_GUID)) || r.atualizar.Documento.some(u => ds.has(u.Documento_GUID))));
  };
  function semDependentes(id, accao) {
    const dep = N.dependentes(id);
    exigir(!dep.length, `Não se pode ${accao} este registo: ${dep.length > 1 ? 'estes registos usam-no' : 'este registo usa-o'}: ${dep.map(N.descreverRegisto).join('; ')}. ${accao === 'apagar' ? 'Apagar' : 'Apagar ou editar'} primeiro ${dep.length > 1 ? 'esses' : 'esse'}.`);
  }
  N.apagar = function (id) {
    const i = S.registos.findIndex(r => r.id === id);
    exigir(i >= 0 && !S.registos[i].enviado, 'Só se apagam registos ainda não enviados.');
    semDependentes(id, 'apagar');
    S.registos.splice(i, 1);
  };
  // Editar (D169): só registos por enviar e sem dependentes. O antigo sai da lista enquanto se edita (o stock que usava volta a estar livre);
  // se a edição for abandonada, N.repor volta a pô-lo no mesmo sítio. Os enviados só se corrigem no escritório.
  N.retirar = function (id) {
    const i = S.registos.findIndex(r => r.id === id);
    exigir(i >= 0 && !S.registos[i].enviado, 'Só se editam registos ainda não enviados. Os enviados corrigem-se no escritório.');
    exigir(S.registos[i].ui, 'Este registo foi feito com uma versão antiga da app e não se pode editar: apagar e registar de novo.');
    // os campos repõem-se pela ordem do ecrã: com outra versão da app o ecrã pode ter mudado (P74)
    exigir(S.registos[i].app === N.VERSAO_APP, `Este registo foi feito com a app ${S.registos[i].app || 'antiga'} e os ecrãs mudaram (agora ${N.VERSAO_APP}): não se pode editar. Apagar e registar de novo.`);
    semDependentes(id, 'editar');
    return { registo: S.registos.splice(i, 1)[0], posicao: i };
  };
  N.repor = function (ret) { if (ret && !S.registos.includes(ret.registo)) S.registos.splice(Math.min(ret.posicao, S.registos.length), 0, ret.registo); };

  // ---------------------------------------------------------------- QR (2026-12-06): a guia impressa leva o n.º da guia em QR, como o PDF
  // do escritório (D221: só o código). Codificador mínimo da norma ISO/IEC 18004: modo byte, correção M, versões 1 a 10 (até 213 bytes).
  // O teste (test_app.py) compara a matriz, módulo a módulo, com a da biblioteca segno do escritório.
  const QR_BLOCOS = [null, [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]], [16, [[4, 27]]], [18, [[4, 31]]],
    [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]]];   // [EC por bloco, [[n.º de blocos, dados por bloco]]]
  const QR_ALINH = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  const GF_EXP = new Array(512), GF_LOG = new Array(256);
  (function () { let x = 1; for (let i = 0; i < 255; i++) { GF_EXP[i] = x; GF_LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11D; } for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]; })();
  const gfMul = (a, b) => (a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0);
  function rsResto(dados, n) {
    let g = [1];
    for (let i = 0; i < n; i++) { const r = new Array(g.length + 1).fill(0); g.forEach((c, j) => { r[j] ^= c; r[j + 1] ^= gfMul(c, GF_EXP[i]); }); g = r; }
    const res = new Array(n).fill(0);
    dados.forEach(b => { const f = b ^ res.shift(); res.push(0); for (let j = 0; j < n; j++) res[j] ^= gfMul(g[j + 1], f); });
    return res;
  }
  const qrMascara = (m, r, c) => [(r + c) % 2, r % 2, c % 3, (r + c) % 3, (Math.floor(r / 2) + Math.floor(c / 3)) % 2, (r * c) % 2 + (r * c) % 3,
    ((r * c) % 2 + (r * c) % 3) % 2, ((r + c) % 2 + (r * c) % 3) % 2][m] === 0;
  function qrPenalidade(M) {
    const n = M.length; let p = 0, escuros = 0;
    const linhas = [...M.map(l => l.slice()), ...M.map((_, c) => M.map(l => l[c]))];
    for (const l of linhas) {
      let k = 1;
      for (let i = 1; i <= n; i++) { if (i < n && l[i] === l[i - 1]) k++; else { if (k >= 5) p += k - 2; k = 1; } }
      const s = l.map(v => (v ? 1 : 0)).join('');
      for (let i = 0; i + 11 <= n; i++) { const t = s.substr(i, 11); if (t === '10111010000' || t === '00001011101') p += 40; }
    }
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      if (M[r][c]) escuros++;
      if (r < n - 1 && c < n - 1 && M[r][c] === M[r][c + 1] && M[r][c] === M[r + 1][c] && M[r][c] === M[r + 1][c + 1]) p += 3;
    }
    return p + Math.floor(Math.abs(escuros * 100 / (n * n) - 50) / 5) * 10;
  }
  // Devolve a matriz (array de linhas de booleanos, sem margem). opc.mascara força a máscara (só para o teste).
  N.qrMatriz = function (texto, opc) {
    const bytes = Array.from(new TextEncoder().encode(String(texto)));
    let v = 1;
    const cap = x => QR_BLOCOS[x][1].reduce((s, [nb, d]) => s + nb * d, 0);
    while (v <= 10 && 4 + (v < 10 ? 8 : 16) + 8 * bytes.length > 8 * cap(v)) v++;
    exigir(v <= 10, 'Texto grande demais para o QR.');
    const total = cap(v), bits = [];
    const poe = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    poe(4, 4); poe(bytes.length, v < 10 ? 8 : 16); bytes.forEach(b => poe(b, 8));
    poe(0, Math.min(4, total * 8 - bits.length)); while (bits.length % 8) bits.push(0);
    const dados = []; for (let i = 0; i < bits.length; i += 8) dados.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let i = 0; dados.length < total; i++) dados.push(i % 2 ? 0x11 : 0xEC);
    const [ec, grupos] = QR_BLOCOS[v], blocos = []; let pos = 0;
    grupos.forEach(([nb, d]) => { for (let b = 0; b < nb; b++) { const bl = dados.slice(pos, pos + d); pos += d; blocos.push({ d: bl, e: rsResto(bl, ec) }); } });
    const fim = [], maxD = Math.max(...blocos.map(b => b.d.length));
    for (let i = 0; i < maxD; i++) blocos.forEach(b => { if (i < b.d.length) fim.push(b.d[i]); });
    for (let i = 0; i < ec; i++) blocos.forEach(b => fim.push(b.e[i]));
    const n = 17 + 4 * v, M = Array.from({ length: n }, () => new Array(n).fill(false)), F = Array.from({ length: n }, () => new Array(n).fill(false));
    const fixo = (r, c, val) => { M[r][c] = !!val; F[r][c] = true; };
    for (let i = 0; i < n; i++) { fixo(6, i, i % 2 === 0); fixo(i, 6, i % 2 === 0); }
    [[0, 0], [0, n - 7], [n - 7, 0]].forEach(([r0, c0]) => { for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const rr = r0 + r, cc = c0 + c; if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
      const d = Math.max(Math.abs(r - 3), Math.abs(c - 3)); fixo(rr, cc, d !== 2 && d !== 4); } });
    const al = QR_ALINH[v];
    al.forEach(r0 => al.forEach(c0 => { if ((r0 === 6 && c0 === 6) || (r0 === 6 && c0 === al[al.length - 1]) || (r0 === al[al.length - 1] && c0 === 6)) return;
      for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) fixo(r0 + r, c0 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1); }));
    const formato = m => { const d = (0 << 3) | m; let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537); return ((d << 10) | r) ^ 0x5412; };
    const poeFormato = m => {
      const f = formato(m), b = i => (f >>> i) & 1;
      for (let i = 0; i <= 5; i++) fixo(i, 8, b(i));
      fixo(7, 8, b(6)); fixo(8, 8, b(7)); fixo(8, 7, b(8));
      for (let i = 9; i < 15; i++) fixo(8, 14 - i, b(i));
      for (let i = 0; i < 8; i++) fixo(8, n - 1 - i, b(i));
      for (let i = 8; i < 15; i++) fixo(n - 15 + i, 8, b(i));
      fixo(n - 8, 8, 1);
    };
    poeFormato(0);
    if (v >= 7) { let r = v; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25); const vb = (v << 12) | r;
      for (let i = 0; i < 18; i++) { const b = (vb >>> i) & 1, a = n - 11 + (i % 3), c = Math.floor(i / 3); fixo(c, a, b); fixo(a, c, b); } }
    let k = 0;
    for (let dir = n - 1; dir >= 1; dir -= 2) {
      if (dir === 6) dir = 5;
      for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
        const c = dir - j, sobe = ((dir + 1) & 2) === 0, r = sobe ? n - 1 - vert : vert;
        if (!F[r][c] && k < fim.length * 8) { M[r][c] = ((fim[k >>> 3] >>> (7 - (k & 7))) & 1) === 1; k++; }
      }
    }
    const comMascara = m => { const X = M.map(l => l.slice()); for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!F[r][c] && qrMascara(m, r, c)) X[r][c] = !X[r][c]; return X; };
    let melhor = opc && opc.mascara != null ? opc.mascara : null;
    if (melhor == null) { let pMin = Infinity; for (let m = 0; m < 8; m++) { poeFormato(m); const p = qrPenalidade(comMascara(m)); if (p < pMin) { pMin = p; melhor = m; } } }
    poeFormato(melhor);
    const R = comMascara(melhor); R.versao = v; R.mascara = melhor;
    return R;
  };
  N.qrSvg = function (texto, cor) {   // SVG com 2 módulos de margem
    const M = N.qrMatriz(texto), n = M.length, t = n + 4; let d = '';
    M.forEach((l, r) => l.forEach((x, c) => { if (x) d += `M${c + 2} ${r + 2}h1v1h-1z`; }));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${t} ${t}" shape-rendering="crispEdges"><rect width="${t}" height="${t}" fill="#fff"/><path d="${d}" fill="${cor || '#000'}"/></svg>`;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = N; else root.MML = N;
})(typeof window !== 'undefined' ? window : globalThis);
