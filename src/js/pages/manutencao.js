import { confirmar } from '../utils/detailLayout.js';
import { state, navigateTo, navegacaoAtiva } from '../app.js';
import { atalhosVisitasHtml, wireAtalhosVisitas } from '../utils/recentes.js';
import { callAPI, saveCache, loadCache, ensureFormData, attemptOrQueue } from '../api.js';
import { escapeHtml, isAdminOrGerenteUser, normalizeManutencao, titleCase, clienteSearchItem, findClienteByNome, multiCheckFilterFieldHtml, fieldIconSvg } from '../utils/format.js';
import {
    debounce, initializeSearchableInput, showToast, actionIcon,
    skeletonList, skeletonDetail, addScrollTop, setSaving, shareWhatsApp,
    wireMultiCheckFilter, syncMultiCheckFilterLabel, inlineLoading
} from '../utils/dom.js';
import { initPullToRefresh, renderBreadcrumb, ensureStyles, NAV_ICON_SVG } from '../utils/ui.js';
import { compressImageFile } from '../utils/image.js';
import { TILE_CORES } from './dashboard.js';

const driveThumbUrl = (id) => `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w1000`;
const driveViewUrl = (id) => `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;

// deleteManutencao/deleteRelatorioTecnico podem responder "confirm_required"
// quando o registro está vinculado a um item já respondido de uma campanha
// ainda aberta (ver findCampanhaAbertaVinculada no backend) — nesse caso
// avisa com o motivo específico e só apaga de fato se confirmar de novo.
async function apagarComVerificacaoCampanha(action, id) {
    let r = await callAPI(action, { id, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
    if (r && r.status === 'confirm_required') {
        if (!confirm(r.message)) return { status: 'cancelled' };
        r = await callAPI(action, { id, user: state.currentUser, force: true }).catch((e) => ({ status: 'error', message: e.message }));
    }
    return r;
}

// O card da lista (.proposal-card/.proposal-meta) e o cabeçalho do card
// (.visit-card-header) vêm dos bundles de CSS de Propostas/Visitas, não de
// manutencao.css (que só tem estilo específico daqui, ex.: .mnt-report) —
// mesmo esquema que Contratos já usa (reaproveita o visual em vez de
// duplicar CSS). Sem isso, quem abre Manutenção sem ter passado antes por
// Propostas/Visitas na mesma sessão via os cards sem nenhum estilo (caixa
// cinza padrão do navegador).
function ensureManutencaoStyles() {
    ensureStyles('manutencao');
    ensureStyles('proposals');
    ensureStyles('visits');
}

function mmToPx(mm) {
    return mm * 96 / 25.4;
}

// Antes de imprimir, se o relatório passar da altura útil de uma folha A4
// (297mm menos as margens do @page em manutencao.css), aplica classes de
// compactação progressiva (mnt-compact-1/2/3 — cada uma reduz mais o
// padding/fonte/altura das assinaturas, ver @media print em
// manutencao.css) até caber numa página só, sem usar break-inside/
// page-break em lugar nenhum. beforeprint é global e cadastrado uma única
// vez no carregamento do módulo (não a cada render da página de detalhe)
// pra nunca duplicar o listener; o guard querySelector cobre o caso de
// imprimir com outra página aberta.
const MNT_PAGE_HEIGHT_MM = 297;
const MNT_PAGE_MARGIN_MM = 24; // soma do @page margin (12mm em cima + 12mm embaixo)
function autoFitManutencaoReport() {
    const report = document.querySelector('.mnt-report');
    if (!report) return;
    // .mnt-report-fotos fica FORA de .mnt-report (página 2 na impressão),
    // então não entra no scrollHeight aqui — o fit é só do relatório em si.
    const levels = ['mnt-compact-1', 'mnt-compact-2', 'mnt-compact-3'];
    levels.forEach((level) => report.classList.remove(level));
    const usablePx = mmToPx(MNT_PAGE_HEIGHT_MM - MNT_PAGE_MARGIN_MM);
    for (const level of levels) {
        if (report.scrollHeight <= usablePx) break;
        report.classList.add(level);
    }

    // Fotos sempre começavam numa página 2 (break-before: page fixo em
    // manutencao.css), mesmo com só 1-2 fotos — sobrava uma página 2 quase
    // vazia. Se o relatório (já compactado acima) + o bloco de fotos juntos
    // ainda cabem numa página só, tira esse page-break forçado via classe no
    // <body> (ver @media print / body.mnt-fotos-fit em manutencao.css). Com
    // muitas fotos a soma passa de uma página e o comportamento antigo
    // (página própria) continua — não tenta comprimir fotos pra caber.
    const fotos = document.querySelector('.mnt-report-fotos');
    document.body.classList.remove('mnt-fotos-fit');
    if (fotos && (report.scrollHeight + fotos.scrollHeight) <= usablePx) {
        document.body.classList.add('mnt-fotos-fit');
    }
}
window.addEventListener('beforeprint', autoFitManutencaoReport);
// beforeprint não dispara em parte dos navegadores mobile ("Salvar PDF"),
// mas a media query "print" muda — usa isso como gatilho de reserva.
try {
    const mq = window.matchMedia('print');
    (mq.addEventListener ? mq.addEventListener.bind(mq, 'change') : mq.addListener.bind(mq))((e) => {
        if (!e || e.matches) autoFitManutencaoReport();
    });
} catch (e) { /* sem matchMedia: só o beforeprint */ }

// O Id é o timestamp (Date.now()) do momento da criação — bom como chave
// interna (evita colisão entre dois relatórios criados ao mesmo tempo por
// técnicos diferentes, sem precisar de escrita atômica), mas exibido cru
// num relatório impresso pro cliente parece um erro técnico solto ("Nº
// 1787853539287"). Reformata só a EXIBIÇÃO — o mesmo valor, decodificado de
// volta pra data/hora — sem tocar no Id de verdade usado em editar/apagar.
function formatDocNumber(id) {
    const n = Number(id);
    if (Number.isFinite(n) && String(id).trim().length >= 12) {
        const d = new Date(n);
        if (!isNaN(d)) {
            const pad = (x) => String(x).padStart(2, '0');
            return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
        }
    }
    return id;
}

// Lista padrão de equipamentos do relatório BIOPET — mesmos 10 pontos de
// toda inspeção nesse cliente, só o "Aferido" muda a cada visita (medição
// de verdade, não dá pra pré-preencher). Entra sozinha numa criação nova
// (sem sobrescrever edição/rascunho/modelo já carregado) pra não digitar
// os mesmos 10 nomes toda vez — quem precisar de outra lista edita/remove
// as linhas normalmente.
const BIOPET_ITENS_PADRAO = [
    { equipamento: 'TOTAL MIX-Tron/EMBAL.(Estufa 28 *)', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'TOTAL MIX-Tron/PADRONIZAÇÃO', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'DHD/TRON/LAV. BOMBONAS', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'TOTAL MIX-Tron/CENTRIFUGAS', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'TOTAL MIX-Tron/PENDURA I', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'TOTAL MIX-Tron/LAV. CARRINHOS *', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'TOTAL MIX-Tron/CAMARA FRIA', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'TOTAL MIX-Tron/EST.ICOMAFF', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'TOTAL MIX-Tron/BARREIRAS', produto: 'Easyfoam', diluicao: '2%' },
    { equipamento: 'TOTAL MIX–Tron-BIFINHO', produto: 'Easyfoam', diluicao: '2%' }
];

function safeParseJson(value, fallback) {
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : fallback;
    } catch (e) {
        return fallback;
    }
}

// Rascunho de relatório novo (localStorage, por aparelho) — pedido do
// admin: sair da tela no meio do preenchimento (troca de aba, app fechado
// sem querer, sem conexão) não pode fazer perder tudo. Só entra em jogo na
// CRIAÇÃO (nunca numa edição, que já tem os dados de verdade salvos no
// servidor) e nunca guarda as assinaturas (imagem grande, e o normal é
// assinar por último, já perto de salvar de vez). Uma chave por tipo
// (afericao/geral/biopet) — dá pra ter um rascunho de cada tipo em
// andamento ao mesmo tempo, sem um sobrescrever o outro.
const mntDraftKey = (tipo) => `mnt_rascunho_${tipo}`;
function saveMntDraft(tipo, data) {
    try { localStorage.setItem(mntDraftKey(tipo), JSON.stringify({ ...data, savedAt: Date.now() })); }
    catch (e) { /* localStorage indisponível (privado, cheio etc.) — sem rascunho, sem quebrar o resto */ }
}
function loadMntDraft(tipo) {
    try { return JSON.parse(localStorage.getItem(mntDraftKey(tipo)) || 'null'); }
    catch (e) { return null; }
}
function clearMntDraft(tipo) {
    try { localStorage.removeItem(mntDraftKey(tipo)); } catch (e) {}
}

// Busca os Relatórios Técnicos (entidade separada) pra listar junto com os
// de Manutenção nesta tela.
function getRelatoriosTecnicosLite() {
    return callAPI('getRelatoriosTecnicos', { user: state.currentUser })
        .then((r) => (r && r.status === 'success') ? (r.relatorios || []) : [])
        .catch(() => []);
}

// Junta os dois tipos numa lista só, cada item marcado com _tipo.
function combinarRelatorios(manut, tecnicos) {
    const a = (manut || []).map(normalizeManutencao).map((m) => ({ ...m, _tipo: 'manutencao' }));
    const b = (tecnicos || []).map((t) => ({
        id: String(t.id || t.Id || ''),
        cliente: t.cliente || t.Cliente || '',
        cidade: t.cidade || t.Cidade || '',
        tecnico: t.tecnico || t.Tecnico || '',
        data: t.data || t.Data || t.dataVisita || t.DataVisita || t.relatorioMes || t.RelatorioMes || '',
        pendenteAprovacao: '',
        _pending: !!t._pending,
        _tipo: 'tecnico'
    }));
    return [...a, ...b];
}

// SPSP = Rel. Técnico (aba própria, relatorioTecnico.js). Dentro de
// "Manutencoes" tem quatro modelos — Aferição (com a tabela de vazão,
// tipoRelatorio vazio), Geral, BIOPET e Carta de Visita (acesso restrito) —
// distinguidos por m.tipoRelatorio.
const tipoLabel = (m) => (m._tipo === 'tecnico' ? 'SPSP' : m.tipoRelatorio === 'geral' ? 'Geral' : m.tipoRelatorio === 'biopet' ? 'BIOPET' : m.tipoRelatorio === 'carta' ? 'Carta de Visita' : 'Aferição');
const tipoBadgeClass = (m) => (m._tipo === 'tecnico' ? 'tecnico' : m.tipoRelatorio === 'geral' ? 'geral' : m.tipoRelatorio === 'biopet' ? 'biopet' : m.tipoRelatorio === 'carta' ? 'carta' : 'manutencao');
const tipoIconSvg = (m) => fieldIconSvg(m._tipo === 'tecnico' ? 'clipboard' : m.tipoRelatorio === 'geral' ? 'file' : m.tipoRelatorio === 'biopet' ? 'flask' : m.tipoRelatorio === 'carta' ? 'mail' : 'wrench');

// Recebe a lista JÁ combinada e normalizada (ver combinarRelatorios).
export function fillManutencaoContent(mainContent, itens) {
    const normalized = itens || [];
    const isAdmGer = isAdminOrGerenteUser();

    if (normalized.length === 0) {
        mainContent.innerHTML = `
            <div class="page-header">
                <div class="page-header-title-group">
                    <span class="page-header-icon" style="background:${TILE_CORES.manutencao}" aria-hidden="true">${NAV_ICON_SVG.manutencao}</span>
                    <div><h2>Manutenção</h2></div>
                </div>
                <div class="header-actions-group">
                    <button type="button" class="text-link" id="btn-ver-modelos">📋 Modelos</button>
                    ${isAdmGer ? `<button type="button" class="text-link" id="mnt-nova-campanha" title="Pedir pra um vendedor completar um relatório de manutenção ou técnico">🔧 Pedir Relatório</button>` : ''}
                </div>
            </div>
            <div class="empty-state">
                <span class="empty-state-icon">🔧</span>
                <p>Nenhum relatório registrado ainda. Escolha o tipo:</p>
                <div class="mnt-tipo-cards">
                    <div class="mnt-tipo-card">
                        <strong>📋 Relatório SPSP</strong>
                        <span>Destinado ao atendimento do Grupo SPSP.</span>
                        <button type="button" class="primary-btn" id="btn-new-rel-tecnico">+ Relatório SPSP</button>
                    </div>
                    <div class="mnt-tipo-card">
                        <strong>✍️ SPSP - Paulo</strong>
                        <span>Variante do Relatório SPSP com assinatura por desenho.</span>
                        <button type="button" class="primary-btn" id="btn-new-rel-tecnico-paulo2">+ SPSP - Paulo</button>
                    </div>
                    <div class="mnt-tipo-card">
                        <strong>🔧 Relatório de Aferição</strong>
                        <span>Com tabela de aferição de vazão (equipamento/produto/diluição).</span>
                        <button type="button" class="primary-btn" id="btn-new-manutencao2">+ Relatório de Aferição</button>
                    </div>
                    <div class="mnt-tipo-card">
                        <strong>📄 Relatório Geral</strong>
                        <span>Sem tabela de aferição — cliente, observação e assinaturas.</span>
                        <button type="button" class="primary-btn" id="btn-new-geral2">+ Relatório Geral</button>
                    </div>
                    <div class="mnt-tipo-card">
                        <strong>🧪 Relatório BIOPET</strong>
                        <span>Inspeção de concentração — tipo de manutenção, tabela de vazão e assinaturas.</span>
                        <button type="button" class="primary-btn" id="btn-new-biopet2">+ Relatório BIOPET</button>
                    </div>
                    ${state.canRelatorioEspecial ? `
                    <div class="mnt-tipo-card">
                        <strong>✉️ Carta de Visita</strong>
                        <span>Carta formal de visita e aferição, com cabeçalho e assinatura — acesso restrito.</span>
                        <button type="button" class="primary-btn" id="btn-new-carta2">+ Carta de Visita</button>
                    </div>` : ''}
                </div>
            </div>
        `;
        document.getElementById('btn-new-manutencao2')?.addEventListener('click', () => navigateTo('manutencao-new'));
        document.getElementById('btn-new-geral2')?.addEventListener('click', () => navigateTo('manutencao-new', { tipoRelatorio: 'geral' }));
        document.getElementById('btn-new-biopet2')?.addEventListener('click', () => navigateTo('manutencao-new', { tipoRelatorio: 'biopet' }));
        document.getElementById('btn-new-carta2')?.addEventListener('click', () => navigateTo('manutencao-new', { tipoRelatorio: 'carta' }));
        document.getElementById('btn-new-rel-tecnico')?.addEventListener('click', () => navigateTo('relatorio-tecnico-new'));
        document.getElementById('btn-new-rel-tecnico-paulo2')?.addEventListener('click', () => navigateTo('relatorio-tecnico-new', { tipoRelatorio: 'paulo' }));
        document.getElementById('btn-ver-modelos')?.addEventListener('click', openModelosSalvosModal);
        document.getElementById('mnt-nova-campanha')?.addEventListener('click', async () => {
            const { openGerarCampanhaManutencaoModal } = await import('./campanhas.js');
            openGerarCampanhaManutencaoModal();
        });
        return;
    }

    const availableCidades = Array.from(new Set(normalized.map((m) => m.cidade).filter(Boolean))).sort();
    const availableTecnicos = isAdmGer
        ? Array.from(new Set(normalized.map((m) => m.tecnico).filter(Boolean))).sort()
        : [];

    mainContent.innerHTML = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.manutencao}" aria-hidden="true">${NAV_ICON_SVG.manutencao}</span>
                <div><h2>Manutenção</h2><p class="page-subtitle">${normalized.length} relatório(s)</p></div>
            </div>
            <div class="header-actions-group mnt-header-actions-row">
                <div class="mnt-actions-desktop">
                    <div class="mnt-actions-row mnt-actions-row-tools">
                        <button type="button" class="mnt-header-btn mnt-header-btn-secondary" id="btn-ver-modelos">📋 Modelos</button>
                        ${isAdmGer ? `<button type="button" class="mnt-header-btn mnt-header-btn-secondary" id="mnt-nova-campanha" title="Pedir pra um vendedor completar um relatório de manutenção ou técnico">🔧 Pedir Relatório</button>` : ''}
                    </div>
                    <div class="mnt-actions-row mnt-actions-row-reports">
                        <button type="button" class="primary-btn" id="btn-new-rel-tecnico" title="Atendimento ao Grupo SPSP">📋 Rel. SPSP</button>
                        <button type="button" class="primary-btn" id="btn-new-rel-tecnico-paulo" title="Variante do Relatório SPSP com assinatura por desenho">✍️ SPSP - Paulo</button>
                        <button type="button" class="primary-btn" id="btn-new-manutencao" title="Com tabela de aferição de vazão">🔧 Rel. de Aferição</button>
                        <button type="button" class="primary-btn" id="btn-new-geral" title="Sem tabela de aferição">📄 Rel. Geral</button>
                        <button type="button" class="primary-btn" id="btn-new-biopet" title="Inspeção de concentração, com tipo de manutenção e tabela de vazão">🧪 Rel. BIOPET</button>
                        ${state.canRelatorioEspecial ? `<button type="button" class="primary-btn" id="btn-new-carta" title="Carta formal de visita e aferição — acesso restrito">✉️ Carta de Visita</button>` : ''}
                    </div>
                </div>
                <div class="mnt-actions-mobile">
                    <button type="button" class="mnt-header-icon-btn" id="btn-ver-modelos-m" aria-label="Modelos" title="Modelos">📋</button>
                    ${isAdmGer ? `<button type="button" class="mnt-header-icon-btn" id="mnt-nova-campanha-m" aria-label="Pedir Relatório" title="Pedir Relatório">🔧</button>` : ''}
                    <button type="button" class="primary-btn" id="btn-mnt-novo">+ Novo</button>
                </div>
            </div>
        </div>
        <p class="mnt-legenda-toggle-row">
            <span class="text-link" role="button" tabindex="0" id="mnt-legenda-toggle">👁️ Mostrar legenda dos tipos</span>
        </p>
        <p class="mnt-tipo-legenda" id="mnt-tipo-legenda" hidden>
            <span class="mnt-legenda-item">📋 <strong>Rel. SPSP</strong> → Grupo SPSP</span>
            <span class="mnt-legenda-item">✍️ <strong>SPSP - Paulo</strong> → variante com assinatura</span>
            <span class="mnt-legenda-item">🔧 <strong>Rel. de Aferição</strong> → com tabela de vazão</span>
            <span class="mnt-legenda-item">📄 <strong>Rel. Geral</strong> → sem tabela de aferição</span>
            <span class="mnt-legenda-item">🧪 <strong>Rel. BIOPET</strong> → inspeção de concentração</span>
            ${state.canRelatorioEspecial ? `<span class="mnt-legenda-item">✉️ <strong>Carta de Visita</strong> → acesso restrito</span>` : ''}
        </p>
        <div class="search-bar-wrapper">
            <div class="search-bar-input-group">
                <span class="search-bar-icon">🔍</span>
                <input type="text" id="mnt-search" placeholder="Buscar cliente, cidade ou técnico..." class="form-input">
            </div>
        </div>
        <div class="card visits-filter-card">
            <div class="visits-filter-header">
                <strong>Filtros</strong>
                <div class="visits-filter-header-actions">
                    <button type="button" class="text-link" id="mnt-filter-clear">Limpar</button>
                    <button type="button" class="mini-button" id="mnt-filter-toggle">Ocultar</button>
                </div>
            </div>
            <div class="visits-filter-grid" id="mnt-filter-panel">
                <div class="form-group">
                    <label for="mnt-tipo">Tipo</label>
                    <select id="mnt-tipo">
                        <option value="">Todos</option>
                        <option value="tecnico">SPSP</option>
                        <option value="manutencao">Aferição</option>
                        <option value="geral">Geral</option>
                        <option value="biopet">BIOPET</option>
                        ${state.canRelatorioEspecial ? `<option value="carta">Carta de Visita</option>` : ''}
                    </select>
                </div>
                ${multiCheckFilterFieldHtml('Cidade', 'mnt-cidade', 'Todas')}
                ${isAdmGer ? multiCheckFilterFieldHtml('Técnico', 'mnt-tecnico') : ''}
            </div>
        </div>
        <div id="manutencao-list-container"></div>
    `;

    const filterPanel  = document.getElementById('mnt-filter-panel');
    const filterToggle = document.getElementById('mnt-filter-toggle');
    const isMobile = window.matchMedia('(max-width: 640px)').matches;
    let collapsed = isMobile;
    filterPanel.classList.toggle('collapsed', collapsed);
    filterToggle.textContent = collapsed ? 'Mostrar' : 'Ocultar';
    filterToggle.addEventListener('click', () => {
        collapsed = !collapsed;
        filterPanel.classList.toggle('collapsed', collapsed);
        filterToggle.textContent = collapsed ? 'Mostrar' : 'Ocultar';
    });

    const legendaToggle = document.getElementById('mnt-legenda-toggle');
    const legenda = document.getElementById('mnt-tipo-legenda');
    legendaToggle.addEventListener('click', () => {
        legenda.hidden = !legenda.hidden;
        legendaToggle.textContent = legenda.hidden ? '👁️ Mostrar legenda dos tipos' : '🙈 Ocultar legenda dos tipos';
    });

    const renderFiltered = () => {
        const search  = document.getElementById('mnt-search')?.value.trim().toLowerCase() || '';
        const tipo    = document.getElementById('mnt-tipo')?.value || '';
        const cidade  = (document.getElementById('mnt-cidade')?.value || '').split(',').filter(Boolean);
        const tecnico = (document.getElementById('mnt-tecnico')?.value || '').split(',').filter(Boolean);

        const filtered = normalized.filter((m) => {
            const matchSearch  = !search || [m.cliente, m.cidade, m.tecnico].some((v) => String(v || '').toLowerCase().includes(search));
            const matchTipo    = !tipo || (tipo === 'tecnico' ? m._tipo === 'tecnico'
                : m._tipo === 'manutencao' && (tipo === 'manutencao' ? !m.tipoRelatorio : m.tipoRelatorio === tipo));
            const matchCidade  = !cidade.length || cidade.includes(m.cidade);
            const matchTecnico = !tecnico.length || tecnico.includes(m.tecnico);
            return matchSearch && matchTipo && matchCidade && matchTecnico;
        });

        const container = document.getElementById('manutencao-list-container');
        if (!container) return;

        if (filtered.length === 0) {
            container.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔍</span><p>Nenhum relatório para os filtros selecionados.</p></div>`;
            return;
        }

        const sorted = [...filtered].sort((a, b) => Number(b.id) - Number(a.id));

        container.innerHTML = `<div class="visits-list">${sorted.map((m) => `
            <button type="button" class="proposal-card item-row" data-manutencao-id="${escapeHtml(m.id)}" data-tipo="${m._tipo}">
                <div class="item-body">
                    <div class="item-top">
                        <span class="item-name"><span class="item-name-icon" aria-hidden="true">${tipoIconSvg(m)}</span> ${escapeHtml(m.cliente || 'Cliente não informado')}</span>
                        <span class="mnt-tipo-badge mnt-tipo-badge-${tipoBadgeClass(m)}">${tipoLabel(m)}</span>
                    </div>
                    <div class="item-meta">${escapeHtml([m.cidade, titleCase(m.tecnico), m.data].filter(Boolean).join(' · ') || '-')}</div>
                    <div class="item-bottom">
                        ${m._pending ? '<span class="pending-badge" title="Aguardando conexão para enviar">⏳ Pendente</span>' : (m.pendenteAprovacao === 'Sim' ? '<span class="status-pill funil-status-proposta">Pendente de aprovação</span>' : '')}
                        ${state.canDelete ? `<span class="card-quick-edit-btn" role="button" tabindex="0" title="Excluir relatório" aria-label="Excluir relatório" data-mnt-delete="${escapeHtml(m.id)}" data-tipo="${m._tipo}">🗑️</span>` : ''}
                    </div>
                </div>
            </button>
        `).join('')}</div>`;

        container.querySelectorAll('[data-manutencao-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const page = btn.dataset.tipo === 'tecnico' ? 'relatorio-tecnico-detail' : 'manutencao-detail';
                navigateTo(page, { id: btn.dataset.manutencaoId });
            });
        });

        container.querySelectorAll('[data-mnt-delete]').forEach((el) => {
            const stop = (e) => e.stopPropagation();
            el.addEventListener('mousedown', stop);
            el.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = el.dataset.mntDelete;
                const tipo = el.dataset.tipo;
                const item = normalized.find((x) => String(x.id) === id && x._tipo === tipo);
                if (!(await confirmar({ titulo: 'Apagar este relatório?', texto: 'Não dá pra desfazer.', botao: 'Apagar relatório', resumo: item?.cliente || 'Cliente' }))) return;
                const action = tipo === 'tecnico' ? 'deleteRelatorioTecnico' : 'deleteManutencao';
                const r = await apagarComVerificacaoCampanha(action, id);
                if (r && r.status === 'success') {
                    const idx = normalized.findIndex((x) => String(x.id) === id && x._tipo === tipo);
                    if (idx > -1) normalized.splice(idx, 1);
                    if (tipo === 'tecnico') {
                        saveCache('relatoriosTecnicos', null);
                        if (Array.isArray(state.relatoriosTecnicos)) {
                            state.relatoriosTecnicos = state.relatoriosTecnicos.filter((x) => String(x.id || x.Id) !== id);
                        }
                    } else {
                        saveCache('manutencoes', null);
                        state.manutencoes = (state.manutencoes || []).filter((x) => String(x.id || x.Id) !== id);
                    }
                    showToast('Relatório apagado.');
                    renderFiltered();
                } else if (r && r.status !== 'cancelled') {
                    showToast((r && r.message) || 'Não foi possível apagar.', true);
                }
            });
        });
    };

    wireMultiCheckFilter({ triggerId: 'mnt-cidade-trigger', inputId: 'mnt-cidade', menuId: 'mnt-cidade-menu', options: availableCidades });
    if (isAdmGer) {
        wireMultiCheckFilter({ triggerId: 'mnt-tecnico-trigger', inputId: 'mnt-tecnico', menuId: 'mnt-tecnico-menu', options: availableTecnicos });
    }

    const _filterIds = ['mnt-search', 'mnt-tipo', 'mnt-cidade', 'mnt-tecnico'];
    const _textFilterIds = new Set(['mnt-search']);
    const _debouncedFilter = debounce(renderFiltered, 250);
    _filterIds.forEach((id) => {
        const isText = _textFilterIds.has(id);
        document.getElementById(id)?.addEventListener(isText ? 'input' : 'change', isText ? _debouncedFilter : renderFiltered);
    });
    document.getElementById('mnt-filter-clear')?.addEventListener('click', () => {
        _filterIds.forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
        syncMultiCheckFilterLabel('mnt-cidade-trigger', 'mnt-cidade');
        syncMultiCheckFilterLabel('mnt-tecnico-trigger', 'mnt-tecnico');
        renderFiltered();
    });

    document.getElementById('btn-new-manutencao')?.addEventListener('click', () => navigateTo('manutencao-new'));
    document.getElementById('btn-new-geral')?.addEventListener('click', () => navigateTo('manutencao-new', { tipoRelatorio: 'geral' }));
    document.getElementById('btn-new-biopet')?.addEventListener('click', () => navigateTo('manutencao-new', { tipoRelatorio: 'biopet' }));
    document.getElementById('btn-new-carta')?.addEventListener('click', () => navigateTo('manutencao-new', { tipoRelatorio: 'carta' }));
    document.getElementById('btn-new-rel-tecnico')?.addEventListener('click', () => navigateTo('relatorio-tecnico-new'));
    document.getElementById('btn-new-rel-tecnico-paulo')?.addEventListener('click', () => navigateTo('relatorio-tecnico-new', { tipoRelatorio: 'paulo' }));
    document.getElementById('mnt-nova-campanha')?.addEventListener('click', async () => {
        const { openGerarCampanhaManutencaoModal } = await import('./campanhas.js');
        openGerarCampanhaManutencaoModal();
    });
    document.getElementById('btn-ver-modelos')?.addEventListener('click', openModelosSalvosModal);
    // Variante celular do cabeçalho: "Modelos"/"Pedir Relatório" viram
    // botões só de ícone (mesma ação de sempre) e os 4 botões de criar
    // relatório colapsam num "+ Novo" só, que abre uma folha com as 4
    // opções — no desktop a tela é larga o bastante pros 6 botões numa
    // linha só, então essa variante fica escondida por CSS (ver
    // .mnt-actions-mobile, manutencao.css).
    document.getElementById('btn-ver-modelos-m')?.addEventListener('click', openModelosSalvosModal);
    document.getElementById('mnt-nova-campanha-m')?.addEventListener('click', async () => {
        const { openGerarCampanhaManutencaoModal } = await import('./campanhas.js');
        openGerarCampanhaManutencaoModal();
    });
    document.getElementById('btn-mnt-novo')?.addEventListener('click', openNovoRelatorioSheet);
    renderFiltered();
}

function openNovoRelatorioSheet() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay mnt-sheet-overlay';
    const opcoes = [
        { icon: '📋', titulo: 'Rel. SPSP', desc: 'Atendimento ao Grupo SPSP', onClick: () => navigateTo('relatorio-tecnico-new') },
        { icon: '✍️', titulo: 'SPSP - Paulo', desc: 'Variante com assinatura por desenho', onClick: () => navigateTo('relatorio-tecnico-new', { tipoRelatorio: 'paulo' }) },
        { icon: '🔧', titulo: 'Rel. de Aferição', desc: 'Com tabela de aferição de vazão', onClick: () => navigateTo('manutencao-new') },
        { icon: '📄', titulo: 'Rel. Geral', desc: 'Sem tabela de aferição', onClick: () => navigateTo('manutencao-new', { tipoRelatorio: 'geral' }) },
        { icon: '🧪', titulo: 'Rel. BIOPET', desc: 'Inspeção de concentração', onClick: () => navigateTo('manutencao-new', { tipoRelatorio: 'biopet' }) },
        ...(state.canRelatorioEspecial ? [{ icon: '✉️', titulo: 'Carta de Visita', desc: 'Carta formal — acesso restrito', onClick: () => navigateTo('manutencao-new', { tipoRelatorio: 'carta' }) }] : [])
    ];
    overlay.innerHTML = `
        <div class="modal-card mnt-sheet-card">
            <div class="mnt-sheet-handle" aria-hidden="true"></div>
            <h3 style="margin-top:0">Novo relatório</h3>
            ${opcoes.map((o, i) => `
                <button type="button" class="mnt-sheet-item" data-sheet-idx="${i}">
                    <span class="mnt-sheet-item-icon">${o.icon}</span>
                    <span class="mnt-sheet-item-text"><strong>${escapeHtml(o.titulo)}</strong><span>${escapeHtml(o.desc)}</span></span>
                    <span class="mnt-sheet-item-chevron" aria-hidden="true">›</span>
                </button>`).join('')}
        </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    overlay.querySelectorAll('[data-sheet-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const opcao = opcoes[Number(btn.dataset.sheetIdx)];
            close();
            opcao.onClick();
        });
    });
}

