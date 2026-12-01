import { describe, expect, it } from 'vitest'
import { IntegracaoService, hashDaChave } from '../../src/services/IntegracaoService.js'
import { AtendimentoIaService, anexarObservacao, chaveTelefone, normalizarTelefone } from '../../src/services/AtendimentoIaService.js'
import { PortfolioService } from '../../src/services/PortfolioService.js'
import { ErroConflito, ErroNaoAutorizado, ErroNaoEncontrado, ErroProibido } from '../../src/errors/AppError.js'
import { ArmazenamentoMemoria } from '../helpers/armazenamentoMemoria.js'
import { criarClienteFake, paraTipado } from '../helpers/fakeSupabase.js'

const DIA_MS = 24 * 60 * 60 * 1000

function cenario() {
  const fake = criarClienteFake()
  const [contaA, contaB] = fake.semear('contas', [
    { nome_empresa: 'Chunti Balões', tipo_negocio: 'salao_festas', plano: 'profissional', status: 'ativo', configuracoes_gerais: { logoUrl: 'https://x/logo.png' } },
    { nome_empresa: 'Outra', tipo_negocio: 'salao_festas', plano: 'profissional', status: 'ativo', configuracoes_gerais: {} },
  ])
  const [donoA] = fake.semear('usuarios', [
    { conta_id: contaA!['id'], email: 'dona@x.com', senha_hash: 'h', nome: 'Chunti Baloes', papel: 'admin', cliente_id: null, status: 'ativo' },
    { conta_id: contaB!['id'], email: 'outro@x.com', senha_hash: 'h', nome: 'Outro', papel: 'admin', cliente_id: null, status: 'ativo' },
  ])
  const cliente = paraTipado(fake)
  const armazenamento = new ArmazenamentoMemoria()
  return {
    fake,
    integracao: new IntegracaoService(cliente),
    ia: new AtendimentoIaService(cliente, armazenamento),
    portfolio: new PortfolioService(cliente, armazenamento),
    contaA: contaA!['id'] as string,
    contaB: contaB!['id'] as string,
    donoA: donoA!['id'] as string,
  }
}

async function acessoDaContaA(c: ReturnType<typeof cenario>) {
  const { chave } = await c.integracao.gerar(c.contaA, c.donoA, { nome: 'IA do WhatsApp' })
  return c.integracao.autenticar(chave)
}

describe('telefone', () => {
  it('entende o formato do WhatsApp, com ou sem 55 e com o @ do JID', () => {
    expect(normalizarTelefone('5511987654321@s.whatsapp.net')).toBe('11987654321')
    expect(normalizarTelefone('(11) 98765-4321')).toBe('11987654321')
    expect(normalizarTelefone('551187654321')).toBe('1187654321')
    expect(normalizarTelefone('123')).toBeNull()
  })

  it('casa o número com e sem o 9 do celular', () => {
    expect(chaveTelefone('5511987654321')).toBe(chaveTelefone('(11) 8765-4321'))
    expect(chaveTelefone('5511987654321')).not.toBe(chaveTelefone('5521987654321'))
  })
})

describe('IntegracaoService', () => {
  it('guarda só o hash; a chave autentica a conta certa e o dono', async () => {
    const c = cenario()
    const { chave, registro } = await c.integracao.gerar(c.contaA, c.donoA, { nome: 'IA do WhatsApp' })
    expect(chave.startsWith('adk_')).toBe(true)
    expect(registro).not.toHaveProperty('hashChave')
    const linha = c.fake.linhasDe('chaves_integracao')[0]!
    expect(linha['hash_chave']).toBe(hashDaChave(chave))
    expect(JSON.stringify(linha)).not.toContain(chave)

    const acesso = await c.integracao.autenticar(chave)
    expect(acesso.conta.id).toBe(c.contaA)
    expect(acesso.dono.id).toBe(c.donoA)
  })

  it('recusa chave errada e chave revogada', async () => {
    const c = cenario()
    const { chave, registro } = await c.integracao.gerar(c.contaA, c.donoA, { nome: 'IA' })
    await expect(c.integracao.autenticar('adk_inexistente')).rejects.toBeInstanceOf(ErroNaoAutorizado)
    await expect(c.integracao.autenticar('sem-prefixo')).rejects.toBeInstanceOf(ErroNaoAutorizado)
    await c.integracao.revogar(c.contaA, registro.id)
    await expect(c.integracao.autenticar(chave)).rejects.toBeInstanceOf(ErroNaoAutorizado)
  })

  it('não revoga chave de outra conta e limita as ativas', async () => {
    const c = cenario()
    const { registro } = await c.integracao.gerar(c.contaA, c.donoA, { nome: 'IA' })
    await expect(c.integracao.revogar(c.contaB, registro.id)).rejects.toBeInstanceOf(ErroNaoEncontrado)
    for (let i = 0; i < 4; i++) await c.integracao.gerar(c.contaA, c.donoA, { nome: `IA ${i}` })
    await expect(c.integracao.gerar(c.contaA, c.donoA, { nome: 'demais' })).rejects.toBeInstanceOf(ErroConflito)
  })

  it('conta suspensa não usa a chave', async () => {
    const c = cenario()
    const { chave } = await c.integracao.gerar(c.contaA, c.donoA, { nome: 'IA' })
    await c.fake.from('contas').update({ status: 'suspenso' }).eq('id', c.contaA)
    await expect(c.integracao.autenticar(chave)).rejects.toBeInstanceOf(ErroProibido)
  })
})

