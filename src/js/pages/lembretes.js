import { state } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData } from '../api.js';
import { escapeHtml, resolveNotifyOptions, multiCheckFilterFieldHtml, fieldIconSvg, formatDateForInput, formatDateForDisplay, normalizeVisit, visitTypeIcon } from '../utils/format.js';
import { showToast, setSaving, loadingState, addScrollTop, wireMultiCheckFilter, shareWhatsApp } from '../utils/dom.js';
import { initPullToRefresh, ensureStyles, NAV_ICON_SVG } from '../utils/ui.js';
import { TILE_CORES } from './dashboard.js';
import { openComunicadoGeralModal } from './admin.js';

// "Lembretes administrativos" — pedido explícito do Bruno: usar o robô de
// WhatsApp como agenda/lembrete pra cobrar o time administrativo de algo
// (ex.: "comprar tal coisa todo mês", "mandar nota fiscal"), sem misturar
// isso com Agendamentos (que é retorno de visita a cliente, entra nos
// relatórios/contagens de vendedor). Só admin cria; quem está marcado como
// destinatário vê e pode concluir/cancelar o que é dele. Lista simples (sem
// filtros/busca — volume baixo por natureza) com um modal de criação.

function statusLabel(l) {
    if (l.status === 'Concluido') return 'Concluído';
    if (l.status === 'Cancelado') return 'Cancelado';
    if (l.status === 'Encerrado') return 'Encerrado';
    const d = parseDisplayDateLocal(l.dataAlvo);
    if (d) {
        const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
        if (d < hoje) return 'Atrasado';
        if (d.getTime() === hoje.getTime()) return 'Hoje';
    }
    return 'Pendente';
}

function statusClass(l) {
    if (l.status === 'Concluido') return 'pedido';
    if (l.status === 'Cancelado' || l.status === 'Encerrado') return 'erro';
    const label = statusLabel(l);
    if (label === 'Atrasado') return 'erro';
    if (label === 'Hoje') return 'apresentacao';
    return 'preventiva';
}

// Rótulo curto da frequência, pro badge do card — "" quando não repete
// (card fica sem badge nenhum).
const RECORRENCIA_LABELS = { diaria: 'Diária', semanal: 'Semanal', mensal: 'Mensal', anual: 'Anual' };
function recorrenciaBadgeHtml(l) {
    if (!l.recorrencia || l.recorrencia === 'nenhuma') return '';
    let texto = RECORRENCIA_LABELS[l.recorrencia];
    if (!texto && l.recorrencia === 'personalizada') {
        const cfg = l.recorrenciaConfig || {};
        texto = cfg.intervalo ? `A cada ${cfg.intervalo} ${cfg.unidade || 'dias'}` : 'Personalizada';
    }
    if (!texto) texto = l.recorrencia;
    return `<span class="status-tag preventiva" title="Repete">${fieldIconSvg('rotate')} ${escapeHtml(texto)}</span>`;
}

function terminoBadgeHtml(l) {
    if (l.terminoTipo === 'data' && l.terminoData) {
        return `<span class="status-tag pedido" title="Encerra sozinho nessa data">${fieldIconSvg('square')} Até ${escapeHtml(l.terminoData)}</span>`;
    }
    if (l.terminoTipo === 'ocorrencias' && l.terminoOcorrencias) {
        return `<span class="status-tag pedido" title="Para depois dessa quantidade de vezes">${fieldIconSvg('square')} ${l.ocorrenciaNumero || 1}/${l.terminoOcorrencias}x</span>`;
    }
    return '';
}

function parseDisplayDateLocal(value) {
    if (!value || String(value).indexOf('/') === -1) return null;
    const [d, m, y] = String(value).split('/');
    const date = new Date(Number(y), Number(m) - 1, Number(d));
    date.setHours(0, 0, 0, 0);
    return isNaN(date) ? null : date;
}

export async function getLembretesAdmin() {
    try {
        const r = await callAPI('getLembretesAdmin', { user: state.currentUser });
        if (r.status === 'success') { saveCache('lembretesAdmin', r.lembretes || []); }
        return r;
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}

export async function renderLembretesPage() {
    ensureStyles('visits');
    const mainContent = document.getElementById('main-content');
    const cached = loadCache('lembretesAdmin');
    if (cached) {
        state.lembretesAdmin = cached;
        fillLembretesContent(mainContent, state.lembretesAdmin);
        addScrollTop();
        initPullToRefresh(async () => { await refreshLembretes(); });
        getLembretesAdmin().then((r) => {
            if (r.status === 'success' && state.currentPage === 'lembretes') {
                state.lembretesAdmin = r.lembretes || [];
                fillLembretesContent(document.getElementById('main-content'), state.lembretesAdmin);
            }
        });
        return;
    }
    mainContent.innerHTML = loadingState('📌', 'Carregando lembretes...');
    const result = await getLembretesAdmin();
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao carregar lembretes.')}</p>`;
        return;
    }
    state.lembretesAdmin = result.lembretes || [];
    fillLembretesContent(mainContent, state.lembretesAdmin);
    addScrollTop();
    initPullToRefresh(async () => { await refreshLembretes(); });
}

async function refreshLembretes() {
    const r = await getLembretesAdmin();
    if (r.status === 'success' && state.currentPage === 'lembretes') {
        state.lembretesAdmin = r.lembretes || [];
        const el = document.getElementById('main-content');
        if (el) fillLembretesContent(el, state.lembretesAdmin);
    }
}