// Lista os modelos de tabela de aferição já salvos (ver comentário acima de
// MODELOS_SHEET_NAME no backend — pode ter mais de um por cliente, cada um
// com seu próprio Nome, ex.: "SPSP Marília 1"/"SPSP Marília 2" pra
// unidades diferentes do mesmo cliente). Antes disso não existia nenhum
// jeito de ver essa lista: só dava pra descobrir se um cliente tinha modelo
// abrindo o formulário dele e clicando em "Carregar modelo".
async function openModelosSalvosModal() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card mnt-modelos-modal">
            <div class="mnt-modelos-modal-header">
                <span class="mnt-modelos-modal-header-icon" aria-hidden="true">📋</span>
                <h3>Modelos salvos</h3>
                <button type="button" class="mnt-modal-close" id="mnt-modelos-close-x" aria-label="Fechar">✕</button>
            </div>
            <div class="mnt-modelos-modal-body">
                <p class="helper-text" style="margin:0 0 0.6rem">Carregue um modelo em um relatório novo.</p>
                <input type="text" id="mnt-modelos-search" class="form-input" placeholder="🔍 Buscar cliente ou modelo">
                <div class="mnt-modelos-chips" id="mnt-modelos-chips"></div>
                <div id="mnt-modelos-list">
                    ${inlineLoading()}
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    const closeAnyMenu = () => overlay.querySelectorAll('.mnt-modelo-menu.is-open').forEach((el) => el.classList.remove('is-open'));
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) { close(); return; }
        if (!e.target.closest('.mnt-modelo-menu-wrap')) closeAnyMenu();
    });
    overlay.querySelector('#mnt-modelos-close-x').addEventListener('click', close);

    const listEl = overlay.querySelector('#mnt-modelos-list');
    const chipsEl = overlay.querySelector('#mnt-modelos-chips');
    let modelos = [];   // Relatório de Manutenção (Aferição/BIOPET, distinguidos por mo.tipoRelatorio)
    let tecnicos = [];  // Relatório Técnico (SPSP)
    try {
        const [rM, rT] = await Promise.all([
            callAPI('getManutencaoModelos', { user: state.currentUser }).catch(() => null),
            callAPI('getRelatorioTecnicoModelos', { user: state.currentUser }).catch(() => null)
        ]);
        modelos = (rM && rM.status === 'success' ? rM.modelos : []) || [];
        tecnicos = (rT && rT.status === 'success' ? rT.modelos : []) || [];
    } catch (error) {
        listEl.innerHTML = `<p class="helper-text">Não foi possível carregar os modelos agora.</p>`;
        return;
    }
    const byNome = (a, b) => String(a.cliente || '').localeCompare(String(b.cliente || ''), 'pt-BR') || String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR');
    modelos.sort(byNome);
    tecnicos.sort(byNome);

    const searchEl = () => overlay.querySelector('#mnt-modelos-search');
    let activeFilter = 'todos'; // todos | spsp | afericao | biopet | carta
    const isAfericao = (mo) => mo.tipoRelatorio !== 'biopet' && mo.tipoRelatorio !== 'carta';

    // Chips com contagem por tipo (Todos/SPSP/Aferição/BIOPET) — só mostra a
    // chip de um tipo que não tem nenhum modelo se for "Todos" (sempre
    // visível); os outros somem em vez de ficar uma pílula morta "X 0".
    const renderChips = () => {
        const nSpsp = tecnicos.length;
        const nAfericao = modelos.filter(isAfericao).length;
        const nBiopet = modelos.filter((mo) => mo.tipoRelatorio === 'biopet').length;
        const nCarta = modelos.filter((mo) => mo.tipoRelatorio === 'carta').length;
        const chip = (key, label, count) => (count > 0 || key === 'todos')
            ? `<button type="button" class="mnt-modelos-chip${activeFilter === key ? ' is-active' : ''}" data-filter="${key}">${label} <span class="mnt-modelos-chip-count">${count}</span></button>`
            : '';
        chipsEl.innerHTML = [
            chip('todos', 'Todos', nSpsp + nAfericao + nBiopet + nCarta),
            chip('spsp', 'SPSP', nSpsp),
            chip('afericao', 'Aferição', nAfericao),
            chip('biopet', 'BIOPET', nBiopet),
            chip('carta', 'Carta', nCarta)
        ].join('');
        chipsEl.querySelectorAll('[data-filter]').forEach((btn) => {
            btn.addEventListener('click', () => {
                activeFilter = btn.dataset.filter;
                renderChips();
                renderList(searchEl().value);
            });
        });
    };

    const renderList = (filterText) => {
        const q = (filterText || '').toLowerCase();
        const match = (mo) => !q || String(mo.cliente || '').toLowerCase().includes(q) || String(mo.nome || '').toLowerCase().includes(q);
        const mostra = (key) => activeFilter === 'todos' || activeFilter === key;
        const fT = mostra('spsp') ? tecnicos.filter(match) : [];
        const fMAfericao = mostra('afericao') ? modelos.filter(isAfericao).filter(match) : [];
        const fMBiopet = mostra('biopet') ? modelos.filter((mo) => mo.tipoRelatorio === 'biopet').filter(match) : [];
        const fMCarta = mostra('carta') ? modelos.filter((mo) => mo.tipoRelatorio === 'carta').filter(match) : [];

        if (fT.length === 0 && fMAfericao.length === 0 && fMBiopet.length === 0 && fMCarta.length === 0) {
            listEl.innerHTML = `<p class="helper-text">${(tecnicos.length + modelos.length) === 0 ? 'Nenhum modelo salvo ainda. Salve um na tela de um relatório novo/edição.' : 'Nenhum modelo encontrado.'}</p>`;
            return;
        }

        const rowHtml = (mo, { icon, iconClass, tipoLabel, kind }) => {
            const nomeDifere = mo.nome && mo.nome.trim().toLowerCase() !== String(mo.cliente || '').trim().toLowerCase();
            const dadosCarta = mo.tipoRelatorio === 'carta' ? parseModeloCartaJson(mo.itensTabela) : null;
            const infoLine = kind === 'tecnico'
                ? (nomeDifere ? `Cliente: ${escapeHtml(mo.cliente || '-')}` : tipoLabel)
                : dadosCarta
                ? `${nomeDifere ? `Cliente: ${escapeHtml(mo.cliente || '-')} · ` : ''}${escapeHtml(dadosCarta.cnpj || dadosCarta.unidadeNome || 'Carta de Visita')}${mo.atualizadoEm ? ` · ${escapeHtml(mo.atualizadoEm)}` : ''}`
                : `${nomeDifere ? `Cliente: ${escapeHtml(mo.cliente || '-')} · ` : ''}${safeParseJson(mo.itensTabela, []).length} item(ns)${mo.atualizadoEm ? ` · ${escapeHtml(mo.atualizadoEm)}` : ''}`;
            return `
                <div class="mnt-modelo-list-row">
                    <span class="mnt-modelo-list-icon ${iconClass}" aria-hidden="true">${icon}</span>
                    <div class="mnt-modelo-list-info">
                        <strong>${escapeHtml(mo.nome || mo.cliente || '-')}</strong>
                        <span class="helper-text">${infoLine}</span>
                    </div>
                    <div class="mnt-modelo-list-actions">
                        <button type="button" class="mini-button mnt-modelo-use-btn" data-kind="${kind}" data-id="${escapeHtml(String(mo.id))}">Usar</button>
                        <div class="mnt-modelo-menu-wrap">
                            <button type="button" class="mnt-modelo-menu-toggle" data-kind="${kind}" data-id="${escapeHtml(String(mo.id))}" aria-label="Mais ações">⋮</button>
                            <div class="mnt-modelo-menu">
                                <button type="button" class="mnt-modelo-menu-rename" data-kind="${kind}" data-id="${escapeHtml(String(mo.id))}">✏️ Renomear</button>
                                <button type="button" class="mnt-modelo-menu-delete" data-kind="${kind}" data-id="${escapeHtml(String(mo.id))}">🗑️ Excluir</button>
                            </div>
                        </div>
                    </div>
                </div>`;
        };

        listEl.innerHTML =
            (fT.length ? `<p class="mnt-modelo-group-label">RELATÓRIO SPSP</p>${fT.map((mo) => rowHtml(mo, { icon: '📋', iconClass: 'mnt-modelo-icon-spsp', tipoLabel: 'Relatório SPSP', kind: 'tecnico' })).join('')}` : '')
            + (fMAfericao.length ? `<p class="mnt-modelo-group-label">RELATÓRIO DE AFERIÇÃO</p>${fMAfericao.map((mo) => rowHtml(mo, { icon: '🔧', iconClass: 'mnt-modelo-icon-afericao', kind: 'manutencao' })).join('')}` : '')
            + (fMBiopet.length ? `<p class="mnt-modelo-group-label">RELATÓRIO BIOPET</p>${fMBiopet.map((mo) => rowHtml(mo, { icon: '🧪', iconClass: 'mnt-modelo-icon-biopet', kind: 'manutencao' })).join('')}` : '')
            + (fMCarta.length ? `<p class="mnt-modelo-group-label">CARTA DE VISITA</p>${fMCarta.map((mo) => rowHtml(mo, { icon: '✉️', iconClass: 'mnt-modelo-icon-carta', kind: 'manutencao' })).join('')}` : '');

        const findModelo = (kind, id) => (kind === 'tecnico' ? tecnicos : modelos).find((x) => String(x.id) === id);

        listEl.querySelectorAll('.mnt-modelo-use-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mo = findModelo(btn.dataset.kind, btn.dataset.id);
                if (!mo) return;
                close();
                if (btn.dataset.kind === 'tecnico') {
                    let dados;
                    try { dados = JSON.parse(mo.dados || '{}'); } catch (e) { dados = {}; }
                    dados.cliente = mo.cliente;
                    navigateTo('relatorio-tecnico-new', { prefillModelo: JSON.stringify(dados) });
                } else if (mo.tipoRelatorio === 'carta') {
                    navigateTo('manutencao-new', { tipoRelatorio: 'carta', prefillCartaModeloId: mo.id });
                } else {
                    navigateTo('manutencao-new', {
                        prefillCliente: mo.cliente, prefillItens: mo.itensTabela, prefillModeloNome: mo.nome,
                        ...(mo.tipoRelatorio ? { tipoRelatorio: mo.tipoRelatorio } : {})
                    });
                }
            });
        });

        listEl.querySelectorAll('.mnt-modelo-menu-toggle').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const menu = btn.parentElement.querySelector('.mnt-modelo-menu');
                const wasOpen = menu.classList.contains('is-open');
                closeAnyMenu();
                menu.classList.toggle('is-open', !wasOpen);
            });
        });

        // Reusa promptModeloNome (já existe pro "Salvar como modelo" do
        // formulário) — passar o id força atualizar essa linha específica
        // mesmo mudando o nome, em vez de criar um modelo duplicado (ver
        // comentário em handleSaveManutencaoModelo/handleSaveRelatorioTecnicoModelo).
        listEl.querySelectorAll('.mnt-modelo-menu-rename').forEach((btn) => {
            btn.addEventListener('click', async () => {
                closeAnyMenu();
                const kind = btn.dataset.kind;
                const mo = findModelo(kind, btn.dataset.id);
                if (!mo) return;
                const novoNome = await promptModeloNome(mo.nome || mo.cliente);
                if (novoNome === null) return;
                const action = kind === 'tecnico' ? 'saveRelatorioTecnicoModelo' : 'saveManutencaoModelo';
                const payload = kind === 'tecnico'
                    ? { id: mo.id, cliente: mo.cliente, nome: novoNome, dados: mo.dados, user: state.currentUser }
                    : { id: mo.id, cliente: mo.cliente, nome: novoNome, itensTabela: mo.itensTabela, tipoRelatorio: mo.tipoRelatorio, user: state.currentUser };
                const r = await callAPI(action, payload).catch(() => null);
                if (r && r.status === 'success') {
                    mo.nome = r.modelo.nome;
                    showToast('Modelo renomeado.');
                    renderList(searchEl().value);
                } else {
                    showToast((r && r.message) || 'Não foi possível renomear o modelo.', true);
                }
            });
        });

        listEl.querySelectorAll('.mnt-modelo-menu-delete').forEach((btn) => {
            btn.addEventListener('click', async () => {
                closeAnyMenu();
                const kind = btn.dataset.kind;
                const mo = findModelo(kind, btn.dataset.id);
                if (!mo) return;
                if (!(await confirmar({ titulo: 'Apagar este modelo?', texto: 'Essa ação não pode ser desfeita.', botao: 'Apagar modelo', resumo: mo.nome || mo.cliente || '' }))) return;
                const action = kind === 'tecnico' ? 'deleteRelatorioTecnicoModelo' : 'deleteManutencaoModelo';
                const r = await callAPI(action, { id: mo.id, user: state.currentUser }).catch(() => null);
                if (r && r.status === 'success') {
                    if (kind === 'tecnico') tecnicos = tecnicos.filter((x) => String(x.id) !== String(mo.id));
                    else modelos = modelos.filter((x) => String(x.id) !== String(mo.id));
                    showToast('Modelo apagado.');
                    renderChips();
                    renderList(searchEl().value);
                } else {
                    showToast((r && r.message) || 'Não foi possível apagar o modelo.', true);
                }
            });
        });
    };
    renderChips();
    renderList('');
    searchEl().addEventListener('input', (e) => renderList(e.target.value));
}

