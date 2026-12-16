// Tela "Relatório" repaginada — dois modelos (Diretoria / Vendedor) sobre os
// mesmos dados reais de Visitas, Propostas, Funil e Retornos (Agendamentos),
// com período (data inicial/final + atalhos), vendedor e modelo. Os
// relatórios detalhados antigos (report-visitas/-propostas/-funil/-vendedor)
// continuam existindo e ficam linkados no fim da tela.
//
// Busca só a janela do período (parâmetro `dias` que o backend já aceita —
// do início do período até hoje), nunca o histórico inteiro de uma vez;
// trocar vendedor/modelo só refiltra o que já veio.
import { state, navigateTo, addDocumentClickListener, navegacaoAtiva } from '../app.js';
import { callAPI, loadCache, ensureFormData, getDashboardData } from '../api.js';
import { escapeHtml, titleCase, parseDisplayDate, normalizeVisit, normalizeProposal, parseCurrencyBR, proposalStatusClass, formatDateForInput, formatDateForDisplay } from '../utils/format.js';
import { loadingState, showToast, shareWhatsApp } from '../utils/dom.js';
import { ensureStyles, renderBreadcrumb } from '../utils/ui.js';
import { downloadXLSXMulti } from '../utils/xlsxWriter.js';
import { PdfDoc, entregarPdf, larguraTexto } from '../utils/pdfWriter.js';

const DIA = 86400000;
const PAGE = 10;
const FUNIL_ETAPAS = ['IDENTIFICAR', 'RETOMAR', 'PROPOSTA', 'NEGOCIAR', 'CONCLUIDO', 'PERDIDO'];
const FUNIL_ROTULOS = { IDENTIFICAR: 'Identificar', RETOMAR: 'Retomar', PROPOSTA: 'Proposta', NEGOCIAR: 'Negociar', CONCLUIDO: 'Concluído', PERDIDO: 'Perdido' };

// Dados já baixados nesta sessão, por janela (dias). Uma janela maior serve
// pra qualquer período que comece depois do início dela.
const _janelas = new Map();
// Quanto de cada lista já está aberto ("Ver mais") — zera quando os
// filtros mudam.
let _paginas = {};
let _ultimoFiltroSig = '';

function hoje0() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function isoDe(d) { return formatDateForInput(d); }
function dataDeIso(iso, fim) { return iso ? new Date(iso + (fim ? 'T23:59:59' : 'T00:00:00')) : null; }
function perfil() { return String(state.currentUser?.profile || '').trim().toLowerCase(); }
function isAdmGer() { return ['admin', 'gerente'].includes(perfil()); }
function nomeEq(a, b) { return titleCase(String(a || '').trim()) === titleCase(String(b || '').trim()); }

const ATALHOS = {
    hoje: 'Hoje', semana: 'Esta semana', mes: 'Este mês', '90d': 'Últimos 90 dias'
};
function rangeDoAtalho(k) {
    const h = hoje0();
    if (k === 'hoje') return { de: h, ate: h };
    if (k === 'semana') { // mesma convenção do app: semana começa no domingo
        const de = new Date(h); de.setDate(h.getDate() - h.getDay());
        const ate = new Date(de); ate.setDate(de.getDate() + 6);
        return { de, ate };
    }
    if (k === '90d') { const de = new Date(h); de.setDate(h.getDate() - 89); return { de, ate: h }; }
    return { de: new Date(h.getFullYear(), h.getMonth(), 1), ate: new Date(h.getFullYear(), h.getMonth() + 1, 0) };
}

function filtros() {
    if (!state.rptPainel) {
        const { de, ate } = rangeDoAtalho('mes');
        state.rptPainel = {
            de: isoDe(de), ate: isoDe(ate), atalho: 'mes', vendedor: '',
            modelo: isAdmGer() ? 'diretoria' : 'vendedor'
        };
    }
    const f = state.rptPainel;
    if (!isAdmGer()) { f.modelo = 'vendedor'; f.vendedor = state.currentUser?.name || ''; }
    return f;
}

// ── Busca ─────────────────────────────────────────────────────────────
async function carregarJanela(dias) {
    for (const [d, dados] of _janelas) { if (d >= dias) return dados; }
    const user = state.currentUser;
    // Sequencial de propósito (mesmo motivo do relatório antigo/Cliente
    // 360): várias leituras pesadas juntas já estouraram a cota do Sheets.
    const v = await callAPI('getVisits', { user, dias });
    if (!v || v.status !== 'success') throw new Error((v && v.message) || 'Não foi possível carregar as visitas.');
    const p = await callAPI('getProposals', { user, dias }).catch(() => null);
    const f = await callAPI('getFunil', { user, dias }).catch(() => null);
    const a = await callAPI('getAgendamentos', { user }).catch(() => null);
    const dados = {
        visitas: (v.visits || []).map(normalizeVisit),
        propostas: (p && p.status === 'success' ? p.proposals || [] : []).map(normalizeProposal),
        funil: f && f.status === 'success' ? f.funil || [] : [],
        retornos: a && a.status === 'success' ? a.agendamentos || [] : [],
        falhas: [p && p.status === 'success' ? '' : 'propostas', f && f.status === 'success' ? '' : 'funil', a && a.status === 'success' ? '' : 'retornos'].filter(Boolean)
    };
    _janelas.set(dias, dados);
    return dados;
}

function diasNecessarios(deIso) {
    const de = dataDeIso(deIso);
    if (!de) return 30;
    return Math.max(1, Math.ceil((hoje0() - de) / DIA) + 1);
}

// Metas mensais (Vendedores → MetaVisitasMes) — mesma fonte do ranking do
// Início (teamRanking do getDashboardData); só existe pra admin/gerente.
async function carregarMetas() {
    if (!isAdmGer()) return {};
    let dash = loadCache('dashboard');
    if (!dash || !Array.isArray(dash.teamRanking)) {
        const r = await getDashboardData().catch(() => null);
        dash = r && r.status === 'success' ? r.data : dash;
    }
    const metas = {};
    ((dash && dash.teamRanking) || []).forEach((r) => { if (r.vendedor && Number(r.meta) > 0) metas[titleCase(r.vendedor)] = Number(r.meta); });
    return metas;
}

// ── Recorte ───────────────────────────────────────────────────────────
function recortar(dados, f) {
    const de = dataDeIso(f.de), ate = dataDeIso(f.ate, true);
    const noPeriodo = (s) => { const d = parseDisplayDate(s); return !!d && d >= de && d <= ate; };
    const doVend = (n) => !f.vendedor || nomeEq(n, f.vendedor);
    const visitas = dados.visitas.filter((v) => noPeriodo(v.dataVisita) && doVend(v.vendedorGerente))
        .sort((a, b) => ordemDataHora(b.dataVisita, b.horario) - ordemDataHora(a.dataVisita, a.horario));
    const propostas = dados.propostas.filter((p) => noPeriodo(p.data) && doVend(p.vendedor))
        .sort((a, b) => (parseDisplayDate(b.data) || 0) - (parseDisplayDate(a.data) || 0));
    const funil = dados.funil.filter((x) => noPeriodo(x.data) && doVend(x.vendedor))
        .sort((a, b) => (parseDisplayDate(b.data) || 0) - (parseDisplayDate(a.data) || 0));
    const retornosDoVend = dados.retornos.filter((r) => doVend(r.vendedor));
    // "Pendentes" = retornos ainda Pendentes com data até o fim do período
    // (inclui os atrasados de antes — continuam pendentes de verdade).
    const pendentes = retornosDoVend.filter((r) => String(r.status || 'Pendente') === 'Pendente' && (() => {
        const d = parseDisplayDate(r.dataAgendada); return !!d && d <= ate;
    })()).sort((a, b) => (parseDisplayDate(a.dataAgendada) || 0) - (parseDisplayDate(b.dataAgendada) || 0));
    const h = hoje0();
    const proximas = retornosDoVend.filter((r) => String(r.status || 'Pendente') === 'Pendente' && parseDisplayDate(r.dataAgendada))
        .sort((a, b) => parseDisplayDate(a.dataAgendada) - parseDisplayDate(b.dataAgendada));
    return { de, ate, visitas, propostas, funil, pendentes, proximas, retornosDoVend, h };
}

function ordemDataHora(data, hora) {
    const d = parseDisplayDate(data);
    if (!d) return 0;
    const [hh, mm] = String(hora || '').split(':').map(Number);
    return d.getTime() + ((hh || 0) * 60 + (mm || 0)) * 60000;
}

function contar(items, keyFn) {
    const m = new Map();
    items.forEach((it) => { const k = keyFn(it) || 'Não informado'; m.set(k, (m.get(k) || 0) + 1); });
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'));
}

function ganha(p) { return ['ganhamos', 'ganho', 'concluido', 'concluído'].includes(String(p.status || '').trim().toLowerCase()); }

// ── Gráficos (HTML/CSS, sem biblioteca) ───────────────────────────────
// Escala "redonda" pro eixo: 0, metade e máximo arredondado pra cima.
function escala(max) {
    if (max <= 2) return 2;
    if (max <= 10) return max % 2 ? max + 1 : max; // par: a metade do eixo fica inteira
    const pot = Math.pow(10, Math.floor(Math.log10(max)));
    for (const m of [1, 2, 2.5, 5, 10]) { if (m * pot >= max) return m * pot; }
    return 10 * pot;
}

