import { confirmar } from '../utils/detailLayout.js';
import { state, navegacaoAtiva, navigateTo } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData } from '../api.js';
import { escapeHtml, resolveNotifyOptions, multiCheckFilterFieldHtml, fieldIconSvg, formatDateForInput, formatDateForDisplay, normalizeVisit, visitTypeIcon } from '../utils/format.js';
import { showToast, setSaving, loadingState, addScrollTop, wireMultiCheckFilter, shareWhatsApp } from '../utils/dom.js';
import { addDocumentClickListener } from '../app.js';
import { contarLembretes, situacaoPendente, aplicarContagemLembretes } from '../utils/lembretesStatus.js';
import { initPullToRefresh, ensureStyles, NAV_ICON_SVG, COMODATOS_TELA_ATIVA } from '../utils/ui.js';
import { renderConfirmacoesContratos } from '../utils/contratoConfirmacao.js';
import { TILE_CORES } from './dashboard.js';
import { openComunicadoGeralModal } from './admin.js';

// "Lembretes administrativos" — pedido explícito do Bruno: usar o robô de
// WhatsApp como agenda/lembrete pra cobrar o time administrativo de algo
// (ex.: "comprar tal coisa todo mês", "mandar nota fiscal"), sem misturar
// isso com Agendamentos (que é retorno de visita a cliente, entra nos
// relatórios/contagens de vendedor). Só admin cria; quem está marcado como
// destinatário vê e pode concluir/cancelar o que é dele. Painel no topo
// (pendentes/atrasados/próximos 7 dias), busca + filtros e um modal de criação.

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

// ── Próxima ocorrência (só pra mostrar no card) ──────────────────────────
// Mesma conta do backend (calcularProximaData/podeGerarProxima em
// lib/handlers/lembretesAdmin.js): a próxima sai da data da ocorrência
// ATUAL e respeita o Término. Aqui é só exibição — quem cria a próxima de
// verdade continua sendo o servidor, ao Concluir.
function ultimoDiaDoMesLocal(ano, mesIndex) { return new Date(ano, mesIndex + 1, 0).getDate(); }
function ajustarFimDeSemanaLocal(data, modo) {
    if (!modo || modo === 'manter') return data;
    const dia = data.getDay();
    if (dia !== 0 && dia !== 6) return data;
    const d = new Date(data);
    if (modo === 'adiar') d.setDate(d.getDate() + (dia === 0 ? 1 : 2));
    else if (modo === 'antecipar') d.setDate(d.getDate() - (dia === 0 ? 2 : 1));
    return d;
}
function calcularProximaDataLocal(dataAtual, recorrencia, config) {
    config = config || {};
    let proxima;
    if (recorrencia === 'diaria') {
        proxima = new Date(dataAtual);
        proxima.setDate(proxima.getDate() + 1);
        if (config.apenasUteis) {
            while (proxima.getDay() === 0 || proxima.getDay() === 6) proxima.setDate(proxima.getDate() + 1);
        }
    } else if (recorrencia === 'semanal') {
        const dias = Array.isArray(config.dias) && config.dias.length ? config.dias : [dataAtual.getDay()];
        proxima = new Date(dataAtual);
        for (let i = 0; i < 14; i++) {
            proxima.setDate(proxima.getDate() + 1);
            if (dias.includes(proxima.getDay())) break;
        }
    } else if (recorrencia === 'mensal') {
        const mesSeguinte = dataAtual.getMonth() + 1;
        const ano = dataAtual.getFullYear() + Math.floor(mesSeguinte / 12);
        const mes = mesSeguinte % 12;
        proxima = new Date(ano, mes, Math.min(dataAtual.getDate(), ultimoDiaDoMesLocal(ano, mes)));
    } else if (recorrencia === 'anual') {
        const ano = dataAtual.getFullYear() + 1;
        proxima = new Date(ano, dataAtual.getMonth(), Math.min(dataAtual.getDate(), ultimoDiaDoMesLocal(ano, dataAtual.getMonth())));
    } else if (recorrencia === 'personalizada') {
        const n = Number(config.intervalo) || 1;
        proxima = new Date(dataAtual);
        if (config.unidade === 'semanas') {
            proxima.setDate(proxima.getDate() + n * 7);
        } else if (config.unidade === 'meses') {
            const mesSeguinte = dataAtual.getMonth() + n;
            const ano = dataAtual.getFullYear() + Math.floor(mesSeguinte / 12);
            const mes = ((mesSeguinte % 12) + 12) % 12;
            proxima = new Date(ano, mes, Math.min(dataAtual.getDate(), ultimoDiaDoMesLocal(ano, mes)));
        } else {
            proxima.setDate(proxima.getDate() + n);
        }
    } else {
        return null;
    }
    return ajustarFimDeSemanaLocal(proxima, config.ajusteFimDeSemana);
}
// { proxima: Date|null, ultima: bool } — ultima=true quando o Término não
// deixa gerar outra depois desta.
function proximaOcorrencia(l) {
    if (!l.recorrencia || l.recorrencia === 'nenhuma') return null;
    const atual = parseDisplayDateLocal(l.dataAlvo);
    if (!atual) return null;
    const proxima = calcularProximaDataLocal(atual, l.recorrencia, l.recorrenciaConfig);
    if (!proxima) return null;
    if (l.terminoTipo === 'data') {
        const term = parseDisplayDateLocal(l.terminoData);
        if (term && proxima > term) return { proxima: null, ultima: true };
    } else if (l.terminoTipo === 'ocorrencias') {
        const max = Number(l.terminoOcorrencias) || 0;
        if (max && (Number(l.ocorrenciaNumero) || 1) >= max) return { proxima: null, ultima: true };
    }
    return { proxima, ultima: false };
}
function terminoTexto(l) {
    if (l.terminoTipo === 'data' && l.terminoData) return `até ${l.terminoData}`;
    if (l.terminoTipo === 'ocorrencias' && l.terminoOcorrencias) return `${l.ocorrenciaNumero || 1}ª de ${l.terminoOcorrencias} vezes`;
    return 'sem data de término';
}
function diasRelativos(l) {
    const d = parseDisplayDateLocal(l.dataAlvo);
    if (!d) return '';
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const diff = Math.round((d - hoje) / 86400000);
    if (diff === 0) return 'hoje';
    if (diff === 1) return 'amanhã';
    if (diff === -1) return 'ontem';
    return diff < 0 ? `há ${-diff} dias` : `em ${diff} dias`;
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
    const _navOk = navegacaoAtiva();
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
    if (!_navOk()) return;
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
    const def = COMODATOS_TELA_ATIVA && COMODATO_ORIGEM_LINK[l.origem];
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
    if (COMODATOS_TELA_ATIVA && COMODATO_ORIGEM_LINK[l.origem]) return '';
    return `<button type="button" class="text-link" data-lembrete-whatsapp="${escapeHtml(l.id)}">${fieldIconSvg('send')} Copiar mensagem</button>`;
}

