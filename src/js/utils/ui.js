import { balancarSino } from './efeitos.js';
import { state, navigateTo, recarregarTelaAtual, guardarTelaParaRecarga, navegacaoAtiva, _FORM_PAGES } from '../app.js';
import { escapeHtml, normalizeVisit, normalizeProposal, normalizeContrato, normalizeManutencao, titleCase, parseDisplayDate, proposalStatusClass } from './format.js';
import { debounce, showToast } from './dom.js';
import { ensureFormData, logout, saveCache, callAPI, clearFormDataCache } from '../api.js';

// Chaves de cache (localStorage) que o botão Atualizar zera antes de
// re-renderizar a página. Página que não está aqui ainda é atualizada —
// só re-renderiza sem limpar cache local (ver `|| []` abaixo).
const REFRESHABLE_PAGE_CACHE_KEYS = {
    dashboard: ['dashboard'],
    visits: ['visits', 'visits_all'],
    proposals: ['proposals', 'proposals_all'],
    funil: ['funil', 'funil_all'],
    contratos: ['contratos'],
    lembretes: ['lembretesAdmin'],
    manutencao: ['manutencoes'],
    'relatorio-tecnico': ['relatoriosTecnicos'],
    admin: ['admin_data', 'admin_email']
};

// Nas telas de detalhe, Atualizar precisa também esvaziar a lista em
// memória (state.<entidade>) — senão renderXDetailPage acha o registro no
// cache e nunca busca do servidor. Sem a lista, ele cai no getXById(),
// que aí sim vai à planilha (pega edição feita direto no Sheets).
const DETAIL_PAGE_PARENT = {
    'visit-detail':      { keys: ['visits', 'visits_all'],       stateKey: 'visits' },
    'proposal-detail':   { keys: ['proposals', 'proposals_all'], stateKey: 'proposals' },
    'funil-detail':      { keys: ['funil', 'funil_all'],         stateKey: 'funil' },
    'contrato-detail':   { keys: ['contratos'],                  stateKey: 'contratos' },
    'manutencao-detail': { keys: ['manutencoes'],                stateKey: 'manutencoes' },
    'relatorio-tecnico-detail': { keys: ['relatoriosTecnicos'], stateKey: 'relatoriosTecnicos' }
};

function refreshCurrentPage() {
    const page = state.currentPage;
    if (!page) { return; }
    const btn = document.getElementById('header-refresh-btn');
    btn?.classList.add('spinning');
    const detail = DETAIL_PAGE_PARENT[page];
    if (detail) {
        detail.keys.forEach((k) => saveCache(k, null));
        state[detail.stateKey] = [];
    } else {
        (REFRESHABLE_PAGE_CACHE_KEYS[page] || []).forEach((k) => saveCache(k, null));
    }
    // Também zera o formData (clientes, cidades, listas…) — esse cache local
    // não expira sozinho, então é o único jeito de pegar uma edição feita
    // direto na planilha. Admin limpa o cache do servidor antes, senão a
    // rebusca pode voltar a mesma cópia de até 5 min atrás.
    const isAdmin = String((state.currentUser && state.currentUser.profile) || '').trim().toLowerCase() === 'admin';
    const serverRefresh = isAdmin
        ? callAPI('forceRefreshData', { user: state.currentUser }).catch(() => {})
        : Promise.resolve();
    // Se a pessoa trocou de tela enquanto o servidor limpava o cache, não
    // puxa ela de volta pra tela antiga (antes: navigateTo(page) às cegas).
    const ok = navegacaoAtiva();
    serverRefresh
        .then(() => { clearFormDataCache(); if (ok()) return recarregarTelaAtual(); })
        .catch(() => {})
        .finally(() => btn?.classList.remove('spinning'));
}

export let _installPrompt = null;

export let _navBuilt = false;

export let _headerBuilt = false;

export function resetNavCache() {
    _navBuilt = false;
    _headerBuilt = false;
}

// Início "central" (grade de atalho pras telas) x Início clássico (dashboard
// de sempre, com a "Visão geral" só que essa agora mora no Relatório) —
// escolha por aparelho (localStorage), nunca por conta: se alguém usa o app
// em mais de um aparelho, escolhe em cada um. Usado tanto pelo Início
// (pages/dashboard.js) quanto pela navegação abaixo (barra de baixo some
// quando o Início novo está ativo — ver renderNavigation).
const INICIO_CLASSICO_KEY = 'apv_inicio_classico';
export function useClassicInicio() {
    try { return localStorage.getItem(INICIO_CLASSICO_KEY) === '1'; } catch (e) { return false; }
}
export function setClassicInicio(value) {
    try { localStorage.setItem(INICIO_CLASSICO_KEY, value ? '1' : '0'); } catch (e) { /* sem localStorage, não tem persistência mesmo */ }
}

const _loadedStyles = new Set();
// Vão eager no index.html (ver build.js) — nunca carregar sob demanda.
const EAGER_STYLES = new Set(['visits', 'proposals', 'funil']);

export function ensureStyles(name, attempt) {
    if (EAGER_STYLES.has(name) || _loadedStyles.has(name)) return;
    _loadedStyles.add(name);
    const manifest = (typeof window !== 'undefined' && window.__ASSET_MANIFEST__) || {};
    const baseHref = manifest['css/' + name] || `./${name}.css`;
    attempt = attempt || 1;
    // Tentativas seguintes levam cache-buster: fura um cache do SW/HTTP que
    // tenha guardado uma resposta ruim (o caso "carrega mas fica sem estilo"
    // que nem o onerror pegava — onload dispara igual pra um 200 vazio).
    const href = attempt === 1
        ? baseHref
        : baseHref + (baseHref.indexOf('?') > -1 ? '&' : '?') + 'r=' + attempt;

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;

    let settled = false;
    const retry = () => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        link.remove();
        _loadedStyles.delete(name);
        // Até 3 novas tentativas com espera crescente; depois libera pra
        // próxima navegação tentar de novo (sem loop infinito).
        if (attempt < 4) setTimeout(() => ensureStyles(name, attempt + 1), 500 * attempt);
    };
    link.onerror = retry;
    link.onload = () => {
        clearTimeout(watchdog);
        // Confirma que as regras entraram — um SW com cache furado pode
        // devolver 200 com corpo vazio, e aí o onload dispara "com sucesso".
        try {
            const sheet = [...document.styleSheets].find((s) => s.ownerNode === link);
            if (sheet && (!sheet.cssRules || sheet.cssRules.length > 0)) { settled = true; return; }
        } catch (e) { settled = true; return; /* mesma origem, não deve cair aqui */ }
        retry();
    };
    // Rede pendurada (nem onload nem onerror): tenta de novo depois de 4s.
    const watchdog = setTimeout(retry, 4000);

    document.head.appendChild(link);
}

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    _installPrompt = e;
    const btn = document.getElementById('header-install-btn');
    if (btn) btn.style.display = '';
});


// Ícones em SVG (não emoji) pra renderizar igual em qualquer SO/navegador —
// usado pela navegação (sidebar/bottom nav) e também pelos cards de atalho
// do Início (ver renderAcessarSection em pages/dashboard.js), pra manter o
// mesmo ícone de cada tela em todo canto do app.
// Comodato de Equipamento desligado pra todo mundo (pedido do admin em
// 15/12/2026): o painel some do menu e do Início, e as rotas 'comodatos',
// 'comodato-preencher' e 'comodato-conferencia' (o link do Kadu) voltam pro
// Início (ver app.js); nos Lembretes some o botão "Enviar link pro Kadu".
// Dados e servidor continuam — pra religar tudo é só voltar isto pra true.
export const COMODATOS_TELA_ATIVA = false;

