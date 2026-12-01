/**
 * Autenticação por chave de integração (automações externas, ex.: IA do
 * WhatsApp no n8n). Aceita `Authorization: Bearer adk_...` ou
 * `X-Api-Key: adk_...`. Anexa `c.set('integracao', ...)` e também
 * `c.set('conta', ...)`, pra `exigirPlano` funcionar igual às rotas com login.
 */
import type { Context, Next } from 'hono'
import { getSupabase } from '../config/database.config.js'
import { IntegracaoService } from '../services/IntegracaoService.js'
import { ErroNaoAutorizado } from '../errors/AppError.js'
import type { AppEnv } from '../types/hono.js'

export async function autenticarIntegracao(c: Context<AppEnv>, next: Next): Promise<void> {
  const bearer = c.req.header('authorization')
  const chave = c.req.header('x-api-key') ?? (bearer?.startsWith('Bearer ') ? bearer.slice('Bearer '.length) : undefined)
  if (!chave) throw new ErroNaoAutorizado('Envie a chave de integração no header "X-Api-Key".')

  const acesso = await new IntegracaoService(getSupabase()).autenticar(chave.trim())
  c.set('integracao', acesso)
  c.set('conta', acesso.conta)
  await next()
}
