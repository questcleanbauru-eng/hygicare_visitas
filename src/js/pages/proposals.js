import { comemorarGanhamos, destacarQuandoAparecer } from '../utils/efeitos.js';
import { state, navigateTo, goBackOrTo, voltarParaDetalhe, navegacaoAtiva } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData, getSyncTimestamp, setSyncTimestamp, mergeById, attemptOrQueue, listaEmMemoria } from '../api.js';
import {
    escapeHtml, isAdminOrGerenteUser, getDateRangeForPeriod, parseDisplayDate, parseInputDate,
    formatMonthKey, normalizeProposal, normalizeVisit, proposalStatusClass, formatDateForDisplay, titleCase, proposalStatusIconSvg, filterLabelHtml,
    formatInputDateFromDisplay, formatDateFromDisplay,
    datedNoteHeader, withDatedNoteHeader, stripEmptyDatedLine, selectNoteHint,
    clienteSearchItem, findClienteByNome, multiCheckFilterFieldHtml, scopeFilterFieldHtml, yearFilterFieldHtml,
    fieldIconSvg, formatCurrency, parseCurrencyBR
} from '../utils/format.js';
import {
    debounce, renderDetailRow, actionIcon, showToast, renderSimpleOptions,
    initializeSearchableInput, showRefreshIndicator, hideRefreshIndicator, skeletonDetail,
    loadingState, addScrollTop, shareWhatsApp, wireYearSelect, setSaving, preventEnterSubmit,
    wireMultiCheckFilter, syncMultiCheckFilterLabel,
    emptyStateHtml
} from '../utils/dom.js';
import { initPullToRefresh, renderBreadcrumb, updateProposalsBadge, ensureStyles, initSearchBarAutoHide, NAV_ICON_SVG } from '../utils/ui.js';
import { trackUpdate, getSummaryCount, openSummaryModal } from '../utils/updateSummary.js';
import { ensureFunilForDedup, funilItemFor as funilItemForProposta, funilCandidateForProposal, funilEmAlerta, ensureVisitsForDedup, fetchTudoFunil, fetchTudoVisitas } from '../utils/funilLink.js';
import { openLinkPickerModal } from '../utils/linkPicker.js';
import { downloadXLSX } from '../utils/xlsxWriter.js';
import { wireCompactFilter, renderFilterChips } from '../utils/compactFilter.js';
import { TILE_CORES } from './dashboard.js';
import {
    resumoHtml, acoesHtml, ligarMenus, vincularMenuHtml, secaoHtml, linhasHtml, maisDetalhesHtml,
    proximoPassoHtml, proximoRetorno, carregarAgendamentos, abrirAgendarRetorno, timelineHtml, ligarTimeline,
    eventosDeAgendamentos, eventoUltimaAlteracao, entradasDatadas, ligarComuns, confirmar, patchCaches, podeVerTela,
    mesmoCliente, prazoRelativo, carregarContratosDoCliente, contratosHtml, sugestoesHtml, anexosHtml, anexosDeContratos,
    agendamentosDoCliente
} from '../utils/detailLayout.js';

// Dia da Agenda de onde esta proposta foi aberta (ver agendaReturnTo) —
// guardado por Id, não só capturado uma vez: reabrir a MESMA proposta
// (editar e voltar pro detalhe, ou abrir Cliente 360° e apertar "Voltar",
// que usa history.back() e recai aqui de novo) tem que continuar sabendo o
// dia, mas abrir OUTRA proposta sem ter vindo da Agenda não pode herdar
// esse valor.
let _proposalDetailAgendaReturn = null;

// Quebra o texto acumulado de Obs (uma linha "DD/MM/AAAA - texto" por
// entrada, mais recente no topo — ver withDatedNoteHeader) em entradas pra
// exibir como lista na edição rápida "v2", em vez de textarea crua.
function parseDatedEntries(text) {
    return String(text || '').split('\n').map((line) => {
        const m = line.match(/^(\d{2}\/\d{2}\/\d{4})\s*-\s*(.*)$/);
        if (m) return { date: m[1], text: m[2] };
        return line.trim() ? { date: '', text: line.trim() } : null;
    }).filter(Boolean);
}

// Dias entre hoje e uma data futura (positivo = faltam N dias, negativo =
// já passou).
function daysUntilDisplayDate(value) {
    const d = parseDisplayDate(value);
    if (!d) return null;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const target = new Date(d); target.setHours(0, 0, 0, 0);
    return Math.round((target - today) / 86400000);
}

// "ALPHA + J-FLEX DS FLORAL + DIVOSAN S1" (texto livre existente) <-> lista
// de chips na edição rápida "v2".
function parseProdutos(text) {
    return String(text || '').split('+').map((s) => s.trim()).filter(Boolean);
}