export const NAV_ICON_SVG = {
    dashboard: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"/></svg>',
    visits: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="16" x2="15" y2="16"/></svg>',
    calendar: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    proposals: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
    funil: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="20" x2="6" y2="16"/><line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/></svg>',
    contratos: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/></svg>',
    manutencao: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
    report: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
    radar: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="10"/><line x1="12" y1="12" x2="19" y2="5"/></svg>',
    admin: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    campanhas: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07l1.5-1.5"/></svg>',
    notificacoes: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
    lembretes: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2"/><path d="M5 3 2 6"/><path d="M22 6l-3-3"/></svg>',
    comodatos: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16.5 9.4 7.55 4.24"/><path d="M3.29 7 12 12l8.71-5"/><path d="M12 22V12"/><path d="M20 16.68V7.32a2 2 0 0 0-1-1.73l-6-3.46a2 2 0 0 0-2 0l-6 3.46a2 2 0 0 0-1 1.73v9.36a2 2 0 0 0 1 1.73l6 3.46a2 2 0 0 0 2 0l6-3.46a2 2 0 0 0 1-1.73Z"/></svg>'
};

export function renderNavigation() {
    const bottomNav = document.getElementById('bottom-nav');
    if (!bottomNav) return;
    const isDesktop = window.innerWidth >= 1024;

    if (_navBuilt) {
        bottomNav.querySelectorAll('.nav-btn[data-page]').forEach(btn => {
            btn.classList.toggle('active', isNavActive(btn.dataset.page));
        });
        document.getElementById('mobile-extra-menu')?.querySelectorAll('.nav-btn[data-page]').forEach(btn => {
            btn.classList.toggle('active', isNavActive(btn.dataset.page));
        });
        return;
    }
    _navBuilt = true;

    // Desktop sidebar: all items (inclui Contratos); Mobile bottom nav: sem Contratos (menu já cheio) — acessível via link no Dashboard.
    // Telas escondidas por usuário (Admin → editar usuário) — Início nunca
    // some, é a home; Radar/Admin têm seus próprios controles abaixo.
    const telasBloqueadas = (state.currentUser && state.currentUser.telasBloqueadas) || [];
    const allNavItems = [
        { id: 'dashboard', label: 'Início',        icon: NAV_ICON_SVG.dashboard },
        { id: 'notificacoes', label: 'Notificações', icon: NAV_ICON_SVG.notificacoes },
        { id: 'visits',    label: 'Visitas',        icon: NAV_ICON_SVG.visits },
        { id: 'calendar',  label: 'Agenda',         icon: NAV_ICON_SVG.calendar },
        { id: 'lembretes', label: 'Lembretes',      icon: NAV_ICON_SVG.lembretes },
        { id: 'proposals', label: 'Propostas',      icon: NAV_ICON_SVG.proposals },
        { id: 'funil',     label: 'Funil',          icon: NAV_ICON_SVG.funil },
        { id: 'contratos', label: 'Contratos',      icon: NAV_ICON_SVG.contratos },
        { id: 'manutencao', label: 'Manutenção',    icon: NAV_ICON_SVG.manutencao },
        { id: 'report',    label: 'Relatório',      icon: NAV_ICON_SVG.report }
    ].filter((item) => !telasBloqueadas.includes(item.id));

    if (state.canAccessRadar) {
        allNavItems.push({ id: 'radar', label: 'Radar', icon: NAV_ICON_SVG.radar });
    }

    // Campanhas de atualização: quem cria (admin ou gerente) precisa
    // acessar isso direto, sem passar pela tela de Admin — antes só tinha
    // um botão lá dentro.
    const profileLower = String((state.currentUser && state.currentUser.profile) || '').trim().toLowerCase();
    if (profileLower === 'admin' || profileLower === 'gerente') {
        allNavItems.push({ id: 'campanhas', label: 'Campanhas', icon: NAV_ICON_SVG.campanhas });
        if (COMODATOS_TELA_ATIVA) allNavItems.push({ id: 'comodatos', label: 'Comodatos', icon: NAV_ICON_SVG.comodatos });
    }

    if (profileLower === 'admin') {
        allNavItems.push({ id: 'admin', label: 'Admin', icon: NAV_ICON_SVG.admin });
    }

    // Desktop: sidebar com tudo. Mobile com o Início clássico: barra de
    // baixo só com os itens mais usados no dia a dia (senão fica apertado
    // demais numa tela de celular) — o resto (Contratos, Relatório, Radar)
    // fica na gaveta do botão ☰, mesmo conjunto que já era assim quando a
    // barra existia. Mobile com o Início NOVO: esse já é o hub central —
    // tudo o resto fica a 1 toque dali (grade "Acessar"), então a barra de
    // baixo vira só o botão de voltar pra lá (nada se perde: o resto segue
    // na gaveta do ☰, só não some duplicado na barra).
    const hubMode = !isDesktop && !useClassicInicio();
    const MOBILE_BAR_IDS = ['dashboard', 'visits', 'calendar', 'proposals', 'funil', 'admin'];
    const mobileItems = hubMode
        ? allNavItems.filter((item) => item.id === 'dashboard')
        : allNavItems.filter((item) => MOBILE_BAR_IDS.includes(item.id));
    const navItems = isDesktop ? allNavItems : mobileItems;
    const drawerItems = isDesktop
        ? allNavItems
        : hubMode
            ? allNavItems.filter((item) => item.id !== 'dashboard')
            : allNavItems.filter((item) => !MOBILE_BAR_IDS.includes(item.id));

    const user = state.currentUser;
    const userInitial = user ? (user.name || user.nomeVendedor || 'U')[0].toUpperCase() : 'U';
    const userName = user ? escapeHtml(user.name || user.nomeVendedor || '') : '';
    const userProfile = user ? escapeHtml(user.profile || '') : '';

    const logoutBtnHtml = `
        <button type="button" class="nav-logout-btn" id="nav-logout" title="Sair">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
            <span class="nav-btn-label">Sair</span>
        </button>`;

    const manualBtnHtml = `
        <button type="button" class="nav-logout-btn nav-manual-btn" data-abrir-manual title="Manual do app">
            <span aria-hidden="true" style="width:18px;text-align:center">📖</span>
            <span class="nav-btn-label">Manual do app</span>
        </button>
        <button type="button" class="nav-logout-btn nav-manual-btn" data-abrir-protecao title="Proteção de dados">
            <span aria-hidden="true" style="width:18px;text-align:center">🔒</span>
            <span class="nav-btn-label">Proteção de dados</span>
        </button>`;

    const escuro = document.documentElement.getAttribute('data-tema') === 'escuro';
    const temaBtnHtml = `
        <button type="button" class="nav-logout-btn nav-tema-btn" data-tema-toggle role="switch" aria-checked="${escuro}" title="${escuro ? 'Voltar ao modo claro' : 'Modo escuro'}">
            <span aria-hidden="true" style="width:18px;text-align:center">${escuro ? '☀️' : '🌙'}</span>
            <span class="nav-btn-label">${escuro ? 'Modo claro' : 'Modo escuro'}</span>
        </button>`;

    const userInfoHtml = (user && isDesktop) ? `
        <div class="nav-user-info">
            <div class="nav-user-ident">
                <div class="nav-user-avatar"><span>${userInitial}</span></div>
                <div class="nav-user-details">
                    <strong>${userName}</strong>
                    <span>${userProfile}</span>
                </div>
            </div>
            ${manualBtnHtml}
            ${temaBtnHtml}
            ${logoutBtnHtml}
        </div>
    ` : '';

    const navBtnHtml = (item) => `
        <button
            id="nav-${item.id}"
            class="nav-btn ${isNavActive(item.id) ? 'active' : ''}"
            data-page="${item.id}"
            data-label="${item.label}"
            type="button"
            title="${item.label}"
        >
            <span class="nav-icon">${item.icon}</span>
            <span class="nav-btn-label">${item.label}</span>
        </button>
    `;

    bottomNav.innerHTML = navItems.map(navBtnHtml).join('') + userInfoHtml;

    bottomNav.querySelectorAll('[data-page]').forEach((button) => {
        button.addEventListener('click', () => navigateTo(button.dataset.page));
    });

    // Restore sidebar expanded state on desktop
    if (isDesktop) {
        const expanded = localStorage.getItem('sidebar_expanded') === '1';
        if (expanded) { bottomNav.classList.add('sidebar-expanded'); }
        applySidebarWidthVar(expanded);
    }

    // Menu do mobile — itens que não cabem na barra de baixo (Contratos,
    // Relatório, Radar). Aberto pelo ☰ do cabeçalho (ver initSidebarToggle).
    const extraMenu = document.getElementById('mobile-extra-menu');
    if (extraMenu && !isDesktop) {
        const heading = '<p class="mobile-extra-menu-heading">Mais opções</p>';
        // "Sair" fica no fim da gaveta — no mobile essa é a única saída de
        // logout (a bottom-nav não tem espaço; o header não tem menu).
        extraMenu.innerHTML = heading + drawerItems.map(navBtnHtml).join('')
            + '<div class="mobile-extra-menu-divider"></div>' + manualBtnHtml + temaBtnHtml + logoutBtnHtml;
        extraMenu.querySelectorAll('[data-page]').forEach((button) => {
            button.addEventListener('click', () => {
                navigateTo(button.dataset.page);
                closeMobileExtraMenu();
            });
        });
    } else if (extraMenu && drawerItems.length) {
        extraMenu.innerHTML = drawerItems.map(navBtnHtml).join('');
        extraMenu.querySelectorAll('[data-page]').forEach((button) => {
            button.addEventListener('click', () => {
                navigateTo(button.dataset.page);
                closeMobileExtraMenu();
            });
        });
    }

    document.querySelectorAll('#nav-logout').forEach((btn) => btn.addEventListener('click', logout));
    document.querySelectorAll('[data-abrir-manual]').forEach((btn) => btn.addEventListener('click', () => {
        try { closeMobileExtraMenu(); } catch (e) { /* sem gaveta */ }
        navigateTo('manual');
    }));
    document.querySelectorAll('[data-abrir-protecao]').forEach((btn) => btn.addEventListener('click', () => {
        try { closeMobileExtraMenu(); } catch (e) { /* sem gaveta */ }
        navigateTo('protecao-dados');
    }));
    document.querySelectorAll('[data-tema-toggle]').forEach((btn) => btn.addEventListener('click', () => {
        aplicarTema(document.documentElement.getAttribute('data-tema') === 'escuro' ? 'claro' : 'escuro');
        renderNavigation();
    }));
}

