/** Chaves de integração da conta logada (Configurações → Integrações). Só o admin gera/revoga; plano com CRM. */
import { Hono } from 'hono'
import { getSupabase } from '../config/database.config.js'
import { IntegracaoService } from '../services/IntegracaoService.js'
import { autenticar, requererPapel } from '../middleware/auth.middleware.js'
import { carregarContexto, exigirPlano } from '../middleware/contexto-negocio.middleware.js'
import { validarUuidParam } from '../middleware/validacao.middleware.js'
import { PLANOS_COM_CRM } from './crm.routes.js'
import type { AppEnv } from '../types/hono.js'

const router = new Hono<AppEnv>()
function integracaoService() { return new IntegracaoService(getSupabase()) }

router.use('*', autenticar, carregarContexto, requererPapel('admin'), exigirPlano(...PLANOS_COM_CRM))

router.get('/chaves', async (c) => c.json(await integracaoService().listar(c.get('conta').id), 200))

router.post('/chaves', async (c) =>
  c.json(await integracaoService().gerar(c.get('conta').id, c.get('usuarioAutenticado').id, await c.req.json()), 201),
)

router.post('/chaves/:id/revogar', validarUuidParam('id'), async (c) =>
  c.json(await integracaoService().revogar(c.get('conta').id, c.req.param('id') as string), 200),
)

export default router
