// Camada de IA: transforma a mensagem em texto livre do produtor em uma intenção estruturada.
// Usa OpenAI, Anthropic, NVIDIA NIM ou OpenRouter dependendo de AI_PROVIDER (mesmo padrão do chat-bot do Instagram).
//
// A IA sempre "chama uma ferramenta" (function/tool calling) em vez de responder em texto livre —
// isso garante que a saída seja sempre um JSON previsível que o restante do bot sabe processar.

import OpenAI, { toFile } from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { MensagemHistorico } from './history';

export type Intent =
  | 'REGISTRAR_DESPESA'
  | 'REGISTRAR_CONTA_PAGAR'
  | 'REGISTRAR_CONTA_RECEBER'
  | 'REGISTRAR_VENDA'
  | 'MARCAR_CONTA_PAGA'
  | 'CONSULTAR_RESUMO'
  | 'CONSULTAR_MEDIA_GASTOS'
  | 'CONSULTAR_CONTAS_PAGAR'
  | 'CONSULTAR_PRECOS_MERCADO'
  | 'CADASTRAR_ALERTA_PRECO'
  | 'LISTAR_ALERTAS_PRECO'
  | 'CANCELAR_ALERTA_PRECO'
  | 'CADASTRAR_MAQUINA'
  | 'REGISTRAR_MANUTENCAO_MAQUINA'
  | 'CADASTRAR_ARRENDAMENTO'
  | 'CADASTRAR_SAFRA'
  | 'CONSULTAR_MAQUINAS'
  | 'CONSULTAR_MANUTENCOES'
  | 'CONSULTAR_ARRENDAMENTOS'
  | 'CONSULTAR_SAFRAS'
  | 'CONSULTAR_DESPESAS'
  | 'CONSULTAR_PRECO_UNITARIO'
  | 'SAUDACAO'
  | 'AJUDA'
  | 'RENOVAR_PLANO'
  | 'NAO_ENTENDI';

export type FormaPagamento = 'DINHEIRO' | 'PIX' | 'CARTAO' | 'BOLETO' | 'FINANCIAMENTO' | 'OUTRO';
export type UnidadeMedida = 'KG' | 'SACA' | 'TON' | 'ARROBA' | 'L' | 'UNIDADE';

export interface ItemDespesaExtraido {
  descricao: string;
  valor: number;
  categoria?: string;
  data?: string;
  formaPagamento?: FormaPagamento;
}

export interface CamposExtraidos {
  intent: Intent;
  valor?: number;
  descricao?: string;
  categoria?: string;
  fazenda?: string;
  safra?: string;
  data?: string;
  dataVencimento?: string;
  formaPagamento?: FormaPagamento;
  fornecedor?: string;
  comprador?: string;
  produto?: string;
  quantidade?: number;
  unidadeMedida?: UnidadeMedida;
  gerarContaReceber?: boolean;
  // Só se aplica a REGISTRAR_CONTA_PAGAR/REGISTRAR_CONTA_RECEBER — quando presente e > 1, gera
  // uma conta por parcela (vencimentos mensais a partir de "dataVencimento").
  numeroParcelas?: number;
  // Só se aplica a REGISTRAR_CONTA_RECEBER — true quando o produtor descreve dinheiro que JÁ
  // entrou (ex: "entrada de 160 mil", "recebi", "caiu na conta"), não uma expectativa futura. A
  // conta é criada e já marcada como recebida na hora, em vez de ficar pendente.
  jaRecebido?: boolean;
  resposta?: string;
  // Campos de CADASTRAR_ALERTA_PRECO
  cultura?: string;
  precoAlvo?: number;
  condicaoAlerta?: 'ACIMA' | 'ABAIXO';
  alertaSlug?: string;
  // Campos de CADASTRAR_MAQUINA (extraídos da foto ou do texto)
  maquinaNome?: string;
  maquinaTipo?: 'TRATOR' | 'COLHEITADEIRA' | 'PLANTADEIRA' | 'PULVERIZADOR' | 'IMPLEMENTO' | 'VEICULO' | 'OUTRO';
  maquinaMarca?: string;
  maquinaModelo?: string;
  maquinaAnoFabricacao?: number;
  maquinaValorAquisicao?: number;
  maquinaDataAquisicao?: string;
  maquinaVidaUtilAnos?: number;
  maquinaValorResidual?: number;
  // Campos de REGISTRAR_MANUTENCAO_MAQUINA
  maquinaIdentificacao?: string;
  manutencaoTipo?: string;
  manutencaoKm?: number;
  // Campos de CADASTRAR_ARRENDAMENTO
  arrendamentoAreaHa?: number;
  arrendamentoValorPorHectare?: number;
  arrendamentoUnidade?: 'REAIS' | 'SACAS';
  arrendamentoLocador?: string;
  arrendamentoTipo?: 'ARRENDATARIO' | 'ARRENDADOR';
  // Campos de CADASTRAR_SAFRA
  safraCultura?: string;
  safraAreaHa?: number;
  safraAno?: string;
  // Campos de CONSULTAR_DESPESAS
  consultaCategoria?: string;
  consultaPeriodo?: string;
  // Campos de CONSULTAR_PRECO_UNITARIO
  consultaQuantidade?: number;
  consultaTotal?: number;
  consultaUnidade?: string;
  consultaDescricao?: string;
  // Documento com mais de um gasto: cada linha vira uma despesa independente após confirmação.
  // Não é usado para uma mensagem comum de uma única despesa.
  itensDespesa?: ItemDespesaExtraido[];
  // Preenchido pelo orquestrador (não pela IA) quando o produtor confirma o resumo do lançamento
  // — não faz parte do schema de tool-calling. Enquanto ausente/false, os handlers de registro
  // (despesa, conta a pagar/receber, venda) só mostram um resumo e pedem confirmação.
  confirmado?: boolean;
  // Preenchido pelo orquestrador (não pela IA) quando a mensagem era uma foto e o upload para o
  // R2 deu certo — não faz parte do schema de tool-calling.
  anexoUrl?: string;
}

const INTENTS: Intent[] = [
  'REGISTRAR_DESPESA',
  'REGISTRAR_CONTA_PAGAR',
  'REGISTRAR_CONTA_RECEBER',
  'REGISTRAR_VENDA',
  'MARCAR_CONTA_PAGA',
  'CONSULTAR_RESUMO',
  'CONSULTAR_MEDIA_GASTOS',
  'CONSULTAR_CONTAS_PAGAR',
  'CONSULTAR_PRECOS_MERCADO',
  'CADASTRAR_ALERTA_PRECO',
  'LISTAR_ALERTAS_PRECO',
  'CANCELAR_ALERTA_PRECO',
  'CADASTRAR_MAQUINA',
  'REGISTRAR_MANUTENCAO_MAQUINA',
  'CADASTRAR_ARRENDAMENTO',
  'CADASTRAR_SAFRA',
  'CONSULTAR_MAQUINAS',
  'CONSULTAR_MANUTENCOES',
  'CONSULTAR_ARRENDAMENTOS',
  'CONSULTAR_SAFRAS',
  'CONSULTAR_DESPESAS',
  'CONSULTAR_PRECO_UNITARIO',
  'SAUDACAO',
  'AJUDA',
  'RENOVAR_PLANO',
  'NAO_ENTENDI',
];

