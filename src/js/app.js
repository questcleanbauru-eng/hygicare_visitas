import { API_URL, loadStoredUser, getDashboardData, initOfflineQueueSync, callAPI } from './api.js';
import { escapeHtml } from './utils/format.js';
import {
    registerServiceWorker, initOfflineBanner, initSessionExpiry, initNavHoverPrefetch,
    renderNavigation, updateHeaderUI, initSidebarToggle, initSidebarTooltip, initBottomNavAutoHide,
    COMODATOS_TELA_ATIVA
} from './utils/ui.js';
import { renderLoginPage, renderForgotPasswordPage } from './pages/auth.js';
import { renderDashboard, fillDashboard, loadVisitasSinalizadasCard } from './pages/dashboard.js';
import { showToast } from './utils/dom.js';
import { initBottomSheets } from './utils/sheet.js';
import { initEfeitos, direcaoDaTela } from './utils/efeitos.js';

// Mapeia cada página pro id de nav controlável (Admin → editar usuário →
// telas escondidas). Página sem entrada aqui (Início, detalhe de cliente,
// Radar, Admin…) nunca é bloqueada por essa lista.
const PAGE_TO_NAV_ID = {
    visits: 'visits', 'visit-detail': 'visits', 'visit-new': 'visits', 'visit-edit': 'visits',
    calendar: 'calendar',
    proposals: 'proposals', 'proposal-detail': 'proposals', 'proposal-new': 'proposals', 'proposal-edit': 'proposals',
    funil: 'funil', 'funil-detail': 'funil', 'funil-new': 'funil', 'funil-edit': 'funil',
    contratos: 'contratos', 'contrato-detail': 'contratos', 'contrato-new': 'contratos', 'contrato-edit': 'contratos',
    lembretes: 'lembretes',
    manutencao: 'manutencao', 'manutencao-detail': 'manutencao', 'manutencao-new': 'manutencao', 'manutencao-edit': 'manutencao',
    'relatorio-tecnico': 'manutencao', 'relatorio-tecnico-detail': 'manutencao', 'relatorio-tecnico-new': 'manutencao', 'relatorio-tecnico-edit': 'manutencao',
    report: 'report'
};

export const state = {
    currentUser: loadStoredUser(),
    currentPage: loadStoredUser() ? 'dashboard' : 'login',
    visits: [],
    proposals: [],
    funil: [],
    formData: null,
    dashboardData: null,
    adminData: null,
    currentVisit: null,
    currentProposal: null,
    currentFunil: null,
    contratos: [],
    currentContrato: null,
    lembretesAdmin: [],
    manutencoes: [],
    currentManutencao: null,
    agendamentos: [],
    toastTimer: null,
    overdueProposals: 0,
    overdueFunil: 0,
    visitsScope: '3m',
    proposalsScope: '3m',
    funilScope: '3m',
    loadDias: 90,
    _prevLoginAt: null,
    navLoadAll: null,
    formDirty: false,
    inPlaceEditActive: false,
    scrollPositions: {},
    canDelete: false,
    canCreateProposalFunil: false,
    canLancarDespesas: false,
    canRelatorioEspecial: false,
    canAccessRadar: false
};


export const documentClickListeners = [];


export function addDocumentClickListener(handler) {
    document.addEventListener('click', handler);
    documentClickListeners.push(handler);
}


export function clearDocumentClickListeners() {
    documentClickListeners.forEach((h) => document.removeEventListener('click', h));
    documentClickListeners.length = 0;
}


// Deep-link por URL: ?c=<id> (ou /c/<id> antigo) abre a tela de "preencher
// campanha". peekCampanhaId só espia (usado na tela de login, antes de
// autenticar); consumeDeepLink lê e já limpa a URL, pra um reload não repetir.
export function peekCampanhaId() {
    try {
        let id = '';
        try { id = new URLSearchParams(window.location.search || '').get('c') || ''; } catch (e) {}
        if (!id) {
            const m = String(window.location.pathname || '').match(/^\/c\/([A-Za-z0-9_-]{4,})\/?$/);
            if (m) id = m[1];
        }
        return /^[A-Za-z0-9_-]{4,}$/.test(id) ? id : null;
    } catch (e) { return null; }
}

// Nome de login do vendedor destino, embutido no link da campanha (?n=) —
// deixa a tela de login já saber quem é, sem precisar digitar. Só um espia
// igual peekCampanhaId (não some da URL até o login terminar).
export function peekCampanhaNome() {
    try {
        return new URLSearchParams(window.location.search || '').get('n') || '';
    } catch (e) { return ''; }
}

