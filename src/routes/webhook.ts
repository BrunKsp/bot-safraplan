// Rota que recebe os eventos do WhatsApp — via WAHA (dev local), Twilio, UAZAPI ou API oficial da
// Meta (produção), dependendo de WHATSAPP_PROVIDER ('waha' | 'twilio' | 'uazapi' | 'meta', default 'meta').
//
// WAHA: configure o webhook da WAHA como
//   http://bot:3000/webhook/whatsapp?token=SEU_WEBHOOK_SECRET
// (feito automaticamente pelo docker-compose.yml em dev)
//
// Twilio: configure no console da Twilio (Messaging > WhatsApp Senders > seu número > Webhook):
//   "WHEN A MESSAGE COMES IN": https://SEU-BOT.onrender.com/webhook/whatsapp (método POST)
// A Twilio assina cada POST com o header X-Twilio-Signature — validamos essa assinatura em
// twilio.assinaturaValida() usando TWILIO_AUTH_TOKEN.
//
// UAZAPI: configure em POST {UAZAPI_SERVER_URL}/webhook (painel ou API), evento "messages", url:
//   https://SEU-BOT.onrender.com/webhook/whatsapp?token=SEU_WEBHOOK_SECRET
// A UAZAPI não assina o payload — a segurança é só o token na query string (mesmo esquema da WAHA).
//
// Meta: configure no painel do Meta for Developers (WhatsApp > Configuration > Webhook):
//   Callback URL: https://SEU-BOT.onrender.com/webhook/whatsapp
//   Verify token: o mesmo valor de WHATSAPP_VERIFY_TOKEN
// A Meta assina cada POST com o header X-Hub-Signature-256 usando o App Secret — validamos
// essa assinatura abaixo em vez de um token na query string.

import crypto from 'crypto';
import express, { Request, Response } from 'express';
import { handleMessage, handleImageMessage, handlePdfMessage } from '../services/conversation';
import { transcreverAudio } from '../services/ai';
import * as waha from '../services/waha';
import * as meta from '../services/meta';
import * as twilio from '../services/twilio';
import * as uazapi from '../services/uazapi';

const router = express.Router();

function provider(): string {
  return process.env.WHATSAPP_PROVIDER || 'meta';
}

