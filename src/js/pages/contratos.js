import { state, navigateTo, navegacaoAtiva } from '../app.js';
import { callAPI, saveCache, loadCache, ensureFormData, attemptOrQueue } from '../api.js';
import { escapeHtml, isAdminOrGerenteUser, normalizeContrato, PERIODOS_CONFIRMACAO, periodoConfirmacaoLabel, formatInputDateFromDisplay, filterLabelHtml, multiCheckFilterFieldHtml, clienteSearchItem, findClienteByNome, fieldIconSvg, parseDisplayDate, formatDateForDisplay, lembreteConfirmacaoContrato as lembreteConfirmacaoContratoInfo } from '../utils/format.js';
import {
    debounce, initializeSearchableInput, renderDetailRow, actionIcon, showToast,
    loadingState, skeletonDetail, addScrollTop, setSaving,
    wireMultiCheckFilter, syncMultiCheckFilterLabel, shareWhatsApp, inlineLoading
} from '../utils/dom.js';
import { addDocumentClickListener } from '../app.js';
import { wireCompactFilter, renderFilterChips } from '../utils/compactFilter.js';
import { verAnexoContrato, confirmar } from '../utils/detailLayout.js';
import { initPullToRefresh, renderBreadcrumb, ensureStyles, NAV_ICON_SVG } from '../utils/ui.js';
import { TILE_CORES } from './dashboard.js';

// "anexo" só conta se for um link http(s) de verdade — contratos antigos
// têm texto/rabisco no campo que não abre nada.
function anexoUrl(c) {
    const v = String((c && c.anexo) || '').trim();
    return /^https?:\/\//i.test(v) ? v : '';
}

function situacaoLabel(c) {
    if (c.encerrado) return 'Encerrado';
    if (c.vencido) return 'Vencido';
    if (c.venceEmBreve) return 'Vence em breve';
    return 'Ativo';
}

// ── Situação / prazo relativo / selo (mesmas regras de vencimento de
// sempre — normalizeContrato: vencido < 0 dia, vence em breve 0–30 dias,
// encerrado = Ativo "Nao") ────────────────────────────────────────────────
function tipoContrato(c) {
    if (c.encerrado) return 'encerrado';
    if (c.vencido) return 'vencido';
    if (c.venceEmBreve) return 'vence';
    return 'ativo';
}
const SELO = {
    vencido: { cls: 'erro', txt: 'Vencido' },
    vence: { cls: 'manutencao', txt: 'Vencendo' },
    ativo: { cls: 'pedido', txt: 'Ativo' },
    encerrado: { cls: 'ct2-selo-cinza', txt: 'Encerrado' }
};
// Data de encerramento: o app grava uma linha "Encerrado em dd/mm/aaaa" na
// Obs ao encerrar (não existe coluna própria pra isso — ver encerrarContrato).
function dataEncerramento(c) {
    const m = String(c.obs || '').match(/Encerrado em (\d{2}\/\d{2}\/\d{4})/g);
    return m ? m[m.length - 1].replace('Encerrado em ', '') : '';
}
function prazoRelativo(c) {
    const t = tipoContrato(c);
    if (t === 'encerrado') { const d = dataEncerramento(c); return d ? `encerrou em ${d}` : 'encerrado'; }
    const n = c.diasRestantes;
    if (n === null || n === undefined) return 'sem data de fim';
    if (n < 0) return n === -1 ? 'venceu ontem' : `venceu há ${Math.abs(n)} dias`;
    if (n === 0) return 'vence hoje';
    if (n === 1) return 'vence amanhã';
    return `vence em ${n} dias`;
}
function hojeBr() {
    const d = new Date();
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}
function brDeIso(iso) { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; }
function addMesesIso(fimBr, meses) {
    const base = fimBr && fimBr.includes('/') ? (() => { const [d, m, y] = fimBr.split('/').map(Number); return new Date(y, m - 1, d); })() : new Date();
    const alvo = new Date(base.getFullYear(), base.getMonth() + meses, 1);
    const ultimo = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate();
    alvo.setDate(Math.min(base.getDate(), ultimo));
    return formatDateForInputLocal(alvo);
}
function formatDateForInputLocal(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

// Salva um pedaço do contrato e atualiza a lista em memória + cache do
// aparelho (antes o cache era só apagado e a tela piscava vazia).
async function salvarContrato(c, campos) {
    const r = await attemptOrQueue('updateContrato', { id: c.id, ...campos, user: state.currentUser }, { entity: 'contratos', tempId: String(c.id) }).catch(() => null);
    if (!(r && (r.status === 'success' || r.status === 'queued'))) return r || { status: 'error' };
    const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(c.id));
    const novo = r.contrato || { ...(idx >= 0 ? state.contratos[idx] : {}), ...campos };
    if (idx >= 0) state.contratos[idx] = novo;
    if (Array.isArray(state.contratos) && state.contratos.length) saveCache('contratos', state.contratos);
    else saveCache('contratos', null);
    return r;
}
function notaObs(c, texto) {
    const linha = `${hojeBr()} - ${texto} (${state.currentUser?.name || ''})`;
    return (c.obs ? String(c.obs).trimEnd() + '\n' : '') + linha;
}

function abrirModalContrato({ titulo, icone, corpo, botao, perigo = false, onConfirm }) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card newag-modal ct2-modal" role="dialog" aria-modal="true">
            <div class="newag-modal-header">
                <span class="newag-modal-header-icon" aria-hidden="true">${icone}</span>
                <h3>${titulo}</h3>
                <button type="button" class="newag-modal-close" data-ct2-fechar aria-label="Fechar">✕</button>
            </div>
            <div class="newag-modal-body">${corpo}</div>
            <div class="newag-modal-footer">
                <button type="button" class="secondary-button" data-ct2-fechar>Cancelar</button>
                <button type="button" class="primary-button${perigo ? ' ct2-btn-perigo' : ''}" id="ct2-confirmar">${botao}</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    const fechar = () => overlay.remove();
    overlay.querySelectorAll('[data-ct2-fechar]').forEach((b) => b.addEventListener('click', fechar));
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) fechar(); });
    overlay.querySelector('#ct2-confirmar').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        setSaving(true, btn, 'Salvando...');
        const ok = await onConfirm(overlay).catch((err) => { showToast(err.message || 'Erro ao salvar.', true); return false; });
        if (ok) fechar(); else setSaving(false, btn);
    });
    return overlay;
}

const MOTIVOS_ENCERRAMENTO = ['Término do prazo', 'Cancelamento', 'Inadimplência', 'Substituição', 'Erro de cadastro', 'Outro'];

// Encerrar com confirmação: data, motivo, observação e o resumo do que muda.
// Sem coluna própria pra data/motivo (não mexe no esquema): fica registrado
// numa linha da Obs, que é o histórico do contrato.
function encerrarContrato(c, onDone) {
    abrirModalContrato({
        titulo: 'Encerrar contrato', icone: '🛑', botao: 'Encerrar contrato', perigo: true,
        corpo: `
            <p class="ct2-modal-cliente"><strong>${escapeHtml(c.cliente || 'Cliente')}</strong>${c.unidade ? ' — ' + escapeHtml(c.unidade) : ''}${c.fim ? ` · fim ${escapeHtml(c.fim)}` : ''}</p>
            <div class="form-group full-width">
                <label for="ct2-enc-data">Data de encerramento *</label>
                <input type="date" id="ct2-enc-data" value="${formatDateForInputLocal(new Date())}">
            </div>
            <div class="form-group full-width">
                <label for="ct2-enc-motivo">Motivo *</label>
                <select id="ct2-enc-motivo">
                    <option value="">Selecione</option>
                    ${MOTIVOS_ENCERRAMENTO.map((m) => `<option value="${m}">${m}</option>`).join('')}
                </select>
            </div>
            <div class="form-group full-width">
                <label for="ct2-enc-obs">Observação</label>
                <textarea id="ct2-enc-obs" rows="2" placeholder="Opcional"></textarea>
            </div>
            <div class="ct2-resumo">
                <strong>O que vai mudar</strong>
                <ul>
                    <li><b>Status:</b> ${escapeHtml(situacaoLabel(c))} → Encerrado (vai pra seção Encerrados).</li>
                    <li><b>Vencimento:</b> para de cobrar vencimento e aviso em todo o app (lista, Início e WhatsApp).</li>
                    <li><b>Renovação:</b> não renova; a data de fim${c.fim ? ` (${escapeHtml(c.fim)})` : ''} fica como está.</li>
                    <li><b>Histórico:</b> o contrato continua guardado, com anexos e renovações; a data e o motivo ficam registrados nas observações. Dá pra desfazer com "Retomar contrato".</li>
                </ul>
            </div>`,
        onConfirm: async (ov) => {
            const dataIso = ov.querySelector('#ct2-enc-data').value;
            const motivo = ov.querySelector('#ct2-enc-motivo').value;
            const obs = ov.querySelector('#ct2-enc-obs').value.trim();
            if (!dataIso) { showToast('Informe a data de encerramento.', true); return false; }
            if (!motivo) { showToast('Escolha o motivo.', true); return false; }
            const r = await salvarContrato(c, { ativo: 'Nao', obs: notaObs(c, `Encerrado em ${brDeIso(dataIso)}. Motivo: ${motivo}${obs ? ' — ' + obs : ''}`) });
            if (!(r && (r.status === 'success' || r.status === 'queued'))) { showToast((r && r.message) || 'Não foi possível encerrar.', true); return false; }
            showToast('Contrato encerrado.');
            onDone && onDone();
            return true;
        }
    });
}

function retomarContrato(c, onDone) {
    abrirModalContrato({
        titulo: 'Retomar contrato', icone: '↩️', botao: 'Retomar contrato',
        corpo: `
            <p class="ct2-modal-cliente"><strong>${escapeHtml(c.cliente || 'Cliente')}</strong>${dataEncerramento(c) ? ` · encerrado em ${escapeHtml(dataEncerramento(c))}` : ''}</p>
            <p class="helper-text" style="text-align:left">Use pra corrigir um encerramento feito por engano. O contrato volta a ficar ativo e a contar o vencimento normalmente${c.fim ? ` (fim ${escapeHtml(c.fim)})` : ''}. O encerramento anterior continua registrado nas observações.</p>`,
        onConfirm: async () => {
            const r = await salvarContrato(c, { ativo: 'Sim', obs: notaObs(c, 'Retomado (encerramento desfeito)') });
            if (!(r && (r.status === 'success' || r.status === 'queued'))) { showToast((r && r.message) || 'Não foi possível retomar.', true); return false; }
            showToast('Contrato retomado.');
            onDone && onDone();
            return true;
        }
    });
}

// Renovar = nova data de fim. O servidor já guarda "de → para" no histórico
// de renovações (handleUpdateContrato) — as anteriores continuam lá.
function renovarContrato(c, onDone) {
    const sugestao = addMesesIso(c.fim, 12);
    abrirModalContrato({
        titulo: 'Renovar contrato', icone: '🔄', botao: 'Renovar',
        corpo: `
            <p class="ct2-modal-cliente"><strong>${escapeHtml(c.cliente || 'Cliente')}</strong>${c.fim ? ` · fim atual ${escapeHtml(c.fim)}` : ''}</p>
            <div class="form-group full-width">
                <label for="ct2-ren-fim">Nova data de fim *</label>
                <input type="date" id="ct2-ren-fim" value="${sugestao}">
                <div class="ct2-atalhos">
                    ${[6, 12, 24].map((m) => `<button type="button" class="pill" data-ct2-meses="${m}">+${m} meses</button>`).join('')}
                </div>
            </div>
            <div class="form-group full-width">
                <label for="ct2-ren-obs">Observação</label>
                <textarea id="ct2-ren-obs" rows="2" placeholder="Opcional"></textarea>
            </div>
            <p class="helper-text" style="text-align:left">A renovação entra no histórico do contrato (${(c.renovacoes || []).length ? `já tem ${c.renovacoes.length} renovação(ões) registrada(s), que continuam lá` : 'primeira renovação registrada'}).</p>`,
        onConfirm: async (ov) => {
            const fimIso = ov.querySelector('#ct2-ren-fim').value;
            if (!fimIso) { showToast('Informe a nova data de fim.', true); return false; }
            if (c.fim && brDeIso(fimIso) === c.fim) { showToast('A nova data é igual à atual.', true); return false; }
            const obs = ov.querySelector('#ct2-ren-obs').value.trim();
            const campos = { fim: fimIso };
            if (obs) campos.obs = notaObs(c, `Renovado até ${brDeIso(fimIso)} — ${obs}`);
            const r = await salvarContrato(c, campos);
            if (!(r && (r.status === 'success' || r.status === 'queued'))) { showToast((r && r.message) || 'Não foi possível renovar.', true); return false; }
            showToast(`Contrato renovado até ${brDeIso(fimIso)}.`);
            onDone && onDone();
            return true;
        }
    }).querySelectorAll('[data-ct2-meses]').forEach((b) => b.addEventListener('click', () => {
        document.getElementById('ct2-ren-fim').value = addMesesIso(c.fim, Number(b.dataset.ct2Meses));
    }));
}

// Lembrete de "confirme que segue ativo": desativado, mensal, bimestral,
// semestral ou a cada N dias (PERIODOS_CONFIRMACAO em format.js). O
// servidor guarda o intervalo em dias (ConfirmacaoIntervalo) e o cron
// diário manda o pedido quando passar esse tanto desde a última
// confirmação/pedido.