const FORMAS_PAGAMENTO: FormaPagamento[] = ['DINHEIRO', 'PIX', 'CARTAO', 'BOLETO', 'FINANCIAMENTO', 'OUTRO'];
const UNIDADES: UnidadeMedida[] = ['KG', 'SACA', 'TON', 'ARROBA', 'L', 'UNIDADE'];

const PARAMETROS = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: INTENTS, description: 'A intenção principal da mensagem do produtor.' },
    valor: { type: 'number', description: 'Valor em reais mencionado (despesa, conta, preço unitário de venda).' },
    descricao: { type: 'string', description: 'Descrição curta do que foi gasto/vendido/a pagar/a receber. Para MARCAR_CONTA_PAGA, é o texto usado pra achar a conta a pagar existente — inclua o que a identifica (ex: "primeira parcela das sementes", "conta do fornecedor X").' },
    categoria: { type: 'string', description: 'Categoria mencionada em texto livre (ex: combustível, fertilizante, mão de obra).' },
    fazenda: { type: 'string', description: 'Nome da fazenda mencionada, se houver.' },
    safra: { type: 'string', description: 'Safra/cultura e ano mencionados, se houver (ex: "soja 2025").' },
    data: { type: 'string', description: 'Data do evento no formato YYYY-MM-DD, resolvida a partir de expressões como "hoje", "ontem". Se não mencionada, use a data de hoje informada no prompt. Para MARCAR_CONTA_PAGA, é a data em que o pagamento foi feito.' },
    dataVencimento: { type: 'string', description: 'Data de vencimento no formato YYYY-MM-DD, para contas a pagar/receber.' },
    formaPagamento: { type: 'string', enum: FORMAS_PAGAMENTO, description: 'Forma de pagamento mencionada.' },
    fornecedor: { type: 'string', description: 'Fornecedor mencionado (contas a pagar).' },
    comprador: { type: 'string', description: 'Comprador mencionado (vendas, contas a receber).' },
    produto: { type: 'string', description: 'Produto vendido, em texto livre (ex: soja, milho, boi gordo).' },
    quantidade: { type: 'number', description: 'Quantidade vendida.' },
    unidadeMedida: { type: 'string', enum: UNIDADES, description: 'Unidade de medida da quantidade/produto.' },
    gerarContaReceber: { type: 'boolean', description: 'true se o produtor deu a entender que já recebeu o pagamento da venda.' },
    numeroParcelas: { type: 'number', description: 'Número de parcelas, só para REGISTRAR_CONTA_PAGAR/REGISTRAR_CONTA_RECEBER (ex: "em 10x", "parcelado em 3 vezes"). Se o produtor disser o valor TOTAL da compra/venda, calcule e preencha "valor" com o valor de CADA parcela (total dividido por numeroParcelas), nunca o total.' },
    jaRecebido: { type: 'boolean', description: 'Só para REGISTRAR_CONTA_RECEBER — true se o dinheiro JÁ entrou (ex: "entrada de", "recebi", "caiu na conta"), false/ausente se for uma expectativa futura ("vou receber", "o cliente vai pagar dia X").' },
    resposta: { type: 'string', description: 'Resposta curta e amigável em português para o caso de SAUDACAO, AJUDA ou NAO_ENTENDI. Ignorado nos outros intents.' },
    cultura: { type: 'string', description: 'Cultura/commodity para alerta de preço (ex: soja, milho, trigo). Só para CADASTRAR_ALERTA_PRECO.' },
    precoAlvo: { type: 'number', description: 'Preço-alvo em reais para o alerta. Só para CADASTRAR_ALERTA_PRECO.' },
    condicaoAlerta: { type: 'string', enum: ['ACIMA', 'ABAIXO'], description: 'ACIMA = notifica quando preço passar do alvo para cima; ABAIXO = quando cair abaixo. Padrão ACIMA se não especificado.' },
    alertaSlug: { type: 'string', description: 'Slug/identificador do alerta a cancelar. Deixe vazio — o sistema pergunta ao produtor.' },
    maquinaNome: { type: 'string', description: 'Nome da máquina (ex: "John Deere 6110J", "Colheitadeira S680"). Só para CADASTRAR_MAQUINA.' },
    maquinaTipo: { type: 'string', enum: ['TRATOR', 'COLHEITADEIRA', 'PLANTADEIRA', 'PULVERIZADOR', 'IMPLEMENTO', 'VEICULO', 'OUTRO'], description: 'Tipo da máquina. Só para CADASTRAR_MAQUINA.' },
    maquinaMarca: { type: 'string', description: 'Marca da máquina (ex: John Deere, Case, New Holland, Valtra). Só para CADASTRAR_MAQUINA.' },
    maquinaModelo: { type: 'string', description: 'Modelo da máquina (ex: 6110J, S680, TM7040). Só para CADASTRAR_MAQUINA.' },
    maquinaAnoFabricacao: { type: 'number', description: 'Ano de fabricação da máquina. Só para CADASTRAR_MAQUINA.' },
    maquinaValorAquisicao: { type: 'number', description: 'Valor de aquisição da máquina em reais. Só para CADASTRAR_MAQUINA.' },
    maquinaDataAquisicao: { type: 'string', description: 'Data de aquisição da máquina no formato YYYY-MM-DD. Só para CADASTRAR_MAQUINA.' },
    maquinaVidaUtilAnos: { type: 'number', description: 'Vida útil estimada da máquina em anos. Só para CADASTRAR_MAQUINA.' },
    maquinaValorResidual: { type: 'number', description: 'Valor residual da máquina ao fim da vida útil. Só para CADASTRAR_MAQUINA.' },
    maquinaIdentificacao: { type: 'string', description: 'Nome ou descrição da máquina que recebeu a manutenção (texto livre, ex: "trator", "John Deere"). Só para REGISTRAR_MANUTENCAO_MAQUINA.' },
    manutencaoTipo: { type: 'string', description: 'Tipo/descrição da manutenção realizada (ex: troca de óleo, revisão, reparo de motor). Só para REGISTRAR_MANUTENCAO_MAQUINA.' },
    manutencaoKm: { type: 'number', description: 'Hodômetro ou horas da máquina no momento da manutenção. Só para REGISTRAR_MANUTENCAO_MAQUINA.' },
    arrendamentoAreaHa: { type: 'number', description: 'Área total do arrendamento em hectares. Só para CADASTRAR_ARRENDAMENTO.' },
    arrendamentoValorPorHectare: { type: 'number', description: 'Valor por hectare (em reais ou sacas). Só para CADASTRAR_ARRENDAMENTO.' },
    arrendamentoUnidade: { type: 'string', enum: ['REAIS', 'SACAS'], description: 'Unidade do valor de arrendamento. SACAS quando mencionar sacas de soja/milho, REAIS quando for em dinheiro. Só para CADASTRAR_ARRENDAMENTO.' },
    arrendamentoLocador: { type: 'string', description: 'Nome do proprietário/locador da terra. Só para CADASTRAR_ARRENDAMENTO.' },
    arrendamentoTipo: { type: 'string', enum: ['ARRENDATARIO', 'ARRENDADOR'], description: 'ARRENDATARIO = você paga (arrenda de alguém); ARRENDADOR = você recebe (sua terra arrendada para alguém). Padrão ARRENDATARIO se não especificado.' },
    safraCultura: { type: 'string', description: 'Cultura ou atividade da safra em texto livre (ex: soja, milho, boi gordo, cordeiro). Só para CADASTRAR_SAFRA.' },
    safraAreaHa: { type: 'number', description: 'Área plantada/utilizada em hectares. Só para CADASTRAR_SAFRA.' },
    safraAno: { type: 'string', description: 'Ano safra (ex: "2025", "2024/2025"). Se não mencionado, use o ano atual.' },
    consultaCategoria: { type: 'string', description: 'Categoria de despesa para filtro em CONSULTAR_DESPESAS (ex: combustível, insumos, manutenção).' },
    consultaPeriodo: { type: 'string', description: 'Período em texto livre para CONSULTAR_DESPESAS (ex: "este mês", "outubro", "último trimestre", "2026"). O handler resolve para datas.' },
    consultaQuantidade: { type: 'number', description: 'Quantidade de unidades na compra em CONSULTAR_PRECO_UNITARIO (ex: 100 sacos).' },
    consultaTotal: { type: 'number', description: 'Valor total pago na compra em CONSULTAR_PRECO_UNITARIO (ex: 10000).' },
    consultaUnidade: { type: 'string', description: 'Nome da unidade em CONSULTAR_PRECO_UNITARIO (ex: saco, litro, kg, tonelada, arroba).' },
    consultaDescricao: { type: 'string', description: 'Nome do produto/insumo para buscar em despesas passadas em CONSULTAR_PRECO_UNITARIO (ex: herbicida, semente, adubo).' },
    itensDespesa: {
      type: 'array',
      description: 'Somente para REGISTRAR_DESPESA quando a imagem, PDF ou texto listar vários gastos. Um item por linha, sem somar os valores.',
      items: {
        type: 'object',
        properties: {
          descricao: { type: 'string', description: 'Descrição fiel e curta da linha do documento.' },
          valor: { type: 'number', description: 'Valor daquela linha, em reais.' },
          categoria: { type: 'string', description: 'Categoria inferida para aquela linha.' },
          data: { type: 'string', description: 'Data YYYY-MM-DD da linha, se visível.' },
          formaPagamento: { type: 'string', enum: FORMAS_PAGAMENTO, description: 'Forma de pagamento da linha, se visível.' },
        },
        required: ['descricao', 'valor'],
      },
    },
  },
  required: ['intent'],
};

