import { state, invalidarNavegacao } from './app.js';
import { renderLoginPage } from './pages/auth.js';
import { resetNavCache, renderNavigation, closeMobileExtraMenu } from './utils/ui.js';
import { showLoginNotification, showRefreshIndicator, hideRefreshIndicator, showToast, updatePendingSyncBanner } from './utils/dom.js';
import { normalizeVisit, normalizeProposal } from './utils/format.js';
import { fillDashboard } from './pages/dashboard.js';
import { enqueueWrite, getQueuedItems, removeQueuedItem, getQueueCount } from './utils/offlineQueue.js';

export const STORAGE_KEY = 'app-visitas-current-user';

// Vercel serverless function (mesma origem, sem o redirecionamento do Apps
// Script) — substitui a antiga URL do Google Apps Script.
export const API_URL = '/api/backend';

export class APIRequestError extends Error {
    constructor(message, isNetworkError = false) {
        super(message);
        this.name = 'APIRequestError';
        this.isNetworkError = isNetworkError;
    }
}

// ── Cache (stale-while-revalidate) ──────────────────────────────

export function _ck(name) { return 'apv_v2_' + name + '_' + (state && state.currentUser ? state.currentUser.email : ''); }

export function saveCache(name, data) { try { localStorage.setItem(_ck(name), JSON.stringify({ ts: Date.now(), d: data })); } catch (e) {} }

export function loadCache(name) { try { const r = localStorage.getItem(_ck(name)); return r ? JSON.parse(r).d : null; } catch (e) { return null; } }

export function clearUserCache() {
    if (!state || !state.currentUser) { return; }
    ['dashboard', 'visits', 'visits_all', 'proposals', 'proposals_all', 'funil', 'funil_all', 'admin_data', 'admin_email'].forEach(function(n) {
        try { localStorage.removeItem(_ck(n)); } catch (e) {}
        try { localStorage.removeItem(_ck('synct_' + n)); } catch (e) {}
    });
}

// ── Incremental sync (since/serverNow, "modelo AppSheet") ────────────────
// Só usa o timestamp se ele tiver menos de 24h — evita acumular itens
// desatualizados que saíram da janela de "dias" e nunca são removidos por
// um delta (o servidor só informa o que mudou, não o que saiu do filtro).
const SYNC_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// v2: marcas gravadas antes da correção de listaEmMemoria (abaixo) não
// valem — força UMA busca completa, que conserta o cache de quem ficou só
// com os registros do dia (ver listaEmMemoria).
const SYNC_VERSAO = 2;

export function getSyncTimestamp(key) {
    try {
        const raw = localStorage.getItem(_ck('synct_' + key));
        if (!raw) return 0;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed.ts !== 'number' || typeof parsed.at !== 'number') return 0;
        if (parsed.v !== SYNC_VERSAO) return 0;
        if (Date.now() - parsed.at > SYNC_MAX_AGE_MS) return 0;
        return parsed.ts;
    } catch (e) { return 0; }
}

export function setSyncTimestamp(key, ts) {
    try { localStorage.setItem(_ck('synct_' + key), JSON.stringify({ ts, at: Date.now(), v: SYNC_VERSAO })); } catch (e) {}
}

// Lista em memória (state.visits / proposals / funil) pronta pra receber um
// registro novo SEM apagar o resto do cache. Essas listas só são preenchidas
// quando a tela delas abre; criar uma visita a partir de outra tela (ex.:
// Início → Nova visita) com a lista ainda vazia gravava no cache SÓ a visita
// nova, por cima dos últimos 90 dias. A busca seguinte é incremental ("só o
// que mudou desde a última vez"), então a lista passava a mostrar só os
// registros do dia — e ficava assim até o cache expirar (24h).
export function listaEmMemoria(stateKey, cacheKey) {
    const atual = state[stateKey];
    if (!Array.isArray(atual) || atual.length === 0) {
        const c = loadCache(cacheKey);
        if (Array.isArray(c) && c.length) state[stateKey] = c;
    }
    return state[stateKey] || [];
}

export function mergeById(existing, incoming, idKey) {
    if (!incoming || incoming.length === 0) return existing || [];
    const map = new Map((existing || []).map((item) => [String(item[idKey]), item]));
    incoming.forEach((item) => map.set(String(item[idKey]), item));
    return Array.from(map.values());
}


