// Gera um PDF de verdade no navegador, sem nenhuma biblioteca — mesmo
// espírito do xlsxWriter.js. Só o que o Relatório precisa: texto
// (Helvetica / Helvetica-Bold, fontes padrão do PDF, sem embutir nada),
// retângulos preenchidos e linhas, em páginas A4. Existe porque no iPhone
// (principalmente com o app instalado na tela inicial) window.print() não
// abre janela nenhuma — com um arquivo .pdf pronto dá pra compartilhar/
// salvar pelo menu do próprio iOS.
//
// Coordenadas em pontos (1/72"), origem no canto SUPERIOR esquerdo (o PDF
// usa inferior esquerdo — a conversão é feita aqui dentro).

const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

// Windows-1252 (WinAnsiEncoding) — cobre acentos do português e os
// travessões/aspas tipográficos; o resto (emoji etc.) é descartado.
const CP1252_EXTRA = { '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8A, '‹': 0x8B, 'Œ': 0x8C, 'Ž': 0x8E, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9A, '›': 0x9B, 'œ': 0x9C, 'ž': 0x9E, 'Ÿ': 0x9F };
function paraCp1252(str) {
    let out = '';
    for (const ch of String(str == null ? '' : str)) {
        const c = ch.codePointAt(0);
        if (c >= 0x20 && c < 0x7F) out += ch;
        else if (c >= 0xA0 && c <= 0xFF) out += ch;
        else if (CP1252_EXTRA[ch]) out += String.fromCharCode(CP1252_EXTRA[ch]);
        else if (c === 0x09) out += ' ';
    }
    return out.replace(/\s+/g, ' ');
}

function larguraChar(code, bold) {
    const tab = bold ? W_BOLD : W_REG;
    if (code >= 32 && code <= 126) return tab[code - 32];
    // Acentuadas: largura da letra base (é ≈ e) — boa o bastante pra medir.
    const base = String.fromCharCode(code).normalize('NFD').charCodeAt(0);
    if (base >= 32 && base <= 126) return tab[base - 32];
    if (code === 0x96) return 556;
    if (code === 0x97) return 1000;
    if (code === 0x85) return 1000;
    return 556;
}

export function larguraTexto(str, size, bold) {
    const s = paraCp1252(str);
    let w = 0;
    for (let i = 0; i < s.length; i++) w += larguraChar(s.charCodeAt(i), bold);
    return w * size / 1000;
}

function escapar(s) { return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)'); }
function cor(hex) {
    const h = String(hex || '#000000').replace('#', '');
    const n = (i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3);
    return `${n(0)} ${n(2)} ${n(4)}`;
}
function num(v) { return (Math.round(v * 100) / 100).toString(); }

export class PdfDoc {
    constructor() {
        this.W = 595.28; this.H = 841.89;
        this.paginas = [];
        this.novaPagina();
    }
    novaPagina() { this.atual = []; this.paginas.push(this.atual); }

    // Corta com "…" se passar de maxW.
    caber(str, maxW, size, bold) {
        let s = paraCp1252(str);
        if (!maxW || larguraTexto(s, size, bold) <= maxW) return s;
        while (s.length && larguraTexto(s + '…', size, bold) > maxW) s = s.slice(0, -1);
        return s.trimEnd() + '…';
    }
    // Quebra em linhas que cabem em maxW.
    quebrar(str, maxW, size, bold) {
        const palavras = paraCp1252(str).split(' ');
        const linhas = [];
        let linha = '';
        palavras.forEach((p) => {
            const tent = linha ? linha + ' ' + p : p;
            if (larguraTexto(tent, size, bold) <= maxW || !linha) linha = tent;
            else { linhas.push(linha); linha = p; }
        });
        if (linha) linhas.push(linha);
        return linhas.map((l) => this.caber(l, maxW, size, bold));
    }
    // y = linha de base do texto (a partir do topo). align: left|right|center.
    texto(x, y, str, { size = 10, bold = false, color = '#0f172a', align = 'left', maxW = 0 } = {}) {
        const s = this.caber(str, maxW, size, bold);
        if (!s) return;
        let xx = x;
        const w = larguraTexto(s, size, bold);
        if (align === 'right') xx = x - w;
        else if (align === 'center') xx = x - w / 2;
        this.atual.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${cor(color)} rg ${num(xx)} ${num(this.H - y)} Td (${escapar(s)}) Tj ET`);
    }
    retangulo(x, y, w, h, { fill = '#e2e8f0', stroke = null, lineWidth = 0.6 } = {}) {
        const yy = this.H - y - h;
        if (fill && stroke) this.atual.push(`${cor(fill)} rg ${cor(stroke)} RG ${lineWidth} w ${num(x)} ${num(yy)} ${num(w)} ${num(h)} re B`);
        else if (fill) this.atual.push(`${cor(fill)} rg ${num(x)} ${num(yy)} ${num(w)} ${num(h)} re f`);
        else if (stroke) this.atual.push(`${cor(stroke)} RG ${lineWidth} w ${num(x)} ${num(yy)} ${num(w)} ${num(h)} re S`);
    }
    linha(x1, y1, x2, y2, { color = '#e2e8f0', width = 0.6, dash = null } = {}) {
        this.atual.push(`${cor(color)} RG ${width} w ${dash ? `[${dash.join(' ')}] 0 d` : '[] 0 d'} ${num(x1)} ${num(this.H - y1)} m ${num(x2)} ${num(this.H - y2)} l S`);
    }

    bytes() {
        const objs = [];
        const add = (s) => { objs.push(s); return objs.length; };
        const catalogo = add(null);
        const paginasObj = add(null);
        const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
        const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
        const kids = [];
        this.paginas.forEach((ops) => {
            const conteudo = ops.join('\n');
            const c = add(`<< /Length ${conteudo.length} >>\nstream\n${conteudo}\nendstream`);
            kids.push(add(`<< /Type /Page /Parent ${paginasObj} 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
        });
        objs[catalogo - 1] = `<< /Type /Catalog /Pages ${paginasObj} 0 R >>`;
        objs[paginasObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
        let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
        const offsets = [];
        objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
        const xref = out.length;
        out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`;
        out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogo} 0 R >>\nstartxref\n${xref}\n%%EOF`;
        const bytes = new Uint8Array(out.length);
        for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xFF;
        return bytes;
    }
}

// Entrega o arquivo: no iPhone/iPad pelo menu de compartilhar do iOS
// (Salvar em Arquivos, WhatsApp, Imprimir…) — download direto lá não
// funciona com o app instalado; no resto, download normal.
export function entregarPdf(bytes, nome, titulo) {
    const file = new File([bytes], nome, { type: 'application/pdf' });
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (ios && navigator.canShare && navigator.canShare({ files: [file] })) {
        return navigator.share({ files: [file], title: titulo }).then(() => 'compartilhado').catch((e) => (e && e.name === 'AbortError' ? 'cancelado' : baixar()));
    }
    return Promise.resolve(baixar());
    function baixar() {
        const url = URL.createObjectURL(file);
        const a = document.createElement('a');
        a.href = url; a.download = nome;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        return 'baixado';
    }
}
