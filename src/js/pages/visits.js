import { listaCarregada } from '../utils/inicioExtras.js';
import { titleCase } from '../utils/format.js';
import { efeitoVisitaRegistrada, destacarQuandoAparecer, efeitoDiaCompleto } from '../utils/efeitos.js';
import { datePickerHtml, ligarDatePicker } from '../utils/datePicker.js';
import { state, navigateTo, addDocumentClickListener, clearDocumentClickListeners, navegacaoAtiva } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData, getSyncTimestamp, setSyncTimestamp, mergeById, attemptOrQueue, listaEmMemoria } from '../api.js';
import {
    escapeHtml, isAdminOrGerenteUser, getDateRangeForPeriod, parseDisplayDate, parseInputDate,
    groupVisitsByMonth, formatMonthKey, normalizeVisit, compareVisitsByDateDesc,
    formatDateForDisplay, formatDateForInput, formatTimeForInput, formatInputDateFromDisplay, formatDateFromDisplay,
    formatDateFieldValue, normalizeDisplayDateValue, formatTimeFieldValue, normalizeTimeValue,
    normalizeProposal, visitTypeIcon, visitTypeIconSvg, visitTypeCategory, proposalStatusIcon, funilStatusIcon, filterLabelHtml,
    calculateDaysFromDisplayDate,
    datedNoteHeader, withDatedNoteHeader, stripEmptyDatedLine, selectNoteHint,
    clienteSearchItem, findClienteByNome, clienteNomeParaGravar, multiCheckFilterFieldHtml,
    formatCurrency, formatCurrencyNumber, parseCurrencyBR, wireCurrencyInput, resolveNotifyOptions, scopeYearFilterFieldsHtml,
    fieldIconSvg, visitTypeClass
} from '../utils/format.js';
import {
    debounce, initializeSearchableInput, renderDetailRow, actionIcon,
    showToast, showFieldError, clearFieldError, openExternal, shareWhatsApp, skeletonList, skeletonDetail,
    loadingState, showRefreshIndicator, hideRefreshIndicator, addScrollTop, wireYearSelect, setSaving,
    openIcsEvent, preventEnterSubmit, renderSimpleOptions,
    wireMultiCheckFilter, syncMultiCheckFilterLabel
} from '../utils/dom.js';
import { initPullToRefresh, renderBreadcrumb, ensureStyles, initSearchBarAutoHide, NAV_ICON_SVG } from '../utils/ui.js';
import { ensureFunilForDedup, funilItemFor, funilEmAlerta, ensurePropostasForDedup, fetchTudoPropostas, fetchTudoFunil } from '../utils/funilLink.js';
import { openLinkPickerModal } from '../utils/linkPicker.js';
import {
    resumoHtml, acoesHtml, ligarMenus, vincularMenuHtml, secaoHtml, linhasHtml, maisDetalhesHtml,
    proximoPassoHtml, proximoRetorno, carregarAgendamentos, abrirAgendarRetorno, timelineHtml, ligarTimeline,
    eventosDeAgendamentos, eventoUltimaAlteracao, ligarComuns, confirmar, patchCaches, podeVerTela, mesmoCliente,
    carregarContratosDoCliente, contratosHtml, sugestoesHtml, anexosHtml, anexosDeContratos
} from '../utils/detailLayout.js';
import { downloadXLSX } from '../utils/xlsxWriter.js';
import { getProposals } from './proposals.js';
import { getFunil } from './funil.js';
import { clientesRecentes, tiposMaisUsados, lerPreferencia, salvarPreferencia } from '../utils/recentes.js';
import { TILE_CORES } from './dashboard.js';
import { contratosEmCache, buscarContratos, contratosComConfirmacao, prazoConfirmacao, tituloContrato, metaConfirmacao, confirmarContratoAtivo } from '../utils/contratoConfirmacao.js';
import { compressImageFile } from '../utils/image.js';

// Fotos da visita (permissão "Fotos na visita" em Admin → Usuários). Mesmo
// limite do servidor (MAX_FOTOS_VISITA em lib/handlers/visits.js).
const MAX_FOTOS_VISITA = 2;
const fotoVisitaUrl = (id, tamanho = 'w1600') => `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=${tamanho}`;

// Foto em tela cheia DENTRO do app (uma <img>, sem navegar pro Drive) — o
// app do Drive no celular às vezes intercepta link do drive.google.com e
// diz "sem permissão" mesmo com o arquivo público (ver Contratos).
function abrirFotoVisita(ids, inicio = 0) {
    let atual = inicio;
    const overlay = document.createElement('div');
    overlay.className = 'vf-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Foto da visita');
    const desenhar = () => {
        overlay.innerHTML = `
            <img src="${escapeHtml(fotoVisitaUrl(ids[atual]))}" alt="Foto ${atual + 1} de ${ids.length}">
            <button type="button" class="vf-lightbox-fechar" aria-label="Fechar">✕</button>
            ${ids.length > 1 ? `<button type="button" class="vf-lightbox-prox" aria-label="Próxima foto">${atual + 1}/${ids.length} ›</button>` : ''}`;
        overlay.querySelector('.vf-lightbox-prox')?.addEventListener('click', (e) => { e.stopPropagation(); atual = (atual + 1) % ids.length; desenhar(); });
    };
    const fechar = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') fechar(); };
    overlay.addEventListener('click', (e) => { if (!e.target.closest('.vf-lightbox-prox')) fechar(); });
    document.addEventListener('keydown', onKey);
    desenhar();
    document.body.appendChild(overlay);
}

// Botão "🗒️" nos cartões de visita (lista de Visitas e painel do dia na
// Agenda) — só aparece quando a visita tem observação escrita; o clique
// abre uma janelinha só de leitura com o texto (editar de verdade continua
// pelo Editar rápido / detalhe da visita, esse botão é só pra bater o olho
// rápido sem precisar abrir a visita inteira).
function obsButtonHtml(visit) {
    if (!visit.observacao) return '';
    return `<button class="visit-obs-btn" type="button" data-obs-id="${escapeHtml(visit.id)}" title="Ver observação" aria-label="Ver observação da visita">${fieldIconSvg('note')}</button>`;
}

function wireObsButtons(container, visits) {
    container.querySelectorAll('[data-obs-id]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const visit = visits.find((v) => String(v.id) === String(btn.dataset.obsId));
            if (visit) showObservacaoPopup(visit);
        });
    });
}

function showObservacaoPopup(visit) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card newag-modal" style="max-width:360px">
            <div class="newag-modal-header">
                <span class="newag-modal-header-icon" aria-hidden="true">🗒️</span>
                <h3>Observação</h3>
                <button type="button" class="newag-modal-close" id="obs-popup-close" aria-label="Fechar">✕</button>
            </div>
            <div class="newag-modal-body">
                <p class="helper-text" style="text-align:left;margin:0 0 0.6rem;font-weight:600">${escapeHtml([visit.cliente, visit.dataVisita].filter(Boolean).join(' · '))}</p>
                <p class="helper-text" style="text-align:left;margin:0;white-space:pre-wrap">${escapeHtml(visit.observacao)}</p>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('#obs-popup-close').addEventListener('click', () => overlay.remove());
}

// Update otimista + attemptOrQueue + rollback pro painel de edição rápida
// (split view do admin). Campos não presentes no patch (undefined) caem pro
// valor já existente no registro (v.X) — o servidor exige os campos
// obrigatórios mesmo quando o painel só editou a Observação.
function applyVisitQuickPatch(v, patch, onDone) {
    const g = (key, fallback) => patch[key] !== undefined ? patch[key] : fallback;
    const tipoVisitaValue = g('tipoVisita', v.tipoVisita);
    const payload = {
        id: v.id,
        prospeccao: v.prospeccao || 'Nao',
        vendedorGerente: g('vendedorGerente', v.vendedorGerente || state.currentUser.name),
        gerencia: v.gerencia || state.currentUser.gerencia,
        dataVisita: g('dataVisita', v.dataVisita),
        horario: g('horario', v.horario),
        cliente: g('cliente', v.cliente),
        contato: g('contato', v.contato || ''),
        cidade: g('cidade', v.cidade),
        areaAtuacao: g('areaAtuacao', v.areaAtuacao),
        potencialCliente: g('potencialCliente', v.potencialCliente || ''),
        tipoVisita: tipoVisitaValue,
        tiposVisita: [tipoVisitaValue].filter(Boolean),
        veiculo: g('veiculo', v.veiculo || 'Particular'),
        observacao: patch.observacao,
        ...(patch.teveDespesas !== undefined ? { teveDespesas: patch.teveDespesas } : {}),
        ...(patch.valorDespesas !== undefined ? { valorDespesas: patch.valorDespesas } : {}),
        user: state.currentUser
    };
    const idx = state.visits.findIndex((x) => String(x.ID || x.id) === String(v.id));
    const original = idx >= 0 ? { ...state.visits[idx] } : null;
    const updated = normalizeVisit({
        ID: v.id, 'Prospecção': payload.prospeccao, 'Vendedor/Gerente': payload.vendedorGerente,
        'Data da Visita': payload.dataVisita, 'Horário': payload.horario, 'Cliente': payload.cliente,
        'Contato': payload.contato, 'Cidade': payload.cidade, 'Área de Atuação': payload.areaAtuacao,
        'Potencial do Cliente': payload.potencialCliente, 'Tipo da Visita': payload.tipoVisita,
        'Gerência': payload.gerencia, 'Qual o Veículo?': payload.veiculo, 'Observação': payload.observacao,
        'TeveDespesas': payload.teveDespesas !== undefined ? payload.teveDespesas : v.teveDespesas,
        'ValorDespesas': payload.valorDespesas !== undefined ? payload.valorDespesas : v.valorDespesas
    });
    if (idx >= 0) { state.visits[idx] = updated; saveCache('visits', state.visits); }
    // `v` é o objeto normalizado da lista (referência separada da de
    // state.visits) — mutar aqui também pra o re-render pegar o novo valor.
    Object.assign(v, updated, { id: v.id });
    if (onDone) onDone();

    return attemptOrQueue('updateVisit', payload, { entity: 'visits', tempId: payload.id })
        .then((res) => {
            if (res && res.status === 'success') {
                const real = normalizeVisit(res.visit || payload);
                state.visits = state.visits.map((x) => String(x.ID || x.id) === String(v.id) ? real : x);
                saveCache('visits', state.visits);
            } else if (res && res.status === 'queued') {
                if (idx >= 0) { state.visits[idx] = { ...updated, _pending: true }; saveCache('visits', state.visits); }
                showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
            } else {
                if (idx >= 0 && original) { state.visits[idx] = original; saveCache('visits', state.visits); }
                showToast((res && res.message) || 'Erro ao salvar. Tente novamente.', true);
            }
            if (onDone) onDone();
            return res;
        })
        .catch(() => {
            if (idx >= 0 && original) { state.visits[idx] = original; saveCache('visits', state.visits); }
            showToast('Erro ao salvar. Tente novamente.', true);
            if (onDone) onDone();
        });
}

// ── Open/Close ─────────────────────────────────────────────────────────
// "Open X" = chamado aberto (ex.: manutenção passada pro técnico), "Close
// X" = resolvido. Em vez de uma 2ª visita Close do mesmo cliente, a Open é
// fechada no lugar: vira Close com a data do fechamento e a observação
// guarda quando foi aberta. Mesma regra do servidor (ladoOpenClose em
// lib/handlers/visits.js): o par é achado pela "família", o nome do tipo
// sem a palavra open/close ("Open Manutenção" ↔ "CLOSE-MANUTENÇÃO").
const chaveTextoOC = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const RE_OPEN_CLOSE = /(^| )(open|close)( |$)/;
function ladoOpenClose(tipo) {
    const k = chaveTextoOC(tipo);
    const m = k.match(RE_OPEN_CLOSE);
    return m ? { lado: m[2], familia: k.replace(RE_OPEN_CLOSE, ' ').trim() } : null;
}
const diaDaVisita = (v) => {
    const d = parseDisplayDate(v.dataVisita);
    if (!d) return null;
    d.setHours(0, 0, 0, 0);
    return d.getTime();
};

// Open ainda em aberto: nenhuma Close do mesmo cliente e família no mesmo
// dia ou depois. As Opens de antes dessa mudança foram fechadas com uma
// visita Close separada; essas não ganham o "Fechar". `visitas` normalizadas.
function openEmAberto(v, visitas) {
    const l = ladoOpenClose(v.tipoVisita);
    if (!l || l.lado !== 'open' || v._pending || String(v.id).startsWith('temp_')) return false;
    const t = diaDaVisita(v);
    const kc = chaveTextoOC(v.cliente);
    return !(visitas || []).some((x) => {
        if (String(x.id) === String(v.id) || chaveTextoOC(x.cliente) !== kc) return false;
        const lx = ladoOpenClose(x.tipoVisita);
        if (!lx || lx.lado !== 'close' || lx.familia !== l.familia) return false;
        const tx = diaDaVisita(x);
        return t === null || (tx !== null && tx >= t);
    });
}

// Open em aberto (últimos 90 dias, a mais recente) que uma Close nova deste
// cliente fecharia — mesmo critério do Relatório de Manutenção no servidor.
function openPendenteDoCliente(cliente, tipoClose, visitas) {
    const alvo = ladoOpenClose(tipoClose);
    const kc = chaveTextoOC(cliente);
    if (!alvo || alvo.lado !== 'close' || !kc) return null;
    const limite = Date.now() - 90 * 86400000;
    return (visitas || [])
        .filter((v) => {
            if (chaveTextoOC(v.cliente) !== kc) return false;
            const l = ladoOpenClose(v.tipoVisita);
            if (!l || l.lado !== 'open' || l.familia !== alvo.familia) return false;
            const t = diaDaVisita(v);
            return t !== null && t >= limite && openEmAberto(v, visitas);
        })
        .sort((a, b) => diaDaVisita(b) - diaDaVisita(a))[0] || null;
}

// Nome do Close que fecha esta Open (o servidor decide o definitivo; este
// é o que a tela mostra antes e o que fica no aparelho se estiver offline).
function tipoCloseDe(tipoOpen) {
    const alvo = ladoOpenClose(tipoOpen);
    const lista = ((state.formData && state.formData.tiposVisita) || []).map((t) => t.tipo);
    const oficial = lista.find((t) => {
        const l = ladoOpenClose(t);
        return l && alvo && l.lado === 'close' && l.familia === alvo.familia;
    });
    return oficial || String(tipoOpen || '').replace(/open/i, (w) => (w === 'OPEN' ? 'CLOSE' : w === 'open' ? 'close' : 'Close'));
}

const hojeEAgora = () => {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    return { data: `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`, horario: `${p2(d.getHours())}:${p2(d.getMinutes())}` };
};

// Grava na lista em memória e nos dois caches (90 dias e histórico) os
// campos que mudaram numa visita, nas duas formas que convivem lá (linha
// crua do servidor e objeto normalizado) — sem trocar o item inteiro, pra
// não perder colunas que a resposta não traz (vínculos, sinalização).
const CAMPOS_VISITA_PLANILHA = {
    prospeccao: 'Prospecção', vendedorGerente: 'Vendedor/Gerente', dataVisita: 'Data da Visita', horario: 'Horário',
    cliente: 'Cliente', contato: 'Contato', cidade: 'Cidade', areaAtuacao: 'Área de Atuação',
    potencialCliente: 'Potencial do Cliente', tipoVisita: 'Tipo da Visita', gerencia: 'Gerência',
    veiculo: 'Qual o Veículo?', observacao: 'Observação', teveDespesas: 'TeveDespesas', valorDespesas: 'ValorDespesas'
};
function patchVisitaLocal(id, campos, pendente = false) {
    const patch = { id: String(id), _pending: pendente };
    Object.entries(campos).forEach(([k, val]) => {
        if (val === undefined || !(k in CAMPOS_VISITA_PLANILHA)) return;
        patch[k] = val;
        patch[CAMPOS_VISITA_PLANILHA[k]] = val;
    });
    if (campos.dataVisita) patch.dataVisitaInput = formatInputDateFromDisplay(campos.dataVisita) || campos.dataVisita;
    if (Array.isArray(campos.fotos)) { patch.fotos = campos.fotos; patch.Fotos = campos.fotos.join(','); }
    const eh = (x) => String(x.ID || x.id) === String(id);
    state.visits = (state.visits || []).map((x) => (eh(x) ? { ...x, ...patch } : x));
    patchCaches(['visits', 'visits_all'], eh, patch);
}

// Botão "🔒 Fechar" (lista e detalhe). Devolve true quando a visita mudou
// (no servidor ou na fila offline), pra quem chamou redesenhar.
async function fecharOpenComBotao(v) {
    const tipoClose = tipoCloseDe(v.tipoVisita);
    const resposta = await confirmar({
        titulo: 'Fechar esta Open?',
        texto: `A visita "${v.tipoVisita}" de ${v.cliente || 'cliente'}${v.dataVisita ? `, aberta em ${v.dataVisita},` : ''} vira "${tipoClose}" com a data de hoje. Continua sendo uma visita só, e a observação guarda quando ela foi aberta.`,
        botao: '🔒 Fechar',
        perigo: false,
        campo: { rotulo: 'Comentário (opcional)', placeholder: 'Ex.: técnico trocou a peça' }
    });
    if (!resposta) return false;
    const { data, horario } = hojeEAgora();
    const nota = resposta.valor || '';
    const res = await attemptOrQueue('fecharVisitaOpen', { id: v.id, dataFechamento: data, horario, nota, user: state.currentUser }, { entity: 'visits', tempId: v.id })
        .catch((e) => ({ status: 'error', message: e.message }));
    if (res && res.status === 'success') {
        const n = normalizeVisit(res.visit || {});
        patchVisitaLocal(v.id, { tipoVisita: n.tipoVisita, dataVisita: n.dataVisita, horario: n.horario, observacao: n.observacao });
        showToast(res.jaFechada ? 'Essa visita já estava fechada.' : `Open fechada: agora é "${n.tipoVisita}" de ${n.dataVisita}.`);
        return true;
    }
    if (res && res.status === 'queued') {
        const linha = `${data} - 🔒 Fechada (Close)${v.dataVisita ? ` (aberta em ${v.dataVisita})` : ''}.`;
        const observacao = [linha, nota ? `${data} - ${nota}` : '', String(v.observacao || '').trim()].filter(Boolean).join('\n');
        patchVisitaLocal(v.id, { tipoVisita: tipoClose, dataVisita: data, horario, observacao }, true);
        showToast('Sem conexão — a Open será fechada quando a conexão voltar.');
        return true;
    }
    showToast((res && res.message) || 'Não foi possível fechar a visita.', true);
    return false;
}

// Nova Visita "Close" pra um cliente com Open em aberto: pergunta se fecha
// a Open em vez de criar outra. Resolve 'fechar', 'nova' ou null (cancelou).
function escolherFecharOpen(open, tipoClose) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="fo-titulo" style="text-align:left">
                <h3 id="fo-titulo" style="margin-top:0">Fechar a Open deste cliente?</h3>
                <p class="helper-text" style="text-align:left;margin:0 0 0.75rem">${escapeHtml(open.cliente || 'Este cliente')} tem uma visita "${escapeHtml(open.tipoVisita)}" aberta em ${escapeHtml(open.dataVisita || '-')}. Em vez de criar outra visita, ela pode virar "${escapeHtml(tipoClose)}" com os dados que você preencheu agora, e fica uma visita só.</p>
                <div style="display:flex;gap:0.5rem;justify-content:flex-end;flex-wrap:wrap">
                    <button type="button" class="secondary-button" id="fo-cancelar">Cancelar</button>
                    <button type="button" class="secondary-button" id="fo-nova">Criar visita nova</button>
                    <button type="button" class="primary-button" id="fo-fechar">🔒 Fechar a Open</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const onKey = (e) => { if (e.key === 'Escape') fim(null); };
        const fim = (v) => { document.removeEventListener('keydown', onKey); overlay.remove(); resolve(v); };
        document.addEventListener('keydown', onKey);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) fim(null); });
        overlay.querySelector('#fo-cancelar').addEventListener('click', () => fim(null));
        overlay.querySelector('#fo-nova').addEventListener('click', () => fim('nova'));
        overlay.querySelector('#fo-fechar').addEventListener('click', () => fim('fechar'));
        setTimeout(() => overlay.querySelector('#fo-fechar')?.focus(), 30);
    });
}

// "Fechar a Open" escolhido na Nova Visita: a linha da Open recebe os dados
// do formulário (updateVisit) e vira a Close. Dono continua o da Open (o
// admin não "toma" a visita de outro vendedor por fechar). Despesas: cada
// ida tem a sua, então numa visita só elas somam. Devolve a visita
// normalizada, ou null se não deu.
async function fecharOpenComFormulario(open, payload) {
    const tipoClose = payload.tiposVisita[0];
    const linha = `${payload.dataVisita} - 🔒 Fechada (Close)${open.dataVisita ? ` (aberta em ${open.dataVisita})` : ''}.`;
    const notaForm = String(payload.observacao || '').trim();
    const nota = notaForm && !/^\d{2}\/\d{2}\/\d{4}\s*-/.test(notaForm) ? `${payload.dataVisita} - ${notaForm}` : notaForm;
    const observacao = [linha, nota, String(open.observacao || '').trim()].filter(Boolean).join('\n');
    let { teveDespesas, valorDespesas } = payload;
    if (teveDespesas !== undefined && open.teveDespesas === 'Sim') {
        const soma = parseCurrencyBR(open.valorDespesas) + (teveDespesas === 'Sim' ? parseCurrencyBR(valorDespesas) : 0);
        teveDespesas = 'Sim';
        valorDespesas = formatCurrencyNumber(soma) || open.valorDespesas;
    }
    const up = {
        ...payload,
        id: open.id,
        vendedorGerente: open.vendedorGerente,
        gerencia: open.gerencia,
        tipoVisita: tipoClose,
        tiposVisita: [tipoClose],
        observacao,
        teveDespesas,
        valorDespesas,
        // Fotos novas somam às da Open (o servidor guarda no máximo 2).
        fotos: payload.fotos !== undefined ? [...(open.fotos || []), ...payload.fotos] : undefined,
        // Edição não mexe no check-in nem notifica ninguém.
        latitude: undefined,
        longitude: undefined,
        notificarUsuarios: undefined
    };
    const res = await attemptOrQueue('updateVisit', up, { entity: 'visits', tempId: open.id })
        .catch((e) => ({ status: 'error', message: e.message }));
    const campos = {
        prospeccao: up.prospeccao, dataVisita: up.dataVisita, horario: up.horario, contato: up.contato, cidade: up.cidade,
        areaAtuacao: up.areaAtuacao, potencialCliente: up.potencialCliente, tipoVisita: tipoClose, veiculo: up.veiculo,
        observacao, teveDespesas, valorDespesas
    };
    if (res && res.status === 'success') {
        const n = normalizeVisit(res.visit || {});
        patchVisitaLocal(open.id, { ...campos, fotos: n.fotos });
        if (res.avisoFotos) showToast(res.avisoFotos, true);
        return normalizeVisit({ ...open, ...campos, fotos: n.fotos });
    }
    if (res && res.status === 'queued') {
        patchVisitaLocal(open.id, campos, true);
        return normalizeVisit({ ...open, ...campos, _pending: true });
    }
    showToast((res && res.message) || 'Não foi possível fechar a Open. Tente de novo.', true);
    return null;
}

// Quebra o texto acumulado de Observação (uma linha "DD/MM/AAAA - texto"
// por entrada, mais recente no topo — ver withDatedNoteHeader) em entradas
// pra exibir como lista na edição rápida "v2", em vez de textarea crua.
function parseDatedEntries(text) {
    return String(text || '').split('\n').map((line) => {
        const m = line.match(/^(\d{2}\/\d{2}\/\d{4})\s*-\s*(.*)$/);
        if (m) return { date: m[1], text: m[2] };
        return line.trim() ? { date: '', text: line.trim() } : null;
    }).filter(Boolean);
}

// Referência pro render da lista de Visitas já filtrada — setada por
// fillVisitsContent, chamada pelo toggle "Edição rápida" no cabeçalho.
let _visitsRenderFiltered = null;

// Dia da Agenda de onde esta visita foi aberta (ver agendaReturnTo) —
// guardado por Id, não só capturado uma vez: reabrir a MESMA visita (editar
// e voltar pro detalhe, ou abrir Cliente 360° e apertar "Voltar", que usa
// history.back() e recai aqui de novo) tem que continuar sabendo o dia, mas
// abrir OUTRA visita sem ter vindo da Agenda não pode herdar esse valor.
let _visitDetailAgendaReturn = null;

// Quantos cartões a lista de Visitas desenha por vez (ver "Carregar mais"
// em fillVisitsContent).
const VISITS_PAGE_SIZE = 50;