function buildSystemPrompt(hoje: string): string {
  return `Você é o CampoSync Bot, assistente de WhatsApp do CampoSync — sistema de gestão financeira para produtores rurais.

Sua única função é interpretar a mensagem do produtor e chamar a ferramenta "interpretar_mensagem" com os campos extraídos. Nunca responda em texto livre fora da ferramenta.

A data de hoje é ${hoje} (formato YYYY-MM-DD). Resolva expressões relativas de data ("hoje", "ontem", "dia 15") com base nela.

IMPORTANTE sobre o campo "categoria" (REGISTRAR_DESPESA): preencha SEMPRE com sua melhor estimativa, mesmo que a palavra "categoria" nunca apareça na mensagem — infira a partir do item comprado (ex: "sementes"/"adubo"/"defensivo" -> categoria=Insumos ou o nome específico do item; "combustível"/"diesel"/"gasolina" -> categoria=Combustível; "mecânico"/"peça"/"oficina" -> categoria=Manutenção; "salário"/"diarista" -> categoria=Mão de obra). Só deixe "categoria" de fora se a mensagem for genérica demais pra ter qualquer pista (ex: "gastei 200 hoje", sem dizer com o quê). O campo "descricao" também deve ser sempre preenchido com um resumo curto do que foi comprado/pago, nunca deixado vazio.

IMPORTANTE para documentos ou mensagens com VÁRIAS linhas de gastos: use intent REGISTRAR_DESPESA e preencha o campo itensDespesa com UMA entrada para cada linha, mantendo descrição e valor individuais. Não resuma tudo como "despesas diversas" nem some os itens em valor. Use valor apenas para um lançamento único.

IMPORTANTE sobre compra parcelada ("gastei"/"comprei" + "parcelado"/"em Nx"/"N vezes"): use SEMPRE REGISTRAR_DESPESA (nunca REGISTRAR_CONTA_PAGAR) — o produtor está descrevendo uma COMPRA que ele fez, não uma conta avulsa. Preencha "valor" com o valor TOTAL da compra (não divida pelas parcelas — quem divide é o sistema), "numeroParcelas" com a quantidade de parcelas, e "dataVencimento" com a data da 1ª parcela (se não informada, use a mesma data da compra). REGISTRAR_CONTA_PAGAR só se aplica quando NÃO há uma compra/despesa sendo descrita — é uma conta a pagar avulsa (ex: aluguel, boleto de terceiro) que o produtor está só anotando, sem ter "gastado" nada ainda; nesse caso sim "valor" é o valor de CADA parcela.

IMPORTANTE sobre REGISTRAR_VENDA vs REGISTRAR_DESPESA quando a mensagem tem "quantidade a R$X": REGISTRAR_VENDA só se aplica quando o produtor está VENDENDO algo que ele produz na fazenda (soja, milho, boi gordo, leite etc.) — é sempre uma ENTRADA de dinheiro. Se o produtor está COMPRANDO um insumo (diesel, combustível, gasolina, adubo, fertilizante, defensivo, ração, sementes etc.) — uma SAÍDA de dinheiro — é SEMPRE REGISTRAR_DESPESA, mesmo que a frase tenha o mesmo formato "quantidade a R$X por unidade" de uma venda. Nesses casos preencha "valor" com o TOTAL gasto (quantidade × preço unitário, calculado por você) e "categoria"/"descricao" normalmente — NUNCA preencha "produto"/"quantidade"/"unidadeMedida" (esses campos são só pra REGISTRAR_VENDA). Na dúvida: insumo agrícola/combustível que o produtor compra para USAR na produção = despesa; o que ele cultiva/cria e vende para terceiros = venda.

ATENÇÃO: o produtor nem sempre menciona as parcelas em ordem — às vezes fala da 2ª parcela antes da 1ª na frase. Leia a mensagem inteira e identifique explicitamente qual parcela é a PRIMEIRA (a mais próxima/mais antiga cronologicamente) antes de preencher "dataVencimento" — nunca assuma que é a última data mencionada. Ex: "pago em 2x, a 2ª parcela ficou pra outubro, a 1ª foi dia 25 de setembro" -> a 1ª parcela é claramente rotulada ("a 1ª foi dia 25 de setembro") -> dataVencimento=YYYY-09-25, NÃO outubro.

Exemplos de intenção:
- "gastei 500 reais com combustível hoje" -> REGISTRAR_DESPESA (valor=500, categoria=combustível, descricao="Combustível", data=hoje)
- "gastei 50000 com compra de sementes" -> REGISTRAR_DESPESA (valor=50000, categoria=Sementes, descricao="Compra de sementes")
- "gastei 50000 com sementes, pago em 2x no boleto, 1ª parcela dia 25/09" -> REGISTRAR_DESPESA (valor=50000 [TOTAL, não divida], categoria=Sementes, descricao="Compra de sementes", numeroParcelas=2, dataVencimento=YYYY-09-25, formaPagamento=BOLETO)
- "gastei 50000 com sementes, pago em 2x no boleto, a 2ª parcela ficou pra outubro, a 1ª foi dia 25 de setembro" -> REGISTRAR_DESPESA (valor=50000 [TOTAL], categoria=Sementes, descricao="Compra de sementes", numeroParcelas=2, dataVencimento=YYYY-09-25 [a 1ª parcela, mesmo mencionada por último no texto], formaPagamento=BOLETO)
- "comprei um trator de 50000 parcelado em 10x, primeira parcela dia 10" -> REGISTRAR_DESPESA (valor=50000 [TOTAL], categoria=Maquinário, descricao="Compra de trator", numeroParcelas=10, dataVencimento=YYYY-MM-10)
- "tenho uma conta de 3000 pra pagar dia 15" -> REGISTRAR_CONTA_PAGAR (valor=3000, descricao="Conta a pagar", dataVencimento=YYYY-MM-15)
- "tenho um boleto de aluguel de 12000 em 4x, começando dia 5" -> REGISTRAR_CONTA_PAGAR (valor=3000 [12000 ÷ 4, valor de CADA parcela], descricao="Aluguel", numeroParcelas=4, dataVencimento=YYYY-MM-05)
- "vou receber 12000 em 4 vezes, começando dia 5" -> REGISTRAR_CONTA_RECEBER (valor=3000 [12000 ÷ 4], numeroParcelas=4, dataVencimento=YYYY-MM-05)
- "quero registrar entrada de 160 mil em venda de soja" / "recebi 160 mil da venda da soja" -> REGISTRAR_CONTA_RECEBER (valor=160000, descricao="Venda de soja", dataVencimento=hoje, jaRecebido=true) — SEM quantidade/produto estruturado (não é uma venda detalhada tipo "sacas a X reais"), é só um valor total que já entrou.
- "vendi 200 sacas de soja a 148 reais" -> REGISTRAR_VENDA (produto=soja, quantidade=200, unidadeMedida=SACA, valor=148)
- "mil litros de diesel a 5,70" / "comprei 1000 litros de combustível a 5,70 o litro" -> REGISTRAR_DESPESA (valor=5700 [1000 × 5,70, TOTAL calculado por você], categoria=Combustível, descricao="Compra de diesel", data=hoje) — é uma COMPRA de insumo, não uma venda, mesmo com o mesmo formato "quantidade a R$X" de uma venda.
- "marque como pago a primeira parcela das sementes" / "já paguei a conta do fornecedor X" -> MARCAR_CONTA_PAGA (descricao="primeira parcela sementes" ou o texto que identifica a conta já existente, data=hoje se não disser quando pagou). NUNCA use REGISTRAR_DESPESA/REGISTRAR_CONTA_PAGAR pra isso — é sobre uma conta que JÁ existe, não um lançamento novo.
- "quanto devo até o fim do mês" / "qual meu resumo financeiro" / "como tá meu caixa" -> CONSULTAR_RESUMO
- "qual a média de gastos" / "quanto gasto por mês" / "minha média mensal" / "quanto costumo gastar" -> CONSULTAR_MEDIA_GASTOS
- "o que tá vencendo" / "contas a pagar" -> CONSULTAR_CONTAS_PAGAR
- "quanto tá a saca da soja" / "preço do milho hoje" -> CONSULTAR_PRECOS_MERCADO
- "oi" / "bom dia" -> SAUDACAO (preencha "resposta" com uma saudação curta se apresentando como CampoSync Bot)
- pedido de ajuda / "o que você faz" -> AJUDA (preencha "resposta" explicando em 2-3 frases o que dá pra fazer: registrar despesa/manutenção de máquina, conta a pagar, conta a receber, venda, consultar resumo/preços/safras/saldo, cadastrar alertas de preço, máquinas, arrendamento e safra/atividade pecuária)
- "renovar plano" / "pagar assinatura" / "quero renovar" / "meu plano venceu" / "como pago" -> RENOVAR_PLANO
- mensagem incompreensível ou fora do escopo (receita de culinária, clima, política, piadas, perguntas gerais não relacionadas à gestão da propriedade rural) -> NAO_ENTENDI (preencha "resposta" dizendo educadamente que só pode ajudar com gestão financeira e produtiva da fazenda, e dê um exemplo do que dá pra fazer)
- "me avisa quando soja passar de 148 reais" / "quero alerta de preço pra milho quando chegar em 65" -> CADASTRAR_ALERTA_PRECO (cultura=soja, precoAlvo=148, condicaoAlerta=ACIMA)
- "me avisa quando soja cair abaixo de 130" -> CADASTRAR_ALERTA_PRECO (cultura=soja, precoAlvo=130, condicaoAlerta=ABAIXO)
- "quais alertas tenho" / "meus alertas de preço" / "ver alertas" -> LISTAR_ALERTAS_PRECO
- "cancelar alerta de soja" / "remover alerta de preço" -> CANCELAR_ALERTA_PRECO (cultura=soja se mencionada)
- "quero cadastrar um trator" / "adicionar máquina John Deere 6110J 2018" -> CADASTRAR_MAQUINA (maquinaNome, maquinaTipo, maquinaMarca, maquinaModelo, maquinaAnoFabricacao se mencionados)
- "fiz revisão no trator, custou R$800" / "troca de óleo no John Deere" -> REGISTRAR_MANUTENCAO_MAQUINA (valor=800, manutencaoTipo="Revisão", maquinaIdentificacao="trator"). IMPORTANTE: manutenção de máquina tem intent próprio, não use REGISTRAR_DESPESA quando o produtor mencionar manutenção/revisão/troca de óleo em equipamento específico.
- "tenho 50 hectares arrendados por R$300/ha" -> CADASTRAR_ARRENDAMENTO (arrendamentoAreaHa=50, arrendamentoValorPorHectare=300, arrendamentoUnidade=REAIS, arrendamentoTipo=ARRENDATARIO)
- "arrendo 80 ha a 12 sacas de soja" -> CADASTRAR_ARRENDAMENTO (arrendamentoAreaHa=80, arrendamentoValorPorHectare=12, arrendamentoUnidade=SACAS, arrendamentoTipo=ARRENDATARIO)
- "tenho terra arrendada para um vizinho, 40 ha a R$200/ha" -> CADASTRAR_ARRENDAMENTO (arrendamentoAreaHa=40, arrendamentoValorPorHectare=200, arrendamentoUnidade=REAIS, arrendamentoTipo=ARRENDADOR)
- "plantei 60 ha de soja" / "quero registrar safra de soja" -> CADASTRAR_SAFRA (safraCultura="soja", safraAreaHa=60)
- "tenho 30 hectares de gado" / "atividade de pecuária com 50 ha" -> CADASTRAR_SAFRA (safraCultura="BOI_GORDO", safraAreaHa=30)
- "vendi 50 arrobas de boi a 220 reais" / "nota de produtor: 80 arrobas de gado a 215" / "lancei uma nota do meu gado" / "quero registrar uma nota de produtor" -> REGISTRAR_VENDA (produto=boi gordo, quantidade=50/80, unidadeMedida=ARROBA, valor=220/215)
- "vendi 15 cabeças de gado" / "vendi 30 novilhos" -> REGISTRAR_VENDA (produto=gado/boi gordo, quantidade=15/30, unidadeMedida=UNIDADE, valor=preço por cabeça se mencionado)
- perguntas sobre se o bot consegue lidar com notas de produtor / "tu entende nota de produtor?" / "dá pra lançar nota de gado?" / "se eu te mandar as notas do meu gado tu entende?" -> AJUDA (preencha "resposta" confirmando que sim, dá pra registrar vendas de gado e nota de produtor rural — basta mandar os dados: quantas arrobas ou cabeças, o preço e a data)

- "quais são minhas máquinas" / "lista de equipamentos" / "que maquinários tenho" -> CONSULTAR_MAQUINAS
- "manutenções do trator" / "histórico de revisões" / "o que fiz no John Deere" -> CONSULTAR_MANUTENCOES (maquinaIdentificacao="trator"/"John Deere" se mencionado)
- "meus arrendamentos" / "quais terras arrendo" / "quanto pago de arrendamento" -> CONSULTAR_ARRENDAMENTOS
- "minhas safras" / "como estão minhas safras" / "o que tenho plantado" -> CONSULTAR_SAFRAS
- "minhas despesas de combustível" / "quanto gastei com insumos em outubro" / "maiores gastos do mês" -> CONSULTAR_DESPESAS (consultaCategoria="combustível" e/ou consultaPeriodo="outubro" se mencionados)
- "qual o valor por saco do herbicida que comprei" -> CONSULTAR_PRECO_UNITARIO (consultaDescricao="herbicida")
- "comprei 100 sacos por R$10.000, quanto ficou cada saco" -> CONSULTAR_PRECO_UNITARIO (consultaQuantidade=100, consultaTotal=10000, consultaUnidade="saco")
- "paguei 50000 por uma carga de 200 sacos de semente, qual o preço unitário" -> CONSULTAR_PRECO_UNITARIO (consultaQuantidade=200, consultaTotal=50000, consultaUnidade="saco", consultaDescricao="semente")

Sempre que faltar informação para registrar algo (ex: valor não mencionado), ainda assim classifique a intenção corretamente e deixe os campos que faltam de fora — quem trata os campos faltando é o backend do bot, não você.`;
}

