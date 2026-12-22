import { titleCase } from '../utils/format.js';
import { comemorarGanhamos } from '../utils/efeitos.js';
import { datePickerHtml, ligarDatePicker } from '../utils/datePicker.js';
import { state, navigateTo, goBackOrTo, voltarParaDetalhe, navegacaoAtiva } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData, getSyncTimestamp, setSyncTimestamp, mergeById, attemptOrQueue, listaEmMemoria } from '../api.js';
import {
    escapeHtml, isAdminOrGerenteUser, getDateRangeForPeriod, parseDisplayDate, formatMonthKey,
    calculateDaysFromDisplayDate, formatDateForDisplay, formatDateForInput, formatDateFromDisplay, formatInputDateFromDisplay,
    funilStatusIconSvg, filterLabelHtml, formatCurrency, parseCurrencyBR, wireCurrencyInput, normalizeProposal, normalizeVisit,
    datedNoteHeader, withDatedNoteHeader, stripEmptyDatedLine, selectNoteHint,
    clienteSearchItem, findClienteByNome, multiCheckFilterFieldHtml, resolveNotifyOptions,
    scopeFilterFieldHtml, yearFilterFieldHtml, fieldIconSvg
} from '../utils/format.js';
import {
    debounce, renderDetailRow, actionIcon, showToast, renderSimpleOptions,
    showRefreshIndicator, hideRefreshIndicator, skeletonDetail, loadingState, addScrollTop,
    shareWhatsApp, initializeSearchableInput, wireYearSelect, setSaving, preventEnterSubmit,
    wireMultiCheckFilter, syncMultiCheckFilterLabel,
    emptyStateHtml
} from '../utils/dom.js';
import { initPullToRefresh, renderBreadcrumb, updateFunilBadge, ensureStyles, initSearchBarAutoHide, NAV_ICON_SVG } from '../utils/ui.js';
import { wireCompactFilter, renderFilterChips } from '../utils/compactFilter.js';
import { trackUpdate, getSummaryCount, openSummaryModal } from '../utils/updateSummary.js';
import { ensurePropostasForDedup, propostaItemFor, propostaCandidateForFunil, propostaEmAlerta, ensureVisitsForDedup, fetchTudoPropostas, fetchTudoVisitas } from '../utils/funilLink.js';
import { openLinkPickerModal } from '../utils/linkPicker.js';
import { downloadXLSX } from '../utils/xlsxWriter.js';
import { TILE_CORES } from './dashboard.js';
import {
    resumoHtml, acoesHtml, ligarMenus, vincularMenuHtml, secaoHtml, linhasHtml, maisDetalhesHtml,
    proximoPassoHtml, proximoRetorno, carregarAgendamentos, abrirAgendarRetorno, timelineHtml, ligarTimeline,
    eventosDeAgendamentos, eventoUltimaAlteracao, entradasDatadas, ligarComuns, confirmar, patchCaches, podeVerTela,
    mesmoCliente, prazoRelativo, carregarContratosDoCliente, contratosHtml, sugestoesHtml, anexosHtml, anexosDeContratos,
    agendamentosDoCliente
} from '../utils/detailLayout.js';

// Lembra o filtro escolhido entre re-renders da tela (recarregar dados em
// 2º plano, sync automático, voltar de outra tela...) — sem isso, qualquer
// um desses gatilhos reconstruía o formulário do zero e o filtro "sumia"
// mesmo sem o usuário ter tocado em "Limpar". Fica em memória (não
// localStorage): dura a sessão, não precisa sobreviver a um F5.
let _funilFilterMemory = {};

// Dia da Agenda de onde essa oportunidade foi aberta (ver agendaReturnTo em
// visits.js) — guardado por Id, não só capturado uma vez: reabrir a MESMA
// oportunidade (revalidação em 2º plano com _revalidated=true, editar e
// voltar, ou abrir Cliente 360° e apertar "Voltar", que usa history.back()
// e recai aqui sem _revalidated) tem que continuar sabendo o dia, mas abrir
// OUTRA oportunidade sem ter vindo da Agenda não pode herdar esse valor.
let _funilDetailAgendaReturn = null;

// Quebra o texto acumulado de Comentários (uma linha "DD/MM/AAAA - texto"
// por entrada, mais recente no topo — ver withDatedNoteHeader) em entradas
// pra exibir como lista na edição rápida "v2", em vez de textarea crua.
function parseDatedEntries(text) {
    return String(text || '').split('\n').map((line) => {
        const m = line.match(/^(\d{2}\/\d{2}\/\d{4})\s*-\s*(.*)$/);
        if (m) return { date: m[1], text: m[2] };
        return line.trim() ? { date: '', text: line.trim() } : null;
    }).filter(Boolean);
}

// Dias entre hoje e uma data futura (positivo = faltam N dias, negativo =
// já passou) — calculateDaysFromDisplayDate (utils/format.js) calcula o
// inverso (dias decorridos desde uma data passada), não serve aqui.
function daysUntilDisplayDate(value) {
    const d = parseDisplayDate(value);
    if (!d) return null;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const target = new Date(d); target.setHours(0, 0, 0, 0);
    return Math.round((target - today) / 86400000);
}

// ── Contador do Funil (menu, card do Início e esta tela) ─────────────────
// Um número só, de uma fonte só: "overdueFunil" do getDashboardData — o
// mesmo que o Início já usava. Definição (lib/handlers/dashboard.js): Ativo
// = Sim, status diferente de CONCLUIDO/PERDIDO e mais de 30 dias sem
// atualização (Atualização, ou Data se não tiver), contando TODAS as
// oportunidades que a pessoa enxerga — é a mesma regra do filtro "Situação →
// Precisam de atualização" desta tela. Antes, ao abrir o Funil, o menu era
// recalculado só com o que estava carregado (janela de dias) e sem olhar
// Ativo/Status, e o número mudava de uma tela pra outra.
function contadorFunilAtual() {
    const d = loadCache('dashboard');
    return d && typeof d.overdueFunil === 'number' ? d.overdueFunil : null;
}
function textoParados(n) {
    return n ? ` · <span class="funil-parados-txt" title="Ativas, não concluídas/perdidas, sem atualização há mais de 30 dias">${n} parado(s)</span>` : '';
}
function aplicarContadorFunil(n) {
    if (typeof n !== 'number') return;
    updateFunilBadge(n);
    const el = document.getElementById('funil-contador-parados');
    if (el) el.innerHTML = textoParados(n);
}
let _contadorFunilBusca = 0;
function atualizarContadorFunil() {
    aplicarContadorFunil(contadorFunilAtual());
    if (Date.now() - _contadorFunilBusca < 20000) return;
    _contadorFunilBusca = Date.now();
    callAPI('getDashboardData', { user: state.currentUser }).then((r) => {
        if (r && r.status === 'success' && r.data) {
            saveCache('dashboard', r.data);
            aplicarContadorFunil(r.data.overdueFunil || 0);
        }
    }).catch(() => {});
}