function lembreteConfirmacaoContrato(c, onDone) {
    const ativo = c.confirmacaoPeriodica === 'Sim';
    const atual = Number(c.confirmacaoIntervalo) || 30;
    const ehPadrao = PERIODOS_CONFIRMACAO.some((p) => p.dias === atual);
    const marcado = !ativo ? '0' : ehPadrao ? String(atual) : 'custom';
    const opcao = (valor, texto, dica) => `
        <label class="radio-pill"><input type="radio" name="ct2-periodo" value="${valor}" ${marcado === valor ? 'checked' : ''}><span>${texto}${dica ? ` <small>${dica}</small>` : ''}</span></label>`;
    const overlay = abrirModalContrato({
        titulo: 'Lembrete de confirmação', icone: '🔔', botao: 'Salvar',
        corpo: `
            <p class="ct2-modal-cliente"><strong>${escapeHtml(c.cliente || 'Cliente')}</strong>${c.unidade ? ' — ' + escapeHtml(c.unidade) : ''}</p>
            <p class="helper-text" style="text-align:left">De quanto em quanto tempo ${c.vendedor ? escapeHtml(c.vendedor) : 'o vendedor'} recebe o aviso pra confirmar que este contrato segue ativo.</p>
            <div class="radio-group ct2-periodos">
                ${opcao('0', 'Desativado')}
                ${PERIODOS_CONFIRMACAO.map((p) => opcao(String(p.dias), p.nome, `${p.dias} dias`)).join('')}
                ${opcao('custom', 'Personalizado')}
            </div>
            <div class="form-group full-width" id="ct2-periodo-custom" ${marcado === 'custom' ? '' : 'hidden'}>
                <label for="ct2-periodo-dias">A cada quantos dias?</label>
                <input type="number" id="ct2-periodo-dias" min="7" max="730" step="1" inputmode="numeric" value="${ehPadrao ? 90 : atual}">
                <p class="field-helper-text">Entre 7 e 730 dias. Ex.: 90 = trimestral, 365 = anual.</p>
            </div>`,
        onConfirm: async (ov) => {
            const escolha = ov.querySelector('input[name="ct2-periodo"]:checked')?.value;
            if (!escolha) { showToast('Escolha uma opção.', true); return false; }
            let campos;
            if (escolha === '0') campos = { confirmacaoPeriodica: 'Nao' };
            else {
                const dias = escolha === 'custom' ? Math.round(Number(ov.querySelector('#ct2-periodo-dias').value)) : Number(escolha);
                if (!Number.isFinite(dias) || dias < 7 || dias > 730) { showToast('Informe um intervalo entre 7 e 730 dias.', true); return false; }
                campos = { confirmacaoPeriodica: 'Sim', confirmacaoIntervalo: dias };
            }
            const r = await salvarContrato(c, campos);
            if (!(r && (r.status === 'success' || r.status === 'queued'))) { showToast((r && r.message) || 'Não foi possível salvar o lembrete.', true); return false; }
            showToast(campos.confirmacaoPeriodica === 'Nao'
                ? 'Lembrete de confirmação desativado.'
                : `Lembrete ${periodoConfirmacaoLabel(campos.confirmacaoIntervalo)} ativado para este contrato.`);
            onDone && onDone();
            return true;
        }
    });
    const customWrap = overlay.querySelector('#ct2-periodo-custom');
    overlay.querySelectorAll('input[name="ct2-periodo"]').forEach((r) => r.addEventListener('change', () => {
        customWrap.hidden = r.value !== 'custom' || !r.checked;
        if (!customWrap.hidden) overlay.querySelector('#ct2-periodo-dias').focus();
    }));
}

async function pausarContrato(c, onDone) {
    const novo = c.pausado === 'Sim' ? 'Nao' : 'Sim';
    const r = await salvarContrato(c, { pausado: novo });
    if (r && (r.status === 'success' || r.status === 'queued')) { showToast(novo === 'Sim' ? 'Cobrança pausada.' : 'Cobrança retomada.'); onDone && onDone(); }
    else showToast((r && r.message) || 'Não foi possível salvar.', true);
}

// Botão "Confirmar que segue ativo": depois de confirmar, vira o selo
// "✓ Confirmado em dd/mm" até o próximo pedido de confirmação (ou, sem
// lembrete ligado, por 30 dias). Tocar no selo confirma de novo.
function confirmarAtivoHtml(c) {
    const ultima = parseDisplayDate(c.confirmadoAtivoEm);
    const lembrete = lembreteConfirmacaoContratoInfo(c);
    let precisa = !ultima;
    if (!precisa && lembrete) precisa = !!lembrete.aguardando;
    else if (!precisa) { const lim = new Date(ultima); lim.setDate(lim.getDate() + 30); precisa = Date.now() > lim.getTime(); }
    if (precisa) return '<button type="button" class="mini-button" data-ct2-acao="confirmar-ativo">✓ Confirmar que segue ativo</button>';
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const u = new Date(ultima); u.setHours(0, 0, 0, 0);
    const quando = u.getTime() === hoje.getTime() ? 'hoje' : 'em ' + escapeHtml(String(c.confirmadoAtivoEm).slice(0, 5));
    const prox = lembrete && lembrete.data ? ` · próxima em ${escapeHtml(formatDateForDisplay(lembrete.data).slice(0, 5))}` : '';
    return `<button type="button" class="mini-button ct2-confirmado" data-ct2-acao="confirmar-ativo" title="Já confirmado. Toque para confirmar de novo.">✓ Confirmado ${quando}${prox}</button>`;
}

function textoWhatsAppContrato(c) {
    return [
        `*Contrato — ${c.cliente || '-'}*${c.unidade ? ` (${c.unidade})` : ''}`,
        c.cidade ? `Cidade: ${c.cidade}` : '',
        c.vendedor ? `Vendedor: ${c.vendedor}` : '',
        c.inicio ? `Início: ${c.inicio}` : '',
        c.fim ? `Fim: ${c.fim} (${prazoRelativo(c)})` : '',
        `Situação: ${situacaoLabel(c)}${c.pausado === 'Sim' ? ' · cobrança pausada' : ''}`,
        anexoUrl(c) ? `Contrato: ${anexoUrl(c)}` : ''
    ].filter(Boolean).join('\n');
}

async function apagarContrato(c, onDone) {
    if (!(await confirmar({ titulo: 'Apagar este contrato?', texto: 'Some da lista e do histórico e não dá pra desfazer. Pra só parar de cobrar, use "Encerrar".', botao: 'Apagar contrato', resumo: c.cliente || 'Cliente' }))) return;
    const result = await callAPI('deleteContrato', { id: c.id, user: state.currentUser }).catch((e) => ({ status: 'error', message: e.message }));
    if (result && result.status === 'success') {
        state.contratos = (state.contratos || []).filter((x) => String(x.id || x.Id) !== String(c.id));
        saveCache('contratos', state.contratos);
        showToast('Contrato apagado.');
        onDone && onDone();
    } else {
        showToast((result && result.message) || 'Não foi possível apagar o contrato.', true);
    }
}

// Itens do menu "⋯" (cartão e detalhe). `naDetalhe` tira o que já está
// visível no cabeçalho do detalhe.
function menuAcoesHtml(c, { naDetalhe = false } = {}) {
    const isAdmin = (state.currentUser?.profile || '').toLowerCase() === 'admin';
    const itens = [];
    if (naDetalhe && !c.encerrado) itens.push(`<button type="button" data-ct2-acao="pausar">${c.pausado === 'Sim' ? '▶️ Retomar cobrança' : '⏸️ Pausar cobrança'}</button>`);
    if (isAdmin && !c.encerrado) itens.push('<button type="button" data-ct2-acao="lembrete">🔔 Enviar lembrete</button>');
    itens.push('<button type="button" data-ct2-acao="visita">📋 Registrar visita</button>');
    if (c.cliente && !naDetalhe) itens.push('<button type="button" data-ct2-acao="c360">👤 Ver cliente 360</button>');
    if (anexoUrl(c)) itens.push('<button type="button" data-ct2-acao="pdf">📄 Baixar PDF do contrato</button>');
    itens.push('<button type="button" data-ct2-acao="whatsapp">💬 WhatsApp</button>');
    if (state.canDelete) itens.push('<button type="button" class="ag-menu-danger" data-ct2-acao="apagar">🗑️ Apagar definitivamente</button>');
    return `
        <div class="visit-agenda-menu-wrap ag-more-wrap">
            <button type="button" class="mini-button ag-more-btn" data-ct2-more aria-haspopup="true" aria-expanded="false" aria-label="Mais ações" title="Mais ações">⋯</button>
            <div class="visit-agenda-menu" role="menu">${itens.join('')}</div>
        </div>`;
}

// Liga os botões de ação (visíveis + menu ⋯) dentro de `root`.
// getC(id) devolve o contrato normalizado; refresh() redesenha a tela.
function ligarAcoesContrato(root, getC, refresh) {
    root.querySelectorAll('[data-ct2-more]').forEach((b) => {
        const menu = b.nextElementSibling;
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            const abrir = !menu.classList.contains('is-open');
            document.querySelectorAll('.ag-more-wrap .visit-agenda-menu.is-open').forEach((m) => { m.classList.remove('is-open'); m.previousElementSibling?.setAttribute('aria-expanded', 'false'); });
            menu.classList.toggle('is-open', abrir);
            b.setAttribute('aria-expanded', String(abrir));
        });
        menu.addEventListener('click', () => { menu.classList.remove('is-open'); b.setAttribute('aria-expanded', 'false'); }, true);
    });
    root.querySelectorAll('[data-ct2-acao]').forEach((b) => b.addEventListener('click', async (e) => {
        e.stopPropagation();
        const c = getC(b.closest('[data-ct2-id]')?.dataset.ct2Id);
        if (!c) return;
        const acao = b.dataset.ct2Acao;
        if (acao === 'encerrar') encerrarContrato(c, refresh);
        else if (acao === 'retomar') retomarContrato(c, refresh);
        else if (acao === 'renovar') renovarContrato(c, refresh);
        else if (acao === 'pausar') { setSaving(true, b, ''); await pausarContrato(c, refresh); setSaving(false, b); }
        else if (acao === 'confirmar-ativo') {
            setSaving(true, b, '');
            const r = await salvarContrato(c, { confirmarAtivo: true });
            setSaving(false, b);
            if (r && (r.status === 'success' || r.status === 'queued')) {
                showToast(r.status === 'queued' ? 'Confirmação salva e será enviada quando houver conexão.' : 'Contrato confirmado como ativo.');
                refresh();
            } else showToast((r && r.message) || 'Não foi possível confirmar o contrato.', true);
        }
        else if (acao === 'lembrete-confirmacao') lembreteConfirmacaoContrato(c, refresh);
        else if (acao === 'lembrete') {
            const { openCreateLembreteModal } = await import('./lembretes.js');
            openCreateLembreteModal(`Contrato ${c.cliente}${c.unidade ? ' — ' + c.unidade : ''}: ${c.fim ? prazoRelativo(c) + ' (' + c.fim + ')' : 'conferir vencimento'}. Providenciar renovação.`, 'nenhuma', null, c.vendedor ? [c.vendedor] : []);
        }
        else if (acao === 'visita') navigateTo('visit-new', { prefill: { Cliente: c.cliente || '', Cidade: c.cidade || '' } });
        else if (acao === 'c360') navigateTo('cliente-360', { cliente: c.cliente });
        else if (acao === 'pdf') verAnexoContrato(anexoUrl(c));
        else if (acao === 'whatsapp') shareWhatsApp(textoWhatsAppContrato(c));
        else if (acao === 'apagar') apagarContrato(c, () => refresh('apagar'));
    }));
}

const ANEXO_MIME_RE = /^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/;

// "Outros anexos" (aditivos, comprovantes...) — complementa o campo Anexo
// (singular, o contrato principal). Lista re-renderizada por completo a
// cada mudança; quem chama decide o que fazer ao remover (só tirar do
// array local, ou já persistir — ver renderContratoDetailPage).
// `principalUrl` (string ou função) marca o item que é o contrato principal
// hoje; `onPrincipal(i, item)` liga o botão "Tornar principal" nos outros.
// Ícone do arquivo pela extensão do nome (PDF vermelho, Word azul, resto cinza).
function tipoArquivoBadge(nome) {
    const ext = (String(nome || '').match(/\.([a-z0-9]{2,5})$/i) || [])[1]?.toLowerCase() || '';
    if (ext === 'pdf') return '<span class="ct-arq-ico is-pdf">PDF</span>';
    if (ext === 'doc' || ext === 'docx') return '<span class="ct-arq-ico is-doc">DOC</span>';
    if (ext && ext.length <= 4) return `<span class="ct-arq-ico">${escapeHtml(ext.toUpperCase())}</span>`;
    return '<span class="ct-arq-ico">📄</span>';
}