function hbarChart(entries, { limite = 10, rotulo = 'visitas' } = {}) {
    if (!entries.length) return '<p class="helper-text rpt-vazio">Nada no período.</p>';
    let lista = entries;
    if (entries.length > limite + 1) {
        const resto = entries.slice(limite);
        lista = [...entries.slice(0, limite), [`Outros (${resto.length})`, resto.reduce((s, e) => s + e[1], 0)]];
    }
    const max = escala(Math.max(...lista.map((e) => e[1])));
    const ticks = [0, max / 2, max].map((t) => Number.isInteger(t) ? t : t.toFixed(1).replace('.', ','));
    return `
        <div class="rpt-hbar" role="table" aria-label="Gráfico de ${rotulo}">
            ${lista.map(([k, v]) => `
                <div class="rpt-hbar-row" role="row">
                    <span class="rpt-hbar-label" role="cell" title="${escapeHtml(titleCase(k))}">${escapeHtml(titleCase(k))}</span>
                    <span class="rpt-hbar-track" role="cell"><span class="rpt-hbar-fill" style="width:${(v / max) * 100}%"></span></span>
                    <span class="rpt-hbar-val" role="cell">${v}</span>
                </div>`).join('')}
            <div class="rpt-hbar-axis" aria-hidden="true">
                <span></span>
                <span class="rpt-hbar-ticks">${ticks.map((t) => `<span>${t}</span>`).join('')}</span>
                <span></span>
            </div>
        </div>`;
}

// Visitas ao longo do período: por dia até 31 dias (todos os dias,
// inclusive fim de semana, com 0 explícito); por semana acima disso.
function serieTemporal(visitas, de, ate) {
    const ate0 = new Date(ate); ate0.setHours(0, 0, 0, 0);
    const dias = Math.round((ate0 - de) / DIA) + 1;
    const porDia = new Map();
    visitas.forEach((v) => { const d = parseDisplayDate(v.dataVisita); if (d) { d.setHours(0, 0, 0, 0); porDia.set(d.getTime(), (porDia.get(d.getTime()) || 0) + 1); } });
    const pontos = [];
    if (dias <= 31) {
        const sem = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
        for (let i = 0; i < dias; i++) {
            const d = new Date(de); d.setDate(de.getDate() + i); d.setHours(0, 0, 0, 0);
            pontos.push({ label: `${sem[d.getDay()]}<br>${String(d.getDate()).padStart(2, '0')}`, titulo: formatDateForDisplay(d), n: porDia.get(d.getTime()) || 0, fds: d.getDay() === 0 || d.getDay() === 6, futuro: d > hoje0() });
        }
        return { pontos, unidade: 'dia' };
    }
    const ini = new Date(de); ini.setHours(0, 0, 0, 0); ini.setDate(ini.getDate() - ini.getDay());
    for (let s = new Date(ini); s <= ate; s.setDate(s.getDate() + 7)) {
        let n = 0;
        for (let i = 0; i < 7; i++) {
            const d = new Date(s); d.setDate(s.getDate() + i);
            if (d < de || d > ate) continue;
            n += porDia.get(d.getTime()) || 0;
        }
        pontos.push({ label: `${String(s.getDate()).padStart(2, '0')}<br>${['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'][s.getMonth()]}`, titulo: `Semana de ${formatDateForDisplay(s)}`, n, fds: false });
    }
    return { pontos, unidade: 'semana' };
}

function vbarChart({ pontos, unidade }) {
    const max = escala(Math.max(0, ...pontos.map((p) => p.n)));
    const ticks = [max, max / 2, 0].map((t) => Number.isInteger(t) ? t : t.toFixed(1).replace('.', ','));
    return `
        <div class="rpt-vbar" aria-label="Visitas por ${unidade}">
            <div class="rpt-vbar-axis" aria-hidden="true">${ticks.map((t) => `<span>${t}</span>`).join('')}</div>
            <div class="rpt-vbar-plot">
                <div class="rpt-vbar-grid" aria-hidden="true"><span></span><span></span><span></span></div>
                <div class="rpt-vbar-cols" style="--n:${pontos.length}">
                    ${pontos.map((p) => `
                        <div class="rpt-vbar-col${p.fds ? ' is-fds' : ''}${p.futuro ? ' is-futuro' : ''}" title="${escapeHtml(p.titulo)}: ${p.futuro ? 'ainda não chegou' : p.n + ' visita(s)'}">
                            <span class="rpt-vbar-n${p.n === 0 ? ' is-zero' : ''}">${p.futuro && !p.n ? '–' : p.n}</span>
                            <span class="rpt-vbar-bar" style="height:${Math.round((p.n / max) * 150)}px"></span>
                        </div>`).join('')}
                </div>
                <div class="rpt-vbar-labels" style="--n:${pontos.length}">${pontos.map((p) => `<span class="${p.fds ? 'is-fds' : ''}">${p.label}</span>`).join('')}</div>
            </div>
        </div>
        <p class="rpt-nota">${unidade === 'dia' ? 'Um ponto por dia do período, fins de semana incluídos (em cinza). Dias que ainda não chegaram aparecem com “–”.' : 'Total por semana (domingo a sábado) dentro do período.'}</p>`;
}

// ── Listas (clicáveis, paginadas) ─────────────────────────────────────
function paginada(chave, itens, renderItem, vazio) {
    if (!itens.length) return `<p class="helper-text rpt-vazio">${vazio}</p>`;
    const n = Math.min(itens.length, _paginas[chave] || PAGE);
    return `
        <div class="rpt-lista">${itens.slice(0, n).map(renderItem).join('')}</div>
        ${n < itens.length ? `<button type="button" class="text-link rpt-mais no-print" data-rpt-mais="${chave}">Ver mais (${itens.length - n} restantes)</button>` : ''}`;
}