export function fillFunilContent(mainContent, funil) {
    let funilData = funil || [];
    const isAdmGer = isAdminOrGerenteUser();
    const isAdminUser = String(state.currentUser?.profile || '').trim().toLowerCase() === 'admin';
    // Edição rápida (só admin, só desktop): lista à esquerda + painel de
    // edição à direita, na mesma tela — atualiza um registro atrás do outro
    // sem abrir/voltar. Estado persistido pra não resetar a cada navegação.
    let quickEdit = isAdminUser && (() => { try { return localStorage.getItem('funil_quick_edit') === '1'; } catch (e) { return false; } })();
    let qeSelectedId = null;
    // Listener de "clique fora" do menu "⋮" do painel de edição rápida —
    // guardado aqui (não dentro de openFunilQuickPanel) pra dar pra remover
    // o anterior sempre que o painel reabre com outro card, sem vazar um
    // listener em document por card visitado na sessão.
    let _qeMenuOutsideClick = null;
    const qeActive = () => quickEdit && isAdminUser && window.innerWidth >= 1024;
    let _funilCampanhaList = [];
    // Modo seleção: marcar vários cards e apagar de uma vez (limpar
    // duplicados de reimportação, principalmente). Só pra quem pode apagar.
    let selectMode = false;
    const selectedIds = new Set();
    // "Duplicado" = mesmo cliente + mesmo foco + mesma aplicação (regra do
    // negócio: uma oportunidade por cliente/foco/aplicação — o mesmo
    // cliente pode ter mais de uma frente com o mesmo foco desde que a
    // aplicação seja diferente, ex.: "Duplicar" pra trocar só a aplicação).
    // Vale pro destaque na lista e pro "Marcar duplicados" do modo seleção.
    const funilDupKey = (f) => [f.cliente, f.foco, f.aplicacao]
        .map((v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ')).join('|');

    const btnNovaOportunidade = (id) => state.canCreateProposalFunil ? `<button type="button" class="primary-btn" id="${id}">+ Nova Oportunidade</button>` : '';

    if (funilData.length === 0) {
        const scopeIsLimited = state.funilScope && state.funilScope !== 'all';
        mainContent.innerHTML = `
            <div class="page-header">
                <div><h2>Funil de Vendas</h2></div>
                ${btnNovaOportunidade('btn-new-funil')}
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
                <span class="empty-state-icon">📊</span>
                ${scopeIsLimited
                    ? `<p>Nenhum registro nos últimos ${state.loadDias || 90} dias.</p>`
                    : `<p>Nenhum registro encontrado no funil.</p>
                       ${btnNovaOportunidade('btn-new-funil-empty')}`
                }
                <button type="button" class="secondary-button" id="funil-force-refresh" style="margin-top:0.5rem">↺ Recarregar</button>
            </div>
        `;
        document.getElementById('btn-new-funil')?.addEventListener('click', () => navigateTo('funil-new'));
        document.getElementById('btn-new-funil-empty')?.addEventListener('click', () => navigateTo('funil-new'));
        if (scopeIsLimited) {
            document.getElementById('scope-load-days')?.addEventListener('click', () => {
                const v = parseInt(document.getElementById('scope-dias-input')?.value, 10);
                if (v > 0) { state.loadDias = v; saveCache('funil', null); navigateTo('funil'); }
            });
            document.getElementById('scope-load-all')?.addEventListener('click', () => {
                state.navLoadAll = 'funil'; navigateTo('funil');
            });
        }
        document.getElementById('funil-force-refresh')?.addEventListener('click', () => {
            saveCache('funil', null);
            saveCache('funil_all', null);
            state.funil = [];
            navigateTo('funil');
        });
        return;
    }

    const availableStatuses = Array.from(new Set(funilData.map((f) => f.status).filter(Boolean)));
    const availableCidades  = Array.from(new Set(funilData.map((f) => f.cidade).filter(Boolean))).sort();
    const availableFocos    = Array.from(new Set(funilData.map((f) => f.foco).filter(Boolean))).sort();
    const availableAtuacoes  = Array.from(new Set(funilData.map((f) => f.atuacao).filter(Boolean))).sort();
    const availableAplicacoes = Array.from(new Set(funilData.map((f) => f.aplicacao).filter(Boolean))).sort();
    const availableMotivos  = Array.from(new Set(funilData.map((f) => f.motivoPerda).filter(Boolean))).sort();
    const availableVendors  = isAdmGer
        ? Array.from(new Set(funilData.map((f) => f.vendedor).filter(Boolean))).sort()
        : [];

    const summaryCount = getSummaryCount();
    mainContent.innerHTML = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.funil}" aria-hidden="true">${NAV_ICON_SVG.funil}</span>
                <div>
                    <h2>Funil de Vendas</h2>
                    <p class="page-subtitle">${funilData.length} oportunidade(s)<span id="funil-contador-parados">${textoParados(contadorFunilAtual())}</span></p>
                </div>
            </div>
            <div class="page-header-actions">
                ${state.canDelete ? '<button type="button" class="text-link" id="funil-select-toggle" title="Marcar vários registros para apagar de uma vez">☑️ Selecionar</button>' : ''}
                ${isAdmGer ? '<button type="button" class="text-link" id="funil-campanha-btn" title="Gerar link para um vendedor atualizar clientes">🔗 Campanha</button>' : ''}
                ${isAdmGer ? '<button type="button" class="text-link" id="funil-campanha-combinada-btn" title="Gerar um único link para atualizar Funil e Propostas usando os filtros atuais">🔗 Funil + Propostas</button>' : ''}
                ${isAdminUser ? `<button type="button" class="text-link qe-toggle${quickEdit ? ' is-on' : ''}" id="qe-toggle" title="Editar na mesma tela, um registro após o outro">⚡ Edição rápida</button>` : ''}
                ${btnNovaOportunidade('btn-new-funil')}
            </div>
        </div>
        ${summaryCount > 0 ? `<div style="margin-bottom:0.75rem">
            <button type="button" class="csv-export-btn" id="update-summary-btn" title="Compartilhar resumo de atualizações">
                📤 Resumo <span class="pending-badge" style="margin-left:0.2rem">${summaryCount}</span>
            </button>
        </div>` : ''}
        <div class="search-bar-wrapper">
            <div class="search-bar-input-group">
                <span class="search-bar-icon">🔍</span>
                <input type="text" id="funil-filter-search" placeholder="Buscar cliente, cidade ou foco..." class="form-input" aria-label="Buscar oportunidades por cliente, cidade ou foco">
            </div>
        </div>
        <div class="card visits-filter-card funil-filter-card vf2">
            <div class="visits-filter-header vf2-head">
                <div><strong id="funil-filters-title">Filtros</strong></div>
                <div class="visits-filter-header-actions">
                    ${isAdmGer ? `<button type="button" class="text-link" id="funil-excel-btn" title="Baixar Excel das oportunidades filtradas">📥 Excel</button>` : ''}
                    <button type="button" class="mini-button visits-filter-toggle" id="funil-filter-toggle" aria-expanded="true" aria-controls="funil-filter-panel">Ocultar</button>
                </div>
            </div>
            <div class="vf2-body" id="funil-filter-panel">
                <div class="visits-filter-grid vf2-main">
                    ${multiCheckFilterFieldHtml('Status', 'funil-filter-status')}
                    <div class="form-group">
                        <label for="funil-filter-atrasado">${filterLabelHtml('Situação')}</label>
                        <select id="funil-filter-atrasado">
                            <option value="">Todas</option>
                            <option value="sim">Precisam de atualização</option>
                            <option value="nao">Em dia</option>
                        </select>
                    </div>
                    ${isAdmGer ? multiCheckFilterFieldHtml('Vendedor', 'funil-filter-vendor') : ''}
                    ${scopeFilterFieldHtml({ scopeSelectId: 'funil-scope-select', loadDias: state.loadDias, scopeAll: state.funilScope === 'all' })}
                </div>
                <button type="button" class="text-link vf2-more-btn" id="funil-filters-more" aria-expanded="false" aria-controls="funil-filters-more-panel">+ Mais filtros (cidade, foco, aplicação...)</button>
                <div class="visits-filter-grid vf2-more" id="funil-filters-more-panel" hidden>
                    <p class="vf2-more-sub">Tempo</p>
                    ${yearFilterFieldHtml('funil-year-select')}
                    <div class="form-group">
                        <label for="funil-filter-period">${filterLabelHtml('Período')}</label>
                        <select id="funil-filter-period">
                            <option value="">Todos</option>
                            <option value="mes-atual">Mês atual</option>
                            <option value="ultimos-3m">Últimos 3 meses</option>
                        </select>
                    </div>
                    <p class="vf2-more-sub">Oportunidade</p>
                    ${multiCheckFilterFieldHtml('Cidade', 'funil-filter-cidade', 'Todas')}
                    ${multiCheckFilterFieldHtml('Foco', 'funil-filter-foco', 'Todos')}
                    ${multiCheckFilterFieldHtml('Área de Atuação', 'funil-filter-atuacao', 'Todas')}
                    ${multiCheckFilterFieldHtml('Aplicação', 'funil-filter-aplicacao', 'Todas')}
                    ${multiCheckFilterFieldHtml('Motivo da Perda', 'funil-filter-motivo', 'Todos')}
                    <div class="form-group">
                        <label for="funil-filter-ativo">${filterLabelHtml('Ativo')}</label>
                        <select id="funil-filter-ativo">
                            <option value="">Todos</option>
                            <option value="SIM">Sim</option>
                            <option value="NAO">Não</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="funil-filter-diversey">${filterLabelHtml('Funil Diversey')}</label>
                        <select id="funil-filter-diversey">
                            <option value="">Todos</option>
                            <option value="sim">Só marcados</option>
                            <option value="nao">Sem marcação</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="funil-filter-dup">${filterLabelHtml('Duplicidade')}</label>
                        <select id="funil-filter-dup">
                            <option value="">Todos</option>
                            <option value="sim">Só duplicados (mesmo cliente + foco + aplicação)</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="funil-filter-vl">${filterLabelHtml('Valor minimo R$')}</label>
                        <input type="number" id="funil-filter-vl" placeholder="0" min="0">
                    </div>
                </div>
            </div>
            <div class="vf2-chips" id="funil-filter-chips" hidden><span class="vf2-chips-list" id="funil-filter-chips-list"></span><button type="button" class="text-link" id="funil-filter-clear">Limpar todos</button></div>
        </div>
        <div class="vl-toolbar" id="funil-toolbar">
            <span id="funil-count-label" aria-live="polite"></span>
        </div>
        <div id="funil-list-container"></div>
    `;

    // Guarda a última lista filtrada pro botão "Excel" exportar exatamente o
    // que está na tela, não a base inteira.
    let lastFilteredFunil = [];

    // Filtros no mesmo padrão compacto da tela de Visitas (ver
    // utils/compactFilter.js): principais à vista, resto em "Mais filtros",
    // chips dos ativos com ✕.
    const FUNIL_MORE_IDS = ['funil-filter-period', 'funil-filter-cidade', 'funil-filter-foco', 'funil-filter-atuacao', 'funil-filter-aplicacao',
        'funil-filter-motivo', 'funil-filter-ativo', 'funil-filter-diversey', 'funil-filter-dup', 'funil-filter-vl'];
    wireCompactFilter({
        toggleId: 'funil-filter-toggle', panelId: 'funil-filter-panel',
        moreBtnId: 'funil-filters-more', morePanelId: 'funil-filters-more-panel',
        moreLabel: '+ Mais filtros (cidade, foco, aplicação...)', openKey: 'funilFiltersOpen', moreOpenKey: 'funilMoreFiltersOpen',
        moreIds: FUNIL_MORE_IDS
    });
    const FUNIL_FILTER_LABELS = {
        'funil-filter-status': 'Status', 'funil-filter-atrasado': 'Situação', 'funil-filter-vendor': 'Vendedor', 'funil-filter-cidade': 'Cidade',
        'funil-filter-period': 'Período', 'funil-filter-foco': 'Foco', 'funil-filter-atuacao': 'Área de Atuação',
        'funil-filter-aplicacao': 'Aplicação', 'funil-filter-motivo': 'Motivo da Perda', 'funil-filter-ativo': 'Ativo',
        'funil-filter-diversey': 'Funil Diversey', 'funil-filter-dup': 'Duplicidade', 'funil-filter-vl': 'Valor mínimo R$'
    };
    const renderFunilChips = () => renderFilterChips({
        chipsId: 'funil-filter-chips', listId: 'funil-filter-chips-list', titleId: 'funil-filters-title',
        labels: FUNIL_FILTER_LABELS,
        extras: [state.funilYearFilter ? { id: 'year', label: 'Ano', texto: String(state.funilYearFilter) } : null],
        onRemove: (id) => {
            if (id === 'year') { state.funilYearFilter = null; updateYearSelect(); renderFiltered(); return; }
            const el = document.getElementById(id);
            if (!el) return;
            el.value = '';
            syncFunilMultiCheckLabels();
            el.dispatchEvent(new Event('change'));
        }
    });


    // Busca com 3+ letras e só a janela de N dias carregada: procura também
    // no histórico completo, igual a tela de Visitas (ver
    // garantirHistoricoNaBusca em visits.js) — baixa uma vez (cache
    // 'funil_all') e só redesenha a lista, sem perder o foco da busca.
    let historicoBuscaEstado = ''; // '' | 'carregando' | 'ok' | 'erro'
    const aplicarHistoricoCompleto = (lista) => {
        const pendentes = (state.funil || []).filter((x) => x._pending);
        state.funil = pendentes.length ? [...pendentes, ...lista] : lista;
        state.funilScope = 'all';
        funilData = state.funil;
    };
    const garantirHistoricoNaBusca = (search) => {
        if (search.length < 3 || historicoBuscaEstado === 'carregando') return;
        if (!state.funilScope || state.funilScope === 'all') return;
        historicoBuscaEstado = 'carregando';
        const cachedAll = loadCache('funil_all');
        if (Array.isArray(cachedAll) && cachedAll.length) aplicarHistoricoCompleto(mergeById(cachedAll, state.funil || [], 'id'));
        callAPI('getFunil', { user: state.currentUser, dias: 0 })
            .then((r) => {
                if (r.status !== 'success') throw new Error(r.message || 'erro');
                saveCache('funil_all', r.funil || []);
                if (typeof r.serverNow === 'number') setSyncTimestamp('funil_all', r.serverNow);
                aplicarHistoricoCompleto(r.funil || []);
                historicoBuscaEstado = 'ok';
            })
            .catch(() => { historicoBuscaEstado = state.funilScope === 'all' ? 'ok' : 'erro'; })
            .finally(() => { if (state.currentPage === 'funil' && document.getElementById('funil-list-container')) renderFiltered(); });
    };
    const notaHistoricoBusca = (search) => {
        const lista = document.getElementById('funil-list-container');
        if (!lista) return;
        let nota = document.getElementById('funil-hist-nota');
        const txt = search.length >= 3
            ? (historicoBuscaEstado === 'carregando' ? '🔎 Buscando também nas oportunidades antigas…'
                : historicoBuscaEstado === 'erro' ? 'Não deu pra buscar nas oportunidades antigas (sem conexão?)'
                : state.funilScope === 'all' ? 'Buscando em todo o histórico' : '')
            : '';
        if (!txt) { nota?.remove(); return; }
        if (!nota) { nota = document.createElement('p'); nota.id = 'funil-hist-nota'; nota.className = 'helper-text busca-hist-nota'; lista.parentNode.insertBefore(nota, lista); }
        nota.textContent = txt;
        nota.classList.toggle('is-erro', historicoBuscaEstado === 'erro');
    };

    const renderFiltered = async () => {
        renderFunilChips();
        const dateFromCheck = document.getElementById('funil-filter-date-from')?.value || '';
        if (state.funilScope !== 'all' && dateFromCheck) {
            const cutoffDias = new Date();
            cutoffDias.setDate(cutoffDias.getDate() - (state.loadDias || 90));
            if (new Date(dateFromCheck) < cutoffDias) {
                const listEl = document.getElementById('funil-list-container');
                if (listEl) listEl.innerHTML = `<div class="scope-loading"><span class="dots-spinner"></span> Carregando histórico completo...</div>`;
                try {
                    const r = await callAPI('getFunil', { user: state.currentUser, meses: 0 });
                    if (r.status === 'success') {
                        state.funil = r.funil || r.data || [];
                        state.funilScope = 'all';
                        saveCache('funil_all', state.funil);
                        funilData = state.funil;
                    }
                } catch(e) {}
            }
        }
        const search       = document.getElementById('funil-filter-search')?.value.trim().toLowerCase() || '';
        garantirHistoricoNaBusca(search);
        notaHistoricoBusca(search);
        const statusFilter = (document.getElementById('funil-filter-status')?.value || '').split(',').filter(Boolean);
        const cidadeFilter = (document.getElementById('funil-filter-cidade')?.value || '').split(',').filter(Boolean);
        const focoFilter   = (document.getElementById('funil-filter-foco')?.value || '').split(',').filter(Boolean);
        const atuacaoFilter = (document.getElementById('funil-filter-atuacao')?.value || '').split(',').filter(Boolean);
        const aplicacaoFilter = (document.getElementById('funil-filter-aplicacao')?.value || '').split(',').filter(Boolean);
        const motivoFilter = (document.getElementById('funil-filter-motivo')?.value || '').split(',').filter(Boolean);
        const ativoFilter  = document.getElementById('funil-filter-ativo')?.value || '';
        const atrasadoFilter = document.getElementById('funil-filter-atrasado')?.value || '';
        const diverseyFilter = document.getElementById('funil-filter-diversey')?.value || '';
        const period       = document.getElementById('funil-filter-period')?.value || '';
        const vendorFilter = (document.getElementById('funil-filter-vendor')?.value || '').split(',').filter(Boolean);
        const vlMin        = Number(document.getElementById('funil-filter-vl')?.value || 0);
        const dupFilter     = document.getElementById('funil-filter-dup')?.value || '';
        const { start: periodStart, end: periodEnd } = getDateRangeForPeriod(period);

        // Duplicado = mesmo cliente + foco + aplicação — calculado sobre tudo que está
        // carregado (não só o já filtrado por outros campos), senão um
        // filtro escondendo o "gêmeo" faria o outro parar de contar como
        // repetido. Marca só os excedentes de cada grupo (mantém o mais
        // recente sem marca, como o "titular") em vez de marcar os dois —
        // assim dá pra saber direto qual apagar, sem ambiguidade. A ordem
        // usada aqui (data desc) é sempre a mesma independente dos filtros
        // ativos no momento, pra não trocar qual registro é "o duplicado"
        // conforme a tela é filtrada.
        const dupSortedAll = [...funilData].sort((a, b) => {
            const da = parseDisplayDate(a.data) || parseDisplayDate(a.atualizacao);
            const db = parseDisplayDate(b.data) || parseDisplayDate(b.atualizacao);
            return (db ? db.getTime() : 0) - (da ? da.getTime() : 0);
        });
        const dupSeenKeys = new Map();
        const dupMarkedIds = new Map(); // id -> registro "titular" (o mais recente do grupo)
        dupSortedAll.forEach((f) => {
            if (f.naoDuplicado) return; // dispensado manualmente — nunca marca
            const k = funilDupKey(f);
            if (dupSeenKeys.has(k)) { dupMarkedIds.set(String(f.id), dupSeenKeys.get(k)); }
            else { dupSeenKeys.set(k, f); }
        });
        const isDup = (f) => dupMarkedIds.has(String(f.id));
        const dupDe = (f) => dupMarkedIds.get(String(f.id));

        const filtered = funilData.filter((f) => {
            // Mesmos campos-base da busca de Propostas (cliente, cidade, foco,
            // vendedor, observação) + os que só o Funil tem.
            const matchSearch  = !search || [f.cliente, f.cidade, f.foco, f.vendedor, f.comentarios, f.atuacao, f.aplicacao, f.infImportantes].some((v) => String(v || '').toLowerCase().includes(search));
            const matchStatus  = !statusFilter.length || statusFilter.includes(f.status);
            const matchCidade  = !cidadeFilter.length || cidadeFilter.includes(f.cidade);
            const matchFoco    = !focoFilter.length || focoFilter.includes(f.foco);
            const matchAtuacao = !atuacaoFilter.length || atuacaoFilter.includes(f.atuacao);
            const matchAplicacao = !aplicacaoFilter.length || aplicacaoFilter.includes(f.aplicacao);
            const matchMotivo = !motivoFilter.length || motivoFilter.includes(f.motivoPerda);
            const matchAtivo   = !ativoFilter || (ativoFilter === 'SIM' ? String(f.ativo).toLowerCase() === 'sim' : String(f.ativo).toLowerCase() !== 'sim');
            const isOverdue    = String(f.ativo || '').toLowerCase() === 'sim'
                && !['CONCLUIDO', 'PERDIDO'].includes(String(f.status || '').toUpperCase())
                && calculateDaysFromDisplayDate(f.atualizacao || f.data || '') > 30;
            const matchAtrasado = !atrasadoFilter || (atrasadoFilter === 'sim' ? isOverdue : !isOverdue);
            const isDiversey    = f.funilDiversey === 'Sim';
            const matchDiversey = !diverseyFilter || (diverseyFilter === 'sim' ? isDiversey : !isDiversey);
            const matchVendor  = !vendorFilter.length || vendorFilter.includes(f.vendedor);
            const atuDate      = parseDisplayDate(f.atualizacao) || parseDisplayDate(f.data);
            const matchPeriod  = !period || (atuDate && atuDate >= periodStart && atuDate <= periodEnd);
            const matchVl      = !vlMin || parseCurrencyBR(f.vlMensal) >= vlMin;
            const matchYear    = !state.funilYearFilter || (atuDate && atuDate.getFullYear() === state.funilYearFilter);
            const matchDup     = !dupFilter || isDup(f);
            return matchSearch && matchStatus && matchCidade && matchFoco && matchAtuacao && matchAplicacao && matchMotivo && matchAtivo && matchAtrasado && matchDiversey && matchVendor && matchPeriod && matchVl && matchYear && matchDup;
        });

        const container = document.getElementById('funil-list-container');
        if (!container) { return; }
        const countLabelF = document.getElementById('funil-count-label');

        if (filtered.length === 0) {
            _funilCampanhaList = [];
            state.combinedCampaignFunilScope = [];
            lastFilteredFunil = [];
            if (countLabelF) countLabelF.innerHTML = '';
            const buscaTxt = document.getElementById('funil-filter-search')?.value.trim() || '';
            const temFiltros = !document.getElementById('funil-filter-chips')?.hidden;
            container.innerHTML = emptyStateHtml({
                titulo: buscaTxt ? `Nenhuma oportunidade para “${buscaTxt}”` : 'Nenhuma oportunidade com esses filtros',
                texto: buscaTxt ? 'Confira a grafia ou tente só um pedaço do nome, da cidade ou do foco.' : 'Tente tirar algum filtro para ver mais oportunidades.',
                botoes: [
                    buscaTxt && { id: 'fe-limpar-busca', label: 'Limpar busca' },
                    temFiltros && { id: 'fe-limpar-filtros', label: 'Limpar filtros' },
                    state.canCreateProposalFunil && { id: 'fe-nova', label: '+ Nova oportunidade', primario: true }
                ].filter(Boolean)
            });
            document.getElementById('fe-limpar-busca')?.addEventListener('click', () => { const el = document.getElementById('funil-filter-search'); if (el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); } });
            document.getElementById('fe-limpar-filtros')?.addEventListener('click', () => document.getElementById('funil-filter-clear')?.click());
            document.getElementById('fe-nova')?.addEventListener('click', () => navigateTo('funil-new'));
            return;
        }

        // Ordem da lista: mais recente CRIADO primeiro — prioriza Data
        // (criação) e só cai pra Atualização quando não tem Data registrada
        // ainda (pedido explícito: antes priorizava Atualização, e um
        // registro antigo só atualizado agora pulava pro topo do próprio
        // mês mesmo tendo sido criado faz tempo).
        const sorted = [...filtered].sort((a, b) => {
            const da = parseDisplayDate(a.data) || parseDisplayDate(a.atualizacao);
            const db = parseDisplayDate(b.data) || parseDisplayDate(b.atualizacao);
            return (db ? db.getTime() : 0) - (da ? da.getTime() : 0);
        });
        _funilCampanhaList = sorted.map((f) => ({ id: f.id, cliente: f.cliente, cidade: f.cidade, foco: f.foco, status: f.status, extra: [f.foco, f.atuacao].filter(Boolean).join(' · '), funilDiversey: f.funilDiversey === 'Sim' }));
        state.combinedCampaignFunilScope = _funilCampanhaList;
        lastFilteredFunil = sorted;
        // Ordem "atual" pra Anterior/Próxima no Detalhe — ver mesmo comentário
        // em proposals.js.
        state.funilNavOrder = sorted.map((f) => f.id);

        // Agrupa pelo mês de "Data" (não Atualização) — usar atualização aqui
        // fazia um registro "pular" pro mês corrente assim que era salvo,
        // mesmo sendo, por exemplo, uma oportunidade de abril: some do grupo
        // de abril e reaparece lá em cima, em setembro, confundindo quem
        // está passando por um lote antigo. A ordem de mais recente primeiro
        // (acima) já continua valendo DENTRO de cada mês.
        // Carregamento por partes (mesmo padrão de Visitas) — ver comentário
        // igual em proposals.js.
        const filterSig = JSON.stringify([search, statusFilter, cidadeFilter, focoFilter, atuacaoFilter, aplicacaoFilter, motivoFilter, ativoFilter, atrasadoFilter, diverseyFilter, period, vendorFilter, vlMin, dupFilter, state.funilYearFilter || null]);
        if (state.funilFilterSig !== filterSig || !state.funilShownCount) {
            state.funilFilterSig = filterSig;
            state.funilShownCount = FUNIL_PAGE_SIZE;
        }
        const shownCount = Math.min(state.funilShownCount, sorted.length);
        const shown = sorted.slice(0, shownCount);
        if (countLabelF) {
            countLabelF.innerHTML = `Mostrando <strong>${shownCount}</strong> de <strong>${sorted.length}</strong> oportunidade${sorted.length === 1 ? '' : 's'}`;
        }
        const mesDe = (f) => {
            const d = parseDisplayDate(f.data) || parseDisplayDate(f.atualizacao);
            return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : 'Sem data';
        };
        const totalPorMes = sorted.reduce((acc, f) => { const k = mesDe(f); acc[k] = (acc[k] || 0) + 1; return acc; }, {});
        const byMonth = shown.reduce((groups, f) => {
            const key = mesDe(f);
            if (!groups[key]) { groups[key] = []; }
            groups[key].push(f);
            return groups;
        }, {});

        const groupsHtml = Object.keys(byMonth).sort((a, b) => b.localeCompare(a)).map((key) => `
            <section class="visit-month-group">
                <div class="visit-month-header">
                    <h3>${escapeHtml(formatMonthKey(key))}</h3>
                    <span>${totalPorMes[key]} oportunidade(s)</span>
                </div>
                <div class="visits-list">${byMonth[key].map((f) => {
                    const overdue = String(f.ativo || '').toLowerCase() === 'sim'
                        && !['CONCLUIDO', 'PERDIDO'].includes(String(f.status || '').toUpperCase())
                        && calculateDaysFromDisplayDate(f.atualizacao || f.data || '') > 30;
                    return `
                    <button type="button" class="proposal-card funil-card item-row ${overdue ? 'proposal-card-alert' : ''}${f.funilDiversey === 'Sim' ? ' funil-card-diversey' : ''}${selectMode && selectedIds.has(String(f.id)) ? ' is-selected' : ''}${isDup(f) ? ' funil-card-dup' : ''}" data-funil-id="${escapeHtml(f.id)}">
                        <div class="item-body">
                            <div class="item-top">
                                <span class="item-name">
                                    ${selectMode ? '<span class="funil-sel-box" aria-hidden="true"></span>' : ''}<span class="item-name-icon" aria-hidden="true">${funilStatusIconSvg(f.status)}</span> ${escapeHtml(f.cliente || 'Cliente não informado')}
                                </span>
                                ${f._pending ? '<span class="pending-badge" title="Aguardando conexão para enviar">⏳ Pendente</span>' : `<span class="status-pill funil-status-${escapeHtml((f.status || '').toLowerCase())} status-pill-editable" role="button" tabindex="0" aria-label="Alterar status, atual: ${escapeHtml(f.status || '-')}" data-inline-funil-status="${escapeHtml(f.id)}" data-current-status="${escapeHtml(f.status || '')}">${escapeHtml(f.status || '-')}</span>`}
                            </div>
                            <div class="item-meta">${escapeHtml([f.cidade, f.foco].filter(Boolean).join(' · ') || '-')}${f.aplicacao ? ` · <span class="funil-aplicacao-tag">${escapeHtml(f.aplicacao)}</span>` : ''}${isAdmGer && f.vendedor ? ' · ' + escapeHtml(f.vendedor) : ''} · ${escapeHtml(f.data || f.atualizacao || '-')}${f.vlMensal ? ` · <span class="funil-value">${escapeHtml(formatCurrency(f.vlMensal))}</span>` : ''}</div>
                            <div class="item-bottom">
                                ${f.funilDiversey === 'Sim' ? '<span class="funil-diversey-tag" title="Funil Diversey — acompanhar de perto">⭐ Diversey</span>' : ''}
                                ${isDup(f) ? `<span class="funil-dup-tag" title="Mesmo cliente, foco e aplicação${dupDe(f) ? ` do registro de ${escapeHtml(dupDe(f).data || '-')}` : ''}">⚠️ Duplicado${dupDe(f) && dupDe(f).data ? ` de ${escapeHtml(dupDe(f).data)}` : ''}</span><span class="text-link" role="button" tabindex="0" data-nao-dup="${escapeHtml(f.id)}" title="Marca que esse registro NÃO é duplicado de outro — o aviso some">Não é duplicado</span>` : ''}
                                ${(() => {
                                    const _candidate = propostaCandidateForFunil(f);
                                    const _pi = _candidate || propostaItemFor(f.cliente, f.foco);
                                    if (!_pi) return '';
                                    const _available = !!_candidate;
                                    const _linked = String(_pi.funilVinculado || _pi.FunilVinculado || '') === String(f.id)
                                        || String(f.propostaVinculada || f.PropostaVinculada || '') === String(_pi.id || _pi.Id || '');
                                    const _alerta = propostaEmAlerta(_pi);
                                    const _st = escapeHtml(String(_pi.status || _pi.Status || ''));
                                    return `<span class="card-in-funil${_available ? ' card-link-suggestion' : ''}${_alerta && _linked ? ' card-in-funil-alert' : ''}" role="button" tabindex="0" aria-label="${_available ? 'Proposta compatível encontrada; abra para vincular' : _linked ? 'Proposta vinculada' : 'Proposta correspondente encontrada'}" title="${_available ? `Correspondência por cliente e foco${_st ? ' · ' + _st : ''} — abra para vincular` : `${_linked ? 'Proposta vinculada' : 'Proposta correspondente'}${_st ? ' (' + _st + ')' : ''} — abrir`}" data-proposta-id="${escapeHtml(String(_pi.id || _pi.Id || ''))}">${_available ? '🔗' : _alerta && _linked ? '⚠️' : '📄'}</span>`;
                                })()}
                                <span class="card-quick-edit-btn" role="button" tabindex="0" aria-label="Atualização rápida" title="Atualização rápida" data-funil-quick="${escapeHtml(f.id)}">⚡</span>
                            </div>
                            ${overdue ? '<div class="alert-text">Sem atualização há mais de 30 dias.</div>' : ''}
                        </div>
                    </button>
                `;
                }).join('')}</div>
            </section>
        `).join('');

        const restantes = sorted.length - shownCount;
        const loadMoreHtml = restantes > 0 ? `
            <div class="vl-more-wrap">
                <button type="button" class="secondary-button" id="funil-load-more">Carregar mais oportunidades</button>
                <span>Próximas ${Math.min(FUNIL_PAGE_SIZE, restantes)} de ${restantes} restante${restantes === 1 ? '' : 's'}</span>
            </div>` : '';

        if (qeActive()) {
            container.classList.add('qe-layout');
            container.innerHTML = `
                <div class="qe-list">${groupsHtml}${loadMoreHtml}</div>
                <div class="qe-panel" id="qe-panel">
                    <p class="helper-text" style="padding:1.25rem;text-align:left">Clique numa oportunidade da lista para editar aqui — o painel fica fixo, é só ir clicando de uma pra outra.</p>
                </div>`;
        } else {
            container.classList.remove('qe-layout');
            container.innerHTML = groupsHtml + loadMoreHtml;
        }
        document.getElementById('funil-load-more')?.addEventListener('click', () => {
            const primeiroNovo = shownCount;
            state.funilShownCount = shownCount + FUNIL_PAGE_SIZE;
            renderFiltered().then(() => {
                document.querySelectorAll('#funil-list-container .funil-card')[primeiroNovo]?.focus({ preventScroll: true });
            });
        });
        if (selectMode) {
            container.insertAdjacentHTML('afterbegin', `
                <div class="funil-sel-bar" id="funil-sel-bar">
                    <strong id="funil-sel-count">${selectedIds.size} selecionado(s)</strong>
                    <button type="button" class="mini-button" id="funil-sel-dups" title="Marca os repetidos (mesmo cliente, foco e aplicação), deixando sem marca o mais recente de cada grupo">Marcar duplicados</button>
                    <button type="button" class="mini-button" id="funil-sel-all">Marcar todos</button>
                    <button type="button" class="mini-button" id="funil-sel-none">Limpar</button>
                    <button type="button" class="mini-button mini-button-danger" id="funil-sel-delete" ${selectedIds.size ? '' : 'disabled'}>🗑️ Excluir selecionados</button>
                </div>`);
        }

        wireFunilCardEvents(container, isDup);
        if (qeActive() && qeSelectedId) { openFunilQuickPanel(qeSelectedId); }
    };

    async function openFunilQuickPanel(id) {
        const panel = document.getElementById('qe-panel');
        if (!panel) { return; }
        const f = funilData.find((x) => String(x.id) === String(id));
        if (!f) { return; }
        if (_qeMenuOutsideClick) { document.removeEventListener('click', _qeMenuOutsideClick); _qeMenuOutsideClick = null; }
        qeSelectedId = String(id);
        document.querySelectorAll('#funil-list-container .funil-card').forEach((c) => {
            c.classList.toggle('qe-selected', c.dataset.funilId === qeSelectedId);
        });
        // Best-effort: se o formData ainda não tiver sido carregado nesta
        // sessão, os campos abaixo caem pra input de texto simples (sem
        // travar o painel numa espera).
        const fd = state.formData || (await ensureFormData().then((r) => r.data).catch(() => null));
        const listaCidades = (fd && fd.cidades) || [];
        const listaFoco = (fd && fd.potenciaisCliente) || [];
        const listaAtuacao = (fd && fd.areasAtuacao) || [];
        const listaAplicacao = (fd && fd.aplicacoes) || [];
        const listaEquipamentos = (fd && fd.equipamentos) || [];
        const listaVendedores = (fd && fd.vendedores) || [];
        await ensurePropostasForDedup();
        await ensureVisitsForDedup();
        if (String(qeSelectedId) !== String(id) || document.getElementById('qe-panel') !== panel) { return; }
        // Uma oportunidade pode ter várias propostas (ou visitas) vinculadas
        // (ex.: mesmo cliente com proposta de limpeza, outra de sabonete...)
        // — a lista completa (com Desvincular por item) fica no Detalhe, que
        // tem espaço; aqui no painel compacto só um resumo com atalho.
        const linkedPropostas = (state.proposals || [])
            .filter((px) => String(px.funilVinculado || px.FunilVinculado || '') === String(f.id))
            .map((px) => normalizeProposal(px));
        const linkedPropostasCount = linkedPropostas.length;
        const propostaSugestao = linkedPropostasCount === 0 ? propostaCandidateForFunil(f) : null;
        const linkedVisitas = (state.visits || [])
            .filter((vx) => String(vx.funilVinculado || vx.FunilVinculado || '') === String(f.id))
            .map((vx) => normalizeVisit(vx))
            .sort((a, b) => (parseDisplayDate(b.dataVisita) || 0) - (parseDisplayDate(a.dataVisita) || 0));
        const linkedVisitasCount = linkedVisitas.length;

        const searchField = (label, id, value, placeholder = '', extraClass = '') => `
            <div class="form-group ${extraClass}"><label for="${id}">${label}</label>
                <div class="searchable-select">
                    <input type="text" id="${id}" value="${escapeHtml(value || '')}" placeholder="${escapeHtml(placeholder)}" autocomplete="off">
                    <div class="searchable-select-menu" id="${id}-menu"></div>
                </div>
            </div>`;
        const plainField = (label, id, value, type = 'text', placeholder = '', extraClass = '') => `
            <div class="form-group ${extraClass}"><label for="${id}">${label}</label><input type="${type}" id="${id}" value="${escapeHtml(value || '')}" placeholder="${escapeHtml(placeholder)}"></div>`;

        const STAT_LABELS = { IDENTIFICAR: 'Identificar', PROPOSTA: 'Proposta', NEGOCIAR: 'Negociar', CONCLUIDO: 'Concluído', PERDIDO: '✕ Perdido', RETOMAR: '↻ Retomar' };
        const STAT = ['IDENTIFICAR', 'PROPOSTA', 'NEGOCIAR', 'CONCLUIDO', 'PERDIDO', 'RETOMAR'];
        const diasConclusao = daysUntilDisplayDate(f.conclusao);

        panel.innerHTML = `
            <div class="qe-panel-inner">
                <div class="qe-v2-header">
                    <div>
                        <div class="qe-v2-title-row">
                            <strong class="qe-panel-title">${escapeHtml(f.cliente || 'Cliente')}</strong>
                            ${f.funilDiversey === 'Sim' ? '<span class="qe-v2-badge qe-v2-badge-accent" id="qe-diversey-badge" title="Clique para desmarcar">⭐ Funil Diversey</span>' : ''}
                        </div>
                        <p class="helper-text qe-v2-meta">📍 ${escapeHtml(f.cidade || '-')} &nbsp;·&nbsp; 👤 ${escapeHtml(f.vendedor || '-')} &nbsp;·&nbsp; 📅 ${escapeHtml(f.data || f.atualizacao || '-')}</p>
                    </div>
                    <div class="qe-v2-header-actions">
                        <button type="button" class="mini-button" id="qe-act-edit" title="Abrir edição completa">✏️ Editar</button>
                        <button type="button" class="mini-button" id="qe-act-agendar">📅 Agendar retorno</button>
                        ${linkedPropostasCount > 0 ? `<button type="button" class="mini-button" id="qe-ver-propostas" title="Ver propostas vinculadas (abre o Detalhe)">🔗 ${linkedPropostasCount} proposta${linkedPropostasCount > 1 ? 's' : ''}</button>` : `<button type="button" class="mini-button${propostaSugestao ? ' qe-link-suggestion' : ''}" id="qe-link-proposta" title="${propostaSugestao ? `Correspondência por cliente e foco: ${escapeHtml(propostaSugestao.cliente || 'proposta')} · ${escapeHtml(propostaSugestao.status || '')}` : 'Buscar e vincular a uma proposta já cadastrada'}">${propostaSugestao ? `🔗 Proposta compatível${propostaSugestao.status ? ` · ${escapeHtml(propostaSugestao.status)}` : ''}` : '🔗 Vincular proposta'}</button>`}
                        ${linkedVisitasCount > 0 ? `<button type="button" class="mini-button" id="qe-ver-visitas" title="Ver visitas vinculadas (abre o Detalhe)">📋 ${linkedVisitasCount} visita${linkedVisitasCount > 1 ? 's' : ''}</button>` : `<button type="button" class="mini-button" id="qe-link-visita" title="Buscar e vincular a uma visita já registrada">📋 Vincular visita</button>`}
                        <button type="button" class="mini-button mini-button-whatsapp" id="qe-act-whatsapp">💬 WhatsApp</button>
                        ${f.cliente ? '<button type="button" class="mini-button" id="qe-act-c360">👤 Cliente 360°</button>' : ''}
                        ${state.canCreateProposalFunil ? '<button type="button" class="mini-button" id="qe-act-duplicate">▢ Duplicar</button>' : ''}
                        <button type="button" class="primary-button qe-v2-save-btn is-clean" id="qe-save" disabled>✓ Salvo</button>
                        <div class="qe-v2-menu-wrap">
                            <button type="button" class="qe-v2-menu-toggle" id="qe-menu-toggle" aria-label="Mais opções">⋮</button>
                            <div class="qe-v2-menu" id="qe-menu">
                                <button type="button" id="qe-full">✏️ Editar tudo</button>
                                ${f.funilDiversey === 'Sim' ? `<button type="button" id="qe-diversey-toggle">☆ Desmarcar Diversey</button>` : `<button type="button" id="qe-diversey-toggle">⭐ Marcar Diversey</button>`}
                                ${linkedPropostasCount > 0 ? `<button type="button" id="qe-link-proposta-menu">🔗 Vincular outra proposta</button>` : ''}
                                ${linkedVisitasCount > 0 ? `<button type="button" id="qe-link-visita-menu">📋 Vincular outra visita</button>` : ''}
                                ${state.canDelete ? '<button type="button" id="qe-act-delete" class="ag-menu-danger">🗑️ Excluir oportunidade</button>' : ''}
                            </div>
                        </div>
                    </div>
                </div>

                <div class="qe-status-row">
                    ${STAT.map((s) => `<button type="button" class="qe-status-btn${s === (f.status || '') ? ' is-active' : ''}" data-s="${s}">${STAT_LABELS[s]}${s === 'CONCLUIDO' ? '<span class="qe-status-caption">(Ganhamos)</span>' : ''}</button>`).join('')}
                </div>
                <div id="qe-motivo-wrap" style="margin-top:0.5rem;display:${f.status === 'PERDIDO' ? '' : 'none'}">
                    <label>Motivo da perda</label>
                    <input type="text" id="qe-motivo" value="${escapeHtml(f.motivoPerda || '')}" placeholder="Ex.: preço, concorrência...">
                </div>

                <div class="qe-v2-stats">
                    <div class="qe-v2-stat">
                        <span>Valor</span>
                        <div class="qe-v2-stat-value">R$ <input type="text" id="qe-vl-mensal" value="${escapeHtml(f.vlMensal || '')}" placeholder="0,00"></div>
                    </div>
                    <div class="qe-v2-stat">
                        <span>Início</span>
                        <div class="qe-v2-stat-value">
                            <input type="date" id="qe-data" value="${escapeHtml(formatInputDateFromDisplay(f.data) || '')}" aria-label="Data de início">
                        </div>
                    </div>
                    <div class="qe-v2-stat">
                        <span>Conclusão</span>
                        <div class="qe-v2-stat-value">
                            <input type="date" id="qe-conclusao" value="${escapeHtml(formatInputDateFromDisplay(f.conclusao) || '')}">
                            ${diasConclusao !== null ? `<span class="qe-v2-days-badge" id="qe-conclusao-days">${diasConclusao >= 0 ? diasConclusao + 'd' : 'atrasado'}</span>` : ''}
                        </div>
                    </div>
                </div>

                <div class="qe-v2-section">
                    <div class="qe-v2-grid-2">
                        ${plainField('Cliente', 'qe-cliente', f.cliente)}
                        ${searchField('Cidade', 'qe-cidade', f.cidade)}
                        ${plainField('Gerência', 'qe-gerencia', f.gerencia)}
                        ${searchField('Vendedor', 'qe-vendedor', f.vendedor)}
                    </div>
                </div>

                <div class="qe-v2-section">
                    <div class="qe-v2-grid-2">
                        ${searchField('Foco', 'qe-foco', f.foco)}
                        ${searchField('Atuação', 'qe-atuacao', f.atuacao)}
                        ${searchField('Aplicação', 'qe-aplicacao', f.aplicacao)}
                        ${searchField('Equipamentos', 'qe-equipamentos', f.equipamentos, 'Nenhum informado')}
                    </div>
                </div>

                <div class="qe-v2-section">
                    <p class="qe-v2-section-title">Inf. Importantes</p>
                    <textarea id="qe-inf" rows="2" placeholder="Adicionar informação importante">${escapeHtml(f.infImportantes || '')}</textarea>
                </div>

                ${linkedPropostasCount > 0 ? `
                <div class="qe-v2-section">
                    <p class="qe-v2-section-title">Propostas vinculadas <span class="qe-v2-section-count">${linkedPropostasCount}</span></p>
                    ${linkedPropostas.map((p) => `
                        <div class="funil-linked-proposta-row">
                            <div class="funil-linked-proposta-main">
                                <button type="button" class="section-link-button qe-linked-proposta-open" data-proposta-id="${escapeHtml(p.id)}">${escapeHtml(p.foco || 'Proposta')} · ${escapeHtml(p.vendedor || '-')} · ${escapeHtml(p.status || '-')}</button>
                            </div>
                            ${p.obs
                                ? `<p class="funil-linked-proposta-obs qe-obs-curta">${escapeHtml(p.obs)}</p>
                                   <button type="button" class="text-link qe-obs-mais" hidden>ver tudo</button>`
                                : '<p class="funil-linked-proposta-obs is-vazio">Sem comentário na proposta.</p>'}
                        </div>
                    `).join('')}
                </div>` : ''}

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
                    <p class="qe-v2-section-title">Comentários</p>
                    <textarea id="qe-coment" rows="8">${escapeHtml(withDatedNoteHeader(f.comentarios))}</textarea>
                </div>
            </div>`;

        initializeSearchableInput({ input: panel.querySelector('#qe-cidade'), menu: panel.querySelector('#qe-cidade-menu'), items: listaCidades, allowFreeText: true });
        // Gerência tem campo próprio e editável (abaixo), mas sugere/atualiza
        // sozinha ao escolher um vendedor da lista — digitar o vendedor livre
        // (sem selecionar da lista) mantém a gerência como está.
        initializeSearchableInput({
            input: panel.querySelector('#qe-vendedor'), menu: panel.querySelector('#qe-vendedor-menu'),
            items: listaVendedores.map((v) => v.nome), allowFreeText: true,
            onSelect: (value) => {
                const v = listaVendedores.find((x) => x.nome === value);
                const gerenciaInput = panel.querySelector('#qe-gerencia');
                if (v && v.gerencia && gerenciaInput) gerenciaInput.value = v.gerencia;
            }
        });
        initializeSearchableInput({ input: panel.querySelector('#qe-foco'), menu: panel.querySelector('#qe-foco-menu'), items: listaFoco, allowFreeText: true });
        initializeSearchableInput({ input: panel.querySelector('#qe-atuacao'), menu: panel.querySelector('#qe-atuacao-menu'), items: listaAtuacao, allowFreeText: true });
        initializeSearchableInput({ input: panel.querySelector('#qe-aplicacao'), menu: panel.querySelector('#qe-aplicacao-menu'), items: listaAplicacao, allowFreeText: true });
        initializeSearchableInput({ input: panel.querySelector('#qe-equipamentos'), menu: panel.querySelector('#qe-equipamentos-menu'), items: listaEquipamentos, allowFreeText: true });

        let selStatus = f.status || 'IDENTIFICAR';
        let selDiversey = f.funilDiversey === 'Sim';
        // Data de início como o campo mostrou ao abrir — só vai pro servidor
        // se mudar (e nunca vazia), pra não reescrever a coluna Data à toa.
        const dataInicioOriginal = panel.querySelector('#qe-data')?.value || '';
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
        wireCurrencyInput(panel.querySelector('#qe-vl-mensal'));

        panel.querySelectorAll('.qe-status-btn').forEach((b) => b.addEventListener('click', () => {
            selStatus = b.dataset.s;
            panel.querySelectorAll('.qe-status-btn').forEach((x) => x.classList.toggle('is-active', x === b));
            panel.querySelector('#qe-motivo-wrap').style.display = selStatus === 'PERDIDO' ? '' : 'none';
            markDirty();
        }));

        const ta = panel.querySelector('#qe-coment');
        setTimeout(() => { ta.focus({ preventScroll: true }); selectNoteHint(ta); }, 20);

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

        panel.querySelector('#qe-full').addEventListener('click', () => navigateTo('funil-edit', { funil: f }));
        panel.querySelector('#qe-act-edit')?.addEventListener('click', () => navigateTo('funil-edit', { funil: f }));
        panel.querySelector('#qe-act-agendar')?.addEventListener('click', () => abrirAgendarRetorno({ cliente: f.cliente, cidade: f.cidade, vendedor: f.vendedor, funilOrigemId: f.id }, () => openFunilQuickPanel(f.id)));
        panel.querySelector('#qe-act-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: f.cliente }));
        panel.querySelector('#qe-act-whatsapp')?.addEventListener('click', () => {
            const partes = [`*Funil - ${f.cliente}*`, `Status: ${f.status}`, `Foco: ${f.foco || '-'}`, `Cidade: ${f.cidade || '-'}`, `VL Mensal: ${formatCurrency(f.vlMensal) || '-'}`, `Atualização: ${f.atualizacao || f.data || '-'}`, f.comentarios ? `Observações: ${f.comentarios}` : ''].filter(Boolean);
            shareWhatsApp(partes.join('\n'));
        });
        panel.querySelector('#qe-act-duplicate')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            setSaving(true, btn, 'Duplicando...');
            const r = await callAPI('createFunil', {
                cliente: f.cliente, vendedor: f.vendedor, cidade: f.cidade, foco: f.foco,
                atuacao: f.atuacao, aplicacao: f.aplicacao, equipamentos: f.equipamentos,
                status: f.status, vlMensal: f.vlMensal, infImportantes: f.infImportantes,
                comentarios: f.comentarios, funilDiversey: f.funilDiversey, user: state.currentUser
            }).catch((e) => ({ status: 'error', message: e.message }));
            if (r?.status === 'success' && r.funil) {
                state.funil = [r.funil, ...listaEmMemoria('funil', 'funil')]; saveCache('funil', state.funil);
                showToast('Oportunidade duplicada.'); navigateTo('funil-edit', { funil: r.funil });
            } else { showToast(r?.message || 'Não foi possível duplicar.', true); setSaving(false, btn); }
        });
        panel.querySelector('#qe-act-delete')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            const ok = await confirmar({ titulo: 'Excluir esta oportunidade?', texto: 'O registro sai do Funil. Essa ação não pode ser desfeita.', botao: 'Excluir oportunidade', resumo: [f.cliente || 'Cliente', [f.foco, f.status, f.cidade].filter(Boolean).join(' · ')].filter(Boolean).join('\n') });
            if (!ok) return;
            setSaving(true, btn, 'Apagando...');
            const r = await callAPI('deleteFunil', { id: f.id, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (r?.status === 'success') {
                state.funil = (state.funil || []).filter((item) => String(item.id) !== String(f.id)); saveCache('funil', state.funil);
                const todos = loadCache('funil_all');
                if (Array.isArray(todos)) saveCache('funil_all', todos.filter((item) => String(item.id) !== String(f.id)));
                showToast('Registro apagado.');
                document.querySelector(`#funil-list-container [data-funil-id="${CSS.escape(String(f.id))}"]`)?.remove();
                qeSelectedId = null;
                panel.innerHTML = '<div class="qe-empty">Oportunidade excluída.</div>';
            } else { showToast(r?.message || 'Não foi possível apagar o registro.', true); setSaving(false, btn); }
        });
        panel.querySelector('#qe-link-proposta')?.addEventListener('click', () => openLinkPropostaModal(f, () => openFunilQuickPanel(f.id)));
        panel.querySelector('#qe-link-proposta-menu')?.addEventListener('click', () => openLinkPropostaModal(f, () => openFunilQuickPanel(f.id)));
        panel.querySelector('#qe-ver-propostas')?.addEventListener('click', () => navigateTo('funil-detail', { id: f.id }));
        panel.querySelector('#qe-link-visita')?.addEventListener('click', () => openLinkVisitaModal(f, () => openFunilQuickPanel(f.id)));
        panel.querySelector('#qe-link-visita-menu')?.addEventListener('click', () => openLinkVisitaModal(f, () => openFunilQuickPanel(f.id)));
        panel.querySelector('#qe-ver-visitas')?.addEventListener('click', () => navigateTo('funil-detail', { id: f.id }));
        panel.querySelectorAll('.qe-linked-proposta-open').forEach((btn) => {
            btn.addEventListener('click', () => navigateTo('proposal-detail', { id: btn.dataset.propostaId }));
        });
        panel.querySelectorAll('.qe-linked-visita-open').forEach((btn) => {
            btn.addEventListener('click', () => navigateTo('visit-detail', { id: btn.dataset.visitaId }));
        });
        // Comentário da proposta vinculada já à vista, cortado em 3 linhas
        // (as anotações mais novas ficam no topo); "ver tudo" só aparece
        // quando o texto passa disso, e abre/fecha o resto.
        panel.querySelectorAll('.qe-obs-curta').forEach((obsEl) => {
            const mais = obsEl.nextElementSibling;
            if (!mais || !mais.classList.contains('qe-obs-mais')) return;
            mais.hidden = obsEl.scrollHeight <= obsEl.clientHeight + 1;
            mais.addEventListener('click', () => {
                const aberto = obsEl.classList.toggle('is-aberto');
                mais.textContent = aberto ? 'ver menos' : 'ver tudo';
            });
        });
        // "💬" mostra/esconde a observação da visita vinculada — some por
        // padrão pra não empilhar texto de todas de uma vez (só o tipo/data
        // de cada uma já ocupa uma linha curta).
        panel.querySelectorAll('.qe-v2-obs-toggle').forEach((btn) => {
            btn.addEventListener('click', () => {
                const obsEl = btn.closest('.funil-linked-proposta-row')?.querySelector('.funil-linked-proposta-obs');
                if (obsEl) obsEl.hidden = !obsEl.hidden;
            });
        });
        // Alterna o badge Diversey só localmente (sem perder o resto do que
        // já foi digitado no painel) — vira parte do payload só no Salvar.
        const toggleDiversey = () => { selDiversey = !selDiversey; markDirty(); syncDiverseyBadge(); menu.classList.remove('is-open'); };
        function syncDiverseyBadge() {
            const titleRow = panel.querySelector('.qe-v2-title-row');
            const existing = titleRow.querySelector('.qe-v2-badge-accent');
            if (selDiversey && !existing) {
                const span = document.createElement('span');
                span.className = 'qe-v2-badge qe-v2-badge-accent';
                span.id = 'qe-diversey-badge';
                span.title = 'Clique para desmarcar';
                span.textContent = '⭐ Funil Diversey';
                span.addEventListener('click', toggleDiversey);
                titleRow.appendChild(span);
            } else if (!selDiversey && existing) {
                existing.remove();
            }
            const menuBtn = panel.querySelector('#qe-diversey-toggle');
            if (menuBtn) menuBtn.textContent = selDiversey ? '☆ Desmarcar Diversey' : '⭐ Marcar Diversey';
            menu.classList.remove('is-open');
        }
        panel.querySelector('#qe-diversey-toggle')?.addEventListener('click', toggleDiversey);
        panel.querySelector('#qe-diversey-badge')?.addEventListener('click', toggleDiversey);

        panel.querySelector('#qe-save').addEventListener('click', () => {
            const motivo = (panel.querySelector('#qe-motivo')?.value || '').trim();
            if (selStatus === 'PERDIDO' && !motivo) { showToast('Informe o motivo da perda.', true); return; }
            const coment = stripEmptyDatedLine(ta.value);
            const cliente = panel.querySelector('#qe-cliente')?.value.trim();
            const cidade = panel.querySelector('#qe-cidade')?.value.trim();
            const vendedor = panel.querySelector('#qe-vendedor')?.value.trim();
            const gerenciaValue = panel.querySelector('#qe-gerencia')?.value.trim();
            const foco = panel.querySelector('#qe-foco')?.value.trim();
            const atuacao = panel.querySelector('#qe-atuacao')?.value.trim();
            const aplicacao = panel.querySelector('#qe-aplicacao')?.value.trim();
            const equipamentos = panel.querySelector('#qe-equipamentos')?.value.trim();
            const vlMensal = panel.querySelector('#qe-vl-mensal')?.value.trim();
            const conclusaoValue = panel.querySelector('#qe-conclusao')?.value || '';
            const dataInicio = panel.querySelector('#qe-data')?.value || '';
            const infImportantes = panel.querySelector('#qe-inf')?.value.trim();
            const funilDiversey = selDiversey ? 'Sim' : 'Nao';
            showToast('Salvo.');
            markClean();
            // Se o novo status tirar esse card do filtro atual (ex.: filtrado
            // por "Proposta" e o card virou "Concluído"), pula pro próximo da
            // lista em vez de continuar mostrando um card que já sumiu — dá
            // pra processar a fila inteira sem reselecionar manualmente.
            const idsBefore = Array.from(document.querySelectorAll('#funil-list-container [data-funil-id]')).map((el) => el.dataset.funilId);
            const posBefore = idsBefore.indexOf(String(f.id));
            applyFunilQuickPatch(f, {
                status: selStatus, comentarios: coment, motivoPerda: motivo,
                cliente, cidade, vendedor, gerencia: gerenciaValue, foco, atuacao, aplicacao, equipamentos,
                vlMensal, conclusao: conclusaoValue, infImportantes, funilDiversey,
                data: dataInicio && dataInicio !== dataInicioOriginal ? dataInicio : undefined
            }, () => {
                funilData = state.funil;
                renderFiltered();
                const idsAfter = new Set(Array.from(document.querySelectorAll('#funil-list-container [data-funil-id]')).map((el) => el.dataset.funilId));
                if (!idsAfter.has(String(f.id)) && posBefore > -1) {
                    const nextId = idsBefore.slice(posBefore + 1).find((id) => idsAfter.has(id));
                    if (nextId) {
                        openFunilQuickPanel(nextId);
                    } else {
                        qeSelectedId = null;
                        const qePanel = document.getElementById('qe-panel');
                        if (qePanel) qePanel.innerHTML = `<p class="helper-text" style="padding:1.25rem;text-align:left">Tudo processado por aqui — clique numa oportunidade da lista pra continuar editando.</p>`;
                    }
                }
            });
        });
    }

    function setCardSelected(id, on, cardEl) {
        const key = String(id);
        if (on) selectedIds.add(key); else selectedIds.delete(key);
        const el = cardEl || document.querySelector(`#funil-list-container .funil-card[data-funil-id="${CSS.escape(key)}"]`);
        el?.classList.toggle('is-selected', on);
    }

    function refreshSelBar() {
        const count = document.getElementById('funil-sel-count');
        if (count) count.textContent = `${selectedIds.size} selecionado(s)`;
        const del = document.getElementById('funil-sel-delete');
        if (del) del.disabled = selectedIds.size === 0;
    }

    function wireFunilCardEvents(container, isDup) {
        container.querySelectorAll('[data-funil-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (selectMode) {
                    setCardSelected(btn.dataset.funilId, !selectedIds.has(String(btn.dataset.funilId)), btn);
                    refreshSelBar();
                    return;
                }
                if (qeActive()) { openFunilQuickPanel(btn.dataset.funilId); return; }
                navigateTo('funil-detail', { id: btn.dataset.funilId });
            });
        });
        container.querySelectorAll('[data-proposta-id]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                navigateTo('proposal-detail', { id: el.dataset.propostaId });
            });
        });

        // Barra do modo seleção (re-renderizada junto com a lista).
        container.querySelector('#funil-sel-dups')?.addEventListener('click', () => {
            // Usa o mesmo isDup do destaque roxo/filtro — o titular de cada
            // grupo (o mais recente) nunca é marcado, só os excedentes.
            let marked = 0;
            container.querySelectorAll('[data-funil-id]').forEach((card) => {
                const f = funilData.find((x) => String(x.id) === String(card.dataset.funilId));
                if (!f) return;
                if (isDup(f)) { setCardSelected(f.id, true, card); marked++; }
            });
            refreshSelBar();
            showToast(marked ? `${marked} duplicado(s) marcado(s).` : 'Nenhum duplicado exato entre os registros visíveis.', !marked);
        });
        container.querySelector('#funil-sel-all')?.addEventListener('click', () => {
            container.querySelectorAll('[data-funil-id]').forEach((card) => setCardSelected(card.dataset.funilId, true, card));
            refreshSelBar();
        });
        container.querySelector('#funil-sel-none')?.addEventListener('click', () => {
            container.querySelectorAll('[data-funil-id]').forEach((card) => setCardSelected(card.dataset.funilId, false, card));
            selectedIds.clear();
            refreshSelBar();
        });
        container.querySelector('#funil-sel-delete')?.addEventListener('click', async (e) => {
            const ids = Array.from(selectedIds);
            if (!ids.length) return;
            if (!(await confirmar({ titulo: `Apagar ${ids.length} registro(s) do Funil?`, texto: 'Essa ação não pode ser desfeita.', botao: 'Apagar' }))) return;
            const btn = e.currentTarget;
            setSaving(true, btn, 'Apagando...');
            const r = await callAPI('deleteFunilBatch', { ids, user: state.currentUser })
                .catch((err) => ({ status: 'error', message: err.message }));
            if (r && r.status === 'success') {
                const gone = new Set((r.deleted || ids).map(String));
                state.funil = (state.funil || []).filter((x) => !gone.has(String(x.id)));
                funilData = state.funil;
                saveCache('funil', state.funil);
                if (state.funilScope === 'all') saveCache('funil_all', state.funil);
                selectedIds.clear();
                const sub = document.querySelector('.page-header .page-subtitle');
                if (sub) sub.innerHTML = `${funilData.length} oportunidade(s)<span id="funil-contador-parados">${textoParados(contadorFunilAtual())}</span>`;
                showToast(r.message || `${gone.size} registro(s) apagado(s).`);
                renderFiltered();
            } else {
                showToast((r && r.message) || 'Não foi possível apagar.', true);
                setSaving(false, btn);
            }
        });
        container.querySelectorAll('[data-funil-quick]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const item = funilData.find((f) => String(f.id) === el.dataset.funilQuick);
                if (item) openFunilQuickUpdateModal(item, renderFiltered);
            });
        });
        container.querySelectorAll('[data-nao-dup]').forEach((el) => {
            el.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = el.dataset.naoDup;
                const item = funilData.find((f) => String(f.id) === id);
                if (item) item.naoDuplicado = 'Sim';
                renderFiltered();
                const r = await callAPI('markFunilNaoDuplicado', { id, naoDuplicado: true, user: state.currentUser }).catch(() => null);
                if (!r || r.status !== 'success') {
                    if (item) item.naoDuplicado = '';
                    renderFiltered();
                    showToast('Não foi possível salvar. Tente novamente.', true);
                    return;
                }
                // Grava também na lista guardada no aparelho (senão o aviso
                // voltava ao reabrir até a próxima sincronização).
                ['funil', 'funil_all'].forEach((k) => {
                    const c = loadCache(k);
                    if (!Array.isArray(c)) return;
                    let mudou = false;
                    c.forEach((x) => { if (String(x.id) === id) { x.naoDuplicado = 'Sim'; mudou = true; } });
                    if (mudou) saveCache(k, c);
                });
            });
        });
        container.querySelectorAll('[data-inline-funil-status]').forEach((pill) => {
            pill.addEventListener('click', (e) => {
                e.stopPropagation();
                openFunilInlineStatusEditor(pill, pill.dataset.inlineFunilStatus, pill.dataset.currentStatus);
            });
        });
    }

    const _funilFilterIds = ['funil-filter-search', 'funil-filter-status', 'funil-filter-cidade', 'funil-filter-foco', 'funil-filter-atuacao',
        'funil-filter-aplicacao', 'funil-filter-motivo', 'funil-filter-ativo',
        'funil-filter-atrasado', 'funil-filter-diversey', 'funil-filter-dup', 'funil-filter-period', 'funil-filter-vendor', 'funil-filter-vl'];
    wireMultiCheckFilter({ triggerId: 'funil-filter-status-trigger', inputId: 'funil-filter-status', menuId: 'funil-filter-status-menu', options: availableStatuses });
    wireMultiCheckFilter({ triggerId: 'funil-filter-cidade-trigger', inputId: 'funil-filter-cidade', menuId: 'funil-filter-cidade-menu', options: availableCidades });
    wireMultiCheckFilter({ triggerId: 'funil-filter-foco-trigger', inputId: 'funil-filter-foco', menuId: 'funil-filter-foco-menu', options: availableFocos });
    wireMultiCheckFilter({ triggerId: 'funil-filter-atuacao-trigger', inputId: 'funil-filter-atuacao', menuId: 'funil-filter-atuacao-menu', options: availableAtuacoes, emptyLabel: 'Todas' });
    wireMultiCheckFilter({ triggerId: 'funil-filter-aplicacao-trigger', inputId: 'funil-filter-aplicacao', menuId: 'funil-filter-aplicacao-menu', options: availableAplicacoes, emptyLabel: 'Todas' });
    wireMultiCheckFilter({ triggerId: 'funil-filter-motivo-trigger', inputId: 'funil-filter-motivo', menuId: 'funil-filter-motivo-menu', options: availableMotivos });
    if (isAdmGer) {
        wireMultiCheckFilter({ triggerId: 'funil-filter-vendor-trigger', inputId: 'funil-filter-vendor', menuId: 'funil-filter-vendor-menu', options: availableVendors });
    }

    const _funilTextFilterIds = new Set(['funil-filter-search', 'funil-filter-vl']);
    const _debouncedFunilFilter = debounce(renderFiltered, 250);
    // Restaura o que tava selecionado antes desse (re)render — ver
    // _funilFilterMemory no topo do arquivo.
    _funilFilterIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el && _funilFilterMemory[id] !== undefined) { el.value = _funilFilterMemory[id]; }
    });
    // Filtro de Vendedor compartilhado entre Visitas, Propostas e Funil
    // (state.sharedVendorFilter): escolher um vendedor numa tela já deixa ele
    // filtrado nas outras duas, e "Limpar" numa limpa nas três.
    {
        const vendorEl = document.getElementById('funil-filter-vendor');
        if (vendorEl && state.sharedVendorFilter !== undefined) vendorEl.value = state.sharedVendorFilter;
    }
    _funilFilterIds.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        const remember = () => {
            _funilFilterMemory[id] = el.value;
            if (id === 'funil-filter-vendor') state.sharedVendorFilter = el.value;
        };
        if (_funilTextFilterIds.has(id)) { el.addEventListener('input', () => { remember(); _debouncedFunilFilter(); }); }
        // 'change' cobre <select> e o clique numa opção do searchable-select
        // (Status/Cidade/Vendedor), que só dispara 'change'.
        el.addEventListener('change', () => { remember(); renderFiltered(); });
    });

    const syncFunilMultiCheckLabels = () => {
        syncMultiCheckFilterLabel('funil-filter-status-trigger', 'funil-filter-status');
        syncMultiCheckFilterLabel('funil-filter-cidade-trigger', 'funil-filter-cidade');
        syncMultiCheckFilterLabel('funil-filter-foco-trigger', 'funil-filter-foco');
        syncMultiCheckFilterLabel('funil-filter-atuacao-trigger', 'funil-filter-atuacao', 'Todas');
        syncMultiCheckFilterLabel('funil-filter-aplicacao-trigger', 'funil-filter-aplicacao', 'Todas');
        syncMultiCheckFilterLabel('funil-filter-motivo-trigger', 'funil-filter-motivo');
        syncMultiCheckFilterLabel('funil-filter-vendor-trigger', 'funil-filter-vendor');
    };
    syncFunilMultiCheckLabels();

    document.getElementById('funil-filter-clear')?.addEventListener('click', () => {
        _funilFilterIds.forEach((id) => { const el = document.getElementById(id); if (el) { el.value = ''; } });
        _funilFilterMemory = {};
        state.sharedVendorFilter = '';
        syncFunilMultiCheckLabels();
        state.funilYearFilter = null;
        const scopeSelect = document.getElementById('funil-scope-select');
        if (scopeSelect && scopeSelect.value !== '90') { scopeSelect.value = '90'; applyFunilScopeChange('90'); }
        renderFiltered();
        updateYearSelect();
    });

    // Excel: todos os campos da oportunidade + o cadastro do cliente (aba
    // Clientes, via formData), cruzado pelo nome do mesmo jeito que o resto
    // do app (findClienteByNome: Nome Fantasia, depois Razão Social). CNPJ
    // fica de fora de propósito — o backend nunca o devolve pra tela.
    document.getElementById('funil-excel-btn')?.addEventListener('click', async () => {
        if (!lastFilteredFunil.length) { showToast('Nenhuma oportunidade para os filtros selecionados.', true); return; }
        const lista = lastFilteredFunil.slice();
        let clientes = [];
        try {
            const fd = await ensureFormData();
            clientes = (fd && fd.data && fd.data.clientes) || [];
        } catch (e) { /* sem cadastro, exporta só a oportunidade */ }
        const dataBR = (v) => { const d = parseDisplayDate(v); return d ? d.toLocaleDateString('pt-BR') : (v || ''); };
        const hoje = new Date(); hoje.setHours(12, 0, 0, 0);
        const linhas = lista.map((f) => {
            const c = findClienteByNome(clientes, f.cliente) || {};
            const ultima = parseDisplayDate(f.atualizacao || f.data);
            return {
                ...f,
                data: dataBR(f.data),
                atualizacao: dataBR(f.atualizacao),
                conclusao: dataBR(f.conclusao),
                diasSemAtualizar: ultima ? Math.max(0, Math.round((hoje - ultima) / 86400000)) : '',
                cadRazao: c.nome || '',
                cadFantasia: c.nomeFantasia || '',
                cadContato: c.contato || '',
                cadTelefone: c.telefone || '',
                cadEmail: c.email || '',
                cadCidade: c.cidade || '',
                cadArea: c.areaAtuacao || '',
                cadPotencial: c.potencialCliente || '',
                cadVendedores: c.vendedores || '',
                cadGerencia: c.gerencia || '',
                cadEncontrado: c.nome || c.nomeFantasia ? 'Sim' : 'Não'
            };
        });
        const stamp = new Date().toISOString().slice(0, 10);
        downloadXLSX(linhas, `funil-${stamp}.xlsx`, [
            { key: 'data', label: 'Data', type: 'date' },
            { key: 'atualizacao', label: 'Última Atualização', type: 'date' },
            { key: 'diasSemAtualizar', label: 'Dias sem Atualizar', type: 'number' },
            { key: 'status', label: 'Status' },
            { key: 'ativo', label: 'Ativo' },
            { key: 'vendedor', label: 'Nome do Vendedor' },
            { key: 'gerencia', label: 'Gerência' },
            { key: 'cliente', label: 'Nome do Cliente' },
            { key: 'cidade', label: 'Cidade' },
            { key: 'foco', label: 'Foco' },
            { key: 'atuacao', label: 'Área de Atuação' },
            { key: 'aplicacao', label: 'Aplicação' },
            { key: 'equipamentos', label: 'Equipamentos' },
            { key: 'vlMensal', label: 'Valor Mensal', type: 'currency' },
            { key: 'conclusao', label: 'Conclusão Prevista', type: 'date' },
            { key: 'funilDiversey', label: 'Funil Diversey' },
            { key: 'motivoPerda', label: 'Motivo da Perda' },
            { key: 'infImportantes', label: 'Informações Importantes' },
            { key: 'comentarios', label: 'Observação' },
            { key: 'cadEncontrado', label: 'Cliente no Cadastro?' },
            { key: 'cadRazao', label: 'Razão Social (cadastro)' },
            { key: 'cadFantasia', label: 'Nome Fantasia (cadastro)' },
            { key: 'cadContato', label: 'Contato' },
            { key: 'cadTelefone', label: 'Telefone' },
            { key: 'cadEmail', label: 'E-mail' },
            { key: 'cadCidade', label: 'Cidade (cadastro)' },
            { key: 'cadArea', label: 'Área de Atuação (cadastro)' },
            { key: 'cadPotencial', label: 'Potencial do Cliente' },
            { key: 'cadVendedores', label: 'Vendedores (cadastro)' },
            { key: 'cadGerencia', label: 'Gerência (cadastro)' }
        ], 'Funil');
    });

    // "Carregar últimos" — select único no lugar do antigo input+"Carregar"
    // +"Ver tudo". Dia-count reusa o mesmo caminho de sempre (recarrega a
    // página com state.loadDias novo); "Tudo" reusa o fetch-all em memória
    // que já existia (sem navegar/recarregar a tela inteira).
    async function applyFunilScopeChange(value) {
        if (value === 'all') {
            const listEl = document.getElementById('funil-list-container');
            if (listEl) listEl.innerHTML = `<div class="scope-loading"><span class="dots-spinner"></span> Carregando histórico completo...</div>`;
            try {
                const r = await callAPI('getFunil', { user: state.currentUser, meses: 0 });
                if (r.status === 'success') {
                    state.funil = r.funil || r.data || [];
                    state.funilScope = 'all';
                    saveCache('funil_all', state.funil);
                    funilData = state.funil;
                    wireMultiCheckFilter({ triggerId: 'funil-filter-status-trigger', inputId: 'funil-filter-status', menuId: 'funil-filter-status-menu', options: Array.from(new Set(funilData.map((f) => f.status).filter(Boolean))) });
                    wireMultiCheckFilter({ triggerId: 'funil-filter-cidade-trigger', inputId: 'funil-filter-cidade', menuId: 'funil-filter-cidade-menu', options: Array.from(new Set(funilData.map((f) => f.cidade).filter(Boolean))).sort() });
                    wireMultiCheckFilter({ triggerId: 'funil-filter-foco-trigger', inputId: 'funil-filter-foco', menuId: 'funil-filter-foco-menu', options: Array.from(new Set(funilData.map((f) => f.foco).filter(Boolean))).sort() });
                    wireMultiCheckFilter({ triggerId: 'funil-filter-atuacao-trigger', inputId: 'funil-filter-atuacao', menuId: 'funil-filter-atuacao-menu', options: Array.from(new Set(funilData.map((f) => f.atuacao).filter(Boolean))).sort(), emptyLabel: 'Todas' });
                    wireMultiCheckFilter({ triggerId: 'funil-filter-aplicacao-trigger', inputId: 'funil-filter-aplicacao', menuId: 'funil-filter-aplicacao-menu', options: Array.from(new Set(funilData.map((f) => f.aplicacao).filter(Boolean))).sort(), emptyLabel: 'Todas' });
                    wireMultiCheckFilter({ triggerId: 'funil-filter-motivo-trigger', inputId: 'funil-filter-motivo', menuId: 'funil-filter-motivo-menu', options: Array.from(new Set(funilData.map((f) => f.motivoPerda).filter(Boolean))).sort() });
                    if (isAdmGer) wireMultiCheckFilter({ triggerId: 'funil-filter-vendor-trigger', inputId: 'funil-filter-vendor', menuId: 'funil-filter-vendor-menu', options: Array.from(new Set(funilData.map((f) => f.vendedor).filter(Boolean))).sort() });
                    renderFiltered();
                    updateYearSelect();
                }
            } catch (e) {}
            return;
        }
        const v = parseInt(value, 10);
        if (v > 0) { state.loadDias = v; saveCache('funil', null); navigateTo('funil'); }
    }
    document.getElementById('funil-scope-select')?.addEventListener('change', (e) => applyFunilScopeChange(e.target.value));

    function updateYearSelect() {
        const dates = funilData.map((f) => parseDisplayDate(f.atualizacao) || parseDisplayDate(f.data));
        wireYearSelect('funil-year-select', dates, state.funilYearFilter, (year) => {
            state.funilYearFilter = year;
            renderFiltered();
        });
    }
    updateYearSelect();

    document.getElementById('btn-new-funil')?.addEventListener('click', () => navigateTo('funil-new'));
    document.getElementById('funil-campanha-btn')?.addEventListener('click', async () => {
        const { openSelecionarClientesModal } = await import('./campanhas.js');
        openSelecionarClientesModal('funil', _funilCampanhaList);
    });
    document.getElementById('funil-campanha-combinada-btn')?.addEventListener('click', async () => {
        const { openCampanhaCombinadaModal } = await import('./campanhas.js');
        openCampanhaCombinadaModal();
    });
    document.getElementById('funil-select-toggle')?.addEventListener('click', (e) => {
        selectMode = !selectMode;
        if (!selectMode) selectedIds.clear();
        e.currentTarget.classList.toggle('is-on', selectMode);
        renderFiltered();
    });
    document.getElementById('qe-toggle')?.addEventListener('click', (e) => {
        quickEdit = !quickEdit;
        try { localStorage.setItem('funil_quick_edit', quickEdit ? '1' : '0'); } catch (err) {}
        e.currentTarget.classList.toggle('is-on', quickEdit);
        const goingOn = quickEdit;
        // A linha que acabou de receber foco precisa corresponder ao painel:
        // abre o primeiro card visível ao ativar a edição rápida.
        qeSelectedId = goingOn
            ? (document.querySelector('#funil-list-container .funil-card[data-funil-id]')?.dataset.funilId || null)
            : null;
        // Ao LIGAR: esconde busca/filtros/período (só lista + painel).
        document.getElementById('main-content')?.classList.toggle('qe-focus', goingOn);
        renderFiltered();
        requestAnimationFrame(() => {
            document.getElementById('main-content')?.scrollTo({ top: 0, behavior: 'auto' });
            window.scrollTo({ top: 0, behavior: 'auto' });
        });
    });
    document.getElementById('update-summary-btn')?.addEventListener('click', () => {
        openSummaryModal(() => navigateTo('funil'));
    });

    renderFiltered();

    // Carrega Propostas em 2º plano só pra marcar as oportunidades que já
    // têm proposta (ícone 📄). Re-renderiza a lista quando chegar.
    if (state.canCreateProposalFunil && (!Array.isArray(state.proposals) || !state.proposals.length)) {
        ensurePropostasForDedup().then(() => {
            if (state.currentPage === 'funil') renderFiltered();
        });
    }
}


