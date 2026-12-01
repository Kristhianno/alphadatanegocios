/**
 * O que a IA de atendimento (WhatsApp, via n8n) pode fazer numa conta,
 * autenticada por chave de integração (ver IntegracaoService):
 *
 * - ler o portfólio (pacotes, kits, adicionais, com fotos/PDFs) e os
 *   materiais prontos de cada aba;
 * - registrar o contato no CRM (cria o lead pelo telefone ou atualiza o
 *   que já existe, anexando o resumo da conversa nas observações);
 * - consultar horários ocupados e marcar/cancelar visita ou reunião
 *   (vira um agendamento de verdade, com o contato como cliente);
 * - montar um pré-orçamento (evento em "orçamento" com os itens do
 *   portfólio escolhidos) para o dono REVISAR — a IA nunca marca o
 *   orçamento como enviado nem mexe nas etapas do funil.
 *
 * O contato é sempre identificado pelo telefone do WhatsApp. Tudo é
 * filtrado pela conta da chave: um id de outra conta é "não encontrado".
 */
import { z } from 'zod'
import type { Cliente } from '../config/database.config.js'
import type { ArmazenamentoObjetos } from '../utils/armazenamento-objetos.js'
import type { Agendamento } from '../models/Agendamento.js'
import type { ClienteFinal } from '../models/ClienteFinal.js'
import type { LeadCrm } from '../models/LeadCrm.js'
import { TIPOS_PORTFOLIO, type PortfolioItemComMidia } from '../models/PortfolioItem.js'
import type { Servico } from '../models/Servico.js'
import { AgendamentoRepository } from '../repositories/AgendamentoRepository.js'
import { ClienteRepository } from '../repositories/ClienteRepository.js'
import { LeadCrmRepository } from '../repositories/LeadCrmRepository.js'
import { ServicoRepository } from '../repositories/ServicoRepository.js'
import { AgendamentoService } from './AgendamentoService.js'
import { ClienteService } from './ClienteService.js'
import { CrmService } from './CrmService.js'
import { PortfolioService } from './PortfolioService.js'
import { SalaoFestasService } from './tipo-especifico/SalaoFestasService.js'
import type { AcessoIntegracao } from './IntegracaoService.js'
import { ErroNaoEncontrado, ErroProibido, ErroValidacao } from '../errors/AppError.js'
import { logger } from '../utils/logger.js'

// ---------------------------------------------------------------------
// Telefone: o WhatsApp manda "5511987654321" (às vezes sem o 9 do
// celular); o cadastro pode ter "(11) 98765-4321". Compara por DDD + os
// 8 últimos dígitos, que é o que sobra igual em todas as formas.
// ---------------------------------------------------------------------

/** Telefone nacional só com dígitos (10 ou 11), ou null se não der pra entender. */
export function normalizarTelefone(bruto: string): string | null {
  let digitos = bruto.split('@')[0]!.replace(/\D/g, '')
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith('55')) digitos = digitos.slice(2)
  return digitos.length === 10 || digitos.length === 11 ? digitos : null
}

/** Chave de comparação: DDD + 8 últimos dígitos. */
export function chaveTelefone(telefone: string | null | undefined): string | null {
  const nacional = telefone ? normalizarTelefone(telefone) : null
  return nacional ? nacional.slice(0, 2) + nacional.slice(-8) : null
}

/** "11987654321" → "(11) 98765-4321", o formato que a equipe digita. */
export function formatarTelefone(nacional: string): string {
  const ddd = nacional.slice(0, 2)
  const numero = nacional.slice(2)
  return `(${ddd}) ${numero.slice(0, numero.length - 4)}-${numero.slice(-4)}`
}

const telefone = z.string().trim().transform((valor, ctx) => {
  const nacional = normalizarTelefone(valor)
  if (!nacional) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Telefone inválido — envie o número do WhatsApp com DDD.' })
    return z.NEVER
  }
  return nacional
})
const nome = z.string().trim().min(2).max(120)
const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a data no formato AAAA-MM-DD.')

const schemaContato = z.object({
  telefone,
  nome: nome.optional(),
  /** Resumo do que a pessoa quer — vai anexado às observações do lead. */
  resumo: z.string().trim().max(1000).optional(),
  tipoEvento: z.string().trim().max(80).optional(),
  dataEvento: dataIso.optional(),
  convidados: z.number().int().nonnegative().optional(),
})

