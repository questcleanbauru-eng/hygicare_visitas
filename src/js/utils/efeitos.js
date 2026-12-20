// Efeitos visuais do app (comemorações, feedback e navegação).
//
// Tudo aqui é só visual: nenhum efeito muda dado, salva nada ou troca de
// tela sozinho. Quem chama faz o trabalho de verdade e depois pede o
// efeito. Os elementos criados ficam por cima (pointer-events: none) e se
// removem sozinhos — o app continua clicável enquanto eles rodam.

import { state } from '../app.js';
import { escapeHtml } from './format.js';

const GOTA_D = 'M16 3C16 3 6 15 6 22C6 27.5 10.6 31 16 31C21.4 31 26 27.5 26 22C26 15 16 3 16 3Z';
const remover = (el, ms) => setTimeout(() => el.remove(), ms);

// ── 1. Ganhamos ─────────────────────────────────────────────────────────
// Confetes e gotinhas caindo + cartão "Ganhamos!" com o cliente.
export function comemorarGanhamos(cliente = '', titulo = 'Ganhamos!') {
    const ov = document.createElement('div');
    ov.className = 'ef-camada';
    ov.setAttribute('aria-hidden', 'true');
    const cores = ['#3c96d6', '#8fd0f2', '#22c55e', '#1d6fa8', '#facc15', '#ffffff'];
    let h = '';
    for (let k = 0; k < 46; k++) {
        const x = Math.random() * 100;
        const dx = Math.round(Math.random() * 120 - 60);
        const r = Math.round(Math.random() * 720 - 360);
        h += `<span class="ef-confete${k % 3 === 0 ? ' is-gota' : ''}" style="left:${x.toFixed(1)}%;background:${cores[k % cores.length]};--dx:${dx}px;--r:${r}deg;animation-delay:${(Math.random() * 0.35).toFixed(2)}s"></span>`;
    }
    h += `<div class="ef-ganhou"><div class="ef-ganhou-e">🎉</div><h3>${escapeHtml(titulo)}</h3>${cliente ? `<p>${escapeHtml(cliente)}</p>` : ''}</div>`;
    ov.innerHTML = h;
    document.body.appendChild(ov);
    remover(ov, 2500);
}

// ── 2. Visita registrada ────────────────────────────────────────────────
export function efeitoVisitaRegistrada(cliente = '') {
    const ov = document.createElement('div');
    ov.className = 'ef-camada';
    ov.setAttribute('aria-hidden', 'true');
    const agora = new Date();
    const hora = `${String(agora.getHours()).padStart(2, '0')}:${String(agora.getMinutes()).padStart(2, '0')}`;
    ov.innerHTML = `<div class="ef-ok">
        <div class="ef-ok-gota"><span class="ef-ok-anel"></span>
            <svg width="84" height="84" viewBox="0 0 32 32"><path class="ef-ok-forma" d="${GOTA_D}" fill="#22c55e"/><path class="ef-ok-check" d="M11 21.5l3.4 3.4L21.5 18" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <b>Visita registrada!</b>
        <span>${escapeHtml([cliente, `hoje ${hora}`].filter(Boolean).join(' · '))}</span>
    </div>`;
    document.body.appendChild(ov);
    remover(ov, 1900);
    state._visitaRecemRegistrada = Date.now();
}

// ── 10. Dia completo ────────────────────────────────────────────────────
export function efeitoDiaCompleto(qtd) {
    const ov = document.createElement('div');
    ov.className = 'ef-camada';
    ov.setAttribute('aria-hidden', 'true');
    const brilhos = [[20, 30, 0.3], [75, 25, 0.45], [30, 62, 0.6], [70, 58, 0.75], [50, 20, 0.5]]
        .map(([x, y, d]) => `<span class="ef-brilho" style="left:${x}%;top:${y}%;animation-delay:${d}s">✦</span>`).join('');
    ov.innerHTML = `<div class="ef-dia"><span class="ef-dia-onda"></span>
        <div class="ef-dia-cartao"><div class="ef-dia-e">✨</div><h3>Dia completo!</h3>
        <p>${qtd > 1 ? `Todos os ${qtd} retornos de hoje concluídos` : 'Todos os retornos de hoje concluídos'}</p></div>${brilhos}</div>`;
    document.body.appendChild(ov);
    remover(ov, 2300);
}