// Vincular manualmente uma oportunidade do Funil a uma Proposta já
// cadastrada — pra quando o nome do cliente está grafado diferente nas
// duas abas (ex.: "HOSPITAL POTIRENDABA" vs "Hosp. de Potirendaba") e o
// app não consegue casar os dois sozinho. Sem tentar adivinhar: o usuário
// busca e escolhe. Grava o Id dos dois lados (PropostaVinculada no Funil,
// FunilVinculado na Proposta) pra dar pra abrir o vínculo a partir de
// qualquer um dos dois.
function openLinkPropostaModal(f, onLinked) {
    ensurePropostasForDedup().then(() => {
        // Um Funil pode ter várias Propostas vinculadas (mesmo cliente, focos
        // diferentes: limpeza, sabonete, papel...) — só tira da lista quem já
        // está vinculado a ESTE Funil (evita vínculo duplicado/sem efeito).
        const buildItems = () => (state.proposals || [])
            .filter((p) => String(p.funilVinculado || p.FunilVinculado || '') !== String(f.id))
            .map((p) => ({
                id: String(p.id || p.Id || ''),
                cliente: p.cliente || p.Cliente || '-',
                tag: p.foco || p.Foco || '',
                cidade: p.cidade || p.Cidade || '',
                data: p.data || p.Data || '',
                // "Itens da proposta" de verdade fica no Resumo (a mesma lista
                // que aparece expandida no Detalhe) — Produtos é só uma
                // categoria curta ("F&B"), não ajuda a diferenciar propostas.
                hint: String(p.resumo || p.Resumo || '').replace(/\s*\/\s*(?=Item\s+\d)/gi, '\n')
            })).filter((it) => it.id);

        openLinkPickerModal({
            eyebrow: `Funil · ${f.cliente || 'Cliente'}`,
            title: 'Vincular a uma proposta',
            contextText: `Vinculando à oportunidade do Funil de ${f.cliente || 'cliente'}${f.data ? ' · ' + f.data : ''}${f.vendedor ? ' · ' + f.vendedor : ''}${f.cidade ? ' · ' + f.cidade : ''}`,
            searchPlaceholder: 'Buscar por cliente, cidade ou vendedor...',
            confirmLabel: 'Vincular proposta selecionada',
            emptyNoun: 'proposta',
            currentCliente: f.cliente,
            items: buildItems(),
            loadMoreLabel: '🔄 Carregar histórico completo de propostas',
            onLoadMore: async () => { await fetchTudoPropostas(); return buildItems(); },
            onConfirm: async (propostaId) => {
                const r = await callAPI('updateProposal', { id: propostaId, funilVinculado: f.id, user: state.currentUser })
                    .catch((e) => ({ status: 'error', message: e.message }));
                if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível vincular.', true); return; }
                const i = (state.proposals || []).findIndex((x) => String(x.Id || x.id) === String(propostaId));
                if (i >= 0) { state.proposals[i] = { ...state.proposals[i], FunilVinculado: f.id, funilVinculado: f.id }; saveCache('proposals', state.proposals); }
                showToast('Vinculado à proposta.');
                if (onLinked) onLinked(); else renderFunilDetailPage(f.id, true);
            }
        });
    });
}