// Pede um nome pro modelo antes de salvar (ver "Salvar como modelo" no
// formulário) — resolve com o texto digitado, ou null se cancelado.
function promptModeloNome(defaultValue) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card" style="text-align:left">
                <h3 style="margin-top:0">Nome do modelo</h3>
                <p class="helper-text" style="margin:-0.4rem 0 0.9rem">Salvar de novo com o mesmo nome atualiza esse modelo. Um nome diferente cria um novo — útil pra guardar mais de um modelo do mesmo cliente (ex.: "SPSP Marília 1", "SPSP Marília 2").</p>
                <div class="form-group full-width">
                    <input type="text" id="mnt-modelo-nome-input" class="form-input" value="${escapeHtml(defaultValue || '')}">
                </div>
                <div class="form-actions full-width" style="display:flex;gap:0.5rem;margin-top:0.5rem">
                    <button type="button" class="secondary-button" id="mnt-modelo-nome-cancel">Cancelar</button>
                    <button type="button" class="primary-button" id="mnt-modelo-nome-confirm">Salvar</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        const close = (value) => { overlay.remove(); resolve(value); };
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
        const input = overlay.querySelector('#mnt-modelo-nome-input');
        input.focus();
        input.select();
        overlay.querySelector('#mnt-modelo-nome-cancel').addEventListener('click', () => close(null));
        overlay.querySelector('#mnt-modelo-nome-confirm').addEventListener('click', () => close(input.value.trim() || defaultValue));
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(input.value.trim() || defaultValue); } });
    });
}

// Cliente com mais de um modelo salvo — deixa escolher qual carregar em vez
// de adivinhar. Resolve com o modelo escolhido, ou null se cancelado.
function pickModeloFromMatches(matches) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card" style="text-align:left">
                <h3 style="margin-top:0">Qual modelo carregar?</h3>
                <p class="helper-text" style="margin:-0.4rem 0 0.9rem">Esse cliente tem ${matches.length} modelos salvos.</p>
                <div id="mnt-modelo-pick-list"></div>
                <div class="form-actions full-width" style="margin-top:0.75rem">
                    <button type="button" class="secondary-button" id="mnt-modelo-pick-cancel">Cancelar</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        const close = (value) => { overlay.remove(); resolve(value); };
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
        overlay.querySelector('#mnt-modelo-pick-cancel').addEventListener('click', () => close(null));
        const listEl = overlay.querySelector('#mnt-modelo-pick-list');
        listEl.innerHTML = matches.map((mo, idx) => {
            const itens = safeParseJson(mo.itensTabela, []);
            return `
                <div class="mnt-modelo-list-row" data-idx="${idx}">
                    <div class="mnt-modelo-list-info">
                        <strong>${escapeHtml(mo.nome || mo.cliente || '-')}</strong>
                        <span class="helper-text">${itens.length} item(ns)</span>
                    </div>
                    <button type="button" class="mini-button mnt-modelo-pick-btn" data-idx="${idx}">Carregar</button>
                </div>
            `;
        }).join('');
        listEl.querySelectorAll('.mnt-modelo-pick-btn').forEach((btn) => {
            btn.addEventListener('click', () => close(matches[Number(btn.dataset.idx)]));
        });
    });
}

export async function renderManutencaoPage() {
    const _navOk = navegacaoAtiva();
    ensureManutencaoStyles();
    const mainContent = document.getElementById('main-content');

    let _tecnicos = loadCache('relatoriosTecnicos') || [];
    const paint = () => {
        const el = document.getElementById('main-content');
        if (el && state.currentPage === 'manutencao') {
            fillManutencaoContent(el, combinarRelatorios(state.manutencoes, _tecnicos));
        }
    };
    const refreshBoth = async () => {
        const [rm, rt] = await Promise.all([getManutencoes(), getRelatoriosTecnicosLite()]);
        if (rm.status === 'success') state.manutencoes = rm.manutencoes || [];
        _tecnicos = rt;
        paint();
    };

    const cachedRaw = loadCache('manutencoes');
    const cached = (Array.isArray(cachedRaw) && cachedRaw.length > 0) ? cachedRaw : null;
    if (cached || _tecnicos.length) {
        state.manutencoes = cached || state.manutencoes || [];
        paint();
        addScrollTop();
        initPullToRefresh(refreshBoth);
        refreshBoth();
        return;
    }

    mainContent.innerHTML = skeletonList(5);
    const [result, tecnicos] = await Promise.all([getManutencoes(), getRelatoriosTecnicosLite()]);
    if (!_navOk()) return;
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao carregar relatórios.')}</p>`;
        return;
    }
    state.manutencoes = result.manutencoes || [];
    _tecnicos = tecnicos;
    paint();
    addScrollTop();
    initPullToRefresh(refreshBoth);
}

const MESES_POR_EXTENSO = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

// "28/09/2026" -> "28 de Setembro de 2026" (texto da carta); valor fora do
// formato esperado volta cru, pra nunca sumir um dado digitado torto.
function formatDataPorExtenso(value) {
    const mt = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(value || '').trim());
    if (!mt) return escapeHtml(value || '');
    const mes = MESES_POR_EXTENSO[Number(mt[2]) - 1];
    if (!mes) return escapeHtml(value || '');
    return `${Number(mt[1])} de ${mes} de ${mt[3]}`;
}

// Imagens fixas da carta (recortadas do modelo em PDF da Hygicare): logo do
// topo e carimbo com a assinatura, que sai igual em toda carta.
const CARTA_LOGO_URL = '/img/carta-logo.png';
const CARTA_CARIMBO_URL = '/img/carta-carimbo.jpg';

// O modelo original é em Calibri — Carlito tem as mesmas medidas e cobre
// aparelho que não tem Calibri instalado (Android, Linux). Só carrega quando
// uma carta aparece na tela.
function ensureCartaFont() {
    if (document.getElementById('carta-font')) return;
    const link = document.createElement('link');
    link.id = 'carta-font';
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Carlito:wght@400;700&display=swap';
    document.head.appendChild(link);
}

// A folha já tem as margens do modelo em PDF; a página impressa precisa de
// margem zero. O @page de manutencao.css (12mm/14mm, dos outros relatórios)
// é global, e @page nomeado (page: carta) não pegou no Chrome — então,
// só enquanto imprime uma carta, entra uma regra @page por cima. Vale pro
// botão PDF e pro Ctrl+P.
let _cartaPrintBound = false;
function addCartaPrintPageStyle() {
    if (!document.querySelector('.mnt-carta-folha') || document.getElementById('carta-print-page')) return;
    const style = document.createElement('style');
    style.id = 'carta-print-page';
    style.textContent = '@page { size: A4; margin: 0; }';
    document.head.appendChild(style);
}
function bindCartaPrintPage() {
    if (_cartaPrintBound) return;
    _cartaPrintBound = true;
    window.addEventListener('beforeprint', addCartaPrintPageStyle);
    window.addEventListener('afterprint', () => document.getElementById('carta-print-page')?.remove());
}

// A folha tem largura fixa de A4 (pra tela e PDF baterem); no celular ela
// é reduzida pra caber na largura sem rolar de lado. Usa transform:scale e
// não CSS zoom: no iPhone o zoom encolhia a folha mas o Safari aumentava o
// texto de volta (ajuste automático de fonte), e as linhas se sobrepunham.
// transform não muda o espaço ocupado, então a altura do wrap é ajustada
// na mão. Na impressão o CSS desfaz tudo (transform/altura).
let _cartaResizeBound = false;
function fitCartaFolha() {
    const wrap = document.querySelector('.mnt-carta-wrap');
    const folha = wrap && wrap.querySelector('.mnt-carta-folha');
    if (!wrap || !folha) return;
    const larguraFolha = folha.offsetWidth || 794;
    const escala = Math.max(0.3, Math.min(1, wrap.clientWidth / larguraFolha));
    if (escala < 1) {
        folha.style.transform = `scale(${escala})`;
        folha.style.transformOrigin = 'top left';
        wrap.style.height = `${Math.ceil(folha.offsetHeight * escala)}px`;
    } else {
        folha.style.transform = '';
        wrap.style.height = '';
    }
}