// Modo escuro / claro deste aparelho (localStorage 'app_tema'). O
// index.html já aplica o salvo antes de desenhar a tela.
export function aplicarTema(tema) {
    const escuro = tema === 'escuro';
    if (escuro) document.documentElement.setAttribute('data-tema', 'escuro');
    else document.documentElement.removeAttribute('data-tema');
    try { localStorage.setItem('app_tema', escuro ? 'escuro' : 'claro'); } catch (e) { /* modo privado */ }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', escuro ? '#0b1120' : '#1E3A8A');
}


export function closeMobileExtraMenu() {
    document.getElementById('mobile-extra-menu')?.classList.remove('open');
    document.getElementById('mobile-extra-overlay')?.classList.remove('open');
}


// O sino abre a tela de Notificações (histórico + pendências) — antes ia
// direto pra Propostas/Funil com base em contagem de atraso, sem passar
// pela tela dedicada que existe hoje.
function handleNotifBellClick() {
    navigateTo('notificacoes');
}


// Número no ícone do app (Badging API) — só funciona com o app aberto/logado
// (sem push/backend nenhum, é só espelhar o que já está em `state`); não
// suportado em todo navegador, daí o "in navigator" antes de chamar.
function updateAppBadge(count) {
    if (!('setAppBadge' in navigator)) return;
    if (count > 0) { navigator.setAppBadge(count).catch(() => {}); }
    else { navigator.clearAppBadge?.().catch(() => {}); }
}


// Lembrete de pendências (propostas/funil atrasados) mostrado quando o app
// está aberto ou volta a ficar visível — sem push real (sem VAPID nem
// trigger no backend), só reaproveita o mesmo dado que já alimenta o sino e
// o badge. Guarda o último total avisado em localStorage pra não repetir a
// mesma notificação a cada navegação; só dispara de novo se o total mudar
// (ex.: mais um item atrasou, ou zerou e depois voltou a ter pendência).
export function checkOverdueNotification(overdueProposals, overdueFunil) {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return;
    const total = (overdueProposals || 0) + (overdueFunil || 0);
    if (total === 0) return;
    if (Notification.permission === 'denied') return;

    const lastNotified = parseInt(localStorage.getItem('last_notified_overdue') || '0', 10);
    if (total === lastNotified) return;

    const fire = () => {
        localStorage.setItem('last_notified_overdue', String(total));
        const parts = [];
        if (overdueProposals > 0) parts.push(`${overdueProposals} proposta${overdueProposals > 1 ? 's' : ''} atrasada${overdueProposals > 1 ? 's' : ''}`);
        if (overdueFunil > 0) parts.push(`${overdueFunil} oportunidade${overdueFunil > 1 ? 's' : ''} no funil sem atualização`);
        navigator.serviceWorker.ready.then((reg) => {
            reg.showNotification('Pendências no Hygicare Visitas', {
                body: parts.join(' · '),
                tag: 'overdue-items',
                icon: './icons/apple-touch-icon.png',
                data: { page: overdueProposals > 0 ? 'proposals' : 'funil' }
            }).catch(() => {});
        }).catch(() => {});
    };

    if (Notification.permission === 'granted') { fire(); }
    else { Notification.requestPermission().then((perm) => { if (perm === 'granted') fire(); }); }
}

// Mesmo padrão do checkOverdueNotification acima, mas pra Clientes
// Principais sem Relatório de Manutenção no mês corrente (ver Admin →
// Listas → Clientes Principais). Comparação por mês+ano (não só a
// contagem) evita reavisar todo santo dia enquanto o número não muda, mas
// ainda assim avisa de novo quando o mês vira — mesmo que a contagem tenha
// ficado igual à do mês anterior por coincidência.
export function checkClientesPrincipaisNotification(pendentes) {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return;
    const total = (pendentes || []).length;
    if (total === 0) return;
    if (Notification.permission === 'denied') return;

    const now = new Date();
    const monthKey = `${now.getFullYear()}-${now.getMonth()}`;
    const lastNotified = localStorage.getItem('last_notified_cp');
    if (lastNotified === `${monthKey}:${total}`) return;

    const fire = () => {
        localStorage.setItem('last_notified_cp', `${monthKey}:${total}`);
        const nomes = pendentes.slice(0, 3).map((c) => c.cliente).join(', ');
        navigator.serviceWorker.ready.then((reg) => {
            reg.showNotification('Clientes principais sem relatório', {
                body: `${total} cliente${total > 1 ? 's' : ''} ainda sem Relatório de Manutenção este mês: ${nomes}${total > 3 ? '...' : ''}`,
                tag: 'clientes-principais-pendentes',
                icon: './icons/apple-touch-icon.png',
                data: { page: 'dashboard' }
            }).catch(() => {});
        }).catch(() => {});
    };

    if (Notification.permission === 'granted') { fire(); }
    else { Notification.requestPermission().then((perm) => { if (perm === 'granted') fire(); }); }
}