// Lembrete de sistema do Comodato de Equipamento (ver
// handleCriarLembreteSistemaComodato, lib/handlers/lembretesAdmin.js) — em
// vez de só Concluir, ganha um botão que já monta o link e abre o
// WhatsApp, pronto pra mandar pro Kadu.
const COMODATO_ORIGEM_LINK = {
    'comodato-semanal': { page: 'comodato-preencher', label: '📋 Enviar link pro Kadu', texto: 'Por gentileza, registra o comodato de equipamento dessa semana.' },
    'comodato-conferencia': { page: 'comodato-conferencia', label: '🔍 Enviar conferência', texto: 'Por gentileza, confirma quais equipamentos ainda estão com o cliente.' }
};
function comodatoOrigemBotaoHtml(l) {
    const def = COMODATO_ORIGEM_LINK[l.origem];
    if (!def || l.status !== 'Pendente') return '';
    return `<button type="button" class="text-link" data-lembrete-comodato-link="${escapeHtml(l.id)}" data-comodato-origem="${escapeHtml(l.origem)}">${def.label}</button>`;
}

// Lembrete "normal" (não vem do Comodato) não tinha nenhum jeito rápido de
// mandar pro destinatário — só dava pra ler aqui dentro do app. Monta uma
// mensagem a partir do próprio texto/prazo/destinatário e copia pra área de
// transferência, pra colar onde quiser (WhatsApp, SMS, etc). Os dois lembretes
// de sistema do Comodato já têm seu próprio botão mais específico (com o link
// embutido), então esse aqui não duplica pra eles.
function lembreteWhatsappTexto(l) {
    const partes = [
        `*Lembrete:* ${l.texto || '-'}`,
        l.dataAlvo ? `Prazo: ${l.dataAlvo}` : '',
        (l.destinatarios || []).length ? `Pra: ${l.destinatarios.join(', ')}` : ''
    ].filter(Boolean);
    return partes.join('\n');
}
function lembreteWhatsappBotaoHtml(l) {
    if (COMODATO_ORIGEM_LINK[l.origem]) return '';
    return `<button type="button" class="text-link" data-lembrete-whatsapp="${escapeHtml(l.id)}">${fieldIconSvg('send')} Copiar mensagem</button>`;
}

function lembreteCardHtml(l, { isAdmin, podeAgir }) {
    const acoes = [];
    if (podeAgir && l.status === 'Pendente') {
        acoes.push(comodatoOrigemBotaoHtml(l));
        acoes.push(lembreteWhatsappBotaoHtml(l));
        acoes.push(`<button type="button" class="text-link" data-lembrete-concluir="${escapeHtml(l.id)}">✅ Concluir</button>`);
        acoes.push(`<button type="button" class="text-link" data-lembrete-cancelar="${escapeHtml(l.id)}">Cancelar</button>`);
    }
    if (isAdmin) {
        acoes.push(`<button type="button" class="text-link" data-lembrete-editar="${escapeHtml(l.id)}">✏️ Editar</button>`);
        acoes.push(`<button type="button" class="text-link" data-lembrete-apagar="${escapeHtml(l.id)}">🗑️ Apagar</button>`);
    }
    return `
        <div class="card" data-lembrete-id="${escapeHtml(l.id)}" style="margin-bottom:0.5rem">
            <div class="item-top">
                <span class="item-name">${escapeHtml(l.texto || '-')}</span>
                <span class="status-tag ${statusClass(l)}">${statusLabel(l)}</span>
            </div>
            <div class="item-meta">${escapeHtml(['📅 ' + (l.dataAlvo || '-'), '👤 ' + (l.destinatarios || []).join(', ')].filter(Boolean).join(' · '))} ${recorrenciaBadgeHtml(l)} ${terminoBadgeHtml(l)}</div>
            ${acoes.length ? `<div style="display:flex;gap:0.9rem;margin-top:0.5rem;flex-wrap:wrap">${acoes.join('')}</div>` : ''}
        </div>`;
}

// Resumo de visitas Open/Close pro Kadu — pedido do Bruno. "Open"/"Close"
// aqui é o próprio tipoVisita (ver visitTypeIcon em format.js, que já trata
// esses dois como categorias conhecidas), não tem relação com Agendamentos.
// Padrão é "ontem", mas numa segunda-feira "ontem" é domingo (sem visita
// nenhuma) — adianta pra sexta, assim a segunda já junta sex/sáb/dom de
// uma vez, sem o usuário ter que lembrar de ajustar.
function resumoVisitasRangePadrao() {
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    const ate = new Date(hoje);
    ate.setDate(ate.getDate() - 1);
    const de = new Date(ate);
    if (hoje.getDay() === 1) { de.setDate(ate.getDate() - 2); }
    return { de, ate };
}

// Filtro de tipos agora é configurável (antes era só Open/Close fixo) —
// Bruno quer poder mandar outros tipos de visita pro Kadu no futuro, sem
// precisar de código novo toda vez. tiposSelecionados vem de um
// multiCheckFilter sobre a mesma lista de Tipos de Visita (formData,
// cadastrada em Admin) que o resto do app já usa — comparação é por nome
// exato (case-insensitive), não mais "contém OPEN/CLOSE" por substring.
function visitasPorTiposNoRange(visits, tiposSelecionados, de, ate) {
    const deMs = de.getTime();
    const ateMs = ate.getTime();
    const selecionadosLower = tiposSelecionados.map((t) => t.toLowerCase());
    const porTipo = new Map();
    (visits || []).forEach((v) => {
        const d = parseDisplayDateLocal(v.dataVisita);
        if (!d || d.getTime() < deMs || d.getTime() > ateMs) return;
        const idx = selecionadosLower.indexOf(String(v.tipoVisita || '').toLowerCase());
        if (idx === -1) return;
        const tipoOriginal = tiposSelecionados[idx];
        if (!porTipo.has(tipoOriginal)) { porTipo.set(tipoOriginal, []); }
        porTipo.get(tipoOriginal).push(v);
    });
    const porData = (a, b) => (parseDisplayDateLocal(a.dataVisita)?.getTime() || 0) - (parseDisplayDateLocal(b.dataVisita)?.getTime() || 0);
    return tiposSelecionados.map((tipo) => ({ tipo, visitas: (porTipo.get(tipo) || []).sort(porData) }));
}

