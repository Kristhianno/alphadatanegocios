/**
 * API da IA de atendimento (WhatsApp, via n8n) — autenticada por chave de
 * integração da conta, não por login. Ver AtendimentoIaService.
 */
import { Hono } from 'hono'
import { getSupabase } from '../config/database.config.js'
import { AtendimentoIaService } from '../services/AtendimentoIaService.js'
import { autenticarIntegracao } from '../middleware/integracao.middleware.js'
import { exigirPlano } from '../middleware/contexto-negocio.middleware.js'
import { validarUuidParam } from '../middleware/validacao.middleware.js'
import { PLANOS_COM_CRM } from './crm.routes.js'
import type { AppEnv } from '../types/hono.js'

const router = new Hono<AppEnv>()
function ia() { return new AtendimentoIaService(getSupabase()) }

router.use('*', autenticarIntegracao, exigirPlano(...PLANOS_COM_CRM))

router.get('/contexto', (c) => c.json(ia().contexto(c.get('integracao')), 200))

router.get('/portfolio', async (c) => c.json(await ia().portfolio(c.get('integracao'), c.req.query('tipo')), 200))

router.get('/portfolio/materiais/:tipo', async (c) => c.json(await ia().materiais(c.get('integracao'), c.req.param('tipo')), 200))

router.post('/contatos', async (c) => c.json(await ia().registrarContato(c.get('integracao'), await c.req.json()), 200))

router.get('/agenda/ocupados', async (c) => c.json(await ia().ocupados(c.get('integracao'), c.req.query('de'), c.req.query('ate')), 200))

router.get('/agendamentos', async (c) => c.json(await ia().agendamentosDoContato(c.get('integracao'), c.req.query('telefone') ?? ''), 200))

router.post('/agendamentos', async (c) => c.json(await ia().agendar(c.get('integracao'), await c.req.json()), 201))

router.post('/agendamentos/:id/cancelar', validarUuidParam('id'), async (c) =>
  c.json(await ia().cancelar(c.get('integracao'), c.req.param('id') as string, await c.req.json()), 200),
)

router.post('/pre-orcamentos', async (c) => c.json(await ia().preOrcamento(c.get('integracao'), await c.req.json()), 201))

export default router