describe('AtendimentoIaService — portfólio e contato', () => {
  it('portfólio só com itens ativos da própria conta', async () => {
    const c = cenario()
    await c.portfolio.criar(c.contaA, { tipo: 'pacote', nome: 'Arco Desconstruído', preco: 450 })
    await c.portfolio.criar(c.contaA, { tipo: 'kit', nome: 'Kit inativo', preco: 100, ativo: false })
    await c.portfolio.criar(c.contaB, { tipo: 'pacote', nome: 'De outra conta', preco: 1 })
    const acesso = await acessoDaContaA(c)

    const itens = await c.ia.portfolio(acesso)
    expect(itens.map((i) => i.nome)).toEqual(['Arco Desconstruído'])
    expect(c.ia.contexto(acesso)).toMatchObject({ empresa: 'Chunti Balões', logoUrl: 'https://x/logo.png' })
  })

  it('cria o lead pelo telefone e, no 2º contato, atualiza o mesmo lead sem apagar observações', async () => {
    const c = cenario()
    const acesso = await acessoDaContaA(c)

    const lead = await c.ia.registrarContato(acesso, { telefone: '5511987654321', nome: 'Ana', resumo: 'Quer arco de balões para aniversário.' })
    expect(lead).toMatchObject({ nome: 'Ana', telefone: '(11) 98765-4321', origem: 'whatsapp', etapa: 'primeiro_contato' })

    const mesmo = await c.ia.registrarContato(acesso, { telefone: '551187654321', resumo: 'Festa dia 20.', convidados: 40 })
    expect(mesmo.id).toBe(lead.id)
    expect(mesmo.convidados).toBe(40)
    expect(mesmo.observacoes).toContain('Quer arco de balões')
    expect(mesmo.observacoes).toContain('Festa dia 20.')
    expect(c.fake.linhasDe('crm_leads')).toHaveLength(1)
  })

  it('observações ficam dentro do limite, mantendo as mais recentes', () => {
    const longa = 'x'.repeat(1990)
    const resultado = anexarObservacao(longa, 'NOVA')
    expect(resultado.length).toBeLessThanOrEqual(2000)
    expect(resultado.endsWith('NOVA')).toBe(true)
  })
})

