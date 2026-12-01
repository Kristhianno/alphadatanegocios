/** Chave de API de uma conta para automações externas (tabela `chaves_integracao`). A chave em si nunca é guardada. */
export interface ChaveIntegracao {
  id: string
  contaId: string
  nome: string
  /** Começo da chave (ex.: "adk_3fZ9"), só pra reconhecer na tela. */
  prefixo: string
  hashChave: string
  criadoPor: string | null
  ultimoUsoEm: Date | null
  revogadaEm: Date | null
  criadoEm: Date
}

/** O que a tela de Configurações mostra — sem o hash. */
export type ChaveIntegracaoPublica = Omit<ChaveIntegracao, 'hashChave'>
