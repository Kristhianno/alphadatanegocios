import { useEffect, useState } from 'react'
import { IconCopy, IconKey, IconRobot } from '@tabler/icons-react'
import { api, ApiError } from '../services/api'
import { useToast } from '../hooks/useToast'

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3333'

function formatarData(iso) {
  return iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—'
}

/**
 * Chaves de integração da conta (Configurações): o que a IA de atendimento
 * no WhatsApp (n8n) usa pra ler o portfólio e gravar leads, agendamentos e
 * pré-orçamentos. A chave completa aparece UMA vez, logo depois de gerar.
 */
export default function CardIntegracoes() {
  const { showToast } = useToast()
  const [chaves, setChaves] = useState(null)
  const [gerando, setGerando] = useState(false)
  const [nova, setNova] = useState(null)

  function carregar() {
    api.get('/integracoes/chaves').then(setChaves).catch(() => setChaves([]))
  }
  useEffect(carregar, [])

  async function gerar() {
    setGerando(true)
    try {
      const { chave } = await api.post('/integracoes/chaves', { nome: 'IA do WhatsApp' })
      setNova(chave)
      carregar()
    } catch (erro) {
      showToast(erro instanceof ApiError ? erro.message : 'Falha ao gerar a chave.', 'erro')
    } finally {
      setGerando(false)
    }
  }

  async function revogar(chave) {
    if (!window.confirm(`Revogar a chave "${chave.nome}" (${chave.prefixo}…)? A automação que usa essa chave para de funcionar na hora.`)) return
    try {
      await api.post(`/integracoes/chaves/${chave.id}/revogar`, {})
      showToast('Chave revogada.')
      carregar()
    } catch (erro) {
      showToast(erro instanceof ApiError ? erro.message : 'Falha ao revogar a chave.', 'erro')
    }
  }

  async function copiar(texto) {
    try {
      await navigator.clipboard.writeText(texto)
      showToast('Copiado!')
    } catch {
      showToast('Não deu pra copiar — selecione e copie manualmente.', 'erro')
    }
  }

  const ativas = (chaves ?? []).filter((c) => !c.revogadaEm)

  return (
    <div className="bg-surface rounded-card shadow-card p-5 flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-start gap-3 justify-between">
        <div className="flex gap-3">
          <IconRobot size={22} className="text-primary shrink-0 mt-0.5" />
          <div>
            <p className="text-body font-semibold text-[#1a1a1a]">Integração com a IA do WhatsApp</p>
            <p className="text-label text-[#666] mt-0.5">
              A chave deixa a IA de atendimento consultar o seu portfólio e registrar contatos no CRM, visitas e reuniões na agenda e pré-orçamentos para você revisar.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={gerar}
          disabled={gerando}
          className="flex items-center gap-1.5 rounded-btn px-4 py-2 text-body font-medium bg-primary text-white hover:bg-primary-dark disabled:opacity-60 whitespace-nowrap self-start"
        >
          <IconKey size={18} /> {gerando ? 'Gerando...' : 'Gerar chave'}
        </button>
      </div>

      {nova && (
        <div className="rounded-card border border-primary bg-primary-light p-3 flex flex-col gap-2">
          <p className="text-label font-semibold text-[#1a1a1a]">Copie e guarde agora: esta chave não aparece de novo.</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 min-w-0 break-all rounded-btn bg-white px-2 py-1.5 text-label text-[#333]">{nova}</code>
            <button type="button" onClick={() => copiar(nova)} className="shrink-0 rounded-btn p-2 hover:bg-white" aria-label="Copiar chave">
              <IconCopy size={18} />
            </button>
          </div>
          <p className="text-label text-[#666]">
            Endereço da API: <code className="break-all">{API_URL}/ia</code>
          </p>
          <button type="button" onClick={() => setNova(null)} className="self-end text-label text-primary hover:underline">
            Já guardei
          </button>
        </div>
      )}

      {chaves === null ? (
        <p className="text-label text-[#999]">Carregando...</p>
      ) : chaves.length === 0 ? (
        <p className="text-label text-[#999]">Nenhuma chave gerada ainda.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-muted-dark">
          {chaves.map((chave) => (
            <li key={chave.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className={`text-body ${chave.revogadaEm ? 'text-[#999] line-through' : 'text-[#1a1a1a]'}`}>
                  {chave.nome} <code className="text-label text-[#666]">{chave.prefixo}…</code>
                </p>
                <p className="text-label text-[#999]">
                  {chave.revogadaEm ? `Revogada em ${formatarData(chave.revogadaEm)}` : `Último uso: ${formatarData(chave.ultimoUsoEm)}`}
                </p>
              </div>
              {!chave.revogadaEm && (
                <button type="button" onClick={() => revogar(chave)} className="shrink-0 text-label text-danger hover:underline">
                  Revogar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {ativas.length > 0 && !nova && (
        <p className="text-label text-[#999]">Perdeu a chave? Gere uma nova, troque na automação e revogue a antiga.</p>
      )}
    </div>
  )
}
