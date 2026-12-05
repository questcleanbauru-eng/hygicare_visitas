// Contagem de lembretes (Pendentes / Atrasados / Próximos 7 dias) num módulo
// leve, pra o menu e o card do Início usarem exatamente a mesma conta da tela
// de Lembretes sem precisar carregar pages/lembretes.js inteiro.
import { state } from '../app.js';
import { callAPI, saveCache, loadCache } from '../api.js';

export function parseDataBr(value) {
    if (!value || String(value).indexOf('/') === -1) return null;
    const [d, m, y] = String(value).split('/');
    const date = new Date(Number(y), Number(m) - 1, Number(d));
    date.setHours(0, 0, 0, 0);
    return isNaN(date) ? null : date;
}

function hojeZero() {
    const h = new Date();
    h.setHours(0, 0, 0, 0);
    return h;
}

// Situação de um lembrete ainda Pendente, pela data: 'atrasado' | 'hoje' |
// 'futuro'. Mesma regra que a tela já usava em statusLabel.
export function situacaoPendente(l, hoje = hojeZero()) {
    const d = parseDataBr(l.dataAlvo);
    if (!d) return 'futuro';
    if (d < hoje) return 'atrasado';
    if (d.getTime() === hoje.getTime()) return 'hoje';
    return 'futuro';
}

export function contarLembretes(lembretes) {
    const hoje = hojeZero();
    const limite7 = new Date(hoje);
    limite7.setDate(limite7.getDate() + 7);
    let pendentes = 0, atrasados = 0, proximos7 = 0;
    (lembretes || []).forEach((l) => {
        if (l.status !== 'Pendente') return;
        pendentes++;
        const d = parseDataBr(l.dataAlvo);
        if (d && d < hoje) atrasados++;
        else if (d && d <= limite7) proximos7++;
    });
    return { pendentes, atrasados, proximos7 };
}

export function updateLembretesBadge(count) {
    const btn = document.getElementById('nav-lembretes');
    if (btn) {
        let badge = btn.querySelector('.nav-badge');
        if (count > 0) {
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'nav-badge';
                btn.appendChild(badge);
            }
            badge.textContent = count > 99 ? '99+' : String(count);
            badge.title = `${count} lembrete(s) atrasado(s)`;
        } else if (badge) {
            badge.remove();
        }
    }
    // Card "Lembretes" do Início (grade Acessar), se estiver na tela.
    const tile = document.querySelector('.acessar-tile[data-nav="lembretes"]');
    if (tile) {
        const texto = tile.querySelector('.acessar-tile-text');
        let stat = tile.querySelector('.acessar-tile-stat');
        if (count > 0) {
            if (!stat && texto) {
                stat = document.createElement('span');
                stat.className = 'acessar-tile-stat';
                texto.appendChild(stat);
            }
            if (stat) {
                stat.textContent = `${count} atrasado${count === 1 ? '' : 's'}`;
                stat.classList.add('is-urgent');
            }
            if (!tile.querySelector('.atencao-badge')) {
                tile.insertAdjacentHTML('afterbegin', '<span class="atencao-badge" role="img" aria-label="Precisa da sua atenção">!</span>');
            }
        } else {
            stat?.remove();
            tile.querySelector('.atencao-badge')?.remove();
        }
    }
}

export function aplicarContagemLembretes(lembretes) {
    updateLembretesBadge(contarLembretes(lembretes).atrasados);
}

// Chamado do Início: mostra já com o que está em cache e busca a lista de
// novo em 2º plano (no máximo a cada 20s, mesmo padrão do badge de
// Notificações). Só roda se a pessoa enxerga a tela de Lembretes (menu ou
// card presentes).
let _ultimaBusca = 0;
export async function refreshLembretesBadge() {
    if (!document.getElementById('nav-lembretes') && !document.querySelector('.acessar-tile[data-nav="lembretes"]')) return;
    const cached = loadCache('lembretesAdmin');
    if (Array.isArray(cached)) aplicarContagemLembretes(cached);
    if (Date.now() - _ultimaBusca < 20000) return;
    _ultimaBusca = Date.now();
    try {
        const r = await callAPI('getLembretesAdmin', { user: state.currentUser });
        if (r && r.status === 'success') {
            saveCache('lembretesAdmin', r.lembretes || []);
            aplicarContagemLembretes(r.lembretes || []);
        }
    } catch (e) { /* contador é só um extra visual */ }
}