// Mesma ideia de openLinkPropostaModal acima, só que pra Visita — quem
// guarda o vínculo aqui é a própria Visita (FunilVinculado, ver
// handleLinkVisitaFunil em lib/handlers/visits.js), não o Funil.
function openLinkVisitaModal(f, onLinked) {
    ensureVisitsForDedup().then(() => {
        const buildItems = () => (state.visits || [])
            .filter((v) => String(v.funilVinculado || v.FunilVinculado || '') !== String(f.id))
            .map((v) => ({
                id: String(v.id || v.ID || ''),
                cliente: v.cliente || v.Cliente || '-',
                tag: v.tipoVisita || v['Tipo da Visita'] || '',
                cidade: v.cidade || v.Cidade || '',
                data: v.dataVisita || v['Data da Visita'] || '',
                hint: String(v.observacao || v['Observação'] || '')
            })).filter((it) => it.id);

        openLinkPickerModal({
            eyebrow: `Funil · ${f.cliente || 'Cliente'}`,
            title: 'Vincular a uma visita',
            contextText: `Vinculando à oportunidade do Funil de ${f.cliente || 'cliente'}${f.data ? ' · ' + f.data : ''}${f.vendedor ? ' · ' + f.vendedor : ''}${f.cidade ? ' · ' + f.cidade : ''}`,
            searchPlaceholder: 'Buscar por cliente, cidade ou tipo...',
            confirmLabel: 'Vincular visita selecionada',
            emptyNoun: 'visita',
            currentCliente: f.cliente,
            items: buildItems(),
            multiSelect: true,
            loadMoreLabel: '🔄 Carregar histórico completo de visitas',
            onLoadMore: async () => { await fetchTudoVisitas(); return buildItems(); },
            onConfirm: async (visitaIds) => {
                // Uma de cada vez (não Promise.all) — mesma cautela de sempre
                // com escrita no Sheets, pra não arriscar corrida entre linhas.
                let ok = 0, falhas = 0;
                for (const visitaId of visitaIds) {
                    const r = await callAPI('linkVisitaFunil', { id: visitaId, funilVinculado: f.id, user: state.currentUser })
                        .catch((e) => ({ status: 'error', message: e.message }));
                    if (!r || r.status !== 'success') { falhas++; continue; }
                    ok++;
                    const i = (state.visits || []).findIndex((x) => String(x.ID || x.id) === String(visitaId));
                    if (i >= 0) { state.visits[i] = { ...state.visits[i], FunilVinculado: f.id, funilVinculado: f.id }; }
                }
                if (ok) saveCache('visits_all', state.visits);
                if (ok && !falhas) showToast(ok > 1 ? `${ok} visitas vinculadas.` : 'Vinculado à visita.');
                else if (ok && falhas) showToast(`${ok} vinculada(s), ${falhas} falharam.`, true);
                else showToast('Não foi possível vincular.', true);
                if (onLinked) onLinked(); else renderFunilDetailPage(f.id, true);
            }
        });
    });
}