function lembreteCardHtml(l, { isAdmin, podeAgir }) {
    const pendente = l.status === 'Pendente';
    const principais = [];
    if (podeAgir && pendente) {
        principais.push(comodatoOrigemBotaoHtml(l));
        principais.push(lembreteWhatsappBotaoHtml(l));
        principais.push(`<button type="button" class="text-link" data-lembrete-concluir="${escapeHtml(l.id)}">✅ Concluir</button>`);
    }
    if (isAdmin) {
        principais.push(`<button type="button" class="text-link" data-lembrete-editar="${escapeHtml(l.id)}">✏️ Editar</button>`);
    }
    const destrutivas = [];
    if (podeAgir && pendente) {
        destrutivas.push(`<button type="button" class="ag-menu-danger" data-lembrete-cancelar="${escapeHtml(l.id)}">✖ Cancelar lembrete</button>`);
    }
    if (isAdmin) {
        destrutivas.push(`<button type="button" class="ag-menu-danger" data-lembrete-apagar="${escapeHtml(l.id)}">🗑️ Excluir definitivamente</button>`);
    }
    const menuHtml = destrutivas.length ? `
        <div class="visit-agenda-menu-wrap ag-more-wrap">
            <button type="button" class="mini-button ag-more-btn" data-lem-more aria-haspopup="true" aria-expanded="false" aria-label="Mais ações" title="Mais ações">⋯</button>
            <div class="visit-agenda-menu" role="menu">${destrutivas.join('')}</div>
        </div>` : '';

    const situacao = pendente ? situacaoPendente(l) : '';
    const rel = pendente ? diasRelativos(l) : '';
    const repete = l.recorrencia && l.recorrencia !== 'nenhuma';
    let recLinha = '';
    if (repete) {
        const prox = pendente ? proximaOcorrencia(l) : null;
        const proxTxt = !pendente ? '' : prox && prox.proxima
            ? `Próxima: <strong>${escapeHtml(formatDateForDisplay(prox.proxima))}</strong>`
            : prox && prox.ultima ? '<strong>Última ocorrência</strong>' : '';
        recLinha = `<div class="lem-rec">${recorrenciaBadgeHtml(l)}<span>${[proxTxt, 'Termina: ' + escapeHtml(terminoTexto(l))].filter(Boolean).join(' · ')}</span></div>`;
    } else if (l.terminoTipo === 'data' && l.terminoData) {
        recLinha = `<div class="lem-rec">${terminoBadgeHtml(l)}<span>${pendente ? 'Encerra sozinho nessa data' : 'Data de término'}</span></div>`;
    }
    const cls = ['card', 'lem-card'];
    if (situacao) cls.push('lem-' + situacao);
    return `
        <div class="${cls.join(' ')}" data-lembrete-id="${escapeHtml(l.id)}">
            <div class="item-top lem-top">
                <span class="item-name">${escapeHtml(l.texto || '-')}</span>
                <span class="lem-top-right"><span class="status-tag ${statusClass(l)}">${statusLabel(l)}</span>${menuHtml}</span>
            </div>
            <div class="item-meta lem-meta">
                <span>📅 ${escapeHtml(l.dataAlvo || '-')}${rel ? ` <span class="lem-rel">(${escapeHtml(rel)})</span>` : ''}</span>
                <span>👤 ${escapeHtml((l.destinatarios || []).join(', ') || '-')}</span>
            </div>
            ${recLinha}
            ${principais.filter(Boolean).length ? `<div class="lem-actions">${principais.filter(Boolean).join('')}</div>` : ''}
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

// Ocultar/Mostrar os cards de ferramenta (Resumo de visitas, Lembretes por
// pessoa) — preferência só deste aparelho, lembrada entre visitas à tela.
// Oculto só esconde o conteúdo: os campos continuam no DOM (com as mesmas
// escolhas), então nada do Resumo muda.
const FERRAMENTAS_OCULTAS_KEY = 'apv_lembretes_ferramentas_ocultas';
function ferramentasOcultas() {
    try { return (localStorage.getItem(FERRAMENTAS_OCULTAS_KEY) || '').split(',').filter(Boolean); } catch (e) { return []; }
}
function ferramentaOculta(key) { return ferramentasOcultas().includes(key); }
function setFerramentaOculta(key, oculta) {
    const atual = new Set(ferramentasOcultas());
    if (oculta) atual.add(key); else atual.delete(key);
    try { localStorage.setItem(FERRAMENTAS_OCULTAS_KEY, [...atual].join(',')); } catch (e) {}
}
function ferramentaHeadHtml(key, icon, titulo) {
    const oculta = ferramentaOculta(key);
    return `
        <div class="lem-tool-head">
            <p style="margin:0;font-weight:700;display:flex;align-items:center;gap:0.4rem">
                <span class="item-name-icon" aria-hidden="true">${icon}</span>
                ${titulo}
            </p>
            <button type="button" class="mini-button lem-tool-toggle" data-lem-tool-toggle="${key}" aria-expanded="${!oculta}" aria-controls="lem-tool-body-${key}">${oculta ? 'Mostrar' : 'Ocultar'}</button>
        </div>`;
}

function resumoVisitasCardHtml() {
    const { de, ate } = resumoVisitasRangePadrao();
    return `
        <div class="card lem-tool${ferramentaOculta('resumo') ? ' is-collapsed' : ''}" data-lem-tool="resumo" style="margin-bottom:0.75rem">
            ${ferramentaHeadHtml('resumo', fieldIconSvg('clipboard'), 'Resumo de visitas')}
            <div class="lem-tool-body" id="lem-tool-body-resumo"${ferramentaOculta('resumo') ? ' hidden' : ''}>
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
        <div class="card lem-tool${ferramentaOculta('pessoas') ? ' is-collapsed' : ''}" data-lem-tool="pessoas" style="margin-bottom:0.75rem">
            ${ferramentaHeadHtml('pessoas', fieldIconSvg('user'), 'Lembretes por pessoa')}
            <div class="lem-tool-body" id="lem-tool-body-pessoas"${ferramentaOculta('pessoas') ? ' hidden' : ''}>
            <p class="field-helper-text" style="margin:0 0 0.5rem">Copia de uma vez todos os lembretes pendentes de uma pessoa, pra mandar no WhatsApp dela.</p>
            ${linhas}
            </div>
        </div>`;
}

// Filtros da lista — guardados fora do render pra sobreviver ao refresh em
// 2º plano (fillLembretesContent redesenha a tela inteira quando chega a
// lista nova) e às ações (concluir/cancelar/editar).
const FILTROS_PADRAO = { busca: '', responsavel: '', status: 'todos', periodo: 'todos' };
let filtros = { ...FILTROS_PADRAO };
let historicoAberto = false;

const STATUS_OPCOES = [
    ['todos', 'Todos'], ['atrasados', 'Atrasados'], ['hoje', 'Vencem hoje'], ['futuros', 'A vencer']
];
const PERIODO_OPCOES = [
    ['todos', 'Qualquer data'], ['prox7', 'Próximos 7 dias'], ['prox30', 'Próximos 30 dias'], ['mes', 'Este mês']
];

function normalizarBusca(t) {
    return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function passaBuscaResponsavel(l) {
    if (filtros.busca && !normalizarBusca(l.texto).includes(normalizarBusca(filtros.busca))) return false;
    if (filtros.responsavel && !(l.destinatarios || []).some((d) => String(d).trim() === filtros.responsavel)) return false;
    return true;
}

function passaStatusPeriodo(l) {
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const sit = situacaoPendente(l, hoje);
    if (filtros.status === 'atrasados' && sit !== 'atrasado') return false;
    if (filtros.status === 'hoje' && sit !== 'hoje') return false;
    if (filtros.status === 'futuros' && sit !== 'futuro') return false;
    if (filtros.periodo !== 'todos') {
        const d = parseDisplayDateLocal(l.dataAlvo);
        if (!d) return false;
        if (filtros.periodo === 'mes') {
            if (d.getFullYear() !== hoje.getFullYear() || d.getMonth() !== hoje.getMonth()) return false;
        } else {
            const lim = new Date(hoje);
            lim.setDate(lim.getDate() + (filtros.periodo === 'prox7' ? 7 : 30));
            if (d < hoje || d > lim) return false;
        }
    }
    return true;
}

function filtrosAtivos() {
    return filtros.busca || filtros.responsavel || filtros.status !== 'todos' || filtros.periodo !== 'todos';
}

// Qual número do painel corresponde aos filtros atuais (pra destacar).
function painelAtivo() {
    if (filtros.busca || filtros.responsavel) return '';
    if (filtros.status === 'todos' && filtros.periodo === 'todos') return 'pendentes';
    if (filtros.status === 'atrasados' && filtros.periodo === 'todos') return 'atrasados';
    if (filtros.status === 'todos' && filtros.periodo === 'prox7') return 'proximos7';
    return '';
}

function painelHtml(contagem) {
    const ativo = painelAtivo();
    const item = (key, valor, rotulo, extraCls = '') => `
        <button type="button" class="lem-stat ${extraCls}${ativo === key ? ' is-active' : ''}" data-lem-painel="${key}" aria-pressed="${ativo === key}">
            <span class="lem-stat-num">${valor}</span>
            <span class="lem-stat-label">${rotulo}</span>
        </button>`;
    return `
        <div class="lem-painel" role="group" aria-label="Resumo dos lembretes">
            ${item('pendentes', contagem.pendentes, 'Pendentes')}
            ${item('atrasados', contagem.atrasados, contagem.atrasados === 1 ? 'Atrasado' : 'Atrasados', contagem.atrasados ? 'is-danger' : '')}
            ${item('proximos7', contagem.proximos7, 'Próximos 7 dias')}
        </div>`;
}

function filtrosHtml(responsaveis) {
    const opt = (lista, atual) => lista.map(([v, t]) => `<option value="${v}"${atual === v ? ' selected' : ''}>${t}</option>`).join('');
    return `
        <div class="lem-filtros">
            <div class="search-bar-input-group lem-busca">
                <span class="search-bar-icon">🔍</span>
                <input type="search" id="lem-busca" class="form-input" placeholder="Buscar no título do lembrete..." aria-label="Buscar lembretes pelo título" value="${escapeHtml(filtros.busca)}">
            </div>
            <div class="lem-filtros-selects">
                ${responsaveis.length > 1 ? `
                <label class="lem-filtro"><span>Responsável</span>
                    <select id="lem-f-resp"><option value="">Todos</option>${responsaveis.map((r) => `<option value="${escapeHtml(r)}"${filtros.responsavel === r ? ' selected' : ''}>${escapeHtml(r)}</option>`).join('')}</select>
                </label>` : ''}
                <label class="lem-filtro"><span>Status</span>
                    <select id="lem-f-status">${opt(STATUS_OPCOES, filtros.status)}</select>
                </label>
                <label class="lem-filtro"><span>Período</span>
                    <select id="lem-f-periodo">${opt(PERIODO_OPCOES, filtros.periodo)}</select>
                </label>
            </div>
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
    const _buscaComFoco = document.activeElement?.id === 'lem-busca';

    const contagem = contarLembretes(lembretes);
    aplicarContagemLembretes(lembretes);
    const responsaveis = Array.from(new Set(lembretes.flatMap((l) => (l.destinatarios || []).map((d) => String(d).trim())).filter(Boolean)))
        .sort((a, b) => a.localeCompare(b, 'pt-BR'));
    if (filtros.responsavel && !responsaveis.includes(filtros.responsavel)) filtros.responsavel = '';
    const vazio = lembretes.length === 0;

    mainContent.innerHTML = `
        <div class="page-header lem-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.lembretes}" aria-hidden="true">${NAV_ICON_SVG.lembretes}</span>
                <div>
                    <h2>Lembretes</h2>
                    <p class="page-subtitle">Criar, organizar e acompanhar os lembretes da equipe</p>
                </div>
            </div>
            ${isAdmin ? `
            <div class="lem-header-actions">
                <button class="secondary-button" id="btn-comunicado-geral" type="button">📢 Comunicado geral</button>
                <button class="primary-btn" id="btn-new-lembrete" type="button">+ Novo Lembrete</button>
            </div>` : ''}
        </div>
        ${atalhoAFazerHtml(lembretes)}
        ${vazio ? '' : painelHtml(contagem)}
        ${isAdmin ? `<div class="lem-tools">${resumoVisitasCardHtml()}${lembretesPorPessoaCardHtml(lembretes)}</div>` : ''}
        <div id="lem-contratos"></div>
        ${vazio ? `
            <div class="empty-state">
                <span class="empty-state-icon">📌</span>
                <p>Nenhum lembrete ${isAdmin ? 'criado' : 'atribuído a você'} ainda.</p>
            </div>
        ` : `
            <section id="lem-lista-sec" class="lem-lista-sec">
                <div class="lem-lista-head">
                    <p class="section-label" style="margin:0">Pendentes <span id="lem-count" class="lem-count"></span></p>
                    <span class="lem-ordem" title="Ordenação da lista">↑ Atrasados primeiro, depois por data</span>
                </div>
                ${filtrosHtml(responsaveis)}
                <div id="lem-filtros-ativos"></div>
                <div id="lem-lista"></div>
                <div id="lem-hist-wrap"></div>
            </section>
        `}
    `;

    document.getElementById('btn-new-lembrete')?.addEventListener('click', () => openCreateLembreteModal());
    document.getElementById('lem-ir-afazer')?.addEventListener('click', (e) => navigateTo('notificacoes', { tab: e.currentTarget.dataset.tab }));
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

    mainContent.querySelectorAll('[data-lem-tool-toggle]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const key = btn.dataset.lemToolToggle;
            const body = document.getElementById('lem-tool-body-' + key);
            if (!body) return;
            body.hidden = !body.hidden;
            btn.textContent = body.hidden ? 'Mostrar' : 'Ocultar';
            btn.setAttribute('aria-expanded', String(!body.hidden));
            btn.closest('.lem-tool')?.classList.toggle('is-collapsed', body.hidden);
            setFerramentaOculta(key, body.hidden);
        });
    });

    // Pedidos de "confirme que o contrato segue ativo" (lembrete ligado no
    // contrato) — calculados do próprio contrato, não são lembretes gravados.
    renderConfirmacoesContratos(document.getElementById('lem-contratos'));

    if (vazio) return;

    const atualizarPainel = () => {
        const ativo = painelAtivo();
        mainContent.querySelectorAll('[data-lem-painel]').forEach((b) => {
            const on = b.dataset.lemPainel === ativo;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', String(on));
        });
    };

    const renderLista = () => {
        const pendentes = lembretes
            .filter((l) => l.status === 'Pendente' && passaBuscaResponsavel(l) && passaStatusPeriodo(l))
            .sort((a, b) => (parseDisplayDateLocal(a.dataAlvo)?.getTime() || 0) - (parseDisplayDateLocal(b.dataAlvo)?.getTime() || 0));
        const historicoTotal = lembretes.filter((l) => l.status !== 'Pendente');
        const historico = historicoTotal
            .filter(passaBuscaResponsavel)
            .sort((a, b) => (parseDisplayDateLocal(b.dataAlvo)?.getTime() || 0) - (parseDisplayDateLocal(a.dataAlvo)?.getTime() || 0));

        const countEl = document.getElementById('lem-count');
        if (countEl) countEl.textContent = filtrosAtivos() ? `(${pendentes.length} de ${contagem.pendentes})` : `(${contagem.pendentes})`;

        const ativosEl = document.getElementById('lem-filtros-ativos');
        if (ativosEl) ativosEl.innerHTML = filtrosAtivos()
            ? `<p class="lem-filtros-info">Filtrando a lista · <button type="button" class="text-link" id="lem-limpar">Limpar filtros</button></p>` : '';
        document.getElementById('lem-limpar')?.addEventListener('click', () => {
            filtros = { ...FILTROS_PADRAO };
            const b = document.getElementById('lem-busca'); if (b) b.value = '';
            ['lem-f-resp', 'lem-f-status', 'lem-f-periodo'].forEach((id) => { const el = document.getElementById(id); if (el) el.selectedIndex = 0; });
            renderLista();
        });

        const listaEl = document.getElementById('lem-lista');
        if (listaEl) {
            listaEl.innerHTML = pendentes.length
                ? pendentes.map((l) => lembreteCardHtml(l, { isAdmin, podeAgir: podeAgirEm(l) })).join('')
                : `<p class="helper-text" style="text-align:center;padding:0.75rem 0">${contagem.pendentes ? 'Nenhum lembrete pendente com esses filtros.' : 'Nenhum lembrete pendente.'}</p>`;
            bindCardActions(listaEl, mainContent);
        }

        const histEl = document.getElementById('lem-hist-wrap');
        if (histEl) {
            const totalTxt = historico.length === historicoTotal.length ? historicoTotal.length : `${historico.length} de ${historicoTotal.length}`;
            histEl.innerHTML = historicoTotal.length ? `
                <p style="margin:0.9rem 0 0.4rem">
                    <span class="text-link" role="button" tabindex="0" id="lembretes-historico-toggle">${historicoAberto ? '🙈 Ocultar histórico' : `👁️ Mostrar histórico (${totalTxt})`}</span>
                </p>
                <div id="lembretes-historico"${historicoAberto ? '' : ' hidden'}>
                    <p class="lem-hist-legenda">
                        <span><span class="status-tag pedido">Concluído</span> alguém marcou como feito</span>
                        <span><span class="status-tag erro">Encerrado</span> terminou sozinho na data de término</span>
                        <span><span class="status-tag erro">Cancelado</span> cancelado à mão (a série parou)</span>
                    </p>
                    ${historico.length
                        ? historico.map((l) => lembreteCardHtml(l, { isAdmin, podeAgir: false })).join('')
                        : '<p class="helper-text" style="text-align:center;padding:0.5rem 0">Nada no histórico com essa busca.</p>'}
                </div>` : '';
            const toggle = document.getElementById('lembretes-historico-toggle');
            const abrirFechar = () => { historicoAberto = !historicoAberto; renderLista(); };
            toggle?.addEventListener('click', abrirFechar);
            toggle?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrirFechar(); } });
            if (historicoAberto) bindCardActions(histEl, mainContent);
        }
        atualizarPainel();
    };

    // Painel: cada número aplica o filtro correspondente e leva até a lista.
    mainContent.querySelectorAll('[data-lem-painel]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const k = btn.dataset.lemPainel;
            filtros = { ...FILTROS_PADRAO,
                status: k === 'atrasados' ? 'atrasados' : 'todos',
                periodo: k === 'proximos7' ? 'prox7' : 'todos' };
            const b = document.getElementById('lem-busca'); if (b) b.value = '';
            const fr = document.getElementById('lem-f-resp'); if (fr) fr.value = '';
            const fs = document.getElementById('lem-f-status'); if (fs) fs.value = filtros.status;
            const fp = document.getElementById('lem-f-periodo'); if (fp) fp.value = filtros.periodo;
            renderLista();
            document.getElementById('lem-lista-sec')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    });

    const buscaEl = document.getElementById('lem-busca');
    let buscaTimer = null;
    buscaEl?.addEventListener('input', () => {
        clearTimeout(buscaTimer);
        buscaTimer = setTimeout(() => { filtros.busca = buscaEl.value.trim(); renderLista(); }, 200);
    });
    document.getElementById('lem-f-resp')?.addEventListener('change', (e) => { filtros.responsavel = e.target.value; renderLista(); });
    document.getElementById('lem-f-status')?.addEventListener('change', (e) => { filtros.status = e.target.value; renderLista(); });
    document.getElementById('lem-f-periodo')?.addEventListener('change', (e) => { filtros.periodo = e.target.value; renderLista(); });

    addDocumentClickListener((e) => {
        if (!e.target.closest('.ag-more-wrap')) {
            document.querySelectorAll('.lem-card .visit-agenda-menu.is-open').forEach((m) => {
                m.classList.remove('is-open');
                m.previousElementSibling?.setAttribute('aria-expanded', 'false');
            });
        }
    });

    renderLista();
    if (_buscaComFoco && buscaEl) { buscaEl.focus(); buscaEl.setSelectionRange(buscaEl.value.length, buscaEl.value.length); }
}