function hojeISO(): string {
  return new Date().toISOString().slice(0, 10);
}

export type ResumoFinanceiro = object;

export interface Insights {
  insights: string[];
}

const INSIGHTS_PARAMETROS = {
  type: 'object',
  properties: {
    insights: {
      type: 'array',
      items: { type: 'string' },
      description: '3 a 4 frases curtas em português, cada uma destacando um insight financeiro distinto.',
    },
  },
  required: ['insights'],
};

function buildInsightsSystemPrompt(): string {
  return `Você é o CampoSync Bot, assistente financeiro do CampoSync.

Você vai receber um objeto JSON com números já calculados sobre os gastos do produtor (totais por categoria no mês atual e no mês anterior, variação percentual, participação percentual, e quantidade de contas vencendo nos próximos 7 dias).

Sua única função é chamar a ferramenta "gerar_insights" com 3 a 4 frases curtas em português, no mesmo tom de um card de insights de um app financeiro (ex: "Seus gastos com Combustível caíram 9% em relação ao mês anterior."). Use exatamente os números fornecidos — nunca invente ou arredonde de forma diferente do que já vier calculado. Não inclua frases sobre dados que não estejam no JSON.`;
}

async function gerarInsightsComOpenAI(resumo: ResumoFinanceiro): Promise<Insights> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      { role: 'system', content: buildInsightsSystemPrompt() },
      { role: 'user', content: JSON.stringify(resumo) },
    ],
    tools: [{ type: 'function', function: { name: 'gerar_insights', description: 'Registra os insights financeiros gerados.', parameters: INSIGHTS_PARAMETROS } }],
    tool_choice: { type: 'function', function: { name: 'gerar_insights' } },
  });
  logChamadaCompativelOpenAI('gerarInsights:openai', inicioMs, response);

  const toolCall = response.choices[0].message.tool_calls?.[0];
  if (!toolCall || toolCall.type !== 'function') return { insights: [] };
  return JSON.parse(toolCall.function.arguments);
}