// Visitas/Propostas/Funil em sequência, não Promise.all — mesma lógica já
// aplicada em getNotificacoes (ver notificacoesPage): 3 leituras pesadas
// (cada uma varre uma aba inteira da planilha) disparadas juntas, logo
// depois do getDashboardData que já acabou de rodar, já estourou a cota de
// requisições do Sheets antes. Aqui roda em segundo plano (não trava o
// dashboard), então o tempo a mais de sequenciar não aparece pro usuário.
export async function warmListCaches() {
    if (!state.currentUser) return;
    const prevLoginAt = state._prevLoginAt ? new Date(state._prevLoginAt) : null;
    state._prevLoginAt = null;

    try {
        await (await import('./pages/visits.js')).getVisits();
        await (await import('./pages/proposals.js')).getProposals();
        await (await import('./pages/funil.js')).getFunil();
    } catch (e) { /* warm-up best-effort — falha aqui não é erro visível */ }

    // Listas chegaram: atualiza os cartões do Início que dependem delas
    // (sequência de dias, propostas paradas, clientes sem visita, mapa).
    if (state.currentPage === 'dashboard') {
        try {
            const mc = document.getElementById('main-content');
            const [{ mostrarSequencia }, { desenharCartoesAtencao, listaCarregada }] = await Promise.all([import('./utils/efeitos.js'), import('./utils/inicioExtras.js')]);
            mostrarSequencia(mc, listaCarregada('visits').map(normalizeVisit), state.currentUser);
            desenharCartoesAtencao(mc);
        } catch (e) { /* só visual */ }
    }

    if (prevLoginAt && state.currentPage === 'dashboard') { showLoginNotification(prevLoginAt); }
}


export const _inflight = new Map();

export const _READ_ACTIONS = new Set(['getVisits','getProposals','getFunil','getDashboardData','getConfigVersion','getFormData','getAdminData','getEmailConfig','getContratos','getAgendamentos','getLembretesAdmin','getVisitasSinalizadas']);


export async function callAPI(action, payload = {}) {
    if (_READ_ACTIONS.has(action)) {
        const key = action + '|' + (payload.dias ?? '') + '|' + ((payload.user && payload.user.email) || '');
        if (_inflight.has(key)) return _inflight.get(key);
        const p = _comPaciencia(action, payload).finally(() => _inflight.delete(key));
        _inflight.set(key, p);
        return p;
    }
    if (_ACOES_ENTRAR.has(action)) return _comPaciencia(action, payload);
    return _callAPIRaw(action, payload);
}

// Cota do Google Sheets: a planilha aceita só um tanto de leituras por
// minuto pro app inteiro (todos os usuários juntos). Quando estoura, o
// servidor responde {status:'error', transient:true} — não é erro de
// verdade, é "espera uns segundos". Pra leituras e pra entrar no app,
// tenta de novo sozinho (2s, 4s, 8s) antes de mostrar qualquer erro; só
// se continuar ocupado depois disso a mensagem aparece. Escritas não
// passam por aqui (já vão pra fila de reenvio em attemptOrQueue).
const _ACOES_ENTRAR = new Set(['login', 'loginWithPin']);
const _ESPERAS_COTA_MS = [2000, 4000, 8000];
async function _comPaciencia(action, payload) {
    for (let tentativa = 0; ; tentativa++) {
        const r = await _callAPIRaw(action, payload);
        if (!(r && r.status === 'error' && r.transient) || tentativa >= _ESPERAS_COTA_MS.length) {
            if (r && r.status === 'error' && r.transient) {
                r.message = 'O sistema está com muitos acessos agora. Aguarde um minuto e tente de novo.';
            }
            return r;
        }
        await new Promise((ok) => setTimeout(ok, _ESPERAS_COTA_MS[tentativa]));
    }
}


// Sem isso, uma requisição travada (backend/rede) nunca resolvia nem
// rejeitava — fetch não tem timeout próprio, então ficava pendurada
// indefinidamente. Uma tela sem try/catch em volta do callAPI (visto na
// prática: abas de relatório do Radar) ficava presa em "Carregando..."
// pra sempre, sem nunca chegar no erro. 30s dá folga pra operação legítima
// mais pesada do app (import de CSV grande) sem deixar travar pra sempre.
const API_TIMEOUT_MS = 30000;

