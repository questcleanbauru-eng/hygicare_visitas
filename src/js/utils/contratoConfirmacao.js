// Lembrete de confirmação de contrato (Contratos → 🔔 Lembrete mensal/
// bimestral/semestral/personalizado) visto FORA da tela de Contratos: a
// seção "Confirmação de contratos" da tela de Lembretes e o tipo
// "Contratos" da Agenda. Nada é gravado à parte — a data de cada pedido é
// calculada do próprio contrato (lembreteConfirmacaoContrato em format.js,
// mesma regra do envio diário), então confirmar ou mudar o período no
// contrato já reflete aqui sozinho.
import { state, navigateTo } from '../app.js';
import { callAPI, loadCache, saveCache } from '../api.js';
import { escapeHtml, normalizeContrato, lembreteConfirmacaoContrato, periodoConfirmacaoLabel } from './format.js';
import { showToast, setSaving } from './dom.js';
import { podeVerTela } from './detailLayout.js';

// Lista crua (como vem do getContratos) já em memória ou no cache local.
export function contratosEmCache() {
    if (Array.isArray(state.contratos) && state.contratos.length) return state.contratos;
    return loadCache('contratos') || [];
}

// Busca a lista atual no servidor (mesmo filtro de sempre: vendedor só vê
// os dele). null = falhou; [] = sem acesso à tela de Contratos.
let _ultimaBusca = 0;
export async function buscarContratos({ seMaisVelhoQue = 0 } = {}) {
    if (!podeVerTela('contratos')) return [];
    if (seMaisVelhoQue && Date.now() - _ultimaBusca < seMaisVelhoQue) return null;
    _ultimaBusca = Date.now();
    const r = await callAPI('getContratos', { user: state.currentUser }).catch(() => null);
    if (!(r && r.status === 'success')) return null;
    state.contratos = r.contratos || [];
    saveCache('contratos', state.contratos);
    return state.contratos;
}

// [{ c (contrato normalizado), lem: { data, aguardando, intervalo } }] —
// aguardando primeiro, depois pela data do próximo pedido.
export function contratosComConfirmacao(lista) {
    if (!podeVerTela('contratos')) return [];
    return (lista || []).map(normalizeContrato)
        .map((c) => ({ c, lem: lembreteConfirmacaoContrato(c) }))
        .filter((x) => x.lem)
        .sort((a, b) => (Number(b.lem.aguardando) - Number(a.lem.aguardando)) || (a.lem.data - b.lem.data));
}

const dataBr = (d) => d.toLocaleDateString('pt-BR');
function diasAte(d) {
    const hoje = new Date(); hoje.setHours(12, 0, 0, 0);
    const alvo = new Date(d); alvo.setHours(12, 0, 0, 0);
    return Math.round((alvo - hoje) / 86400000);
}

// Texto + cor (classe de status-tag) do prazo de um pedido.
export function prazoConfirmacao(lem) {
    if (lem.aguardando) return { texto: `Aguardando desde ${dataBr(lem.data)}`, cls: 'erro', atrasado: true };
    const dias = diasAte(lem.data);
    if (dias < 0) return { texto: `Atrasado · ${dataBr(lem.data)}`, cls: 'erro', atrasado: true };
    if (dias === 0) return { texto: 'Hoje', cls: 'apresentacao', atrasado: false };
    if (dias === 1) return { texto: 'Amanhã', cls: 'apresentacao', atrasado: false };
    return { texto: `Em ${dias} dias · ${dataBr(lem.data)}`, cls: dias <= 7 ? 'apresentacao' : 'preventiva', atrasado: false };
}

export function tituloContrato(c) {
    return `${c.cliente || 'Cliente'}${c.unidade ? ' — ' + c.unidade : ''}`;
}

export function metaConfirmacao(c, { comVendedor = true } = {}) {
    const periodo = periodoConfirmacaoLabel(c.confirmacaoIntervalo);
    return [
        comVendedor ? c.vendedor : '',
        `Lembrete ${periodo}`,
        c.confirmadoAtivoEm ? `última confirmação ${c.confirmadoAtivoEm}` : ''
    ].filter(Boolean).join(' · ');
}