// Deep-link pro botão "Cadastrar no Admin"/"Cadastrar" do robô local de
// WhatsApp (painel em localhost, ver whatsapp-bot/) — ?goto=admin cai direto
// na aba Admin, e ?editUser=<email> já abre a edição daquela pessoa (pra
// cadastrar o WhatsApp sem precisar procurar na tabela).
function peekAdminGoto() {
    try { return new URLSearchParams(window.location.search || '').get('goto') === 'admin'; } catch (e) { return false; }
}
function peekAdminEditUser() {
    try { return new URLSearchParams(window.location.search || '').get('editUser') || null; } catch (e) { return null; }
}

// Deep-link genérico usado pelo clique em notificação push quando o app
// estava fechado (cold start — ver sw.js): ?goto=<page>&gid=<id> cai direto
// na página/registro certo (ex.: visit-detail de uma visita específica),
// em vez de abrir sempre o Início.
function peekGenericGoto() {
    try { return new URLSearchParams(window.location.search || '').get('goto') || null; } catch (e) { return null; }
}
function peekGenericGotoId() {
    try { return new URLSearchParams(window.location.search || '').get('gid') || null; } catch (e) { return null; }
}

export function consumeDeepLink() {
    const id = peekCampanhaId();
    if (id) {
        try { window.history.replaceState({}, '', '/'); } catch (e) {}
        return { page: 'campanha-preencher', options: { id } };
    }
    const editUserEmail = peekAdminEditUser();
    if (editUserEmail || peekAdminGoto()) {
        try { window.history.replaceState({}, '', '/'); } catch (e) {}
        return { page: 'admin', options: editUserEmail ? { editUserEmail } : {} };
    }
    const gotoPage = peekGenericGoto();
    if (gotoPage) {
        const gid = peekGenericGotoId();
        try { window.history.replaceState({}, '', '/'); } catch (e) {}
        return { page: gotoPage, options: gid ? { id: gid } : {} };
    }
    return null;
}

// Depois de logar: se veio de um link de campanha, cai direto nela (sem
// menu/nav — ver navigateTo); senão, segue pro Início normal.
export async function goAfterLogin() {
    const dl = consumeDeepLink();
    if (dl) return navigateTo(dl.page, dl.options);
    return navigateTo('dashboard');
}

document.addEventListener('DOMContentLoaded', async () => {
    // Wake up GAS immediately — covers both logged-in and login-screen flows
    fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'ping', payload: {} }) }).catch(function() {});

    registerServiceWorker();
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', (e) => {
            if (e.data?.type === 'NAVIGATE' && state.currentUser) navigateTo(e.data.page, e.data.params || {});
        });
    }
    initOfflineBanner();
    initOfflineQueueSync();
    initBackButton();
    initTabVisibilitySync();
    initSessionExpiry();
    initBottomNavAutoHide();
    initNavHoverPrefetch();
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('.breadcrumb-link[data-page]');
        if (btn) navigateTo(btn.dataset.page);
    });
    if (state.currentUser) {
        if (String(state.currentUser.profile || '').trim().toLowerCase() !== 'admin') {
            const manut = await callAPI('getManutencao', {}).catch(() => null);
            if (manut?.ativa) {
                renderMaintenanceScreen(manut.mensagem);
                return;
            }
        }
        const dl = consumeDeepLink();
        if (dl) { await navigateTo(dl.page, dl.options); return; }
        // Kick off dashboard fetch now; renderDashboard reuses the same inflight promise
        getDashboardData().catch(() => {});
        await navigateTo('dashboard');
        return;
    }
    renderLoginPage();
});


export function renderMaintenanceScreen(mensagem) {
    document.body.innerHTML = `
        <div style="position:fixed;inset:0;display:flex;flex-direction:column;
            align-items:center;justify-content:center;background:#f8fafc;
            z-index:99999;padding:2rem;text-align:center;gap:1rem">
            <div style="font-size:3rem">🔧</div>
            <h2 style="font-size:1.3rem;font-weight:700;color:#1e293b">Sistema em Manutenção</h2>
            <p style="color:#64748b;max-width:340px;line-height:1.6">${escapeHtml(mensagem || 'Sistema em manutenção. Voltamos em breve.')}</p>
        </div>
    `;
}


