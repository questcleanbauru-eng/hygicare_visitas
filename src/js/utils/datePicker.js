// Escolher data com atalhos (Hoje, Amanhã, +7, +15, +30, Fim do mês) e
// um calendário pequeno em português, com a frase "Retorno em domingo,
// 27/12 · daqui a 7 dias" embaixo pra conferir antes de salvar.
//
// O valor continua num <input type="hidden" id="..."> no formato
// aaaa-mm-dd (o mesmo que o <input type="date"> dava), então quem lê
// `document.getElementById(id).value` não precisa mudar nada.

import { escapeHtml } from './format.js';

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const SEMANA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

const pad = (n) => String(n).padStart(2, '0');
export const isoLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const deIso = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const hoje0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const maisDias = (n) => { const d = hoje0(); d.setDate(d.getDate() + n); return d; };
const fimDoMes = () => { const d = hoje0(); return new Date(d.getFullYear(), d.getMonth() + 1, 0); };

const ATALHOS = [
    { k: 'hoje', rot: 'Hoje', data: () => maisDias(0) },
    { k: 'amanha', rot: 'Amanhã', data: () => maisDias(1) },
    { k: '7', rot: '+7 dias', data: () => maisDias(7) },
    { k: '15', rot: '+15 dias', data: () => maisDias(15) },
    { k: '30', rot: '+30 dias', data: () => maisDias(30) },
    { k: 'fim', rot: 'Fim do mês', data: fimDoMes }
];

// valorIso: data inicial (aaaa-mm-dd) ou dias a partir de hoje (número).
export function datePickerHtml(id, valorIso, { rotulo = 'Retorno em', permitirPassado = false } = {}) {
    const ini = typeof valorIso === 'number' ? isoLocal(maisDias(valorIso)) : (valorIso || '');
    return `
        <div class="dp" data-dp="${escapeHtml(id)}" data-dp-rotulo="${escapeHtml(rotulo)}" ${permitirPassado ? 'data-dp-passado="1"' : ''}>
            <input type="hidden" id="${escapeHtml(id)}" value="${escapeHtml(ini)}">
            <div class="dp-chips" role="group" aria-label="Atalhos de data">
                ${ATALHOS.map((a) => `<button type="button" class="dp-chip" data-dp-atalho="${a.k}">${a.rot}</button>`).join('')}
            </div>
            <div class="dp-cal">
                <div class="dp-cal-h">
                    <button type="button" class="dp-nav" data-dp-mes="-1" aria-label="Mês anterior">‹</button>
                    <strong class="dp-mes" aria-live="polite"></strong>
                    <button type="button" class="dp-nav" data-dp-mes="1" aria-label="Próximo mês">›</button>
                </div>
                <div class="dp-grid dp-semana" aria-hidden="true">${SEMANA.map((s) => `<span>${s}</span>`).join('')}</div>
                <div class="dp-grid dp-dias" role="grid"></div>
            </div>
            <p class="dp-resumo"></p>
        </div>`;
}

export function ligarDatePicker(root, id, onChange) {
    const box = root.querySelector(`[data-dp="${CSS.escape(id)}"]`);
    if (!box) return;
    const input = box.querySelector(`#${CSS.escape(id)}`);
    const passado = box.hasAttribute('data-dp-passado');
    const rotulo = box.dataset.dpRotulo || 'Retorno em';
    let sel = deIso(input.value);
    let vista = new Date((sel || hoje0()).getFullYear(), (sel || hoje0()).getMonth(), 1);

    const desenhar = () => {
        const h = hoje0();
        const nomeMes = MESES[vista.getMonth()];
        box.querySelector('.dp-mes').textContent = `${nomeMes[0].toUpperCase()}${nomeMes.slice(1)} de ${vista.getFullYear()}`;
        const primeiro = new Date(vista.getFullYear(), vista.getMonth(), 1).getDay();
        const total = new Date(vista.getFullYear(), vista.getMonth() + 1, 0).getDate();
        let html = '';
        for (let i = 0; i < primeiro; i++) html += '<span></span>';
        for (let d = 1; d <= total; d++) {
            const dt = new Date(vista.getFullYear(), vista.getMonth(), d);
            const cls = ['dp-dia'];
            if (dt.getTime() === h.getTime()) cls.push('is-hoje');
            if (sel && dt.getTime() === sel.getTime()) cls.push('is-sel');
            const off = !passado && dt < h;
            html += `<button type="button" class="${cls.join(' ')}" data-dp-dia="${isoLocal(dt)}" ${off ? 'disabled' : ''} aria-label="${d} de ${MESES[vista.getMonth()]}" ${sel && dt.getTime() === sel.getTime() ? 'aria-pressed="true"' : ''}>${d}</button>`;
        }
        box.querySelector('.dp-dias').innerHTML = html;
        // Botão "mês anterior" some quando o mês todo já passou.
        const ant = box.querySelector('[data-dp-mes="-1"]');
        ant.disabled = !passado && vista.getFullYear() === h.getFullYear() && vista.getMonth() <= h.getMonth();
        // Atalho aceso = o que dá exatamente a data escolhida.
        box.querySelectorAll('[data-dp-atalho]').forEach((b) => {
            const a = ATALHOS.find((x) => x.k === b.dataset.dpAtalho);
            b.classList.toggle('is-on', !!sel && a.data().getTime() === sel.getTime());
        });
        const res = box.querySelector('.dp-resumo');
        if (!sel) { res.textContent = 'Escolha uma data.'; return; }
        const dias = Math.round((sel - h) / 86400000);
        const quando = dias === 0 ? 'hoje' : dias === 1 ? 'amanhã' : dias === -1 ? 'ontem' : dias > 0 ? `daqui a ${dias} dias` : `há ${-dias} dias`;
        res.innerHTML = `${escapeHtml(rotulo)} <b>${DIAS[sel.getDay()]}, ${pad(sel.getDate())}/${pad(sel.getMonth() + 1)}</b> · ${quando}`;
    };
    const escolher = (dt) => {
        sel = dt;
        input.value = isoLocal(dt);
        vista = new Date(dt.getFullYear(), dt.getMonth(), 1);
        desenhar();
        if (onChange) onChange(input.value);
    };
    box.addEventListener('click', (e) => {
        const at = e.target.closest('[data-dp-atalho]');
        if (at) { escolher(ATALHOS.find((x) => x.k === at.dataset.dpAtalho).data()); return; }
        const dia = e.target.closest('[data-dp-dia]');
        if (dia && !dia.disabled) { escolher(deIso(dia.dataset.dpDia)); return; }
        const nav = e.target.closest('[data-dp-mes]');
        if (nav && !nav.disabled) { vista = new Date(vista.getFullYear(), vista.getMonth() + Number(nav.dataset.dpMes), 1); desenhar(); }
    });
    desenhar();
}
