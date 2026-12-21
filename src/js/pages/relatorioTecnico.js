import { confirmar } from '../utils/detailLayout.js';
import { state, navigateTo, navegacaoAtiva } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData, attemptOrQueue } from '../api.js';
import { escapeHtml, isAdminOrGerenteUser, titleCase, clienteSearchItem, findClienteByNome } from '../utils/format.js';
import {
    debounce, initializeSearchableInput, showToast, skeletonList, skeletonDetail,
    addScrollTop, setSaving, shareWhatsApp, inlineLoading
} from '../utils/dom.js';
import { renderBreadcrumb, ensureStyles } from '../utils/ui.js';
import { TILE_CORES } from './dashboard.js';
import { atalhosVisitasHtml, wireAtalhosVisitas } from '../utils/recentes.js';

// Sub-módulo de Manutenção (ver breadcrumb em renderRelatorioTecnicoDetailPage)
// — reusa a cor laranja de Manutenção pro ícone do cabeçalho em vez de ganhar
// uma cor própria; ícone de prancheta (mesmo visual do badge "SPSP" na lista
// de Manutenção, ver tipoIconSvg em manutencao.js).
const RT_HEADER_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/></svg>';

// deleteRelatorioTecnico pode responder "confirm_required" quando o
// registro está vinculado a um item já respondido de uma campanha ainda
// aberta (ver findCampanhaAbertaVinculada no backend) — nesse caso avisa
// com o motivo específico e só apaga de fato se confirmar de novo.
async function apagarComVerificacaoCampanha(action, id) {
    let r = await callAPI(action, { id, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
    if (r && r.status === 'confirm_required') {
        if (!confirm(r.message)) return { status: 'cancelled' };
        r = await callAPI(action, { id, user: state.currentUser, force: true }).catch((e) => ({ status: 'error', message: e.message }));
    }
    return r;
}

// ── Estrutura fixa do modelo (Diversey / Professional) ───────────────────
const SECOES = [
    {
        titulo: 'Produtos Químicos',
        perguntas: [
            'Está utilizando todo o mix de produtos químicos aprovados?',
            'As dosagens de cada produto são as adequadas?',
            'Estão usando da forma adequada?'
        ]
    },
    {
        titulo: 'Equipamentos',
        perguntas: [
            'Funcionam corretamente?',
            'Encontram-se limpos?',
            'Existe algum vazamento?'
        ]
    },
    {
        titulo: 'Aparência da unidade',
        perguntas: [
            'Os Wallcharts (etiquetas, quadros de aviso etc.), fichas de segurança e de segurança de material (MSDS) apropriados estão colocados em locais visíveis?'
        ]
    },
    {
        titulo: 'Resultados dos Processos',
        perguntas: [
            'A limpeza e desinfecção está sendo realizada de maneira correta?'
        ]
    }
];
const SIM_NAO_NA = ['Sim', 'Não', 'N/A'];
const TIPO_VISITA_OPCOES = ['Pós-venda', 'Implantação', 'Treinamento', 'Auditoria', 'Outros'];
const AVALIACAO_OPCOES = ['Totalmente Satisfeito', 'Satisfeito', 'Neutro', 'Insatisfeito', 'Totalmente Insatisfeito'];

const qKey = (si, qi) => `s${si}_q${qi}`;

// ── Cidade → Estado (UF) ────────────────────────────────────────────────
// Não existe UF na base do app, então: mapa-semente das cidades mais comuns
// (região de Bauru/SP + capitais) + um mapa "aprendido" no localStorage que
// cresce conforme o usuário preenche cidade+estado.
const _DIACRITICS = /[̀-ͯ]/g;
const _slug = (v) => String(v || '').trim().toLowerCase().normalize('NFD').replace(_DIACRITICS, '');
const CIDADE_UF = {
    'bauru': 'SP', 'marilia': 'SP', 'jau': 'SP', 'jahu': 'SP', 'botucatu': 'SP',
    'lencois paulista': 'SP', 'agudos': 'SP', 'pederneiras': 'SP', 'pirajui': 'SP',
    'dois corregos': 'SP', 'barra bonita': 'SP', 'sao manuel': 'SP', 'igaracu do tiete': 'SP',
    'santa cruz do rio pardo': 'SP', 'duartina': 'SP', 'piratininga': 'SP', 'arealva': 'SP',
    'iacanga': 'SP', 'reginopolis': 'SP', 'cabralia paulista': 'SP', 'bariri': 'SP',
    'macatuba': 'SP', 'boraceia': 'SP', 'garca': 'SP', 'avare': 'SP', 'ourinhos': 'SP',
    'assis': 'SP', 'tatui': 'SP', 'itapetininga': 'SP', 'itapeva': 'SP', 'tupa': 'SP',
    'sao paulo': 'SP', 'campinas': 'SP', 'sorocaba': 'SP', 'ribeirao preto': 'SP',
    'sao jose do rio preto': 'SP', 'aracatuba': 'SP', 'presidente prudente': 'SP',
    'franca': 'SP', 'piracicaba': 'SP', 'limeira': 'SP', 'americana': 'SP', 'rio claro': 'SP',
    'sao carlos': 'SP', 'araraquara': 'SP', 'jaboticabal': 'SP', 'catanduva': 'SP',
    'birigui': 'SP', 'penapolis': 'SP', 'lins': 'SP', 'promissao': 'SP', 'cafelandia': 'SP',
    'jundiai': 'SP', 'braganca paulista': 'SP', 'atibaia': 'SP', 'indaiatuba': 'SP',
    'hortolandia': 'SP', 'sumare': 'SP', 'mogi guacu': 'SP', 'mogi mirim': 'SP', 'araras': 'SP',
    'leme': 'SP', 'pirassununga': 'SP', 'taquaritinga': 'SP', 'sertaozinho': 'SP',
    'barretos': 'SP', 'bebedouro': 'SP', 'olimpia': 'SP', 'mirassol': 'SP', 'votuporanga': 'SP',
    'fernandopolis': 'SP', 'jales': 'SP', 'andradina': 'SP', 'novo horizonte': 'SP',
    'matao': 'SP', 'ibitinga': 'SP', 'itapolis': 'SP', 'santos': 'SP', 'guaruja': 'SP',
    'sao vicente': 'SP', 'praia grande': 'SP', 'sao jose dos campos': 'SP', 'taubate': 'SP',
    'jacarei': 'SP', 'guaratingueta': 'SP', 'osasco': 'SP', 'guarulhos': 'SP',
    'santo andre': 'SP', 'sao bernardo do campo': 'SP', 'diadema': 'SP', 'maua': 'SP',
    'londrina': 'PR', 'maringa': 'PR', 'curitiba': 'PR', 'ponta grossa': 'PR', 'cascavel': 'PR',
    'foz do iguacu': 'PR', 'uberlandia': 'MG', 'uberaba': 'MG', 'belo horizonte': 'MG',
    'juiz de fora': 'MG', 'pocos de caldas': 'MG', 'ribeirao das neves': 'MG', 'contagem': 'MG',
    'campo grande': 'MS', 'dourados': 'MS', 'cuiaba': 'MT', 'goiania': 'GO', 'brasilia': 'DF',
    'rio de janeiro': 'RJ', 'niteroi': 'RJ', 'campos dos goytacazes': 'RJ',
    'porto alegre': 'RS', 'caxias do sul': 'RS', 'florianopolis': 'SC', 'joinville': 'SC',
    'blumenau': 'SC', 'curitibanos': 'SC', 'vitoria': 'ES', 'vila velha': 'ES', 'serra': 'ES',
    'salvador': 'BA', 'feira de santana': 'BA', 'recife': 'PE', 'fortaleza': 'CE',
    'natal': 'RN', 'joao pessoa': 'PB', 'maceio': 'AL', 'aracaju': 'SE', 'teresina': 'PI',
    'sao luis': 'MA', 'belem': 'PA', 'manaus': 'AM', 'macapa': 'AP', 'boa vista': 'RR',
    'porto velho': 'RO', 'rio branco': 'AC', 'palmas': 'TO'
};
const CIDADE_UF_LS = 'rt_cidade_uf';
function _cidadeUfAprendido() {
    try { return JSON.parse(localStorage.getItem(CIDADE_UF_LS) || '{}') || {}; } catch (e) { return {}; }
}
function ufParaCidade(cidade) {
    const k = _slug(cidade);
    if (!k) return '';
    return _cidadeUfAprendido()[k] || CIDADE_UF[k] || '';
}
function aprenderCidadeUf(cidade, uf) {
    const k = _slug(cidade);
    const u = String(uf || '').trim().toUpperCase();
    if (!k || !/^[A-Z]{2}$/.test(u)) return;
    try {
        const map = _cidadeUfAprendido();
        if (map[k] === u) return;
        map[k] = u;
        localStorage.setItem(CIDADE_UF_LS, JSON.stringify(map));
    } catch (e) {}
}

function ensureRtStyles() {
    ensureStyles('relatorio-tecnico');
    ensureStyles('proposals');
    ensureStyles('visits');
}

function safeJson(value, fallback) {
    // Já pode vir desserializado (ex.: reeditar um relatório já normalizado).
    if (value && typeof value === 'object') return value;
    try {
        const v = JSON.parse(value);
        return (v && typeof v === 'object') ? v : fallback;
    } catch (e) { return fallback; }
}

function normalize(item) {
    const m = item || {};
    const pick = (a, b) => m[a] ?? m[b] ?? '';
    return {
        id: String(m.id || m.Id || ''),
        data: pick('data', 'Data'),
        tecnico: pick('tecnico', 'Tecnico'),
        gerencia: pick('gerencia', 'Gerencia'),
        relatorioMes: pick('relatorioMes', 'RelatorioMes'),
        dataVisita: pick('dataVisita', 'DataVisita'),
        codigoShipTo: pick('codigoShipTo', 'CodigoShipTo'),
        cliente: pick('cliente', 'Cliente'),
        grupo: pick('grupo', 'Grupo'),
        marketSector: pick('marketSector', 'MarketSector'),
        endereco: pick('endereco', 'Endereco'),
        bairro: pick('bairro', 'Bairro'),
        cidade: pick('cidade', 'Cidade'),
        estado: pick('estado', 'Estado'),
        tipoVisita: pick('tipoVisita', 'TipoVisita'),
        area: pick('area', 'Area'),
        respostas: safeJson(pick('respostas', 'Respostas') || '{}', {}),
        comentarios: pick('comentarios', 'Comentarios'),
        comentariosTabela: (() => { const v = safeJson(pick('comentariosTabela', 'ComentariosTabela') || '[]', []); return Array.isArray(v) ? v : []; })(),
        estoqueVerificado: pick('estoqueVerificado', 'EstoqueVerificado'),
        clienteAvaliador: pick('clienteAvaliador', 'ClienteAvaliador'),
        clienteCargo: pick('clienteCargo', 'ClienteCargo'),
        avaliacaoAtendimento: pick('avaliacaoAtendimento', 'AvaliacaoAtendimento'),
        clienteObservacoes: pick('clienteObservacoes', 'ClienteObservacoes'),
        clienteEmail: pick('clienteEmail', 'ClienteEmail'),
        departamento: pick('departamento', 'Departamento'),
        gestor: pick('gestor', 'Gestor'),
        contatoGestor: pick('contatoGestor', 'ContatoGestor'),
        inicioAtendimento: pick('inicioAtendimento', 'InicioAtendimento'),
        fimAtendimento: pick('fimAtendimento', 'FimAtendimento'),
        // Variante "SPSP - Paulo" (ver renderRelatorioTecnicoFormPage) — tipoRelatorio
        // decide na criação e nunca muda depois, igual ao mesmo campo em Manutenção.
        tipoRelatorio: pick('tipoRelatorio', 'TipoRelatorio'),
        assinaturaCliente: pick('assinaturaCliente', 'AssinaturaCliente'),
        assinaturaTecnico: pick('assinaturaTecnico', 'AssinaturaTecnico'),
        equipamentoAferido: pick('equipamentoAferido', 'EquipamentoAferido'),
        _pending: !!m._pending
    };
}

// ── Lista ───────────────────────────────────────────────────────────────
export async function renderRelatorioTecnicoPage() {
    const _navOk = navegacaoAtiva();
    ensureRtStyles();
    const mainContent = document.getElementById('main-content');

    const cached = loadCache('relatoriosTecnicos');
    if (cached) {
        state.relatoriosTecnicos = cached;
        fillList(mainContent, cached);
    } else {
        mainContent.innerHTML = skeletonList();
    }

    try {
        const r = await callAPI('getRelatoriosTecnicos', { user: state.currentUser });
        if (r.status === 'success') {
            state.relatoriosTecnicos = r.relatorios || [];
            saveCache('relatoriosTecnicos', state.relatoriosTecnicos);
        }
        // Saiu da tela enquanto buscava: só guarda o cache, não desenha.
        if (!_navOk()) return;
        if (r.status === 'success') {
            const el = document.getElementById('main-content');
            if (el) fillList(el, state.relatoriosTecnicos);
        } else if (!cached) {
            mainContent.innerHTML = `<p class="error-message">${escapeHtml(r.message || 'Não foi possível carregar.')}</p>`;
        }
    } catch (e) {
        if (!cached && _navOk()) mainContent.innerHTML = `<p class="error-message">Não foi possível carregar os relatórios.</p>`;
    }
}

function fillList(mainContent, list) {
    const normalized = (list || []).map(normalize);
    const headerHtml = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.manutencao}" aria-hidden="true">${RT_HEADER_ICON}</span>
                <div><h2>Relatório SPSP</h2><p class="page-subtitle">${normalized.length} relatório(s)</p></div>
            </div>
            <div class="header-actions-group">
                <button type="button" class="text-link" id="rt-goto-manutencao">🔧 Manutenção</button>
                <button type="button" class="text-link" id="rt-new-paulo">+ SPSP - Paulo</button>
                <button type="button" class="primary-btn" id="rt-new">+ Novo Relatório</button>
            </div>
        </div>`;

    if (!normalized.length) {
        mainContent.innerHTML = `${headerHtml}
            <div class="empty-state">
                <span class="empty-state-icon">📋</span>
                <p>Nenhum relatório de atendimento técnico ainda.</p>
                <button type="button" class="primary-btn" id="rt-new2">+ Novo Relatório</button>
            </div>`;
        document.getElementById('rt-new')?.addEventListener('click', () => navigateTo('relatorio-tecnico-new'));
        document.getElementById('rt-new2')?.addEventListener('click', () => navigateTo('relatorio-tecnico-new'));
        document.getElementById('rt-new-paulo')?.addEventListener('click', () => navigateTo('relatorio-tecnico-new', { tipoRelatorio: 'paulo' }));
        document.getElementById('rt-goto-manutencao')?.addEventListener('click', () => navigateTo('manutencao'));
        return;
    }

    mainContent.innerHTML = `${headerHtml}
        <div class="search-bar-wrapper">
            <div class="search-bar-input-group">
                <span class="search-bar-icon">🔍</span>
                <input type="text" id="rt-search" placeholder="Buscar cliente, cidade ou técnico..." class="form-input">
            </div>
        </div>
        <div id="rt-list"></div>`;

    const listEl = document.getElementById('rt-list');
    const render = () => {
        const term = (document.getElementById('rt-search').value || '').trim().toLowerCase();
        const filtered = normalized.filter((m) => !term
            || [m.cliente, m.cidade, m.tecnico, m.relatorioMes].some((v) => String(v).toLowerCase().includes(term)));
        if (!filtered.length) { listEl.innerHTML = `<p class="empty-state" style="padding:1.5rem">Nada encontrado.</p>`; return; }
        listEl.innerHTML = filtered.map((m) => `
            <button type="button" class="proposal-card item-row" data-id="${escapeHtml(m.id)}">
                <div class="item-body">
                    <div class="item-top">
                        <span class="item-name">${escapeHtml(m.cliente || 'Cliente não informado')}</span>
                        ${m._pending ? '<span class="pending-badge">⏳ Pendente</span>' : ''}
                    </div>
                    <div class="item-meta">${escapeHtml([[m.cidade, m.estado].filter(Boolean).join('/'), m.relatorioMes || m.data, m.tipoVisita, isAdminOrGerenteUser() && m.tecnico ? '👤 ' + titleCase(m.tecnico) : ''].filter(Boolean).join(' · ') || '-')}</div>
                    <div class="item-bottom">
                        <span class="card-quick-edit-btn" role="button" tabindex="0" title="Excluir relatório" aria-label="Excluir relatório" data-rt-delete="${escapeHtml(m.id)}">🗑️</span>
                    </div>
                </div>
            </button>`).join('');
        listEl.querySelectorAll('.proposal-card').forEach((btn) => {
            btn.addEventListener('click', () => navigateTo('relatorio-tecnico-detail', { id: btn.dataset.id }));
        });
        listEl.querySelectorAll('[data-rt-delete]').forEach((el) => {
            el.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = el.dataset.rtDelete;
                const item = normalized.find((x) => String(x.id) === id);
                if (!(await confirmar({ titulo: 'Apagar este relatório?', texto: 'Não dá pra desfazer.', botao: 'Apagar relatório', resumo: item?.cliente || 'Cliente' }))) return;
                const r = await apagarComVerificacaoCampanha('deleteRelatorioTecnico', id);
                if (r && r.status === 'success') {
                    state.relatoriosTecnicos = (state.relatoriosTecnicos || []).filter((x) => String(x.id || x.Id) !== id);
                    saveCache('relatoriosTecnicos', state.relatoriosTecnicos);
                    showToast('Relatório apagado.');
                    fillList(mainContent, state.relatoriosTecnicos);
                } else if (r && r.status !== 'cancelled') {
                    showToast((r && r.message) || 'Não foi possível apagar.', true);
                }
            });
        });
    };
    render();
    document.getElementById('rt-search').addEventListener('input', debounce(render, 200));
    document.getElementById('rt-new').addEventListener('click', () => navigateTo('relatorio-tecnico-new'));
    document.getElementById('rt-new-paulo').addEventListener('click', () => navigateTo('relatorio-tecnico-new', { tipoRelatorio: 'paulo' }));
    document.getElementById('rt-goto-manutencao').addEventListener('click', () => navigateTo('manutencao'));
    addScrollTop();
}

// ── Detalhe + PDF + compartilhar ────────────────────────────────────────
export async function getRelatorioTecnicoById(id) {
    const local = (state.relatoriosTecnicos || []).find((m) => String(m.id || m.Id) === String(id));
    if (local && !local._pending) return { status: 'success', relatorio: local };
    if (local && local._pending) return { status: 'success', relatorio: local };
    return await callAPI('getRelatorioTecnicoById', { id, user: state.currentUser });
}

function respRow(label, value) {
    return `<div class="rt-row"><div class="rt-row-label">${escapeHtml(label)}</div><div class="rt-row-value">${escapeHtml(value || '—')}</div></div>`;
}

function reportHtml(m, logoEmpresa) {
    const isPaulo = m.tipoRelatorio === 'paulo';
    const secoesHtml = SECOES.map((sec, si) => `
        <div class="rt-band">${escapeHtml(sec.titulo)}</div>
        ${sec.perguntas.map((p, qi) => respRow(p, m.respostas[qKey(si, qi)])).join('')}
    `).join('');

    const tabela = m.comentariosTabela.length ? `
        <div class="rt-table-wrap">
        <table class="rt-table">
            <thead><tr><th>Produto</th><th>Diluição referência</th><th>Ideal</th><th>Realizada</th></tr></thead>
            <tbody>${m.comentariosTabela.map((r) => `<tr>
                <td>${escapeHtml(r.produto || '')}</td>
                <td>${escapeHtml(r.diluicao || '')}</td>
                <td>${escapeHtml(r.ideal || '')}</td>
                <td>${escapeHtml(r.realizada || '')}</td>
            </tr>`).join('')}</tbody>
        </table>
        </div>` : '';

    return `
    <div class="rt-report">
        <div class="rt-header">
            ${logoEmpresa ? `<img class="rt-logo" src="${escapeHtml(logoEmpresa)}" alt="Logo da empresa">` : ''}
            <div class="rt-title">RELATÓRIO DE ATENDIMENTO TÉCNICO — PROFESSIONAL</div>
        </div>

        ${respRow('Relatório', m.relatorioMes)}
        ${respRow('Data da Visita', m.dataVisita)}

        <div class="rt-band">DADOS DO CLIENTE</div>
        ${isPaulo ? '' : respRow('Código (Ship To)', m.codigoShipTo)}
        ${respRow('Cliente', m.cliente)}
        ${respRow('Cidade', m.cidade)}
        ${respRow('Estado', m.estado)}

        ${respRow('Tipo de Visita', m.tipoVisita)}
        ${respRow('Área', m.area)}

        ${secoesHtml}

        <div class="rt-band">COMENTÁRIOS</div>
        <div class="rt-freetext">${escapeHtml(m.comentarios || '—').replace(/\n/g, '<br>')}</div>
        ${tabela}
        ${isPaulo ? respRow('Equipamentos aferidos', m.equipamentoAferido) : ''}

        ${isPaulo ? '' : `<div class="rt-band">ESTOQUE</div>
        ${respRow('O estoque de produtos foi verificado?', m.estoqueVerificado)}`}

        <div class="rt-band">AVALIAÇÃO DO CLIENTE</div>
        ${respRow('Nome e Sobrenome do Cliente', m.clienteAvaliador)}
        ${respRow('Cargo do Cliente', m.clienteCargo)}
        ${respRow('Avaliação do Atendimento', m.avaliacaoAtendimento)}
        ${respRow('Observações do Cliente', m.clienteObservacoes)}
        ${respRow('E-mail do Cliente', m.clienteEmail)}
        ${m.assinaturaCliente
            ? `<div class="rt-row"><div class="rt-row-label">Assinatura do Cliente</div><div class="rt-row-value"><img src="${escapeHtml(m.assinaturaCliente)}" alt="Assinatura do cliente" style="max-height:70px"></div></div>`
            : `<div class="rt-row"><div class="rt-row-label">Assinatura do Cliente</div><div class="rt-row-value rt-sign-line">&nbsp;</div></div>`}

        <div class="rt-band">ATENDIMENTO REALIZADO POR</div>
        ${respRow('Atendido por', m.tecnico ? titleCase(m.tecnico) : '')}
        ${respRow('Departamento', m.departamento)}
        ${respRow('Gestor', m.gestor)}
        ${isPaulo ? '' : respRow('Contato do Gestor', m.contatoGestor)}
        ${respRow('Início do Atendimento', m.inicioAtendimento)}
        ${respRow('Fim do Atendimento', m.fimAtendimento)}
        ${m.assinaturaTecnico ? `<div class="rt-row"><div class="rt-row-label">Assinatura do Técnico</div><div class="rt-row-value"><img src="${escapeHtml(m.assinaturaTecnico)}" alt="Assinatura do técnico" style="max-height:70px"></div></div>` : ''}
    </div>`;
}

export async function renderRelatorioTecnicoDetailPage(id) {
    const _navOk = navegacaoAtiva();
    ensureRtStyles();
    const mainContent = document.getElementById('main-content');
    mainContent.innerHTML = skeletonDetail();

    const result = await getRelatorioTecnicoById(id).catch(() => null);
    if (!_navOk()) return;
    if (!result || result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">Relatório não encontrado.</p>`;
        return;
    }
    const m = normalize(result.relatorio);
    state.currentRelatorioTecnico = m;
    const fd = await ensureFormData().catch(() => null);
    if (!_navOk()) return;
    const logoEmpresa = (fd && fd.data && fd.data.logoEmpresa) || '';

    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Manutenção', page: 'manutencao' }, { label: 'Relatório SPSP', page: 'relatorio-tecnico' }, { label: m.cliente || 'Relatório' }])}
        <div class="page-header compact-header no-print">
            <div><h2>${escapeHtml(m.cliente || 'Relatório técnico')}</h2>
                <p class="page-subtitle">${escapeHtml([m.cidade, m.relatorioMes].filter(Boolean).join(' · '))}</p></div>
            <div class="header-actions-group">
                <button type="button" class="mini-button" id="rt-edit">✏️ Editar</button>
                <button type="button" class="mini-button" id="rt-print">📄 PDF</button>
                <button type="button" class="mini-button" id="rt-share">📤 Compartilhar</button>
                <button type="button" class="mini-button danger" id="rt-delete">🗑️</button>
            </div>
        </div>
        ${reportHtml(m, logoEmpresa)}
    `;

    document.getElementById('rt-edit').addEventListener('click', () => navigateTo('relatorio-tecnico-edit', { relatorio: m }));
    document.getElementById('rt-print').addEventListener('click', () => {
        const sanitize = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '-').trim();
        const original = document.title;
        document.title = `Relatorio Atendimento Tecnico - ${sanitize(m.cliente)} - ${sanitize(m.relatorioMes || m.data)}`;
        const restore = () => { document.title = original; window.removeEventListener('afterprint', restore); };
        window.addEventListener('afterprint', restore);
        window.print();
        setTimeout(restore, 3000);
    });
    document.getElementById('rt-share').addEventListener('click', () => shareRelatorio(m));
    document.getElementById('rt-delete').addEventListener('click', async (ev) => {
        if (!(await confirmar({ titulo: 'Apagar este relatório?', texto: 'Não dá pra desfazer.', botao: 'Apagar relatório', resumo: m.cliente || 'Cliente' }))) return;
        setSaving(true, ev.currentTarget, 'Apagando...');
        const r = await apagarComVerificacaoCampanha('deleteRelatorioTecnico', m.id);
        if (r && r.status === 'success') {
            state.relatoriosTecnicos = (state.relatoriosTecnicos || []).filter((x) => String(x.id || x.Id) !== String(m.id));
            saveCache('relatoriosTecnicos', state.relatoriosTecnicos);
            showToast('Relatório apagado.');
            navigateTo('relatorio-tecnico');
        } else if (r && r.status !== 'cancelled') {
            showToast((r && r.message) || 'Não foi possível apagar.', true);
            setSaving(false, ev.currentTarget);
        } else {
            setSaving(false, ev.currentTarget);
        }
    });
    addScrollTop();
}

async function shareRelatorio(m) {
    const linhas = [
        `*Relatório SPSP*`,
        `Cliente: ${m.cliente || '-'}`,
        `Cidade: ${[m.cidade, m.estado].filter(Boolean).join('/') || '-'}`,
        `Relatório: ${m.relatorioMes || '-'}  |  Data da visita: ${m.dataVisita || '-'}`,
        `Tipo de visita: ${m.tipoVisita || '-'}`,
        `Técnico: ${m.tecnico ? titleCase(m.tecnico) : '-'}`,
        m.comentarios ? `\nComentários:\n${m.comentarios}` : ''
    ].filter(Boolean).join('\n');
    // Compartilhamento nativo (abre o "compartilhar com..." do aparelho:
    // e-mail, WhatsApp etc.). O PDF em si o usuário anexa a partir do
    // "Salvar como PDF" (botão PDF ao lado).
    if (navigator.share) {
        try {
            await navigator.share({ title: `Relatório — ${m.cliente || ''}`, text: linhas });
            return;
        } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    shareWhatsApp(linhas);
}

// ── Assinatura por desenho (variante "SPSP - Paulo") ─────────────────────
// Mesmo componente hand-rolled (canvas + Pointer Events) já usado em
// Manutenção (manutencao.js) — copiado aqui em vez de importado porque as
// páginas deste app não se importam entre si (cada uma só depende de
// utils/app/api), então duplicar essas ~40 linhas é o padrão já seguido
// no resto do projeto.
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

// Alternativa ao desenho à mão — mesma função de manutencao.js, copiada
// pelo mesmo motivo (ver comentário acima de bindSignaturePad).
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

// dd/mm/aaaa hh:mm (mesmo formato já usado nesses 2 campos) <-> valor nativo
// de <input type="datetime-local"> (aaaa-mm-ddThh:mm).
function toDatetimeLocalValue(display) {
    const m = String(display || '').match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})$/);
    if (!m) return '';
    return `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}`;
}
function fromDatetimeLocalValue(value) {
    const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) return '';
    return `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}`;
}
function nowAsDatetimeLocalValue() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}


// ── Formulário (novo / editar) ─────────────────────────────────────────
export function renderRelatorioTecnicoCreatePage(options) {
    return renderRelatorioTecnicoFormPage(null, options);
}

function chips(name, options, selected) {
    return `<div class="rt-chips" data-chips="${name}">
        ${options.map((o) => `<button type="button" class="radio-pill${o === selected ? ' is-checked' : ''}" data-val="${escapeHtml(o)}">${escapeHtml(o)}</button>`).join('')}
        <input type="hidden" name="${name}" value="${escapeHtml(selected || '')}">
    </div>`;
}

function field(label, id, value, opts = {}) {
    const type = opts.type || 'text';
    if (type === 'textarea') {
        return `<div class="form-group"><label for="${id}">${escapeHtml(label)}</label>
            <textarea id="${id}" rows="${opts.rows || 3}" placeholder="${escapeHtml(opts.placeholder || '')}">${escapeHtml(value || '')}</textarea></div>`;
    }
    return `<div class="form-group"><label for="${id}">${escapeHtml(label)}</label>
        <input type="${type}" id="${id}" value="${escapeHtml(value || '')}" placeholder="${escapeHtml(opts.placeholder || '')}" ${opts.inputmode ? `inputmode="${opts.inputmode}"` : ''}></div>`;
}

function tabelaRowHtml(r = {}) {
    return `<div class="rt-tab-row" data-tab-row>
        <input type="text" class="rt-tab-produto" placeholder="Produto" value="${escapeHtml(r.produto || '')}">
        <input type="text" class="rt-tab-diluicao" placeholder="Diluição ref." value="${escapeHtml(r.diluicao || '')}">
        <input type="text" class="rt-tab-ideal" placeholder="Ideal" value="${escapeHtml(r.ideal || '')}">
        <input type="text" class="rt-tab-realizada" placeholder="Realizada" value="${escapeHtml(r.realizada || '')}">
        <button type="button" class="rt-tab-del" aria-label="Remover linha">✕</button>
    </div>`;
}

export async function renderRelatorioTecnicoFormPage(record, options) {
    const _navOk = navegacaoAtiva();
    ensureRtStyles();
    const mainContent = document.getElementById('main-content');
    mainContent.innerHTML = skeletonDetail();

    const isEdit = !!record;
    const m = normalize(record || {});
    const fd = await ensureFormData();
    if (!_navOk()) return;
    const clientes = (fd && fd.data && fd.data.clientes) || [];
    // Variante "SPSP - Paulo": decidida na criação (options.tipoRelatorio) e
    // travada dali pra frente pelo próprio registro (mesmo padrão já usado
    // em Manutenção pra "Relatório Geral" vs. "Relatório de Aferição").
    const isPaulo = isEdit ? m.tipoRelatorio === 'paulo' : !!(options && options.tipoRelatorio === 'paulo');
    if (!isEdit && isPaulo) {
        m.tipoRelatorio = 'paulo';
        if (!m.gestor) m.gestor = 'FERNANDO ALQUATI';
        if (!m.inicioAtendimento) m.inicioAtendimento = fromDatetimeLocalValue(nowAsDatetimeLocalValue());
    }

    if (!isEdit && options && options.prefillModelo) {
        const d = safeJson(options.prefillModelo, {});
        Object.assign(m, d);
        m.comentariosTabela = Array.isArray(d.comentariosTabela) ? d.comentariosTabela : m.comentariosTabela;
    }
    if (!isEdit && options && options.prefillCliente) {
        m.cliente = options.prefillCliente;
        if (options.prefillCidade) m.cidade = options.prefillCidade;
        if (options.prefillComentarios) m.comentarios = options.prefillComentarios;
    }
    if (!isEdit && !m.relatorioMes) {
        m.relatorioMes = new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }).toUpperCase();
    }
    if (!isEdit && !m.dataVisita) {
        m.dataVisita = new Date().toLocaleDateString('pt-BR'); // dd/mm/aaaa
    }

    const breadcrumbHtml = renderBreadcrumb([
        { label: 'Manutenção', page: 'manutencao' },
        { label: isPaulo ? 'SPSP - Paulo' : 'Relatório SPSP', page: 'relatorio-tecnico' },
        { label: isEdit ? 'Editar' : 'Novo' }
    ]);

    // Checklist por seção, com progresso (respondidas/total) no título.
    // Seção completa pode ser recolhida tocando no título (e reaberta do
    // mesmo jeito); seção com pergunta em aberto fica sempre aberta — nada
    // pendente fica escondido. Conteúdo/perguntas iguais a antes.
    const secoesForm = SECOES.map((sec, si) => `
        <section class="rt-sec" data-rt-sec="${si}">
            <button type="button" class="rt-section-title rt-sec-toggle" aria-expanded="true" aria-controls="rt-sec-body-${si}">
                <span class="rt-sec-name">${escapeHtml(sec.titulo)}</span>
                <span class="rt-sec-prog" data-rt-sec-prog></span>
            </button>
            <div class="rt-sec-body" id="rt-sec-body-${si}">
                ${sec.perguntas.map((p, qi) => `
                    <div class="form-group">
                        <label>${escapeHtml(p)}</label>
                        ${chips(qKey(si, qi), SIM_NAO_NA, m.respostas[qKey(si, qi)] || '')}
                    </div>`).join('')}
            </div>
        </section>
    `).join('');

    mainContent.innerHTML = `
        ${breadcrumbHtml}
        <div class="page-header compact-header">
            <div><h2>${isEdit ? 'Editar' : 'Novo'} relatório técnico${isPaulo ? ' — SPSP Paulo' : ''}</h2></div>
        </div>
        <form id="rt-form" class="form-layout form-layout-stack">
            ${field('Relatório (mês)', 'rt-relatorioMes', m.relatorioMes, { placeholder: 'AGOSTO 2026' })}
            ${field('Data da Visita', 'rt-dataVisita', m.dataVisita, { placeholder: 'dd/mm/aaaa', inputmode: 'numeric' })}

            <div class="rt-section-title">Dados do cliente</div>
            ${isEdit || m.cliente ? '' : atalhosVisitasHtml()}
            ${isPaulo ? '' : field('Código (Ship To)', 'rt-codigoShipTo', m.codigoShipTo)}
            <div class="form-group">
                <label for="rt-cliente">Cliente</label>
                <div class="searchable-select">
                    <input type="text" id="rt-cliente" value="${escapeHtml(m.cliente)}" placeholder="Nome do cliente" autocomplete="off">
                    <div class="searchable-select-menu" id="rt-cliente-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="rt-cidade">Cidade</label>
                <div class="searchable-select">
                    <input type="text" id="rt-cidade" value="${escapeHtml(m.cidade)}" placeholder="Escolha ou escreva uma cidade" autocomplete="off">
                    <div class="searchable-select-menu" id="rt-cidade-menu"></div>
                </div>
            </div>
            ${field('Estado', 'rt-estado', m.estado, { placeholder: 'SP' })}

            <div class="form-group">
                <label>Tipo de Visita</label>
                ${chips('tipoVisita', TIPO_VISITA_OPCOES, m.tipoVisita || '')}
            </div>
            ${field('Área (setor)', 'rt-area', m.area, { placeholder: 'ex.: DMLs' })}

            ${secoesForm}

            <div class="rt-section-title">Comentários</div>
            ${field('Comentários', 'rt-comentarios', m.comentarios, { type: 'textarea', rows: 4, placeholder: 'Observações gerais da visita' })}
            <div class="form-group">
                <label>Produtos aferidos (adicione ou remova linhas)</label>
                <div id="rt-tabela">${(m.comentariosTabela.length ? m.comentariosTabela : [{}]).map(tabelaRowHtml).join('')}</div>
                <button type="button" class="mini-button" id="rt-tab-add">+ Adicionar linha</button>
            </div>

            ${isPaulo ? `<div class="form-group">
                <label>Equipamentos aferidos</label>
                ${chips('equipamentoAferido', ['Sim', 'Não'], m.equipamentoAferido || '')}
            </div>` : ''}

            ${isPaulo ? '' : `<div class="rt-section-title">Estoque</div>
            <div class="form-group">
                <label>O estoque de produtos foi verificado?</label>
                ${chips('estoqueVerificado', SIM_NAO_NA, m.estoqueVerificado || '')}
            </div>`}

            <div class="rt-section-title">Avaliação do cliente</div>
            ${field('Nome e sobrenome do cliente', 'rt-clienteAvaliador', m.clienteAvaliador)}
            ${field('Cargo do cliente', 'rt-clienteCargo', m.clienteCargo)}
            <div class="form-group">
                <label>Avaliação do atendimento</label>
                ${chips('avaliacaoAtendimento', AVALIACAO_OPCOES, m.avaliacaoAtendimento || '')}
            </div>
            ${field('Observações do cliente', 'rt-clienteObservacoes', m.clienteObservacoes, { type: 'textarea', rows: 2 })}
            ${isPaulo ? `<p class="helper-text" id="rt-obs-required-hint" style="text-align:left;margin:-0.4rem 0 0.6rem;display:${['Insatisfeito', 'Totalmente Insatisfeito'].includes(m.avaliacaoAtendimento) ? '' : 'none'}">Obrigatório explicar o motivo quando a avaliação é Insatisfeito/Totalmente Insatisfeito.</p>` : ''}
            ${field('E-mail do cliente', 'rt-clienteEmail', m.clienteEmail, { type: 'email', inputmode: 'email' })}
            ${isPaulo ? `<div class="form-group full-width">
                <label>Assinatura Cliente</label>
                <canvas id="rt-signature-cliente" class="signature-pad"></canvas>
                <div class="signature-pad-actions">
                    <input type="text" id="rt-signature-cliente-text" class="signature-type-input" placeholder="Ou digite o nome pra gerar a assinatura" autocomplete="off">
                    <button type="button" class="mini-button" id="rt-signature-cliente-clear">Limpar assinatura</button>
                </div>
            </div>` : ''}

            <div class="rt-section-title">Atendimento realizado por</div>
            ${field('Departamento', 'rt-departamento', m.departamento || 'SETOR TÉCNICO E COMERCIAL')}
            ${field('Gestor', 'rt-gestor', m.gestor)}
            ${isPaulo ? '' : field('Contato do gestor', 'rt-contatoGestor', m.contatoGestor, { type: 'email', inputmode: 'email' })}
            ${isPaulo
                ? `<div class="form-group"><label for="rt-inicioAtendimento">Início do atendimento</label><input type="datetime-local" id="rt-inicioAtendimento" value="${escapeHtml(toDatetimeLocalValue(m.inicioAtendimento))}"></div>
                   <div class="form-group"><label for="rt-fimAtendimento">Fim do atendimento</label><input type="datetime-local" id="rt-fimAtendimento" value="${escapeHtml(toDatetimeLocalValue(m.fimAtendimento))}"></div>`
                : `${field('Início do atendimento', 'rt-inicioAtendimento', m.inicioAtendimento, { placeholder: 'dd/mm/aaaa hh:mm' })}
                   ${field('Fim do atendimento', 'rt-fimAtendimento', m.fimAtendimento, { placeholder: 'dd/mm/aaaa hh:mm' })}`}
            ${isPaulo ? `<div class="form-group full-width">
                <label>Assinatura do Técnico</label>
                <canvas id="rt-signature-tecnico" class="signature-pad"></canvas>
                <div class="signature-pad-actions">
                    <input type="text" id="rt-signature-tecnico-text" class="signature-type-input" placeholder="Ou digite o nome pra gerar a assinatura" autocomplete="off">
                    <button type="button" class="mini-button" id="rt-signature-tecnico-clear">Limpar assinatura</button>
                </div>
            </div>` : ''}

            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="rt-cancel">Cancelar</button>
                <button type="button" class="secondary-button" id="rt-save-modelo">💾 Salvar como modelo</button>
                <button type="submit" id="rt-submit">${isEdit ? 'Salvar' : 'Criar relatório'}</button>
            </div>
        </form>
    `;

    // chips
    mainContent.querySelectorAll('[data-chips]').forEach((wrap) => {
        const hidden = wrap.querySelector('input[type="hidden"]');
        wrap.querySelectorAll('.radio-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const already = btn.classList.contains('is-checked');
                wrap.querySelectorAll('.radio-pill').forEach((b) => b.classList.remove('is-checked'));
                if (!already) { btn.classList.add('is-checked'); hidden.value = btn.dataset.val; }
                else { hidden.value = ''; }
            });
        });
    });

    if (isPaulo) {
        // Assinatura Cliente fica sempre visível (o cliente pode assinar
        // independente da avaliação) — só o aviso de "Observações"
        // obrigatória acompanha o chip de avaliação ruim.
        const obsHint = document.getElementById('rt-obs-required-hint');
        const avaliacaoWrap = mainContent.querySelector('[data-chips="avaliacaoAtendimento"]');
        avaliacaoWrap?.querySelectorAll('.radio-pill').forEach((btn) => {
            btn.addEventListener('click', () => {
                const val = mainContent.querySelector('input[name="avaliacaoAtendimento"]').value;
                if (obsHint) obsHint.style.display = ['Insatisfeito', 'Totalmente Insatisfeito'].includes(val) ? '' : 'none';
            });
        });

        const sigCliente = document.getElementById('rt-signature-cliente');
        const sigTecnico = document.getElementById('rt-signature-tecnico');
        bindSignaturePad(sigCliente);
        bindSignaturePad(sigTecnico);
        if (isEdit) {
            loadSignatureIntoCanvas(sigCliente, m.assinaturaCliente);
            loadSignatureIntoCanvas(sigTecnico, m.assinaturaTecnico);
        }
        const sigClienteText = document.getElementById('rt-signature-cliente-text');
        const sigTecnicoText = document.getElementById('rt-signature-tecnico-text');
        sigClienteText.addEventListener('input', debounce(() => renderTypedSignature(sigCliente, sigClienteText.value), 150));
        sigTecnicoText.addEventListener('input', debounce(() => renderTypedSignature(sigTecnico, sigTecnicoText.value), 150));
        document.getElementById('rt-signature-cliente-clear').addEventListener('click', () => { clearSignaturePad(sigCliente); sigClienteText.value = ''; });
        document.getElementById('rt-signature-tecnico-clear').addEventListener('click', () => { clearSignaturePad(sigTecnico); sigTecnicoText.value = ''; });
    }

    // Estado segue a cidade — mas respeita edição manual do usuário.
    const estadoEl = document.getElementById('rt-estado');
    estadoEl.addEventListener('input', () => { estadoEl.dataset.touched = '1'; });
    const aplicarEstadoDaCidade = (cidade) => {
        const uf = ufParaCidade(cidade);
        if (uf && !estadoEl.dataset.touched) estadoEl.value = uf;
    };

    // cliente picker — texto livre, lista é só sugestão
    initializeSearchableInput({
        input: document.getElementById('rt-cliente'),
        menu: document.getElementById('rt-cliente-menu'),
        items: clientes.map((c) => clienteSearchItem(c)),
        allowFreeText: true,
        onSelect: (value) => {
            const c = findClienteByNome(clientes, value);
            if (!c) return;
            const cidadeEl = document.getElementById('rt-cidade');
            const cidadeCadastro = c.cidade || c.Cidade || '';
            if (cidadeCadastro && !cidadeEl.value) { cidadeEl.value = cidadeCadastro; aplicarEstadoDaCidade(cidadeCadastro); }
        }
    });

    // cidade picker — escolher da lista ou escrever uma nova
    initializeSearchableInput({
        input: document.getElementById('rt-cidade'),
        menu: document.getElementById('rt-cidade-menu'),
        items: ((fd && fd.data && fd.data.cidades) || []).slice(),
        allowFreeText: true,
        onSelect: (value) => aplicarEstadoDaCidade(value)
    });
    document.getElementById('rt-cidade').addEventListener('blur', (e) => {
        const val = e.target.value;
        setTimeout(() => aplicarEstadoDaCidade(val), 150);
    });

    // Atalho "a partir da visita": cliente + cidade (e UF pela cidade).
    wireAtalhosVisitas(document.getElementById('rt-form'), ({ cliente, cidade }) => {
        document.getElementById('rt-cliente').value = cliente;
        const cadastro = findClienteByNome(clientes, cliente);
        const cid = cidade || (cadastro && (cadastro.cidade || cadastro.Cidade)) || '';
        if (cid) { document.getElementById('rt-cidade').value = cid; aplicarEstadoDaCidade(cid); }
    });

    // Progresso por seção do checklist + recolher seção concluída.
    const atualizarSecao = (secEl) => {
        const grupos = secEl.querySelectorAll('[data-chips]');
        const feitas = Array.from(grupos).filter((g) => g.querySelector('input[type="hidden"]').value).length;
        const completa = feitas === grupos.length;
        const prog = secEl.querySelector('[data-rt-sec-prog]');
        prog.textContent = completa ? `✓ ${feitas}/${grupos.length}` : `${feitas}/${grupos.length}`;
        secEl.classList.toggle('is-complete', completa);
        const toggle = secEl.querySelector('.rt-sec-toggle');
        toggle.disabled = !completa;
        toggle.title = completa ? 'Recolher/abrir esta seção' : 'Responda todas as perguntas para poder recolher';
        if (!completa && secEl.classList.contains('is-collapsed')) {
            secEl.classList.remove('is-collapsed');
            toggle.setAttribute('aria-expanded', 'true');
        }
    };
    mainContent.querySelectorAll('[data-rt-sec]').forEach((secEl) => {
        atualizarSecao(secEl);
        secEl.querySelectorAll('[data-chips] .radio-pill').forEach((b) => b.addEventListener('click', () => atualizarSecao(secEl)));
        secEl.querySelector('.rt-sec-toggle').addEventListener('click', () => {
            if (!secEl.classList.contains('is-complete')) return;
            const recolher = !secEl.classList.contains('is-collapsed');
            secEl.classList.toggle('is-collapsed', recolher);
            secEl.querySelector('.rt-sec-toggle').setAttribute('aria-expanded', String(!recolher));
        });
    });

    // tabela produtos aferidos
    const tabela = document.getElementById('rt-tabela');
    document.getElementById('rt-tab-add').addEventListener('click', () => {
        tabela.insertAdjacentHTML('beforeend', tabelaRowHtml());
    });
    tabela.addEventListener('click', (e) => {
        if (e.target.classList.contains('rt-tab-del')) {
            e.target.closest('[data-tab-row]').remove();
            if (!tabela.querySelector('[data-tab-row]')) tabela.insertAdjacentHTML('beforeend', tabelaRowHtml());
        }
    });

    const collect = () => {
        const g = (id) => (document.getElementById(id)?.value || '').trim();
        const respostas = {};
        SECOES.forEach((sec, si) => sec.perguntas.forEach((_, qi) => {
            const k = qKey(si, qi);
            const v = mainContent.querySelector(`input[name="${k}"]`)?.value || '';
            if (v) respostas[k] = v;
        }));
        const comentariosTabela = Array.from(tabela.querySelectorAll('[data-tab-row]')).map((row) => ({
            produto: row.querySelector('.rt-tab-produto').value.trim(),
            diluicao: row.querySelector('.rt-tab-diluicao').value.trim(),
            ideal: row.querySelector('.rt-tab-ideal').value.trim(),
            realizada: row.querySelector('.rt-tab-realizada').value.trim()
        })).filter((r) => r.produto || r.diluicao || r.ideal || r.realizada);
        const sigClienteEl = document.getElementById('rt-signature-cliente');
        const sigTecnicoEl = document.getElementById('rt-signature-tecnico');
        return {
            relatorioMes: g('rt-relatorioMes'), dataVisita: g('rt-dataVisita'),
            codigoShipTo: g('rt-codigoShipTo'), cliente: g('rt-cliente'),
            cidade: g('rt-cidade'), estado: g('rt-estado'),
            tipoVisita: mainContent.querySelector('input[name="tipoVisita"]').value,
            area: g('rt-area'),
            respostas: JSON.stringify(respostas),
            comentarios: g('rt-comentarios'),
            comentariosTabela: JSON.stringify(comentariosTabela),
            estoqueVerificado: mainContent.querySelector('input[name="estoqueVerificado"]')?.value || '',
            equipamentoAferido: mainContent.querySelector('input[name="equipamentoAferido"]')?.value || '',
            clienteAvaliador: g('rt-clienteAvaliador'), clienteCargo: g('rt-clienteCargo'),
            avaliacaoAtendimento: mainContent.querySelector('input[name="avaliacaoAtendimento"]').value,
            clienteObservacoes: g('rt-clienteObservacoes'), clienteEmail: g('rt-clienteEmail'),
            departamento: g('rt-departamento'), gestor: g('rt-gestor'), contatoGestor: g('rt-contatoGestor'),
            inicioAtendimento: isPaulo ? fromDatetimeLocalValue(g('rt-inicioAtendimento')) : g('rt-inicioAtendimento'),
            fimAtendimento: isPaulo ? fromDatetimeLocalValue(g('rt-fimAtendimento')) : g('rt-fimAtendimento'),
            tipoRelatorio: isPaulo ? 'paulo' : (m.tipoRelatorio || ''),
            assinaturaCliente: sigClienteEl ? signaturePadToDataUrl(sigClienteEl) : (m.assinaturaCliente || ''),
            assinaturaTecnico: sigTecnicoEl ? signaturePadToDataUrl(sigTecnicoEl) : (m.assinaturaTecnico || '')
        };
    };

    document.getElementById('rt-cancel').addEventListener('click', () => {
        navigateTo(isEdit ? 'relatorio-tecnico-detail' : 'relatorio-tecnico', isEdit ? { id: m.id } : undefined);
    });

    document.getElementById('rt-save-modelo').addEventListener('click', () => openSaveModeloModal(collect()));

    document.getElementById('rt-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const payload = collect();
        if (!payload.cliente) { showToast('Informe o cliente.', true); return; }
        if (isPaulo && ['Insatisfeito', 'Totalmente Insatisfeito'].includes(payload.avaliacaoAtendimento) && !payload.clienteObservacoes) {
            showToast('Explique o motivo em "Observações do cliente".', true);
            return;
        }
        aprenderCidadeUf(payload.cidade, payload.estado);
        const btn = document.getElementById('rt-submit');
        setSaving(true, btn, isEdit ? 'Salvando...' : 'Criando...');

        if (isEdit) {
            const idx = (state.relatoriosTecnicos || []).findIndex((x) => String(x.id || x.Id) === String(m.id));
            const r = await attemptOrQueue('updateRelatorioTecnico', { id: m.id, ...payload }, { entity: 'relatorioTecnico', tempId: m.id });
            if (r && (r.status === 'success' || r.status === 'queued')) {
                if (r.relatorio && idx >= 0) { state.relatoriosTecnicos[idx] = r.relatorio; saveCache('relatoriosTecnicos', state.relatoriosTecnicos); }
                showToast(r.status === 'queued' ? 'Sem conexão — salvo e será enviado depois.' : 'Relatório salvo.');
                navigateTo('relatorio-tecnico-detail', { id: m.id });
            } else {
                showToast((r && r.message) || 'Não foi possível salvar.', true);
                setSaving(false, btn);
            }
            return;
        }

        const tempId = 'temp_' + Date.now();
        const r = await attemptOrQueue('createRelatorioTecnico', payload, { entity: 'relatorioTecnico', tempId });
        if (r && (r.status === 'success' || r.status === 'queued')) {
            state.relatoriosTecnicos = [];
            saveCache('relatoriosTecnicos', null);
            showToast(r.status === 'queued' ? 'Sem conexão — salvo e será enviado depois.' : 'Relatório criado.');
            // Veio de uma Campanha de Relatório Técnico — confirma a resposta
            // só agora que o relatório de verdade foi criado (ver
            // handleResponderCampanhaItem, tipo 'relatoriotecnico'). O
            // relatório em si já está salvo (não bloqueia a navegação por
            // causa disso), mas o resultado precisa ser CONFERIDO — antes só
            // tinha um try/catch sem checar o status da resposta, então uma
            // falha aqui (ex.: campanha encerrada bem nesse meio-tempo)
            // deixava a campanha "vendo" o item como não respondido pra
            // sempre, cobrando o vendedor via WhatsApp por algo que ele já
            // tinha preenchido, sem nenhum aviso.
            if (r.status === 'success' && options && options.campanhaId && options.itemId) {
                const respostaCampanha = await attemptOrQueue('responderCampanhaItem', {
                    campanhaId: options.campanhaId, itemId: options.itemId,
                    relatorioTecnicoId: r.relatorio && (r.relatorio.id || r.relatorio.Id),
                    user: state.currentUser
                }).catch((e) => ({ status: 'error', message: e.message }));
                if (!respostaCampanha || (respostaCampanha.status !== 'success' && respostaCampanha.status !== 'queued')) {
                    showToast(`Relatório salvo, mas não consegui confirmar na campanha: ${(respostaCampanha && respostaCampanha.message) || 'erro desconhecido'}. Avise o admin.`, true);
                }
            }
            navigateTo('relatorio-tecnico');
        } else {
            showToast((r && r.message) || 'Não foi possível criar.', true);
            setSaving(false, btn);
        }
    });
}

// ── Modelos ────────────────────────────────────────────────────────────
function modeloDadosFromPayload(p) {
    // Só os campos que se repetem por cliente/unidade — nada de datas,
    // comentários da visita ou avaliação do cliente.
    return JSON.stringify({
        codigoShipTo: p.codigoShipTo, cidade: p.cidade, estado: p.estado,
        tipoVisita: p.tipoVisita, area: p.area,
        comentariosTabela: JSON.parse(p.comentariosTabela || '[]'),
        departamento: p.departamento, gestor: p.gestor, contatoGestor: p.contatoGestor,
        clienteEmail: p.clienteEmail
    });
}

function openSaveModeloModal(payload) {
    if (!payload.cliente) { showToast('Informe o cliente antes de salvar o modelo.', true); return; }
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card">
            <div style="font-size:2rem;margin-bottom:0.5rem">💾</div>
            <h3>Salvar como modelo</h3>
            <p>Guarda os dados do cliente, área, produtos aferidos e dados do atendimento pra reusar nas próximas visitas.</p>
            <div class="form-group full-width" style="text-align:left">
                <label for="rt-modelo-nome">Nome do modelo</label>
                <input type="text" id="rt-modelo-nome" value="${escapeHtml(payload.cliente)}" placeholder="ex.: HOSPITAL UNIMED — DMLs">
            </div>
            <button type="button" id="rt-modelo-save" class="primary-button">Salvar modelo</button>
            <button type="button" id="rt-modelo-cancel" class="secondary-button">Cancelar</button>
        </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('#rt-modelo-cancel').addEventListener('click', close);
    overlay.querySelector('#rt-modelo-save').addEventListener('click', async () => {
        const nome = overlay.querySelector('#rt-modelo-nome').value.trim() || payload.cliente;
        const btn = overlay.querySelector('#rt-modelo-save');
        setSaving(true, btn, 'Salvando...');
        const r = await callAPI('saveRelatorioTecnicoModelo', {
            user: state.currentUser, cliente: payload.cliente, nome, dados: modeloDadosFromPayload(payload)
        }).catch(() => null);
        if (r && r.status === 'success') { showToast('Modelo salvo.'); close(); }
        else { showToast((r && r.message) || 'Não foi possível salvar o modelo.', true); setSaving(false, btn); }
    });
}

export async function openRelatorioTecnicoModelosModal() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `<div class="modal-card"><h3>Modelos</h3>${inlineLoading()}</div>`;
    document.body.appendChild(overlay);
    const card = overlay.querySelector('.modal-card');
    const close = () => overlay.remove();
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });

    const r = await callAPI('getRelatorioTecnicoModelos', { user: state.currentUser }).catch(() => null);
    const modelos = (r && r.status === 'success') ? r.modelos : [];
    card.innerHTML = `
        <h3>Modelos de relatório técnico</h3>
        ${modelos.length ? `<div class="rt-modelo-list">${modelos.map((mo) => `
            <div class="rt-modelo-item">
                <div><strong>${escapeHtml(mo.nome)}</strong><span>${escapeHtml(mo.cliente)}</span></div>
                <div class="rt-modelo-actions">
                    <button type="button" class="mini-button" data-use="${escapeHtml(mo.dados)}" data-cli="${escapeHtml(mo.cliente)}">Usar</button>
                    <button type="button" class="mini-button danger" data-del="${escapeHtml(mo.id)}">✕</button>
                </div>
            </div>`).join('')}</div>` : '<p>Nenhum modelo salvo ainda. Crie um pelo botão "Salvar como modelo" no formulário.</p>'}
        <button type="button" class="secondary-button" id="rt-modelos-close">Fechar</button>`;
    card.querySelector('#rt-modelos-close').addEventListener('click', close);
    card.querySelectorAll('[data-use]').forEach((btn) => btn.addEventListener('click', () => {
        const dados = JSON.parse(btn.dataset.use || '{}');
        dados.cliente = btn.dataset.cli;
        close();
        navigateTo('relatorio-tecnico-new', { prefillModelo: JSON.stringify(dados) });
    }));
    card.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', async () => {
        if (!(await confirmar({ titulo: 'Apagar este modelo?', texto: 'Não dá pra desfazer.', botao: 'Apagar modelo' }))) return;
        const rr = await callAPI('deleteRelatorioTecnicoModelo', { user: state.currentUser, id: btn.dataset.del }).catch(() => null);
        if (rr && rr.status === 'success') { showToast('Modelo apagado.'); close(); openRelatorioTecnicoModelosModal(); }
        else showToast((rr && rr.message) || 'Não foi possível apagar.', true);
    }));
}