// Toda visita "Close Manutenção" criada automaticamente ao salvar um
// Relatório de Manutenção (ver manutencao.js) nasce com essa observação
// fixa — não é nota de ninguém, é só metadado interno (nº do relatório),
// sem nenhuma informação útil pro Kadu. Trata como se não tivesse
// observação nenhuma, só pra não poluir o resumo com isso.
const OBS_VISITA_AUTOGERADA = /^Visita gerada automaticamente pelo Relatório de Manutenção/i;

function montarResumoVisitasTexto(de, ate, grupos) {
    const rangeLabel = de.getTime() === ate.getTime()
        ? formatDateForDisplay(de)
        : `${formatDateForDisplay(de)} a ${formatDateForDisplay(ate)}`;
    const linha = (v) => {
        const obs = (v.observacao && !OBS_VISITA_AUTOGERADA.test(v.observacao)) ? v.observacao.trim() : '';
        const base = `*${v.cliente || '-'}* — ${v.dataVisita || '-'}`;
        return obs ? `${base}\n📝 ${obs}` : base;
    };
    const partes = [`*Resumo de visitas — ${rangeLabel}*`];
    grupos.forEach((g) => {
        partes.push('');
        partes.push(`${visitTypeIcon(g.tipo)} *${g.tipo}* (${g.visitas.length})`);
        // Linha em branco ENTRE cada visita (não só entre grupos) — sem isso
        // uma observação de várias linhas grudava visualmente na visita
        // seguinte e ficava impossível separar uma da outra no WhatsApp.
        partes.push(g.visitas.length ? g.visitas.map(linha).join('\n\n') : '- Nenhuma');
    });
    return partes.join('\n');
}

// Padrão (antes de carregar a lista de tipos configurados, ou antes de o
// usuário escolher algo pela 1ª vez) marca qualquer tipo com "open"/"close"
// no nome — cobre o uso atual sem precisar configurar nada de cara.
function tiposPadraoOpenClose(tiposDisponiveis) {
    const padrao = tiposDisponiveis.filter((t) => /open|close/i.test(t));
    return padrao.length ? padrao : tiposDisponiveis;
}

// Lembra os tipos escolhidos entre visitas à página (só nesse navegador —
// é preferência de uso, não dado do servidor). Se um tipo salvo deixou de
// existir (ex.: removido em Admin), ignora e recalcula padrão, pra nunca
// salvar com o filtro "vazio" sem o usuário ter escolhido isso de verdade.
const RESUMO_TIPOS_STORAGE_KEY = 'apv_resumo_visitas_tipos';
function carregarTiposSalvos(tiposDisponiveis) {
    try {
        const salvos = (localStorage.getItem(RESUMO_TIPOS_STORAGE_KEY) || '').split(',').filter(Boolean);
        const validos = salvos.filter((t) => tiposDisponiveis.includes(t));
        return validos.length ? validos : null;
    } catch (e) { return null; }
}
function salvarTiposEscolhidos(tipos) {
    try { localStorage.setItem(RESUMO_TIPOS_STORAGE_KEY, tipos.join(',')); } catch (e) {}
}

function resumoVisitasCardHtml() {
    const { de, ate } = resumoVisitasRangePadrao();
    return `
        <div class="card" style="margin-bottom:0.75rem">
            <p style="margin:0 0 0.3rem;font-weight:700;display:flex;align-items:center;gap:0.4rem">
                <span class="item-name-icon" aria-hidden="true">${fieldIconSvg('clipboard')}</span>
                Resumo de visitas
            </p>
            <p class="field-helper-text" style="margin:0 0 0.5rem">Pra mandar pro Kadu. Padrão: dia anterior (segunda já junta sex/sáb/dom).</p>
            ${multiCheckFilterFieldHtml('Tipos de visita', 'resumo-oc-tipos', 'Carregando...')}
            <div class="form-row-pair">
                <div class="form-group">
                    <label for="resumo-oc-de">De</label>
                    <input type="date" id="resumo-oc-de" value="${formatDateForInput(de)}">
                </div>
                <div class="form-group">
                    <label for="resumo-oc-ate">Até</label>
                    <input type="date" id="resumo-oc-ate" value="${formatDateForInput(ate)}">
                </div>
            </div>
            <div style="display:flex;align-items:center;gap:0.9rem;flex-wrap:wrap;margin-top:0.4rem">
                <button type="button" class="mini-button" id="resumo-oc-copiar">Copiar resumo</button>
                <button type="button" class="text-link" id="resumo-oc-criar-lembrete">${fieldIconSvg('bell')} Criar lembrete diário pra não esquecer</button>
            </div>
        </div>`;
}

