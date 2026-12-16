import { OAuth2Client } from 'google-auth-library';

// Upload de arquivos (fotos do Relatório de Manutenção, PDFs de Contrato)
// pro Google Drive.
//
// IMPORTANTE: conta de serviço NÃO serve aqui — ela não tem cota de
// armazenamento, então qualquer upload falha com "storageQuotaExceeded".
// Então usamos OAuth com a conta real dona das pastas (questcleanbauru),
// via refresh token guardado nas env vars:
//   GOOGLE_OAUTH_CLIENT_ID
//   GOOGLE_OAUTH_CLIENT_SECRET
//   GOOGLE_OAUTH_REFRESH_TOKEN
// Escopo drive.file ("sensível", não "restrito"): o app só mexe em
// arquivos/pastas que ele mesmo cria. Por isso as pastas de destino são
// criadas pelo script scripts/gerar-refresh-token.mjs (owner = a conta
// real, 15 GB) e os IDs entram por env var. Os arquivos aparecem no Drive
// dessa conta e podem ser consultados por lá.

const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_FILES = 'https://www.googleapis.com/drive/v3/files';

// Pastas de destino (criadas pelo script; sem fallback — sem o ID o upload
// simplesmente avisa que falta configurar).
export const FOTOS_MANUTENCAO_FOLDER_ID = process.env.DRIVE_FOTOS_MANUTENCAO_FOLDER_ID || '';
export const CONTRATOS_FOLDER_ID = process.env.DRIVE_CONTRATOS_FOLDER_ID || '';

