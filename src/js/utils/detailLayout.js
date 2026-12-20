// Peças comuns dos detalhes de Visita, Proposta e Funil: resumo no topo,
// barra de ações com rótulo (+ menu ⋯ com Apagar), próximo passo/retorno
// (a partir dos agendamentos que já existem), vínculos do mesmo cliente,
// anexos, linha do tempo e "Mais detalhes". Só monta HTML e lê dados que
// o app já tem — nenhum campo/coluna novo, nenhuma regra nova.
import { datePickerHtml, ligarDatePicker } from './datePicker.js';
import { state, addDocumentClickListener } from '../app.js';
import { callAPI, loadCache, saveCache } from '../api.js';
import { escapeHtml, parseDisplayDate, fieldIconSvg, normalizeContrato, formatDateForDisplay } from './format.js';
import { showToast, setSaving, openExternal } from './dom.js';

// ── Utilidades ──────────────────────────────────────────────────────────

export function vazio(v) {
    const s = String(v ?? '').trim();
    return !s || s === '-';
}

export function normCliente(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function mesmoCliente(a, b) {
    const x = normCliente(a);
    return !!x && x === normCliente(b);
}

// Respeita "telas escondidas" do usuário (Admin → editar usuário): não
// mostra vínculo/atalho pra uma tela que a pessoa não pode abrir.
export function podeVerTela(navId) {
    return !(state.currentUser?.telasBloqueadas || []).includes(navId);
}

// Dias até a data (positivo = futuro, negativo = passou, 0 = hoje).
export function diasAte(displayDate) {
    const d = parseDisplayDate(displayDate);
    if (!d) return null;
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const alvo = new Date(d); alvo.setHours(0, 0, 0, 0);
    return Math.round((alvo - hoje) / 86400000);
}

const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;

// { texto: "vence em 6 dias" | "venceu há 3 dias" | "vence hoje", tom }
export function prazoRelativo(displayDate, verbos = { futuro: 'vence', passado: 'venceu' }) {
    const dias = diasAte(displayDate);
    if (dias === null) return null;
    if (dias === 0) return { texto: `${verbos.futuro} hoje`, tom: 'perto', dias };
    if (dias > 0) return { texto: `${verbos.futuro} em ${plural(dias, 'dia', 'dias')}`, tom: dias <= 7 ? 'perto' : 'ok', dias };
    return { texto: `${verbos.passado} há ${plural(-dias, 'dia', 'dias')}`, tom: 'atrasado', dias };
}

// Hora "hh:mm" de um timestamp em ms (SyncTimestamp / Id de agendamento).
function horaDeMs(ms) {
    const d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function dataDeMs(ms) {
    const n = Number(ms);
    // Só aceita algo que pareça um timestamp em ms (2015+), não um Id curto.
    if (!Number.isFinite(n) || n < 1420070400000 || n > Date.now() + 86400000 * 365) return null;
    return new Date(n);
}

// Atualiza um item cru nos caches do aparelho (lista 90 dias e histórico
// completo) — assim a lista já abre com o valor novo, sem recarregar.
export function patchCaches(chaves, ehOItem, patch) {
    chaves.forEach((k) => {
        const c = loadCache(k);
        if (!Array.isArray(c)) return;
        let mudou = false;
        const novo = c.map((x) => { if (ehOItem(x)) { mudou = true; return { ...x, ...patch }; } return x; });
        if (mudou) saveCache(k, novo);
    });
}

// ── Agendamentos (retornos) ─────────────────────────────────────────────

// Usa o que já estiver em memória (Agenda carrega isso) e busca de novo em
// 2º plano. onAtualizou só é chamado quando a busca termina com sucesso.
export function carregarAgendamentos(onAtualizou) {
    callAPI('getAgendamentos', { user: state.currentUser })
        .then((r) => {
            if (!r || r.status !== 'success') return;
            state.agendamentos = r.agendamentos || [];
            if (onAtualizou) onAtualizou(state.agendamentos);
        })
        .catch(() => {});
    return state.agendamentos || [];
}

function pendente(a) { return String(a.status || 'Pendente').trim().toLowerCase() === 'pendente'; }

// Próximo retorno pendente: primeiro o que nasceu desta visita (quando
// for visita), senão o do mesmo cliente. Prefere o mais próximo de hoje
// em diante; sem nenhum futuro, o pendente mais recente que já passou.
function agendamentoTemOrigem(a) {
    return [a.visitaOrigemId, a.funilOrigemId, a.propostaOrigemId].some(Boolean);
}

function agendamentoOrigemCombina(a, { visitaId, funilId, propostaId } = {}) {
    return (visitaId && String(a.visitaOrigemId || '') === String(visitaId))
        || (funilId && String(a.funilOrigemId || '') === String(funilId))
        || (propostaId && String(a.propostaOrigemId || '') === String(propostaId));
}

function agendamentoPertenceAoRegistro(a, registro) {
    if (agendamentoTemOrigem(a)) return !!agendamentoOrigemCombina(a, registro);
    // Compatibilidade com retornos antigos e agendamentos sem registro de origem.
    return mesmoCliente(a.cliente, registro.cliente);
}

export function proximoRetorno(agendamentos, { cliente, visitaId, funilId, propostaId } = {}) {
    const lista = (agendamentos || []).filter(pendente).map((a) => ({ ...a, _dias: diasAte(a.dataAgendada) })).filter((a) => a._dias !== null);
    const registro = { cliente, visitaId, funilId, propostaId };
    const diretos = lista.filter((a) => agendamentoOrigemCombina(a, registro));
    const base = diretos.length
        ? diretos
        : lista.filter((a) => !agendamentoTemOrigem(a) && mesmoCliente(a.cliente, cliente));
    if (!base.length) return null;
    const futuros = base.filter((a) => a._dias >= 0).sort((a, b) => a._dias - b._dias);
    if (futuros.length) return futuros[0];
    return base.sort((a, b) => b._dias - a._dias)[0];
}

export function agendamentosDoCliente(agendamentos, { cliente, visitaId, funilId, propostaId } = {}) {
    return (agendamentos || []).filter((a) => agendamentoPertenceAoRegistro(a, { cliente, visitaId, funilId, propostaId }));
}

export function proximoPassoHtml(ret, { podeAgendar = true, textoSemRetorno = 'Nenhum retorno agendado para este cliente.' } = {}) {
    if (!ret) {
        return `
            <div class="dl-proximo is-vazio">
                <span class="dl-proximo-icone" aria-hidden="true">${fieldIconSvg('calendar')}</span>
                <div class="dl-proximo-txt"><span class="dl-proximo-rotulo">Próximo passo</span><span>${escapeHtml(textoSemRetorno)}</span></div>
                ${podeAgendar ? '<button type="button" class="mini-button" data-dl-agendar>Agendar retorno</button>' : ''}
            </div>`;
    }
    const p = prazoRelativo(ret.dataAgendada, { futuro: 'retorno', passado: 'retorno atrasado' });
    const prazoTxt = p ? (p.dias === 0 ? 'hoje' : p.dias > 0 ? `em ${plural(p.dias, 'dia', 'dias')}` : `atrasado há ${plural(-p.dias, 'dia', 'dias')}`) : '';
    return `
        <div class="dl-proximo is-${p ? p.tom : 'ok'}">
            <span class="dl-proximo-icone" aria-hidden="true">${fieldIconSvg('calendar')}</span>
            <div class="dl-proximo-txt">
                <span class="dl-proximo-rotulo">Próximo passo · retorno ${escapeHtml(ret.dataAgendada)}${prazoTxt ? ` <b>(${escapeHtml(prazoTxt)})</b>` : ''}</span>
                <span>${escapeHtml(ret.observacao || 'Retorno ao cliente')}${ret.vendedor ? ` · ${escapeHtml(ret.vendedor)}` : ''}</span>
            </div>
        </div>`;
}

// Mesmo modal de "Agendar retorno" do Funil/Nova Visita (data padrão +30
// dias, observação opcional) e o mesmo createAgendamento — só reunido aqui
// pra servir aos três detalhes.
export function abrirAgendarRetorno({ cliente, cidade, vendedor, visitaOrigemId, funilOrigemId, propostaOrigemId }, onCriado) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal-card dp-modal">
            <h3 class="dp-titulo">📅 Agendar retorno</h3>
            <p class="helper-text" style="margin-top:-0.4rem">${escapeHtml(cliente || 'Cliente')}</p>
            ${datePickerHtml('dl-ag-data', 30)}
            <div class="form-group full-width" style="text-align:left">
                <label for="dl-ag-obs">Próximo passo / observação (opcional)</label>
                <textarea id="dl-ag-obs" rows="2" placeholder="Ex: retomar contato, enviar proposta..."></textarea>
            </div>
            <button type="button" id="dl-ag-save" class="primary-button">Salvar agendamento</button>
            <button type="button" id="dl-ag-cancel" class="secondary-button">Cancelar</button>
        </div>`;
    document.body.appendChild(overlay);
    ligarDatePicker(overlay, 'dl-ag-data');
    const fechar = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) fechar(); });
    overlay.querySelector('#dl-ag-cancel').addEventListener('click', fechar);
    overlay.querySelector('#dl-ag-save').addEventListener('click', async () => {
        const btn = overlay.querySelector('#dl-ag-save');
        const dataVal = overlay.querySelector('#dl-ag-data').value;
        if (!dataVal) { showToast('Informe a data do retorno.', true); return; }
        const obsVal = overlay.querySelector('#dl-ag-obs').value.trim();
        setSaving(true, btn, 'Salvando...');
        const payload = { cliente, cidade: cidade || '', dataAgendada: dataVal, observacao: obsVal, vendedor: vendedor || '', user: state.currentUser };
        if (visitaOrigemId) payload.visitaOrigemId = visitaOrigemId;
        if (funilOrigemId) payload.funilOrigemId = funilOrigemId;
        if (propostaOrigemId) payload.propostaOrigemId = propostaOrigemId;
        const r = await callAPI('createAgendamento', payload).catch((e) => ({ status: 'error', message: e.message }));
        if (r && r.status === 'success') {
            if (r.agendamento) state.agendamentos = [...(state.agendamentos || []), r.agendamento];
            showToast('Retorno agendado com sucesso.');
            fechar();
            if (onCriado) onCriado(r.agendamento);
        } else {
            showToast((r && r.message) || 'Erro ao agendar retorno.', true);
            setSaving(false, btn);
        }
    });
}

// ── Resumo no topo ──────────────────────────────────────────────────────

// o = { tipo, cliente, statusHtml, data, hora, cidade, vendedor,
//       prazo: {texto, tom} | null, valor: string | null, selos: [html],
//       proximoHtml, acoesHtml }
export function resumoHtml(o) {
    const quando = [o.data, o.hora].filter((x) => !vazio(x)).join(' · ');
    const onde = [o.cidade, o.vendedor].filter((x) => !vazio(x));
    return `
        <section class="card dl-resumo" aria-label="Resumo">
            <div class="dl-resumo-topo">
                <div class="dl-resumo-titulo">
                    <span class="dl-eyebrow">${escapeHtml(o.tipo)}</span>
                    <h3 class="dl-cliente">${escapeHtml(o.cliente || 'Sem cliente')}</h3>
                </div>
                ${o.statusHtml ? `<div class="dl-status">${o.statusHtml}</div>` : ''}
            </div>
            <div class="dl-meta">
                ${quando ? `<span class="dl-meta-item"><span aria-hidden="true">${fieldIconSvg('calendar')}</span>${escapeHtml(quando)}</span>` : ''}
                ${onde.length ? `<span class="dl-meta-item"><span aria-hidden="true">${fieldIconSvg('pin')}</span>${onde.map(escapeHtml).join(' · ')}</span>` : ''}
            </div>
            ${(o.prazo || o.valor || (o.selos && o.selos.length)) ? `
            <div class="dl-chips">
                ${o.prazo ? `<span class="dl-prazo is-${o.prazo.tom}">${escapeHtml(o.prazo.rotulo ? o.prazo.rotulo + ' ' : '')}${escapeHtml(o.prazo.texto)}</span>` : ''}
                ${o.valor ? `<span class="dl-valor">${escapeHtml(o.valor)}</span>` : ''}
                ${(o.selos || []).join('')}
            </div>` : ''}
            <div class="dl-proximo-wrap" data-dl-proximo>${o.proximoHtml || ''}</div>
            ${o.acoesHtml || ''}
        </section>`;
}

// ── Ações com rótulo + menu ⋯ ───────────────────────────────────────────

// botoes: [{ id, label, icone (svg/emoji html), cls, title, attrs }]
// menu:   [{ id, label, perigo }]  — Apagar sempre aqui, nunca solto.
export function acoesHtml(botoes, menu = []) {
    const bts = botoes.filter(Boolean).map((b) => b.html ? b.html : `
        <button type="button" class="mini-button dl-acao ${b.cls || ''}" id="${b.id}" ${b.title ? `title="${escapeHtml(b.title)}"` : ''} ${b.attrs || ''}>
            ${b.icone ? `<span class="dl-acao-ico" aria-hidden="true">${b.icone}</span>` : ''}<span>${escapeHtml(b.label)}</span>
        </button>`).join('');
    const itens = menu.filter(Boolean);
    const mais = itens.length ? `
        <div class="visit-agenda-menu-wrap ag-more-wrap dl-mais">
            <button type="button" class="mini-button ag-more-btn dl-acao" data-dl-more aria-haspopup="true" aria-expanded="false" aria-label="Mais ações" title="Mais ações">⋯ <span>Mais</span></button>
            <div class="visit-agenda-menu" role="menu">
                ${itens.map((m) => `<button type="button" role="menuitem" id="${m.id}" class="${m.perigo ? 'ag-menu-danger' : ''}" ${m.attrs || ''}>${escapeHtml(m.label)}</button>`).join('')}
            </div>
        </div>` : '';
    return `<div class="dl-acoes">${bts}${mais}</div>`;
}

export function ligarMenus(root = document) {
    root.querySelectorAll('[data-dl-more]').forEach((b) => {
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
    addDocumentClickListener((e) => {
        if (!e.target.closest || !e.target.closest('.dl-mais, .dl-vinc-menu')) {
            document.querySelectorAll('.dl-mais .visit-agenda-menu.is-open, .dl-vinc-menu .visit-agenda-menu.is-open').forEach((m) => m.classList.remove('is-open'));
        }
    });
}

// Botão "Vincular" com um mini-menu de destinos (Proposta/Funil/Visita).
// itens: [{ id, label, desabilitado, motivo }]
export function vincularMenuHtml(itens) {
    return `
        <div class="visit-agenda-menu-wrap ag-more-wrap dl-vinc-menu dl-so-desktop">
            <button type="button" class="mini-button dl-acao" data-dl-more aria-haspopup="true" aria-expanded="false">
                <span class="dl-acao-ico" aria-hidden="true">${fieldIconSvg('link')}</span><span>Vincular</span>
            </button>
            <div class="visit-agenda-menu" role="menu">
                ${itens.map((m) => `<button type="button" role="menuitem" id="${m.id}" ${m.desabilitado ? 'disabled' : ''} title="${escapeHtml(m.motivo || '')}">${escapeHtml(m.label)}${m.desabilitado && m.motivo ? ` <small>(${escapeHtml(m.motivo)})</small>` : ''}</button>`).join('')}
            </div>
        </div>`;
}

// ── Seções ──────────────────────────────────────────────────────────────

export function secaoHtml(titulo, corpo, { id = '', extra = '', aberta = true, contagem = null } = {}) {
    return `
        <details class="card dl-secao" ${id ? `id="${id}"` : ''} ${aberta ? 'open' : ''}>
            <summary class="dl-secao-titulo"><span>${escapeHtml(titulo)}${contagem !== null ? ` <span class="dl-secao-n">${contagem}</span>` : ''}</span>${extra}</summary>
            <div class="dl-secao-corpo">${corpo}</div>
        </details>`;
}

// Linhas campo:valor só com o que tem dado (nada de "-").
export function linhasHtml(campos) {
    return campos.filter(([, v]) => !vazio(v)).map(([rotulo, valor, chave]) => `
        <div class="detail-row${String(valor).length > 24 || (String(rotulo).length > 14 && String(valor).length > 12) ? ' detail-row-block' : ''}">
            <span class="detail-label">${chave ? `<span class="detail-label-icon" aria-hidden="true">${fieldIconSvg(chave)}</span>` : ''}${escapeHtml(rotulo)}</span>
            <strong class="detail-value">${escapeHtml(valor)}</strong>
        </div>`).join('');
}

// "Mais detalhes": ID técnico (pra suporte) + nomes dos campos vazios.
export function maisDetalhesHtml({ id, campos = [], extrasHtml = '' }) {
    const vazios = campos.filter(([, v]) => vazio(v)).map(([r]) => r);
    return `
        <details class="dl-mais-detalhes">
            <summary>Mais detalhes</summary>
            <div class="dl-mais-corpo">
                ${extrasHtml}
                ${vazios.length ? `<p class="dl-vazios"><b>Sem preenchimento:</b> ${vazios.map(escapeHtml).join(', ')}</p>` : ''}
                ${id ? `<p class="dl-id-tecnico">ID (suporte): <code>${escapeHtml(id)}</code></p>` : ''}
            </div>
        </details>`;
}

// ── Vínculos do mesmo cliente ───────────────────────────────────────────

export async function carregarContratosDoCliente(cliente) {
    if (!podeVerTela('contratos')) return [];
    let lista = (state.contratos && state.contratos.length) ? state.contratos : loadCache('contratos');
    if (!Array.isArray(lista) || !lista.length) {
        const r = await callAPI('getContratos', { user: state.currentUser }).catch(() => null);
        if (r && r.status === 'success') { lista = r.contratos || []; saveCache('contratos', lista); }
    }
    return (lista || []).map(normalizeContrato).filter((c) => mesmoCliente(c.cliente, cliente));
}

function situacaoContrato(c) {
    if (c.encerrado) return 'Encerrado';
    if (c.vencido) return 'Vencido';
    if (c.venceEmBreve) return 'Vence em breve';
    return c.ativo === 'Nao' || c.ativo === 'Não' ? 'Inativo' : 'Ativo';
}

export function contratosHtml(contratos) {
    if (!contratos.length) return '<p class="dl-vazio">Nenhum contrato deste cliente.</p>';
    return contratos.map((c) => `
        <div class="dl-vinc-row">
            <button type="button" class="section-link-button" data-dl-abrir-contrato="${escapeHtml(c.id)}">${escapeHtml([c.unidade || 'Contrato', c.fim ? 'fim ' + c.fim : ''].filter(Boolean).join(' · '))}</button>
            <span class="dl-vinc-meta">${escapeHtml(situacaoContrato(c))}${c.vendedor ? ' · ' + escapeHtml(c.vendedor) : ''}</span>
        </div>`).join('');
}

// Sugestões: registros do MESMO cliente ainda sem vínculo — cada uma só
// vincula depois de confirmar. itens: [{ tipo, id, texto, meta }]
export function sugestoesHtml(itens) {
    if (!itens.length) return '';
    return `
        <div class="dl-sugestoes">
            <p class="dl-sug-titulo">Do mesmo cliente, ainda sem vínculo</p>
            ${itens.map((s) => `
                <div class="dl-vinc-row">
                    <span class="dl-sug-txt"><b>${escapeHtml(s.rotulo)}</b> ${escapeHtml(s.texto)}${s.meta ? `<span class="dl-vinc-meta"> · ${escapeHtml(s.meta)}</span>` : ''}</span>
                    <button type="button" class="mini-button" data-dl-sug="${escapeHtml(s.tipo)}" data-id="${escapeHtml(s.id)}">Vincular</button>
                </div>`).join('')}
        </div>`;
}

// ── Anexos ──────────────────────────────────────────────────────────────

// Abre um anexo de Contrato (PDF/Word) sem linkar direto pro
// drive.google.com — no celular, o app do Drive às vezes mostra "sem
// permissão" num arquivo que JÁ é público (bug conhecido do app, não da
// nossa configuração). Em vez disso, baixa os bytes pelo nosso backend
// (credencial já configurada) e abre num blob local; qualquer problema
// nesse caminho (link não é do Drive, falha de rede, etc.) cai pro link
// direto de sempre. Abre a aba ANTES do fetch (preenche depois) pra não
// esbarrar no bloqueio de pop-up dos navegadores (abrir só depois de um
// await deixa de contar como resposta direta ao clique).
export async function verAnexoContrato(url) {
    const janela = window.open('', '_blank');
    let blobUrl = '';
    try {
        const r = await callAPI('getContratoAnexoArquivo', { url });
        if (r.status === 'success' && r.dataUrl) {
            const resp = await fetch(r.dataUrl);
            blobUrl = URL.createObjectURL(await resp.blob());
        }
    } catch (e) { /* cai pro link direto abaixo */ }

    const destino = blobUrl || String(url || '');
    if (janela && !janela.closed) { janela.location.href = destino; }
    else if (!blobUrl) { openExternal(url); }
    if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}

// anexos: [{ nome, url, origem }]; itensHtml: tabela/lista de itens (Proposta)
export function anexosHtml(anexos, { itensHtml = '' } = {}) {
    const validos = (anexos || []).filter((a) => /^https?:\/\//i.test(String(a.url || '')));
    const lista = validos.map((a, i) => `
        <div class="dl-vinc-row">
            <span class="dl-sug-txt">📎 ${escapeHtml(a.nome || 'Anexo')}${a.origem ? `<span class="dl-vinc-meta"> · ${escapeHtml(a.origem)}</span>` : ''}</span>
            <button type="button" class="mini-button" data-dl-anexo="${i}">Ver / baixar</button>
        </div>`).join('');
    return {
        html: (itensHtml || '') + (lista || (itensHtml ? '' : '<p class="dl-vazio">Nenhum anexo neste registro.</p>')),
        contagem: validos.length,
        ligar: (root) => root.querySelectorAll('[data-dl-anexo]').forEach((b) => b.addEventListener('click', () => verAnexoContrato(validos[Number(b.dataset.dlAnexo)]?.url)))
    };
}

export function anexosDeContratos(contratos) {
    const out = [];
    contratos.forEach((c) => {
        const origem = `Contrato${c.unidade ? ' ' + c.unidade : ''}`;
        const principal = String(c.anexo || '').trim();
        const temPrincipal = /^https?:\/\//i.test(principal);
        // O principal pode ter sido escolhido entre os "Outros anexos"
        // ("Tornar principal") — aí ele também está na lista: usa o nome
        // dele e não repete o arquivo.
        const nomePrincipal = temPrincipal ? (c.anexos || []).find((a) => a.url === principal)?.nome : '';
        if (temPrincipal) out.push({ nome: nomePrincipal ? `Contrato principal — ${nomePrincipal}` : 'Contrato (PDF)', url: principal, origem });
        (c.anexos || []).forEach((a) => { if (!(temPrincipal && a.url === principal)) out.push({ nome: a.nome || 'Anexo', url: a.url, origem }); });
    });
    return out;
}

// ── Linha do tempo ──────────────────────────────────────────────────────

// Entradas "DD/MM/AAAA - texto" dos campos de histórico (Obs da Proposta,
// Comentários do Funil) — são registros reais, gravados com data.
export function entradasDatadas(texto) {
    return String(texto || '').split('\n').map((l) => {
        const m = l.match(/^\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*-\s*(.+)$/);
        return m ? { data: m[1], texto: m[2].trim() } : null;
    }).filter(Boolean);
}

// eventos: [{ data: 'dd/mm/aaaa' | Date, hora, titulo, detalhe, quem, tipo }]
export function timelineHtml(eventos, { limite = 6 } = {}) {
    const ev = eventos.map((e) => {
        const d = e.data instanceof Date ? e.data : parseDisplayDate(e.data);
        if (!d) return null;
        let ord = d.getTime();
        if (e.hora && /^\d{1,2}:\d{2}/.test(e.hora)) { const [h, m] = e.hora.split(':').map(Number); const x = new Date(d); x.setHours(h, m, 0, 0); ord = x.getTime(); }
        return { ...e, _d: d, _ord: ord, _txt: e.data instanceof Date ? formatDateForDisplay(e.data) : e.data };
    }).filter(Boolean).sort((a, b) => b._ord - a._ord || (a.ordem || 0) - (b.ordem || 0));
    if (!ev.length) return '<p class="dl-vazio">Sem eventos com data registrada.</p>';
    const item = (e, i) => `
        <li class="dl-tl-item dl-tl-${e.tipo || 'info'}${i >= limite ? ' dl-tl-extra' : ''}"${i >= limite ? ' hidden' : ''}>
            <span class="dl-tl-dot" aria-hidden="true"></span>
            <div class="dl-tl-corpo">
                <div class="dl-tl-topo"><b>${escapeHtml(e.titulo)}</b><span class="dl-tl-quando">${escapeHtml(e._txt)}${e.hora ? ' · ' + escapeHtml(e.hora) : ''}</span></div>
                ${e.detalhe ? `<p class="dl-tl-det">${escapeHtml(e.detalhe)}</p>` : ''}
                ${e.quem ? `<span class="dl-tl-quem">${escapeHtml(e.quem)}</span>` : ''}
            </div>
        </li>`;
    return `
        <ol class="dl-timeline">${ev.map(item).join('')}</ol>
        ${ev.length > limite ? `<button type="button" class="text-link dl-tl-mais" data-dl-tl-mais>Ver todos (${ev.length})</button>` : ''}`;
}

export function ligarTimeline(root = document) {
    root.querySelectorAll('[data-dl-tl-mais]').forEach((b) => b.addEventListener('click', () => {
        b.closest('.dl-secao-corpo')?.querySelectorAll('.dl-tl-extra').forEach((li) => { li.hidden = false; });
        b.remove();
    }));
}

// Eventos dos agendamentos (retornos) — data de criação vem do próprio Id
// (timestamp) quando der; senão da coluna Data.
export function eventosDeAgendamentos(ags) {
    const out = [];
    (ags || []).forEach((a) => {
        const criado = dataDeMs(a.id);
        const st = String(a.status || 'Pendente');
        if (criado || a.data) {
            out.push({
                data: criado || a.data, hora: criado ? horaDeMs(a.id) : '',
                titulo: `Retorno agendado para ${a.dataAgendada || '—'}`,
                detalhe: [a.observacao, st !== 'Pendente' ? `Situação: ${st}` : ''].filter(Boolean).join(' · '),
                quem: a.vendedor || '', tipo: 'retorno'
            });
        }
    });
    return out;
}

// Prefere a data "Atualização" gravada no registro; a hora só entra quando
// o carimbo interno (SyncTimestamp) é do mesmo dia — senão fica só a data.
export function eventoUltimaAlteracao(syncTs, dataDisplay, titulo = 'Última atualização') {
    const d = dataDeMs(syncTs);
    if (!vazio(dataDisplay)) {
        const alvo = parseDisplayDate(dataDisplay);
        const hora = d && alvo && formatDateForDisplay(d) === formatDateForDisplay(alvo) ? horaDeMs(syncTs) : '';
        return { data: dataDisplay, hora, titulo, tipo: 'edicao' };
    }
    if (d) return { data: d, hora: horaDeMs(syncTs), titulo, tipo: 'edicao' };
    return null;
}

// Ligações comuns: abrir contrato, agendar retorno.
export function ligarComuns(root, { navigateTo, agendar }) {
    root.querySelectorAll('[data-dl-abrir-contrato]').forEach((b) => b.addEventListener('click', () => navigateTo('contrato-detail', { id: b.dataset.dlAbrirContrato })));
    root.querySelectorAll('[data-dl-agendar]').forEach((b) => b.addEventListener('click', agendar));
    ligarTimeline(root);
}

// Confirmação padrão do app (excluir, encerrar, marcar como perdido...).
// Ícone + título + texto + (opcional) resumo do item, botões grandes um
// embaixo do outro no celular. `resumo` é texto simples (uma ou duas
// linhas, \n quebra) que identifica o que vai ser afetado.
export function confirmar({ titulo, texto, botao = 'Confirmar', perigo = true, campo = null, resumo = '', icone = '' }) {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        const ico = icone || (perigo ? '🗑️' : '✓');
        const resumoHtml = resumo ? `<div class="conf-resumo">${String(resumo).split('\n').map((l, i) => i === 0 ? `<b>${escapeHtml(l)}</b>` : `<span>${escapeHtml(l)}</span>`).join('')}</div>` : '';
        overlay.innerHTML = `
            <div class="modal-card conf-card${perigo ? ' is-perigo' : ''}" role="alertdialog" aria-modal="true" aria-labelledby="dl-conf-titulo">
                <div class="conf-ico" aria-hidden="true">${ico}</div>
                <h3 id="dl-conf-titulo">${escapeHtml(titulo)}</h3>
                <p class="conf-texto">${escapeHtml(texto)}</p>
                ${resumoHtml}
                ${campo ? `
                <div class="form-group full-width conf-campo">
                    <label for="dl-conf-campo">${escapeHtml(campo.rotulo)}</label>
                    <textarea id="dl-conf-campo" rows="2" placeholder="${escapeHtml(campo.placeholder || '')}">${escapeHtml(campo.valor || '')}</textarea>
                </div>` : ''}
                <div class="conf-botoes">
                    <button type="button" class="primary-button${perigo ? ' dl-btn-perigo' : ''}" id="dl-conf-sim">${escapeHtml(botao)}</button>
                    <button type="button" class="secondary-button" id="dl-conf-nao">Cancelar</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        let esc = null;
        const fim = (v) => { if (esc) document.removeEventListener('keydown', esc); overlay.remove(); resolve(v); };
        overlay.addEventListener('click', (e) => { if (e.target === overlay) fim(null); });
        overlay.querySelector('#dl-conf-nao').addEventListener('click', () => fim(null));
        overlay.querySelector('#dl-conf-sim').addEventListener('click', () => {
            if (campo) {
                const v = overlay.querySelector('#dl-conf-campo').value.trim();
                if (campo.obrigatorio && !v) { showToast(`Informe ${campo.rotulo.toLowerCase()}.`, true); return; }
                fim({ valor: v });
            } else fim({});
        });
        esc = (e) => { if (e.key === 'Escape') fim(null); };
        document.addEventListener('keydown', esc);
        // Foco no Cancelar (ação segura) — Enter não apaga nada por engano.
        setTimeout(() => overlay.querySelector(campo ? '#dl-conf-campo' : '#dl-conf-nao')?.focus(), 30);
    });
}