function resumoObs(t, max = 110) {
    const s = String(t || '').replace(/\s+/g, ' ').trim();
    if (!s || /^Visita gerada automaticamente pelo Relatório de Manutenção/i.test(s)) return '';
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function visitaItem(v, { comVendedor, retornoPorVisita }) {
    const ret = retornoPorVisita && retornoPorVisita.get(String(v.id));
    const proximo = ret
        ? `<span class="rpt-item-next">➡️ Próximo passo: retorno em ${escapeHtml(ret.dataAgendada)}${ret.observacao ? ` — ${escapeHtml(resumoObs(ret.observacao, 80))}` : ''}</span>`
        : (resumoObs(v.observacao) ? `<span class="rpt-item-obs">📝 ${escapeHtml(resumoObs(v.observacao))}</span>` : '');
    return `
        <button type="button" class="rpt-item" data-rpt-open="visit-detail" data-id="${escapeHtml(v.id)}">
            <span class="rpt-item-top"><strong>${escapeHtml(titleCase(v.cliente) || '-')}</strong><span class="rpt-item-date">${escapeHtml(v.dataVisita || '-')}${v.horario ? ' · ' + escapeHtml(v.horario) : ''}</span></span>
            <span class="rpt-item-meta">${[titleCase(v.cidade), v.tipoVisita, comVendedor ? titleCase(v.vendedorGerente) : ''].filter(Boolean).map(escapeHtml).join(' · ')}</span>
            ${proximo}
        </button>`;
}

function propostaItem(p, { comVendedor }) {
    return `
        <button type="button" class="rpt-item" data-rpt-open="proposal-detail" data-id="${escapeHtml(p.id)}">
            <span class="rpt-item-top"><strong>${escapeHtml(titleCase(p.cliente) || '-')}</strong><span class="${proposalStatusClass(p.status, false)}">${escapeHtml(p.status || '-')}</span></span>
            <span class="rpt-item-meta">${[p.data, titleCase(p.cidade), p.foco, comVendedor ? titleCase(p.vendedor) : ''].filter(Boolean).map(escapeHtml).join(' · ')}</span>
        </button>`;
}

function funilItem(x, { comVendedor }) {
    const vl = parseCurrencyBR(x.vlMensal);
    return `
        <button type="button" class="rpt-item" data-rpt-open="funil-detail" data-id="${escapeHtml(x.id)}">
            <span class="rpt-item-top"><strong>${escapeHtml(titleCase(x.cliente) || '-')}</strong><span class="status-pill funil-status-${escapeHtml(String(x.status || '').toLowerCase())}">${escapeHtml(x.status || '-')}</span></span>
            <span class="rpt-item-meta">${[x.data, titleCase(x.cidade), vl ? vl.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) + '/mês' : '', comVendedor ? titleCase(x.vendedor) : ''].filter(Boolean).map(escapeHtml).join(' · ')}</span>
        </button>`;
}

function retornoItem(r, h, { comVendedor }) {
    const d = parseDisplayDate(r.dataAgendada);
    const atrasado = d && d < h;
    const ehHoje = d && d.getTime() === h.getTime();
    return `
        <div class="rpt-item rpt-item-static${atrasado ? ' is-atrasado' : ''}">
            <span class="rpt-item-top"><strong>${escapeHtml(titleCase(r.cliente) || '-')}</strong><span class="rpt-item-date${atrasado ? ' is-atrasado' : ''}">${escapeHtml(r.dataAgendada || '-')}${atrasado ? ' · atrasado' : ehHoje ? ' · hoje' : ''}</span></span>
            <span class="rpt-item-meta">${[titleCase(r.cidade), comVendedor ? titleCase(r.vendedor) : ''].filter(Boolean).map(escapeHtml).join(' · ')}</span>
            ${resumoObs(r.observacao) ? `<span class="rpt-item-obs">${escapeHtml(resumoObs(r.observacao))}</span>` : ''}
        </div>`;
}

// ── Seções ────────────────────────────────────────────────────────────
function kpis(lista) {
    return `<div class="rpt-kpis${lista.length === 3 ? ' is-3' : ''}">${lista.map((k) => `
        <div class="rpt-kpi${k.alerta ? ' is-alert' : ''}"><strong>${k.valor}</strong><span>${k.rotulo}</span>${k.sub ? `<small>${k.sub}</small>` : ''}</div>`).join('')}</div>`;
}

// Ocultar/Mostrar por seção — preferência só deste aparelho (localStorage),
// lembrada entre visitas. Seção oculta também não sai no PDF/impressão nem
// no texto do WhatsApp (o exportado é o que está visível na tela).
const OCULTAS_KEY = 'apv_relatorio_secoes_ocultas';
function ocultas() { try { return new Set((localStorage.getItem(OCULTAS_KEY) || '').split('|').filter(Boolean)); } catch (e) { return new Set(); } }
function setOculta(key, on) {
    const s = ocultas(); if (on) s.add(key); else s.delete(key);
    try { localStorage.setItem(OCULTAS_KEY, [...s].join('|')); } catch (e) {}
}
function chaveSecao(titulo) {
    return String(titulo).replace(/\s*\(.*?\)\s*/g, '').replace(/^Visitas por (dia|semana)$/, 'Visitas no tempo').trim();
}
function estaOculta(titulo) { return ocultas().has(chaveSecao(titulo)); }

function secao(titulo, corpo, extraCls = '') {
    const key = chaveSecao(titulo);
    const oculta = ocultas().has(key);
    return `<section class="report-section rpt-sec ${extraCls}${oculta ? ' is-collapsed' : ''}" data-rpt-sec="${escapeHtml(key)}">
        <button type="button" class="rpt-sec-head" data-rpt-sec-toggle aria-expanded="${!oculta}" title="${oculta ? 'Mostrar' : 'Ocultar'}">
            <h3>${titulo}</h3><span class="rpt-sec-chev no-print" aria-hidden="true">▾</span>
        </button>
        <div class="rpt-sec-body"${oculta ? ' hidden' : ''}>${corpo}</div>
    </section>`;
}

// Abas da tela (só na tela — no PDF/impressão sai tudo, menos o que estiver
// oculto). A aba escolhida fica guardada por modelo enquanto o app está aberto.
function abasHtml(abas, ativa) {
    return `
        <div class="rpt-abas no-print" role="tablist">
            ${abas.map((a) => `<button type="button" role="tab" class="rpt-aba${a.key === ativa ? ' is-active' : ''}" data-rpt-aba="${a.key}" aria-selected="${a.key === ativa}">${a.label}${a.badge ? ` <span class="rpt-aba-n">${a.badge}</span>` : ''}</button>`).join('')}
        </div>
        ${abas.map((a) => `<div class="rpt-aba-painel${a.key === ativa ? '' : ' is-inativa'}" data-rpt-aba-painel="${a.key}" role="tabpanel">
            <p class="rpt-aba-titulo-print">${a.label}</p>${a.html}</div>`).join('')}`;
}

function periodoTexto(f) {
    const de = dataDeIso(f.de), ate = dataDeIso(f.ate);
    if (!de || !ate) return '-';
    return de.getTime() === ate.getTime() ? formatDateForDisplay(de) : `${formatDateForDisplay(de)} a ${formatDateForDisplay(ate)}`;
}

function cabecalho({ logo, titulo, linhas, compacto }) {
    return `
        <div class="rpt-head rpt-print-only">
            <div class="rpt-brand">${logo ? `<img src="${escapeHtml(logo)}" alt="" class="rpt-logo">` : ''}<span>Hygicare</span></div>
            <h2 class="rpt-title">${titulo}</h2>
            ${linhas.filter(Boolean).map((l) => `<p class="rpt-sub">${l}</p>`).join('')}
        </div>
        <p class="rpt-head-compacto no-print">${compacto}</p>`;
}

function topClientes(visitas) {
    const lista = contar(visitas, (v) => titleCase(v.cliente)).filter(([, n]) => n >= 2);
    if (!lista.length) return '<p class="helper-text rpt-vazio">Nenhum cliente com 2 ou mais visitas no período.</p>';
    // Top 5, mas quem empata com o 5º entra também; posição repetida = empate.
    const corte = lista.length > 5 ? lista[4][1] : 0;
    const mostrar = lista.filter(([, n], i) => i < 5 || n === corte);
    let pos = 0, anterior = null;
    const linhas = mostrar.map(([c, n], i) => {
        if (n !== anterior) { pos = i + 1; anterior = n; }
        const empate = mostrar.filter(([, m]) => m === n).length > 1;
        return `<div class="report-top-row"><span class="report-top-rank">${pos}º</span><span class="report-top-label">${escapeHtml(c)}${empate ? ' <span class="rpt-empate">empate</span>' : ''}</span><span class="report-top-value">${n} visitas</span></div>`;
    }).join('');
    return `<div class="report-top-list">${linhas}</div>`;
}

function porVendedorTabela(r, metas) {
    const nomes = Array.from(new Set([...r.visitas.map((v) => titleCase(v.vendedorGerente)), ...r.propostas.map((p) => titleCase(p.vendedor))].filter(Boolean)));
    const temMeta = nomes.some((n) => metas[n]);
    const ate0 = new Date(r.ate); ate0.setHours(0, 0, 0, 0);
    const diasPeriodo = Math.round((ate0 - r.de) / DIA) + 1;
    const linhas = nomes.map((n) => {
        const vis = r.visitas.filter((v) => titleCase(v.vendedorGerente) === n).length;
        const prop = r.propostas.filter((p) => titleCase(p.vendedor) === n).length;
        const metaMes = metas[n] || 0;
        const metaPer = metaMes ? Math.max(1, Math.round(metaMes * diasPeriodo / 30)) : 0;
        return { n, vis, prop, metaPer, pct: metaPer ? Math.round(vis / metaPer * 100) : null };
    }).sort((a, b) => (temMeta ? ((b.pct ?? -1) - (a.pct ?? -1)) : 0) || b.vis - a.vis || a.n.localeCompare(b.n, 'pt-BR'));
    if (!linhas.length) return '<p class="helper-text rpt-vazio">Nada no período.</p>';
    const head = temMeta ? ['#', 'Vendedor', 'Visitas', 'Meta*', '%', 'Propostas'] : ['Vendedor', 'Visitas', 'Propostas'];
    const rows = linhas.map((l, i) => temMeta
        ? `<tr><td class="num">${l.pct !== null ? i + 1 + 'º' : ''}</td><td>${escapeHtml(l.n)}</td><td class="num">${l.vis}</td><td class="num">${l.metaPer || ''}</td><td class="num">${l.pct !== null ? `<span class="rpt-pct ${l.pct >= 100 ? 'is-ok' : l.pct >= 60 ? 'is-warn' : 'is-low'}">${l.pct}%</span>` : ''}</td><td class="num">${l.prop}</td></tr>`
        : `<tr><td>${escapeHtml(l.n)}</td><td class="num">${l.vis}</td><td class="num">${l.prop}</td></tr>`).join('');
    return `<div class="report-table-wrap"><table class="report-table rpt-table"><thead><tr>${head.map((h, i) => `<th${i > (temMeta ? 1 : 0) || (temMeta && i === 0) ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
        ${temMeta ? `<p class="rpt-nota">*Meta proporcional ao período: meta mensal de visitas × ${diasPeriodo} dia(s) ÷ 30. Quem não tem meta cadastrada aparece sem posição.</p>` : ''}`;
}

function funilEtapas(funil) {
    const cont = new Map();
    funil.forEach((x) => { const k = String(x.status || '').trim().toUpperCase() || 'SEM STATUS'; cont.set(k, (cont.get(k) || 0) + 1); });
    const ordem = [...FUNIL_ETAPAS.filter((k) => cont.has(k)), ...[...cont.keys()].filter((k) => !FUNIL_ETAPAS.includes(k))];
    return hbarChart(ordem.map((k) => [FUNIL_ROTULOS[k] || titleCase(k), cont.get(k)]), { limite: 20, rotulo: 'oportunidades' });
}

// ── Render ────────────────────────────────────────────────────────────
export async function renderReportPainelPage() {
    const _navOk = navegacaoAtiva();
    ensureStyles('report');
    ensureStyles('funil');
    const mainContent = document.getElementById('main-content');
    const f = filtros();
    mainContent.innerHTML = `
        ${renderBreadcrumb([{ label: 'Início', page: 'dashboard' }, { label: 'Relatório' }])}
        <div class="page-header no-print">
            <div><h2>Relatório</h2></div>
            <div class="rpt-export-wrap" id="rpt-export-wrap">
                <button type="button" class="rpt-export-btn" id="rpt-export-btn" aria-haspopup="true" aria-expanded="false" title="Exportar / Compartilhar">⤴ Exportar</button>
                <div class="rpt-export-menu" id="rpt-export-menu" role="menu" hidden>
                    <p class="rpt-export-scope" id="rpt-export-scope"></p>
                    <button type="button" role="menuitem" data-rpt-export="whatsapp">💬 Compartilhar via WhatsApp <small>texto com o resumo da tela</small></button>
                    <button type="button" role="menuitem" data-rpt-export="pdf">📄 Baixar PDF <small>arquivo com todas as abas, menos o que estiver oculto</small></button>
                    <button type="button" role="menuitem" data-rpt-export="excel">📥 Baixar Excel <small>visitas, propostas e funil do período (uma aba cada)</small></button>
                    <button type="button" role="menuitem" data-rpt-export="print">🖨️ Imprimir <small>abre a impressão do navegador</small></button>
                </div>
            </div>
        </div>
        <div class="card rpt-controls no-print" id="rpt-controls"></div>
        <div id="rpt-body">${loadingState('📊', 'Carregando relatório...')}</div>
`;
    wireExportMenu(mainContent);

    const [fd, metas] = [await ensureFormData().catch(() => null), await carregarMetas().catch(() => ({}))];
    if (!_navOk()) return;
    const ctx = { fd: fd && fd.data ? fd.data : {}, metas, dados: null, recorte: null };
    _ctxAtual = ctx;
    renderControles(ctx);
    await atualizar(ctx);
}

function vendedoresOpcoes(ctx) {
    const p = perfil();
    const lista = (ctx.fd.vendedores || [])
        .filter((v) => String(v.perfil || '').trim().toLowerCase() !== 'admin')
        .filter((v) => p === 'admin' || String(v.gerencia || '').trim().toLowerCase() === String(state.currentUser?.gerencia || '').trim().toLowerCase())
        .map((v) => titleCase(v.nome));
    const dosDados = ctx.dados ? [
        ...ctx.dados.visitas.map((v) => titleCase(v.vendedorGerente)),
        ...ctx.dados.propostas.map((x) => titleCase(x.vendedor))
    ] : [];
    return Array.from(new Set([...lista, ...dosDados].filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

function renderControles(ctx) {
    const el = document.getElementById('rpt-controls');
    if (!el) return;
    const f = filtros();
    const adm = isAdmGer();
    let filtrosOcultos = false;
    try { filtrosOcultos = localStorage.getItem('apv_relatorio_filtros_ocultos') === '1'; } catch (e) {}
    const resumoFiltros = [f.atalho ? ATALHOS[f.atalho] : periodoTexto(f), adm ? (f.vendedor ? titleCase(f.vendedor) : 'Todos os vendedores') : '', adm ? (f.modelo === 'vendedor' ? 'Modelo Vendedor' : 'Modelo Diretoria') : ''].filter(Boolean).join(' · ');
    el.classList.toggle('is-collapsed', filtrosOcultos);
    el.innerHTML = `
        <button type="button" class="rpt-ctrl-head" id="rpt-ctrl-toggle" aria-expanded="${!filtrosOcultos}" title="${filtrosOcultos ? 'Mostrar filtros' : 'Ocultar filtros'}">
            <span class="rpt-ctrl-resumo"><strong>Filtros</strong>${filtrosOcultos ? ` · ${escapeHtml(resumoFiltros)}` : ''}</span>
            <span class="rpt-sec-chev" aria-hidden="true">▾</span>
        </button>
        <div class="rpt-ctrl-body"${filtrosOcultos ? ' hidden' : ''}>
        <div class="rpt-atalhos pill-row" role="group" aria-label="Atalhos de período">
            ${Object.entries(ATALHOS).map(([k, t]) => `<button type="button" class="pill${f.atalho === k ? ' active' : ''}" data-rpt-atalho="${k}">${t}</button>`).join('')}
        </div>
        <div class="rpt-ctrl-grid">
            <div class="form-group"><label for="rpt-de">Data inicial</label><input type="date" id="rpt-de" value="${escapeHtml(f.de)}"></div>
            <div class="form-group"><label for="rpt-ate">Data final</label><input type="date" id="rpt-ate" value="${escapeHtml(f.ate)}"></div>
            ${adm ? `
            <div class="form-group"><label for="rpt-vend">Vendedor</label>
                <select id="rpt-vend"><option value="">Todos</option>${vendedoresOpcoes(ctx).map((n) => `<option value="${escapeHtml(n)}"${nomeEq(n, f.vendedor) ? ' selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select>
            </div>
            <div class="form-group"><label>Modelo</label>
                <div class="rpt-modelo" role="group" aria-label="Modelo do relatório">
                    <button type="button" class="pill${f.modelo === 'diretoria' ? ' active' : ''}" data-rpt-modelo="diretoria">Diretoria</button>
                    <button type="button" class="pill${f.modelo === 'vendedor' ? ' active' : ''}" data-rpt-modelo="vendedor">Vendedor</button>
                </div>
            </div>` : `
            <div class="form-group"><label>Vendedor</label><p class="rpt-fixo">${escapeHtml(titleCase(state.currentUser?.name || ''))} <span class="helper-text">(seus dados)</span></p></div>`}
        </div>
        </div>`;
    el.querySelector('#rpt-ctrl-toggle').addEventListener('click', () => {
        try { localStorage.setItem('apv_relatorio_filtros_ocultos', filtrosOcultos ? '0' : '1'); } catch (e) {}
        renderControles(ctx);
    });
    el.querySelectorAll('[data-rpt-atalho]').forEach((b) => b.addEventListener('click', () => {
        const { de, ate } = rangeDoAtalho(b.dataset.rptAtalho);
        Object.assign(f, { de: isoDe(de), ate: isoDe(ate), atalho: b.dataset.rptAtalho });
        renderControles(ctx); atualizar(ctx);
    }));
    const onData = () => {
        const de = el.querySelector('#rpt-de').value, ate = el.querySelector('#rpt-ate').value;
        if (!de || !ate) return;
        if (de > ate) { showToast('A data inicial precisa ser antes da final.', true); return; }
        Object.assign(f, { de, ate, atalho: '' });
        renderControles(ctx); atualizar(ctx);
    };
    el.querySelector('#rpt-de').addEventListener('change', onData);
    el.querySelector('#rpt-ate').addEventListener('change', onData);
    el.querySelector('#rpt-vend')?.addEventListener('change', (e) => { f.vendedor = e.target.value; desenhar(ctx); });
    el.querySelectorAll('[data-rpt-modelo]').forEach((b) => b.addEventListener('click', () => {
        f.modelo = b.dataset.rptModelo;
        el.querySelectorAll('[data-rpt-modelo]').forEach((x) => x.classList.toggle('active', x === b));
        desenhar(ctx);
    }));
}

let _seqBusca = 0;
async function atualizar(ctx) {
    const f = filtros();
    const body = document.getElementById('rpt-body');
    if (!body) return;
    const seq = ++_seqBusca;
    const dias = diasNecessarios(f.de);
    const jaTem = [..._janelas.keys()].some((d) => d >= dias);
    if (!jaTem) body.innerHTML = loadingState('📊', 'Buscando os dados do período...');
    try {
        const dados = await carregarJanela(dias);
        if (seq !== _seqBusca) return;
        const tinhaDados = !!ctx.dados;
        ctx.dados = dados;
        if (!tinhaDados) renderControles(ctx); // completa a lista de vendedores com quem aparece nos dados
        desenhar(ctx);
    } catch (e) {
        if (seq !== _seqBusca) return;
        body.innerHTML = `<div class="empty-state"><span class="empty-state-icon">⚠️</span><p>Não foi possível carregar o relatório.<br><span class="helper-text">${escapeHtml(e.message || '')}</span></p><button type="button" class="secondary-button" id="rpt-retry">Tentar novamente</button></div>`;
        document.getElementById('rpt-retry')?.addEventListener('click', () => atualizar(ctx));
    }
}

function gerenteDe(ctx, nome) {
    const vs = ctx.fd.vendedores || [];
    const v = vs.find((x) => nomeEq(x.nome, nome));
    const ger = String((v && v.gerencia) || state.currentUser?.gerencia || '').trim();
    if (!ger) return '';
    const gerentes = vs.filter((x) => String(x.perfil || '').trim().toLowerCase() === 'gerente' && String(x.gerencia || '').trim().toLowerCase() === ger.toLowerCase() && !nomeEq(x.nome, nome));
    return gerentes.length ? gerentes.map((g) => titleCase(g.nome)).join(', ') + ` (${titleCase(ger)})` : titleCase(ger);
}

function desenhar(ctx) {
    const body = document.getElementById('rpt-body');
    if (!body || !ctx.dados) return;
    const f = filtros();
    const sig = JSON.stringify([f.de, f.ate, f.vendedor, f.modelo]);
    if (sig !== _ultimoFiltroSig) { _paginas = {}; _ultimoFiltroSig = sig; }
    const r = recortar(ctx.dados, f);
    ctx.recorte = r;
    const logo = ctx.fd.logoEmpresa || '';
    const aviso = ctx.dados.falhas.length ? `<p class="rpt-aviso no-print">⚠️ Não foi possível carregar: ${ctx.dados.falhas.join(', ')}. Os números dessas partes podem estar incompletos.</p>` : '';
    const retornoPorVisita = new Map();
    r.retornosDoVend.forEach((x) => { if (x.visitaOrigemId && String(x.status || 'Pendente') === 'Pendente') retornoPorVisita.set(String(x.visitaOrigemId), x); });

    let html = '';
    if (f.modelo === 'vendedor' && !f.vendedor) {
        html = `<div class="empty-state"><span class="empty-state-icon">🗂️</span><p>Escolha um vendedor no filtro acima pra ver o relatório dele.</p></div>`;
    } else if (f.modelo === 'vendedor') {
        html = modeloVendedor(ctx, r, f, logo, retornoPorVisita);
    } else {
        html = modeloDiretoria(ctx, r, f, logo, retornoPorVisita);
    }
    body.innerHTML = aviso + html;
    const scope = document.getElementById('rpt-export-scope');
    if (scope) scope.textContent = `${f.modelo === 'vendedor' ? 'Modelo Vendedor' : 'Modelo Diretoria'} · ${periodoTexto(f)} · ${f.vendedor ? titleCase(f.vendedor) : 'Todos os vendedores'}`;

    body.querySelectorAll('[data-rpt-sec-toggle]').forEach((b) => b.addEventListener('click', () => {
        const sec = b.closest('[data-rpt-sec]');
        const corpo = sec.querySelector('.rpt-sec-body');
        corpo.hidden = !corpo.hidden;
        sec.classList.toggle('is-collapsed', corpo.hidden);
        b.title = corpo.hidden ? 'Mostrar' : 'Ocultar';
        b.setAttribute('aria-expanded', String(!corpo.hidden));
        setOculta(sec.dataset.rptSec, corpo.hidden);
    }));
    body.querySelectorAll('[data-rpt-aba]').forEach((b) => b.addEventListener('click', () => {
        f.abas = f.abas || {};
        f.abas[f.modelo] = b.dataset.rptAba;
        body.querySelectorAll('[data-rpt-aba]').forEach((x) => { const on = x === b; x.classList.toggle('is-active', on); x.setAttribute('aria-selected', String(on)); });
        body.querySelectorAll('[data-rpt-aba-painel]').forEach((p) => p.classList.toggle('is-inativa', p.dataset.rptAbaPainel !== b.dataset.rptAba));
    }));
    body.querySelectorAll('[data-rpt-open]').forEach((b) => b.addEventListener('click', () => navigateTo(b.dataset.rptOpen, { id: b.dataset.id })));
    body.querySelectorAll('[data-rpt-mais]').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.rptMais;
        _paginas[k] = (_paginas[k] || PAGE) + (k === 'ultimas' && !_paginas[k] ? 15 : 20);
        desenhar(ctx);
    }));
    body.querySelector('[data-rpt-todas]')?.addEventListener('click', () => { _paginas.ultimas = 20; desenhar(ctx); });
}

function rodape() {
    return `<p class="rpt-rodape">Gerado por ${escapeHtml(state.currentUser?.name || '')} em ${new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</p>`;
}

function modeloDiretoria(ctx, r, f, logo, retornoPorVisita) {
    const vendedoresIncluidos = new Set([...r.visitas.map((v) => titleCase(v.vendedorGerente)), ...r.propostas.map((p) => titleCase(p.vendedor)), ...r.funil.map((x) => titleCase(x.vendedor))].filter(Boolean)).size;
    const ganhas = r.propostas.filter(ganha).length;
    const conv = r.propostas.length ? Math.round(ganhas / r.propostas.length * 100) : 0;
    const atrasados = r.pendentes.filter((x) => parseDisplayDate(x.dataAgendada) < r.h).length;
    const cv = { comVendedor: !f.vendedor };
    const quem = f.vendedor ? escapeHtml(titleCase(f.vendedor)) : `${vendedoresIncluidos} vendedor(es)`;
    const serie = serieTemporal(r.visitas, r.de, r.ate);
    const temRanking = Object.keys(ctx.metas).some((n) => r.visitas.some((v) => titleCase(v.vendedorGerente) === n));
    const ativa = (f.abas && f.abas.diretoria) || 'resumo';
    return `
        ${cabecalho({ logo, titulo: 'Visão da equipe', compacto: `<strong>Visão da equipe</strong> · ${escapeHtml(periodoTexto(f))} · ${quem}`, linhas: [
            `Período: <strong>${escapeHtml(periodoTexto(f))}</strong>`,
            f.vendedor ? `Vendedor: <strong>${escapeHtml(titleCase(f.vendedor))}</strong>` : `<strong>${vendedoresIncluidos}</strong> vendedor(es) com atividade no período`
        ] })}
        ${kpis([
            { valor: r.visitas.length, rotulo: 'Visitas' },
            { valor: r.propostas.length, rotulo: 'Propostas' },
            { valor: r.propostas.length ? conv + '%' : '—', rotulo: 'Conversão', sub: r.propostas.length ? `${ganhas} ganha(s) de ${r.propostas.length}` : 'sem propostas no período' },
            { valor: r.pendentes.length, rotulo: 'Retornos pendentes', sub: atrasados ? `${atrasados} atrasado(s)` : 'nenhum atrasado', alerta: atrasados > 0 }
        ])}
        ${abasHtml([
            { key: 'resumo', label: 'Resumo', html: `
                ${secao(`Visitas por ${serie.unidade}`, vbarChart(serie))}
                ${!f.vendedor ? secao(temRanking ? 'Ranking de vendedores' : 'Visitas e propostas por vendedor', porVendedorTabela(r, ctx.metas)) : ''}` },
            { key: 'detalhes', label: 'Detalhes', html: `
                <div class="rpt-grid2 rpt-leve">
                    ${!f.vendedor ? secao('Visitas por vendedor', hbarChart(contar(r.visitas, (v) => titleCase(v.vendedorGerente)), { limite: 15 })) : ''}
                    ${secao('Visitas por tipo', hbarChart(contar(r.visitas, (v) => v.tipoVisita)))}
                    ${secao('Visitas por cidade', hbarChart(contar(r.visitas, (v) => titleCase(v.cidade))))}
                    ${secao('Funil da equipe — etapas', funilEtapas(r.funil) + '<p class="rpt-nota">Oportunidades criadas no período, pela etapa atual.</p>')}
                    ${secao('Top clientes (2 visitas ou mais)', topClientes(r.visitas))}
                </div>` },
            { key: 'listas', label: 'Listas', badge: r.visitas.length + r.propostas.length + r.funil.length, html: `
                ${secao(`Histórico de visitas (${r.visitas.length})`, paginada('visitas', r.visitas, (v) => visitaItem(v, { ...cv, retornoPorVisita }), 'Nenhuma visita no período.'))}
                ${secao(`Propostas (${r.propostas.length})`, paginada('propostas', r.propostas, (p) => propostaItem(p, cv), 'Nenhuma proposta no período.'))}
                ${secao(`Funil (${r.funil.length})`, paginada('funil', r.funil, (x) => funilItem(x, cv), 'Nenhuma oportunidade criada no período.'))}` }
        ], ativa)}
        ${rodape()}`;
}

function modeloVendedor(ctx, r, f, logo, retornoPorVisita) {
    const nome = titleCase(f.vendedor);
    const primeiro = nome.split(' ')[0] || nome;
    const gerente = gerenteDe(ctx, f.vendedor);
    const nUlt = _paginas.ultimas || 5;
    const ultimas = r.visitas.slice(0, nUlt);
    const cv = { comVendedor: false, retornoPorVisita };
    const proximas = r.proximas.slice(0, _paginas.proximas || PAGE);
    const atrasados = r.pendentes.filter((x) => parseDisplayDate(x.dataAgendada) < r.h).length;
    const ativa = (f.abas && f.abas.vendedor) || 'resumo';
    return `
        ${cabecalho({ logo, titulo: `Olá, ${escapeHtml(primeiro)}!`, compacto: `<strong>Olá, ${escapeHtml(primeiro)}!</strong> · ${escapeHtml(periodoTexto(f))}${gerente ? ` · Gerente: ${escapeHtml(gerente)}` : ''}`, linhas: [
            `Relatório de <strong>${escapeHtml(nome)}</strong>`,
            gerente ? `Gerente responsável: <strong>${escapeHtml(gerente)}</strong>` : '',
            `Período: <strong>${escapeHtml(periodoTexto(f))}</strong>`
        ] })}
        ${kpis([
            { valor: r.visitas.length, rotulo: 'Visitas' },
            { valor: r.propostas.length, rotulo: 'Propostas' },
            { valor: r.pendentes.length, rotulo: 'Retornos pendentes', sub: atrasados ? `${atrasados} atrasado(s)` : 'nenhum atrasado', alerta: atrasados > 0 }
        ])}
        ${abasHtml([
            { key: 'resumo', label: 'Visitas', html: secao(`Últimas visitas`, r.visitas.length ? `
                <div class="rpt-lista">${ultimas.map((v) => visitaItem(v, cv)).join('')}</div>
                ${r.visitas.length > ultimas.length ? (nUlt === 5
                    ? `<button type="button" class="text-link rpt-mais no-print" data-rpt-todas>Ver todas do período (${r.visitas.length})</button>`
                    : `<button type="button" class="text-link rpt-mais no-print" data-rpt-mais="ultimas">Ver mais (${r.visitas.length - ultimas.length} restantes)</button>`) : ''}
            ` : '<p class="helper-text rpt-vazio">Nenhuma visita no período.</p>') },
            { key: 'acoes', label: 'Próximas ações', badge: r.proximas.length || '', html: secao(`Próximas ações (${r.proximas.length})`, r.proximas.length ? `
                <div class="rpt-lista">${proximas.map((x) => retornoItem(x, r.h, { comVendedor: false })).join('')}</div>
                ${r.proximas.length > proximas.length ? `<button type="button" class="text-link rpt-mais no-print" data-rpt-mais="proximas">Ver mais (${r.proximas.length - proximas.length} restantes)</button>` : ''}
                <p class="rpt-nota">Retornos agendados ainda pendentes (atrasados primeiro).</p>
            ` : '<p class="helper-text rpt-vazio">Nenhum retorno pendente.</p>') },
            { key: 'listas', label: 'Propostas e funil', badge: (r.propostas.length + r.funil.length) || '', html: `
                ${secao(`Propostas (${r.propostas.length})`, paginada('propostas', r.propostas, (p) => propostaItem(p, cv), 'Nenhuma proposta no período.'))}
                ${secao(`Funil (${r.funil.length})`, paginada('funil', r.funil, (x) => funilItem(x, cv), 'Nenhuma oportunidade criada no período.'))}` }
        ], ativa)}
        ${rodape()}`;
}

// ── Exportar / Compartilhar ──────────────────────────────────────────
function textoWhatsApp() {
    const f = filtros();
    const r = recortarAtual();
    if (!r) return '';
    const linhas = [];
    if (f.modelo === 'vendedor') {
        linhas.push(`*Hygicare — Relatório de ${titleCase(f.vendedor)}*`, `Período: ${periodoTexto(f)}`, '');
        linhas.push(`📋 Visitas: ${r.visitas.length}`, `📄 Propostas: ${r.propostas.length}`, `⏳ Retornos pendentes: ${r.pendentes.length}`);
        const n = Math.min(r.visitas.length, _paginas.ultimas || 5);
        if (n && !estaOculta('Últimas visitas')) {
            linhas.push('', `*Últimas visitas*`);
            r.visitas.slice(0, n).forEach((v) => linhas.push(`- ${titleCase(v.cliente)} — ${v.dataVisita}${v.horario ? ' ' + v.horario : ''}${v.tipoVisita ? ` (${v.tipoVisita})` : ''}`));
        }
        const prox = r.proximas.slice(0, _paginas.proximas || PAGE);
        if (prox.length && !estaOculta('Próximas ações')) {
            linhas.push('', '*Próximas ações*');
            prox.forEach((x) => linhas.push(`- ${x.dataAgendada} — ${titleCase(x.cliente)}`));
        }
    } else {
        const ganhas = r.propostas.filter(ganha).length;
        linhas.push('*Hygicare — Visão da equipe*', `Período: ${periodoTexto(f)}`, f.vendedor ? `Vendedor: ${titleCase(f.vendedor)}` : 'Todos os vendedores', '');
        linhas.push(`📋 Visitas: ${r.visitas.length}`, `📄 Propostas: ${r.propostas.length}`,
            `✅ Conversão: ${r.propostas.length ? Math.round(ganhas / r.propostas.length * 100) + `% (${ganhas} de ${r.propostas.length})` : '—'}`,
            `⏳ Retornos pendentes: ${r.pendentes.length}`);
        const bloco = (titulo, entries, n = 5, secaoTitulo = titulo) => { if (!entries.length || estaOculta(secaoTitulo)) return; linhas.push('', `*${titulo}*`); entries.slice(0, n).forEach(([k, v]) => linhas.push(`- ${titleCase(k)}: ${v}`)); };
        if (!f.vendedor) bloco('Visitas por vendedor', contar(r.visitas, (v) => titleCase(v.vendedorGerente)), 10);
        bloco('Visitas por tipo', contar(r.visitas, (v) => v.tipoVisita));
        bloco('Visitas por cidade', contar(r.visitas, (v) => titleCase(v.cidade)));
        const etapas = contar(r.funil, (x) => FUNIL_ROTULOS[String(x.status || '').toUpperCase()] || titleCase(x.status));
        bloco('Funil — etapas', etapas, 10, 'Funil da equipe — etapas');
        const top = contar(r.visitas, (v) => titleCase(v.cliente)).filter(([, n]) => n >= 2);
        if (top.length) bloco('Top clientes (2+ visitas)', top.map(([c, n]) => [c, n + ' visitas']), 5, 'Top clientes');
    }
    return linhas.join('\n');
}

// Excel do que está na tela: mesmo período e vendedor, uma aba por lista.
// Mesmas colunas do Excel dos relatórios detalhados antigos.
function baixarExcel() {
    const f = filtros();
    const r = recortarAtual();
    if (!r) return;
    if (!r.visitas.length && !r.propostas.length && !r.funil.length) { showToast('Nada no período pra exportar.', true); return; }
    const stamp = `${f.de}_a_${f.ate}`;
    const quem = f.vendedor ? '-' + titleCase(f.vendedor).replace(/\s+/g, '-') : '';
    downloadXLSXMulti([
        { sheetName: 'Visitas', data: r.visitas.map((v) => ({
            data: v.dataVisita || '', horario: v.horario || '', vendedor: titleCase(v.vendedorGerente), gerencia: titleCase(v.gerencia),
            cliente: titleCase(v.cliente), cidade: titleCase(v.cidade), tipoVisita: v.tipoVisita || '', areaAtuacao: v.areaAtuacao || '',
            contato: v.contato || '', prospeccao: v.prospeccao || '', observacao: v.observacao || ''
        })), columns: [
            { key: 'data', label: 'Data', type: 'date' }, { key: 'horario', label: 'Horário' }, { key: 'vendedor', label: 'Vendedor' },
            { key: 'gerencia', label: 'Gerência' }, { key: 'cliente', label: 'Cliente' }, { key: 'cidade', label: 'Cidade' },
            { key: 'tipoVisita', label: 'Tipo da Visita' }, { key: 'areaAtuacao', label: 'Área de Atuação' }, { key: 'contato', label: 'Contato' },
            { key: 'prospeccao', label: 'Prospecção' }, { key: 'observacao', label: 'Observação' }
        ] },
        { sheetName: 'Propostas', data: r.propostas.map((p) => ({
            data: p.data || '', vendedor: titleCase(p.vendedor), gerencia: titleCase(p.gerencia), cliente: titleCase(p.cliente),
            cidade: titleCase(p.cidade), foco: p.foco || '', produtos: p.produtos || '', status: p.status || '',
            atualizacao: p.atualizacao || '', dataLimite: p.dataLimite || ''
        })), columns: [
            { key: 'data', label: 'Data', type: 'date' }, { key: 'vendedor', label: 'Vendedor' }, { key: 'gerencia', label: 'Gerência' },
            { key: 'cliente', label: 'Cliente' }, { key: 'cidade', label: 'Cidade' }, { key: 'foco', label: 'Foco' },
            { key: 'produtos', label: 'Produtos' }, { key: 'status', label: 'Status' },
            { key: 'atualizacao', label: 'Última atualização', type: 'date' }, { key: 'dataLimite', label: 'Data limite', type: 'date' }
        ] },
        { sheetName: 'Funil', data: r.funil.map((x) => ({
            data: x.data || '', vendedor: titleCase(x.vendedor), gerencia: titleCase(x.gerencia), cliente: titleCase(x.cliente),
            cidade: titleCase(x.cidade), status: x.status || '', ativo: x.ativo || '', foco: x.foco || '', atuacao: x.atuacao || '',
            aplicacao: x.aplicacao || '', vlMensal: parseCurrencyBR(x.vlMensal), atualizacao: x.atualizacao || '',
            conclusao: x.conclusao || '', motivoPerda: x.motivoPerda || ''
        })), columns: [
            { key: 'data', label: 'Data', type: 'date' }, { key: 'vendedor', label: 'Vendedor' }, { key: 'gerencia', label: 'Gerência' },
            { key: 'cliente', label: 'Cliente' }, { key: 'cidade', label: 'Cidade' }, { key: 'status', label: 'Status' },
            { key: 'ativo', label: 'Ativo' }, { key: 'foco', label: 'Foco' }, { key: 'atuacao', label: 'Atuação' },
            { key: 'aplicacao', label: 'Aplicação' }, { key: 'vlMensal', label: 'Vl Mensal (R$)', type: 'currency' },
            { key: 'atualizacao', label: 'Última atualização', type: 'date' }, { key: 'conclusao', label: 'Conclusão prevista', type: 'date' },
            { key: 'motivoPerda', label: 'Motivo da perda' }
        ] }
    ], `relatorio-${stamp}${quem}.xlsx`);
    showToast(`Excel gerado: ${r.visitas.length} visita(s), ${r.propostas.length} proposta(s), ${r.funil.length} do funil.`);
}

// ── PDF de verdade (pdfWriter.js) — mesmo conteúdo da tela: todas as abas,
// menos as seções ocultas. As listas saem inteiras (no papel não tem "Ver
// mais"), exceto "Últimas visitas", que sai com o que está aberto na tela.
const AZUL = '#2563eb', CINZA = '#64748b', TEXTO = '#0f172a', BORDA = '#e2e8f0', VERM = '#dc2626', FDS = '#94a3b8';

function gerarPdfRelatorio() {
    const f = filtros();
    const r = recortarAtual();
    const ctx = _ctxAtual;
    if (!r || !ctx) return null;
    const doc = new PdfDoc();
    const M = 40, CW = doc.W - 2 * M, TOPO = 46, BASE = doc.H - 48;
    let y = TOPO;
    const precisa = (h) => { if (y + h > BASE) { doc.novaPagina(); y = TOPO; } };
    const tituloSecao = (t) => {
        precisa(75); // título nunca fica sozinho no pé da página
        y += 10;
        doc.texto(M, y + 10, t, { size: 12, bold: true });
        y += 16;
        doc.linha(M, y, M + CW, y, { color: BORDA });
        y += 10;
    };
    const vazio = (t) => { precisa(16); doc.texto(M, y + 9, t, { size: 9, color: CINZA }); y += 16; };

    const hbars = (entries, limite = 10) => {
        if (!entries.length) return vazio('Nada no período.');
        let lista = entries;
        if (entries.length > limite + 1) { const resto = entries.slice(limite); lista = [...entries.slice(0, limite), [`Outros (${resto.length})`, resto.reduce((a, e) => a + e[1], 0)]]; }
        const max = escala(Math.max(...lista.map((e) => e[1])));
        const xBar = M + 170, wBar = CW - 170 - 34;
        lista.forEach(([k, v]) => {
            precisa(16);
            doc.texto(M, y + 9, titleCase(k), { size: 9, maxW: 162 });
            doc.retangulo(xBar, y + 1, wBar, 9, { fill: '#f1f5f9' });
            doc.retangulo(xBar, y + 1, Math.max(1.5, wBar * v / max), 9, { fill: AZUL });
            doc.texto(M + CW, y + 9, String(v), { size: 9, bold: true, align: 'right' });
            y += 15;
        });
        precisa(14);
        doc.linha(xBar, y, xBar + wBar, y, { color: CINZA, width: 0.5 });
        [0, max / 2, max].forEach((t, i) => doc.texto(xBar + wBar * i / 2, y + 9, Number.isInteger(t) ? String(t) : t.toFixed(1).replace('.', ','), { size: 7, color: CINZA, align: i === 0 ? 'left' : i === 2 ? 'right' : 'center' }));
        y += 16;
    };

    const vbars = (serie) => {
        const { pontos, unidade } = serie;
        const altura = 110, xEixo = M + 22, larg = CW - 22;
        precisa(altura + 50);
        const max = escala(Math.max(0, ...pontos.map((p) => p.n)));
        const topo = y + 12, chao = topo + altura;
        [0, 0.5, 1].forEach((fr) => {
            const yy = chao - altura * fr;
            doc.linha(xEixo, yy, xEixo + larg, yy, fr === 0 ? { color: CINZA, width: 0.6 } : { color: BORDA, width: 0.5, dash: [2, 2] });
            const t = max * fr;
            doc.texto(xEixo - 4, yy + 3, Number.isInteger(t) ? String(t) : t.toFixed(1).replace('.', ','), { size: 7, color: CINZA, align: 'right' });
        });
        const passo = larg / pontos.length;
        const wb = Math.min(18, passo * 0.7);
        pontos.forEach((p, i) => {
            const cx = xEixo + passo * i + passo / 2;
            const h = altura * p.n / max;
            if (h > 0) doc.retangulo(cx - wb / 2, chao - h, wb, h, { fill: p.fds ? FDS : AZUL });
            doc.texto(cx, chao - h - 3, p.futuro && !p.n ? '–' : String(p.n), { size: pontos.length > 20 ? 6 : 7, bold: p.n > 0, color: p.n > 0 ? AZUL : CINZA, align: 'center' });
            const partes = String(p.label).split('<br>');
            partes.forEach((t, j) => doc.texto(cx, chao + 9 + j * 8, t, { size: pontos.length > 20 ? 5.5 : 6.5, color: p.fds ? FDS : CINZA, align: 'center' }));
        });
        y = chao + 28;
        precisa(12);
        doc.texto(M, y, unidade === 'dia' ? 'Um ponto por dia do período, fins de semana em cinza; "–" = dia que ainda não chegou.' : 'Total por semana (domingo a sábado) dentro do período.', { size: 7, color: CINZA });
        y += 10;
    };

    const tabela = (cab, linhas, larguras, alinhar) => {
        const xs = []; let acc = M;
        larguras.forEach((w) => { xs.push(acc); acc += w * CW; });
        const linhaTab = (cols, bold, fundo) => {
            precisa(16);
            if (fundo) doc.retangulo(M, y, CW, 15, { fill: fundo });
            cols.forEach((c, i) => {
                const w = larguras[i] * CW;
                const dir = alinhar[i] === 'r';
                doc.texto(dir ? xs[i] + w - 4 : xs[i] + 4, y + 10.5, String(c), { size: 8.5, bold, maxW: w - 8, align: dir ? 'right' : 'left', color: bold ? CINZA : TEXTO });
            });
            y += 15;
            doc.linha(M, y, M + CW, y, { color: BORDA, width: 0.4 });
        };
        linhaTab(cab, true, '#f8fafc');
        linhas.forEach((l) => linhaTab(l, false));
        y += 4;
    };

    const item = (titulo, data, meta, obs, { vermelho = false, status = '' } = {}) => {
        const h = 26 + (obs ? 10 : 0);
        precisa(h + 4);
        if (vermelho) doc.retangulo(M, y, 2, h - 4, { fill: VERM });
        const direita = [status, data].filter(Boolean).join('  ·  ');
        const wDir = direita ? Math.min(220, larguraTexto(direita, 8, false)) : 0;
        doc.texto(M + 8, y + 10, titulo, { size: 9.5, bold: true, maxW: CW - 16 - wDir - 10 });
        if (direita) doc.texto(M + CW - 4, y + 10, direita, { size: 8, color: vermelho ? VERM : CINZA, align: 'right' });
        if (meta) doc.texto(M + 8, y + 21, meta, { size: 8, color: CINZA, maxW: CW - 16 });
        if (obs) doc.texto(M + 8, y + 31, obs, { size: 8, color: '#475569', maxW: CW - 16 });
        y += h;
        doc.linha(M, y - 2, M + CW, y - 2, { color: BORDA, width: 0.4 });
        y += 2;
    };

    const kpisPdf = (lista) => {
        precisa(56);
        const gap = 8, w = (CW - gap * (lista.length - 1)) / lista.length;
        lista.forEach((k, i) => {
            const x = M + i * (w + gap);
            doc.retangulo(x, y, w, 48, { fill: k.alerta ? '#fef2f2' : '#ffffff', stroke: k.alerta ? '#fecaca' : BORDA });
            doc.texto(x + 8, y + 20, String(k.valor), { size: 17, bold: true, color: k.alerta ? VERM : TEXTO });
            doc.texto(x + 8, y + 32, k.rotulo, { size: 8, bold: true, color: CINZA, maxW: w - 12 });
            if (k.sub) doc.texto(x + 8, y + 42, k.sub, { size: 7, color: k.alerta ? VERM : CINZA, maxW: w - 12 });
        });
        y += 60;
    };

    const ativo = (t) => !estaOculta(t);
    const visitaPdf = (v, comVend, retPorVisita) => {
        const ret = retPorVisita && retPorVisita.get(String(v.id));
        const obs = ret ? `Próximo passo: retorno em ${ret.dataAgendada}${ret.observacao ? ' — ' + resumoObs(ret.observacao, 80) : ''}` : (resumoObs(v.observacao, 140) ? 'Obs.: ' + resumoObs(v.observacao, 140) : '');
        item(titleCase(v.cliente) || '-', `${v.dataVisita || '-'}${v.horario ? ' ' + v.horario : ''}`, [titleCase(v.cidade), v.tipoVisita, comVend ? titleCase(v.vendedorGerente) : ''].filter(Boolean).join(' · '), obs);
    };
    const retornoPorVisita = new Map();
    r.retornosDoVend.forEach((x) => { if (x.visitaOrigemId && String(x.status || 'Pendente') === 'Pendente') retornoPorVisita.set(String(x.visitaOrigemId), x); });
    const propostasPdf = (comVend) => r.propostas.length
        ? r.propostas.forEach((p) => item(titleCase(p.cliente) || '-', p.data || '-', [titleCase(p.cidade), p.foco, comVend ? titleCase(p.vendedor) : ''].filter(Boolean).join(' · '), '', { status: p.status || '-' }))
        : vazio('Nenhuma proposta no período.');
    const funilPdf = (comVend) => r.funil.length
        ? r.funil.forEach((x) => { const vl = parseCurrencyBR(x.vlMensal); item(titleCase(x.cliente) || '-', x.data || '-', [titleCase(x.cidade), vl ? vl.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) + '/mês' : '', comVend ? titleCase(x.vendedor) : ''].filter(Boolean).join(' · '), '', { status: x.status || '-' }); })
        : vazio('Nenhuma oportunidade criada no período.');

    // Cabeçalho
    doc.texto(M, y + 8, 'HYGICARE', { size: 9, bold: true, color: AZUL });
    y += 12;
    if (f.modelo === 'vendedor') {
        const nome = titleCase(f.vendedor);
        const gerente = gerenteDe(ctx, f.vendedor);
        doc.texto(M, y + 18, `Olá, ${nome.split(' ')[0] || nome}!`, { size: 18, bold: true });
        y += 26;
        [`Relatório de ${nome}`, gerente ? `Gerente responsável: ${gerente}` : '', `Período: ${periodoTexto(f)}`].filter(Boolean).forEach((l) => { doc.texto(M, y + 9, l, { size: 9.5, color: CINZA }); y += 13; });
        y += 6;
        const atr = r.pendentes.filter((x) => parseDisplayDate(x.dataAgendada) < r.h).length;
        kpisPdf([
            { valor: r.visitas.length, rotulo: 'Visitas' },
            { valor: r.propostas.length, rotulo: 'Propostas' },
            { valor: r.pendentes.length, rotulo: 'Retornos pendentes', sub: atr ? `${atr} atrasado(s)` : 'nenhum atrasado', alerta: atr > 0 }
        ]);
        if (ativo('Últimas visitas')) {
            tituloSecao('Últimas visitas');
            const n = Math.min(r.visitas.length, _paginas.ultimas || 5);
            if (n) r.visitas.slice(0, n).forEach((v) => visitaPdf(v, false, retornoPorVisita)); else vazio('Nenhuma visita no período.');
            if (r.visitas.length > n) { precisa(12); doc.texto(M, y + 8, `Mostrando ${n} de ${r.visitas.length} visitas do período.`, { size: 7.5, color: CINZA }); y += 12; }
        }
        if (ativo('Próximas ações')) {
            tituloSecao(`Próximas ações (${r.proximas.length})`);
            if (r.proximas.length) r.proximas.forEach((x) => { const d = parseDisplayDate(x.dataAgendada); const atrasado = d && d < r.h; item(titleCase(x.cliente) || '-', `${x.dataAgendada || '-'}${atrasado ? ' · atrasado' : ''}`, titleCase(x.cidade), resumoObs(x.observacao), { vermelho: atrasado }); });
            else vazio('Nenhum retorno pendente.');
        }
        if (ativo('Propostas')) { tituloSecao(`Propostas (${r.propostas.length})`); propostasPdf(false); }
        if (ativo('Funil')) { tituloSecao(`Funil (${r.funil.length})`); funilPdf(false); }
    } else {
        const vendedoresIncluidos = new Set([...r.visitas.map((v) => titleCase(v.vendedorGerente)), ...r.propostas.map((p) => titleCase(p.vendedor)), ...r.funil.map((x) => titleCase(x.vendedor))].filter(Boolean)).size;
        doc.texto(M, y + 18, 'Visão da equipe', { size: 18, bold: true });
        y += 26;
        [`Período: ${periodoTexto(f)}`, f.vendedor ? `Vendedor: ${titleCase(f.vendedor)}` : `${vendedoresIncluidos} vendedor(es) com atividade no período`].forEach((l) => { doc.texto(M, y + 9, l, { size: 9.5, color: CINZA }); y += 13; });
        y += 6;
        const ganhas = r.propostas.filter(ganha).length;
        const atr = r.pendentes.filter((x) => parseDisplayDate(x.dataAgendada) < r.h).length;
        kpisPdf([
            { valor: r.visitas.length, rotulo: 'Visitas' },
            { valor: r.propostas.length, rotulo: 'Propostas' },
            { valor: r.propostas.length ? Math.round(ganhas / r.propostas.length * 100) + '%' : '—', rotulo: 'Conversão', sub: r.propostas.length ? `${ganhas} ganha(s) de ${r.propostas.length}` : 'sem propostas no período' },
            { valor: r.pendentes.length, rotulo: 'Retornos pendentes', sub: atr ? `${atr} atrasado(s)` : 'nenhum atrasado', alerta: atr > 0 }
        ]);
        const serie = serieTemporal(r.visitas, r.de, r.ate);
        if (ativo(`Visitas por ${serie.unidade}`)) { tituloSecao(`Visitas por ${serie.unidade}`); vbars(serie); }
        if (!f.vendedor) {
            const temRanking = Object.keys(ctx.metas).some((n) => r.visitas.some((v) => titleCase(v.vendedorGerente) === n));
            const tit = temRanking ? 'Ranking de vendedores' : 'Visitas e propostas por vendedor';
            if (ativo(tit)) {
                tituloSecao(tit);
                const nomes = Array.from(new Set([...r.visitas.map((v) => titleCase(v.vendedorGerente)), ...r.propostas.map((p) => titleCase(p.vendedor))].filter(Boolean)));
                const ate0 = new Date(r.ate); ate0.setHours(0, 0, 0, 0);
                const dias = Math.round((ate0 - r.de) / DIA) + 1;
                const linhas = nomes.map((n) => {
                    const vis = r.visitas.filter((v) => titleCase(v.vendedorGerente) === n).length;
                    const prop = r.propostas.filter((p) => titleCase(p.vendedor) === n).length;
                    const meta = ctx.metas[n] ? Math.max(1, Math.round(ctx.metas[n] * dias / 30)) : 0;
                    return { n, vis, prop, meta, pct: meta ? Math.round(vis / meta * 100) : null };
                }).sort((a, b) => (temRanking ? ((b.pct ?? -1) - (a.pct ?? -1)) : 0) || b.vis - a.vis || a.n.localeCompare(b.n, 'pt-BR'));
                if (temRanking) {
                    tabela(['#', 'Vendedor', 'Visitas', 'Meta*', '%', 'Propostas'], linhas.map((l, i) => [l.pct !== null ? `${i + 1}º` : '', l.n, l.vis, l.meta || '', l.pct !== null ? l.pct + '%' : '', l.prop]), [0.07, 0.43, 0.12, 0.12, 0.12, 0.14], ['l', 'l', 'r', 'r', 'r', 'r']);
                    precisa(12); doc.texto(M, y + 6, `*Meta proporcional ao período: meta mensal de visitas × ${dias} dia(s) ÷ 30.`, { size: 7, color: CINZA }); y += 12;
                } else {
                    tabela(['Vendedor', 'Visitas', 'Propostas'], linhas.map((l) => [l.n, l.vis, l.prop]), [0.6, 0.2, 0.2], ['l', 'r', 'r']);
                }
            }
            if (ativo('Visitas por vendedor')) { tituloSecao('Visitas por vendedor'); hbars(contar(r.visitas, (v) => titleCase(v.vendedorGerente)), 15); }
        }
        if (ativo('Visitas por tipo')) { tituloSecao('Visitas por tipo'); hbars(contar(r.visitas, (v) => v.tipoVisita)); }
        if (ativo('Visitas por cidade')) { tituloSecao('Visitas por cidade'); hbars(contar(r.visitas, (v) => titleCase(v.cidade))); }
        if (ativo('Funil da equipe — etapas')) {
            tituloSecao('Funil da equipe — etapas');
            const cont = new Map();
            r.funil.forEach((x) => { const k = String(x.status || '').trim().toUpperCase() || 'SEM STATUS'; cont.set(k, (cont.get(k) || 0) + 1); });
            const ordem = [...FUNIL_ETAPAS.filter((k) => cont.has(k)), ...[...cont.keys()].filter((k) => !FUNIL_ETAPAS.includes(k))];
            hbars(ordem.map((k) => [FUNIL_ROTULOS[k] || titleCase(k), cont.get(k)]), 20);
        }
        if (ativo('Top clientes')) {
            tituloSecao('Top clientes (2 visitas ou mais)');
            const lista = contar(r.visitas, (v) => titleCase(v.cliente)).filter(([, n]) => n >= 2);
            if (!lista.length) vazio('Nenhum cliente com 2 ou mais visitas no período.');
            else {
                const corte = lista.length > 5 ? lista[4][1] : 0;
                const mostrar = lista.filter(([, n], i) => i < 5 || n === corte);
                let pos = 0, ant = null;
                tabela(['#', 'Cliente', 'Visitas'], mostrar.map(([c, n], i) => {
                    if (n !== ant) { pos = i + 1; ant = n; }
                    const emp = mostrar.filter(([, m]) => m === n).length > 1;
                    return [`${pos}º`, c + (emp ? ' (empate)' : ''), n];
                }), [0.08, 0.72, 0.2], ['l', 'l', 'r']);
            }
        }
        const comVend = !f.vendedor;
        if (ativo('Histórico de visitas')) { tituloSecao(`Histórico de visitas (${r.visitas.length})`); if (r.visitas.length) r.visitas.forEach((v) => visitaPdf(v, comVend, retornoPorVisita)); else vazio('Nenhuma visita no período.'); }
        if (ativo('Propostas')) { tituloSecao(`Propostas (${r.propostas.length})`); propostasPdf(comVend); }
        if (ativo('Funil')) { tituloSecao(`Funil (${r.funil.length})`); funilPdf(comVend); }
    }

    // Rodapé em todas as páginas
    const gerado = `Gerado por ${state.currentUser?.name || ''} em ${new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`;
    const total = doc.paginas.length;
    doc.paginas.forEach((pg, i) => {
        doc.atual = pg;
        doc.linha(M, doc.H - 34, M + CW, doc.H - 34, { color: BORDA, width: 0.5 });
        doc.texto(M, doc.H - 22, `Hygicare · ${f.modelo === 'vendedor' ? 'Relatório do vendedor' : 'Visão da equipe'} · ${periodoTexto(f)}`, { size: 7, color: CINZA, maxW: CW * 0.6 });
        doc.texto(M + CW, doc.H - 22, `${gerado} · página ${i + 1} de ${total}`, { size: 7, color: CINZA, align: 'right' });
    });
    const nome = `relatorio-${f.modelo === 'vendedor' ? 'vendedor-' + titleCase(f.vendedor).replace(/\s+/g, '-') : 'equipe'}-${f.de}_a_${f.ate}.pdf`;
    return { bytes: doc.bytes(), nome };
}