// Atalho pra Notificações → A fazer: lá ficam, juntos, os retornos e os
// lembretes DA PESSOA que vencem hoje ou estão atrasados.
function meusVencendo(lembretes) {
    const eu = String(state.currentUser?.name || '').trim().toLowerCase();
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    let atrasados = 0, hojeN = 0;
    (lembretes || []).forEach((l) => {
        if (l.status !== 'Pendente') return;
        if (!(l.destinatarios || []).some((d) => String(d).trim().toLowerCase() === eu)) return;
        const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(l.dataAlvo || ''));
        if (!m) return;
        const d = new Date(+m[3], +m[2] - 1, +m[1]);
        if (d < hoje) atrasados++; else if (d.getTime() === hoje.getTime()) hojeN++;
    });
    return { atrasados, hoje: hojeN };
}
function atalhoAFazerHtml(lembretes) {
    const m = meusVencendo(lembretes);
    const n = m.atrasados + m.hoje;
    if (!n) return '';
    const partes = [m.atrasados ? `${m.atrasados} atrasado${m.atrasados > 1 ? 's' : ''}` : '', m.hoje ? `${m.hoje} para hoje` : ''].filter(Boolean).join(' e ');
    return `<button type="button" class="lem-afazer${m.atrasados ? ' is-atrasado' : ''}" id="lem-ir-afazer" data-tab="${m.atrasados ? 'vencidas' : 'hoje'}">
        <span class="lem-afazer-ic" aria-hidden="true">⏰</span>
        <span><b>Você tem ${partes}</b><small>Resolva junto com os retornos em Notificações › A fazer</small></span>
        <span class="lem-afazer-seta" aria-hidden="true">›</span></button>`;
}