// O backend responde 200 + {status:'error'} mesmo quando a sessão expira
// (readSession/verifyUser lançam "Sessao expirada/invalida. Entre novamente."
// ou "Usuario nao autenticado."). Sem tratar isso aqui, o app continua
// "logado" com todas as telas em erro e um "Tentar novamente" que nunca
// resolve. Detecta pela mensagem, limpa a sessão e volta pro login.
function isSessionError(msg) {
    const m = String(msg || '').toLowerCase();
    return m.includes('entre novamente') || m.includes('nao autenticado') || m.includes('não autenticado');
}

let _sessionExpiredHandled = false;
function handleSessionExpired() {
    if (_sessionExpiredHandled) return;
    _sessionExpiredHandled = true;
    try { logout(); } catch (e) {}
    try { showToast('Sua sessão expirou. Entre novamente.', true); } catch (e) {}
}

export async function _callAPIRaw(action, payload = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    let response;
    try {
        const storedUser = loadStoredUser();
        const headers = { 'Content-Type': 'text/plain;charset=utf-8' };
        if (storedUser && storedUser.accessToken) headers.Authorization = `Bearer ${storedUser.accessToken}`;
        response = await fetch(API_URL, {
            method: 'POST',
            headers,
            body: JSON.stringify({ action, payload }),
            signal: controller.signal
        });
    } catch (e) {
        if (e.name === 'AbortError') {
            // Isso NÃO significa que o servidor não recebeu/processou — só que
            // o navegador desistiu de esperar a resposta. Sem isNetworkError
            // aqui, attemptOrQueue não enfileirava isso (só captura erro de
            // rede de verdade), e a pessoa via "demorou, tente de novo" e
            // clicava Salvar outra vez — se a 1ª tentativa tinha de fato ido
            // pro servidor (só a resposta que demorou), isso criava um
            // registro duplicado. Marcando como erro de rede, cai na mesma
            // fila com idempotencyKey — a retentativa automática reusa o
            // mesmo id, e o backend já sabe detectar e não duplicar.
            const timeoutError = new Error('A operação demorou demais e foi cancelada. Tente novamente.');
            timeoutError.isNetworkError = true;
            throw timeoutError;
        }
        e.isNetworkError = true;
        throw e;
    } finally {
        clearTimeout(timeoutId);
    }

    let data;
    try { data = await response.json(); } catch (e) { throw new APIRequestError('Resposta invalida da API.', !response.ok); }
    if (!response.ok) {
        throw new APIRequestError(data.message || 'Erro na comunicacao com a API.', response.status >= 500);
    }
    if (action !== 'login' && action !== 'forgotPassword'
        && data && data.status === 'error' && isSessionError(data.message)) {
        handleSessionExpired();
        throw new APIRequestError(data.message || 'Sessão expirada. Entre novamente.', false);
    }
    return data;
}


// ── Fila offline de escrita ──────────────────────────────────────
// Se a chamada falha por falta de conexao (offline ou fetch rejeitado), o
// registro entra numa fila local (IndexedDB) em vez de ser descartado, e e
// reenviado automaticamente quando a conexao volta. Erros de negocio (ex.:
// validacao) NAO entram na fila — so falha de rede/conectividade.
export async function attemptOrQueue(action, payload, meta) {
    // Ações de criação levam uma idempotencyKey (derivada do tempId
    // otimista, já único por tentativa) — se a escrita for bem-sucedida no
    // servidor mas a resposta se perder (timeout, cold start), a retentativa
    // da fila reenvia a MESMA chave, permitindo ao servidor detectar que já
    // foi processada em vez de duplicar a linha.
    const finalPayload = (action.startsWith('create') && !payload.idempotencyKey && meta && meta.tempId)
        ? { ...payload, idempotencyKey: String(meta.tempId) }
        : payload;
    if (!navigator.onLine) {
        await enqueueWrite(action, finalPayload, meta);
        refreshPendingSyncBanner();
        return { status: 'queued' };
    }
    try {
        const result = await callAPI(action, finalPayload);
        // "transient" (ver lib/sheets.js) é uma falha passageira da infra da
        // planilha (rate limit, erro do próprio Google) — não um erro de
        // validação. A pessoa já estava online e preencheu tudo certo; trata
        // igual a ficar sem conexão (salva local, reenvia sozinho depois) em
        // vez de só mostrar "tente de novo" e arriscar perder o preenchido
        // se ela não tentar de novo na hora (ex.: assinatura de cliente).
        if (result && result.status === 'error' && result.transient) {
            await enqueueWrite(action, finalPayload, meta);
            refreshPendingSyncBanner();
            return { status: 'queued' };
        }
        return result;
    } catch (error) {
        if (!error || !error.isNetworkError) throw error;
        await enqueueWrite(action, finalPayload, meta);
        refreshPendingSyncBanner();
        return { status: 'queued' };
    }
}