describe('AtendimentoIaService — agenda', () => {
  it('marca visita: cria cliente, serviço da IA (uma vez só) e o lead', async () => {
    const c = cenario()
    const acesso = await acessoDaContaA(c)
    const inicio = new Date(Date.now() + 3 * DIA_MS)

    const ag = await c.ia.agendar(acesso, { telefone: '5511987654321', nome: 'Ana', tipo: 'visita', dataHoraInicio: inicio.toISOString() })
    expect(ag.contaId).toBe(c.contaA)
    expect(ag.dataHoraFim!.getTime() - ag.dataHoraInicio.getTime()).toBe(60 * 60_000)
    expect(ag.metadados).toMatchObject({ origem: 'ia_whatsapp', tipoAtendimento: 'visita' })

    await c.ia.agendar(acesso, { telefone: '5511987654321', nome: 'Ana', tipo: 'visita', dataHoraInicio: new Date(inicio.getTime() + DIA_MS).toISOString() })
    expect(c.fake.linhasDe('clientes')).toHaveLength(1)
    expect(c.fake.linhasDe('servicos')).toHaveLength(1)
    expect(c.fake.linhasDe('crm_leads')[0]!['observacoes']).toContain('Visita marcada')

    const ocupados = await c.ia.ocupados(acesso, new Date().toISOString(), new Date(Date.now() + 10 * DIA_MS).toISOString())
    expect(ocupados).toHaveLength(2)
    expect(ocupados[0]).not.toHaveProperty('clienteId')
  })

  it('não marca em cima de outro horário', async () => {
    const c = cenario()
    const acesso = await acessoDaContaA(c)
    const inicio = new Date(Date.now() + 3 * DIA_MS).toISOString()
    await c.ia.agendar(acesso, { telefone: '11987654321', nome: 'Ana', tipo: 'visita', dataHoraInicio: inicio })
    await expect(c.ia.agendar(acesso, { telefone: '21999998888', nome: 'Bia', tipo: 'reuniao', dataHoraInicio: inicio })).rejects.toBeInstanceOf(ErroConflito)
  })

  it('cada telefone só vê e cancela os próprios agendamentos', async () => {
    const c = cenario()
    const acesso = await acessoDaContaA(c)
    const ag = await c.ia.agendar(acesso, { telefone: '11987654321', nome: 'Ana', tipo: 'visita', dataHoraInicio: new Date(Date.now() + 2 * DIA_MS).toISOString() })

    expect(await c.ia.agendamentosDoContato(acesso, '21999998888')).toEqual([])
    await expect(c.ia.cancelar(acesso, ag.id, { telefone: '21999998888' })).rejects.toBeInstanceOf(ErroNaoEncontrado)

    expect((await c.ia.agendamentosDoContato(acesso, '5511987654321')).map((a) => a.id)).toEqual([ag.id])
    const cancelado = await c.ia.cancelar(acesso, ag.id, { telefone: '5511987654321' })
    expect(cancelado.status).toBe('cancelado')
    expect(await c.ia.agendamentosDoContato(acesso, '5511987654321')).toEqual([])
  })
})

describe('AtendimentoIaService — pré-orçamento', () => {
  it('soma os itens, cria o evento em orçamento e atualiza o lead sem marcar como enviado', async () => {
    const c = cenario()
    const arco = await c.portfolio.criar(c.contaA, { tipo: 'pacote', nome: 'Arco Desconstruído', preco: 450 })
    const painel = await c.portfolio.criar(c.contaA, { tipo: 'adicional', nome: 'Painel redondo', preco: 120 })
    const acesso = await acessoDaContaA(c)
    const data = new Date(Date.now() + 30 * DIA_MS).toISOString().slice(0, 10)

    const r = await c.ia.preOrcamento(acesso, {
      telefone: '5511987654321',
      nome: 'Ana',
      nomeEvento: 'Aniversário da Lara',
      tipoEvento: 'aniversario',
      dataEvento: data,
      numeroConvidados: 50,
      tema: 'Princesas',
      itens: [{ id: arco.id }, { id: painel.id, quantidade: 2 }],
    })

    expect(r.valorEstimado).toBe(690)
    const evento = c.fake.linhasDe('eventos')[0]!
    expect(evento).toMatchObject({ status: 'orcamento', valor_total: 690, conta_id: c.contaA })
    const lead = c.fake.linhasDe('crm_leads')[0]!
    expect(lead).toMatchObject({ valor_estimado: 690, convidados: 50, data_evento: data, tipo_evento: 'Aniversário' })
    expect(lead['orcamento_enviado_em'] ?? null).toBeNull()
    expect(lead['observacoes']).toContain('Pré-orçamento para revisar')
  })

  it('recusa item de outra conta e data passada', async () => {
    const c = cenario()
    const deOutra = await c.portfolio.criar(c.contaB, { tipo: 'pacote', nome: 'Pacote alheio', preco: 10 })
    const acesso = await acessoDaContaA(c)
    const base = { telefone: '11987654321', nome: 'Ana', nomeEvento: 'Festa', tipoEvento: 'aniversario' }
    const futura = new Date(Date.now() + 30 * DIA_MS).toISOString().slice(0, 10)
    await expect(c.ia.preOrcamento(acesso, { ...base, dataEvento: futura, itens: [{ id: deOutra.id }] })).rejects.toBeInstanceOf(ErroNaoEncontrado)
    await expect(c.ia.preOrcamento(acesso, { ...base, dataEvento: '2020-01-01' })).rejects.toThrow('já passou')
  })
})