// Tocar no cartão (fora dos botões) abre o resumo completo do lembrete:
// título inteiro (o cartão corta), datas, responsáveis, repetição, quem
// criou — e as mesmas ações do cartão.
function abrirResumoLembrete(card) {
    const l = (state.lembretesAdmin || []).find((x) => String(x.id) === String(card.dataset.lembreteId));
    if (!l) return;
    abrirResumoLembreteDe(l, [...card.querySelectorAll('.lem-actions button'), ...card.querySelectorAll('.visit-agenda-menu button')]);
}

// Resumo do lembrete (também usado na Notificações). `acoes` são os botões
// do cartão de origem: o resumo mostra cópias e, ao tocar, clica no original.
export function abrirResumoLembreteDe(l, acoes) {
    ensureStyles('visits');
    document.querySelector('.lem-resumo-fundo')?.remove();
    const pendente = l.status === 'Pendente';
    const rel = pendente ? diasRelativos(l) : '';
    const situacao = pendente ? situacaoPendente(l) : '';
    const repete = l.recorrencia && l.recorrencia !== 'nenhuma';
    let repeticao = '';
    if (repete) {
        const prox = pendente ? proximaOcorrencia(l) : null;
        const proxTxt = prox && prox.proxima ? `Próxima: <strong>${escapeHtml(formatDateForDisplay(prox.proxima))}</strong>` : prox && prox.ultima ? '<strong>Última ocorrência</strong>' : '';
        repeticao = `${recorrenciaBadgeHtml(l)} <span>${[proxTxt, 'Termina: ' + escapeHtml(terminoTexto(l))].filter(Boolean).join(' · ')}</span>`;
    } else if (l.terminoTipo === 'data' && l.terminoData) {
        repeticao = `${terminoBadgeHtml(l)} <span>${pendente ? 'Encerra sozinho nessa data' : 'Data de término'}</span>`;
    }
    const linha = (ic, rot, valor) => valor ? `<div class="lem-res-linha"><span class="lem-res-ic" aria-hidden="true">${ic}</span><div><small>${rot}</small><div>${valor}</div></div></div>` : '';
    const fundo = document.createElement('div');
    fundo.className = 'lem-resumo-fundo';
    fundo.innerHTML = `
        <div class="lem-resumo${situacao ? ' lem-' + situacao : ''}" role="dialog" aria-modal="true" aria-labelledby="lem-res-titulo">
            <div class="lem-res-alca"></div>
            <div class="lem-res-topo">
                <span class="status-tag ${statusClass(l)}">${statusLabel(l)}</span>
                <button type="button" class="lem-res-fechar" aria-label="Fechar">✕</button>
            </div>
            <h3 id="lem-res-titulo" class="lem-res-titulo">${escapeHtml(l.texto || '-')}</h3>
            <div class="lem-res-info">
                ${linha('📅', 'Data', `${escapeHtml(l.dataAlvo || '-')}${rel ? ` <span class="lem-rel">(${escapeHtml(rel)})</span>` : ''}`)}
                ${linha('👤', (l.destinatarios || []).length > 1 ? 'Responsáveis' : 'Responsável', escapeHtml((l.destinatarios || []).join(', ') || '-'))}
                ${repeticao ? linha('🔁', 'Repetição', repeticao) : ''}
                ${linha('✍️', 'Criado por', (l.criadoPorNome || l.criadoPorEmail) ? `${escapeHtml(l.criadoPorNome || l.criadoPorEmail)}${l.criadoEm ? ` <span class="lem-res-sub">em ${escapeHtml(l.criadoEm)}</span>` : ''}` : '')}
                ${!pendente && l.atualizadoEm ? linha('🕐', l.status === 'Concluido' ? 'Concluído em' : 'Atualizado em', escapeHtml(l.atualizadoEm)) : ''}
            </div>
            ${acoes.length ? `<div class="lem-res-acoes">${acoes.map((b, i) => `<button type="button" class="${b.classList.contains('ag-menu-danger') ? 'lem-res-perigo' : (b.hasAttribute('data-lembrete-concluir') || b.hasAttribute('data-pend-concluir')) ? 'lem-res-acao is-principal' : 'lem-res-acao'}" data-i="${i}">${b.innerHTML}</button>`).join('')}</div>` : ''}
        </div>`;
    document.body.appendChild(fundo);
    requestAnimationFrame(() => fundo.classList.add('is-aberto'));
    const fechar = () => { fundo.classList.remove('is-aberto'); document.removeEventListener('keydown', tecla); setTimeout(() => fundo.remove(), 220); };
    const tecla = (e) => { if (e.key === 'Escape') fechar(); };
    document.addEventListener('keydown', tecla);
    fundo.addEventListener('click', (e) => {
        if (e.target === fundo || e.target.closest('.lem-res-fechar')) { fechar(); return; }
        const b = e.target.closest('[data-i]');
        if (!b) return;
        const original = acoes[Number(b.dataset.i)];
        fechar();
        setTimeout(() => original && original.click(), 150);
    });
}

