// Gera um .xlsx de verdade, no navegador, sem nenhuma dependência — um
// .xlsx é só um .zip com XML dentro (OOXML). Escreve as entradas do zip
// "stored" (sem compressão), que é bem mais simples de montar na mão do
// que implementar DEFLATE, e o Excel abre igual.
//
// Uso: downloadXLSX(linhas, 'arquivo.xlsx', [{ key: 'campo', label: 'Coluna' }])

function crc32(bytes) {
    let table = crc32._table;
    if (!table) {
        table = crc32._table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) {
                c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            }
            table[n] = c >>> 0;
        }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
        crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function u16(v) { return new Uint8Array([v & 0xFF, (v >>> 8) & 0xFF]); }
function u32(v) { return new Uint8Array([v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]); }

function concatBytes(chunks) {
    let total = 0;
    chunks.forEach((c) => { total += c.length; });
    const out = new Uint8Array(total);
    let offset = 0;
    chunks.forEach((c) => { out.set(c, offset); offset += c.length; });
    return out;
}

// Zip mínimo: entradas "stored" (método 0) + diretório central + EOCD.
// Data/hora do DOS fixas (1980-01-01) — não faz diferença pro Excel.
function buildZip(files) {
    const DOS_TIME = 0;
    const DOS_DATE = 0x21;
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    files.forEach(({ name, content }) => {
        const nameBytes = enc.encode(name);
        const dataBytes = enc.encode(content);
        const crc = crc32(dataBytes);
        const size = dataBytes.length;

        const local = concatBytes([
            u32(0x04034b50), u16(20), u16(0), u16(0), u16(DOS_TIME), u16(DOS_DATE),
            u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0),
            nameBytes, dataBytes
        ]);
        localParts.push(local);

        centralParts.push(concatBytes([
            u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(DOS_TIME), u16(DOS_DATE),
            u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0), u16(0),
            u16(0), u16(0), u32(0), u32(offset),
            nameBytes
        ]));

        offset += local.length;
    });

    const centralDir = concatBytes(centralParts);
    const eocd = concatBytes([
        u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
        u32(centralDir.length), u32(offset), u16(0)
    ]);

    return concatBytes([...localParts, centralDir, eocd]);
}

function xmlEscape(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Excel conta dias a partir de 30/12/1899 (não 01/01/1900 — bug histórico
// do Lotus 1-2-3 que a Microsoft manteve de propósito, por compatibilidade).
const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);

// "dd/mm/aaaa" (formato usado em todo o app) -> nº de série do Excel, pra
// gravar como data de verdade (numérica, alinhada à direita, editável com
// +1 dia etc.) em vez de texto cru — senão o Excel nunca reconhece como
// data, não importa a formatação que o usuário tente aplicar depois.
function parseDisplayDateToSerial(value) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(value || '').trim());
    if (!m) { return null; }
    const ms = Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return isNaN(ms) ? null : Math.round((ms - EXCEL_EPOCH_UTC) / 86400000);
}

// Índice de coluna (0-based) → letra da coluna do Excel (0→A, 25→Z, 26→AA…).
function colLetter(n) {
    let s = '';
    n += 1;
    while (n > 0) {
        const rem = (n - 1) % 26;
        s = String.fromCharCode(65 + rem) + s;
        n = Math.floor((n - 1) / 26);
    }
    return s;
}