export function fillProposalsContent(mainContent, proposals) {
    let normalized = (proposals || []).map(normalizeProposal);
    const isAdmGer = isAdminOrGerenteUser();
    const isAdmin  = (state.currentUser?.profile || '').toLowerCase() === 'admin';
    // Edição rápida (só admin, só desktop): lista + painel de edição na mesma
    // tela — atualiza uma proposta atrás da outra sem abrir/voltar.
    let quickEdit = isAdmin && (() => { try { return localStorage.getItem('proposals_quick_edit') === '1'; } catch (e) { return false; } })();
    let qeSelectedId = null;
    // Listener de "clique fora" do menu "⋮" do painel — guardado aqui (não
    // dentro de openProposalQuickPanel) pra remover o anterior sempre que o
    // painel reabre com outro card, sem vazar um listener em document por
    // card visitado na sessão.
    let _qeMenuOutsideClick = null;
    const qeActive = () => quickEdit && isAdmin && window.innerWidth >= 1024;
    let _propsCampanhaList = [];
    // "Duplicado" = mesmo cliente + mesmo foco (mesmo critério do Funil).
    const propostaDupKey = (p) => [p.cliente, p.foco]
        .map((v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ')).join('|');
    // Modo seleção: marcar várias propostas e apagar de uma vez (limpar
    // duplicados de reimportação, principalmente). Só pra quem pode apagar.
    let selectMode = false;
    const selectedIds = new Set();

    const btnNovaProposta = (id) => state.canCreateProposalFunil ? `<button type="button" class="primary-btn" id="${id}">+ Nova Proposta</button>` : '';

    if (normalized.length === 0) {
        const scopeIsLimited = state.proposalsScope && state.proposalsScope !== 'all';
        mainContent.innerHTML = `
            <div class="page-header">
                <div class="page-header-title-group">
                    <span class="page-header-icon" style="background:${TILE_CORES.proposals}" aria-hidden="true">${NAV_ICON_SVG.proposals}</span>
                    <div><h2>Propostas</h2></div>
                </div>
                ${btnNovaProposta('btn-new-proposal')}
            </div>
            ${scopeIsLimited ? `
            <div class="scope-banner scope-days-ctrl">
                <label for="scope-dias-input">Período:</label>
                <input type="number" id="scope-dias-input" class="scope-dias-input" value="${state.loadDias || 90}" min="1" max="365">
                <span>dias</span>
                <button type="button" id="scope-load-days" class="scope-days-load-btn">Carregar</button>
                <button type="button" id="scope-load-all" class="scope-load-btn">Ver tudo</button>
            </div>` : ''}
            <div class="empty-state">
                <span class="empty-state-icon">📄</span>
                ${scopeIsLimited
                    ? `<p>Nenhuma proposta nos últimos ${state.loadDias || 90} dias.</p>`
                    : `<p>Nenhuma proposta registrada ainda.</p>
                       ${btnNovaProposta('btn-new-proposal2')}`
                }
            </div>
        `;
        document.getElementById('btn-new-proposal')?.addEventListener('click', () => navigateTo('proposal-new'));
        document.getElementById('btn-new-proposal2')?.addEventListener('click', () => navigateTo('proposal-new'));
        if (scopeIsLimited) {
            document.getElementById('scope-load-days')?.addEventListener('click', () => {
                const v = parseInt(document.getElementById('scope-dias-input')?.value, 10);
                if (v > 0) { state.loadDias = v; saveCache('proposals', null); navigateTo('proposals'); }
            });
            document.getElementById('scope-load-all')?.addEventListener('click', () => {
                state.navLoadAll = 'proposals'; navigateTo('proposals');
            });
        }
        return;
    }

    const availableStatuses = Array.from(new Set(normalized.map((p) => p.status).filter(Boolean)));
    const availableCities   = Array.from(new Set(normalized.map((p) => p.cidade).filter(Boolean))).sort();
    const availableFocos    = Array.from(new Set(normalized.map((p) => p.foco).filter(Boolean))).sort();
    const availableVendors  = isAdmGer
        ? Array.from(new Set(normalized.map((p) => p.vendedor).filter(Boolean))).sort()
        : [];

    const summaryCount = getSummaryCount();
    mainContent.innerHTML = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.proposals}" aria-hidden="true">${NAV_ICON_SVG.proposals}</span>
                <div><h2>Propostas</h2><p class="page-subtitle">${normalized.length} proposta(s)</p></div>
            </div>
            <div class="page-header-actions">
                ${state.canDelete ? '<button type="button" class="text-link" id="proposal-select-toggle" title="Marcar várias propostas para apagar de uma vez">☑️ Selecionar</button>' : ''}
                ${isAdmGer ? '<button type="button" class="text-link" id="proposals-campanha-btn" title="Gerar link para um vendedor atualizar clientes">🔗 Campanha</button>' : ''}
                ${isAdmGer ? '<button type="button" class="text-link" id="proposals-campanha-combinada-btn" title="Gerar um único link para atualizar Funil e Propostas usando os filtros atuais">🔗 Funil + Propostas</button>' : ''}
                ${isAdmin ? `<button type="button" class="text-link qe-toggle${quickEdit ? ' is-on' : ''}" id="qe-toggle" title="Editar na mesma tela, uma proposta após a outra">⚡ Edição rápida</button>` : ''}
                ${btnNovaProposta('btn-new-proposal')}
            </div>
        </div>
        <div class="search-bar-wrapper">
            <div class="search-bar-input-group">
                <span class="search-bar-icon">🔍</span>
                <input type="text" id="pf-search" placeholder="Buscar cliente, cidade ou produto..." class="form-input">
            </div>
            ${summaryCount > 0 ? `<button type="button" class="csv-export-btn" id="update-summary-btn" title="Compartilhar resumo de atualizações">
                📤 Resumo <span class="pending-badge" style="margin-left:0.2rem">${summaryCount}</span>
            </button>` : ''}
        </div>
        <div class="card visits-filter-card vf2">
            <div class="visits-filter-header vf2-head">
                <div><strong id="proposal-filters-title">Filtros</strong></div>
                <div class="visits-filter-header-actions">
                    ${isAdmin ? `<button type="button" class="text-link" id="proposals-csv-btn" title="Baixar Excel das propostas filtradas">📥 Excel</button>` : ''}
                    <button type="button" class="mini-button visits-filter-toggle" id="proposal-filter-toggle" aria-expanded="true" aria-controls="proposal-filter-panel">Ocultar</button>
                </div>
            </div>
            <div class="vf2-body" id="proposal-filter-panel">
                <div class="visits-filter-grid vf2-main">
                    ${multiCheckFilterFieldHtml('Status', 'pf-status')}
                    <div class="form-group">
                        <label for="pf-atrasada">${filterLabelHtml('Situação')}</label>
                        <select id="pf-atrasada">
                            <option value="">Todas</option>
                            <option value="sim">Atrasadas</option>
                            <option value="nao">Em dia</option>
                        </select>
                    </div>
                    ${isAdmGer ? multiCheckFilterFieldHtml('Vendedor', 'pf-vendor') : ''}
                    ${scopeFilterFieldHtml({ scopeSelectId: 'proposal-scope-select', loadDias: state.loadDias, scopeAll: state.proposalsScope === 'all' })}
                </div>
                <button type="button" class="text-link vf2-more-btn" id="proposal-filters-more" aria-expanded="false" aria-controls="proposal-filters-more-panel">+ Mais filtros (cidade, foco, datas...)</button>
                <div class="visits-filter-grid vf2-more" id="proposal-filters-more-panel" hidden>
                    <p class="vf2-more-sub">Tempo</p>
                    ${yearFilterFieldHtml('proposal-year-select')}
                    <div class="form-group">
                        <label for="pf-period">${filterLabelHtml('Período')}</label>
                        <select id="pf-period">
                            <option value="">Todos</option>
                            <option value="mes-atual">Mês atual</option>
                            <option value="ultimos-3m">Últimos 3 meses</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="pf-date-from">${filterLabelHtml('Criação de')}</label>
                        <input type="date" id="pf-date-from">
                    </div>
                    <div class="form-group">
                        <label for="pf-date-to">${filterLabelHtml('Criação até')}</label>
                        <input type="date" id="pf-date-to">
                    </div>
                    <div class="form-group">
                        <label for="pf-prazo-from">${filterLabelHtml('Prazo de')}</label>
                        <input type="date" id="pf-prazo-from">
                    </div>
                    <div class="form-group">
                        <label for="pf-prazo-to">${filterLabelHtml('Prazo até')}</label>
                        <input type="date" id="pf-prazo-to">
                    </div>
                    <p class="vf2-more-sub">Proposta</p>
                    ${multiCheckFilterFieldHtml('Cidade', 'pf-cidade', 'Todas')}
                    ${multiCheckFilterFieldHtml('Foco', 'pf-foco', 'Todos')}
                    <div class="form-group">
                        <label for="pf-dup">${filterLabelHtml('Duplicidade')}</label>
                        <select id="pf-dup">
                            <option value="">Todas</option>
                            <option value="sim">Só duplicadas (mesmo cliente + foco)</option>
                        </select>
                    </div>
                </div>
            </div>
            <div class="vf2-chips" id="proposal-filter-chips" hidden><span class="vf2-chips-list" id="proposal-filter-chips-list"></span><button type="button" class="text-link" id="proposal-filter-clear">Limpar todos</button></div>
        </div>
        <div class="vl-toolbar" id="proposal-toolbar">
            <span id="proposal-count-label" aria-live="polite"></span>
        </div>
        <div id="proposal-list-container"></div>
    `;

    // Filtros no mesmo padrão compacto da tela de Visitas (ver
    // utils/compactFilter.js): principais à vista, resto em "Mais filtros",
    // chips dos ativos com ✕.
    const PROPOSAL_MORE_IDS = ['pf-period', 'pf-date-from', 'pf-date-to', 'pf-prazo-from', 'pf-prazo-to', 'pf-cidade', 'pf-foco', 'pf-dup'];
    wireCompactFilter({
        toggleId: 'proposal-filter-toggle', panelId: 'proposal-filter-panel',
        moreBtnId: 'proposal-filters-more', morePanelId: 'proposal-filters-more-panel',
        moreLabel: '+ Mais filtros (cidade, foco, datas...)', openKey: 'proposalFiltersOpen', moreOpenKey: 'proposalMoreFiltersOpen',
        moreIds: PROPOSAL_MORE_IDS
    });
    const PROPOSAL_FILTER_LABELS = {
        'pf-status': 'Status', 'pf-atrasada': 'Situação', 'pf-vendor': 'Vendedor', 'pf-cidade': 'Cidade',
        'pf-period': 'Período', 'pf-date-from': 'Criação de', 'pf-date-to': 'Criação até',
        'pf-prazo-from': 'Prazo de', 'pf-prazo-to': 'Prazo até', 'pf-foco': 'Foco', 'pf-dup': 'Duplicidade'
    };
    const renderProposalChips = () => renderFilterChips({
        chipsId: 'proposal-filter-chips', listId: 'proposal-filter-chips-list', titleId: 'proposal-filters-title',
        labels: PROPOSAL_FILTER_LABELS,
        extras: [state.proposalsYearFilter ? { id: 'year', label: 'Ano', texto: String(state.proposalsYearFilter) } : null],
        onRemove: (id) => {
            if (id === 'year') { state.proposalsYearFilter = null; updateYearSelect(); renderFiltered(); return; }
            const el = document.getElementById(id);
            if (!el) return;
            el.value = '';
            syncProposalMultiCheckLabels();
            el.dispatchEvent(new Event('change'));
        }
    });

    // Lembra os filtros entre navegações (ex.: ir pro Funil e voltar) — Status/
    // Cidade/Vendedor guardam string separada por vírgula (ver
    // wireMultiCheckFilter, dom.js), então contam como texto simples igual
    // aos outros campos.
    state.proposalFilters = state.proposalFilters || {};
    const persistProposalFilters = () => {
        ['pf-search', 'pf-status', 'pf-cidade', 'pf-foco', 'pf-atrasada', 'pf-dup', 'pf-period', 'pf-vendor', 'pf-date-from', 'pf-date-to']
            .forEach((id) => { const el = document.getElementById(id); if (el) state.proposalFilters[id] = el.value; });
    };

    // Guarda a última lista filtrada pro botão "Excel" exportar exatamente o
    // que está na tela, não a base inteira.
    let lastFilteredProposals = [];

    // Busca com 3+ letras e só a janela de N dias carregada: procura também
    // no histórico completo, igual a tela de Visitas (ver
    // garantirHistoricoNaBusca em visits.js) — baixa uma vez (cache
    // 'proposals_all') e só redesenha a lista, sem perder o foco da busca.
    let historicoBuscaEstado = ''; // '' | 'carregando' | 'ok' | 'erro'
    const aplicarHistoricoCompleto = (lista) => {
        const pendentes = (state.proposals || []).filter((x) => x._pending);
        state.proposals = pendentes.length ? [...pendentes, ...lista] : lista;
        state.proposalsScope = 'all';
        normalized = state.proposals.map(normalizeProposal);
    };
    const garantirHistoricoNaBusca = (search) => {
        if (search.length < 3 || historicoBuscaEstado === 'carregando') return;
        if (!state.proposalsScope || state.proposalsScope === 'all') return;
        historicoBuscaEstado = 'carregando';
        const cachedAll = loadCache('proposals_all');
        if (Array.isArray(cachedAll) && cachedAll.length) aplicarHistoricoCompleto(mergeById(cachedAll, state.proposals || [], 'Id'));
        callAPI('getProposals', { user: state.currentUser, dias: 0 })
            .then((r) => {
                if (r.status !== 'success') throw new Error(r.message || 'erro');
                saveCache('proposals_all', r.proposals || []);
                if (typeof r.serverNow === 'number') setSyncTimestamp('proposals_all', r.serverNow);
                aplicarHistoricoCompleto(r.proposals || []);
                historicoBuscaEstado = 'ok';
            })
            .catch(() => { historicoBuscaEstado = state.proposalsScope === 'all' ? 'ok' : 'erro'; })
            .finally(() => { if (state.currentPage === 'proposals' && document.getElementById('proposal-list-container')) renderFiltered(); });
    };
    const notaHistoricoBusca = (search) => {
        const lista = document.getElementById('proposal-list-container');
        if (!lista) return;
        let nota = document.getElementById('pf-hist-nota');
        const txt = search.length >= 3
            ? (historicoBuscaEstado === 'carregando' ? '🔎 Buscando também nas propostas antigas…'
                : historicoBuscaEstado === 'erro' ? 'Não deu pra buscar nas propostas antigas (sem conexão?)'
                : state.proposalsScope === 'all' ? 'Buscando em todo o histórico' : '')
            : '';
        if (!txt) { nota?.remove(); return; }
        if (!nota) { nota = document.createElement('p'); nota.id = 'pf-hist-nota'; nota.className = 'helper-text busca-hist-nota'; lista.parentNode.insertBefore(nota, lista); }
        nota.textContent = txt;
        nota.classList.toggle('is-erro', historicoBuscaEstado === 'erro');
    };

    const renderFiltered = async () => {
        persistProposalFilters();
        renderProposalChips();
        const dateFromCheck = document.getElementById('pf-date-from')?.value || '';
        if (state.proposalsScope !== 'all' && dateFromCheck) {
            const cutoffDias = new Date();
            cutoffDias.setDate(cutoffDias.getDate() - (state.loadDias || 90));
            if (new Date(dateFromCheck) < cutoffDias) {
                const listEl = document.getElementById('proposal-list-container');
                if (listEl) listEl.innerHTML = `<div class="scope-loading"><span class="dots-spinner"></span> Carregando histórico completo...</div>`;
                try {
                    const r = await callAPI('getProposals', { user: state.currentUser, meses: 0 });
                    if (r.status === 'success') {
                        state.proposals = r.proposals || [];
                        state.proposalsScope = 'all';
                        saveCache('proposals_all', state.proposals);
                        normalized = state.proposals.map(normalizeProposal);
                    }
                } catch(e) {}
            }
        }
        const search    = document.getElementById('pf-search')?.value.trim().toLowerCase() || '';
        garantirHistoricoNaBusca(search);
        notaHistoricoBusca(search);
        const statusSel = (document.getElementById('pf-status')?.value || '').split(',').filter(Boolean);
        const cidade    = (document.getElementById('pf-cidade')?.value || '').split(',').filter(Boolean);
        const foco      = (document.getElementById('pf-foco')?.value || '').split(',').filter(Boolean);
        const atrasada  = document.getElementById('pf-atrasada')?.value || '';
        const period    = document.getElementById('pf-period')?.value || '';
        const vendor    = (document.getElementById('pf-vendor')?.value || '').split(',').filter(Boolean);
        const dateFrom  = document.getElementById('pf-date-from')?.value || '';
        const dateTo    = document.getElementById('pf-date-to')?.value || '';
        const prazoFrom = document.getElementById('pf-prazo-from')?.value || '';
        const prazoTo   = document.getElementById('pf-prazo-to')?.value || '';
        const dupFilter = document.getElementById('pf-dup')?.value || '';
        const { start: periodStart, end: periodEnd } = getDateRangeForPeriod(period);

        // Duplicado = mesmo cliente + foco — calculado sobre tudo que está
        // carregado (não só o já filtrado por outros campos), senão um
        // filtro escondendo o "gêmeo" faria o outro parar de contar como
        // repetido. Marca só os excedentes de cada grupo (mantém a mais
        // recente sem marca, como a "titular") em vez de marcar as duas —
        // assim dá pra saber direto qual apagar, sem ambiguidade. A ordem
        // usada aqui (data desc) é sempre a mesma independente dos filtros
        // ativos no momento, pra não trocar qual registro é "a duplicada"
        // conforme a tela é filtrada.
        const dupSortedAll = [...normalized].sort((a, b) => {
            const da = parseDisplayDate(a.data) || parseDisplayDate(a.atualizacao);
            const db = parseDisplayDate(b.data) || parseDisplayDate(b.atualizacao);
            return (db ? db.getTime() : 0) - (da ? da.getTime() : 0);
        });
        const dupSeenKeys = new Map();
        const dupMarkedIds = new Map(); // id -> proposta "titular" (a mais recente do grupo)
        dupSortedAll.forEach((p) => {
            if (p.naoDuplicado) return; // dispensado manualmente — nunca marca
            const k = propostaDupKey(p);
            if (dupSeenKeys.has(k)) { dupMarkedIds.set(String(p.id), dupSeenKeys.get(k)); }
            else { dupSeenKeys.set(k, p); }
        });
        const dupDe = (p) => dupMarkedIds.get(String(p.id));
        const isDup = (p) => dupMarkedIds.has(String(p.id));

        const filtered = normalized.filter((p) => {
            const matchSearch   = !search  || [p.cliente, p.cidade, p.obs, p.vendedor, p.foco].some((v) => String(v || '').toLowerCase().includes(search));
            const matchStatus   = !statusSel.length || statusSel.includes(p.status);
            const matchCidade   = !cidade.length || cidade.includes(p.cidade);
            const matchFoco     = !foco.length || foco.includes(p.foco);
            const matchAtrasada = !atrasada || (atrasada === 'sim' ? p.atrasada : !p.atrasada);
            const matchVendor   = !vendor.length || vendor.includes(p.vendedor);
            const criacaoDate = parseDisplayDate(p.data);
            const matchPeriod = !period || (criacaoDate && criacaoDate >= periodStart && criacaoDate <= periodEnd);
            const matchFrom = !dateFrom || (criacaoDate && criacaoDate >= parseInputDate(dateFrom));
            const matchTo   = !dateTo   || (criacaoDate && criacaoDate <= parseInputDate(dateTo));
            const matchYear = !state.proposalsYearFilter || (criacaoDate && criacaoDate.getFullYear() === state.proposalsYearFilter);
            const matchDup  = !dupFilter || isDup(p);
            const prazoDate = parseDisplayDate(p.dataLimite);
            const matchPrazoFrom = !prazoFrom || (prazoDate && prazoDate >= parseInputDate(prazoFrom));
            const matchPrazoTo   = !prazoTo   || (prazoDate && prazoDate <= parseInputDate(prazoTo));
            return matchSearch && matchStatus && matchCidade && matchFoco && matchAtrasada && matchVendor && matchPeriod && matchFrom && matchTo && matchYear && matchDup && matchPrazoFrom && matchPrazoTo;
        });

        const container = document.getElementById('proposal-list-container');
        if (!container) { return; }
        const countLabelP = document.getElementById('proposal-count-label');

        if (filtered.length === 0) {
            _propsCampanhaList = [];
            state.combinedCampaignProposalScope = [];
            lastFilteredProposals = [];
            if (countLabelP) countLabelP.innerHTML = '';
            const buscaTxt = document.getElementById('pf-search')?.value.trim() || '';
            const temFiltros = !document.getElementById('proposal-filter-chips')?.hidden;
            container.innerHTML = emptyStateHtml({
                titulo: buscaTxt ? `Nenhuma proposta para “${buscaTxt}”` : 'Nenhuma proposta com esses filtros',
                texto: buscaTxt ? 'Confira a grafia ou tente só um pedaço do nome do cliente.' : 'Tente tirar algum filtro para ver mais propostas.',
                botoes: [
                    buscaTxt && { id: 'pe-limpar-busca', label: 'Limpar busca' },
                    temFiltros && { id: 'pe-limpar-filtros', label: 'Limpar filtros' },
                    state.canCreateProposalFunil && { id: 'pe-nova', label: '+ Nova proposta', primario: true }
                ].filter(Boolean)
            });
            document.getElementById('pe-limpar-busca')?.addEventListener('click', () => { const el = document.getElementById('pf-search'); if (el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); } });
            document.getElementById('pe-limpar-filtros')?.addEventListener('click', () => document.getElementById('proposal-filter-clear')?.click());
            document.getElementById('pe-nova')?.addEventListener('click', () => navigateTo('proposal-new'));
            return;
        }

        const sorted = [...filtered].sort((a, b) => {
            const da = parseDisplayDate(a.data) || parseDisplayDate(a.atualizacao);
            const db = parseDisplayDate(b.data) || parseDisplayDate(b.atualizacao);
            return (db ? db.getTime() : 0) - (da ? da.getTime() : 0);
        });
        _propsCampanhaList = sorted.map((p) => ({ id: p.id, cliente: p.cliente, cidade: p.cidade, foco: p.foco, status: p.status, extra: [p.foco, p.produto || p.produtos].filter(Boolean).join(' · ') }));
        state.combinedCampaignProposalScope = _propsCampanhaList;
        lastFilteredProposals = sorted;
        // Ordem "atual" pra Anterior/Próxima no Detalhe — captura sempre que a
        // lista (re)renderiza, então navegar dentro do Detalhe segue a mesma
        // ordem/filtro de quando o usuário saiu da lista, sem recalcular.
        state.proposalsNavOrder = sorted.map((p) => p.id);

        // Carregamento por partes (mesmo padrão de Visitas): desenha no
        // máximo PROPOSALS_PAGE_SIZE cartões por vez; "Carregar mais" soma
        // outro bloco. Busca, filtros, ordem e contadores continuam usando a
        // lista inteira — só o desenho é parcial. Mudou busca/filtro, volta
        // pro primeiro bloco; refresh ou voltar do detalhe mantém o que já
        // estava aberto.
        const filterSig = JSON.stringify([search, statusSel, cidade, foco, atrasada, period, vendor, dateFrom, dateTo, prazoFrom, prazoTo, dupFilter, state.proposalsYearFilter || null]);
        if (state.proposalsFilterSig !== filterSig || !state.proposalsShownCount) {
            state.proposalsFilterSig = filterSig;
            state.proposalsShownCount = PROPOSALS_PAGE_SIZE;
        }
        const shownCount = Math.min(state.proposalsShownCount, sorted.length);
        const shown = sorted.slice(0, shownCount);
        if (countLabelP) {
            countLabelP.innerHTML = `Mostrando <strong>${shownCount}</strong> de <strong>${sorted.length}</strong> proposta${sorted.length === 1 ? '' : 's'}`;
        }
        const mesDe = (p) => {
            const d = parseDisplayDate(p.data) || parseDisplayDate(p.atualizacao);
            return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : 'Sem data';
        };
        // Total real de cada mês (não só o que já está desenhado).
        const totalPorMes = sorted.reduce((acc, p) => { const k = mesDe(p); acc[k] = (acc[k] || 0) + 1; return acc; }, {});
        const byMonth = shown.reduce((groups, p) => {
            const key = mesDe(p);
            if (!groups[key]) { groups[key] = []; }
            groups[key].push(p);
            return groups;
        }, {});

        const groupsHtml = Object.keys(byMonth).sort((a, b) => b.localeCompare(a)).map((key) => `
            <section class="visit-month-group">
                <div class="visit-month-header">
                    <h3>${escapeHtml(formatMonthKey(key))}</h3>
                    <span>${totalPorMes[key]} proposta(s)</span>
                </div>
                <div class="visits-list">${byMonth[key].map((p) => `
                    <button type="button" class="proposal-card item-row ${p.atrasada ? 'proposal-card-alert' : ''}${selectMode && selectedIds.has(String(p.id)) ? ' is-selected' : ''}${isDup(p) ? ' funil-card-dup' : ''}" data-proposal-id="${escapeHtml(p.id)}">
                        <div class="item-body">
                            <div class="item-top">
                                <span class="item-name">
                                    ${selectMode ? '<span class="funil-sel-box" aria-hidden="true"></span>' : ''}<span class="item-name-icon" aria-hidden="true">${proposalStatusIconSvg(p.status)}</span> ${escapeHtml(p.cliente || 'Cliente não informado')}
                                </span>
                                ${p._pending ? '<span class="pending-badge" title="Aguardando conexão para enviar">⏳ Pendente</span>' : `<span class="${proposalStatusClass(p.status, p.atrasada)} status-pill-editable" role="button" tabindex="0" aria-label="Alterar status da proposta, atual: ${escapeHtml(p.status || '-')}" data-inline-status="${escapeHtml(p.id)}" data-current-status="${escapeHtml(p.status || '')}">${escapeHtml(p.status || '-')}</span>`}
                            </div>
                            <div class="item-meta">${escapeHtml([p.cidade, p.foco, isAdmGer && p.vendedor ? p.vendedor : '', p.data].filter(Boolean).join(' · ') || '-')}</div>
                            <div class="item-bottom">
                                ${isDup(p) ? `<span class="funil-dup-tag" title="Mesmo cliente e mesmo foco${dupDe(p) ? ` da proposta de ${escapeHtml(dupDe(p).data || '-')} (${escapeHtml(dupDe(p).foco || '-')})` : ''}">⚠️ Duplicado${dupDe(p) && dupDe(p).data ? ` de ${escapeHtml(dupDe(p).data)}` : ''}</span><span class="text-link" role="button" tabindex="0" data-nao-dup="${escapeHtml(p.id)}" title="Marca que essa proposta NÃO é duplicada de outra — o aviso some">Não é duplicado</span>` : ''}
                                <span class="card-quick-edit-btn" role="button" tabindex="0" aria-label="Atualização rápida" title="Atualização rápida" data-proposal-quick="${escapeHtml(p.id)}">⚡</span>
                                ${state.canCreateProposalFunil && p.cliente ? (() => {
                                    const _candidate = funilCandidateForProposal(p);
                                    const _fi = _candidate || funilItemForProposta(p.cliente, p.foco);
                                    if (!_fi) {
                                        return `<span class="card-to-funil-btn" role="button" tabindex="0" aria-label="Adicionar ao Funil de Vendas" title="Adicionar ao Funil de Vendas" data-proposal-funil="${escapeHtml(p.id)}" data-cliente="${escapeHtml(p.cliente || '')}" data-cidade="${escapeHtml(p.cidade || '')}" data-foco="${escapeHtml(p.foco || '')}">📊</span>`;
                                    }
                                    const _linked = String(p.funilVinculado || p.FunilVinculado || '') === String(_fi.id || _fi.Id || '')
                                        || String(_fi.propostaVinculada || _fi.PropostaVinculada || '') === String(p.id);
                                    const _available = !_linked && !!_candidate;
                                    const _alerta = funilEmAlerta(_fi);
                                    const _st = escapeHtml(String(_fi.status || _fi.Status || ''));
                                    return `<span class="card-in-funil${_available ? ' card-link-suggestion' : ''}${_alerta && _linked ? ' card-in-funil-alert' : ''}" role="button" tabindex="0" aria-label="${_available ? 'Oportunidade compatível encontrada; abra a proposta para vincular' : _linked ? 'Proposta vinculada ao Funil' : 'Oportunidade encontrada no Funil'}" title="${_available ? `Correspondência por cliente e foco${_st ? ' · ' + _st : ''} — abra para vincular` : `${_linked ? 'Vinculada ao Funil' : 'Oportunidade correspondente'}${_st ? ' (' + _st + ')' : ''} — abrir`}" data-funil-id="${escapeHtml(String(_fi.id || _fi.Id || ''))}">${_available ? '🔗' : _alerta && _linked ? '⚠️' : '✅'}</span>`;
                                })() : ''}
                                ${p.resumo ? `<span class="card-itens-btn" role="button" tabindex="0" aria-label="Ver itens da proposta" title="Ver itens da proposta" data-proposal-itens="${escapeHtml(p.id)}">🧾</span>` : ''}
                            </div>
                            ${p.resumo ? `<div class="proposal-itens-preview" hidden>${itensHtml(itensDaProposta(p.resumo), p.resumo)}</div>` : ''}
                            ${p.atrasada ? '<div class="alert-text">Sem atualização há mais de 30 dias.</div>' : ''}
                        </div>
                    </button>
                `).join('')}</div>
            </section>
        `).join('');

        const restantes = sorted.length - shownCount;
        const loadMoreHtml = restantes > 0 ? `
            <div class="vl-more-wrap">
                <button type="button" class="secondary-button" id="proposals-load-more">Carregar mais propostas</button>
                <span>Próximas ${Math.min(PROPOSALS_PAGE_SIZE, restantes)} de ${restantes} restante${restantes === 1 ? '' : 's'}</span>
            </div>` : '';

        if (qeActive()) {
            container.classList.add('qe-layout');
            container.innerHTML = `
                <div class="qe-list">${groupsHtml}${loadMoreHtml}</div>
                <div class="qe-panel" id="qe-panel">
                    <p class="helper-text" style="padding:1.25rem;text-align:left">Clique numa proposta da lista para editar aqui — o painel fica fixo, é só ir clicando de uma pra outra.</p>
                </div>`;
        } else {
            container.classList.remove('qe-layout');
            container.innerHTML = groupsHtml + loadMoreHtml;
        }
        document.getElementById('proposals-load-more')?.addEventListener('click', () => {
            const primeiroNovo = shownCount;
            state.proposalsShownCount = shownCount + PROPOSALS_PAGE_SIZE;
            renderFiltered().then(() => {
                document.querySelectorAll('#proposal-list-container .proposal-card')[primeiroNovo]?.focus({ preventScroll: true });
            });
        });
        if (selectMode) {
            container.insertAdjacentHTML('afterbegin', `
                <div class="funil-sel-bar" id="proposal-sel-bar">
                    <strong id="proposal-sel-count">${selectedIds.size} selecionado(s)</strong>
                    <button type="button" class="mini-button" id="proposal-sel-dups" title="Marca as repetidas (mesmo cliente e foco), deixando sem marca a mais recente de cada grupo">Marcar duplicadas</button>
                    <button type="button" class="mini-button" id="proposal-sel-all">Marcar todas</button>
                    <button type="button" class="mini-button" id="proposal-sel-none">Limpar</button>
                    <button type="button" class="mini-button mini-button-danger" id="proposal-sel-delete" ${selectedIds.size ? '' : 'disabled'}>🗑️ Excluir selecionadas</button>
                </div>`);
        }

        container.querySelectorAll('[data-proposal-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (selectMode) {
                    setCardSelected(btn.dataset.proposalId, !selectedIds.has(String(btn.dataset.proposalId)), btn);
                    refreshSelBar();
                    return;
                }
                if (qeActive()) { openProposalQuickPanel(btn.dataset.proposalId); return; }
                navigateTo('proposal-detail', { id: btn.dataset.proposalId });
            });
        });
        container.querySelectorAll('.status-pill-editable').forEach(pill => {
            pill.addEventListener('click', (e) => {
                e.stopPropagation();
                openInlineStatusEditor(pill, pill.dataset.inlineStatus, pill.dataset.currentStatus);
            });
        });
        container.querySelectorAll('[data-proposal-quick]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const item = normalized.find((p) => String(p.id) === el.dataset.proposalQuick);
                if (item) openProposalQuickUpdateModal(item, renderFiltered);
            });
        });
        container.querySelectorAll('[data-nao-dup]').forEach((el) => {
            el.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = el.dataset.naoDup;
                const item = normalized.find((p) => String(p.id) === id);
                if (item) item.naoDuplicado = 'Sim';
                renderFiltered();
                const r = await callAPI('markPropostaNaoDuplicado', { id, naoDuplicado: true, user: state.currentUser }).catch(() => null);
                if (!r || r.status !== 'success') {
                    if (item) item.naoDuplicado = '';
                    renderFiltered();
                    showToast('Não foi possível salvar. Tente novamente.', true);
                    return;
                }
                // Grava também na lista guardada no aparelho — antes só a cópia
                // da tela mudava e, ao reabrir, o aviso voltava.
                marcarNaoDupNoCache(['proposals', 'proposals_all'], id, (x) => String(x.Id || x.ID || x.id) === id, state.proposals);
            });
        });
        container.querySelectorAll('[data-proposal-funil]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                state.funilPrefill = { cliente: el.dataset.cliente || '', cidade: el.dataset.cidade || '', foco: el.dataset.foco || '', atuacao: '' };
                navigateTo('funil-new');
            });
        });
        container.querySelectorAll('[data-funil-id]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = el.dataset.funilId;
                if (id) navigateTo('funil-detail', { id });
                else navigateTo('funil');
            });
        });
        // "🧾" mostra/esconde os itens da proposta ali no card, sem precisar
        // abrir o Detalhe — mesmo padrão do "💬" de comentário no Funil.
        container.querySelectorAll('[data-proposal-itens]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const prevEl = el.closest('.item-body')?.querySelector('.proposal-itens-preview');
                if (prevEl) prevEl.hidden = !prevEl.hidden;
            });
        });

        // Barra do modo seleção (re-renderizada junto com a lista).
        container.querySelector('#proposal-sel-dups')?.addEventListener('click', () => {
            // Usa o mesmo isDup do destaque roxo/filtro — a titular de cada
            // grupo (a mais recente) nunca é marcada, só as excedentes.
            let marked = 0;
            container.querySelectorAll('[data-proposal-id]').forEach((card) => {
                const p = normalized.find((x) => String(x.id) === String(card.dataset.proposalId));
                if (!p) return;
                if (isDup(p)) { setCardSelected(p.id, true, card); marked++; }
            });
            refreshSelBar();
            showToast(marked ? `${marked} duplicada(s) marcada(s).` : 'Nenhuma duplicada exata entre os registros visíveis.', !marked);
        });
        container.querySelector('#proposal-sel-all')?.addEventListener('click', () => {
            container.querySelectorAll('[data-proposal-id]').forEach((card) => setCardSelected(card.dataset.proposalId, true, card));
            refreshSelBar();
        });
        container.querySelector('#proposal-sel-none')?.addEventListener('click', () => {
            container.querySelectorAll('[data-proposal-id]').forEach((card) => setCardSelected(card.dataset.proposalId, false, card));
            selectedIds.clear();
            refreshSelBar();
        });
        container.querySelector('#proposal-sel-delete')?.addEventListener('click', async (e) => {
            const ids = Array.from(selectedIds);
            if (!ids.length) return;
            if (!(await confirmar({ titulo: `Apagar ${ids.length} proposta(s)?`, texto: 'Essa ação não pode ser desfeita.', botao: 'Apagar' }))) return;
            const btn = e.currentTarget;
            setSaving(true, btn, 'Apagando...');
            const r = await callAPI('deleteProposalBatch', { ids, user: state.currentUser })
                .catch((err) => ({ status: 'error', message: err.message }));
            if (r && r.status === 'success') {
                const gone = new Set((r.deleted || ids).map(String));
                state.proposals = (state.proposals || []).filter((x) => !gone.has(String(x.Id || x.id)));
                normalized = state.proposals.map(normalizeProposal);
                saveCache('proposals', state.proposals);
                if (state.proposalsScope === 'all') saveCache('proposals_all', state.proposals);
                selectedIds.clear();
                const sub = document.querySelector('.page-header .page-subtitle');
                if (sub) sub.textContent = `${normalized.length} proposta(s)`;
                showToast(r.message || `${gone.size} registro(s) apagado(s).`);
                renderFiltered();
            } else {
                showToast((r && r.message) || 'Não foi possível apagar.', true);
                setSaving(false, btn);
            }
        });

        if (qeActive() && qeSelectedId) { openProposalQuickPanel(qeSelectedId); }
    };

    function setCardSelected(id, on, cardEl) {
        const key = String(id);
        if (on) selectedIds.add(key); else selectedIds.delete(key);
        const el = cardEl || document.querySelector(`#proposal-list-container .proposal-card[data-proposal-id="${CSS.escape(key)}"]`);
        el?.classList.toggle('is-selected', on);
    }

    function refreshSelBar() {
        const count = document.getElementById('proposal-sel-count');
        if (count) count.textContent = `${selectedIds.size} selecionado(s)`;
        const del = document.getElementById('proposal-sel-delete');
        if (del) del.disabled = selectedIds.size === 0;
    }

    async function openProposalQuickPanel(id) {
        const panel = document.getElementById('qe-panel');
        if (!panel) { return; }
        const p = normalized.find((x) => String(x.id) === String(id));
        if (!p) { return; }
        if (_qeMenuOutsideClick) { document.removeEventListener('click', _qeMenuOutsideClick); _qeMenuOutsideClick = null; }
        qeSelectedId = String(id);
        document.querySelectorAll('#proposal-list-container .proposal-card').forEach((c) => {
            c.classList.toggle('qe-selected', c.dataset.proposalId === qeSelectedId);
        });
        // Best-effort: sem formData ainda carregado, Cidade/Foco caem pra
        // input de texto simples (sem travar o painel numa espera).
        const fd = state.formData || (await ensureFormData().then((r) => r.data).catch(() => null));
        const listaCidades = (fd && fd.cidades) || [];
        const listaFoco = (fd && fd.potenciaisCliente) || [];
        await ensureFunilForDedup();
        await ensureVisitsForDedup();
        if (String(qeSelectedId) !== String(id) || document.getElementById('qe-panel') !== panel) { return; }
        // Uma Proposta pode ter várias Visitas vinculadas (ex.: mais de uma
        // visita antes de fechar a proposta) — quem guarda o vínculo é a
        // própria Visita (propostaVinculada), mesmo padrão de Visita↔Funil.
        const linkedVisitas = (state.visits || [])
            .filter((vx) => String(vx.propostaVinculada || vx.PropostaVinculada || '') === String(p.id))
            .map((vx) => normalizeVisit(vx))
            .sort((a, b) => (parseDisplayDate(b.dataVisita) || 0) - (parseDisplayDate(a.dataVisita) || 0));
        const linkedVisitasCount = linkedVisitas.length;

        const searchField = (label, fieldId, value, items, extraClass = '') => `
            <div class="form-group ${extraClass}"><label for="${fieldId}">${label}</label>
                <div class="searchable-select">
                    <input type="text" id="${fieldId}" value="${escapeHtml(value || '')}" autocomplete="off">
                    ${items ? `<div class="searchable-select-menu" id="${fieldId}-menu"></div>` : ''}
                </div>
            </div>`;
        const plainField = (label, fieldId, value, type = 'text', extraClass = '') => `
            <div class="form-group ${extraClass}"><label for="${fieldId}">${label}</label><input type="${type}" id="${fieldId}" value="${escapeHtml(value || '')}"></div>`;

        const STAT = ['Aguardando', 'Enviada', 'Em negociacao', 'Ganhamos', 'Perdido'];
        const STAT_LABELS = { Aguardando: 'Aguardando', Enviada: 'Enviada', 'Em negociacao': 'Em negociação', Ganhamos: 'Ganhamos', Perdido: '✕ Perdido' };
        const funilLinkado = p.funilVinculado ? (state.funil || []).find((fx) => String(fx.id || fx.Id) === String(p.funilVinculado)) : null;
        const funilSugestao = !funilLinkado ? funilCandidateForProposal(p) : null;
        const diasPrazo = daysUntilDisplayDate(p.dataLimite);
        let draftProdutos = parseProdutos(p.produtos);
        const chipListHtml = () => draftProdutos.map((prod, i) => `
            <span class="qe-v2-chip" data-i="${i}">${escapeHtml(prod)}<button type="button" class="qe-v2-chip-remove" data-i="${i}" aria-label="Remover">✕</button></span>
        `).join('') + `<button type="button" class="qe-v2-chip-add" id="qe-produto-add">+ Adicionar</button>`;

        panel.innerHTML = `
            <div class="qe-panel-inner">
                <div class="qe-v2-header">
                    <div>
                        <div class="qe-v2-title-row">
                            <strong class="qe-panel-title">${escapeHtml(p.cliente || 'Cliente')}</strong>
                        </div>
                        <p class="helper-text qe-v2-meta">📍 ${escapeHtml(p.cidade || '-')} &nbsp;·&nbsp; 👤 ${escapeHtml(p.vendedor || '-')} &nbsp;·&nbsp; 📅 ${escapeHtml(p.data || '-')}</p>
                    </div>
                    <div class="qe-v2-header-actions">
                        <button type="button" class="mini-button" id="qe-act-edit" title="Abrir edição completa">✏️ Editar</button>
                        <button type="button" class="mini-button" id="qe-act-agendar">📅 Agendar retorno</button>
                        ${funilLinkado
                            ? `<button type="button" class="mini-button" id="qe-ver-funil" data-funil-id="${escapeHtml(String(funilLinkado.id || funilLinkado.Id || ''))}" title="Abrir oportunidade vinculada">🔗 ${escapeHtml(funilLinkado.cliente || funilLinkado.Cliente || '-')}</button>`
                            : `<button type="button" class="mini-button${funilSugestao ? ' qe-link-suggestion' : ''}" id="qe-link-funil" title="${funilSugestao ? `Correspondência por cliente e foco: ${escapeHtml(funilSugestao.cliente || funilSugestao.Cliente || 'oportunidade')} · ${escapeHtml(funilSugestao.foco || funilSugestao.Foco || '')}` : 'Buscar e vincular a uma oportunidade do Funil já cadastrada'}">${funilSugestao ? `🔗 Vincular: ${escapeHtml(funilSugestao.foco || funilSugestao.Foco || 'Funil')}` : '🔗 Vincular funil'}</button>`}
                        ${linkedVisitasCount > 0 ? `<button type="button" class="mini-button" id="qe-ver-visitas" title="Ver visitas vinculadas (abre o Detalhe)">📋 ${linkedVisitasCount} visita${linkedVisitasCount > 1 ? 's' : ''}</button>` : `<button type="button" class="mini-button" id="qe-link-visita" title="Buscar e vincular a uma visita já registrada">📋 Vincular visita</button>`}
                        <button type="button" class="mini-button mini-button-whatsapp" id="qe-act-whatsapp">💬 WhatsApp</button>
                        ${p.cliente ? '<button type="button" class="mini-button" id="qe-act-c360">👤 Cliente 360°</button>' : ''}
                        <button type="button" class="primary-button qe-v2-save-btn is-clean" id="qe-save" disabled>✓ Salvo</button>
                        <div class="qe-v2-menu-wrap">
                            <button type="button" class="qe-v2-menu-toggle" id="qe-menu-toggle" aria-label="Mais opções">⋮</button>
                            <div class="qe-v2-menu" id="qe-menu">
                                <button type="button" id="qe-full">✏️ Editar tudo</button>
                                ${funilLinkado ? `<button type="button" id="qe-desvincular-funil">🔗 Desvincular funil</button>` : ''}
                                ${linkedVisitasCount > 0 ? `<button type="button" id="qe-link-visita-menu">📋 Vincular outra visita</button>` : ''}
                            </div>
                        </div>
                    </div>
                </div>

                <div class="qe-status-row">
                    ${STAT.map((s) => `<button type="button" class="qe-status-btn${s === (p.status || '') ? ' is-active' : ''}" data-s="${escapeHtml(s)}">${STAT_LABELS[s]}</button>`).join('')}
                </div>

                <div class="qe-v2-stats">
                    <div class="qe-v2-stat">
                        <span>Data</span>
                        <div class="qe-v2-stat-value"><input type="date" id="qe-data" value="${escapeHtml(formatInputDateFromDisplay(p.data) || '')}"></div>
                    </div>
                    <div class="qe-v2-stat">
                        <span>Prazo</span>
                        <div class="qe-v2-stat-value">
                            <input type="date" id="qe-data-limite" value="${escapeHtml(formatInputDateFromDisplay(p.dataLimite) || '')}">
                            ${diasPrazo !== null ? `<span class="qe-v2-days-badge">${diasPrazo >= 0 ? diasPrazo + 'd' : 'atrasado'}</span>` : ''}
                        </div>
                    </div>
                    <div class="qe-v2-stat">
                        <span>Foco</span>
                        <div class="qe-v2-stat-value searchable-select">
                            <input type="text" id="qe-foco" value="${escapeHtml(p.foco || '')}" autocomplete="off">
                            <div class="searchable-select-menu" id="qe-foco-menu"></div>
                        </div>
                    </div>
                </div>

                <div class="qe-v2-section">
                    <p class="qe-v2-section-title">Produtos</p>
                    <div class="qe-v2-chip-list" id="qe-produtos-chips">${chipListHtml()}</div>
                </div>

                <div class="qe-v2-section">
                    <div class="qe-v2-grid-2">
                        ${plainField('Cliente', 'qe-cliente', p.cliente)}
                        ${searchField('Cidade', 'qe-cidade', p.cidade, listaCidades)}
                        ${plainField('Gerência', 'qe-gerencia', p.gerencia)}
                        ${plainField('Vendedor', 'qe-vendedor', p.vendedor)}
                        ${plainField('E-mail', 'qe-email', p.email, 'email')}
                    </div>
                </div>

                ${linkedVisitasCount > 0 ? `
                <div class="qe-v2-section">
                    <p class="qe-v2-section-title">Visitas vinculadas <span class="qe-v2-section-count">${linkedVisitasCount}</span></p>
                    ${linkedVisitas.map((v) => `
                        <div class="funil-linked-proposta-row">
                            <div class="funil-linked-proposta-main">
                                <button type="button" class="section-link-button qe-linked-visita-open" data-visita-id="${escapeHtml(v.id)}">${escapeHtml(v.tipoVisita || 'Visita')} · ${escapeHtml(v.vendedorGerente || '-')} · ${escapeHtml(v.dataVisita || '-')}</button>
                                ${v.observacao ? `<button type="button" class="qe-v2-obs-toggle" title="Ver observação" aria-label="Ver observação">💬</button>` : ''}
                            </div>
                            ${v.observacao ? `<p class="funil-linked-proposta-obs" hidden>${escapeHtml(v.observacao)}</p>` : ''}
                        </div>
                    `).join('')}
                </div>` : ''}

                <div class="qe-v2-section">
                    <p class="qe-v2-section-title">Atualizações / Obs</p>
                    <textarea id="qe-obs" rows="8">${escapeHtml(withDatedNoteHeader(p.obs))}</textarea>
                </div>
            </div>`;

        initializeSearchableInput({ input: panel.querySelector('#qe-cidade'), menu: panel.querySelector('#qe-cidade-menu'), items: listaCidades, allowFreeText: true });
        initializeSearchableInput({ input: panel.querySelector('#qe-foco'), menu: panel.querySelector('#qe-foco-menu'), items: listaFoco, allowFreeText: true });

        let selStatus = p.status || 'Aguardando';
        let isDirty = false;
        const saveBtn = panel.querySelector('#qe-save');
        const markDirty = () => {
            if (isDirty) return;
            isDirty = true;
            saveBtn.disabled = false;
            saveBtn.classList.remove('is-clean');
            saveBtn.textContent = '💾 Salvar';
        };
        const markClean = () => {
            isDirty = false;
            saveBtn.disabled = true;
            saveBtn.classList.add('is-clean');
            saveBtn.textContent = '✓ Salvo';
        };
        panel.addEventListener('input', markDirty);
        panel.addEventListener('change', markDirty);

        panel.querySelectorAll('.qe-status-btn').forEach((b) => b.addEventListener('click', () => {
            selStatus = b.dataset.s;
            panel.querySelectorAll('.qe-status-btn').forEach((x) => x.classList.toggle('is-active', x === b));
            markDirty();
        }));

        const ta = panel.querySelector('#qe-obs');
        setTimeout(() => { ta.focus({ preventScroll: true }); selectNoteHint(ta); }, 20);

        // Produtos: chips a partir do texto livre existente ("A + B + C").
        // "+ Adicionar" usa prompt() — mais simples que um input inline extra
        // num painel já compacto, e é o mesmo padrão usado em outros lugares
        // do app pra "um valor rápido" (ex.: Motivo da perda no Funil).
        const rewireChips = () => {
            const wrap = panel.querySelector('#qe-produtos-chips');
            wrap.innerHTML = chipListHtml();
            wrap.querySelectorAll('.qe-v2-chip-remove').forEach((btn) => {
                btn.addEventListener('click', () => {
                    draftProdutos.splice(Number(btn.dataset.i), 1);
                    rewireChips();
                    markDirty();
                });
            });
            wrap.querySelector('#qe-produto-add')?.addEventListener('click', () => {
                const novo = (prompt('Novo produto:') || '').trim();
                if (!novo) return;
                draftProdutos.push(novo);
                rewireChips();
                markDirty();
            });
        };
        rewireChips();

        // Menu "⋮" — fecha ao clicar fora (listener em document removido e
        // reatribuído a cada abertura, pra não vazar entre trocas de card).
        const menuToggle = panel.querySelector('#qe-menu-toggle');
        const menu = panel.querySelector('#qe-menu');
        menuToggle?.addEventListener('click', (e) => {
            e.stopPropagation();
            const opening = !menu.classList.contains('is-open');
            menu.classList.toggle('is-open', opening);
            if (_qeMenuOutsideClick) { document.removeEventListener('click', _qeMenuOutsideClick); _qeMenuOutsideClick = null; }
            if (opening) {
                _qeMenuOutsideClick = (ev) => {
                    if (!menu.contains(ev.target) && ev.target !== menuToggle) {
                        menu.classList.remove('is-open');
                        document.removeEventListener('click', _qeMenuOutsideClick);
                        _qeMenuOutsideClick = null;
                    }
                };
                document.addEventListener('click', _qeMenuOutsideClick);
            }
        });

        panel.querySelector('#qe-full').addEventListener('click', () => navigateTo('proposal-edit', { proposal: p }));
        panel.querySelector('#qe-act-edit')?.addEventListener('click', () => navigateTo('proposal-edit', { proposal: p }));
        panel.querySelector('#qe-act-agendar')?.addEventListener('click', () => abrirAgendarRetorno({ cliente: p.cliente, cidade: p.cidade, vendedor: p.vendedor, propostaOrigemId: p.id }, () => openProposalQuickPanel(p.id)));
        panel.querySelector('#qe-act-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: p.cliente }));
        panel.querySelector('#qe-act-whatsapp')?.addEventListener('click', () => {
            const text = `*Proposta - ${p.cliente}*\nStatus: ${p.status}\nFoco: ${p.foco || '-'}\nCidade: ${p.cidade || '-'}\nÚltima atualização: ${p.atualizacao || '-'}\nObs: ${p.obs || '-'}`;
            shareWhatsApp(text);
        });
        panel.querySelector('#qe-link-funil')?.addEventListener('click', () => openLinkFunilModal(p, () => openProposalQuickPanel(p.id)));
        panel.querySelector('#qe-ver-funil')?.addEventListener('click', (e) => {
            const id = e.currentTarget.dataset.funilId;
            if (id) navigateTo('funil-detail', { id });
        });
        panel.querySelector('#qe-desvincular-funil')?.addEventListener('click', async () => {
            const funilId = p.funilVinculado;
            const r = await callAPI('updateProposal', { id: p.id, funilVinculado: '', user: state.currentUser }).catch((err) => ({ status: 'error', message: err.message }));
            if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível desvincular.', true); return; }
            if (funilId) callAPI('updateFunil', { id: funilId, propostaVinculada: '', user: state.currentUser }).catch(() => {});
            p.funilVinculado = '';
            const i = (state.proposals || []).findIndex((x) => String(x.Id || x.id) === String(p.id));
            if (i >= 0) { state.proposals[i] = { ...state.proposals[i], FunilVinculado: '', funilVinculado: '' }; saveCache('proposals', state.proposals); }
            showToast('Vínculo removido.');
            openProposalQuickPanel(p.id);
        });
        panel.querySelector('#qe-link-visita')?.addEventListener('click', () => openLinkVisitaModal(p, () => openProposalQuickPanel(p.id)));
        panel.querySelector('#qe-link-visita-menu')?.addEventListener('click', () => openLinkVisitaModal(p, () => openProposalQuickPanel(p.id)));
        panel.querySelector('#qe-ver-visitas')?.addEventListener('click', () => navigateTo('proposal-detail', { id: p.id }));
        panel.querySelectorAll('.qe-linked-visita-open').forEach((btn) => {
            btn.addEventListener('click', () => navigateTo('visit-detail', { id: btn.dataset.visitaId }));
        });
        panel.querySelectorAll('.qe-v2-obs-toggle').forEach((btn) => {
            btn.addEventListener('click', () => {
                const obsEl = btn.closest('.funil-linked-proposta-row')?.querySelector('.funil-linked-proposta-obs');
                if (obsEl) obsEl.hidden = !obsEl.hidden;
            });
        });

        panel.querySelector('#qe-save').addEventListener('click', () => {
            const obs = stripEmptyDatedLine(ta.value);
            const cliente = panel.querySelector('#qe-cliente')?.value.trim();
            const cidade = panel.querySelector('#qe-cidade')?.value.trim();
            const vendedor = panel.querySelector('#qe-vendedor')?.value.trim();
            const gerencia = panel.querySelector('#qe-gerencia')?.value.trim();
            const foco = panel.querySelector('#qe-foco')?.value.trim();
            const produtos = draftProdutos.join(' + ');
            const dataValue = panel.querySelector('#qe-data')?.value || '';
            const dataLimiteValue = panel.querySelector('#qe-data-limite')?.value || '';
            const email = panel.querySelector('#qe-email')?.value.trim();
            showToast('Salvo.');
            markClean();
            // Se o novo status tirar esse card do filtro atual (ex.: filtrado
            // por "Aguardando" e o card virou "Ganhamos"), pula pro próximo
            // da lista em vez de continuar mostrando um card que já sumiu —
            // dá pra processar a fila inteira sem reselecionar manualmente.
            const idsBefore = Array.from(document.querySelectorAll('#proposal-list-container [data-proposal-id]')).map((el) => el.dataset.proposalId);
            const posBefore = idsBefore.indexOf(String(p.id));
            applyProposalQuickPatch(p, {
                status: selStatus, obs, cliente, cidade, vendedor, gerencia, foco, produtos,
                data: dataValue, dataLimite: dataLimiteValue, email
            }, () => {
                normalized = state.proposals.map(normalizeProposal);
                renderFiltered();
                const idsAfter = new Set(Array.from(document.querySelectorAll('#proposal-list-container [data-proposal-id]')).map((el) => el.dataset.proposalId));
                if (!idsAfter.has(String(p.id)) && posBefore > -1) {
                    const nextId = idsBefore.slice(posBefore + 1).find((id) => idsAfter.has(id));
                    if (nextId) {
                        openProposalQuickPanel(nextId);
                    } else {
                        qeSelectedId = null;
                        const qePanel = document.getElementById('qe-panel');
                        if (qePanel) qePanel.innerHTML = `<p class="helper-text" style="padding:1.25rem;text-align:left">Tudo processado por aqui — clique numa proposta da lista pra continuar editando.</p>`;
                    }
                }
            });
        });
    }

    const _proposalFilterIds = ['pf-search', 'pf-status', 'pf-cidade', 'pf-foco', 'pf-atrasada', 'pf-dup', 'pf-period', 'pf-vendor',
        'pf-date-from', 'pf-date-to', 'pf-prazo-from', 'pf-prazo-to'];
    wireMultiCheckFilter({ triggerId: 'pf-status-trigger', inputId: 'pf-status', menuId: 'pf-status-menu', options: availableStatuses });
    wireMultiCheckFilter({ triggerId: 'pf-cidade-trigger', inputId: 'pf-cidade', menuId: 'pf-cidade-menu', options: availableCities });
    wireMultiCheckFilter({ triggerId: 'pf-foco-trigger', inputId: 'pf-foco', menuId: 'pf-foco-menu', options: availableFocos });
    if (isAdmGer) {
        wireMultiCheckFilter({ triggerId: 'pf-vendor-trigger', inputId: 'pf-vendor', menuId: 'pf-vendor-menu', options: availableVendors });
    }

    // Restaura os filtros lembrados da última visita a esta tela.
    _proposalFilterIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el && state.proposalFilters[id]) el.value = state.proposalFilters[id];
    });
    // Filtro de Vendedor compartilhado entre Visitas, Propostas e Funil
    // (state.sharedVendorFilter): escolher um vendedor numa tela já deixa ele
    // filtrado nas outras duas, e "Limpar" numa limpa nas três.
    {
        const vendorEl = document.getElementById('pf-vendor');
        if (vendorEl && state.sharedVendorFilter !== undefined) vendorEl.value = state.sharedVendorFilter;
    }
    const syncProposalMultiCheckLabels = () => {
        syncMultiCheckFilterLabel('pf-status-trigger', 'pf-status');
        syncMultiCheckFilterLabel('pf-cidade-trigger', 'pf-cidade');
        syncMultiCheckFilterLabel('pf-foco-trigger', 'pf-foco');
        syncMultiCheckFilterLabel('pf-vendor-trigger', 'pf-vendor');
    };
    syncProposalMultiCheckLabels();

    const _proposalTextFilterIds = new Set(['pf-search']);
    const _debouncedProposalFilter = debounce(renderFiltered, 250);
    _proposalFilterIds.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        // Grava em state.proposalFilters a cada mudança — a restauração lá
        // em cima já lia daqui, mas nada gravava, então o filtro nunca era
        // lembrado de verdade (sumia em qualquer re-render da tela).
        const remember = () => {
            state.proposalFilters[id] = el.value;
            if (id === 'pf-vendor') state.sharedVendorFilter = el.value;
        };
        if (_proposalTextFilterIds.has(id)) { el.addEventListener('input', () => { remember(); _debouncedProposalFilter(); }); }
        // 'change' cobre <select> e o clique numa opção do filtro de múltipla
        // escolha (Status/Cidade/Vendedor), que só dispara 'change'.
        el.addEventListener('change', () => { remember(); renderFiltered(); });
    });

    document.getElementById('proposal-filter-clear')?.addEventListener('click', () => {
        _proposalFilterIds.forEach((id) => { const el = document.getElementById(id); if (el) { el.value = ''; } });
        syncProposalMultiCheckLabels();
        state.proposalFilters = {};
        state.sharedVendorFilter = '';
        state.proposalsYearFilter = null;
        const scopeSelect = document.getElementById('proposal-scope-select');
        if (scopeSelect && scopeSelect.value !== '90') { scopeSelect.value = '90'; applyProposalScopeChange('90'); }
        renderFiltered();
        updateYearSelect();
    });

    // "Carregar últimos" — select único no lugar do antigo input+"Carregar"
    // +"Ver tudo". Dia-count reusa o mesmo caminho de sempre (recarrega a
    // página com state.loadDias novo); "Tudo" reusa o fetch-all em memória
    // que já existia (sem navegar/recarregar a tela inteira).
    async function applyProposalScopeChange(value) {
        if (value === 'all') {
            const listEl = document.getElementById('proposal-list-container');
            if (listEl) listEl.innerHTML = `<div class="scope-loading"><span class="dots-spinner"></span> Carregando histórico completo...</div>`;
            try {
                const r = await callAPI('getProposals', { user: state.currentUser, meses: 0 });
                if (r.status === 'success') {
                    state.proposals = r.proposals || [];
                    state.proposalsScope = 'all';
                    saveCache('proposals_all', state.proposals);
                    normalized = state.proposals.map(normalizeProposal);
                    wireMultiCheckFilter({ triggerId: 'pf-status-trigger', inputId: 'pf-status', menuId: 'pf-status-menu', options: Array.from(new Set(normalized.map((p) => p.status).filter(Boolean))) });
                    wireMultiCheckFilter({ triggerId: 'pf-cidade-trigger', inputId: 'pf-cidade', menuId: 'pf-cidade-menu', options: Array.from(new Set(normalized.map((p) => p.cidade).filter(Boolean))).sort() });
                    wireMultiCheckFilter({ triggerId: 'pf-foco-trigger', inputId: 'pf-foco', menuId: 'pf-foco-menu', options: Array.from(new Set(normalized.map((p) => p.foco).filter(Boolean))).sort() });
                    if (isAdmGer) wireMultiCheckFilter({ triggerId: 'pf-vendor-trigger', inputId: 'pf-vendor', menuId: 'pf-vendor-menu', options: Array.from(new Set(normalized.map((p) => p.vendedor).filter(Boolean))).sort() });
                    renderFiltered();
                    updateYearSelect();
                }
            } catch (e) {}
            return;
        }
        const v = parseInt(value, 10);
        if (v > 0) { state.loadDias = v; saveCache('proposals', null); navigateTo('proposals'); }
    }
    document.getElementById('proposal-scope-select')?.addEventListener('change', (e) => applyProposalScopeChange(e.target.value));

    function updateYearSelect() {
        const dates = normalized.map((p) => parseDisplayDate(p.data));
        wireYearSelect('proposal-year-select', dates, state.proposalsYearFilter, (year) => {
            state.proposalsYearFilter = year;
            renderFiltered();
        });
    }
    updateYearSelect();

    document.getElementById('btn-new-proposal')?.addEventListener('click', () => navigateTo('proposal-new'));
    document.getElementById('proposal-select-toggle')?.addEventListener('click', (e) => {
        selectMode = !selectMode;
        if (!selectMode) selectedIds.clear();
        e.currentTarget.classList.toggle('is-on', selectMode);
        renderFiltered();
    });
    document.getElementById('proposals-campanha-btn')?.addEventListener('click', async () => {
        const { openSelecionarClientesModal } = await import('./campanhas.js');
        openSelecionarClientesModal('proposta', _propsCampanhaList);
    });
    document.getElementById('proposals-campanha-combinada-btn')?.addEventListener('click', async () => {
        const { openCampanhaCombinadaModal } = await import('./campanhas.js');
        openCampanhaCombinadaModal();
    });
    document.getElementById('qe-toggle')?.addEventListener('click', (e) => {
        quickEdit = !quickEdit;
        try { localStorage.setItem('proposals_quick_edit', quickEdit ? '1' : '0'); } catch (err) {}
        e.currentTarget.classList.toggle('is-on', quickEdit);
        const goingOn = quickEdit;
        // Abre o primeiro card junto com o painel para não deixar um card
        // focado na lista enquanto o painel ainda mostra a instrução vazia.
        qeSelectedId = goingOn
            ? (document.querySelector('#proposal-list-container .proposal-card[data-proposal-id]')?.dataset.proposalId || null)
            : null;
        // Ao LIGAR: esconde busca/filtros/período (só lista + painel).
        document.getElementById('main-content')?.classList.toggle('qe-focus', goingOn);
        renderFiltered();
        requestAnimationFrame(() => {
            document.getElementById('main-content')?.scrollTo({ top: 0, behavior: 'auto' });
            window.scrollTo({ top: 0, behavior: 'auto' });
        });
    });
    document.getElementById('proposals-csv-btn')?.addEventListener('click', () => {
        if (!lastFilteredProposals.length) { showToast('Nenhuma proposta para os filtros selecionados.', true); return; }
        const stamp = new Date().toISOString().slice(0, 10);
        downloadXLSX(lastFilteredProposals, `propostas-${stamp}.xlsx`, [
            { key: 'data', label: 'Data', type: 'date' },
            { key: 'vendedor', label: 'Nome do Vendedor' },
            { key: 'cliente', label: 'Nome do Cliente' },
            { key: 'foco', label: 'Foco' },
            { key: 'produtos', label: 'Produto' },
            { key: 'obs', label: 'Obs' }
        ], 'Propostas');
    });
    document.getElementById('update-summary-btn')?.addEventListener('click', () => {
        openSummaryModal(() => navigateTo('proposals'));
    });
    renderFiltered();

    // Carrega o Funil em 2º plano só pra marcar os clientes que já estão
    // nele (botão ✅). Re-renderiza a lista quando chegar.
    if (state.canCreateProposalFunil && (!Array.isArray(state.funil) || !state.funil.length)) {
        ensureFunilForDedup().then(() => {
            if (state.currentPage === 'proposals') renderFiltered();
        });
    }

    const overdueCount = normalized.filter((p) => p.atrasada).length;
    updateProposalsBadge(overdueCount);
}