// Versão em lista (tela de detalhe): todos os arquivos do contrato, o
// principal primeiro; tocar na linha abre o arquivo, ⭐ e 🗑 ficam à direita.
function renderAnexosLista(wrapEl, anexos, { onRemove, onPrincipal, principalUrl, principalNome, countEl } = {}) {
    if (!wrapEl) return;
    const principal = String(principalUrl || '').trim();
    const linhas = anexos.map((a, i) => ({ a, i, ehPrincipal: !!principal && a.url === principal }));
    if (principal && !linhas.some((l) => l.ehPrincipal)) linhas.unshift({ a: { nome: principalNome || 'Contrato principal', url: principal }, i: -1, ehPrincipal: true });
    linhas.sort((x, y) => Number(y.ehPrincipal) - Number(x.ehPrincipal));
    if (countEl) countEl.textContent = linhas.length ? String(linhas.length) : '';
    wrapEl.innerHTML = linhas.length
        ? `<ul class="ct-arq-lista">${linhas.map(({ a, i, ehPrincipal }) => {
            const meta = [ehPrincipal ? `<b class="ct-arq-principal">⭐ ${a.nome && a.nome !== 'Contrato principal' ? 'Contrato principal' : 'Principal'}</b>` : '', a.origem ? escapeHtml(a.origem) : '', a.data ? escapeHtml(a.data) : ''].filter(Boolean).join(' · ');
            return `
            <li class="ct-arq-item${ehPrincipal ? ' is-principal' : ''}">
                <button type="button" class="ct-arq-abrir" data-arq-url="${escapeHtml(a.url || '')}" title="Abrir arquivo">
                    ${tipoArquivoBadge(a.nome)}
                    <span class="ct-arq-txt"><span class="ct-arq-nome">${escapeHtml(a.nome || 'Anexo')}</span>${meta ? `<small class="ct-arq-meta">${meta}</small>` : ''}</span>
                </button>
                ${onPrincipal && !ehPrincipal ? `<button type="button" class="ct-arq-btn" data-anexo-principal="${i}" title="Tornar contrato principal" aria-label="Tornar contrato principal">⭐</button>` : ''}
                ${onRemove && !ehPrincipal ? `<button type="button" class="ct-arq-btn is-del" data-anexo-del="${i}" title="Remover arquivo" aria-label="Remover arquivo">🗑</button>` : ''}
            </li>`;
        }).join('')}</ul>`
        : `<p class="helper-text ct-anexos-empty">Nenhum arquivo anexado ainda.</p>`;
    wrapEl.querySelectorAll('[data-arq-url]').forEach((btn) => {
        btn.addEventListener('click', () => verAnexoContrato(btn.dataset.arqUrl));
    });
    wrapEl.querySelectorAll('[data-anexo-principal]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const i = Number(btn.dataset.anexoPrincipal);
            const item = anexos[i];
            if (!item || !onPrincipal) return;
            if (!(await confirmar({ titulo: 'Tornar contrato principal?', texto: 'Ele passa a ser o arquivo que abre em "Ver contrato". O principal de hoje continua na lista.', botao: 'Tornar principal', resumo: item.nome || 'anexo' }))) return;
            await onPrincipal(i, item, btn);
        });
    });
    wrapEl.querySelectorAll('[data-anexo-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const i = Number(btn.dataset.anexoDel);
            const item = anexos[i];
            if (!item || !onRemove) return;
            if (!(await confirmar({ titulo: 'Remover este arquivo?', texto: 'O arquivo sai do contrato.', botao: 'Remover', resumo: item.nome || 'anexo' }))) return;
            await onRemove(i, item);
        });
    });
}

function renderAnexosBlock(wrapEl, anexos, { onRemove, onPrincipal, principalUrl } = {}) {
    if (!wrapEl) return;
    const principal = String((typeof principalUrl === 'function' ? principalUrl() : principalUrl) || '').trim();
    wrapEl.innerHTML = anexos.length
        ? anexos.map((a, i) => {
            const ehPrincipal = !!principal && a.url === principal;
            return `
            <div class="ct-anexo-item${ehPrincipal ? ' is-principal' : ''}">
                <span class="ct-anexo-name">📎 ${escapeHtml(a.nome || 'Anexo')}${ehPrincipal ? ' <span class="ct-anexo-principal-tag">⭐ Principal</span>' : ''}${a.origem ? `<small class="ct-anexo-origem">${escapeHtml(a.origem)}${a.data ? ' · ' + escapeHtml(a.data) : ''}</small>` : ''}</span>
                <div class="ct-anexo-actions">
                    ${onPrincipal && !ehPrincipal ? `<button type="button" class="mini-button" data-anexo-principal="${i}" title="Usar este arquivo como o contrato principal e ativo">⭐ Tornar principal</button>` : ''}
                    <button type="button" class="mini-button" data-anexo-ver="${i}">Ver</button>
                    ${ehPrincipal ? '' : `<button type="button" class="mini-button mini-button-danger" data-anexo-del="${i}">Remover</button>`}
                </div>
            </div>`;
        }).join('')
        : `<p class="helper-text ct-anexos-empty">Nenhum anexo extra ainda.</p>`;
    wrapEl.querySelectorAll('[data-anexo-ver]').forEach((btn) => {
        btn.addEventListener('click', () => verAnexoContrato(anexos[Number(btn.dataset.anexoVer)]?.url));
    });
    wrapEl.querySelectorAll('[data-anexo-principal]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const i = Number(btn.dataset.anexoPrincipal);
            const item = anexos[i];
            if (!item || !onPrincipal) return;
            if (!confirm(`Usar "${item.nome || 'anexo'}" como o contrato principal?${principal ? '\n\nO principal de hoje continua guardado em "Outros anexos".' : ''}`)) return;
            await onPrincipal(i, item, btn);
        });
    });
    wrapEl.querySelectorAll('[data-anexo-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const i = Number(btn.dataset.anexoDel);
            const item = anexos[i];
            if (!item || !onRemove) return;
            if (!(await confirmar({ titulo: 'Remover este anexo?', texto: 'O arquivo sai do contrato.', botao: 'Remover', resumo: item.nome || 'anexo' }))) return;
            await onRemove(i, item);
        });
    });
}

// "Tornar principal": o arquivo escolhido passa a ser o Anexo (o contrato
// que vale — o que abre em "Ver contrato", vai no WhatsApp etc.). Ele fica
// na lista, marcado como principal; o principal de antes entra no começo
// da lista como "Contrato anterior" (se ainda não estava lá) — nenhum
// arquivo some. Mexe em `lista` no lugar; devolve a nova URL principal, ou
// null se não couber (limite de 30 anexos extras do backend).
function promoverAnexoPrincipal(lista, item, anexoAtual) {
    const atual = String(anexoAtual || '').trim();
    const guardarAtual = /^https?:\/\//i.test(atual) && atual !== item.url && !lista.some((a) => a.url === atual);
    if (guardarAtual) {
        if (lista.length >= 30) { showToast('Limite de 30 anexos extras — remova um antes de trocar o principal.', true); return null; }
        lista.unshift({ nome: `Contrato anterior (principal até ${hojeBr()})`, url: atual });
    }
    return item.url;
}

// Sobe um ou mais arquivos pro Drive (mesma pasta do anexo principal) e
// chama onEach({nome, url}) pra cada um que der certo — quem chama decide
// se guarda só localmente (forms) ou já persiste na hora (detalhe).
async function uploadContratoAnexos(files, { cliente, onEach }) {
    for (const file of files) {
        if (!ANEXO_MIME_RE.test(file.type)) { showToast(`"${file.name}": selecione um PDF ou Word.`, true); continue; }
        if (file.size > 4 * 1024 * 1024) { showToast(`"${file.name}": arquivo muito grande (máx. ~4 MB).`, true); continue; }
        try {
            const dataUrl = await new Promise((resolve, reject) => {
                const fr = new FileReader();
                fr.onload = () => resolve(fr.result);
                fr.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
                fr.readAsDataURL(file);
            });
            const r = await callAPI('uploadContratoPdf', { pdf: dataUrl, cliente, user: state.currentUser });
            if (r && r.status === 'success' && r.anexo) {
                await onEach({ nome: file.name, url: r.anexo });
            } else {
                showToast((r && r.message) || `Não foi possível enviar "${file.name}".`, true);
            }
        } catch (e) {
            showToast(e.message || `Falha ao enviar "${file.name}".`, true);
        }
    }
}

