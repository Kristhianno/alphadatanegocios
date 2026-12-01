/**
 * Chaves de integração por conta (ex.: a IA de atendimento no WhatsApp,
 * rodando no n8n). A chave completa só existe na resposta de `gerar` —
 * no banco fica o SHA-256 dela, então nem quem lê o banco consegue usá-la.
 * Quem chama com a chave age em nome da CONTA (nunca de outra), com o
 * dono da conta (admin mais antigo) como autor dos registros.
 */
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Cliente } from '../config/database.config.js'
import type { ChaveIntegracaoPublica } from '../models/ChaveIntegracao.js'
import type { Conta, Usuario } from '../models/User.js'
import { ChaveIntegracaoRepository } from '../repositories/ChaveIntegracaoRepository.js'
import { ContaRepository } from '../repositories/ContaRepository.js'
import { UsuarioRepository } from '../repositories/UsuarioRepository.js'
import { ErroConflito, ErroNaoAutorizado, ErroNaoEncontrado, ErroProibido } from '../errors/AppError.js'
import { logger } from '../utils/logger.js'

export const PREFIXO_CHAVE = 'adk_'
/** Limite de chaves ativas por conta — sobra pra IA + um teste, sem virar bagunça. */
const MAXIMO_CHAVES_ATIVAS = 5

const schemaGerar = z.object({ nome: z.string().trim().min(1, 'Dê um nome à chave.').max(80) })

export function hashDaChave(chave: string): string {
  return createHash('sha256').update(chave).digest('hex')
}

/** O que o middleware anexa ao contexto de uma requisição feita com chave. */
export interface AcessoIntegracao {
  chaveId: string
  conta: Conta
  /** Dono da conta — autor dos agendamentos/eventos criados pela automação. */
  dono: Usuario
}

function publica({ hashChave: _hash, ...resto }: { hashChave: string } & ChaveIntegracaoPublica): ChaveIntegracaoPublica {
  return resto
}

export class IntegracaoService {
  private readonly chaves: ChaveIntegracaoRepository
  private readonly contas: ContaRepository
  private readonly usuarios: UsuarioRepository

  constructor(client: Cliente) {
    this.chaves = new ChaveIntegracaoRepository(client)
    this.contas = new ContaRepository(client)
    this.usuarios = new UsuarioRepository(client)
  }

  async listar(contaId: string): Promise<ChaveIntegracaoPublica[]> {
    const lista = await this.chaves.listar({ conta_id: contaId }, { ordenarPor: 'criado_em', ascendente: false })
    return lista.map(publica)
  }

  /** Gera e devolve a chave completa UMA vez — depois disso só o prefixo aparece. */
  async gerar(contaId: string, criadoPor: string, dados: unknown): Promise<{ chave: string; registro: ChaveIntegracaoPublica }> {
    const { nome } = schemaGerar.parse(dados)
    const ativas = (await this.chaves.listar({ conta_id: contaId })).filter((c) => !c.revogadaEm)
    if (ativas.length >= MAXIMO_CHAVES_ATIVAS) {
      throw new ErroConflito(`Limite de ${MAXIMO_CHAVES_ATIVAS} chaves ativas. Revogue uma que não use mais.`)
    }

    const chave = PREFIXO_CHAVE + randomBytes(32).toString('base64url')
    const registro = await this.chaves.criar({
      contaId,
      nome,
      prefixo: chave.slice(0, PREFIXO_CHAVE.length + 6),
      hashChave: hashDaChave(chave),
      criadoPor,
    })
    logger.info({ contaId, chaveId: registro.id }, 'Chave de integração gerada.')
    return { chave, registro: publica(registro) }
  }

  async revogar(contaId: string, chaveId: string): Promise<ChaveIntegracaoPublica> {
    const chave = await this.chaves.buscarPorId(chaveId)
    if (!chave || chave.contaId !== contaId) throw new ErroNaoEncontrado('Chave de integração', chaveId)
    if (chave.revogadaEm) return publica(chave)
    const revogada = await this.chaves.atualizar(chaveId, { revogadaEm: new Date() })
    logger.info({ contaId, chaveId }, 'Chave de integração revogada.')
    return publica(revogada)
  }

  /** Valida a chave e devolve a conta (ativa) e o dono. Qualquer falha é 401/403, sem dizer qual parte falhou. */
  async autenticar(chave: string): Promise<AcessoIntegracao> {
    if (!chave.startsWith(PREFIXO_CHAVE)) throw new ErroNaoAutorizado('Chave de integração inválida.')
    const registro = await this.chaves.buscarPorHash(hashDaChave(chave))
    if (!registro || registro.revogadaEm) throw new ErroNaoAutorizado('Chave de integração inválida ou revogada.')

    const conta = await this.contas.buscarPorId(registro.contaId)
    if (!conta) throw new ErroNaoAutorizado('Chave de integração inválida.')
    if (conta.status !== 'ativo') throw new ErroProibido('Esta conta está suspensa ou cancelada.')

    const admins = (await this.usuarios.listar({ conta_id: conta.id, papel: 'admin' }, { ordenarPor: 'criado_em', ascendente: true }))
    const dono = admins.find((u) => u.status === 'ativo') ?? admins[0]
    if (!dono) throw new ErroProibido('A conta não tem um administrador para responder pela integração.')

    // Registro de uso é só informativo: uma falha aqui nunca derruba a chamada.
    this.chaves.atualizar(registro.id, { ultimoUsoEm: new Date() }).catch((erro) => logger.warn({ erro }, 'Falha ao registrar uso da chave.'))
    return { chaveId: registro.id, conta, dono }
  }
}