// Marca NaoDuplicado no item cru (state + caches do aparelho) — a tela
// trabalha com cópias normalizadas, e sem isso a marcação não sobrevivia a
// um recarregar.
function marcarNaoDupNoCache(chaves, id, ehOItem, listaState) {
    (listaState || []).forEach((x) => { if (ehOItem(x)) { x.NaoDuplicado = 'Sim'; x.naoDuplicado = 'Sim'; } });
    chaves.forEach((k) => {
        const c = loadCache(k);
        if (!Array.isArray(c)) return;
        let mudou = false;
        c.forEach((x) => { if (ehOItem(x)) { x.NaoDuplicado = 'Sim'; x.naoDuplicado = 'Sim'; mudou = true; } });
        if (mudou) saveCache(k, c);
    });
}

// Quantos cartões a lista de Propostas desenha por vez ("Carregar mais"),
// mesmo número da lista de Visitas.
const PROPOSALS_PAGE_SIZE = 50;

export async function renderProposalsPage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('proposals');
    ensureStyles('visits'); // cartão de filtros compacto (vf2-*)
    // Edição rápida sempre começa desligada — o usuário liga clicando.
    try { localStorage.removeItem('proposals_quick_edit'); } catch (e) {}
    document.getElementById('main-content')?.classList.remove('qe-focus');
    const mainContent = document.getElementById('main-content');
    const loadAll = state.navLoadAll === 'proposals';
    state.navLoadAll = null;
    const cachedAllRaw = loadCache('proposals_all');
    const cached3mRaw  = loadCache('proposals');
    // Cache vazio ([]) conta como "sem cache" — senão um refresh incremental
    // (que só busca poucos dias) nunca reconstrói a lista completa.
    const cachedAll = (Array.isArray(cachedAllRaw) && cachedAllRaw.length > 0) ? cachedAllRaw : null;
    const cached3m  = (Array.isArray(cached3mRaw) && cached3mRaw.length > 0) ? cached3mRaw : null;
    // Padrão: janela de 90 dias (state.loadDias). O histórico completo só
    // quando a pessoa pede ("Ver tudo"/"Tudo" no filtro) — antes, se o cache
    // completo existisse de alguma visita anterior, a tela abria em "Tudo".
    const cachedProposals = loadAll ? cachedAll : cached3m;
    if (cachedProposals) {
        state.proposalsScope = loadAll ? 'all' : '3m';
        state.proposals = cachedProposals;
        fillProposalsContent(mainContent, state.proposals);
        addScrollTop();

        initSearchBarAutoHide();
        initPullToRefresh(async () => {
            const r = await getProposals(state.proposalsScope === 'all' ? 0 : undefined);
            if (r.status === 'success' && state.currentPage === 'proposals') {
                state.proposals = r.proposals || [];
                const el = document.getElementById('main-content');
                if (el) { fillProposalsContent(el, state.proposals); }
            }
        });
        // Não usar getProposals(3): sem 'since' válido (expira em 24h) o merge
        // não roda e a lista era trocada por só os últimos 3 dias. Recarrega a
        // janela cheia; com 'since' o backend já devolve só o delta.
        getProposals(loadAll ? 0 : undefined);
        return;
    }
    mainContent.innerHTML = loadingState('📄', 'Carregando suas propostas...');
    const result = await getProposals(loadAll ? 0 : undefined);
    if (!_navOk()) return;
    state.proposalsScope = result.scope || 'all';
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao carregar propostas.')}</p>`;
        return;
    }
    state.proposals = result.proposals || [];
    fillProposalsContent(mainContent, state.proposals);
    addScrollTop();

    initSearchBarAutoHide();
    initPullToRefresh(async () => {
            const r = await getProposals(state.proposalsScope === 'all' ? 0 : undefined);
            if (r.status === 'success' && state.currentPage === 'proposals') {
                state.proposals = r.proposals || [];
                const el = document.getElementById('main-content');
                if (el) { fillProposalsContent(el, state.proposals); }
            }
        });
}


