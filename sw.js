/* MML — funcionamento sem rede e atualizações controladas (P84, D195).
   A app abre sempre a versão EM USO, guardada no aparelho. Uma versão nova (outra VERSAO) descarrega-se inteira em segundo plano
   (ou fica toda ou não fica nenhuma) e espera: só passa a ser usada quando a app pede («Atualizar a app»), e a app só mostra esse
   botão com todos os registos enviados e confirmados na BD (D181). Fechar e abrir a app não muda de versão.
   Mudar a VERSAO sempre que a app mudar (igual a N.VERSAO_APP em nucleo.js; o teste confere). */
const VERSAO = 'mml-app-2026-12-17a';
const ESTADO = 'mml-estado';   // cache pequena com o nome da versão em uso
const FICHEIROS = ['./', 'index.html', 'nucleo.js', 'ecras.js', 'manifest.webmanifest', 'icone.svg', 'icone_180.png', 'icone_192.png', 'icone_512.png', 'icone_maskable_512.png', 'logo.png'];
let emUso = null;   // promessa com o nome da versão em uso
const lerEmUso = () => emUso || (emUso = caches.open(ESTADO).then(c => c.match('em-uso')).then(r => r ? r.text() : null).then(v => v || VERSAO));
const apagarOutras = manter => caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('mml-app-') && !manter.includes(k)).map(k => caches.delete(k))));

self.addEventListener('install', e => {
  // cache «reload»: os ficheiros vêm sempre do servidor; addAll falha se faltar um ou se a resposta não for boa
  e.waitUntil(caches.open(VERSAO).then(c => c.addAll(FICHEIROS.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => caches.open(ESTADO)).then(c => c.match('em-uso').then(r => r ? null : c.put('em-uso', new Response(VERSAO))))   // 1.ª instalação: esta é a versão em uso
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(lerEmUso().then(v => apagarOutras([VERSAO, v])).then(() => self.clients.claim()));
});
self.addEventListener('message', e => {
  if (e.data === 'versao') lerEmUso().then(v => e.source.postMessage({ tipo: 'versao', em_uso: v.replace('mml-app-', ''), nova: VERSAO.replace('mml-app-', '') }));
  if (e.data === 'ativar') {
    e.waitUntil(caches.open(ESTADO).then(c => c.put('em-uso', new Response(VERSAO))).then(() => { emUso = Promise.resolve(VERSAO); return apagarOutras([VERSAO]); })
      .then(() => e.source.postMessage({ tipo: 'ativada', versao: VERSAO.replace('mml-app-', '') })));
  }
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || e.request.url.includes('mml_dados.json')) return;   // os dados nunca ficam em cache: lêem-se sempre frescos
  e.respondWith(lerEmUso().then(v => caches.open(v)).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