let _ctxAtual = null;
function recortarAtual() { return _ctxAtual && _ctxAtual.dados ? recortar(_ctxAtual.dados, filtros()) : null; }

function imprimir() {
    // Listas paginadas saem como estão na tela (mesmo conteúdo).
    document.body.dataset.printScope = 'painel';
    const cleanup = () => { delete document.body.dataset.printScope; window.removeEventListener('afterprint', cleanup); };
    window.addEventListener('afterprint', cleanup);
    setTimeout(cleanup, 3000);
    window.print();
}

function wireExportMenu(mainContent) {
    const btn = mainContent.querySelector('#rpt-export-btn');
    const menu = mainContent.querySelector('#rpt-export-menu');
    const fechar = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.hidden = !menu.hidden;
        btn.setAttribute('aria-expanded', String(!menu.hidden));
    });
    addDocumentClickListener((e) => { if (!e.target.closest('#rpt-export-wrap')) fechar(); });
    menu.querySelectorAll('[data-rpt-export]').forEach((b) => b.addEventListener('click', () => {
        fechar();
        const f = filtros();
        if (!_ctxAtual || !_ctxAtual.dados) { showToast('Aguarde o relatório carregar.', true); return; }
        if (f.modelo === 'vendedor' && !f.vendedor) { showToast('Escolha um vendedor primeiro.', true); return; }
        const tipo = b.dataset.rptExport;
        if (tipo === 'whatsapp') { shareWhatsApp(textoWhatsApp()); return; }
        if (tipo === 'excel') { baixarExcel(); return; }
        // window.print() precisa ser chamado direto no toque — com setTimeout
        // (mesmo 0) o iPhone/Android consideram que não veio do usuário e
        // ignoram em silêncio, e a janela não abre. Mesmo jeito que
        // Manutenção/Relatório Técnico já fazem.
        if (tipo === 'pdf') {
            // Arquivo .pdf gerado aqui mesmo (sem depender da janela de
            // impressão, que não abre no iPhone com o app instalado).
            // Gerado e entregue no mesmo toque — o iOS só deixa abrir o
            // menu de compartilhar se vier direto do toque.
            let pdf = null;
            try { pdf = gerarPdfRelatorio(); } catch (e) { console.error(e); }
            if (!pdf) { showToast('Não foi possível gerar o PDF.', true); return; }
            entregarPdf(pdf.bytes, pdf.nome, 'Relatório Hygicare').then((r) => { if (r === 'baixado') showToast('PDF baixado.'); });
            return;
        }
        imprimir();
    }));
}