export function updateHeaderUI(user) {
    const area = document.getElementById('header-user-area');
    if (!area) { return; }
    if (!user) { area.innerHTML = ''; _headerBuilt = false; updateAppBadge(0); return; }

    const pendingCount = (state.overdueProposals || 0) + (state.overdueFunil || 0);
    updateAppBadge(pendingCount);

    if (_headerBuilt) { return; }
    _headerBuilt = true;

    const initial = (user.name || user.nomeVendedor || 'U')[0].toUpperCase();
    const name    = escapeHtml(user.name || user.nomeVendedor || '');
    const role    = escapeHtml(user.profile || '');
    area.innerHTML = `
        <button class="header-notif-btn" id="header-install-btn" type="button" aria-label="Instalar App" style="display:none" title="Instalar App">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2v13M8 11l4 4 4-4"/><path d="M3 17v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2"/></svg>
        </button>
        <button class="header-notif-btn" id="header-refresh-btn" type="button" aria-label="Atualizar" title="Atualizar">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
        </button>
        <button class="header-notif-btn" id="header-search-btn" type="button" aria-label="Busca global">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        </button>
        <button class="header-notif-btn" id="header-notif" type="button" aria-label="Notificações">
            🔔
        </button>
        <div class="header-user-details">
            <span class="header-user-name">${name}</span>
            <span class="header-user-role">${role}</span>
        </div>
        <div class="header-avatar" id="header-avatar-btn" title="${name}">${initial}</div>
    `;
    document.getElementById('header-refresh-btn').addEventListener('click', refreshCurrentPage);
    document.getElementById('header-notif').addEventListener('click', handleNotifBellClick);
    document.getElementById('header-avatar-btn').addEventListener('click', () => navigateTo('dashboard'));
    document.getElementById('header-search-btn').addEventListener('click', openGlobalSearch);
    const _installBtn = document.getElementById('header-install-btn');
    if (_installBtn) {
        if (_installPrompt) _installBtn.style.display = '';
        _installBtn.addEventListener('click', async () => {
            const used = await consumeInstallPrompt();
            if (used) _installBtn.style.display = 'none';
        });
    }
}

// Pra quem quer oferecer o botão de instalar em outro lugar além do
// header (ex.: o banner do Dashboard) sem duplicar a lógica de
// consumir/zerar o prompt — o evento 'beforeinstallprompt' só dispara
// uma vez, então _installPrompt (acima) é sempre a única instância viva.
export function hasInstallPrompt() { return !!_installPrompt; }
// Devolve o outcome de verdade ('accepted'/'dismissed') em vez de só
// true/false — quem chama (banner, botão do header) precisa saber se a
// pessoa recusou o instalador nativo, pra poder avisar em vez de ficar
// em silêncio como se nada tivesse acontecido.
export async function consumeInstallPrompt() {
    if (!_installPrompt) return null;
    const prompt = _installPrompt;
    _installPrompt = null;
    prompt.prompt();
    const choice = await prompt.userChoice;
    return choice.outcome;
}


// Esconde a barra inferior ao rolar pra baixo (mais espaço pra ler
// lista/detalhe), mostra de novo ao rolar pra cima ou parar. Chamado uma
// vez só no boot (main-content e bottom-nav são elementos persistentes,
// só o conteúdo/innerHTML troca a cada navegação — não precisa reatar isso
// a cada página). Só ativa no mobile: no desktop a barra vira sidebar
// (position:static, ver dashboard.css), onde "esconder" não faz sentido —
// tanto essa checagem quanto um `transform: none !important` lá garantem
// que a sidebar nunca suma por engano.
export function initBottomNavAutoHide() {
    const main = document.getElementById('main-content');
    const nav = document.getElementById('bottom-nav');
    if (!main || !nav) return;

    let lastScrollTop = main.scrollTop;
    let stopTimer = null;
    const isMobile = () => window.innerWidth < 1024;

    main.addEventListener('scroll', () => {
        if (!isMobile()) return;
        const current = main.scrollTop;
        const delta = current - lastScrollTop;

        if (current <= 40) {
            nav.classList.remove('nav-hidden');
        } else if (delta > 6) {
            nav.classList.add('nav-hidden');
            lastScrollTop = current;
        } else if (delta < -6) {
            nav.classList.remove('nav-hidden');
            lastScrollTop = current;
        }

        // Parou de rolar (sem novo evento por um instante) → mostra de novo,
        // pra nunca deixar o usuário "preso" sem acesso à navegação.
        clearTimeout(stopTimer);
        stopTimer = setTimeout(() => nav.classList.remove('nav-hidden'), 800);
    }, { passive: true });

    window.addEventListener('resize', () => {
        if (!isMobile()) nav.classList.remove('nav-hidden');
    });
}


// (Removido) A barra de busca antes ficava fixa no topo e sumia sozinha ao
// rolar — agora ela rola junto com o conteúdo (igual ao card de filtros),
// então não precisa mais de nenhuma lógica de scroll. Mantido como no-op
// pra não quebrar os imports/chamadas existentes.
export function initSearchBarAutoHide() {}


// #app usa CSS Grid pra reservar a coluna da sidebar no desktop
// (grid-template-columns: var(--sidebar-w) 1fr, ver dashboard.css) — mas
// --sidebar-w só era definida uma vez em :root (base.css), sempre com o
// valor colapsado (64px), e nunca atualizada quando a sidebar expande pra
// 220px (#bottom-nav.sidebar-expanded). Resultado: a barra crescia
// visualmente mas a coluna do grid não acompanhava, e a sobra (220-64=156px)
// ficava sobrepondo o início do #main-content (rótulos/campos cobertos) em
// qualquer página que não fosse o Dashboard — só lá "funcionava por acaso"
// porque nada mais tocava nessa variável mesmo. Atualiza a custom property
// no :root nos dois pontos onde o estado expandido é decidido (restauração
// do localStorage no carregamento, e o clique do próprio toggle).
function applySidebarWidthVar(expanded) {
    document.documentElement.style.setProperty('--sidebar-w', expanded ? 'var(--sidebar-expanded)' : 'var(--sidebar-collapsed)');
}

export function initSidebarToggle() {
    const btn = document.getElementById('sidebar-toggle');
    if (!btn || btn.dataset.toggleBound) { return; }
    btn.dataset.toggleBound = '1';
    btn.addEventListener('click', () => {
        // No mobile a barra lateral não existe — o mesmo botão ☰ abre/fecha
        // o menu extra (Contratos/Relatório) em vez de expandir a sidebar.
        if (window.innerWidth < 1024) {
            const menu = document.getElementById('mobile-extra-menu');
            if (menu?.classList.contains('open')) { closeMobileExtraMenu(); }
            else {
                menu?.classList.add('open');
                document.getElementById('mobile-extra-overlay')?.classList.add('open');
            }
            return;
        }
        const nav = document.getElementById('bottom-nav');
        if (!nav) { return; }
        const expanded = nav.classList.toggle('sidebar-expanded');
        localStorage.setItem('sidebar_expanded', expanded ? '1' : '0');
        applySidebarWidthVar(expanded);
    });

    document.getElementById('mobile-extra-overlay')?.addEventListener('click', closeMobileExtraMenu);
}