// "✓ Confirmar que segue ativo" — mesma ação do detalhe do contrato.
export async function confirmarContratoAtivo(id, btn) {
    if (btn) setSaving(true, btn, '');
    const r = await callAPI('updateContrato', { id, confirmarAtivo: true, user: state.currentUser })
        .catch((e) => ({ status: 'error', message: e.message }));
    if (btn) setSaving(false, btn);
    if (!(r && r.status === 'success')) {
        showToast((r && r.message) || 'Não foi possível confirmar o contrato.', true);
        return false;
    }
    const lista = Array.isArray(state.contratos) && state.contratos.length ? state.contratos : (loadCache('contratos') || []);
    const idx = lista.findIndex((x) => String(x.id || x.Id) === String(id));
    if (idx >= 0 && r.contrato) lista[idx] = r.contrato;
    state.contratos = lista;
    saveCache('contratos', lista);
    showToast('Contrato confirmado como ativo — o próximo pedido conta a partir de hoje.');
    return true;
}

// ── Seção da tela de Lembretes ─────────────────────────────────────────
// Só aparece o que pede ação: aguardando/atrasado ou com pedido nos
// próximos JANELA_DIAS dias (mesma janela do card "Próximos 7 dias").
// Confirmou → o próximo pedido vai pra frente e o contrato sai da tela até
// faltar 1 semana de novo; sem nada pendente, a seção inteira some. (Os
// contratos em dia continuam na Agenda, na data do próximo pedido.)
const LIMITE = 8;
const JANELA_DIAS = 7;
let _mostrarTodos = false;

function precisaAcao(lem) {
    return prazoConfirmacao(lem).atrasado || diasAte(lem.data) <= JANELA_DIAS;
}

function itemHtml({ c, lem }) {
    const p = prazoConfirmacao(lem);
    return `
        <div class="lem-ct-item${p.atrasado ? ' is-atrasado' : ''}">
            <button type="button" class="lem-ct-info" data-lem-ct-abrir="${escapeHtml(c.id)}" title="Abrir o contrato">
                <strong>${escapeHtml(tituloContrato(c))}</strong>
                <span class="item-meta">${escapeHtml(metaConfirmacao(c))}</span>
            </button>
            <span class="status-tag ${p.cls}">${escapeHtml(p.texto)}</span>
            <button type="button" class="mini-button lem-ct-confirmar" data-lem-ct-confirmar="${escapeHtml(c.id)}">✓ Confirmar ativo</button>
        </div>`;
}

// Desenha a seção em `el` com o que houver em cache e, se fizer tempo que
// não busca, atualiza do servidor em 2º plano e redesenha.
export function renderConfirmacoesContratos(el) {
    if (!el) return;
    if (!podeVerTela('contratos')) { el.innerHTML = ''; return; }
    const desenhar = () => {
        if (!el.isConnected) return;
        const pendentes = contratosComConfirmacao(contratosEmCache()).filter((x) => precisaAcao(x.lem));
        if (!pendentes.length) { el.innerHTML = ''; return; }
        const atrasados = pendentes.filter((x) => prazoConfirmacao(x.lem).atrasado).length;
        const visiveis = _mostrarTodos ? pendentes : pendentes.slice(0, LIMITE);
        el.innerHTML = `
            <section class="card lem-ct-sec">
                <div class="lem-lista-head">
                    <p class="section-label" style="margin:0">🔔 Confirmação de contratos <span class="lem-count">(${pendentes.length}${atrasados ? ` · ${atrasados} aguardando` : ''})</span></p>
                    <span class="lem-ordem">Aparecem 1 semana antes do pedido — confirmou, sai da lista</span>
                </div>
                <div class="lem-ct-lista">${visiveis.map(itemHtml).join('')}</div>
                ${pendentes.length > LIMITE ? `<button type="button" class="text-link" data-lem-ct-todos>${_mostrarTodos ? 'Mostrar menos' : `Mostrar todos (${pendentes.length})`}</button>` : ''}
            </section>`;
        el.querySelectorAll('[data-lem-ct-abrir]').forEach((b) => b.addEventListener('click', () => navigateTo('contrato-detail', { id: b.dataset.lemCtAbrir })));
        el.querySelectorAll('[data-lem-ct-confirmar]').forEach((b) => b.addEventListener('click', async () => {
            if (await confirmarContratoAtivo(b.dataset.lemCtConfirmar, b)) desenhar();
        }));
        el.querySelector('[data-lem-ct-todos]')?.addEventListener('click', () => { _mostrarTodos = !_mostrarTodos; desenhar(); });    };
    desenhar();
    buscarContratos({ seMaisVelhoQue: 60000 }).then((lista) => { if (lista) desenhar(); });
}