// Fotos de Visita: em vez de mais uma env var, o próprio app acha (ou cria,
// na 1ª foto) a pasta pelo nome. Com o escopo drive.file a busca só enxerga
// o que o app criou, então não tem como pegar uma pasta de outra pessoa.
// DRIVE_FOTOS_VISITAS_FOLDER_ID, se existir, tem prioridade.
const PASTA_FOTOS_VISITAS = 'App de Visitas - Fotos Visitas';
const _pastasDoApp = {};
async function pastaDoApp(nome) {
    if (_pastasDoApp[nome]) return _pastasDoApp[nome];
    const token = await driveToken();
    const q = `name='${nome.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const busca = await fetch(`${DRIVE_FILES}?q=${encodeURIComponent(q)}&orderBy=createdTime&pageSize=1&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`, {
        headers: { Authorization: `Bearer ${token}` }
    });
    // Busca falhou: não cria às cegas (senão cada falha viraria uma pasta nova).
    if (!busca.ok) throw new Error(`Não foi possível localizar a pasta de fotos no Drive (${busca.status}).`);
    const achada = ((await busca.json()).files || [])[0];
    if (achada) return (_pastasDoApp[nome] = achada.id);
    const cria = await fetch(`${DRIVE_FILES}?fields=id&supportsAllDrives=true`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nome, mimeType: 'application/vnd.google-apps.folder' })
    });
    if (!cria.ok) throw new Error(`Não foi possível criar a pasta de fotos no Drive (${cria.status}).`);
    return (_pastasDoApp[nome] = (await cria.json()).id);
}
export async function fotosVisitasFolderId() {
    return process.env.DRIVE_FOTOS_VISITAS_FOLDER_ID || pastaDoApp(PASTA_FOTOS_VISITAS);
}

let _oauth = null;
function getOAuthClient() {
    if (_oauth) return _oauth;
    const id = process.env.GOOGLE_OAUTH_CLIENT_ID;
    const secret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    const refresh = process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
    if (!id || !secret || !refresh) {
        throw new Error('Upload de arquivos ainda não configurado (falta credencial OAuth do Google Drive).');
    }
    _oauth = new OAuth2Client(id, secret);
    _oauth.setCredentials({ refresh_token: refresh });
    return _oauth;
}

async function driveToken() {
    const { token } = await getOAuthClient().getAccessToken();
    if (!token) throw new Error('Não foi possível autenticar no Google Drive.');
    return token;
}

const MIME_RULES = {
    image: { test: /^image\/(jpe?g|png|webp)$/i, maxBytes: 8 * 1024 * 1024, label: 'imagem' },
    pdf: { test: /^application\/pdf$/i, maxBytes: 15 * 1024 * 1024, label: 'PDF' },
    // Contrato às vezes só existe em Word (nunca chegou a virar PDF) — mesmo
    // limite de tamanho do PDF.
    documento: { test: /^application\/(pdf|vnd\.openxmlformats-officedocument\.wordprocessingml\.document|msword)$/i, maxBytes: 15 * 1024 * 1024, label: 'PDF ou Word' }
};

function extFor(mime) {
    if (/pdf/i.test(mime)) return 'pdf';
    if (/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/i.test(mime)) return 'docx';
    if (/msword/i.test(mime)) return 'doc';
    if (/png/i.test(mime)) return 'png';
    if (/webp/i.test(mime)) return 'webp';
    return 'jpg';
}

// Aceita uma data URL ("data:<mime>;base64,....") OU base64 puro + mimeType.
export async function uploadToDrive({ folderId, name, dataUrl, base64, mimeType, kind = 'image' }) {
    const rule = MIME_RULES[kind] || MIME_RULES.image;
    let mime = mimeType || '';
    let b64 = base64 || '';
    if (dataUrl) {
        const m = String(dataUrl).match(/^data:([^;,]+);base64,(.*)$/s);
        if (!m) throw new Error('Arquivo inválido.');
        mime = m[1];
        b64 = m[2];
    }
    if (!folderId) throw new Error('Pasta do Drive não configurada (falta a env var do ID da pasta).');
    if (!b64) throw new Error('Arquivo vazio.');
    if (!rule.test.test(mime)) throw new Error(`Formato de ${rule.label} não suportado.`);

    const buffer = Buffer.from(b64, 'base64');
    if (buffer.length > rule.maxBytes) {
        throw new Error(`Arquivo muito grande (máx. ${Math.round(rule.maxBytes / (1024 * 1024))} MB).`);
    }

    const token = await driveToken();
    const finalName = (name && String(name).trim())
        ? String(name).trim().replace(/[\\/:*?"<>|]/g, '-')
        : `arquivo-${Date.now()}.${extFor(mime)}`;

    const boundary = 'apv' + Math.random().toString(36).slice(2);
    const meta = { name: finalName, parents: folderId ? [folderId] : undefined };
    const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`),
        Buffer.from(JSON.stringify(meta)),
        Buffer.from(`\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
        buffer,
        Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);

    const res = await fetch(`${DRIVE_UPLOAD}?uploadType=multipart&supportsAllDrives=true&fields=id`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        console.error('Drive upload', res.status, txt.slice(0, 800));
        let reason = '';
        let gmsg = '';
        try {
            const j = JSON.parse(txt);
            reason = (j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || '';
            gmsg = (j.error && j.error.message) || '';
        } catch (e) {}
        if (res.status === 401) throw new Error('Autenticação com o Google Drive expirou/inválida. Gere um novo refresh token.');
        if (res.status === 403 || res.status === 404) {
            throw new Error(`Sem acesso à pasta do Drive${reason ? ' [' + reason + ']' : ''}. Confira se a conta OAuth é a dona das pastas.`);
        }
        throw new Error(`Falha no upload pro Drive (${res.status}${reason ? ' ' + reason : ''}).`);
    }
    const { id } = await res.json();

    // "Qualquer pessoa com o link" pode ler — senão a miniatura/o PDF não
    // abre no navegador de quem não tem acesso direto à pasta.
    // Não fatal (o dono da pasta ainda vê), mas agora fica registrado no log
    // da Vercel quando o Google recusa — antes falhava calado e o link
    // abria "sem acesso" no celular de quem não é o dono.
    try {
        const pr = await fetch(`${DRIVE_FILES}/${id}/permissions?supportsAllDrives=true`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ role: 'reader', type: 'anyone' })
        });
        if (!pr.ok) console.error('Drive permissão "qualquer pessoa com o link" recusada', id, pr.status, (await pr.text().catch(() => '')).slice(0, 300));
    } catch (e) { console.error('Drive permissão falhou', id, e && e.message); }

    return {
        id,
        thumbUrl: `https://drive.google.com/thumbnail?id=${id}&sz=w1000`,
        viewUrl: `https://drive.google.com/file/d/${id}/view`
    };
}