async function wireResumoVisitasCard(mainContent) {
    mainContent.querySelector('#resumo-oc-criar-lembrete')?.addEventListener('click', () => {
        const nome = state.currentUser?.name || '';
        openCreateLembreteModal(
            'Enviar resumo de visitas pro Kadu',
            'diaria',
            { apenasUteis: true },
            nome ? [nome] : []
        );
    });

    const fd = await ensureFormData();
    const tiposInput = mainContent.querySelector('#resumo-oc-tipos');
    if (!tiposInput) return; // já navegou pra outra página antes da resposta chegar
    const tiposDisponiveis = ((fd.data && fd.data.tiposVisita) || []).map((t) => t.tipo).filter(Boolean);
    tiposInput.value = (carregarTiposSalvos(tiposDisponiveis) || tiposPadraoOpenClose(tiposDisponiveis)).join(',');
    wireMultiCheckFilter({
        triggerId: 'resumo-oc-tipos-trigger', inputId: 'resumo-oc-tipos', menuId: 'resumo-oc-tipos-menu',
        options: tiposDisponiveis, emptyLabel: 'Nenhum tipo selecionado'
    });
    tiposInput.addEventListener('change', () => salvarTiposEscolhidos((tiposInput.value || '').split(',').filter(Boolean)));

    mainContent.querySelector('#resumo-oc-copiar')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const deVal = mainContent.querySelector('#resumo-oc-de')?.value;
        const ateVal = mainContent.querySelector('#resumo-oc-ate')?.value;
        const de = deVal ? new Date(deVal + 'T00:00:00') : null;
        const ate = ateVal ? new Date(ateVal + 'T00:00:00') : null;
        if (!de || !ate || de > ate) { showToast('Confira as datas.', true); return; }
        const tiposSelecionados = (tiposInput.value || '').split(',').filter(Boolean);
        if (!tiposSelecionados.length) { showToast('Selecione ao menos um tipo de visita.', true); return; }
        setSaving(true, btn, 'Gerando...');
        const r = await callAPI('getVisits', { user: state.currentUser, dias: 0 }).catch((err) => ({ status: 'error', message: err.message }));
        setSaving(false, btn);
        if (!r || r.status !== 'success') { showToast((r && r.message) || 'Erro ao buscar visitas.', true); return; }
        // getVisits cru vem com as chaves da planilha ('Tipo da Visita',
        // 'Data da Visita', 'Cliente'...), não as camelCase (tipoVisita,
        // dataVisita, cliente) — normalizeVisit traduz, mesma função que
        // visits.js já usa em toda resposta dessa mesma action.
        const grupos = visitasPorTiposNoRange((r.visits || []).map(normalizeVisit), tiposSelecionados, de, ate);
        const total = grupos.reduce((n, g) => n + g.visitas.length, 0);
        if (!total) { showToast('Nenhuma visita desses tipos nesse período.'); return; }
        navigator.clipboard.writeText(montarResumoVisitasTexto(de, ate, grupos))
            .then(() => showToast(`Copiado! ${total} visita(s).`))
            .catch(() => showToast('Não foi possível copiar.', true));
    });
}

