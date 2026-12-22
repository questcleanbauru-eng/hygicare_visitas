// Lançar várias visitas de uma vez — só para clientes já cadastrados.
// Cada visita: cliente, tipo e observação. Data no topo (vale pra todas);
// horário = o do celular na hora de salvar. Dentro de cada visita dá pra
// concluir o retorno que já estava marcado e agendar o próximo.
// Liberada por pessoa: Admin → Usuários → "Lançar várias visitas".
//
// Cada visita é gravada pelo mesmo caminho da Nova Visita (createVisit com
// a fila offline), então histórico, relatórios e permissões não mudam.

import { state, navigateTo } from '../app.js';
import { ensureFormData, attemptOrQueue, saveCache } from '../api.js';
import { escapeHtml, clienteSearchItem, findClienteByNome, clienteNomeParaGravar } from '../utils/format.js';
import { initializeSearchableInput, showToast, setSaving, openExternal } from '../utils/dom.js';
import { ensureStyles, renderBreadcrumb } from '../utils/ui.js';
import { clientesRecentes, tiposMaisUsados } from '../utils/recentes.js';
import { carregarAgendamentos, normCliente } from '../utils/detailLayout.js';
import { listaCarregada } from '../utils/inicioExtras.js';
import { efeitoVisitaRegistrada } from '../utils/efeitos.js';
import { getWhatsappConfigForVisit, buildWhatsappMessage } from './visits.js';