// "TASKI PROFI: aferido na diluição 1/50" -> nome do produto (antes do
// primeiro ":") e diluição (1/50, 1:20…) em negrito, como no modelo.
function cartaProdutoHtml(linha) {
    const { nome, descricao } = splitProdutoCarta(linha);
    const descHtml = escapeHtml(descricao).replace(/(\d+\s*[/:]\s*\d+)/g, '<strong>$1</strong>');
    if (!nome) return descHtml;
    return `<strong>${escapeHtml(nome)}:</strong>${descHtml ? ' ' + descHtml : ''}`;
}

function splitProdutoCarta(linha) {
    const s = String(linha || '').trim();
    const i = s.indexOf(':');
    // ":" na posição 0 ou dentro de uma diluição ("1:20") não é separador
    // de nome — só conta quando tem texto que não é número antes.
    if (i > 0 && !/^\d+\s*$/.test(s.slice(0, i))) {
        return { nome: s.slice(0, i).trim(), descricao: s.slice(i + 1).trim() };
    }
    return { nome: '', descricao: s };
}

function joinProdutoCarta(nome, descricao) {
    const n = String(nome || '').trim();
    const d = String(descricao || '').trim();
    if (n && d) return `${n}: ${d}`;
    return n || d;
}

// Corpo da carta — mesmo layout do modelo em PDF (logo, destinatário,
// unidade, datas, produtos, assinatura com carimbo e rodapé da empresa).
function cartaFolhaHtml(d) {
    const contato = String(d.contato || '').trim().replace(/\.+$/, '');
    return `
        <div class="mnt-carta-wrap">
            <div class="mnt-carta-folha">
                <div class="mnt-carta-corpo">
                    <img class="mnt-carta-logo" src="${CARTA_LOGO_URL}" alt="Hygicare">
                    <p class="mnt-carta-b">Bauru, ${formatDataPorExtenso(d.documentoData)}.</p>
                    <div class="mnt-carta-mt">
                        <p class="mnt-carta-b">Ao ${escapeHtml(d.destinatario)}</p>
                        <p class="mnt-carta-b">A/c: ${escapeHtml(contato)}${contato ? '.' : ''}</p>
                        <p>E-mail: ${escapeHtml(d.contatoEmail)}</p>
                        <p>Telefone: ${escapeHtml(d.contatoTelefone)}</p>
                    </div>
                    <p class="mnt-carta-titulo">RELATÓRIO DE VISITAS E AFERIÇÕES</p>
                    <p class="mnt-carta-just">Informamos que foi realizada a visita preventiva e a aferição dos produtos na seguinte unidade:</p>
                    <div class="mnt-carta-mt">
                        <p class="mnt-carta-b">UNIDADE: ${escapeHtml(d.unidadeNome)}</p>
                        <p><strong>Endereço:</strong> ${escapeHtml(d.endereco)}</p>
                        <p><strong>CNPJ:</strong> ${escapeHtml(d.cnpj)}</p>
                    </div>
                    <p class="mnt-carta-b mnt-carta-mt">Datas da Visitas:</p>
                    <ul class="mnt-carta-list">${d.datasVisitas.map((x) => `<li class="mnt-carta-b">${escapeHtml(x)}</li>`).join('')}</ul>
                    <p class="mnt-carta-b mnt-carta-mt">Produtos aferidos:</p>
                    <p class="mnt-carta-mt">Durante a visita, realizamos as aferições das diluições conforme abaixo:</p>
                    <ul class="mnt-carta-list">${d.produtosAferidos.map((x) => `<li>${cartaProdutoHtml(x)}</li>`).join('')}</ul>
                    <p class="mnt-carta-mt">Estamos à disposição para quaisquer dúvidas ou esclarecimentos adicionais.</p>
                    <p class="mnt-carta-gap">Estamos à disposição para qualquer esclarecimento adicional.</p>
                    <p class="mnt-carta-b mnt-carta-gap">${escapeHtml(d.assinanteNome)}</p>
                    <p>${escapeHtml(d.assinanteCargo)}</p>
                    ${d.incluirCarimbo !== false ? `<img class="mnt-carta-carimbo" src="${CARTA_CARIMBO_URL}" alt="Carimbo e assinatura Hygicare">` : ''}
                </div>
                <div class="mnt-carta-rodape">
                    <strong>Hygicare Produtos de Higiene Ltda EPP. - DISTRIBUIDOR AUTORIZADO DIVERSEY</strong>
                    <span>Rua Dr. Jose Ranieri, 9-41 Jd- Cruzeiro do Sul - CEP: 17030-370 Bauru/SP e-mail: comercial@hygicare.com.br - Tel/Fax: 14 3879 7040<br>CNPJ: 08.159.080/0001-34 - Inscrição Estadual: 209.376.609.111</span>
                </div>
            </div>
        </div>`;
}