// Agrupa os lembretes Pendentes por destinatário — pra quem cuida de vários
// lembretes de várias pessoas conseguir copiar e mandar pra cada uma de uma
// vez, em vez de abrir lembrete por lembrete. Um lembrete com mais de um
// destinatário aparece na lista de cada um deles (a mensagem é do ponto de
// vista de quem recebe).
function agruparPendentesPorPessoa(lembretes) {
    const porPessoa = new Map();
    lembretes.filter((l) => l.status === 'Pendente').forEach((l) => {
        (l.destinatarios || []).forEach((d) => {
            const nome = String(d || '').trim();
            if (!nome) return;
            if (!porPessoa.has(nome)) { porPessoa.set(nome, []); }
            porPessoa.get(nome).push(l);
        });
    });
    porPessoa.forEach((lista) => lista.sort((a, b) => (parseDisplayDateLocal(a.dataAlvo)?.getTime() || 0) - (parseDisplayDateLocal(b.dataAlvo)?.getTime() || 0)));
    return new Map([...porPessoa.entries()].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR')));
}

function textoLembretesPessoa(nome, lista) {
    const linha = (l) => `- ${l.texto || '-'}${l.dataAlvo ? ` (prazo: ${l.dataAlvo})` : ''}`;
    return [`*Lembretes — ${nome}*`, '', ...lista.map(linha)].join('\n');
}

function lembretesPorPessoaCardHtml(lembretes) {
    const porPessoa = agruparPendentesPorPessoa(lembretes);
    if (!porPessoa.size) return '';
    const linhas = [...porPessoa.entries()].map(([nome, lista]) => `
        <div class="item-top" style="margin-bottom:0.3rem">
            <span class="item-name">${escapeHtml(nome)} <span class="helper-text">(${lista.length})</span></span>
            <button type="button" class="text-link" data-lembretes-copiar-pessoa="${escapeHtml(nome)}">${fieldIconSvg('send')} Copiar tudo</button>
        </div>`).join('');
    return `
        <div class="card" style="margin-bottom:0.75rem">
            <p style="margin:0 0 0.3rem;font-weight:700;display:flex;align-items:center;gap:0.4rem">
                <span class="item-name-icon" aria-hidden="true">${fieldIconSvg('user')}</span>
                Lembretes por pessoa
            </p>
            <p class="field-helper-text" style="margin:0 0 0.5rem">Copia de uma vez todos os lembretes pendentes de uma pessoa, pra mandar no WhatsApp dela.</p>
            ${linhas}
        </div>`;
}

function fillLembretesContent(mainContent, lembretes) {
    const isAdmin = String(state.currentUser?.profile || '').trim().toLowerCase() === 'admin';
    const userName = String(state.currentUser?.name || '').trim().toLowerCase();
    const podeAgirEm = (l) => isAdmin || (l.destinatarios || []).some((d) => String(d).trim().toLowerCase() === userName);

    // fillLembretesContent reconstroi a tela do zero toda vez que chega um
    // refresh em 2o plano (ver renderLembretesPage/refreshLembretes/qualquer
    // ação de lembrete) — sem isso, as datas que o usuário escolheu no card
    // "Resumo de visitas" voltavam pro padrão (ontem) sozinhas, no meio da
    // digitação, e o "Copiar resumo" saía usando as datas erradas.
    const _resumoDeVal = mainContent.querySelector('#resumo-oc-de')?.value;
    const _resumoAteVal = mainContent.querySelector('#resumo-oc-ate')?.value;

    const pendentes = [...lembretes]
        .filter((l) => l.status === 'Pendente')
        .sort((a, b) => (parseDisplayDateLocal(a.dataAlvo)?.getTime() || 0) - (parseDisplayDateLocal(b.dataAlvo)?.getTime() || 0));
    const historico = [...lembretes]
        .filter((l) => l.status !== 'Pendente')
        .sort((a, b) => (parseDisplayDateLocal(b.dataAlvo)?.getTime() || 0) - (parseDisplayDateLocal(a.dataAlvo)?.getTime() || 0));

    mainContent.innerHTML = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.lembretes}" aria-hidden="true">${NAV_ICON_SVG.lembretes}</span>
                <div>
                    <h2>Lembretes</h2>
                    <p class="page-subtitle">Avisos recorrentes pro time administrativo, via WhatsApp</p>
                </div>
            </div>
            ${isAdmin ? `
            <div style="display:flex;gap:0.5rem">
                <button class="secondary-button" id="btn-comunicado-geral" type="button" style="width:auto">📢 Comunicado geral</button>
                <button class="primary-btn" id="btn-new-lembrete" type="button">+ Novo Lembrete</button>
            </div>` : ''}
        </div>
        ${isAdmin ? resumoVisitasCardHtml() : ''}
        ${isAdmin ? lembretesPorPessoaCardHtml(lembretes) : ''}
        ${pendentes.length === 0 && historico.length === 0 ? `
            <div class="empty-state">
                <span class="empty-state-icon">📌</span>
                <p>Nenhum lembrete ${isAdmin ? 'criado' : 'atribuído a você'} ainda.</p>
            </div>
        ` : `
            <p class="section-label">Pendentes</p>
            ${pendentes.length
                ? pendentes.map((l) => lembreteCardHtml(l, { isAdmin, podeAgir: podeAgirEm(l) })).join('')
                : '<p class="helper-text" style="text-align:center;padding:0.5rem 0">Nenhum lembrete pendente.</p>'}
            ${historico.length ? `
                <p style="margin:0.75rem 0 0.4rem">
                    <span class="text-link" role="button" tabindex="0" id="lembretes-historico-toggle">👁️ Mostrar histórico (${historico.length})</span>
                </p>
                <div id="lembretes-historico" hidden>
                    ${historico.map((l) => lembreteCardHtml(l, { isAdmin, podeAgir: false })).join('')}
                </div>
            ` : ''}
        `}
    `;

    document.getElementById('btn-new-lembrete')?.addEventListener('click', () => openCreateLembreteModal());
    document.getElementById('btn-comunicado-geral')?.addEventListener('click', () => openComunicadoGeralModal());
    if (isAdmin) {
        wireResumoVisitasCard(mainContent);
        if (_resumoDeVal) { const el = document.getElementById('resumo-oc-de'); if (el) el.value = _resumoDeVal; }
        if (_resumoAteVal) { const el = document.getElementById('resumo-oc-ate'); if (el) el.value = _resumoAteVal; }
    }

    mainContent.querySelectorAll('[data-lembretes-copiar-pessoa]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const nome = btn.dataset.lembretesCopiarPessoa;
            const lista = agruparPendentesPorPessoa(lembretes).get(nome) || [];
            navigator.clipboard.writeText(textoLembretesPessoa(nome, lista))
                .then(() => showToast('Mensagem copiada!'))
                .catch(() => showToast('Não foi possível copiar.', true));
        });
    });

    document.getElementById('lembretes-historico-toggle')?.addEventListener('click', () => {
        const el = document.getElementById('lembretes-historico');
        const toggle = document.getElementById('lembretes-historico-toggle');
        el.hidden = !el.hidden;
        toggle.textContent = el.hidden ? `👁️ Mostrar histórico (${historico.length})` : '🙈 Ocultar histórico';
    });

    mainContent.querySelectorAll('[data-lembrete-editar]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const l = (state.lembretesAdmin || []).find((x) => String(x.id) === String(btn.dataset.lembreteEditar));
            if (l) openEditLembreteModal(l);
        });
    });
    mainContent.querySelectorAll('[data-lembrete-comodato-link]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const def = COMODATO_ORIGEM_LINK[btn.dataset.comodatoOrigem];
            if (!def) return;
            const link = `${window.location.origin}/?goto=${def.page}`;
            shareWhatsApp(def.texto + '\n' + link);
        });
    });
    mainContent.querySelectorAll('[data-lembrete-whatsapp]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const l = (state.lembretesAdmin || []).find((x) => String(x.id) === String(btn.dataset.lembreteWhatsapp));
            if (!l) return;
            navigator.clipboard.writeText(lembreteWhatsappTexto(l))
                .then(() => showToast('Mensagem copiada!'))
                .catch(() => showToast('Não foi possível copiar.', true));
        });
    });
    mainContent.querySelectorAll('[data-lembrete-concluir]').forEach((btn) => {
        btn.addEventListener('click', () => atualizarStatusLembrete(btn.dataset.lembreteConcluir, 'Concluido', btn));
    });
    mainContent.querySelectorAll('[data-lembrete-cancelar]').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (!confirm('Cancelar este lembrete? Se ele repete, a série para aqui (não gera a próxima ocorrência).')) return;
            atualizarStatusLembrete(btn.dataset.lembreteCancelar, 'Cancelado', btn);
        });
    });
    mainContent.querySelectorAll('[data-lembrete-apagar]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (!confirm('Apagar este lembrete? Essa ação não pode ser desfeita.')) return;
            setSaving(true, btn, '');
            const r = await callAPI('deleteLembreteAdmin', { id: btn.dataset.lembreteApagar, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (r && r.status === 'success') {
                state.lembretesAdmin = (state.lembretesAdmin || []).filter((x) => String(x.id) !== String(btn.dataset.lembreteApagar));
                saveCache('lembretesAdmin', state.lembretesAdmin);
                showToast('Lembrete apagado.');
                fillLembretesContent(mainContent, state.lembretesAdmin);
            } else {
                showToast((r && r.message) || 'Não foi possível apagar.', true);
                setSaving(false, btn);
            }
        });
    });
}

async function atualizarStatusLembrete(id, status, btn) {
    setSaving(true, btn, '');
    const r = await callAPI('updateLembreteAdmin', { id, status, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
    if (r && r.status === 'success') {
        const idx = (state.lembretesAdmin || []).findIndex((x) => String(x.id) === String(id));
        if (idx >= 0) state.lembretesAdmin[idx] = r.lembrete;
        if (r.proximo) state.lembretesAdmin.push(r.proximo);
        saveCache('lembretesAdmin', state.lembretesAdmin);
        showToast(status === 'Concluido'
            ? (r.proximo ? 'Lembrete concluído — próxima ocorrência já agendada.' : 'Lembrete concluído.')
            : 'Lembrete cancelado.');
        const mainContent = document.getElementById('main-content');
        if (mainContent) fillLembretesContent(mainContent, state.lembretesAdmin);
    } else {
        showToast((r && r.message) || 'Não foi possível salvar.', true);
        setSaving(false, btn);
    }
}

// Pra criar (sem "lembrete") ou editar (com) — só o que já existe no
// backend (handleUpdateLembreteAdmin já aceitava editar todos os campos,
// não só o status) ganhou uma tela pra isso: antes só dava pra
// Concluir/Cancelar/Apagar, nunca corrigir data/texto/destinatários de um
// lembrete já criado.
export async function openCreateLembreteModal(prefillTexto, prefillRecorrencia, prefillConfig, prefillDestinatarios) {
    return openLembreteFormModal({ prefillTexto, prefillRecorrencia, prefillConfig, prefillDestinatarios });
}

export async function openEditLembreteModal(lembrete) {
    return openLembreteFormModal({ lembrete });
}

// "dd/mm/aaaa" -> "aaaa-mm-dd" (o que um <input type="date"> aceita de
// volta) — inverso de formatarDataBr, mais abaixo.
function isoFromDataBr(valueBr) {
    if (!valueBr || String(valueBr).indexOf('/') === -1) return '';
    const [d, m, y] = String(valueBr).split('/');
    return `${y}-${m}-${d}`;
}

async function openLembreteFormModal({ lembrete = null, prefillTexto = '', prefillRecorrencia = '', prefillConfig = null, prefillDestinatarios = null } = {}) {
    const formDataResult = await ensureFormData();
    const vendedoresAll = (formDataResult.data && formDataResult.data.vendedores) || [];
    const notifyOptions = resolveNotifyOptions(vendedoresAll, state.currentUser);
    const editando = !!lembrete;

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const defaultDate = new Date();
    defaultDate.setDate(defaultDate.getDate() + 1);
    const dataInicial = editando ? isoFromDataBr(lembrete.dataAlvo) : defaultDate.toISOString().slice(0, 10);
    const recInicial = editando ? (lembrete.recorrencia || 'nenhuma') : (prefillRecorrencia || 'nenhuma');
    const cfgInicial = editando ? (lembrete.recorrenciaConfig || {}) : (prefillConfig || {});
    const terminoInicial = editando ? (lembrete.terminoTipo || 'nunca') : 'nunca';
    overlay.innerHTML = `
        <div class="modal-card newag-modal">
            <div class="newag-modal-header">
                <span class="newag-modal-header-icon" aria-hidden="true">📌</span>
                <h3>${editando ? 'Editar lembrete' : 'Novo lembrete'}</h3>
                <button type="button" class="newag-modal-close" id="lembrete-close" aria-label="Fechar">✕</button>
            </div>
            <div class="newag-modal-body">
                <div class="form-group full-width">
                    <label for="lembrete-texto">Lembrete *</label>
                    <textarea id="lembrete-texto" rows="2" placeholder="Ex.: Comprar etiquetas, Enviar nota fiscal da Unimed">${escapeHtml(editando ? lembrete.texto : (prefillTexto || ''))}</textarea>
                </div>
                <div class="form-group full-width">
                    <label for="lembrete-data">Data *</label>
                    <input type="date" id="lembrete-data" value="${dataInicial}">
                </div>
                <div class="form-group full-width">
                    <label for="lembrete-frequencia">Frequência</label>
                    <select id="lembrete-frequencia">
                        <option value="nenhuma"${recInicial === 'nenhuma' ? ' selected' : ''}>Não repete</option>
                        <option value="diaria"${recInicial === 'diaria' ? ' selected' : ''}>Diária</option>
                        <option value="semanal"${recInicial === 'semanal' ? ' selected' : ''}>Semanal</option>
                        <option value="mensal"${recInicial === 'mensal' ? ' selected' : ''}>Mensal (mesmo dia da data acima)</option>
                        <option value="anual"${recInicial === 'anual' ? ' selected' : ''}>Anual (mesmo dia/mês da data acima)</option>
                        <option value="personalizada"${recInicial === 'personalizada' ? ' selected' : ''}>Personalizada</option>
                    </select>
                </div>
                <div class="form-group full-width" id="lembrete-freq-diaria" hidden>
                    <label class="newag-repetir-row">
                        <input type="checkbox" id="lembrete-dias-uteis" style="width:auto;min-height:0"${cfgInicial.apenasUteis ? ' checked' : ''}>
                        Só em dias úteis (pula sábado/domingo)
                    </label>
                </div>
                <div class="form-group full-width" id="lembrete-freq-semanal" hidden>
                    <label>Em quais dias da semana</label>
                    <div class="radio-group" style="flex-wrap:wrap">
                        ${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d, i) => `
                            <label class="radio-pill"><input type="checkbox" class="lembrete-dia-semana" value="${i}"${(cfgInicial.dias || []).includes(i) ? ' checked' : ''}><span>${d}</span></label>
                        `).join('')}
                    </div>
                </div>
                <div class="form-group full-width" id="lembrete-freq-personalizada" hidden>
                    <label for="lembrete-intervalo">A cada</label>
                    <div style="display:flex;gap:0.5rem;align-items:center">
                        <input type="number" id="lembrete-intervalo" min="1" value="${cfgInicial.intervalo || 1}" style="max-width:90px">
                        <select id="lembrete-unidade">
                            <option value="dias"${(cfgInicial.unidade || 'dias') === 'dias' ? ' selected' : ''}>dias</option>
                            <option value="semanas"${cfgInicial.unidade === 'semanas' ? ' selected' : ''}>semanas</option>
                            <option value="meses"${cfgInicial.unidade === 'meses' ? ' selected' : ''}>meses</option>
                        </select>
                    </div>
                </div>
                <div class="form-group full-width" id="lembrete-freq-fds" hidden>
                    <label for="lembrete-ajuste-fds">Se a próxima cair num fim de semana</label>
                    <select id="lembrete-ajuste-fds">
                        <option value="manter"${(cfgInicial.ajusteFimDeSemana || 'manter') === 'manter' ? ' selected' : ''}>Manter mesmo assim</option>
                        <option value="adiar"${cfgInicial.ajusteFimDeSemana === 'adiar' ? ' selected' : ''}>Adiar pro próximo dia útil</option>
                        <option value="antecipar"${cfgInicial.ajusteFimDeSemana === 'antecipar' ? ' selected' : ''}>Antecipar pro dia útil anterior</option>
                    </select>
                </div>
                <div class="form-group full-width" id="lembrete-freq-help" hidden>
                    <p class="helper-text" style="text-align:left;margin:0">Ao concluir, a próxima ocorrência já é criada sozinha — cancelar em vez de concluir encerra a série.</p>
                </div>
                <div class="form-group full-width">
                    <label>Termina</label>
                    <div class="radio-group" style="flex-wrap:wrap">
                        <label class="radio-pill"><input type="radio" name="lembrete-termino" value="nunca"${terminoInicial === 'nunca' ? ' checked' : ''}><span>Nunca</span></label>
                        <label class="radio-pill"><input type="radio" name="lembrete-termino" value="data"${terminoInicial === 'data' ? ' checked' : ''}><span id="lembrete-termino-data-opt-label">Numa data</span></label>
                        <label class="radio-pill" id="lembrete-termino-ocorrencias-opt" hidden><input type="radio" name="lembrete-termino" value="ocorrencias"${terminoInicial === 'ocorrencias' ? ' checked' : ''}><span>Depois de X vezes</span></label>
                    </div>
                    <p class="helper-text" style="text-align:left;margin:0.2rem 0 0" id="lembrete-termino-help"></p>
                </div>
                <div class="form-group full-width" id="lembrete-termino-data-group" hidden>
                    <label for="lembrete-termino-data">Até quando</label>
                    <input type="date" id="lembrete-termino-data" value="${editando ? isoFromDataBr(lembrete.terminoData) : ''}">
                </div>
                <div class="form-group full-width" id="lembrete-termino-ocorrencias-group" hidden>
                    <label for="lembrete-termino-ocorrencias">Depois de quantas vezes</label>
                    <input type="number" id="lembrete-termino-ocorrencias" min="1" value="${editando && lembrete.terminoOcorrencias ? lembrete.terminoOcorrencias : 3}">
                </div>
                ${multiCheckFilterFieldHtml('Destinatário(s) *', 'lembrete-destinatarios')}
            </div>
            <div class="newag-modal-footer">
                <button type="button" class="secondary-button" id="lembrete-cancel">Cancelar</button>
                <button type="button" class="primary-button" id="lembrete-save">${editando ? 'Salvar alterações' : 'Salvar lembrete'}</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    if (editando) overlay.querySelector('#lembrete-destinatarios').value = lembrete.destinatarios.join(',');
    else if (prefillDestinatarios && prefillDestinatarios.length) overlay.querySelector('#lembrete-destinatarios').value = prefillDestinatarios.join(',');
    wireMultiCheckFilter({
        triggerId: 'lembrete-destinatarios-trigger', inputId: 'lembrete-destinatarios', menuId: 'lembrete-destinatarios-menu',
        options: notifyOptions, emptyLabel: 'Escolha...'
    });

    const close = () => overlay.remove();
    overlay.querySelector('#lembrete-close').addEventListener('click', close);
    overlay.querySelector('#lembrete-cancel').addEventListener('click', close);

    // "dd/mm/aaaa" a partir do value (aaaa-mm-dd) de um <input type="date">
    // — só pra mostrar de volta no rótulo "Nessa data (dd/mm/aaaa)" abaixo.
    const formatarDataBr = (isoVal) => {
        if (!isoVal) return '';
        const [y, m, d] = isoVal.split('-');
        return `${d}/${m}/${y}`;
    };

    // Mostra só os campos que fazem sentido pra frequência escolhida — e
    // "depois de X vezes" só existe fazendo sentido pra quem repete (um
    // lembrete que não repete não tem "quantas vezes").
    const atualizarVisibilidadeFrequencia = () => {
        const freq = overlay.querySelector('#lembrete-frequencia').value;
        overlay.querySelector('#lembrete-freq-diaria').hidden = freq !== 'diaria';
        overlay.querySelector('#lembrete-freq-semanal').hidden = freq !== 'semanal';
        overlay.querySelector('#lembrete-freq-personalizada').hidden = freq !== 'personalizada';
        overlay.querySelector('#lembrete-freq-fds').hidden = (freq === 'nenhuma' || freq === 'diaria');
        overlay.querySelector('#lembrete-freq-help').hidden = freq === 'nenhuma';
        const ocorrenciasOpt = overlay.querySelector('#lembrete-termino-ocorrencias-opt');
        ocorrenciasOpt.hidden = freq === 'nenhuma';
        if (freq === 'nenhuma' && overlay.querySelector('input[name="lembrete-termino"][value="ocorrencias"]').checked) {
            overlay.querySelector('input[name="lembrete-termino"][value="nunca"]').checked = true;
        }
        atualizarVisibilidadeTermino();
    };
    // Sem repetir, a única data que existe é a de cima ("Data") — pedir
    // "Até quando" de novo, separado, era confuso e redundante (a pessoa
    // preenchia a mesma data duas vezes). "Nessa data" agora reaproveita a
    // Data já escolhida direto, sem campo novo; só quando REPETE é que faz
    // sentido ter um "Até quando" de verdade, mais pra frente que a 1ª data.
    const atualizarVisibilidadeTermino = () => {
        const freq = overlay.querySelector('#lembrete-frequencia').value;
        const dataVal = overlay.querySelector('#lembrete-data').value;
        const tipo = overlay.querySelector('input[name="lembrete-termino"]:checked')?.value || 'nunca';
        const semRepetir = freq === 'nenhuma';
        overlay.querySelector('#lembrete-termino-data-opt-label').textContent = semRepetir
            ? `Nessa data${dataVal ? ' (' + formatarDataBr(dataVal) + ')' : ''}`
            : 'Numa data';
        overlay.querySelector('#lembrete-termino-help').textContent = semRepetir
            ? '"Nessa data" encerra o lembrete sozinho no dia marcado acima (Data) — sem precisar Concluir/Cancelar na mão. "Nunca" fica pendente até alguém concluir ou cancelar.'
            : '"Numa data" para a série de gerar novas ocorrências a partir desse dia (diferente da Data acima, que é só a 1ª). "Nunca" repete pra sempre até alguém cancelar.';
        overlay.querySelector('#lembrete-termino-data-group').hidden = !(tipo === 'data' && !semRepetir);
        overlay.querySelector('#lembrete-termino-ocorrencias-group').hidden = tipo !== 'ocorrencias';
    };
    overlay.querySelector('#lembrete-frequencia').addEventListener('change', atualizarVisibilidadeFrequencia);
    overlay.querySelector('#lembrete-data').addEventListener('change', atualizarVisibilidadeTermino);
    overlay.querySelectorAll('input[name="lembrete-termino"]').forEach((el) => el.addEventListener('change', atualizarVisibilidadeTermino));
    // Editando um lembrete que já repete (ou já tem término definido), os
    // campos de frequência/término precisam aparecer desde a abertura do
    // modal, não só depois de mexer no <select> — atualizarVisibilidadeFrequencia
    // já chama atualizarVisibilidadeTermino no final.
    atualizarVisibilidadeFrequencia();

    overlay.querySelector('#lembrete-save').addEventListener('click', async () => {
        const btn = overlay.querySelector('#lembrete-save');
        const texto = overlay.querySelector('#lembrete-texto').value.trim();
        const dataVal = overlay.querySelector('#lembrete-data').value;
        const destinatariosVal = (overlay.querySelector('#lembrete-destinatarios').value || '').split(',').filter(Boolean);
        if (!texto) { showToast('Escreva o lembrete.', true); return; }
        if (!dataVal) { showToast('Informe a data.', true); return; }
        if (!destinatariosVal.length) { showToast('Escolha quem deve receber.', true); return; }

        const recorrencia = overlay.querySelector('#lembrete-frequencia').value;
        const recorrenciaConfig = {};
        if (recorrencia === 'diaria') {
            recorrenciaConfig.apenasUteis = overlay.querySelector('#lembrete-dias-uteis').checked;
        } else if (recorrencia === 'semanal') {
            recorrenciaConfig.dias = Array.from(overlay.querySelectorAll('.lembrete-dia-semana:checked')).map((el) => Number(el.value));
            if (!recorrenciaConfig.dias.length) { showToast('Escolha pelo menos um dia da semana.', true); return; }
        } else if (recorrencia === 'personalizada') {
            recorrenciaConfig.intervalo = Number(overlay.querySelector('#lembrete-intervalo').value) || 1;
            recorrenciaConfig.unidade = overlay.querySelector('#lembrete-unidade').value;
        }
        if (recorrencia !== 'nenhuma') {
            recorrenciaConfig.ajusteFimDeSemana = overlay.querySelector('#lembrete-ajuste-fds').value;
        }

        const terminoTipo = overlay.querySelector('input[name="lembrete-termino"]:checked')?.value || 'nunca';
        let terminoData = '';
        let terminoOcorrencias;
        if (terminoTipo === 'data') {
            // Sem repetir, não existe campo "Até quando" separado na tela
            // (reaproveita a própria Data) — ver atualizarVisibilidadeTermino.
            terminoData = recorrencia === 'nenhuma' ? dataVal : overlay.querySelector('#lembrete-termino-data').value;
            if (!terminoData) { showToast('Informe até quando.', true); return; }
        } else if (terminoTipo === 'ocorrencias') {
            terminoOcorrencias = Number(overlay.querySelector('#lembrete-termino-ocorrencias').value);
            if (!terminoOcorrencias) { showToast('Informe depois de quantas vezes parar.', true); return; }
        }

        setSaving(true, btn, 'Salvando...');
        const payload = {
            texto, dataAlvo: dataVal, destinatarios: destinatariosVal,
            recorrencia, recorrenciaConfig,
            terminoTipo, terminoData, terminoOcorrencias,
            user: state.currentUser
        };
        const r = editando
            ? await callAPI('updateLembreteAdmin', { ...payload, id: lembrete.id }).catch((e) => ({ status: 'error', message: e.message }))
            : await callAPI('createLembreteAdmin', payload).catch((e) => ({ status: 'error', message: e.message }));
        if (r && r.status === 'success') {
            if (editando) {
                const idx = (state.lembretesAdmin || []).findIndex((x) => String(x.id) === String(lembrete.id));
                if (idx >= 0) state.lembretesAdmin[idx] = r.lembrete;
            } else {
                state.lembretesAdmin = [r.lembrete, ...(state.lembretesAdmin || [])];
            }
            saveCache('lembretesAdmin', state.lembretesAdmin);
            showToast(editando ? 'Lembrete atualizado.' : 'Lembrete criado.');
            close();
            const mainContent = document.getElementById('main-content');
            if (mainContent) fillLembretesContent(mainContent, state.lembretesAdmin);
        } else {
            showToast((r && r.message) || 'Não foi possível salvar.', true);
            setSaving(false, btn);
        }
    });
}