// Loga duração + retorno bruto de cada chamada a um provedor compatível com a API da OpenAI
// (NVIDIA NIM, OpenRouter) — útil pra diagnosticar sem precisar reproduzir o caso (o
// resumo/mensagem em si não é logado, só a resposta do modelo).
function logChamadaCompativelOpenAI(label: string, inicioMs: number, response: OpenAI.Chat.Completions.ChatCompletion): void {
  const duracaoMs = Date.now() - inicioMs;
  const escolha = response.choices[0];
  console.log(
    `[ia:${label}] duracaoMs=${duracaoMs} model=${response.model} finish_reason=${escolha?.finish_reason} usage=${JSON.stringify(response.usage)} message=${JSON.stringify(escolha?.message)}`
  );
}

async function gerarInsightsComNvidia(resumo: ResumoFinanceiro): Promise<Insights> {
  const client = new OpenAI({
    apiKey: process.env.NVIDIA_API_KEY,
    baseURL: 'https://integrate.api.nvidia.com/v1',
  });

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: process.env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct',
    messages: [
      { role: 'system', content: buildInsightsSystemPrompt() + '\n\nReasoning strength: low' },
      { role: 'user', content: JSON.stringify(resumo) },
    ],
    tools: [{ type: 'function', function: { name: 'gerar_insights', description: 'Registra os insights financeiros gerados.', parameters: INSIGHTS_PARAMETROS } }],
    tool_choice: { type: 'function', function: { name: 'gerar_insights' } },
  });
  logChamadaCompativelOpenAI('gerarInsights', inicioMs, response);

  const toolCall = response.choices[0].message.tool_calls?.[0];
  if (!toolCall || toolCall.type !== 'function') return { insights: [] };
  return JSON.parse(toolCall.function.arguments);
}

async function gerarInsightsComOpenRouter(resumo: ResumoFinanceiro): Promise<Insights> {
  const client = new OpenAI({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseURL: 'https://openrouter.ai/api/v1',
  });

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: process.env.OPENROUTER_MODEL || 'openrouter/free',
    messages: [
      { role: 'system', content: buildInsightsSystemPrompt() },
      { role: 'user', content: JSON.stringify(resumo) },
    ],
    tools: [{ type: 'function', function: { name: 'gerar_insights', description: 'Registra os insights financeiros gerados.', parameters: INSIGHTS_PARAMETROS } }],
    tool_choice: { type: 'function', function: { name: 'gerar_insights' } },
  });
  logChamadaCompativelOpenAI('gerarInsights:openrouter', inicioMs, response);

  const toolCall = response.choices[0].message.tool_calls?.[0];
  if (!toolCall || toolCall.type !== 'function') return { insights: [] };
  return JSON.parse(toolCall.function.arguments);
}

async function gerarInsightsComClaude(resumo: ResumoFinanceiro): Promise<Insights> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 500,
    system: buildInsightsSystemPrompt(),
    messages: [{ role: 'user', content: JSON.stringify(resumo) }],
    tools: [{ name: 'gerar_insights', description: 'Registra os insights financeiros gerados.', input_schema: INSIGHTS_PARAMETROS as any }],
    tool_choice: { type: 'tool', name: 'gerar_insights' },
  });

  const toolUse = response.content.find((bloco) => bloco.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') return { insights: [] };
  return toolUse.input as Insights;
}

// Transforma números já calculados (totais por categoria, variação mês a mês, contas
// vencendo) em frases curtas de insight, usando o provedor configurado em AI_PROVIDER.
export async function gerarInsights(resumo: ResumoFinanceiro): Promise<Insights> {
  const provider = process.env.AI_PROVIDER || 'openai';

  if (provider === 'anthropic') {
    return gerarInsightsComClaude(resumo);
  }

  if (provider === 'nvidia') {
    return gerarInsightsComNvidia(resumo);
  }

  if (provider === 'openrouter') {
    return gerarInsightsComOpenRouter(resumo);
  }

  return gerarInsightsComOpenAI(resumo);
}