// Atualização rápida (status + comentários) direto da lista, sem navegar
// pra tela de edição completa — mesmo conceito do quick-update de
// Propostas (proposals.js), com "Comentários" no lugar de "Obs" (o campo
// que já cumpre esse papel no Funil, com o texto de apoio "Observações e
// próximos passos").
function openFunilQuickUpdateModal(f, onUpdated) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card" style="text-align:left">
            <h3 style="margin-top:0">Atualizar — ${escapeHtml(f.cliente || 'Cliente')}</h3>
            <p class="helper-text" style="margin:-0.4rem 0 0.7rem">Data da atualização: <strong>${escapeHtml(formatDateForDisplay(new Date()))}</strong></p>
            <div class="qe-info">
                <div><span>Cidade</span>${escapeHtml(f.cidade || '-')}</div>
                <div><span>Foco</span>${escapeHtml(f.foco || '-')}</div>
                <div><span>Atuação</span>${escapeHtml(f.atuacao || '-')}</div>
                <div><span>Aplicação</span>${escapeHtml(f.aplicacao || '-')}</div>
            </div>
            <div class="form-group full-width">
                <label for="fq-status">Status</label>
                <select id="fq-status">${renderSimpleOptions(['IDENTIFICAR', 'PROPOSTA', 'NEGOCIAR', 'CONCLUIDO', 'PERDIDO', 'RETOMAR'], f.status)}</select>
            </div>
            <div class="form-group full-width" id="fq-motivo-group" style="display:${f.status === 'PERDIDO' ? '' : 'none'}">
                <label for="fq-motivo-perda">Motivo da perda</label>
                <textarea id="fq-motivo-perda" rows="2" placeholder="Ex.: preço, concorrência, sem orçamento...">${escapeHtml(f.motivoPerda || '')}</textarea>
            </div>
            <div class="form-group full-width">
                <label for="fq-comentarios">Comentários</label>
                <textarea id="fq-comentarios" rows="5" placeholder="Observações e próximos passos">${escapeHtml(withDatedNoteHeader(f.comentarios))}</textarea>
            </div>
            <div class="form-actions full-width" style="display:flex;gap:0.5rem;margin-top:0.5rem">
                <button type="button" class="secondary-button" id="fq-cancel">Cancelar</button>
                <button type="button" class="primary-button" id="fq-save">Salvar</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#fq-status').addEventListener('change', (e) => {
        overlay.querySelector('#fq-motivo-group').style.display = e.target.value === 'PERDIDO' ? '' : 'none';
    });
    overlay.querySelector('#fq-cancel').addEventListener('click', close);
    // Cursor logo depois do "DD/MM/AAAA - " pra já sair digitando a anotação.
    const _fqTa = overlay.querySelector('#fq-comentarios');
    setTimeout(() => { _fqTa.focus(); selectNoteHint(_fqTa); }, 30);
    overlay.querySelector('#fq-save').addEventListener('click', async () => {
        const newStatus = overlay.querySelector('#fq-status').value;
        const newComentarios = stripEmptyDatedLine(overlay.querySelector('#fq-comentarios').value);
        const newMotivoPerda = overlay.querySelector('#fq-motivo-perda').value.trim();
        if (newStatus === 'PERDIDO' && !newMotivoPerda) {
            showToast('Informe o motivo da perda.', true);
            return;
        }
        close();
        showToast('Funil atualizado com sucesso.');
        if (onUpdated) onUpdated();
        applyFunilQuickPatch(f, { status: newStatus, comentarios: newComentarios, motivoPerda: newMotivoPerda }, onUpdated);
    });
}

// Update otimista + attemptOrQueue + rollback compartilhado entre o modal de
// atualização rápida e o painel de edição rápida (split view do admin).
function applyFunilQuickPatch(f, patch, onDone) {
    const {
        status, comentarios, motivoPerda, cliente, cidade, vendedor, gerencia, foco, atuacao, aplicacao,
        equipamentos, data, ativo, vlMensal, conclusao, infImportantes, funilDiversey
    } = patch;
    const idx = state.funil.findIndex((item) => String(item.id) === String(f.id));
    const original = idx >= 0 ? { ...state.funil[idx] } : null;
    const nowDisplay = formatDateForDisplay(new Date());
    // Cidade/Vendedor/Foco/Atuação/Aplicação/etc só chegam preenchidos quando
    // o painel tinha os campos (admin) — undefined não sobrescreve o que já
    // tinha.
    const camposLivres = {};
    if (cliente !== undefined) camposLivres.cliente = cliente;
    if (cidade !== undefined) camposLivres.cidade = cidade;
    if (vendedor !== undefined) camposLivres.vendedor = vendedor;
    if (gerencia !== undefined) camposLivres.gerencia = gerencia;
    if (foco !== undefined) camposLivres.foco = foco;
    if (atuacao !== undefined) camposLivres.atuacao = atuacao;
    if (aplicacao !== undefined) camposLivres.aplicacao = aplicacao;
    if (equipamentos !== undefined) camposLivres.equipamentos = equipamentos;
    if (ativo !== undefined) camposLivres.ativo = ativo;
    if (vlMensal !== undefined) camposLivres.vlMensal = vlMensal;
    if (infImportantes !== undefined) camposLivres.infImportantes = infImportantes;
    if (funilDiversey !== undefined) camposLivres.funilDiversey = funilDiversey;
    // "data"/"conclusao" chegam como ISO cru (<input type="date">) — pro
    // servidor vai cru (mesma convenção do form completo), pro estado
    // otimista local vira dd/mm/aaaa (formato usado em toda exibição).
    const serverExtra = {};
    if (data !== undefined) { serverExtra.data = data; camposLivres.data = data ? formatDateFromDisplay(data) : ''; }
    if (conclusao !== undefined) { serverExtra.conclusao = conclusao; camposLivres.conclusao = conclusao ? formatDateFromDisplay(conclusao) : ''; }
    if (idx >= 0) {
        const optimistic = { ...state.funil[idx], status, comentarios, motivoPerda, ...camposLivres, atualizacao: nowDisplay };
        if (funilDiversey !== undefined) optimistic.funilDiversey = funilDiversey === 'Sim' ? 'Sim' : '';
        state.funil[idx] = optimistic;
        saveCache('funil', state.funil);
    }
    if (onDone) onDone();

    return attemptOrQueue('updateFunil', { id: f.id, status, comentarios, motivoPerda, ...camposLivres, ...serverExtra, user: state.currentUser },
        { entity: 'funil', tempId: f.id })
        .then((result) => {
            if (result && result.status === 'success') {
                state.funil = state.funil.map((item) => String(item.id) === String(f.id) ? result.funil : item);
                saveCache('funil', state.funil);
                trackUpdate('funil', { id: f.id, cliente: f.cliente, vendedor: f.vendedor, gerencia: f.gerencia, status });
            } else if (result && result.status === 'queued') {
                if (idx >= 0) { state.funil[idx] = { ...state.funil[idx], _pending: true }; saveCache('funil', state.funil); }
                showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                trackUpdate('funil', { id: f.id, cliente: f.cliente, vendedor: f.vendedor, gerencia: f.gerencia, status });
            } else {
                if (idx >= 0 && original) { state.funil[idx] = original; saveCache('funil', state.funil); }
                showToast((result && result.message) || 'Erro ao salvar. Tente novamente.', true);
            }
            if (onDone) onDone();
            return result;
        })
        .catch(() => {
            if (idx >= 0 && original) { state.funil[idx] = original; saveCache('funil', state.funil); }
            showToast('Erro ao salvar. Tente novamente.', true);
            if (onDone) onDone();
        });
}


// Dropdown de status direto no pill do card (mesmo padrão de
// openInlineStatusEditor em proposals.js) — mais rápido que abrir o modal
// de atualização rápida quando só o status precisa mudar.
function openFunilInlineStatusEditor(pill, funilId, currentStatus) {
    document.querySelector('.inline-status-editor')?.remove();
    const statuses = ['IDENTIFICAR', 'PROPOSTA', 'NEGOCIAR', 'CONCLUIDO', 'PERDIDO', 'RETOMAR'];
    const editor = document.createElement('div');
    editor.className = 'inline-status-editor';
    editor.innerHTML = statuses.map((s) =>
        `<button type="button" class="inline-status-opt${s === currentStatus ? ' active' : ''}" data-s="${escapeHtml(s)}">${escapeHtml(s)}</button>`
    ).join('');
    const rect = pill.getBoundingClientRect();
    editor.style.cssText = `position:fixed;top:${Math.round(rect.bottom + 4)}px;left:${Math.round(rect.left)}px;z-index:1000`;
    document.body.appendChild(editor);
    const close = () => editor.remove();
    editor.addEventListener('click', (e) => e.stopPropagation());
    editor.querySelectorAll('[data-s]').forEach((opt) => {
        opt.addEventListener('click', () => {
            const newStatus = opt.dataset.s;
            close();
            if (newStatus === currentStatus) return;
            let motivoPerda;
            if (newStatus === 'PERDIDO') {
                motivoPerda = (prompt('Motivo da perda:') || '').trim();
                if (!motivoPerda) return;
            }
            const idx = state.funil.findIndex((item) => String(item.id) === String(funilId));
            const original = idx >= 0 ? { ...state.funil[idx] } : null;
            if (newStatus === 'CONCLUIDO') comemorarGanhamos(titleCase(String((original && original.cliente) || '')), 'Oportunidade concluída!');
            const nowDisplay = formatDateForDisplay(new Date());
            if (idx >= 0) {
                state.funil[idx] = { ...state.funil[idx], status: newStatus, atualizacao: nowDisplay, ...(motivoPerda ? { motivoPerda } : {}) };
                saveCache('funil', state.funil);
            }
            pill.textContent = newStatus;
            pill.className = `status-pill funil-status-${newStatus.toLowerCase()} status-pill-editable`;
            pill.dataset.currentStatus = newStatus;
            showToast('Status atualizado.');
            attemptOrQueue('updateFunil', { id: funilId, status: newStatus, ...(motivoPerda ? { motivoPerda } : {}), user: state.currentUser },
                { entity: 'funil', tempId: String(funilId) })
                .then((result) => {
                    const clienteNome = original ? (original.cliente || '') : '';
                    const vendedorNome = original ? (original.vendedor || '') : '';
                    const gerenciaNome = original ? (original.gerencia || '') : '';
                    if (result && result.status === 'queued') {
                        if (idx >= 0) { state.funil[idx] = { ...state.funil[idx], _pending: true }; saveCache('funil', state.funil); }
                        showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                        trackUpdate('funil', { id: funilId, cliente: clienteNome, vendedor: vendedorNome, gerencia: gerenciaNome, status: newStatus });
                    } else if (!result || result.status !== 'success') {
                        if (idx >= 0 && original) { state.funil[idx] = original; saveCache('funil', state.funil); }
                        showToast((result && result.message) || 'Erro ao atualizar status.', true);
                    } else {
                        trackUpdate('funil', { id: funilId, cliente: clienteNome, vendedor: vendedorNome, gerencia: gerenciaNome, status: newStatus });
                    }
                })
                .catch(() => {
                    if (idx >= 0 && original) { state.funil[idx] = original; saveCache('funil', state.funil); }
                    showToast('Erro ao atualizar status.', true);
                });
        });
    });
    setTimeout(() => document.addEventListener('click', close, { once: true }), 0);
}



// Quantos cartões a lista do Funil desenha por vez ("Carregar mais"),
// mesmo número da lista de Visitas.
const FUNIL_PAGE_SIZE = 50;

