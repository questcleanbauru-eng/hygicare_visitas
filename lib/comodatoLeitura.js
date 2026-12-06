// Leitura automática do documento do comodato (recibo, NF-e/DANFE de
// remessa em comodato ou contrato) — recebe o TEXTO já extraído (OCR do
// Drive, ver drive.js:ocrTextoDrive) e tenta achar cliente, equipamentos,
// quantidades e data. Só funções puras, sem planilha/rede, pra dar pra
// testar com texto de exemplo. Nada aqui grava coisa nenhuma: o resultado
// volta pra tela do Kadu conferir e corrigir antes de enviar.

export function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function soDigitos(s) { return String(s || '').replace(/\D/g, ''); }

// Grafia errada que ficou gravada em registros antigos — corrigida só na
// exibição (o valor salvo continua igual, então nada antigo quebra).
const GRAFIAS = [[/\bdluidor\b/gi, 'Diluidor']];
export function nomeEquipamentoExibicao(nome) {
    let s = String(nome || '');
    GRAFIAS.forEach(([re, certo]) => { s = s.replace(re, (m) => (m[0] === m[0].toUpperCase() ? certo : certo.toLowerCase())); });
    return s;
}

// Nossas próprias empresas aparecem como EMITENTE na NF-e — nunca são o cliente.
const PROPRIAS = ['hygicare', 'quest clean', 'questclean'];

function contemFrase(textoNorm, fraseNorm) {
    if (!fraseNorm || fraseNorm.length < 4) return false;
    return (' ' + textoNorm + ' ').includes(' ' + fraseNorm + ' ');
}

// Palavras genéricas que não identificam ninguém sozinhas.
const GENERICAS = new Set(['ltda', 'me', 'epp', 'eireli', 'sa', 's a', 'cia', 'comercio', 'industria', 'de', 'da', 'do', 'dos', 'das', 'e', 'servicos', 'hospital', 'clinica', 'restaurante', 'hotel', 'mercado', 'supermercado']);

function nomeUtil(n) {
    const t = norm(n).split(' ').filter((w) => !GENERICAS.has(w));
    return t.join(' ').length >= 4;
}

// clientes: [{ nome, nomeFantasia, cnpj, cidade }]
export function acharCliente(texto, clientes) {
    const t = norm(texto);
    const cnpjsDoc = Array.from(new Set((String(texto).match(/\d{2}\.?\d{3}\.?\d{3}\s*\/?\s*\d{4}\s*-?\s*\d{2}/g) || []).map(soDigitos).filter((d) => d.length === 14)));
    const cpfsDoc = Array.from(new Set((String(texto).match(/\d{3}\.\d{3}\.\d{3}-\d{2}/g) || []).map(soDigitos)));

    // 1) CNPJ/CPF batendo com a base = certeza.
    const porDoc = clientes.filter((c) => {
        const d = soDigitos(c.cnpj);
        return d && (cnpjsDoc.includes(d) || cpfsDoc.includes(d));
    });
    const unicos = (arr) => Array.from(new Map(arr.map((c) => [norm(c.nome), c])).values());
    if (unicos(porDoc).length === 1) return { status: 'encontrado', por: 'cnpj', cliente: porDoc[0], candidatos: [], cnpjs: cnpjsDoc };
    if (unicos(porDoc).length > 1) return { status: 'ambiguo', por: 'cnpj', cliente: null, candidatos: unicos(porDoc).slice(0, 6), cnpjs: cnpjsDoc };

    // 2) Nome (razão social ou fantasia) aparecendo inteiro no texto.
    const porCliente = new Map();
    clientes.forEach((c) => {
        [c.nome, c.nomeFantasia].filter(Boolean).forEach((n) => {
            const nn = norm(n);
            if (!nomeUtil(n) || PROPRIAS.some((p) => nn.includes(p))) return;
            if (!contemFrase(t, nn)) return;
            const k = norm(c.nome);
            const atual = porCliente.get(k);
            if (!atual || nn.length > atual.frase.length) porCliente.set(k, { c, frase: nn });
        });
    });
    const achados = Array.from(porCliente.values());
    // Se o trecho achado de um cliente está DENTRO do trecho achado de outro
    // (ex.: "unimed" dentro de "unimed birigui"), fica só o maior.
    const filtrados = achados
        .filter((a) => !achados.some((o) => o !== a && o.frase.length > a.frase.length && contemFrase(o.frase, a.frase)))
        .sort((a, b) => b.frase.length - a.frase.length)
        .map((a) => a.c);
    if (filtrados.length === 1) return { status: 'encontrado', por: 'nome', cliente: filtrados[0], candidatos: [], cnpjs: cnpjsDoc };
    if (filtrados.length > 1) return { status: 'ambiguo', por: 'nome', cliente: null, candidatos: filtrados.slice(0, 6), cnpjs: cnpjsDoc };

    return { status: 'nao_encontrado', por: '', cliente: null, candidatos: [], cnpjs: cnpjsDoc, nomeLido: nomeDestinatario(texto) };
}