// ── 12. Campo com erro treme ────────────────────────────────────────────
export function tremer(el) {
    if (!el) return;
    el.classList.remove('ef-treme');
    void el.offsetWidth;
    el.classList.add('ef-treme');
    setTimeout(() => el.classList.remove('ef-treme'), 500);
}

// ── 15. Item novo com brilho ────────────────────────────────────────────
// Marca o seletor do item recém-criado; quando ele aparecer numa lista
// (agora ou nos próximos segundos, depois de navegar), ganha o brilho.
let _destaque = null;
export function destacarQuandoAparecer(seletor) {
    _destaque = { seletor, ate: Date.now() + 15000 };
    aplicarDestaque();
}
function aplicarDestaque() {
    if (!_destaque) return;
    if (Date.now() > _destaque.ate) { _destaque = null; return; }
    const el = document.querySelector(_destaque.seletor);
    if (!el) return;
    _destaque = null;
    el.classList.add('ef-novo');
    setTimeout(() => el.classList.remove('ef-novo'), 2200);
    try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { /* nada */ }
}

// ── 4. Números contando ─────────────────────────────────────────────────
// Sobe do último valor mostrado (ou de 0 na primeira vez) até o atual.
const _ultimoNumero = new Map();
export function contarNumeros(root, seletor = '.seudia-tile-stat strong') {
    (root || document).querySelectorAll(seletor).forEach((el, i) => {
        const alvo = parseInt(String(el.textContent).replace(/\D/g, ''), 10);
        if (Number.isNaN(alvo)) return;
        const chave = (el.closest('[id]')?.id || '') + '#' + i;
        const de = _ultimoNumero.has(chave) ? _ultimoNumero.get(chave) : 0;
        _ultimoNumero.set(chave, alvo);
        if (de === alvo) return;
        const ini = performance.now();
        const dur = 650;
        const passo = (t) => {
            const p = Math.min(1, (t - ini) / dur);
            const e = 1 - Math.pow(1 - p, 3);
            el.textContent = String(Math.round(de + (alvo - de) * e));
            if (p < 1) requestAnimationFrame(passo);
            else if (de > 0 && alvo > de) { el.classList.add('ef-pulo'); setTimeout(() => el.classList.remove('ef-pulo'), 600); }
        };
        el.textContent = String(de);
        requestAnimationFrame(passo);
    });
}

// ── 14. Sino balança ────────────────────────────────────────────────────
export function balancarSino() {
    const b = document.getElementById('header-notif');
    if (!b) return;
    b.classList.remove('ef-sino');
    void b.offsetWidth;
    b.classList.add('ef-sino');
    setTimeout(() => b.classList.remove('ef-sino'), 1200);
}

// ── 5. Ondinha ao tocar ─────────────────────────────────────────────────
// Desenhada numa camada por cima do elemento (sem mexer no estilo dele —
// pôr overflow:hidden nos cartões cortaria os menus "⋯" que abrem de
// dentro deles).
const ALVOS_ONDINHA = 'button, .seudia-tile, .acessar-tile, .visit-card, .proposal-card, .funil-card, [data-agendamento-id].card, .nav-btn, .gs-result-item';
function luminancia(cor) {
    const m = /rgba?\(([^)]+)\)/.exec(cor || '');
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(',').map((x) => parseFloat(x));
    if (a < 0.3) return null;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}