let _flushing = false;

export async function flushOfflineQueue() {
    if (_flushing || !navigator.onLine) return;
    _flushing = true;
    try {
        const items = await getQueuedItems();
        let synced = 0;
        for (const item of items) {
            let result;
            // Marca explicitamente como retentativa — só nesse caso o servidor
            // paga o custo extra de checar duplicata pela idempotencyKey.
            const retryPayload = item.payload && item.payload.idempotencyKey
                ? { ...item.payload, _queueRetry: true }
                : item.payload;
            try {
                result = await _callAPIRaw(item.action, retryPayload);
            } catch (error) {
                break; // ainda sem conexao/servidor fora — tenta de novo mais tarde
            }
            await removeQueuedItem(item.id);
            if (result && result.status === 'success') {
                synced++;
                reconcileQueuedItem(item, result);
                if (result.avisoFotos) showToast(result.avisoFotos, true);
            } else {
                showToast(`Não foi possível sincronizar um registro pendente: ${(result && result.message) || 'erro desconhecido'}`, true);
            }
        }
        if (synced > 0) { showToast(`${synced} registro(s) pendente(s) sincronizado(s).`); }
    } catch (error) {
        // fila indisponivel (IndexedDB bloqueado/privado) — silencioso, tenta de novo depois
    } finally {
        _flushing = false;
        refreshPendingSyncBanner();
    }
}


function reconcileQueuedItem(item, result) {
    const meta = item.meta || {};
    if (!meta.entity || !meta.tempId) return;

    if (meta.entity === 'visits') {
        const real = normalizeVisit(result.visit || (result.visits && result.visits[0]) || item.payload);
        state.visits = listaEmMemoria('visits', 'visits').map((v) => v.id === meta.tempId ? real : v);
        saveCache('visits', state.visits);
    } else if (meta.entity === 'proposals') {
        const real = normalizeProposal(result.proposal || item.payload);
        state.proposals = listaEmMemoria('proposals', 'proposals').map((p) => p.id === meta.tempId ? real : p);
        saveCache('proposals', state.proposals);
    } else if (meta.entity === 'funil') {
        const real = result.funil || item.payload;
        state.funil = listaEmMemoria('funil', 'funil').map((f) => f.id === meta.tempId ? real : f);
        saveCache('funil', state.funil);
    }

    if (state.currentPage === meta.entity) { navigateToCurrentPage(); }
}


function navigateToCurrentPage() {
    // Re-renderiza a pagina atual (mesmos parametros) sem empilhar historico
    // nem disparar o aviso de "alteracoes nao salvas" (isso e so um refresh
    // em segundo plano apos sincronizar a fila). Confere a pagina de novo
    // aqui: o import e assincrono e a pessoa pode ter trocado de tela.
    const pagina = state.currentPage;
    import('./app.js').then((m) => { if (state.currentPage === pagina) m.recarregarTelaAtual(); }).catch(() => {});
}


export async function refreshPendingSyncBanner() {
    const count = await getQueueCount();
    updatePendingSyncBanner(count);
}


export function initOfflineQueueSync() {
    window.addEventListener('online', flushOfflineQueue);
    setInterval(flushOfflineQueue, 30000);
    refreshPendingSyncBanner();
    flushOfflineQueue();
}


export async function ensureFormData() {
    // 1. Em memória → instantâneo
    if (state.formData) {
        return { status: 'success', data: state.formData };
    }

    var email = state.currentUser && state.currentUser.email ? state.currentUser.email : '';
    var storageKey = 'apv_fd3_' + email;
    var versionKey = 'apv_fdv_' + email;

    // 2. Carregar do localStorage
    var localData = null;
    var localVersion = null;
    try {
        var raw = localStorage.getItem(storageKey);
        if (raw) localData = JSON.parse(raw);
        localVersion = localStorage.getItem(versionKey);
    } catch(e) {}
    // Cópia salva antes da lista de Técnicos existir: a versão do servidor
    // só muda quando o admin salva alguma lista, então sem isso o aparelho
    // ficaria com o formData velho (sem técnicos) até lá. Busca de novo uma vez.
    if (localData && !Array.isArray(localData.tecnicos)) localData = null;

    // 3. Tem dados locais → usar IMEDIATAMENTE, verificar versão em background
    if (localData) {
        state.formData = normalizeFormData(localData);
        _verifyFormDataVersionBackground(storageKey, versionKey, localVersion);
        return { status: 'success', data: state.formData };
    }

    // 4. Sem localStorage → primeira vez, buscar do servidor
    return await _fetchAndSaveFormData(storageKey, versionKey, '0');
}


