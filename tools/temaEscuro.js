// Modo escuro gerado na hora do build.
//
// O CSS do app tem centenas de cores escritas direto (#fff, #f1f5f9,
// #92400e...), não só variáveis. Em vez de manter um segundo arquivo de
// tema na mão (que ficaria desatualizado a cada mudança), o build passa
// cada arquivo de src/css por aqui: logo depois de cada regra que tem cor,
// entra uma cópia dela valendo só com <html data-tema="escuro">, com as
// cores convertidas (fundo claro → escuro, texto escuro → claro, botões
// coloridos ficam como estão).
//
// A cópia usa :where(...) no prefixo, então tem exatamente a mesma
// "força" (especificidade) da regra original e vem logo depois dela —
// a ordem de quem vence quem no CSS continua igual à do tema claro.
// As variáveis (--bg, --surface, --text...) são trocadas à mão em
// base.css (bloco html[data-tema="escuro"]), não aqui.

const PREFIXO = ':where(html[data-tema="escuro"])';

const PROPS = new Map([
    ['color', 'texto'], ['fill', 'texto'], ['stroke', 'texto'], ['caret-color', 'texto'],
    ['text-decoration-color', 'texto'], ['-webkit-text-fill-color', 'texto'],
    ['background', 'fundo'], ['background-color', 'fundo'], ['background-image', 'fundo'],
    ['border', 'borda'], ['border-color', 'borda'], ['border-top', 'borda'], ['border-right', 'borda'],
    ['border-bottom', 'borda'], ['border-left', 'borda'], ['border-top-color', 'borda'],
    ['border-right-color', 'borda'], ['border-bottom-color', 'borda'], ['border-left-color', 'borda'],
    ['border-inline-start', 'borda'], ['border-inline-end', 'borda'], ['border-block-start', 'borda'], ['border-block-end', 'borda'],
    ['outline', 'borda'], ['outline-color', 'borda'], ['column-rule', 'borda'], ['column-rule-color', 'borda'],
    ['box-shadow', 'sombra']
]);

