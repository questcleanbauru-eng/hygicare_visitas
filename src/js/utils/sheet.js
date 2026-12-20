// Menus "⋯" viram gaveta de baixo no celular.
//
// Todos os menus "⋯" do app (cartões de Visitas, detalhes, Agenda,
// Contratos, Lembretes...) usam o mesmo par .visit-agenda-menu + .is-open,
// cada tela com o próprio código de abrir/fechar. Em vez de mexer em cada
// tela, este módulo observa quando algum menu abre: no celular põe um fundo
// escurecido + botão "Cancelar" por baixo, e o CSS (components.css,
// "Gaveta de baixo") desenha o menu preso na parte de baixo da tela. No
// computador nada muda (continua o menu suspenso de sempre).

const MOBILE = '(max-width: 720px)';
let backdrop = null;

function menusAbertos() {
    return Array.from(document.querySelectorAll('.visit-agenda-menu.is-open'));
}

export function fecharMenusAbertos() {
    menusAbertos().forEach((m) => {
        m.classList.remove('is-open');
        m.previousElementSibling?.setAttribute('aria-expanded', 'false');
    });
}

function garantirFundo() {
    if (backdrop && backdrop.isConnected) return backdrop;
    backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    backdrop.innerHTML = '<button type="button" class="sheet-cancelar">Cancelar</button>';
    // pointerdown + click: fecha no toque, sem deixar o toque "vazar" pro
    // que está por baixo do fundo.
    backdrop.addEventListener('click', (e) => { e.stopPropagation(); fecharMenusAbertos(); });
    // Dentro do #app (que é position:fixed e forma a própria "camada"):
    // fora dele o fundo ficaria por cima de qualquer menu lá dentro.
    (document.getElementById('app') || document.body).appendChild(backdrop);
    return backdrop;
}

function sincronizar() {
    const aberto = window.matchMedia(MOBILE).matches && menusAbertos().length > 0;
    document.documentElement.classList.toggle('sheet-open', aberto);
    if (aberto) garantirFundo().classList.add('is-on');
    else backdrop?.classList.remove('is-on');
}

export function initBottomSheets() {
    if (window.__sheetsOn) return;
    window.__sheetsOn = true;
    let agendado = false;
    const obs = new MutationObserver((muts) => {
        if (agendado) return;
        if (!muts.some((m) => m.target.classList && m.target.classList.contains('visit-agenda-menu')) && !document.documentElement.classList.contains('sheet-open')) return;
        agendado = true;
        requestAnimationFrame(() => { agendado = false; sincronizar(); });
    });
    obs.observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true, childList: true });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menusAbertos().length) fecharMenusAbertos(); });
    window.addEventListener('popstate', () => { if (menusAbertos().length) fecharMenusAbertos(); });
}
