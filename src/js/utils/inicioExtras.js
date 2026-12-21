// Cartões extras do Início:
//  - "Propostas paradas há mais de 15 dias" (abertas, sem atualização)
//  - "Clientes sem visita há mais de 60 dias"
//  - "Equipe hoje" (mapa das visitas de hoje com check-in) — só admin
//
// Usam só o que já está carregado no aparelho (state.proposals /
// state.visits, já filtrados pela permissão de quem está vendo: vendedor vê
// os dele, gerente/admin a equipe). Nenhuma leitura extra da planilha.
// São chamados depois do Início desenhar e de novo quando as listas
// terminam de carregar em segundo plano (warmListCaches).

import { state, navigateTo } from '../app.js';
import { escapeHtml, titleCase, normalizeVisit, normalizeProposal, parseDisplayDate } from './format.js';
import { ensureStyles } from './ui.js';
import { loadCache } from '../api.js';

// Lista já carregada no aparelho: a da tela (state) ou, se a pessoa ainda
// não abriu a tela, a que o carregamento em segundo plano guardou.
export function listaCarregada(nome) {
    const s = state[nome];
    if (Array.isArray(s) && s.length) return s;
    const c = loadCache(nome);
    return Array.isArray(c) ? c : [];
}

const DIA = 86400000;
const semAcento = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const diasDesde = (txt) => {
    const d = parseDisplayDate(txt);
    if (!d) return null;
    const h = new Date(); h.setHours(0, 0, 0, 0);
    const x = new Date(d); x.setHours(0, 0, 0, 0);
    return Math.round((h - x) / DIA);
};
const perfil = () => String(state.currentUser?.profile || '').toLowerCase();

function propostasParadas() {
    return listaCarregada('proposals').map(normalizeProposal)
        // Só propostas em aberto: Aguardando, Enviada, Em negociação.
        // Ganhamos / Perdido / Concluído (e outros status antigos de
        // fechamento) não contam como "paradas".
        .filter((p) => p.id && /^(aguardando|enviad|em negocia|negocia)/.test(semAcento(p.status)))
        .map((p) => ({ p, dias: diasDesde(p.atualizacao || p.data) }))
        .filter((x) => x.dias !== null && x.dias > 15)
        .sort((a, b) => b.dias - a.dias);
}

function clientesEsquecidos() {
    const eu = semAcento(state.currentUser?.name);
    const soMeus = !['admin', 'gerente'].includes(perfil());
    const ultima = new Map();
    listaCarregada('visits').map(normalizeVisit).forEach((v) => {
        if (!v.cliente || String(v.id || '').startsWith('temp')) return;
        if (soMeus && semAcento(v.vendedorGerente) !== eu) return;
        const d = parseDisplayDate(v.dataVisita);
        if (!d) return;
        const k = semAcento(v.cliente);
        const atual = ultima.get(k);
        if (!atual || d > atual.d) ultima.set(k, { d, v });
    });
    const h = new Date(); h.setHours(0, 0, 0, 0);
    return Array.from(ultima.values())
        .map((x) => ({ ...x, dias: Math.round((h - new Date(x.d).setHours(0, 0, 0, 0)) / DIA) }))
        .filter((x) => x.dias > 60)
        .sort((a, b) => b.dias - a.dias);
}

// Setinha pra recolher/abrir cada cartão — lembrada neste aparelho.
const recolhido = (tipo) => { try { return localStorage.getItem('ie_recolhido_' + tipo) === '1'; } catch (e) { return false; } };
const cabecalho = (titulo, tipo) => `<button type="button" class="ie-cab" data-ie-toggle="${tipo}" aria-expanded="${!recolhido(tipo)}">
        <h4>${escapeHtml(titulo)}</h4><span class="ie-seta" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></span>
    </button>`;

function tag(dias, limite) {
    return `<span class="ie-tag ${dias > limite * 1.5 ? 'is-ruim' : 'is-atencao'}">${dias} dias</span>`;
}

// O Início não mostra mais esses cartões (ficaram na aba Atenção).
export function desenharCartoesAtencao() { /* nada */ }