export async function renderFunilPage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('funil');
    ensureStyles('visits'); // cartão de filtros compacto (vf2-*)
    // Edição rápida sempre começa desligada — o usuário liga clicando.
    try { localStorage.removeItem('funil_quick_edit'); } catch (e) {}
    document.getElementById('main-content')?.classList.remove('qe-focus');
    const mainContent = document.getElementById('main-content');
    const loadAll = state.navLoadAll === 'funil';
    state.navLoadAll = null;
    const cachedAll  = loadCache('funil_all');
    const cached3m   = loadCache('funil');
    // Padrão: janela de 90 dias (state.loadDias). O histórico completo só
    // quando a pessoa pede ("Ver tudo"/"Tudo" no filtro) — antes, se o cache
    // completo existisse de alguma visita anterior, a tela abria em "Tudo".
    const cachedFunil = loadAll ? cachedAll : (cached3m && Array.isArray(cached3m) && cached3m.length > 0 ? cached3m : null);
    if (cachedFunil) {
        state.funilScope = loadAll ? 'all' : '3m';
        state.funil = cachedFunil;
        fillFunilContent(mainContent, state.funil);
        atualizarContadorFunil();
        addScrollTop();

        initSearchBarAutoHide();
        initPullToRefresh(async () => {
            const r = await getFunil(state.funilScope === 'all' ? 0 : undefined);
            if (r.status === 'success' && state.currentPage === 'funil') {
                state.funil = r.funil || [];
                const el = document.getElementById('main-content');
                if (el) { fillFunilContent(el, state.funil); }
            }
        });
        // Não usar getFunil(3): sem 'since' válido (expira em 24h) o merge não
        // roda e a lista era trocada por só os últimos 3 dias. Recarrega a
        // janela cheia; com 'since' o backend já devolve só o delta.
        getFunil(loadAll ? 0 : undefined);
        return;
    }
    mainContent.innerHTML = loadingState('📊', 'Carregando o funil de vendas...');

    const result = await getFunil(loadAll ? 0 : undefined);
    if (!_navOk()) return;
    state.funilScope = result.scope || 'all';
    if (result.status !== 'success') {
        mainContent.innerHTML = `
            <div class="page-header"><div><h2>Funil de Vendas</h2></div></div>
            <div class="empty-state">
                <span class="empty-state-icon">⚠️</span>
                <p>${escapeHtml(result.message || 'Erro ao carregar o funil.')}</p>
                <button type="button" class="primary-btn" id="funil-retry">Tentar novamente</button>
            </div>`;
        document.getElementById('funil-retry')?.addEventListener('click', () => {
            saveCache('funil', null);
            state.funil = [];
            navigateTo('funil');
        });
        return;
    }
    state.funil = result.funil || [];
    fillFunilContent(mainContent, state.funil);
    atualizarContadorFunil();
    addScrollTop();

    initSearchBarAutoHide();
    initPullToRefresh(async () => {
            const r = await getFunil(state.funilScope === 'all' ? 0 : undefined);
            if (r.status === 'success' && state.currentPage === 'funil') {
                state.funil = r.funil || [];
                const el = document.getElementById('main-content');
                if (el) { fillFunilContent(el, state.funil); }
            }
        });
}