function buildSheetXml(headers, rows) {
    const cols = `<cols>${headers.map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="24" customWidth="1"/>`).join('')}</cols>`;
    // Célula de data: valor é { date: <nº de série> } (ver downloadXLSX) —
    // vira número de verdade com o estilo 1 (formato dd/mm/aaaa, registrado
    // em xl/styles.xml), não texto. Célula de moeda: { num: <número> },
    // estilo 2 (formato "R$ "#,##0.00) — mesma ideia, número de verdade
    // (soma/fórmula funcionam), só exibido como moeda. Tudo o mais continua
    // string crua/inline.
    const cell = (col, r, value) => {
        if (value && typeof value === 'object' && typeof value.date === 'number') {
            return `<c r="${colLetter(col)}${r}" s="1"><v>${value.date}</v></c>`;
        }
        if (value && typeof value === 'object' && typeof value.num === 'number') {
            return `<c r="${colLetter(col)}${r}" s="2"><v>${value.num}</v></c>`;
        }
        // Número simples (type:'number'), sem formato — ordena/soma como número.
        if (value && typeof value === 'object' && typeof value.int === 'number') {
            return `<c r="${colLetter(col)}${r}"><v>${value.int}</v></c>`;
        }
        return `<c r="${colLetter(col)}${r}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
    };
    const headerRow = `<row r="1">${headers.map((h, i) => cell(i, 1, h)).join('')}</row>`;
    const dataRows = rows.map((row, ri) => {
        const r = ri + 2;
        return `<row r="${r}">${headers.map((_, ci) => cell(ci, r, row[ci])).join('')}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `${cols}<sheetData>${headerRow}${dataRows}</sheetData></worksheet>`;
}

// Nome de aba do Excel: até 31 caracteres, sem : \ / ? * [ ].
function sanitizeSheetName(name) {
    const clean = String(name || 'Dados').replace(/[:\\/?*[\]]/g, ' ').trim();
    return (clean || 'Dados').slice(0, 31);
}

export function downloadXLSX(data, filename, columns, sheetName) {
    downloadXLSXMulti([{ data, columns, sheetName }], filename);
}

// Mesma coisa, com várias abas num arquivo só: [{ data, columns, sheetName }].
export function downloadXLSXMulti(abas, filename) {
    const prontas = abas.map((aba, idx) => {
        const columns = aba.columns;
        const headers = columns.map((c) => c.label);
        // Coluna marcada type:'date' (valor "dd/mm/aaaa") vira nº de série do
        // Excel ({date: n}, lido por buildSheetXml/cell) — célula numérica de
        // verdade com formato de data, em vez de texto cru. type:'currency'
        // (valor "1.234,56", "R$ 60", vazio...) vira número puro ({num: n}) —
        // sem isso o Excel não deixa somar a coluna, só concatenar texto. Se
        // não bater o formato esperado, cai pra texto normal igual antes.
        const rows = (aba.data || []).map((row) => columns.map((c) => {
            const raw = row[c.key] ?? '';
            if (c.type === 'date') {
                const serial = parseDisplayDateToSerial(raw);
                if (serial !== null) { return { date: serial }; }
            }
            if (c.type === 'currency') {
                // Número pronto usa direto; texto solto ("200,74", "R$ 1.500,00")
                // aplica o parser BR (ponto = milhar, vírgula = decimal).
                const n = typeof raw === 'number' ? raw
                    : (String(raw).trim() !== '' ? Number(String(raw).replace(/[R$\s]/g, '').replace(/\./g, '').replace(',', '.')) : NaN);
                if (!isNaN(n)) { return { num: n }; }
            }
            if (c.type === 'number' && typeof raw === 'number' && isFinite(raw)) {
                return { int: raw };
            }
            return raw;
        }));
        return { n: idx + 1, nome: sanitizeSheetName(aba.sheetName), xml: buildSheetXml(headers, rows) };
    });
    // Nomes de aba precisam ser únicos.
    const vistos = new Set();
    prontas.forEach((a) => { let nome = a.nome, k = 2; while (vistos.has(nome)) nome = (a.nome.slice(0, 28) + ' ' + k++); a.nome = nome; vistos.add(nome); });

    const files = [
        {
            name: '[Content_Types].xml',
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
                `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
                `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
                `<Default Extension="xml" ContentType="application/xml"/>` +
                `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
                `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
                prontas.map((a) => `<Override PartName="/xl/worksheets/sheet${a.n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
                `</Types>`
        },
        {
            name: '_rels/.rels',
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
                `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
                `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
                `</Relationships>`
        },
        {
            name: 'xl/workbook.xml',
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
                `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
                `<sheets>${prontas.map((a) => `<sheet name="${xmlEscape(a.nome)}" sheetId="${a.n}" r:id="rId${a.n}"/>`).join('')}</sheets>` +
                `</workbook>`
        },
        {
            name: 'xl/_rels/workbook.xml.rels',
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
                `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
                prontas.map((a) => `<Relationship Id="rId${a.n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${a.n}.xml"/>`).join('') +
                `<Relationship Id="rId${prontas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
                `</Relationships>`
        },
        {
            // numFmtId 164/165 = primeiros slots "custom" livres (0-163 são
            // reservados/built-in do Excel). cellXfs índice 1 (s="1") = data
            // dd/mm/aaaa; índice 2 (s="2") = moeda "R$ "#,##0.00.
            name: 'xl/styles.xml',
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
                `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
                `<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="&quot;R$ &quot;#,##0.00"/></numFmts>` +
                `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
                `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
                `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
                `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
                `<cellXfs count="3">` +
                `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
                `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
                `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
                `</cellXfs>` +
                `</styleSheet>`
        },
        ...prontas.map((a) => ({ name: `xl/worksheets/sheet${a.n}.xml`, content: a.xml }))
    ];

    const blob = new Blob([buildZip(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