// ── cores ────────────────────────────────────────────────────────────────
function hexParaRgb(h) {
    h = h.slice(1);
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}
function rgbParaHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b); const min = Math.min(r, g, b);
    let h = 0; let s = 0; const l = (max + min) / 2;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
    }
    return [h, s, l];
}
function hslParaRgb(h, s, l) {
    if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s; const p = 2 * l - q;
    const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
    return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
// Azul-ardósia de fundo (o mesmo tom de --surface escuro) pros cinzas.
const H_NEUTRO = 0.61;

function converter([r, g, b, a], papel) {
    let [h, s, l] = rgbParaHsl(r, g, b);
    const neutro = s < 0.22;
    if (neutro) { h = H_NEUTRO; s = Math.min(s, 0.25); }
    if (papel === 'texto') {
        if (l >= 0.78) return null;                       // texto branco: está sobre fundo colorido
        if (neutro) l = clamp(0.93 - l * 0.6, 0.5, 0.9);  // preto→quase branco, cinza→cinza claro
        else l = Math.max(l, 0.7);                        // cor forte escura → mesma cor clara
    } else if (papel === 'fundo') {
        if (a < 1 && l < 0.25) return null;               // véus/sombras pretos ficam
        if (l >= 0.8) { l = 0.11 + (1 - l) * 0.9; if (!neutro) { s = Math.min(s, 0.55); l += 0.05; } }
        else if (neutro && l > 0.35) l = clamp(1.05 - l, 0.2, 0.42);
        else if (neutro) l = 0.24 + l * 0.35;            // botão preto → ardósia (texto branco continua legível)
        else return null;                                 // botão colorido: fica
    } else if (papel === 'borda') {
        if (l >= 0.75) { l = 0.17 + (1 - l) * 0.6; if (!neutro) { s = Math.min(s, 0.5); l += 0.08; } }
        else if (neutro && l < 0.35) l = 0.32;
        else if (neutro) l = clamp(1 - l, 0.25, 0.45);
        else return null;
    } else if (papel === 'sombra') {
        if (l >= 0.8) { l = 0.1; } else return null;      // brilho branco vira sombra escura
    }
    const [nr, ng, nb] = hslParaRgb(h, s, l);
    return a < 1 ? `rgba(${nr}, ${ng}, ${nb}, ${+a.toFixed(3)})` : `#${[nr, ng, nb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

const RE_COR = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/g;
function lerCor(tok) {
    if (tok[0] === '#') return [3, 4, 6, 8].includes(tok.length - 1) ? hexParaRgb(tok) : null;
    if (tok === 'white') return [255, 255, 255, 1];
    if (tok === 'black') return [0, 0, 0, 1];
    const nums = tok.slice(tok.indexOf('(') + 1, -1).split(/[\s,/]+/).filter(Boolean);
    if (nums.length < 3 || nums.some((x) => /var|calc/.test(x))) return null;
    const v = nums.slice(0, 3).map((x) => x.endsWith('%') ? parseFloat(x) * 2.55 : parseFloat(x));
    let a = nums[3] !== undefined ? (nums[3].endsWith('%') ? parseFloat(nums[3]) / 100 : parseFloat(nums[3])) : 1;
    if (v.some(isNaN) || isNaN(a)) return null;
    return [...v, a];
}

// Troca as cores do valor (fora de url(...)). Devolve null se nada mudou.
function converterValor(valor, papel) {
    let mudou = false;
    const partes = valor.split(/(url\([^)]*\))/);
    const out = partes.map((p) => {
        if (p.startsWith('url(')) return p;
        return p.replace(RE_COR, (tok) => {
            const c = lerCor(tok);
            if (!c) return tok;
            const novo = converter(c, papel);
            if (!novo) return tok;
            mudou = true;
            return novo;
        });
    }).join('');
    return mudou ? out : null;
}

// ── leitor de CSS (o suficiente pro CSS deste projeto) ──────────────────
function semComentarios(css) {
    let out = ''; let i = 0; let str = null;
    while (i < css.length) {
        const c = css[i];
        if (str) { out += c; if (c === '\\') { out += css[i + 1] || ''; i += 2; continue; } if (c === str) str = null; i++; continue; }
        if (c === '"' || c === "'") { str = c; out += c; i++; continue; }
        if (c === '/' && css[i + 1] === '*') { const f = css.indexOf('*/', i + 2); i = f < 0 ? css.length : f + 2; continue; }
        out += c; i++;
    }
    return out;
}

// Lê a partir de i até a "}" que fecha o bloco atual. Devolve [nós, fim].
function lerBloco(css, i) {
    const nos = []; let buf = ''; let str = null; let par = 0;
    while (i < css.length) {
        const c = css[i];
        if (str) { buf += c; if (c === '\\') { buf += css[i + 1] || ''; i += 2; continue; } if (c === str) str = null; i++; continue; }
        if (c === '"' || c === "'") { str = c; buf += c; i++; continue; }
        if (c === '(') par++;
        if (c === ')') par--;
        if (c === ';' && par === 0) { if (buf.trim()) nos.push({ tipo: 'solto', texto: buf.trim() }); buf = ''; i++; continue; }
        if (c === '{' && par === 0) {
            const prel = buf.trim(); buf = '';
            if (/^@(media|supports|layer|container|document)/i.test(prel)) {
                const [filhos, fim] = lerBloco(css, i + 1);
                nos.push({ tipo: 'grupo', prel, filhos }); i = fim + 1; continue;
            }
            // regra comum (ou @font-face / @keyframes / @page): corpo cru
            let prof = 1; let j = i + 1; let s2 = null;
            while (j < css.length && prof > 0) {
                const d = css[j];
                if (s2) { if (d === '\\') { j += 2; continue; } if (d === s2) s2 = null; j++; continue; }
                if (d === '"' || d === "'") s2 = d;
                else if (d === '{') prof++;
                else if (d === '}') prof--;
                j++;
            }
            nos.push({ tipo: 'regra', sel: prel, corpo: css.slice(i + 1, j - 1) });
            i = j; continue;
        }
        if (c === '}' && par === 0) { if (buf.trim()) nos.push({ tipo: 'solto', texto: buf.trim() }); return [nos, i]; }
        buf += c; i++;
    }
    if (buf.trim()) nos.push({ tipo: 'solto', texto: buf.trim() });
    return [nos, i];
}

function dividirDecl(corpo) {
    const out = []; let buf = ''; let par = 0; let str = null;
    for (let i = 0; i < corpo.length; i++) {
        const c = corpo[i];
        if (str) { buf += c; if (c === str) str = null; continue; }
        if (c === '"' || c === "'") { str = c; buf += c; continue; }
        if (c === '(') par++;
        if (c === ')') par--;
        if (c === ';' && par === 0) { out.push(buf); buf = ''; continue; }
        buf += c;
    }
    if (buf.trim()) out.push(buf);
    return out.map((d) => d.trim()).filter(Boolean);
}

function dividirSeletores(sel) {
    const out = []; let buf = ''; let par = 0; let br = 0;
    for (const c of sel) {
        if (c === '(') par++; if (c === ')') par--;
        if (c === '[') br++; if (c === ']') br--;
        if (c === ',' && par === 0 && br === 0) { out.push(buf.trim()); buf = ''; continue; }
        buf += c;
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
}

function prefixar(sel) {
    const partes = dividirSeletores(sel).map((s) => {
        if (/^:root\b/.test(s)) return null;
        if (/^html\b/.test(s)) return s.replace(/^html/, 'html:where([data-tema="escuro"])');
        return `${PREFIXO} ${s}`;
    }).filter(Boolean);
    return partes.length ? partes.join(',\n') : null;
}

// Botões "pretos" feitos com a cor do texto (background: var(--text)):
// no escuro a variável vira quase branco, então ficariam botões claros com
// texto branco. Viram ardósia, e o texto que usava a cor do fundo da
// página (var(--surface)/var(--bg)) passa a ser branco.
const RE_VAR_TINTA = /var\(--(?:text|ink)\)/g;

function regraEscura(no) {
    if (no.sel.startsWith('@')) return '';
    const decls = dividirDecl(no.corpo);
    const novas = [];
    let botaoTinta = false;
    for (const d of decls) {
        const k = d.indexOf(':'); if (k < 0) continue;
        const prop = d.slice(0, k).trim().toLowerCase();
        const papel = PROPS.get(prop); if (!papel) continue;
        let valor = d.slice(k + 1);
        let trocouVar = false;
        if ((papel === 'fundo' || papel === 'borda') && RE_VAR_TINTA.test(valor)) {
            valor = valor.replace(RE_VAR_TINTA, papel === 'fundo' ? '#334155' : '#475569');
            trocouVar = true;
            if (papel === 'fundo') botaoTinta = true;
        }
        RE_VAR_TINTA.lastIndex = 0;
        const v = converterValor(valor, papel);
        if (v) novas.push(`${prop}:${v}`);
        else if (trocouVar) novas.push(`${prop}:${valor}`);
    }
    if (botaoTinta) {
        const cor = decls.find((d) => /^color\s*:/i.test(d));
        if (cor && /var\(--(?:surface|bg)\)/.test(cor)) novas.push(`color:#fff${/!important/.test(cor) ? ' !important' : ''}`);
    }
    if (!novas.length) return '';
    const sel = prefixar(no.sel);
    return sel ? `${sel}{${novas.join(';')}}` : '';
}

function emitir(nos) {
    return nos.map((n) => {
        if (n.tipo === 'solto') return `${n.texto};`;
        if (n.tipo === 'grupo') return `${n.prel}{${emitir(n.filhos)}}`;
        return `${n.sel}{${n.corpo}}${regraEscura(n)}`;
    }).join('\n');
}

export function comTemaEscuro(css) {
    const [nos] = lerBloco(semComentarios(css), 0);
    return emitir(nos);
}