export async function renderFunilCreatePage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('funil');
    const mainContent = document.getElementById('main-content');
    if (!state.formData) {
        mainContent.innerHTML = `
            <div class="page-header compact-header">
                <button type="button" class="mini-button" id="back-funil-overlay">Voltar</button>
                <h2>Novo Funil</h2>
                <span></span>
            </div>
            <div class="card form-card" style="position:relative;min-height:200px;">
                <div class="form-loading-overlay">
                    <div class="form-loading-spinner"></div>
                    <span>Carregando formulario...</span>
                </div>
            </div>
        `;
        document.getElementById('back-funil-overlay')?.addEventListener('click', () => navigateTo('funil'));
    }

    const fdResult = await ensureFormData();
    if (!_navOk()) return;
    const cidades = (fdResult.data && fdResult.data.cidades) || [];
    const potenciais = (fdResult.data && fdResult.data.potenciaisCliente) || [];
    const areas = (fdResult.data && fdResult.data.areasAtuacao) || [];
    const clientes = (fdResult.data && fdResult.data.clientes) || [];
    const aplicacoes = (fdResult.data && fdResult.data.aplicacoes) || [];
    const equipamentosList = (fdResult.data && fdResult.data.equipamentos) || [];
    const vendedoresList = (fdResult.data && fdResult.data.vendedores) || [];
    const isAdminUser = String(state.currentUser.profile || '').trim().toLowerCase() === 'admin';
    const NAO_NOTIFICAR = 'Não notificar';
    const notifyOptions = [NAO_NOTIFICAR, ...resolveNotifyOptions(vendedoresList, state.currentUser)];
    const temNotifyReal = notifyOptions.length > 1;

    // Conclusão nasce com +30 dias da data de hoje (usuário pode mudar) —
    // igual ao que já fazíamos pra Data Limite das Propostas.
    const conclusaoPadrao = new Date();
    conclusaoPadrao.setDate(conclusaoPadrao.getDate() + 30);
    const conclusaoPadraoInput = formatDateForInput(conclusaoPadrao);

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-funil-create">Voltar</button>
            <h2>Novo Funil</h2>
            <span></span>
        </div>
        <form id="funil-create-form" class="card form-card form-layout form-layout-stack">
            <div class="form-group full-width">
                <label for="fc-cliente">Cliente *</label>
                <div class="searchable-select">
                    <input type="text" id="fc-cliente" placeholder="Busque ou digite o cliente" autocomplete="off" required>
                    <div class="searchable-select-menu" id="fc-cliente-menu"></div>
                </div>
            </div>
            ${isAdminUser ? `
            <div class="form-group">
                <label for="fc-vendedor">Vendedor (Admin pode registrar por outro)</label>
                <select id="fc-vendedor">
                    <option value="">${escapeHtml(state.currentUser.name || '')} (eu)</option>
                    ${vendedoresList.map((v) => `<option value="${escapeHtml(v.nome)}">${escapeHtml(v.nome)}</option>`).join('')}
                </select>
            </div>` : ''}
            <div class="form-group">
                <label for="fc-cidade">Cidade</label>
                <div class="searchable-select">
                    <input type="text" id="fc-cidade" placeholder="Pesquise a cidade" autocomplete="off">
                    <div class="searchable-select-menu" id="fc-cidade-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="fc-foco">Foco</label>
                <div class="searchable-select">
                    <input type="text" id="fc-foco" placeholder="Pesquise o potencial" autocomplete="off">
                    <div class="searchable-select-menu" id="fc-foco-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="fc-atuacao">Área de Atuação</label>
                <div class="searchable-select">
                    <input type="text" id="fc-atuacao" placeholder="Pesquise a area" autocomplete="off">
                    <div class="searchable-select-menu" id="fc-atuacao-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="fc-aplicacao">Aplicação</label>
                <div class="searchable-select">
                    <input type="text" id="fc-aplicacao" placeholder="Pesquise a aplicacao" autocomplete="off">
                    <div class="searchable-select-menu" id="fc-aplicacao-menu"></div>
                </div>
            </div>
            <div class="form-group full-width">
                <label for="fc-equipamentos">Equipamentos</label>
                <div class="searchable-select">
                    <input type="text" id="fc-equipamentos" placeholder="Pesquise o equipamento" autocomplete="off">
                    <div class="searchable-select-menu" id="fc-equipamentos-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="fc-status">Status</label>
                <select id="fc-status">
                    ${renderSimpleOptions(['IDENTIFICAR', 'PROPOSTA', 'NEGOCIAR', 'CONCLUIDO', 'PERDIDO', 'RETOMAR'], 'IDENTIFICAR')}
                </select>
            </div>
            <div class="form-group">
                <label for="fc-vl-mensal">Valor Mensal (R$)</label>
                <input type="text" id="fc-vl-mensal" placeholder="0,00">
            </div>
            <div class="form-group">
                <label for="fc-conclusao">Conclusão (data)</label>
                <input type="date" id="fc-conclusao" value="${conclusaoPadraoInput}">
            </div>
            <div class="form-group full-width">
                <label for="fc-diversey" class="qe-diversey-check" style="display:flex;align-items:center;gap:0.5rem;font-weight:600;cursor:pointer">
                    <input type="checkbox" id="fc-diversey" style="width:auto;accent-color:var(--primary)">
                    ⭐ Funil Diversey <span class="helper-text" style="font-weight:400">(acompanhar de perto)</span>
                </label>
            </div>
            <div class="form-group full-width">
                <label for="fc-inf">Informações Importantes</label>
                <input type="text" id="fc-inf" placeholder="Informações relevantes">
            </div>
            <div class="form-group full-width">
                <label for="fc-comentarios">Comentários</label>
                <textarea id="fc-comentarios" rows="4" placeholder="Observações e próximos passos">${escapeHtml(withDatedNoteHeader(''))}</textarea>
            </div>
            ${temNotifyReal ? multiCheckFilterFieldHtml('Notificar outros usuários *', 'fc-notificar') : ''}
            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="cancel-funil-create">Cancelar</button>
                <button type="submit" id="save-funil-create">Salvar Funil</button>
            </div>
        </form>
    `;

    if (temNotifyReal) {
        wireMultiCheckFilter({
            triggerId: 'fc-notificar-trigger', inputId: 'fc-notificar', menuId: 'fc-notificar-menu',
            options: notifyOptions, emptyLabel: 'Escolha...', exclusiveValue: NAO_NOTIFICAR
        });
    }

    initializeSearchableInput({
        input: document.getElementById('fc-cidade'),
        menu: document.getElementById('fc-cidade-menu'),
        items: cidades, allowFreeText: true
    });
    initializeSearchableInput({
        input: document.getElementById('fc-foco'),
        menu: document.getElementById('fc-foco-menu'),
        items: potenciais, allowFreeText: true
    });
    initializeSearchableInput({
        input: document.getElementById('fc-atuacao'),
        menu: document.getElementById('fc-atuacao-menu'),
        items: areas, allowFreeText: true
    });
    initializeSearchableInput({
        input: document.getElementById('fc-aplicacao'),
        menu: document.getElementById('fc-aplicacao-menu'),
        items: aplicacoes, allowFreeText: true
    });
    initializeSearchableInput({
        input: document.getElementById('fc-equipamentos'),
        menu: document.getElementById('fc-equipamentos-menu'),
        items: equipamentosList, allowFreeText: true
    });
    // Escolher um cliente já cadastrado preenche cidade, foco e área de
    // atuação sozinho — allowFreeText porque o funil também nasce de
    // prospecção que ainda não tem cadastro.
    initializeSearchableInput({
        input: document.getElementById('fc-cliente'),
        menu: document.getElementById('fc-cliente-menu'),
        items: clientes.map((c) => clienteSearchItem(c)),
        allowFreeText: true,
        onSelect: (value) => {
            const match = findClienteByNome(clientes, value);
            if (!match) return;
            if (match.cidade) document.getElementById('fc-cidade').value = match.cidade;
            if (match.potencialCliente) document.getElementById('fc-foco').value = match.potencialCliente;
            if (match.areaAtuacao) document.getElementById('fc-atuacao').value = match.areaAtuacao;
        }
    });

    // Comentários já abre com "dd/mm/aaaa - " (igual à edição rápida) — só
    // posiciona o cursor depois do cabeçalho pra quando o campo ganhar foco.
    {
        const fcComentarios = document.getElementById('fc-comentarios');
        selectNoteHint(fcComentarios);
    }

    // Prefill vindo do "Adicionar ao Funil?" depois de salvar uma Visita, ou
    // do ícone 📊 numa visita já existente (Visitas/Agenda).
    if (state.funilPrefill) {
        const pf = state.funilPrefill;
        state.funilPrefill = null;
        if (pf.cliente) document.getElementById('fc-cliente').value = pf.cliente;
        if (pf.cidade) document.getElementById('fc-cidade').value = pf.cidade;
        if (pf.foco) document.getElementById('fc-foco').value = pf.foco;
        if (pf.atuacao) document.getElementById('fc-atuacao').value = pf.atuacao;
        // Admin adicionando ao Funil a partir da visita de outra pessoa —
        // já deixa o vendedor certo selecionado, em vez de nascer em nome
        // de quem clicou e exigir que o admin lembre de trocar na mão.
        const fcVendedorEl = document.getElementById('fc-vendedor');
        if (pf.vendedor && fcVendedorEl && Array.from(fcVendedorEl.options).some((o) => o.value === pf.vendedor)) {
            fcVendedorEl.value = pf.vendedor;
        }
    }

    // "Adicionar ao Funil" clicado num card (Agenda, Visitas, Propostas) fica
    // de onde veio, pra Voltar/Cancelar/Salvar reabrirem o mesmo lugar em vez
    // de sempre cair na lista do Funil.
    const goBackFromFunilCreate = () => {
        const returnTo = state.funilCreateReturnTo;
        state.funilCreateReturnTo = null;
        if (returnTo) { navigateTo(returnTo.page, returnTo.options); } else { navigateTo('funil'); }
    };
    document.getElementById('back-funil-create').addEventListener('click', goBackFromFunilCreate);
    document.getElementById('cancel-funil-create').addEventListener('click', goBackFromFunilCreate);

    preventEnterSubmit(document.getElementById('funil-create-form'));
    wireCurrencyInput(document.getElementById('fc-vl-mensal'));
    document.getElementById('funil-create-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const notificarVal = document.getElementById('fc-notificar')?.value || '';
        if (temNotifyReal && !notificarVal) { showToast('Escolha quem notificar (ou "Não notificar").', true); return; }
        const btn = document.getElementById('save-funil-create');
        setSaving(true, btn, 'Salvando...');

        const conclusaoValue = document.getElementById('fc-conclusao').value;
        const vendedorEscolhido = document.getElementById('fc-vendedor') ? document.getElementById('fc-vendedor').value.trim() : '';
        const funilPayload = {
            cliente:        document.getElementById('fc-cliente').value.trim(),
            vendedor:       vendedorEscolhido || state.currentUser.name,
            cidade:         document.getElementById('fc-cidade').value.trim(),
            foco:           document.getElementById('fc-foco').value.trim(),
            atuacao:        document.getElementById('fc-atuacao').value.trim(),
            aplicacao:      document.getElementById('fc-aplicacao').value.trim(),
            equipamentos:   document.getElementById('fc-equipamentos').value.trim(),
            status:         document.getElementById('fc-status').value,
            vlMensal:       document.getElementById('fc-vl-mensal').value.trim(),
            conclusao:      conclusaoValue ? formatDateFromDisplay(conclusaoValue) : '',
            infImportantes: document.getElementById('fc-inf').value.trim(),
            comentarios:    stripEmptyDatedLine(document.getElementById('fc-comentarios').value),
            funilDiversey:  document.getElementById('fc-diversey').checked ? 'Sim' : 'Nao',
        };

        const tempFCId = 'temp_' + Date.now();
        const nowFCDisplay = formatDateForDisplay(new Date());
        const optimisticFunil = {
            id: tempFCId, data: nowFCDisplay, atualizacao: nowFCDisplay, ativo: 'Sim',
            vendedor: state.currentUser.name, gerencia: state.currentUser.gerencia,
            ...funilPayload
        };
        state.funil = [optimisticFunil, ...listaEmMemoria('funil', 'funil')];
        saveCache('funil', state.funil);

        showToast('Funil criado com sucesso.');
        goBackFromFunilCreate();

        // conclusao vai como ISO cru (igual todo outro campo de data com
        // <input type="date">) — o servidor que converte pro formato de
        // exibição, via formatDateFromInput. funilPayload.conclusao continua
        // em dd/mm/aaaa só pro objeto otimista local.
        attemptOrQueue('createFunil', { ...funilPayload, conclusao: conclusaoValue, user: state.currentUser }, { entity: 'funil', tempId: tempFCId })
            .then(result => {
                if (result && result.status === 'success') {
                    const real = result.funil || optimisticFunil;
                    state.funil = state.funil.map(f => f.id === tempFCId ? real : f);
                    saveCache('funil', state.funil);
                    const notificarSelecionados = notificarVal.split(',').filter((v) => v && v !== NAO_NOTIFICAR);
                    if (notificarSelecionados.length) {
                        callAPI('notifyRegistroCriado', {
                            destinatarios: notificarSelecionados, tipo: 'funil',
                            cliente: funilPayload.cliente, detalhe: funilPayload.foco, user: state.currentUser
                        }).catch(() => {});
                    }
                } else if (result && result.status === 'queued') {
                    state.funil = state.funil.map(f => f.id === tempFCId ? { ...optimisticFunil, _pending: true } : f);
                    saveCache('funil', state.funil);
                    showToast('Sem conexão — o registro foi salvo no aparelho e será enviado quando a conexão voltar.');
                } else {
                    state.funil = state.funil.filter(f => f.id !== tempFCId);
                    saveCache('funil', state.funil);
                    showToast((result && result.message) || 'Erro ao criar funil.', true);
                }
            })
            .catch(() => {
                state.funil = state.funil.filter(f => f.id !== tempFCId);
                saveCache('funil', state.funil);
                showToast('Erro ao criar funil.', true);
            });
    });
}


export async function renderFunilDetailPage(id, _revalidated) {
    const _navOk = navegacaoAtiva();
    ensureStyles('funil');
    ensureStyles('visits'); // menu ⋯ (ag-more-wrap) dos detalhes
    if (state.agendaReturnTo) {
        _funilDetailAgendaReturn = { id: String(id), ...state.agendaReturnTo };
        state.agendaReturnTo = null;
    } else if (_funilDetailAgendaReturn && String(_funilDetailAgendaReturn.id) !== String(id)) {
        _funilDetailAgendaReturn = null;
    }
    const mainContent = document.getElementById('main-content');
    // A lista deixa um botão de "voltar ao topo" pra trás (só o próprio
    // addScrollTop remove o anterior, e essa página não chama de novo).
    document.getElementById('page-scroll-top')?.remove();
    const existing = state.funil.find((f) => String(f.id) === String(id));
    if (!existing) {
        mainContent.innerHTML = skeletonDetail(12);
    }

    const result = existing
        ? { status: 'success', funil: existing }
        : await getFunilById(id);
    if (!_navOk()) return;

    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Registro não encontrado.')}</p>`;
        return;
    }

    const f = result.funil;
    state.currentFunil = f;
    // Uma oportunidade pode ter várias Propostas (ou Visitas) vinculadas
    // (mesmo cliente, focos diferentes: limpeza, sabonete, papel...) — quem
    // guarda o vínculo é a própria Proposta/Visita (funilVinculado); aqui só
    // filtra quem aponta pra cá.
    await ensurePropostasForDedup();
    if (!_navOk()) return;
    await ensureVisitsForDedup();
    if (!_navOk()) return;
    const propostasLinkadas = (state.proposals || [])
        .filter((p) => String(p.funilVinculado || p.FunilVinculado || '') === String(f.id))
        .map((p) => normalizeProposal(p));
    const visitasLinkadas = (state.visits || [])
        .filter((v) => String(v.funilVinculado || v.FunilVinculado || '') === String(f.id))
        .map((v) => normalizeVisit(v))
        .sort((a, b) => (parseDisplayDate(b.dataVisita) || 0) - (parseDisplayDate(a.dataVisita) || 0));

    // Veio do cache local? Revalida na planilha em 2º plano (uma vez) — o
    // sync incremental não traz edições feitas direto no Google Sheets, e
    // era isso que deixava campos como "Comentários" desatualizados aqui.
    if (existing && !_revalidated) {
        callAPI('getFunilById', { id, user: state.currentUser }).then((fresh) => {
            if (!fresh || fresh.status !== 'success' || !fresh.funil) return;
            // _navOk: a pessoa pode ter ido pra OUTRA oportunidade (Anterior/
            // Próxima) antes da resposta chegar — não redesenha a antiga.
            if (state.currentPage !== 'funil-detail' || !_navOk()) return;
            if (JSON.stringify(fresh.funil) === JSON.stringify(f)) return;
            const i = (state.funil || []).findIndex((x) => String(x.id) === String(id));
            if (i >= 0) { state.funil[i] = fresh.funil; saveCache('funil', state.funil); }
            renderFunilDetailPage(id, true);
        }).catch(() => {});
    }

    // Anterior/Próxima seguem a ordem da última lista renderizada
    // (state.funilNavOrder) — só aparece quando esta oportunidade faz parte
    // dela (senão não haveria "vizinhos" coerentes pra mostrar).
    const navOrder = state.funilNavOrder || [];
    const navIdx = navOrder.findIndex((navId) => String(navId) === String(f.id));
    const navPrevId = navIdx > 0 ? navOrder[navIdx - 1] : null;
    const navNextId = navIdx >= 0 && navIdx < navOrder.length - 1 ? navOrder[navIdx + 1] : null;
    const showNav = navIdx >= 0 && navOrder.length > 1;

    const STATUS_FUNIL = ['IDENTIFICAR', 'PROPOSTA', 'NEGOCIAR', 'CONCLUIDO', 'PERDIDO', 'RETOMAR'];
    const statusAtual = String(f.status || '').trim();
    const statusUp = statusAtual.toUpperCase();
    const opcoesStatus = (STATUS_FUNIL.includes(statusUp) ? STATUS_FUNIL : [statusAtual, ...STATUS_FUNIL].filter(Boolean))
        .map((st) => `<option value="${escapeHtml(st)}"${st.toUpperCase() === statusUp ? ' selected' : ''}>${escapeHtml(st)}</option>`).join('');
    const statusSelect = `<select id="dl-status-funil" class="status-pill funil-status-${escapeHtml(statusUp.toLowerCase())} dl-status-select" aria-label="Status da oportunidade (toque para trocar)" title="Trocar status">${statusAtual ? '' : '<option value="" selected disabled>Sem status</option>'}${opcoesStatus}</select>`;
    const fechada = statusUp === 'CONCLUIDO' || statusUp === 'PERDIDO';
    const prazo = !fechada && f.conclusao ? prazoRelativo(f.conclusao, { futuro: 'conclui', passado: 'conclusão venceu' }) : null;
    const vl = parseCurrencyBR(String(f.vlMensal || ''));
    const valorTxt = Number.isFinite(vl) && vl > 0 ? `${formatCurrency(vl)}/mês` : null;
    const camposFunil = [
        ['Ativo', f.ativo, 'activity'],
        ['Foco', f.foco, 'target'],
        ['Área de Atuação', f.atuacao, 'factory'],
        ['Aplicação', f.aplicacao, 'flask'],
        ['Equipamentos', f.equipamentos, 'box'],
        ['Gerência', f.gerencia, 'building'],
        ['Valor Mensal', valorTxt ? formatCurrency(vl) : '', 'coin'],
        ['Conclusão', f.conclusao, 'calendar'],
        ['Última Atualização', f.atualizacao, 'clock'],
        ['Informações Importantes', f.infImportantes, 'bulb'],
        ['Comentários', f.comentarios, 'note'],
        ['Funil Diversey', f.funilDiversey === 'Sim' ? '⭐ Sim — acompanhar de perto' : '', 'star'],
        ...(statusUp === 'PERDIDO' ? [['Motivo da Perda', f.motivoPerda, 'xCircle']] : [])
    ];
    const proximoDoFunil = (ags) => proximoPassoHtml(proximoRetorno(ags, { cliente: f.cliente, funilId: f.id }));
    const eventosFunil = (ags) => [
        { data: f.data, titulo: 'Oportunidade criada', detalhe: [f.foco, f.aplicacao].filter(Boolean).join(' · '), quem: f.vendedor, tipo: 'criacao', ordem: 9 },
        eventoUltimaAlteracao(f.syncTimestamp, f.atualizacao, `Última atualização${statusAtual ? ' · status atual: ' + statusAtual : ''}`),
        ...entradasDatadas(f.comentarios).map((e) => ({ data: e.data, titulo: 'Comentário registrado', detalhe: e.texto, tipo: 'nota' })),
        ...propostasLinkadas.map((p) => ({ data: p.data, hora: p.hora, titulo: `Proposta vinculada${p.foco ? ' · ' + p.foco : ''}`, detalhe: p.status ? `Status: ${p.status}` : '', quem: p.vendedor, tipo: 'vinculo' })),
        ...visitasLinkadas.map((v) => ({ data: v.dataVisita, hora: v.horario, titulo: `Visita vinculada${v.tipoVisita ? ' · ' + v.tipoVisita : ''}`, quem: v.vendedorGerente, tipo: 'vinculo' })),
        ...eventosDeAgendamentos(agendamentosDoCliente(ags, { cliente: f.cliente, funilId: f.id }))
    ].filter(Boolean);
    const rodapeTl = '<p class="dl-tl-nota-rodape">Mudanças de status não ficam registradas com data; aparecem só a data da última atualização e os comentários.</p>';
    const vinculoMenu = vincularMenuHtml([
        { id: 'dl-vinc-proposta', label: '📄 Vincular a uma Proposta', desabilitado: !podeVerTela('proposals') },
        { id: 'dl-vinc-visita', label: '📋 Vincular a uma Visita', desabilitado: !podeVerTela('visits') }
    ]);
    const agsIniciais = state.agendamentos || [];

    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Funil', page: 'funil' }, { label: f.cliente || 'Oportunidade' }])}
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-funil">Voltar</button>
            ${showNav ? `
            <div class="detail-nav-group">
                <button type="button" class="mini-button mini-button-icon" id="funil-nav-prev" title="Oportunidade anterior" aria-label="Oportunidade anterior" ${!navPrevId ? 'disabled' : ''}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="15,18 9,12 15,6"/></svg>
                </button>
                <span class="detail-nav-count">${navIdx + 1}/${navOrder.length}</span>
                <button type="button" class="mini-button mini-button-icon" id="funil-nav-next" title="Próxima oportunidade" aria-label="Próxima oportunidade" ${!navNextId ? 'disabled' : ''}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="9,18 15,12 9,6"/></svg>
                </button>
            </div>` : ''}
            <h2>Funil de Vendas</h2>
        </div>
        ${resumoHtml({
            tipo: 'Oportunidade · Funil',
            cliente: f.cliente,
            statusHtml: statusSelect,
            data: f.data, hora: '',
            cidade: f.cidade, vendedor: f.vendedor,
            prazo,
            valor: valorTxt,
            selos: [
                f.foco ? `<span class="dl-selo">${escapeHtml(f.foco)}</span>` : '',
                f.funilDiversey === 'Sim' ? '<span class="dl-selo">⭐ Funil Diversey</span>' : '',
                String(f.ativo || '').toLowerCase().startsWith('n') ? '<span class="dl-selo">Inativa</span>' : ''
            ].filter(Boolean),
            proximoHtml: proximoDoFunil(agsIniciais),
            acoesHtml: acoesHtml([
                { id: 'edit-funil', label: 'Editar', icone: actionIcon('edit', 15) },
                { id: 'funil-agendar', label: 'Agendar retorno', icone: fieldIconSvg('calendar') },
                { html: vinculoMenu },
                { id: 'share-funil-whatsapp', label: 'WhatsApp', icone: '💬', cls: 'mini-button-whatsapp' },
                f.cliente ? { id: 'funil-c360', label: 'Cliente 360°', icone: actionIcon('user', 15), title: 'Ver histórico completo do cliente' } : null,
                state.canCreateProposalFunil ? { id: 'duplicate-funil', label: 'Duplicar', icone: actionIcon('copy', 15), title: 'Criar uma cópia desta oportunidade — útil pra mesmo cliente, outra aplicação' } : null
            ], [
                { id: 'toggle-funil-diversey', label: f.funilDiversey === 'Sim' ? '⭐ Desmarcar Funil Diversey' : '⭐ Marcar Funil Diversey' },
                state.canDelete ? { id: 'delete-funil', label: '🗑️ Excluir oportunidade', perigo: true } : null
            ])
        })}
        <div class="card detail-card">
            ${linhasHtml(camposFunil)}
            ${maisDetalhesHtml({ id: f.id, campos: camposFunil.filter(([r]) => r !== 'Funil Diversey'), extrasHtml: f.funilDiversey === 'Sim' ? '' : '<p class="dl-vazios"><b>Funil Diversey:</b> Não</p>' })}
        </div>
        ${secaoHtml('Vínculos', `
        <div class="card detail-card funil-link-card">
            <div class="funil-readonly-row">
                <span>Propostas vinculadas${propostasLinkadas.length ? ` (${propostasLinkadas.length})` : ''}</span>
                <button type="button" class="mini-button" id="vincular-proposta">🔗 Vincular a uma Proposta</button>
            </div>
            ${propostasLinkadas.length ? propostasLinkadas.map((p) => `
                <div class="funil-linked-proposta-row" data-proposta-id="${escapeHtml(p.id)}">
                    <div class="funil-linked-proposta-main">
                        <button type="button" class="section-link-button funil-linked-proposta-open" data-proposta-id="${escapeHtml(p.id)}">${escapeHtml(p.foco || 'Proposta')} · ${escapeHtml(p.vendedor || '-')} · ${escapeHtml(p.status || '-')}</button>
                        <button type="button" class="mini-button mini-button-danger funil-linked-proposta-unlink" data-proposta-id="${escapeHtml(p.id)}">Desvincular</button>
                    </div>
                    ${p.obs ? `<p class="funil-linked-proposta-obs">${escapeHtml(p.obs)}</p>` : ''}
                </div>
            `).join('') : `<p class="helper-text" style="margin:0.5rem 0 0;text-align:left">Nenhuma proposta vinculada ainda.</p>`}
        </div>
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
        `, { contagem: propostasLinkadas.length + visitasLinkadas.length })}
        <div id="dl-anexos">${secaoHtml('Anexos', '<div class="dl-loading"><span class="dots-spinner"></span> Carregando...</div>', { aberta: false })}</div>
        <div id="dl-timeline">${secaoHtml('Linha do tempo', timelineHtml(eventosFunil(agsIniciais)) + rodapeTl, { aberta: false })}</div>
    `;

    const redesenharRetorno = (ags) => {
        const box = mainContent.querySelector('[data-dl-proximo]');
        if (box) { box.innerHTML = proximoDoFunil(ags); box.querySelectorAll('[data-dl-agendar]').forEach((b) => b.addEventListener('click', agendarRetorno)); }
        const tl = document.getElementById('dl-timeline');
        if (tl) { const aberto = tl.querySelector('details')?.open; tl.innerHTML = secaoHtml('Linha do tempo', timelineHtml(eventosFunil(ags)) + rodapeTl, { aberta: !!aberto }); ligarTimeline(tl); }
    };
    // Mesmo modal/salvamento do "Agendar retorno" do formulário do Funil.
    function agendarRetorno() {
        abrirAgendarRetorno({ cliente: f.cliente, cidade: f.cidade, vendedor: f.vendedor, funilOrigemId: f.id }, () => redesenharRetorno(state.agendamentos));
    }
    carregarAgendamentos((ags) => { if (state.currentPage === 'funil-detail' && String(state.currentFunil?.id) === String(f.id)) redesenharRetorno(ags); });
    ligarMenus(mainContent);
    ligarComuns(mainContent, { navigateTo, agendar: agendarRetorno });
    document.getElementById('funil-agendar')?.addEventListener('click', agendarRetorno);
    document.getElementById('dl-vinc-proposta')?.addEventListener('click', () => openLinkPropostaModal(f, () => renderFunilDetailPage(f.id, true)));
    document.getElementById('dl-vinc-visita')?.addEventListener('click', () => openLinkVisitaModal(f, () => renderFunilDetailPage(f.id, true)));

    // Trocar status no detalhe — mesma lista e mesmo salvamento da edição
    // rápida (applyFunilQuickPatch). Perdido pede o motivo (regra que já
    // existia) e Concluído pede confirmação; o resto troca direto.
    const sel = document.getElementById('dl-status-funil');
    sel?.addEventListener('change', async () => {
        const novo = sel.value;
        if (!novo || novo.toUpperCase() === statusUp) return;
        let motivoPerda = f.motivoPerda || '';
        if (novo === 'PERDIDO') {
            const r = await confirmar({ titulo: 'Marcar como Perdido?', texto: `A oportunidade de ${f.cliente || 'cliente'} será encerrada como perdida. Dá pra mudar de novo depois.`, botao: 'Marcar como Perdido', campo: { rotulo: 'Motivo da perda', placeholder: 'Ex.: preço, concorrência, sem orçamento...', valor: f.motivoPerda || '', obrigatorio: true } });
            if (!r) { sel.value = statusAtual; return; }
            motivoPerda = r.valor;
        } else if (novo === 'CONCLUIDO') {
            const r = await confirmar({ titulo: 'Concluir oportunidade?', texto: `A oportunidade de ${f.cliente || 'cliente'} será encerrada como concluída e sai das oportunidades em andamento. Dá pra mudar de novo depois.`, botao: 'Concluir', perigo: false });
            if (!r) { sel.value = statusAtual; return; }
        }
        sel.disabled = true;
        const anterior = statusAtual;
        const motivoAnterior = f.motivoPerda || '';
        // "Desfazer" no aviso grava de volta o status (e o motivo) de antes.
        const trocar = (valor, motivo, aviso) => {
            let primeira = true;
            applyFunilQuickPatch(f, { status: valor, comentarios: f.comentarios, motivoPerda: motivo }, () => {
                const atual = (state.funil || []).find((x) => String(x.id) === String(f.id));
                if (atual) patchCaches(['funil_all'], (x) => String(x.id) === String(f.id), { status: atual.status, motivoPerda: atual.motivoPerda, atualizacao: atual.atualizacao, syncTimestamp: atual.syncTimestamp });
                if (primeira) aviso();
                primeira = false;
                if (state.currentPage === 'funil-detail' && String(state.currentFunil?.id) === String(f.id)) renderFunilDetailPage(f.id, true);
            });
        };
        const rotulo = (v) => sel.querySelector(`option[value="${CSS.escape(v)}"]`)?.textContent?.trim() || v;
        const rotNovo = rotulo(novo); const rotAnt = anterior ? rotulo(anterior) : '';
        if (novo === 'CONCLUIDO') comemorarGanhamos(titleCase(f.cliente || ''), 'Oportunidade concluída!');
        trocar(novo, motivoPerda, () => showToast(`Status alterado para ${rotNovo}`, false, anterior ? () => trocar(anterior, motivoAnterior, () => showToast(`Status voltou para ${rotAnt}`, false, null, { sub: f.cliente || '' })) : null, { sub: f.cliente || '' }));
    });

    carregarExtrasFunil(f, propostasLinkadas, visitasLinkadas, () => renderFunilDetailPage(f.id, true));

    document.querySelectorAll('#back-funil').forEach((el) => el.addEventListener('click', () => {
        if (_funilDetailAgendaReturn) {
            const r = _funilDetailAgendaReturn;
            navigateTo('calendar', { openDay: r.day, openMonth: r.month, openYear: r.year, filter: r.filter });
        } else {
            goBackOrTo('funil');
        }
    }));
    document.getElementById('funil-nav-prev')?.addEventListener('click', () => { if (navPrevId) navigateTo('funil-detail', { id: navPrevId }); });
    document.getElementById('funil-nav-next')?.addEventListener('click', () => { if (navNextId) navigateTo('funil-detail', { id: navNextId }); });
    document.getElementById('edit-funil').addEventListener('click', () => navigateTo('funil-edit', { funil: f }));
    // Duplica a oportunidade inteira (cliente, cidade, vendedor, foco,
    // comentários...) — pra quando o mesmo cliente tem mais de uma frente
    // (ex.: outra aplicação) em vez de recomeçar o cadastro do zero. Os
    // comentários vão como estão HOJE (uma cópia do texto atual) — depois
    // de criada, as duas oportunidades são independentes: editar uma não
    // muda a outra.
    document.getElementById('duplicate-funil')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        setSaving(true, btn, 'Duplicando...');
        const r = await callAPI('createFunil', {
            cliente: f.cliente, vendedor: f.vendedor, cidade: f.cidade,
            foco: f.foco, atuacao: f.atuacao, aplicacao: f.aplicacao, equipamentos: f.equipamentos,
            status: f.status, vlMensal: f.vlMensal, infImportantes: f.infImportantes, comentarios: f.comentarios,
            funilDiversey: f.funilDiversey,
            user: state.currentUser
        }).catch((e) => ({ status: 'error', message: e.message }));
        if (r && r.status === 'success' && r.funil) {
            state.funil = [r.funil, ...listaEmMemoria('funil', 'funil')];
            saveCache('funil', state.funil);
            showToast('Oportunidade duplicada — agora é só ajustar o que muda (ex.: Aplicação).');
            navigateTo('funil-edit', { funil: r.funil });
        } else {
            showToast((r && r.message) || 'Não foi possível duplicar.', true);
            setSaving(false, btn);
        }
    });
    document.getElementById('vincular-proposta')?.addEventListener('click', () => openLinkPropostaModal(f, () => renderFunilDetailPage(f.id, true)));
    document.querySelectorAll('.funil-linked-proposta-open').forEach((btn) => {
        btn.addEventListener('click', () => navigateTo('proposal-detail', { id: btn.dataset.propostaId }));
    });
    document.querySelectorAll('.funil-linked-proposta-unlink').forEach((btn) => {
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            const propostaId = btn.dataset.propostaId;
            const r = await callAPI('updateProposal', { id: propostaId, funilVinculado: '', user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível desvincular.', true); btn.disabled = false; return; }
            const i = (state.proposals || []).findIndex((x) => String(x.Id || x.id) === String(propostaId));
            if (i >= 0) { state.proposals[i] = { ...state.proposals[i], FunilVinculado: '', funilVinculado: '' }; saveCache('proposals', state.proposals); }
            showToast('Vínculo removido.');
            renderFunilDetailPage(f.id, true);
        });
    });
    document.getElementById('vincular-visita')?.addEventListener('click', () => openLinkVisitaModal(f, () => renderFunilDetailPage(f.id, true)));
    document.querySelectorAll('.funil-linked-visita-open').forEach((btn) => {
        btn.addEventListener('click', () => navigateTo('visit-detail', { id: btn.dataset.visitaId }));
    });
    document.querySelectorAll('.funil-linked-visita-unlink').forEach((btn) => {
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            const visitaId = btn.dataset.visitaId;
            const r = await callAPI('linkVisitaFunil', { id: visitaId, funilVinculado: '', user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível desvincular.', true); btn.disabled = false; return; }
            const i = (state.visits || []).findIndex((x) => String(x.ID || x.id) === String(visitaId));
            if (i >= 0) { state.visits[i] = { ...state.visits[i], FunilVinculado: '', funilVinculado: '' }; saveCache('visits_all', state.visits); }
            showToast('Vínculo removido.');
            renderFunilDetailPage(f.id, true);
        });
    });
    document.getElementById('toggle-funil-diversey')?.addEventListener('click', async () => {
        const novo = f.funilDiversey === 'Sim' ? 'Nao' : 'Sim';
        const r = await callAPI('updateFunil', { id: f.id, funilDiversey: novo, user: state.currentUser }).catch(() => null);
        if (r && r.status === 'success') {
            f.funilDiversey = novo === 'Sim' ? 'Sim' : '';
            state.funil = (state.funil || []).map((item) => String(item.id) === String(f.id) ? { ...item, funilDiversey: f.funilDiversey } : item);
            saveCache('funil', state.funil);
            patchCaches(['funil_all'], (x) => String(x.id) === String(f.id), { funilDiversey: f.funilDiversey });
            showToast(f.funilDiversey === 'Sim' ? 'Marcado como Funil Diversey.' : 'Marcação removida.');
            renderFunilDetailPage(f.id, true);
        } else {
            showToast((r && r.message) || 'Não foi possível salvar.', true);
        }
    });
    document.getElementById('funil-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: f.cliente }));
    document.getElementById('share-funil-whatsapp').addEventListener('click', () => {
        const partes = [
            `*Funil - ${f.cliente}*`,
            `Status: ${f.status}`,
            `Foco: ${f.foco || '-'}`,
            `Cidade: ${f.cidade || '-'}`,
            `VL Mensal: ${formatCurrency(f.vlMensal) || '-'}`,
            `Atualização: ${f.atualizacao || f.data || '-'}`,
            f.comentarios ? `Observações: ${f.comentarios}` : ''
        ].filter(Boolean);
        shareWhatsApp(partes.join('\n'));
    });
    document.getElementById('delete-funil')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        const ok = await confirmar({ titulo: 'Excluir esta oportunidade?', texto: 'O registro sai do Funil. Essa ação não pode ser desfeita.', botao: 'Excluir oportunidade', resumo: [f.cliente || 'Cliente', [f.foco, f.status, f.cidade].filter(Boolean).join(' · ')].filter(Boolean).join('\n') });
        if (!ok) return;
        setSaving(true, btn, 'Apagando...');
        const result = await callAPI('deleteFunil', { id: f.id, user: state.currentUser });
        if (result && result.status === 'success') {
            state.funil = state.funil.filter((item) => String(item.id) !== String(f.id));
            saveCache('funil', state.funil);
            const _todos = loadCache('funil_all');
            if (Array.isArray(_todos)) saveCache('funil_all', _todos.filter((item) => String(item.id) !== String(f.id)));
            showToast('Registro apagado.');
            navigateTo('funil');
        } else {
            showToast((result && result.message) || 'Não foi possível apagar o registro.', true);
            setSaving(false, btn);
        }
    });
}


// Contratos do cliente + sugestões do mesmo cliente (Propostas e Visitas
// ainda sem Funil vinculado) + anexos dos contratos. Carrega depois.
async function carregarExtrasFunil(f, propostasLinkadas, visitasLinkadas, recarregar) {
    const contratos = await carregarContratosDoCliente(f.cliente);
    if (state.currentPage !== 'funil-detail' || String(state.currentFunil?.id) !== String(f.id)) return;
    const sugestoes = [];
    if (podeVerTela('proposals')) {
        (state.proposals || []).map(normalizeProposal)
            .filter((p) => mesmoCliente(p.cliente, f.cliente) && !p.funilVinculado)
            .sort((a, b) => (parseDisplayDate(b.data) || 0) - (parseDisplayDate(a.data) || 0)).slice(0, 3)
            .forEach((p) => sugestoes.push({ tipo: 'proposta', id: p.id, rotulo: 'Proposta', texto: [p.foco, p.status].filter(Boolean).join(' · '), meta: p.data }));
    }
    if (podeVerTela('visits')) {
        (state.visits || []).map(normalizeVisit)
            .filter((v) => mesmoCliente(v.cliente, f.cliente) && !v.funilVinculado)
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
            const ok = await confirmar({ titulo: 'Vincular?', texto: tipo === 'proposta' ? `Vincular a proposta de ${f.cliente} a esta oportunidade do Funil?` : `Vincular a visita de ${f.cliente} a esta oportunidade do Funil?`, botao: 'Vincular', perigo: false, icone: '🔗' });
            if (!ok) return;
            b.disabled = true;
            if (tipo === 'proposta') {
                // Mesmo salvamento de openLinkPropostaModal.
                const r = await callAPI('updateProposal', { id: alvo, funilVinculado: f.id, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
                if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível vincular.', true); b.disabled = false; return; }
                const eh = (x) => String(x.Id || x.id) === String(alvo);
                state.proposals = (state.proposals || []).map((x) => eh(x) ? { ...x, FunilVinculado: f.id, funilVinculado: f.id } : x);
                saveCache('proposals', state.proposals);
                patchCaches(['proposals_all'], eh, { FunilVinculado: f.id, funilVinculado: f.id });
                showToast('Vinculado à proposta.');
            } else {
                // Mesmo salvamento de openLinkVisitaModal.
                const r = await callAPI('linkVisitaFunil', { id: alvo, funilVinculado: f.id, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
                if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível vincular.', true); b.disabled = false; return; }
                const eh = (x) => String(x.ID || x.id) === String(alvo);
                state.visits = (state.visits || []).map((x) => eh(x) ? { ...x, FunilVinculado: f.id, funilVinculado: f.id } : x);
                patchCaches(['visits', 'visits_all'], eh, { FunilVinculado: f.id, funilVinculado: f.id });
                showToast('Vinculado à visita.');
            }
            recarregar();
        }));
    }
    const anexos = anexosHtml(anexosDeContratos(contratos));
    const boxA = document.getElementById('dl-anexos');
    if (boxA) { boxA.innerHTML = secaoHtml('Anexos', anexos.html, { contagem: anexos.contagem || null, aberta: anexos.contagem > 0 }); anexos.ligar(boxA); }
}


// Mesmo padrão do "Agendar retorno?" de Nova Visita (modal do app, não
// confirm() nativo) — só que aqui é uma ação direta no formulário do
// Funil, não um prompt pós-salvar, já que editar um Funil já existente
// não é um evento único como criar uma visita nova.
function showAgendarRetornoFunilModal(f) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card dp-modal">
                <h3 class="dp-titulo">📅 Agendar retorno</h3>
                <p class="helper-text" style="margin-top:-0.4rem">${escapeHtml(f.cliente || 'Cliente')}</p>
                ${datePickerHtml('fag-data', 30)}
                <div class="form-group full-width" style="text-align:left">
                    <label for="fag-obs">Observação (opcional)</label>
                    <textarea id="fag-obs" rows="2" placeholder="Ex: retomar contato, enviar proposta..."></textarea>
                </div>
                <button type="button" id="fag-save" class="primary-button">Salvar agendamento</button>
                <button type="button" id="fag-cancel" class="secondary-button">Cancelar</button>
            </div>
        `;
        document.body.appendChild(overlay);
        ligarDatePicker(overlay, 'fag-data');
        const close = () => { overlay.remove(); resolve(); };
        overlay.querySelector('#fag-cancel').addEventListener('click', close);
        overlay.querySelector('#fag-save').addEventListener('click', async () => {
            const btn = overlay.querySelector('#fag-save');
            const dataVal = overlay.querySelector('#fag-data').value;
            if (!dataVal) { showToast('Informe a data do retorno.', true); return; }
            const obsVal = overlay.querySelector('#fag-obs').value.trim();
            setSaving(true, btn, 'Salvando...');
            const result = await callAPI('createAgendamento', {
                cliente: f.cliente, cidade: f.cidade, dataAgendada: dataVal, observacao: obsVal, vendedor: f.vendedor, funilOrigemId: f.id, user: state.currentUser
            });
            if (result && result.status === 'success') {
                showToast('Retorno agendado com sucesso.');
                close();
            } else {
                showToast((result && result.message) || 'Erro ao agendar retorno.', true);
                setSaving(false, btn);
            }
        });
    });
}