const pad = (n) => String(n).padStart(2, '0');
const isoLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const deIso = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const deBr = (s) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(s || '')); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null; };
const br = (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
const hoje0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const maisDias = (base, n) => { const d = new Date(base); d.setDate(d.getDate() + n); return d; };
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

let _seq = 0;
let _visitas = [];      // [{ uid, cliente, tipo, obs, concluirAg, agId, retorno }]
let _dataIso = '';
let _agendamentos = [];

function novaVisita() { return { uid: ++_seq, cliente: '', tipo: '', obs: '', concluirAg: true, agId: null, retorno: '' }; }

// Retorno pendente do cliente até a data das visitas (atrasado ou do dia).
// Índice por nome normalizado, montado uma vez por data/lista — antes a
// busca comparava cada cliente da carteira com cada agendamento (lento com
// carteira grande).
let _indice = null;
function indiceRetornos() {
    if (_indice) return _indice;
    const limite = deIso(_dataIso) || hoje0();
    const meu = String(state.currentUser?.name || '').trim().toLowerCase();
    const m = new Map();
    for (const a of (_agendamentos || [])) {
        if (String(a.status || 'Pendente').trim().toLowerCase() !== 'pendente') continue;
        if (String(a.vendedor || '').trim().toLowerCase() !== meu) continue;
        const d = deBr(a.dataAgendada);
        if (!d || d > limite) continue;
        const k = normCliente(a.cliente);
        if (!k) continue;
        const atual = m.get(k);
        if (!atual || d > atual.d) m.set(k, { a, d });
    }
    _indice = m;
    return m;
}
function retornoPendente(nomeCliente) {
    if (!nomeCliente) return null;
    return indiceRetornos().get(normCliente(nomeCliente)) || null;
}

export async function renderVariasVisitasPage() {
    ensureStyles('visits');
    const main = document.getElementById('main-content');
    if (!state.canVariasVisitas) {
        main.innerHTML = `${renderBreadcrumb([{ label: 'Início', page: 'dashboard' }, { label: 'Lançamento rápido' }])}
            <div class="lv-vazio"><div class="lv-vazio-ic">🔒</div><b>Ainda não liberado para você</b><p>Peça ao administrador para liberar “Lançar várias visitas”.</p></div>`;
        return;
    }
    main.innerHTML = `<div class="lv-carregando">Carregando clientes…</div>`;
    const r = await ensureFormData();
    if (!r || r.status !== 'success' || !state.formData) {
        main.innerHTML = `<p class="error-message">${escapeHtml((r && r.message) || 'Não foi possível carregar os clientes.')}</p>`;
        return;
    }
    _seq = 0;
    _visitas = [novaVisita()];
    _dataIso = isoLocal(hoje0());
    _indice = null;
    _agendamentos = carregarAgendamentos((lista) => { _agendamentos = lista || []; _indice = null; atualizarRetornos(); }) || [];
    state.formDirty = false;
    desenharTela();
}

function desenharTela() {
    const main = document.getElementById('main-content');
    main.innerHTML = `
        ${renderBreadcrumb([{ label: 'Início', page: 'dashboard' }, { label: 'Lançamento rápido' }])}
        <div class="lv">
            <div class="page-header"><div class="page-header-title-group"><h2>⚡ Lançamento rápido</h2></div></div>
            <p class="lv-sub">Cliente, tipo e observação · só clientes já cadastrados. Para fotos e despesas, use <button type="button" class="lv-aviso-link" id="lv-ir-normal">Registrar visita</button>.</p>
            <section class="lv-card">
                <label class="lv-label" for="lv-data">Data das visitas <span class="req-mark">*</span></label>
                <input type="date" id="lv-data" class="lv-input" value="${_dataIso}" max="${isoLocal(hoje0())}">
                <div class="lv-chips" role="group" aria-label="Atalhos de data">
                    <button type="button" class="lv-chip" data-lv-dia="0">Hoje</button>
                    <button type="button" class="lv-chip" data-lv-dia="-1">Ontem</button>
                </div>
                <p class="lv-ajuda">Vale para todas. O horário é o do celular na hora de salvar.</p>
            </section>
            <div id="lv-lista"></div>
            <button type="button" class="lv-add" id="lv-add">＋ Adicionar mais 1 visita</button>
        </div>
        <div class="lv-rodape">
            <button type="button" class="primary-button lv-salvar" id="lv-salvar"></button>
            <p class="lv-dica">Sem internet? Ficam guardadas e sobem sozinhas.</p>
        </div>`;
    main.querySelector('#lv-data').addEventListener('change', (e) => { _dataIso = e.target.value || isoLocal(hoje0()); _indice = null; marcarChipsData(); atualizarRetornos(); });
    main.querySelectorAll('[data-lv-dia]').forEach((b) => b.addEventListener('click', () => {
        _dataIso = isoLocal(maisDias(hoje0(), Number(b.dataset.lvDia)));
        _indice = null;
        main.querySelector('#lv-data').value = _dataIso;
        marcarChipsData(); atualizarRetornos();
    }));
    main.querySelector('#lv-add').addEventListener('click', () => {
        const v = novaVisita(); _visitas.push(v);
        main.querySelector('#lv-lista').insertAdjacentHTML('beforeend', blocoHtml(v, _visitas.length));
        ligarBloco(v);
        const bloco = main.querySelector(`[data-lv="${v.uid}"]`);
        bloco.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setTimeout(() => bloco.querySelector('.lv-cliente')?.focus(), 350);
        atualizarRodape();
    });
    main.querySelector('#lv-salvar').addEventListener('click', salvarTudo);
    main.querySelector('#lv-ir-normal').addEventListener('click', () => navigateTo('visit-new', { prospeccaoInicial: 'Nao' }));
    const lista = main.querySelector('#lv-lista');
    lista.innerHTML = _visitas.map((v, i) => blocoHtml(v, i + 1)).join('');
    _visitas.forEach(ligarBloco);
    marcarChipsData();
    atualizarRodape();
    posicionarRodape();
    ligarTeclado();
}

// Teclado do celular: o campo tocado sobe pra ficar visível (o do cliente
// vai pro topo, pra lista de sugestões aparecer inteira) e o botão Salvar
// some enquanto o teclado está aberto.
function ligarTeclado() {
    const main = document.querySelector('.lv');
    if (!main || main._teclado) return;
    main._teclado = true;
    const topoLivre = () => (document.querySelector('header, .app-header, .top-bar')?.getBoundingClientRect().bottom || 60) + 12;
    main.addEventListener('focusin', (e) => {
        const el = e.target.closest('input, textarea, select');
        if (!el || el.type === 'date' || el.type === 'checkbox') return;
        const subir = () => {
            const vv = window.visualViewport;
            const alturaVisivel = vv ? vv.height : window.innerHeight;
            const r = el.getBoundingClientRect();
            if (el.classList.contains('lv-cliente')) {
                window.scrollBy({ top: r.top - topoLivre(), behavior: 'smooth' });
            } else if (r.bottom > alturaVisivel - 16 || r.top < topoLivre()) {
                window.scrollBy({ top: r.top - Math.max(topoLivre(), (alturaVisivel - r.height) / 3), behavior: 'smooth' });
            }
        };
        setTimeout(subir, 60); setTimeout(subir, 380);
    });
    const vv = window.visualViewport;
    if (vv) {
        const ajustar = () => {
            const rod = document.querySelector('.lv-rodape');
            if (!rod) { vv.removeEventListener('resize', ajustar); return; }
            rod.classList.toggle('is-teclado', window.innerHeight - vv.height > 150);
        };
        vv.addEventListener('resize', ajustar);
    }
}

// O botão Salvar fica logo acima da barra de baixo do app (que some ao
// rolar e volta) — acompanha a posição dela.
let _rodapeObs = null;
function posicionarRodape() {
    const rod = document.querySelector('.lv-rodape');
    const nav = document.getElementById('bottom-nav');
    if (!rod) return;
    const ajustar = () => {
        if (!document.body.contains(rod)) { window.removeEventListener('resize', ajustar); _rodapeObs?.disconnect(); return; }
        let alt = 0;
        if (nav && getComputedStyle(nav).display !== 'none') {
            const r = nav.getBoundingClientRect();
            alt = Math.max(0, window.innerHeight - r.top);
        }
        rod.style.bottom = alt + 'px';
    };
    ajustar();
    window.addEventListener('resize', ajustar);
    _rodapeObs?.disconnect();
    if (nav) {
        _rodapeObs = new MutationObserver(() => { ajustar(); setTimeout(ajustar, 320); });
        _rodapeObs.observe(nav, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    setTimeout(ajustar, 400);
}

function marcarChipsData() {
    const h = isoLocal(hoje0()), o = isoLocal(maisDias(hoje0(), -1));
    document.querySelectorAll('[data-lv-dia]').forEach((b) => b.classList.toggle('is-on', (b.dataset.lvDia === '0' && _dataIso === h) || (b.dataset.lvDia === '-1' && _dataIso === o)));
}

function tiposDaTela() {
    const todos = ((state.formData && state.formData.tiposVisita) || []).map((t) => t.tipo).filter(Boolean);
    const mais = tiposMaisUsados(todos, 4).filter((t) => todos.includes(t));
    const chips = [...new Set([...mais, ...todos])].slice(0, 4);
    return { todos, chips };
}

function blocoHtml(v, n) {
    const { todos, chips } = tiposDaTela();
    const outros = todos.filter((t) => !chips.includes(t));
    return `
        <section class="lv-card lv-visita" data-lv="${v.uid}">
            <div class="lv-vh">
                <span class="lv-vn"><span class="lv-num">${n}</span>Visita ${n}</span>
                ${n > 1 || _visitas.length > 1 ? `<button type="button" class="lv-remover" data-lv-remover aria-label="Remover visita ${n}">✕ Remover</button>` : ''}
            </div>
            <div class="form-group client-select-group lv-f">
                <label class="lv-label">Cliente <span class="req-mark">*</span></label>
                <input type="text" class="lv-cliente lv-input" placeholder="🔍 Buscar cliente cadastrado" autocomplete="off" value="${escapeHtml(v.cliente)}">
                <div class="searchable-select-menu lv-cliente-menu"></div>
                <p class="lv-cli-info"></p>
            </div>
            <div class="lv-f">
                <span class="lv-label">Tipo da visita <span class="req-mark">*</span></span>
                <div class="lv-tipos" role="group">
                    ${chips.map((t) => `<button type="button" class="lv-tipo${v.tipo === t ? ' is-on' : ''}" data-lv-tipo="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')}
                    ${outros.length ? `<select class="lv-tipo-outro${outros.includes(v.tipo) ? ' is-on' : ''}" aria-label="Outro tipo"><option value="">Outro…</option>${outros.map((t) => `<option ${v.tipo === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}</select>` : ''}
                </div>
            </div>
            <p class="lv-wa" hidden>📲 Este tipo pede compartilhar no WhatsApp — ao salvar, o app abre o envio.</p>
            <div class="lv-f">
                <div class="lv-obs-h"><label class="lv-label">Observação</label><button type="button" class="obs-dictate-btn lv-ditar" hidden>🎤 Ditar</button></div>
                <textarea class="lv-obs lv-input" rows="2" maxlength="1000" placeholder="O que foi feito nessa visita?">${escapeHtml(v.obs)}</textarea>
            </div>
            <div class="lv-ret-box"></div>
            <div class="lv-prox"></div>
        </section>`;
}

let _itensCache = null, _itensDe = null;
function itensClientes() {
    const lista = state.formData.clientes || [];
    if (_itensCache && _itensDe === lista) return _itensCache;
    _itensDe = lista;
    _itensCache = lista.map((c) => clienteSearchItem(c));
    return _itensCache;
}

function ligarBloco(v) {
    const bloco = document.querySelector(`[data-lv="${v.uid}"]`);
    if (!bloco) return;
    const input = bloco.querySelector('.lv-cliente');
    const clientes = (state.formData.clientes || []);
    const itens = itensClientes();
    // retornos de hoje primeiro, depois os recentes
    const comRetorno = itens.map((it) => it.value).filter((nome) => retornoPendente(nome)).slice(0, 5);
    initializeSearchableInput({
        input, menu: bloco.querySelector('.lv-cliente-menu'), items: itens,
        pinned: [...new Set([...comRetorno, ...clientesRecentes(itens.map((it) => it.value), 5)])].slice(0, 8),
        pinnedLabel: comRetorno.length ? 'Retorno marcado / Recentes' : 'Recentes',
        onSelect: (valor) => { v.cliente = valor; state.formDirty = true; atualizarCliente(v); }
    });
    input.addEventListener('change', () => { const c = findClienteByNome(clientes, input.value); v.cliente = c ? clienteNomeParaGravar(c) : ''; atualizarCliente(v); });
    bloco.querySelectorAll('[data-lv-tipo]').forEach((b) => b.addEventListener('click', () => {
        v.tipo = b.dataset.lvTipo; state.formDirty = true;
        bloco.querySelectorAll('[data-lv-tipo]').forEach((x) => x.classList.toggle('is-on', x === b));
        const sel = bloco.querySelector('.lv-tipo-outro'); if (sel) { sel.value = ''; sel.classList.remove('is-on'); }
        bloco.querySelector('.lv-tipos').classList.remove('lv-erro');
    }));
    bloco.querySelector('.lv-tipo-outro')?.addEventListener('change', (e) => {
        v.tipo = e.target.value; state.formDirty = true;
        bloco.querySelectorAll('[data-lv-tipo]').forEach((x) => x.classList.remove('is-on'));
        e.target.classList.toggle('is-on', !!v.tipo);
        bloco.querySelector('.lv-tipos').classList.remove('lv-erro');
    });
    const avisoWa = () => { const c = v.tipo && getWhatsappConfigForVisit(v.tipo); bloco.querySelector('.lv-wa').hidden = !(c && c.obrigatorio); };
    bloco.querySelectorAll('[data-lv-tipo]').forEach((b) => b.addEventListener('click', avisoWa));
    bloco.querySelector('.lv-tipo-outro')?.addEventListener('change', avisoWa);
    avisoWa();
    const obs = bloco.querySelector('.lv-obs');
    obs.addEventListener('input', () => { v.obs = obs.value; state.formDirty = true; });
    ligarDitado(bloco.querySelector('.lv-ditar'), obs);
    bloco.querySelector('[data-lv-remover]')?.addEventListener('click', () => {
        _visitas = _visitas.filter((x) => x !== v);
        if (!_visitas.length) _visitas.push(novaVisita());
        desenharTela();
    });
    atualizarCliente(v);
}

function atualizarCliente(v) {
    const bloco = document.querySelector(`[data-lv="${v.uid}"]`);
    if (!bloco) return;
    const c = v.cliente ? findClienteByNome(state.formData.clientes || [], v.cliente) : null;
    const info = bloco.querySelector('.lv-cli-info');
    if (c) {
        const falta = [!c.cidade && 'cidade', !c.areaAtuacao && 'área de atuação'].filter(Boolean);
        info.innerHTML = falta.length
            ? `⚠️ O cadastro está sem ${falta.join(' e ')}. Registre esta pela <b>Nova Visita</b>.`
            : escapeHtml([c.cidade, c.areaAtuacao].filter(Boolean).join(' · '));
        info.classList.toggle('is-alerta', !!falta.length);
        bloco.querySelector('.lv-cliente').classList.remove('lv-erro');
    } else { info.textContent = ''; info.classList.remove('is-alerta'); }
    desenharRetorno(v);
    desenharProximo(v);
}

function atualizarRetornos() { _visitas.forEach((v) => desenharRetorno(v)); }

function desenharRetorno(v) {
    const box = document.querySelector(`[data-lv="${v.uid}"] .lv-ret-box`);
    if (!box) return;
    const p = retornoPendente(v.cliente);
    v.agId = p ? p.a.id : null;
    if (!p) { box.innerHTML = ''; return; }
    const diaVisita = deIso(_dataIso) || hoje0();
    const atrasado = p.d < diaVisita;
    box.innerHTML = `
        <label class="lv-ret${v.concluirAg ? ' is-on' : ''}">
            <input type="checkbox" class="lv-ret-ck" ${v.concluirAg ? 'checked' : ''}>
            <span><b>Concluir o retorno ${atrasado ? `atrasado (${escapeHtml(p.a.dataAgendada)})` : 'marcado para esse dia'}</b>
            ${p.a.observacao ? `<small>“${escapeHtml(p.a.observacao)}”</small>` : ''}</span>
        </label>`;
    box.querySelector('.lv-ret-ck').addEventListener('change', (e) => { v.concluirAg = e.target.checked; box.querySelector('.lv-ret').classList.toggle('is-on', v.concluirAg); });
}

function desenharProximo(v) {
    const box = document.querySelector(`[data-lv="${v.uid}"] .lv-prox`);
    if (!box) return;
    if (!v.cliente) { box.innerHTML = ''; return; }
    if (!v.aberto && !v.retorno) {
        box.innerHTML = `<button type="button" class="lv-prox-link">＋ Agendar próximo retorno</button>`;
        box.querySelector('.lv-prox-link').addEventListener('click', () => { v.aberto = true; desenharProximo(v); });
        return;
    }
    const base = hoje0();
    const opc = [7, 15, 30].map((n) => ({ n, iso: isoLocal(maisDias(base, n)) }));
    const sel = deIso(v.retorno);
    const resumo = sel ? (() => { const dias = Math.round((sel - base) / 86400000); return `Retorno em ${DIAS[sel.getDay()]}, ${br(sel)} · ${dias === 0 ? 'hoje' : dias === 1 ? 'amanhã' : `daqui a ${dias} dias`}`; })() : 'Escolha quando voltar.';
    box.innerHTML = `
        <div class="lv-agb">
            <div class="lv-agb-t"><span>📅 Próximo retorno</span><button type="button" class="lv-agb-x" aria-label="Não agendar">✕</button></div>
            <div class="lv-chips">
                ${opc.map((o) => `<button type="button" class="lv-chip${v.retorno === o.iso ? ' is-on' : ''}" data-lv-ret="${o.iso}">+${o.n} dias</button>`).join('')}
                <label class="lv-chip lv-chip-data${v.retorno && !opc.some((o) => o.iso === v.retorno) ? ' is-on' : ''}">Escolher…<input type="date" class="lv-ret-data" min="${isoLocal(base)}" value="${v.retorno || ''}"></label>
            </div>
            <p class="lv-agb-res">${resumo}</p>
        </div>`;
    box.querySelectorAll('[data-lv-ret]').forEach((b) => b.addEventListener('click', () => { v.retorno = b.dataset.lvRet; state.formDirty = true; desenharProximo(v); }));
    box.querySelector('.lv-ret-data').addEventListener('change', (e) => { v.retorno = e.target.value; desenharProximo(v); });
    box.querySelector('.lv-agb-x').addEventListener('click', () => { v.retorno = ''; v.aberto = false; desenharProximo(v); });
}

function ligarDitado(btn, textarea) {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor || !btn) return;
    btn.hidden = false;
    let rec = null, ouvindo = false;
    const parar = () => { ouvindo = false; btn.classList.remove('obs-dictate-active'); btn.textContent = '🎤 Ditar'; };
    btn.addEventListener('click', () => {
        if (ouvindo) { rec?.stop(); return; }
        rec = new Ctor(); rec.lang = 'pt-BR'; rec.interimResults = false; rec.maxAlternatives = 1;
        rec.onstart = () => { ouvindo = true; btn.classList.add('obs-dictate-active'); btn.textContent = '🔴 Ouvindo...'; };
        rec.onerror = parar; rec.onend = parar;
        rec.onresult = (ev) => {
            const t = Array.from(ev.results).map((r) => r[0].transcript).join(' ').trim();
            if (!t) return;
            textarea.value = (textarea.value.trim() + (textarea.value.trim() ? ' ' : '') + t).trim();
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        };
        rec.start();
    });
}

function atualizarRodape() {
    const btn = document.getElementById('lv-salvar');
    if (!btn) return;
    const n = _visitas.length;
    btn.textContent = `💾 Salvar ${n} ${n === 1 ? 'visita' : 'visitas'}`;
}

function veiculoPadrao() {
    const meu = String(state.currentUser?.name || '').trim().toLowerCase();
    const ultima = (listaCarregada('visits') || [])
        .filter((x) => String(x.vendedorGerente || x['Vendedor/Gerente'] || '').trim().toLowerCase() === meu)
        .map((x) => x.veiculo || x['Qual o Veículo?']).find(Boolean);
    return ultima || 'Particular';
}

async function salvarTudo() {
    const btn = document.getElementById('lv-salvar');
    // Confere tudo antes de gravar qualquer coisa
    let primeiroErro = null;
    for (const v of _visitas) {
        const bloco = document.querySelector(`[data-lv="${v.uid}"]`);
        const c = v.cliente ? findClienteByNome(state.formData.clientes || [], v.cliente) : null;
        const semCadastro = !c || !c.cidade || !c.areaAtuacao;
        bloco.querySelector('.lv-cliente').classList.toggle('lv-erro', semCadastro);
        bloco.querySelector('.lv-tipos').classList.toggle('lv-erro', !v.tipo);
        if ((semCadastro || !v.tipo) && !primeiroErro) primeiroErro = { bloco, msg: !c ? 'Escolha um cliente cadastrado' : semCadastro ? 'Cadastro do cliente sem cidade/área' : 'Escolha o tipo da visita' };
    }
    if (primeiroErro) {
        primeiroErro.bloco.scrollIntoView({ behavior: 'smooth', block: 'center' });
        showToast(primeiroErro.msg + '.', true);
        return;
    }

    setSaving(true, btn, `Salvando 1 de ${_visitas.length}…`);
    const data = deIso(_dataIso) || hoje0();
    const agora = new Date();
    const horario = `${pad(agora.getHours())}:${pad(agora.getMinutes())}`;
    const veiculo = veiculoPadrao();
    const resultado = { ok: 0, fila: 0, erros: [], retornosConcluidos: 0, retornosNovos: 0, compartilhar: [] };

    for (let i = 0; i < _visitas.length; i++) {
        const v = _visitas[i];
        btn.textContent = `Salvando ${i + 1} de ${_visitas.length}…`;
        const c = findClienteByNome(state.formData.clientes || [], v.cliente);
        const payload = {
            prospeccao: 'Nao',
            vendedorGerente: state.currentUser.name,
            gerencia: state.currentUser.gerencia,
            dataVisita: br(data),
            horario,
            cliente: clienteNomeParaGravar(c),
            contato: c.contato || '',
            cidade: c.cidade || '',
            areaAtuacao: c.areaAtuacao || '',
            potencialCliente: '',
            tipoVisita: v.tipo,
            tiposVisita: [v.tipo],
            veiculo,
            observacao: v.obs.trim(),
            clienteId: c.id || '',
            latitude: '', longitude: '',
            lote: true,
            user: state.currentUser
        };
        let r;
        try {
            r = await attemptOrQueue('createVisit', payload, { entity: 'visits', tempId: `temp_${Date.now()}_lv${i}` });
        } catch (e) { r = { status: 'error', message: e.message }; }
        if (!r || (r.status !== 'success' && r.status !== 'queued')) {
            resultado.erros.push(`${payload.cliente}: ${(r && r.message) || 'erro ao salvar'}`);
            continue;
        }
        if (r.status === 'queued') resultado.fila++; else resultado.ok++;
        const visitaId = r.visit && r.visit.ID;
        const wa = getWhatsappConfigForVisit(v.tipo);
        if (wa && wa.obrigatorio) {
            resultado.compartilhar.push({ wa, visita: {
                id: visitaId || '', cliente: payload.cliente, cidade: payload.cidade, observacao: payload.observacao,
                tipoVisita: v.tipo, vendedorGerente: payload.vendedorGerente, dataVisita: payload.dataVisita, horario: payload.horario
            } });
        }

        if (v.agId && v.concluirAg) {
            try {
                const rr = await attemptOrQueue('updateAgendamento', { id: v.agId, status: 'Concluido', user: state.currentUser });
                if (rr && (rr.status === 'success' || rr.status === 'queued')) resultado.retornosConcluidos++;
            } catch (e) { /* a visita já foi salva; o retorno fica pendente */ }
        }
        if (v.retorno) {
            try {
                const rr = await attemptOrQueue('createAgendamento', {
                    cliente: payload.cliente, cidade: payload.cidade, dataAgendada: v.retorno,
                    observacao: '', visitaOrigemId: visitaId || '', vendedor: state.currentUser.name, user: state.currentUser
                });
                if (rr && (rr.status === 'success' || rr.status === 'queued')) resultado.retornosNovos++;
            } catch (e) { /* idem */ }
        }
    }

    saveCache('visits', null); saveCache('visits_all', null);
    carregarAgendamentos();
    state.formDirty = false;
    setSaving(false, btn);

    if (resultado.erros.length && !(resultado.ok + resultado.fila)) {
        showToast('Nenhuma visita foi salva. ' + resultado.erros[0], true);
        return;
    }
    // Compartilhamento obrigatório: junta numa mensagem só as visitas do
    // mesmo tipo (normalmente vão pro mesmo grupo) e mostra o andamento
    // "1 de 2" quando há tipos diferentes (grupos diferentes).
    await compartilharObrigatorios(resultado.compartilhar);
    mostrarConcluido(resultado);
}

async function compartilharObrigatorios(lista) {
    if (!lista || !lista.length) return;
    const grupos = [];
    for (const item of lista) {
        let g = grupos.find((x) => x.tipo === item.visita.tipoVisita);
        if (!g) { g = { tipo: item.visita.tipoVisita, wa: item.wa, visitas: [] }; grupos.push(g); }
        g.visitas.push(item.visita);
    }
    const ehAdmin = String(state.currentUser?.profile || '').trim().toLowerCase() === 'admin';
    for (let i = 0; i < grupos.length; i++) {
        const g = grupos[i];
        const msg = g.visitas.map((v) => buildWhatsappMessage(g.wa.mensagemPadrao, v)).join('\n\n— — —\n\n');
        const url = `https://wa.me/?text=${encodeURIComponent(msg)}`;
        const ultimo = i === grupos.length - 1;
        await new Promise((resolve) => {
            const ov = document.createElement('div');
            ov.className = 'modal-overlay';
            ov.innerHTML = `
                <div class="modal-card lv-wa-modal">
                    <div style="font-size:2rem;margin-bottom:0.5rem">📱</div>
                    ${grupos.length > 1 ? `<span class="lv-wa-passo">Compartilhamento ${i + 1} de ${grupos.length}</span>` : ''}
                    <h3>Compartilhamento obrigatório</h3>
                    <p>${g.visitas.length > 1
                        ? `As <b>${g.visitas.length} visitas</b> do tipo <b>${escapeHtml(g.tipo)}</b> vão juntas, numa mensagem só:`
                        : `A visita do tipo <b>${escapeHtml(g.tipo)}</b> precisa ser compartilhada:`}</p>
                    <ul class="lv-wa-clientes">${g.visitas.map((v) => `<li>✓ ${escapeHtml(v.cliente)}</li>`).join('')}</ul>
                    <p class="helper-text" style="margin-top:0">Direcione esta mensagem ao grupo correto (manutenção, comercial, etc.) antes de enviar.</p>
                    <button type="button" class="primary-button" data-wa="abrir">Abrir WhatsApp</button>
                    ${ehAdmin ? `<button type="button" class="secondary-button" data-wa="copiar">Copiar texto</button>` : ''}
                    <button type="button" class="secondary-button" data-wa="feito">${ultimo ? 'Já compartilhei — Concluir' : `Já compartilhei — Próximo (${i + 2} de ${grupos.length})`}</button>
                </div>`;
            document.body.appendChild(ov);
            ov.addEventListener('click', (e) => {
                const b = e.target.closest('[data-wa]');
                if (!b) return;
                if (b.dataset.wa === 'abrir') openExternal(url);
                else if (b.dataset.wa === 'copiar') navigator.clipboard?.writeText(msg).then(() => showToast('Texto copiado.'));
                else {
                    ov.remove();
                    if (!ultimo) showToast(`✓ ${i + 1}º compartilhamento feito — falta${grupos.length - i - 1 > 1 ? 'm' : ''} ${grupos.length - i - 1}.`);
                    resolve();
                }
            });
        });
    }
}

function mostrarConcluido(res) {
    const total = res.ok + res.fila;
    try { efeitoVisitaRegistrada(); } catch (e) {}
    const main = document.getElementById('main-content');
    main.innerHTML = `
        ${renderBreadcrumb([{ label: 'Início', page: 'dashboard' }, { label: 'Lançamento rápido' }])}
        <div class="lv lv-fim">
            <div class="lv-fim-ic">✅</div>
            <h2>${total} ${total === 1 ? 'visita registrada' : 'visitas registradas'}</h2>
            <ul class="lv-fim-lista">
                ${res.fila ? `<li>📶 ${res.fila} sem internet — ${res.fila === 1 ? 'vai' : 'vão'} subir sozinha${res.fila === 1 ? '' : 's'} quando a conexão voltar</li>` : ''}
                ${res.retornosConcluidos ? `<li>✓ ${res.retornosConcluidos} ${res.retornosConcluidos === 1 ? 'retorno concluído' : 'retornos concluídos'}</li>` : ''}
                ${res.retornosNovos ? `<li>📅 ${res.retornosNovos} ${res.retornosNovos === 1 ? 'retorno agendado' : 'retornos agendados'}</li>` : ''}
                ${res.erros.map((e) => `<li class="lv-fim-erro">⚠️ Não salvou — ${escapeHtml(e)}</li>`).join('')}
            </ul>
            <button type="button" class="primary-button" id="lv-mais">＋ Lançar mais visitas</button>
            <button type="button" class="secondary-button" id="lv-ver">Ver minhas visitas</button>
            <button type="button" class="secondary-button" id="lv-inicio">Voltar ao Início</button>
        </div>`;
    main.querySelector('#lv-mais').addEventListener('click', () => renderVariasVisitasPage());
    main.querySelector('#lv-ver').addEventListener('click', () => navigateTo('visits'));
    main.querySelector('#lv-inicio').addEventListener('click', () => navigateTo('dashboard'));
}