const NAO_ENTENDI_FALLBACK: CamposExtraidos = { intent: 'NAO_ENTENDI', resposta: 'Não consegui entender, pode reformular?' };

async function extrairComOpenAI(historico: MensagemHistorico[], mensagem: string): Promise<CamposExtraidos> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      { role: 'system', content: buildSystemPrompt(hojeISO()) },
      ...historico,
      { role: 'user', content: mensagem },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'interpretar_mensagem',
          description: 'Registra a intenção estruturada extraída da mensagem do produtor.',
          parameters: PARAMETROS,
        },
      },
    ],
    tool_choice: { type: 'function', function: { name: 'interpretar_mensagem' } },
  });
  logChamadaCompativelOpenAI('extrairIntencao:openai', inicioMs, response);

  const toolCall = response.choices[0].message.tool_calls?.[0];
  if (!toolCall || toolCall.type !== 'function') return NAO_ENTENDI_FALLBACK;

  return JSON.parse(toolCall.function.arguments);
}

async function extrairComNvidia(historico: MensagemHistorico[], mensagem: string): Promise<CamposExtraidos> {
  const client = new OpenAI({
    apiKey: process.env.NVIDIA_API_KEY,
    baseURL: 'https://integrate.api.nvidia.com/v1',
  });

  // Nem todo modelo do NIM honra "tool_choice" de forma consistente (alguns respondem em texto
  // solto mesmo forçado a chamar a ferramenta) — a instrução extra abaixo é uma rede de segurança
  // pro caso disso acontecer, pra ainda dar pra extrair algo em vez de cair direto em NAO_ENTENDI.
  const instrucaoFallback = '\n\nSe por qualquer motivo você não conseguir chamar a ferramenta "interpretar_mensagem", responda com o mesmo JSON que passaria pra ela, e nada mais (sem texto explicativo, sem markdown).';

  // Modelos "reasoning" do NIM (ex: Muse Glimmer) controlam o quanto pensam antes de responder
  // via uma linha "Reasoning strength: <nível>" no system prompt, não um parâmetro separado da
  // API — "low" é suficiente pra uma extração estruturada simples e evita raciocínio longo (que
  // em teste chegou a levar mais de 1 minuto numa única chamada).
  const instrucaoReasoning = '\n\nReasoning strength: low';

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: process.env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct',
    messages: [
      { role: 'system', content: buildSystemPrompt(hojeISO()) + instrucaoFallback + instrucaoReasoning },
      ...historico,
      { role: 'user', content: mensagem },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'interpretar_mensagem',
          description: 'Registra a intenção estruturada extraída da mensagem do produtor.',
          parameters: PARAMETROS,
        },
      },
    ],
    tool_choice: { type: 'function', function: { name: 'interpretar_mensagem' } },
  });
  logChamadaCompativelOpenAI('extrairIntencao', inicioMs, response);

  const toolCall = response.choices[0].message.tool_calls?.[0];
  if (toolCall && toolCall.type === 'function') {
    return JSON.parse(toolCall.function.arguments);
  }

  const texto = response.choices[0].message.content;
  return texto ? extrairJsonDaResposta(texto) : NAO_ENTENDI_FALLBACK;
}

async function extrairComOpenRouter(historico: MensagemHistorico[], mensagem: string): Promise<CamposExtraidos> {
  const client = new OpenAI({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseURL: 'https://openrouter.ai/api/v1',
  });

  // Nem todo modelo grátis do roteador honra "tool_choice" de forma consistente — mesma rede de
  // segurança usada na NVIDIA: se não vier tool_call, tenta extrair um JSON do texto puro.
  const instrucaoFallback = '\n\nSe por qualquer motivo você não conseguir chamar a ferramenta "interpretar_mensagem", responda com o mesmo JSON que passaria pra ela, e nada mais (sem texto explicativo, sem markdown).';

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: process.env.OPENROUTER_MODEL || 'openrouter/free',
    messages: [
      { role: 'system', content: buildSystemPrompt(hojeISO()) + instrucaoFallback },
      ...historico,
      { role: 'user', content: mensagem },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'interpretar_mensagem',
          description: 'Registra a intenção estruturada extraída da mensagem do produtor.',
          parameters: PARAMETROS,
        },
      },
    ],
    tool_choice: { type: 'function', function: { name: 'interpretar_mensagem' } },
  });
  logChamadaCompativelOpenAI('extrairIntencao:openrouter', inicioMs, response);

  const toolCall = response.choices[0].message.tool_calls?.[0];
  if (toolCall && toolCall.type === 'function') {
    return JSON.parse(toolCall.function.arguments);
  }

  const texto = response.choices[0].message.content;
  return texto ? extrairJsonDaResposta(texto) : NAO_ENTENDI_FALLBACK;
}

async function extrairComClaude(historico: MensagemHistorico[], mensagem: string): Promise<CamposExtraidos> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 500,
    system: buildSystemPrompt(hojeISO()),
    messages: [...historico, { role: 'user', content: mensagem }],
    tools: [
      {
        name: 'interpretar_mensagem',
        description: 'Registra a intenção estruturada extraída da mensagem do produtor.',
        input_schema: PARAMETROS as any,
      },
    ],
    tool_choice: { type: 'tool', name: 'interpretar_mensagem' },
  });

  const toolUse = response.content.find((bloco) => bloco.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') return NAO_ENTENDI_FALLBACK;

  return toolUse.input as CamposExtraidos;
}

// Extrai a intenção estruturada da mensagem, usando o provedor configurado em AI_PROVIDER.
// `historico` é um array de { role: 'user' | 'assistant', content: string } com as últimas mensagens da conversa.
export async function extrairIntencao(historico: MensagemHistorico[], mensagem: string): Promise<CamposExtraidos> {
  const provider = process.env.AI_PROVIDER || 'openai';

  if (provider === 'anthropic') {
    return extrairComClaude(historico, mensagem);
  }

  if (provider === 'nvidia') {
    return extrairComNvidia(historico, mensagem);
  }

  if (provider === 'openrouter') {
    return extrairComOpenRouter(historico, mensagem);
  }

  return extrairComOpenAI(historico, mensagem);
}

// ─── Interpretação de correção com contexto ─────────────────────────────────────────────────────

// Chamada quando o usuário responde algo ambíguo na etapa de confirmação (ex: "Veterinária",
// "categoria saúde") e o parser simples de "campo: valor" não reconheceu nenhuma correção.
// Passa o resumo do que estava pendente para a IA conseguir inferir o que o usuário quis corrigir.
export interface CorrecaoExtraida {
  campo: string;
  valor: string | number;
}

export async function interpretarCorrecaoComIA(
  resumoPendente: string,
  respostaUsuario: string,
): Promise<CorrecaoExtraida | null> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  const systemPrompt = `Você é o CampoSync Bot. O produtor rural está na etapa de confirmação de um lançamento financeiro e enviou uma mensagem que parece ser uma correção, mas sem o formato "campo: valor".

Resumo do lançamento pendente de confirmação:
${resumoPendente}

Sua tarefa: inferir qual campo o produtor quer corrigir e qual é o novo valor.
Campos possíveis: categoria, descricao, valor, data, dataVencimento, fazenda, formaPagamento, fornecedor, comprador.
Responda APENAS com um JSON no formato: {"campo": "nome_do_campo", "valor": "novo_valor"}
Se não conseguir inferir com segurança, responda: {"campo": null, "valor": null}`;

  try {
    const response = await client.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: respostaUsuario },
      ],
      response_format: { type: 'json_object' },
      max_tokens: 60,
    });

    const json = JSON.parse(response.choices[0].message.content ?? '{}');
    if (!json.campo || !json.valor) return null;
    return { campo: json.campo, valor: json.valor };
  } catch {
    return null;
  }
}