// Baixa os bytes do arquivo (pra entregar pro navegador como blob, sem
// nunca linkar direto pro drive.google.com) — usado quando o app do Drive
// no celular mostra "sem permissão" num arquivo que JÁ é público (bug
// conhecido do app, não da configuração: ver conversa/commit que criou
// esta função). Limite de tamanho porque a resposta vira base64 (~33%
// maior) dentro do JSON de retorno da function.
const DOWNLOAD_MAX_BYTES = 6 * 1024 * 1024;
export async function downloadFromDrive(id) {
    const token = await driveToken();
    const res = await fetch(`${DRIVE_FILES}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, {
        headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        console.error('Drive download', res.status, txt.slice(0, 300));
        throw new Error(res.status === 404 ? 'Arquivo não encontrado no Drive.' : `Falha ao baixar do Drive (${res.status}).`);
    }
    const len = Number(res.headers.get('content-length') || 0);
    if (len > DOWNLOAD_MAX_BYTES) throw new Error('Arquivo grande demais para abrir assim — use o link direto.');
    const mime = res.headers.get('content-type') || 'application/octet-stream';
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > DOWNLOAD_MAX_BYTES) throw new Error('Arquivo grande demais para abrir assim — use o link direto.');
    return { mime, base64: buffer.toString('base64') };
}

export async function deleteDriveFile(id) {
    if (!id) return;
    try {
        const token = await driveToken();
        await fetch(`${DRIVE_FILES}/${encodeURIComponent(id)}?supportsAllDrives=true`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` }
        });
    } catch (e) { console.error('Drive delete', e && e.message); }
}

export function driveThumb(id) {
    return `https://drive.google.com/thumbnail?id=${id}&sz=w1000`;
}
export function driveView(id) {
    return `https://drive.google.com/file/d/${id}/view`;
}
// "https://drive.google.com/file/d/<id>/view" -> "<id>"
export function driveIdFromUrl(url) {
    const m = String(url || '').match(/\/d\/([a-zA-Z0-9_-]{10,})|[?&]id=([a-zA-Z0-9_-]{10,})/);
    return m ? (m[1] || m[2]) : '';
}

// Leitura (OCR) de PDF/foto pelo próprio Google Drive — sem biblioteca nova:
// sobe o arquivo pedindo conversão pra Google Docs (o Drive faz o OCR, em
// português), exporta o texto e apaga o documento temporário na hora.
// Funciona com o escopo drive.file porque o arquivo é criado pelo app.
const OCR_MIME = /^(application\/pdf|image\/(jpe?g|png|gif))$/i;
export async function ocrTextoDrive({ dataUrl }) {
    const m = String(dataUrl || '').match(/^data:([^;,]+);base64,(.*)$/s);
    if (!m) throw new Error('Arquivo inválido.');
    const mime = m[1];
    if (!OCR_MIME.test(mime)) throw new Error('Para leitura automática envie PDF ou foto (JPG/PNG).');
    const buffer = Buffer.from(m[2], 'base64');
    if (buffer.length > 12 * 1024 * 1024) throw new Error('Arquivo muito grande para leitura (máx. 12 MB).');

    const token = await driveToken();
    const boundary = 'apvocr' + Math.random().toString(36).slice(2);
    const meta = { name: `ocr-comodato-${Date.now()}`, mimeType: 'application/vnd.google-apps.document' };
    const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`),
        Buffer.from(JSON.stringify(meta)),
        Buffer.from(`\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
        buffer,
        Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    const up = await fetch(`${DRIVE_UPLOAD}?uploadType=multipart&ocrLanguage=pt&supportsAllDrives=true&fields=id`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
        body
    });
    if (!up.ok) {
        const txt = await up.text().catch(() => '');
        console.error('Drive OCR upload', up.status, txt.slice(0, 500));
        throw new Error(`Não foi possível ler o documento agora (Drive ${up.status}).`);
    }
    const { id } = await up.json();
    try {
        const ex = await fetch(`${DRIVE_FILES}/${encodeURIComponent(id)}/export?mimeType=text%2Fplain`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!ex.ok) throw new Error(`Não foi possível ler o documento agora (export ${ex.status}).`);
        return (await ex.text()).replace(/﻿/g, '');
    } finally {
        deleteDriveFile(id);
    }
}