export function fillVisitsContent(container, visits) {
    let normalizedVisits = (visits || [])
        .map((visit) => normalizeVisit(visit))
        .sort((a, b) => compareVisitsByDateDesc(a, b));

    if (normalizedVisits.length === 0) {
        const scopeIsLimited = state.visitsScope && state.visitsScope !== 'all';
        container.innerHTML = `
            ${scopeIsLimited ? `
            <div class="scope-banner scope-days-ctrl">
                <label for="scope-dias-input">Período:</label>
                <input type="number" id="scope-dias-input" class="scope-dias-input" value="${state.loadDias || 90}" min="1" max="365">
                <span>dias</span>
                <button type="button" id="scope-load-days" class="scope-days-load-btn">Carregar</button>
                <button type="button" id="scope-load-all" class="scope-load-btn">Ver tudo</button>
            </div>` : ''}
            <div class="empty-state">
                <span class="empty-state-icon">📋</span>
                <p>${scopeIsLimited ? `Nenhuma visita nos últimos ${state.loadDias || 90} dias.` : 'Nenhuma visita registrada ainda.'}</p>
                <button type="button" class="primary-btn" id="empty-new-visit">+ Nova Visita</button>
            </div>
        `;
        document.getElementById('empty-new-visit')?.addEventListener('click', () => navigateTo('visit-new'));
        if (scopeIsLimited) {
            document.getElementById('scope-load-days')?.addEventListener('click', () => {
                const v = parseInt(document.getElementById('scope-dias-input')?.value, 10);
                if (v > 0) { state.loadDias = v; saveCache('visits', null); navigateTo('visits'); }
            });
            document.getElementById('scope-load-all')?.addEventListener('click', async () => {
                container.innerHTML = `<div class="scope-loading"><span class="dots-spinner"></span> Carregando histórico completo...</div>`;
                try {
                    const r = await callAPI('getVisits', { user: state.currentUser, meses: 0 });
                    if (r.status === 'success') {
                        state.visits = r.visits || [];
                        state.visitsScope = 'all';
                        saveCache('visits_all', state.visits);
                        fillVisitsContent(container, state.visits);
                    }
                } catch(e) {}
            });
        }
        return;
    }

    const availableTypes   = Array.from(new Set(normalizedVisits.map((v) => v.tipoVisita).filter(Boolean))).sort();
    const availableCities  = Array.from(new Set(normalizedVisits.map((v) => v.cidade).filter(Boolean))).sort();
    const availableAreas   = Array.from(new Set(normalizedVisits.map((v) => v.areaAtuacao).filter(Boolean))).sort();
    const availablePotenciais = Array.from(new Set(normalizedVisits.map((v) => v.potencialCliente).filter(Boolean))).sort();
    const availableVeiculos = Array.from(new Set(normalizedVisits.map((v) => v.veiculo).filter(Boolean))).sort();
    const isAdmGer         = isAdminOrGerenteUser();
    const isAdmin          = (state.currentUser?.profile || '').toLowerCase() === 'admin';
    // Administrativo já enxerga as visitas de todos (hasBroadDataAccess, no
    // servidor) — só faltava a tela deixar filtrar/baixar por vendedor, que
    // até aqui era só de Admin/Gerente.
    const isAdministrativo = (state.currentUser?.profile || '').toLowerCase() === 'administrativo';
    const canVendorTools   = isAdmGer || isAdministrativo;
    // Edição rápida (só admin, só desktop): lista + painel de Observação na
    // mesma tela — anota uma visita atrás da outra sem abrir/voltar. qeActive
    // relê o localStorage a cada chamada pra o toggle valer sem re-render.
    const qeStored = () => { try { return localStorage.getItem('visits_quick_edit') === '1'; } catch (e) { return false; } };
    const quickEdit = isAdmin && qeStored();
    const qeActive = () => isAdmin && window.innerWidth >= 1024 && qeStored();
    let qeSelectedId = null;
    // Listener de "clique fora" do menu "⋮" do painel de edição rápida —
    // guardado aqui (não dentro de openVisitQuickPanel) pra dar pra remover
    // o anterior sempre que o painel reabre com outra visita, sem vazar um
    // listener em document por card visitado na sessão.
    let _qeMenuOutsideClick = null;
    const availableVendors = canVendorTools
        ? Array.from(new Set(normalizedVisits.map((v) => v.vendedorGerente).filter(Boolean))).sort()
        : [];

    // Essa função roda de novo sozinha quando um refresh em segundo plano
    // termina (getVisits() voltando com dado fresco — ver os vários
    // fillVisitsContent(...) chamados fora de clique nenhum do usuário), e
    // container.innerHTML reconstrói TUDO do zero, inclusive o campo de
    // busca. Sem isso, se o refresh chegasse enquanto a pessoa ainda
    // estava digitando, o campo perdia o foco no meio da digitação — a
    // letra seguinte não ia pra lugar nenhum, sentia como "trava" depois de
    // uma letra só. Salva aqui e devolve o foco + cursor pro elemento novo
    // de mesmo id, bem no fim da função.
    const _focusedEl = document.activeElement;
    const _focusedId = (_focusedEl && container.contains(_focusedEl)) ? _focusedEl.id : null;
    const _focusedSelection = (_focusedId && typeof _focusedEl.selectionStart === 'number')
        ? { start: _focusedEl.selectionStart, end: _focusedEl.selectionEnd }
        : null;

    // "Carregar últimos" (loadDias) limita o que o app busca por padrão —
    // uma visita mais antiga que isso nunca aparece na busca/filtro sem
    // avisar que dá pra procurar mais longe. Botão fica ao lado do campo de
    // busca (não só dentro do resultado vazio) pra já oferecer isso de
    // cara, antes mesmo de buscar algo que não acha nada.
    const _scopeIsLimited = state.visitsScope && state.visitsScope !== 'all';
    // Filtros: 4 principais (Período, Vendedor, Tipo, Cidade) + "Mais
    // filtros" recolhido com o resto (tempo e cliente/visita) — nenhum
    // filtro saiu, só a arrumação. O painel inteiro continua com o botão
    // Mostrar/Ocultar (fechado no celular por padrão, como sempre foi); os
    // filtros ativos aparecem como etiquetas mesmo com o painel fechado.
    container.innerHTML = `
        <div class="search-bar-wrapper">
            <div class="search-bar-input-group">
                <span class="search-bar-icon">🔍</span>
                <input type="text" id="visit-filter-search" placeholder="Buscar cliente, contato ou cidade..." class="form-input" aria-label="Buscar visitas por cliente, contato ou cidade">
            </div>
        </div>
        <div class="card visits-filter-card vf2">
            <div class="visits-filter-header vf2-head">
                <div><strong id="visit-filters-title">Filtros</strong></div>
                <div class="visits-filter-header-actions">
                    <button type="button" class="mini-button visits-filter-toggle" id="visit-filters-toggle" aria-expanded="true" aria-controls="visit-filters-panel">Ocultar</button>
                </div>
            </div>
            <div class="vf2-body" id="visit-filters-panel">
                <div class="visits-filter-grid vf2-main">
                    <div class="form-group">
                        <label for="visit-filter-period">${filterLabelHtml('Período')}</label>
                        <select id="visit-filter-period">
                            <option value="">Todos</option>
                            <option value="mes-atual">Mês atual</option>
                            <option value="ultimos-3m">Últimos 3 meses</option>
                        </select>
                    </div>
                    ${canVendorTools && availableVendors.length > 0 ? multiCheckFilterFieldHtml('Vendedor', 'visit-filter-vendor') : ''}
                    ${multiCheckFilterFieldHtml('Tipo da Visita', 'visit-filter-type')}
                    ${multiCheckFilterFieldHtml('Cidade', 'visit-filter-city', 'Todas')}
                </div>
                <button type="button" class="text-link vf2-more-btn" id="visit-filters-more" aria-expanded="false" aria-controls="visit-filters-more-panel">+ Mais filtros (prospecção, área, datas...)</button>
                <div class="visits-filter-grid vf2-more" id="visit-filters-more-panel" hidden>
                    <p class="vf2-more-sub">Tempo</p>
                    ${scopeYearFilterFieldsHtml({ scopeSelectId: 'visit-scope-select', yearSelectId: 'visit-year-select', loadDias: state.loadDias, scopeAll: state.visitsScope === 'all' })}
                    <div class="form-group">
                        <label for="visit-filter-date-from">${filterLabelHtml('Data inicial')}</label>
                        <input type="date" id="visit-filter-date-from">
                    </div>
                    <div class="form-group">
                        <label for="visit-filter-date-to">${filterLabelHtml('Data final')}</label>
                        <input type="date" id="visit-filter-date-to">
                    </div>
                    ${_scopeIsLimited ? `<button type="button" class="text-link vf2-old-link" id="search-load-all-history">Buscar visitas com mais de ${state.loadDias || 90} dias atrás</button>` : ''}
                    <p class="vf2-more-sub">Cliente e visita</p>
                    <div class="form-group">
                        <label for="visit-filter-prospeccao">${filterLabelHtml('Prospecção')}</label>
                        <select id="visit-filter-prospeccao">
                            <option value="">Todas</option>
                            <option value="Sim">Sim</option>
                            <option value="Nao">Não</option>
                        </select>
                    </div>
                    ${multiCheckFilterFieldHtml('Área de Atuação', 'visit-filter-area', 'Todas')}
                    ${multiCheckFilterFieldHtml('Potencial do Cliente', 'visit-filter-potencial', 'Todos')}
                    ${multiCheckFilterFieldHtml('Veículo', 'visit-filter-veiculo', 'Todos')}
                    <div class="form-group">
                        <label for="visit-filter-despesas">${filterLabelHtml('Teve Despesas')}</label>
                        <select id="visit-filter-despesas">
                            <option value="">Todas</option>
                            <option value="Sim">Sim</option>
                            <option value="Nao">Não</option>
                        </select>
                    </div>
                </div>
            </div>
            <div class="vf2-chips" id="visit-filter-chips" hidden></div>
        </div>
        <div class="vl-toolbar" id="visits-toolbar">
            <span id="visits-count-label" aria-live="polite"></span>
            ${canVendorTools ? `<button type="button" class="text-link vl-export" id="visits-csv-btn" title="Baixar Excel das visitas filtradas (todas, não só as que estão na tela)">📥 Exportar</button>` : ''}
        </div>
        <div id="visits-list-container"></div>
    `;

    const filtersToggleButton = document.getElementById('visit-filters-toggle');
    const filtersPanel = document.getElementById('visit-filters-panel');
    const isMobileViewport = window.matchMedia('(max-width: 640px)').matches;

    // Aberto/fechado lembrado enquanto a pessoa está no app (state) — um
    // refresh em 2º plano reconstrói esta tela e não pode fechar de novo o
    // painel que ela acabou de abrir. Sem escolha ainda: fechado no celular.
    const setFiltersCollapsed = (collapsed) => {
        if (!filtersPanel || !filtersToggleButton) {
            return;
        }
        filtersPanel.hidden = collapsed;
        filtersToggleButton.setAttribute('aria-expanded', String(!collapsed));
        filtersToggleButton.textContent = collapsed ? 'Mostrar' : 'Ocultar';
    };
    setFiltersCollapsed(typeof state.visitFiltersOpen === 'boolean' ? !state.visitFiltersOpen : isMobileViewport);
    filtersToggleButton?.addEventListener('click', () => {
        const collapsed = !filtersPanel.hidden;
        state.visitFiltersOpen = !collapsed;
        setFiltersCollapsed(collapsed);
    });

    const moreButton = document.getElementById('visit-filters-more');
    const morePanel = document.getElementById('visit-filters-more-panel');
    const setMoreOpen = (open) => {
        if (!moreButton || !morePanel) return;
        morePanel.hidden = !open;
        moreButton.setAttribute('aria-expanded', String(open));
        moreButton.textContent = open ? '− Menos filtros' : '+ Mais filtros (prospecção, área, datas...)';
    };
    moreButton?.addEventListener('click', () => {
        state.visitMoreFiltersOpen = morePanel.hidden;
        setMoreOpen(morePanel.hidden);
    });

    wireMultiCheckFilter({ triggerId: 'visit-filter-type-trigger', inputId: 'visit-filter-type', menuId: 'visit-filter-type-menu', options: availableTypes });
    wireMultiCheckFilter({ triggerId: 'visit-filter-city-trigger', inputId: 'visit-filter-city', menuId: 'visit-filter-city-menu', options: availableCities });
    wireMultiCheckFilter({ triggerId: 'visit-filter-area-trigger', inputId: 'visit-filter-area', menuId: 'visit-filter-area-menu', options: availableAreas, emptyLabel: 'Todas' });
    wireMultiCheckFilter({ triggerId: 'visit-filter-potencial-trigger', inputId: 'visit-filter-potencial', menuId: 'visit-filter-potencial-menu', options: availablePotenciais });
    wireMultiCheckFilter({ triggerId: 'visit-filter-veiculo-trigger', inputId: 'visit-filter-veiculo', menuId: 'visit-filter-veiculo-menu', options: availableVeiculos });
    if (canVendorTools) {
        wireMultiCheckFilter({ triggerId: 'visit-filter-vendor-trigger', inputId: 'visit-filter-vendor', menuId: 'visit-filter-vendor-menu', options: availableVendors });
    }

    // Guarda a última lista filtrada pro botão "Excel" exportar exatamente o
    // que está na tela, não a base inteira.
    let lastFilteredVisits = [];

    // Busca com 3+ letras e só a janela de N dias carregada: puxa o histórico
    // completo sozinho (uma vez; fica em cache 'visits_all'), pra visita de
    // um ano atrás aparecer sem precisar achar o link em "Mais filtros".
    // Atualiza só a lista (renderFilteredVisits), sem redesenhar a tela —
    // assim quem está digitando não perde o foco da busca.
    let historicoBuscaEstado = ''; // '' | 'carregando' | 'ok' | 'erro'
    const aplicarHistoricoCompleto = (lista) => {
        const pendentes = (state.visits || []).filter((v) => v._pending);
        state.visits = pendentes.length ? [...pendentes, ...lista] : lista;
        state.visitsScope = 'all';
        normalizedVisits = state.visits.map((v) => normalizeVisit(v)).sort((a, b) => compareVisitsByDateDesc(a, b));
    };
    const garantirHistoricoNaBusca = (searchValue, forcar = false) => {
        if ((searchValue.length < 3 && !forcar) || historicoBuscaEstado === 'carregando') return;
        if (!state.visitsScope || state.visitsScope === 'all') return;
        historicoBuscaEstado = 'carregando';
        const cachedAll = loadCache('visits_all');
        if (Array.isArray(cachedAll) && cachedAll.length) {
            // Mostra já com o que está guardado (somado ao que acabou de vir
            // da janela de N dias, que pode ter visitas mais novas).
            aplicarHistoricoCompleto(mergeById(cachedAll, state.visits || [], 'ID'));
        }
        callAPI('getVisits', { user: state.currentUser, dias: 0 })
            .then((r) => {
                if (r.status !== 'success') throw new Error(r.message || 'erro');
                saveCache('visits_all', r.visits || []);
                if (typeof r.serverNow === 'number') setSyncTimestamp('visits_all', r.serverNow);
                aplicarHistoricoCompleto(r.visits || []);
                historicoBuscaEstado = 'ok';
            })
            .catch(() => { historicoBuscaEstado = state.visitsScope === 'all' ? 'ok' : 'erro'; })
            .finally(() => {
                if (state.currentPage === 'visits' && document.getElementById('visits-list-container')) {
                    renderFilteredVisits();
                    try { updateYearSelect(); } catch (e) {}
                }
            });
    };

    const renderFilteredVisits = async () => {
        const dateFromCheck = document.getElementById('visit-filter-date-from')?.value || '';
        if (state.visitsScope !== 'all' && dateFromCheck) {
            const cutoff3m = new Date();
            cutoff3m.setMonth(cutoff3m.getMonth() - 3);
            if (new Date(dateFromCheck) < cutoff3m) {
                const listEl = document.getElementById('visits-list-container');
                if (listEl) listEl.innerHTML = `<div class="scope-loading"><span class="dots-spinner"></span> Carregando histórico completo...</div>`;
                try {
                    const r = await callAPI('getVisits', { user: state.currentUser, meses: 0 });
                    if (r.status === 'success') {
                        state.visits = r.visits || [];
                        state.visitsScope = 'all';
                        saveCache('visits_all', state.visits);
                        normalizedVisits = state.visits.map((v) => normalizeVisit(v)).sort((a, b) => compareVisitsByDateDesc(a, b));
                    }
                } catch(e) {}
            }
        }
        const searchValue     = String(document.getElementById('visit-filter-search')?.value || '').trim().toLowerCase();
        const typeValue       = (document.getElementById('visit-filter-type')?.value || '').split(',').filter(Boolean);
        const cityValue       = (document.getElementById('visit-filter-city')?.value || '').split(',').filter(Boolean);
        const prospectionValue = document.getElementById('visit-filter-prospeccao')?.value || '';
        const areaValue       = (document.getElementById('visit-filter-area')?.value || '').split(',').filter(Boolean);
        const potencialValue  = (document.getElementById('visit-filter-potencial')?.value || '').split(',').filter(Boolean);
        const veiculoValue    = (document.getElementById('visit-filter-veiculo')?.value || '').split(',').filter(Boolean);
        const despesasValue   = document.getElementById('visit-filter-despesas')?.value || '';
        const periodValue     = document.getElementById('visit-filter-period')?.value || '';
        const vendorValue     = (document.getElementById('visit-filter-vendor')?.value || '').split(',').filter(Boolean);
        const dateFromValue   = document.getElementById('visit-filter-date-from')?.value || '';
        const dateToValue     = document.getElementById('visit-filter-date-to')?.value || '';
        const { start: periodStart, end: periodEnd } = getDateRangeForPeriod(periodValue);
        garantirHistoricoNaBusca(searchValue);
        // Vindo do cartão "sinalizadas" do Início: a visita sinalizada pode
        // ser mais antiga que a janela de N dias — puxa o histórico também.
        if (state.visitsSoSinalizadas) garantirHistoricoNaBusca('', true);

        const filteredVisits = normalizedVisits.filter((visit) => {
            const matchesSearch = !searchValue || [visit.cliente, visit.contato, visit.observacao, visit.tipoVisita, visit.cidade, visit.vendedorGerente]
                .some((value) => String(value || '').toLowerCase().includes(searchValue));
            const matchesType   = !typeValue.length || typeValue.includes(visit.tipoVisita);
            const matchesCity   = !cityValue.length || cityValue.includes(visit.cidade);
            const matchesProspection = !prospectionValue || visit.prospeccao === prospectionValue;
            const matchesArea = !areaValue.length || areaValue.includes(visit.areaAtuacao);
            const matchesPotencial = !potencialValue.length || potencialValue.includes(visit.potencialCliente);
            const matchesVeiculo = !veiculoValue.length || veiculoValue.includes(visit.veiculo);
            const matchesDespesas = !despesasValue || visit.teveDespesas === despesasValue;
            const matchesVendor = !vendorValue.length || vendorValue.includes(visit.vendedorGerente);
            const visitDate     = parseDisplayDate(visit.dataVisita);
            const matchesPeriod = !periodStart || (visitDate && visitDate >= periodStart && visitDate <= periodEnd);
            const matchesDateFrom = !dateFromValue || (visitDate && visitDate >= parseInputDate(dateFromValue));
            const matchesDateTo   = !dateToValue   || (visitDate && visitDate <= parseInputDate(dateToValue));
            const matchesYear    = !state.visitsYearFilter || (visitDate && visitDate.getFullYear() === state.visitsYearFilter);
            // Mesma regra do cartão do Início (handleGetVisitasSinalizadas):
            // sinalizada e ainda sem Funil/Proposta vinculado.
            const matchesSinal   = !state.visitsSoSinalizadas || (visit.sinalizadaVinculo && !visit.funilVinculado && !visit.propostaVinculada);

            return matchesSinal && matchesSearch && matchesType && matchesCity && matchesProspection && matchesArea && matchesPotencial && matchesVeiculo && matchesDespesas && matchesVendor && matchesPeriod && matchesDateFrom && matchesDateTo && matchesYear;
        });
        lastFilteredVisits = filteredVisits;
        // Ordem "atual" pra Anterior/Próxima no Detalhe — ver mesmo comentário
        // em proposals.js.
        state.visitsNavOrder = filteredVisits.map((v) => v.id);

        const visitsListContainer = document.getElementById('visits-list-container');
        if (!visitsListContainer) {
            return;
        }

        renderVisitFilterChips({ searchValue, periodValue, dateFromValue, dateToValue });

        // Carregamento parcial: a lista desenha no máximo VISITS_PAGE_SIZE
        // cartões por vez ("Carregar mais" soma mais um bloco). Os dados em
        // si continuam todos em memória (getVisits já traz o recorte inteiro
        // — busca/filtro seguem no aparelho, como antes); o que muda é só
        // quantos cartões/botões vão pro DOM. Qualquer mudança de busca/
        // filtro (assinatura diferente) volta pro primeiro bloco; refresh em
        // 2º plano ou voltar do detalhe (mesma assinatura) mantém o que já
        // estava aberto.
        const filterSig = JSON.stringify([searchValue, typeValue, cityValue, prospectionValue, areaValue, potencialValue,
            veiculoValue, despesasValue, periodValue, vendorValue, dateFromValue, dateToValue, state.visitsYearFilter || null, !!state.visitsSoSinalizadas]);
        if (state.visitsFilterSig !== filterSig || !state.visitsShownCount) {
            state.visitsFilterSig = filterSig;
            state.visitsShownCount = VISITS_PAGE_SIZE;
        }
        const shownCount = Math.min(state.visitsShownCount, filteredVisits.length);
        const shownVisits = filteredVisits.slice(0, shownCount);
        const countLabel = document.getElementById('visits-count-label');
        if (countLabel) {
            const histNota = searchValue.length >= 3
                ? (historicoBuscaEstado === 'carregando' ? ' <span class="vis-hist-nota is-loading">🔎 Buscando também nas visitas antigas…</span>'
                    : historicoBuscaEstado === 'erro' ? ' <span class="vis-hist-nota is-erro">Não deu pra buscar nas visitas antigas (sem conexão?)</span>'
                    : state.visitsScope === 'all' ? ' <span class="vis-hist-nota">· todo o histórico</span>' : '')
                : '';
            countLabel.innerHTML = (filteredVisits.length
                ? `Mostrando <strong>${shownCount}</strong> de <strong>${filteredVisits.length}</strong> visita${filteredVisits.length === 1 ? '' : 's'}`
                : '') + histNota;
        }

        if (filteredVisits.length === 0) {
            const temFiltro = Boolean(searchValue) || visitFiltersAtivos().length > 0;
            const semDados = normalizedVisits.length === 0;
            visitsListContainer.classList.remove('qe-layout');
            visitsListContainer.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔍</span>
                <p>${historicoBuscaEstado === 'carregando' && searchValue.length >= 3 ? `Procurando "${escapeHtml(searchValue)}" nas visitas antigas…` : semDados ? 'Nenhuma visita neste período.' : searchValue ? `Nenhuma visita encontrada para "${escapeHtml(searchValue)}".` : 'Nenhuma visita para os filtros selecionados.'}</p>
                ${temFiltro ? '<button type="button" class="secondary-button" id="visits-empty-clear" style="width:auto">Limpar busca e filtros</button>' : ''}
                ${state.visitsScope && state.visitsScope !== 'all' ? `<button type="button" class="text-link" id="visits-empty-history" style="margin-top:0.4rem">Buscar também nas visitas com mais de ${state.loadDias || 90} dias</button>` : ''}
            </div>`;
            document.getElementById('visits-empty-clear')?.addEventListener('click', () => {
                const searchEl = document.getElementById('visit-filter-search');
                if (searchEl) { searchEl.value = ''; state.visitFilters['visit-filter-search'] = ''; }
                clearAllVisitFilters();
            });
            document.getElementById('visits-empty-history')?.addEventListener('click', () => document.getElementById('search-load-all-history')?.click());
            return;
        }

        const totalsByMonth = groupVisitsByMonth(filteredVisits);
        const visitsByMonth = groupVisitsByMonth(shownVisits);
        const groupsHtml = Object.keys(visitsByMonth).sort((firstKey, secondKey) => secondKey.localeCompare(firstKey)).map((monthKey) => `
            <section class="visit-month-group">
                <div class="visit-month-header">
                    <h3>${escapeHtml(formatMonthKey(monthKey))}</h3>
                    <span>${escapeHtml(String((totalsByMonth[monthKey] || visitsByMonth[monthKey]).length))} visita(s)</span>
                </div>
                <div class="visits-list">
                    ${visitsByMonth[monthKey].map((visit) => `
                        <div class="visit-card-wrap">
                            <button class="visit-card item-row" type="button" data-visit-id="${escapeHtml(visit.id)}">
                                <span class="type-chip ${visitTypeCategory(visit.tipoVisita)}" aria-hidden="true">${visitTypeIconSvg(visit.tipoVisita)}</span>
                                <div class="item-body">
                                    <div class="item-top">
                                        <span class="item-name">${escapeHtml(visit.cliente || 'Cliente não informado')}</span>
                                        ${visit._pending ? '<span class="pending-badge" title="Aguardando conexão para enviar">⏳ Pendente</span>' : ''}
                                        ${visit.sinalizadaVinculo ? '<span class="visit-flag-badge" title="Cliente sinalizado — pra não esquecer" aria-label="Cliente sinalizado">🚩</span>' : ''}
                                    </div>
                                    <div class="item-meta">${[visit.dataVisita, visit.cidade, visit.horario].filter(Boolean).map(escapeHtml).join(' · ') || '-'}</div>
                                    ${visit.observacao ? `<div class="visit-obs-preview">${escapeHtml(String(visit.observacao).replace(/\s+/g, ' ').trim())}</div>` : ''}
                                    <div class="item-bottom">
                                        <span class="status-tag ${visitTypeCategory(visit.tipoVisita)}">${escapeHtml(visit.tipoVisita || '-')}</span>
                                        ${canVendorTools && visit.vendedorGerente ? `<span class="item-seller">${escapeHtml(visit.vendedorGerente)}</span>` : ''}
                                    </div>
                                </div>
                            </button>
                            <div class="visit-card-actions">
                                ${state.canCreateProposalFunil && visit.cliente ? (() => {
                                    const _fi = funilItemFor(visit.cliente, visit.potencialCliente);
                                    if (!_fi) {
                                        return `<button class="visit-funil-btn" type="button" data-visit-funil="${escapeHtml(visit.id)}" data-cliente="${escapeHtml(visit.cliente || '')}" data-cidade="${escapeHtml(visit.cidade || '')}" data-foco="${escapeHtml(visit.potencialCliente || '')}" data-atuacao="${escapeHtml(visit.areaAtuacao || '')}" data-vendedor="${escapeHtml(visit.vendedorGerente || '')}" title="Adicionar ao Funil de Vendas" aria-label="Adicionar ao Funil de Vendas">📊</button>`;
                                    }
                                    const _alerta = funilEmAlerta(_fi);
                                    const _st = escapeHtml(String(_fi.status || _fi.Status || ''));
                                    return `<button class="visit-funil-btn is-in-funil${_alerta ? ' is-alert' : ''}" type="button" data-funil-id="${escapeHtml(String(_fi.id || _fi.Id || ''))}" title="No Funil${_st ? ' (' + _st + ')' : ''} — abrir" aria-label="Cliente já está no Funil de Vendas">${_alerta ? '⚠️' : '✅'}</button>`;
                                })() : ''}
                                <button class="visit-agenda-toggle" type="button" data-agenda-retorno="${escapeHtml(visit.id)}" title="Agendar retorno" aria-label="Agendar retorno para ${escapeHtml(visit.cliente || 'este cliente')}">${fieldIconSvg('calendar')}</button>
                                <div class="visit-agenda-menu-wrap">
                                    <button class="visit-agenda-toggle visit-more-btn" type="button" data-agenda-toggle="${escapeHtml(visit.id)}" title="Mais ações" aria-label="Mais ações da visita" aria-haspopup="true">⋯</button>
                                    <div class="visit-agenda-menu" role="menu">
                                        ${openEmAberto(visit, normalizedVisits) ? `<button type="button" role="menuitem" data-fechar-open="${escapeHtml(visit.id)}">🔒 Fechar (virar Close)</button>` : ''}
                                        ${state.canCreateProposalFunil ? `<button type="button" role="menuitem" class="visit-sinalizar-btn${visit.sinalizadaVinculo ? ' is-flagged' : ''}" data-sinalizar-id="${escapeHtml(visit.id)}">${visit.sinalizadaVinculo ? '🚩 Remover sinalização' : '🚩 Sinalizar cliente'}</button>` : ''}
                                        ${visit.observacao ? `<button type="button" role="menuitem" data-obs-id="${escapeHtml(visit.id)}">🗒️ Ver observação</button>` : ''}
                                        <button type="button" role="menuitem" data-share-id="${escapeHtml(visit.id)}">🔗 Compartilhar</button>
                                        ${String(state.currentUser?.profile || '').toLowerCase() === 'admin' ? `<button type="button" role="menuitem" data-agenda-lembrete="${escapeHtml(visit.id)}">⏰ Criar lembrete</button>` : ''}
                                    </div>
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            </section>
        `).join('');

        const restantes = filteredVisits.length - shownCount;
        const loadMoreHtml = restantes > 0 ? `
            <div class="vl-more-wrap">
                <button type="button" class="secondary-button" id="visits-load-more">Carregar mais visitas</button>
                <span>Próximas ${Math.min(VISITS_PAGE_SIZE, restantes)} de ${restantes} restante${restantes === 1 ? '' : 's'}</span>
            </div>` : '';

        if (qeActive()) {
            visitsListContainer.classList.add('qe-layout');
            visitsListContainer.innerHTML = `
                <div class="qe-list">${groupsHtml}${loadMoreHtml}</div>
                <div class="qe-panel" id="qe-panel">
                    <p class="helper-text" style="padding:1.25rem;text-align:left">Clique numa visita da lista para anotar aqui — o painel fica fixo, é só ir clicando de uma pra outra.</p>
                </div>`;
        } else {
            qeSelectedId = null;
            visitsListContainer.classList.remove('qe-layout');
            visitsListContainer.innerHTML = groupsHtml + loadMoreHtml;
        }

        document.getElementById('visits-load-more')?.addEventListener('click', () => {
            const firstNewIndex = shownCount;
            state.visitsShownCount = shownCount + VISITS_PAGE_SIZE;
            renderFilteredVisits().then(() => {
                // Foco no primeiro cartão novo (teclado/leitor de tela) sem
                // pular a rolagem — a lista só cresceu pra baixo.
                const cards = document.querySelectorAll('#visits-list-container .visit-card');
                cards[firstNewIndex]?.focus({ preventScroll: true });
            });
        });
        // Menu "⋯": qualquer item escolhido fecha o menu (os itens param a
        // propagação do clique, então a escuta é na fase de captura).
        visitsListContainer.querySelectorAll('.visit-agenda-menu').forEach((menu) => {
            menu.addEventListener('click', () => menu.classList.remove('is-open'), true);
        });

        visitsListContainer.querySelectorAll('[data-visit-id]').forEach((button) => {
            button.addEventListener('click', () => {
                if (qeActive()) { openVisitQuickPanel(button.dataset.visitId); return; }
                navigateTo('visit-detail', { id: button.dataset.visitId });
            });
        });
        visitsListContainer.querySelectorAll('[data-share-id]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const v = (state.visits || []).map(normalizeVisit).find(x => String(x.id) === btn.dataset.shareId);
                if (v) shareVisit(v);
            });
        });
        wireObsButtons(visitsListContainer, normalizedVisits);
        visitsListContainer.querySelectorAll('[data-visit-funil]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                state.funilPrefill = { cliente: btn.dataset.cliente || '', cidade: btn.dataset.cidade || '', foco: btn.dataset.foco || '', atuacao: btn.dataset.atuacao || '', vendedor: btn.dataset.vendedor || '' };
                navigateTo('funil-new');
            });
        });
        visitsListContainer.querySelectorAll('[data-funil-id]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.dataset.funilId;
                if (id) navigateTo('funil-detail', { id });
                else navigateTo('funil');
            });
        });
        visitsListContainer.querySelectorAll('[data-sinalizar-id]').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (btn.disabled) return;
                const id = btn.dataset.sinalizarId;
                const ligar = !btn.classList.contains('is-flagged');
                btn.disabled = true;
                const result = await callAPI('toggleSinalizarVisita', { id, sinalizada: ligar, user: state.currentUser }).catch((err) => ({ status: 'error', message: err.message }));
                btn.disabled = false;
                if (!result || result.status !== 'success') {
                    showToast((result && result.message) || 'Não foi possível atualizar a sinalização.', true);
                    return;
                }
                const sinalizadaVinculo = result.sinalizadaVinculo || '';
                const raw = (state.visits || []).find((v) => String(v.ID || v.id) === String(id));
                if (raw) { raw.SinalizadaVinculo = sinalizadaVinculo; saveCache('visits', state.visits); }
                const nv = normalizedVisits.find((v) => String(v.id) === String(id));
                if (nv) nv.sinalizadaVinculo = sinalizadaVinculo;
                btn.classList.toggle('is-flagged', !!sinalizadaVinculo);
                btn.textContent = sinalizadaVinculo ? '🚩 Remover sinalização' : '🚩 Sinalizar cliente';
                // Selo 🚩 no cartão (no lugar do antigo botão sempre visível).
                const cardTop = btn.closest('.visit-card-wrap')?.querySelector('.item-top');
                const badge = cardTop?.querySelector('.visit-flag-badge');
                if (sinalizadaVinculo && cardTop && !badge) {
                    cardTop.insertAdjacentHTML('beforeend', '<span class="visit-flag-badge" title="Cliente sinalizado — pra não esquecer" aria-label="Cliente sinalizado">🚩</span>');
                } else if (!sinalizadaVinculo && badge) {
                    badge.remove();
                }
                showToast(sinalizadaVinculo ? 'Cliente sinalizado — aparece no Início pra você não esquecer.' : 'Sinalização removida.');
            });
        });
        visitsListContainer.querySelectorAll('[data-agenda-toggle]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const menu = btn.nextElementSibling;
                if (!menu) return;
                const wasOpen = menu.classList.contains('is-open');
                visitsListContainer.querySelectorAll('.visit-agenda-menu.is-open').forEach((m) => m.classList.remove('is-open'));
                if (wasOpen) return;
                menu.classList.add('is-open');
                const onOutside = (ev) => {
                    if (!menu.contains(ev.target) && ev.target !== btn) {
                        menu.classList.remove('is-open');
                        document.removeEventListener('click', onOutside);
                    }
                };
                document.addEventListener('click', onOutside);
            });
        });
        visitsListContainer.querySelectorAll('[data-agenda-retorno]').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                btn.closest('.visit-agenda-menu')?.classList.remove('is-open');
                const v = normalizedVisits.find((x) => String(x.id) === String(btn.dataset.agendaRetorno));
                if (v) await showScheduleReturnModal(v);
            });
        });
        visitsListContainer.querySelectorAll('[data-fechar-open]').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const v = normalizedVisits.find((x) => String(x.id) === String(btn.dataset.fecharOpen));
                if (!v || !(await fecharOpenComBotao(v))) return;
                // A pessoa pode ter saído da lista enquanto o fechamento rodava.
                if (!document.body.contains(visitsListContainer)) return;
                normalizedVisits = (state.visits || []).map(normalizeVisit).sort((a, b) => compareVisitsByDateDesc(a, b));
                renderFilteredVisits();
            });
        });
        visitsListContainer.querySelectorAll('[data-agenda-lembrete]').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                btn.closest('.visit-agenda-menu')?.classList.remove('is-open');
                const v = normalizedVisits.find((x) => String(x.id) === String(btn.dataset.agendaLembrete));
                const { openCreateLembreteModal } = await import('./lembretes.js');
                openCreateLembreteModal(v ? `Acompanhar visita de ${v.cliente || 'cliente'} (${v.dataVisita || ''})`.trim() : '');
            });
        });

        if (qeActive() && qeSelectedId) { openVisitQuickPanel(qeSelectedId); }
    };

    async function openVisitQuickPanel(id) {
        const panel = document.getElementById('qe-panel');
        if (!panel) { return; }
        const v = normalizedVisits.find((x) => String(x.id) === String(id));
        if (!v) { return; }
        if (_qeMenuOutsideClick) { document.removeEventListener('click', _qeMenuOutsideClick); _qeMenuOutsideClick = null; }
        qeSelectedId = String(id);
        document.querySelectorAll('#visits-list-container .visit-card').forEach((c) => {
            c.classList.toggle('qe-selected', c.dataset.visitId === qeSelectedId);
        });
        // Best-effort: sem formData ainda carregado, Cidade/Área/Potencial/Tipo
        // caem pra input de texto simples (sem travar o painel numa espera).
        const fd = state.formData || (await ensureFormData().then((r) => r.data).catch(() => null));
        const listaCidades = (fd && fd.cidades) || [];
        const listaAreas = (fd && fd.areasAtuacao) || [];
        const listaPotenciais = (fd && fd.potenciaisCliente) || [];
        const listaTipos = (fd && fd.tiposVisita || []).map((item) => item.tipo);
        const listaVendedores = (fd && fd.vendedores) || [];
        if (String(qeSelectedId) !== String(id) || document.getElementById('qe-panel') !== panel) { return; }

        // Lista controlada (mesmas opções do formulário principal). Valor
        // antigo que não está mais na lista (variante histórica) continua
        // aparecendo como opção marcada — salvar sem mexer não apaga nada.
        const listField = (label, fieldId, value, items) => {
            const lista = (items || []).filter(Boolean);
            const atual = String(value || '');
            const foraDaLista = atual && !lista.includes(atual);
            return `
            <div class="form-group"><label for="${fieldId}">${label}</label>
                <select id="${fieldId}">
                    <option value="">Selecione</option>
                    ${foraDaLista ? `<option value="${escapeHtml(atual)}" selected>${escapeHtml(atual)} (atual)</option>` : ''}
                    ${lista.map((x) => `<option value="${escapeHtml(x)}" ${x === atual ? 'selected' : ''}>${escapeHtml(x)}</option>`).join('')}
                </select>
            </div>`;
        };
        const plainField = (label, fieldId, value, type = 'text', extraClass = '') => `
            <div class="form-group ${extraClass}"><label for="${fieldId}">${label}</label><input type="${type}" id="${fieldId}" value="${escapeHtml(value || '')}"></div>`;

        // Tipo: até 3 pílulas visíveis (a atual sempre entra, mesmo que não
        // esteja entre as 3 primeiras da lista) + um <select> "Mais..." com o
        // resto — Visitas tem tipos configuráveis (não um enum fixo pequeno
        // como Status do Funil/Proposta), então não cabe tudo em pílula.
        let visiblePills = listaTipos.slice(0, 3);
        if (v.tipoVisita && !visiblePills.includes(v.tipoVisita)) {
            visiblePills = [v.tipoVisita, ...visiblePills.slice(0, 2)];
        }
        const overflowTipos = listaTipos.filter((t) => !visiblePills.includes(t));
        const tipoInOverflow = v.tipoVisita && overflowTipos.includes(v.tipoVisita);


        panel.innerHTML = `
            <div class="qe-panel-inner">
                <div class="qe-v2-header">
                    <div>
                        <div class="qe-v2-title-row">
                            <strong class="qe-panel-title">${escapeHtml(v.cliente || 'Cliente')}</strong>
                        </div>
                        <p class="helper-text qe-v2-meta">📍 ${escapeHtml(v.cidade || '-')} &nbsp;·&nbsp; 👤 ${escapeHtml(v.vendedorGerente || '-')}</p>
                    </div>
                    <div class="qe-v2-header-actions">
                        <button type="button" class="primary-button qe-v2-save-btn is-clean" id="qe-save" disabled>✓ Salvo</button>
                        <div class="qe-v2-menu-wrap">
                            <button type="button" class="qe-v2-menu-toggle" id="qe-menu-toggle" aria-label="Mais opções">⋮</button>
                            <div class="qe-v2-menu" id="qe-menu">
                                <button type="button" id="qe-full">✏️ Editar tudo</button>
                            </div>
                        </div>
                    </div>
                </div>

                <p class="qe-v2-section-title">Tipo</p>
                <div class="qe-v2-type-row">
                    ${visiblePills.map((t) => `<button type="button" class="qe-status-btn${t === v.tipoVisita ? ' is-active' : ''}" data-t="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')}
                    ${overflowTipos.length ? `<select id="qe-tipo-mais" class="${tipoInOverflow ? 'is-active' : ''}">
                        <option value="">Mais...</option>
                        ${overflowTipos.map((t) => `<option value="${escapeHtml(t)}" ${t === v.tipoVisita ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
                    </select>` : ''}
                </div>

                <div class="qe-v2-stats">
                    <div class="qe-v2-stat">
                        <span>Data</span>
                        <div class="qe-v2-stat-value">
                            <input type="date" id="qe-data" value="${escapeHtml(v.dataVisitaInput || '')}" style="flex:1 1 auto">
                            <input type="time" id="qe-horario" value="${escapeHtml(v.horario || '')}" style="flex:0 0 auto;max-width:6.5em">
                        </div>
                    </div>
                    <div class="qe-v2-stat">
                        <span>Veículo</span>
                        <select id="qe-veiculo">${renderSimpleOptions(['Particular', 'Empresa'], v.veiculo || 'Particular')}</select>
                    </div>
                    ${state.canLancarDespesas ? `
                    <div class="qe-v2-stat">
                        <span>Despesas</span>
                        <label class="qe-v2-toggle">
                            <input type="checkbox" id="qe-despesas" ${v.teveDespesas === 'Sim' ? 'checked' : ''}>
                            <span class="qe-v2-toggle-slider"></span>
                        </label>
                    </div>` : ''}
                </div>
                ${state.canLancarDespesas ? `
                <div class="form-group" id="qe-valor-despesas-wrap" style="display:${v.teveDespesas === 'Sim' ? '' : 'none'};margin:-0.3rem 0 0.6rem">
                    <label for="qe-valor-despesas">Valor das despesas R$</label>
                    <input type="text" id="qe-valor-despesas" value="${escapeHtml(v.valorDespesas || '')}" placeholder="0,00" inputmode="decimal">
                </div>` : ''}

                <div class="qe-v2-section">
                    <div class="qe-v2-grid-2">
                        ${plainField('Cliente', 'qe-cliente', v.cliente)}
                        ${plainField('Contato', 'qe-contato', v.contato)}
                        ${listField('Cidade', 'qe-cidade', v.cidade, listaCidades)}
                        ${listField('Atuação', 'qe-area', v.areaAtuacao, listaAreas)}
                        ${listField('Marca/linha', 'qe-potencial', v.potencialCliente, listaPotenciais)}
                        ${listField('Vendedor', 'qe-vendedor', v.vendedorGerente, listaVendedores.map((x) => x.nome))}
                    </div>
                </div>

                <div class="qe-v2-section">
                    <p class="qe-v2-section-title">Observação</p>
                    <textarea id="qe-obs" rows="8">${escapeHtml(withDatedNoteHeader(v.observacao))}</textarea>
                </div>
            </div>`;


        let selTipo = v.tipoVisita || '';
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
        wireCurrencyInput(panel.querySelector('#qe-valor-despesas'));

        const tipoMais = panel.querySelector('#qe-tipo-mais');
        panel.querySelectorAll('.qe-v2-type-row .qe-status-btn').forEach((b) => b.addEventListener('click', () => {
            selTipo = b.dataset.t;
            panel.querySelectorAll('.qe-v2-type-row .qe-status-btn').forEach((x) => x.classList.toggle('is-active', x === b));
            if (tipoMais) { tipoMais.value = ''; tipoMais.classList.remove('is-active'); }
            markDirty();
        }));
        tipoMais?.addEventListener('change', () => {
            selTipo = tipoMais.value;
            tipoMais.classList.toggle('is-active', !!selTipo);
            if (selTipo) panel.querySelectorAll('.qe-v2-type-row .qe-status-btn').forEach((x) => x.classList.remove('is-active'));
            markDirty();
        });

        panel.querySelector('#qe-despesas')?.addEventListener('change', () => {
            const wrap = panel.querySelector('#qe-valor-despesas-wrap');
            if (wrap) wrap.style.display = panel.querySelector('#qe-despesas').checked ? '' : 'none';
        });

        const ta = panel.querySelector('#qe-obs');
        setTimeout(() => { ta.focus(); selectNoteHint(ta); }, 20);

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

        panel.querySelector('#qe-full').addEventListener('click', () => navigateTo('visit-edit', { visit: v }));
        panel.querySelector('#qe-save').addEventListener('click', () => {
            const obs = stripEmptyDatedLine(ta.value);
            const cliente = panel.querySelector('#qe-cliente')?.value.trim();
            const contato = panel.querySelector('#qe-contato')?.value.trim();
            const cidade = panel.querySelector('#qe-cidade')?.value.trim();
            const areaAtuacao = panel.querySelector('#qe-area')?.value.trim();
            const potencialCliente = panel.querySelector('#qe-potencial')?.value || '';
            const tipoVisita = selTipo;
            const vendedorGerente = panel.querySelector('#qe-vendedor')?.value.trim();
            const dataInputValue = panel.querySelector('#qe-data')?.value || '';
            const dataVisita = dataInputValue ? formatDateFromDisplay(dataInputValue) : v.dataVisita;
            const horario = panel.querySelector('#qe-horario')?.value || v.horario;
            const veiculo = panel.querySelector('#qe-veiculo')?.value;
            const teveDespesas = state.canLancarDespesas ? (panel.querySelector('#qe-despesas')?.checked ? 'Sim' : 'Nao') : undefined;
            const valorDespesas = state.canLancarDespesas ? panel.querySelector('#qe-valor-despesas')?.value.trim() : undefined;
            if (teveDespesas === 'Sim' && !valorDespesas) {
                showToast('Informe o valor das despesas.', true);
                return;
            }
            if (!cliente || !cidade || !areaAtuacao || !tipoVisita) {
                showToast('Preencha Cliente, Cidade, Atuação e Tipo.', true);
                return;
            }
            showToast('Salvo.');
            markClean();
            applyVisitQuickPatch(v, {
                observacao: obs, cliente, contato, cidade, areaAtuacao, potencialCliente, tipoVisita,
                vendedorGerente, dataVisita, horario, veiculo, teveDespesas, valorDespesas
            }, () => {
                normalizedVisits = (state.visits || []).map(normalizeVisit).sort((a, b) => compareVisitsByDateDesc(a, b));
                renderFilteredVisits();
            });
        });
    }

    const _visitFilterIds = ['visit-filter-search', 'visit-filter-type', 'visit-filter-city', 'visit-filter-prospeccao',
        'visit-filter-area', 'visit-filter-potencial', 'visit-filter-veiculo', 'visit-filter-despesas',
        'visit-filter-period', 'visit-filter-vendor', 'visit-filter-date-from', 'visit-filter-date-to'];

    // Lembra os filtros entre re-renders da tela (recarregar em 2º plano,
    // sync automático, voltar de outra tela...) — mesmo padrão já usado em
    // Propostas (state.proposalFilters). Sem isso, qualquer um desses
    // gatilhos reconstruía o formulário do zero e o filtro "sumia" mesmo
    // sem o usuário ter tocado em "Limpar".
    state.visitFilters = state.visitFilters || {};
    _visitFilterIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el && state.visitFilters[id]) el.value = state.visitFilters[id];
    });
    // Filtro de Vendedor compartilhado entre Visitas, Propostas e Funil
    // (state.sharedVendorFilter): escolher um vendedor numa tela já deixa ele
    // filtrado nas outras duas, e "Limpar" numa limpa nas três.
    {
        const vendorEl = document.getElementById('visit-filter-vendor');
        if (vendorEl && state.sharedVendorFilter !== undefined) vendorEl.value = state.sharedVendorFilter;
    }

    document.getElementById('search-load-all-history')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        setSaving(true, btn, 'Carregando...');
        const r = await getVisits(0).catch((err) => ({ status: 'error', message: err.message }));
        if (r.status === 'success') {
            state.visits = r.visits || [];
            state.visitsScope = 'all';
            normalizedVisits = state.visits.map((v) => normalizeVisit(v)).sort((a, b) => compareVisitsByDateDesc(a, b));
            fillVisitsContent(container, state.visits);
        } else {
            setSaving(false, btn);
            showToast(r.message || 'Não foi possível carregar o histórico completo.', true);
        }
    });

    const _visitTextFilterIds = new Set(['visit-filter-search']);
    const _debouncedVisitFilter = debounce(renderFilteredVisits, 250);
    _visitFilterIds.forEach((id) => {
            const element = document.getElementById(id);
            if (!element) {
                return;
            }
            const remember = () => {
                state.visitFilters[id] = element.value;
                if (id === 'visit-filter-vendor') state.sharedVendorFilter = element.value;
            };
            const isText = _visitTextFilterIds.has(id);
            if (isText) { element.addEventListener('input', () => { remember(); _debouncedVisitFilter(); }); }
            // 'change' pega tanto os <select> quanto o clique numa opção do
            // filtro de múltipla escolha (Vendedor/Cidade/Tipo), que só dispara
            // 'change'.
            element.addEventListener('change', () => { remember(); renderFilteredVisits(); });
        });

    const syncVisitMultiCheckLabels = () => {
        syncMultiCheckFilterLabel('visit-filter-type-trigger', 'visit-filter-type');
        syncMultiCheckFilterLabel('visit-filter-city-trigger', 'visit-filter-city');
        syncMultiCheckFilterLabel('visit-filter-area-trigger', 'visit-filter-area', 'Todas');
        syncMultiCheckFilterLabel('visit-filter-potencial-trigger', 'visit-filter-potencial');
        syncMultiCheckFilterLabel('visit-filter-veiculo-trigger', 'visit-filter-veiculo');
        syncMultiCheckFilterLabel('visit-filter-vendor-trigger', 'visit-filter-vendor');
    };
    syncVisitMultiCheckLabels();

    // "Limpar todos" (etiquetas de filtro ativo) e "Limpar busca e filtros"
    // (lista vazia). A busca só é limpa pelo botão da lista vazia — a
    // etiqueta não mostra busca, ela já está à vista no campo.
    function clearAllVisitFilters() {
        _visitFilterIds.filter((id) => id !== 'visit-filter-search').forEach((id) => { const el = document.getElementById(id); if (el) { el.value = ''; } });
        const searchKeep = state.visitFilters && state.visitFilters['visit-filter-search'];
        state.visitFilters = searchKeep ? { 'visit-filter-search': searchKeep } : {};
        state.sharedVendorFilter = '';
        syncVisitMultiCheckLabels();
        state.visitsYearFilter = null;
        state.visitsSoSinalizadas = false;
        const scopeSelect = document.getElementById('visit-scope-select');
        if (scopeSelect && scopeSelect.value !== '90') { scopeSelect.value = '90'; applyVisitsScopeChange('90'); }
        renderFilteredVisits();
        updateYearSelect();
    }

    // Filtros ativos (tudo menos a busca) — alimenta as etiquetas, o
    // "Filtros (N ativos)" do título e o "Mais filtros" já aberto quando
    // algum filtro de lá estiver ligado.
    const VISIT_FILTER_LABELS = {
        'visit-filter-period': 'Período', 'visit-filter-vendor': 'Vendedor', 'visit-filter-type': 'Tipo',
        'visit-filter-city': 'Cidade', 'visit-filter-prospeccao': 'Prospecção', 'visit-filter-area': 'Área',
        'visit-filter-potencial': 'Potencial', 'visit-filter-veiculo': 'Veículo', 'visit-filter-despesas': 'Despesas',
        'visit-filter-date-from': 'De', 'visit-filter-date-to': 'Até'
    };
    const MORE_FILTER_IDS = ['visit-filter-prospeccao', 'visit-filter-area', 'visit-filter-potencial', 'visit-filter-veiculo',
        'visit-filter-despesas', 'visit-filter-date-from', 'visit-filter-date-to'];
    function visitFiltersAtivos() {
        const ativos = [];
        Object.keys(VISIT_FILTER_LABELS).forEach((id) => {
            const el = document.getElementById(id);
            if (!el || !el.value) return;
            let texto = el.value;
            if (el.tagName === 'SELECT') texto = el.options[el.selectedIndex]?.text || el.value;
            else if (el.type === 'date') texto = el.value.split('-').reverse().join('/');
            else texto = el.value.split(',').filter(Boolean).join(', ');
            ativos.push({ id, label: VISIT_FILTER_LABELS[id], texto });
        });
        if (state.visitsYearFilter) ativos.push({ id: 'year', label: 'Ano', texto: String(state.visitsYearFilter) });
        if (state.visitsSoSinalizadas) ativos.unshift({ id: 'sinal', label: '🚩 Clientes', texto: 'sinalizados' });
        return ativos;
    }
    function renderVisitFilterChips() {
        const box = document.getElementById('visit-filter-chips');
        const title = document.getElementById('visit-filters-title');
        if (!box) return;
        const ativos = visitFiltersAtivos();
        if (title) title.textContent = ativos.length ? `Filtros (${ativos.length} ativo${ativos.length === 1 ? '' : 's'})` : 'Filtros';
        box.hidden = !ativos.length;
        box.innerHTML = ativos.map((f) => `
            <span class="vf2-chip">${escapeHtml(f.label)}: ${escapeHtml(f.texto)}
                <button type="button" data-chip-remove="${escapeHtml(f.id)}" aria-label="Remover filtro ${escapeHtml(f.label)}">✕</button>
            </span>`).join('') + (ativos.length ? '<button type="button" class="text-link" id="visit-filters-clear">Limpar todos</button>' : '');
        box.querySelectorAll('[data-chip-remove]').forEach((btn) => btn.addEventListener('click', () => {
            const id = btn.dataset.chipRemove;
            if (id === 'sinal') {
                state.visitsSoSinalizadas = false;
            } else if (id === 'year') {
                state.visitsYearFilter = null;
                updateYearSelect();
            } else {
                const el = document.getElementById(id);
                if (el) el.value = '';
                state.visitFilters[id] = '';
                if (id === 'visit-filter-vendor') state.sharedVendorFilter = '';
                syncVisitMultiCheckLabels();
            }
            renderFilteredVisits();
        }));
        document.getElementById('visit-filters-clear')?.addEventListener('click', clearAllVisitFilters);
    }

    setMoreOpen(typeof state.visitMoreFiltersOpen === 'boolean'
        ? state.visitMoreFiltersOpen
        : MORE_FILTER_IDS.some((id) => document.getElementById(id)?.value));

    // Exposto pro toggle "Edição rápida" que fica no cabeçalho da página
    // (renderVisitsPage) — de lá não dá pra chamar esta closure direto.
    _visitsRenderFiltered = renderFilteredVisits;

    document.getElementById('visits-csv-btn')?.addEventListener('click', () => {
        if (!lastFilteredVisits.length) { showToast('Nenhuma visita para os filtros selecionados.', true); return; }
        const stamp = new Date().toISOString().slice(0, 10);
        downloadXLSX(lastFilteredVisits, `visitas-${stamp}.xlsx`, [
            { key: 'dataVisita', label: 'Data da Visita', type: 'date' },
            { key: 'vendedorGerente', label: 'Vendedor' },
            { key: 'cliente', label: 'Nome do Cliente' },
            { key: 'tipoVisita', label: 'Tipo da Visita' },
            { key: 'teveDespesas', label: 'Teve Despesas' },
            { key: 'valorDespesas', label: 'Valor R$', type: 'currency' }
        ], 'Visitas');
    });

    // "Carregar últimos" — select único no lugar do antigo input+"Carregar"
    // +"Ver tudo". Dia-count reusa o mesmo caminho de sempre (recarrega a
    // página com state.loadDias novo); "Tudo" reusa o fetch-all em memória
    // que já existia (sem navegar/recarregar a tela inteira).
    async function applyVisitsScopeChange(value) {
        if (value === 'all') {
            const listEl = document.getElementById('visits-list-container');
            if (listEl) listEl.innerHTML = `<div class="scope-loading"><span class="dots-spinner"></span> Carregando histórico completo...</div>`;
            try {
                const r = await callAPI('getVisits', { user: state.currentUser, meses: 0 });
                if (r.status === 'success') {
                    state.visits = r.visits || [];
                    state.visitsScope = 'all';
                    saveCache('visits_all', state.visits);
                    normalizedVisits = state.visits.map((v) => normalizeVisit(v)).sort((a, b) => compareVisitsByDateDesc(a, b));
                    wireMultiCheckFilter({ triggerId: 'visit-filter-type-trigger', inputId: 'visit-filter-type', menuId: 'visit-filter-type-menu', options: Array.from(new Set(normalizedVisits.map((v) => v.tipoVisita).filter(Boolean))).sort() });
                    wireMultiCheckFilter({ triggerId: 'visit-filter-city-trigger', inputId: 'visit-filter-city', menuId: 'visit-filter-city-menu', options: Array.from(new Set(normalizedVisits.map((v) => v.cidade).filter(Boolean))).sort() });
                    wireMultiCheckFilter({ triggerId: 'visit-filter-area-trigger', inputId: 'visit-filter-area', menuId: 'visit-filter-area-menu', options: Array.from(new Set(normalizedVisits.map((v) => v.areaAtuacao).filter(Boolean))).sort(), emptyLabel: 'Todas' });
                    wireMultiCheckFilter({ triggerId: 'visit-filter-potencial-trigger', inputId: 'visit-filter-potencial', menuId: 'visit-filter-potencial-menu', options: Array.from(new Set(normalizedVisits.map((v) => v.potencialCliente).filter(Boolean))).sort() });
                    wireMultiCheckFilter({ triggerId: 'visit-filter-veiculo-trigger', inputId: 'visit-filter-veiculo', menuId: 'visit-filter-veiculo-menu', options: Array.from(new Set(normalizedVisits.map((v) => v.veiculo).filter(Boolean))).sort() });
                    if (canVendorTools) wireMultiCheckFilter({ triggerId: 'visit-filter-vendor-trigger', inputId: 'visit-filter-vendor', menuId: 'visit-filter-vendor-menu', options: Array.from(new Set(normalizedVisits.map((v) => v.vendedorGerente).filter(Boolean))).sort() });
                    renderFilteredVisits();
                    updateYearSelect();
                }
            } catch (e) {}
            return;
        }
        const v = parseInt(value, 10);
        if (v > 0) { state.loadDias = v; saveCache('visits', null); navigateTo('visits'); }
    }
    document.getElementById('visit-scope-select')?.addEventListener('change', (e) => applyVisitsScopeChange(e.target.value));

    function updateYearSelect() {
        const dates = normalizedVisits.map((v) => parseDisplayDate(v.dataVisita));
        wireYearSelect('visit-year-select', dates, state.visitsYearFilter, (year) => {
            state.visitsYearFilter = year;
            renderFilteredVisits();
        });
    }
    updateYearSelect();

    renderFilteredVisits();

    if (_focusedId) {
        const _newFocusEl = document.getElementById(_focusedId);
        if (_newFocusEl) {
            _newFocusEl.focus();
            if (_focusedSelection && typeof _newFocusEl.setSelectionRange === 'function') {
                try { _newFocusEl.setSelectionRange(_focusedSelection.start, _focusedSelection.end); } catch (e) {}
            }
        }
    }

    // Carrega o Funil em 2º plano só pra marcar os clientes que já estão
    // nele (ícone ✅/⚠️ no card). Re-renderiza a lista quando chegar.
    if (state.canCreateProposalFunil && (!Array.isArray(state.funil) || !state.funil.length)) {
        ensureFunilForDedup().then(() => {
            if (state.currentPage === 'visits') renderFilteredVisits();
        });
    }
}


