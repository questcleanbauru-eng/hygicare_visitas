# Robô de Pendências (envio manual)

Roda **local, no seu computador**. Busca as pendências de cada vendedor no
App de Visitas (agendamentos, propostas, funil, campanhas, contratos,
lembretes) e organiza tudo num painel, com um botão **"📋 Copiar"** por
pessoa.

Esse robô **não conecta em nada do WhatsApp sozinho** — não usa QR code,
não precisa de número separado, não tem sessão pra manter viva. O botão
copia a mensagem pronta pra área de transferência (e já marca a pendência
como enviada); você cola no WhatsApp da pessoa e manda do seu jeito —
celular, WhatsApp Web, Desktop, tanto faz.

## 1. Instalar

Precisa de **Node.js 20 ou mais novo** instalado no computador.

```
cd whatsapp-bot
npm install
cp env.example .env
```

Abra o `.env` e preencha:
- `API_URL` — a URL do endpoint no App de Visitas (ex.:
  `https://SEU-DOMINIO.vercel.app/api/pendencias-whatsapp`)
- `API_SECRET` — precisa ser **o mesmo valor** cadastrado na env var
  `WHATSAPP_PENDENCIAS_SECRET` do projeto na Vercel

`INTERVALO_CHECAGEM_MIN` e `PORTA_PAINEL` já vêm com um padrão razoável —
ajuste se quiser. **Horário e dias da semana não ficam aqui**: são
configurados dentro do app, em Admin > Configurações > "Avisos de
pendência por WhatsApp" — aparecem no painel só como referência em cada
coluna (não travam nada, é você quem decide quando clicar).

## 2. Rodar

Dê duplo clique em `iniciar.bat`. Ele instala as dependências na primeira
vez, sobe o robô **escondido** (sem janela de terminal) e abre o painel
sozinho em `http://localhost:3344`.

No painel: cada categoria de pendência vira uma coluna, com um card por
pessoa (nome + telefone) e um botão verde **"📋 Copiar"**. Clicar copia a
mensagem pronta pra área de transferência e já marca o card como "✓
marcado como enviado" (clique em "desfazer" se errou o clique). Depois é
só colar no WhatsApp da pessoa certa e mandar.

Também tem seções pra **Resumo diário** (gerentes + Manutenção Open/Close)
e pra um eventual **teste** pedido no app — mesmo esquema: botão verde,
você confere e envia.

O painel atualiza a lista sozinho a cada `INTERVALO_CHECAGEM_MIN` minutos
(só busca na API, nunca manda nada). O botão "🔍 Verificar agora" força
essa atualização na hora.

O botão "⏹ Parar robô" encerra o processo por completo; `parar.bat` faz a
mesma coisa, caso o painel não abra por algum motivo. Pra ligar de novo,
`iniciar.bat`.

## Arquivos que este robô cria (e não deve subir pro Git)

- `estado-envio.json` — quem já foi marcado como enviado hoje, pausas individuais
- `bot.pid` — PID do processo rodando, usado pelo `parar.bat`
- `robo.log` — log técnico (console.log/erros), útil se algo der errado
- `.env` — sua chave de API

Todos já estão no `.gitignore` desta pasta.