// Tooltip do item de menu quando a sidebar desktop está recolhida.
// position:fixed + posição calculada via getBoundingClientRect, em vez de
// um ::after absoluto dentro do #bottom-nav — esse container tem
// overflow-y:auto, e por regra do CSS overflow-x não pode ficar "visible"
// sozinho quando o outro eixo tem scroll (vira "auto" e corta do mesmo
// jeito), então o pseudo-elemento antigo sempre saía cortado.
export function initSidebarTooltip() {
    const nav = document.getElementById('bottom-nav');
    if (!nav || nav.dataset.tooltipBound) { return; }
    nav.dataset.tooltipBound = '1';

    const tooltip = document.createElement('div');
    tooltip.className = 'sidebar-tooltip';
    tooltip.id = 'sidebar-tooltip';
    document.body.appendChild(tooltip);

    const show = (btn) => {
        if (window.innerWidth < 1024 || nav.classList.contains('sidebar-expanded')) return;
        const label = btn.dataset.label;
        if (!label) return;
        const rect = btn.getBoundingClientRect();
        tooltip.textContent = label;
        tooltip.style.left = `${rect.right + 8}px`;
        tooltip.style.top = `${rect.top + rect.height / 2}px`;
        tooltip.style.transform = 'translateY(-50%)';
        tooltip.classList.add('visible');
    };
    const hide = () => tooltip.classList.remove('visible');

    nav.addEventListener('mouseover', (e) => {
        const btn = e.target.closest('.nav-btn[data-label]');
        if (btn) show(btn);
    });
    nav.addEventListener('mouseout', (e) => {
        const btn = e.target.closest('.nav-btn[data-label]');
        if (btn) hide();
    });
    nav.addEventListener('focusin', (e) => {
        const btn = e.target.closest('.nav-btn[data-label]');
        if (btn) show(btn);
    });
    nav.addEventListener('focusout', (e) => {
        const btn = e.target.closest('.nav-btn[data-label]');
        if (btn) hide();
    });
}


export function isNavActive(navId) {
    if (navId === 'visits') {
        return ['visits', 'visit-new', 'visit-detail', 'visit-edit'].includes(state.currentPage);
    }
    if (navId === 'calendar') {
        return state.currentPage === 'calendar';
    }
    if (navId === 'proposals') {
        return ['proposals', 'proposal-new', 'proposal-detail', 'proposal-edit'].includes(state.currentPage);
    }
    if (navId === 'funil') {
        return ['funil', 'funil-new', 'funil-detail', 'funil-edit'].includes(state.currentPage);
    }
    if (navId === 'contratos') {
        return ['contratos', 'contrato-new', 'contrato-detail', 'contrato-edit'].includes(state.currentPage);
    }
    if (navId === 'manutencao') {
        return ['manutencao', 'manutencao-new', 'manutencao-detail', 'manutencao-edit',
            'relatorio-tecnico', 'relatorio-tecnico-new', 'relatorio-tecnico-detail', 'relatorio-tecnico-edit'].includes(state.currentPage);
    }
    return state.currentPage === navId;
}


export function initSessionExpiry() {
    const SESSION_MS = 8 * 60 * 60 * 1000;
    let _idleTimer = null;
    function resetTimer() {
        clearTimeout(_idleTimer);
        if (!state.currentUser) return;
        if (state.currentUser.noExpiry === true) return;
        _idleTimer = setTimeout(() => {
            showToast('Sessão expirada por inatividade.', true);
            setTimeout(() => logout(), 2000);
        }, SESSION_MS);
    }
    ['click','keydown','touchstart','scroll'].forEach(ev => {
        document.addEventListener(ev, resetTimer, { passive: true, capture: true });
    });
    resetTimer();
}

// ── Hover prefetch on nav ────────────────────────────────────────

export function initNavHoverPrefetch() {
    const prefetched = new Set();

    // Prefetch listas ao hover nos botões de nav
    document.addEventListener('mouseover', (e) => {
        const btn = e.target.closest('[data-page]');
        if (!btn || !state.currentUser) return;
        const page = btn.dataset.page;
        if (prefetched.has(page)) return;
        prefetched.add(page);
        if (page === 'visits')         import('../pages/visits.js').then((m) => m.getVisits()).catch(() => {});
        else if (page === 'proposals') import('../pages/proposals.js').then((m) => m.getProposals()).catch(() => {});
        else if (page === 'funil')     import('../pages/funil.js').then((m) => m.getFunil()).catch(() => {});
    });

    // Prefetch formData ao hover em botões de nova visita/proposta/funil (desktop)
    const _FORM_BTN_IDS = new Set(['qa-new-visit','qa-new-proposal','qa-new-funil',
        'btn-new-visit','btn-new-proposal','btn-new-funil','empty-new-visit']);
    document.addEventListener('mouseover', (e) => {
        if (!state.currentUser || state.formData) return;
        const btn = e.target.closest('button, a');
        if (!btn) return;
        const text = (btn.textContent || '').toLowerCase();
        if (_FORM_BTN_IDS.has(btn.id) ||
            text.includes('nova visita') || text.includes('nova proposta') ||
            text.includes('nova oportunidade') || text.includes('novo funil')) {
            ensureFormData().catch(() => {});
        }
    });

    // Prefetch formData ao tocar em mobile (touchstart dispara antes do click)
    document.addEventListener('touchstart', (e) => {
        if (!state.currentUser || state.formData) return;
        const btn = e.target.closest('button');
        if (!btn) return;
        if (_FORM_BTN_IDS.has(btn.id)) {
            ensureFormData().catch(() => {});
        }
    }, { passive: true });
}

// ── Pull-to-refresh ──────────────────────────────────────────────

// Desativado a pedido do usuário — o gesto de puxar a tela pra baixo
// disparava um recarregamento sem querer, com muita frequência. Os dados já
// sincronizam sozinhos ao entrar em cada tela; quem quiser forçar na hora
// ainda tem o botão de atualizar no cabeçalho. Chamadas existentes (5
// telas) ficam intactas — viram no-op — pra não precisar mexer em cada uma.
export function initPullToRefresh() {}

// ── CSV export ───────────────────────────────────────────────────

export function renderBreadcrumb(items) {
    const parts = items.map((item, i) => {
        if (i < items.length - 1 && item.page) {
            return `<button class="breadcrumb-link" data-page="${escapeHtml(item.page)}" type="button">${escapeHtml(item.label)}</button>`;
        }
        return `<span class="breadcrumb-current">${escapeHtml(item.label)}</span>`;
    }).join('<span class="breadcrumb-sep">›</span>');
    return `<nav class="breadcrumb" aria-label="Navegação">${parts}</nav>`;
}

// ── Global search ────────────────────────────────────────────────