export async function _verifyFormDataVersionBackground(storageKey, versionKey, localVersion) {
    try {
        var vRes = await callAPI('getConfigVersion', { user: state.currentUser });
        var serverVersion = (vRes && vRes.version) ? vRes.version : '0';
        if (localVersion !== serverVersion) {
            await _fetchAndSaveFormData(storageKey, versionKey, serverVersion);
        }
    } catch(e) {}
}


export async function _fetchAndSaveFormData(storageKey, versionKey, serverVersion) {
    try {
        var result = await callAPI('getFormData', { user: state.currentUser });
        if (result.status === 'success') {
            state.formData = normalizeFormData(result.data || {});
            try {
                localStorage.setItem(storageKey, JSON.stringify(result.data || {}));
                if (serverVersion !== '0') { localStorage.setItem(versionKey, serverVersion); }
            } catch(e) {}
        }
        return { status: result.status, data: state.formData, message: result.message };
    } catch(error) {
        return { status: 'error', message: error.message };
    }
}


// O item de nav "Radar" só existe depois que allNavItems é montado em
// renderNavigation() — e isso acontece uma vez só (síncrono, logo após o
// login), ANTES desse fetch assíncrono resolver. Sem isso, canAccessRadar
// muda em state mas o nav já foi construído sem o item e nunca mais atualiza.
function setCanAccessRadar(value) {
    if (state.canAccessRadar === value) return;
    state.canAccessRadar = value;
    resetNavCache();
    renderNavigation();
}

// Mesma ideia do setCanAccessRadar acima: telasBloqueadas pode mudar (admin
// editou o usuário) sem precisar de logout/login — a cada getDashboardData
// (chamado toda vez que o Início carrega) o menu se ajusta sozinho.
function setTelasBloqueadas(value) {
    const arr = Array.isArray(value) ? value : [];
    const cur = (state.currentUser && state.currentUser.telasBloqueadas) || [];
    if (cur.length === arr.length && cur.every((v, i) => v === arr[i])) return;
    if (state.currentUser) state.currentUser.telasBloqueadas = arr;
    resetNavCache();
    renderNavigation();
}

export async function getDashboardData() {
    const cached = loadCache('dashboard');
    const fresh = callAPI('getDashboardData', { user: state.currentUser })
        .then(function(r) {
            if (r.status === 'success') {
                saveCache('dashboard', r.data);
                state.dashboardData = r.data;
                state.canDelete = !!r.data.canDelete;
                state.canCreateProposalFunil = !!r.data.canCreateProposalFunil;
                state.canLancarDespesas = !!r.data.canLancarDespesas;
                state.canRelatorioEspecial = !!r.data.canRelatorioEspecial;
                state.canFotosVisita = !!r.data.canFotosVisita;
                state.canVariasVisitas = !!r.data.canVariasVisitas;
                setCanAccessRadar(!!r.data.canAccessRadar);
                setTelasBloqueadas(r.data.telasBloqueadas);
            }
            return r;
        })
        .catch(function(e) { return { status: 'error', message: e.message }; });
    if (cached) {
        state.dashboardData = cached;
        state.canDelete = !!cached.canDelete;
        state.canCreateProposalFunil = !!cached.canCreateProposalFunil;
        state.canLancarDespesas = !!cached.canLancarDespesas;
        state.canRelatorioEspecial = !!cached.canRelatorioEspecial;
        state.canFotosVisita = !!cached.canFotosVisita;
        state.canVariasVisitas = !!cached.canVariasVisitas;
        setCanAccessRadar(!!cached.canAccessRadar);
        setTelasBloqueadas(cached.telasBloqueadas);
        showRefreshIndicator();
        fresh.then(function(r) {
            hideRefreshIndicator();
            if (r.status === 'success' && state.currentPage === 'dashboard') { fillDashboard(document.getElementById('main-content'), r.data, state.currentUser); }
        });
        return { status: 'success', data: cached };
    }
    return fresh;
}