// Vincular manualmente uma Proposta a uma oportunidade do Funil já
// cadastrada — fallback pro casamento automático (cliente+foco) lá em
// cima, pra quando a grafia do cliente é diferente entre as duas abas e o
// app não acha sozinho. Espelha openLinkPropostaModal (funil.js).
function openLinkFunilModal(proposal, onLinked) {
    ensureFunilForDedup().then(() => {
        const buildItems = () => (state.funil || []).map((f) => {
            const foco = f.foco || f.Foco || '';
            const aplicacao = f.aplicacao || f.Aplicacao || '';
            // Foco e Aplicação às vezes têm o mesmo valor — sem dedupe a tag
            // mostrava "EKKOA · EKKOA" repetido, sem informação extra.
            const tag = [foco, aplicacao].filter(Boolean)
                .filter((v, i, arr) => i === 0 || v.toLowerCase() !== arr[i - 1].toLowerCase())
                .join(' · ');
            return {
                id: String(f.id || f.Id || ''),
                cliente: f.cliente || f.Cliente || '-',
                tag,
                cidade: f.cidade || f.Cidade || '',
                data: f.data || f.Data || ''
            };
        }).filter((it) => it.id);

        openLinkPickerModal({
            eyebrow: `Proposta · ${proposal.cliente || 'Cliente'}`,
            title: 'Vincular ao Funil',
            contextText: `Vinculando à proposta de ${proposal.cliente || 'cliente'}${proposal.data ? ' · ' + proposal.data : ''}${proposal.vendedor ? ' · ' + proposal.vendedor : ''}${proposal.cidade ? ' · ' + proposal.cidade : ''}`,
            searchPlaceholder: 'Buscar por cliente, cidade ou vendedor...',
            confirmLabel: 'Vincular oportunidade selecionada',
            emptyNoun: 'oportunidade do Funil',
            currentCliente: proposal.cliente,
            items: buildItems(),
            loadMoreLabel: '🔄 Carregar histórico completo do Funil',
            onLoadMore: async () => { await fetchTudoFunil(); return buildItems(); },
            onConfirm: async (funilId) => {
                const r = await callAPI('updateProposal', { id: proposal.id, funilVinculado: funilId, user: state.currentUser })
                    .catch((e) => ({ status: 'error', message: e.message }));
                if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível vincular.', true); return; }
                callAPI('updateFunil', { id: funilId, propostaVinculada: proposal.id, user: state.currentUser }).catch(() => {});
                proposal.funilVinculado = funilId;
                const i = (state.proposals || []).findIndex((x) => String(x.Id || x.id) === String(proposal.id));
                if (i >= 0) { state.proposals[i] = { ...state.proposals[i], FunilVinculado: funilId, funilVinculado: funilId }; saveCache('proposals', state.proposals); }
                showToast('Vinculado ao Funil.');
                if (onLinked) onLinked(); else renderProposalDetailPage(proposal.id);
            }
        });
    });
}