export function initBackButton() {
    window.history.replaceState({ page: state.currentPage }, '');
    window.addEventListener('popstate', function(e) {
        const pg = e.state && e.state.page;
        if (!pg || pg === 'login') { return; }
        _navDepth = Math.max(0, _navDepth - 1);
        navigateTo(pg, e.state.options || {}, true);
    });
}

// Quantas navegações "reais" (não vindas de popstate) aconteceram desde que
// a página carregou — dá pra saber se history.back() tem pra onde ir dentro
// do próprio app, sem arriscar sair pro site/aba anterior. Incrementado em
// navigateTo, decrementado no popstate acima.
let _navDepth = 0;

// "Voltar" que aproveita o histórico real do navegador (já mantido por
// navigateTo/pushState) em vez de sempre pular pra lista genérica — ex.: do
// Detalhe do Funil você abre uma Proposta vinculada, aperta Voltar e cai de
// novo no MESMO registro do Funil (com os filtros/posição de scroll que já
// estavam guardados), em vez de ter que procurar o cliente de novo na lista.
// Sem histórico próprio pra voltar (ex.: chegou por link direto/notificação)
// cai pro destino fixo de sempre.
export function goBackOrTo(fallbackPage) {
    if (_navDepth > 0) { window.history.back(); }
    else { navigateTo(fallbackPage); }
}

// Saída de um formulário de edição (Salvar / Cancelar / Voltar) de volta
// pro detalhe do mesmo registro. Antes cada saída EMPILHAVA o detalhe de
// novo (lista → detalhe → edição → detalhe), então o "Voltar" do detalhe
// fazia history.back() e caía de novo na EDIÇÃO. Agora, se a edição foi
// aberta a partir desse detalhe, volta no histórico (some a entrada da
// edição); senão abre o detalhe no lugar da edição, sem empilhar.
export async function voltarParaDetalhe(page, options = {}) {
    if (state.formDirty && _FORM_PAGES.has(state.currentPage)) {
        const ok = typeof state.confirmDiscard === 'function'
            ? await state.confirmDiscard()
            : confirm('Você tem alterações não salvas. Deseja sair mesmo assim?');
        if (!ok) return;
        state.formDirty = false;
    }
    const veioDoDetalhe = _navDepth > 0 && state.paginaAnterior === page
        && String((state.opcoesAnteriores || {}).id ?? '') === String(options.id ?? '');
    if (veioDoDetalhe) { state.formDirty = false; window.history.back(); return; }
    state.formDirty = false;
    window.history.replaceState({ page, options }, '');
    navigateTo(page, options, true);
}


export function initTabVisibilitySync() {
    let _lastActive = Date.now();
    document.addEventListener('visibilitychange', function() {
        if (document.visibilityState !== 'visible' || !state.currentUser) return;
        const elapsed = Date.now() - _lastActive;
        _lastActive = Date.now();
        if (elapsed < 5 * 60 * 1000) return;
        if (state.currentPage === 'dashboard') {
            getDashboardData().then(function(r) {
                if (r.status === 'success') {
                    fillDashboard(document.getElementById('main-content'), r.data, state.currentUser);
                    loadVisitasSinalizadasCard();
                }
            }).catch(function() {});
        } else if (state.currentPage === 'visits') {
            import('./pages/visits.js').then(function(m) {
                m.getVisits().then(function(r) {
                    if (r.status === 'success') { state.visits = r.visits || []; const el = document.getElementById('visits-content'); if (el) m.fillVisitsContent(el, state.visits); }
                });
            }).catch(function() {});
        } else if (state.currentPage === 'proposals') {
            import('./pages/proposals.js').then(function(m) {
                m.getProposals().then(function(r) {
                    if (r.status === 'success') { state.proposals = r.proposals || []; m.fillProposalsContent(document.getElementById('main-content'), state.proposals); }
                });
            }).catch(function() {});
        } else if (state.currentPage === 'funil') {
            import('./pages/funil.js').then(function(m) {
                m.getFunil().then(function(r) {
                    if (r.status === 'success') { state.funil = r.funil || []; m.fillFunilContent(document.getElementById('main-content'), state.funil); }
                });
            }).catch(function() {});
        }
    });
    document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'hidden') _lastActive = Date.now();
    });
}


export const _FORM_PAGES = new Set(['visit-new','visit-edit','proposal-new','proposal-edit','funil-new','funil-edit','contrato-new','contrato-edit','manutencao-new','manutencao-edit','relatorio-tecnico-new','relatorio-tecnico-edit']);


