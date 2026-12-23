// Novidades do app — mostradas uma vez para cada pessoa, no primeiro acesso
// depois que a função entra no ar. Tocar na versão (vNNN) do topo mostra a
// lista de novo a qualquer momento.
//
// COMO USAR: a cada função nova, acrescente um item NO TOPO da lista abaixo,
// com um id que nunca se repete (data + nome curto). Use `quem` quando a
// novidade for só para quem tem acesso à tela/permissão.

import { state, navigateTo } from '../app.js';
import { escapeHtml } from './format.js';
import { openExternal } from './dom.js';
import { podeVerTela } from './detailLayout.js';

export const NOVIDADES = [
    {
        id: '2026-12-23-arquivos-contrato',
        data: '23/12/2026',
        icone: '📎',
        titulo: 'Arquivos do contrato em lista',
        texto: 'No detalhe do contrato, todos os arquivos aparecem numa lista só, com o principal no topo. Toque no arquivo para abrir; a ⭐ torna um arquivo o contrato principal.',
        quem: () => podeVerTela('contratos')
    },
    {
        id: '2026-12-22-a-fazer',
        data: '22/12/2026',
        icone: '📋',
        titulo: 'Notificações › A fazer',
        texto: 'Retornos e lembretes que vencem ficam juntos em Notificações › A fazer — toque num lembrete para ver o resumo e concluir. A tela Lembretes é para criar, editar e ver o histórico.',
        botao: 'Ver A fazer',
        acao: () => navigateTo('notificacoes')
    },
    {
        id: '2026-12-22-novidades',
        data: '22/12/2026',
        icone: '✨',
        titulo: 'Quadro de novidades',
        texto: 'A partir de agora, toda função nova aparece aqui no primeiro acesso. Para rever, toque na versão do app (ex.: v794), no topo.'
    },
    {
        id: '2026-12-22-tabelas-vendas',
        data: '22/12/2026',
        icone: '💲',
        titulo: 'Tabelas de Vendas no Início',
        texto: 'Novo atalho em Acessar que abre a pasta do Drive com as tabelas de vendas.',
        botao: 'Abrir tabelas',
        acao: () => openExternal('https://drive.google.com/drive/folders/1eMGIRcdNCERPgO7pyerByUewWtOByw_a?usp=sharing')
    },
    {
        id: '2026-12-22-resumo-lembrete',
        data: '22/12/2026',
        icone: '🔔',
        titulo: 'Resumo do lembrete',
        texto: 'Em Lembretes, toque no cartão para ver o título inteiro, a data, os responsáveis e quem criou — com Concluir e Copiar mensagem ali mesmo.',
        botao: 'Ver lembretes',
        acao: () => navigateTo('lembretes'),
        quem: () => podeVerTela('lembretes')
    }
];

const LIMITE_PRIMEIRA_VEZ_DIAS = 7;   // quem nunca viu o quadro: só o que saiu nos últimos 7 dias

const chave = () => 'novidades_vistas_' + String(state.currentUser?.email || state.currentUser?.name || '').trim().toLowerCase();
const lerVistas = () => { try { return JSON.parse(localStorage.getItem(chave()) || 'null'); } catch (e) { return null; } };
const gravarVistas = (ids) => { try { localStorage.setItem(chave(), JSON.stringify(ids)); } catch (e) { /* sem espaço */ } };
const deBr = (s) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(s || '')); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null; };

function paraMim() {
    return NOVIDADES.filter((n) => { try { return !n.quem || n.quem(); } catch (e) { return false; } });
}

// Chamado quando o Início termina de carregar.
let _agendado = false;
export function mostrarNovidadesNovas() {
    try {
        if (!state.currentUser || _agendado) return;
        const vistas = lerVistas();
        let novas = paraMim().filter((n) => !(vistas || []).includes(n.id));
        if (vistas === null) {
            // Primeira vez com o quadro: não despeja o histórico inteiro.
            const corte = Date.now() - LIMITE_PRIMEIRA_VEZ_DIAS * 86400000;
            novas = novas.filter((n) => { const d = deBr(n.data); return d && d.getTime() >= corte; });
        }
        if (!novas.length) { if (vistas === null) gravarVistas(NOVIDADES.map((n) => n.id)); return; }
        _agendado = true;
        tentarAbrir(novas, 0);
    } catch (e) { /* nunca atrapalha o app */ }
}