// Mesma ideia de openLinkFunilModal acima, só que pra Visita — quem guarda
// o vínculo aqui é a própria Visita (propostaVinculada, ver
// handleLinkVisitaProposta em lib/handlers/visits.js), não a Proposta.
function openLinkVisitaModal(proposal, onLinked) {
    ensureVisitsForDedup().then(() => {
        const buildItems = () => (state.visits || [])
            .filter((v) => String(v.propostaVinculada || v.PropostaVinculada || '') !== String(proposal.id))
            .map((v) => ({
                id: String(v.id || v.ID || ''),
                cliente: v.cliente || v.Cliente || '-',
                tag: v.tipoVisita || v['Tipo da Visita'] || '',
                cidade: v.cidade || v.Cidade || '',
                data: v.dataVisita || v['Data da Visita'] || '',
                hint: String(v.observacao || v['Observação'] || '')
            })).filter((it) => it.id);

        openLinkPickerModal({
            eyebrow: `Proposta · ${proposal.cliente || 'Cliente'}`,
            title: 'Vincular a uma visita',
            contextText: `Vinculando à proposta de ${proposal.cliente || 'cliente'}${proposal.data ? ' · ' + proposal.data : ''}${proposal.vendedor ? ' · ' + proposal.vendedor : ''}${proposal.cidade ? ' · ' + proposal.cidade : ''}`,
            searchPlaceholder: 'Buscar por cliente, cidade ou tipo...',
            confirmLabel: 'Vincular visita selecionada',
            emptyNoun: 'visita',
            currentCliente: proposal.cliente,
            items: buildItems(),
            multiSelect: true,
            loadMoreLabel: '🔄 Carregar histórico completo de visitas',
            onLoadMore: async () => { await fetchTudoVisitas(); return buildItems(); },
            onConfirm: async (visitaIds) => {
                // Uma de cada vez (não Promise.all) — mesma cautela de sempre
                // com escrita no Sheets, pra não arriscar corrida entre linhas.
                let ok = 0, falhas = 0;
                for (const visitaId of visitaIds) {
                    const r = await callAPI('linkVisitaProposta', { id: visitaId, propostaVinculada: proposal.id, user: state.currentUser })
                        .catch((e) => ({ status: 'error', message: e.message }));
                    if (!r || r.status !== 'success') { falhas++; continue; }
                    ok++;
                    const i = (state.visits || []).findIndex((x) => String(x.ID || x.id) === String(visitaId));
                    if (i >= 0) { state.visits[i] = { ...state.visits[i], PropostaVinculada: proposal.id, propostaVinculada: proposal.id }; }
                }
                if (ok) saveCache('visits_all', state.visits);
                if (ok && !falhas) showToast(ok > 1 ? `${ok} visitas vinculadas.` : 'Vinculado à visita.');
                else if (ok && falhas) showToast(`${ok} vinculada(s), ${falhas} falharam.`, true);
                else showToast('Não foi possível vincular.', true);
                if (onLinked) onLinked(); else renderProposalDetailPage(proposal.id);
            }
        });
    });
}