export function fillContratosContent(mainContent, contratos) {
    const normalized = (contratos || []).map(normalizeContrato);
    const normalizedAtual = () => normalized;
    const isAdmGer = isAdminOrGerenteUser();
    const isAdmin = (state.currentUser?.profile || '').toLowerCase() === 'admin';
    const availableCities = Array.from(new Set(normalized.map((c) => c.cidade).filter(Boolean))).sort();
    const availableVendors = Array.from(new Set(normalized.map((c) => c.vendedor).filter(Boolean))).sort();

    // Edição rápida (só admin, só desktop): lista à esquerda + form completo
    // do contrato à direita, na mesma tela.
    let quickEdit = isAdmin && (() => { try { return localStorage.getItem('contratos_quick_edit') === '1'; } catch (e) { return false; } })();
    let qeSelectedId = null;
    const qeActive = () => quickEdit && isAdmin && window.innerWidth >= 1024;

    // Totais do painel — mesma lista (normalized) e mesmas regras que os
    // filtros usam; cada número aplica o filtro equivalente ao ser tocado.
    const abertos = normalized.filter((c) => !c.encerrado);
    const totais = {
        vencido: normalized.filter((c) => c.vencido).length,
        'vence-breve': normalized.filter((c) => c.venceEmBreve).length,
        ativo: normalized.filter((c) => tipoContrato(c) === 'ativo').length,
        encerrado: normalized.filter((c) => c.encerrado).length,
        'sem-anexo': abertos.filter((c) => !anexoUrl(c)).length,
        'nao-assinado': abertos.filter((c) => c.assinado !== 'Sim').length
    };
    const painelItem = (k, rotulo, cls = '') => `
        <button type="button" class="ct2-stat ${cls}" data-ct2-painel="${k}"><strong>${totais[k]}</strong><span>${rotulo}</span></button>`;

    mainContent.innerHTML = `
        <div class="page-header">
            <div class="page-header-title-group">
                <span class="page-header-icon" style="background:${TILE_CORES.contratos}" aria-hidden="true">${NAV_ICON_SVG.contratos}</span>
                <div>
                    <h2>Contratos</h2>
                    <p class="page-subtitle">${normalized.length} contrato(s) · ${abertos.length} em aberto</p>
                </div>
            </div>
            <div class="page-header-actions">
                ${isAdmin ? `<button type="button" class="text-link qe-toggle${quickEdit ? ' is-on' : ''}" id="ct-qe-toggle" title="Editar na mesma tela, um contrato após o outro">⚡ Edição rápida</button>` : ''}
                <button class="primary-btn" id="btn-new-contrato" type="button" ${state.canCreateProposalFunil ? '' : 'disabled title="Peça ao administrador para liberar a criação de contratos."'}>+ Novo</button>
            </div>
        </div>
        ${normalized.length ? `
        <div class="ct2-painel" role="group" aria-label="Totais dos contratos">
            ${painelItem('vencido', 'Vencidos', totais.vencido ? 'is-vencido' : '')}
            ${painelItem('vence-breve', 'Vencendo em 30 dias', totais['vence-breve'] ? 'is-vence' : '')}
            ${painelItem('ativo', 'Ativos em dia', 'is-ativo')}
            ${painelItem('encerrado', 'Encerrados', 'is-encerrado')}
            ${painelItem('sem-anexo', 'Sem anexo')}
            ${painelItem('nao-assinado', 'Não assinados')}
        </div>` : ''}
        <div class="search-bar-wrapper">
            <div class="search-bar-input-group">
                <span class="search-bar-icon">🔍</span>
                <input type="text" id="ct-search" placeholder="Buscar cliente, cidade ou vendedor..." class="form-input">
            </div>
        </div>
        <div class="card visits-filter-card vf2">
            <div class="visits-filter-header vf2-head">
                <div><strong id="ct-filters-title">Filtros</strong></div>
                <div class="visits-filter-header-actions">
                    <button type="button" class="mini-button visits-filter-toggle" id="ct-filter-toggle" aria-expanded="true" aria-controls="ct-filter-panel">Ocultar</button>
                </div>
            </div>
            <div class="vf2-body" id="ct-filter-panel">
                <div class="visits-filter-grid vf2-main">
                    <div class="form-group">
                        <label for="ct-situacao">${filterLabelHtml('Situação')}</label>
                        <select id="ct-situacao">
                            <option value="">Todas</option>
                            <option value="aberto">Em aberto (não encerrados)</option>
                            <option value="vence-breve">Vencendo em 30 dias</option>
                            <option value="vencido">Vencido</option>
                            <option value="ativo">Ativo em dia</option>
                            <option value="encerrado">Encerrado</option>
                        </select>
                    </div>
                    ${isAdmGer ? multiCheckFilterFieldHtml('Vendedor', 'ct-vendor') : ''}
                    ${multiCheckFilterFieldHtml('Cidade', 'ct-cidade', 'Todas')}
                    <div class="form-group">
                        <label for="ct-ordem">${filterLabelHtml('Ordenar por')}</label>
                        <select id="ct-ordem">
                            <option value="">Urgência</option>
                            <option value="fim">Data de fim</option>
                            <option value="cliente">Cliente (A–Z)</option>
                            <option value="vendedor">Vendedor (A–Z)</option>
                        </select>
                    </div>
                </div>
                <button type="button" class="text-link vf2-more-btn" id="ct-filters-more" aria-expanded="false" aria-controls="ct-filters-more-panel">+ Mais filtros (anexo, assinado, pausado, lembrete)</button>
                <div class="visits-filter-grid vf2-more" id="ct-filters-more-panel" hidden>
                    <div class="form-group">
                        <label for="ct-anexo">${filterLabelHtml('Anexo')}</label>
                        <select id="ct-anexo">
                            <option value="">Todos</option>
                            <option value="tem">Tem anexo</option>
                            <option value="falta">Falta anexar</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="ct-assinado">${filterLabelHtml('Assinado')}</label>
                        <select id="ct-assinado">
                            <option value="">Todos</option>
                            <option value="Sim">Sim</option>
                            <option value="Nao">Não</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="ct-pausado">${filterLabelHtml('Pausado')}</label>
                        <select id="ct-pausado">
                            <option value="">Todos</option>
                            <option value="Sim">Sim</option>
                            <option value="Nao">Não</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="ct-lembrete">${filterLabelHtml('Lembrete de confirmação')}</label>
                        <select id="ct-lembrete">
                            <option value="">Todos</option>
                            <option value="ativo">Com lembrete ativo</option>
                            ${PERIODOS_CONFIRMACAO.map((p) => `<option value="${p.dias}">${p.nome}</option>`).join('')}
                            <option value="custom">Personalizado</option>
                            <option value="sem">Sem lembrete</option>
                        </select>
                    </div>
                </div>
            </div>
            <div class="vf2-chips" id="ct-filter-chips" hidden><span class="vf2-chips-list" id="ct-filter-chips-list"></span><button type="button" class="text-link" id="ct-filter-clear">Limpar todos</button></div>
        </div>
        <div id="contratos-list-container"></div>
    `;

    // Lembra os filtros entre re-renders da tela (sincronizar, voltar do
    // detalhe de um contrato, atualizar em 2º plano...) — mesmo padrão de
    // Visitas/Propostas (state.visitFilters/state.proposalFilters). Sem isso
    // a lista era redesenhada do zero e o filtro "sumia" sozinho.
    const CT_FILTER_IDS = ['ct-search', 'ct-situacao', 'ct-cidade', 'ct-vendor', 'ct-anexo', 'ct-assinado', 'ct-pausado', 'ct-lembrete', 'ct-ordem'];
    state.contratoFilters = state.contratoFilters || {};
    CT_FILTER_IDS.forEach((id) => {
        const el = document.getElementById(id);
        const v = state.contratoFilters[id];
        if (!el || !v) return;
        // <select>: só restaura se a opção ainda existe (ex.: lista de
        // vendedores/cidades mudou desde a última vez).
        if (el.tagName === 'SELECT' && !Array.from(el.options).some((o) => o.value === v)) return;
        el.value = v;
    });
    const lembrarFiltrosContrato = () => {
        CT_FILTER_IDS.forEach((id) => { const el = document.getElementById(id); if (el) state.contratoFilters[id] = el.value; });
    };

    wireCompactFilter({
        toggleId: 'ct-filter-toggle', panelId: 'ct-filter-panel',
        moreBtnId: 'ct-filters-more', morePanelId: 'ct-filters-more-panel',
        moreLabel: '+ Mais filtros (anexo, assinado, pausado, lembrete)', openKey: 'contratoFiltersOpen', moreOpenKey: 'contratoMoreFiltersOpen',
        moreIds: ['ct-anexo', 'ct-assinado', 'ct-pausado', 'ct-lembrete']
    });
    const CT_FILTER_LABELS = { 'ct-situacao': 'Situação', 'ct-vendor': 'Vendedor', 'ct-cidade': 'Cidade', 'ct-ordem': 'Ordem', 'ct-anexo': 'Anexo', 'ct-assinado': 'Assinado', 'ct-pausado': 'Pausado', 'ct-lembrete': 'Lembrete' };
    // Quanto de cada seção está aberto (carregamento por partes) e se o
    // histórico de encerrados está à mostra — sobrevivem ao refiltrar.
    const PAGINA = 20;
    let mostrar = { ativo: PAGINA, encerrado: PAGINA };
    let encerradosAbertos = false;

    const renderFiltered = () => {
        lembrarFiltrosContrato();
        const search   = document.getElementById('ct-search')?.value.trim().toLowerCase() || '';
        const situacao = document.getElementById('ct-situacao')?.value || '';
        const cidade   = (document.getElementById('ct-cidade')?.value || '').split(',').filter(Boolean);
        const vendor   = (document.getElementById('ct-vendor')?.value || '').split(',').filter(Boolean);
        const anexoF   = document.getElementById('ct-anexo')?.value || '';
        const assinadoF = document.getElementById('ct-assinado')?.value || '';
        const pausadoF = document.getElementById('ct-pausado')?.value || '';
        const lembreteF = document.getElementById('ct-lembrete')?.value || '';
        const ordem    = document.getElementById('ct-ordem')?.value || '';
        renderFilterChips({
            chipsId: 'ct-filter-chips', listId: 'ct-filter-chips-list', titleId: 'ct-filters-title', labels: CT_FILTER_LABELS,
            onRemove: (id) => {
                const el = document.getElementById(id);
                if (!el) return;
                el.value = '';
                syncMultiCheckFilterLabel('ct-cidade-trigger', 'ct-cidade');
                syncMultiCheckFilterLabel('ct-vendor-trigger', 'ct-vendor');
                renderFiltered();
            }
        });
        mainContent.querySelectorAll('[data-ct2-painel]').forEach((b) => {
            const k = b.dataset.ct2Painel;
            const ativo = (['vencido', 'vence-breve', 'ativo', 'encerrado'].includes(k) && situacao === k && !anexoF && !assinadoF)
                || (k === 'sem-anexo' && situacao === 'aberto' && anexoF === 'falta' && !assinadoF)
                || (k === 'nao-assinado' && situacao === 'aberto' && assinadoF === 'Nao' && !anexoF);
            b.classList.toggle('is-active', !!ativo);
        });

        const filtered = normalized.filter((c) => {
            const matchSearch = !search || [c.cliente, c.cidade, c.unidade, c.vendedor].some((v) => String(v || '').toLowerCase().includes(search));
            const matchCidade = !cidade.length || cidade.includes(c.cidade);
            const matchVendor = !vendor.length || vendor.includes(c.vendedor);
            const matchSituacao = !situacao
                || (situacao === 'aberto' && !c.encerrado)
                || (situacao === 'vencido' && c.vencido)
                || (situacao === 'vence-breve' && c.venceEmBreve)
                || (situacao === 'ativo' && !c.encerrado && !c.vencido && !c.venceEmBreve)
                || (situacao === 'encerrado' && c.encerrado);
            const matchAnexo = !anexoF
                || (anexoF === 'tem' && !!anexoUrl(c))
                || (anexoF === 'falta' && !anexoUrl(c));
            const matchAssinado = !assinadoF || (assinadoF === 'Sim' ? c.assinado === 'Sim' : c.assinado !== 'Sim');
            const matchPausado = !pausadoF || c.pausado === pausadoF;
            const temLembrete = c.confirmacaoPeriodica === 'Sim';
            const matchLembrete = !lembreteF
                || (lembreteF === 'ativo' && temLembrete)
                || (lembreteF === 'sem' && !temLembrete)
                || (lembreteF === 'custom' && temLembrete && !PERIODOS_CONFIRMACAO.some((p) => p.dias === c.confirmacaoIntervalo))
                || (temLembrete && String(c.confirmacaoIntervalo) === lembreteF);
            return matchSearch && matchCidade && matchVendor && matchSituacao && matchAnexo && matchAssinado && matchPausado && matchLembrete;
        });

        const container = document.getElementById('contratos-list-container');
        if (!container) return;

        if (normalized.length === 0) {
            container.innerHTML = `<div class="empty-state">
                <span class="empty-state-icon">📑</span>
                <p>Nenhum contrato cadastrado ainda.</p>
                <button type="button" class="primary-btn" id="btn-new-contrato2" ${state.canCreateProposalFunil ? '' : 'disabled title="Peça ao administrador para liberar a criação de contratos."'}>+ Novo Contrato</button>
            </div>`;
            document.getElementById('btn-new-contrato2')?.addEventListener('click', () => navigateTo('contrato-new'));
            return;
        }

        if (filtered.length === 0) {
            container.innerHTML = `<div class="empty-state"><span class="empty-state-icon">🔍</span><p>Nenhum contrato para os filtros selecionados.</p></div>`;
            return;
        }

        const porTexto = (k) => (a, b) => String(a[k] || '').localeCompare(String(b[k] || ''), 'pt-BR');
        const porUrgencia = (a, b) => (a.diasRestantes ?? 999999) - (b.diasRestantes ?? 999999);
        const fimMs = (c) => { const [d, m, y] = String(c.fim || '').split('/').map(Number); return y ? new Date(y, m - 1, d).getTime() : Infinity; };
        const ordenar = ordem === 'cliente' ? (a, b) => porTexto('cliente')(a, b) || porUrgencia(a, b)
            : ordem === 'vendedor' ? (a, b) => porTexto('vendedor')(a, b) || porUrgencia(a, b)
            : ordem === 'fim' ? (a, b) => fimMs(a) - fimMs(b)
            : porUrgencia;
        const sorted = [...filtered].sort(ordenar);
        const qe = qeActive();

        // Mesmo visual do modo normal (alert-card pros vencidos, card simples
        // pros em dia) também na Edição rápida — antes essa lista usava o
        // card antigo (.proposal-card, fundo creme), destoando do resto da
        // tela já redesenhada.
        const anexoWarn = (c) => !anexoUrl(c) ? ' · falta anexar contrato' : '';
        const isQeSelected = (c) => qe && String(c.id) === String(qeSelectedId);
        // showPauseBtn só true na listagem normal (fora da Edição rápida) —
        // em modo qe o toggle já fica no painel, ao lado de Salvar; duplicar
        // aqui também seria clutter sem motivo. O ícone fica FORA do botão
        // do card (irmão, não filho) — mesmo esquema do ícone de Funil nos
        // cards de Visita (.visit-card-wrap/.visit-card-actions): um botão
        // dentro de outro botão quebra o layout (o navegador fecha o botão
        // de fora cedo demais e o de dentro "vaza" pra fora do card).
        const alertCardHtml = (c, { showPauseBtn = false } = {}) => `
            <div class="ct-card-wrap${showPauseBtn ? ' has-actions' : ''}">
                <button type="button" class="alert-card${c.pausado === 'Sim' ? '' : ' critical'}${isQeSelected(c) ? ' qe-selected' : ''}" data-contrato-id="${escapeHtml(c.id)}" style="width:100%;text-align:left;cursor:pointer">
                    <div class="title">${escapeHtml((c.cliente || 'Cliente não informado') + (c.unidade ? ' — ' + c.unidade : ''))}</div>
                    <div class="sub">${escapeHtml([c.vendedor, c.cidade, c.fim ? 'Fim: ' + c.fim : ''].filter(Boolean).join(' · '))}</div>
                    <div class="warn">${c.pausado === 'Sim' ? '⏸️ Pausado — em análise' : `⚠ Vencido há ${Math.abs(c.diasRestantes)} dia(s)`}${anexoWarn(c)}</div>
                </button>
                ${showPauseBtn ? `<div class="ct-card-actions"><button type="button" class="ct-pause-btn${c.pausado === 'Sim' ? ' is-paused' : ''}" data-contrato-pausar="${escapeHtml(c.id)}" title="${c.pausado === 'Sim' ? 'Retomar cobrança de vencimento' : 'Pausar cobrança de vencimento'}" aria-label="${c.pausado === 'Sim' ? 'Retomar' : 'Pausar'}">${c.pausado === 'Sim' ? fieldIconSvg('play') : fieldIconSvg('pause')}</button></div>` : ''}
            </div>`;
        const simpleCardHtml = (c) => `
            <button type="button" class="card${isQeSelected(c) ? ' qe-selected' : ''}" data-contrato-id="${escapeHtml(c.id)}" style="width:100%;text-align:left;cursor:pointer;margin-bottom:0.4rem;display:flex;align-items:center;gap:0.6rem">
                <div class="item-body">
                    <div class="item-top">
                        <span class="item-name">${escapeHtml((c.cliente || 'Cliente não informado') + (c.unidade ? ' — ' + c.unidade : ''))}</span>
                        <span class="status-tag ${c.venceEmBreve ? 'manutencao' : 'pedido'}">${situacaoLabel(c)}</span>
                    </div>
                    <div class="item-meta">${escapeHtml(['Fim: ' + (c.fim || '-'), c.vendedor, c.cidade].filter(Boolean).join(' · '))}${!anexoUrl(c) ? ' · ⚠️ falta anexar' : ''}</div>
                </div>
            </button>`;

        if (qe) {
            container.classList.add('qe-layout');
            const cardsHtml = sorted.map((c) => c.vencido ? alertCardHtml(c) : simpleCardHtml(c)).join('');
            container.innerHTML = `<div class="qe-list">${cardsHtml}</div>`
                + `<div class="qe-panel" id="qe-panel"><p class="qe-empty">Escolha um contrato na lista pra editar aqui.</p></div>`;
            if (qeSelectedId && sorted.some((c) => String(c.id) === String(qeSelectedId))) {
                openContratoQuickPanel(qeSelectedId);
            }
        } else {
            container.classList.remove('qe-layout');
            // Seções por urgência/status. Encerrados nunca entram em "em dia":
            // têm seção própria, recolhida (histórico), e as seções longas
            // carregam por partes.
            const cardHtml = (c) => {
                const t = tipoContrato(c);
                const selo = SELO[t];
                const meta = [c.vendedor, c.cidade].filter(Boolean).map(escapeHtml).join(' · ');
                const tags = [
                    c.pausado === 'Sim' && !c.encerrado ? '<span class="ct2-tag">⏸️ Cobrança pausada</span>' : '',
                    !anexoUrl(c) && !c.encerrado ? '<span class="ct2-tag is-warn">⚠️ Falta anexar</span>' : '',
                    c.assinado !== 'Sim' && !c.encerrado ? '<span class="ct2-tag">✍️ Não assinado</span>' : '',
                    c.confirmacaoPeriodica === 'Sim' && !c.encerrado ? `<span class="ct2-tag is-info" title="O vendedor recebe o aviso pra confirmar que o contrato segue ativo">🔔 Lembrete ${escapeHtml(periodoConfirmacaoLabel(c.confirmacaoIntervalo))}</span>` : ''
                ].filter(Boolean).join('');
                const acoes = c.encerrado
                    ? '<button type="button" class="ct2-acao" data-ct2-acao="retomar">↩️ Retomar</button>'
                    : `<button type="button" class="ct2-acao" data-ct2-acao="renovar">🔄 Renovar</button>
                       <button type="button" class="ct2-acao" data-ct2-acao="pausar" title="${c.pausado === 'Sim' ? 'Retomar a cobrança de vencimento' : 'Pausar a cobrança de vencimento'}">${c.pausado === 'Sim' ? '▶️ Retomar' : '⏸️ Pausar'}</button>
                       <button type="button" class="ct2-acao is-perigo" data-ct2-acao="encerrar">🛑 Encerrar</button>`;
                return `
                    <div class="ct2-card ct2-${t}" data-ct2-id="${escapeHtml(c.id)}">
                        <button type="button" class="ct2-main" data-contrato-id="${escapeHtml(c.id)}">
                            <span class="ct2-top">
                                <span class="ct2-cliente">${escapeHtml(c.cliente || 'Cliente não informado')}${c.unidade ? ` <span class="ct2-unidade">— ${escapeHtml(c.unidade)}</span>` : ''}</span>
                                <span class="status-tag ${selo.cls}">${selo.txt}</span>
                            </span>
                            <span class="ct2-prazo">${escapeHtml(prazoRelativo(c))}${c.fim ? ` <span class="ct2-fim">· fim ${escapeHtml(c.fim)}</span>` : ''}</span>
                            ${meta ? `<span class="ct2-meta">${meta}</span>` : ''}
                            ${tags ? `<span class="ct2-tags">${tags}</span>` : ''}
                        </button>
                        <div class="ct2-acoes">${acoes}${menuAcoesHtml(c)}</div>
                    </div>`;
            };
            const vencidos = sorted.filter((c) => c.vencido);
            const vencendo = sorted.filter((c) => c.venceEmBreve);
            const ativos = sorted.filter((c) => tipoContrato(c) === 'ativo');
            const encerrados = [...sorted.filter((c) => c.encerrado)];
            if (!ordem) {
                // Histórico: encerrados mais recentes primeiro.
                const encMs = (c) => { const d = dataEncerramento(c) || c.fim; const [dd, mm, yy] = String(d || '').split('/').map(Number); return yy ? new Date(yy, mm - 1, dd).getTime() : 0; };
                encerrados.sort((a, b) => encMs(b) - encMs(a));
            }
            const faixa = (c) => (c.diasRestantes <= 7 ? 'Até 7 dias' : c.diasRestantes <= 15 ? '8 a 15 dias' : '16 a 30 dias');
            const vencendoHtml = !ordem
                ? ['Até 7 dias', '8 a 15 dias', '16 a 30 dias'].map((f) => {
                    const lista = vencendo.filter((c) => faixa(c) === f);
                    return lista.length ? `<p class="ct2-faixa">${f} (${lista.length})</p>${lista.map(cardHtml).join('')}` : '';
                }).join('')
                : vencendo.map(cardHtml).join('');
            // Cada seção recolhe/abre tocando no título (▾/▸). Fica guardado
            // em state (igual os filtros) — volta do detalhe do jeito que
            // estava. Encerrados continua nascendo recolhido (histórico),
            // exceto quando o filtro de Situação é "Encerrados".
            state.contratoSecoesFechadas = state.contratoSecoesFechadas || {};
            const encPorFiltro = situacao === 'encerrado';
            const fechada = (key) => (key === 'encerrado' && !encPorFiltro)
                ? !encerradosAbertos
                : !!state.contratoSecoesFechadas[key];
            const secao = (key, titulo, lista, corpo) => {
                if (!lista.length) return '';
                const f = fechada(key);
                return `
                <section class="ct2-secao ct2-secao-${key}${f ? ' is-fechada' : ''}">
                    <h3 class="ct2-secao-titulo">
                        <button type="button" class="ct2-secao-toggle" data-ct2-secao="${key}" aria-expanded="${!f}" title="${f ? 'Mostrar a lista' : 'Recolher a lista'}">
                            <span class="ct2-dot"></span>${titulo} <span class="ct2-secao-n">${lista.length}</span>
                            <span class="ct2-secao-seta" aria-hidden="true">${f ? '▸' : '▾'}</span>
                        </button>
                    </h3>
                    ${f ? (key === 'encerrado' ? '<p class="helper-text ct2-hist-nota">Histórico de contratos encerrados — toque no título pra ver.</p>' : '') : corpo}
                </section>`;
            };
            const parte = (key, lista) => {
                const n = Math.min(lista.length, mostrar[key]);
                return lista.slice(0, n).map(cardHtml).join('')
                    + (n < lista.length ? `<button type="button" class="secondary-button ct2-mais" data-ct2-mais="${key}">Carregar mais (${lista.length - n} restante${lista.length - n === 1 ? '' : 's'})</button>` : '');
            };
            container.innerHTML = `
                ${secao('vencido', 'Vencidos', vencidos, vencidos.map(cardHtml).join(''))}
                ${secao('vence', 'Vencendo em 30 dias', vencendo, vencendoHtml)}
                ${secao('ativo', 'Ativos', ativos, parte('ativo', ativos))}
                ${secao('encerrado', 'Encerrados', encerrados, parte('encerrado', encerrados))}
            `;
            container.querySelectorAll('[data-ct2-secao]').forEach((b) => b.addEventListener('click', () => {
                const key = b.dataset.ct2Secao;
                if (key === 'encerrado' && !encPorFiltro) encerradosAbertos = !encerradosAbertos;
                else state.contratoSecoesFechadas[key] = !state.contratoSecoesFechadas[key];
                renderFiltered();
            }));
            container.querySelectorAll('[data-ct2-mais]').forEach((b) => b.addEventListener('click', () => { mostrar[b.dataset.ct2Mais] += PAGINA; renderFiltered(); }));
            ligarAcoesContrato(container, (id) => normalizedAtual().find((x) => String(x.id) === String(id)), () => {
                const el = document.getElementById('main-content');
                if (el && state.currentPage === 'contratos') fillContratosContent(el, state.contratos);
            });
        }

        container.querySelectorAll('[data-contrato-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (qeActive()) {
                    qeSelectedId = btn.dataset.contratoId;
                    container.querySelectorAll('.proposal-card').forEach((el) => el.classList.toggle('qe-selected', el === btn));
                    openContratoQuickPanel(qeSelectedId);
                } else {
                    navigateTo('contrato-detail', { id: btn.dataset.contratoId });
                }
            });
        });
        // Pausar/retomar direto na listagem (fora da Edição rápida) — sem
        // precisar abrir o contrato pra isso.
        container.querySelectorAll('[data-contrato-pausar]').forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = btn.dataset.contratoPausar;
                const item = normalized.find((x) => String(x.id) === String(id));
                if (!item) return;
                const novoPausado = item.pausado === 'Sim' ? 'Nao' : 'Sim';
                setSaving(true, btn, '');
                try {
                    const r = await attemptOrQueue('updateContrato', { id, pausado: novoPausado, user: state.currentUser }, { entity: 'contratos', tempId: String(id) });
                    if (r && (r.status === 'success' || r.status === 'queued')) {
                        saveCache('contratos', null);
                        item.pausado = novoPausado;
                        const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(id));
                        if (idx >= 0) state.contratos[idx] = r.contrato || { ...state.contratos[idx], pausado: novoPausado, Pausado: novoPausado };
                        showToast(novoPausado === 'Sim' ? 'Contrato pausado.' : 'Contrato retomado.');
                        renderFiltered();
                    } else {
                        showToast((r && r.message) || 'Não foi possível salvar.', true);
                        setSaving(false, btn);
                    }
                } catch (err) {
                    showToast('Erro ao salvar. Tente de novo.', true);
                    setSaving(false, btn);
                }
            });
        });
        container.querySelectorAll('[data-anexo]').forEach((el) => {
            const open = (e) => { e.stopPropagation(); verAnexoContrato(el.dataset.anexo); };
            el.addEventListener('click', open);
            el.addEventListener('mousedown', (e) => e.stopPropagation());
            el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); });
        });
    };

    // ── Painel de edição rápida: form completo do contrato à direita ──────
    async function openContratoQuickPanel(id) {
        const panel = document.getElementById('qe-panel');
        if (!panel) return;
        const c = normalized.find((x) => String(x.id) === String(id));
        if (!c) { panel.innerHTML = '<p class="qe-empty">Contrato não encontrado.</p>'; return; }
        panel.innerHTML = inlineLoading();

        const fd = state.formData || (await ensureFormData().then((r) => r.data).catch(() => null));
        if (String(qeSelectedId) !== String(id) || document.getElementById('qe-panel') !== panel) return;
        const cidades = (fd && fd.cidades) || [];

        panel.innerHTML = `
            <div class="qe-panel-inner">
            <form id="qe-ct-form" class="form-layout">
                <div class="qe-panel-header">
                    <div>
                        <strong class="qe-panel-title">${escapeHtml(c.cliente || 'Cliente')}</strong>
                        <p class="helper-text" style="margin:0.15rem 0 0;text-align:left">${escapeHtml([c.cidade, c.vendedor].filter(Boolean).join(' · '))}</p>
                    </div>
                    <div class="qe-panel-header-actions">
                        <button type="button" class="mini-button" id="qe-ct-pausar" title="Enquanto pausado, não cobra o vendedor sobre vencimento desse contrato">${c.pausado === 'Sim' ? fieldIconSvg('play') + ' Retomar' : fieldIconSvg('pause') + ' Pausar'}</button>
                        <button type="submit" class="primary-button" id="qe-ct-save">Salvar</button>
                    </div>
                </div>
                <div class="form-group full-width">
                    <label for="qe-ct-cliente">Cliente *</label>
                    <input type="text" id="qe-ct-cliente" value="${escapeHtml(c.cliente || '')}" placeholder="Nome do cliente" required>
                </div>
                <div class="form-group">
                    <label for="qe-ct-cidade">Cidade</label>
                    <div class="searchable-select">
                        <input type="text" id="qe-ct-cidade" value="${escapeHtml(c.cidade || '')}" placeholder="Pesquise a cidade" autocomplete="off">
                        <div class="searchable-select-menu" id="qe-ct-cidade-menu"></div>
                    </div>
                </div>
                <div class="form-group">
                    <label for="qe-ct-unidade">Unidade</label>
                    <input type="text" id="qe-ct-unidade" value="${escapeHtml(c.unidade || '')}" placeholder="Ex.: Matriz, Filial Centro">
                </div>
                <div class="form-group">
                    <label for="qe-ct-vendedor">Vendedor</label>
                    <input type="text" id="qe-ct-vendedor" value="${escapeHtml(c.vendedor || '')}" ${isAdmGer ? '' : 'readonly'}>
                </div>
                <div class="form-row-pair full-width">
                    <div class="form-group">
                        <label for="qe-ct-inicio">Início</label>
                        <input type="date" id="qe-ct-inicio" value="${c.inicio ? formatInputDateFromDisplay(c.inicio) : ''}">
                    </div>
                    <div class="form-group">
                        <label for="qe-ct-fim">Fim</label>
                        <input type="date" id="qe-ct-fim" value="${c.fim ? formatInputDateFromDisplay(c.fim) : ''}">
                    </div>
                </div>
                <div class="form-group full-width">
                    <label>Ativo</label>
                    <div class="radio-group">
                        <label class="radio-pill"><input type="radio" name="qe-ct-ativo" value="${c.encerrado ? 'Sim' : escapeHtml(String(c.ativo || 'Sim').trim() || 'Sim')}" ${!c.encerrado ? 'checked' : ''}><span>Sim</span></label>
                        <label class="radio-pill"><input type="radio" name="qe-ct-ativo" value="${c.encerrado ? escapeHtml(String(c.ativo).trim()) : 'Nao'}" ${c.encerrado ? 'checked' : ''}><span>Não</span></label>
                    </div>
                </div>
                <div class="form-group full-width">
                    <label>Assinado</label>
                    <div class="radio-group">
                        <label class="radio-pill"><input type="radio" name="qe-ct-assinado" value="Sim" ${/^s/i.test(String(c.assinado || '').trim()) ? 'checked' : ''}><span>Sim</span></label>
                        <label class="radio-pill"><input type="radio" name="qe-ct-assinado" value="Nao" ${!/^s/i.test(String(c.assinado || '').trim()) ? 'checked' : ''}><span>Não</span></label>
                    </div>
                </div>
                <div class="form-group full-width">
                    <label>Enviar aviso de vencimento</label>
                    <div class="radio-group">
                        <label class="radio-pill"><input type="radio" name="qe-ct-aviso" value="Sim" ${/^n/i.test(String(c.enviarAviso || 'Sim')) ? '' : 'checked'}><span>Sim</span></label>
                        <label class="radio-pill"><input type="radio" name="qe-ct-aviso" value="Nao" ${/^n/i.test(String(c.enviarAviso || 'Sim')) ? 'checked' : ''}><span>Não</span></label>
                    </div>
                </div>
                <div class="form-group full-width">
                    <label for="qe-ct-obs">Observações</label>
                    <textarea id="qe-ct-obs" rows="3">${escapeHtml(c.obs || '')}</textarea>
                </div>
                <div class="form-group full-width">
                    <label>PDF ou Word do contrato</label>
                    <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap">
                        <label class="mini-button" for="qe-ct-anexo-file" style="cursor:pointer">📎 Enviar arquivo</label>
                        <input type="file" id="qe-ct-anexo-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden>
                        <span id="qe-ct-anexo-status" class="helper-text">${anexoUrl(c) ? '✅ Anexado' : 'Nenhum anexo ainda'}</span>
                        ${anexoUrl(c) ? '<button type="button" class="mini-button" id="qe-ct-anexo-open">Ver</button>' : ''}
                    </div>
                    <input type="url" id="qe-ct-anexo" value="${escapeHtml(c.anexo || '')}" placeholder="…ou cole aqui um link do Drive" style="margin-top:0.4rem">
                </div>
                <div class="form-group full-width">
                    <label>Outros anexos</label>
                    <div id="qe-ct-anexos-list"></div>
                    <label class="mini-button" for="qe-ct-anexos-file" style="cursor:pointer;margin-top:0.4rem;display:inline-block">📎 Adicionar anexo</label>
                    <input type="file" id="qe-ct-anexos-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden>
                    <p class="helper-text" style="margin-top:0.35rem">Pra aditivos, comprovantes, contratos novos etc. — use "⭐ Tornar principal" pra escolher qual arquivo é o contrato que vale.</p>
                </div>
            </form>
            </div>`;

        initializeSearchableInput({ input: document.getElementById('qe-ct-cidade'), menu: document.getElementById('qe-ct-cidade-menu'), items: cidades, allowFreeText: true });

        // Toggle instantâneo, fora do form de Salvar — não espera a pessoa
        // preencher/revisar o resto pra parar de cobrar o vendedor.
        document.getElementById('qe-ct-pausar')?.addEventListener('click', async () => {
            const btn = document.getElementById('qe-ct-pausar');
            const novoPausado = c.pausado === 'Sim' ? 'Nao' : 'Sim';
            setSaving(true, btn, '');
            try {
                const r = await attemptOrQueue('updateContrato', { id: c.id, pausado: novoPausado, user: state.currentUser }, { entity: 'contratos', tempId: String(c.id) });
                if (r && (r.status === 'success' || r.status === 'queued')) {
                    saveCache('contratos', null);
                    c.pausado = novoPausado;
                    const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(c.id));
                    if (idx >= 0) state.contratos[idx] = r.contrato || { ...state.contratos[idx], pausado: novoPausado, Pausado: novoPausado };
                    showToast(novoPausado === 'Sim' ? 'Contrato pausado.' : 'Contrato retomado.');
                    renderFiltered();
                } else {
                    showToast((r && r.message) || 'Não foi possível salvar.', true);
                    setSaving(false, btn);
                }
            } catch (e) {
                showToast('Erro ao salvar. Tente de novo.', true);
                setSaving(false, btn);
            }
        });

        const anexoInput = document.getElementById('qe-ct-anexo');
        const anexoStatus = document.getElementById('qe-ct-anexo-status');
        document.getElementById('qe-ct-anexo-open')?.addEventListener('click', () => {
            if (anexoInput.value.trim()) verAnexoContrato(anexoInput.value.trim());
        });
        document.getElementById('qe-ct-anexo-file').addEventListener('change', async (ev) => {
            const file = ev.target.files && ev.target.files[0];
            ev.target.value = '';
            if (!file) return;
            if (!/^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/.test(file.type)) { showToast('Selecione um arquivo PDF ou Word.', true); return; }
            if (file.size > 4 * 1024 * 1024) { showToast('Arquivo muito grande (máx. ~4 MB).', true); return; }
            anexoStatus.textContent = 'Enviando...';
            try {
                const dataUrl = await new Promise((resolve, reject) => {
                    const fr = new FileReader();
                    fr.onload = () => resolve(fr.result);
                    fr.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
                    fr.readAsDataURL(file);
                });
                const r = await callAPI('uploadContratoPdf', { pdf: dataUrl, cliente: document.getElementById('qe-ct-cliente').value.trim(), user: state.currentUser });
                if (r && r.status === 'success' && r.anexo) { anexoInput.value = r.anexo; anexoStatus.textContent = '✅ Anexado'; }
                else { anexoStatus.textContent = 'Nenhum anexo ainda'; showToast((r && r.message) || 'Não foi possível enviar o arquivo.', true); }
            } catch (e) { anexoStatus.textContent = 'Nenhum anexo ainda'; showToast(e.message || 'Falha ao enviar o arquivo.', true); }
        });

        const qeAnexosList = Array.isArray(c.anexos) ? c.anexos.slice() : [];
        const qeAnexosWrap = document.getElementById('qe-ct-anexos-list');
        const renderQeAnexos = () => renderAnexosBlock(qeAnexosWrap, qeAnexosList, {
            principalUrl: () => anexoInput.value.trim(),
            onRemove: (i) => { qeAnexosList.splice(i, 1); renderQeAnexos(); },
            onPrincipal: (i, item) => {
                const novo = promoverAnexoPrincipal(qeAnexosList, item, anexoInput.value);
                if (!novo) return;
                anexoInput.value = novo;
                anexoStatus.textContent = '✅ Anexado';
                renderQeAnexos();
                showToast('Contrato principal trocado — clique em Salvar para gravar.');
            }
        });
        anexoInput.addEventListener('change', renderQeAnexos);
        renderQeAnexos();
        document.getElementById('qe-ct-anexos-file').addEventListener('change', async (ev) => {
            const files = Array.from(ev.target.files || []);
            ev.target.value = '';
            await uploadContratoAnexos(files, {
                cliente: document.getElementById('qe-ct-cliente').value.trim(),
                onEach: (item) => { qeAnexosList.push(item); renderQeAnexos(); }
            });
        });

        document.getElementById('qe-ct-form').addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const btn = document.getElementById('qe-ct-save');
            const payload = {
                id: c.id,
                cliente: document.getElementById('qe-ct-cliente').value.trim(),
                cidade: document.getElementById('qe-ct-cidade').value.trim(),
                unidade: document.getElementById('qe-ct-unidade').value.trim(),
                vendedor: document.getElementById('qe-ct-vendedor').value.trim(),
                inicio: document.getElementById('qe-ct-inicio').value || '',
                fim: document.getElementById('qe-ct-fim').value || '',
                ativo: document.querySelector('input[name="qe-ct-ativo"]:checked')?.value || 'Sim',
                assinado: document.querySelector('input[name="qe-ct-assinado"]:checked')?.value || 'Nao',
                enviarAviso: document.querySelector('input[name="qe-ct-aviso"]:checked')?.value || 'Sim',
                obs: document.getElementById('qe-ct-obs').value.trim(),
                anexo: document.getElementById('qe-ct-anexo').value.trim(),
                anexos: qeAnexosList,
                user: state.currentUser
            };
            if (!payload.cliente) { showToast('Informe o cliente.', true); return; }
            setSaving(true, btn, 'Salvando...');
            try {
                const r = await attemptOrQueue('updateContrato', payload, { entity: 'contratos', tempId: String(c.id) });
                if (r && (r.status === 'success' || r.status === 'queued')) {
                    saveCache('contratos', null);
                    const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(c.id));
                    if (idx >= 0 && r.contrato) state.contratos[idx] = r.contrato;
                    showToast(r.status === 'queued' ? 'Sem conexão — será enviado depois.' : 'Contrato atualizado.');
                    getContratos().then((rr) => {
                        if (rr.status === 'success' && state.currentPage === 'contratos') {
                            state.contratos = rr.contratos || [];
                            fillContratosContent(document.getElementById('main-content'), state.contratos);
                        }
                    });
                } else {
                    showToast((r && r.message) || 'Não foi possível salvar.', true);
                    setSaving(false, btn);
                }
            } catch (e) {
                showToast('Erro ao salvar. Tente de novo.', true);
                setSaving(false, btn);
            }
        });
    }

    mainContent.querySelectorAll('[data-ct2-painel]').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.ct2Painel;
        // Abre de novo as seções recolhidas — senão o número tocado podia
        // cair numa seção fechada e a lista parecer vazia.
        state.contratoSecoesFechadas = {};
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        ['ct-situacao', 'ct-anexo', 'ct-assinado', 'ct-pausado', 'ct-lembrete', 'ct-cidade', 'ct-vendor', 'ct-search'].forEach((id) => set(id, ''));
        syncMultiCheckFilterLabel('ct-cidade-trigger', 'ct-cidade');
        syncMultiCheckFilterLabel('ct-vendor-trigger', 'ct-vendor');
        if (['vencido', 'vence-breve', 'ativo', 'encerrado'].includes(k)) set('ct-situacao', k);
        else if (k === 'sem-anexo') { set('ct-situacao', 'aberto'); set('ct-anexo', 'falta'); }
        else if (k === 'nao-assinado') { set('ct-situacao', 'aberto'); set('ct-assinado', 'Nao'); }
        renderFiltered();
        document.getElementById('contratos-list-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    addDocumentClickListener((e) => {
        if (!e.target.closest('.ag-more-wrap')) document.querySelectorAll('.ag-more-wrap .visit-agenda-menu.is-open').forEach((m) => m.classList.remove('is-open'));
    });

    wireMultiCheckFilter({ triggerId: 'ct-cidade-trigger', inputId: 'ct-cidade', menuId: 'ct-cidade-menu', options: availableCities });
    if (isAdmGer) {
        wireMultiCheckFilter({ triggerId: 'ct-vendor-trigger', inputId: 'ct-vendor', menuId: 'ct-vendor-menu', options: availableVendors });
    }
    syncMultiCheckFilterLabel('ct-cidade-trigger', 'ct-cidade');
    syncMultiCheckFilterLabel('ct-vendor-trigger', 'ct-vendor');

    const _ctFilterIds = CT_FILTER_IDS;
    const _ctTextFilterIds = new Set(['ct-search']);
    const _debouncedFilter = debounce(renderFiltered, 250);
    _ctFilterIds.forEach((id) => {
        const el = document.getElementById(id);
        const isText = _ctTextFilterIds.has(id);
        el?.addEventListener(isText ? 'input' : 'change', isText ? _debouncedFilter : renderFiltered);
    });

    document.getElementById('ct-filter-clear')?.addEventListener('click', () => {
        _ctFilterIds.forEach((id) => { const el = document.getElementById(id); if (el) { el.value = ''; } });
        syncMultiCheckFilterLabel('ct-cidade-trigger', 'ct-cidade');
        syncMultiCheckFilterLabel('ct-vendor-trigger', 'ct-vendor');
        renderFiltered();
    });

    document.getElementById('btn-new-contrato')?.addEventListener('click', () => navigateTo('contrato-new'));

    document.getElementById('ct-qe-toggle')?.addEventListener('click', (e) => {
        quickEdit = !quickEdit;
        try { localStorage.setItem('contratos_quick_edit', quickEdit ? '1' : '0'); } catch (err) {}
        e.currentTarget.classList.toggle('is-on', quickEdit);
        qeSelectedId = null;
        // Mesmo padrão de Visitas/Propostas/Funil: ao LIGAR esconde
        // busca/filtros (só lista + painel) e rola pro topo — sem isso, a
        // lista+painel só aparecia depois de rolar manualmente pra baixo
        // dos filtros.
        const goingOn = quickEdit;
        document.getElementById('main-content')?.classList.toggle('qe-focus', goingOn);
        renderFiltered();
        requestAnimationFrame(() => {
            document.getElementById('main-content')?.scrollTo({ top: 0, behavior: 'auto' });
            window.scrollTo({ top: 0, behavior: 'auto' });
        });
    });

    renderFiltered();
}