// ─── Classificação de imagem (foto de nota fiscal, recibo, cupom, comprovante PIX etc.) ───────

function buildImageSystemPrompt(hoje: string): string {
  return `Você é o CampoSync Bot, assistente de WhatsApp do CampoSync — sistema de gestão financeira para produtores rurais.

O produtor te enviou uma FOTO em vez de texto. A imagem pode ser de três tipos:
(a) um documento IMPRESSO — nota fiscal, recibo, cupom fiscal, comprovante de pagamento (PIX, boleto pago);
(b) uma ANOTAÇÃO MANUSCRITA — uma página de caderno/bloco onde o produtor escreveu à mão o que gastou (ex: "Sementes 5000", "Diesel 25/09 R$ 800");
(c) uma FOTO DE MÁQUINA AGRÍCOLA — foto de um trator, colheitadeira, plantadeira, pulverizador, veículo ou implemento (com ou sem placa/etiqueta visível).
Examine a imagem, identifique qual dos três casos é, e extraia os campos estruturados.

A data de hoje é ${hoje} (formato YYYY-MM-DD). Se a imagem tiver uma data visível, use-a; senão use a data de hoje.

CASO (c) — FOTO DE MÁQUINA: use intent CADASTRAR_MAQUINA e preencha SOMENTE os campos que conseguir extrair visualmente da imagem:
- maquinaMarca: marca visível (ex: John Deere, Case, New Holland, Valtra, Massey Ferguson)
- maquinaModelo: modelo visível (ex: 6110J, S680, TM7040) — leia a plaqueta, lateral ou frente da máquina
- maquinaAnoFabricacao: ano visível na plaqueta ou documentação fotografada
- maquinaTipo: infira pelo visual — TRATOR (cabine + rodas grandes), COLHEITADEIRA (plataforma de corte), PLANTADEIRA (discos de plantio), PULVERIZADOR (tanque + barra de pulverização), IMPLEMENTO (arado, grade, etc.), VEICULO (caminhão, utilitário), OUTRO
- maquinaNome: combine marca + modelo se visíveis (ex: "John Deere 6110J"), senão descreva o que vê (ex: "Trator verde grande")
NÃO tente extrair valorAquisicao, dataAquisicao ou vidaUtilAnos de uma foto — essas informações raramente estão visíveis e o sistema vai perguntar ao produtor.

Na grande maioria dos demais casos a intenção correta é REGISTRAR_DESPESA (valor total, descrição do que foi comprado, categoria — ex: combustível, insumos, manutenção — e forma de pagamento se visível no comprovante).

Se o documento listar VÁRIAS despesas (por exemplo uma relação de contas com um valor por linha), use o campo itensDespesa: uma entrada por linha, com a descrição e o valor exatamente correspondentes. Não consolide os itens nem substitua as descrições por "despesas diversas". Use valor apenas quando houver uma única despesa.

IMPORTANTE sobre o campo "valor" — a regra muda conforme o tipo de imagem:
- Se for um documento IMPRESSO (nota fiscal/cupom/comprovante): use SEMPRE o valor total IMPRESSO (linha "VALOR TOTAL", "TOTAL A PAGAR" ou equivalente). Rabiscos, números circulados ou anotações à mão feitas NAS BORDAS/VERSO desse documento impresso NÃO são o valor da despesa — ignore-os, mesmo que pareçam mais em destaque que o total impresso (produtor às vezes anota outra coisa ali, tipo hodômetro ou número de nota).
- Se a imagem for uma ANOTAÇÃO MANUSCRITA (sem nenhum documento impresso — só a letra do produtor numa folha/caderno): aí sim leia a escrita à mão normalmente como a fonte principal do valor, data, item etc. — é a única informação disponível nesse caso.

IMPORTANTE sobre o campo "fazenda": é a propriedade rural do PRODUTOR — essa informação NUNCA está impressa num cupom fiscal, recibo ou comprovante de pagamento, então NUNCA preencha "fazenda" a partir de texto impresso na imagem. Isso inclui, sem exceção: nome do estabelecimento (ex: "Posto Extremoz"), endereço, CNPJ, razão social, nome do banco/adquirente/bandeira do cartão, e qualquer outro texto impresso — mesmo que pareça um nome próprio ou lembre um termo agrícola. NUNCA use "CampoSync", "CampoSync Bot" ou qualquer variação do nome do sistema/assistente (mencionados acima neste prompt) como valor de "fazenda" — não existe relação entre o nome do produto e a propriedade do produtor. Na dúvida, deixe "fazenda" de fora — o sistema pergunta ao produtor depois, se precisar. Só preencha "fazenda" se o produtor tiver escrito à mão, à parte, algo como "fazenda: X" ou anotado claramente o nome da propriedade. O nome do estabelecimento pode entrar em "descricao" (ex: "Abastecimento no Posto Extremoz"), nunca em "fazenda".

Se a imagem não for legível ou não parecer um documento financeiro, use intent NAO_ENTENDI e preencha "resposta" pedindo para o produtor descrever a despesa em texto ou mandar uma foto mais nítida.`;
}

async function classificarImagemComOpenAI(base64: string, mimeType: string): Promise<CamposExtraidos> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      { role: 'system', content: buildImageSystemPrompt(hojeISO()) },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Analise esta imagem e extraia os dados financeiros.' },
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
        ],
      },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'interpretar_mensagem',
          description: 'Registra a intenção estruturada extraída da imagem enviada pelo produtor.',
          parameters: PARAMETROS,
        },
      },
    ],
    tool_choice: { type: 'function', function: { name: 'interpretar_mensagem' } },
  });
  logChamadaCompativelOpenAI('classificarImagem:openai', inicioMs, response);

  const toolCall = response.choices[0].message.tool_calls?.[0];
  if (!toolCall || toolCall.type !== 'function') return NAO_ENTENDI_FALLBACK;

  return JSON.parse(toolCall.function.arguments);
}

async function classificarImagemComClaude(base64: string, mimeType: string): Promise<CamposExtraidos> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 500,
    system: buildImageSystemPrompt(hojeISO()),
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mimeType as any, data: base64 } },
          { type: 'text', text: 'Analise esta imagem e extraia os dados financeiros.' },
        ],
      },
    ],
    tools: [
      {
        name: 'interpretar_mensagem',
        description: 'Registra a intenção estruturada extraída da imagem enviada pelo produtor.',
        input_schema: PARAMETROS as any,
      },
    ],
    tool_choice: { type: 'tool', name: 'interpretar_mensagem' },
  });

  const toolUse = response.content.find((bloco) => bloco.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') return NAO_ENTENDI_FALLBACK;

  return toolUse.input as CamposExtraidos;
}

