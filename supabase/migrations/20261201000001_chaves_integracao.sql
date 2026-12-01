-- ============================================================================
-- Chaves de integração por conta: o que deixa uma automação externa (ex.: a
-- IA de atendimento no WhatsApp, rodando no n8n) ler o portfólio e gravar
-- leads, agendamentos e pré-orçamentos SÓ da conta dona da chave, sem login
-- de usuário. A chave em si nunca é guardada: só o SHA-256 dela (mostrada
-- uma única vez ao gerar) e um prefixo curto pra identificar na tela.
-- ============================================================================

create table if not exists chaves_integracao (
  id              uuid primary key default gen_random_uuid(),
  conta_id        uuid not null references contas(id) on delete cascade,
  nome            text not null check (char_length(nome) between 1 and 80),   -- ex.: "IA do WhatsApp"
  prefixo         text not null,                                               -- primeiros caracteres, só pra exibição
  hash_chave      text not null unique,                                        -- sha256 hex da chave completa
  criado_por      uuid references usuarios(id) on delete set null,
  ultimo_uso_em   timestamptz,
  revogada_em     timestamptz,
  criado_em       timestamptz not null default now()
);

create index if not exists idx_chaves_integracao_conta on chaves_integracao (conta_id);

comment on table chaves_integracao is 'Chaves de API por conta para automações externas (IA de atendimento). Só o hash é guardado.';

grant all privileges on chaves_integracao to service_role;
revoke all on chaves_integracao from anon, authenticated;
alter table chaves_integracao enable row level security;