export function buildLocalDashboardData() {
    const recentVisits = (state.visits || []).slice(0, 3).map(normalizeVisit);
    const recentProposals = (state.proposals || []).map(normalizeProposal).filter((p) => p.atrasada).slice(0, 5);
    return {
        weeklyVisits: recentVisits.length,
        openProposals: recentProposals.length,
        overdueProposals: recentProposals.filter((item) => item.atrasada).length,
        recentVisits,
        recentProposals,
        teamWeeklyVisits: recentVisits.length
    };
}


export function normalizeFormData(data) {
    const tiposVisita = Array.isArray(data.tiposVisita)
        ? data.tiposVisita.map((item) => {
            if (typeof item === 'string') {
                return { tipo: item, telefoneDestino: '', mensagemPadrao: '' };
            }
            return {
                tipo: item.tipo || item.Tipo || '',
                telefoneDestino: item.telefoneDestino || item.TelefoneDestino || '',
                mensagemPadrao: item.mensagemPadrao || item.MensagemPadrao || '',
                obrigatorio: !!(item.obrigatorio || item.Obrigatorio)
            };
        })
        : [];

    const clientes = Array.isArray(data.clientes)
        ? data.clientes.map((client, index) => ({
            id: String(client.id || client.ID_Cliente || index + 1),
            nome: client.nome || client['Nome do Cliente'] || '',
            nomeFantasia: client.nomeFantasia || client['Nome Fantasia'] || '',
            contato: client.contato || client['Contato Padrão'] || client.Contato || '',
            telefone: client.telefone || client.Telefone || '',
            cidade: client.cidade || client.Cidade || '',
            areaAtuacao: client.areaAtuacao || client['Área de Atuação'] || client.AreaAtuacao || '',
            potencialCliente: client.potencialCliente || client['Potencial do Cliente'] || '',
            email: client.email || client['E-mail'] || '',
            vendedores: client.vendedores || client.Vendedores || '',
            gerencia: client.gerencia || client.Gerencia || client['Gerência'] || ''
        }))
        : [];

    return {
        cidades: data.cidades || [],
        areasAtuacao: data.areasAtuacao || [],
        potenciaisCliente: data.potenciaisCliente || [],
        aplicacoes: data.aplicacoes || [],
        equipamentos: data.equipamentos || [],
        tiposVisita,
        clientes,
        vendedores: Array.isArray(data.vendedores) ? data.vendedores : [],
        tecnicos: Array.isArray(data.tecnicos) ? data.tecnicos : [],
        multiTipoVisita: !!data.multiTipoVisita,
        veiculos: data.veiculos || ['Particular', 'Empresa'],
        logoEmpresa: data.logoEmpresa || ''
    };
}


// Esquece o formData (clientes, cidades, listas…) guardado neste aparelho —
// o próximo ensureFormData() vai buscar tudo de novo do servidor. Usado no
// logout, no "Atualizar dados" do Admin e no botão de atualizar do cabeçalho.
export function clearFormDataCache() {
    if (state.currentUser && state.currentUser.email) {
        try { localStorage.removeItem('apv_fd3_' + state.currentUser.email); } catch(e) {}
        try { localStorage.removeItem('apv_fdv_' + state.currentUser.email); } catch(e) {}
    }
    state.formData = null;
}

export function logout() {
    // Telas que ainda estavam carregando não desenham por cima do login.
    invalidarNavegacao();
    resetNavCache();
    clearUserCache();
    clearFormDataCache();
    state.currentUser = null;
    state.sharedVendorFilter = undefined;
    state.currentPage = 'login';
    localStorage.removeItem(STORAGE_KEY);
    // "Sair" fica dentro da gaveta lateral (☰) — fecha ela, senão continuava
    // aberta por cima da tela de login.
    try { closeMobileExtraMenu(); } catch (e) { /* sem gaveta nesta tela */ }
    document.querySelectorAll('.sheet-backdrop.is-on').forEach((b) => b.classList.remove('is-on'));
    renderLoginPage({ abertura: true });
}


export function persistUser(user) {
    _sessionExpiredHandled = false;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
}


export function loadStoredUser() {
    try {
        const user = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
        // Dados salvos por versoes anteriores nao representam uma sessao
        // autenticada; force um novo login para obter o token assinado.
        return user && user.accessToken ? user : null;
    } catch (error) {
        return null;
    }
}