// Espera outros avisos da tela fecharem (apresentação, PIN…) antes de abrir.
function tentarAbrir(lista, tentativa) {
    setTimeout(() => {
        if (state.currentPage !== 'dashboard') { _agendado = false; return; }
        if (document.querySelector('.modal-overlay, .lem-resumo-fundo, .nov-fundo')) {
            if (tentativa < 20) tentarAbrir(lista, tentativa + 1);
            return;
        }
        abrirQuadro(lista, true);
    }, tentativa ? 1500 : 1400);
}

export function abrirQuadro(lista, marcarVistas) {
    const itens = lista || paraMim();
    if (!itens.length) return;
    document.querySelector('.nov-fundo')?.remove();
    const fundo = document.createElement('div');
    fundo.className = 'nov-fundo';
    fundo.innerHTML = `
        <div class="nov-quadro" role="dialog" aria-modal="true" aria-labelledby="nov-titulo">
            <div class="nov-alca"></div>
            <div class="nov-topo">
                <span class="nov-selo">✨ ${marcarVistas ? 'Novidade' + (itens.length > 1 ? 's' : '') + ' no app' : 'Novidades do app'}</span>
                <button type="button" class="nov-fechar" aria-label="Fechar">✕</button>
            </div>
            <h3 id="nov-titulo" class="nov-titulo">${marcarVistas ? (itens.length > 1 ? `${itens.length} novidades desde o seu último acesso` : 'Tem novidade desde o seu último acesso') : 'O que mudou recentemente'}</h3>
            <div class="nov-lista">
                ${itens.map((n, i) => `
                    <div class="nov-item" style="animation-delay:${(i * 0.06).toFixed(2)}s">
                        <span class="nov-ic" aria-hidden="true">${n.icone || '✨'}</span>
                        <div class="nov-corpo">
                            <b>${escapeHtml(n.titulo)}</b>
                            <p>${escapeHtml(n.texto)}</p>
                            <div class="nov-rod"><small>${escapeHtml(n.data || '')}</small>${n.acao ? `<button type="button" class="nov-ir" data-nov="${i}">${escapeHtml(n.botao || 'Ver')} ›</button>` : ''}</div>
                        </div>
                    </div>`).join('')}
            </div>
            <button type="button" class="primary-button nov-ok">Entendi</button>
        </div>`;
    document.body.appendChild(fundo);
    requestAnimationFrame(() => fundo.classList.add('is-aberto'));
    const fechar = () => {
        if (marcarVistas) gravarVistas([...new Set([...(lerVistas() || []), ...NOVIDADES.map((n) => n.id)])]);
        fundo.classList.remove('is-aberto');
        setTimeout(() => fundo.remove(), 220);
    };
    fundo.addEventListener('click', (e) => {
        if (e.target === fundo || e.target.closest('.nov-fechar, .nov-ok')) { fechar(); return; }
        const b = e.target.closest('[data-nov]');
        if (b) { const n = itens[Number(b.dataset.nov)]; fechar(); setTimeout(() => n.acao && n.acao(), 200); }
    });
}

// Tocar na versão do topo abre a lista (últimas 10, sem marcar nada).
export function ligarNovidades() {
    document.addEventListener('click', (e) => {
        const tag = e.target.closest('.header-version-tag');
        if (!tag || !state.currentUser) return;
        e.preventDefault();
        abrirQuadro(paraMim().slice(0, 10), false);
    });
    document.querySelectorAll('.header-version-tag').forEach((t) => { t.setAttribute('role', 'button'); t.setAttribute('tabindex', '0'); t.title = 'Ver novidades do app'; });
}