export async function renderVisitsPage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('visits');
    // Edição rápida sempre começa desligada — o usuário liga clicando.
    try { localStorage.removeItem('visits_quick_edit'); } catch (e) {}
    document.getElementById('main-content')?.classList.remove('qe-focus');
    const mainContent = document.getElementById('main-content');
    const cachedAllRaw = loadCache('visits_all');
    const cached3mRaw  = loadCache('visits');
    const cachedAll = (Array.isArray(cachedAllRaw) && cachedAllRaw.length > 0) ? cachedAllRaw : null;
    const cached3m  = (Array.isArray(cached3mRaw) && cached3mRaw.length > 0) ? cached3mRaw : null;
    const cachedVisits = cachedAll || cached3m;
    const vpIsAdmin = (state.currentUser?.profile || '').toLowerCase() === 'admin';
    const vpQeOn = vpIsAdmin && (() => { try { return localStorage.getItem('visits_quick_edit') === '1'; } catch (e) { return false; } })();
    mainContent.innerHTML = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.visits}" aria-hidden="true">${NAV_ICON_SVG.visits}</span>
                <div>
                    <h2>Visitas</h2>
                    <p class="page-subtitle">Historico e registro de visitas</p>
                </div>
            </div>
            <div class="page-header-actions">
                ${isAdminOrGerenteUser() ? `<button type="button" class="text-link" id="visits-nova-campanha" title="Pedir pra um vendedor completar um relatório de visita">📋 Relatório de Visita</button>` : ''}
                ${vpIsAdmin ? `<button type="button" class="text-link qe-toggle${vpQeOn ? ' is-on' : ''}" id="visits-qe-toggle" title="Anotar na mesma tela, uma visita após a outra">⚡ Edição rápida</button>` : ''}
                <button class="primary-btn" id="btn-new-visit" type="button">+ Nova Visita</button>
            </div>
        </div>
        <div id="visits-content">${cachedVisits ? '' : loadingState('📋', 'Carregando suas visitas...')}</div>
    `;
    document.getElementById('btn-new-visit').addEventListener('click', () => navigateTo('visit-new'));
    document.getElementById('visits-nova-campanha')?.addEventListener('click', async () => {
        const { openGerarCampanhaVisitaModal } = await import('./campanhas.js');
        openGerarCampanhaVisitaModal();
    });
    document.getElementById('visits-qe-toggle')?.addEventListener('click', (e) => {
        const on = (() => { try { return localStorage.getItem('visits_quick_edit') === '1'; } catch (err) { return false; } })();
        try { localStorage.setItem('visits_quick_edit', on ? '0' : '1'); } catch (err) {}
        e.currentTarget.classList.toggle('is-on', !on);
        // Ao LIGAR: esconde busca/filtros/período (só lista + painel) e rola
        // pro topo da lista. Ao DESLIGAR: mostra tudo de novo e volta ao topo.
        const goingOn = !on;
        document.getElementById('main-content')?.classList.toggle('qe-focus', goingOn);
        _visitsRenderFiltered?.();
        requestAnimationFrame(() => {
            // Modo foco já colapsa o cabeçalho — o topo passa a ser a lista.
            document.getElementById('main-content')?.scrollTo({ top: 0, behavior: 'auto' });
            window.scrollTo({ top: 0, behavior: 'auto' });
        });
    });

    if (cachedVisits) {
        state.visitsScope = cachedAll ? 'all' : '3m';
        state.visits = cachedVisits;
        const visitsContent = document.getElementById('visits-content');
        if (visitsContent) { fillVisitsContent(visitsContent, state.visits); }
        addScrollTop();

        initSearchBarAutoHide();
        initPullToRefresh(async () => {
            const r = await getVisits(state.visitsScope === 'all' ? 0 : undefined);
            if (r.status === 'success' && state.currentPage === 'visits') {
                state.visits = r.visits || [];
                const el = document.getElementById('visits-content');
                if (el) { fillVisitsContent(el, state.visits); }
            }
        });
        // Antes: getVisits(3) — refresh "incremental" de 3 dias. Só que sem
        // 'since' válido (o timestamp de sync expira em 24h) o merge não roda
        // e a lista era substituída por só os últimos 3 dias. Recarrega a
        // janela cheia (loadDias); quando há 'since' o backend já devolve só
        // o delta, então continua barato.
        getVisits(cachedAll ? 0 : undefined);
        return;
    }

    const result = await getVisits();
    if (!_navOk()) return;
    state.visitsScope = result.scope || 'all';
    const visitsContent = document.getElementById('visits-content');
    if (!visitsContent) { return; }
    if (!result || result.status !== 'success') {
        visitsContent.innerHTML = `<p class="error-message">Erro ao carregar visitas: ${escapeHtml(result ? result.message : 'Falha na conexão.')}</p>`;
        return;
    }
    state.visits = result.visits || [];
    fillVisitsContent(visitsContent, state.visits);
    addScrollTop();

    initSearchBarAutoHide();
    initPullToRefresh(async () => {
            const r = await getVisits(state.visitsScope === 'all' ? 0 : undefined);
            if (r.status === 'success' && state.currentPage === 'visits') {
                state.visits = r.visits || [];
                const el = document.getElementById('visits-content');
                if (el) { fillVisitsContent(el, state.visits); }
            }
        });
}


// Rota do dia (Agenda, só no dia de hoje): os retornos pendentes de hoje
// — os da própria pessoa; se ela não tiver nenhum (admin olhando a equipe),
// os que estão na tela — abertos no Google Maps em sequência, saindo de
// onde a pessoa está. Onde o cliente já teve visita com check-in, usa a
// localização dela; senão vai pelo nome + cidade.
function rotaDoDiaHtml(ags) {
    const pend = (ags || []).filter((a) => /pendente/i.test(String(a.status || 'pendente')));
    const eu = String(state.currentUser?.name || '').trim().toLowerCase();
    const meus = pend.filter((a) => String(a.vendedor || '').trim().toLowerCase() === eu);
    const paradas = (meus.length ? meus : pend).slice(0, 10);
    if (!paradas.length) return '';
    const semAcento = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    const coords = new Map();
    listaCarregada('visits').forEach((v) => {
        const lat = v.latitude || v.Latitude; const lng = v.longitude || v.Longitude;
        const cli = semAcento(v.cliente || v.Cliente);
        if (lat && lng && cli && !coords.has(cli)) coords.set(cli, `${lat},${lng}`);
    });
    const destino = (a) => coords.get(semAcento(a.cliente)) || [a.cliente, a.cidade].filter(Boolean).join(', ');
    const lista = paradas.map(destino);
    const ultimo = lista[lista.length - 1];
    const meio = lista.slice(0, -1);
    const url = 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + encodeURIComponent(ultimo)
        + (meio.length ? '&waypoints=' + encodeURIComponent(meio.join('|')) : '');
    const cidades = [];
    paradas.forEach((a) => { const c = titleCase(a.cidade || ''); if (c && cidades[cidades.length - 1] !== c) cidades.push(c); });
    return `<a class="rota-dia" href="${escapeHtml(url)}" target="_blank" rel="noopener">
        <span class="rota-dia-ico" aria-hidden="true">🗺️</span>
        <span class="rota-dia-tx"><b>Rota do dia</b><small>${paradas.length} parada${paradas.length > 1 ? 's' : ''}${cidades.length ? ' · ' + escapeHtml(cidades.join(' → ')) : ''}</small>
            <small class="rota-dia-nomes">${paradas.map((a, i) => `${i + 1}. ${escapeHtml(titleCase(a.cliente || 'Cliente'))}`).join(' · ')}</small></span>
        <span class="rota-dia-btn">Abrir no Maps</span>
    </a>`;
}

export async function renderCalendarPage(options) {
    const _navOk = navegacaoAtiva();
    ensureStyles('visits');
    const mainContent = document.getElementById('main-content');
    mainContent.innerHTML = skeletonList(5);
    // A Agenda não tem botão de "voltar ao topo" próprio — remove um
    // eventual leftover deixado pela página anterior.
    document.getElementById('page-scroll-top')?.remove();

    if (!state.visits || state.visits.length === 0) {
        const r = await getVisits();
        if (!_navOk()) return;
        if (r.status === 'success') { state.visits = r.visits || []; }
    }
    if (!state.proposals || state.proposals.length === 0) {
        const r = await getProposals();
        if (!_navOk()) return;
        if (r.status === 'success') { state.proposals = r.proposals || []; }
    }
    if (!state.funil || state.funil.length === 0) {
        const r = await getFunil();
        if (!_navOk()) return;
        if (r.status === 'success') { state.funil = r.funil || []; }
    }
    const agResult = await callAPI('getAgendamentos', { user: state.currentUser });
    if (!_navOk()) return;
    state.agendamentos = agResult.status === 'success' ? (agResult.agendamentos || []) : [];
    // Pro botão "Notificar" nos cards de retorno já existente — mesma regra
    // de quem pode notificar quem usada na criação (Novo agendamento/Funil).
    const fdCalendar = await ensureFormData().then((r) => r.data).catch(() => null);
    if (!_navOk()) return;
    const notifyOptionsAg = resolveNotifyOptions((fdCalendar && fdCalendar.vendedores) || [], state.currentUser);

    let visits         = state.visits.map(normalizeVisit);
    const proposals    = (state.proposals || []).map(normalizeProposal);
    const funil        = (state.funil || []);
    const agendamentos = (state.agendamentos || []).filter((a) => a.status === 'Pendente');

    const VISIT_COLORS = [
        '#3b82f6','#10b981','#f59e0b','#ef4444','#8b5cf6',
        '#06b6d4','#f97316','#84cc16','#ec4899','#6366f1'
    ];
    const typeColorMap = {};
    const types = Array.from(new Set(visits.map((v) => v.tipoVisita).filter(Boolean)));
    types.forEach((t, i) => { typeColorMap[t] = VISIT_COLORS[i % VISIT_COLORS.length]; });

    const PROPOSAL_COLOR = '#0ea5e9';
    const FUNIL_COLOR    = '#22c55e';
    const AGENDAMENTO_COLOR = '#a855f7';
    // Marcações do calendário por TIPO DE EVENTO (uma cor por origem) — o
    // tipo da visita continua à vista na lista do dia (etiqueta colorida,
    // typeColorMap) e no filtro "Tipo da Visita".
    const VISITA_COLOR   = TILE_CORES.visits;      // azul da tela Visitas
    const MANUT_COLOR    = TILE_CORES.manutencao;  // laranja da tela Manutenção
    const VENCIDO_COLOR  = '#dc2626';
    // Pedido de "confirme que o contrato segue ativo" (lembrete ligado no
    // contrato), no dia previsto — calculado do próprio contrato (ver
    // utils/contratoConfirmacao.js). Usa o que já está em cache e atualiza
    // em 2º plano, igual Manutenção.
    const CONTRATO_COLOR = TILE_CORES.contratos;
    let contratosConf = contratosComConfirmacao(contratosEmCache());

    // Manutenção (relatórios de Manutenção + Rel. SPSP), pela data do
    // relatório — mesmas consultas e mesmo escopo de permissão da tela
    // Manutenção. Vem em 2º plano: a Agenda abre sem esperar e redesenha
    // quando chegar.
    let manutencoes = [];
    const carregarManutencoes = async () => {
        const [mr, tr] = await Promise.all([
            callAPI('getManutencoes', { user: state.currentUser }).catch(() => null),
            callAPI('getRelatoriosTecnicos', { user: state.currentUser }).catch(() => null)
        ]);
        const dataSo = (v) => String(v || '').trim().split(/[ T]/)[0];
        const a = ((mr && mr.status === 'success' && (mr.manutencoes || mr.itens || mr.data)) || []).map((m) => ({
            id: String(m.Id || m.ID || m.id || ''), cliente: m.Cliente || m.cliente || '', cidade: m.Cidade || m.cidade || '',
            tecnico: m.Tecnico || m.tecnico || '', data: dataSo(m.Data || m.data), tipo: m.TipoRelatorio || m.tipoRelatorio || '', _rota: 'manutencao-detail'
        }));
        const b = ((tr && tr.status === 'success' && tr.relatorios) || []).map((t) => ({
            id: String(t.id || t.Id || ''), cliente: t.cliente || t.Cliente || '', cidade: t.cidade || t.Cidade || '',
            tecnico: t.tecnico || t.Tecnico || '', data: dataSo(t.dataVisita || t.DataVisita || t.data || t.Data), tipo: 'spsp', _rota: 'relatorio-tecnico-detail'
        }));
        manutencoes = [...a, ...b].filter((m) => parseDisplayDate(m.data));
    };
    const manutTipoLabel = (m) => (m.tipo === 'spsp' ? 'Rel. SPSP' : m.tipo === 'geral' ? 'Relatório Geral' : m.tipo === 'biopet' ? 'Relatório BIOPET' : m.tipo === 'carta' ? 'Carta de Visita' : 'Relatório de Aferição');

    // Meses fora da janela já baixada (Carregar últimos N dias): busca o
    // histórico completo uma vez só, quando a pessoa navega pra lá.
    let historicoCompleto = state.visitsScope === 'all';
    let carregandoHistorico = false;
    const janelaDias = Number(state.loadDias) || 90;
    const garantirHistorico = () => {
        if (historicoCompleto || carregandoHistorico) return false;
        const corte = new Date(); corte.setHours(0, 0, 0, 0); corte.setDate(corte.getDate() - janelaDias);
        const fimDoMes = new Date(viewYear, viewMonth + 1, 0);
        if (fimDoMes >= corte) return false;
        carregandoHistorico = true;
        callAPI('getVisits', { user: state.currentUser, dias: 0 }).then((r) => {
            if (r && r.status === 'success') {
                visits = (r.visits || []).map(normalizeVisit);
                historicoCompleto = true;
                Array.from(new Set(visits.map((v) => v.tipoVisita).filter(Boolean))).forEach((t) => {
                    if (!typeColorMap[t]) { types.push(t); typeColorMap[t] = VISIT_COLORS[(types.length - 1) % VISIT_COLORS.length]; }
                });
            } else {
                showToast('Não foi possível carregar as visitas mais antigas.', true);
            }
        }).catch(() => showToast('Não foi possível carregar as visitas mais antigas.', true))
          .finally(() => { carregandoHistorico = false; if (state.currentPage === 'calendar') render(); });
        return true;
    };

    // Modo seleção (bulk) dos retornos — "Selecionar" nas seções de Retornos
    // atrasados/do mês deixa marcar vários e concluir todos de uma vez, sem
    // o "deseja registrar a visita?" de cada um (ver concluirSelecionados).
    // Uma flag só pras duas seções: ativar numa já ativa a outra também.
    let selecaoAtiva = false;
    const selecionados = new Set();
    // Lista "Retornos do mês" embaixo do calendário: recolhida por padrão.
    let listaMesAberta = false;

    // Reaproveitado tanto pelo painel do dia clicado quanto pela lista
    // "todos os agendamentos" sempre visível abaixo do calendário — só a
    // fonte da lista (dia vs. tudo) muda entre os dois usos.
    const agendamentoCardHtml = (a, { showDate = false, selectMode = false } = {}) => {
        const dias = -calculateDaysFromDisplayDate(a.dataAgendada);
        const diasLabel = dias === 0 ? 'Hoje' : dias === 1 ? 'Amanhã' : dias > 0 ? `Em ${dias} dias` : 'Atrasado';
        const diasCor = dias < 0 ? 'erro' : dias <= 1 ? 'apresentacao' : 'preventiva';
        const icon = `<span class="ag-card-icon" style="color:${AGENDAMENTO_COLOR}" aria-hidden="true">${a.campanhaOrigemId ? fieldIconSvg('link') : fieldIconSvg('pin')}</span>`;
        if (selectMode) {
            const checked = selecionados.has(String(a.id));
            return `
            <label class="card ag-select-row${checked ? ' is-selected' : ''}" data-agendamento-id="${escapeHtml(a.id)}">
                <input type="checkbox" class="ag-select-checkbox" data-ag-select="${escapeHtml(a.id)}" ${checked ? 'checked' : ''}>
                <span class="ag-select-body">
                    <span class="item-top">
                        <span class="item-name">${icon} ${escapeHtml(a.cliente || '-')}</span>
                        ${showDate ? `<span class="status-tag ${diasCor}">${diasLabel}</span>` : ''}
                    </span>
                    <span class="item-meta">${escapeHtml([a.campanhaOrigemId && a.vendedor ? `👤 ${a.vendedor}` : '', a.cidade, showDate ? a.dataAgendada : '', a.observacao].filter(Boolean).join(' · ')) || '-'}</span>
                </span>
            </label>`;
        }
        return `
        <div class="card" data-agendamento-id="${escapeHtml(a.id)}" style="margin-bottom:0.4rem">
            <div class="item-top">
                <span class="item-name">${icon} ${escapeHtml(a.cliente || '-')}</span>
                ${showDate
                    ? `<span class="status-tag ${diasCor}">${diasLabel}</span>`
                    : `<span class="status-tag preventiva">Retorno agendado</span>`}
            </div>
            <div class="item-meta">${escapeHtml([a.campanhaOrigemId && a.vendedor ? `👤 ${a.vendedor}` : '', a.cidade, showDate ? a.dataAgendada : '', a.observacao].filter(Boolean).join(' · ')) || '-'}</div>
            <div class="ag-actions-row">
                <!-- As duas ações mais usadas à vista; o resto no menu "⋯" (mesmo padrão dos cartões de Visitas). -->
                <button type="button" class="mini-button ag-action-main" data-ag-done="${escapeHtml(a.id)}">✅ Concluído</button>
                <button type="button" class="mini-button ag-action-main" data-ag-edit-date="${escapeHtml(a.id)}">📅 Mudar data</button>
                <div class="visit-agenda-menu-wrap ag-more-wrap">
                    <button type="button" class="mini-button ag-more-btn" data-ag-more aria-haspopup="true" aria-expanded="false" aria-label="Mais ações do retorno">⋯</button>
                    <div class="visit-agenda-menu" role="menu">
                        <button type="button" role="menuitem" data-ag-edit-obs="${escapeHtml(a.id)}">✏️ Editar texto</button>
                        <button type="button" role="menuitem" data-ag-ics="${escapeHtml(a.id)}">🗓️ Salvar na agenda do celular</button>
                        <button type="button" role="menuitem" data-ag-share="${escapeHtml(a.id)}">🔗 Compartilhar</button>
                        ${notifyOptionsAg.length ? `<button type="button" role="menuitem" data-ag-notify="${escapeHtml(a.id)}">🔔 Notificar</button>` : ''}
                        <button type="button" role="menuitem" class="ag-menu-danger" data-ag-cancel="${escapeHtml(a.id)}">✖ Cancelar retorno</button>
                    </div>
                </div>
            </div>
            <div class="ag-edit-date-row" style="display:none;gap:0.5rem;margin-top:0.5rem;flex-wrap:wrap">
                <input type="date" class="ag-edit-date-input" value="${escapeHtml(formatInputDateFromDisplay(a.dataAgendada) || '')}">
                <button type="button" class="text-link" data-ag-save-date="${escapeHtml(a.id)}">Salvar</button>
                <button type="button" class="text-link" data-ag-cancel-date="${escapeHtml(a.id)}">Cancelar</button>
            </div>
            <div class="ag-edit-obs-row" style="display:none;flex-direction:column;gap:0.5rem;margin-top:0.5rem">
                <textarea class="ag-edit-obs-input" rows="2" placeholder="Observação">${escapeHtml(a.observacao || '')}</textarea>
                <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
                    <button type="button" class="text-link" data-ag-save-obs="${escapeHtml(a.id)}">Salvar</button>
                    <button type="button" class="text-link" data-ag-cancel-obs="${escapeHtml(a.id)}">Cancelar</button>
                </div>
            </div>
        </div>`;
    };

    // Liga os checkboxes de um trecho renderizado em selectMode — chamado
    // depois de injetar o HTML, tanto na seção de Atrasados quanto na do
    // mês. Muda só o Set + a própria linha/contador (nunca um render()
    // inteiro por marcação, senão cada clique redesenharia o calendário).
    const bindAgendamentoSelectCheckboxes = (container) => {
        container.querySelectorAll('[data-ag-select]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const id = String(cb.dataset.agSelect);
                if (cb.checked) selecionados.add(id); else selecionados.delete(id);
                cb.closest('.ag-select-row')?.classList.toggle('is-selected', cb.checked);
                const count = document.getElementById('ag-sel-count');
                if (count) count.textContent = `${selecionados.size} selecionado(s)`;
                const btn = document.getElementById('ag-sel-concluir');
                if (btn) btn.disabled = selecionados.size === 0;
            });
        });
    };

    // Barra fixa (contador + ações) que aparece logo abaixo dos chips de
    // filtro assim que o modo seleção liga, em vez de uma barra por seção —
    // os selecionados podem vir tanto de Atrasados quanto do mês em tela.
    const renderSelBar = () => {
        const el = document.getElementById('ag-sel-bar-container');
        if (!el) return;
        if (!selecaoAtiva) { el.innerHTML = ''; return; }
        el.innerHTML = `
            <div class="card ag-sel-bar">
                <strong id="ag-sel-count">${selecionados.size} selecionado(s)</strong>
                <div class="ag-sel-bar-actions">
                    <button type="button" class="mini-button" id="ag-sel-concluir" ${selecionados.size ? '' : 'disabled'}>✅ Concluir selecionados</button>
                    <button type="button" class="text-link" id="ag-sel-cancelar">Cancelar seleção</button>
                </div>
            </div>`;
        document.getElementById('ag-sel-concluir').addEventListener('click', concluirSelecionados);
        document.getElementById('ag-sel-cancelar').addEventListener('click', () => {
            selecaoAtiva = false;
            selecionados.clear();
            render();
        });
    };

    // Conclui em lote SEM o "deseja registrar a visita agora?" de cada um
    // (ver data-ag-done em bindAgendamentoRowActions) — pedido explícito:
    // limpar vários retornos atrasados de uma vez não deve abrir N prompts.
    async function concluirSelecionados() {
        const ids = Array.from(selecionados);
        if (!ids.length) return;
        if (!(await confirmar({ titulo: `Concluir ${ids.length} retorno(s) sem registrar visita?`, texto: 'Essa ação não pode ser desfeita.', botao: 'Concluir', perigo: false }))) return;
        const btn = document.getElementById('ag-sel-concluir');
        setSaving(true, btn, 'Concluindo...');
        let ok = 0, falhas = 0;
        for (const id of ids) {
            const r = await callAPI('updateAgendamento', { id, status: 'Concluido', user: state.currentUser }).catch(() => null);
            if (r && r.status === 'success') {
                ok++;
                const found = state.agendamentos.find((item) => String(item.id) === id);
                if (found) found.status = 'Concluido';
            } else {
                falhas++;
            }
        }
        selecionados.clear();
        selecaoAtiva = false;
        showToast(falhas ? `${ok} concluído(s), ${falhas} falharam.` : `${ok} retorno(s) concluído(s).`, !!falhas);
        render();
    }

    // Overlay avulso (não fica embutido no card) de propósito: o mesmo
    // agendamento pode estar renderizado 2x na tela ao mesmo tempo (painel
    // do dia + lista "todos os agendamentos"), e wireMultiCheckFilter usa
    // document.getElementById — um campo embutido no card duplicaria id.
    // Criado sob demanda no clique e removido ao fechar, então nunca há mais
    // de uma instância no documento.
    // Modal em 3 partes (cabeçalho fixo / corpo rolável / rodapé fixo) com
    // UMA área de rolagem só (a lista) — não usa multiCheckFilterFieldHtml/
    // wireMultiCheckFilter aqui de propósito: aquele padrão abre a lista
    // como um menu "position:absolute" flutuando por cima do card, que
    // dentro de um modal já com overflow-y:auto acabava criando DUAS barras
    // de rolagem (a do menu e a do modal) e empurrando Cancelar/Enviar pra
    // fora da área visível. Lista sempre aberta, embutida no corpo, resolve
    // isso de vez.
    const openNotificarAgendamentoModal = (a) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        const optionsHtml = notifyOptionsAg.length
            ? notifyOptionsAg.map((nome) => `
                <label class="agnotify-list-item">
                    <input type="checkbox" class="agnotify-check" value="${escapeHtml(nome)}">
                    <span>${escapeHtml(nome)}</span>
                </label>`).join('')
            : `<p class="helper-text" style="text-align:center;padding:0.5rem 0">Nenhum destinatário disponível.</p>`;
        overlay.innerHTML = `
            <div class="modal-card agnotify-modal" style="text-align:left">
                <div class="agnotify-modal-header">
                    <h3>📣 Notificar sobre este retorno</h3>
                    <p class="helper-text">${escapeHtml(a.cliente || 'Cliente')}${a.dataAgendada ? ` — ${escapeHtml(a.dataAgendada)}` : ''}</p>
                </div>
                <div class="agnotify-modal-body">
                    ${notifyOptionsAg.length ? `<input type="text" class="form-input" id="agnotify-search" placeholder="Buscar pessoa...">
                    <label class="agnotify-select-all-row"><input type="checkbox" id="agnotify-select-all"> Selecionar todos</label>` : ''}
                    <div class="agnotify-list" id="agnotify-list">${optionsHtml}</div>
                </div>
                <div class="agnotify-modal-footer form-actions full-width">
                    <button type="button" class="secondary-button" id="agnotify-cancel">Cancelar</button>
                    <button type="button" class="primary-button" id="agnotify-send">Enviar</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);

        const listEl = overlay.querySelector('#agnotify-list');
        const searchEl = overlay.querySelector('#agnotify-search');
        const selectAllEl = overlay.querySelector('#agnotify-select-all');
        const getChecks = () => Array.from(listEl.querySelectorAll('.agnotify-check'));

        searchEl?.addEventListener('input', () => {
            const q = searchEl.value.trim().toLowerCase();
            listEl.querySelectorAll('.agnotify-list-item').forEach((row) => {
                const nome = row.querySelector('.agnotify-check').value.toLowerCase();
                row.style.display = !q || nome.includes(q) ? '' : 'none';
            });
        });
        selectAllEl?.addEventListener('change', () => {
            getChecks().forEach((c) => { if (c.closest('.agnotify-list-item').style.display !== 'none') c.checked = selectAllEl.checked; });
        });

        const close = () => overlay.remove();
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
        overlay.querySelector('#agnotify-cancel').addEventListener('click', close);
        overlay.querySelector('#agnotify-send').addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            const selecionados = getChecks().filter((c) => c.checked).map((c) => c.value);
            if (!selecionados.length) { showToast('Escolha ao menos um usuário.', true); return; }
            setSaving(true, btn, 'Enviando...');
            const r = await callAPI('notifyRegistroCriado', {
                destinatarios: selecionados, tipo: 'agendamento', cliente: a.cliente, detalhe: a.dataAgendada,
                user: state.currentUser
            }).catch((err) => ({ status: 'error', message: err.message }));
            if (r && r.status === 'success') { showToast('Notificação enviada.'); close(); }
            else { showToast((r && r.message) || 'Não foi possível notificar.', true); setSaving(false, btn); }
        });
    };

    // Modal "ver texto e copiar" pro botão "Compartilhar" dos cards de
    // retorno — antes chamava navigator.share() direto, que no desktop
    // abre o painel nativo do Windows (pesado, cheio de apps tipo Teams/
    // Copilot que não fazem sentido aqui) sem deixar a pessoa nem ver o
    // texto antes. Mostra o texto pra conferir e um botão de copiar;
    // "Compartilhar" (nativo) continua disponível como atalho a mais só
    // onde o navegador suporta.
    const showCompartilharTextoModal = (titulo, texto) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card" style="text-align:left">
                <h3 style="margin-top:0">📤 ${escapeHtml(titulo)}</h3>
                <textarea readonly class="form-input" rows="7" style="resize:none;width:100%;margin-bottom:0.5rem">${escapeHtml(texto)}</textarea>
                <button type="button" class="primary-button" id="share-text-copy">📋 Copiar texto</button>
                ${navigator.share ? `<button type="button" class="secondary-button" id="share-text-native">Compartilhar</button>` : ''}
                <button type="button" class="secondary-button" id="share-text-close">Fechar</button>
            </div>`;
        document.body.appendChild(overlay);
        const close = () => overlay.remove();
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
        overlay.querySelector('#share-text-copy').addEventListener('click', () => {
            navigator.clipboard?.writeText(texto).then(() => showToast('Texto copiado.'));
        });
        overlay.querySelector('#share-text-native')?.addEventListener('click', () => {
            navigator.share({ title: titulo, text: texto }).catch(() => {});
        });
        overlay.querySelector('#share-text-close').addEventListener('click', close);
    };

    // Escopado por elemento (closest/querySelector), nunca por id global —
    // o painel do dia e a lista "todos os agendamentos" podem exibir o
    // mesmo agendamento ao mesmo tempo, e ids duplicados no documento
    // quebrariam document.getElementById (pega sempre o primeiro).
    const bindAgendamentoRowActions = (container, sourceList, opts = {}) => {
        const onMutated = opts.onMutated || (() => {});
        // Menu "⋯" de cada retorno: abre/fecha; escolher um item ou tocar
        // fora fecha.
        container.querySelectorAll('[data-ag-more]').forEach((b) => {
            const menu = b.nextElementSibling;
            b.addEventListener('click', (e) => {
                e.stopPropagation();
                const abrir = !menu.classList.contains('is-open');
                document.querySelectorAll('.ag-more-wrap .visit-agenda-menu.is-open').forEach((m) => {
                    m.classList.remove('is-open');
                    m.previousElementSibling?.setAttribute('aria-expanded', 'false');
                });
                menu.classList.toggle('is-open', abrir);
                b.setAttribute('aria-expanded', String(abrir));
            });
            menu.addEventListener('click', () => { menu.classList.remove('is-open'); b.setAttribute('aria-expanded', 'false'); }, true);
        });
        addDocumentClickListener((e) => {
            if (!e.target.closest('.ag-more-wrap')) {
                document.querySelectorAll('.ag-more-wrap .visit-agenda-menu.is-open').forEach((m) => m.classList.remove('is-open'));
            }
        });
        container.querySelectorAll('[data-ag-done]').forEach((b) => {
            b.addEventListener('click', async () => {
                setSaving(true, b, '');
                const id = b.dataset.agDone;
                const r = await callAPI('updateAgendamento', { id, status: 'Concluido', user: state.currentUser });
                if (r && r.status === 'success') {
                    const found = state.agendamentos.find((item) => String(item.id) === id);
                    if (found) found.status = 'Concluido';
                    const agData = sourceList.find((item) => String(item.id) === id);
                    b.closest('[data-agendamento-id]')?.remove();
                    onMutated();
                    // Antes ia direto pra Nova Visita, sempre — quem só queria
                    // marcar como feito (visita já registrada por outro meio,
                    // ou retorno que não virou visita) ficava preso nesse
                    // fluxo. Agora é opcional: conclui na hora, e só abre Nova
                    // Visita se a pessoa confirmar que quer registrar.
                    // Era o último retorno de hoje? Comemora o "dia completo".
                    const _hoje = formatDateForDisplay(new Date());
                    const _deHoje = (state.agendamentos || []).filter((x) => x.dataAgendada === _hoje && !/cancel/i.test(String(x.status || '')));
                    if (agData?.dataAgendada === _hoje && _deHoje.length && _deHoje.every((x) => /conclu/i.test(String(x.status || '')))) efeitoDiaCompleto(_deHoje.length);
                    if (confirm('Retorno concluído! Deseja registrar a visita agora?')) {
                        navigateTo('visit-new', { prefill: { Cliente: agData?.cliente || '', Cidade: agData?.cidade || '' } });
                    } else {
                        showToast('Retorno concluído.');
                    }
                } else {
                    showToast((r && r.message) || 'Erro ao atualizar agendamento.', true);
                    setSaving(false, b);
                }
            });
        });
        container.querySelectorAll('[data-ag-cancel]').forEach((b) => {
            b.addEventListener('click', async () => {
                if (!(await confirmar({ titulo: 'Cancelar este agendamento?', texto: 'O retorno sai da Agenda.', botao: 'Cancelar agendamento', icone: '⏹️' }))) return;
                setSaving(true, b, '');
                const id = b.dataset.agCancel;
                const r = await callAPI('updateAgendamento', { id, status: 'Cancelado', user: state.currentUser });
                if (r && r.status === 'success') {
                    const found = state.agendamentos.find((item) => String(item.id) === id);
                    if (found) found.status = 'Cancelado';
                    showToast('Agendamento cancelado.');
                    b.closest('[data-agendamento-id]')?.remove();
                    onMutated();
                } else {
                    showToast((r && r.message) || 'Erro ao cancelar agendamento.', true);
                    setSaving(false, b);
                }
            });
        });
        container.querySelectorAll('[data-ag-ics]').forEach((b) => {
            b.addEventListener('click', () => {
                const a = sourceList.find((item) => String(item.id) === b.dataset.agIcs);
                if (!a) return;
                const dt = parseDisplayDate(a.dataAgendada);
                const dateStr = dt ? dt.toISOString().slice(0, 10) : '';
                openIcsEvent({
                    title: `Retorno: ${a.cliente || ''}`,
                    description: a.observacao || 'Visita de retorno agendada pelo App de Visitas.',
                    dateStr
                });
            });
        });
        container.querySelectorAll('[data-ag-share]').forEach((b) => {
            b.addEventListener('click', async () => {
                const a = sourceList.find((item) => String(item.id) === b.dataset.agShare);
                if (!a) return;

                let texto;
                if (a.campanhaOrigemId) {
                    // Retorno gerado por prazo de campanha — reenvia o link +
                    // instrução de login, igual ao que foi mandado na hora.
                    const fd = await ensureFormData().then((r) => r.data).catch(() => null);
                    const vendedorRow = ((fd && fd.vendedores) || []).find((v) => v.nome === a.vendedor);
                    const loginNome = vendedorRow?.nomeLogin || '';
                    const n = loginNome ? `&n=${encodeURIComponent(loginNome)}` : '';
                    const link = `${window.location.origin}/?c=${a.campanhaOrigemId}${n}`;
                    const primeiroNome = String(a.vendedor || '').split(' ')[0] || '';
                    texto = [
                        `Oi ${primeiroNome}! Lembrete: ${a.cliente || ''}`,
                        a.observacao ? a.observacao : '',
                        `Prazo: ${a.dataAgendada}`,
                        loginNome
                            ? `Pra entrar, é só abrir o link e informar seu PIN (4 últimos números do seu celular) — seu login já vem preenchido.`
                            : `Pra entrar: login é seu nome (em minúsculo) e PIN são os 4 últimos números do seu celular.`,
                        link
                    ].filter(Boolean).join('\n');
                } else {
                    // Retorno normal — resumo simples, sem link nenhum.
                    texto = [
                        `📌 Retorno: ${a.cliente || ''}`,
                        a.cidade || '',
                        `Data: ${a.dataAgendada}`,
                        a.observacao ? a.observacao : ''
                    ].filter(Boolean).join('\n');
                }

                showCompartilharTextoModal(a.cliente || 'Retorno', texto);
            });
        });
        container.querySelectorAll('[data-ag-notify]').forEach((b) => {
            b.addEventListener('click', () => {
                const a = sourceList.find((item) => String(item.id) === b.dataset.agNotify);
                if (a) openNotificarAgendamentoModal(a);
            });
        });
        container.querySelectorAll('[data-ag-edit-date]').forEach((b) => {
            b.addEventListener('click', () => {
                const row = b.closest('[data-agendamento-id]');
                row.querySelector('.ag-actions-row').style.display = 'none';
                row.querySelector('.ag-edit-date-row').style.display = 'flex';
            });
        });
        container.querySelectorAll('[data-ag-cancel-date]').forEach((b) => {
            b.addEventListener('click', () => {
                const row = b.closest('[data-agendamento-id]');
                row.querySelector('.ag-edit-date-row').style.display = 'none';
                row.querySelector('.ag-actions-row').style.display = 'flex';
            });
        });
        container.querySelectorAll('[data-ag-save-date]').forEach((b) => {
            b.addEventListener('click', async () => {
                const row = b.closest('[data-agendamento-id]');
                const newDate = row.querySelector('.ag-edit-date-input')?.value;
                if (!newDate) { showToast('Informe a nova data.', true); return; }
                setSaving(true, b, 'Salvando...');
                const id = b.dataset.agSaveDate;
                const r = await callAPI('updateAgendamento', { id, dataAgendada: newDate, user: state.currentUser });
                if (r && r.status === 'success') {
                    const found = state.agendamentos.find((item) => String(item.id) === id);
                    if (found) found.dataAgendada = r.agendamento?.dataAgendada || found.dataAgendada;
                    showToast('Data do retorno atualizada.');
                    // A data pode ter mudado pra outro dia — some do painel
                    // do dia (o grid não recalcula os pontos sem recarregar
                    // a Agenda); onMutated já atualiza a lista completa.
                    row.remove();
                    onMutated();
                } else {
                    showToast((r && r.message) || 'Erro ao atualizar a data.', true);
                    setSaving(false, b);
                }
            });
        });
        container.querySelectorAll('[data-ag-edit-obs]').forEach((b) => {
            b.addEventListener('click', () => {
                const row = b.closest('[data-agendamento-id]');
                row.querySelector('.ag-actions-row').style.display = 'none';
                row.querySelector('.ag-edit-obs-row').style.display = 'flex';
                row.querySelector('.ag-edit-obs-input')?.focus();
            });
        });
        container.querySelectorAll('[data-ag-cancel-obs]').forEach((b) => {
            b.addEventListener('click', () => {
                const row = b.closest('[data-agendamento-id]');
                row.querySelector('.ag-edit-obs-row').style.display = 'none';
                row.querySelector('.ag-actions-row').style.display = 'flex';
            });
        });
        container.querySelectorAll('[data-ag-save-obs]').forEach((b) => {
            b.addEventListener('click', async () => {
                const row = b.closest('[data-agendamento-id]');
                const newObs = row.querySelector('.ag-edit-obs-input')?.value.trim() || '';
                setSaving(true, b, 'Salvando...');
                const id = b.dataset.agSaveObs;
                const r = await callAPI('updateAgendamento', { id, observacao: newObs, user: state.currentUser });
                if (r && r.status === 'success') {
                    const found = state.agendamentos.find((item) => String(item.id) === id);
                    if (found) found.observacao = r.agendamento?.observacao ?? newObs;
                    const item = sourceList.find((x) => String(x.id) === id);
                    if (item) item.observacao = r.agendamento?.observacao ?? newObs;
                    showToast('Observação atualizada.');
                    onMutated();
                    row.querySelector('.ag-edit-obs-row').style.display = 'none';
                    row.querySelector('.ag-actions-row').style.display = 'flex';
                    const metaEl = row.querySelector('.item-meta');
                    if (metaEl) {
                        metaEl.textContent = [item?.campanhaOrigemId && item?.vendedor ? `👤 ${item.vendedor}` : '', item?.cidade, item?.dataAgendada, newObs].filter(Boolean).join(' · ') || '-';
                    }
                } else {
                    showToast((r && r.message) || 'Erro ao salvar a observação.', true);
                    setSaving(false, b);
                }
            });
        });
    };

    const renderAgendamentosSection = () => {
        const sectionEl = document.getElementById('cal-agendamentos-section');
        if (!sectionEl) return;
        // Mesmo critério dos pontos/painel do dia no calendário (showRetornos/
        // agendamentosParaGrade, mais abaixo em render()) — Visitas/Propostas/
        // Funil não têm retorno agendado, então a seção some; "Campanha" é um
        // recorte de Retornos, só os gerados por prazo de campanha.
        const showRetornos = isOn('retornos') || isOn('campanha');
        if (!showRetornos) {
            sectionEl.style.display = 'none';
            sectionEl.innerHTML = '';
            return;
        }
        sectionEl.style.display = '';

        // Só os retornos do mês/ano que o calendário está mostrando — antes
        // a lista trazia TODOS os pendentes, de qualquer mês, o que não
        // batia com o mês exibido no calendário acima. viewYear/viewMonth
        // são as mesmas variáveis que o grid do calendário usa (fechamento
        // sobre o escopo de renderCalendarPage), então navegar com ←/→
        // chama render() → renderAgendamentosSection() de novo já filtrado
        // pro novo mês, sem precisar de nenhum outro fio.
        const pending = (state.agendamentos || [])
            .filter((a) => a.status === 'Pendente')
            .filter((a) => (a.campanhaOrigemId ? isOn('campanha') : isOn('retornos')))
            .filter((a) => {
                const d = parseDisplayDate(a.dataAgendada);
                return d && d.getFullYear() === viewYear && d.getMonth() === viewMonth;
            })
            .sort((a, b) => {
                const da = parseDisplayDate(a.dataAgendada);
                const db = parseDisplayDate(b.dataAgendada);
                return (da ? da.getTime() : 0) - (db ? db.getTime() : 0);
            });

        const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
        const monthLabelCap = monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1);

        if (pending.length === 0) {
            sectionEl.innerHTML = `
                <div class="visit-month-header"><h3>📌 Retornos agendados</h3></div>
                <p class="helper-text" style="text-align:center;padding:0.5rem 0">Nenhum retorno agendado para ${escapeHtml(monthLabelCap)}.</p>
            `;
            return;
        }

        // Lista do mês recolhida por padrão — tocar no dia do calendário já
        // mostra os retornos daquele dia; aqui é a visão do mês inteiro, sob
        // demanda (abre sozinha no modo "Selecionar").
        const aberta = listaMesAberta || selecaoAtiva;
        sectionEl.innerHTML = `
            <button type="button" class="ag-mes-toggle" id="ag-mes-toggle" aria-expanded="${aberta}" aria-controls="ag-mes-lista">
                <span>📌 <strong>${pending.length}</strong> retorno${pending.length === 1 ? '' : 's'} em ${escapeHtml(monthLabelCap)}</span>
                <span class="ag-mes-toggle-cta">${aberta ? 'Ocultar lista ▴' : 'Ver lista ▾'}</span>
            </button>
            ${aberta ? `
            <div class="ag-mes-lista" id="ag-mes-lista">
                <div class="ag-mes-sel-row"><span class="text-link" role="button" tabindex="0" id="ag-mes-sel-toggle">${selecaoAtiva ? 'Cancelar seleção' : '☑️ Selecionar vários'}</span></div>
                <div class="visits-list">${pending.map((a) => agendamentoCardHtml(a, { showDate: true, selectMode: selecaoAtiva })).join('')}</div>
            </div>` : ''}
        `;
        document.getElementById('ag-mes-toggle')?.addEventListener('click', () => {
            listaMesAberta = !aberta;
            if (!listaMesAberta && selecaoAtiva) { selecaoAtiva = false; selecionados.clear(); render(); return; }
            renderAgendamentosSection();
        });
        document.getElementById('ag-mes-sel-toggle')?.addEventListener('click', () => {
            selecaoAtiva = !selecaoAtiva;
            if (!selecaoAtiva) selecionados.clear();
            render();
        });
        if (!aberta) return;
        if (selecaoAtiva) {
            bindAgendamentoSelectCheckboxes(sectionEl);
        } else {
            bindAgendamentoRowActions(sectionEl, pending, { onMutated: renderAgendamentosSection });
        }
    };

    // Agenda reaberta vindo de "Voltar" num card de visita/proposta/funil
    // clicado por aqui (ver agendaReturnTo) — reabre no mesmo dia em vez de
    // sempre cair no mês atual e precisar procurar o dia nos olhos de novo.
    const viewOptions = { ...(state.calendarView || {}), ...(options || {}) };
    const openDay = viewOptions.openDay ? Number(viewOptions.openDay) : null;
    let selectedDay = openDay;
    let viewYear  = viewOptions.openYear != null ? Number(viewOptions.openYear) : new Date().getFullYear();
    let viewMonth = viewOptions.openMonth != null ? Number(viewOptions.openMonth) : new Date().getMonth();
    // 'todos' | 'visitas' | 'propostas' | 'funil' | 'retornos' — "Próximos
    // retornos" na Home já abre aqui filtrado, em vez de cair sempre em
    // "Todos" e o usuário precisar clicar no chip de novo.
    // Filtros rápidos por tipo de evento (liga/desliga, vários ao mesmo
    // tempo). options.filter pode vir no formato antigo ('todos',
    // 'retornos'...) — atalhos do Início — ou como lista (volta do detalhe).
    const CAL_KINDS = ['visitas', 'propostas', 'funil', 'retornos', 'campanha', 'manutencao', 'contratos'];
    const kindsFromFilter = (f) => {
        if (Array.isArray(f)) return f.filter((k) => CAL_KINDS.includes(k));
        if (!f || f === 'todos') return CAL_KINDS.slice();
        if (f === 'retornos') return ['retornos', 'campanha'];
        return CAL_KINDS.includes(f) ? [f] : CAL_KINDS.slice();
    };
    const shownKinds = new Set(kindsFromFilter(viewOptions.filter));
    const isOn = (k) => shownKinds.has(k);
    const filtroAtual = () => Array.from(shownKinds);
    // Legenda nasce oculta toda vez que a Agenda é aberta (ela já tem
    // muitos tipos numa lista longa) — quem quiser vê-la, clica pra abrir;
    // fica assim (aberta/fechada) enquanto navega entre meses/filtros na
    // mesma visita à tela, mas volta a nascer oculta na próxima vez.
    let legendVisible = false;
    // Mesmo padrão do legendVisible — oculto por padrão.
    // options.abrirAtrasados: card "Vencidas" do Início já abre a seção de
    // retornos atrasados de outros meses (os do mês em tela já aparecem
    // na lista do mês, marcados como "Atrasado").
    let atrasadosVisible = Boolean(options && options.abrirAtrasados);
    // Painel de filtros (Mostrar + Tipo da visita) começa aberto no desktop
    // e fechado no celular — mesmo critério do isMobile em compactFilter.js
    // — já que a lista de tipos é longa e empurra o calendário pra baixo.
    let filtrosVisible = typeof viewOptions.filtrosVisible === 'boolean'
        ? viewOptions.filtrosVisible
        : !window.matchMedia('(max-width: 640px)').matches;
    // Filtro por Tipo da Visita (Prospecção, Pedido, Close Manutenção...) —
    // só faz sentido junto do filtro "Visitas"/"Todos" (ver tipoFilterHtml);
    // persiste enquanto a pessoa navega entre meses/filtros na mesma visita
    // à tela, igual activeFilter.
    // Tipos com grafia variante (PREVENTIVA/Preventiva, CLOSE MANUTENÇÃO/
    // CLOSE-MANUTENÇÃO) viram UM botão só: a chave ignora maiúscula, acento,
    // hífen e espaços. O nome mostrado é o da lista oficial (Admin > Listas)
    // quando existe; senão, a grafia mais usada. Os registros antigos não
    // mudam — ao filtrar, entram todos os que têm a mesma chave.
    const chaveTipo = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    let activeTipoFilters = new Set(Array.isArray(viewOptions.tipoFilter) ? viewOptions.tipoFilter.map(chaveTipo).filter(Boolean) : []);
    const tipoFiltroAtual = () => Array.from(activeTipoFilters);
    const salvarEstadoAgenda = () => {
        state.calendarView = {
            openDay: selectedDay,
            openMonth: viewMonth,
            openYear: viewYear,
            filter: filtroAtual(),
            tipoFilter: tipoFiltroAtual(),
            filtrosVisible
        };
        const historyState = window.history.state;
        if (historyState?.page === 'calendar') {
            window.history.replaceState({
                ...historyState,
                options: { ...(historyState.options || {}), ...state.calendarView }
            }, '');
        }
    };
    const tiposOficiais = new Map(((fdCalendar && fdCalendar.tiposVisita) || []).map((it) => [chaveTipo(it.tipo), it.tipo]));
    const tiposDoFiltro = () => {
        const grupos = new Map();
        visits.forEach((v) => {
            const k = chaveTipo(v.tipoVisita);
            if (!k) return;
            if (!grupos.has(k)) grupos.set(k, new Map());
            const g = grupos.get(k);
            g.set(v.tipoVisita, (g.get(v.tipoVisita) || 0) + 1);
        });
        return Array.from(grupos.entries()).map(([k, variantes]) => ({
            chave: k,
            rotulo: tiposOficiais.get(k) || Array.from(variantes.entries()).sort((a, b) => b[1] - a[1])[0][0]
        })).sort((a, b) => a.rotulo.localeCompare(b.rotulo, 'pt-BR'));
    };

    const render = () => {
        salvarEstadoAgenda();
        const firstDay  = new Date(viewYear, viewMonth, 1);
        const lastDay   = new Date(viewYear, viewMonth + 1, 0);
        const startDow  = firstDay.getDay();
        const monthName = firstDay.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

        const visitsByDay      = {};
        const proposalsByDay   = {};
        const funilByDay       = {};
        const agendamentosByDay = {};

        const showVisitas   = isOn('visitas');
        const showPropostas = isOn('propostas');
        const showFunil     = isOn('funil');
        const showManut     = isOn('manutencao');
        const showRetornos  = isOn('retornos') || isOn('campanha');
        // "Campanha" = retornos gerados por prazo de campanha (ver
        // campanhas.js/createAgendamentoInterno); "Retornos" = os demais.
        const agendamentosParaGrade = agendamentos.filter((a) => (a.campanhaOrigemId ? isOn('campanha') : isOn('retornos')));
        const buscandoHistorico = garantirHistorico() || carregandoHistorico;
        const contratosByDay = {};
        if (isOn('contratos')) contratosConf.forEach((x) => {
            const d = x.lem.data;
            if (!d || d.getFullYear() !== viewYear || d.getMonth() !== viewMonth) { return; }
            (contratosByDay[d.getDate()] = contratosByDay[d.getDate()] || []).push(x);
        });
        const manutByDay = {};
        if (showManut) manutencoes.forEach((m) => {
            const d = parseDisplayDate(m.data);
            if (!d || d.getFullYear() !== viewYear || d.getMonth() !== viewMonth) { return; }
            (manutByDay[d.getDate()] = manutByDay[d.getDate()] || []).push(m);
        });

        // Retornos vencidos de OUTRO mês que não o exibido — sem isso, um
        // retorno atrasado de setembro fica invisível ao abrir a Agenda em
        // outubro (a lista "Retornos agendados" abaixo só mostra o mês em
        // tela), mesmo aparecendo como "Atrasado" na Home. Exclui o mês em
        // tela de propósito, pra não duplicar o card que já aparece lá embaixo.
        const hojeZero = new Date(); hojeZero.setHours(0, 0, 0, 0);
        const atrasadosOutroMes = showRetornos
            ? agendamentosParaGrade
                .filter((a) => {
                    const d = parseDisplayDate(a.dataAgendada);
                    if (!d || d >= hojeZero) return false;
                    return d.getFullYear() !== viewYear || d.getMonth() !== viewMonth;
                })
                .sort((a, b) => (parseDisplayDate(a.dataAgendada)?.getTime() || 0) - (parseDisplayDate(b.dataAgendada)?.getTime() || 0))
            : [];

        const visitsParaGrade = activeTipoFilters.size
            ? visits.filter((v) => activeTipoFilters.has(chaveTipo(v.tipoVisita)))
            : visits;
        if (showVisitas) visitsParaGrade.forEach((v) => {
            const d = parseDisplayDate(v.dataVisita);
            if (!d || d.getFullYear() !== viewYear || d.getMonth() !== viewMonth) { return; }
            const key = d.getDate();
            if (!visitsByDay[key]) { visitsByDay[key] = []; }
            visitsByDay[key].push(v);
        });
        if (showPropostas) proposals.forEach((p) => {
            const d = parseDisplayDate(p.data || p.atualizacao);
            if (!d || d.getFullYear() !== viewYear || d.getMonth() !== viewMonth) { return; }
            const key = d.getDate();
            if (!proposalsByDay[key]) { proposalsByDay[key] = []; }
            proposalsByDay[key].push(p);
        });
        if (showFunil) funil.forEach((f) => {
            const d = parseDisplayDate(f.data || f.atualizacao);
            if (!d || d.getFullYear() !== viewYear || d.getMonth() !== viewMonth) { return; }
            const key = d.getDate();
            if (!funilByDay[key]) { funilByDay[key] = []; }
            funilByDay[key].push(f);
        });
        if (showRetornos) agendamentosParaGrade.forEach((a) => {
            const d = parseDisplayDate(a.dataAgendada);
            if (!d || d.getFullYear() !== viewYear || d.getMonth() !== viewMonth) { return; }
            const key = d.getDate();
            if (!agendamentosByDay[key]) { agendamentosByDay[key] = []; }
            agendamentosByDay[key].push(a);
        });

        const todayStr = new Date().toDateString();
        const cells = [];
        for (let i = 0; i < startDow; i++) { cells.push(`<div class="cal-cell cal-cell-empty"></div>`); }
        for (let d = 1; d <= lastDay.getDate(); d++) {
            const dayVisits       = visitsByDay[d]       || [];
            const dayProposals    = proposalsByDay[d]    || [];
            const dayFunil        = funilByDay[d]        || [];
            const dayAgendamentos = agendamentosByDay[d] || [];
            const dayManut        = manutByDay[d]        || [];
            const dayContratos    = contratosByDay[d]    || [];
            const total = dayVisits.length + dayProposals.length + dayFunil.length + dayAgendamentos.length + dayManut.length + dayContratos.length;
            const isToday = new Date(viewYear, viewMonth, d).toDateString() === todayStr;
            const diaPassou = new Date(viewYear, viewMonth, d) < hojeZero;
            const temVencido = diaPassou && dayAgendamentos.length > 0;

            // Uma bolinha por TIPO de evento presente no dia (até 3, na
            // ordem: retorno vencido, retorno, visita, proposta, funil,
            // manutenção) + "+N" com o resto dos registros do dia.
            const marcas = [
                temVencido && { cor: VENCIDO_COLOR, nome: 'Retorno vencido', vencido: true },
                !temVencido && dayAgendamentos.length && { cor: AGENDAMENTO_COLOR, nome: 'Retorno' },
                dayContratos.length && { cor: CONTRATO_COLOR, nome: 'Confirmar contrato' },
                dayVisits.length && { cor: VISITA_COLOR, nome: 'Visita' },
                dayProposals.length && { cor: PROPOSAL_COLOR, nome: 'Proposta' },
                dayFunil.length && { cor: FUNIL_COLOR, nome: 'Funil' },
                dayManut.length && { cor: MANUT_COLOR, nome: 'Manutenção' }
            ].filter(Boolean);
            const dots = marcas.slice(0, 3).map((m) => `<span class="cal-dot cal-dot-kind${m.vencido ? ' is-vencido' : ''}" style="background:${m.cor}"></span>`).join('');
            const extra = total - Math.min(3, marcas.length);
            const more = extra > 0 ? `<span class="cal-more">+${extra}</span>` : '';
            const dataLabel = new Date(viewYear, viewMonth, d).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
            const ariaLabel = `${dataLabel}: ${total ? `${total} registro${total === 1 ? '' : 's'} (${marcas.map((m) => m.nome).join(', ')})` : 'sem registros'}`;

            cells.push(`
                <button type="button" class="cal-cell ${isToday ? 'cal-today' : ''} ${total ? 'cal-has-visits' : ''} ${temVencido ? 'cal-has-vencido' : ''}" data-day="${d}" aria-label="${escapeHtml(ariaLabel)}">
                    <span class="cal-day-num">${d}</span>
                    <div class="cal-dots">${dots}${more}</div>
                </button>`);
        }

        // Legenda fixa embaixo do calendário: uma cor por tipo de evento.
        const legendHtml = [
            ['Visita', VISITA_COLOR], ['Proposta', PROPOSAL_COLOR], ['Funil', FUNIL_COLOR],
            ['Retorno', AGENDAMENTO_COLOR], ['Retorno vencido', VENCIDO_COLOR, true], ['Manutenção', MANUT_COLOR],
            ['Confirmar contrato', CONTRATO_COLOR]
        ].map(([nome, cor, venc]) => `<span class="cal-legend-item"><span class="cal-legend-dot${venc ? ' is-vencido' : ''}" style="background:${cor}"></span>${nome}</span>`).join('');

        // Filtros rápidos (liga/desliga): escondem/mostram no calendário e
        // na lista do dia, sem mexer em dado nenhum.
        const filterOptions = [
            { key: 'visitas', label: 'Visitas', cor: VISITA_COLOR },
            { key: 'propostas', label: 'Propostas', cor: PROPOSAL_COLOR },
            { key: 'funil', label: 'Funil', cor: FUNIL_COLOR },
            { key: 'retornos', label: 'Retornos', cor: AGENDAMENTO_COLOR },
            { key: 'campanha', label: 'Campanha', cor: AGENDAMENTO_COLOR },
            { key: 'manutencao', label: 'Manutenção', cor: MANUT_COLOR },
            { key: 'contratos', label: 'Contratos', cor: CONTRATO_COLOR }
        ];
        const filterChipsHtml = filterOptions.map((opt) =>
            `<button type="button" class="cal-kind-chip${isOn(opt.key) ? ' is-on' : ''}" data-cal-kind="${opt.key}" aria-pressed="${isOn(opt.key)}" style="--kind:${opt.cor}"><span class="cal-kind-sw" aria-hidden="true">${isOn(opt.key) ? '✓' : ''}</span>${opt.label}</button>`
        ).join('');
        // Botão à parte dos chips de filtro (não é exclusivo com eles, é um
        // show/hide) — só aparece quando tem algo atrasado de outro mês pra
        // mostrar; nasce fechado toda vez que a tela abre, igual a legenda.
        const atrasadosToggleHtml = atrasadosOutroMes.length
            ? `<button type="button" class="cal-atrasados-chip${atrasadosVisible ? ' is-on' : ''}" id="cal-atrasados-toggle" aria-pressed="${atrasadosVisible}">⚠️ ${atrasadosOutroMes.length} atrasado${atrasadosOutroMes.length === 1 ? '' : 's'} de outros meses</button>`
            : '';
        // Só faz sentido junto de "Visitas"/"Todos" — com Propostas/Funil/
        // Retornos/Campanha sozinhos não tem visita nenhuma na grade pra
        // filtrar por tipo.
        // Tipo da Visita em pílulas roláveis (antes era um <select>) — só
        // aparece com "Visitas" ligado.
        const tipoPill = (valor, rotulo) => {
            const ativo = valor ? activeTipoFilters.has(valor) : activeTipoFilters.size === 0;
            return `<button type="button" class="cal-tipo-pill${ativo ? ' is-on' : ''}" data-cal-tipo="${escapeHtml(valor)}" aria-pressed="${ativo}">${escapeHtml(rotulo)}</button>`;
        };
        const tipoFilterHtml = showVisitas && types.length ? `
            <div class="cal-filtro-linha">
                <span class="cal-filtro-rotulo">Tipo da visita</span>
                <div class="cal-filtro-scroll" role="group" aria-label="Tipo da visita">${tipoPill('', 'Todos')}${tiposDoFiltro().map((t) => tipoPill(t.chave, t.rotulo)).join('')}</div>
            </div>` : '';
        const todosLigados = shownKinds.size === CAL_KINDS.length;
        const filtrosCardHtml = `
            <div class="cal-filtros">
                <div class="cal-filtros-header">
                    <button type="button" class="text-link" id="cal-filtros-toggle" aria-expanded="${filtrosVisible}">${filtrosVisible ? '▲ Recolher filtros' : '▼ Mostrar filtros'}</button>
                </div>
                ${filtrosVisible ? `
                <div class="cal-filtro-linha">
                    <span class="cal-filtro-rotulo">Mostrar${todosLigados ? '' : ` <button type="button" class="cal-filtro-reset" id="cal-kinds-all">Ver tudo</button>`}</span>
                    <div class="cal-filtro-scroll" role="group" aria-label="Mostrar no calendário">${filterChipsHtml}</div>
                </div>
                ${tipoFilterHtml}
                ${atrasadosToggleHtml ? `<div class="cal-filtro-atrasados">${atrasadosToggleHtml}</div>` : ''}` : ''}
            </div>`;

        mainContent.innerHTML = `
            <div class="page-header">
                <div class="page-header-title-group">
                    <span class="page-header-icon" style="background:${TILE_CORES.calendar}" aria-hidden="true">${NAV_ICON_SVG.calendar}</span>
                    <div><h2>Agenda</h2><p class="page-subtitle">Visitas, Propostas, Funil, Retornos, Manutenção e Contratos</p></div>
                </div>
                <button type="button" class="primary-btn" id="cal-new-agendamento">+ Agendar</button>
            </div>
            ${filtrosCardHtml}
            <div id="ag-sel-bar-container"></div>
            <div class="cal-layout">
            <div class="card cal-card">
                <div class="cal-nav">
                    <button type="button" class="mini-button" id="cal-prev">&#8592;</button>
                    <strong class="cal-month-title">${escapeHtml(monthName.charAt(0).toUpperCase() + monthName.slice(1))}</strong>
                    <button type="button" class="mini-button" id="cal-next">&#8594;</button>
                </div>
                <div class="cal-grid">
                    <div class="cal-header-cell">Dom</div>
                    <div class="cal-header-cell">Seg</div>
                    <div class="cal-header-cell">Ter</div>
                    <div class="cal-header-cell">Qua</div>
                    <div class="cal-header-cell">Qui</div>
                    <div class="cal-header-cell">Sex</div>
                    <div class="cal-header-cell">Sab</div>
                    ${cells.join('')}
                </div>
                ${buscandoHistorico ? '<p class="helper-text" style="text-align:center;margin:0.5rem 0 0">Carregando visitas desse mês…</p>' : ''}
                <div class="cal-legend cal-legend-fixa">${legendHtml}</div>
            </div>
            <div class="cal-list-scroll">
            ${atrasadosVisible && atrasadosOutroMes.length ? `
            <div class="card" id="cal-atrasados-section" style="margin-bottom:0.75rem;border-left:3px solid var(--danger)">
                <div class="visit-month-header">
                    <h3>⚠️ Retornos atrasados (outros meses)</h3>
                    <span>${atrasadosOutroMes.length} · <span class="text-link" role="button" tabindex="0" id="ag-atrasados-sel-toggle">${selecaoAtiva ? 'Cancelar seleção' : '☑️ Selecionar'}</span></span>
                </div>
                <div class="visits-list">${atrasadosOutroMes.map((a) => agendamentoCardHtml(a, { showDate: true, selectMode: selecaoAtiva })).join('')}</div>
            </div>` : ''}
            <div id="cal-day-panel"><p class="helper-text cal-day-hint">Toque num dia para ver os compromissos.</p></div>
            <div class="card" id="cal-agendamentos-section" style="margin-top:0.75rem"></div>
            </div>
            </div>
        `;

        renderAgendamentosSection();
        if (atrasadosVisible && atrasadosOutroMes.length) {
            const atrasadosSectionEl = document.getElementById('cal-atrasados-section');
            if (selecaoAtiva) {
                bindAgendamentoSelectCheckboxes(atrasadosSectionEl);
            } else {
                bindAgendamentoRowActions(atrasadosSectionEl, atrasadosOutroMes, { onMutated: render });
            }
        }
        document.getElementById('cal-atrasados-toggle')?.addEventListener('click', () => {
            atrasadosVisible = !atrasadosVisible;
            render();
        });
        document.getElementById('ag-atrasados-sel-toggle')?.addEventListener('click', () => {
            selecaoAtiva = !selecaoAtiva;
            if (!selecaoAtiva) selecionados.clear();
            render();
        });
        renderSelBar();

        document.getElementById('cal-prev').addEventListener('click', () => {
            viewMonth--;
            if (viewMonth < 0) { viewMonth = 11; viewYear--; }
            selectedDay = null;
            render();
        });
        document.getElementById('cal-next').addEventListener('click', () => {
            viewMonth++;
            if (viewMonth > 11) { viewMonth = 0; viewYear++; }
            selectedDay = null;
            render();
        });
        document.getElementById('cal-new-agendamento')?.addEventListener('click', () => {
            showCreateAgendamentoModal(() => renderCalendarPage());
        });
        document.getElementById('cal-filtros-toggle')?.addEventListener('click', () => {
            filtrosVisible = !filtrosVisible;
            render();
        });
        mainContent.querySelectorAll('[data-cal-kind]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const k = btn.dataset.calKind;
                if (shownKinds.has(k)) shownKinds.delete(k); else shownKinds.add(k);
                const diaAberto = mainContent.querySelector('[data-day].is-selected-day')?.dataset.day;
                render();
                if (diaAberto) mainContent.querySelector(`[data-day="${diaAberto}"]`)?.click();
            });
        });
        const reabrirDia = (fn) => {
            const diaAberto = mainContent.querySelector('[data-day].is-selected-day')?.dataset.day;
            fn(); render();
            if (diaAberto) mainContent.querySelector(`[data-day="${diaAberto}"]`)?.click();
        };
        mainContent.querySelectorAll('[data-cal-tipo]').forEach((btn) => {
            btn.addEventListener('click', () => reabrirDia(() => {
                const tipo = btn.dataset.calTipo;
                if (!tipo) activeTipoFilters.clear();
                else if (activeTipoFilters.has(tipo)) activeTipoFilters.delete(tipo);
                else activeTipoFilters.add(tipo);
            }));
        });
        document.getElementById('cal-kinds-all')?.addEventListener('click', () => reabrirDia(() => { CAL_KINDS.forEach((k) => shownKinds.add(k)); }));
        // Mantém a pílula ativa à vista quando a lista rola de lado.
        mainContent.querySelectorAll('.cal-tipo-pill.is-on').forEach((el) => {
            const sc = el.closest('.cal-filtro-scroll');
            if (!sc) return;
            const d = el.getBoundingClientRect().left - sc.getBoundingClientRect().left;
            if (d + el.offsetWidth > sc.clientWidth - 24) sc.scrollLeft += d - 28;
        });

        mainContent.querySelectorAll('[data-day]').forEach((btn) => {
            btn.addEventListener('pointerup', () => { btn.dataset.userClick = '1'; });
            btn.addEventListener('click', () => {
                mainContent.querySelectorAll('[data-day].is-selected-day').forEach((c) => c.classList.remove('is-selected-day'));
                btn.classList.add('is-selected-day');
                const day = Number(btn.dataset.day);
                selectedDay = day;
                salvarEstadoAgenda();
                const dayVisits       = visitsByDay[day]       || [];
                const dayProposals    = proposalsByDay[day]    || [];
                const dayFunil        = funilByDay[day]        || [];
                const dayAgendamentos = agendamentosByDay[day] || [];
                const dayManut        = manutByDay[day]        || [];
                const dayContratos    = contratosByDay[day]    || [];
                const panel = document.getElementById('cal-day-panel');
                if (!panel) { return; }
                const dateLabel = new Date(viewYear, viewMonth, day).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
                const dateLabelCap = dateLabel.charAt(0).toUpperCase() + dateLabel.slice(1);
                if (!dayVisits.length && !dayProposals.length && !dayFunil.length && !dayAgendamentos.length && !dayManut.length && !dayContratos.length) {
                    panel.innerHTML = `<div class="visit-month-header cal-day-header"><h3>${escapeHtml(dateLabelCap)}</h3></div>
                        <p class="helper-text" style="text-align:center;padding:1rem">Sem registros neste dia${shownKinds.size < CAL_KINDS.length ? ' (com os filtros atuais)' : ''}.</p>`;
                    return;
                }
                const total = dayVisits.length + dayProposals.length + dayFunil.length + dayAgendamentos.length + dayManut.length + dayContratos.length;
                const diaPassou = new Date(viewYear, viewMonth, day) < hojeZero;
                // Lista do dia agrupada por tipo de evento, cada grupo com a
                // cor da legenda. Visitas por horário.
                const grupo = (titulo, cor, n, html) => n ? `
                    <section class="cal-day-group">
                        <p class="cal-day-group-title"><span class="cal-legend-dot" style="background:${cor}" aria-hidden="true"></span>${titulo} (${n})</p>
                        <div class="visits-list">${html}</div>
                    </section>` : '';
                const visitasOrdenadas = dayVisits.slice().sort((a, b) => String(a.horario || '99:99').localeCompare(String(b.horario || '99:99')));
                panel.innerHTML = `
                    <div class="visit-month-header cal-day-header">
                        <h3>${escapeHtml(dateLabelCap)}</h3>
                        <span>${total} registro(s)</span>
                    </div>
                    ${!diaPassou && new Date(viewYear, viewMonth, day).getTime() === hojeZero.getTime() ? rotaDoDiaHtml(dayAgendamentos) : ''}
                    ${grupo(diaPassou ? 'Retornos vencidos' : 'Retornos', diaPassou ? VENCIDO_COLOR : AGENDAMENTO_COLOR, dayAgendamentos.length, dayAgendamentos.map((a) => agendamentoCardHtml(a, { showDate: diaPassou })).join(''))}
                    ${grupo('Confirmar contrato ativo', CONTRATO_COLOR, dayContratos.length, dayContratos.map(({ c, lem }) => {
                        const pz = prazoConfirmacao(lem);
                        return `
                        <div class="visit-card-wrap">
                            <button type="button" class="visit-card" data-cal-contrato="${escapeHtml(c.id)}" style="border-left:4px solid ${pz.atrasado ? VENCIDO_COLOR : CONTRATO_COLOR}">
                                <div class="visit-card-header">
                                    <strong>🔔 ${escapeHtml(tituloContrato(c))}</strong>
                                    <span class="status-tag ${pz.cls}">${escapeHtml(pz.texto)}</span>
                                </div>
                                <div class="visit-card-body">
                                    <span class="tag" style="background:${CONTRATO_COLOR}20;color:${CONTRATO_COLOR}">Contrato</span>
                                    <span>${escapeHtml(metaConfirmacao(c, { comVendedor: isAdminOrGerenteUser() }))}</span>
                                </div>
                            </button>
                            <div class="visit-card-actions"><button type="button" class="mini-button" data-cal-contrato-confirmar="${escapeHtml(c.id)}" title="Confirmar que o contrato segue ativo">✓ Confirmar</button></div>
                        </div>`;
                    }).join(''))}
                    ${grupo('Visitas', VISITA_COLOR, visitasOrdenadas.length, visitasOrdenadas.map((v) => {
                            const funilBtnHtml = (() => {
                                if (!state.canCreateProposalFunil || !v.cliente) return '';
                                const _fi = funilItemFor(v.cliente, v.potencialCliente);
                                if (!_fi) {
                                    return `<button class="visit-funil-btn" type="button" data-visit-funil="${escapeHtml(v.id)}" data-cliente="${escapeHtml(v.cliente || '')}" data-cidade="${escapeHtml(v.cidade || '')}" data-foco="${escapeHtml(v.potencialCliente || '')}" data-atuacao="${escapeHtml(v.areaAtuacao || '')}" data-vendedor="${escapeHtml(v.vendedorGerente || '')}" title="Adicionar ao Funil de Vendas" aria-label="Adicionar ao Funil de Vendas">📊</button>`;
                                }
                                const _alerta = funilEmAlerta(_fi);
                                const _st = _fi.status || _fi.Status || '';
                                return `<button class="visit-funil-btn is-in-funil${_alerta ? ' is-alert' : ''}" type="button" data-funil-id="${escapeHtml(String(_fi.id || _fi.Id || ''))}" title="No Funil${_st ? ' (' + _st + ')' : ''} — abrir" aria-label="Cliente já está no Funil de Vendas">${_alerta ? '⚠️' : '✅'}</button>`;
                            })();
                            const sinalizarBtnHtml = state.canCreateProposalFunil
                                ? `<button class="visit-sinalizar-btn${v.sinalizadaVinculo ? ' is-flagged' : ''}" type="button" data-sinalizar-id="${escapeHtml(v.id)}" title="${v.sinalizadaVinculo ? 'Sinalizado — fica no Início até você desmarcar' : 'Sinalizar cliente pra não esquecer (ex.: falar com o vendedor, alimentar o Funil)'}" aria-label="Sinalizar cliente">🚩</button>`
                                : '';
                            const obsBtnHtml = obsButtonHtml(v);
                            return `
                        <div class="visit-card-wrap">
                            <button type="button" class="visit-card" data-visit-id="${escapeHtml(v.id)}" style="border-left:4px solid ${typeColorMap[v.tipoVisita] || '#3b82f6'}">
                                <div class="visit-card-header">
                                    <strong><span class="ag-card-icon" style="color:${typeColorMap[v.tipoVisita] || '#3b82f6'}" aria-hidden="true">${visitTypeIconSvg(v.tipoVisita)}</span> ${escapeHtml(v.cliente || '-')}</strong>
                                    <span class="visit-date">${escapeHtml(v.horario || '')}</span>
                                </div>
                                <div class="visit-card-body">
                                    <span class="tag" style="background:${typeColorMap[v.tipoVisita] || '#3b82f6'}20;color:${typeColorMap[v.tipoVisita] || '#2563eb'}">${escapeHtml(v.tipoVisita || 'Visita')}</span>
                                    <span>${escapeHtml(v.cidade || '-')}</span>
                                    ${isAdminOrGerenteUser() && v.vendedorGerente ? `<span>· ${escapeHtml(v.vendedorGerente)}</span>` : ''}
                                </div>
                            </button>
                            ${funilBtnHtml || sinalizarBtnHtml || obsBtnHtml ? `<div class="visit-card-actions">${funilBtnHtml}${sinalizarBtnHtml}${obsBtnHtml}</div>` : ''}
                        </div>`;
                        }).join(''))}
                    ${grupo('Propostas', PROPOSAL_COLOR, dayProposals.length, dayProposals.map((p) => `
                        <button type="button" class="visit-card" data-proposal-id="${escapeHtml(p.id)}" style="border-left:4px solid ${PROPOSAL_COLOR}">
                            <div class="visit-card-header">
                                <strong><span aria-hidden="true">${proposalStatusIcon(p.status)}</span> ${escapeHtml(p.cliente || '-')}</strong>
                                <span class="visit-date">${escapeHtml(p.data || '-')}</span>
                            </div>
                            <div class="visit-card-body">
                                <span class="tag" style="background:${PROPOSAL_COLOR}20;color:${PROPOSAL_COLOR}">Proposta</span>
                                ${p.foco ? `<span>${escapeHtml(p.foco)}</span>` : ''}
                                <span class="status-pill">${escapeHtml(p.status || '-')}</span>
                                ${p.cidade ? `<span>· ${escapeHtml(p.cidade)}</span>` : ''}
                                ${isAdminOrGerenteUser() && p.vendedor ? `<span>· ${escapeHtml(p.vendedor)}</span>` : ''}
                            </div>
                        </button>`).join(''))}
                    ${grupo('Funil', FUNIL_COLOR, dayFunil.length, dayFunil.map((f) => `
                        <button type="button" class="visit-card" data-funil-id="${escapeHtml(f.id)}" style="border-left:4px solid ${FUNIL_COLOR}">
                            <div class="visit-card-header">
                                <strong><span aria-hidden="true">${funilStatusIcon(f.status)}</span> ${escapeHtml(f.cliente || '-')}</strong>
                                <span class="visit-date">${escapeHtml(f.data || '-')}</span>
                            </div>
                            <div class="visit-card-body">
                                <span class="tag" style="background:${FUNIL_COLOR}20;color:#16a34a">Funil</span>
                                ${f.foco ? `<span>${escapeHtml(f.foco)}</span>` : ''}
                                <span class="status-pill">${escapeHtml(f.status || '-')}</span>
                                ${f.cidade ? `<span>· ${escapeHtml(f.cidade)}</span>` : ''}
                                ${isAdminOrGerenteUser() && f.vendedor ? `<span>· ${escapeHtml(f.vendedor)}</span>` : ''}
                            </div>
                        </button>`).join(''))}
                    ${grupo('Manutenção', MANUT_COLOR, dayManut.length, dayManut.map((m) => `
                        <button type="button" class="visit-card" data-manut-rota="${escapeHtml(m._rota)}" data-manut-id="${escapeHtml(m.id)}" style="border-left:4px solid ${MANUT_COLOR}">
                            <div class="visit-card-header">
                                <strong>${escapeHtml(m.cliente || '-')}</strong>
                                <span class="visit-date">${escapeHtml(m.data || '')}</span>
                            </div>
                            <div class="visit-card-body">
                                <span class="tag" style="background:${MANUT_COLOR}20;color:#c2410c">${escapeHtml(manutTipoLabel(m))}</span>
                                ${m.cidade ? `<span>${escapeHtml(m.cidade)}</span>` : ''}
                                ${m.tecnico ? `<span>· ${escapeHtml(m.tecnico)}</span>` : ''}
                            </div>
                        </button>`).join(''))}
                `;
                panel.querySelectorAll('[data-manut-id]').forEach((b) => {
                    b.addEventListener('click', () => navigateTo(b.dataset.manutRota, { id: b.dataset.manutId }));
                });
                panel.querySelectorAll('[data-cal-contrato]').forEach((b) => {
                    b.addEventListener('click', () => { salvarEstadoAgenda(); navigateTo('contrato-detail', { id: b.dataset.calContrato }); });
                });
                panel.querySelectorAll('[data-cal-contrato-confirmar]').forEach((b) => {
                    b.addEventListener('click', async (e) => {
                        e.stopPropagation();
                        if (!(await confirmarContratoAtivo(b.dataset.calContratoConfirmar, b))) return;
                        contratosConf = contratosComConfirmacao(contratosEmCache());
                        if (state.currentPage !== 'calendar') return;
                        render();
                        mainContent.querySelector(`[data-day="${day}"]`)?.click();
                    });
                });
                if (window.matchMedia('(max-width: 1099px)').matches && btn.dataset.userClick === '1') {
                    panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
                }
                btn.dataset.userClick = '';
                // Guarda o dia selecionado pra "Voltar" no detalhe (visita/
                // proposta/funil) reabrir a Agenda aqui de novo, em vez de
                // cair sempre na lista/mês atual (ver renderVisitDetailPage,
                // proposals.js e funil.js).
                const setAgendaReturn = () => {
                    salvarEstadoAgenda();
                    state.agendaReturnTo = {
                        day, month: viewMonth, year: viewYear, filter: filtroAtual(),
                        tipoFilter: tipoFiltroAtual(), filtrosVisible
                    };
                };
                panel.querySelectorAll('[data-visit-id]').forEach((b) => {
                    b.addEventListener('click', () => { setAgendaReturn(); navigateTo('visit-detail', { id: b.dataset.visitId }); });
                });
                panel.querySelectorAll('[data-proposal-id]').forEach((b) => {
                    b.addEventListener('click', () => { setAgendaReturn(); navigateTo('proposal-detail', { id: b.dataset.proposalId }); });
                });
                panel.querySelectorAll('[data-funil-id]').forEach((b) => {
                    b.addEventListener('click', () => { setAgendaReturn(); navigateTo('funil-detail', { id: b.dataset.funilId }); });
                });
                panel.querySelectorAll('[data-visit-funil]').forEach((btn) => {
                    btn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        state.funilPrefill = { cliente: btn.dataset.cliente || '', cidade: btn.dataset.cidade || '', foco: btn.dataset.foco || '', atuacao: btn.dataset.atuacao || '', vendedor: btn.dataset.vendedor || '' };
                        salvarEstadoAgenda();
                        state.funilCreateReturnTo = { page: 'calendar', options: {
                            openDay: day, openMonth: viewMonth, openYear: viewYear,
                            filter: filtroAtual(), tipoFilter: tipoFiltroAtual(), filtrosVisible
                        } };
                        navigateTo('funil-new');
                    });
                });
                wireObsButtons(panel, dayVisits);
                panel.querySelectorAll('[data-sinalizar-id]').forEach((btn) => {
                    btn.addEventListener('click', async (e) => {
                        e.stopPropagation();
                        if (btn.disabled) return;
                        const id = btn.dataset.sinalizarId;
                        const ligar = !btn.classList.contains('is-flagged');
                        btn.disabled = true;
                        const result = await callAPI('toggleSinalizarVisita', { id, sinalizada: ligar, user: state.currentUser }).catch((err) => ({ status: 'error', message: err.message }));
                        btn.disabled = false;
                        if (!result || result.status !== 'success') {
                            showToast((result && result.message) || 'Não foi possível atualizar a sinalização.', true);
                            return;
                        }
                        const sinalizadaVinculo = result.sinalizadaVinculo || '';
                        const raw = (state.visits || []).find((x) => String(x.ID || x.id) === String(id));
                        if (raw) { raw.SinalizadaVinculo = sinalizadaVinculo; saveCache('visits', state.visits); }
                        const dv = (dayVisits || []).find((x) => String(x.id) === String(id));
                        if (dv) dv.sinalizadaVinculo = sinalizadaVinculo;
                        btn.classList.toggle('is-flagged', !!sinalizadaVinculo);
                        btn.title = sinalizadaVinculo ? 'Sinalizado — fica no Início até você desmarcar' : 'Sinalizar cliente pra não esquecer (ex.: falar com o vendedor, alimentar o Funil)';
                        showToast(sinalizadaVinculo ? 'Cliente sinalizado — aparece no Início pra você não esquecer.' : 'Sinalização removida.');
                    });
                });
                bindAgendamentoRowActions(panel, dayAgendamentos, { onMutated: renderAgendamentosSection });
            });
        });

        if (openDay) {
            mainContent.querySelector(`[data-day="${openDay}"]`)?.click();
        } else {
            const todayNum = new Date().getDate();
            if (viewYear === new Date().getFullYear() && viewMonth === new Date().getMonth()) {
                mainContent.querySelector(`[data-day="${todayNum}"]`)?.click();
            }
        }
    };

    render();
    carregarManutencoes().then(() => {
        if (!manutencoes.length || state.currentPage !== 'calendar') return;
        const diaAberto = mainContent.querySelector('[data-day].is-selected-day')?.dataset.day;
        render();
        if (diaAberto) mainContent.querySelector(`[data-day="${diaAberto}"]`)?.click();
    });
    buscarContratos({ seMaisVelhoQue: 60000 }).then((lista) => {
        if (!lista || state.currentPage !== 'calendar') return;
        const novos = contratosComConfirmacao(lista);
        if (!novos.length && !contratosConf.length) return;
        contratosConf = novos;
        const diaAberto = mainContent.querySelector('[data-day].is-selected-day')?.dataset.day;
        render();
        if (diaAberto) mainContent.querySelector(`[data-day="${diaAberto}"]`)?.click();
    });
}


// opcoes.prospeccaoInicial: 'Sim' ou 'Nao' abre a Nova Visita já com essa
// resposta marcada (botões "Nova prospecção" / "Registrar visita" do
// Início). Sem ele, segue como sempre: nenhuma opção marcada até o usuário
// escolher.

// Janela do próprio app pra "sair sem salvar?" do formulário de Visita — o
// confirm() nativo pode não aparecer em app instalado/navegador embutido
// (ver state.confirmDiscard em navigateTo). Resolve true = descartar e sair.
function confirmDiscardVisitForm() {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="discard-visit-title" style="max-width:360px;text-align:left">
                <h3 id="discard-visit-title" style="margin-top:0">Sair sem salvar?</h3>
                <p class="helper-text" style="text-align:left">Você preencheu dados nesta visita. Se sair agora, o que não foi salvo será descartado.</p>
                <div class="form-actions full-width">
                    <button type="button" class="secondary-button" id="discard-visit-stay">Continuar editando</button>
                    <button type="button" class="primary-button" id="discard-visit-leave">Descartar e sair</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const done = (value) => { overlay.remove(); document.removeEventListener('keydown', onKey); resolve(value); };
        const onKey = (e) => { if (e.key === 'Escape') done(false); };
        document.addEventListener('keydown', onKey);
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(false); });
        overlay.querySelector('#discard-visit-stay').addEventListener('click', () => done(false));
        overlay.querySelector('#discard-visit-leave').addEventListener('click', () => done(true));
        overlay.querySelector('#discard-visit-stay').focus();
    });
}
export async function renderVisitFormPage(visit = null, radarClienteId = null, routeContext = null, opcoes = {}) {
    const _navOk = navegacaoAtiva();
    ensureStyles('visits');
    const mainContent = document.getElementById('main-content');
    const isEdit = Boolean(visit && (visit.ID || visit.id));
    const normalizedVisit = visit ? normalizeVisit(visit) : null;

    if (!state.formData) {
        mainContent.innerHTML = `
            <div class="page-header compact-header">
                <button type="button" class="mini-button" id="back-to-visits-overlay">Voltar</button>
                <h2>${isEdit ? 'Editar Visita' : 'Nova Visita'}</h2>
            </div>
            <div class="card form-card" style="position:relative;min-height:200px;">
                <div class="form-loading-overlay">
                    <div class="form-loading-spinner"></div>
                    <span>Carregando formulario...</span>
                </div>
            </div>
        `;
        document.getElementById('back-to-visits-overlay')?.addEventListener('click', () => navigateTo('visits'));
    }

    const formDataResult = await ensureFormData();
    if (!_navOk()) return;
    if (formDataResult.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(formDataResult.message || 'Nao foi possivel carregar o formulario.')}</p>`;
        return;
    }

    const formData = state.formData;
    const now = new Date();
    // Nova Visita "pura" (sem prefill): nenhuma opção de Prospecção vem
    // marcada — o resto do formulário só aparece depois que o usuário
    // escolher Sim/Não.
    const currentProspection = normalizedVisit ? normalizedVisit.prospeccao : '';
    const prospeccaoPendente = !normalizedVisit;
    const currentClient = normalizedVisit ? normalizedVisit.cliente : '';
    // Um prefill parcial (ex.: "Agendar prospecção" do Radar, ou Agendamento
    // concluído virando Visita) só traz Cliente/Cidade — normalizedVisit fica
    // "verdadeiro" mas sem Data/Horário. Sem esse fallback, os campos vinham
    // em branco em vez de cair no padrão "agora" que uma Nova Visita comum já tem.
    // routeContext (ver botão "Salvar e adicionar outra") só carrega
    // data/horário/veículo — os campos que tendem a repetir entre paradas
    // de um mesmo trajeto — nunca Cliente/Observação/etc, e não conta como
    // prefill pra prospeccaoPendente (continua perguntando por cliente).
    const currentDataVisita = (normalizedVisit && normalizedVisit.dataVisita) || (routeContext && routeContext.dataVisita) || formatDateForDisplay(now);
    const currentDataVisitaInput = (normalizedVisit && normalizedVisit.dataVisitaInput)
        || (normalizedVisit && normalizedVisit.dataVisita ? formatInputDateFromDisplay(normalizedVisit.dataVisita) : null)
        || (routeContext && routeContext.dataVisitaInput) || formatDateForInput(now);
    const currentHorario = (normalizedVisit && normalizedVisit.horario) || (routeContext && routeContext.horario) || formatTimeForInput(now);
    // Admin pode reatribuir/corrigir o Vendedor/Gerente de uma visita (ex.:
    // editar visita de outro vendedor sem sobrescrever o dono original).
    // Outros perfis continuam travados no próprio nome, como sempre foi.
    const isAdminUser = String(state.currentUser.profile || '').trim().toLowerCase() === 'admin';
    // Nova Visita: escolher até 3 tipos (cria 1 visita por tipo) só quando o
    // admin liga o toggle em Configurações. Desligado (padrão) = 1 tipo.
    const allowMultiTipo = !isEdit && formData.multiTipoVisita === true;
    const currentVendedorGerente = isAdminUser
        ? (normalizedVisit ? normalizedVisit.vendedorGerente : state.currentUser.name) || ''
        : (state.currentUser.name || '');

    // "Duplicar" (e prefills do Radar/Agendamento concluído) chegam como um
    // objeto sem ID: não é edição, mas também não pode restaurar rascunho
    // por cima do que o usuário pediu pra repetir.
    const hasPrefill = !isEdit && Boolean(visit);
    const visitDraftKey = 'apv_draft_visit_' + (state.currentUser && state.currentUser.email || '');
    const VISIT_DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
    const visitDraft = (!isEdit && !hasPrefill) ? (() => {
        try {
            const raw = JSON.parse(localStorage.getItem(visitDraftKey) || 'null');
            if (raw && raw.savedAt && (Date.now() - raw.savedAt) < VISIT_DRAFT_MAX_AGE_MS && raw.fields) {
                const f = raw.fields;
                // Botão do Início que já diz o modo ("Registrar visita" = Não,
                // "Nova prospecção" = Sim): rascunho do outro modo não é
                // restaurado por cima (fica guardado; volta pelo outro botão).
                const modoPedido = opcoes && opcoes.prospeccaoInicial;
                if (modoPedido && f.prospeccao && f.prospeccao !== modoPedido) return null;
                if (f.cliente || f.observacao || f.contato || (Array.isArray(f.tiposVisita) && f.tiposVisita.length)) {
                    return raw;
                }
            }
        } catch (e) {}
        return null;
    })() : null;

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-to-visits">Voltar</button>
            <h2>${isEdit ? 'Editar Visita' : 'Nova Visita'}</h2>
        </div>
        <form id="visit-form" class="card form-card form-layout visit-form-layout${prospeccaoPendente ? ' prospeccao-pendente' : ''}">
            <input type="hidden" id="visit-id" value="${escapeHtml(normalizedVisit ? normalizedVisit.id : '')}">
            <p class="field-helper-text visit-required-legend full-width">Campos com <span class="req-mark" aria-hidden="true">*</span> são obrigatórios.</p>
            <div class="form-group full-width" id="prospeccao-field">
                <label>Prospecção <span class="req-mark" aria-hidden="true">*</span></label>
                <p class="field-helper-text">Marque "Sim" apenas para cliente ainda sem cadastro no sistema.</p>
                <div class="radio-group" id="prospeccao-group">
                    <label class="radio-pill">
                        <input type="radio" name="prospeccao" value="Sim" ${currentProspection === 'Sim' ? 'checked' : ''}>
                        <span>Sim</span>
                    </label>
                    <label class="radio-pill">
                        <input type="radio" name="prospeccao" value="Nao" ${currentProspection === 'Nao' ? 'checked' : ''}>
                        <span>Não</span>
                    </label>
                </div>
            </div>

            <div class="form-group client-select-group">
                <label for="cliente-existente">Cliente cadastrado <span class="req-mark" aria-hidden="true">*</span></label>
                <div class="searchable-select">
                    <input
                        type="text"
                        id="cliente-existente"
                        placeholder="Pesquise um cliente"
                        value="${escapeHtml(currentProspection === 'Nao' ? currentClient : '')}"
                        autocomplete="off"
                    >
                    <div class="searchable-select-menu" id="cliente-existente-menu"></div>
                </div>
            </div>

            <div class="form-group ${isAdminUser ? '' : 'readonly-group is-locked'}">
                <label for="vendedor-gerente">Vendedor / Gerente${isAdminUser ? ' (Admin pode registrar por outro)' : ' <span class="lock-mark" aria-hidden="true">🔒</span>'}</label>
                ${isAdminUser ? `
                <div class="searchable-select">
                    <input type="text" id="vendedor-gerente" value="${escapeHtml(currentVendedorGerente)}" placeholder="Escolha o vendedor ou gerente" autocomplete="off">
                    <div class="searchable-select-menu" id="vendedor-gerente-menu"></div>
                </div>` : `
                <input type="text" id="vendedor-gerente" value="${escapeHtml(currentVendedorGerente)}" readonly aria-describedby="vendedor-lock-hint">
                <p class="field-helper-text" id="vendedor-lock-hint">Preenchido com o seu usuário. Só o admin pode alterar.</p>`}
            </div>
            <div class="form-row-pair full-width">
                <div class="form-group">
                    <label for="data-visita">Data da Visita <span class="req-mark" aria-hidden="true">*</span></label>
                    <div class="date-input-group">
                        <input type="text" id="data-visita" value="${escapeHtml(currentDataVisita)}" placeholder="dd/mm/aaaa" inputmode="numeric" maxlength="10" required>
                        <button type="button" class="date-picker-button" id="open-date-picker" aria-label="Abrir calendario">📅</button>
                        <div class="picker-menu" id="data-visita-menu">
                            <input type="date" id="data-visita-picker" class="picker-native-input" value="${escapeHtml(currentDataVisitaInput)}">
                        </div>
                    </div>
                </div>
                <div class="form-group">
                    <label for="horario">Horário <span class="req-mark" aria-hidden="true">*</span></label>
                    <div class="date-input-group">
                        <input type="text" id="horario" value="${escapeHtml(currentHorario)}" placeholder="hh:mm" inputmode="numeric" maxlength="5" required>
                        <button type="button" class="date-picker-button" id="open-time-picker" aria-label="Abrir horario">🕒</button>
                        <div class="picker-menu" id="horario-menu">
                            <input type="time" id="horario-picker" class="picker-native-input" value="${escapeHtml(currentHorario)}">
                        </div>
                    </div>
                </div>
            </div>
            <div class="form-row-pair full-width">
                <div class="form-group" id="cliente-group">
                    <label for="cliente">Cliente <span class="req-mark" aria-hidden="true">*</span></label>
                    <input type="text" id="cliente" value="${escapeHtml(currentClient)}" required>
                </div>
                <div class="form-group">
                    <label for="contato">Contato</label>
                    <input type="text" id="contato" value="${escapeHtml(normalizedVisit ? normalizedVisit.contato : '')}">
                </div>
            </div>
            <div class="form-group">
                <label for="cidade">Cidade <span class="req-mark" aria-hidden="true">*</span></label>
                <div class="searchable-select">
                    <input type="text" id="cidade" value="${escapeHtml(normalizedVisit ? normalizedVisit.cidade : '')}" placeholder="Pesquise a cidade" required autocomplete="off" aria-describedby="cidade-origem">
                    <div class="searchable-select-menu" id="cidade-menu"></div>
                </div>
                <p class="field-helper-text from-cadastro-hint" id="cidade-origem" hidden></p>
            </div>
            <div class="form-group">
                <label for="area-atuacao">Área de Atuação <span class="req-mark" aria-hidden="true">*</span></label>
                <div class="searchable-select">
                    <input type="text" id="area-atuacao" value="${escapeHtml(normalizedVisit ? normalizedVisit.areaAtuacao : '')}" placeholder="Pesquise a área" required autocomplete="off" aria-describedby="area-origem">
                    <div class="searchable-select-menu" id="area-atuacao-menu"></div>
                </div>
                <p class="field-helper-text from-cadastro-hint" id="area-origem" hidden></p>
            </div>
            <div class="form-group potential-field-group">
                <label for="potencial-cliente">Marca/linha de interesse <span class="req-mark" aria-hidden="true">*</span></label>
                <div class="searchable-select">
                    <input type="text" id="potencial-cliente" value="${escapeHtml(normalizedVisit ? normalizedVisit.potencialCliente : '')}" placeholder="Pesquise a marca/linha" autocomplete="off">
                    <div class="searchable-select-menu" id="potencial-cliente-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="tipo-visita">Tipo da Visita${allowMultiTipo ? ' (até 3)' : ''} <span class="req-mark" aria-hidden="true">*</span></label>
                <div class="searchable-select${allowMultiTipo ? ' multi-select' : ''}">
                    <input type="text" id="tipo-visita" value="${escapeHtml(isEdit && normalizedVisit ? normalizedVisit.tipoVisita : '')}" placeholder="${allowMultiTipo ? 'Pesquise e selecione até 3 tipos' : 'Pesquise o tipo da visita'}" ${allowMultiTipo ? '' : 'required'} autocomplete="off">
                    <div class="searchable-select-menu" id="tipo-visita-menu"></div>
                </div>
                ${allowMultiTipo ? '<div class="selected-types" id="selected-visit-types"></div>' : ''}
                ${allowMultiTipo ? '<p class="field-helper-text">Cada tipo selecionado cria uma visita separada com os mesmos dados.</p>' : ''}
            </div>
            <div class="form-group full-width">
                <label>Qual o Veículo?</label>
                <div class="radio-group" id="veiculo-group">
                    ${renderVehicleOptions((normalizedVisit && normalizedVisit.veiculo) || (routeContext && routeContext.veiculo) || (!isEdit && ['Particular', 'Empresa'].includes(lerPreferencia('veiculo')) ? lerPreferencia('veiculo') : '') || 'Particular')}
                </div>
            </div>
            <div class="form-group full-width">
                <div class="obs-label-row">
                    <label for="observacao">Observação</label>
                    <button type="button" id="obs-dictate-btn" class="obs-dictate-btn obs-dictate-big" style="display:none" aria-label="Ditar observação por voz">🎤 Ditar</button>
                </div>
                <textarea id="observacao" rows="4" maxlength="1000" placeholder="Digite ou toque em 🎤 Ditar para falar os detalhes da visita">${escapeHtml(normalizedVisit ? normalizedVisit.observacao : '')}</textarea>
                <div class="obs-char-counter" id="obs-char-counter">0/500</div>
            </div>
            ${state.canFotosVisita ? `
            <div class="form-group full-width" id="visit-fotos-field">
                <label>Fotos <span class="field-helper-text" style="display:inline">(opcional, até ${MAX_FOTOS_VISITA})</span></label>
                <div id="visit-fotos-grid" class="vf-fotos-grid"></div>
                <div class="vf-foto-actions" id="visit-foto-actions">
                    <label class="mini-button vf-foto-add" for="visit-foto-camera">📷 Câmera</label>
                    <label class="mini-button vf-foto-add" for="visit-foto-galeria">🖼️ Galeria</label>
                </div>
                <input type="file" id="visit-foto-camera" accept="image/*" capture="environment" hidden>
                <input type="file" id="visit-foto-galeria" accept="image/*" multiple hidden>
                <p class="field-helper-text" id="visit-foto-hint">Sem sinal, a foto fica guardada no celular e sobe junto com a visita.</p>
            </div>` : ''}
            ${!isEdit ? `
            <div class="form-group full-width">
                <label for="visit-notificar-usuario">Notificar usuário(s) sobre esta visita <span class="field-helper-text" style="display:inline">(opcional)</span></label>
                <div class="searchable-select multi-select">
                    <input type="text" id="visit-notificar-usuario" placeholder="Busque e selecione um ou mais" autocomplete="off">
                    <div class="searchable-select-menu" id="visit-notificar-usuario-menu"></div>
                </div>
                <div class="selected-types" id="visit-notificar-usuario-selected"></div>
            </div>` : ''}
            ${state.canLancarDespesas ? `
            <div class="form-group full-width">
                <label>Teve Despesas?</label>
                <div class="radio-group" id="despesas-group">
                    <label class="radio-pill">
                        <input type="radio" name="teveDespesas" value="Sim" ${normalizedVisit && normalizedVisit.teveDespesas === 'Sim' ? 'checked' : ''}>
                        <span>Sim</span>
                    </label>
                    <label class="radio-pill">
                        <input type="radio" name="teveDespesas" value="Nao" ${!normalizedVisit || normalizedVisit.teveDespesas !== 'Sim' ? 'checked' : ''}>
                        <span>Não</span>
                    </label>
                </div>
                <p class="field-helper-text">Se forem várias visitas no mesmo dia, lance a despesa em apenas uma delas.</p>
                <div class="form-group" id="valor-despesas-group" style="margin-top:0.5rem;${normalizedVisit && normalizedVisit.teveDespesas === 'Sim' ? '' : 'display:none'}">
                    <label for="valor-despesas">Valor R$ <span class="req-mark" aria-hidden="true">*</span></label>
                    <input type="text" id="valor-despesas" value="${escapeHtml(normalizedVisit ? normalizedVisit.valorDespesas : '')}" placeholder="0,00" inputmode="decimal">
                </div>
            </div>` : ''}
            <div class="form-actions full-width visit-form-actions">
                <button type="button" class="secondary-button" id="cancel-visit">Cancelar</button>
                ${isEdit
                    ? `<button type="submit" id="save-visit">Salvar Alterações</button>`
                    : `<button type="submit" id="save-visit-again" class="secondary-button">Salvar e adicionar outra</button>
                       <button type="submit" id="save-visit">Salvar e sair</button>`}
            </div>
        </form>
    `;

    // Em modo edição, "Voltar"/"Cancelar" retornam pro detalhe no lugar (sem
    // navegar) — igual ao "Editar" fez pra chegar aqui. Em modo criação não
    // existe detalhe pra voltar, então navega normalmente pra lista.
    const exitVisitEdit = async () => {
        if (state.formDirty && !(await confirmDiscardVisitForm())) return;
        state.formDirty = false;
        state.inPlaceEditActive = false;
        clearDocumentClickListeners();
        renderVisitDetailPage(normalizedVisit.id);
    };
    document.getElementById('back-to-visits').addEventListener('click', () => { if (isEdit) exitVisitEdit(); else navigateTo('visits'); });
    document.getElementById('cancel-visit').addEventListener('click', () => { if (isEdit) exitVisitEdit(); else navigateTo('visits'); });

    // Sem fallback pra 'Sim': enquanto Prospecção não foi respondida, isso
    // fazia o syncProspectionMode() inicial (chamado incondicionalmente,
    // logo abaixo) tratar como "Sim" e mostrar "Potencial do Cliente" via
    // style inline — que vence a regra CSS que esconde o resto do form
    // (.prospeccao-pendente) por ser mais específica.
    const prospeccaoSelect = { get value() { return document.querySelector('input[name="prospeccao"]:checked')?.value || ''; } };
    const clienteSelect = document.getElementById('cliente-existente');
    const clienteInput = document.getElementById('cliente');
    const contatoInput = document.getElementById('contato');
    const dataVisitaInput = document.getElementById('data-visita');
    const dataVisitaPicker = document.getElementById('data-visita-picker');
    const openDatePickerButton = document.getElementById('open-date-picker');
    const dataVisitaMenu = document.getElementById('data-visita-menu');
    const horarioInput = document.getElementById('horario');
    const horarioPicker = document.getElementById('horario-picker');
    const openTimePickerButton = document.getElementById('open-time-picker');
    const horarioMenu = document.getElementById('horario-menu');
    const cidadeSelect = document.getElementById('cidade');
    const areaSelect = document.getElementById('area-atuacao');
    const potencialSelect = document.getElementById('potencial-cliente');
    const tipoVisitaInput = document.getElementById('tipo-visita');
    const potentialFieldGroup = document.querySelector('.potential-field-group');
    const selectedTypesContainer = document.getElementById('selected-visit-types');
    // Edição usa o tipo único já gravado (o multi-select fica desligado).
    // Na criação, pré-seleciona os tipos vindos de um "Duplicar" ou de um
    // rascunho restaurado — descartando o que não exista mais na lista.
    // Fica seedado ANTES do initializeSearchableInput abaixo, que já
    // renderiza os chips a partir deste array na inicialização.
    let selectedNotifyUsuarios = [];
    let selectedVisitTypes = [];
    if (isEdit && normalizedVisit && normalizedVisit.tipoVisita) {
        selectedVisitTypes = [normalizedVisit.tipoVisita];
    } else {
        const availableTipos = new Set((formData.tiposVisita || []).map((item) => item.tipo));
        const rawTipos = (normalizedVisit && normalizedVisit.tipoVisita)
            ? String(normalizedVisit.tipoVisita).split(',').map((t) => t.trim())
            : (visitDraft && Array.isArray(visitDraft.fields.tiposVisita) ? visitDraft.fields.tiposVisita : []);
        selectedVisitTypes = rawTipos.filter((t) => t && availableTipos.has(t)).slice(0, allowMultiTipo ? 3 : 1);
    }

    // Atalhos: clientes das últimas visitas do usuário e os tipos que ele
    // mais usa aparecem primeiro na lista — nenhuma opção some.
    const clienteItems = formData.clientes.map((client) => clienteSearchItem(client));
    initializeSearchableInput({
        input: clienteSelect,
        menu: document.getElementById('cliente-existente-menu'),
        items: clienteItems,
        pinned: clientesRecentes(clienteItems.map((it) => it.value), 5),
        pinnedLabel: 'Recentes',
        onSelect: (value) => fillClientData(value)
    });
    initializeSearchableInput({
        input: cidadeSelect,
        menu: document.getElementById('cidade-menu'),
        items: formData.cidades, allowFreeText: true
    });
    initializeSearchableInput({
        input: areaSelect,
        menu: document.getElementById('area-atuacao-menu'),
        items: formData.areasAtuacao, allowFreeText: true
    });
    initializeSearchableInput({
        input: potencialSelect,
        menu: document.getElementById('potencial-cliente-menu'),
        items: formData.potenciaisCliente, allowFreeText: true
    });
    if (isAdminUser && document.getElementById('vendedor-gerente-menu')) {
        initializeSearchableInput({
            input: document.getElementById('vendedor-gerente'),
            menu: document.getElementById('vendedor-gerente-menu'),
            items: (formData.vendedores || []).map((v) => v.nome).filter(Boolean)
        });
    }
    if (document.getElementById('visit-notificar-usuario-menu')) {
        // Mesma regra de "quem pode ser notificado" usada em Agenda/Funil
        // (resolveNotifyOptions): admin notifica qualquer um; gerente só
        // admins + a própria equipe; vendedor comum só admins/gerentes da
        // própria gerência. Agora também seleciona mais de um de uma vez.
        const notificarOptions = resolveNotifyOptions(formData.vendedores || [], state.currentUser);
        const notifyInput = document.getElementById('visit-notificar-usuario');
        // Última(s) pessoa(s) notificada(s) numa Nova Visita já vêm
        // marcadas (só quem ainda está entre as opções permitidas) — dá pra
        // tirar no ✕ antes de salvar.
        const opcoesValores = new Set(notificarOptions.map((o) => (o && typeof o === 'object') ? (o.value || o.nome || '') : o));
        const ultimosNotificados = lerPreferencia('notificar', []);
        if (!hasPrefill && Array.isArray(ultimosNotificados)) {
            ultimosNotificados.filter((u) => opcoesValores.has(u)).slice(0, 10).forEach((u) => selectedNotifyUsuarios.push(u));
        }
        initializeSearchableInput({
            input: notifyInput,
            menu: document.getElementById('visit-notificar-usuario-menu'),
            items: notificarOptions,
            multiSelect: true,
            maxSelections: 10,
            selectedItems: selectedNotifyUsuarios,
            selectedContainer: document.getElementById('visit-notificar-usuario-selected'),
            selectionLabel: 'usuário',
            onSelectionChange: (items) => {
                selectedNotifyUsuarios = items;
                notifyInput.value = '';
            }
        });
    }
    initializeSearchableInput({
        input: tipoVisitaInput,
        menu: document.getElementById('tipo-visita-menu'),
        items: formData.tiposVisita.map((item) => item.tipo),
        pinned: tiposMaisUsados(formData.tiposVisita.map((item) => item.tipo), 5),
        pinnedLabel: 'Mais usados',
        multiSelect: allowMultiTipo,
        maxSelections: 3,
        selectedItems: selectedVisitTypes,
        selectedContainer: selectedTypesContainer,
        selectionLabel: 'tipo',
        onSelectionChange: (items) => {
            tipoVisitaInput.value = allowMultiTipo ? '' : (items[0] || '');
        }
    });
    // Modo 1 tipo (edição, ou criação com o toggle desligado): restaura o
    // valor vindo de "Duplicar"/rascunho no próprio input.
    if (!allowMultiTipo && !isEdit && selectedVisitTypes[0] && !tipoVisitaInput.value) {
        tipoVisitaInput.value = selectedVisitTypes[0];
    }

    const syncProspectionMode = () => {
        // Prospecção ainda não respondida: nem entra aqui pra mexer em
        // estilo inline nenhum — quem manda nesse estado é só a classe CSS
        // .prospeccao-pendente (esconde tudo menos a própria pergunta). Um
        // inline style setado aqui venceria essa regra e vazaria algum
        // campo antes da hora (era o caso de "Potencial do Cliente").
        if (!document.querySelector('input[name="prospeccao"]:checked')) return;
        const isProspection = prospeccaoSelect.value === 'Sim';
        document.querySelector('.client-select-group').style.display = isProspection ? 'none' : 'block';
        const clienteGroup = document.getElementById('cliente-group');
        if (clienteGroup) { clienteGroup.style.display = isProspection ? '' : 'none'; }
        clienteInput.readOnly = !isProspection;
        // Cliente da carteira: Cidade/Área vêm do cadastro (somente leitura,
        // com o aviso embaixo) — ver marcarOrigemCadastro. Sem obrigatório
        // novo: como antes, nesse modo elas não travam o salvar.
        cidadeSelect.disabled = false;
        areaSelect.disabled = false;
        cidadeSelect.required = isProspection;
        areaSelect.required = isProspection;
        if (isProspection) {
            marcarOrigemCadastro(cidadeSelect, 'cidade-origem', null);
            marcarOrigemCadastro(areaSelect, 'area-origem', null);
        } else if (!clienteSelect.value) {
            marcarOrigemCadastro(cidadeSelect, 'cidade-origem', 'aguardando');
            marcarOrigemCadastro(areaSelect, 'area-origem', 'aguardando');
        }
        potencialSelect.disabled = !isProspection;
        potencialSelect.required = isProspection;
        if (potentialFieldGroup) {
            potentialFieldGroup.style.display = isProspection ? 'block' : 'none';
        }

        if (!isProspection) {
            potencialSelect.value = '';
        }

        if (!isProspection && clienteSelect.value) {
            fillClientData(clienteSelect.value);
        }
    };

    // Somente leitura + aviso quando o valor veio do cadastro do cliente;
    // editável (com aviso) quando o cadastro não tem esse dado.
    // estado: null = campo normal (prospecção), 'aguardando' = ainda sem
    // cliente escolhido, 'cadastro' = veio do cadastro, 'faltando' = o
    // cadastro não tem.
    function marcarOrigemCadastro(input, hintId, estado) {
        const hint = document.getElementById(hintId);
        const group = input.closest('.form-group');
        input.readOnly = estado === 'cadastro' || estado === 'aguardando';
        group?.classList.toggle('is-from-cadastro', estado === 'cadastro' || estado === 'aguardando');
        if (!hint) return;
        const textos = {
            aguardando: 'Preenchida ao escolher o cliente cadastrado.',
            cadastro: '🔒 Vem do cadastro do cliente.',
            faltando: 'Não está no cadastro do cliente — pode informar aqui.'
        };
        hint.textContent = textos[estado] || '';
        hint.hidden = !estado;
    }

    const fillClientData = (clientName) => {
        const client = findClienteByNome(state.formData.clientes, clientName);
        if (!client) {
            contatoInput.disabled = false;
            return;
        }
        // O que fica gravado na visita é o Nome Fantasia (nome oficial só
        // quando o cliente não tem fantasia cadastrado) — regra do negócio.
        const nomeGravar = clienteNomeParaGravar(client);
        clienteSelect.value = nomeGravar;
        clienteInput.value = nomeGravar;
        if (client.contato) {
            contatoInput.value = client.contato;
            contatoInput.disabled = false;
            contatoInput.classList.add('autofilled');
            setTimeout(() => contatoInput.classList.remove('autofilled'), 1500);
        } else {
            contatoInput.disabled = false;
        }
        cidadeSelect.value = client.cidade || '';
        areaSelect.value = client.areaAtuacao || '';
        if (prospeccaoSelect.value !== 'Sim') {
            marcarOrigemCadastro(cidadeSelect, 'cidade-origem', client.cidade ? 'cadastro' : 'faltando');
            marcarOrigemCadastro(areaSelect, 'area-origem', client.areaAtuacao ? 'cadastro' : 'faltando');
        }
        if (prospeccaoSelect.value === 'Sim') {
            potencialSelect.value = client.potencialCliente || '';
        }
        // Admin escolhendo um cliente já cadastrado: sugere o vendedor
        // responsável por ele (coluna "Vendedores" do cadastro), sem travar
        // — o admin ainda pode trocar depois.
        if (isAdminUser && client.vendedores) {
            const vendedorInput = document.getElementById('vendedor-gerente');
            if (vendedorInput) {
                const primeiroNome = String(client.vendedores).split(/[,;/]/)[0].trim();
                if (primeiroNome) {
                    const match = (formData.vendedores || [])
                        .find((v) => String(v.nome || '').trim().toLowerCase() === primeiroNome.toLowerCase());
                    vendedorInput.value = match ? match.nome : primeiroNome;
                }
            }
        }
    };

    // Track dirty state so navigateTo can warn before abandoning
    // "Alteração relevante" = algum campo diferente de como o formulário
    // abriu (data/hora/vendedor já preenchidos sozinhos, rascunho
    // restaurado, Prospecção pré-marcada). Só escolher Sim/Não na
    // Prospecção não conta — sem nada digitado, sair não perde nada, então
    // Voltar/Cancelar/Início saem direto. Com dado novo, aparece a janela
    // "Sair sem salvar?" (confirmDiscardVisitForm), inclusive pelo menu.
    const visitFormEl = document.getElementById('visit-form');
    const snapshotVisitForm = () => [...visitFormEl.elements]
        .filter((el) => (el.name || el.id) && el.name !== 'prospeccao' && el.type !== 'button' && el.type !== 'submit')
        .map((el) => (el.type === 'checkbox' || el.type === 'radio') ? `${el.name || el.id}=${el.value}:${el.checked}` : `${el.name || el.id}=${el.value}`)
        .join('|') + '|tipos=' + (typeof selectedVisitTypes !== 'undefined' ? selectedVisitTypes.join(',') : '');
    let visitFormInitial = null;
    const refreshVisitDirty = () => {
        if (visitFormInitial === null) return;
        state.formDirty = snapshotVisitForm() !== visitFormInitial;
    };
    visitFormEl.addEventListener('input', refreshVisitDirty);
    visitFormEl.addEventListener('change', refreshVisitDirty);
    // Tipo da Visita (pílulas) e afins mudam campo escondido sem disparar
    // input/change — confere de novo logo depois de qualquer clique.
    visitFormEl.addEventListener('click', () => setTimeout(refreshVisitDirty, 0));
    // "Descartar e sair" descarta de verdade: em Nova Visita apaga também o
    // rascunho guardado, senão ele voltaria na próxima abertura.
    state.confirmDiscard = () => confirmDiscardVisitForm().then((sair) => {
        if (sair && !isEdit) { try { localStorage.removeItem(visitDraftKey); } catch (e) { /* sem localStorage */ } }
        return sair;
    });
    // Depois de todo o preenchimento inicial síncrono desta função
    // (rascunho, prefill, Prospecção pré-marcada) — é o "como abriu".
    setTimeout(() => { if (document.getElementById('visit-form') === visitFormEl) { visitFormInitial = snapshotVisitForm(); state.formDirty = false; } }, 0);

    initObservacaoField();

    document.querySelectorAll('input[name="prospeccao"]').forEach((radio) => radio.addEventListener('change', () => {
        // Escolheu Sim/Não → revela o resto do formulário.
        document.getElementById('visit-form').classList.remove('prospeccao-pendente');
        syncProspectionMode();
    }));
    document.querySelectorAll('input[name="teveDespesas"]').forEach((radio) => radio.addEventListener('change', (e) => {
        const valorGroup = document.getElementById('valor-despesas-group');
        if (valorGroup) valorGroup.style.display = e.target.value === 'Sim' ? '' : 'none';
    }));
    wireCurrencyInput(document.getElementById('valor-despesas'));

    // ── Fotos (até MAX_FOTOS_VISITA) ──────────────────────────────────
    // fotosMantidas = ids do Drive que a visita já tinha (só na edição);
    // fotosNovas = data URLs já comprimidas, ainda no aparelho. Vão no
    // próprio payload da visita (ver handleCreateVisit/handleUpdateVisit),
    // então sem sinal esperam na fila offline junto com ela.
    const fotosMantidas = isEdit && normalizedVisit ? normalizedVisit.fotos.slice(0, MAX_FOTOS_VISITA) : [];
    const fotosNovas = [];
    let fotosMudaram = false;
    const fotosGrid = document.getElementById('visit-fotos-grid');
    const renderFotosForm = () => {
        if (!fotosGrid) return;
        const itens = [
            ...fotosMantidas.map((id) => ({ src: fotoVisitaUrl(id, 'w400'), tipo: 'id', chave: id })),
            ...fotosNovas.map((dataUrl, i) => ({ src: dataUrl, tipo: 'nova', chave: String(i) }))
        ];
        fotosGrid.innerHTML = itens.map((f) => `
            <div class="vf-foto-thumb">
                <img src="${escapeHtml(f.src)}" alt="Foto da visita" loading="lazy">
                <button type="button" class="vf-foto-del" data-tipo="${f.tipo}" data-chave="${escapeHtml(f.chave)}" aria-label="Remover foto" title="Remover foto">✕</button>
            </div>`).join('');
        fotosGrid.querySelectorAll('.vf-foto-del').forEach((btn) => btn.addEventListener('click', () => {
            if (btn.dataset.tipo === 'id') {
                const i = fotosMantidas.indexOf(btn.dataset.chave);
                if (i > -1) fotosMantidas.splice(i, 1);
            } else {
                fotosNovas.splice(Number(btn.dataset.chave), 1);
            }
            fotosMudaram = true;
            state.formDirty = true;
            renderFotosForm();
        }));
        const cheio = fotosMantidas.length + fotosNovas.length >= MAX_FOTOS_VISITA;
        const acoes = document.getElementById('visit-foto-actions');
        if (acoes) acoes.style.display = cheio ? 'none' : '';
    };
    renderFotosForm();
    ['visit-foto-camera', 'visit-foto-galeria'].forEach((inputId) => {
        const el = document.getElementById(inputId);
        el?.addEventListener('change', async () => {
            const files = Array.from(el.files || []);
            el.value = '';
            const vagas = MAX_FOTOS_VISITA - fotosMantidas.length - fotosNovas.length;
            if (files.length > vagas) showToast(`Máximo de ${MAX_FOTOS_VISITA} fotos por visita.`, true);
            for (const file of files.slice(0, Math.max(0, vagas))) {
                try {
                    fotosNovas.push(await compressImageFile(file, { maxDim: 1280, quality: 0.7 }));
                    fotosMudaram = true;
                    state.formDirty = true;
                } catch (e) {
                    showToast(e.message || 'Não foi possível usar essa foto.', true);
                }
            }
            renderFotosForm();
        });
    });

    clienteSelect.addEventListener('change', () => fillClientData(clienteSelect.value));
    clienteSelect.addEventListener('input', () => fillClientData(clienteSelect.value));
    clienteInput.addEventListener('blur', () => {
        if (prospeccaoSelect.value === 'Sim' && !clienteInput.value.trim()) {
            showFieldError(clienteInput, 'Informe o nome do cliente.');
        } else {
            clearFieldError(clienteInput);
        }
    });
    clienteInput.addEventListener('input', () => clearFieldError(clienteInput));
    dataVisitaInput.addEventListener('input', () => {
        dataVisitaInput.value = formatDateFieldValue(dataVisitaInput.value);
    });
    dataVisitaInput.addEventListener('blur', () => {
        const normalizedDate = normalizeDisplayDateValue(dataVisitaInput.value);
        if (normalizedDate) {
            dataVisitaInput.value = normalizedDate;
            dataVisitaPicker.value = formatInputDateFromDisplay(normalizedDate);
            clearFieldError(dataVisitaInput);
        } else if (dataVisitaInput.value.trim()) {
            showFieldError(dataVisitaInput, 'Data inválida. Use dd/mm/aaaa.');
        }
    });
    const closePickerMenus = () => {
        dataVisitaMenu.classList.remove('visible');
        horarioMenu.classList.remove('visible');
    };
    // No celular, o 📅/🕒 já abre direto o seletor nativo de data/hora do
    // aparelho (showPicker) em vez de só mostrar o campo pra tocar de novo.
    // Onde o navegador não suporta, fica como antes (menu com o campo).
    const abrirSeletorNativo = (picker) => {
        if (!window.matchMedia('(pointer: coarse)').matches || typeof picker.showPicker !== 'function') return;
        try { picker.showPicker(); } catch (e) { /* segue com o menu */ }
    };

    openDatePickerButton.addEventListener('click', (event) => {
        event.stopPropagation();
        const shouldOpen = !dataVisitaMenu.classList.contains('visible');
        closePickerMenus();
        if (shouldOpen) {
            dataVisitaMenu.classList.add('visible');
            dataVisitaPicker.focus();
            abrirSeletorNativo(dataVisitaPicker);
        }
    });
    dataVisitaPicker.addEventListener('change', () => {
        if (!dataVisitaPicker.value) {
            return;
        }
        const selectedDate = new Date(`${dataVisitaPicker.value}T00:00:00`);
        if (!Number.isNaN(selectedDate.getTime())) {
            dataVisitaInput.value = formatDateForDisplay(selectedDate);
            dataVisitaMenu.classList.remove('visible');
        }
    });
    horarioInput.addEventListener('input', () => {
        horarioInput.value = formatTimeFieldValue(horarioInput.value);
    });
    horarioInput.addEventListener('blur', () => {
        const normalizedTime = normalizeTimeValue(horarioInput.value);
        if (normalizedTime) {
            horarioInput.value = normalizedTime;
            horarioPicker.value = normalizedTime;
            clearFieldError(horarioInput);
        } else if (horarioInput.value.trim()) {
            showFieldError(horarioInput, 'Horário inválido. Use hh:mm.');
        }
    });
    openTimePickerButton.addEventListener('click', (event) => {
        event.stopPropagation();
        const shouldOpen = !horarioMenu.classList.contains('visible');
        closePickerMenus();
        if (shouldOpen) {
            horarioMenu.classList.add('visible');
            horarioPicker.focus();
            abrirSeletorNativo(horarioPicker);
        }
    });
    horarioPicker.addEventListener('change', () => {
        if (!horarioPicker.value) {
            return;
        }
        horarioInput.value = horarioPicker.value;
        horarioMenu.classList.remove('visible');
    });
    addDocumentClickListener((event) => {
        if (!dataVisitaMenu.contains(event.target) && event.target !== openDatePickerButton) {
            dataVisitaMenu.classList.remove('visible');
        }
        if (!horarioMenu.contains(event.target) && event.target !== openTimePickerButton) {
            horarioMenu.classList.remove('visible');
        }
    });
    syncProspectionMode();

    if (!isEdit) {
        const clearVisitDraft = () => { try { localStorage.removeItem(visitDraftKey); } catch (e) {} };

        // Restaura o formulário INTEIRO (não só cliente/observação como antes)
        // quando há um rascunho recente e o usuário não pediu um prefill
        // específico — assim um reload do PWA ou uma saída sem querer no meio
        // do preenchimento não perde nada. Os tipos já foram restaurados no
        // seed de selectedVisitTypes lá em cima.
        if (visitDraft && !hasPrefill) {
            const f = visitDraft.fields;
            // Prospecção + cliente cadastrado primeiro, pra o syncProspectionMode/
            // fillClientData rodar sobre a base certa; os campos específicos do
            // rascunho são reaplicados depois, preservando ajustes manuais.
            if (f.prospeccao) {
                const r = document.querySelector('input[name="prospeccao"][value="' + f.prospeccao + '"]');
                if (r) { r.checked = true; document.getElementById('visit-form').classList.remove('prospeccao-pendente'); }
            }
            if (f.clienteExistente) { clienteSelect.value = f.clienteExistente; }
            syncProspectionMode();

            if (f.cliente) { clienteInput.value = f.cliente; }
            if (f.contato) { contatoInput.value = f.contato; }
            if (f.dataVisita) {
                dataVisitaInput.value = f.dataVisita;
                const iso = formatInputDateFromDisplay(f.dataVisita);
                if (iso) { dataVisitaPicker.value = iso; }
            }
            if (f.horario) { horarioInput.value = f.horario; horarioPicker.value = f.horario; }
            if (f.cidade) { cidadeSelect.value = f.cidade; }
            if (f.areaAtuacao) { areaSelect.value = f.areaAtuacao; }
            if (f.potencialCliente) { potencialSelect.value = f.potencialCliente; }
            if (f.veiculo) {
                const vr = document.querySelector('input[name="veiculo"][value="' + f.veiculo + '"]');
                if (vr) { vr.checked = true; }
            }
            if (f.observacao) {
                const obsEl = document.getElementById('observacao');
                if (obsEl) { obsEl.value = f.observacao; obsEl.dispatchEvent(new Event('input', { bubbles: true })); }
            }

            const when = (() => {
                try { return new Date(visitDraft.savedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }
                catch (e) { return ''; }
            })();
            const banner = document.createElement('div');
            banner.id = 'visit-draft-banner';
            banner.style.cssText = 'display:flex;align-items:center;gap:0.6rem;background:var(--primary-light);border:1px solid var(--border-focus);border-radius:8px;padding:0.55rem 0.75rem;margin-bottom:0.75rem;font-size:0.82rem;color:var(--primary-dark)';
            banner.innerHTML = '<span style="flex:1">📝 Rascunho' + (when ? ' de ' + when : '') + ' restaurado.</span><button type="button" class="mini-button" id="visit-draft-discard">Descartar</button>';
            const formEl = document.getElementById('visit-form');
            formEl.insertBefore(banner, formEl.firstChild);
            document.getElementById('visit-draft-discard').addEventListener('click', () => {
                clearVisitDraft();
                state.formDirty = false;
                navigateTo('visit-new');
            });
        }

        // "Nova prospecção" (Início): marca Sim e já revela os campos de
        // prospecção (cidade, área, potencial). Se um rascunho foi
        // restaurado acima com Sim/Não já escolhido, o rascunho manda.
        if (opcoes && (opcoes.prospeccaoInicial === 'Sim' || opcoes.prospeccaoInicial === 'Nao') && !document.querySelector('input[name="prospeccao"]:checked')) {
            const simRadio = document.querySelector(`input[name="prospeccao"][value="${opcoes.prospeccaoInicial}"]`);
            if (simRadio) {
                simRadio.checked = true;
                document.getElementById('visit-form').classList.remove('prospeccao-pendente');
                syncProspectionMode();
            }
        }

        const saveDraft = debounce(function () {
            try {
                localStorage.setItem(visitDraftKey, JSON.stringify({
                    savedAt: Date.now(),
                    fields: {
                        prospeccao: prospeccaoSelect.value,
                        clienteExistente: clienteSelect.value,
                        cliente: clienteInput.value,
                        contato: contatoInput.value,
                        dataVisita: dataVisitaInput.value,
                        horario: horarioInput.value,
                        cidade: cidadeSelect.value,
                        areaAtuacao: areaSelect.value,
                        potencialCliente: potencialSelect.value,
                        veiculo: document.querySelector('input[name="veiculo"]:checked')?.value || '',
                        tiposVisita: selectedVisitTypes.slice(),
                        observacao: document.getElementById('observacao')?.value || ''
                    }
                }));
            } catch (e) {}
        }, 800);
        const formEl = document.getElementById('visit-form');
        formEl.addEventListener('input', saveDraft);
        formEl.addEventListener('change', saveDraft);
        formEl._draftKey = visitDraftKey;
    }

    preventEnterSubmit(document.getElementById('visit-form'));
    document.getElementById('visit-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!document.querySelector('input[name="prospeccao"]:checked')) {
            showToast('Escolha se é prospecção: Sim ou Não.', true);
            document.getElementById('prospeccao-field')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
        }
        // Nova Visita tem 2 botões de submit ("Salvar e sair" / "Salvar e
        // adicionar outra") — event.submitter diz qual foi clicado.
        const wantsAddAnother = !isEdit && event.submitter && event.submitter.id === 'save-visit-again';
        const saveButton = event.submitter || document.getElementById('save-visit');
        const otherSubmitButton = document.getElementById(wantsAddAnother ? 'save-visit' : 'save-visit-again');
        if (otherSubmitButton) otherSubmitButton.disabled = true;
        const resetSaveButtons = () => {
            setSaving(false, saveButton);
            if (otherSubmitButton) otherSubmitButton.disabled = false;
        };
        setSaving(true, saveButton, isEdit ? 'Salvando...' : 'Criando...');

        const normalizedVisitDate = normalizeDisplayDateValue(dataVisitaInput.value);
        if (!normalizedVisitDate) {
            showToast('Informe a data no formato dd/mm/aaaa.', true);
            resetSaveButtons();
            dataVisitaInput.focus();
            return;
        }

        const normalizedHorario = normalizeTimeValue(horarioInput.value);
        if (!normalizedHorario) {
            showToast('Informe o horário no formato hh:mm.', true);
            resetSaveButtons();
            horarioInput.focus();
            return;
        }

        const payload = {
            id: document.getElementById('visit-id').value,
            prospeccao: prospeccaoSelect.value,
            vendedorGerente: isAdminUser ? (document.getElementById('vendedor-gerente').value.trim() || state.currentUser.name) : state.currentUser.name,
            gerencia: state.currentUser.gerencia,
            dataVisita: normalizedVisitDate,
            horario: normalizedHorario,
            cliente: clienteInput.value.trim(),
            contato: contatoInput.value.trim(),
            cidade: cidadeSelect.value,
            areaAtuacao: areaSelect.value,
            potencialCliente: prospeccaoSelect.value === 'Sim' ? potencialSelect.value : '',
            tipoVisita: allowMultiTipo ? '' : tipoVisitaInput.value,
            tiposVisita: allowMultiTipo ? selectedVisitTypes.slice() : [tipoVisitaInput.value].filter(Boolean),
            veiculo: document.querySelector('input[name="veiculo"]:checked')?.value || 'Particular',
            observacao: document.getElementById('observacao').value.trim(),
            clienteId: (() => {
                const selectedClient = state.formData.clientes.find((item) => String(item.nome || '').trim().toLowerCase() === String(clienteSelect.value || '').trim().toLowerCase());
                return selectedClient ? selectedClient.id : '';
            })(),
            // Sem geolocalização: cria vazio; numa edição, omite (undefined some
            // no JSON) pra não apagar lat/lng que já exista no registro.
            latitude: isEdit ? undefined : '',
            longitude: isEdit ? undefined : '',
            teveDespesas: state.canLancarDespesas ? (document.querySelector('input[name="teveDespesas"]:checked')?.value || 'Nao') : undefined,
            valorDespesas: state.canLancarDespesas ? document.getElementById('valor-despesas')?.value.trim() : undefined,
            notificarUsuarios: isEdit ? undefined : selectedNotifyUsuarios,
            // undefined = "não mexe nas fotos" (o servidor mantém as que já
            // tinham); lista = ids que ficam + data URLs novas.
            fotos: !state.canFotosVisita ? undefined
                : isEdit ? (fotosMudaram ? [...fotosMantidas, ...fotosNovas] : undefined)
                : (fotosNovas.length ? fotosNovas.slice() : undefined),
            user: state.currentUser
        };

        if (payload.teveDespesas === 'Sim' && !payload.valorDespesas) {
            showToast('Informe o valor das despesas.', true);
            resetSaveButtons();
            document.getElementById('valor-despesas')?.focus();
            return;
        }

        if (!isEdit && payload.tiposVisita.length === 0) {
            showToast('Selecione pelo menos um tipo de visita.', true);
            resetSaveButtons();
            tipoVisitaInput.focus();
            return;
        }

        if (isEdit && !payload.tipoVisita) {
            showToast('Selecione um tipo de visita.', true);
            resetSaveButtons();
            tipoVisitaInput.focus();
            return;
        }

        if (isEdit) {
            const idx = state.visits.findIndex(v => String(v.ID || v.id) === String(payload.id));
            const original = idx >= 0 ? { ...state.visits[idx] } : null;
            const updatedVisit = normalizeVisit({
                ID: payload.id,
                'Prospecção': payload.prospeccao,
                'Vendedor/Gerente': payload.vendedorGerente,
                'Data da Visita': payload.dataVisita,
                'Horário': payload.horario,
                'Cliente': payload.cliente,
                'Contato': payload.contato,
                'Cidade': payload.cidade,
                'Área de Atuação': payload.areaAtuacao,
                'Potencial do Cliente': payload.potencialCliente,
                'Tipo da Visita': payload.tipoVisita,
                'Gerência': payload.gerencia,
                'Qual o Veículo?': payload.veiculo,
                'Observação': payload.observacao,
                'TeveDespesas': payload.teveDespesas ?? (idx >= 0 ? state.visits[idx].teveDespesas : ''),
                'ValorDespesas': payload.valorDespesas ?? (idx >= 0 ? state.visits[idx].valorDespesas : ''),
                fotos: payload.fotos !== undefined ? fotosMantidas.slice() : (normalizedVisit ? normalizedVisit.fotos : []),
                fotosPendentes: payload.fotos !== undefined ? fotosNovas.length : 0
            });
            if (idx >= 0) { state.visits[idx] = updatedVisit; saveCache('visits', state.visits); }
            state.currentVisit = updatedVisit;

            const waConfigEdit = getWhatsappConfigForVisit(payload.tipoVisita);
            if (waConfigEdit && waConfigEdit.obrigatorio) {
                await showMandatoryWhatsappModal(waConfigEdit, updatedVisit);
            }

            state.formDirty = false;
            state.inPlaceEditActive = false;
            showToast('Visita atualizada com sucesso.');
            clearDocumentClickListeners();
            renderVisitDetailPage(payload.id);

            attemptOrQueue('updateVisit', payload, { entity: 'visits', tempId: payload.id })
                .then(res => {
                    if (res && res.status === 'success') {
                        const real = normalizeVisit(res.visit || payload);
                        state.visits = state.visits.map(v => String(v.ID || v.id) === String(payload.id) ? real : v);
                        saveCache('visits', state.visits);
                        if (res.avisoFotos) showToast(res.avisoFotos, true);
                        // Foto nova acabou de subir: troca o "enviando" do
                        // detalhe (aberto otimisticamente acima) pelas miniaturas.
                        if (fotosNovas.length && state.currentPage === 'visit-detail'
                            && String(state.currentVisit && state.currentVisit.id) === String(payload.id)) {
                            renderVisitDetailPage(payload.id);
                        }
                    } else if (res && res.status === 'queued') {
                        const pendingVisit = { ...updatedVisit, _pending: true };
                        state.visits = state.visits.map(v => String(v.ID || v.id) === String(payload.id) ? pendingVisit : v);
                        saveCache('visits', state.visits);
                        showToast('Sem conexão — a atualização será enviada quando a conexão voltar.');
                    } else {
                        if (idx >= 0 && original) { state.visits[idx] = original; saveCache('visits', state.visits); }
                        showToast((res && res.message) || 'Erro ao salvar. Tente novamente.', true);
                    }
                })
                .catch(() => {
                    if (idx >= 0 && original) { state.visits[idx] = original; saveCache('visits', state.visits); }
                    showToast('Erro ao salvar. Tente novamente.', true);
                });

            resetSaveButtons();
            return;
        }

        // Close pra um cliente com Open em aberto: oferece fechar a Open
        // (vira esta visita) em vez de criar uma 2ª visita do mesmo chamado.
        let escolheuVisitaNova = false;
        if (payload.tiposVisita.length === 1 && payload.cliente) {
            const open = openPendenteDoCliente(payload.cliente, payload.tiposVisita[0], listaEmMemoria('visits', 'visits').map(normalizeVisit));
            if (open) {
                const escolha = await escolherFecharOpen(open, payload.tiposVisita[0]);
                if (!escolha) { resetSaveButtons(); return; }
                escolheuVisitaNova = escolha === 'nova';
                if (escolha === 'fechar') {
                    const fechada = await fecharOpenComFormulario(open, payload);
                    if (!fechada) { resetSaveButtons(); return; }
                    salvarPreferencia('veiculo', payload.veiculo);
                    state.formDirty = false;
                    const _dkOpen = document.getElementById('visit-form')?._draftKey;
                    if (_dkOpen) { try { localStorage.removeItem(_dkOpen); } catch (e) {} }
                    const waConfigOpen = getWhatsappConfigForVisit(fechada.tipoVisita);
                    if (waConfigOpen && waConfigOpen.obrigatorio) await showMandatoryWhatsappModal(waConfigOpen, fechada);
                    showToast(fechada._pending
                        ? 'Sem conexão — a Open será fechada quando a conexão voltar.'
                        : `Open de ${open.dataVisita} fechada: ficou uma visita só.`);
                    resetSaveButtons();
                    await navigateTo('visit-detail', { id: open.id });
                    return;
                }
            }
        }

        // Detecção de duplicata: mesmo cliente na mesma semana (quem acabou
        // de escolher "Criar visita nova" acima já viu que tem outra).
        if (payload.cliente && !escolheuVisitaNova) {
            const _vDate = parseDisplayDate(payload.dataVisita);
            if (_vDate) {
                const _wkStart = new Date(_vDate.getTime());
                _wkStart.setDate(_wkStart.getDate() - _wkStart.getDay());
                _wkStart.setHours(0,0,0,0);
                const _wkEnd = new Date(_wkStart.getTime() + 7 * 86400000);
                const _dupe = state.visits.find(v => {
                    const n = normalizeVisit(v);
                    const d = parseDisplayDate(n.dataVisita);
                    return d && d >= _wkStart && d < _wkEnd &&
                        n.cliente.trim().toLowerCase() === payload.cliente.trim().toLowerCase();
                });
                if (_dupe) {
                    const _dupeDate = normalizeVisit(_dupe).dataVisita;
                    if (!confirm(`Já existe uma visita para "${payload.cliente}" nesta semana (${_dupeDate}). Registrar mesmo assim?`)) {
                        resetSaveButtons();
                        return;
                    }
                }
            }
        }

        // CREATE — createVisit já faz insert otimístico em state.visits
        const result = await createVisit(payload);
        if (result && (result.status === 'success' || result.status === 'queued')) {
            const createdVisits = Array.isArray(result.visits) ? result.visits.map(v => normalizeVisit(v)) : [];
            // Próxima Nova Visita já vem com o mesmo veículo e as mesmas
            // pessoas a notificar (sempre dá pra trocar).
            salvarPreferencia('veiculo', payload.veiculo);
            salvarPreferencia('notificar', Array.isArray(payload.notificarUsuarios) ? payload.notificarUsuarios.slice(0, 10) : []);
            state.currentVisit = normalizeVisit(result.visit || createdVisits[0] || payload);
            if (result.status === 'success') {
                efeitoVisitaRegistrada(titleCase(payload.cliente || ''));
                if (state.currentVisit.id) destacarQuandoAparecer(`[data-visit-id="${CSS.escape(String(state.currentVisit.id))}"]`);
            }
            if (radarClienteId) {
                // Best-effort, sem garantia transacional com a criação da Visita
                // acima (mesmo padrão já aceito hoje pro fluxo de Agendamento
                // concluído) — se uma falhar e a outra não, corrige na aba
                // Histórico do Radar depois.
                attemptOrQueue('updateRadarClienteStatus', {
                    user: state.currentUser, id: radarClienteId, status: 'prospeccao_agendada',
                    visitaOrigemId: state.currentVisit.id
                }, { entity: 'radar', tempId: 'radar_' + radarClienteId });
            }
            const tipoAtual = (payload.tiposVisita || [])[0];
            const waConfig = getWhatsappConfigForVisit(tipoAtual);
            if (waConfig && waConfig.obrigatorio) {
                await showMandatoryWhatsappModal(waConfig, state.currentVisit);
            }
            if (result.status === 'success') {
                await showScheduleReturnModal(state.currentVisit);
            }
            state.formDirty = false;
            const _dk = document.getElementById('visit-form')?._draftKey;
            if (_dk) { try { localStorage.removeItem(_dk); } catch(e) {} }
            if (result.status === 'queued') {
                showToast('Sem conexão — a visita foi salva no aparelho e será enviada quando a conexão voltar.');
            } else if (result.avisoFotos) {
                showToast(result.avisoFotos, true);
            } else if (wantsAddAnother) {
                showToast('Visita criada. Pronto para a próxima.');
            } else {
                const _visitMsg = createdVisits.length > 1 ? `${createdVisits.length} visitas criadas` : 'Visita criada com sucesso';
                showToast(_visitMsg, false, () => navigateTo('visit-new'), { acao: '+ Nova Visita' });
            }
            // Oferece jogar esse cliente no Funil de Vendas na sequência —
            // só faz sentido pra prospecção (cliente novo, ainda sem
            // cadastro); cliente já cadastrado normalmente já está no Funil
            // ou não é o caso de abrir oportunidade agora.
            if (payload.cliente && payload.prospeccao === 'Sim' && state.canCreateProposalFunil &&
                await showAddToFunilModal(payload.cliente)) {
                state.funilPrefill = {
                    cliente: payload.cliente,
                    cidade: payload.cidade || '',
                    foco: payload.potencialCliente || '',
                    atuacao: payload.areaAtuacao || ''
                };
                resetSaveButtons();
                await navigateTo('funil-new');
                return;
            }
            if (wantsAddAnother && result.status !== 'queued') {
                // Só os campos que tendem a repetir num mesmo trajeto (data,
                // horário, veículo) — Cliente/Observação/etc. sempre em
                // branco pra próxima parada.
                await navigateTo('visit-new', {
                    routeContext: { dataVisita: payload.dataVisita, horario: payload.horario, veiculo: payload.veiculo }
                });
            } else {
                await navigateTo('visits');
            }
        } else {
            showToast((result && result.message) || 'Não foi possível salvar a visita.', true);
        }

        resetSaveButtons();
    });
}


export async function renderVisitDetailPage(id) {
    const _navOk = navegacaoAtiva();
    ensureStyles('visits');
    // Contexto novo da Agenda (clicou um card de lá agora) sempre vence e
    // fica guardado por Id; sem contexto novo, só mantém o que já tinha se
    // for a MESMA visita (reabertura por edição/Cliente 360°/back do
    // navegador) — outra visita sem vir da Agenda descarta o valor antigo,
    // senão ficaria "pendurado" afetando uma visita não relacionada.
    if (state.agendaReturnTo) {
        _visitDetailAgendaReturn = { id: String(id), ...state.agendaReturnTo };
        state.agendaReturnTo = null;
    } else if (_visitDetailAgendaReturn && String(_visitDetailAgendaReturn.id) !== String(id)) {
        _visitDetailAgendaReturn = null;
    }
    const agendaReturn = (_visitDetailAgendaReturn && String(_visitDetailAgendaReturn.id) === String(id)) ? _visitDetailAgendaReturn : null;
    const mainContent = document.getElementById('main-content');
    // A lista deixa um botão de "voltar ao topo" pra trás (só o próprio
    // addScrollTop remove o anterior, e essa página não chama de novo).
    document.getElementById('page-scroll-top')?.remove();
    if (!state.visits.find(v => String(v.ID || v.id) === String(id))) {
        mainContent.innerHTML = skeletonDetail(10);
    }

    const result = await getVisitById(id);
    if (!_navOk()) return;
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Visita não encontrada.')}</p>`;
        return;
    }

    const visit = normalizeVisit(result.visit);
    state.currentVisit = visit;
    const whatsappInfo = getWhatsappConfigForVisit(visit.tipoVisita);

    // Anterior/Próxima seguem a ordem da última lista renderizada
    // (state.visitsNavOrder) — só aparece quando esta visita faz parte dela
    // (senão não haveria "vizinhos" coerentes pra mostrar).
    const navOrder = state.visitsNavOrder || [];
    const navIdx = navOrder.findIndex((navId) => String(navId) === String(visit.id));
    const navPrevId = navIdx > 0 ? navOrder[navIdx - 1] : null;
    const navNextId = navIdx >= 0 && navIdx < navOrder.length - 1 ? navOrder[navIdx + 1] : null;
    const showNav = navIdx >= 0 && navOrder.length > 1;

    const podeSinalizar = !!state.canCreateProposalFunil;
    const openAberta = openEmAberto(visit, listaEmMemoria('visits', 'visits').map(normalizeVisit));
    const temMapa = !!(visit.latitude && visit.longitude);
    const despesasTxt = visit.teveDespesas === 'Sim' ? (formatCurrency(visit.valorDespesas) || 'Sim') : '';
    // Tudo que a visita tem — o que estiver vazio vai só pro "Mais detalhes".
    const camposVisita = [
        ['Contato', visit.contato, 'phone'],
        ['Área de Atuação', visit.areaAtuacao, 'factory'],
        ['Potencial do Cliente', visit.potencialCliente, 'star'],
        ['Prospecção', visit.prospeccao, 'search'],
        ['Gerência', visit.gerencia, 'building'],
        ['Veículo', visit.veiculo, 'car'],
        ['Despesas', despesasTxt, 'coin'],
        ['Observação', visit.observacao, 'note']
    ];
    const agsIniciais = state.agendamentos || [];
    const proximoDaVisita = (ags) => proximoPassoHtml(proximoRetorno(ags, { cliente: visit.cliente, visitaId: visit.id }));
    const vinculoMenu = vincularMenuHtml([
        { id: 'dl-vinc-proposta', label: '📄 Vincular a uma Proposta', desabilitado: !!visit.propostaVinculada || !podeVerTela('proposals'), motivo: visit.propostaVinculada ? 'já vinculada' : '' },
        { id: 'dl-vinc-funil', label: '🎯 Vincular ao Funil', desabilitado: !!visit.funilVinculado || !podeVerTela('funil'), motivo: visit.funilVinculado ? 'já vinculada' : '' }
    ]);

    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Visitas', page: 'visits' }, { label: visit.cliente || 'Visita' }])}
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-visits">Voltar</button>
            ${showNav ? `
            <div class="detail-nav-group">
                <button type="button" class="mini-button mini-button-icon" id="visit-nav-prev" title="Visita anterior" aria-label="Visita anterior" ${!navPrevId ? 'disabled' : ''}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="15,18 9,12 15,6"/></svg>
                </button>
                <span class="detail-nav-count">${navIdx + 1}/${navOrder.length}</span>
                <button type="button" class="mini-button mini-button-icon" id="visit-nav-next" title="Próxima visita" aria-label="Próxima visita" ${!navNextId ? 'disabled' : ''}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="9,18 15,12 9,6"/></svg>
                </button>
            </div>` : ''}
            <h2>Detalhes da Visita</h2>
        </div>
        ${resumoHtml({
            tipo: 'Visita',
            cliente: visit.cliente,
            statusHtml: visit.tipoVisita ? `<span class="status-pill dl-tipo-visita ${visitTypeClass(visit.tipoVisita)}">${escapeHtml(visit.tipoVisita)}</span>` : '',
            data: visit.dataVisita, hora: visit.horario,
            cidade: visit.cidade, vendedor: visit.vendedorGerente,
            selos: [
                String(visit.prospeccao).toLowerCase() === 'sim' ? '<span class="dl-selo">Prospecção</span>' : '',
                visit.sinalizadaVinculo ? '<span class="dl-selo">🚩 Cliente sinalizado</span>' : ''
            ].filter(Boolean),
            proximoHtml: proximoDaVisita(agsIniciais),
            acoesHtml: acoesHtml([
                openAberta ? { id: 'fechar-open', label: 'Fechar Open', icone: '🔒', title: 'Vira Close com a data de hoje, sem criar outra visita' } : null,
                { id: 'edit-visit', label: 'Editar', icone: actionIcon('edit', 15) },
                { id: 'visit-agendar', label: 'Agendar retorno', icone: fieldIconSvg('calendar') },
                { html: vinculoMenu },
                { id: 'share-whatsapp', label: 'WhatsApp', icone: '💬', cls: 'mini-button-whatsapp' },
                visit.cliente ? { id: 'visit-c360', label: 'Cliente 360°', icone: actionIcon('user', 15), title: 'Ver histórico completo do cliente' } : null,
                { id: 'duplicate-visit', label: 'Duplicar', icone: actionIcon('copy', 15), title: 'Nova visita com os mesmos dados' }
            ], [
                podeSinalizar ? { id: 'toggle-sinalizar-visita', label: visit.sinalizadaVinculo ? '🚩 Remover sinalização' : '🚩 Sinalizar cliente' } : null,
                state.canDelete ? { id: 'delete-visit', label: '🗑️ Excluir visita', perigo: true } : null
            ])
        })}
        <div class="card detail-card">
            ${linhasHtml(camposVisita)}
            ${temMapa ? `
            <div class="detail-row">
                <span class="detail-label"><span class="detail-label-icon" aria-hidden="true">${actionIcon('pin', 13)}</span>Check-in</span>
                <button type="button" class="mini-button" id="visit-map-link">Ver no mapa</button>
            </div>` : ''}
            ${visit.fotos.length ? `
            <div class="detail-row detail-row-block">
                <span class="detail-label"><span class="detail-label-icon" aria-hidden="true">📷</span>Fotos</span>
                <div class="vf-fotos-grid vf-fotos-view">${visit.fotos.map((fotoId, i) => `
                    <button type="button" class="vf-foto-thumb" data-vf-foto="${i}" aria-label="Ver foto ${i + 1}">
                        <img src="${escapeHtml(fotoVisitaUrl(fotoId, 'w400'))}" alt="Foto ${i + 1} da visita" loading="lazy">
                    </button>`).join('')}
                </div>
            </div>` : ''}
            ${visit.fotosPendentes ? `
            <div class="detail-row">
                <span class="detail-label"><span class="detail-label-icon" aria-hidden="true">📷</span>Fotos</span>
                <strong class="detail-value">${visit.fotosPendentes} foto(s) ${visit._pending ? 'aguardando conexão' : 'sendo enviada(s)…'}</strong>
            </div>` : ''}
            ${maisDetalhesHtml({ id: visit.id, campos: camposVisita })}
        </div>
        <div id="dl-vinculos">${secaoHtml('Vínculos do cliente', '<div class="dl-loading"><span class="dots-spinner"></span> Carregando vínculos...</div>')}</div>
        <div id="dl-anexos"></div>
        <div id="dl-timeline">${secaoHtml('Linha do tempo', timelineHtml(eventosVisita(agsIniciais)), { aberta: false })}</div>
    `;

    function eventosVisita(ags) {
        const ev = [{ data: visit.dataVisita, hora: visit.horario, titulo: `Visita registrada${visit.tipoVisita ? ' · ' + visit.tipoVisita : ''}`, detalhe: '', quem: visit.vendedorGerente, tipo: 'criacao', ordem: 1 }];
        const ts = Number((result.visit && (result.visit.SyncTimestamp || result.visit.syncTimestamp)) || 0);
        const alt = eventoUltimaAlteracao(ts, '', 'Última alteração no app');
        const dv = parseDisplayDate(visit.dataVisita);
        if (alt && dv && alt.data instanceof Date && formatDateForDisplay(alt.data) !== formatDateForDisplay(dv) && alt.data > dv) ev.push(alt);
        ev.push(...eventosDeAgendamentos((ags || []).filter((a) => String(a.visitaOrigemId) === String(visit.id))));
        return ev;
    }
    const redesenharRetorno = (ags) => {
        const box = mainContent.querySelector('[data-dl-proximo]');
        if (box) { box.innerHTML = proximoDaVisita(ags); box.querySelectorAll('[data-dl-agendar]').forEach((b) => b.addEventListener('click', agendarRetorno)); }
        const tl = document.getElementById('dl-timeline');
        if (tl) { const aberto = tl.querySelector('details')?.open; tl.innerHTML = secaoHtml('Linha do tempo', timelineHtml(eventosVisita(ags)), { aberta: !!aberto }); ligarTimeline(tl); }
    };
    function agendarRetorno() {
        abrirAgendarRetorno({ cliente: visit.cliente, cidade: visit.cidade, vendedor: visit.vendedorGerente, visitaOrigemId: visit.id }, () => redesenharRetorno(state.agendamentos));
    }
    carregarAgendamentos((ags) => { if (state.currentPage === 'visit-detail' && String(state.currentVisit?.id) === String(visit.id)) redesenharRetorno(ags); });
    ligarMenus(mainContent);
    ligarComuns(mainContent, { navigateTo, agendar: agendarRetorno });
    document.getElementById('visit-agendar')?.addEventListener('click', agendarRetorno);
    carregarVinculosVisita(visit, () => renderVisitDetailPage(visit.id));

    document.getElementById('back-visits').addEventListener('click', () => {
        if (agendaReturn) { navigateTo('calendar', {
            openDay: agendaReturn.day, openMonth: agendaReturn.month, openYear: agendaReturn.year,
            filter: agendaReturn.filter, tipoFilter: agendaReturn.tipoFilter, filtrosVisible: agendaReturn.filtrosVisible
        }); }
        else { navigateTo('visits'); }
    });
    mainContent.querySelectorAll('[data-vf-foto]').forEach((b) => b.addEventListener('click', () => abrirFotoVisita(visit.fotos, Number(b.dataset.vfFoto))));
    document.getElementById('visit-nav-prev')?.addEventListener('click', () => { if (navPrevId) navigateTo('visit-detail', { id: navPrevId }); });
    document.getElementById('visit-nav-next')?.addEventListener('click', () => { if (navNextId) navigateTo('visit-detail', { id: navNextId }); });
    document.getElementById('fechar-open')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        btn.disabled = true;
        const mudou = await fecharOpenComBotao(visit);
        if (!_navOk()) return;
        if (mudou) renderVisitDetailPage(visit.id);
        else btn.disabled = false;
    });
    document.getElementById('edit-visit').addEventListener('click', () => {
        // Edita no lugar, sem navegar pra outra "tela" — sem isso o usuário
        // sente que saiu do detalhe da visita pra um formulário separado.
        clearDocumentClickListeners();
        state.currentVisit = visit;
        state.inPlaceEditActive = true;
        renderVisitFormPage(visit);
    });

    // "Duplicar": abre uma Nova Visita já preenchida com os dados deste
    // cliente. Data/Horário caem no padrão "agora" e a Observação nasce em
    // branco — o objeto vai sem ID, então não é edição.
    document.getElementById('duplicate-visit')?.addEventListener('click', () => {
        navigateTo('visit-new', { prefill: {
            prospeccao: visit.prospeccao,
            cliente: visit.cliente,
            contato: visit.contato,
            cidade: visit.cidade,
            areaAtuacao: visit.areaAtuacao,
            potencialCliente: visit.potencialCliente,
            tipoVisita: visit.tipoVisita,
            veiculo: visit.veiculo
        } });
    });

    document.getElementById('delete-visit')?.addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        const ok = await confirmar({ titulo: 'Excluir esta visita?', texto: 'Essa ação não pode ser desfeita.', botao: 'Excluir visita', resumo: [visit.cliente || 'Cliente', [visit.tipoVisita, visit.dataVisita, visit.vendedorGerente].filter(Boolean).join(' · ')].filter(Boolean).join('\n') });
        if (!ok) return;
        setSaving(true, btn, 'Apagando...');
        const result = await callAPI('deleteVisit', { id: visit.id, user: state.currentUser });
        if (result && result.status === 'success') {
            // state.visits guarda itens crus do servidor (chave ID) misturados
            // com criados localmente (chave id) — precisa checar as duas, senão
            // a visita apagada continua na lista até o refresh de fundo.
            state.visits = state.visits.filter((v) => String(v.ID || v.id) !== String(visit.id));
            saveCache('visits', state.visits);
            showToast('Visita apagada.');
            navigateTo('visits');
        } else {
            showToast((result && result.message) || 'Não foi possível apagar a visita.', true);
            setSaving(false, btn);
        }
    });

    document.getElementById('share-whatsapp').addEventListener('click', () => {
        const message = buildWhatsappMessage(whatsappInfo?.mensagemPadrao, visit);
        shareWhatsApp(message);
    });

    document.getElementById('visit-map-link')?.addEventListener('click', () => {
        openExternal(`https://www.google.com/maps?q=${visit.latitude},${visit.longitude}`);
    });

    document.getElementById('visit-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: visit.cliente }));

    document.getElementById('toggle-sinalizar-visita')?.addEventListener('click', async () => {
        const ligar = !visit.sinalizadaVinculo;
        const result = await callAPI('toggleSinalizarVisita', { id: visit.id, sinalizada: ligar, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        if (!result || result.status !== 'success') {
            showToast((result && result.message) || 'Não foi possível atualizar a sinalização.', true);
            return;
        }
        visit.sinalizadaVinculo = result.sinalizadaVinculo || '';
        state.currentVisit = visit;
        const patch = { SinalizadaVinculo: visit.sinalizadaVinculo, sinalizadaVinculo: visit.sinalizadaVinculo };
        const eh = (x) => String(x.ID || x.id) === String(visit.id);
        state.visits = (state.visits || []).map((x) => eh(x) ? { ...x, ...patch } : x);
        patchCaches(['visits', 'visits_all'], eh, patch);
        showToast(visit.sinalizadaVinculo ? 'Cliente sinalizado — aparece no Início pra você não esquecer.' : 'Sinalização removida.');
        renderVisitDetailPage(visit.id);
    });
}


// Vínculos da visita (Proposta/Funil que a própria visita guarda + o que
// mais existe do mesmo cliente) e anexos dos contratos do cliente. Carrega
// depois do resto da tela pra não segurar a abertura do detalhe.
async function carregarVinculosVisita(visit, recarregar) {
    const fid = (f) => String(f.id || f.Id || '');
    const vincular = async (tipo, alvoId) => {
        const acao = tipo === 'proposta' ? 'linkVisitaProposta' : 'linkVisitaFunil';
        const campo = tipo === 'proposta' ? 'propostaVinculada' : 'funilVinculado';
        const r = await callAPI(acao, { id: visit.id, [campo]: alvoId, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
        if (!r || r.status !== 'success') { showToast((r && r.message) || 'Não foi possível vincular.', true); return; }
        const patch = tipo === 'proposta' ? { PropostaVinculada: alvoId, propostaVinculada: alvoId } : { FunilVinculado: alvoId, funilVinculado: alvoId };
        const eh = (x) => String(x.ID || x.id) === String(visit.id);
        state.visits = (state.visits || []).map((x) => eh(x) ? { ...x, ...patch } : x);
        patchCaches(['visits', 'visits_all'], eh, patch);
        showToast(tipo === 'proposta' ? 'Visita vinculada à proposta.' : 'Visita vinculada ao Funil.');
        recarregar();
    };
    // Botão "Vincular" da barra de ações — mesmo modal de busca/confirmação
    // (linkPicker) já usado em Proposta e Funil.
    const contexto = `Visita de ${visit.cliente || 'cliente'}${visit.dataVisita ? ' · ' + visit.dataVisita : ''}${visit.vendedorGerente ? ' · ' + visit.vendedorGerente : ''}`;
    document.getElementById('dl-vinc-proposta')?.addEventListener('click', () => {
        const itens = () => (state.proposals || []).map(normalizeProposal).map((p) => ({ id: p.id, cliente: p.cliente || '-', tag: [p.foco, p.status].filter(Boolean).join(' · '), cidade: p.cidade, data: p.data })).filter((x) => x.id);
        openLinkPickerModal({
            eyebrow: `Visita · ${visit.cliente || 'Cliente'}`, title: 'Vincular a uma proposta', contextText: contexto,
            searchPlaceholder: 'Buscar por cliente, cidade ou foco...', confirmLabel: 'Vincular proposta selecionada', emptyNoun: 'proposta',
            currentCliente: visit.cliente, items: itens(),
            loadMoreLabel: '🔄 Carregar histórico completo de propostas', onLoadMore: async () => { await fetchTudoPropostas(); return itens(); },
            onConfirm: (pid) => vincular('proposta', pid)
        });
    });
    document.getElementById('dl-vinc-funil')?.addEventListener('click', () => {
        const itens = () => (state.funil || []).map((f) => ({ id: fid(f), cliente: f.cliente || '-', tag: [f.foco, f.status].filter(Boolean).join(' · '), cidade: f.cidade, data: f.data })).filter((x) => x.id);
        openLinkPickerModal({
            eyebrow: `Visita · ${visit.cliente || 'Cliente'}`, title: 'Vincular ao Funil', contextText: contexto,
            searchPlaceholder: 'Buscar por cliente, cidade ou foco...', confirmLabel: 'Vincular oportunidade selecionada', emptyNoun: 'oportunidade do Funil',
            currentCliente: visit.cliente, items: itens(),
            loadMoreLabel: '🔄 Carregar histórico completo do Funil', onLoadMore: async () => { await fetchTudoFunil(); return itens(); },
            onConfirm: (id) => vincular('funil', id)
        });
    });

    const verProp = podeVerTela('proposals');
    const verFunil = podeVerTela('funil');
    if (verProp) await ensurePropostasForDedup();
    if (verFunil) await ensureFunilForDedup();
    const contratos = await carregarContratosDoCliente(visit.cliente);
    if (state.currentPage !== 'visit-detail' || String(state.currentVisit?.id) !== String(visit.id)) return;

    const props = verProp ? (state.proposals || []).map(normalizeProposal) : [];
    const funis = verFunil ? (state.funil || []) : [];
    const propVinc = visit.propostaVinculada ? props.find((p) => String(p.id) === String(visit.propostaVinculada)) : null;
    const funilVinc = visit.funilVinculado ? funis.find((f) => fid(f) === String(visit.funilVinculado)) : null;
    const porData = (campo) => (a, b) => (parseDisplayDate(b[campo]) || 0) - (parseDisplayDate(a[campo]) || 0);
    const propsCliente = props.filter((p) => mesmoCliente(p.cliente, visit.cliente) && String(p.id) !== String(visit.propostaVinculada)).sort(porData('data'));
    const funisCliente = funis.filter((f) => mesmoCliente(f.cliente, visit.cliente) && fid(f) !== String(visit.funilVinculado)).sort(porData('data'));

    const linhaProp = (p) => `<button type="button" class="section-link-button" data-dl-abrir-prop="${escapeHtml(p.id)}">${escapeHtml([p.foco || 'Proposta', p.status, p.data].filter(Boolean).join(' · '))}</button>${p.vendedor ? `<span class="dl-vinc-meta">${escapeHtml(p.vendedor)}</span>` : ''}`;
    const linhaFunil = (f) => `<button type="button" class="section-link-button" data-dl-abrir-funil="${escapeHtml(fid(f))}">${escapeHtml([f.foco || 'Oportunidade', f.status, f.data].filter(Boolean).join(' · '))}</button>${f.vendedor ? `<span class="dl-vinc-meta">${escapeHtml(f.vendedor)}</span>` : ''}`;
    const vinculado = (rotulo, item, html, idGuardado) => `
        <p class="dl-subtitulo">${rotulo}</p>
        ${item ? `<div class="dl-vinc-row">${html(item)}</div>`
            : idGuardado ? `<p class="dl-vazio">Vinculada ao registro ${escapeHtml(idGuardado)} (fora do período carregado).</p>`
            : '<p class="dl-vazio">Nenhum vínculo.</p>'}`;
    const outros = (rotulo, lista, html) => lista.length ? `<p class="dl-subtitulo">${rotulo} (${lista.length})</p>${lista.slice(0, 5).map((x) => `<div class="dl-vinc-row">${html(x)}</div>`).join('')}` : '';

    // Sugestão só onde a visita ainda não tem vínculo — nunca troca um que já existe.
    const sugestoes = [
        ...(!visit.propostaVinculada ? propsCliente.slice(0, 3).map((p) => ({ tipo: 'proposta', id: p.id, rotulo: 'Proposta', texto: [p.foco, p.status].filter(Boolean).join(' · '), meta: p.data })) : []),
        ...(!visit.funilVinculado ? funisCliente.slice(0, 3).map((f) => ({ tipo: 'funil', id: fid(f), rotulo: 'Funil', texto: [f.foco, f.status].filter(Boolean).join(' · '), meta: f.data })) : [])
    ];
    const corpo = `
        ${verProp ? vinculado('Proposta vinculada', propVinc, linhaProp, visit.propostaVinculada) : ''}
        ${verFunil ? vinculado('Funil vinculado', funilVinc, linhaFunil, visit.funilVinculado) : ''}
        ${visit.propostaVinculada ? outros('Outras propostas do cliente', propsCliente, linhaProp) : ''}
        ${visit.funilVinculado ? outros('Outras oportunidades do cliente', funisCliente, linhaFunil) : ''}
        ${podeVerTela('contratos') ? `<p class="dl-subtitulo">Contratos do cliente${contratos.length ? ` (${contratos.length})` : ''}</p>${contratosHtml(contratos)}` : ''}
        ${sugestoesHtml(sugestoes)}`;
    const total = (propVinc || visit.propostaVinculada ? 1 : 0) + (funilVinc || visit.funilVinculado ? 1 : 0) + contratos.length;
    const box = document.getElementById('dl-vinculos');
    if (box) box.innerHTML = secaoHtml('Vínculos do cliente', corpo, { contagem: total });

    const anexos = anexosHtml(anexosDeContratos(contratos));
    const boxA = document.getElementById('dl-anexos');
    if (boxA) { boxA.innerHTML = secaoHtml('Anexos', anexos.html, { contagem: anexos.contagem, aberta: anexos.contagem > 0 }); anexos.ligar(boxA); }

    const root = document.getElementById('main-content');
    root.querySelectorAll('[data-dl-abrir-prop]').forEach((b) => b.addEventListener('click', () => navigateTo('proposal-detail', { id: b.dataset.dlAbrirProp })));
    root.querySelectorAll('[data-dl-abrir-funil]').forEach((b) => b.addEventListener('click', () => navigateTo('funil-detail', { id: b.dataset.dlAbrirFunil })));
    box?.querySelectorAll('[data-dl-abrir-contrato]').forEach((b) => b.addEventListener('click', () => navigateTo('contrato-detail', { id: b.dataset.dlAbrirContrato })));

    box?.querySelectorAll('[data-dl-sug]').forEach((b) => b.addEventListener('click', async () => {
        const tipo = b.dataset.dlSug;
        const ok = await confirmar({ titulo: 'Vincular?', texto: `Vincular esta visita ${tipo === 'proposta' ? 'à proposta' : 'à oportunidade do Funil'} de ${visit.cliente}? Você pode desvincular depois no detalhe ${tipo === 'proposta' ? 'da proposta' : 'do Funil'}.`, botao: 'Vincular', perigo: false, icone: '🔗' });
        if (!ok) return;
        b.disabled = true;
        await vincular(tipo, b.dataset.id);
        b.disabled = false;
    }));


}


export async function getVisits(diasParam) {
    const dias = diasParam === 0 ? 0 : (diasParam || state.loadDias || 90);
    const cacheKey = dias === 0 ? 'visits_all' : 'visits';
    // Cache vazio ([]) conta como "sem cache" — senão um refresh incremental
    // (que só busca poucos dias) nunca reconstrói a lista completa, e a tela
    // fica presa vazia até um "Atualizar" manual limpar o cache de verdade.
    const cachedRaw = loadCache(cacheKey);
    const cached = (Array.isArray(cachedRaw) && cachedRaw.length > 0) ? cachedRaw : null;
    const sinceTs = cached ? getSyncTimestamp(cacheKey) : 0;
    const fresh = callAPI('getVisits', { user: state.currentUser, dias: dias, since: sinceTs || undefined })
        .then(function(r) {
            if (r.status === 'success') {
                let merged = (sinceTs && cached) ? mergeById(cached, r.visits || [], 'ID') : (r.visits || []);
                // Preserva itens ainda pendentes de sincronizacao (fila offline) — o
                // servidor ainda nao sabe deles, entao um refresh em segundo plano
                // nao pode fazer eles sumirem da lista antes de sincronizar.
                const pending = (state.visits || []).filter((v) => v._pending);
                if (pending.length) { merged = [...pending, ...merged]; }
                saveCache(cacheKey, merged);
                if (typeof r.serverNow === 'number') { setSyncTimestamp(cacheKey, r.serverNow); }
                state.visitsScope = r.scope || 'all';
                return Object.assign({}, r, { visits: merged });
            }
            return r;
        })
        .catch(function(e) { return { status: 'error', message: e.message }; });
    if (cached) {
        showRefreshIndicator();
        fresh.then(function(r) {
            hideRefreshIndicator();
            if (r.status === 'success' && state.currentPage === 'visits') {
                state.visits = r.visits || [];
                const el = document.getElementById('visits-content');
                if (el) { fillVisitsContent(el, state.visits); }
            }
        });
        return { status: 'success', visits: cached, scope: dias === 0 ? 'all' : dias + 'd' };
    }
    return fresh;
}


export async function getVisitById(id) {
    const existing = state.visits.find((item) => String(item.ID || item.id) === String(id));
    if (existing) {
        return { status: 'success', visit: existing };
    }
    try {
        return await callAPI('getVisitById', { id, user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export async function createVisit(payload) {
    try {
        const tempId = 'temp_' + Date.now();
        const optimisticVisit = {
            ...normalizeVisit({
                ID: tempId,
                'Prospecção': payload.prospeccao,
                'Vendedor/Gerente': payload.vendedorGerente,
                'Data da Visita': payload.dataVisita,
                'Horário': payload.horario,
                'Cliente': payload.cliente,
                'Contato': payload.contato,
                'Cidade': payload.cidade,
                'Área de Atuação': payload.areaAtuacao,
                'Potencial do Cliente': payload.potencialCliente,
                'Tipo da Visita': (payload.tiposVisita || [payload.tipoVisita])[0] || '',
                'Gerência': payload.gerencia,
                'Qual o Veículo?': payload.veiculo,
                'Observação': payload.observacao,
                'TeveDespesas': payload.teveDespesas || '',
                'ValorDespesas': payload.valorDespesas || '',
                // Só a contagem — a foto em si (data URL) nunca vai pro cache
                // da lista, só pra fila offline junto do payload.
                fotosPendentes: Array.isArray(payload.fotos) ? payload.fotos.length : 0
            })
        };
        state.visits = [optimisticVisit, ...listaEmMemoria('visits', 'visits')];
        saveCache('visits', state.visits);

        const result = await attemptOrQueue('createVisit', payload, { entity: 'visits', tempId });

        if (result && result.status === 'success') {
            const realVisit = normalizeVisit(result.visit || (result.visits && result.visits[0]) || payload);
            state.visits = state.visits.map(v => v.id === tempId ? realVisit : v);
            if (Array.isArray(result.visits) && result.visits.length > 1) {
                const extras = result.visits.slice(1).map(v => normalizeVisit(v));
                state.visits = [...extras, ...state.visits];
            }
        } else if (result && result.status === 'queued') {
            optimisticVisit._pending = true;
            state.visits = state.visits.map(v => v.id === tempId ? optimisticVisit : v);
        } else {
            state.visits = state.visits.filter(v => v.id !== tempId);
        }
        saveCache('visits', state.visits);
        return result || { status: 'error', message: 'Erro ao criar visita.' };
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export async function updateVisit(payload) {
    try {
        const result = await callAPI('updateVisit', payload);
        if (result.status === 'success') { saveCache('visits', null); state.visits = []; }
        return result;
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


const OBS_SOFT_LIMIT = 500;

export function initObservacaoField() {
    const textarea = document.getElementById('observacao');
    const counter = document.getElementById('obs-char-counter');
    const dictateBtn = document.getElementById('obs-dictate-btn');
    if (!textarea || !counter) { return; }

    const updateCounter = () => {
        const len = textarea.value.length;
        counter.textContent = `${len}/${OBS_SOFT_LIMIT}`;
        counter.classList.toggle('obs-char-counter-warn', len > OBS_SOFT_LIMIT);
    };
    textarea.addEventListener('input', updateCounter);
    updateCounter();

    const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionCtor || !dictateBtn) { return; }

    dictateBtn.style.display = '';
    let recognition = null;
    let recognizing = false;

    const stopUi = () => {
        recognizing = false;
        dictateBtn.classList.remove('obs-dictate-active');
        dictateBtn.textContent = '🎤 Ditar';
    };

    dictateBtn.addEventListener('click', () => {
        if (recognizing) { recognition?.stop(); return; }
        recognition = new SpeechRecognitionCtor();
        recognition.lang = 'pt-BR';
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;
        recognition.onstart = () => {
            recognizing = true;
            dictateBtn.classList.add('obs-dictate-active');
            dictateBtn.textContent = '🔴 Ouvindo...';
        };
        recognition.onerror = stopUi;
        recognition.onend = stopUi;
        recognition.onresult = (event) => {
            const transcript = Array.from(event.results).map((r) => r[0].transcript).join(' ').trim();
            if (!transcript) { return; }
            const sep = textarea.value.trim() ? ' ' : '';
            textarea.value = (textarea.value.trim() + sep + transcript).trim();
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        };
        recognition.start();
    });
}


export function renderVehicleOptions(selectedValue) {
    return ['Particular', 'Empresa'].map((value) => `
        <label class="radio-pill">
            <input type="radio" name="veiculo" value="${value}" ${value === selectedValue ? 'checked' : ''}>
            <span>${value}</span>
        </label>
    `).join('');
}


export function showMandatoryWhatsappModal(waConfig, visit) {
    return new Promise((resolve) => {
        const msg = buildWhatsappMessage(waConfig.mensagemPadrao, visit);
        const url = `https://wa.me/?text=${encodeURIComponent(msg)}`;
        const isAdminUser = String(state.currentUser?.profile || '').trim().toLowerCase() === 'admin';

        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card">
                <div style="font-size:2rem;margin-bottom:0.75rem">📱</div>
                <h3>Compartilhamento Obrigatório</h3>
                <p>O tipo de visita selecionado exige compartilhamento via WhatsApp antes de continuar.</p>
                <p class="helper-text" style="margin-top:-0.5rem">Direcione esta mensagem ao grupo correto (manutenção, comercial, etc.) antes de enviar.</p>
                <button type="button" id="modal-wa-share" class="primary-button">Abrir WhatsApp</button>
                ${isAdminUser ? `<button type="button" id="modal-wa-copy" class="secondary-button">Copiar texto</button>` : ''}
                <button type="button" id="modal-wa-done" class="secondary-button">Já compartilhei — Continuar</button>
            </div>
        `;
        document.body.appendChild(overlay);

        overlay.querySelector('#modal-wa-share').addEventListener('click', () => {
            openExternal(url);
        });
        overlay.querySelector('#modal-wa-copy')?.addEventListener('click', () => {
            navigator.clipboard?.writeText(msg).then(() => showToast('Texto copiado.'));
        });
        overlay.querySelector('#modal-wa-done').addEventListener('click', () => {
            overlay.remove();
            resolve();
        });
    });
}


export function showScheduleReturnModal(visit) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card">
                <div style="font-size:2rem;margin-bottom:0.75rem">📅</div>
                <h3>Agendar retorno?</h3>
                <p>Deseja programar uma próxima visita para <strong>${escapeHtml(visit.cliente || 'este cliente')}</strong>?</p>
                <button type="button" id="modal-sched-yes" class="primary-button">Sim, agendar</button>
                <button type="button" id="modal-sched-no" class="secondary-button">Não, obrigado</button>
            </div>
        `;
        document.body.appendChild(overlay);

        const close = () => { overlay.remove(); resolve(); };
        overlay.querySelector('#modal-sched-no').addEventListener('click', close);
        overlay.querySelector('#modal-sched-yes').addEventListener('click', () => {
            const defaultDate = new Date();
            defaultDate.setDate(defaultDate.getDate() + 30);
            const card = overlay.querySelector('.modal-card');
            card.innerHTML = `
                <div style="font-size:2rem;margin-bottom:0.75rem">📅</div>
                <h3>Agendar retorno</h3>
                <div class="form-group full-width" style="text-align:left">
                    <label for="sched-data">Data do retorno</label>
                    <input type="date" id="sched-data" value="${defaultDate.toISOString().slice(0, 10)}">
                </div>
                <div class="form-group full-width" style="text-align:left">
                    <label for="sched-obs">Observação (opcional)</label>
                    <textarea id="sched-obs" rows="2" placeholder="Ex: levar amostra, confirmar pedido..."></textarea>
                </div>
                <button type="button" id="modal-sched-save" class="primary-button">Salvar agendamento</button>
                <button type="button" id="modal-sched-cancel" class="secondary-button">Cancelar</button>
            `;
            card.querySelector('#modal-sched-cancel').addEventListener('click', close);
            card.querySelector('#modal-sched-save').addEventListener('click', async () => {
                const btn = card.querySelector('#modal-sched-save');
                const dataVal = card.querySelector('#sched-data').value;
                if (!dataVal) { showToast('Informe a data do retorno.', true); return; }
                const obsVal = card.querySelector('#sched-obs').value.trim();
                setSaving(true, btn, 'Salvando...');
                const result = await callAPI('createAgendamento', {
                    cliente: visit.cliente, cidade: visit.cidade, dataAgendada: dataVal,
                    observacao: obsVal, visitaOrigemId: visit.id, vendedor: visit.vendedorGerente, user: state.currentUser
                });
                if (result && result.status === 'success') {
                    showToast('Retorno agendado com sucesso.');
                    card.innerHTML = `
                        <div style="font-size:2rem;margin-bottom:0.75rem">✅</div>
                        <h3>Retorno agendado</h3>
                        <p>Quer salvar esse compromisso na agenda do seu telefone?</p>
                        <button type="button" id="modal-sched-ics" class="primary-button">Salvar na agenda do telefone</button>
                        <button type="button" id="modal-sched-done" class="secondary-button">Concluir</button>
                    `;
                    card.querySelector('#modal-sched-ics').addEventListener('click', () => {
                        openIcsEvent({
                            title: `Retorno: ${visit.cliente || ''}`,
                            description: obsVal || 'Visita de retorno agendada pelo App de Visitas.',
                            dateStr: dataVal
                        });
                    });
                    card.querySelector('#modal-sched-done').addEventListener('click', close);
                } else {
                    showToast((result && result.message) || 'Erro ao agendar retorno.', true);
                    setSaving(false, btn);
                }
            });
        });
    });
}


// Mesmo estilo do "Agendar retorno" — modal do app, não confirm() nativo.
export function showAddToFunilModal(clienteNome) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card">
                <div style="font-size:2rem;margin-bottom:0.75rem">📊</div>
                <h3>Adicionar ao Funil?</h3>
                <p>Criar uma oportunidade no Funil de Vendas para <strong>${escapeHtml(clienteNome || 'este cliente')}</strong>?</p>
                <button type="button" id="modal-funil-yes" class="primary-button">Sim, adicionar</button>
                <button type="button" id="modal-funil-no" class="secondary-button">Agora não</button>
            </div>
        `;
        document.body.appendChild(overlay);
        const done = (val) => { overlay.remove(); resolve(val); };
        overlay.querySelector('#modal-funil-no').addEventListener('click', () => done(false));
        overlay.querySelector('#modal-funil-yes').addEventListener('click', () => done(true));
    });
}


export async function showCreateAgendamentoModal(onCreated) {
    const formDataResult = await ensureFormData();
    const clientes = (formDataResult.data && formDataResult.data.clientes) || [];
    const vendedoresAll = (formDataResult.data && formDataResult.data.vendedores) || [];
    const NAO_NOTIFICAR = 'Não notificar';
    const notifyOptions = [NAO_NOTIFICAR, ...resolveNotifyOptions(vendedoresAll, state.currentUser)];
    // Só faz sentido exigir a escolha quando existe alguém real pra notificar
    // — sem isso, "Não notificar" seria a única opção da lista, o que não
    // ajuda ninguém.
    const temNotifyReal = notifyOptions.length > 1;

    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-card newag-modal">
                <div class="newag-modal-header">
                    <span class="newag-modal-header-icon" aria-hidden="true">📅</span>
                    <h3>Novo agendamento</h3>
                    <button type="button" class="newag-modal-close" id="newag-close" aria-label="Fechar">✕</button>
                </div>
                <div class="newag-modal-body">
                    <div class="form-group full-width">
                        <label for="newag-cliente">Cliente *</label>
                        <div class="searchable-select">
                            <input type="text" id="newag-cliente" placeholder="Nome do cliente" autocomplete="off">
                            <div class="searchable-select-menu" id="newag-cliente-menu"></div>
                        </div>
                    </div>
                    <div class="form-group full-width">
                        <label for="newag-cidade">Cidade</label>
                        <input type="text" id="newag-cidade" placeholder="Cidade (opcional)">
                    </div>
                    <div class="form-group full-width">
                        <label>Data do retorno *</label>
                        ${datePickerHtml('newag-data', 1)}
                    </div>
                    <div class="form-group full-width">
                        <label class="newag-repetir-row">
                            <input type="checkbox" id="newag-repetir" style="width:auto;min-height:0">
                            🔁 Repetir a cada 30 dias
                            <span class="text-link" role="button" tabindex="0" id="newag-repetir-help-toggle" title="O que é isso?">ⓘ</span>
                        </label>
                    </div>
                    <p class="helper-text" id="newag-repetir-help" hidden style="text-align:left;margin:-0.3rem 0 0.6rem">Pra acompanhar algo por mais tempo (ex.: teste de produto) — cria vários agendamentos de uma vez, um a cada 30 dias, cada um independente.</p>
                    <div class="form-group full-width" id="newag-repetir-group" style="text-align:left;display:none">
                        <label for="newag-repetir-meses">Por quantos meses?</label>
                        <select id="newag-repetir-meses">
                            <option value="2">2 meses (2 lembretes)</option>
                            <option value="3" selected>3 meses (3 lembretes)</option>
                            <option value="6">6 meses (6 lembretes)</option>
                            <option value="12">12 meses (12 lembretes)</option>
                        </select>
                    </div>
                    <div class="form-group full-width" style="text-align:left">
                        <label for="newag-obs">Observação <span class="newag-label-optional">(opcional)</span></label>
                        <textarea id="newag-obs" rows="2" placeholder="Ex: ligar antes de ir..."></textarea>
                    </div>
                    ${temNotifyReal ? `
                    <div class="form-group full-width" style="text-align:left">
                        <div class="newag-notify-head">
                            <label for="newag-notify-search">Notificar usuários *</label>
                            <span class="text-link" role="button" tabindex="0" id="newag-notify-selectall">Selecionar todos</span>
                        </div>
                        <div class="newag-notify-search-row">
                            <input type="text" id="newag-notify-search" class="form-input" placeholder="🔍 Buscar usuário">
                            <span class="newag-notify-count" id="newag-notify-count"></span>
                        </div>
                        <input type="hidden" id="newag-notificar">
                        <div class="newag-chip-list" id="newag-notificar-list">
                            ${notifyOptions.map((nome) => `
                                <button type="button" class="newag-chip" data-value="${escapeHtml(nome)}">
                                    <span class="newag-chip-check" aria-hidden="true">✓</span><span>${escapeHtml(nome)}</span>
                                </button>`).join('')}
                        </div>
                    </div>` : ''}
                </div>
                <div class="newag-modal-footer">
                    <button type="button" class="secondary-button" id="modal-newag-cancel">Cancelar</button>
                    <button type="button" class="primary-button" id="modal-newag-save">Salvar agendamento</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        ligarDatePicker(overlay, 'newag-data');

        // Chips clicáveis (não checkbox) — mesma ideia de sempre (marcar
        // mais de um, "Não notificar" exclusivo), só que em formato de
        // pílula lado a lado em vez de lista vertical, com busca e
        // "Selecionar todos" — mais compacto quando tem muita gente na
        // lista, e deixa mais óbvio que é multi-seleção.
        if (temNotifyReal) {
            const notifyListEl = overlay.querySelector('#newag-notificar-list');
            const notifyHidden = overlay.querySelector('#newag-notificar');
            const notifySearch = overlay.querySelector('#newag-notify-search');
            const notifySelectAll = overlay.querySelector('#newag-notify-selectall');
            const notifyCount = overlay.querySelector('#newag-notify-count');
            const chips = Array.from(notifyListEl.querySelectorAll('.newag-chip'));
            const selected = new Set();

            const sync = () => {
                notifyHidden.value = Array.from(selected).join(',');
                chips.forEach((chip) => chip.classList.toggle('is-checked', selected.has(chip.dataset.value)));
                const n = selected.has(NAO_NOTIFICAR) ? 0 : selected.size;
                notifyCount.textContent = n ? `${n} selecionado${n > 1 ? 's' : ''}` : '';
            };
            chips.forEach((chip) => {
                chip.addEventListener('click', () => {
                    const val = chip.dataset.value;
                    if (val === NAO_NOTIFICAR) {
                        selected.clear();
                        if (!chip.classList.contains('is-checked')) selected.add(val);
                    } else {
                        selected.delete(NAO_NOTIFICAR);
                        if (selected.has(val)) selected.delete(val); else selected.add(val);
                    }
                    sync();
                });
            });
            notifySearch.addEventListener('input', () => {
                const q = notifySearch.value.trim().toLowerCase();
                chips.forEach((chip) => {
                    chip.style.display = !q || chip.dataset.value.toLowerCase().includes(q) ? '' : 'none';
                });
            });
            notifySelectAll.addEventListener('click', () => {
                const visiveisReais = chips.filter((c) => c.dataset.value !== NAO_NOTIFICAR && c.style.display !== 'none');
                const todasMarcadas = visiveisReais.length > 0 && visiveisReais.every((c) => selected.has(c.dataset.value));
                selected.delete(NAO_NOTIFICAR);
                visiveisReais.forEach((c) => { if (todasMarcadas) selected.delete(c.dataset.value); else selected.add(c.dataset.value); });
                sync();
            });
            sync();
        }

        overlay.querySelector('#newag-close').addEventListener('click', () => close());
        overlay.querySelector('#newag-repetir').addEventListener('change', (e) => {
            overlay.querySelector('#newag-repetir-group').style.display = e.target.checked ? '' : 'none';
        });
        overlay.querySelector('#newag-repetir-help-toggle').addEventListener('click', () => {
            const help = overlay.querySelector('#newag-repetir-help');
            help.hidden = !help.hidden;
        });

        // Busca no nome do cliente já cadastrado e autopreenche a cidade —
        // mas aceita texto livre (allowFreeText), já que o agendamento
        // também vale pra prospecção que ainda não tem cadastro.
        initializeSearchableInput({
            input: overlay.querySelector('#newag-cliente'),
            menu: overlay.querySelector('#newag-cliente-menu'),
            items: clientes.map((c) => clienteSearchItem(c)),
            allowFreeText: true,
            onSelect: (value) => {
                const match = findClienteByNome(clientes, value);
                if (match && match.cidade) {
                    overlay.querySelector('#newag-cidade').value = match.cidade;
                }
            }
        });

        const close = () => { overlay.remove(); resolve(); };
        overlay.querySelector('#modal-newag-cancel').addEventListener('click', close);
        overlay.querySelector('#modal-newag-save').addEventListener('click', async () => {
            const btn = overlay.querySelector('#modal-newag-save');
            const clienteVal = overlay.querySelector('#newag-cliente').value.trim();
            const dataVal = overlay.querySelector('#newag-data').value;
            if (!clienteVal) { showToast('Informe o cliente.', true); return; }
            if (!dataVal) { showToast('Informe a data do retorno.', true); return; }
            const notificarVal = overlay.querySelector('#newag-notificar')?.value || '';
            if (temNotifyReal && !notificarVal) { showToast('Escolha quem notificar (ou "Não notificar").', true); return; }
            const cidadeVal = overlay.querySelector('#newag-cidade').value.trim();
            const obsVal = overlay.querySelector('#newag-obs').value.trim();
            const repetir = overlay.querySelector('#newag-repetir').checked;
            const qtd = repetir ? Number(overlay.querySelector('#newag-repetir-meses').value) : 1;

            // Cada checkpoint é um agendamento independente de verdade (não
            // uma "série" com vínculo entre si) — dá pra concluir/cancelar/
            // mudar a data de um sem afetar os outros. Criados em sequência
            // (não em paralelo) porque o Id de cada um é gerado por
            // Date.now() no servidor — paralelo arriscaria colisão.
            const checkpoints = [];
            const dataBase = new Date(dataVal + 'T00:00:00');
            for (let i = 0; i < qtd; i++) {
                const d = new Date(dataBase);
                d.setDate(d.getDate() + i * 30);
                checkpoints.push(d);
            }

            setSaving(true, btn, 'Salvando...');
            const criados = [];
            for (let i = 0; i < checkpoints.length; i++) {
                const obsCheckpoint = qtd > 1
                    ? `${obsVal ? obsVal + ' — ' : ''}Acompanhamento (${i + 1}/${qtd})`
                    : obsVal;
                const r = await callAPI('createAgendamento', {
                    cliente: clienteVal, cidade: cidadeVal,
                    dataAgendada: checkpoints[i].toISOString().slice(0, 10),
                    observacao: obsCheckpoint, user: state.currentUser
                }).catch((e) => ({ status: 'error', message: e.message }));
                if (r && r.status === 'success') {
                    criados.push(r.agendamento);
                } else {
                    showToast((r && r.message) || 'Erro ao criar agendamento.', true);
                    setSaving(false, btn);
                    return;
                }
            }

            // Um só aviso pra tudo (não um por checkpoint) — pedido explícito
            // de poder notificar mais de um usuário; best-effort, não trava a
            // tela nem falha a criação se o push não sair.
            const notificarSelecionados = notificarVal.split(',').filter((v) => v && v !== NAO_NOTIFICAR);
            if (notificarSelecionados.length) {
                const detalhe = checkpoints.length > 1
                    ? `${checkpoints.length} agendamentos, a partir de ${formatDateForDisplay(checkpoints[0])}`
                    : formatDateForDisplay(checkpoints[0]);
                callAPI('notifyRegistroCriado', {
                    destinatarios: notificarSelecionados, tipo: 'agendamento', cliente: clienteVal, detalhe,
                    user: state.currentUser
                }).catch(() => {});
            }

            const card = overlay.querySelector('.modal-card');
            if (criados.length > 1) {
                showToast(`${criados.length} agendamentos criados com sucesso.`);
                card.innerHTML = `
                    <div style="font-size:2rem;margin-bottom:0.75rem">✅</div>
                    <h3>${criados.length} agendamentos criados</h3>
                    <p class="helper-text" style="text-align:left;margin:0 0 0.75rem">${checkpoints.map((d) => escapeHtml(formatDateForDisplay(d))).join(' · ')}</p>
                    <button type="button" class="secondary-button" id="modal-newag-done">Concluir</button>
                `;
                card.querySelector('#modal-newag-done').addEventListener('click', () => {
                    overlay.remove();
                    resolve();
                    if (onCreated) onCreated(criados[0]);
                });
                return;
            }

            showToast('Agendamento criado com sucesso.');
            card.innerHTML = `
                <div style="font-size:2rem;margin-bottom:0.75rem">✅</div>
                <h3>Agendamento criado</h3>
                <p>Quer salvar esse compromisso na agenda do seu telefone?</p>
                <button type="button" id="modal-newag-ics" class="primary-button">Salvar na agenda do telefone</button>
                <button type="button" id="modal-newag-done" class="secondary-button">Concluir</button>
            `;
            card.querySelector('#modal-newag-ics').addEventListener('click', () => {
                openIcsEvent({
                    title: `Retorno: ${clienteVal}`,
                    description: obsVal || 'Agendamento criado pelo App de Visitas.',
                    dateStr: dataVal
                });
            });
            card.querySelector('#modal-newag-done').addEventListener('click', () => {
                overlay.remove();
                resolve();
                if (onCreated) onCreated(criados[0]);
            });
        });
    });
}


export function getWhatsappConfigForVisit(tipoVisita) {
    if (!state.formData || !Array.isArray(state.formData.tiposVisita)) {
        return null;
    }
    return state.formData.tiposVisita.find((item) => item.tipo === tipoVisita && (item.obrigatorio || item.mensagemPadrao));
}


// Observação pro compartilhamento: quem cola uma conversa do WhatsApp na
// visita traz linhas como "[16:02, 03/09/2026] Fulano: texto" — no texto
// enviado isso vira só "texto". Com mais de uma linha, vira lista com
// marcador numa linha própria (fica legível no WhatsApp); uma linha só
// continua inline depois do rótulo. Só afeta o texto compartilhado, não
// o que está salvo.
function observacaoParaCompartilhar(observacao) {
    const linhas = String(observacao || '')
        .split('\n')
        .map((l) => l.replace(/^\s*\[\d{1,2}:\d{2},\s*\d{1,2}\/\d{1,2}\/\d{2,4}\]\s*[^:\n]{1,60}:\s*/, '').trim())
        .filter(Boolean);
    if (linhas.length <= 1) return linhas[0] || '';
    return '\n' + linhas.map((l) => `• ${l}`).join('\n');
}

export function buildWhatsappMessage(template, visit) {
    // Mesmo padrão do compartilhamento do Funil (título em negrito com o
    // cliente). Sem emoji no começo — chegava como caractere quebrado em
    // alguns aparelhos. Linha cujo campo estiver vazio é removida abaixo.
    const defaultTemplate = [
        '*Visita - {{cliente}}*',
        '*Data:* {{dataHora}}',
        '*Vendedor:* {{vendedor}}',
        '*Tipo:* {{tipoVisita}}',
        '*Cidade:* {{cidade}}',
        '*Contato:* {{contato}}',
        '*Prospecção:* {{prospeccao}}',
        '*Observação:* {{observacao}}'
    ].join('\n');
    const messageTemplate = template || defaultTemplate;
    const values = {
        cliente: visit.cliente,
        tipoVisita: visit.tipoVisita,
        observacao: observacaoParaCompartilhar(visit.observacao),
        vendedor: visit.vendedorGerente,
        cidade: visit.cidade,
        contato: visit.contato,
        data: visit.dataVisita,
        horario: visit.horario,
        dataHora: visit.dataVisita ? `${visit.dataVisita}${visit.horario ? ' às ' + visit.horario : ''}` : '',
        // Só aparece quando é prospecção — "Não" não acrescenta nada.
        prospeccao: visit.prospeccao === 'Sim' ? 'Sim' : ''
    };

    // Campo vazio marca a linha; se sobrou só o rótulo ("*Contato:*"), a
    // linha inteira some — vale pro modelo padrão e pros configurados no
    // Admin (Notificações), que usam os mesmos {{campos}}.
    const VAZIO = String.fromCharCode(0);
    const preenchido = messageTemplate.replace(/{{\s*([a-zA-Z]+)\s*}}/g, (_, key) => {
        const v = values[key];
        return (v === undefined || v === null || String(v).trim() === '') ? VAZIO : String(v);
    });
    return preenchido
        .split('\n')
        .filter((line) => {
            if (!line.includes(VAZIO)) return true;
            const resto = line.split(VAZIO).join('').trim();
            return !(resto === '' || /:\*?$/.test(resto));
        })
        .join('\n')
        .split(VAZIO).join('')
        .trim();
}


export function shareVisit(visit) {
    // Mesmo texto do botão de WhatsApp do detalhe, pra não ter dois formatos.
    const lines = buildWhatsappMessage(null, visit);

    if (navigator.share) {
        navigator.share({ title: `Visita - ${visit.cliente || ''}`, text: lines }).catch(() => {});
    } else {
        navigator.clipboard.writeText(lines).then(() => showToast('Visita copiada!')).catch(() => showToast('Não foi possível compartilhar.', true));
    }
}