export async function navigateTo(page, options = {}, _fromPop = false) {
    // Fundo azul posto no index.html só pra abrir sem tela branca no login.
    if (page !== 'login' && page !== 'forgot-password') document.documentElement.style.background = '';
    // inPlaceEditActive cobre telas de detalhe que viram formulário "no
    // lugar" (sem trocar state.currentPage) — ex.: editar Visita direto no
    // detalhe. Sem isso, sair pelo menu inferior durante a edição não
    // avisa sobre alterações não salvas.
    if (state.formDirty && (_FORM_PAGES.has(state.currentPage) || state.inPlaceEditActive) && !_fromPop && page !== state.currentPage) {
        // Tela que oferece a própria janela de confirmação (state.
        // confirmDiscard, hoje só o formulário de Visita) usa ela — o
        // confirm() nativo pode ser ignorado em silêncio em app instalado/
        // navegador embutido, e aí a pessoa ficava presa no formulário sem
        // aviso nenhum. As outras telas seguem com o confirm() de sempre.
        const ok = typeof state.confirmDiscard === 'function'
            ? await state.confirmDiscard()
            : confirm('Você tem alterações não salvas. Deseja sair mesmo assim?');
        if (!ok) {
            return;
        }
    }
    state.confirmDiscard = null;
    const _prevPage = state.currentPage;
    // Lembrados pra voltarParaDetalhe() saber se o formulário foi aberto a
    // partir do próprio detalhe (aí "voltar" = history.back()).
    state.paginaAnterior = _prevPage;
    state.opcoesAnteriores = state.opcoesAtuais || {};
    state.opcoesAtuais = options || {};
    // Quem rola de verdade é #main-content (um <main> interno com
    // overflow próprio), não window/body — window.scrollY fica sempre 0
    // nesse layout, então salvar/restaurar por ali nunca fazia nada.
    const _LIST_PAGES = new Set(['visits', 'proposals', 'funil', 'contratos', 'manutencao', 'relatorio-tecnico']);
    if (_LIST_PAGES.has(_prevPage)) {
        const mainEl = document.getElementById('main-content');
        if (mainEl) state.scrollPositions[_prevPage] = mainEl.scrollTop;
    }
    state.formDirty = false;
    clearDocumentClickListeners();
    state.currentPage = page;
    if (!_fromPop && page !== 'login' && page !== 'forgot-password') {
        window.history.pushState({ page, options }, '');
        _navDepth++;
    }
    // Reset any login-page style overrides on main content + trigger slide transition
    const _mc = document.getElementById('main-content');
    if (_mc) {
        _mc.style.cssText = '';
        _mc.classList.remove('page-entering', 'tela-vai', 'tela-volta');
        // Abrir detalhe/formulário entra pela direita; voltar, pela esquerda.
        const _dir = direcaoDaTela(page, _prevPage, _fromPop);
        requestAnimationFrame(() => { _mc.classList.add('page-entering'); if (_dir) _mc.classList.add(_dir === 'vai' ? 'tela-vai' : 'tela-volta'); });
    }

    if (!state.currentUser && page !== 'login' && page !== 'forgot-password') {
        renderLoginPage();
        return;
    }

    // Tela escondida pra esse usuário (Admin → editar usuário) — mesmo
    // chegando aqui por link direto, atalho salvo ou busca global, não deixa
    // renderizar; volta pro Início. O menu já nem mostra o item, isso aqui é
    // só o cinto de segurança pra quem tentar contornar.
    // Comodato de Equipamento desligado pra todos (ver COMODATOS_TELA_ATIVA
    // em ui.js): o painel e também o link que o Kadu usava pra preencher a
    // semana/conferência. Link salvo, atalho ou ?goto= caem aqui e vão pro
    // Início.
    if (['comodatos', 'comodato-preencher', 'comodato-conferencia'].includes(page) && !COMODATOS_TELA_ATIVA) {
        showToast(page === 'comodatos' ? 'A tela de Comodatos está desativada.' : 'O registro de comodato está desativado.', true);
        return navigateTo('dashboard');
    }
    const navIdBloqueado = PAGE_TO_NAV_ID[page];
    if (navIdBloqueado && (state.currentUser?.telasBloqueadas || []).includes(navIdBloqueado)) {
        showToast('Você não tem acesso a esta tela.', true);
        return navigateTo('dashboard');
    }

    const header = document.querySelector('header');
    const bottomNav = document.getElementById('bottom-nav');

    // campanha-preencher: link mandado pro vendedor preencher uma coisa só —
    // sem menu/nav, é a única tela que ele precisa ver.
    if (page === 'login' || page === 'forgot-password' || page === 'campanha-preencher') {
        header.style.display = 'none';
        bottomNav.style.display = 'none';
    } else {
        header.style.display = 'flex';
        // Não força 'flex' aqui — deixa o CSS decidir (escondido no mobile,
        // vira sidebar a partir de 1024px). Um display inline sempre vence
        // a media query, então isso já causou a barra aparecer no mobile
        // mesmo com a regra de escondê-la.
        bottomNav.style.display = '';
        renderNavigation();
        updateHeaderUI(state.currentUser);
        initSidebarToggle();
        initSidebarTooltip();
        initBottomSheets();
        initEfeitos();
    }

    try {
    switch (page) {
        case 'login':
            renderLoginPage();
            break;
        case 'forgot-password':
            renderForgotPasswordPage();
            break;
        case 'dashboard':
            await renderDashboard();
            break;
        case 'visits':
            await (await import('./pages/visits.js')).renderVisitsPage();
            break;
        case 'calendar':
            await (await import('./pages/visits.js')).renderCalendarPage(options);
            break;
        case 'visit-new':
            await (await import('./pages/visits.js')).renderVisitFormPage(options.prefill || null, options.radarClienteId || null, options.routeContext || null, { prospeccaoInicial: options.prospeccaoInicial || '' });
            break;
        case 'visit-detail':
            await (await import('./pages/visits.js')).renderVisitDetailPage(options.id);
            break;
        case 'visit-edit':
            await (await import('./pages/visits.js')).renderVisitFormPage(options.visit || state.currentVisit);
            break;
        case 'proposals':
            await (await import('./pages/proposals.js')).renderProposalsPage();
            break;
        case 'proposal-detail':
            await (await import('./pages/proposals.js')).renderProposalDetailPage(options.id);
            break;
        case 'proposal-new':
            await (await import('./pages/proposals.js')).renderProposalCreatePage();
            break;
        case 'proposal-edit':
            await (await import('./pages/proposals.js')).renderProposalFormPage(options.proposal || state.currentProposal);
            break;
        case 'funil':
            await (await import('./pages/funil.js')).renderFunilPage();
            break;
        case 'funil-detail':
            await (await import('./pages/funil.js')).renderFunilDetailPage(options.id);
            break;
        case 'funil-new':
            await (await import('./pages/funil.js')).renderFunilCreatePage();
            break;
        case 'funil-edit':
            await (await import('./pages/funil.js')).renderFunilFormPage(options.funil || state.currentFunil);
            break;
        case 'contratos':
            await (await import('./pages/contratos.js')).renderContratosPage();
            break;
        case 'contrato-detail':
            await (await import('./pages/contratos.js')).renderContratoDetailPage(options.id);
            break;
        case 'contrato-new':
            await (await import('./pages/contratos.js')).renderContratoCreatePage();
            break;
        case 'contrato-edit':
            await (await import('./pages/contratos.js')).renderContratoFormPage(options.contrato || state.currentContrato);
            break;
        case 'lembretes':
            await (await import('./pages/lembretes.js')).renderLembretesPage();
            break;
        case 'manutencao':
            await (await import('./pages/manutencao.js')).renderManutencaoPage();
            break;
        case 'manutencao-detail':
            await (await import('./pages/manutencao.js')).renderManutencaoDetailPage(options.id);
            break;
        case 'manutencao-new':
            await (await import('./pages/manutencao.js')).renderManutencaoCreatePage(options);
            break;
        case 'manutencao-edit':
            await (await import('./pages/manutencao.js')).renderManutencaoFormPage(options.manutencao || state.currentManutencao);
            break;
        case 'relatorio-tecnico':
            await (await import('./pages/relatorioTecnico.js')).renderRelatorioTecnicoPage();
            break;
        case 'relatorio-tecnico-detail':
            await (await import('./pages/relatorioTecnico.js')).renderRelatorioTecnicoDetailPage(options.id);
            break;
        case 'relatorio-tecnico-new':
            await (await import('./pages/relatorioTecnico.js')).renderRelatorioTecnicoCreatePage(options);
            break;
        case 'relatorio-tecnico-edit':
            await (await import('./pages/relatorioTecnico.js')).renderRelatorioTecnicoFormPage(options.relatorio || state.currentRelatorioTecnico);
            break;
        case 'radar':
            await (await import('./pages/radar.js')).renderRadarPage(options);
            break;
        case 'cliente-360':
            await (await import('./pages/cliente360.js')).renderCliente360Page(options);
            break;
        case 'admin':
            await (await import('./pages/admin.js')).renderAdminPage(options);
            break;
        case 'report':
            await (await import('./pages/report.js')).renderReportPage();
            break;
        case 'report-visitas':
            await (await import('./pages/report.js')).renderReportVisitasPage();
            break;
        case 'report-propostas':
            await (await import('./pages/report.js')).renderReportPropostasPage();
            break;
        case 'report-funil':
            await (await import('./pages/report.js')).renderReportFunilPage();
            break;
        case 'report-vendedor':
            await (await import('./pages/report.js')).renderReportVendedorPage();
            break;
        case 'campanhas':
            await (await import('./pages/campanhas.js')).renderCampanhasPage();
            break;
        case 'campanha-preencher':
            await (await import('./pages/campanhas.js')).renderCampanhaPreencherPage(options.id);
            break;
        case 'comodatos':
            await (await import('./pages/comodatos.js')).renderComodatosAdminPage();
            break;
        case 'comodato-preencher':
            await (await import('./pages/comodatos.js')).renderComodatoPreencherPage();
            break;
        case 'comodato-conferencia':
            await (await import('./pages/comodatos.js')).renderComodatoConferenciaPage();
            break;
        case 'protecao-dados':
            (await import('./pages/manual.js')).renderProtecaoDadosPage();
            break;
        case 'manual':
            (await import('./pages/manual.js')).renderManualPage(options);
            break;
        case 'notificacoes':
            await (await import('./pages/notificacoes.js')).renderNotificacoesPage(options);
            break;
        default:
            await renderDashboard();
    }
    try { sessionStorage.removeItem('apv_chunk_reload_tentado'); } catch (e) {}
    } catch (err) {
        // Cada página é um pedaço de JS carregado sob demanda (import()
        // dinâmico, pra não baixar o app inteiro de uma vez) — se a aba
        // ficou aberta desde ANTES do último deploy, o arquivo daquela tela
        // específica já nem existe mais no servidor com esse nome (os nomes
        // mudam a cada build). Sem isso aqui, isso aparecia pro usuário como
        // "cliquei e não foi pra lugar nenhum" ou "voltou pro Início", sem
        // explicação — só um F5 resolvia, mas ninguém sabia que precisava.
        const msg = String((err && err.message) || err || '');
        const isChunkLoadError = /fetch dynamically imported module|loading dynamically imported module|importing a module script failed|loading chunk/i.test(msg);
        if (isChunkLoadError) {
            let jaTentou = false;
            try { jaTentou = sessionStorage.getItem('apv_chunk_reload_tentado') === '1'; } catch (e) {}
            if (!jaTentou) {
                try { sessionStorage.setItem('apv_chunk_reload_tentado', '1'); } catch (e) {}
                showToast('Nova versão do app disponível — atualizando...');
                setTimeout(() => window.location.reload(), 600);
                return;
            }
            // Já recarregou uma vez nesta aba e continua falhando — não é
            // versão desatualizada, é falta de internet mesmo.
            showToast('Não consegui carregar essa tela. Confira sua internet e tente de novo.', true);
        } else {
            console.error('Falha ao abrir a tela', page, err);
            showToast('Não foi possível abrir essa tela. Tente de novo.', true);
        }
        if (page !== 'dashboard') return navigateTo('dashboard', {}, true);
        return;
    }

    // Restore scroll position when returning from detail/edit back to parent list
    const _scrollParentMap = {
        'visits':    ['visit-detail', 'visit-edit'],
        'proposals': ['proposal-detail', 'proposal-edit'],
        'funil':     ['funil-detail', 'funil-edit'],
        'contratos': ['contrato-detail', 'contrato-edit'],
        'manutencao': ['manutencao-detail', 'manutencao-edit'],
        'relatorio-tecnico': ['relatorio-tecnico-detail', 'relatorio-tecnico-edit'],
    };
    if (_scrollParentMap[page] && _scrollParentMap[page].includes(_prevPage) && state.scrollPositions[page] > 0) {
        const savedY = state.scrollPositions[page];
        delete state.scrollPositions[page];
        requestAnimationFrame(() => {
            const mainEl = document.getElementById('main-content');
            if (mainEl) mainEl.scrollTop = savedY;
        });
    }
}