// Busca rápida (lupa do cabeçalho): uma caixa só que acha ações
// ("Nova visita", "Agenda"...), clientes e registros de Visitas, Propostas,
// Funil, Contratos e Manutenção já carregados no aparelho — sem chamar o
// servidor. Ignora acento e maiúscula. Setas ↑/↓ + Enter no teclado.
// Só aparece o que a pessoa pode abrir (telas escondidas e permissão de
// criar proposta/funil respeitadas).
export function openGlobalSearch() {
    const existing = document.getElementById('global-search-modal');
    if (existing) { existing.remove(); return; }
    const modal = document.createElement('div');
    modal.id = 'global-search-modal';
    modal.className = 'global-search-modal';
    modal.innerHTML = `
        <div class="global-search-inner" role="dialog" aria-modal="true" aria-label="Busca rápida">
            <div class="global-search-bar">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                <input type="search" id="global-search-input" placeholder="Buscar cliente, proposta, ação..." autocomplete="off" enterkeyhint="go" aria-controls="global-search-results">
                <button type="button" class="global-search-close" id="global-search-close" aria-label="Fechar">✕</button>
            </div>
            <div id="global-search-results" class="global-search-results" role="listbox"></div>
        </div>
    `;
    document.body.appendChild(modal);
    const input = document.getElementById('global-search-input');
    setTimeout(() => input?.focus(), 50);
    const fechar = () => { modal.remove(); document.removeEventListener('keydown', onKey, true); };
    document.getElementById('global-search-close').addEventListener('click', fechar);
    modal.addEventListener('click', (e) => { if (e.target === modal) fechar(); });

    const bloqueadas = (state.currentUser && state.currentUser.telasBloqueadas) || [];
    const pode = (id) => !bloqueadas.includes(id);
    const semAcento = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const casa = (q, campos) => campos.some((c) => semAcento(c).includes(q));
    const tc = (x) => titleCase(String(x || ''));

    const acoes = [
        pode('visits') && { icone: '➕', titulo: 'Nova visita', sub: 'Registrar visita a um cliente', ir: ['visit-new'], chaves: 'nova visita registrar' },
        pode('proposals') && state.canCreateProposalFunil && { icone: '📄', titulo: 'Nova proposta', sub: 'Criar proposta', ir: ['proposal-new'], chaves: 'nova proposta criar' },
        pode('funil') && state.canCreateProposalFunil && { icone: '📊', titulo: 'Nova oportunidade', sub: 'Adicionar ao Funil', ir: ['funil-new'], chaves: 'nova oportunidade funil prospeccao' },
        pode('calendar') && { icone: '📅', titulo: 'Agenda', sub: 'Compromissos e retornos', ir: ['calendar'], chaves: 'agenda retornos calendario' },
        pode('lembretes') && { icone: '⏰', titulo: 'Lembretes', sub: 'Tarefas com data', ir: ['lembretes'], chaves: 'lembretes tarefas' },
        pode('proposals') && { icone: '📄', titulo: 'Propostas', sub: 'Ver todas', ir: ['proposals'], chaves: 'propostas lista' },
        pode('funil') && { icone: '📊', titulo: 'Funil', sub: 'Ver oportunidades', ir: ['funil'], chaves: 'funil oportunidades' },
        pode('contratos') && { icone: '📑', titulo: 'Contratos', sub: 'Ver contratos', ir: ['contratos'], chaves: 'contratos' },
        pode('notificacoes') && { icone: '🔔', titulo: 'Notificações', sub: 'Avisos e pendências', ir: ['notificacoes'], chaves: 'notificacoes avisos pendencias' },
        { icone: '📖', titulo: 'Manual do app', sub: 'Como usar cada tela', ir: ['manual'], chaves: 'manual ajuda como usar duvidas' },
        { icone: '🔒', titulo: 'Proteção de dados', sub: 'O que o app guarda e como protege', ir: ['protecao-dados'], chaves: 'protecao dados privacidade seguranca lgpd senha' }
    ].filter(Boolean);

    const item = (o) => `<button class="gs-result-item" type="button" role="option" data-type="${escapeHtml(o.ir[0])}" ${o.ir[1] ? `data-opts="${escapeHtml(JSON.stringify(o.ir[1]))}"` : ''}>
            <span class="gs-result-icon" aria-hidden="true">${o.icone}</span>
            <span class="gs-result-text"><strong>${escapeHtml(o.titulo || '-')}</strong>${o.sub ? `<span>${escapeHtml(o.sub)}</span>` : ''}</span>
            ${o.selo || ''}
        </button>`;
    const grupo = (rotulo, itens) => itens.length ? `<div class="gs-group-label">${escapeHtml(rotulo)}</div>${itens.map(item).join('')}` : '';

    const resultsEl = document.getElementById('global-search-results');
    let ativo = -1;
    const marcar = (i) => {
        const itens = resultsEl.querySelectorAll('.gs-result-item');
        if (!itens.length) { ativo = -1; return; }
        ativo = (i + itens.length) % itens.length;
        itens.forEach((el, k) => { el.classList.toggle('is-active', k === ativo); el.setAttribute('aria-selected', String(k === ativo)); });
        itens[ativo].scrollIntoView({ block: 'nearest' });
    };
    const ligar = () => {
        resultsEl.querySelectorAll('.gs-result-item').forEach((btn) => {
            btn.addEventListener('click', () => {
                fechar();
                const opts = btn.dataset.opts ? JSON.parse(btn.dataset.opts) : {};
                navigateTo(btn.dataset.type, opts);
            });
        });
        marcar(0);
    };

    const render = (q) => {
        const query = semAcento(q.trim());
        if (query.length < 2) {
            const recentes = [];
            try {
                const eu = semAcento(state.currentUser && state.currentUser.name);
                const vistos = new Set();
                (state.visits || []).map(normalizeVisit)
                    .filter((v) => semAcento(v.vendedorGerente) === eu && v.cliente)
                    .sort((x, y) => (parseDisplayDate(y.dataVisita)?.getTime() || 0) - (parseDisplayDate(x.dataVisita)?.getTime() || 0))
                    .forEach((v) => { const k = semAcento(v.cliente); if (!vistos.has(k) && vistos.size < 4) { vistos.add(k); recentes.push(v); } });
            } catch (e) { /* sem visitas carregadas: só as ações */ }
            resultsEl.innerHTML = grupo('Ações', acoes.slice(0, 5))
                + (pode('cliente-360') ? grupo('Clientes recentes', recentes.map((v) => ({ icone: '👤', titulo: tc(v.cliente), sub: [tc(v.cidade), v.dataVisita ? `última visita ${v.dataVisita}` : ''].filter(Boolean).join(' · '), ir: ['cliente-360', { cliente: v.cliente }] }))) : '')
                + '<p class="gs-dica">Digite o nome de um cliente, cidade ou ação</p>';
            ligar();
            return;
        }
        const ac = acoes.filter((a) => casa(query, [a.titulo, a.chaves]));
        const visits = pode('visits') ? (state.visits || []).map(normalizeVisit).filter((n) => casa(query, [n.cliente, n.cidade, n.tipoVisita, n.vendedorGerente, n.observacao])) : [];
        const proposals = pode('proposals') ? (state.proposals || []).map(normalizeProposal).filter((n) => casa(query, [n.cliente, n.cidade, n.produto, n.foco, n.vendedor, n.status])) : [];
        const funil = pode('funil') ? (state.funil || []).filter((f) => casa(query, [f.cliente, f.status, f.vendedor, f.cidade, f.foco])) : [];
        const contratos = pode('contratos') ? (state.contratos || []).map(normalizeContrato).filter((n) => casa(query, [n.cliente, n.cidade, n.vendedor])) : [];
        const manutencoes = pode('manutencao') ? (state.manutencoes || []).map(normalizeManutencao).filter((n) => casa(query, [n.cliente, n.cidade, n.tecnico])) : [];

        // Clientes distintos que batem pelo nome (abre o Cliente 360°).
        const clientes = [];
        if (pode('cliente-360')) {
            const vistos = new Map();
            [...visits.map((v) => [v.cliente, v.cidade]), ...proposals.map((p) => [p.cliente, p.cidade]), ...funil.map((f) => [f.cliente, f.cidade]), ...contratos.map((c) => [c.cliente, c.cidade])]
                .forEach(([c, cid]) => {
                    if (!c || !semAcento(c).includes(query)) return;
                    const k = semAcento(c);
                    const atual = vistos.get(k) || { cliente: c, cidade: cid, n: 0 };
                    atual.n++; vistos.set(k, atual);
                });
            clientes.push(...Array.from(vistos.values()).sort((a, b) => b.n - a.n).slice(0, 4));
        }

        const total = ac.length + clientes.length + visits.length + proposals.length + funil.length + contratos.length + manutencoes.length;
        if (!total) {
            resultsEl.innerHTML = `<div class="gs-vazio"><span aria-hidden="true">🔍</span><strong>Nada encontrado para “${escapeHtml(q.trim())}”</strong><span>A busca olha o que já está carregado no aparelho. Confira a grafia ou tente só um pedaço do nome.</span></div>`;
            ativo = -1;
            return;
        }
        const seloProp = (n) => `<span class="${proposalStatusClass(n.status, n.atrasada)} gs-selo">${escapeHtml(n.status || '-')}</span>`;
        const seloFunil = (f) => f.status ? `<span class="status-pill funil-status-${escapeHtml(String(f.status).toLowerCase())} gs-selo">${escapeHtml(f.status)}</span>` : '';
        resultsEl.innerHTML = grupo('Ações', ac.slice(0, 3))
            + grupo('Clientes', clientes.map((c) => ({ icone: '👤', titulo: tc(c.cliente), sub: [tc(c.cidade), `${c.n} registro${c.n === 1 ? '' : 's'}`].filter(Boolean).join(' · '), ir: ['cliente-360', { cliente: c.cliente }] })))
            + grupo(`Propostas${proposals.length > 4 ? ` · ${proposals.length}` : ''}`, proposals.slice(0, 4).map((n) => ({ icone: '📄', titulo: tc(n.cliente), sub: [n.foco || n.produto, n.data].filter(Boolean).join(' · '), selo: seloProp(n), ir: ['proposal-detail', { id: n.id }] })))
            + grupo(`Funil${funil.length > 4 ? ` · ${funil.length}` : ''}`, funil.slice(0, 4).map((f) => ({ icone: '📊', titulo: tc(f.cliente), sub: [f.foco, tc(f.cidade)].filter(Boolean).join(' · '), selo: seloFunil(f), ir: ['funil-detail', { id: String(f.id || '') }] })))
            + grupo(`Visitas${visits.length > 4 ? ` · ${visits.length}` : ''}`, visits.slice(0, 4).map((n) => ({ icone: '📋', titulo: tc(n.cliente), sub: [n.dataVisita, n.tipoVisita].filter(Boolean).join(' · '), ir: ['visit-detail', { id: n.id }] })))
            + grupo('Contratos', contratos.slice(0, 4).map((n) => ({ icone: '📑', titulo: tc(n.cliente), sub: tc(n.cidade), selo: n.vencido ? '<span class="status-pill status-overdue gs-selo">Vencido</span>' : '', ir: ['contrato-detail', { id: n.id }] })))
            + grupo('Manutenção', manutencoes.slice(0, 4).map((n) => ({ icone: '🔧', titulo: tc(n.cliente), sub: [tc(n.cidade), n.data].filter(Boolean).join(' · '), ir: ['manutencao-detail', { id: n.id }] })));
        ligar();
    };
    const searchFn = debounce(render, 150);
    render('');
    input.addEventListener('input', (e) => searchFn(e.target.value));
    function onKey(e) {
        if (!document.getElementById('global-search-modal')) { document.removeEventListener('keydown', onKey, true); return; }
        if (e.key === 'Escape') { e.preventDefault(); fechar(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); marcar(ativo + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); marcar(ativo - 1); }
        else if (e.key === 'Enter') {
            const alvo = resultsEl.querySelectorAll('.gs-result-item')[ativo];
            if (alvo) { e.preventDefault(); alvo.click(); }
        }
    }
    document.addEventListener('keydown', onKey, true);
}