export const TIPOS_ATENDIMENTO = ['visita', 'reuniao'] as const
type TipoAtendimento = (typeof TIPOS_ATENDIMENTO)[number]

/** Serviço que cada tipo de atendimento usa (criado na conta na 1ª vez). */
const SERVICO_ATENDIMENTO: Record<TipoAtendimento, { nome: string; descricao: string; duracao: number }> = {
  visita: { nome: 'Visita (agendada pela IA)', descricao: 'Visita do cliente para conhecer o trabalho, marcada pelo atendimento no WhatsApp.', duracao: 60 },
  reuniao: { nome: 'Reunião (agendada pela IA)', descricao: 'Reunião para alinhar a festa, marcada pelo atendimento no WhatsApp.', duracao: 60 },
}

const schemaAgendar = z.object({
  telefone,
  nome,
  tipo: z.enum(TIPOS_ATENDIMENTO),
  dataHoraInicio: z.coerce.date(),
  duracaoMinutos: z.number().int().min(15).max(480).optional(),
  online: z.boolean().optional(),
  endereco: z.string().trim().max(300).optional(),
  observacoes: z.string().trim().max(1000).optional(),
})

const schemaCancelar = z.object({ telefone, motivo: z.string().trim().min(1).max(300).default('Cancelado pelo cliente no WhatsApp.') })

const TIPOS_EVENTO = ['aniversario', 'casamento', 'corporativo', 'formatura', 'confraternizacao', 'outro'] as const
const schemaPreOrcamento = z.object({
  telefone,
  nome,
  nomeEvento: z.string().trim().min(2).max(120),
  tipoEvento: z.enum(TIPOS_EVENTO),
  dataEvento: dataIso,
  numeroConvidados: z.number().int().positive().optional(),
  itens: z.array(z.object({ id: z.string().uuid(), quantidade: z.number().int().positive().max(100).default(1) })).max(30).default([]),
  local: z.string().trim().max(300).optional(),
  tema: z.string().trim().max(120).optional(),
  observacoes: z.string().trim().max(1000).optional(),
})

const ROTULO_TIPO_EVENTO: Record<(typeof TIPOS_EVENTO)[number], string> = {
  aniversario: 'Aniversário',
  casamento: 'Casamento',
  corporativo: 'Corporativo',
  formatura: 'Formatura',
  confraternizacao: 'Confraternização',
  outro: 'Outro',
}

const LIMITE_OBSERVACOES = 2000

/** Anexa uma linha datada às observações, mantendo as mais recentes dentro do limite da coluna. */
export function anexarObservacao(atual: string | null, linha: string, agora = new Date()): string {
  const data = agora.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  const nova = `[${data} · IA WhatsApp] ${linha}`.slice(0, LIMITE_OBSERVACOES)
  const junto = atual ? `${atual}\n${nova}` : nova
  return junto.length <= LIMITE_OBSERVACOES ? junto : junto.slice(junto.length - LIMITE_OBSERVACOES)
}

const moeda = (valor: number) => valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/** Portfólio no formato que a IA consome: só o que ela precisa, sem ids internos de arquivo. */
function itemParaIa(item: PortfolioItemComMidia) {
  return {
    id: item.id,
    tipo: item.tipo,
    nome: item.nome,
    descricao: item.descricao,
    preco: item.preco,
    capacidade: item.capacidade,
    itensInclusos: item.itensInclusos,
    fotos: item.fotos.map((f) => ({ nome: f.nomeOriginal, url: f.url, mime: f.tipoMime })),
    pdfs: item.pdfs.map((f) => ({ nome: f.nomeOriginal, url: f.url, mime: f.tipoMime })),
  }
}

export class AtendimentoIaService {
  private readonly clientes: ClienteRepository
  private readonly leads: LeadCrmRepository
  private readonly servicos: ServicoRepository
  private readonly agendamentos: AgendamentoRepository

  constructor(private readonly client: Cliente, private readonly armazenamento?: ArmazenamentoObjetos) {
    this.clientes = new ClienteRepository(client)
    this.leads = new LeadCrmRepository(client)
    this.servicos = new ServicoRepository(client)
    this.agendamentos = new AgendamentoRepository(client)
  }

  private portfolioService() { return new PortfolioService(this.client, this.armazenamento) }