// Na DANFE o cliente vem no bloco "DESTINATÁRIO/REMETENTE", linha
// "NOME/RAZÃO SOCIAL" — devolve o que estiver logo depois, só pra mostrar.
export function nomeDestinatario(texto) {
    const linhas = String(texto || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < linhas.length; i++) {
        if (/destinat[aá]rio|comodat[aá]rio|contratante/i.test(linhas[i])) {
            for (let j = i; j < Math.min(i + 6, linhas.length); j++) {
                const m = linhas[j].match(/(?:nome\s*\/?\s*raz[aã]o\s+social|raz[aã]o\s+social|nome)\s*:?\s*(.{4,})$/i);
                if (m && !/cnpj|cpf/i.test(m[1])) return m[1].trim().slice(0, 120);
            }
        }
    }
    return '';
}

// Quantidade na mesma linha do item: "2 UN", "2,0000", "QTD 2", "Qtde: 3".
function quantidadeNaLinha(linha) {
    const l = String(linha);
    let m = l.match(/\b(?:qtd|qtde|quant(?:idade)?)\.?\s*:?\s*(\d{1,3})(?:[.,]0+)?\b/i);
    if (m) return Number(m[1]);
    m = l.match(/\b(\d{1,3})(?:[.,]0{2,4})?\s*(?:un|und|unid|pc|pç|pcs|peca|peça|cj)\b/i);
    if (m) return Number(m[1]);
    m = l.match(/\b(?:un|und|unid|pc|pç)\s+(\d{1,3})(?:[.,]0{2,4})\b/i);
    if (m) return Number(m[1]);
    m = l.match(/^\s*(\d{1,3})\s*(?:x|-)\s+\D/i);
    if (m) return Number(m[1]);
    return null;
}

// equipamentos: nomes da lista atual (catálogo + Admin > Listas).
export function acharEquipamentos(texto, equipamentos) {
    const linhas = String(texto || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const achados = [];
    equipamentos.forEach((nomeLista) => {
        const alvo = norm(nomeEquipamentoExibicao(nomeLista));
        const alvoOriginal = norm(nomeLista);
        if (!alvo) return;
        const tokens = alvo.split(' ').filter((w) => w.length >= 3);
        for (const linha of linhas) {
            const ln = norm(nomeEquipamentoExibicao(linha));
            const exato = contemFrase(ln, alvo) || contemFrase(ln, alvoOriginal);
            const todos = tokens.length >= 2 && tokens.every((w) => (' ' + ln + ' ').includes(' ' + w + ' '));
            if (exato || todos) {
                achados.push({ nome: nomeLista, quantidade: quantidadeNaLinha(linha) || 1, trecho: linha.slice(0, 160), qtdLida: quantidadeNaLinha(linha) !== null });
                break;
            }
        }
    });
    // Linhas com cara de item (descrição de produto) que não casaram com a
    // lista — mostradas pro Kadu escolher na mão.
    const casadas = new Set(achados.map((a) => a.trecho));
    const pareceItem = (l) => /diluidor|dosador|dispenser|dispensador|bomba|equipamento|maquina|máquina|lavadora|suporte|sistema|tron|central/i.test(l) && !/cnpj|endere|telefone|inscri|munic|bairro/i.test(l);
    const naoCasadas = linhas.filter((l) => pareceItem(l) && !casadas.has(l.slice(0, 160))).slice(0, 8);
    return { itens: achados, naoCasadas };
}

// Data: prefere a de emissão/saída/assinatura; senão a primeira data que
// não esteja no futuro. Devolve 'aaaa-mm-dd' (formato do campo de data).
export function acharData(texto, hoje = new Date()) {
    const linhas = String(texto || '').split(/\r?\n/);
    const re = /\b(\d{2})\/(\d{2})\/(\d{4})\b/g;
    const valida = (d, m, a) => {
        const dt = new Date(Number(a), Number(m) - 1, Number(d));
        return dt.getDate() === Number(d) && dt.getMonth() === Number(m) - 1 && dt <= new Date(hoje.getTime() + 86400000) && Number(a) >= 2015 ? dt : null;
    };
    const iso = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    for (let i = 0; i < linhas.length; i++) {
        if (/emiss[aã]o|sa[ií]da|instala[cç][aã]o|entrega|assinatura|data\s+do\s+recibo/i.test(linhas[i])) {
            for (const l of [linhas[i], linhas[i + 1] || '', linhas[i + 2] || '']) {
                let m; re.lastIndex = 0;
                while ((m = re.exec(l))) { const dt = valida(m[1], m[2], m[3]); if (dt) return iso(dt); }
            }
        }
    }
    let m; re.lastIndex = 0;
    const tudo = linhas.join('\n');
    while ((m = re.exec(tudo))) { const dt = valida(m[1], m[2], m[3]); if (dt) return iso(dt); }
    return '';
}

export function tipoDocumento(texto) {
    const t = norm(texto);
    if (/danfe|nota fiscal eletronica|nf e\b|chave de acesso/.test(t)) return 'NF-e';
    if (/contrato/.test(t)) return 'Contrato';
    if (/recibo/.test(t)) return 'Recibo';
    return 'Documento';
}

export function lerDocumentoComodato(texto, { clientes = [], equipamentos = [], hoje = new Date() } = {}) {
    const cliente = acharCliente(texto, clientes);
    const equip = acharEquipamentos(texto, equipamentos);
    return {
        tipo: tipoDocumento(texto),
        cliente,
        equipamentos: equip.itens,
        naoCasadas: equip.naoCasadas,
        data: acharData(texto, hoje)
    };
}