export function contarAtencao() {
    return { paradas: propostasParadas().length, esquecidos: clientesEsquecidos().length };
}

// Aba "Atenção" de Notificações: desenha os dois cartões (e o mapa da
// equipe, só admin) dentro do painel da aba. Antes ficavam no Início;
// saíram de lá pra deixar o Início limpo.
export function desenharAtencao(painel) {
    if (!painel) return;
    let html = '';
    const paradas = propostasParadas();
    if (paradas.length) {
        html += `<section class="ie-card${recolhido('paradas') ? ' is-recolhido' : ''}" aria-label="Propostas paradas" data-ie-tipo="paradas">
            ${cabecalho(`⏳ ${paradas.length} proposta${paradas.length > 1 ? 's' : ''} parada${paradas.length > 1 ? 's' : ''} há mais de 15 dias`, 'paradas')}
            ${paradas.slice(0, 3).map(({ p, dias }) => `
                <button type="button" class="ie-row" data-ie-prop="${escapeHtml(String(p.id))}">
                    <span><b>${escapeHtml(titleCase(p.cliente || 'Cliente'))}</b><small>${escapeHtml([p.foco, p.status, p.atualizacao ? `atualizada em ${p.atualizacao}` : ''].filter(Boolean).join(' · '))}</small></span>
                    ${tag(dias, 15)}
                </button>`).join('')}
            <button type="button" class="ie-mais" data-ie-ir="proposals">Ver propostas →</button>
        </section>`;
    }

    const esquecidos = clientesEsquecidos();
    if (esquecidos.length) {
        html += `<section class="ie-card${recolhido('esquecidos') ? ' is-recolhido' : ''}" aria-label="Clientes sem visita" data-ie-tipo="esquecidos">
            ${cabecalho(`💤 ${esquecidos.length} cliente${esquecidos.length > 1 ? 's' : ''} sem visita há mais de 60 dias`, 'esquecidos')}
            ${esquecidos.slice(0, 3).map(({ v, dias }) => `
                <button type="button" class="ie-row" data-ie-cli="${escapeHtml(v.cliente)}">
                    <span><b>${escapeHtml(titleCase(v.cliente))}</b><small>${escapeHtml([titleCase(v.cidade || ''), `última visita ${v.dataVisita}`].filter(Boolean).join(' · '))}</small></span>
                    ${tag(dias, 60)}
                </button>`).join('')}
            ${esquecidos.length > 3 ? `<button type="button" class="ie-mais" data-ie-lista-cli>Ver os ${esquecidos.length} clientes →</button>` : ''}
        </section>`;
    }

    if (perfil() === 'admin') html += '<section class="ie-card ie-mapa-card" id="ie-mapa-card" hidden></section>';
    const vazio = !paradas.length && !esquecidos.length ? '<div class="empty-state empty-state-compact"><p>Nenhuma proposta parada nem cliente esquecido. 🎉</p></div>' : '';
    painel.innerHTML = vazio + html;
    const root = painel;
    root.querySelectorAll('[data-ie-toggle]').forEach((b) => b.addEventListener('click', () => {
        const card = b.closest('.ie-card');
        const fechar = !card.classList.contains('is-recolhido');
        card.classList.toggle('is-recolhido', fechar);
        b.setAttribute('aria-expanded', String(!fechar));
        try { localStorage.setItem('ie_recolhido_' + b.dataset.ieToggle, fechar ? '1' : '0'); } catch (e) { /* nada */ }
    }));
    root.querySelectorAll('[data-ie-prop]').forEach((b) => b.addEventListener('click', () => navigateTo('proposal-detail', { id: b.dataset.ieProp })));
    root.querySelectorAll('[data-ie-cli]').forEach((b) => b.addEventListener('click', () => navigateTo('cliente-360', { cliente: b.dataset.ieCli })));
    root.querySelectorAll('[data-ie-ir]').forEach((b) => b.addEventListener('click', () => navigateTo(b.dataset.ieIr)));
    root.querySelector('[data-ie-lista-cli]')?.addEventListener('click', (e) => {
        const card = e.currentTarget.closest('.ie-card');
        e.currentTarget.remove();
        card.insertAdjacentHTML('beforeend', esquecidos.slice(3).map(({ v, dias }) => `
            <button type="button" class="ie-row" data-ie-cli="${escapeHtml(v.cliente)}">
                <span><b>${escapeHtml(titleCase(v.cliente))}</b><small>${escapeHtml([titleCase(v.cidade || ''), `última visita ${v.dataVisita}`].filter(Boolean).join(' · '))}</small></span>
                ${tag(dias, 60)}
            </button>`).join(''));
        card.querySelectorAll('[data-ie-cli]').forEach((b) => b.addEventListener('click', () => navigateTo('cliente-360', { cliente: b.dataset.ieCli })));
    });

    if (perfil() === 'admin') desenharMapaEquipe(root);
}