  /** Quem é a empresa — a IA usa no tom e na apresentação. */
  contexto({ conta }: AcessoIntegracao) {
    const config = conta.configuracoesGerais ?? {}
    return {
      empresa: conta.nomeEmpresa,
      tipoNegocio: conta.tipoNegocio,
      logoUrl: (config['logoUrl'] as string | undefined) ?? null,
      logotipoUrl: (config['logotipoUrl'] as string | undefined) ?? null,
    }
  }

  /** Itens ATIVOS do portfólio (de um tipo ou todos). */
  async portfolio({ conta }: AcessoIntegracao, tipo?: string) {
    if (tipo && !(TIPOS_PORTFOLIO as readonly string[]).includes(tipo)) {
      throw new ErroValidacao(`Tipo inválido. Use: ${TIPOS_PORTFOLIO.join(', ')}.`)
    }
    const lista = await this.portfolioService().listar(conta.id, tipo)
    return lista.filter((item) => item.ativo).map(itemParaIa)
  }

  /** Materiais prontos de uma aba (catálogos, fotos, vídeos), agrupáveis por tema. */
  async materiais({ conta }: AcessoIntegracao, tipo: string) {
    const lista = await this.portfolioService().materiais(conta.id, tipo)
    return lista.map((a) => ({ nome: a.nomeOriginal, url: a.url, mime: a.tipoMime, tipo: a.tipo, tema: a.tema }))
  }

  /** Cria ou atualiza o lead do telefone no CRM e registra o contato. */
  async registrarContato(acesso: AcessoIntegracao, dados: unknown): Promise<LeadCrm> {
    const validado = schemaContato.parse(dados)
    return this.garantirLead(acesso, validado.telefone, {
      nome: validado.nome,
      linha: validado.resumo,
      tipoEvento: validado.tipoEvento,
      dataEvento: validado.dataEvento,
      convidados: validado.convidados,
    })
  }

  /** Horários já ocupados no período (sem dados de quem ocupa). */
  async ocupados({ conta }: AcessoIntegracao, de: unknown, ate: unknown) {
    const periodo = z.object({ de: z.coerce.date(), ate: z.coerce.date() }).parse({ de, ate })
    if (periodo.ate <= periodo.de) throw new ErroValidacao('"ate" precisa ser depois de "de".')
    if (periodo.ate.getTime() - periodo.de.getTime() > 62 * 24 * 60 * 60 * 1000) throw new ErroValidacao('Consulte no máximo 62 dias por vez.')
    const lista = await this.agendamentos.buscarConflitantes(conta.id, periodo.de, periodo.ate)
    return lista.map((a) => ({ inicio: a.dataHoraInicio.toISOString(), fim: (a.dataHoraFim ?? a.dataHoraInicio).toISOString() }))
  }