// "Carta de Visita" — carta formal no mesmo layout do modelo em PDF da
// Hygicare, bem diferente do grid+tabela+assinatura-em-canvas dos outros
// tipos — função própria, mesmo padrão do renderCartaFormPage abaixo.
function renderCartaDetailPage(mainContent, m) {
    const d = parseDadosCarta(m.dadosCarta);
    ensureCartaFont();

    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Manutenção', page: 'manutencao' }, { label: m.cliente || 'Carta de Visita' }])}
        <div class="page-header compact-header no-print mnt-page-header">
            <button type="button" class="mini-button" id="back-manutencao">Voltar</button>
            <h2>Carta de Visita</h2>
            <div class="header-actions-group">
                ${m.cliente ? `<button type="button" class="mini-button mini-button-icon" id="manutencao-c360" aria-label="Cliente 360°" title="Ver histórico completo do cliente">${actionIcon('user')}</button>` : ''}
                <button type="button" class="mini-button" id="edit-manutencao">Editar</button>
                <button type="button" class="mini-button" id="duplicate-manutencao" title="Nova carta com os mesmos dados">Duplicar</button>
                <button type="button" class="mini-button" id="print-manutencao" aria-label="Imprimir ou salvar em PDF" title="Imprimir ou salvar em PDF">${actionIcon('file', 15)} PDF</button>
                <button type="button" class="mini-button mini-button-icon mini-button-whatsapp" id="share-manutencao-whatsapp" aria-label="Compartilhar no WhatsApp" title="Compartilhar no WhatsApp">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
                </button>
                ${state.canDelete ? `<button type="button" class="mini-button mini-button-icon mini-button-danger" id="delete-manutencao" aria-label="Apagar" title="Apagar">${actionIcon('trash')}</button>` : ''}
            </div>
        </div>
        ${cartaFolhaHtml(d)}
    `;

    fitCartaFolha();
    // A fonte da carta (Carlito) chega depois e muda a altura da folha.
    document.fonts?.ready.then(fitCartaFolha).catch(() => {});
    document.querySelectorAll('.mnt-carta-folha img').forEach((img) => img.addEventListener('load', fitCartaFolha));
    bindCartaPrintPage();
    if (!_cartaResizeBound) {
        _cartaResizeBound = true;
        window.addEventListener('resize', fitCartaFolha);
    }

    document.getElementById('back-manutencao').addEventListener('click', () => navigateTo('manutencao'));
    document.getElementById('manutencao-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: m.cliente }));
    document.getElementById('edit-manutencao').addEventListener('click', () => navigateTo('manutencao-edit', { manutencao: m }));
    // Duplicar leva tudo menos as datas (que mudam a cada visita).
    document.getElementById('duplicate-manutencao')?.addEventListener('click', () => {
        const { documentoData, datasVisitas, ...resto } = d;
        navigateTo('manutencao-new', {
            tipoRelatorio: 'carta', prefillCliente: m.cliente, prefillCidade: m.cidade,
            prefillDadosCarta: JSON.stringify(resto)
        });
    });
    document.getElementById('print-manutencao').addEventListener('click', () => {
        const sanitize = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '-').trim();
        const originalTitle = document.title;
        // Nome do arquivo no "Salvar como PDF" vem do <title> no momento do
        // print — mas o Edge às vezes ignora isso e "adivinha" um nome lendo
        // o conteúdo da página (inclusive dado da unidade/cidade), de forma
        // inconsistente. Em vez de depender disso, já monta aqui o mesmo
        // padrão rico que o Edge tentava adivinhar, só que de forma
        // confiável — a partir dos dados reais da carta.
        const ruaUnidade = String(d.endereco || '').split(',')[0].replace(/^(Rua|Av\.?|Avenida|Alameda|Al\.)\s+/i, '').trim();
        const partes = [
            'Relatório de Visita',
            sanitize(m.cliente),
            sanitize(d.documentoData),
            ruaUnidade ? `Unidade ${sanitize(ruaUnidade)}` : '',
            sanitize(m.cidade)
        ].filter(Boolean);
        document.title = partes.join(' - ');
        const restoreTitle = () => { document.title = originalTitle; window.removeEventListener('afterprint', restoreTitle); };
        window.addEventListener('afterprint', restoreTitle);
        // Já põe a margem zero aqui — o Safari do iPhone nem sempre dispara
        // beforeprint antes de montar a prévia.
        addCartaPrintPageStyle();
        window.print();
        setTimeout(restoreTitle, 3000);
    });
    document.getElementById('share-manutencao-whatsapp').addEventListener('click', () => {
        const text = `*Carta de Visita - ${m.cliente}*\nUnidade: ${d.unidadeNome || '-'}\nData: ${d.documentoData || '-'}\nDatas da visita: ${d.datasVisitas.join(', ') || '-'}`;
        shareWhatsApp(text);
    });
    document.getElementById('delete-manutencao')?.addEventListener('click', async () => {
        if (!(await confirmar({ titulo: 'Apagar esta carta de visita?', texto: 'Essa ação não pode ser desfeita.', botao: 'Apagar' }))) return;
        const r = await apagarComVerificacaoCampanha('deleteManutencao', m.id);
        if (r.status === 'cancelled') return;
        if (r.status === 'success') {
            state.manutencoes = state.manutencoes.filter((item) => String(item.id) !== String(m.id));
            saveCache('manutencoes', state.manutencoes);
            showToast('Carta apagada.');
            navigateTo('manutencao');
        } else {
            showToast((r && r.message) || 'Erro ao apagar.', true);
        }
    });
}

export async function renderManutencaoDetailPage(id) {
    const _navOk = navegacaoAtiva();
    ensureManutencaoStyles();
    const mainContent = document.getElementById('main-content');
    if (!state.manutencoes.find((m) => String(m.Id || m.id) === String(id))) {
        mainContent.innerHTML = skeletonDetail(10);
    }
    // A lista deixa um botão de "voltar ao topo" pra trás (só o próprio
    // addScrollTop remove o anterior, e essa página não chama de novo).
    document.getElementById('page-scroll-top')?.remove();

    const [result, fdResult] = await Promise.all([getManutencaoById(id), ensureFormData()]);
    if (!_navOk()) return;
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Relatório não encontrado.')}</p>`;
        return;
    }

    const logoEmpresa = (fdResult.data && fdResult.data.logoEmpresa) || '';
    const m = normalizeManutencao(result.manutencao);
    state.currentManutencao = m;
    if (m.tipoRelatorio === 'carta') { renderCartaDetailPage(mainContent, m); return; }
    const isAdmin = (state.currentUser?.profile || '').toLowerCase() === 'admin';
    const jaAssinado = !!(m.assinaturaTecnico && m.assinaturaCliente);
    const itens = safeParseJson(m.itensTabela, []);

    let statusKey = 'nao-assinado';
    let statusLabel = 'Não assinado';
    if (m.pendenteAprovacao === 'Sim') { statusKey = 'pendente'; statusLabel = 'Pendente de aprovação'; }
    else if (jaAssinado) { statusKey = 'assinado'; statusLabel = 'Assinado'; }

    const isGeral = m.tipoRelatorio === 'geral';
    const isBiopet = m.tipoRelatorio === 'biopet';
    const reportTitulo = isBiopet ? 'Relatório de Inspeção de Concentração' : isGeral ? 'Relatório Geral' : 'Relatório de Aferição';
    const TIPOS_MANUTENCAO = ['Preventiva', 'Corretiva', 'Aferição'];
    const afericaoRowsHtml = itens.length ? itens.map((i) => `
        <tr>
            <td>${escapeHtml(i.equipamento || '-')}</td>
            <td>${escapeHtml(i.produto || '-')}</td>
            <td>${escapeHtml(i.diluicao || '-')}</td>
            <td class="${i.aferido === 'Sim' ? 'mnt-aferido-sim' : ''}">${i.aferido === 'Sim' ? '✓ Sim' : escapeHtml(i.aferido || '-')}</td>
        </tr>
    `).join('') : '<tr><td colspan="4" class="mnt-afericao-empty">Sem itens registrados.</td></tr>';

    const hasObservacao = !!(m.observacao && m.observacao.trim());

    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Manutenção', page: 'manutencao' }, { label: m.cliente || 'Relatório' }])}
        <div class="page-header compact-header no-print mnt-page-header">
            <button type="button" class="mini-button" id="back-manutencao">Voltar</button>
            <h2>Detalhes do Relatório</h2>
            <div class="header-actions-group">
                ${m.cliente ? `<button type="button" class="mini-button mini-button-icon" id="manutencao-c360" aria-label="Cliente 360°" title="Ver histórico completo do cliente">${actionIcon('user')}</button>` : ''}
                <button type="button" class="mini-button" id="edit-manutencao">Editar</button>
                <button type="button" class="mini-button" id="duplicate-manutencao" title="Novo relatório com os mesmos dados">Duplicar</button>
                <button type="button" class="mini-button" id="print-manutencao" aria-label="Imprimir ou salvar em PDF" title="Imprimir ou salvar em PDF">${actionIcon('file', 15)} PDF</button>
                <button type="button" class="mini-button mini-button-icon mini-button-whatsapp" id="share-manutencao-whatsapp" aria-label="Compartilhar no WhatsApp" title="Compartilhar no WhatsApp">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
                </button>
                ${state.canDelete ? `<button type="button" class="mini-button mini-button-icon mini-button-danger" id="delete-manutencao" aria-label="Apagar" title="Apagar">${actionIcon('trash')}</button>` : ''}
            </div>
        </div>
        ${m.pendenteAprovacao === 'Sim' ? `
        <div class="alert-banner no-print">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#F59E0B" stroke-width="2" stroke-linecap="round" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            <span style="flex:1">Este relatório foi editado após ser assinado e está pendente de aprovação.</span>
            ${isAdmin ? '<button type="button" class="mini-button" id="approve-manutencao" style="margin-left:0.5rem">Aprovar</button>' : ''}
        </div>` : ''}
        <div class="mnt-report">
            <div class="mnt-report-header">
                <div class="mnt-report-header-main">
                    ${logoEmpresa ? `<img class="mnt-report-logo" src="${escapeHtml(logoEmpresa)}" alt="Logo da empresa">` : ''}
                    <div>
                        <strong class="mnt-report-brand">Hygicare</strong>
                        <div class="mnt-report-title">${escapeHtml(reportTitulo)}</div>
                    </div>
                </div>
                <span class="mnt-status-badge mnt-status-${statusKey}"><span class="mnt-status-dot" aria-hidden="true"></span>${statusLabel}</span>
            </div>
            <div class="mnt-report-docnum">Nº ${escapeHtml(formatDocNumber(m.id))}</div>
            <div class="mnt-report-body">
                <div class="mnt-report-section">
                    <div class="mnt-grid-2x2">
                        <div class="mnt-field"><span class="mnt-field-label">Cliente</span><span class="mnt-field-value">${escapeHtml(titleCase(m.cliente) || '-')}</span></div>
                        <div class="mnt-field"><span class="mnt-field-label">Cidade</span><span class="mnt-field-value">${escapeHtml(titleCase(m.cidade) || '-')}</span></div>
                        <div class="mnt-field"><span class="mnt-field-label">Técnico</span><span class="mnt-field-value">${escapeHtml(titleCase(m.tecnico) || '-')}</span></div>
                        <div class="mnt-field"><span class="mnt-field-label">Data</span><span class="mnt-field-value">${escapeHtml(m.data || '-')}</span></div>
                    </div>
                </div>
                ${isBiopet ? `
                <div class="mnt-report-section">
                    <p class="mnt-section-title">Tipo de Manutenção</p>
                    <div class="mnt-tipo-mnt-checklist">
                        ${TIPOS_MANUTENCAO.map((t) => `<span class="mnt-tipo-mnt-item${m.tipoManutencao === t ? ' is-marked' : ''}"><span class="mnt-tipo-mnt-box" aria-hidden="true">${m.tipoManutencao === t ? '✕' : ''}</span>${escapeHtml(t.toUpperCase())}</span>`).join('')}
                    </div>
                </div>` : ''}
                ${isGeral ? '' : `
                <div class="mnt-report-section">
                    <p class="mnt-section-title">Aferição de Vazão</p>
                    <div style="overflow-x:auto">
                        <table class="mnt-afericao-table">
                            <thead><tr><th>Equipamento</th><th>Produto</th><th>Diluição</th><th>Aferido</th></tr></thead>
                            <tbody>${afericaoRowsHtml}</tbody>
                        </table>
                    </div>
                </div>`}
                <div class="mnt-report-section">
                    <p class="mnt-section-title">Observação</p>
                    <div class="mnt-observacao-block ${hasObservacao ? 'mnt-observacao-filled' : 'mnt-observacao-empty'}">${hasObservacao ? escapeHtml(m.observacao) : '<em>Nenhuma observação registrada.</em>'}</div>
                </div>
                <div class="mnt-report-section">
                    <p class="mnt-section-title">Assinaturas</p>
                    <div class="mnt-signatures-grid">
                        <div class="mnt-signature-block">
                            <p class="mnt-signature-role">Funcionário Empresa</p>
                            <div class="mnt-signature-box">${m.assinaturaTecnico ? `<img src="${escapeHtml(m.assinaturaTecnico)}" alt="Assinatura do técnico">` : ''}</div>
                            <p class="mnt-signature-name">${escapeHtml(titleCase(m.tecnico) || 'Técnico')}</p>
                        </div>
                        <div class="mnt-signature-block">
                            <p class="mnt-signature-role">Funcionário Cliente</p>
                            <div class="mnt-signature-box">${m.assinaturaCliente ? `<img src="${escapeHtml(m.assinaturaCliente)}" alt="Assinatura do cliente">` : ''}</div>
                            <p class="mnt-signature-name">${escapeHtml(m.clienteAssinanteNome ? m.clienteAssinanteNome : (titleCase(m.cliente) || 'Cliente'))}</p>
                            ${m.clienteAssinanteFuncao ? `<p class="mnt-signature-funcao">${escapeHtml(m.clienteAssinanteFuncao)}</p>` : ''}
                        </div>
                    </div>
                </div>
            </div>
            ${isBiopet ? `
            <div class="mnt-report-company-footer">
                <strong>Hygicare Produtos de Higiene Ltda. EPP. — DISTRIBUIDOR AUTORIZADO DIVERSEY</strong>
                <span>Rua Dr. Jose Ranieri, 9-41 Jd. Cruzeiro do Sul — CEP: 17030-370 Bauru/SP — e-mail: hygicare@terra.com.br</span>
                <span>Tel./Fax: 14 3227-9444</span>
            </div>` : ''}
            <div class="mnt-report-footer">
                <span>${escapeHtml(window.location.origin)}</span>
                <span>Gerado em ${new Date().toLocaleString('pt-BR')}</span>
            </div>
        </div>
        ${(m.fotos && m.fotos.length) ? `
        <div class="mnt-report-fotos">
            <p class="mnt-section-title">Fotos — ${escapeHtml(m.cliente || '')}</p>
            <div class="mnt-fotos-grid mnt-fotos-grid-view">
                ${m.fotos.map((id) => `<a href="${driveViewUrl(id)}" target="_blank" rel="noopener" class="mnt-foto-thumb"><img src="${driveThumbUrl(id)}" alt="Foto do relatório" loading="lazy"></a>`).join('')}
            </div>
        </div>` : ''}
    `;

    document.getElementById('back-manutencao').addEventListener('click', () => navigateTo('manutencao'));
    document.getElementById('manutencao-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: m.cliente }));
    document.getElementById('edit-manutencao').addEventListener('click', () => navigateTo('manutencao-edit', { manutencao: m }));
    // "Duplicar": novo relatório já com cliente, cidade e a tabela de
    // aferição (Equipamento/Produto/Diluição) deste; o "Aferido" de cada
    // linha nasce em branco porque é resultado de cada visita.
    document.getElementById('duplicate-manutencao')?.addEventListener('click', () => {
        const itensBase = itens.map((i) => ({ equipamento: i.equipamento, produto: i.produto, diluicao: i.diluicao }));
        navigateTo('manutencao-new', {
            prefillCliente: m.cliente,
            prefillCidade: m.cidade,
            prefillItens: JSON.stringify(itensBase)
        });
    });
    document.getElementById('print-manutencao').addEventListener('click', () => {
        // O nome sugerido no diálogo "Salvar como PDF" vem do <title> da
        // página no momento do print — troca só pra essa hora e volta
        // depois, senão a aba do app fica com esse nome errado.
        const sanitize = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '-').trim();
        const originalTitle = document.title;
        document.title = `${reportTitulo} - ${sanitize(m.cliente)} - ${sanitize(m.data)}`;
        const restoreTitle = () => { document.title = originalTitle; window.removeEventListener('afterprint', restoreTitle); };
        window.addEventListener('afterprint', restoreTitle);
        window.print();
        setTimeout(restoreTitle, 3000);
    });
    document.getElementById('share-manutencao-whatsapp').addEventListener('click', () => {
        const text = `*${reportTitulo} - ${m.cliente}*\nCidade: ${m.cidade || '-'}\nTécnico: ${m.tecnico || '-'}\nData: ${m.data || '-'}\nObservação: ${m.observacao || '-'}`;
        shareWhatsApp(text);
    });
    document.getElementById('approve-manutencao')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        setSaving(true, btn, 'Aprovando...');
        const result2 = await callAPI('approveManutencao', { id: m.id, user: state.currentUser });
        if (result2 && result2.status === 'success') {
            showToast('Relatório aprovado.');
            saveCache('manutencoes', null);
            state.manutencoes = [];
            navigateTo('manutencao-detail', { id: m.id });
        } else {
            showToast((result2 && result2.message) || 'Não foi possível aprovar.', true);
            setSaving(false, btn);
        }
    });
    document.getElementById('delete-manutencao')?.addEventListener('click', async (event) => {
        if (!(await confirmar({ titulo: 'Apagar este relatório?', texto: 'Essa ação não pode ser desfeita.', botao: 'Apagar relatório', resumo: m.cliente || 'Cliente' }))) return;
        const btn = event.currentTarget;
        setSaving(true, btn, 'Apagando...');
        const result2 = await apagarComVerificacaoCampanha('deleteManutencao', m.id);
        if (result2 && result2.status === 'success') {
            state.manutencoes = state.manutencoes.filter((item) => String(item.id) !== String(m.id));
            saveCache('manutencoes', state.manutencoes);
            showToast('Relatório apagado.');
            navigateTo('manutencao');
        } else if (result2 && result2.status !== 'cancelled') {
            showToast((result2 && result2.message) || 'Não foi possível apagar o relatório.', true);
            setSaving(false, btn);
        } else {
            setSaving(false, btn);
        }
    });
}

function itemRowHtml(item = {}, isBiopet = false) {
    // BIOPET registra o valor medido de verdade (ex.: "2,5%"), não um
    // Sim/Não — o resto do app (Aferição/Geral) continua com o select
    // binário de sempre.
    const aferidoFieldHtml = isBiopet
        ? `<input type="text" placeholder="Aferido (%)" class="mnt-item-aferido" value="${escapeHtml(item.aferido || '')}">`
        : `<select class="mnt-item-aferido">
            <option value="" ${!item.aferido ? 'selected' : ''}>Aferido?</option>
            <option value="Sim" ${item.aferido === 'Sim' ? 'selected' : ''}>Sim</option>
            <option value="Não" ${item.aferido === 'Não' ? 'selected' : ''}>Não</option>
        </select>`;
    return `
    <div class="mnt-item-row" data-item-row>
        <input type="text" placeholder="Equipamento" class="mnt-item-equipamento" value="${escapeHtml(item.equipamento || '')}">
        <input type="text" placeholder="Produto" class="mnt-item-produto" value="${escapeHtml(item.produto || '')}">
        <input type="text" placeholder="Diluição" class="mnt-item-diluicao" value="${escapeHtml(item.diluicao || '')}">
        ${aferidoFieldHtml}
        <button type="button" class="mini-button mini-button-danger mnt-item-remove" aria-label="Remover linha">×</button>
    </div>`;
}

function bindItemRowRemove(container) {
    container.querySelectorAll('.mnt-item-remove').forEach((btn) => {
        if (btn.dataset.bound) return;
        btn.dataset.bound = '1';
        btn.addEventListener('click', () => btn.closest('[data-item-row]')?.remove());
    });
}

function collectItens(container) {
    const rows = Array.from(container.querySelectorAll('[data-item-row]'));
    return rows.map((row) => ({
        equipamento: row.querySelector('.mnt-item-equipamento').value.trim(),
        produto: row.querySelector('.mnt-item-produto').value.trim(),
        diluicao: row.querySelector('.mnt-item-diluicao').value.trim(),
        aferido: row.querySelector('.mnt-item-aferido').value.trim()
    })).filter((i) => i.equipamento || i.produto || i.diluicao || i.aferido);
}

// Assinatura desenhada na tela (dedo no celular, mouse no desktop) — Pointer
// Events cobre os dois com o mesmo código. O canvas nasce em CSS (100% de
// largura, altura fixa) mas o <canvas> por padrão desenha numa resolução
// interna fixa (300x150) — sem ajustar width/height reais pro tamanho
// exibido (considerando devicePixelRatio), o traço sai borrado/esticado.
function bindSignaturePad(canvas) {
    const ctx = canvas.getContext('2d');
    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * ratio;
    canvas.height = rect.height * ratio;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#1a1a1a';

    let drawing = false;
    let last = null;
    const pos = (e) => {
        const r = canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    canvas.addEventListener('pointerdown', (e) => {
        drawing = true;
        canvas.setPointerCapture(e.pointerId);
        last = pos(e);
        canvas.dataset.signed = '1';
    });
    canvas.addEventListener('pointermove', (e) => {
        if (!drawing) return;
        const p = pos(e);
        ctx.beginPath();
        ctx.moveTo(last.x, last.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        last = p;
    });
    const stop = () => { drawing = false; };
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointerleave', stop);
    canvas.addEventListener('pointercancel', stop);
}

function clearSignaturePad(canvas) {
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    canvas.dataset.signed = '';
}

// Alternativa ao desenho à mão: digita o nome e ele vira uma assinatura
// cursiva no mesmo canvas (mesmo dataset.signed, mesmo toDataURL no envio —
// pro resto do app não tem diferença nenhuma de uma assinatura desenhada).
// A fonte (Dancing Script, carregada no <head> do index.html) pode não estar
// pronta ainda no primeiro toque de tecla, por isso o load() aqui antes de
// desenhar; document.fonts já cacheia a promise internamente, então chamar
// de novo a cada tecla não refaz o download.
function renderTypedSignature(canvas, text) {
    const draw = () => {
        const ctx = canvas.getContext('2d');
        const ratio = window.devicePixelRatio || 1;
        const w = canvas.width / ratio;
        const h = canvas.height / ratio;
        ctx.clearRect(0, 0, w, h);
        const nome = text.trim();
        if (!nome) { canvas.dataset.signed = ''; return; }
        ctx.fillStyle = '#1a2b4a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        let fontSize = Math.min(h * 0.56, 46);
        ctx.font = `700 ${fontSize}px "Dancing Script", cursive`;
        while (fontSize > 14 && ctx.measureText(nome).width > w - 24) {
            fontSize -= 2;
            ctx.font = `700 ${fontSize}px "Dancing Script", cursive`;
        }
        ctx.fillText(nome, w / 2, h / 2 + fontSize * 0.08);
        canvas.dataset.signed = '1';
    };
    document.fonts.load('700 46px "Dancing Script"').then(draw).catch(draw);
}

// Editar um relatório que já tem assinatura salva pré-carrega o traço no
// canvas — se o usuário não mexer nele, o valor é reenviado igual no
// submit; se clicar em "Limpar", o dataset.signed some e a assinatura sai
// do relatório.
function loadSignatureIntoCanvas(canvas, dataUrl) {
    if (!dataUrl) return;
    const img = new Image();
    img.onload = () => {
        const ratio = window.devicePixelRatio || 1;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width / ratio, canvas.height / ratio);
        canvas.dataset.signed = '1';
    };
    img.src = dataUrl;
}

function signaturePadToDataUrl(canvas) {
    return canvas.dataset.signed ? canvas.toDataURL('image/png') : '';
}

const DADOS_CARTA_PADRAO = () => ({
    destinatario: '', contato: '', contatoEmail: '', contatoTelefone: '',
    unidadeNome: '', endereco: '', cnpj: '', documentoData: '',
    datasVisitas: [], produtosAferidos: [], assinanteNome: '', assinanteCargo: 'Auxiliar Técnico',
    incluirCarimbo: true
});

function parseDadosCarta(value) {
    try {
        const parsed = JSON.parse(value || '{}');
        return { ...DADOS_CARTA_PADRAO(), ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch (e) {
        return DADOS_CARTA_PADRAO();
    }
}

// Modelos de Carta que já vêm no app (as duas unidades da TOMOSON, tirados
// dos PDFs que a Hygicare usa hoje). Aparecem junto dos modelos salvos na
// planilha; um modelo salvo com o mesmo nome toma o lugar do padrão.
const PRODUTOS_TOMOSON = [
    'TASKI PROFI: aferido na diluição 1/50',
    'VIREX Detergente Health: aferido na diluição 1/20',
    'J-FLEX Oxivir Five: diluição automática verificada diretamente na embalagem'
];
const MODELOS_CARTA_PADRAO = [
    {
        id: 'padrao-tomoson-0001', nome: 'TOMOSON · Rua Tiradentes (0001-92)', cliente: 'TOMOSON', cidade: 'Araçatuba',
        dados: {
            destinatario: 'TOMOSON CENTRO DE DIAGNÓSTICOS POR IMAGEM', contato: 'Regiane', contatoEmail: '', contatoTelefone: '',
            unidadeNome: 'TOMOSON - Centro de Diagnósticos por Imagem', endereco: 'Rua Tiradentes, 879 - Vila Mendonca - Araçatuba',
            cnpj: '55.755.995/0001-92', produtosAferidos: PRODUTOS_TOMOSON,
            assinanteCargo: 'Auxiliar Técnico', incluirCarimbo: true
        }
    },
    {
        id: 'padrao-tomoson-0002', nome: 'TOMOSON · Rua Floriano Peixoto (0002-73)', cliente: 'TOMOSON', cidade: 'Araçatuba',
        dados: {
            destinatario: 'TOMOSON CENTRO DE DIAGNÓSTICOS POR IMAGEM', contato: 'Regiane', contatoEmail: '', contatoTelefone: '',
            unidadeNome: 'TOMOSON - Centro de Diagnósticos por Imagem', endereco: 'Rua Floriano Peixoto, 497 - Vila Mendonca - Araçatuba',
            cnpj: '55.755.995/0002-73', produtosAferidos: PRODUTOS_TOMOSON,
            assinanteCargo: 'Auxiliar Técnico', incluirCarimbo: true
        }
    }
];

// ItensTabela de um modelo de Carta guarda um objeto (dadosCarta sem as
// datas), não a lista de itens dos outros tipos — safeParseJson só aceita
// lista, por isso o leitor próprio.
function parseModeloCartaJson(value) {
    try {
        const o = JSON.parse(value || '{}');
        return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
    } catch (e) {
        return {};
    }
}

// dd/mm/aaaa <-> aaaa-mm-dd (input type=date). Valor torto volta vazio no
// input em vez de quebrar a tela.
function cartaDataParaInput(display) {
    const mt = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(display || '').trim());
    return mt ? `${mt[3]}-${mt[2].padStart(2, '0')}-${mt[1].padStart(2, '0')}` : '';
}
function cartaDataDoInput(value) {
    const mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    return mt ? `${mt[3]}/${mt[2]}/${mt[1]}` : '';
}
function cartaHoje() {
    const now = new Date();
    return `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
}

function cartaProdutoRowHtml(linha) {
    const { nome, descricao } = splitProdutoCarta(linha);
    // Um cartão por produto (título "Produto N" via contador de CSS) — no
    // celular os dois campos empilhados soltos não deixavam claro qual
    // descrição era de qual produto.
    return `<div class="mnt-carta-prod-row">
        <div class="mnt-carta-prod-head">
            <span class="mnt-carta-prod-num"></span>
            <button type="button" class="mnt-carta-x carta-prod-remove" aria-label="Remover produto">×</button>
        </div>
        <div class="mnt-carta-prod-fields">
            <label><span>Produto</span><input type="text" class="carta-prod-nome" value="${escapeHtml(nome)}" placeholder="ex.: TASKI PROFI"></label>
            <label><span>Como foi aferido</span><input type="text" class="carta-prod-desc" value="${escapeHtml(descricao)}" placeholder="ex.: aferido na diluição 1/50"></label>
        </div>
    </div>`;
}