// A Meta chama esse GET uma única vez, ao salvar a configuração do webhook, para confirmar a posse do endpoint.
// A WAHA nunca chama GET, então esse handler é inofensivo quando WHATSAPP_PROVIDER=waha.
router.get('/whatsapp', (req: Request, res: Response) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

function assinaturaMetaValida(req: Request): boolean {
  const assinatura = req.get('X-Hub-Signature-256');
  if (!assinatura || !req.rawBody) return false;

  const esperada = 'sha256=' + crypto
    .createHmac('sha256', process.env.WHATSAPP_APP_SECRET || '')
    .update(req.rawBody)
    .digest('hex');

  const bufAssinatura = Buffer.from(assinatura);
  const bufEsperada = Buffer.from(esperada);
  if (bufAssinatura.length !== bufEsperada.length) return false;
  return crypto.timingSafeEqual(bufAssinatura, bufEsperada);
}

interface ProcessarEventoParams {
  celular: string;
  marcarDigitando: () => Promise<void>;
  enviarResposta: (texto: string) => Promise<void>;
  // Decide como interpretar a mensagem (texto ou imagem) — já retorna a resposta pronta para enviar.
  processar: () => Promise<string>;
}

const ATRASO_RESPOSTA_MS = 10_000;

function aguardar(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function processarEvento({ celular, marcarDigitando, enviarResposta, processar }: ProcessarEventoParams): Promise<void> {
  try {
    await marcarDigitando();
    const resposta = await processar();
    // Atraso proposital antes de responder — resposta instantânea demais (típica de bot) chama
    // mais atenção do que uma pausa parecida com alguém digitando/pensando antes de responder.
    if (resposta) {
      await aguardar(ATRASO_RESPOSTA_MS);
      await enviarResposta(resposta);
    }
  } catch (err: any) {
    console.error(`Erro ao processar mensagem de ${celular}:`, err.message);
    try {
      await enviarResposta('Tive um problema para processar sua mensagem agora. Tenta de novo em instantes?');
    } catch (fallbackErr: any) {
      console.error('Falha também no fallback:', fallbackErr.message);
    }
  }
}

async function handleWaha(req: Request, res: Response): Promise<void> {
  if (req.query.token !== process.env.WEBHOOK_SECRET) {
    res.sendStatus(403);
    return;
  }

  // A WAHA espera uma resposta rápida — processa a mensagem depois de responder.
  res.sendStatus(200);

  const { event, payload } = req.body || {};

  if (event !== 'message' || !payload) return;
  if (payload.fromMe) return; // ignora mensagens enviadas pelo próprio número do bot
  if (!payload.from || payload.from.endsWith('@g.us')) return; // ignora grupos

  const celular = waha.extrairCelular(payload.from);
  const mimeType = payload.media?.mimetype;
  const ehImagem = payload.hasMedia && typeof mimeType === 'string' && mimeType.startsWith('image/');
  const ehPdf = payload.hasMedia && mimeType === 'application/pdf';

  if (!ehImagem && !ehPdf && (!payload.body || !payload.body.trim())) return; // ignora mídia sem legenda não suportada

  await processarEvento({
    celular,
    marcarDigitando: () => waha.marcarComoDigitando(celular),
    enviarResposta: (texto) => waha.enviarTexto(celular, texto),
    processar: async () => {
      if (ehImagem) {
        const buffer = await waha.baixarMidia(payload.media.url);
        return handleImageMessage({ celular, buffer, mimeType });
      }
      if (ehPdf) {
        const buffer = await waha.baixarMidia(payload.media.url);
        return handlePdfMessage({ celular, buffer, mimeType });
      }
      return handleMessage({ celular, texto: payload.body.trim() });
    },
  });
}

async function handleMeta(req: Request, res: Response): Promise<void> {
  if (!assinaturaMetaValida(req)) {
    res.sendStatus(403);
    return;
  }

  // A Meta espera uma resposta rápida — processa a mensagem depois de responder.
  res.sendStatus(200);

  const valor = req.body?.entry?.[0]?.changes?.[0]?.value;
  const mensagem = valor?.messages?.[0];

  if (!mensagem) return; // status de entrega/leitura etc. — não é mensagem nova
  if (mensagem.type !== 'text' && mensagem.type !== 'image' && mensagem.type !== 'document') return; // ignora áudio, figurinhas etc.

  const celular = mensagem.from;

  if (mensagem.type === 'text' && !mensagem.text?.body?.trim()) return;

  await processarEvento({
    celular,
    marcarDigitando: () => meta.marcarComoLidaEDigitando(mensagem.id),
    enviarResposta: (resposta) => meta.enviarTexto(celular, resposta),
    processar: async () => {
      if (mensagem.type === 'image') {
        const { buffer, mimeType } = await meta.baixarMidia(mensagem.image.id);
        return handleImageMessage({ celular, buffer, mimeType });
      }
      if (mensagem.type === 'document') {
        if (mensagem.document?.mime_type !== 'application/pdf') return 'Por enquanto consigo analisar documentos em PDF. Envie o arquivo nesse formato ou mande uma imagem.';
        const { buffer, mimeType } = await meta.baixarMidia(mensagem.document.id);
        return handlePdfMessage({ celular, buffer, mimeType });
      }
      return handleMessage({ celular, texto: mensagem.text.body.trim() });
    },
  });
}

async function handleTwilio(req: Request, res: Response): Promise<void> {
  const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
  if (!twilio.assinaturaValida(req.get('X-Twilio-Signature'), url, req.body)) {
    res.sendStatus(403);
    return;
  }

  // A Twilio espera uma resposta TwiML (pode ser vazia) rapidamente — processa a mensagem depois.
  res.type('text/xml').send('<Response></Response>');

  const from = req.body?.From;
  if (!from) return; // status de entrega/leitura etc. — não é mensagem nova

  const celular = twilio.extrairCelular(from);
  const corpo = (req.body?.Body || '').trim();
  const numMedia = Number(req.body?.NumMedia || 0);
  const mimeType = req.body?.MediaContentType0;
  const ehImagem = numMedia > 0 && typeof mimeType === 'string' && mimeType.startsWith('image/');
  const ehPdf = numMedia > 0 && mimeType === 'application/pdf';

  if (!ehImagem && !ehPdf && !corpo) return; // ignora mídia sem legenda não suportada

  await processarEvento({
    celular,
    marcarDigitando: () => twilio.marcarComoDigitando(celular),
    enviarResposta: (texto) => twilio.enviarTexto(celular, texto),
    processar: async () => {
      if (ehImagem) {
        const buffer = await twilio.baixarMidia(req.body.MediaUrl0);
        return handleImageMessage({ celular, buffer, mimeType });
      }
      if (ehPdf) {
        const buffer = await twilio.baixarMidia(req.body.MediaUrl0);
        return handlePdfMessage({ celular, buffer, mimeType });
      }
      return handleMessage({ celular, texto: corpo });
    },
  });
}

// Formato real do payload da UAZAPI (confirmado contra uma integração já em produção — a
// documentação pública em docs.uazapi.com descreve outro formato, que nunca bateu com o que a
// instância de fato manda).
interface ChatUazapi {
  phone?: string;
  wa_chatid?: string;
  wa_isGroup?: boolean;
}

interface ConteudoMidiaUazapi {
  URL: string;
  mimetype: string;
  fileSHA256: string;
  fileEncSHA256: string;
  fileLength: number;
  mediaKey: string;
}

interface MensagemUazapi {
  messageid?: string;
  sender_pn?: string;
  fromMe?: boolean;
  wasSentByApi?: boolean;
  isGroup?: boolean;
  messageType?: string;
  text?: string;
  content?: string | ConteudoMidiaUazapi;
}

interface PayloadUazapi {
  EventType?: string;
  chat?: ChatUazapi;
  message?: MensagemUazapi;
}

function stripSufixoWhatsapp(valor?: string): string | null {
  if (!valor) return null;
  return valor.split('@')[0];
}

// A UAZAPI às vezes manda o mesmo evento de mensagem duplicado (webhook entregue 2x em sequência)
// — sem isso, a mesma mensagem do produtor seria processada (e respondida) duas vezes. Guarda só
// os IDs mais recentes, em memória (reinicia sozinho a cada deploy, o que é aceitável aqui).
const MAX_MENSAGENS_RECENTES = 500;
const mensagensRecentes = new Set<string>();

function jaProcessada(messageId: string | undefined): boolean {
  if (!messageId) return false;
  if (mensagensRecentes.has(messageId)) return true;

  mensagensRecentes.add(messageId);
  if (mensagensRecentes.size > MAX_MENSAGENS_RECENTES) {
    const maisAntigo = mensagensRecentes.values().next().value;
    if (maisAntigo !== undefined) mensagensRecentes.delete(maisAntigo);
  }
  return false;
}

// Detecta mensagens automáticas (ausência, bots de marketing, auto-resposta de operadoras etc.)
// que não devem ser processadas pelo bot. Checa padrões comuns em PT-BR e EN.
const PADROES_MENSAGEM_AUTOMATICA = [
  /deixe\s+sua\s+mensagem/i,
  /respondo\s+(o\s+mais\s+breve|em\s+breve|assim\s+que\s+poss)/i,
  /estou\s+(fora|ausente|indispon[íi]vel)/i,
  /mensagem\s+autom[aá]tica/i,
  /auto[\s-]?reply/i,
  /out\s+of\s+office/i,
  /n[ãa]o\s+estou\s+dispon[íi]vel/i,
  // Bots de operadora/marketing (recarga, promoção etc.)
  /escolher\s+op[çc][ãa]o/i,
  /valor\s+da\s+recarga/i,
  /forma\s+de\s+pagamento\s+você\s+prefere/i,
  // Bots de cobrança/negociação bancária
  /negoci(ar|a[çc][ãa]o)\s+(sua|a)\s+pend[eê]ncia/i,
  /3\s+primeiros\s+d[íi]gitos\s+do\s+seu\s+CPF/i,
  /atraso\s+no\s+pagamento\s+do\s+seu\s+empr[eé]stimo/i,
  /bloqueio\s+do\s+seu\s+cart[ãa]o/i,
  /op[çc][õo]es\s+de\s+negocia[çc][ãa]o/i,
  /coloque\s+suas\s+finan[çc]as\s+em\s+dia/i,
];

function eMensagemAutomatica(texto: string): boolean {
  return PADROES_MENSAGEM_AUTOMATICA.some((re) => re.test(texto));
}

async function handleUazapi(req: Request, res: Response): Promise<void> {
  if (req.query.token !== process.env.WEBHOOK_SECRET) {
    res.sendStatus(403);
    return;
  }

  // A UAZAPI espera uma resposta rápida — processa a mensagem depois de responder.
  res.sendStatus(200);

  const dados = req.body as PayloadUazapi;
  if (dados?.EventType && dados.EventType !== 'messages') return; // status de entrega/leitura, presença etc.

  const mensagem = dados?.message;
  if (!mensagem) return;
  if (jaProcessada(mensagem.messageid)) return;
  if (mensagem.fromMe || mensagem.wasSentByApi || mensagem.isGroup || dados.chat?.wa_isGroup) return;

  const celular = stripSufixoWhatsapp(dados.chat?.wa_chatid) ?? dados.chat?.phone ?? stripSufixoWhatsapp(mensagem.sender_pn);
  if (!celular) return;

  const textoBruto = mensagem.text ?? (typeof mensagem.content === 'string' ? mensagem.content : undefined);
  const ehImagem = mensagem.messageType === 'ImageMessage' && typeof mensagem.content === 'object' && !!mensagem.content;
  const ehPdf = mensagem.messageType === 'DocumentMessage' && typeof mensagem.content === 'object' && (mensagem.content as ConteudoMidiaUazapi).mimetype === 'application/pdf';
  const ehAudio = mensagem.messageType === 'AudioMessage' && typeof mensagem.content === 'object' && !!mensagem.content;

  if (!ehImagem && !ehPdf && !ehAudio && !textoBruto?.trim()) return; // ignora mídia sem legenda não suportada
  if (textoBruto && eMensagemAutomatica(textoBruto)) {
    console.log(`[webhook:uazapi] ignorado (mensagem automática) celular=${celular}`);
    return;
  }

  console.log(`[webhook:uazapi] recebido celular=${celular} tipo=${ehImagem ? 'imagem' : ehPdf ? 'pdf' : ehAudio ? 'audio' : 'texto'} texto=${JSON.stringify(textoBruto)}`);

  await processarEvento({
    celular,
    marcarDigitando: () => uazapi.marcarComoDigitando(celular),
    enviarResposta: (texto) => uazapi.enviarTexto(celular, texto),
    processar: async () => {
      if (ehImagem) {
        const { buffer, mimeType } = await uazapi.baixarMidia(mensagem.messageid ?? '', mensagem.content as ConteudoMidiaUazapi);
        return handleImageMessage({ celular, buffer, mimeType });
      }
      if (ehPdf) {
        const { buffer, mimeType } = await uazapi.baixarMidia(mensagem.messageid ?? '', mensagem.content as ConteudoMidiaUazapi);
        return handlePdfMessage({ celular, buffer, mimeType });
      }
      if (ehAudio) {
        const { buffer, mimeType } = await uazapi.baixarMidia(mensagem.messageid ?? '', mensagem.content as ConteudoMidiaUazapi);
        const transcricao = await transcreverAudio(buffer, mimeType);
        if (!transcricao?.trim()) {
          return 'Não consegui entender o áudio — pode tentar mandar por texto?';
        }
        console.log(`[webhook:uazapi] áudio transcrito celular=${celular} texto=${JSON.stringify(transcricao)}`);
        return handleMessage({ celular, texto: transcricao.trim() });
      }
      return handleMessage({ celular, texto: textoBruto!.trim() });
    },
  });
}

router.post('/whatsapp', (req: Request, res: Response) => {
  if (provider() === 'waha') return handleWaha(req, res);
  if (provider() === 'twilio') return handleTwilio(req, res);
  if (provider() === 'uazapi') return handleUazapi(req, res);
  return handleMeta(req, res);
});

export default router;