export async function renderFunilFormPage(funil) {
    const _navOk = navegacaoAtiva();
    ensureStyles('funil');
    const f = funil || state.currentFunil;
    const mainContent = document.getElementById('main-content');
    const isAdminUser = String(state.currentUser.profile || '').trim().toLowerCase() === 'admin';

    let cidades = [];
    let potenciais = [];
    let areas = [];
    let aplicacoes = [];
    let equipamentosList = [];
    let vendedoresList = [];
    if (isAdminUser) {
        const fdResult = await ensureFormData();
        if (!_navOk()) return;
        cidades = (fdResult.data && fdResult.data.cidades) || [];
        potenciais = (fdResult.data && fdResult.data.potenciaisCliente) || [];
        areas = (fdResult.data && fdResult.data.areasAtuacao) || [];
        aplicacoes = (fdResult.data && fdResult.data.aplicacoes) || [];
        equipamentosList = (fdResult.data && fdResult.data.equipamentos) || [];
        vendedoresList = (fdResult.data && fdResult.data.vendedores) || [];
    }

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-funil-detail">Voltar</button>
            <h2>Atualizar Funil</h2>
        </div>
        ${isAdminUser ? `
        <form id="funil-form" class="card form-card form-layout form-layout-stack">
            <input type="hidden" id="funil-id" value="${escapeHtml(f.id)}">
            <div class="form-group full-width">
                <label for="funil-cliente">Cliente</label>
                <input type="text" id="funil-cliente" value="${escapeHtml(f.cliente || '')}" required>
            </div>
            <div class="form-group">
                <label for="funil-cidade">Cidade</label>
                <div class="searchable-select">
                    <input type="text" id="funil-cidade" value="${escapeHtml(f.cidade || '')}" placeholder="Pesquise a cidade" autocomplete="off">
                    <div class="searchable-select-menu" id="funil-cidade-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="funil-vendedor">Vendedor</label>
                <select id="funil-vendedor">
                    ${f.vendedor && !vendedoresList.some((v) => v.nome === f.vendedor) ? `<option value="${escapeHtml(f.vendedor)}" selected>${escapeHtml(f.vendedor)}</option>` : ''}
                    ${vendedoresList.map((v) => `<option value="${escapeHtml(v.nome)}"${v.nome === f.vendedor ? ' selected' : ''}>${escapeHtml(v.nome)}</option>`).join('')}
                </select>
            </div>
            <div class="form-group">
                <label for="funil-gerencia">Gerência</label>
                <input type="text" id="funil-gerencia" value="${escapeHtml(f.gerencia || '')}">
            </div>
            <div class="form-group">
                <label for="funil-foco">Foco</label>
                <div class="searchable-select">
                    <input type="text" id="funil-foco" value="${escapeHtml(f.foco || '')}" placeholder="Pesquise o potencial" autocomplete="off">
                    <div class="searchable-select-menu" id="funil-foco-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="funil-atuacao">Área de Atuação</label>
                <div class="searchable-select">
                    <input type="text" id="funil-atuacao" value="${escapeHtml(f.atuacao || '')}" placeholder="Pesquise a area" autocomplete="off">
                    <div class="searchable-select-menu" id="funil-atuacao-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="funil-aplicacao">Aplicação</label>
                <div class="searchable-select">
                    <input type="text" id="funil-aplicacao" value="${escapeHtml(f.aplicacao || '')}" placeholder="Pesquise a aplicacao" autocomplete="off">
                    <div class="searchable-select-menu" id="funil-aplicacao-menu"></div>
                </div>
            </div>
            <div class="form-group full-width">
                <label for="funil-equipamentos">Equipamentos</label>
                <div class="searchable-select">
                    <input type="text" id="funil-equipamentos" value="${escapeHtml(f.equipamentos || '')}" placeholder="Pesquise o equipamento" autocomplete="off">
                    <div class="searchable-select-menu" id="funil-equipamentos-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="funil-data">Data</label>
                <input type="date" id="funil-data" value="${escapeHtml(formatInputDateFromDisplay(f.data) || '')}">
            </div>
            <div class="form-group">
                <label for="funil-ativo">Ativo</label>
                <select id="funil-ativo">
                    ${renderSimpleOptions(['Sim', 'Nao'], f.ativo || 'Sim')}
                </select>
            </div>
            <div class="form-group full-width">
                <label for="funil-status">Status</label>
                <select id="funil-status" required>
                    ${renderSimpleOptions(['IDENTIFICAR', 'PROPOSTA', 'NEGOCIAR', 'CONCLUIDO', 'PERDIDO', 'RETOMAR'], f.status)}
                </select>
            </div>
            <div class="form-group">
                <label for="funil-vl-mensal">Valor Mensal (R$)</label>
                <input type="text" id="funil-vl-mensal" value="${escapeHtml(f.vlMensal || '')}" placeholder="0,00">
            </div>
            <div class="form-group">
                <label for="funil-conclusao">Conclusão (data)</label>
                <input type="date" id="funil-conclusao" value="${escapeHtml(formatInputDateFromDisplay(f.conclusao) || '')}">
            </div>
            <div class="form-group full-width">
                <label for="funil-diversey" class="qe-diversey-check" style="display:flex;align-items:center;gap:0.5rem;font-weight:600;cursor:pointer">
                    <input type="checkbox" id="funil-diversey" ${f.funilDiversey === 'Sim' ? 'checked' : ''} style="width:auto;accent-color:var(--primary)">
                    ⭐ Funil Diversey <span class="helper-text" style="font-weight:400">(acompanhar de perto)</span>
                </label>
            </div>
            <div class="form-group full-width">
                <label for="funil-inf">Informações Importantes</label>
                <input type="text" id="funil-inf" value="${escapeHtml(f.infImportantes || '')}" placeholder="Informações relevantes">
            </div>
            <div class="form-group full-width">
                <label for="funil-comentarios">Comentários</label>
                <textarea id="funil-comentarios" rows="5" placeholder="Observações e próximos passos">${escapeHtml(withDatedNoteHeader(f.comentarios))}</textarea>
            </div>
            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="agendar-funil-retorno">📅 Agendar retorno</button>
                <button type="button" class="secondary-button" id="cancel-funil">Cancelar</button>
                <button type="submit" id="save-funil">Salvar Alterações</button>
            </div>
        </form>
        ` : `
        <div class="card form-card">
            <div class="funil-readonly-info">
                <div class="funil-readonly-row"><span>Cliente</span><strong>${escapeHtml(f.cliente || '-')}</strong></div>
                <div class="funil-readonly-row"><span>Foco</span><strong>${escapeHtml(f.foco || '-')}</strong></div>
                <div class="funil-readonly-row"><span>Cidade</span><strong>${escapeHtml(f.cidade || '-')}</strong></div>
            </div>
        </div>
        <form id="funil-form" class="card form-card form-layout form-layout-stack">
            <input type="hidden" id="funil-id" value="${escapeHtml(f.id)}">
            <div class="form-group full-width">
                <label for="funil-status">Status</label>
                <select id="funil-status" required>
                    ${renderSimpleOptions(['IDENTIFICAR', 'PROPOSTA', 'NEGOCIAR', 'CONCLUIDO', 'PERDIDO', 'RETOMAR'], f.status)}
                </select>
            </div>
            <div class="form-group">
                <label for="funil-vl-mensal">Valor Mensal (R$)</label>
                <input type="text" id="funil-vl-mensal" value="${escapeHtml(f.vlMensal || '')}" placeholder="0,00">
            </div>
            <div class="form-group">
                <label for="funil-conclusao">Conclusão (data)</label>
                <input type="date" id="funil-conclusao" value="${escapeHtml(formatInputDateFromDisplay(f.conclusao) || '')}">
            </div>
            <div class="form-group full-width">
                <label for="funil-diversey" class="qe-diversey-check" style="display:flex;align-items:center;gap:0.5rem;font-weight:600;cursor:pointer">
                    <input type="checkbox" id="funil-diversey" ${f.funilDiversey === 'Sim' ? 'checked' : ''} style="width:auto;accent-color:var(--primary)">
                    ⭐ Funil Diversey <span class="helper-text" style="font-weight:400">(acompanhar de perto)</span>
                </label>
            </div>
            <div class="form-group full-width">
                <label for="funil-inf">Informações Importantes</label>
                <input type="text" id="funil-inf" value="${escapeHtml(f.infImportantes || '')}" placeholder="Informações relevantes">
            </div>
            <div class="form-group full-width">
                <label for="funil-comentarios">Comentários</label>
                <textarea id="funil-comentarios" rows="5" placeholder="Observações e próximos passos">${escapeHtml(withDatedNoteHeader(f.comentarios))}</textarea>
            </div>
            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="agendar-funil-retorno">📅 Agendar retorno</button>
                <button type="button" class="secondary-button" id="cancel-funil">Cancelar</button>
                <button type="submit" id="save-funil">Salvar Alterações</button>
            </div>
        </form>
        `}
    `;

    if (isAdminUser) {
        initializeSearchableInput({ input: document.getElementById('funil-cidade'), menu: document.getElementById('funil-cidade-menu'), items: cidades, allowFreeText: true });
        initializeSearchableInput({ input: document.getElementById('funil-foco'), menu: document.getElementById('funil-foco-menu'), items: potenciais, allowFreeText: true });
        initializeSearchableInput({ input: document.getElementById('funil-atuacao'), menu: document.getElementById('funil-atuacao-menu'), items: areas, allowFreeText: true });
        initializeSearchableInput({ input: document.getElementById('funil-aplicacao'), menu: document.getElementById('funil-aplicacao-menu'), items: aplicacoes, allowFreeText: true });
        initializeSearchableInput({ input: document.getElementById('funil-equipamentos'), menu: document.getElementById('funil-equipamentos-menu'), items: equipamentosList, allowFreeText: true });
    }

    document.getElementById('back-funil-detail').addEventListener('click', () => voltarParaDetalhe('funil-detail', { id: f.id }));
    document.getElementById('cancel-funil').addEventListener('click', () => voltarParaDetalhe('funil-detail', { id: f.id }));
    document.getElementById('agendar-funil-retorno')?.addEventListener('click', () => showAgendarRetornoFunilModal(f));

    preventEnterSubmit(document.getElementById('funil-form'));
    wireCurrencyInput(document.getElementById('funil-vl-mensal'));
    document.getElementById('funil-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const btn = document.getElementById('save-funil');
        setSaving(true, btn, 'Salvando...');

        const conclusaoValue = document.getElementById('funil-conclusao').value;
        const newFStatus   = document.getElementById('funil-status').value;
        const newFVl       = document.getElementById('funil-vl-mensal').value.trim();
        const newFConcl    = conclusaoValue ? formatDateFromDisplay(conclusaoValue) : '';
        const newFDiversey = document.getElementById('funil-diversey')?.checked ? 'Sim' : 'Nao';
        const newFInf      = document.getElementById('funil-inf').value.trim();
        const newFComent   = stripEmptyDatedLine(document.getElementById('funil-comentarios').value);

        const adminFields = isAdminUser ? {
            cliente: document.getElementById('funil-cliente').value.trim(),
            cidade: document.getElementById('funil-cidade').value.trim(),
            vendedor: document.getElementById('funil-vendedor').value.trim(),
            gerencia: document.getElementById('funil-gerencia').value.trim(),
            foco: document.getElementById('funil-foco').value.trim(),
            atuacao: document.getElementById('funil-atuacao').value.trim(),
            aplicacao: document.getElementById('funil-aplicacao').value.trim(),
            equipamentos: document.getElementById('funil-equipamentos').value.trim(),
            data: document.getElementById('funil-data').value,
            ativo: document.getElementById('funil-ativo').value
        } : {};

        const fIdx = state.funil.findIndex(item => String(item.id) === String(f.id));
        const fOriginal = fIdx >= 0 ? { ...state.funil[fIdx] } : null;
        const nowFDisplay = formatDateForDisplay(new Date());

        if (fIdx >= 0) {
            state.funil[fIdx] = { ...state.funil[fIdx], status: newFStatus, vlMensal: newFVl,
                conclusao: newFConcl, funilDiversey: newFDiversey === 'Sim' ? 'Sim' : '', infImportantes: newFInf, comentarios: newFComent, atualizacao: nowFDisplay,
                ...(isAdminUser ? {
                    cliente: adminFields.cliente, cidade: adminFields.cidade,
                    vendedor: adminFields.vendedor, gerencia: adminFields.gerencia,
                    foco: adminFields.foco, atuacao: adminFields.atuacao,
                    aplicacao: adminFields.aplicacao, equipamentos: adminFields.equipamentos,
                    data: formatDateFromDisplay(adminFields.data), ativo: adminFields.ativo
                } : {}) };
            saveCache('funil', state.funil);
        }

        showToast('Funil atualizado com sucesso.');
        state.formDirty = false;
        voltarParaDetalhe('funil-detail', { id: f.id });

        // conclusao vai como ISO cru pro servidor (igual o campo "data" do
        // admin, alguns parágrafos acima) — newFConcl (dd/mm/aaaa) fica só
        // pro estado local otimista.
        attemptOrQueue('updateFunil', { id: f.id, status: newFStatus, vlMensal: newFVl,
            conclusao: conclusaoValue, funilDiversey: newFDiversey, infImportantes: newFInf, comentarios: newFComent, user: state.currentUser, ...adminFields },
            { entity: 'funil', tempId: f.id })
            .then(result => {
                if (result && result.status === 'success') {
                    state.funil = state.funil.map(item => String(item.id) === String(f.id) ? result.funil : item);
                    saveCache('funil', state.funil);
                    trackUpdate('funil', { id: f.id, cliente: f.cliente, vendedor: f.vendedor, gerencia: f.gerencia, status: newFStatus });
                } else if (result && result.status === 'queued') {
                    if (fIdx >= 0) {
                        state.funil[fIdx] = { ...state.funil[fIdx], _pending: true };
                        saveCache('funil', state.funil);
                    }
                    showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                    trackUpdate('funil', { id: f.id, cliente: f.cliente, vendedor: f.vendedor, gerencia: f.gerencia, status: newFStatus });
                } else {
                    if (fIdx >= 0 && fOriginal) { state.funil[fIdx] = fOriginal; saveCache('funil', state.funil); }
                    showToast((result && result.message) || 'Erro ao salvar. Tente novamente.', true);
                }
            })
            .catch(() => {
                if (fIdx >= 0 && fOriginal) { state.funil[fIdx] = fOriginal; saveCache('funil', state.funil); }
                showToast('Erro ao salvar. Tente novamente.', true);
            });

        btn.disabled = false;
        btn.textContent = 'Salvar';
    });
}


export async function getFunil(diasParam) {
    const dias = diasParam === 0 ? 0 : (diasParam || state.loadDias || 90);
    const cacheKey = dias === 0 ? 'funil_all' : 'funil';
    const cached = loadCache(cacheKey);
    const sinceTs = (cached && cached.length > 0) ? getSyncTimestamp(cacheKey) : 0;
    const fresh = callAPI('getFunil', { user: state.currentUser, dias: dias, since: sinceTs || undefined })
        .then(function(r) {
            if (r.status === 'success') {
                const incoming = r.funil || r.data || [];
                let merged = (sinceTs && cached) ? mergeById(cached, incoming, 'id') : incoming;
                const pending = (state.funil || []).filter((f) => f._pending);
                if (pending.length) { merged = [...pending, ...merged]; }
                saveCache(cacheKey, merged);
                if (typeof r.serverNow === 'number') { setSyncTimestamp(cacheKey, r.serverNow); }
                state.funilScope = r.scope || 'all';
                return { status: 'success', funil: merged, scope: r.scope || 'all' };
            }
            return r;
        })
        .catch(function(e) { return { status: 'error', message: e.message }; });
    if (cached && Array.isArray(cached) && cached.length > 0) {
        showRefreshIndicator();
        fresh.then(function(r) {
            hideRefreshIndicator();
            if (r.status === 'success' && state.currentPage === 'funil') {
                state.funil = r.funil || [];
                const el = document.getElementById('main-content');
                if (el) { fillFunilContent(el, state.funil); }
            }
        });
        return { status: 'success', funil: cached, scope: dias === 0 ? 'all' : dias + 'd' };
    }
    return fresh;
}


export async function getFunilById(id) {
    const existing = state.funil.find(f => String(f.id) === String(id));
    if (existing) return { status: 'success', funil: existing };
    try {
        return await callAPI('getFunilById', { id, user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}