// "Carta de Visita" é estruturalmente bem diferente dos outros tipos (carta
// formal, sem tabela de aferição/assinatura em canvas) — função própria em
// vez de espremer mais um branch no formulário genérico abaixo, que já tem
// Aferição/Geral/BIOPET entrelaçados.
async function renderCartaFormPage(record, options) {
    const _navOk = navegacaoAtiva();
    ensureManutencaoStyles();
    const mainContent = document.getElementById('main-content');
    const isEdit = Boolean(record && (record.Id || record.id));
    const m = isEdit ? normalizeManutencao(record) : normalizeManutencao({});
    let d = parseDadosCarta(m.dadosCarta);
    if (!isEdit) {
        // Vindo de "Duplicar" (detalhe) — tudo menos as datas.
        if (options && options.prefillDadosCarta) {
            d = { ...d, ...parseDadosCarta(options.prefillDadosCarta), documentoData: '', datasVisitas: [] };
        }
        if (options && options.prefillCliente) m.cliente = options.prefillCliente;
        if (options && options.prefillCidade) m.cidade = options.prefillCidade;
        // Carta nova sai sempre no nome de quem está usando o app (o técnico
        // que fez a visita) — nem "Duplicar" nem modelo trocam isso.
        d.assinanteNome = state.currentUser?.name || d.assinanteNome || '';
        if (!d.documentoData) d.documentoData = cartaHoje();
        if (!d.datasVisitas.length) d.datasVisitas = [cartaHoje()];
    }

    const [fdResult, modelosResult] = await Promise.all([
        ensureFormData(),
        callAPI('getManutencaoModelos', { user: state.currentUser }).catch(() => null)
    ]);
    if (!_navOk()) return;
    const clientes = (fdResult.data && fdResult.data.clientes) || [];
    const salvos = ((modelosResult && modelosResult.status === 'success' ? modelosResult.modelos : []) || [])
        .filter((mo) => mo.tipoRelatorio === 'carta')
        .map((mo) => ({ id: String(mo.id), nome: mo.nome || mo.cliente, cliente: mo.cliente, dados: parseModeloCartaJson(mo.itensTabela), salvo: true }));
    const nomesSalvos = new Set(salvos.map((mo) => String(mo.nome).trim().toLowerCase()));
    const modelos = [...salvos, ...MODELOS_CARTA_PADRAO.filter((mo) => !nomesSalvos.has(mo.nome.toLowerCase()))]
        .sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
    // Modelo carregado na tela — "Salvar como modelo" sugere o mesmo nome
    // (atualiza esse modelo) e manda o id quando o nome não muda.
    let modeloAtual = null;
    if (!isEdit && options && options.prefillCartaModeloId) {
        modeloAtual = modelos.find((mo) => mo.id === String(options.prefillCartaModeloId)) || null;
    }

    let datas = d.datasVisitas.slice();

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-carta-form">Voltar</button>
            <h2>${isEdit ? 'Editar Carta de Visita' : 'Nova Carta de Visita'}</h2>
        </div>
        <form id="carta-form" class="card form-card form-layout mnt-carta-form">
            ${!isEdit ? `
            <div class="form-group full-width mnt-carta-modelo-bar">
                <label for="carta-modelo">Modelo</label>
                <select id="carta-modelo">
                    <option value="">— Sem modelo —</option>
                    ${modelos.map((mo) => `<option value="${escapeHtml(mo.id)}">${escapeHtml(mo.nome)}</option>`).join('')}
                </select>
                <p class="helper-text">Escolha um modelo e tudo é preenchido; normalmente só muda a data.</p>
            </div>` : ''}
            <div class="form-group full-width">
                <label for="carta-cliente">Cliente</label>
                <div class="searchable-select">
                    <input type="text" id="carta-cliente" value="${escapeHtml(m.cliente)}" placeholder="Busque ou digite o cliente" autocomplete="off" required>
                    <div class="searchable-select-menu" id="carta-cliente-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="carta-cidade">Cidade</label>
                <input type="text" id="carta-cidade" value="${escapeHtml(m.cidade)}">
            </div>
            <div class="form-group">
                <label for="carta-data-doc">Data do documento</label>
                <input type="date" id="carta-data-doc" value="${escapeHtml(cartaDataParaInput(d.documentoData))}">
            </div>

            <p class="mnt-carta-form-sec full-width">Destinatário</p>
            <div class="form-group full-width">
                <label for="carta-destinatario">Ao</label>
                <input type="text" id="carta-destinatario" value="${escapeHtml(d.destinatario)}" placeholder="Ex.: TOMOSON CENTRO DE DIAGNÓSTICOS POR IMAGEM">
            </div>
            <div class="form-group full-width">
                <label for="carta-contato">A/c</label>
                <input type="text" id="carta-contato" value="${escapeHtml(d.contato)}">
            </div>
            <div class="form-group">
                <label for="carta-contato-email">E-mail</label>
                <input type="email" id="carta-contato-email" value="${escapeHtml(d.contatoEmail)}" placeholder="(opcional)">
            </div>
            <div class="form-group">
                <label for="carta-contato-telefone">Telefone</label>
                <input type="text" id="carta-contato-telefone" value="${escapeHtml(d.contatoTelefone)}" placeholder="(opcional)">
            </div>

            <p class="mnt-carta-form-sec full-width">Unidade</p>
            <div class="form-group full-width">
                <label for="carta-unidade">Unidade</label>
                <input type="text" id="carta-unidade" value="${escapeHtml(d.unidadeNome)}" placeholder="Ex.: TOMOSON - Centro de Diagnósticos por Imagem">
            </div>
            <div class="form-group full-width">
                <label for="carta-endereco">Endereço</label>
                <input type="text" id="carta-endereco" value="${escapeHtml(d.endereco)}">
            </div>
            <div class="form-group">
                <label for="carta-cnpj">CNPJ</label>
                <input type="text" id="carta-cnpj" value="${escapeHtml(d.cnpj)}">
            </div>

            <p class="mnt-carta-form-sec full-width">Datas da visita</p>
            <div class="form-group full-width">
                <div class="mnt-carta-chips" id="carta-datas-chips"></div>
                <p class="helper-text" style="margin:0 0 0.4rem;text-align:left">Toque numa data pra corrigi-la.</p>
                <div class="mnt-carta-date-row">
                    <input type="date" id="carta-nova-data" aria-label="Data da visita">
                    <button type="button" class="mnt-carta-add" id="carta-add-data">+ Adicionar data</button>
                </div>
            </div>

            <p class="mnt-carta-form-sec full-width">Produtos aferidos</p>
            <div class="form-group full-width">
                <p class="helper-text" style="margin:0 0 0.4rem;text-align:left">O produto sai em negrito; a diluição (ex.: 1/50) também.</p>
                <div id="carta-produtos">${(d.produtosAferidos.length ? d.produtosAferidos : ['']).map(cartaProdutoRowHtml).join('')}</div>
                <button type="button" class="mnt-carta-add" id="carta-add-produto">+ Adicionar produto</button>
            </div>

            <p class="mnt-carta-form-sec full-width">Assinatura</p>
            <div class="form-group">
                <label for="carta-assinante-nome">Técnico</label>
                <input type="text" id="carta-assinante-nome" value="${escapeHtml(d.assinanteNome)}">
            </div>
            <div class="form-group">
                <label for="carta-assinante-cargo">Cargo</label>
                <input type="text" id="carta-assinante-cargo" value="${escapeHtml(d.assinanteCargo)}">
            </div>
            <div class="form-group full-width">
                <label class="mnt-carta-check"><input type="checkbox" id="carta-carimbo" ${d.incluirCarimbo !== false ? 'checked' : ''}> Incluir carimbo e assinatura da Hygicare</label>
            </div>

            <div class="form-actions full-width mnt-carta-actions">
                <button type="button" class="secondary-button" id="cancel-carta-form">Cancelar</button>
                <button type="button" class="secondary-button" id="save-carta-modelo">💾 Salvar como modelo</button>
                <button type="submit" id="save-carta" class="primary-button">Salvar</button>
            </div>
        </form>
    `;

    const $ = (id) => document.getElementById(id);

    const renderDatas = () => {
        $('carta-datas-chips').innerHTML = datas.length
            ? datas.map((x, i) => `<span class="mnt-carta-chip"><button type="button" class="mnt-carta-chip-edit" data-idx="${i}">${escapeHtml(x)}</button><button type="button" class="mnt-carta-x" data-idx="${i}" aria-label="Remover data">×</button></span>`).join('')
            : '<span class="helper-text">Nenhuma data adicionada.</span>';
        $('carta-datas-chips').querySelectorAll('.mnt-carta-x').forEach((btn) => {
            btn.addEventListener('click', () => { datas.splice(Number(btn.dataset.idx), 1); renderDatas(); });
        });
        // Tocar na data (não no ×) carrega ela de volta no campo pra
        // corrigir — remove da lista, o usuário ajusta e clica em
        // "Adicionar data" de novo.
        $('carta-datas-chips').querySelectorAll('.mnt-carta-chip-edit').forEach((btn) => {
            btn.addEventListener('click', () => {
                const idx = Number(btn.dataset.idx);
                $('carta-nova-data').value = cartaDataParaInput(datas[idx]);
                datas.splice(idx, 1);
                renderDatas();
                $('carta-nova-data').focus();
            });
        });
    };
    renderDatas();
    // Antes o "Adicionar data" era um input de data invisível por cima do
    // botão (change = adiciona direto) — em browsers/touch reais isso
    // falhava ao tentar adicionar uma 2ª data (o reset de valor via
    // setTimeout atrapalhava o picker nativo reabrir). Agora é um campo de
    // data normal + botão separado: o usuário escolhe a data e confirma
    // com um clique (ou Enter), sem depender do evento 'change' nativo.
    const addDataAtual = () => {
        const v = cartaDataDoInput($('carta-nova-data').value);
        if (!v) return;
        if (!datas.includes(v)) datas.push(v);
        datas.sort((a, b) => cartaDataParaInput(a).localeCompare(cartaDataParaInput(b)));
        $('carta-nova-data').value = '';
        renderDatas();
    };
    $('carta-add-data').addEventListener('click', addDataAtual);
    $('carta-nova-data').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addDataAtual(); }
    });

    const produtosEl = $('carta-produtos');
    const bindProdutoRemove = () => {
        produtosEl.querySelectorAll('.carta-prod-remove').forEach((btn) => {
            btn.onclick = () => {
                btn.closest('.mnt-carta-prod-row').remove();
                if (!produtosEl.children.length) { produtosEl.insertAdjacentHTML('beforeend', cartaProdutoRowHtml('')); bindProdutoRemove(); }
            };
        });
    };
    bindProdutoRemove();
    $('carta-add-produto').addEventListener('click', () => {
        produtosEl.insertAdjacentHTML('beforeend', cartaProdutoRowHtml(''));
        bindProdutoRemove();
        produtosEl.lastElementChild.querySelector('input').focus();
    });

    const setVal = (id, v) => { $(id).value = v || ''; };
    const aplicarModelo = (mo) => {
        const md = { ...DADOS_CARTA_PADRAO(), ...(mo.dados || {}) };
        if (mo.cliente) setVal('carta-cliente', mo.cliente);
        if (mo.cidade && !$('carta-cidade').value.trim()) setVal('carta-cidade', mo.cidade);
        setVal('carta-destinatario', md.destinatario);
        setVal('carta-contato', md.contato);
        setVal('carta-contato-email', md.contatoEmail);
        setVal('carta-contato-telefone', md.contatoTelefone);
        setVal('carta-unidade', md.unidadeNome);
        setVal('carta-endereco', md.endereco);
        setVal('carta-cnpj', md.cnpj);
        setVal('carta-assinante-cargo', md.assinanteCargo);
        $('carta-carimbo').checked = md.incluirCarimbo !== false;
        produtosEl.innerHTML = (md.produtosAferidos.length ? md.produtosAferidos : ['']).map(cartaProdutoRowHtml).join('');
        bindProdutoRemove();
    };
    if (modeloAtual) {
        aplicarModelo(modeloAtual);
        if ($('carta-modelo')) $('carta-modelo').value = modeloAtual.id;
    }
    $('carta-modelo')?.addEventListener('change', (e) => {
        const mo = modelos.find((x) => x.id === e.target.value);
        modeloAtual = mo || null;
        if (mo) aplicarModelo(mo);
    });

    initializeSearchableInput({
        input: $('carta-cliente'), menu: $('carta-cliente-menu'),
        items: clientes.map(clienteSearchItem), allowFreeText: true,
        onSelect: (nome) => {
            const c = findClienteByNome(clientes, nome);
            if (c && c.cidade) $('carta-cidade').value = c.cidade;
        }
    });

    const coletarDados = () => ({
        destinatario: $('carta-destinatario').value.trim(),
        contato: $('carta-contato').value.trim(),
        contatoEmail: $('carta-contato-email').value.trim(),
        contatoTelefone: $('carta-contato-telefone').value.trim(),
        unidadeNome: $('carta-unidade').value.trim(),
        endereco: $('carta-endereco').value.trim(),
        cnpj: $('carta-cnpj').value.trim(),
        documentoData: cartaDataDoInput($('carta-data-doc').value),
        datasVisitas: datas.slice(),
        produtosAferidos: Array.from(produtosEl.querySelectorAll('.mnt-carta-prod-row'))
            .map((row) => joinProdutoCarta(row.querySelector('.carta-prod-nome').value, row.querySelector('.carta-prod-desc').value))
            .filter(Boolean),
        assinanteNome: $('carta-assinante-nome').value.trim(),
        assinanteCargo: $('carta-assinante-cargo').value.trim(),
        incluirCarimbo: $('carta-carimbo').checked
    });

    $('save-carta-modelo').addEventListener('click', async () => {
        const clienteVal = $('carta-cliente').value.trim();
        if (!clienteVal) { showToast('Informe o cliente antes de salvar o modelo.', true); return; }
        const sugestao = (modeloAtual && modeloAtual.nome) || clienteVal;
        const nome = await promptModeloNome(sugestao);
        if (nome === null) return;
        const btn = $('save-carta-modelo');
        setSaving(true, btn, 'Salvando...');
        const mesmoModelo = modeloAtual && modeloAtual.salvo && modeloAtual.nome === nome;
        const r = await callAPI('saveManutencaoModelo', {
            ...(mesmoModelo ? { id: modeloAtual.id } : {}),
            cliente: clienteVal, nome, tipoRelatorio: 'carta',
            itensTabela: JSON.stringify(coletarDados()), user: state.currentUser
        }).catch(() => null);
        setSaving(false, btn);
        if (r && r.status === 'success') {
            const novo = { id: String(r.modelo.id), nome: r.modelo.nome, cliente: r.modelo.cliente, dados: parseModeloCartaJson(r.modelo.itensTabela), salvo: true };
            const idx = modelos.findIndex((x) => x.id === novo.id || (x.nome.toLowerCase() === novo.nome.toLowerCase()));
            if (idx >= 0) modelos[idx] = novo; else modelos.push(novo);
            modeloAtual = novo;
            showToast('Modelo salvo.');
        } else {
            showToast((r && r.message) || 'Não foi possível salvar o modelo.', true);
        }
    });

    const goBack = () => navigateTo(isEdit ? 'manutencao-detail' : 'manutencao', isEdit ? { id: m.id } : {});
    $('back-carta-form').addEventListener('click', goBack);
    $('cancel-carta-form').addEventListener('click', goBack);

    $('carta-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = $('save-carta');
        const clienteVal = $('carta-cliente').value.trim();
        if (!clienteVal) { showToast('Informe o cliente.', true); return; }
        const dadosCarta = coletarDados();
        if (!dadosCarta.documentoData) { showToast('Informe a data do documento.', true); return; }
        setSaving(true, button, 'Salvando...');
        const payload = {
            cliente: clienteVal, cidade: $('carta-cidade').value.trim(),
            tipoRelatorio: 'carta', dadosCarta, user: state.currentUser
        };

        if (isEdit) {
            const result = await attemptOrQueue('updateManutencao', { id: m.id, ...payload }, { entity: 'manutencao', tempId: m.id });
            if (result && result.status === 'success') {
                const idx = state.manutencoes.findIndex((item) => String(item.id) === String(m.id));
                if (idx >= 0) { state.manutencoes[idx] = normalizeManutencao(result.manutencao); saveCache('manutencoes', state.manutencoes); }
                showToast('Carta atualizada.');
                navigateTo('manutencao-detail', { id: m.id });
            } else if (result && result.status === 'queued') {
                showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                navigateTo('manutencao-detail', { id: m.id });
            } else {
                showToast((result && result.message) || 'Erro ao salvar. Tente novamente.', true);
                setSaving(false, button);
            }
        } else {
            const tempId = 'temp_' + Date.now();
            const result = await attemptOrQueue('createManutencao', payload, { entity: 'manutencao', tempId });
            if (result && result.status === 'success') {
                saveCache('manutencoes', null);
                state.manutencoes = [];
                showToast('Carta criada com sucesso.');
                navigateTo('manutencao');
            } else if (result && result.status === 'queued') {
                showToast('Sem conexão — a carta foi salva no aparelho e será enviada quando a conexão voltar.');
                navigateTo('manutencao');
            } else {
                showToast((result && result.message) || 'Erro ao salvar. Tente novamente.', true);
                setSaving(false, button);
            }
        }
    });
}

export async function renderManutencaoFormPage(record, options) {
    const _navOk = navegacaoAtiva();
    ensureManutencaoStyles();
    const mainContent = document.getElementById('main-content');
    const isEdit = Boolean(record && (record.Id || record.id));
    const m = isEdit ? normalizeManutencao(record) : normalizeManutencao({});
    const isCarta = isEdit ? m.tipoRelatorio === 'carta' : !!(options && options.tipoRelatorio === 'carta');
    if (isCarta) { return renderCartaFormPage(record, options); }
    const isAdmin = (state.currentUser?.profile || '').toLowerCase() === 'admin';
    // Tipo é decidido na criação (options.tipoRelatorio) e não muda depois —
    // uma edição sempre segue o que já está gravado no registro.
    const isGeral = isEdit ? m.tipoRelatorio === 'geral' : !!(options && options.tipoRelatorio === 'geral');
    const isBiopet = isEdit ? m.tipoRelatorio === 'biopet' : !!(options && options.tipoRelatorio === 'biopet');
    const formTitulo = isEdit ? 'Editar Relatório' : (isBiopet ? 'Novo Relatório BIOPET' : isGeral ? 'Novo Relatório Geral' : 'Novo Relatório de Aferição');
    const TIPOS_MANUTENCAO = ['Preventiva', 'Corretiva', 'Aferição'];

    // Rascunho salvo de uma visita anterior a esta tela (ver mntDraftKey
    // acima) — só relevante numa criação nova, nunca numa edição. Só
    // aplica se a pessoa confirmar clicando em "Continuar rascunho" (ver
    // wiring mais abaixo); só ficar sabendo que existe não já sobrescreve
    // nada na tela.
    const draftTipo = isBiopet ? 'biopet' : isGeral ? 'geral' : 'afericao';
    const existingDraft = !isEdit ? loadMntDraft(draftTipo) : null;

    // Vindo de "Usar" no modal de modelos salvos (ver openModelosSalvosModal)
    // — pré-preenche cliente e a tabela de aferição só na criação, nunca
    // sobrescrevendo uma edição em andamento. currentModeloNome acompanha
    // qual modelo está "carregado" na tela: reaparece pré-preenchido se a
    // pessoa clicar em "Salvar como modelo" de novo sem mudar de ideia — o
    // upsert no backend é por Cliente+Nome, então manter o mesmo nome
    // atualiza esse modelo específico; digitar um nome diferente cria um
    // novo (ex.: carregar "SPSP Marília 1", ajustar e salvar como "SPSP
    // Marília 2" em vez de sobrescrever o 1).
    let currentModeloNome = null;
    if (!isEdit && options && options.prefillCliente) {
        m.cliente = options.prefillCliente;
        if (options.prefillCidade) m.cidade = options.prefillCidade;
        if (options.prefillObservacao) m.observacao = options.prefillObservacao;
        currentModeloNome = options.prefillModeloNome || null;
    }

    if (!state.formData) {
        mainContent.innerHTML = `
            <div class="page-header compact-header">
                <button type="button" class="mini-button" id="back-manutencao-overlay">Voltar</button>
                <h2>${formTitulo}</h2>
            </div>
            <div class="card form-card" style="position:relative;min-height:200px;">
                <div class="form-loading-overlay">
                    <div class="form-loading-spinner"></div>
                    <span>Carregando formulario...</span>
                </div>
            </div>
        `;
        document.getElementById('back-manutencao-overlay')?.addEventListener('click', () => navigateTo(isEdit ? 'manutencao-detail' : 'manutencao', isEdit ? { id: m.id } : {}));
    }

    const [fdResult, modelosResult] = await Promise.all([
        ensureFormData(),
        callAPI('getManutencaoModelos', { user: state.currentUser })
    ]);
    if (!_navOk()) return;
    const cidades = (fdResult.data && fdResult.data.cidades) || [];
    const clientes = (fdResult.data && fdResult.data.clientes) || [];
    // Modelos de Carta de Visita moram na mesma planilha, mas não têm tabela
    // de itens — não fazem sentido no "Carregar modelo" daqui.
    const modelos = ((modelosResult.status === 'success' ? modelosResult.modelos : []) || [])
        .filter((mo) => mo.tipoRelatorio !== 'carta');

    // Opções do campo Técnico (só o admin escolhe): técnicos sem login (Admin
    // → Listas → Técnicos) no topo, depois os usuários cadastrados. O nome
    // escolhido vira o "Vendedor/Gerente" da visita automática — por isso
    // o salvar troca o texto digitado pela grafia oficial e avisa quando o
    // nome não está em lista nenhuma (senão nasce um "vendedor" novo nos
    // filtros, como "Sergio Marques" ao lado de "SERGIO MARQUES JUNIOR").
    const chaveNome = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
    const nomesTecnico = [];
    {
        const vistos = new Set();
        const tecnicosLista = (fdResult.data && fdResult.data.tecnicos) || [];
        const usuariosLista = ((fdResult.data && fdResult.data.vendedores) || []).map((v) => v.nome);
        [...tecnicosLista, ...usuariosLista].forEach((n) => {
            const nome = String(n || '').trim();
            const k = chaveNome(nome);
            if (!nome || vistos.has(k)) return;
            vistos.add(k);
            nomesTecnico.push(nome);
        });
    }
    const tecnicosFixados = nomesTecnico.filter((n) => ((fdResult.data && fdResult.data.tecnicos) || []).some((t) => chaveNome(t) === chaveNome(n)));
    const nomeTecnicoOficial = (s) => nomesTecnico.find((n) => chaveNome(n) === chaveNome(s)) || null;

    const itensIniciais = isEdit
        ? safeParseJson(m.itensTabela, [])
        : (options && options.prefillItens ? safeParseJson(options.prefillItens, []) : (isBiopet ? BIOPET_ITENS_PADRAO : []));

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-manutencao-form">Voltar</button>
            <h2>${formTitulo}</h2>
        </div>
        ${existingDraft ? `
        <div class="alert-banner mnt-draft-banner">
            <span style="flex:1">📝 Tem um rascunho salvo${existingDraft.cliente ? ` de <strong>${escapeHtml(existingDraft.cliente)}</strong>` : ''}${existingDraft.savedAt ? ` (${new Date(existingDraft.savedAt).toLocaleString('pt-BR')})` : ''}.</span>
            <button type="button" class="mini-button" id="mnt-draft-restore">Continuar rascunho</button>
            <button type="button" class="text-link" id="mnt-draft-discard">Descartar</button>
        </div>` : ''}
        <form id="manutencao-form" class="card form-card form-layout">
            ${isEdit || m.cliente ? '' : atalhosVisitasHtml()}
            <div class="form-group full-width">
                <label for="mnt-cliente">Cliente</label>
                <div class="searchable-select">
                    <input type="text" id="mnt-cliente" value="${escapeHtml(m.cliente)}" placeholder="Busque ou digite o cliente" autocomplete="off" required>
                    <div class="searchable-select-menu" id="mnt-cliente-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="mnt-cidade">Cidade</label>
                <div class="searchable-select">
                    <input type="text" id="mnt-cidade" value="${escapeHtml(m.cidade)}" placeholder="Pesquise a cidade" autocomplete="off">
                    <div class="searchable-select-menu" id="mnt-cidade-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="mnt-tecnico">Técnico</label>
                ${isAdmin ? `
                <div class="searchable-select">
                    <input type="text" id="mnt-tecnico" value="${escapeHtml(m.tecnico || state.currentUser?.name || '')}" placeholder="Escolha o técnico" autocomplete="off">
                    <div class="searchable-select-menu" id="mnt-tecnico-menu"></div>
                </div>` : `
                <input type="text" id="mnt-tecnico" value="${escapeHtml(m.tecnico || state.currentUser?.name || '')}" readonly>`}
            </div>

            ${isBiopet ? `
            <div class="form-group full-width">
                <label>Tipo de manutenção</label>
                <div class="radio-group">
                    ${TIPOS_MANUTENCAO.map((t) => `<button type="button" class="radio-pill${(m.tipoManutencao || 'Aferição') === t ? ' is-checked' : ''}" data-tipo-mnt="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')}
                </div>
                <input type="hidden" id="mnt-tipo-mnt" value="${escapeHtml(m.tipoManutencao || 'Aferição')}">
            </div>` : ''}

            ${isGeral ? '' : `
            <div class="form-group full-width">
                <label>Tabela de Aferição</label>
                <div class="mnt-modelo-actions">
                    <button type="button" class="mini-button" id="mnt-load-modelo">📋 Carregar modelo do cliente</button>
                    <button type="button" class="mini-button" id="mnt-save-modelo">💾 Salvar como modelo</button>
                </div>
                <div class="mnt-item-row mnt-item-row-header" aria-hidden="true">
                    <span class="mnt-item-col-label">Equipamento</span>
                    <span class="mnt-item-col-label">Produto</span>
                    <span class="mnt-item-col-label">Diluição</span>
                    <span class="mnt-item-col-label">Aferido</span>
                    <span></span>
                </div>
                <div id="mnt-itens-container">${(itensIniciais.length ? itensIniciais : [{}, {}, {}]).map((i) => itemRowHtml(i, isBiopet)).join('')}</div>
                <button type="button" class="mini-button" id="mnt-add-item" style="margin-top:0.5rem">+ Adicionar linha</button>
            </div>`}

            <div class="form-group full-width">
                <label for="mnt-observacao">Observação</label>
                <textarea id="mnt-observacao" rows="5">${escapeHtml(m.observacao || '')}</textarea>
            </div>

            <div class="form-group full-width">
                <label>Fotos</label>
                <div id="mnt-fotos-grid" class="mnt-fotos-grid"></div>
                <div class="mnt-foto-actions">
                    <label class="mini-button mnt-foto-add" for="mnt-foto-camera">📷 Câmera</label>
                    <label class="mini-button mnt-foto-add" for="mnt-foto-galeria">🖼️ Galeria</label>
                </div>
                <input type="file" id="mnt-foto-camera" accept="image/*" capture="environment" multiple hidden>
                <input type="file" id="mnt-foto-galeria" accept="image/*" multiple hidden>
                <p class="field-helper-text" id="mnt-foto-hint">As fotos vão pra pasta do Drive e aparecem no relatório/PDF.</p>
            </div>

            <div class="form-group full-width">
                <label>Assinatura do Técnico</label>
                <canvas id="mnt-signature-tecnico" class="signature-pad"></canvas>
                <div class="signature-pad-actions">
                    <input type="text" id="mnt-signature-tecnico-text" class="signature-type-input" placeholder="Ou digite o nome pra gerar a assinatura" autocomplete="off">
                    <button type="button" class="mini-button" id="mnt-signature-tecnico-clear">Limpar assinatura</button>
                </div>
            </div>
            <div class="form-row-pair">
                <div class="form-group">
                    <label for="mnt-cliente-assinante-nome">Nome de quem assina (Cliente)</label>
                    <input type="text" id="mnt-cliente-assinante-nome" value="${escapeHtml(m.clienteAssinanteNome || '')}" placeholder="Nome completo">
                    <p class="field-helper-text">Em branco, usa o responsável cadastrado do cliente (se tiver).</p>
                </div>
                <div class="form-group">
                    <label for="mnt-cliente-assinante-funcao">Cargo/Função</label>
                    <input type="text" id="mnt-cliente-assinante-funcao" value="${escapeHtml(m.clienteAssinanteFuncao || '')}" placeholder="Ex.: Gerente de Compras">
                </div>
            </div>
            <div class="form-group full-width">
                <label>Assinatura do Cliente</label>
                <canvas id="mnt-signature-cliente" class="signature-pad"></canvas>
                <div class="signature-pad-actions">
                    <input type="text" id="mnt-signature-cliente-text" class="signature-type-input" placeholder="Ou digite o nome pra gerar a assinatura" autocomplete="off">
                    <button type="button" class="mini-button" id="mnt-signature-cliente-clear">Limpar assinatura</button>
                </div>
            </div>

            ${isEdit ? '' : `
            <div class="form-group full-width">
                <label style="display:flex;align-items:center;gap:0.6rem;font-size:0.87rem;font-weight:500;cursor:pointer">
                    <input type="checkbox" id="mnt-gerar-visita" style="width:auto;accent-color:var(--primary)" checked>
                    Registrar visita também (Close Manutenção — se o cliente tiver uma Open em aberto, ela é fechada em vez de criar outra)
                </label>
            </div>`}

            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="cancel-manutencao">Cancelar</button>
                <button type="submit" id="save-manutencao">Salvar Relatório</button>
            </div>
        </form>
    `;

    if (isBiopet) {
        document.querySelectorAll('.radio-pill[data-tipo-mnt]').forEach((btn) => btn.addEventListener('click', () => {
            document.getElementById('mnt-tipo-mnt').value = btn.dataset.tipoMnt;
            document.querySelectorAll('.radio-pill[data-tipo-mnt]').forEach((b) => b.classList.toggle('is-checked', b === btn));
        }));
    }

    // Atalho "a partir da visita": cliente + cidade da visita recente (o
    // técnico já vem do usuário logado, como sempre).
    wireAtalhosVisitas(document.getElementById('manutencao-form'), ({ cliente, cidade }) => {
        document.getElementById('mnt-cliente').value = cliente;
        const cadastro = findClienteByNome(clientes, cliente);
        document.getElementById('mnt-cidade').value = cidade || (cadastro && cadastro.cidade) || document.getElementById('mnt-cidade').value;
        document.getElementById('mnt-cliente').dispatchEvent(new Event('input', { bubbles: true }));
    });

    const sigTecnico = document.getElementById('mnt-signature-tecnico');
    const sigCliente = document.getElementById('mnt-signature-cliente');
    bindSignaturePad(sigTecnico);
    bindSignaturePad(sigCliente);
    if (isEdit) {
        loadSignatureIntoCanvas(sigTecnico, m.assinaturaTecnico);
        loadSignatureIntoCanvas(sigCliente, m.assinaturaCliente);
    }
    const sigTecnicoText = document.getElementById('mnt-signature-tecnico-text');
    const sigClienteText = document.getElementById('mnt-signature-cliente-text');
    sigTecnicoText.addEventListener('input', debounce(() => renderTypedSignature(sigTecnico, sigTecnicoText.value), 150));
    sigClienteText.addEventListener('input', debounce(() => renderTypedSignature(sigCliente, sigClienteText.value), 150));
    document.getElementById('mnt-signature-tecnico-clear').addEventListener('click', () => { clearSignaturePad(sigTecnico); sigTecnicoText.value = ''; });
    document.getElementById('mnt-signature-cliente-clear').addEventListener('click', () => { clearSignaturePad(sigCliente); sigClienteText.value = ''; });

    // ── Fotos (Drive) ──────────────────────────────────────────────────
    const fotoIds = Array.isArray(m.fotos) ? m.fotos.slice() : [];
    const fotosGrid = document.getElementById('mnt-fotos-grid');
    const fotoHint = document.getElementById('mnt-foto-hint');
    const renderFotos = () => {
        fotosGrid.innerHTML = fotoIds.map((id) => `
            <div class="mnt-foto-thumb" data-foto="${escapeHtml(id)}">
                <img src="${driveThumbUrl(id)}" alt="Foto do relatório" loading="lazy">
                <button type="button" class="mnt-foto-del" data-foto="${escapeHtml(id)}" aria-label="Remover foto" title="Remover foto">✕</button>
            </div>`).join('');
        fotosGrid.querySelectorAll('.mnt-foto-del').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.foto;
                if (!(await confirmar({ titulo: 'Remover esta foto?', texto: 'Ela sai do Drive também.', botao: 'Remover foto' }))) return;
                const i = fotoIds.indexOf(id);
                if (i > -1) fotoIds.splice(i, 1);
                renderFotos();
                callAPI('deleteManutencaoFoto', { id: isEdit ? m.id : '', fotoId: id, user: state.currentUser }).catch(() => {});
            });
        });
    };
    renderFotos();
    const enviarFotos = async (files) => {
        if (!files.length) return;
        fotoHint.textContent = `Enviando ${files.length} foto(s)...`;
        for (const file of files) {
            try {
                const dataUrl = await compressImageFile(file, { maxDim: 1280, quality: 0.7 });
                const r = await callAPI('uploadManutencaoFoto', {
                    id: isEdit ? m.id : '',
                    cliente: document.getElementById('mnt-cliente').value.trim(),
                    imagem: dataUrl,
                    user: state.currentUser
                });
                if (r && r.status === 'success' && r.foto && r.foto.id) {
                    fotoIds.push(r.foto.id);
                    renderFotos();
                } else {
                    showToast((r && r.message) || 'Não foi possível enviar a foto.', true);
                }
            } catch (e) {
                showToast(e.message || 'Falha ao processar a foto.', true);
            }
        }
        fotoHint.textContent = 'As fotos vão pra pasta do Drive e aparecem no relatório/PDF.';
    };
    ['mnt-foto-camera', 'mnt-foto-galeria'].forEach((inputId) => {
        const el = document.getElementById(inputId);
        el?.addEventListener('change', async () => {
            const files = Array.from(el.files || []);
            el.value = '';
            await enviarFotos(files);
        });
    });

    initializeSearchableInput({
        input: document.getElementById('mnt-cliente'),
        menu: document.getElementById('mnt-cliente-menu'),
        items: clientes.map((c) => clienteSearchItem(c)),
        allowFreeText: true,
        // Escolher um cliente já cadastrado preenche a cidade sozinho.
        onSelect: (value) => {
            const match = findClienteByNome(clientes, value);
            if (match && match.cidade) document.getElementById('mnt-cidade').value = match.cidade;
        }
    });
    initializeSearchableInput({
        input: document.getElementById('mnt-cidade'),
        menu: document.getElementById('mnt-cidade-menu'),
        items: cidades
    });
    if (isAdmin) {
        // allowFreeText: técnico de fora das listas ainda pode ser digitado —
        // o salvar avisa antes (ver checagem no submit).
        initializeSearchableInput({
            input: document.getElementById('mnt-tecnico'),
            menu: document.getElementById('mnt-tecnico-menu'),
            items: nomesTecnico,
            allowFreeText: true,
            pinned: tecnicosFixados,
            pinnedLabel: 'Técnicos'
        });
    }

    // Relatório Geral não tem a Tabela de Aferição — esses elementos nem
    // existem no DOM (ver form-group condicionado a isGeral acima), então
    // toda essa parte fica sem sentido de tentar ligar.
    const itensContainer = isGeral ? null : document.getElementById('mnt-itens-container');
    if (!isGeral) {
        bindItemRowRemove(itensContainer);
        document.getElementById('mnt-add-item').addEventListener('click', () => {
            itensContainer.insertAdjacentHTML('beforeend', itemRowHtml({}, isBiopet));
            bindItemRowRemove(itensContainer);
        });

        // Modelo por cliente: Equipamento/Produto/Diluição que esse cliente já
        // costuma usar, salvos uma vez pra não digitar tudo de novo a cada
        // visita — Aferido nunca entra no modelo, é resultado de cada visita.
        // Um cliente pode ter mais de um modelo salvo (nomes diferentes), daí a
        // busca abaixo retornar uma lista em vez de um só.
        const findModelosForCliente = (cliente) => {
            const key = String(cliente || '').trim().toLowerCase();
            if (!key) return [];
            return modelos.filter((mo) => String(mo.cliente || '').trim().toLowerCase() === key);
        };

        const applyModeloToForm = (modelo) => {
            const itensModelo = safeParseJson(modelo.itensTabela, []);
            if (!itensModelo.length) { showToast('O modelo salvo está vazio.', true); return; }
            const hasContent = collectItens(itensContainer).length > 0;
            if (hasContent && !confirm('Isso substitui as linhas já preenchidas na Tabela de Aferição. Continuar?')) return;
            itensContainer.innerHTML = itensModelo.map((i) => itemRowHtml({ equipamento: i.equipamento, produto: i.produto, diluicao: i.diluicao }, isBiopet)).join('');
            bindItemRowRemove(itensContainer);
            currentModeloNome = modelo.nome || null;
            showToast(`Modelo "${modelo.nome || modelo.cliente}" carregado.`);
        };

        document.getElementById('mnt-load-modelo').addEventListener('click', async () => {
            const clienteVal = document.getElementById('mnt-cliente').value.trim();
            if (!clienteVal) { showToast('Informe o cliente primeiro.', true); return; }
            const matches = findModelosForCliente(clienteVal);
            if (!matches.length) { showToast(`Nenhum modelo salvo para "${clienteVal}" ainda.`, true); return; }
            if (matches.length === 1) { applyModeloToForm(matches[0]); return; }
            const chosen = await pickModeloFromMatches(matches);
            if (chosen) applyModeloToForm(chosen);
        });

        document.getElementById('mnt-save-modelo').addEventListener('click', async (event) => {
            const clienteVal = document.getElementById('mnt-cliente').value.trim();
            if (!clienteVal) { showToast('Informe o cliente primeiro.', true); return; }
            const itensParaModelo = collectItens(itensContainer).map((i) => ({ equipamento: i.equipamento, produto: i.produto, diluicao: i.diluicao }));
            if (!itensParaModelo.length) { showToast('Preencha ao menos uma linha da tabela antes de salvar como modelo.', true); return; }
            const nome = await promptModeloNome(currentModeloNome || clienteVal);
            if (nome === null) return;
            const btn = event.currentTarget;
            setSaving(true, btn, 'Salvando...');
            const result = await callAPI('saveManutencaoModelo', { cliente: clienteVal, nome, itensTabela: JSON.stringify(itensParaModelo), tipoRelatorio: isBiopet ? 'biopet' : '', user: state.currentUser });
            setSaving(false, btn);
            if (result.status === 'success') {
                const idx = modelos.findIndex((mo) => mo.id === result.modelo.id);
                if (idx >= 0) modelos[idx] = result.modelo; else modelos.push(result.modelo);
                currentModeloNome = result.modelo.nome || nome;
                showToast(`Modelo "${result.modelo.nome || nome}" salvo.`);
            } else {
                showToast(result.message || 'Não foi possível salvar o modelo.', true);
            }
        });
    }

    document.getElementById('back-manutencao-form').addEventListener('click', () => navigateTo(isEdit ? 'manutencao-detail' : 'manutencao', isEdit ? { id: m.id } : {}));
    document.getElementById('cancel-manutencao').addEventListener('click', () => navigateTo(isEdit ? 'manutencao-detail' : 'manutencao', isEdit ? { id: m.id } : {}));

    // Rascunho: salva sozinho enquanto a pessoa preenche (debounced), só na
    // criação — ver mntDraftKey/saveMntDraft/loadMntDraft no topo do
    // arquivo. Escuta 'input'+'change' (campos de texto/select) e 'click'
    // (chips de Tipo de manutenção, +Adicionar linha, remover linha — são
    // <button>, não disparam input/change sozinhos) direto no <form>, sem
    // precisar de um listener por campo.
    if (!isEdit) {
        const manutencaoFormEl = document.getElementById('manutencao-form');
        const collectDraftData = () => ({
            cliente: document.getElementById('mnt-cliente')?.value.trim() || '',
            cidade: document.getElementById('mnt-cidade')?.value.trim() || '',
            tecnico: document.getElementById('mnt-tecnico')?.value.trim() || '',
            tipoManutencao: isBiopet ? (document.getElementById('mnt-tipo-mnt')?.value || '') : '',
            itensTabela: (!isGeral && itensContainer) ? collectItens(itensContainer) : [],
            observacao: document.getElementById('mnt-observacao')?.value || '',
            clienteAssinanteNome: document.getElementById('mnt-cliente-assinante-nome')?.value.trim() || '',
            clienteAssinanteFuncao: document.getElementById('mnt-cliente-assinante-funcao')?.value.trim() || ''
        });
        const scheduleDraftSave = debounce(() => {
            const data = collectDraftData();
            // Só grava se tiver algo — não cria rascunho vazio só de abrir a tela.
            if (data.cliente || data.observacao || data.itensTabela.length) saveMntDraft(draftTipo, data);
        }, 800);
        manutencaoFormEl.addEventListener('input', scheduleDraftSave);
        manutencaoFormEl.addEventListener('change', scheduleDraftSave);
        manutencaoFormEl.addEventListener('click', scheduleDraftSave);

        document.getElementById('mnt-draft-restore')?.addEventListener('click', () => {
            const d = existingDraft;
            if (!d) return;
            if (d.cliente) document.getElementById('mnt-cliente').value = d.cliente;
            if (d.cidade) document.getElementById('mnt-cidade').value = d.cidade;
            if (d.tecnico) document.getElementById('mnt-tecnico').value = d.tecnico;
            document.getElementById('mnt-observacao').value = d.observacao || '';
            if (isBiopet && d.tipoManutencao) {
                document.getElementById('mnt-tipo-mnt').value = d.tipoManutencao;
                document.querySelectorAll('.radio-pill[data-tipo-mnt]').forEach((b) => b.classList.toggle('is-checked', b.dataset.tipoMnt === d.tipoManutencao));
            }
            document.getElementById('mnt-cliente-assinante-nome').value = d.clienteAssinanteNome || '';
            document.getElementById('mnt-cliente-assinante-funcao').value = d.clienteAssinanteFuncao || '';
            if (!isGeral && itensContainer && d.itensTabela && d.itensTabela.length) {
                itensContainer.innerHTML = d.itensTabela.map((i) => itemRowHtml(i, isBiopet)).join('');
                bindItemRowRemove(itensContainer);
            }
            document.querySelector('.mnt-draft-banner')?.remove();
            showToast('Rascunho restaurado.');
        });
        document.getElementById('mnt-draft-discard')?.addEventListener('click', () => {
            clearMntDraft(draftTipo);
            document.querySelector('.mnt-draft-banner')?.remove();
        });
    }

    document.getElementById('manutencao-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = document.getElementById('save-manutencao');
        setSaving(true, button, 'Salvando...');

        const clienteVal = document.getElementById('mnt-cliente').value.trim();
        if (!clienteVal) {
            showToast('Informe o cliente.', true);
            setSaving(false, button);
            return;
        }
        const cidadeVal = document.getElementById('mnt-cidade').value.trim();
        let tecnicoVal = document.getElementById('mnt-tecnico').value.trim();
        const observacaoVal = document.getElementById('mnt-observacao').value.trim();

        // Técnico (só o admin muda): digitou um nome que existe com outra
        // grafia ("saulo rosa") → grava a da lista. Fora de todas as listas →
        // confirma antes. Numa edição que não mexeu no técnico (registro
        // antigo com nome solto, ex.: "Saulo/ Osnir"), não incomoda.
        if (isAdmin && tecnicoVal) {
            const oficial = nomeTecnicoOficial(tecnicoVal);
            if (oficial) {
                tecnicoVal = oficial;
            } else if (!isEdit || chaveNome(tecnicoVal) !== chaveNome(m.tecnico)) {
                const vaiGerarVisita = !isEdit && !!document.getElementById('mnt-gerar-visita')?.checked;
                const ok = await confirmar({
                    titulo: 'Técnico fora da lista',
                    texto: `"${tecnicoVal}" não está na lista de técnicos nem de usuários. Ele vai aparecer como um nome separado no filtro de Técnico${vaiGerarVisita ? ' e no filtro de Vendedor das Visitas' : ''}. Para escolher um nome da lista, toque em Cancelar. Para incluir um técnico novo, use Admin → Listas → Técnicos.`,
                    botao: 'Salvar assim mesmo',
                    perigo: false
                });
                if (!ok) {
                    setSaving(false, button);
                    document.getElementById('mnt-tecnico')?.focus();
                    return;
                }
            }
        }

        // Gera uma Visita "Manutenção" junto do relatório (checkbox marcado
        // por padrão, só na criação). Best-effort: se a visita falhar — ex.:
        // cliente sem Área de Atuação no cadastro, que o backend de Visitas
        // exige — o relatório já foi salvo e não é revertido.
        const gerarVisitaFromManutencao = async (reportId) => {
            if (isEdit || !document.getElementById('mnt-gerar-visita')?.checked) return;
            const norm = (s) => String(s || '').trim().toLowerCase();
            const match = clientes.find((c) => norm(c.nome) === norm(clienteVal));
            const now = new Date();
            const p2 = (n) => String(n).padStart(2, '0');
            const visitPayload = {
                prospeccao: 'Nao',
                vendedorGerente: tecnicoVal || state.currentUser?.name || '',
                gerencia: state.currentUser?.gerencia || '',
                dataVisita: `${p2(now.getDate())}/${p2(now.getMonth() + 1)}/${now.getFullYear()}`,
                horario: `${p2(now.getHours())}:${p2(now.getMinutes())}`,
                cliente: clienteVal,
                contato: (match && match.contato) || '',
                cidade: cidadeVal || (match && match.cidade) || '',
                // Backend de Visitas exige Área de Atuação; se o cliente não
                // tem isso cadastrado, usa um valor padrão em vez de deixar
                // a visita automática falhar por causa de um campo que não
                // tem nada a ver com o relatório de manutenção em si.
                areaAtuacao: (match && match.areaAtuacao) || 'Manutenção',
                potencialCliente: '',
                tipoVisita: 'Close Manutenção',
                tiposVisita: ['Close Manutenção'],
                veiculo: 'Particular',
                observacao: `Visita gerada automaticamente pelo Relatório de Manutenção${reportId ? ' Nº ' + reportId : ''}.`,
                clienteId: (match && match.id) || '',
                // Cliente com uma "Open Manutenção" em aberto: o servidor
                // fecha ela (vira Close, com esta data) em vez de criar uma
                // 2ª visita do mesmo chamado. Sem Open pendente, cria como antes.
                fecharOpenPendente: true,
                fecharOpenMotivo: `Fechada pelo Relatório de Manutenção${reportId ? ' Nº ' + formatDocNumber(reportId) : ''}`,
                user: state.currentUser
            };
            try {
                const r = await attemptOrQueue('createVisit', visitPayload, { entity: 'visits', tempId: 'temp_' + Date.now() + '_mv' });
                if (r && (r.status === 'success' || r.status === 'queued')) {
                    saveCache('visits', null);
                    saveCache('visits_all', null);
                    if (r.fechouOpen) {
                        showToast(`Relatório salvo. A Open Manutenção${r.fechouOpen.dataAbertura ? ` de ${r.fechouOpen.dataAbertura}` : ''} deste cliente foi fechada (não criou outra visita).`);
                    }
                } else {
                    showToast('Relatório salvo. A visita automática não foi registrada: ' + ((r && r.message) || 'erro desconhecido') + '.', true);
                }
            } catch (e) {
                showToast('Relatório salvo, mas a visita automática não pôde ser registrada. Registre manualmente se precisar.', true);
            }
        };

        // Sem nome digitado, usa o responsável/contato já cadastrado do
        // cliente (Base de Clientes) em vez de ficar em branco — pedido
        // explícito. Só entra como fallback; digitar um nome aqui sempre
        // vence o cadastro (ex.: outra pessoa assinou dessa vez).
        const assinanteNomeVal = document.getElementById('mnt-cliente-assinante-nome').value.trim();
        const clienteMatchAssinatura = clientes.find((c) => String(c.nome || '').trim().toLowerCase() === clienteVal.trim().toLowerCase());
        const assinanteNomeFinal = assinanteNomeVal || (clienteMatchAssinatura && clienteMatchAssinatura.contato) || '';

        const payload = {
            cliente: clienteVal, cidade: cidadeVal, tecnico: tecnicoVal,
            observacao: observacaoVal,
            itensTabela: isGeral ? '[]' : JSON.stringify(collectItens(itensContainer)),
            tipoRelatorio: isBiopet ? 'biopet' : isGeral ? 'geral' : '',
            tipoManutencao: isBiopet ? (document.getElementById('mnt-tipo-mnt')?.value || 'Aferição') : '',
            clienteAssinanteNome: assinanteNomeFinal,
            clienteAssinanteFuncao: document.getElementById('mnt-cliente-assinante-funcao').value.trim(),
            fotos: fotoIds.slice(),
            // Sempre manda o que está no canvas agora (mesmo vazio) — assim
            // clicar em "Limpar" numa edição realmente apaga a assinatura
            // salva, em vez de deixar o valor antigo intocado no servidor.
            assinaturaTecnico: signaturePadToDataUrl(sigTecnico),
            assinaturaCliente: signaturePadToDataUrl(sigCliente),
            user: state.currentUser
        };

        if (isEdit) {
            const idx = state.manutencoes.findIndex((item) => String(item.id) === String(m.id));
            const result = await attemptOrQueue('updateManutencao', { id: m.id, ...payload }, { entity: 'manutencao', tempId: m.id });
            if (result && result.status === 'success') {
                if (idx >= 0) { state.manutencoes[idx] = normalizeManutencao(result.manutencao); saveCache('manutencoes', state.manutencoes); }
                showToast('Relatório atualizado.');
                navigateTo('manutencao-detail', { id: m.id });
            } else if (result && result.status === 'queued') {
                showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                navigateTo('manutencao-detail', { id: m.id });
            } else {
                showToast((result && result.message) || 'Erro ao salvar. Tente novamente.', true);
                setSaving(false, button);
            }
        } else {
            const tempId = 'temp_' + Date.now();
            const result = await attemptOrQueue('createManutencao', payload, { entity: 'manutencao', tempId });
            if (result && result.status === 'success') {
                clearMntDraft(draftTipo);
                saveCache('manutencoes', null);
                state.manutencoes = [];
                showToast('Relatório criado com sucesso.');
                // Depois do toast de sucesso — se a visita automática falhar,
                // o aviso dela sobrescreve e fica visível.
                await gerarVisitaFromManutencao(result.manutencao && result.manutencao.id);
                // Veio de uma Campanha de Relatório de Manutenção — confirma a
                // resposta só agora que o relatório de verdade foi criado. O
                // relatório em si já está salvo (não bloqueia a navegação por
                // causa disso), mas o resultado precisa ser CONFERIDO — antes
                // só tinha um try/catch em volta sem checar o status da
                // resposta (sucesso ou erro, nunca lia); se essa confirmação
                // falhasse (ex.: a campanha foi encerrada bem nesse meio-
                // tempo), a campanha continuava "vendo" o item como não
                // respondido pra sempre, cobrando o vendedor via WhatsApp por
                // algo que ele já tinha preenchido, sem nenhum aviso de que
                // precisava repetir ou avisar o admin.
                if (options && options.campanhaId && options.itemId) {
                    const respostaCampanha = await attemptOrQueue('responderCampanhaItem', {
                        campanhaId: options.campanhaId, itemId: options.itemId,
                        manutencaoId: result.manutencao && result.manutencao.id,
                        user: state.currentUser
                    }).catch((e) => ({ status: 'error', message: e.message }));
                    if (!respostaCampanha || (respostaCampanha.status !== 'success' && respostaCampanha.status !== 'queued')) {
                        showToast(`Relatório salvo, mas não consegui confirmar na campanha: ${(respostaCampanha && respostaCampanha.message) || 'erro desconhecido'}. Avise o admin.`, true);
                    }
                }
                navigateTo('manutencao');
            } else if (result && result.status === 'queued') {
                clearMntDraft(draftTipo);
                showToast('Sem conexão — o relatório foi salvo no aparelho e será enviado quando a conexão voltar.');
                await gerarVisitaFromManutencao(null);
                navigateTo('manutencao');
            } else {
                showToast((result && result.message) || 'Erro ao criar relatório.', true);
                setSaving(false, button);
            }
        }
    });
}

export async function renderManutencaoCreatePage(options) {
    await renderManutencaoFormPage(null, options);
}

export async function getManutencoes() {
    try {
        const result = await callAPI('getManutencoes', { user: state.currentUser });
        if (result.status === 'success') { saveCache('manutencoes', result.manutencoes || []); }
        return result;
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}

export async function getManutencaoById(id) {
    const existing = state.manutencoes.find((item) => String(item.Id || item.id) === String(id));
    if (existing) return { status: 'success', manutencao: existing };
    try {
        return await callAPI('getManutencaoById', { id, user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}