// ── Equipe hoje (admin) ─────────────────────────────────────────────────
const CORES = ['#2563eb', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#db2777', '#ca8a04', '#4f46e5'];
const MAPTILER_KEY = 'VtkcETe0JVg8xihIDpTt'; // a mesma do Radar
let _mapa = null;

async function desenharMapaEquipe(root) {
    const card = root.querySelector('#ie-mapa-card');
    if (!card) return;
    const hoje = new Date();
    const hojeTxt = `${String(hoje.getDate()).padStart(2, '0')}/${String(hoje.getMonth() + 1).padStart(2, '0')}/${hoje.getFullYear()}`;
    const deHoje = listaCarregada('visits').map(normalizeVisit)
        .filter((v) => String(v.dataVisita || '').startsWith(hojeTxt) && Number(v.latitude) && Number(v.longitude));
    if (!deHoje.length) { card.hidden = true; return; }
    const vendedores = [...new Set(deHoje.map((v) => titleCase(v.vendedorGerente || '—')))];
    const cor = (nome) => CORES[vendedores.indexOf(nome) % CORES.length];
    card.hidden = false;
    card.innerHTML = `<h4>🗺️ Equipe hoje · ${deHoje.length} visita${deHoje.length > 1 ? 's' : ''} com check-in</h4>
        <div class="ie-mapa" id="ie-mapa"></div>
        <div class="ie-legenda">${vendedores.map((n) => `<span><i style="background:${cor(n)}"></i>${escapeHtml(n)} (${deHoje.filter((v) => titleCase(v.vendedorGerente || '—') === n).length})</span>`).join('')}</div>`;
    try {
        ensureStyles('radar'); // traz o CSS do Leaflet
        const { default: L } = await import('leaflet');
        const alvo = document.getElementById('ie-mapa');
        if (!alvo) return;
        if (_mapa) { try { _mapa.remove(); } catch (e) { /* já saiu */ } _mapa = null; }
        _mapa = L.map(alvo, { attributionControl: true, scrollWheelZoom: false });
        L.tileLayer(`https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key=${MAPTILER_KEY}`, {
            tileSize: 512, zoomOffset: -1, minZoom: 1, maxZoom: 19, crossOrigin: true,
            attribution: '© <a href="https://www.maptiler.com/copyright/" target="_blank">MapTiler</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap contributors</a>'
        }).addTo(_mapa);
        const pts = [];
        deHoje.forEach((v) => {
            const lat = Number(v.latitude); const lng = Number(v.longitude);
            const nome = titleCase(v.vendedorGerente || '—');
            pts.push([lat, lng]);
            L.circleMarker([lat, lng], { radius: 9, color: '#fff', weight: 2, fillColor: cor(nome), fillOpacity: 1 })
                .addTo(_mapa)
                .bindPopup(`<b>${escapeHtml(titleCase(v.cliente || ''))}</b><br>${escapeHtml(nome)}${v.horario ? ' · ' + escapeHtml(v.horario) : ''}`);
        });
        if (pts.length === 1) _mapa.setView(pts[0], 13);
        else _mapa.fitBounds(pts, { padding: [24, 24], maxZoom: 14 });
        setTimeout(() => _mapa && _mapa.invalidateSize(), 200);
    } catch (e) {
        card.hidden = true; // sem mapa (sem internet pros mapas) — o resto do Início segue normal
    }
}
