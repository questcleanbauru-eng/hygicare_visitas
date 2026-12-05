// Atalhos de preenchimento rápido a partir das visitas que o próprio
// usuário já registrou (as que já estão no aparelho: state.visits ou o
// cache da lista de Visitas) — nada é buscado no servidor só pra isso e
// nada é inventado: sem visitas carregadas, os atalhos simplesmente não
// aparecem e as listas ficam na ordem de sempre.
//
// Também guarda no aparelho (localStorage, por usuário) o último veículo e
// as últimas pessoas notificadas numa Nova Visita, pra pré-preencher a
// próxima — sempre editável.

import { state } from '../app.js';
import { loadCache } from '../api.js';
import { normalizeVisit, compareVisitsByDateDesc, parseDisplayDate } from './format.js';

const norm = (s) => String(s || '').trim().toLowerCase();

function visitasCarregadas() {
    const raw = (Array.isArray(state.visits) && state.visits.length)
        ? state.visits
        : (loadCache('visits') || loadCache('visits_all') || []);
    return Array.isArray(raw) ? raw.map(normalizeVisit) : [];
}

// Visitas do usuário logado (pelo nome em Vendedor/Gerente), mais recentes
// primeiro. dias: só as dos últimos N dias (0 = todas as carregadas).
export function minhasVisitasRecentes(dias = 120) {
    const eu = norm(state.currentUser && state.currentUser.name);
    if (!eu) return [];
    const limite = dias > 0 ? Date.now() - dias * 24 * 60 * 60 * 1000 : 0;
    return visitasCarregadas()
        .filter((v) => norm(v.vendedorGerente) === eu)
        .filter((v) => {
            if (!limite) return true;
            const d = parseDisplayDate(v.dataVisita);
            return d && d.getTime() >= limite;
        })
        .sort(compareVisitsByDateDesc);
}

// Até `max` clientes distintos das visitas mais recentes do usuário que
// existem na lista de opções (valores do initializeSearchableInput).
export function clientesRecentes(valoresDisponiveis, max = 5) {
    const disponiveis = new Map((valoresDisponiveis || []).map((v) => [norm(v), v]));
    const out = [];
    for (const v of minhasVisitasRecentes(120)) {
        const valor = disponiveis.get(norm(v.cliente));
        if (valor && !out.includes(valor)) out.push(valor);
        if (out.length >= max) break;
    }
    return out;
}

// Até `max` tipos de visita mais usados pelo usuário (últimos 120 dias),
// só entre os tipos que existem hoje na lista. Empate: o mais recente.
export function tiposMaisUsados(tiposDisponiveis, max = 5) {
    const disponiveis = new Map((tiposDisponiveis || []).map((t) => [norm(t), t]));
    const contagem = new Map();
    minhasVisitasRecentes(120).forEach((v, idx) => {
        String(v.tipoVisita || '').split(',').map((t) => disponiveis.get(norm(t))).filter(Boolean).forEach((t) => {
            const c = contagem.get(t) || { n: 0, primeiro: idx };
            c.n += 1;
            contagem.set(t, c);
        });
    });
    return Array.from(contagem.entries())
        .sort((a, b) => (b[1].n - a[1].n) || (a[1].primeiro - b[1].primeiro))
        .slice(0, max)
        .map(([t]) => t);
}

// Visitas do usuário de hoje e dos 2 dias anteriores (cliente + cidade),
// sem repetir cliente — atalho "a partir da visita" nos relatórios.
export function visitasParaRelatorio(max = 6) {
    const out = [];
    const vistos = new Set();
    for (const v of minhasVisitasRecentes(3)) {
        const k = norm(v.cliente);
        if (!k || vistos.has(k)) continue;
        vistos.add(k);
        out.push({ cliente: v.cliente, cidade: v.cidade || '', dataVisita: v.dataVisita || '' });
        if (out.length >= max) break;
    }
    return out;
}

const prefKey = (nome) => `apv_pref_${nome}_${(state.currentUser && state.currentUser.email) || ''}`;

export function lerPreferencia(nome, padrao = null) {
    try {
        const raw = localStorage.getItem(prefKey(nome));
        return raw === null ? padrao : JSON.parse(raw);
    } catch (e) { return padrao; }
}

export function salvarPreferencia(nome, valor) {
    try { localStorage.setItem(prefKey(nome), JSON.stringify(valor)); } catch (e) { /* sem localStorage */ }
}

// Linha de atalhos "Das suas visitas recentes" nos formulários de
// relatório: um toque preenche cliente e cidade (o técnico já vem do
// usuário logado). Sem visitas recentes carregadas, não mostra nada.
export function atalhosVisitasHtml() {
    const lista = visitasParaRelatorio(6);
    if (!lista.length) return '';
    const esc = (t) => String(t || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return `
        <div class="form-group full-width atalhos-visitas" data-atalhos-visitas>
            <span class="atalhos-visitas-label">Das suas visitas recentes:</span>
            <div class="atalhos-visitas-chips">
                ${lista.map((v) => `<button type="button" class="radio-pill atalho-visita-chip" data-cliente="${esc(v.cliente)}" data-cidade="${esc(v.cidade)}" aria-label="Preencher com ${esc(v.cliente)}${v.cidade ? ', ' + esc(v.cidade) : ''} (visita de ${esc(v.dataVisita)})">${esc(v.cliente)}${v.cidade ? ` <small>· ${esc(v.cidade)}</small>` : ''}</button>`).join('')}
            </div>
        </div>`;
}

export function wireAtalhosVisitas(root, onPick) {
    (root || document).querySelectorAll('[data-atalhos-visitas] .atalho-visita-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            (root || document).querySelectorAll('[data-atalhos-visitas] .atalho-visita-chip').forEach((b) => b.classList.toggle('is-checked', b === btn));
            onPick({ cliente: btn.dataset.cliente || '', cidade: btn.dataset.cidade || '' });
        });
    });
}