export async function renderContratosPage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('proposals');
    ensureStyles('visits'); // filtro compacto (vf2-*), menu ⋯ e modais
    // Edição rápida sempre começa desligada — o usuário liga clicando.
    try { localStorage.removeItem('contratos_quick_edit'); } catch (e) {}
    const mainContent = document.getElementById('main-content');
    const cached = loadCache('contratos');
    if (cached) {
        state.contratos = cached;
        fillContratosContent(mainContent, state.contratos);
        addScrollTop();
        initPullToRefresh(async () => {
            const r = await getContratos();
            if (r.status === 'success' && state.currentPage === 'contratos') {
                state.contratos = r.contratos || [];
                const el = document.getElementById('main-content');
                if (el) { fillContratosContent(el, state.contratos); }
            }
        });
        getContratos().then((r) => {
            if (r.status === 'success' && state.currentPage === 'contratos') {
                state.contratos = r.contratos || [];
                fillContratosContent(document.getElementById('main-content'), state.contratos);
            }
        });
        return;
    }
    mainContent.innerHTML = loadingState('📑', 'Carregando contratos...');
    const result = await getContratos();
    if (!_navOk()) return;
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Erro ao carregar contratos.')}</p>`;
        return;
    }
    state.contratos = result.contratos || [];
    fillContratosContent(mainContent, state.contratos);
    addScrollTop();
    initPullToRefresh(async () => {
            const r = await getContratos();
            if (r.status === 'success' && state.currentPage === 'contratos') {
                state.contratos = r.contratos || [];
                const el = document.getElementById('main-content');
                if (el) { fillContratosContent(el, state.contratos); }
            }
        });
}