// ── Inline status editor (proposals) ────────────────────────────

// Sem botão pra clicar: a versão nova é aplicada sozinha, mas só quando
// for seguro (senão o reload apaga o que a pessoa ainda não salvou —
// aconteceu de um vendedor perder um comentário assim). "Seguro" = nenhum
// formulário aberto/campo com foco, E num momento em que o reload não
// atrapalha: a aba foi pra segundo plano, ou a pessoa acabou de trocar de
// tela (navigateTo chama aqui). Antes também aplicava em qualquer
// "focusout" (tocar num botão já dispara) e assim que a versão chegava —
// o app recarregava no meio do uso e reabria sempre no Início, o que pra
// quem usava parecia "abri a tela e ela voltou sozinha".
let pendingWorker = null;
export function aplicarAtualizacaoPendente() {
    if (!pendingWorker) return;
    if (_FORM_PAGES.has(state.currentPage) || state.inPlaceEditActive || state.formDirty) return;
    const active = document.activeElement;
    const isEditing = active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) && document.visibilityState === 'visible';
    if (isEditing) return;
    const worker = pendingWorker;
    pendingWorker = null;
    worker.postMessage({ type: 'SKIP_WAITING' });
}

export function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) { return; }

    // Primeira instalação (aba ainda sem service worker): o "controllerchange"
    // dela não é versão nova nenhuma — a página já veio da rede. Recarregar
    // aí só fazia o app piscar e voltar pro começo logo no primeiro acesso.
    const tinhaController = !!navigator.serviceWorker.controller;
    let refreshing = false;
    // When the new SW takes over, reload so stale cached JS/CSS don't linger.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing || !tinhaController) { return; }
        refreshing = true;
        // Reabre a tela em que a pessoa está AGORA (lida só neste instante:
        // se ela tocou em outra tela no meio do caminho, é essa que vale).
        // (A Agenda guarda o dia/filtro aberto no próprio history.state.)
        const hs = window.history.state;
        const opcoes = (hs && hs.page === state.currentPage && hs.options) || state.opcoesAtuais;
        guardarTelaParaRecarga(state.currentUser ? state.currentPage : null, opcoes);
        window.location.reload();
    });

    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') aplicarAtualizacaoPendente(); });
    // Aba em segundo plano quando a versão nova chega: aplica já (ninguém
    // está olhando). Visível: fica esperando a próxima troca de tela.
    const aplicarSeOculto = () => { if (document.visibilityState === 'hidden') aplicarAtualizacaoPendente(); };

    navigator.serviceWorker.register('./sw.js').then((registration) => {
        const notifyIfWaiting = () => {
            if (registration.waiting && navigator.serviceWorker.controller) {
                pendingWorker = registration.waiting;
                aplicarSeOculto();
            }
        };
        notifyIfWaiting();

        registration.addEventListener('updatefound', () => {
            const installing = registration.installing;
            if (!installing) { return; }
            installing.addEventListener('statechange', () => {
                if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                    pendingWorker = installing;
                    aplicarSeOculto();
                }
            });
        });

        // Verifica se ha uma versao nova sempre que a aba volta a ficar visivel
        // (usuario reabre o app depois de um tempo) — sem isso, uma aba PWA
        // deixada aberta o dia todo nunca percebe um novo deploy sozinha.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') { registration.update().catch(() => {}); }
        });
    }).catch(() => {});
}


