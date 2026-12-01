import type { Cliente } from '../config/database.config.js'
import type { ChaveIntegracao } from '../models/ChaveIntegracao.js'
import { Repository, type LinhaBanco } from './Repository.js'

export class ChaveIntegracaoRepository extends Repository<ChaveIntegracao> {
  constructor(client: Cliente) {
    super(client, 'chaves_integracao')
  }

  async buscarPorHash(hashChave: string): Promise<ChaveIntegracao | null> {
    const [chave] = await this.listar({ hash_chave: hashChave }, { limite: 1 })
    return chave ?? null
  }

  protected paraDominio(linha: LinhaBanco): ChaveIntegracao {
    return {
      id: linha['id'] as string,
      contaId: linha['conta_id'] as string,
      nome: linha['nome'] as string,
      prefixo: linha['prefixo'] as string,
      hashChave: linha['hash_chave'] as string,
      criadoPor: (linha['criado_por'] as string) ?? null,
      ultimoUsoEm: linha['ultimo_uso_em'] ? new Date(linha['ultimo_uso_em'] as string) : null,
      revogadaEm: linha['revogada_em'] ? new Date(linha['revogada_em'] as string) : null,
      criadoEm: new Date(linha['criado_em'] as string),
    }
  }

  protected paraLinha(dados: Record<string, unknown>): LinhaBanco {
    const linha: LinhaBanco = {}
    if (dados['contaId'] !== undefined) linha['conta_id'] = dados['contaId']
    if (dados['nome'] !== undefined) linha['nome'] = dados['nome']
    if (dados['prefixo'] !== undefined) linha['prefixo'] = dados['prefixo']
    if (dados['hashChave'] !== undefined) linha['hash_chave'] = dados['hashChave']
    if (dados['criadoPor'] !== undefined) linha['criado_por'] = dados['criadoPor']
    if (dados['ultimoUsoEm'] !== undefined) linha['ultimo_uso_em'] = (dados['ultimoUsoEm'] as Date | null)?.toISOString() ?? null
    if (dados['revogadaEm'] !== undefined) linha['revogada_em'] = (dados['revogadaEm'] as Date | null)?.toISOString() ?? null
    return linha
  }
}