export async function renderContratoDetailPage(id) {
    const _navOk = navegacaoAtiva();
    ensureStyles('proposals');
    ensureStyles('visits'); // menu ⋯ e modais
    const mainContent = document.getElementById('main-content');
    // A lista deixa um botão de "voltar ao topo" pra trás (só o próprio
    // addScrollTop remove o anterior, e essa página não chama de novo).
    document.getElementById('page-scroll-top')?.remove();
    if (!(state.contratos || []).find((c) => String(c.Id || c.id) === String(id))) {
        mainContent.innerHTML = skeletonDetail(9);
    }

    const result = await getContratoById(id);
    if (!_navOk()) return;
    if (result.status !== 'success') {
        mainContent.innerHTML = `<p class="error-message">${escapeHtml(result.message || 'Contrato não encontrado.')}</p>`;
        return;
    }

    const contrato = normalizeContrato(result.contrato);
    state.currentContrato = contrato;
    // Nome do arquivo principal, quando ele foi escolhido entre os "Outros
    // anexos" (o campo Anexo em si só guarda o link).
    const nomePrincipal = anexoUrl(contrato) ? ((contrato.anexos || []).find((a) => a.url === anexoUrl(contrato))?.nome || '') : '';

    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Contratos', page: 'contratos' }, { label: contrato.cliente || 'Contrato' }])}
        <div class="page-header compact-header">
            <button type="button" id="back-contratos" style="background:none;border:none;color:#64748B;font-size:0.87rem;cursor:pointer;display:flex;align-items:center;gap:0.3rem;padding:0">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="15,18 9,12 15,6"/></svg>
                Voltar
            </button>
            <h2>Detalhes do Contrato</h2>
            <div class="header-actions-group" data-ct2-id="${escapeHtml(contrato.id)}">
                ${contrato.cliente ? `<button type="button" class="mini-button mini-button-icon" id="contrato-c360" aria-label="Cliente 360°" title="Ver histórico completo do cliente">${actionIcon('user')}</button>` : ''}
                ${anexoUrl(contrato) ? `<button type="button" class="mini-button mini-button-icon mini-button-whatsapp" id="ver-anexo-contrato" aria-label="Ver PDF do contrato" title="Ver PDF do contrato">${actionIcon('file')}</button>` : ''}
                <button type="button" class="mini-button" id="edit-contrato">Editar</button>
                ${menuAcoesHtml(contrato, { naDetalhe: true })}
            </div>
        </div>
        <div class="ct2-detalhe-acoes" data-ct2-id="${escapeHtml(contrato.id)}">
            <span class="status-tag ${SELO[tipoContrato(contrato)].cls}">${SELO[tipoContrato(contrato)].txt}</span>
            <span class="ct2-prazo">${escapeHtml(prazoRelativo(contrato))}</span>
            ${!contrato.encerrado ? confirmarAtivoHtml(contrato) : ''}
            ${!contrato.encerrado ? `<button type="button" class="mini-button" data-ct2-acao="lembrete-confirmacao" title="Escolher de quanto em quanto tempo o vendedor confirma que o contrato segue ativo">${contrato.confirmacaoPeriodica === 'Sim' ? `🔔 Lembrete ${escapeHtml(periodoConfirmacaoLabel(contrato.confirmacaoIntervalo))}` : '🔔 Ativar lembrete'}</button>` : ''}
            <span class="ct2-detalhe-botoes">
                ${contrato.encerrado
                    ? '<button type="button" class="mini-button" data-ct2-acao="retomar">↩️ Retomar contrato</button>'
                    : `<button type="button" class="mini-button" data-ct2-acao="renovar">🔄 Renovar</button>
                       <button type="button" class="mini-button" data-ct2-acao="pausar">${contrato.pausado === 'Sim' ? '▶️ Retomar cobrança' : '⏸️ Pausar'}</button>
                       <button type="button" class="mini-button mini-button-danger" data-ct2-acao="encerrar">🛑 Encerrar</button>`}
            </span>
        </div>
        ${contrato.encerrado ? `
        <div class="alert-banner alert-banner-ok">
            <span aria-hidden="true" style="flex-shrink:0">✅</span>
            Contrato encerrado — não cobra mais vencimento em lugar nenhum do app.
        </div>` : contrato.pausado === 'Sim' ? `
        <div class="alert-banner">
            <span aria-hidden="true" style="flex-shrink:0">⏸️</span>
            Pausado — em análise pelo admin. Não está cobrando o vendedor sobre vencimento enquanto isso.
        </div>` : contrato.vencido ? `
        <div class="alert-banner">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#F59E0B" stroke-width="2" stroke-linecap="round" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            Este contrato está vencido.
        </div>` : contrato.venceEmBreve ? `
        <div class="alert-banner">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#F59E0B" stroke-width="2" stroke-linecap="round" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            Este contrato vence em ${contrato.diasRestantes} dia(s).
        </div>` : ''}
        <div class="card detail-card">
            ${renderDetailRow('ID', contrato.id)}
            ${renderDetailRow('Cliente', contrato.cliente)}
            ${renderDetailRow('Vendedor', contrato.vendedor)}
            ${renderDetailRow('Cidade', contrato.cidade)}
            ${renderDetailRow('Unidade', contrato.unidade)}
            ${renderDetailRow('Ativo', contrato.ativo)}
            ${renderDetailRow('Assinado', contrato.assinado)}
            ${renderDetailRow('Início', contrato.inicio || '-')}
            ${renderDetailRow('Fim', contrato.fim || '-')}
            ${renderDetailRow('Confirmação periódica', contrato.confirmacaoPeriodica === 'Sim' ? `Ativa — ${periodoConfirmacaoLabel(contrato.confirmacaoIntervalo)}${PERIODOS_CONFIRMACAO.some((p) => p.dias === contrato.confirmacaoIntervalo) ? ` (a cada ${contrato.confirmacaoIntervalo} dias)` : ''}` : 'Desativada')}
            ${renderDetailRow('Última confirmação de ativo', contrato.confirmadoAtivoEm ? `${contrato.confirmadoAtivoEm}${contrato.confirmadoAtivoPor ? ` · ${contrato.confirmadoAtivoPor}` : ''}` : 'Ainda não confirmada')}
            ${renderDetailRow('Enviar Aviso de vencimento', contrato.enviarAviso)}
            ${renderDetailRow('⏸️ Pausado', contrato.pausado === 'Sim' ? 'Sim' : 'Não')}
            <div class="detail-row">
                <span class="detail-label">PDF do contrato</span>
                <span class="detail-value">
                    ${anexoUrl(contrato)
                        ? `${nomePrincipal ? `<small class="ct-anexo-principal-nome">⭐ ${escapeHtml(nomePrincipal)}</small>` : ''}<button type="button" class="mini-button" id="ver-contrato-pdf">📎 Ver contrato</button>`
                        : '<strong class="ct-anexo-missing">⚠️ Falta anexar</strong>'}
                </span>
            </div>
            ${renderDetailRow('Obs', contrato.obs || '-')}
        </div>
        <div class="card detail-card">
            <p class="detail-label ct-arq-titulo">Arquivos do contrato <span class="ct-arq-count" id="ct-detail-anexos-count"></span></p>
            <p class="helper-text ct-arq-ajuda">Toque no arquivo para abrir. Subiu um contrato novo? Toque na ⭐ dele para virar o principal.</p>
            <div id="ct-detail-anexos-list"></div>
            <label class="mini-button" for="ct-detail-anexos-file" style="cursor:pointer;margin-top:0.6rem;display:inline-block">📎 Adicionar anexo</label>
            <input type="file" id="ct-detail-anexos-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden>
        </div>
        ${(contrato.renovacoes && contrato.renovacoes.length) ? `
        <div class="card detail-card">
            <p class="detail-label" style="margin-bottom:0.5rem">Histórico de renovações</p>
            <div class="ct-renov-list">
                ${contrato.renovacoes.slice().reverse().map((r) => `
                    <div class="ct-renov-item">
                        <span class="ct-renov-dates">${escapeHtml(r.de)} → ${escapeHtml(r.para)}</span>
                        <span class="ct-renov-meta">${escapeHtml([r.data, r.usuario].filter(Boolean).join(' · '))}</span>
                    </div>`).join('')}
            </div>
        </div>` : ''}
    `;

    document.getElementById('back-contratos').addEventListener('click', () => navigateTo('contratos'));
    document.getElementById('contrato-c360')?.addEventListener('click', () => navigateTo('cliente-360', { cliente: contrato.cliente }));
    document.getElementById('edit-contrato').addEventListener('click', () => navigateTo('contrato-edit', { contrato }));
    // Ações (Renovar, Pausar, Encerrar/Retomar e o menu ⋯) — mesmas funções
    // dos cartões da lista; depois de salvar, redesenha este detalhe.
    ligarAcoesContrato(mainContent, () => contrato, (acao) => {
        if (acao === 'apagar') { navigateTo('contratos'); return; }
        renderContratoDetailPage(contrato.id);
    });
    addDocumentClickListener((e) => {
        if (!e.target.closest('.ag-more-wrap')) document.querySelectorAll('.ag-more-wrap .visit-agenda-menu.is-open').forEach((m) => m.classList.remove('is-open'));
    });
    document.getElementById('ver-anexo-contrato')?.addEventListener('click', () => verAnexoContrato(anexoUrl(contrato)));
    document.getElementById('ver-contrato-pdf')?.addEventListener('click', () => verAnexoContrato(anexoUrl(contrato)));

    // Lista de "outros anexos" do detalhe persiste na hora (sem precisar
    // entrar em Editar) — mesmo princípio do toggle Encerrar/Pausar acima.
    const detailAnexosList = Array.isArray(contrato.anexos) ? contrato.anexos.slice() : [];
    const detailAnexosWrap = document.getElementById('ct-detail-anexos-list');
    const persistDetailAnexos = async () => {
        const r = await attemptOrQueue('updateContrato', { id: contrato.id, anexos: detailAnexosList, user: state.currentUser }, { entity: 'contratos', tempId: String(contrato.id) }).catch(() => null);
        if (r && (r.status === 'success' || r.status === 'queued')) {
            saveCache('contratos', null);
            const idx = (state.contratos || []).findIndex((x) => String(x.id || x.Id) === String(contrato.id));
            if (idx >= 0) state.contratos[idx] = r.contrato || { ...state.contratos[idx], anexos: detailAnexosList };
        } else {
            showToast((r && r.message) || 'Não foi possível salvar o anexo.', true);
        }
    };
    const renderDetailAnexos = () => renderAnexosLista(detailAnexosWrap, detailAnexosList, {
        principalUrl: anexoUrl(contrato),
        principalNome: nomePrincipal,
        countEl: document.getElementById('ct-detail-anexos-count'),
        onRemove: async (i) => { detailAnexosList.splice(i, 1); renderDetailAnexos(); await persistDetailAnexos(); },
        onPrincipal: async (i, item, btn) => {
            const novaLista = detailAnexosList.slice();
            const novoPrincipal = promoverAnexoPrincipal(novaLista, item, contrato.anexo);
            if (!novoPrincipal) return;
            setSaving(true, btn, '');
            const r = await salvarContrato(contrato, { anexo: novoPrincipal, anexos: novaLista });
            setSaving(false, btn);
            if (r && (r.status === 'success' || r.status === 'queued')) {
                showToast(r.status === 'queued' ? 'Troca salva no aparelho — será enviada quando houver conexão.' : 'Contrato principal atualizado.');
                if (r.status === 'success') renderContratoDetailPage(contrato.id);
                else {
                    contrato.anexo = novoPrincipal;
                    detailAnexosList.splice(0, detailAnexosList.length, ...novaLista);
                    renderDetailAnexos();
                }
            } else showToast((r && r.message) || 'Não foi possível trocar o contrato principal.', true);
        }
    });
    renderDetailAnexos();
    document.getElementById('ct-detail-anexos-file').addEventListener('change', async (ev) => {
        const files = Array.from(ev.target.files || []);
        ev.target.value = '';
        await uploadContratoAnexos(files, {
            cliente: contrato.cliente,
            onEach: async (item) => { detailAnexosList.push(item); renderDetailAnexos(); await persistDetailAnexos(); }
        });
    });
}


export async function renderContratoFormPage(contrato) {
    const _navOk = navegacaoAtiva();
    ensureStyles('proposals');
    const isEdit = !!contrato;
    const normalized = normalizeContrato(contrato || {});
    const isAdmGer = isAdminOrGerenteUser();
    const mainContent = document.getElementById('main-content');

    mainContent.innerHTML = `
        <div class="page-header compact-header">
            <button type="button" class="mini-button" id="back-contrato-form">Voltar</button>
            <h2>${isEdit ? 'Editar Contrato' : 'Novo Contrato'}</h2>
            <span></span>
        </div>
        <div class="card form-card" style="position:relative;min-height:120px" id="contrato-form-wrapper">
            <div class="form-loading-overlay">
                <div class="form-loading-spinner"></div>
                <span>Carregando formulário...</span>
            </div>
        </div>
    `;
    document.getElementById('back-contrato-form').addEventListener('click', () => navigateTo(isEdit ? 'contrato-detail' : 'contratos', { id: normalized.id }));

    const fdResult = await ensureFormData();
    if (!_navOk()) return;
    const cidades = (fdResult.data && fdResult.data.cidades) || [];
    const clientes = (fdResult.data && fdResult.data.clientes) || [];
    const vendedoresLista = ((fdResult.data && fdResult.data.vendedores) || []).map((v) => v.nome).filter(Boolean);
    // Status/Assinado vêm da planilha de vários jeitos ("SIM", "Não"...) —
    // compara sem depender de maiúscula/acento, com a MESMA regra do
    // detalhe (encerrado = Ativo "Nao"), pra edição abrir igual ao que o
    // detalhe mostra. Salvar sem mexer mantém o valor gravado.
    const ativoValorSim = normalized.encerrado ? 'Sim' : (String(normalized.ativo || 'Sim').trim() || 'Sim');
    const ativoValorNao = normalized.encerrado ? String(normalized.ativo).trim() : 'Nao';
    const assinadoSim = /^s/i.test(String(normalized.assinado || '').trim());

    const wrapper = document.getElementById('contrato-form-wrapper');
    wrapper.innerHTML = `
        <form id="contrato-form" class="form-layout">
            <div class="form-group full-width">
                <label for="ctf-cliente">Cliente *</label>
                <div class="searchable-select">
                    <input type="text" id="ctf-cliente" value="${escapeHtml(normalized.cliente)}" placeholder="Busque ou digite o cliente" autocomplete="off" required>
                    <div class="searchable-select-menu" id="ctf-cliente-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="ctf-cidade">Cidade</label>
                <div class="searchable-select">
                    <input type="text" id="ctf-cidade" value="${escapeHtml(normalized.cidade)}" placeholder="Pesquise a cidade" autocomplete="off">
                    <div class="searchable-select-menu" id="ctf-cidade-menu"></div>
                </div>
            </div>
            <div class="form-group">
                <label for="ctf-unidade">Unidade</label>
                <input type="text" id="ctf-unidade" value="${escapeHtml(normalized.unidade || '')}" placeholder="Ex.: Matriz, Filial Centro">
            </div>
            <div class="form-group">
                <label for="ctf-vendedor">Vendedor</label>
                ${isAdmGer ? `<div class="searchable-select">
                    <input type="text" id="ctf-vendedor" value="${escapeHtml(normalized.vendedor || state.currentUser.name)}" placeholder="Escolha o vendedor" autocomplete="off">
                    <div class="searchable-select-menu" id="ctf-vendedor-menu"></div>
                </div>` : `<input type="text" id="ctf-vendedor" value="${escapeHtml(normalized.vendedor || state.currentUser.name)}" readonly>`}
            </div>
            <div class="form-row-pair full-width">
                <div class="form-group">
                    <label for="ctf-inicio">Início</label>
                    <input type="date" id="ctf-inicio" value="${normalized.inicio ? formatInputDateFromDisplay(normalized.inicio) : ''}">
                </div>
                <div class="form-group">
                    <label for="ctf-fim">Fim</label>
                    <input type="date" id="ctf-fim" value="${normalized.fim ? formatInputDateFromDisplay(normalized.fim) : ''}">
                </div>
            </div>
            <div class="form-group full-width">
                <label>Assinado</label>
                <div class="radio-group">
                    <label class="radio-pill"><input type="radio" name="ctf-assinado" value="Sim" ${assinadoSim ? 'checked' : ''}><span>Sim</span></label>
                    <label class="radio-pill"><input type="radio" name="ctf-assinado" value="Nao" ${!assinadoSim ? 'checked' : ''}><span>Não</span></label>
                </div>
            </div>
            ${isEdit ? `
            <div class="form-group full-width">
                <label>Status</label>
                <div class="radio-group">
                    <label class="radio-pill"><input type="radio" name="ctf-ativo" value="${escapeHtml(ativoValorSim)}" ${!normalized.encerrado ? 'checked' : ''}><span>Ativo</span></label>
                    <label class="radio-pill"><input type="radio" name="ctf-ativo" value="${escapeHtml(ativoValorNao)}" ${normalized.encerrado ? 'checked' : ''}><span>Encerrado</span></label>
                </div>
                <p class="field-helper-text">Pra encerrar com data e motivo registrados, prefira o botão "Encerrar" no detalhe.</p>
            </div>` : ''}
            <div class="form-group full-width">
                <label>Enviar aviso de vencimento</label>
                <div class="radio-group">
                    <label class="radio-pill"><input type="radio" name="ctf-aviso" value="Sim" ${normalized.enviarAviso !== 'Nao' ? 'checked' : ''}><span>Sim</span></label>
                    <label class="radio-pill"><input type="radio" name="ctf-aviso" value="Nao" ${normalized.enviarAviso === 'Nao' ? 'checked' : ''}><span>Não</span></label>
                </div>
            </div>
            <div class="form-group full-width">
                <label>⏸️ Pausado</label>
                <div class="radio-group">
                    <label class="radio-pill"><input type="radio" name="ctf-pausado" value="Sim" ${normalized.pausado === 'Sim' ? 'checked' : ''}><span>Sim</span></label>
                    <label class="radio-pill"><input type="radio" name="ctf-pausado" value="Nao" ${normalized.pausado !== 'Sim' ? 'checked' : ''}><span>Não</span></label>
                </div>
                <p class="field-helper-text">Enquanto pausado, não cobra o vendedor sobre vencimento desse contrato — use enquanto estiver revisando/completando o cadastro.</p>
            </div>
            <div class="form-group full-width">
                <label for="ctf-obs">Observações</label>
                <textarea id="ctf-obs" rows="4">${escapeHtml(normalized.obs || '')}</textarea>
            </div>
            <div class="form-group full-width">
                <label for="ctf-anexo">PDF ou Word do contrato</label>
                <div class="ctf-anexo-row" style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap">
                    <label class="mini-button ctf-anexo-upload" for="ctf-anexo-file" style="cursor:pointer">📎 Enviar arquivo</label>
                    <input type="file" id="ctf-anexo-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden>
                    <span id="ctf-anexo-status" class="helper-text">${anexoUrl(normalized) ? '✅ Anexado' : 'Nenhum anexo ainda'}</span>
                    ${anexoUrl(normalized) ? '<button type="button" class="mini-button" id="ctf-anexo-open">Ver</button>' : ''}
                </div>
                <input type="url" id="ctf-anexo" value="${escapeHtml(normalized.anexo || '')}" placeholder="…ou cole aqui um link do Drive" style="margin-top:0.4rem">
                <p class="helper-text" style="margin-top:0.35rem">O PDF vai pra pasta "Contratos App" no Drive e pode ser consultado pelo app.</p>
            </div>
            <div class="form-group full-width">
                <label>Outros anexos</label>
                <div id="ctf-anexos-list"></div>
                <label class="mini-button" for="ctf-anexos-file" style="cursor:pointer;margin-top:0.4rem;display:inline-block">📎 Adicionar anexo</label>
                <input type="file" id="ctf-anexos-file" accept="application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden>
                <p class="helper-text" style="margin-top:0.35rem">Pra aditivos, comprovantes, contratos novos etc. — use "⭐ Tornar principal" pra escolher qual arquivo é o contrato que vale.</p>
            </div>
            <div class="form-actions full-width">
                <button type="button" class="secondary-button" id="cancel-contrato-form">Cancelar</button>
                <button type="submit" id="save-contrato-form">${isEdit ? 'Salvar Alterações' : 'Salvar Contrato'}</button>
            </div>
        </form>
    `;

    initializeSearchableInput({ input: document.getElementById('ctf-cidade'), menu: document.getElementById('ctf-cidade-menu'), items: cidades });
    if (isAdmGer) {
        // Lista controlada (cadastro de vendedores). Se o contrato tiver um
        // nome que não está mais no cadastro, ele continua aparecendo.
        const atual = normalized.vendedor || state.currentUser.name;
        initializeSearchableInput({ input: document.getElementById('ctf-vendedor'), menu: document.getElementById('ctf-vendedor-menu'), items: vendedoresLista.includes(atual) || !atual ? vendedoresLista : [atual, ...vendedoresLista] });
    }
    // Escolher um cliente já cadastrado preenche a cidade sozinho —
    // allowFreeText porque o contrato também vale pra quem ainda não tem
    // cadastro. Busca considera o Nome Fantasia; o campo grava o nome que
    // fica no contrato (fantasia quando existir, senão o nome oficial).
    initializeSearchableInput({
        input: document.getElementById('ctf-cliente'),
        menu: document.getElementById('ctf-cliente-menu'),
        items: clientes.map((c) => clienteSearchItem(c)),
        allowFreeText: true,
        onSelect: (value) => {
            const match = findClienteByNome(clientes, value);
            if (match && match.cidade && !document.getElementById('ctf-cidade').value) {
                document.getElementById('ctf-cidade').value = match.cidade;
            }
        }
    });
    document.getElementById('cancel-contrato-form').addEventListener('click', () => navigateTo(isEdit ? 'contrato-detail' : 'contratos', { id: normalized.id }));

    // Upload do PDF pro Drive (pasta "Contratos App") — preenche o campo anexo.
    const anexoFile = document.getElementById('ctf-anexo-file');
    const anexoInput = document.getElementById('ctf-anexo');
    const anexoStatus = document.getElementById('ctf-anexo-status');
    document.getElementById('ctf-anexo-open')?.addEventListener('click', () => {
        if (anexoInput.value.trim()) verAnexoContrato(anexoInput.value.trim());
    });
    anexoFile?.addEventListener('change', async () => {
        const file = anexoFile.files && anexoFile.files[0];
        anexoFile.value = '';
        if (!file) return;
        if (!/^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/.test(file.type)) { showToast('Selecione um arquivo PDF ou Word.', true); return; }
        if (file.size > 4 * 1024 * 1024) { showToast('Arquivo muito grande (máx. ~4 MB). Comprima o arquivo e tente de novo.', true); return; }
        anexoStatus.textContent = 'Enviando...';
        try {
            const dataUrl = await new Promise((resolve, reject) => {
                const fr = new FileReader();
                fr.onload = () => resolve(fr.result);
                fr.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
                fr.readAsDataURL(file);
            });
            const r = await callAPI('uploadContratoPdf', {
                pdf: dataUrl,
                cliente: document.getElementById('ctf-cliente').value.trim(),
                user: state.currentUser
            });
            if (r && r.status === 'success' && r.anexo) {
                anexoInput.value = r.anexo;
                anexoStatus.textContent = '✅ Anexado';
            } else {
                anexoStatus.textContent = 'Nenhum anexo ainda';
                showToast((r && r.message) || 'Não foi possível enviar o arquivo.', true);
            }
        } catch (e) {
            anexoStatus.textContent = 'Nenhum anexo ainda';
            showToast(e.message || 'Falha ao enviar o arquivo.', true);
        }
    });

    const ctfAnexosList = Array.isArray(normalized.anexos) ? normalized.anexos.slice() : [];
    const ctfAnexosWrap = document.getElementById('ctf-anexos-list');
    const renderCtfAnexos = () => renderAnexosBlock(ctfAnexosWrap, ctfAnexosList, {
        principalUrl: () => anexoInput.value.trim(),
        onRemove: (i) => { ctfAnexosList.splice(i, 1); renderCtfAnexos(); },
        onPrincipal: (i, item) => {
            const novo = promoverAnexoPrincipal(ctfAnexosList, item, anexoInput.value);
            if (!novo) return;
            anexoInput.value = novo;
            anexoStatus.textContent = '✅ Anexado';
            renderCtfAnexos();
            showToast('Contrato principal trocado — clique em Salvar para gravar.');
        }
    });
    anexoInput.addEventListener('change', renderCtfAnexos);
    renderCtfAnexos();
    document.getElementById('ctf-anexos-file').addEventListener('change', async (ev) => {
        const files = Array.from(ev.target.files || []);
        ev.target.value = '';
        await uploadContratoAnexos(files, {
            cliente: document.getElementById('ctf-cliente').value.trim(),
            onEach: (item) => { ctfAnexosList.push(item); renderCtfAnexos(); }
        });
    });

    document.getElementById('contrato-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const btn = document.getElementById('save-contrato-form');
        setSaving(true, btn, 'Salvando...');

        const payload = {
            cliente: document.getElementById('ctf-cliente').value.trim(),
            cidade: document.getElementById('ctf-cidade').value.trim(),
            unidade: document.getElementById('ctf-unidade').value.trim(),
            vendedor: document.getElementById('ctf-vendedor').value.trim(),
            inicio: document.getElementById('ctf-inicio').value || '',
            fim: document.getElementById('ctf-fim').value || '',
            assinado: document.querySelector('input[name="ctf-assinado"]:checked')?.value || 'Nao',
            enviarAviso: document.querySelector('input[name="ctf-aviso"]:checked')?.value || 'Sim',
            pausado: document.querySelector('input[name="ctf-pausado"]:checked')?.value || 'Nao',
            obs: document.getElementById('ctf-obs').value.trim(),
            anexo: document.getElementById('ctf-anexo').value.trim(),
            anexos: ctfAnexosList,
            user: state.currentUser
        };
        if (isEdit) {
            payload.id = normalized.id;
            payload.ativo = document.querySelector('input[name="ctf-ativo"]:checked')?.value || 'Sim';
        }

        try {
            const result = await attemptOrQueue(isEdit ? 'updateContrato' : 'createContrato', payload,
                { entity: 'contratos', tempId: String(payload.id || Date.now()) });
            if (result && result.status === 'success') {
                saveCache('contratos', null);
                state.contratos = [];
                showToast(isEdit ? 'Contrato atualizado.' : 'Contrato criado com sucesso.');
                navigateTo('contrato-detail', { id: result.contrato.id });
            } else if (result && result.status === 'queued') {
                saveCache('contratos', null);
                state.contratos = [];
                showToast('Sem conexão — o contrato foi salvo no aparelho e será enviado quando a conexão voltar.');
                navigateTo('contratos');
            } else {
                showToast((result && result.message) || 'Erro ao salvar contrato.', true);
                setSaving(false, btn);
            }
        } catch (error) {
            showToast('Erro ao salvar contrato. Tente novamente.', true);
            setSaving(false, btn);
        }
    });
}


export async function renderContratoCreatePage() {
    await renderContratoFormPage(null);
}


export async function getContratos() {
    try {
        const r = await callAPI('getContratos', { user: state.currentUser });
        if (r.status === 'success') { saveCache('contratos', r.contratos || []); }
        return r;
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}


export async function getContratoById(id) {
    try {
        return await callAPI('getContratoById', { id, user: state.currentUser });
    } catch (error) {
        return { status: 'error', message: error.message };
    }
}