function ondinha(e) {
    if (e.button !== undefined && e.button !== 0) return;
    const alvo = e.target.closest && e.target.closest(ALVOS_ONDINHA);
    if (!alvo || alvo.disabled || alvo.closest('.pin-boxes, .dp, .login-abertura')) return;
    const r = alvo.getBoundingClientRect();
    if (r.width < 24 || r.height < 20 || r.width > window.innerWidth * 1.05) return;
    const cs = getComputedStyle(alvo);
    let lum = luminancia(cs.backgroundColor);
    if (lum === null) { const pai = alvo.parentElement && luminancia(getComputedStyle(alvo.parentElement).backgroundColor); lum = pai === null || pai === undefined ? 1 : pai; }
    const camada = document.createElement('span');
    camada.className = 'ef-ondinha-camada';
    camada.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border-radius:${cs.borderRadius}`;
    const tam = Math.max(r.width, r.height) * 2.2;
    const x = (e.clientX ?? r.left + r.width / 2) - r.left;
    const y = (e.clientY ?? r.top + r.height / 2) - r.top;
    camada.innerHTML = `<span class="ef-ondinha${lum < 0.55 ? ' is-clara' : ''}" style="width:${tam}px;height:${tam}px;left:${x - tam / 2}px;top:${y - tam / 2}px"></span>`;
    document.body.appendChild(camada);
    remover(camada, 650);
}

// ── 6. Puxar pra atualizar (gota) ───────────────────────────────────────
// No topo de uma lista, puxar pra baixo mostra uma gota enchendo; soltar
// com ela cheia dispara o mesmo "Atualizar" do botão do cabeçalho.
function ligarPuxar() {
    // #main-content é trocado ao sair/entrar (renderLoginPage) — os ouvintes
    // ficam no document e procuram o atual a cada gesto.
    const mainAtual = () => document.getElementById('main-content');
    const gota = document.createElement('div');
    gota.className = 'ef-puxar';
    gota.setAttribute('aria-hidden', 'true');
    gota.innerHTML = `<svg width="40" height="48" viewBox="0 0 32 38"><defs><clipPath id="ef-puxar-recorte"><path d="${GOTA_D}"/></clipPath></defs>
        <path d="${GOTA_D}" fill="#eff6ff" stroke="#3c96d6" stroke-width="1.5"/>
        <g clip-path="url(#ef-puxar-recorte)"><rect class="ef-puxar-nivel" x="0" y="31" width="32" height="30" fill="#3c96d6"/></g></svg>`;
    document.body.appendChild(gota);
    const LIMITE = 80;
    let y0 = null; let puxou = 0; let ativo = false;
    let main = null;
    const pode = () => state.currentUser && !['login', 'forgot-password'].includes(state.currentPage)
        && main && main.scrollTop <= 0 && !document.querySelector('.modal-overlay, .global-search-modal, html.sheet-open, .login-abertura, .entrada-ondas');
    document.addEventListener('touchstart', (e) => {
        main = mainAtual();
        if (!main || !main.contains(e.target) || e.target.closest('.card[data-agendamento-id]') || e.touches.length !== 1 || !pode()) { y0 = null; return; }
        y0 = e.touches[0].clientY; puxou = 0; ativo = false;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
        if (y0 === null || !main) return;
        const dy = e.touches[0].clientY - y0;
        if (dy <= 0 || main.scrollTop > 0) { if (ativo) soltar(false); return; }
        ativo = true;
        puxou = Math.min(dy * 0.5, LIMITE + 30);
        const p = Math.min(1, puxou / LIMITE);
        gota.classList.add('is-visivel');
        gota.style.transform = `translateY(${puxou * 0.25}px) scale(${0.6 + 0.4 * p})`;
        gota.style.opacity = String(Math.min(1, p * 1.4));
        gota.querySelector('.ef-puxar-nivel').setAttribute('y', String(31 - 26 * p));
        main.style.transform = `translateY(${puxou * 0.45}px)`;
    }, { passive: true });
    const soltar = (atualizar) => {
        y0 = null; ativo = false;
        if (!main) return;
        main.style.transition = 'transform 0.3s ease';
        main.style.transform = '';
        setTimeout(() => { main.style.transition = ''; }, 320);
        if (atualizar) {
            gota.classList.add('is-pingando');
            setTimeout(() => document.getElementById('header-refresh-btn')?.click(), 120);
        }
        setTimeout(() => { gota.classList.remove('is-visivel', 'is-pingando'); gota.style.transform = ''; gota.style.opacity = ''; }, atualizar ? 650 : 0);
    };
    document.addEventListener('touchend', () => { if (ativo) soltar(puxou >= LIMITE); else y0 = null; });
    document.addEventListener('touchcancel', () => { if (ativo) soltar(false); });
}

// ── 8. Deslizar retorno da Agenda ───────────────────────────────────────
// Direita = mesmo botão "✅ Concluído" do cartão; esquerda = "📅 Mudar
// data". O gesto só aperta o botão que já existe (mesmo fluxo, mesmas
// perguntas) e precisa passar de ~40% da largura — um toque ou rolagem
// normal não dispara nada.
function ligarDeslizar() {
    let card = null; let x0 = 0; let y0 = 0; let dx = 0; let travado = null; let fundo = null;
    const reset = () => {
        if (card) { card.style.transition = 'transform 0.25s ease'; card.style.transform = ''; const c = card; setTimeout(() => { c.style.transition = ''; c.classList.remove('ef-deslizando'); }, 260); }
        if (fundo) { const f = fundo; setTimeout(() => f.remove(), 260); }
        card = null; fundo = null; travado = null; dx = 0;
    };
    document.addEventListener('touchstart', (e) => {
        const c = e.target.closest && e.target.closest('.card[data-agendamento-id]');
        if (!c || !c.querySelector('[data-ag-done]') || e.target.closest('button, input, a, .visit-agenda-menu')) return;
        card = c; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; travado = null;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
        if (!card) return;
        const mx = e.touches[0].clientX - x0; const my = e.touches[0].clientY - y0;
        if (travado === null && (Math.abs(mx) > 8 || Math.abs(my) > 8)) travado = Math.abs(mx) > Math.abs(my) * 1.3 ? 'x' : 'y';
        if (travado !== 'x') { if (travado === 'y') { card = null; } return; }
        dx = mx;
        if (!fundo) {
            fundo = document.createElement('div');
            fundo.className = 'ef-deslize-fundo';
            card.parentNode.insertBefore(fundo, card);
            card.classList.add('ef-deslizando');
        }
        const r = card.getBoundingClientRect();
        fundo.style.cssText = `top:${card.offsetTop}px;left:${card.offsetLeft}px;width:${r.width}px;height:${r.height}px`;
        const pronto = Math.abs(dx) > r.width * 0.4;
        fundo.className = 'ef-deslize-fundo ' + (dx > 0 ? 'is-concluir' : 'is-reagendar') + (pronto ? ' is-pronto' : '');
        fundo.innerHTML = dx > 0 ? '<span>✓ Concluir</span>' : '<span>📅 Mudar data</span>';
        card.style.transform = `translateX(${dx}px)`;
    }, { passive: true });
    document.addEventListener('touchend', () => {
        if (!card || travado !== 'x') { card = null; return; }
        const c = card; const largura = c.getBoundingClientRect().width;
        if (Math.abs(dx) > largura * 0.4) {
            const botao = c.querySelector(dx > 0 ? '[data-ag-done]' : '[data-ag-edit-date]');
            reset();
            botao?.click();
        } else reset();
    });
}

// ── 16. Troca de tela deslizando ────────────────────────────────────────
// Abrir um detalhe/formulário: a tela nova entra pela direita. Voltar: entra
// pela esquerda. Telas do menu: só o fade de sempre.
export function direcaoDaTela(paginaNova, paginaAnterior, voltando) {
    const funda = (p) => /-(detail|edit|new)$/.test(p || '') || ['cliente-360', 'notificacoes'].includes(p);
    if (voltando) return funda(paginaAnterior) ? 'volta' : '';
    if (funda(paginaNova) && paginaNova !== paginaAnterior) return 'vai';
    return '';
}

// ── 17. Cabeçalho que encolhe ───────────────────────────────────────────
// Nas listas, ao rolar pra baixo o título grande sai de cena e uma barrinha
// fixa com o nome da tela aparece logo abaixo do cabeçalho do app.
function ligarCabecalho() {
    const barra = document.createElement('div');
    barra.className = 'ef-titulo-fixo';
    barra.setAttribute('aria-hidden', 'true');
    document.body.appendChild(barra);
    let ultimo = '';
    document.addEventListener('scroll', (e) => {
        const main = e.target;
        if (!main || main.id !== 'main-content') return;
        const titulo = main.querySelector('.page-header .page-header-title-group h2');
        const visivel = titulo && main.scrollTop > 90 && !/-(detail|edit|new)$/.test(state.currentPage || '') && state.currentPage !== 'dashboard';
        if (visivel) {
            const txt = titulo.textContent.trim();
            if (txt !== ultimo) { barra.textContent = txt; ultimo = txt; }
        }
        barra.classList.toggle('is-on', !!visivel);
    }, { passive: true, capture: true });
}

export function initEfeitos() {
    if (window.__efeitosOn) return;
    window.__efeitosOn = true;
    document.addEventListener('pointerdown', ondinha, { passive: true, capture: true });
    ligarPuxar();
    ligarDeslizar();
    ligarCabecalho();
    new MutationObserver(() => { if (_destaque) aplicarDestaque(); })
        .observe(document.body, { childList: true, subtree: true });
}

// ── 9. Sequência de dias ────────────────────────────────────────────────
// Dias úteis seguidos (seg–sex) com pelo menos uma visita da própria
// pessoa, terminando hoje (ou no último dia útil, se hoje ainda não teve
// visita — a sequência continua "viva" até o fim do dia). Só aparece a
// partir de 2 dias. Usa só as visitas que já estão carregadas no aparelho.
export function mostrarSequencia(root, visitas, user) {
    const alvo = root && root.querySelector('.seudia-grid');
    root?.querySelector('.ef-sequencia')?.remove();
    if (!alvo || !user) return;
    const eu = String(user.name || '').trim().toLowerCase();
    const dias = new Set();
    (visitas || []).forEach((v) => {
        if (String(v.vendedorGerente || '').trim().toLowerCase() !== eu) return;
        const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(v.dataVisita || ''));
        if (m) dias.add(`${m[3]}-${m[2]}-${m[1]}`);
    });
    const chave = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const d = new Date(); d.setHours(12, 0, 0, 0);
    const util = (x) => x.getDay() !== 0 && x.getDay() !== 6;
    const voltaUmDiaUtil = (x) => { do { x.setDate(x.getDate() - 1); } while (!util(x)); };
    if (!util(d) || !dias.has(chave(d))) voltaUmDiaUtil(d);
    let n = 0;
    while (dias.has(chave(d)) && n < 400) { n++; voltaUmDiaUtil(d); }
    if (n < 2) return;
    let anterior = 0;
    try { anterior = parseInt(localStorage.getItem('ef_sequencia') || '0', 10) || 0; localStorage.setItem('ef_sequencia', String(n)); } catch (e) { /* nada */ }
    const card = document.createElement('div');
    card.className = 'ef-sequencia' + (n > anterior ? ' is-subiu' : '');
    card.innerHTML = `<span class="ef-sequencia-fogo" aria-hidden="true">🔥</span><div><b>${n} dias seguidos</b><p>registrando visita · ${dias.has(chave(new Date())) ? 'continue amanhã!' : util(new Date()) ? 'registre hoje pra continuar' : 'continue no próximo dia útil'}</p></div>`;
    alvo.parentNode.insertBefore(card, alvo.nextSibling);
}