// Ações dos cards (lista de pendentes e histórico) — mesmas de antes; só
// Cancelar/Apagar foram pro menu "⋯" com nome mais claro.
function bindCardActions(root, mainContent) {
    if (!root._lemResumo) {
        root._lemResumo = true;
        root.addEventListener('click', (e) => {
            const card = e.target.closest('.lem-card[data-lembrete-id]');
            if (!card || e.target.closest('button, a, input, select, textarea, label, .visit-agenda-menu-wrap')) return;
            abrirResumoLembrete(card);
        });
    }
    root.querySelectorAll('[data-lem-more]').forEach((b) => {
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
    root.querySelectorAll('[data-lembrete-editar]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const l = (state.lembretesAdmin || []).find((x) => String(x.id) === String(btn.dataset.lembreteEditar));
            if (l) openEditLembreteModal(l);
        });
    });
    root.querySelectorAll('[data-lembrete-comodato-link]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const def = COMODATO_ORIGEM_LINK[btn.dataset.comodatoOrigem];
            if (!def) return;
            const link = `${window.location.origin}/?goto=${def.page}`;
            shareWhatsApp(def.texto + '\n' + link);
        });
    });
    root.querySelectorAll('[data-lembrete-whatsapp]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const l = (state.lembretesAdmin || []).find((x) => String(x.id) === String(btn.dataset.lembreteWhatsapp));
            if (!l) return;
            navigator.clipboard.writeText(lembreteWhatsappTexto(l))
                .then(() => showToast('Mensagem copiada!'))
                .catch(() => showToast('Não foi possível copiar.', true));
        });
    });
    root.querySelectorAll('[data-lembrete-concluir]').forEach((btn) => {
        btn.addEventListener('click', () => atualizarStatusLembrete(btn.dataset.lembreteConcluir, 'Concluido', btn));
    });
    root.querySelectorAll('[data-lembrete-cancelar]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (!(await confirmar({ titulo: 'Cancelar este lembrete?', texto: 'Ele vai para o histórico como "Cancelado". Se ele repete, a série para aqui (não gera a próxima ocorrência).', botao: 'Cancelar lembrete', icone: '⏹️' }))) return;
            atualizarStatusLembrete(btn.dataset.lembreteCancelar, 'Cancelado', btn);
        });
    });
    root.querySelectorAll('[data-lembrete-apagar]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (!(await confirmar({ titulo: 'Excluir este lembrete?', texto: 'Ele some da lista e do histórico. Essa ação não pode ser desfeita. (Pra só parar de cobrar, use "Cancelar lembrete".)', botao: 'Excluir lembrete' }))) return;
            setSaving(true, btn, '');
            const r = await callAPI('deleteLembreteAdmin', { id: btn.dataset.lembreteApagar, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
            if (r && r.status === 'success') {
                state.lembretesAdmin = (state.lembretesAdmin || []).filter((x) => String(x.id) !== String(btn.dataset.lembreteApagar));
                saveCache('lembretesAdmin', state.lembretesAdmin);
                showToast('Lembrete excluído.');
                fillLembretesContent(mainContent, state.lembretesAdmin);
            } else {
                showToast((r && r.message) || 'Não foi possível excluir.', true);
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
    // resolveNotifyOptions tira o próprio usuário (feito pra "notificar
    // outros") — aqui faz sentido mandar o lembrete pra si mesmo (ex.:
    // "Enviar resumo de visitas pro Kadu"), então entra no topo da lista.
    const meuNome = String(state.currentUser?.name || '').trim();
    if (meuNome && !notifyOptions.includes(meuNome)) notifyOptions.unshift(meuNome);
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
                ${editando && (lembrete.criadoPorNome || lembrete.criadoEm) ? `<p class="helper-text lem-criado-por">Criado por <strong>${escapeHtml(lembrete.criadoPorNome || lembrete.criadoPorEmail || '-')}</strong>${lembrete.criadoEm ? ` em ${escapeHtml(lembrete.criadoEm)}` : ''}</p>` : ''}
                <div class="form-group full-width">
                    <label for="lembrete-texto">Lembrete *</label>
                    <textarea id="lembrete-texto" rows="2" placeholder="Ex.: Comprar etiquetas, Enviar nota fiscal da Unimed">${escapeHtml(editando ? lembrete.texto : (prefillTexto || ''))}</textarea>
                </div>
                ${multiCheckFilterFieldHtml('Responsável / destinatário(s) *', 'lembrete-destinatarios')}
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