export async function renderProposalDetailPage(id) {
    const _navOk = navegacaoAtiva();
    ensureStyles('proposals');
    ensureStyles('visits'); // menu ⋯ (ag-more-wrap) dos detalhes
    // Contexto novo da Agenda (clicou um card de lá agora) sempre vence e
    // fica guardado por Id; sem contexto novo, só mantém o que já tinha se
    // for a MESMA proposta (reabertura por edição/Cliente 360°/back do
    // navegador) — outra proposta sem vir da Agenda descarta o valor
    // antigo, senão ficaria "pendurado" afetando uma proposta não
    // relacionada.
    if (state.agendaReturnTo) {
        _proposalDetailAgendaReturn = { id: String(id), ...state.agendaReturnTo };
        state.agendaReturnTo = null;
    } else if (_proposalDetailAgendaReturn && String(_proposalDetailAgendaReturn.id) !== String(id)) {
        _proposalDetailAgendaReturn = null;
    }
    const agendaReturn = (_proposalDetailAgendaReturn && String(_proposalDetailAgendaReturn.id) === String(id)) ? _proposalDetailAgendaReturn : null;
    const mainContent = document.getElementById('main-content');
    // A lista deixa um botão de "voltar ao topo" pra trás (só o próprio
    // addScrollTop remove o anterior, e essa página não chama de novo).
    document.getElementById('page-scroll-top')?.remove();
    if (!state.proposals.find(p => String(p.Id || p.id) === String(id))) {
        mainContent.innerHTML = skeletonDetail(10);
    }

    const result = await getProposalById(id);
    if (!_navOk()) return;
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Proposta não encontrada.')}</p>`;
        return;
    }

    const proposal = normalizeProposal(result.proposal);
    state.currentProposal = proposal;

    // Sempre carrega (não só quando pode criar) — o vínculo manual abaixo
    // (Funil vinculado) vale pra qualquer um ver/usar, é diferente de poder
    // criar oportunidade nova.
    await ensureFunilForDedup();
    if (!_navOk()) return;
    const funilDoCliente = funilItemForProposta(proposal.cliente, proposal.foco);
    const funilAlerta = funilEmAlerta(funilDoCliente);
    const funilStatusTxt = escapeHtml(String((funilDoCliente && (funilDoCliente.status || funilDoCliente.Status)) || ''));
    // Vínculo manual (ver openLinkFunilModal) — pro caso do casamento
    // automático acima (por cliente+foco) não achar por causa de grafia
    // diferente entre as duas abas.
    const funilLinkado = proposal.funilVinculado
        ? (state.funil || []).find((fx) => String(fx.id || fx.Id) === String(proposal.funilVinculado))
        : null;
    const funilSugestao = !funilLinkado ? funilCandidateForProposal(proposal) : null;

    // Visitas vinculadas manualmente (ver openLinkVisitaModal) — mesmo
    // padrão de Visita↔Funil, quem guarda o vínculo é a própria Visita.
    await ensureVisitsForDedup();
    if (!_navOk()) return;
    const visitasLinkadas = (state.visits || [])
        .filter((v) => String(v.propostaVinculada || v.PropostaVinculada || '') === String(proposal.id))
        .map((v) => normalizeVisit(v))
        .sort((a, b) => (parseDisplayDate(b.dataVisita) || 0) - (parseDisplayDate(a.dataVisita) || 0));

    // Anterior/Próxima seguem a ordem da última lista renderizada
    // (state.proposalsNavOrder) — só aparece quando esta proposta faz parte
    // dela (senão não haveria "vizinhos" coerentes pra mostrar).
    const navOrder = state.proposalsNavOrder || [];
    const navIdx = navOrder.findIndex((navId) => String(navId) === String(proposal.id));
    const navPrevId = navIdx > 0 ? navOrder[navIdx - 1] : null;
    const navNextId = navIdx >= 0 && navIdx < navOrder.length - 1 ? navOrder[navIdx + 1] : null;
    const showNav = navIdx >= 0 && navOrder.length > 1;

    const fechada = /^(ganhamos|perdido)$/.test(normStatus(proposal.status));
    const prazo = !fechada && proposal.dataLimite ? prazoRelativo(proposal.dataLimite) : null;
    if (prazo) prazo.rotulo = 'Data limite:';
    const itens = itensDaProposta(proposal.resumo);
    const totalItens = itens && itens.every((it) => it.total !== null) ? itens.reduce((acc, it) => acc + it.total, 0) : null;
    const camposProposta = [
        ['Foco', proposal.foco, 'target'],
        ['Produtos', proposal.produtos, 'box'],
        ['Gerência', proposal.gerencia, 'building'],
        ['Data Limite', proposal.dataLimite, 'calendar'],
        ['Última Atualização', proposal.atualizacao, 'clock'],
        ['E-mail', proposal.email, 'mail'],
        ['Obs', proposal.obs, 'note']
    ];
    const statusSelect = `<select id="dl-status-proposta" class="${proposalStatusClass(proposal.status, false)} dl-status-select" aria-label="Status da proposta (toque para trocar)" title="Trocar status">${statusOptionsHtml(proposal.status).replace(proposal.status ? '<option value="">Selecione</option>' : '<option value="">Selecione</option>', proposal.status ? '' : '<option value="" selected disabled>Sem status</option>')}</select>`;
    const proximoDaProposta = (ags) => proximoPassoHtml(proximoRetorno(ags, { cliente: proposal.cliente, propostaId: proposal.id }));
    const rawProposal = result.proposal || {};
    const eventosProposta = (ags) => [
        { data: proposal.data, hora: proposal.hora, titulo: 'Proposta criada', detalhe: [proposal.foco, proposal.produtos].filter(Boolean).join(' · '), quem: proposal.vendedor, tipo: 'criacao', ordem: 9 },
        eventoUltimaAlteracao(rawProposal.SyncTimestamp || rawProposal.syncTimestamp, proposal.atualizacao, `Última atualização${proposal.status ? ' · status atual: ' + proposal.status : ''}`),
        ...entradasDatadas(proposal.obs).map((e) => ({ data: e.data, titulo: 'Anotação registrada', detalhe: e.texto, tipo: 'nota' })),
        ...visitasLinkadas.map((v) => ({ data: v.dataVisita, hora: v.horario, titulo: `Visita vinculada${v.tipoVisita ? ' · ' + v.tipoVisita : ''}`, quem: v.vendedorGerente, tipo: 'vinculo' })),
        ...eventosDeAgendamentos(agendamentosDoCliente(ags, { cliente: proposal.cliente, propostaId: proposal.id }))
    ].filter(Boolean);
    const vinculoMenu = vincularMenuHtml([
        { id: 'dl-vinc-funil', label: '🎯 Vincular ao Funil', desabilitado: !!proposal.funilVinculado || !podeVerTela('funil'), motivo: proposal.funilVinculado ? 'já vinculada' : '' },
        { id: 'dl-vinc-visita', label: '📋 Vincular a uma Visita', desabilitado: !podeVerTela('visits') }
    ]);
    const agsIniciais = state.agendamentos || [];

    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Propostas', page: 'proposals' }, { label: proposal.cliente || 'Proposta' }])}
        <div class="page-header compact-header">
            <button type="button" id="back-proposals" style="background:none;border:none;color:#64748B;font-size:0.87rem;cursor:pointer;display:flex;align-items:center;gap:0.3rem;padding:0">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="15,18 9,12 15,6"/></svg>
                Voltar
            </button>
            ${showNav ? `
            <div class="detail-nav-group">
                <button type="button" class="mini-button mini-button-icon" id="proposal-nav-prev" title="Proposta anterior" aria-label="Proposta anterior" ${!navPrevId ? 'disabled' : ''}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="15,18 9,12 15,6"/></svg>
                </button>
                <span class="detail-nav-count">${navIdx + 1}/${navOrder.length}</span>
                <button type="button" class="mini-button mini-button-icon" id="proposal-nav-next" title="Próxima proposta" aria-label="Próxima proposta" ${!navNextId ? 'disabled' : ''}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="9,18 15,12 9,6"/></svg>
                </button>
            </div>` : ''}
            <h2>Detalhes da Proposta</h2>
        </div>
        ${resumoHtml({
            tipo: 'Proposta',
            cliente: titleCase(proposal.cliente),
            statusHtml: statusSelect,
            data: proposal.data, hora: proposal.hora,
            cidade: titleCase(proposal.cidade), vendedor: titleCase(proposal.vendedor),
            prazo,
            valor: totalItens ? `Total ${formatCurrency(totalItens)}` : null,
            selos: [
                proposal.atrasada ? `<span class="dl-selo">Sem atualização há ${proposal.diasAtraso} dias</span>` : '',
                proposal.foco ? `<span class="dl-selo">${escapeHtml(proposal.foco)}</span>` : ''
            ].filter(Boolean),
            proximoHtml: proximoDaProposta(agsIniciais),
            acoesHtml: acoesHtml([
                { id: 'edit-proposal', label: 'Editar', icone: actionIcon('edit', 15) },
                { id: 'proposal-agendar', label: 'Agendar retorno', icone: fieldIconSvg('calendar') },
                { html: vinculoMenu },
                { id: 'share-proposal-whatsapp', label: 'WhatsApp', icone: '💬', cls: 'mini-button-whatsapp' },
                proposal.cliente ? { id: 'proposal-c360', label: 'Cliente 360°', icone: actionIcon('user', 15), title: 'Ver histórico completo do cliente' } : null,
                proposal.cliente && state.canCreateProposalFunil && podeVerTela('funil') ? (funilLinkado
                    ? { id: 'proposal-in-funil', label: `No Funil${funilAlerta && funilStatusTxt ? ' · ' + funilStatusTxt : ''}`, icone: actionIcon(funilAlerta ? 'alert' : 'check', 15), cls: funilAlerta ? 'mini-button-danger' : '', title: 'Oportunidade vinculada — abrir' }
                    : funilSugestao
                        ? { id: 'proposal-link-suggested', label: 'Vincular ao Funil', icone: actionIcon('link', 15), title: `Correspondência por cliente e foco: ${funilSugestao.cliente || funilSugestao.Cliente || ''} · ${funilSugestao.foco || funilSugestao.Foco || ''}` }
                        : funilDoCliente
                            ? { id: 'proposal-in-funil', label: 'Ver oportunidade', icone: actionIcon('funnel', 15), title: 'Há uma oportunidade correspondente no Funil — abrir' }
                            : { id: 'proposal-to-funil', label: 'Ao Funil', icone: actionIcon('funnel', 15), title: 'Adicionar este cliente ao Funil de Vendas' }) : null
            ], [
                state.canDelete ? { id: 'delete-proposal', label: '🗑️ Excluir proposta', perigo: true } : null
            ])
        })}
        ${proposal.atrasada ? `
        <div class="alert-banner">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#F59E0B" stroke-width="2" stroke-linecap="round" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            Esta proposta está sem atualização há mais de 30 dias.
        </div>` : ''}
        <div class="card detail-card">
            ${linhasHtml(camposProposta)}
            ${maisDetalhesHtml({ id: proposal.id, campos: camposProposta })}
        </div>
        ${secaoHtml('Vínculos', `
        ${funilLinkado ? `
        <div class="card detail-card funil-link-card">
            <div class="funil-readonly-row">
                <span>Funil vinculado</span>
                <span>
                    <button type="button" class="section-link-button" id="ver-funil-vinculado">${escapeHtml(funilLinkado.cliente || funilLinkado.Cliente || '-')} · ${escapeHtml(funilLinkado.foco || funilLinkado.Foco || '-')}</button>
                    <button type="button" class="mini-button mini-button-danger" id="desvincular-funil">Desvincular</button>
                </span>
            </div>
        </div>` : `
        <div class="card detail-card funil-link-card">
            <div class="funil-readonly-row">
                <span>${funilSugestao ? 'Oportunidade compatível' : 'Funil vinculado'}</span>
                <span>${funilSugestao ? `${escapeHtml(funilSugestao.cliente || funilSugestao.Cliente || '-')} · ${escapeHtml(funilSugestao.foco || funilSugestao.Foco || '-')}` : ''}</span>
                <button type="button" class="mini-button${funilSugestao ? ' qe-link-suggestion' : ''}" id="vincular-funil">${funilSugestao ? '🔗 Vincular oportunidade sugerida' : '🔗 Vincular ao Funil'}</button>
            </div>
        </div>`}
        <div class="card detail-card funil-link-card">
            <div class="funil-readonly-row">
                <span>Visitas vinculadas${visitasLinkadas.length ? ` (${visitasLinkadas.length})` : ''}</span>
                <button type="button" class="mini-button" id="vincular-visita">📋 Vincular a uma Visita</button>
            </div>
            ${visitasLinkadas.length ? visitasLinkadas.map((v) => `
                <div class="funil-linked-proposta-row" data-visita-id="${escapeHtml(v.id)}">
                    <div class="funil-linked-proposta-main">
                        <button type="button" class="section-link-button funil-linked-visita-open" data-visita-id="${escapeHtml(v.id)}">${escapeHtml(v.tipoVisita || 'Visita')} · ${escapeHtml(v.vendedorGerente || '-')} · ${escapeHtml(v.dataVisita || '-')}</button>
                        <button type="button" class="mini-button mini-button-danger funil-linked-visita-unlink" data-visita-id="${escapeHtml(v.id)}">Desvincular</button>
                    </div>
                    ${v.observacao ? `<p class="funil-linked-proposta-obs">${escapeHtml(v.observacao)}</p>` : ''}
                </div>
            `).join('') : `<p class="helper-text" style="margin:0.5rem 0 0;text-align:left">Nenhuma visita vinculada ainda.</p>`}
        </div>

            <div id="dl-vinc-extra"><div class="dl-loading"><span class="dots-spinner"></span> Procurando contratos e sugestões do cliente...</div></div>
        `, { contagem: (proposal.funilVinculado ? 1 : 0) + visitasLinkadas.length })}
        <div id="dl-anexos">${secaoHtml('Anexos e itens', anexosHtml([], { itensHtml: itensHtml(itens, proposal.resumo) }).html, { aberta: !!proposal.resumo })}</div>
        <div id="dl-timeline">${secaoHtml('Linha do tempo', timelineHtml(eventosProposta(agsIniciais)) + '<p class="dl-tl-nota-rodape">Mudanças de status não ficam registradas com data; aparecem só a data da última atualização e as anotações.</p>', { aberta: false })}</div>
    `;

    const redesenharRetorno = (ags) => {
        const box = mainContent.querySelector('[data-dl-proximo]');
        if (box) { box.innerHTML = proximoDaProposta(ags); box.querySelectorAll('[data-dl-agendar]').forEach((b) => b.addEventListener('click', agendarRetorno)); }
        const tl = document.getElementById('dl-timeline');
        if (tl) { const aberto = tl.querySelector('details')?.open; tl.innerHTML = secaoHtml('Linha do tempo', timelineHtml(eventosProposta(ags)) + '<p class="dl-tl-nota-rodape">Mudanças de status não ficam registradas com data; aparecem só a data da última atualização e as anotações.</p>', { aberta: !!aberto }); ligarTimeline(tl); }
    };
    function agendarRetorno() {
        abrirAgendarRetorno({ cliente: proposal.cliente, cidade: proposal.cidade, vendedor: proposal.vendedor, propostaOrigemId: proposal.id }, () => redesenharRetorno(state.agendamentos));
    }
    carregarAgendamentos((ags) => { if (state.currentPage === 'proposal-detail' && String(state.currentProposal?.id) === String(proposal.id)) redesenharRetorno(ags); });
    ligarMenus(mainContent);
    ligarComuns(mainContent, { navigateTo, agendar: agendarRetorno });
    document.getElementById('proposal-agendar')?.addEventListener('click', agendarRetorno);
    document.getElementById('dl-vinc-funil')?.addEventListener('click', () => openLinkFunilModal(proposal));
    document.getElementById('dl-vinc-visita')?.addEventListener('click', () => openLinkVisitaModal(proposal, () => renderProposalDetailPage(proposal.id)));

    // Trocar status direto no detalhe — mesma lista e mesmo salvamento da
    // atualização rápida da lista (applyProposalQuickPatch). Só pede
    // confirmação quando a mudança encerra a proposta (Perdido / Ganhamos).
    const sel = document.getElementById('dl-status-proposta');
    sel?.addEventListener('change', async () => {
        const novo = sel.value;
        if (!novo || novo === proposal.status) return;
        const n = normStatus(novo);
        if (n === 'perdido' || n === 'ganhamos') {
            const ok = await confirmar({
                titulo: n === 'perdido' ? 'Marcar como Perdido?' : 'Marcar como Ganhamos?',
                texto: `A proposta de ${proposal.cliente || 'cliente'} será encerrada como "${novo}" e sai das propostas em andamento. Dá pra mudar de novo depois.`,
                botao: n === 'perdido' ? 'Marcar como Perdido' : 'Marcar como Ganhamos', perigo: n === 'perdido'
            });
            if (!ok) { sel.value = proposal.status; return; }
        }
        sel.disabled = true;
        const anterior = proposal.status;
        // onDone roda já no otimista e de novo se der erro (com o valor
        // anterior restaurado em state.proposals) — redesenha nos dois casos.
        // "Desfazer" no aviso grava de volta o status anterior (mesmo
        // salvamento, só que com o valor de antes).
        const trocar = (valor, aviso) => {
            let primeira = true;
            applyProposalQuickPatch(proposal, { status: valor, obs: proposal.obs }, () => {
                const eh = (x) => String(x.Id || x.id) === String(proposal.id);
                const atual = (state.proposals || []).find(eh);
                if (atual) patchCaches(['proposals_all'], eh, { status: atual.status || atual.Status, Status: atual.Status || atual.status, atualizacao: atual.atualizacao || atual.Atualizacao, Atualizacao: atual.Atualizacao || atual.atualizacao });
                if (primeira) aviso();
                primeira = false;
                if (state.currentPage === 'proposal-detail' && String(state.currentProposal?.id) === String(proposal.id)) renderProposalDetailPage(proposal.id);
            });
        };
        if (normStatus(novo) === 'ganhamos') comemorarGanhamos(titleCase(proposal.cliente || ''));
        trocar(novo, () => showToast(`Status alterado para ${novo}`, false, anterior ? () => trocar(anterior, () => showToast(`Status voltou para ${anterior}`, false, null, { sub: proposal.cliente || '' })) : null, { sub: proposal.cliente || '' }));
    });

    carregarExtrasProposta(proposal, visitasLinkadas, () => renderProposalDetailPage(proposal.id));

    document.getElementById('back-proposals').addEventListener('click', () => {
        if (agendaReturn) { navigateTo('calendar', { openDay: agendaReturn.day, openMonth: agendaReturn.month, openYear: agendaReturn.year, filter: agendaReturn.filter }); }
        else { goBackOrTo('proposals'); }
    });
    document.getElementById('proposal-nav-prev')?.addEventListener('click', () => { if (navPrevId) navigateTo('proposal-detail', { id: navPrevId }); });
    document.getElementById('proposal-nav-next')?.addEventListener('click', () => { if (navNextId) navigateTo('proposal-detail', { id: navNextId }); });
    document.getElementById('edit-proposal').addEventListener('click', () => navigateTo('proposal-edit', { proposal }));
    document.getElementById('proposal-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: proposal.cliente }));
    document.getElementById('proposal-to-funil')?.addEventListener('click', () => {
        state.funilPrefill = {
            cliente: proposal.cliente || '',
            cidade: proposal.cidade || '',
            foco: proposal.foco || '',
            atuacao: ''
        };
        navigateTo('funil-new');
    });
    document.getElementById('proposal-in-funil')?.addEventListener('click', () => {
        const id = funilDoCliente && (funilDoCliente.id || funilDoCliente.Id);
        if (id) navigateTo('funil-detail', { id: String(id) });
        else navigateTo('funil');
    });
    document.getElementById('proposal-link-suggested')?.addEventListener('click', () => openLinkFunilModal(proposal));
    document.getElementById('vincular-funil')?.addEventListener('click', () => openLinkFunilModal(proposal));
    document.getElementById('ver-funil-vinculado')?.addEventListener('click', () => {
        if (funilLinkado) navigateTo('funil-detail', { id: String(funilLinkado.id || funilLinkado.Id) });
    });
    document.getElementById('desvincular-funil')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        const funilId = proposal.funilVinculado;
        const r = await callAPI('updateProposal', { id: proposal.id, funilVinculado: '', user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível desvincular.', true); btn.disabled = false; return; }
        if (funilId) callAPI('updateFunil', { id: funilId, propostaVinculada: '', user: state.currentUser }).catch(() => {});
        proposal.funilVinculado = '';
        const i = (state.proposals || []).findIndex((x) => String(x.Id || x.id) === String(proposal.id));
        if (i >= 0) { state.proposals[i] = { ...state.proposals[i], FunilVinculado: '', funilVinculado: '' }; saveCache('proposals', state.proposals); }
        showToast('Vínculo removido.');
        renderProposalDetailPage(proposal.id);
    });
    document.getElementById('vincular-visita')?.addEventListener('click', () => openLinkVisitaModal(proposal, () => renderProposalDetailPage(proposal.id)));
    document.querySelectorAll('.funil-linked-visita-open').forEach((btn) => {
        btn.addEventListener('click', () => navigateTo('visit-detail', { id: btn.dataset.visitaId }));
    });
    document.querySelectorAll('.funil-linked-visita-unlink').forEach((btn) => {
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            const visitaId = btn.dataset.visitaId;
            const r = await callAPI('linkVisitaProposta', { id: visitaId, propostaVinculada: '', user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível desvincular.', true); btn.disabled = false; return; }
            const i = (state.visits || []).findIndex((x) => String(x.ID || x.id) === String(visitaId));
            if (i >= 0) { state.visits[i] = { ...state.visits[i], PropostaVinculada: '', propostaVinculada: '' }; saveCache('visits_all', state.visits); }
            showToast('Vínculo removido.');
            renderProposalDetailPage(proposal.id);
        });
    });
    document.getElementById('share-proposal-whatsapp').addEventListener('click', () => {
        const text = `*Proposta - ${proposal.cliente}*\nStatus: ${proposal.status}\nFoco: ${proposal.foco || '-'}\nCidade: ${proposal.cidade || '-'}\nÚltima atualização: ${proposal.atualizacao || '-'}\nObs: ${proposal.obs || '-'}`;
        shareWhatsApp(text);
    });
    document.getElementById('delete-proposal')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        const ok = await confirmar({ titulo: 'Excluir esta proposta?', texto: 'Essa ação não pode ser desfeita.', botao: 'Excluir proposta', resumo: [proposal.cliente || 'Cliente', [proposal.foco, proposal.status, proposal.data ? `criada em ${proposal.data}` : ''].filter(Boolean).join(' · ')].filter(Boolean).join('\n') });
        if (!ok) return;
        setSaving(true, btn, 'Apagando...');
        const result = await callAPI('deleteProposal', { id: proposal.id, user: state.currentUser });
        if (result && result.status === 'success') {
            // state.proposals guarda itens crus do servidor (chave Id)
            // misturados com criados localmente (chave id) — checa as duas.
            state.proposals = state.proposals.filter((p) => String(p.Id || p.id) !== String(proposal.id));
            saveCache('proposals', state.proposals);
            const _todas = loadCache('proposals_all');
            if (Array.isArray(_todas)) saveCache('proposals_all', _todas.filter((p) => String(p.Id || p.id) !== String(proposal.id)));
            showToast('Proposta apagada.');
            navigateTo('proposals');
        } else {
            showToast((result && result.message) || 'Não foi possível apagar a proposta.', true);
            setSaving(false, btn);
        }
    });
}


// Itens do "Resumo" (texto do export: "Item 1 ... / Item 2 ..."). Só vira
// tabela quando TODO item traz quantidade e preço; senão mostra o texto
// como já era, item por linha — nada de inventar número.
function numBR(v) {
    if (v === undefined || v === null) return null;
    const n = parseCurrencyBR(String(v));
    return Number.isFinite(n) && n > 0 ? n : null;
}
function itensDaProposta(resumo) {
    const txt = String(resumo || '').trim();
    if (!txt) return null;
    const partes = txt.split(/\s*\/\s*(?=Item\s+\d)/i).map((x) => x.trim()).filter(Boolean);
    const itens = partes.map((p) => {
        const qtd = (p.match(/\b(?:qtd|qtde|quant(?:idade)?)\.?\s*[:=]?\s*([\d.,]+)/i) || [])[1];
        const preco = (p.match(/\b(?:pre[çc]o|valor)(?:\s*unit[a-zá]*\.?)?\s*[:=]?\s*(?:R\$\s*)?([\d.,]+)/i) || [])[1];
        const total = (p.match(/\btotal\s*[:=]?\s*(?:R\$\s*)?([\d.,]+)/i) || [])[1];
        const nome = p.replace(/^Item\s+\d+\s*[-:.)]?\s*/i, '').split(/\s[-|;]\s|,\s*(?=qtd|quant|pre[çc]o|valor|total)/i)[0].trim();
        return { texto: p, nome, qtd: numBR(qtd), preco: numBR(preco), total: numBR(total) };
    });
    if (!itens.length || !itens.every((it) => it.qtd !== null && it.preco !== null)) return null;
    return itens.map((it) => ({ ...it, total: it.total !== null ? it.total : it.qtd * it.preco }));
}
function itensHtml(itens, resumo) {
    if (itens) {
        return `
            <p class="dl-subtitulo">Itens da proposta</p>
            <table class="dl-itens">
                <thead><tr><th>Item</th><th class="num">Qtd</th><th class="num">Preço</th><th class="num">Total</th></tr></thead>
                <tbody>${itens.map((it) => `<tr><td>${escapeHtml(it.nome || it.texto)}</td><td class="num">${escapeHtml(String(it.qtd).replace('.', ','))}</td><td class="num">${escapeHtml(formatCurrency(it.preco))}</td><td class="num">${escapeHtml(formatCurrency(it.total))}</td></tr>`).join('')}</tbody>
            </table>`;
    }
    if (!String(resumo || '').trim()) return '';
    const linhas = String(resumo).split(/\s*\/\s*(?=Item\s+\d)/i).map((x) => x.trim()).filter(Boolean);
    return `<p class="dl-subtitulo">Itens da proposta (resumo)</p><ul class="dl-itens-lista">${linhas.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`;
}

// Contratos do cliente + sugestões de vínculo do mesmo cliente (Funil e
// Visitas ainda sem vínculo) + anexos dos contratos. Carrega depois.
async function carregarExtrasProposta(proposal, visitasLinkadas, recarregar) {
    const contratos = await carregarContratosDoCliente(proposal.cliente);
    if (state.currentPage !== 'proposal-detail' || String(state.currentProposal?.id) !== String(proposal.id)) return;
    const fid = (f) => String(f.id || f.Id || '');
    const sugestoes = [];
    if (!proposal.funilVinculado && podeVerTela('funil')) {
        (state.funil || []).filter((f) => mesmoCliente(f.cliente || f.Cliente, proposal.cliente)).slice(0, 3)
            .forEach((f) => sugestoes.push({ tipo: 'funil', id: fid(f), rotulo: 'Funil', texto: [f.foco || f.Foco, f.status || f.Status].filter(Boolean).join(' · '), meta: f.data || f.Data || '' }));
    }
    if (podeVerTela('visits')) {
        const jaLinkadas = new Set(visitasLinkadas.map((v) => String(v.id)));
        (state.visits || []).map(normalizeVisit)
            .filter((v) => mesmoCliente(v.cliente, proposal.cliente) && !v.propostaVinculada && !jaLinkadas.has(String(v.id)))
            .sort((a, b) => (parseDisplayDate(b.dataVisita) || 0) - (parseDisplayDate(a.dataVisita) || 0)).slice(0, 3)
            .forEach((v) => sugestoes.push({ tipo: 'visita', id: v.id, rotulo: 'Visita', texto: [v.tipoVisita, v.vendedorGerente].filter(Boolean).join(' · '), meta: v.dataVisita }));
    }
    const box = document.getElementById('dl-vinc-extra');
    if (box) {
        box.innerHTML = `
            ${podeVerTela('contratos') ? `<p class="dl-subtitulo">Contratos do cliente${contratos.length ? ` (${contratos.length})` : ''}</p>${contratosHtml(contratos)}` : ''}
            ${sugestoesHtml(sugestoes)}`;
        box.querySelectorAll('[data-dl-abrir-contrato]').forEach((b) => b.addEventListener('click', () => navigateTo('contrato-detail', { id: b.dataset.dlAbrirContrato })));
        box.querySelectorAll('[data-dl-sug]').forEach((b) => b.addEventListener('click', async () => {
            const tipo = b.dataset.dlSug;
            const alvo = b.dataset.id;
            const ok = await confirmar({ titulo: 'Vincular?', texto: tipo === 'funil' ? `Vincular esta proposta à oportunidade do Funil de ${proposal.cliente}?` : `Vincular a visita de ${proposal.cliente} a esta proposta?`, botao: 'Vincular', perigo: false, icone: '🔗' });
            if (!ok) return;
            b.disabled = true;
            if (tipo === 'funil') {
                // Mesmo salvamento de openLinkFunilModal.
                const r = await callAPI('updateProposal', { id: proposal.id, funilVinculado: alvo, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
                if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível vincular.', true); b.disabled = false; return; }
                callAPI('updateFunil', { id: alvo, propostaVinculada: proposal.id, user: state.currentUser }).catch(() => {});
                const eh = (x) => String(x.Id || x.id) === String(proposal.id);
                state.proposals = (state.proposals || []).map((x) => eh(x) ? { ...x, FunilVinculado: alvo, funilVinculado: alvo } : x);
                saveCache('proposals', state.proposals);
                patchCaches(['proposals_all'], eh, { FunilVinculado: alvo, funilVinculado: alvo });
                showToast('Vinculado ao Funil.');
            } else {
                // Mesmo salvamento de openLinkVisitaModal.
                const r = await callAPI('linkVisitaProposta', { id: alvo, propostaVinculada: proposal.id, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
                if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível vincular.', true); b.disabled = false; return; }
                const eh = (x) => String(x.ID || x.id) === String(alvo);
                state.visits = (state.visits || []).map((x) => eh(x) ? { ...x, PropostaVinculada: proposal.id, propostaVinculada: proposal.id } : x);
                patchCaches(['visits', 'visits_all'], eh, { PropostaVinculada: proposal.id, propostaVinculada: proposal.id });
                showToast('Vinculado à visita.');
            }
            recarregar();
        }));
    }
    const anexos = anexosHtml(anexosDeContratos(contratos), { itensHtml: itensHtml(itensDaProposta(proposal.resumo), proposal.resumo) });
    const boxA = document.getElementById('dl-anexos');
    if (boxA) { boxA.innerHTML = secaoHtml('Anexos e itens', anexos.html, { contagem: anexos.contagem || null, aberta: anexos.contagem > 0 || !!proposal.resumo }); anexos.ligar(boxA); }
}


// Opções de Status da edição — a planilha guarda o status de vários jeitos
// ("ENVIADA", "Enviada ", "Em negociação"...), e a comparação exata com a
// lista fazia a edição abrir em "Selecione" (campo obrigatório inválido)
// mesmo com o detalhe mostrando "Enviada". Compara sem maiúsc./acento/espaço
// e, quando bate, a opção usa o valor EXATO que já está gravado (salvar sem
// mexer não reescreve o status). Se o status atual não estiver na lista
// (ex.: "Aguardando"), entra como opção selecionada — sem inventar nada.
const STATUS_EDICAO = ['Enviada', 'Em negociacao', 'Ganhamos', 'Perdido'];
function normStatus(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase(); }
function statusOptionsHtml(atual) {
    const cur = String(atual || '').trim();
    const idx = STATUS_EDICAO.findIndex((s) => normStatus(s) === normStatus(cur));
    const opts = STATUS_EDICAO.map((s, i) => {
        const valor = i === idx ? cur : s;
        return `<option value="${escapeHtml(valor)}"${i === idx ? ' selected' : ''}>${escapeHtml(s)}</option>`;
    });
    if (cur && idx === -1) opts.unshift(`<option value="${escapeHtml(cur)}" selected>${escapeHtml(titleCase(cur))}</option>`);
    return `<option value="">Selecione</option>${opts.join('')}`;
}

export async function renderProposalFormPage(proposal) {
    const _navOk = navegacaoAtiva();
    ensureStyles('proposals');
    const normalized = normalizeProposal(proposal || state.currentProposal);
    const mainContent = document.getElementById('main-content');
    const isAdminUser = String(state.currentUser.profile || '').trim().toLowerCase() === 'admin';

    let cidades = [];
    let potenciais = [];
    if (isAdminUser) {
        const fdResult = await ensureFormData();
        if (!_navOk()) return;
        cidades = (fdResult.data && fdResult.data.cidades) || [];
        potenciais = (fdResult.data && fdResult.data.potenciaisCliente) || [];
    }

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-proposal-detail">Voltar</button>
            <h2>Atualizar Proposta</h2>
        </div>
        <form id="proposal-form" class="card form-card form-layout form-layout-stack">
            <input type="hidden" id="proposal-id" value="${escapeHtml(normalized.id)}">
            ${isAdminUser ? `
            <div class="form-group full-width">
                <label for="proposal-cliente">Cliente</label>
                <input type="text" id="proposal-cliente" value="${escapeHtml(normalized.cliente)}" required>
            </div>
            <div class="form-group">
                <label for="proposal-cidade">Cidade</label>
                <div class="searchable-select">
                    <input type="text" id="proposal-cidade" value="${escapeHtml(normalized.cidade)}" placeholder="Pesquise a cidade" autocomplete="off">
                    <div class="searchable-select-menu" id="proposal-cidade-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="proposal-vendedor">Vendedor</label>
                <input type="text" id="proposal-vendedor" value="${escapeHtml(normalized.vendedor)}">
            </div>
            <div class="form-group">
                <label for="proposal-gerencia">Gerência</label>
                <input type="text" id="proposal-gerencia" value="${escapeHtml(normalized.gerencia)}">
            </div>
            <div class="form-group">
                <label for="proposal-foco">Potencial</label>
                <div class="searchable-select">
                    <input type="text" id="proposal-foco" value="${escapeHtml(normalized.foco)}" placeholder="Pesquise o potencial" autocomplete="off">
                    <div class="searchable-select-menu" id="proposal-foco-menu"></div>
                </div>
            </div>
            <div class="form-group full-width">
                <label for="proposal-produtos">Produtos</label>
                <input type="text" id="proposal-produtos" value="${escapeHtml(normalized.produtos)}">
            </div>
            <div class="form-group">
                <label for="proposal-data">Data</label>
                <input type="date" id="proposal-data" value="${escapeHtml(formatInputDateFromDisplay(normalized.data) || '')}">
            </div>
            <div class="form-group">
                <label for="proposal-data-limite">Data Limite</label>
                <input type="date" id="proposal-data-limite" value="${escapeHtml(formatInputDateFromDisplay(normalized.dataLimite) || '')}">
            </div>
            <div class="form-group full-width">
                <label for="proposal-email">E-mail</label>
                <input type="email" id="proposal-email" value="${escapeHtml(normalized.email)}">
            </div>
            ` : `
            <div class="form-group full-width readonly-group">
                <label>Cliente</label>
                <input type="text" value="${escapeHtml(normalized.cliente)}" readonly>
            </div>
            `}
            <div class="form-group">
                <label for="proposal-status">Status</label>
                <select id="proposal-status" required>
                    ${statusOptionsHtml(normalized.status)}
                </select>
            </div>
            <div class="form-group full-width">
                <label for="proposal-obs">Atualizar / OBS</label>
                <textarea id="proposal-obs" rows="5">${escapeHtml(withDatedNoteHeader(normalized.obs))}</textarea>
            </div>
            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="cancel-proposal">Cancelar</button>
                <button type="submit" id="save-proposal">Salvar Alterações</button>
            </div>
        </form>
    `;

    if (isAdminUser) {
        initializeSearchableInput({
            input: document.getElementById('proposal-cidade'),
            menu: document.getElementById('proposal-cidade-menu'),
            items: cidades
        });
        initializeSearchableInput({
            input: document.getElementById('proposal-foco'),
            menu: document.getElementById('proposal-foco-menu'),
            items: potenciais
        });
    }

    document.getElementById('back-proposal-detail').addEventListener('click', () => voltarParaDetalhe('proposal-detail', { id: normalized.id }));
    document.getElementById('cancel-proposal').addEventListener('click', () => voltarParaDetalhe('proposal-detail', { id: normalized.id }));

    preventEnterSubmit(document.getElementById('proposal-form'));
    document.getElementById('proposal-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = document.getElementById('save-proposal');
        setSaving(true, button, 'Salvando...');

        const newStatus = document.getElementById('proposal-status').value;
        const newObs = stripEmptyDatedLine(document.getElementById('proposal-obs').value);
        const proposalId = normalized.id;

        const adminFields = isAdminUser ? {
            cliente: document.getElementById('proposal-cliente').value.trim(),
            cidade: document.getElementById('proposal-cidade').value.trim(),
            vendedor: document.getElementById('proposal-vendedor').value.trim(),
            gerencia: document.getElementById('proposal-gerencia').value.trim(),
            foco: document.getElementById('proposal-foco').value.trim(),
            produtos: document.getElementById('proposal-produtos').value.trim(),
            data: document.getElementById('proposal-data').value,
            dataLimite: document.getElementById('proposal-data-limite').value,
            email: document.getElementById('proposal-email').value.trim()
        } : {};

        // Optimistic update: reflect changes immediately in state + cache
        const idx = state.proposals.findIndex((p) => String(p.Id || p.id) === String(proposalId));
        const original = idx >= 0 ? { ...state.proposals[idx] } : null;
        const nowDisplay = formatDateForDisplay(new Date());
        if (idx >= 0) {
            state.proposals[idx] = {
                ...state.proposals[idx],
                status: newStatus, Status: newStatus,
                obs: newObs, Obs: newObs,
                atualizacao: nowDisplay, Atualizacao: nowDisplay,
                ...(isAdminUser ? {
                    cliente: adminFields.cliente, Cliente: adminFields.cliente,
                    cidade: adminFields.cidade, Cidade: adminFields.cidade,
                    vendedor: adminFields.vendedor, Vendedor: adminFields.vendedor,
                    gerencia: adminFields.gerencia, Gerencia: adminFields.gerencia,
                    foco: adminFields.foco, Foco: adminFields.foco,
                    produtos: adminFields.produtos, Produtos: adminFields.produtos,
                    data: formatDateFromDisplay(adminFields.data), Data: formatDateFromDisplay(adminFields.data),
                    dataLimite: formatDateFromDisplay(adminFields.dataLimite), 'Data Limite': formatDateFromDisplay(adminFields.dataLimite),
                    email: adminFields.email, 'E-mail': adminFields.email
                } : {})
            };
            saveCache('proposals', state.proposals);
        }

        // Volta pro detalhe na hora (já com os dados novos) sem empilhar
        // outra entrada no histórico — ver voltarParaDetalhe (app.js).
        state.formDirty = false;
        voltarParaDetalhe('proposal-detail', { id: proposalId });
        showToast('Proposta atualizada.');

        // API call in background
        attemptOrQueue('updateProposal', { id: proposalId, status: newStatus, obs: newObs, user: state.currentUser, ...adminFields },
            { entity: 'proposals', tempId: proposalId })
            .then((result) => {
                if (result && result.status === 'success') {
                    saveCache('proposals', null);
                    saveCache('dashboard', null);
                    state.proposals = [];
                    trackUpdate('proposals', { id: proposalId, cliente: normalized.cliente, vendedor: normalized.vendedor, gerencia: normalized.gerencia, status: newStatus });
                } else if (result && result.status === 'queued') {
                    if (idx >= 0) {
                        state.proposals[idx] = { ...state.proposals[idx], _pending: true };
                        saveCache('proposals', state.proposals);
                    }
                    showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                    trackUpdate('proposals', { id: proposalId, cliente: normalized.cliente, vendedor: normalized.vendedor, gerencia: normalized.gerencia, status: newStatus });
                } else {
                    // Revert on failure
                    if (idx >= 0 && original) {
                        state.proposals[idx] = original;
                        saveCache('proposals', state.proposals);
                    }
                    showToast((result && result.message) || 'Erro ao salvar. Tente novamente.', true);
                }
            })
            .catch(() => {
                if (idx >= 0 && original) {
                    state.proposals[idx] = original;
                    saveCache('proposals', state.proposals);
                }
                showToast('Erro ao salvar. Tente novamente.', true);
            });
    });
}