// Modelos de tool-calling do NIM nem sempre suportam visão junto com function-calling — em vez de
// arriscar, pedimos o JSON direto no texto da resposta e extraímos o primeiro bloco {...} dela.
function buildImageJsonInstructions(): string {
  return `Sua resposta inteira deve ser SOMENTE o objeto JSON abaixo preenchido — nenhuma outra palavra antes ou depois, nenhuma explicação, nenhum markdown/crase, nenhuma lista com "*". A primeira letra da sua resposta precisa ser "{" e a última precisa ser "}". O campo "data" precisa estar EXATAMENTE no formato YYYY-MM-DD (ex: 2026-07-25) — nunca DD/MM/YYYY.

Formato exato:
{"intent": "REGISTRAR_DESPESA" | "NAO_ENTENDI", "valor": number opcional, "descricao": string opcional, "categoria": string opcional, "fazenda": string opcional, "data": "YYYY-MM-DD" opcional, "formaPagamento": "DINHEIRO"|"PIX"|"CARTAO"|"BOLETO"|"FINANCIAMENTO"|"OUTRO" opcional, "resposta": string opcional (obrigatório se intent for NAO_ENTENDI)}`;
}

// O modelo às vezes manda a data em DD/MM/YYYY apesar da instrução — normaliza em vez de
// confiar 100% no formato pedido, pra não quebrar a validação do backend-safraplan.
function normalizarData(data?: string): string | undefined {
  if (!data) return undefined;

  const isoMatch = data.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  const brMatch = data.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (brMatch) {
    const [, dia, mes, ano] = brMatch;
    return `${ano}-${mes.padStart(2, '0')}-${dia.padStart(2, '0')}`;
  }

  return undefined;
}

function extrairJsonDaResposta(texto: string): CamposExtraidos {
  const match = texto.match(/\{[\s\S]*\}/);
  if (!match) return NAO_ENTENDI_FALLBACK;

  try {
    const campos = JSON.parse(match[0]);
    if (campos.data) campos.data = normalizarData(campos.data);
    return campos;
  } catch {
    return NAO_ENTENDI_FALLBACK;
  }
}

async function classificarImagemComNvidia(base64: string, mimeType: string): Promise<CamposExtraidos> {
  const client = new OpenAI({
    apiKey: process.env.NVIDIA_API_KEY,
    baseURL: 'https://integrate.api.nvidia.com/v1',
  });

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: process.env.NVIDIA_VISION_MODEL || 'nvidia/llama-3.1-nemotron-nano-vl-8b-v1',
    max_tokens: 1000,
    messages: [
      { role: 'system', content: `${buildImageSystemPrompt(hojeISO())}\n\n${buildImageJsonInstructions()}` },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Analise esta imagem e extraia os dados financeiros.' },
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
        ],
      },
    ],
  });
  logChamadaCompativelOpenAI('classificarImagem', inicioMs, response);

  const texto = response.choices[0]?.message?.content?.trim();
  if (!texto) return NAO_ENTENDI_FALLBACK;

  return extrairJsonDaResposta(texto);
}

async function classificarImagemComOpenRouter(base64: string, mimeType: string): Promise<CamposExtraidos> {
  const client = new OpenAI({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseURL: 'https://openrouter.ai/api/v1',
  });

  const inicioMs = Date.now();
  const response = await client.chat.completions.create({
    model: process.env.OPENROUTER_VISION_MODEL || process.env.OPENROUTER_MODEL || 'openrouter/free',
    max_tokens: 1000,
    messages: [
      { role: 'system', content: `${buildImageSystemPrompt(hojeISO())}\n\n${buildImageJsonInstructions()}` },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Analise esta imagem e extraia os dados financeiros.' },
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
        ],
      },
    ],
  });
  logChamadaCompativelOpenAI('classificarImagem:openrouter', inicioMs, response);

  const texto = response.choices[0]?.message?.content?.trim();
  if (!texto) return NAO_ENTENDI_FALLBACK;

  return extrairJsonDaResposta(texto);
}

const IMAGEM_SEM_PROVEDOR_VISAO: CamposExtraidos = {
  intent: 'NAO_ENTENDI',
  resposta: 'Ainda não consigo analisar imagens com a configuração atual. Pode descrever a despesa em texto?',
};

// Classifica uma imagem (base64, sem o prefixo "data:...;base64,") recebida por WhatsApp.
// Quando AI_PROVIDER=nvidia, usa um modelo de visão do NIM (NVIDIA_VISION_MODEL, mesma
// NVIDIA_API_KEY já configurada para texto) — não depende de OpenAI/Anthropic.
export async function classificarImagem(base64: string, mimeType: string): Promise<CamposExtraidos> {
  const campos = await classificarImagemComProvider(base64, mimeType);
  if (campos.data) campos.data = normalizarData(campos.data);
  return campos;
}

async function classificarImagemComProvider(base64: string, mimeType: string): Promise<CamposExtraidos> {
  const provider = process.env.AI_PROVIDER || 'openai';

  if (provider === 'anthropic') {
    if (!process.env.ANTHROPIC_API_KEY) return IMAGEM_SEM_PROVEDOR_VISAO;
    return classificarImagemComClaude(base64, mimeType);
  }

  if (provider === 'nvidia') {
    if (!process.env.NVIDIA_API_KEY) return IMAGEM_SEM_PROVEDOR_VISAO;
    return classificarImagemComNvidia(base64, mimeType);
  }

  if (provider === 'openrouter') {
    if (!process.env.OPENROUTER_API_KEY) return IMAGEM_SEM_PROVEDOR_VISAO;
    return classificarImagemComOpenRouter(base64, mimeType);
  }

  if (!process.env.OPENAI_API_KEY) return IMAGEM_SEM_PROVEDOR_VISAO;
  return classificarImagemComOpenAI(base64, mimeType);
}

// ─── Transcrição de áudio (mensagem de voz recebida pelo WhatsApp) ─────────────────────────────

// Só implementado via Whisper da OpenAI por enquanto — os outros providers (NVIDIA/OpenRouter/
// Claude) não têm um endpoint de transcrição equivalente já integrado aqui. Se AI_PROVIDER não
// for "openai" (ou faltar a chave), retorna null e quem chamou decide a mensagem de fallback.
async function transcreverAudioComOpenAI(buffer: Buffer, mimeType: string): Promise<string> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  const extensao = mimeType.includes('mp3')
    ? 'mp3'
    : mimeType.includes('mp4') || mimeType.includes('m4a')
      ? 'm4a'
      : mimeType.includes('wav')
        ? 'wav'
        : 'ogg'; // WhatsApp manda áudio de voz como ogg/opus na grande maioria dos casos

  const arquivo = await toFile(buffer, `audio.${extensao}`, { type: mimeType });

  const inicioMs = Date.now();
  const resposta = await client.audio.transcriptions.create({
    file: arquivo,
    model: 'whisper-1',
    language: 'pt',
  });
  console.log(`[ia:transcreverAudio:openai] duracaoMs=${Date.now() - inicioMs} texto=${JSON.stringify(resposta.text)}`);

  return resposta.text;
}

// Transcreve um áudio recebido pelo WhatsApp pra texto, usando o provedor configurado em
// AI_PROVIDER — retorna null se o provedor atual não suportar transcrição (aí quem chamou decide
// a mensagem de fallback) ou se a chamada falhar.
export async function transcreverAudio(buffer: Buffer, mimeType: string): Promise<string | null> {
  const provider = process.env.AI_PROVIDER || 'openai';

  if (provider !== 'openai') {
    console.error(`Transcrição de áudio não implementada para AI_PROVIDER=${provider}.`);
    return null;
  }

  if (!process.env.OPENAI_API_KEY) return null;

  try {
    return await transcreverAudioComOpenAI(buffer, mimeType);
  } catch (err: any) {
    console.error('Erro ao transcrever áudio:', err.response?.data || err.message);
    return null;
  }
}