export function initOfflineBanner() {
    const wifiOffIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55M5 12.55a10.94 10.94 0 0 1 5.17-2.39M10.71 5.05A16 16 0 0 1 22.56 9M1.42 9a15.91 15.91 0 0 1 4.7-2.88M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01"/></svg>`;
    let banner = null;
    function getBanner() {
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'offline-banner';
            banner.innerHTML = `${wifiOffIcon} Você está offline — exibindo dados salvos`;
            document.body.appendChild(banner);
        }
        return banner;
    }
    function show() { getBanner().classList.add('visible'); }
    function hide() { if (banner) banner.classList.remove('visible'); }
    window.addEventListener('online', hide);
    window.addEventListener('offline', show);
    if (!navigator.onLine) show();
}


export function updateProposalsBadge(count) {
    const btn = document.getElementById('nav-proposals');
    if (!btn) { return; }
    let badge = btn.querySelector('.nav-badge');
    if (count > 0) {
        const label = count > 99 ? '99+' : String(count);
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'nav-badge';
            btn.appendChild(badge); // append AFTER icon+label so layout is not affected
        }
        badge.textContent = label;
    } else if (badge) {
        badge.remove();
    }
}


export function updateFunilBadge(count) {
    const btn = document.getElementById('nav-funil');
    if (!btn) { return; }
    let badge = btn.querySelector('.nav-badge');
    if (count > 0) {
        const label = count > 99 ? '99+' : String(count);
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'nav-badge';
            btn.appendChild(badge);
        }
        badge.textContent = label;
    } else if (badge) {
        badge.remove();
    }
}


export function updateNotificacoesBadge(count) {
    const btn = document.getElementById('nav-notificacoes');
    if (btn) {
        let badge = btn.querySelector('.nav-badge');
        if (count > 0) {
            const label = count > 99 ? '99+' : String(count);
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'nav-badge';
                btn.appendChild(badge);
            }
            badge.textContent = label;
        } else if (badge) {
            badge.remove();
        }
    }
    // O sino do cabeçalho usa a mesma contagem de não lidas — um único
    // "isso precisa da sua atenção", sem outro número/critério próprio.
    // Mostra o número (não só uma bolinha) pra dar noção de urgência de
    // longe, igual o badge do menu já faz.
    const notifBtn = document.getElementById('header-notif');
    if (notifBtn) {
        let dot = notifBtn.querySelector('.header-notif-dot');
        if (count > 0) {
            const antes = dot ? parseInt(dot.textContent, 10) || 0 : 0;
            if (!dot) {
                dot = document.createElement('span');
                dot.className = 'header-notif-dot';
                notifBtn.appendChild(dot);
            }
            dot.textContent = count > 99 ? '99+' : String(count);
            // Chegou notificação nova (o número subiu): o sino balança.
            if (count > antes && window.__sinoJaContou) balancarSino();
            window.__sinoJaContou = true;
        } else if (dot) {
            dot.remove();
        }
    }
}

// Busca só a contagem de não lidas (mesma lista que a tela de Notificações
// usa) pra acender o número no menu mesmo antes de abrir a tela — chamado
// do Dashboard, igual updateProposalsBadge/updateFunilBadge.
// fillDashboard roda 2x por visita (cache + dado fresco) — sem esse
// intervalo mínimo, isso virava 2 chamadas por visita à Home, de todo
// vendedor, só pra um número no menu. 20s é mais que suficiente pra não
// duplicar dentro da mesma visita, sem atrasar perceptivelmente um badge
// novo aparecendo.
let _lastNotifBadgeCheck = 0;
export async function refreshNotificacoesBadge() {
    if (Date.now() - _lastNotifBadgeCheck < 20000) return;
    _lastNotifBadgeCheck = Date.now();
    try {
        const r = await callAPI('getNotificacoes', { user: state.currentUser });
        if (r && r.status === 'success') {
            updateNotificacoesBadge(r.naoLidas || 0);
            maybeShowAvisosPedidos(r.notificacoes || []);
        }
    } catch (e) { /* badge é só um extra visual */ }
}

// Avisos que alguém pediu pra mandar pra esta pessoa ("Notificar usuário"
// na Visita, "Notificar outros usuários" na Agenda/Funil/Propostas, aviso
// manual do admin/gerente) aparecem numa janela assim que o app abre, em
// vez de ficarem só na tela de Notificações. Os automáticos (resumo
// diário, lembretes — tipo 'aviso') não entram aqui. Uma vez por abertura
// do app: "Depois" fecha e só volta a mostrar (o que ainda não foi lido)
// na próxima vez que o app for aberto.
const TIPOS_AVISO_PEDIDO = new Set(['visita', 'registro', 'manual']);
let _avisosPedidosMostrados = false;
function maybeShowAvisosPedidos(notificacoes) {
    if (_avisosPedidosMostrados) return;
    if (['login', 'forgot-password', 'campanha-preencher'].includes(state.currentPage)) return;
    const pendentes = notificacoes.filter((n) => !n.lida && TIPOS_AVISO_PEDIDO.has(n.tipo));
    if (!pendentes.length || document.querySelector('.avisos-pedidos-overlay')) return;
    _avisosPedidosMostrados = true;

    const marcarLidas = (ids) => Promise.all(ids.map((id) => callAPI('marcarNotificacaoLida', { id, user: state.currentUser }).catch(() => {})));
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay avisos-pedidos-overlay';
    overlay.innerHTML = `
        <div class="modal-card avisos-pedidos-card" role="dialog" aria-modal="true" aria-labelledby="avisos-pedidos-titulo">
            <h3 id="avisos-pedidos-titulo">🔔 ${pendentes.length === 1 ? 'Você tem 1 aviso novo' : `Você tem ${pendentes.length} avisos novos`}</h3>
            <div class="avisos-pedidos-list">
                ${pendentes.slice(0, 10).map((n) => `
                    <button type="button" class="avisos-pedidos-item" data-aviso-id="${escapeHtml(n.id)}">
                        <span class="avisos-pedidos-text">
                            <strong>${escapeHtml(n.titulo || 'Aviso')}</strong>
                            ${n.corpo ? `<span>${escapeHtml(n.corpo)}</span>` : ''}
                            ${n.criadaEm ? `<small>${escapeHtml(n.criadaEm)}</small>` : ''}
                        </span>
                        <span class="avisos-pedidos-abrir">Abrir ›</span>
                    </button>`).join('')}
            </div>
            ${pendentes.length > 10 ? `<p class="helper-text">E mais ${pendentes.length - 10} na tela de Notificações.</p>` : ''}
            <div class="avisos-pedidos-actions">
                <button type="button" class="secondary-button" id="avisos-pedidos-depois">Depois</button>
                <button type="button" class="primary-button" id="avisos-pedidos-ok">Marcar como lidos</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#avisos-pedidos-depois').addEventListener('click', close);
    overlay.querySelector('#avisos-pedidos-ok').addEventListener('click', async () => {
        close();
        await marcarLidas(pendentes.map((n) => n.id));
        _lastNotifBadgeCheck = 0;
        refreshNotificacoesBadge();
    });
    overlay.querySelectorAll('[data-aviso-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const n = pendentes.find((x) => x.id === btn.dataset.avisoId);
            close();
            if (!n) return;
            marcarLidas([n.id]).then(() => { _lastNotifBadgeCheck = 0; refreshNotificacoesBadge(); });
            navigateTo(n.page || 'notificacoes', n.params || {});
        });
    });
}