export async function renderProposalCreatePage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('proposals');
    const mainContent = document.getElementById('main-content');
    if (!state.formData) {
        mainContent.innerHTML = `
            <div class="page-header compact-header">
                <button type="button" class="mini-button" id="back-proposal-overlay">Voltar</button>
                <h2>Nova Proposta</h2>
                <span></span>
            </div>
            <div class="card form-card" style="position:relative;min-height:200px;">
                <div class="form-loading-overlay">
                    <div class="form-loading-spinner"></div>
                    <span>Carregando formulario...</span>
                </div>
            </div>
        `;
        document.getElementById('back-proposal-overlay')?.addEventListener('click', () => navigateTo('proposals'));
    }

    const fdResult = await ensureFormData();
    if (!_navOk()) return;
    const cidades = (fdResult.data && fdResult.data.cidades) || [];
    const potenciais = (fdResult.data && fdResult.data.potenciaisCliente) || [];
    const clientes = (fdResult.data && fdResult.data.clientes) || [];
    const vendedoresList = (fdResult.data && fdResult.data.vendedores) || [];
    const isAdminUser = String(state.currentUser.profile || '').trim().toLowerCase() === 'admin';

    const dataLimite30 = new Date();
    dataLimite30.setDate(dataLimite30.getDate() + 30);
    const defaultDataLimite = dataLimite30.toISOString().slice(0, 10);

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-proposal-create">Voltar</button>
            <h2>Nova Proposta</h2>
            <span></span>
        </div>
        <form id="proposal-create-form" class="card form-card form-layout form-layout-stack">
            <div class="form-group full-width">
                <label for="pc-cliente">Cliente *</label>
                <div class="searchable-select">
                    <input type="text" id="pc-cliente" placeholder="Busque ou digite o cliente" autocomplete="off" required>
                    <div class="searchable-select-menu" id="pc-cliente-menu"></div>
                </div>
            </div>
            ${isAdminUser ? `
            <div class="form-group">
                <label for="pc-vendedor">Vendedor (Admin pode registrar por outro)</label>
                <select id="pc-vendedor">
                    <option value="">${escapeHtml(state.currentUser.name || '')} (eu)</option>
                    ${vendedoresList.map((v) => `<option value="${escapeHtml(v.nome)}">${escapeHtml(v.nome)}</option>`).join('')}
                </select>
            </div>` : ''}
            <div class="form-group">
                <label for="pc-cidade">Cidade</label>
                <div class="searchable-select">
                    <input type="text" id="pc-cidade" placeholder="Pesquise a cidade" autocomplete="off">
                    <div class="searchable-select-menu" id="pc-cidade-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="pc-foco">Potencial</label>
                <div class="searchable-select">
                    <input type="text" id="pc-foco" placeholder="Pesquise o potencial" autocomplete="off">
                    <div class="searchable-select-menu" id="pc-foco-menu"></div>
                </div>
            </div>
            <div class="form-group full-width">
                <label for="pc-produtos">Produtos</label>
                <input type="text" id="pc-produtos" placeholder="Produtos envolvidos">
            </div>
            <div class="form-group">
                <label for="pc-status">Status</label>
                <select id="pc-status">
                    ${renderSimpleOptions(['Enviada', 'Em negociacao', 'Ganhamos', 'Perdido'], 'Enviada')}
                </select>
            </div>
            <div class="form-group">
                <label for="pc-data-limite">Data Limite</label>
                <input type="date" id="pc-data-limite" value="${defaultDataLimite}">
            </div>
            <div class="form-group full-width">
                <label for="pc-obs">Observações</label>
                <textarea id="pc-obs" rows="4" placeholder="Detalhes da proposta">${escapeHtml(withDatedNoteHeader(''))}</textarea>
            </div>
            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="cancel-proposal-create">Cancelar</button>
                <button type="submit" id="save-proposal-create">Salvar Proposta</button>
            </div>
        </form>
    `;

    initializeSearchableInput({
        input: document.getElementById('pc-cidade'),
        menu: document.getElementById('pc-cidade-menu'),
        items: cidades
    });
    initializeSearchableInput({
        input: document.getElementById('pc-foco'),
        menu: document.getElementById('pc-foco-menu'),
        items: potenciais
    });
    // Escolher um cliente já cadastrado preenche cidade e potencial sozinho
    // — allowFreeText porque a proposta também vale pra quem ainda não tem
    // cadastro (prospecção).
    initializeSearchableInput({
        input: document.getElementById('pc-cliente'),
        menu: document.getElementById('pc-cliente-menu'),
        items: clientes.map((c) => clienteSearchItem(c)),
        allowFreeText: true,
        onSelect: (value) => {
            const match = findClienteByNome(clientes, value);
            if (!match) return;
            if (match.cidade) document.getElementById('pc-cidade').value = match.cidade;
            if (match.potencialCliente) document.getElementById('pc-foco').value = match.potencialCliente;
        }
    });

    // Observações já abre com "dd/mm/aaaa - " (igual à edição rápida) — só
    // posiciona o cursor depois do cabeçalho pra quando o campo ganhar foco.
    {
        const pcObs = document.getElementById('pc-obs');
        selectNoteHint(pcObs);
    }

    // Prefill vindo do "+ Ao Proposta" na edição rápida do Funil.
    if (state.proposalPrefill) {
        const pf = state.proposalPrefill;
        state.proposalPrefill = null;
        if (pf.cliente) document.getElementById('pc-cliente').value = pf.cliente;
        if (pf.cidade) document.getElementById('pc-cidade').value = pf.cidade;
        if (pf.foco) document.getElementById('pc-foco').value = pf.foco;
        if (pf.produtos) document.getElementById('pc-produtos').value = pf.produtos;
    }

    document.getElementById('back-proposal-create').addEventListener('click', () => navigateTo('proposals'));
    document.getElementById('cancel-proposal-create').addEventListener('click', () => navigateTo('proposals'));

    preventEnterSubmit(document.getElementById('proposal-create-form'));
    document.getElementById('proposal-create-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const btn = document.getElementById('save-proposal-create');
        setSaving(true, btn, 'Salvando...');

        const clienteVal  = document.getElementById('pc-cliente').value.trim();
        const cidadeVal   = document.getElementById('pc-cidade').value.trim();
        const focoVal     = document.getElementById('pc-foco').value.trim();
        const produtosVal = document.getElementById('pc-produtos').value.trim();
        const statusVal   = document.getElementById('pc-status').value;
        const obsVal      = stripEmptyDatedLine(document.getElementById('pc-obs').value);
        const vendedorEscolhido = document.getElementById('pc-vendedor') ? document.getElementById('pc-vendedor').value.trim() : '';
        const vendedorVal = vendedorEscolhido || state.currentUser.name;

        const tempPId = 'temp_' + Date.now();
        const nowPDisplay = formatDateForDisplay(new Date());
        const optimisticProposal = normalizeProposal({
            Id: tempPId,
            Data: nowPDisplay,
            Vendedor: vendedorVal,
            Cliente: clienteVal,
            Foco: focoVal,
            Produtos: produtosVal,
            Gerencia: state.currentUser.gerencia,
            Cidade: cidadeVal,
            Status: statusVal,
            'Atualização': nowPDisplay,
            'Atualizar/OBS': obsVal
        });
        state.proposals = [optimisticProposal, ...listaEmMemoria('proposals', 'proposals')];
        saveCache('proposals', state.proposals);

        showToast('Proposta criada com sucesso.');
        navigateTo('proposals');

        attemptOrQueue('createProposal', { cliente: clienteVal, cidade: cidadeVal, foco: focoVal,
            produtos: produtosVal, status: statusVal, obs: obsVal, vendedor: vendedorVal, user: state.currentUser },
            { entity: 'proposals', tempId: tempPId })
            .then(result => {
                if (result && result.status === 'success') {
                    const real = normalizeProposal(result.proposal || optimisticProposal);
                    state.proposals = state.proposals.map(p => String(p.id) === tempPId ? real : p);
                    saveCache('proposals', state.proposals);
                    if (real.id) destacarQuandoAparecer(`[data-proposal-id="${CSS.escape(String(real.id))}"]`);
                } else if (result && result.status === 'queued') {
                    state.proposals = state.proposals.map(p => String(p.id) === tempPId ? { ...optimisticProposal, _pending: true } : p);
                    saveCache('proposals', state.proposals);
                    showToast('Sem conexão — a proposta foi salva no aparelho e será enviada quando a conexão voltar.');
                } else {
                    state.proposals = state.proposals.filter(p => String(p.id) !== tempPId);
                    saveCache('proposals', state.proposals);
                    showToast((result && result.message) || 'Erro ao criar proposta.', true);
                }
            })
            .catch(() => {
                state.proposals = state.proposals.filter(p => String(p.id) !== tempPId);
                saveCache('proposals', state.proposals);
                showToast('Erro ao criar proposta.', true);
            });
    });
}


export async function getProposals(diasParam) {
    const dias = diasParam === 0 ? 0 : (diasParam || state.loadDias || 90);
    const cacheKey = dias === 0 ? 'proposals_all' : 'proposals';
    const cachedRaw = loadCache(cacheKey);
    const cached = (Array.isArray(cachedRaw) && cachedRaw.length > 0) ? cachedRaw : null;
    const sinceTs = cached ? getSyncTimestamp(cacheKey) : 0;
    const fresh = callAPI('getProposals', { user: state.currentUser, dias: dias, since: sinceTs || undefined })
        .then(function(r) {
            if (r.status === 'success') {
                let merged = (sinceTs && cached) ? mergeById(cached, r.proposals || [], 'Id') : (r.proposals || []);
                const pending = (state.proposals || []).filter((p) => p._pending);
                if (pending.length) { merged = [...pending, ...merged]; }
                saveCache(cacheKey, merged);
                if (typeof r.serverNow === 'number') { setSyncTimestamp(cacheKey, r.serverNow); }
                state.proposalsScope = r.scope || 'all';
                return Object.assign({}, r, { proposals: merged });
            }
            return r;
        })
        .catch(function(e) { return { status: 'error', message: e.message }; });
    if (cached) {
        showRefreshIndicator();
        fresh.then(function(r) {
            hideRefreshIndicator();
            if (r.status === 'success' && state.currentPage === 'proposals') {
                state.proposals = r.proposals || [];
                const el = document.getElementById('main-content');
                if (el) { fillProposalsContent(el, state.proposals); }
            }
        });
        return { status: 'success', proposals: cached, scope: dias === 0 ? 'all' : dias + 'd' };
    }
    return fresh;
}


export async function getProposalById(id) {
    const existing = state.proposals.find((item) => String(item.Id || item.id) === String(id));
    if (existing) {
        return { status: 'success', proposal: existing };
    }
    try {
        return await callAPI('getProposalById', { id, user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


// Atualização rápida (status + obs) direto da lista, sem navegar pra tela
// de edição completa — reaproveita o mesmo .modal-overlay/.modal-card já
// usado em outras telas (ex.: showScheduleReturnModal em visits.js).
function openProposalQuickUpdateModal(p, onUpdated) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left">
            <h3 style="margin-top:0">Atualizar — ${escapeHtml(p.cliente || 'Cliente')}</h3>
            <p class="helper-text" style="margin:-0.4rem 0 0.7rem">Data da atualização: <strong>${escapeHtml(formatDateForDisplay(new Date()))}</strong></p>
            <div class="qe-info">
                <div><span>Foco</span>${escapeHtml(p.foco || '-')}</div>
                <div><span>Produtos</span>${escapeHtml(p.produtos || '-')}</div>
            </div>
            <div class="form-group full-width">
                <label for="pq-status">Status</label>
                <select id="pq-status">${statusOptionsHtml(p.status)}</select>
            </div>
            <div class="form-group full-width">
                <label for="pq-obs">Atualizar / OBS</label>
                <textarea id="pq-obs" rows="5">${escapeHtml(withDatedNoteHeader(p.obs))}</textarea>
            </div>
            <div class="form-actions full-width" style="display:flex;gap:0.5rem;margin-top:0.5rem">
                <button type="button" class="secondary-button" id="pq-cancel">Cancelar</button>
                <button type="button" class="primary-button" id="pq-save">Salvar</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#pq-cancel').addEventListener('click', close);
    // Cursor logo depois do "DD/MM/AAAA - " pra já sair digitando a anotação.
    const _pqTa = overlay.querySelector('#pq-obs');
    setTimeout(() => { _pqTa.focus(); selectNoteHint(_pqTa); }, 30);
    overlay.querySelector('#pq-save').addEventListener('click', async () => {
        const newStatus = overlay.querySelector('#pq-status').value;
        const newObs = stripEmptyDatedLine(overlay.querySelector('#pq-obs').value);
        close();
        showToast('Proposta atualizada.');
        if (onUpdated) onUpdated();
        applyProposalQuickPatch(p, { status: newStatus, obs: newObs }, onUpdated);
    });
}

// Update otimista + attemptOrQueue + rollback compartilhado entre o modal de
// atualização rápida e o painel de edição rápida (split view do admin).
function applyProposalQuickPatch(p, patch, onDone) {
    const { status, obs, cliente, cidade, vendedor, gerencia, foco, produtos, data, dataLimite, email } = patch;
    // Cidade/Foco/Produtos/etc só chegam preenchidos quando o painel tinha os
    // campos (admin) — undefined não sobrescreve o que já tinha.
    const camposLivres = {};
    if (cliente !== undefined) { camposLivres.cliente = cliente; camposLivres.Cliente = cliente; }
    if (cidade !== undefined) { camposLivres.cidade = cidade; camposLivres.Cidade = cidade; }
    if (vendedor !== undefined) { camposLivres.vendedor = vendedor; camposLivres.Vendedor = vendedor; }
    if (gerencia !== undefined) { camposLivres.gerencia = gerencia; camposLivres.Gerencia = gerencia; }
    if (foco !== undefined) { camposLivres.foco = foco; camposLivres.Foco = foco; }
    if (produtos !== undefined) { camposLivres.produtos = produtos; camposLivres.Produtos = produtos; }
    if (email !== undefined) { camposLivres.email = email; camposLivres['E-mail'] = email; }
    // "data"/"dataLimite" chegam como ISO cru (<input type="date">) — pro
    // servidor vai cru (mesma convenção do form completo), pro estado
    // otimista local vira dd/mm/aaaa (formato usado em toda exibição).
    const serverExtra = {};
    if (data !== undefined) { serverExtra.data = data; const dd = data ? formatDateFromDisplay(data) : ''; camposLivres.data = dd; camposLivres.Data = dd; }
    if (dataLimite !== undefined) { serverExtra.dataLimite = dataLimite; const dd = dataLimite ? formatDateFromDisplay(dataLimite) : ''; camposLivres.dataLimite = dd; camposLivres['Data Limite'] = dd; }
    const idx = state.proposals.findIndex((item) => String(item.Id || item.id) === String(p.id));
    const original = idx >= 0 ? { ...state.proposals[idx] } : null;
    const nowDisplay = formatDateForDisplay(new Date());
    if (idx >= 0) {
        state.proposals[idx] = {
            ...state.proposals[idx],
            status, Status: status,
            obs, Obs: obs,
            ...camposLivres,
            atualizacao: nowDisplay, Atualizacao: nowDisplay
        };
        saveCache('proposals', state.proposals);
    }
    // `p` é o objeto normalizado da lista (referência separada da de
    // state.proposals) — mutar aqui também pra o re-render pegar o novo valor.
    p.status = status;
    p.obs = obs;
    if (cliente !== undefined) p.cliente = cliente;
    if (cidade !== undefined) p.cidade = cidade;
    if (vendedor !== undefined) p.vendedor = vendedor;
    if (gerencia !== undefined) p.gerencia = gerencia;
    if (foco !== undefined) p.foco = foco;
    if (produtos !== undefined) p.produtos = produtos;
    if (email !== undefined) p.email = email;
    if (camposLivres.data !== undefined) p.data = camposLivres.data;
    if (camposLivres.dataLimite !== undefined) p.dataLimite = camposLivres.dataLimite;
    p.atualizacao = nowDisplay;
    p.atrasada = false;
    if (onDone) onDone();

    return attemptOrQueue('updateProposal', { id: p.id, status, obs, ...camposLivres, ...serverExtra, user: state.currentUser },
        { entity: 'proposals', tempId: p.id })
        .then((result) => {
            if (result && result.status === 'success') {
                trackUpdate('proposals', { id: p.id, cliente: p.cliente, vendedor: p.vendedor, gerencia: p.gerencia, status });
            } else if (result && result.status === 'queued') {
                if (idx >= 0) { state.proposals[idx] = { ...state.proposals[idx], _pending: true }; saveCache('proposals', state.proposals); }
                showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                trackUpdate('proposals', { id: p.id, cliente: p.cliente, vendedor: p.vendedor, gerencia: p.gerencia, status });
                if (onDone) onDone();
            } else {
                if (idx >= 0 && original) { state.proposals[idx] = original; saveCache('proposals', state.proposals); }
                showToast((result && result.message) || 'Erro ao salvar. Tente novamente.', true);
                if (onDone) onDone();
            }
            return result;
        })
        .catch(() => {
            if (idx >= 0 && original) { state.proposals[idx] = original; saveCache('proposals', state.proposals); }
            showToast('Erro ao salvar. Tente novamente.', true);
            if (onDone) onDone();
        });
}


export function openInlineStatusEditor(pill, proposalId, currentStatus) {
    document.querySelector('.inline-status-editor')?.remove();
    const statuses = ['Enviada', 'Em negociacao', 'Ganhamos', 'Perdido'];
    const editor = document.createElement('div');
    editor.className = 'inline-status-editor';
    editor.innerHTML = statuses.map(s =>
        `<button type="button" class="inline-status-opt${s === currentStatus ? ' active' : ''}" data-s="${escapeHtml(s)}">${escapeHtml(s)}</button>`
    ).join('');
    const rect = pill.getBoundingClientRect();
    editor.style.cssText = `position:fixed;top:${Math.round(rect.bottom + 4)}px;left:${Math.round(rect.left)}px;z-index:1000`;
    document.body.appendChild(editor);
    const close = () => editor.remove();
    editor.addEventListener('click', e => e.stopPropagation());
    editor.querySelectorAll('[data-s]').forEach(opt => {
        opt.addEventListener('click', () => {
            const newStatus = opt.dataset.s;
            close();
            if (newStatus === currentStatus) return;
            const idx = state.proposals.findIndex(p => String(p.Id || p.id) === String(proposalId));
            if (/ganh/i.test(newStatus)) comemorarGanhamos(titleCase(String((idx >= 0 && (state.proposals[idx].cliente || state.proposals[idx].Cliente)) || '')));
            const original = idx >= 0 ? { ...state.proposals[idx] } : null;
            const currentObs = original ? (original.obs || original['Atualizar/OBS'] || original.Obs || '') : '';
            if (idx >= 0) {
                state.proposals[idx] = { ...state.proposals[idx], status: newStatus, Status: newStatus };
                saveCache('proposals', state.proposals);
            }
            pill.textContent = newStatus;
            pill.className = proposalStatusClass(newStatus, false) + ' status-pill-editable';
            pill.dataset.currentStatus = newStatus;
            showToast('Status atualizado.');
            attemptOrQueue('updateProposal', { id: proposalId, status: newStatus, obs: currentObs, user: state.currentUser },
                { entity: 'proposals', tempId: String(proposalId) })
                .then((result) => {
                    const clienteNome = original ? (original.cliente || original.Cliente || '') : '';
                    const vendedorNome = original ? (original.vendedor || original.Vendedor || '') : '';
                    const gerenciaNome = original ? (original.gerencia || original.Gerencia || '') : '';
                    if (result && result.status === 'queued') {
                        if (idx >= 0) {
                            state.proposals[idx] = { ...state.proposals[idx], _pending: true };
                            saveCache('proposals', state.proposals);
                        }
                        showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                        trackUpdate('proposals', { id: proposalId, cliente: clienteNome, vendedor: vendedorNome, gerencia: gerenciaNome, status: newStatus });
                    } else if (!result || result.status !== 'success') {
                        if (idx >= 0 && original) { state.proposals[idx] = original; saveCache('proposals', state.proposals); }
                        showToast((result && result.message) || 'Erro ao atualizar status.', true);
                    } else {
                        trackUpdate('proposals', { id: proposalId, cliente: clienteNome, vendedor: vendedorNome, gerencia: gerenciaNome, status: newStatus });
                    }
                })
                .catch(() => {
                    if (idx >= 0 && original) { state.proposals[idx] = original; saveCache('proposals', state.proposals); }
                    showToast('Erro ao atualizar status.', true);
                });
        });
    });
    setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
}

// ── Visit bar chart ──────────────────────────────────────────────