  /** Marca visita/reunião: o contato vira cliente (se ainda não for) e o agendamento entra na agenda da conta. */
  async agendar(acesso: AcessoIntegracao, dados: unknown): Promise<Agendamento> {
    const { conta, dono } = acesso
    if (!conta.tipoNegocio) throw new ErroProibido('A conta ainda não escolheu o tipo de negócio.')
    const validado = schemaAgendar.parse(dados)

    const cliente = await this.garantirCliente(conta.id, validado.telefone, validado.nome)
    const servico = await this.garantirServico(acesso, validado.tipo)
    const duracao = validado.duracaoMinutos ?? servico.duracaoEstimadaMinutos ?? 60
    const rotulo = validado.tipo === 'visita' ? 'Visita' : validado.online ? 'Reunião online' : 'Reunião'

    const agendamento = await new AgendamentoService(this.client).criarAgendamento(dono.id, conta.tipoNegocio, {
      clienteId: cliente.id,
      servicoId: servico.id,
      dataHoraInicio: validado.dataHoraInicio,
      dataHoraFim: new Date(validado.dataHoraInicio.getTime() + duracao * 60_000),
      ...(validado.endereco && { endereco: validado.endereco }),
      observacoes: [`${rotulo} marcada pela IA do WhatsApp.`, validado.observacoes].filter(Boolean).join(' '),
      metadados: { origem: 'ia_whatsapp', tipoAtendimento: validado.tipo, online: validado.online ?? false, telefone: validado.telefone },
    })

    const quando = validado.dataHoraInicio.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })
    await this.garantirLead(acesso, validado.telefone, { nome: validado.nome, linha: `${rotulo} marcada para ${quando}.` })
    return agendamento
  }

  /** Próximos agendamentos (não cancelados) do telefone. */
  async agendamentosDoContato({ conta }: AcessoIntegracao, telefoneBruto: unknown): Promise<Agendamento[]> {
    const nacional = telefone.parse(telefoneBruto)
    const ids = new Set((await this.clientesDoTelefone(conta.id, nacional)).map((c) => c.id))
    if (ids.size === 0) return []
    const agora = Date.now()
    const todos = await this.agendamentos.listar({ conta_id: conta.id }, { ordenarPor: 'data_hora_inicio', ascendente: true })
    return todos.filter((a) => ids.has(a.clienteId) && a.status !== 'cancelado' && a.status !== 'concluido' && a.dataHoraInicio.getTime() > agora)
  }

  /** Cancela — só se o agendamento for desse telefone (ninguém cancela o horário de outra pessoa). */
  async cancelar(acesso: AcessoIntegracao, agendamentoId: string, dados: unknown): Promise<Agendamento> {
    const { telefone: nacional, motivo } = schemaCancelar.parse(dados)
    const doContato = await this.agendamentosDoContato(acesso, nacional)
    if (!doContato.some((a) => a.id === agendamentoId)) throw new ErroNaoEncontrado('Agendamento', agendamentoId)
    const cancelado = await new AgendamentoService(this.client).cancelarAgendamento(agendamentoId, motivo)
    await this.garantirLead(acesso, nacional, { linha: `Cancelou o agendamento de ${cancelado.dataHoraInicio.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}.` })
    return cancelado
  }

  /**
   * Pré-orçamento: soma os itens do portfólio escolhidos, cria o evento em
   * "orçamento" (aparece em Orçamentos) e atualiza o lead com os dados da
   * festa. Não marca "orçamento enviado" — quem revisa e envia é o dono.
   */
  async preOrcamento(acesso: AcessoIntegracao, dados: unknown) {
    const { conta, dono } = acesso
    const validado = schemaPreOrcamento.parse(dados)
    if (new Date(`${validado.dataEvento}T23:59:59-03:00`).getTime() < Date.now()) throw new ErroValidacao('A data da festa já passou.')

    const portfolio = new Map((await this.portfolioService().listar(conta.id)).filter((i) => i.ativo).map((i) => [i.id, i]))
    const linhas = validado.itens.map(({ id, quantidade }) => {
      const item = portfolio.get(id)
      if (!item) throw new ErroNaoEncontrado('Item do portfólio', id)
      return { id, nome: item.nome, tipo: item.tipo, quantidade, precoUnitario: item.preco, subtotal: item.preco != null ? item.preco * quantidade : null }
    })
    const valorEstimado = linhas.reduce((soma, l) => soma + (l.subtotal ?? 0), 0)
    const semPreco = linhas.filter((l) => l.subtotal == null).map((l) => l.nome)

    const cliente = await this.garantirCliente(conta.id, validado.telefone, validado.nome)

    let eventoId: string | null = null
    if (conta.tipoNegocio === 'salao_festas') {
      const evento = await new SalaoFestasService(this.client).criarEvento(dono.id, {
        clienteId: cliente.id,
        nomeEvento: validado.nomeEvento,
        tipoEvento: validado.tipoEvento,
        dataEvento: new Date(`${validado.dataEvento}T12:00:00-03:00`),
        ...(validado.numeroConvidados && { numeroConvidados: validado.numeroConvidados }),
      })
      eventoId = evento.id
      if (valorEstimado > 0) {
        const { error } = await this.client.from('eventos').update({ valor_total: valorEstimado }).eq('id', evento.id)
        if (error) logger.warn({ error, eventoId }, 'Falha ao gravar o valor do pré-orçamento no evento.')
      }
    }

    const itensTexto = linhas.map((l) => `${l.quantidade}x ${l.nome}${l.subtotal != null ? ` (${moeda(l.subtotal)})` : ' (sem preço)'}`).join('; ')
    const resumo = [
      `Pré-orçamento para revisar: ${validado.nomeEvento} em ${validado.dataEvento.split('-').reverse().join('/')}`,
      validado.numeroConvidados ? `${validado.numeroConvidados} convidados` : null,
      validado.tema ? `tema ${validado.tema}` : null,
      validado.local ? `local: ${validado.local}` : null,
      itensTexto ? `itens: ${itensTexto}` : null,
      valorEstimado > 0 ? `estimado ${moeda(valorEstimado)}` : null,
      validado.observacoes ?? null,
    ].filter(Boolean).join(' · ')

    const lead = await this.garantirLead(acesso, validado.telefone, {
      nome: validado.nome,
      linha: resumo,
      tipoEvento: ROTULO_TIPO_EVENTO[validado.tipoEvento],
      dataEvento: validado.dataEvento,
      convidados: validado.numeroConvidados,
      ...(valorEstimado > 0 && { valorEstimado }),
    })

    logger.info({ contaId: conta.id, eventoId, leadId: lead.id }, 'Pré-orçamento criado pela IA.')
    return { eventoId, leadId: lead.id, valorEstimado, itens: linhas, itensSemPreco: semPreco }
  }

  // -------------------------------------------------------------------

  private async clientesDoTelefone(contaId: string, nacional: string): Promise<ClienteFinal[]> {
    const chave = chaveTelefone(nacional)
    return (await this.clientes.listar({ conta_id: contaId })).filter((c) => chaveTelefone(c.telefone) === chave)
  }

  private async garantirCliente(contaId: string, nacional: string, nomeContato: string): Promise<ClienteFinal> {
    const existentes = await this.clientesDoTelefone(contaId, nacional)
    const ativo = existentes.find((c) => c.ativo) ?? existentes[0]
    if (ativo) return ativo
    return new ClienteService(this.client).criarClienteParaConta(contaId, {
      nome: nomeContato,
      telefone: formatarTelefone(nacional),
      metadados: { origem: 'ia_whatsapp' },
    })
  }

  private async garantirServico({ conta }: AcessoIntegracao, tipo: TipoAtendimento): Promise<Servico> {
    const existentes = await this.servicos.listar({ conta_id: conta.id })
    const achado = existentes.find((s) => (s.metadados as Record<string, unknown> | null)?.['atendimentoIa'] === tipo)
    if (achado) return achado
    const modelo = SERVICO_ATENDIMENTO[tipo]
    return this.servicos.criar({
      contaId: conta.id,
      tipoNegocio: conta.tipoNegocio,
      nome: modelo.nome,
      descricao: modelo.descricao,
      precoBase: 0,
      duracaoEstimadaMinutos: modelo.duracao,
      ativo: true,
      metadados: { atendimentoIa: tipo },
    })
  }

  private async garantirLead(
    { conta }: AcessoIntegracao,
    nacional: string,
    dados: { nome?: string | undefined; linha?: string | undefined; tipoEvento?: string | undefined; dataEvento?: string | undefined; convidados?: number | undefined; valorEstimado?: number },
  ): Promise<LeadCrm> {
    const crm = new CrmService(this.client)
    const chave = chaveTelefone(nacional)
    const lead = (await this.leads.listar({ conta_id: conta.id })).find((l) => chaveTelefone(l.telefone) === chave)

    if (!lead) {
      return crm.criar(conta.id, {
        nome: dados.nome ?? `WhatsApp ${formatarTelefone(nacional)}`,
        telefone: formatarTelefone(nacional),
        origem: 'whatsapp',
        ...(dados.tipoEvento && { tipoEvento: dados.tipoEvento }),
        ...(dados.dataEvento && { dataEvento: dados.dataEvento }),
        ...(dados.convidados !== undefined && { convidados: dados.convidados }),
        ...(dados.valorEstimado !== undefined && { valorEstimado: dados.valorEstimado }),
        ...(dados.linha && { observacoes: anexarObservacao(null, dados.linha) }),
      })
    }

    // Só preenche o que a IA trouxe; nunca apaga o que a equipe escreveu.
    // Data da festa de lead concluído é fechada (CrmService recusa) — não mexe.
    const patch: Record<string, unknown> = {}
    if (dados.nome && lead.nome.startsWith('WhatsApp ')) patch['nome'] = dados.nome
    if (dados.tipoEvento) patch['tipoEvento'] = dados.tipoEvento
    if (dados.dataEvento && lead.etapa !== 'concluido') patch['dataEvento'] = dados.dataEvento
    if (dados.convidados !== undefined) patch['convidados'] = dados.convidados
    if (dados.valorEstimado !== undefined) patch['valorEstimado'] = dados.valorEstimado
    if (dados.linha) patch['observacoes'] = anexarObservacao(lead.observacoes, dados.linha)
    if (Object.keys(patch).length > 0) await crm.atualizar(conta.id, lead.id, patch)
    return crm.registrarContato(conta.id, lead.id)
  }
}
