-- =====================================================================
-- Mostruário — esquema completo (Postgres / Supabase)
--
-- Regras gerais
--   * IDs são UUID gerados no aparelho: o celular vende offline e reenvia
--     sem duplicar (toda função de gravação é idempotente pelo id).
--   * Nada é apagado de verdade: cadastros têm `ativo`, pagamentos e vendas
--     são desfeitos/cancelados com motivo, e toda correção fica em `ajustes`
--     com o antes e o depois.
--   * RLS: só quem está em `usuarios_autorizados` lê ou grava. A única
--     leitura sem login é catalogo_publico(slug), que devolve só campos
--     seguros (nunca custo, fornecedor ou estoque).
--   * Datas de negócio no fuso America/Sao_Paulo.
--
-- O storage (bucket das fotos) fica na migração seguinte. Os valores
-- iniciais (configurações, meios de cobrança e taxas de exemplo) ficam em
-- supabase/seed.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Acesso
-- ---------------------------------------------------------------------
create table public.usuarios_autorizados (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  nome       text not null,
  admin      boolean not null default false,
  criado_em  timestamptz not null default now()
);

create or replace function public.usuario_autorizado()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.usuarios_autorizados where user_id = (select auth.uid()));
$$;

create or replace function public.usuario_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.usuarios_autorizados where user_id = (select auth.uid()) and admin);
$$;

revoke execute on function public.usuario_autorizado() from public, anon;
grant execute on function public.usuario_autorizado() to authenticated;
revoke execute on function public.usuario_admin() from public, anon;
grant execute on function public.usuario_admin() to authenticated;

alter table public.usuarios_autorizados enable row level security;
create policy "usuario ve o proprio registro" on public.usuarios_autorizados
  for select to authenticated using (user_id = (select auth.uid()));
create policy "admin ve todos" on public.usuarios_autorizados
  for select to authenticated using ((select public.usuario_admin()));

create or replace function public.tocar_atualizado_em()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.atualizado_em = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- Cadastros
-- ---------------------------------------------------------------------
create table public.categorias (
  id            uuid primary key default gen_random_uuid(),
  nome          text not null,
  ordem         integer not null default 0,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table public.colecoes (
  id            uuid primary key default gen_random_uuid(),
  nome          text not null,
  descricao     text,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table public.fornecedores (
  id            uuid primary key default gen_random_uuid(),
  nome          text not null,
  contato       text,
  telefone      text,
  email         text,
  cpf_cnpj      text,
  uf            text,
  observacoes   text,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table public.clientes (
  id                    uuid primary key default gen_random_uuid(),
  nome                  text not null,
  apelido               text,
  telefone              text,           -- só dígitos, com DDD
  cpf                   text,
  data_nascimento       date,
  cep                   text,
  endereco              text,
  numero                text,
  complemento           text,
  bairro                text,
  cidade                text,
  uf                    text,
  observacoes           text,
  -- Saldo de abertura (importado de planilha) conferido com a cliente
  saldo_conferido_em    timestamptz,
  saldo_conferido_valor numeric(12,2),
  ativo                 boolean not null default true,
  criado_em             timestamptz not null default now(),
  atualizado_em         timestamptz not null default now()
);
create index clientes_nome_idx on public.clientes (lower(nome));

create table public.pecas (
  id                uuid primary key default gen_random_uuid(),
  codigo            text not null,
  descricao         text not null,
  categoria_id      uuid references public.categorias (id),
  fornecedor_id     uuid references public.fornecedores (id),
  custo             numeric(12,2) not null default 0 check (custo >= 0),
  preco             numeric(12,2) not null default 0 check (preco >= 0),
  preco_promocional numeric(12,2) check (preco_promocional is null or preco_promocional >= 0),
  estoque           integer not null default 0, -- mantido pelos movimentos_estoque
  novidade          boolean not null default false,
  data_entrada      date not null default current_date,
  observacoes       text,
  ativo             boolean not null default true,
  criado_em         timestamptz not null default now(),
  atualizado_em     timestamptz not null default now()
);
create unique index pecas_codigo_unico on public.pecas (lower(codigo));
create index pecas_categoria_idx on public.pecas (categoria_id);
create index pecas_descricao_idx on public.pecas (lower(descricao));

create table public.peca_colecao (
  peca_id    uuid not null references public.pecas (id) on delete cascade,
  colecao_id uuid not null references public.colecoes (id) on delete cascade,
  primary key (peca_id, colecao_id)
);

create table public.fotos_peca (
  id           uuid primary key default gen_random_uuid(),
  peca_id      uuid not null references public.pecas (id) on delete cascade,
  caminho      text not null,   -- foto grande (catálogo), no bucket fotos-pecas
  caminho_mini text not null,   -- miniatura (listas e celular)
  ordem        integer not null default 0,
  principal    boolean not null default false,
  criado_em    timestamptz not null default now()
);
create index fotos_peca_peca_idx on public.fotos_peca (peca_id);
create unique index fotos_peca_uma_principal on public.fotos_peca (peca_id) where principal;

-- ---------------------------------------------------------------------
-- Estoque: o saldo da peça é a soma dos movimentos
-- ---------------------------------------------------------------------
create table public.movimentos_estoque (
  id           uuid primary key default gen_random_uuid(),
  peca_id      uuid not null references public.pecas (id) on delete cascade,
  tipo         text not null check (tipo in ('importacao','entrada','venda','ajuste','devolucao','cancelamento')),
  quantidade   integer not null check (quantidade <> 0), -- positivo entra, negativo sai
  motivo       text,
  venda_id     uuid,
  chave_unica  text unique,      -- idempotência de ajustes em lote
  criado_em    timestamptz not null default now(),
  criado_por   uuid default auth.uid()
);
create index movimentos_estoque_peca_idx on public.movimentos_estoque (peca_id);
create index movimentos_estoque_venda_idx on public.movimentos_estoque (venda_id);

create or replace function public.recalcular_estoque()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  alvo uuid;
begin
  for alvo in
    select distinct x from unnest(array[
      case when tg_op in ('INSERT','UPDATE') then new.peca_id end,
      case when tg_op in ('UPDATE','DELETE') then old.peca_id end
    ]) as x where x is not null
  loop
    update public.pecas p
       set estoque = coalesce((select sum(m.quantidade) from public.movimentos_estoque m where m.peca_id = alvo), 0)
     where p.id = alvo;
  end loop;
  return null;
end;
$$;

create trigger movimentos_estoque_recalcular
  after insert or update or delete on public.movimentos_estoque
  for each row execute function public.recalcular_estoque();

-- ---------------------------------------------------------------------
-- Meios de cobrança e taxas
-- ---------------------------------------------------------------------
create table public.meios_cobranca (
  id                      uuid primary key default gen_random_uuid(),
  nome                    text not null,
  tipo                    text not null check (tipo in ('maquininha','link','pix','dinheiro','outro')),
  prazo_recebimento_dias  integer not null default 0, -- dias corridos até o dinheiro cair
  ativo                   boolean not null default true,
  criado_em               timestamptz not null default now(),
  atualizado_em           timestamptz not null default now()
);

create table public.taxas_cartao (
  id              uuid primary key default gen_random_uuid(),
  meio_id         uuid not null references public.meios_cobranca (id) on delete cascade,
  bandeira        text not null default 'todas' check (bandeira in ('todas','visa_master','elo_amex')),
  modalidade      text not null check (modalidade in ('debito','credito')),
  parcelas        integer not null check (parcelas between 1 and 12),
  taxa_percentual numeric(6,3) not null check (taxa_percentual >= 0),
  unique (meio_id, bandeira, modalidade, parcelas)
);

-- ---------------------------------------------------------------------
-- Configurações (uma linha só). Regras de negócio da loja ficam aqui,
-- editáveis pela tela Ajustes; o seed traz valores de exemplo.
-- ---------------------------------------------------------------------
create table public.configuracoes (
  id                       integer primary key default 1 check (id = 1),
  nome_loja                text not null default 'Minha Loja',
  telefone                 text,
  instagram                text,
  politica_troca           text,    -- texto de garantia do comprovante
  cuidados                 text,    -- "Como cuidar": um item por linha
  condicoes_pagamento      text,    -- frase das condições (catálogo e vitrine)
  -- Promissória
  nome_vendedora           text,
  documento                text,
  cidade                   text,
  -- Venda
  max_parcelas_cartao      integer not null default 4 check (max_parcelas_cartao between 1 and 12),
  max_parcelas_crediario   integer not null default 6 check (max_parcelas_crediario between 1 and 24),
  desconto_avista_percentual numeric(5,2) not null default 0 check (desconto_avista_percentual between 0 and 50),
  whatsapp_venda           text,
  -- Crediário: multa e juros (limites do Código de Defesa do Consumidor)
  aplicar_encargos         boolean not null default false,
  multa_percentual         numeric(5,2) not null default 0 check (multa_percentual between 0 and 2),
  juros_mes_percentual     numeric(5,2) not null default 0 check (juros_mes_percentual between 0 and 1),
  -- Cobrança pelo WhatsApp
  chave_pix                text,
  lembrete_dias_antes      integer not null default 3 check (lembrete_dias_antes between 0 and 15),
  atraso_repetir_dias      integer not null default 5 check (atraso_repetir_dias between 1 and 60),
  mensagem_lembrete        text,
  mensagem_atraso          text,
  mensagem_sumida          text,
  atualizado_em            timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Vendas, parcelas, pagamentos e recebimentos
-- ---------------------------------------------------------------------
create table public.vendas (
  id                  uuid primary key default gen_random_uuid(),
  numero              bigint generated by default as identity unique,
  cliente_id          uuid references public.clientes (id),
  data                timestamptz not null default now(),
  subtotal            numeric(12,2) not null default 0,
  desconto            numeric(12,2) not null default 0,
  total               numeric(12,2) not null default 0,
  entrada             numeric(12,2) not null default 0 check (entrada >= 0),
  credito_usado       numeric(12,2) not null default 0 check (credito_usado >= 0),
  forma_pagamento     text not null default 'dinheiro'
                      check (forma_pagamento in ('dinheiro','pix','cartao_debito','cartao_credito','link','crediario','misto')),
  meio_id             uuid references public.meios_cobranca (id),
  bandeira            text check (bandeira in ('visa_master','elo_amex')),
  parcelas_cartao     integer,
  taxa_percentual     numeric(6,3),
  valor_liquido       numeric(12,2),
  status              text not null default 'concluida' check (status in ('concluida','cancelada')),
  observacoes         text,
  origem              text not null default 'pc' check (origem in ('pc','celular','importacao')),
  cancelada_em        timestamptz,
  cancelada_motivo    text,
  cancelada_por       uuid,
  substitui_venda_id  uuid references public.vendas (id),
  substituida_por_id  uuid references public.vendas (id),
  criado_por          uuid default auth.uid(),
  criado_em           timestamptz not null default now(),
  atualizado_em       timestamptz not null default now()
);
create index vendas_cliente_idx on public.vendas (cliente_id);
create index vendas_data_idx on public.vendas (data);

create table public.venda_itens (
  id              uuid primary key default gen_random_uuid(),
  venda_id        uuid not null references public.vendas (id) on delete cascade,
  peca_id         uuid references public.pecas (id),
  descricao       text not null,
  quantidade      integer not null default 1 check (quantidade > 0),
  preco_unitario  numeric(12,2) not null,
  custo_unitario  numeric(12,2) not null default 0,  -- custo da época
  desconto        numeric(12,2) not null default 0
);
create index venda_itens_venda_idx on public.venda_itens (venda_id);

create table public.parcelas (
  id                    uuid primary key default gen_random_uuid(),
  venda_id              uuid references public.vendas (id) on delete cascade,
  cliente_id            uuid references public.clientes (id),
  numero                integer not null,
  total_parcelas        integer not null,
  vencimento            date not null,
  valor                 numeric(12,2) not null check (valor >= 0),
  valor_pago            numeric(12,2) not null default 0,
  desconto              numeric(12,2) not null default 0 check (desconto >= 0),
  status                text not null default 'aberta'
                        check (status in ('aberta','paga','cancelada','a_conferir','renegociada')),
  origem                text not null default 'venda'
                        check (origem in ('venda','saldo_anterior','importacao','renegociacao')),
  renegociacao_id       uuid,
  multa_percentual      numeric(5,2) not null default 0 check (multa_percentual between 0 and 2),
  juros_mes_percentual  numeric(5,2) not null default 0 check (juros_mes_percentual between 0 and 1),
  criado_em             timestamptz not null default now(),
  atualizado_em         timestamptz not null default now()
);
create index parcelas_cliente_idx on public.parcelas (cliente_id);
create index parcelas_vencimento_idx on public.parcelas (vencimento) where status = 'aberta';

create table public.pagamentos (
  id                   uuid primary key default gen_random_uuid(),
  cliente_id           uuid not null references public.clientes (id),
  data                 timestamptz not null default now(),
  valor                numeric(12,2) not null check (valor >= 0),        -- dinheiro recebido (inclui multa e juros)
  desconto             numeric(12,2) not null default 0 check (desconto >= 0),
  multa                numeric(12,2) not null default 0 check (multa >= 0),
  juros                numeric(12,2) not null default 0 check (juros >= 0),
  encargos_dispensados numeric(12,2) not null default 0 check (encargos_dispensados >= 0),
  forma                text not null default 'dinheiro'
                       check (forma in ('dinheiro','pix','cartao_debito','cartao_credito','link','credito','perdao')),
  observacoes          text,
  origem               text not null default 'celular' check (origem in ('pc','celular')),
  ativo                boolean not null default true,                    -- false = desfeito
  desfeito_em          timestamptz,
  desfeito_motivo      text,
  criado_em            timestamptz not null default now(),
  atualizado_em        timestamptz not null default now(),
  criado_por           uuid default auth.uid(),
  check (valor + desconto > 0)
);
create index pagamentos_cliente_idx on public.pagamentos (cliente_id, data);

create table public.recebimentos (
  id           uuid primary key default gen_random_uuid(),
  parcela_id   uuid not null references public.parcelas (id) on delete cascade,
  pagamento_id uuid references public.pagamentos (id),
  data         date not null default current_date,
  valor        numeric(12,2) not null,           -- quanto abateu da parcela (sem multa e juros)
  desconto     numeric(12,2) not null default 0 check (desconto >= 0),
  multa        numeric(12,2) not null default 0 check (multa >= 0),
  juros        numeric(12,2) not null default 0 check (juros >= 0),
  dias_atraso  integer not null default 0 check (dias_atraso >= 0),
  forma        text not null default 'dinheiro',
  observacoes  text,
  ativo        boolean not null default true,
  criado_em    timestamptz not null default now(),
  check (valor >= 0 and valor + desconto > 0)
);
create index recebimentos_pagamento_idx on public.recebimentos (pagamento_id);
create index recebimentos_parcela_idx on public.recebimentos (parcela_id);

-- Assinatura da cliente na promissória (PNG em data URL; ~10–30 KB)
create table public.assinaturas (
  id            uuid primary key default gen_random_uuid(),
  venda_id      uuid not null references public.vendas (id) on delete cascade,
  imagem        text not null check (imagem like 'data:image/png;base64,%'),
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  criado_por    uuid default auth.uid()
);
create index assinaturas_venda_idx on public.assinaturas (venda_id);

-- Avisos da sincronização (ex.: peça vendida duas vezes em aparelhos diferentes)
create table public.alertas (
  id            uuid primary key default gen_random_uuid(),
  tipo          text not null check (tipo in ('estoque_insuficiente','pagamento_conferir','outro')),
  mensagem      text not null,
  venda_id      uuid references public.vendas (id) on delete cascade,
  peca_id       uuid references public.pecas (id),
  pagamento_id  uuid references public.pagamentos (id) on delete cascade,
  resolvido     boolean not null default false,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index alertas_abertos_idx on public.alertas (criado_em) where not resolvido and ativo;

-- ---------------------------------------------------------------------
-- Trilha de correções
-- ---------------------------------------------------------------------
create table public.ajustes (
  id            uuid primary key default gen_random_uuid(),
  tabela        text not null,
  registro_id   uuid not null,
  valor_antes   jsonb,
  valor_depois  jsonb,
  motivo        text not null,
  criado_em     timestamptz not null default now(),
  criado_por    uuid default auth.uid()
);
create index ajustes_criado_em_idx on public.ajustes (criado_em desc);
create index ajustes_registro_idx on public.ajustes (registro_id);

-- ---------------------------------------------------------------------
-- Crédito da cliente: um extrato (positivo entra, negativo sai)
-- ---------------------------------------------------------------------
create table public.creditos_cliente (
  id            uuid primary key default gen_random_uuid(),
  cliente_id    uuid not null references public.clientes (id),
  valor         numeric(12,2) not null check (valor <> 0),
  tipo          text not null check (tipo in ('cancelamento','uso_venda','uso_parcelas','devolucao','ajuste')),
  venda_id      uuid references public.vendas (id),
  pagamento_id  uuid references public.pagamentos (id),
  descricao     text not null,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  criado_por    uuid default auth.uid()
);
create index creditos_cliente_cliente_idx on public.creditos_cliente (cliente_id);

create view public.creditos_saldo
with (security_invoker = true) as
select cliente_id, sum(valor) as saldo
  from public.creditos_cliente
 where ativo
 group by cliente_id
having abs(sum(valor)) > 0.004;

-- ---------------------------------------------------------------------
-- Saldo de abertura importado (planilha CSV do controle anterior).
-- Só referência: não é cobrado até ser conferido com a cliente, quando
-- definir_saldo_anterior() o transforma em parcelas normais.
-- ---------------------------------------------------------------------
create table public.saldos_importados (
  id                 uuid primary key default gen_random_uuid(),
  cliente_id         uuid not null unique references public.clientes (id) on delete cascade,
  valor              numeric(12,2) not null check (valor >= 0),
  parcelas           integer not null default 1 check (parcelas >= 0),
  ultimo_vencimento  date,
  observacoes        text,
  importado_em       timestamptz not null default now()
);

create view public.saldos_importados_resumo
with (security_invoker = true) as
select cliente_id, parcelas as parcelas_abertas, valor as aberto, ultimo_vencimento
  from public.saldos_importados;

-- ---------------------------------------------------------------------
-- Catálogos (links públicos da vitrine)
-- ---------------------------------------------------------------------
create table public.catalogos (
  id            uuid primary key default gen_random_uuid(),
  slug          text not null unique check (slug ~ '^[a-z0-9-]{4,40}$' and slug not in ('tudo','novidades')),
  titulo        text,
  modo          text not null check (modo in ('estoque','novidades','selecao')),
  colecao_id    uuid references public.colecoes (id),
  pecas         uuid[] not null default '{}',
  mostrar_preco boolean not null default true,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  criado_por    uuid default auth.uid()
);

-- ---------------------------------------------------------------------
-- Cobrança: lembretes enviados pelo WhatsApp (o id vem do aparelho)
-- ---------------------------------------------------------------------
create table public.lembretes (
  id          uuid primary key default gen_random_uuid(),
  cliente_id  uuid not null references public.clientes (id),
  tipo        text not null check (tipo in ('lembrete','atraso')),
  parcelas    uuid[] not null default '{}',
  valor       numeric(12,2) not null default 0 check (valor >= 0),
  enviado_em  timestamptz not null default now(),
  ativo       boolean not null default true,
  criado_em   timestamptz not null default now(),
  criado_por  uuid default auth.uid()
);
create index lembretes_cliente_idx on public.lembretes (cliente_id, enviado_em desc);
create index lembretes_enviado_idx on public.lembretes (enviado_em);

-- ---------------------------------------------------------------------
-- Recebíveis do cartão: um por venda no cartão (id = id da venda)
-- ---------------------------------------------------------------------
create table public.recebiveis_cartao (
  id               uuid primary key references public.vendas (id) on delete cascade,
  meio_id          uuid references public.meios_cobranca (id),
  adquirente       text not null,
  bruto            numeric(12,2) not null check (bruto >= 0),
  taxa_percentual  numeric(6,3),
  taxa_valor       numeric(12,2) not null default 0,
  liquido          numeric(12,2) not null check (liquido >= 0),
  data_prevista    date not null,
  conferido_em     timestamptz,
  conferido_por    uuid,
  ativo            boolean not null default true,
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now()
);
create index recebiveis_cartao_data_idx on public.recebiveis_cartao (data_prevista) where conferido_em is null and ativo;

-- ---------------------------------------------------------------------
-- Contas a pagar (cada linha é uma parcela; lançadas juntas = mesmo lancamento_id)
-- ---------------------------------------------------------------------
create table public.contas_pagar (
  id              uuid primary key default gen_random_uuid(),
  lancamento_id   uuid not null,
  fornecedor_id   uuid references public.fornecedores (id),
  descricao       text not null check (trim(descricao) <> ''),
  numero          integer not null default 1 check (numero >= 1),
  total_parcelas  integer not null default 1 check (total_parcelas >= 1),
  vencimento      date not null,
  valor           numeric(12,2) not null check (valor > 0),
  valor_pago      numeric(12,2) not null default 0 check (valor_pago >= 0),
  status          text not null default 'aberta' check (status in ('aberta','paga','cancelada')),
  observacoes     text,
  ativo           boolean not null default true,
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now(),
  criado_por      uuid default auth.uid()
);
create index contas_pagar_vencimento_idx on public.contas_pagar (vencimento) where status = 'aberta';
create index contas_pagar_fornecedor_idx on public.contas_pagar (fornecedor_id);
create index contas_pagar_lancamento_idx on public.contas_pagar (lancamento_id);

create table public.pagamentos_conta (
  id              uuid primary key default gen_random_uuid(),
  conta_id        uuid not null references public.contas_pagar (id),
  data            date not null default current_date,
  valor           numeric(12,2) not null check (valor > 0),
  forma           text not null default 'pix' check (forma in ('pix','dinheiro','boleto','cartao','transferencia','outro')),
  observacoes     text,
  ativo           boolean not null default true,
  desfeito_em     timestamptz,
  desfeito_motivo text,
  criado_em       timestamptz not null default now(),
  criado_por      uuid default auth.uid()
);
create index pagamentos_conta_conta_idx on public.pagamentos_conta (conta_id);

-- ---------------------------------------------------------------------
-- Web Push: um registro por aparelho que ativou as notificações
-- (endpoint e chaves públicas; nada secreto)
-- ---------------------------------------------------------------------
create table public.push_assinaturas (
  id            uuid primary key default gen_random_uuid(),
  endpoint      text not null unique,
  p256dh        text not null,
  auth          text not null,
  user_id       uuid references auth.users (id) on delete cascade,
  aparelho      text,
  ativo         boolean not null default true,
  ultimo_envio  timestamptz,
  falhas        integer not null default 0,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Gatilhos de atualizado_em, RLS e permissões
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['categorias','colecoes','fornecedores','clientes','pecas','meios_cobranca','configuracoes',
                           'vendas','parcelas','pagamentos','assinaturas','alertas','catalogos','recebiveis_cartao',
                           'contas_pagar','push_assinaturas']
  loop
    execute format('create trigger %I before update on public.%I for each row execute function public.tocar_atualizado_em()',
                   t || '_atualizado_em', t);
  end loop;

  foreach t in array array['categorias','colecoes','fornecedores','clientes','pecas','peca_colecao','fotos_peca',
                           'movimentos_estoque','meios_cobranca','taxas_cartao','configuracoes','vendas','venda_itens',
                           'parcelas','pagamentos','recebimentos','assinaturas','alertas','ajustes','creditos_cliente',
                           'saldos_importados','catalogos','lembretes','recebiveis_cartao','contas_pagar',
                           'pagamentos_conta','push_assinaturas']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "autorizados" on public.%I for all to authenticated
                      using ((select public.usuario_autorizado())) with check ((select public.usuario_autorizado()))', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

grant select on public.usuarios_autorizados to authenticated;
grant all on public.usuarios_autorizados to service_role;
grant select on public.creditos_saldo, public.saldos_importados_resumo to authenticated, service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;

-- =====================================================================
-- Funções
-- Todas conferem usuario_autorizado() e rodam com as permissões de quem
-- chama (RLS vale normalmente), exceto onde indicado.
-- =====================================================================

create or replace function public.saldo_credito(p_cliente uuid)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(sum(valor), 0) from public.creditos_cliente where cliente_id = p_cliente and ativo;
$$;

-- Nome de quem fez cada ajuste (a tabela de usuários só mostra o próprio registro)
create or replace function public.nomes_usuarios()
returns table (user_id uuid, nome text)
language sql
stable
security definer
set search_path = ''
as $$
  select u.user_id, u.nome from public.usuarios_autorizados u where public.usuario_autorizado();
$$;

-- ---------------------------------------------------------------------
-- Recebível do cartão: gerado pela venda (só a parte paga no cartão) e
-- desativado se a venda for cancelada.
-- Data prevista = dia da venda + prazo do meio de cobrança (dias corridos).
-- ---------------------------------------------------------------------
create or replace function public.gerar_recebivel_cartao()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_meio    public.meios_cobranca%rowtype;
  v_bruto   numeric;
  v_liquido numeric;
begin
  if new.forma_pagamento not in ('cartao_debito','cartao_credito','link') or new.meio_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.status = 'cancelada' then
    update public.recebiveis_cartao set ativo = false where id = new.id;
    return new;
  end if;
  select * into v_meio from public.meios_cobranca where id = new.meio_id;
  v_bruto := new.total - coalesce(new.credito_usado, 0);
  if v_bruto <= 0 then
    return new;
  end if;
  v_liquido := coalesce(new.valor_liquido, round(v_bruto * (1 - coalesce(new.taxa_percentual, 0) / 100), 2));

  insert into public.recebiveis_cartao (id, meio_id, adquirente, bruto, taxa_percentual, taxa_valor, liquido, data_prevista)
  values (new.id, new.meio_id, coalesce(v_meio.nome, 'Cartão'), v_bruto, new.taxa_percentual,
          v_bruto - v_liquido, v_liquido,
          (new.data at time zone 'America/Sao_Paulo')::date + coalesce(v_meio.prazo_recebimento_dias, 0))
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger vendas_recebivel_cartao after insert or update of status on public.vendas
  for each row execute function public.gerar_recebivel_cartao();

create or replace function public.recebivel_conferido_por()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.conferido_em is distinct from old.conferido_em then
    new.conferido_por := case when new.conferido_em is null then null else auth.uid() end;
  end if;
  return new;
end;
$$;

create trigger recebiveis_cartao_conferido_por before update on public.recebiveis_cartao
  for each row execute function public.recebivel_conferido_por();

-- ---------------------------------------------------------------------
-- registrar_venda(p): grava uma venda feita no celular, de uma vez só.
--
-- p = {
--   id, data, cliente_id, subtotal, desconto, total, entrada, credito_usado,
--   forma_pagamento, meio_id, bandeira, parcelas_cartao, taxa_percentual, valor_liquido, observacoes,
--   cliente_novo: { id, nome, telefone, cpf } | null,
--   itens:    [{ id, peca_id, descricao, quantidade, preco_unitario, custo_unitario, desconto }],
--   parcelas: [{ id, numero, total_parcelas, vencimento, valor, paga, forma, multa_percentual, juros_mes_percentual }]
-- }
-- Devolve { numero, ja_existia, avisos: [texto] }. Reenviar não duplica.
-- Estoque insuficiente não bloqueia (a peça já foi entregue): vira alerta.
-- ---------------------------------------------------------------------
create or replace function public.registrar_venda(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id      uuid := (p->>'id')::uuid;
  v_numero  bigint;
  v_cfg     public.configuracoes%rowtype;
  v_credito numeric := round(coalesce((p->>'credito_usado')::numeric, 0), 2);
  v_saldo   numeric;
  it        jsonb;
  pa        jsonb;
  v_peca    record;
  v_qtd     integer;
  avisos    text[] := '{}';
  aviso     text;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;

  select numero into v_numero from public.vendas where id = v_id;
  if found then
    return jsonb_build_object('numero', v_numero, 'ja_existia', true, 'avisos', '[]'::jsonb);
  end if;

  select * into v_cfg from public.configuracoes where id = 1;

  if jsonb_typeof(p->'cliente_novo') = 'object' then
    insert into public.clientes (id, nome, telefone, cpf)
    values ((p->'cliente_novo'->>'id')::uuid,
            p->'cliente_novo'->>'nome',
            nullif(p->'cliente_novo'->>'telefone', ''),
            nullif(p->'cliente_novo'->>'cpf', ''))
    on conflict (id) do nothing;
  end if;

  if v_credito > 0 and p->>'cliente_id' is null then
    raise exception 'Para usar crédito, escolha a cliente';
  end if;

  insert into public.vendas (id, cliente_id, data, subtotal, desconto, total, entrada, forma_pagamento,
                             meio_id, bandeira, parcelas_cartao, taxa_percentual, valor_liquido, observacoes, origem,
                             credito_usado)
  values (v_id,
          (p->>'cliente_id')::uuid,
          coalesce((p->>'data')::timestamptz, now()),
          (p->>'subtotal')::numeric,
          coalesce((p->>'desconto')::numeric, 0),
          (p->>'total')::numeric,
          coalesce((p->>'entrada')::numeric, 0),
          p->>'forma_pagamento',
          (p->>'meio_id')::uuid,
          p->>'bandeira',
          (p->>'parcelas_cartao')::integer,
          (p->>'taxa_percentual')::numeric,
          (p->>'valor_liquido')::numeric,
          nullif(p->>'observacoes', ''),
          'celular',
          v_credito)
  returning numero into v_numero;

  if v_credito > 0 then
    v_saldo := public.saldo_credito((p->>'cliente_id')::uuid);
    insert into public.creditos_cliente (cliente_id, valor, tipo, venda_id, descricao)
    values ((p->>'cliente_id')::uuid, -v_credito, 'uso_venda', v_id, format('Usado na venda nº %s', v_numero));
    if v_saldo < v_credito - 0.005 then
      aviso := format('Venda nº %s usou R$ %s de crédito, mas a cliente tinha R$ %s. Confira em Correções.', v_numero, v_credito, v_saldo);
      avisos := avisos || aviso;
      insert into public.alertas (tipo, mensagem, venda_id) values ('outro', aviso, v_id);
    end if;
  end if;

  for it in select * from jsonb_array_elements(coalesce(p->'itens', '[]'::jsonb))
  loop
    v_qtd := (it->>'quantidade')::integer;
    insert into public.venda_itens (id, venda_id, peca_id, descricao, quantidade, preco_unitario, custo_unitario, desconto)
    values ((it->>'id')::uuid, v_id, (it->>'peca_id')::uuid, it->>'descricao', v_qtd,
            (it->>'preco_unitario')::numeric, coalesce((it->>'custo_unitario')::numeric, 0),
            coalesce((it->>'desconto')::numeric, 0));

    if it->>'peca_id' is not null then
      select id, codigo, estoque into v_peca from public.pecas where id = (it->>'peca_id')::uuid for update;
      if found then
        if v_peca.estoque < v_qtd then
          aviso := format('Peça %s: estoque era %s e a venda nº %s levou %s. Confira em Correções (venda repetida?).',
                          v_peca.codigo, v_peca.estoque, v_numero, v_qtd);
          avisos := avisos || aviso;
          insert into public.alertas (tipo, mensagem, venda_id, peca_id)
          values ('estoque_insuficiente', aviso, v_id, v_peca.id);
        end if;
        insert into public.movimentos_estoque (peca_id, tipo, quantidade, motivo, venda_id)
        values (v_peca.id, 'venda', -v_qtd, format('Venda nº %s', v_numero), v_id);
      end if;
    end if;
  end loop;

  -- Parcelas do crediário (a entrada vem como parcela já paga)
  for pa in select * from jsonb_array_elements(coalesce(p->'parcelas', '[]'::jsonb))
  loop
    insert into public.parcelas (id, venda_id, cliente_id, numero, total_parcelas, vencimento, valor, valor_pago, status,
                                 multa_percentual, juros_mes_percentual)
    values ((pa->>'id')::uuid, v_id, (p->>'cliente_id')::uuid,
            (pa->>'numero')::integer, (pa->>'total_parcelas')::integer, (pa->>'vencimento')::date,
            (pa->>'valor')::numeric,
            case when (pa->>'paga')::boolean then (pa->>'valor')::numeric else 0 end,
            case when (pa->>'paga')::boolean then 'paga' else 'aberta' end,
            least(greatest(coalesce((pa->>'multa_percentual')::numeric,
                    case when v_cfg.aplicar_encargos then v_cfg.multa_percentual else 0 end, 0), 0), 2),
            least(greatest(coalesce((pa->>'juros_mes_percentual')::numeric,
                    case when v_cfg.aplicar_encargos then v_cfg.juros_mes_percentual else 0 end, 0), 0), 1));

    if (pa->>'paga')::boolean then
      insert into public.recebimentos (parcela_id, data, valor, forma, observacoes)
      values ((pa->>'id')::uuid, (pa->>'vencimento')::date, (pa->>'valor')::numeric,
              coalesce(pa->>'forma', 'dinheiro'), 'Entrada na venda');
    end if;
  end loop;

  return jsonb_build_object('numero', v_numero, 'ja_existia', false, 'avisos', to_jsonb(avisos));
end;
$$;

-- ---------------------------------------------------------------------
-- registrar_pagamento(p): pagamento do crediário feito no celular.
-- p = { id, cliente_id, data, valor, desconto, multa, juros, encargos_dispensados, forma, observacoes, origem,
--       itens: [{ id, parcela_id, valor, desconto, multa, juros, dias_atraso }] }
-- O aparelho já distribuiu o valor entre as parcelas. Se uma parcela não
-- está mais aberta ou o valor passa do saldo (pago em outro aparelho), grava
-- assim mesmo (o dinheiro foi recebido) e cria um alerta.
-- ---------------------------------------------------------------------
create or replace function public.registrar_pagamento(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id      uuid := (p->>'id')::uuid;
  v_cliente uuid := (p->>'cliente_id')::uuid;
  it        jsonb;
  v_par     public.parcelas%rowtype;
  v_valor   numeric;
  v_desc    numeric;
  v_saldo   numeric;
  avisos    text[] := '{}';
  aviso     text;
  v_rotulo  text;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;

  if exists (select 1 from public.pagamentos where id = v_id) then
    return jsonb_build_object('ja_existia', true, 'avisos', '[]'::jsonb);
  end if;

  insert into public.pagamentos (id, cliente_id, data, valor, desconto, multa, juros, encargos_dispensados,
                                 forma, observacoes, origem)
  values (v_id, v_cliente,
          coalesce((p->>'data')::timestamptz, now()),
          (p->>'valor')::numeric,
          coalesce((p->>'desconto')::numeric, 0),
          coalesce((p->>'multa')::numeric, 0),
          coalesce((p->>'juros')::numeric, 0),
          coalesce((p->>'encargos_dispensados')::numeric, 0),
          coalesce(p->>'forma', 'dinheiro'),
          nullif(p->>'observacoes', ''),
          coalesce(p->>'origem', 'celular'));

  for it in select * from jsonb_array_elements(coalesce(p->'itens', '[]'::jsonb))
  loop
    v_valor := coalesce((it->>'valor')::numeric, 0);
    v_desc  := coalesce((it->>'desconto')::numeric, 0);
    continue when v_valor + v_desc + coalesce((it->>'multa')::numeric, 0) + coalesce((it->>'juros')::numeric, 0) <= 0;

    select * into v_par from public.parcelas where id = (it->>'parcela_id')::uuid for update;
    if not found then
      raise exception 'Parcela % não encontrada', it->>'parcela_id';
    end if;
    v_rotulo := format('Parcela %s/%s (venc. %s)', v_par.numero, v_par.total_parcelas, to_char(v_par.vencimento, 'DD/MM/YYYY'));

    if v_par.cliente_id is distinct from v_cliente then
      raise exception '% não é desta cliente', v_rotulo;
    end if;

    v_saldo := v_par.valor - v_par.valor_pago - v_par.desconto;
    aviso := null;
    if v_par.status <> 'aberta' then
      aviso := format('%s estava "%s" e recebeu R$ %s. Confira em Correções.', v_rotulo, v_par.status, v_valor + v_desc);
    elsif v_valor + v_desc > v_saldo + 0.005 then
      aviso := format('%s: saldo era R$ %s e foram abatidos R$ %s. Confira em Correções (pago duas vezes?).',
                      v_rotulo, v_saldo, v_valor + v_desc);
    end if;
    if aviso is not null then
      avisos := avisos || aviso;
      insert into public.alertas (tipo, mensagem, pagamento_id) values ('pagamento_conferir', aviso, v_id);
    end if;

    insert into public.recebimentos (id, parcela_id, pagamento_id, data, valor, desconto, multa, juros, dias_atraso,
                                     forma, observacoes)
    values ((it->>'id')::uuid, v_par.id, v_id,
            (coalesce((p->>'data')::timestamptz, now()) at time zone 'America/Sao_Paulo')::date,
            v_valor, v_desc,
            coalesce((it->>'multa')::numeric, 0), coalesce((it->>'juros')::numeric, 0),
            coalesce((it->>'dias_atraso')::integer, 0),
            coalesce(p->>'forma', 'dinheiro'), nullif(p->>'observacoes', ''));

    update public.parcelas
       set valor_pago = valor_pago + v_valor,
           desconto   = desconto + v_desc,
           status     = case when status = 'aberta' and valor - (valor_pago + v_valor) - (desconto + v_desc) <= 0.005
                             then 'paga' else status end
     where id = v_par.id;
  end loop;

  return jsonb_build_object('ja_existia', false, 'avisos', to_jsonb(avisos));
end;
$$;

-- desfazer_pagamento(id, motivo): devolve o saldo às parcelas (e o crédito usado, se houver).
create or replace function public.desfazer_pagamento(p_id uuid, p_motivo text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_pag   public.pagamentos%rowtype;
  v_rec   record;
  v_antes jsonb := '[]'::jsonb;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;

  select * into v_pag from public.pagamentos where id = p_id for update;
  if not found then
    raise exception 'Pagamento não encontrado';
  end if;
  if not v_pag.ativo then
    return;
  end if;

  for v_rec in
    select r.id, r.valor, r.desconto, pa.id as parcela_id, pa.valor_pago, pa.desconto as par_desconto, pa.status
      from public.recebimentos r join public.parcelas pa on pa.id = r.parcela_id
     where r.pagamento_id = p_id and r.ativo
     for update of r, pa
  loop
    v_antes := v_antes || jsonb_build_object('parcela_id', v_rec.parcela_id, 'valor_pago', v_rec.valor_pago,
                                             'desconto', v_rec.par_desconto, 'status', v_rec.status);
    update public.parcelas
       set valor_pago = greatest(valor_pago - v_rec.valor, 0),
           desconto   = greatest(desconto - v_rec.desconto, 0),
           status     = case when status = 'paga' then 'aberta' else status end
     where id = v_rec.parcela_id;
    update public.recebimentos set ativo = false where id = v_rec.id;
  end loop;

  update public.pagamentos set ativo = false, desfeito_em = now(), desfeito_motivo = p_motivo where id = p_id;
  update public.alertas set resolvido = true where pagamento_id = p_id;
  update public.creditos_cliente set ativo = false where pagamento_id = p_id;

  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('pagamentos', p_id,
          jsonb_build_object('ativo', true, 'valor', v_pag.valor, 'desconto', v_pag.desconto, 'forma', v_pag.forma,
                             'cliente_id', v_pag.cliente_id, 'parcelas', v_antes),
          jsonb_build_object('ativo', false),
          p_motivo);
end;
$$;

-- ---------------------------------------------------------------------
-- Saldo de abertura: a conferência da cliente, feita uma vez.
-- p = { id, cliente_id, data, valor_total, observacoes,
--       parcelas: [{ id, numero, total_parcelas, vencimento, valor }] }  -- vazio = "Não deve nada"
-- Se a cliente já foi conferida (outro aparelho), nada é criado: volta um
-- aviso e fica um alerta. O id vai para `ajustes`: reenviar não duplica.
-- ---------------------------------------------------------------------
create or replace function public.definir_saldo_anterior(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id       uuid := (p->>'id')::uuid;
  v_cliente  public.clientes%rowtype;
  v_cfg      public.configuracoes%rowtype;
  v_data     timestamptz := coalesce((p->>'data')::timestamptz, now());
  v_total    numeric := round(coalesce((p->>'valor_total')::numeric, 0), 2);
  v_soma     numeric := 0;
  v_importado numeric;
  v_qtd      integer;
  pa         jsonb;
  aviso      text;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;

  if exists (select 1 from public.ajustes where id = v_id) then
    return jsonb_build_object('ja_existia', true, 'avisos', '[]'::jsonb);
  end if;

  select * into v_cliente from public.clientes where id = (p->>'cliente_id')::uuid for update;
  if not found then
    raise exception 'Cliente não encontrada';
  end if;

  select coalesce(sum(valor), 0) into v_importado from public.saldos_importados where cliente_id = v_cliente.id;

  if v_cliente.saldo_conferido_em is not null then
    aviso := format('%s já tinha o saldo conferido em %s (R$ %s). O novo saldo de R$ %s não foi lançado. Confira em Correções.',
                    v_cliente.nome, to_char(v_cliente.saldo_conferido_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY'),
                    coalesce(v_cliente.saldo_conferido_valor, 0), v_total);
    insert into public.alertas (tipo, mensagem) values ('outro', aviso);
    insert into public.ajustes (id, tabela, registro_id, valor_antes, valor_depois, motivo)
    values (v_id, 'clientes', v_cliente.id, null,
            jsonb_build_object('ignorado', true, 'valor_total', v_total, 'parcelas', coalesce(p->'parcelas', '[]'::jsonb)),
            'Saldo anterior ignorado: cliente já conferida');
    return jsonb_build_object('ja_existia', false, 'avisos', jsonb_build_array(aviso));
  end if;

  select count(*), coalesce(sum((x->>'valor')::numeric), 0) into v_qtd, v_soma
    from jsonb_array_elements(coalesce(p->'parcelas', '[]'::jsonb)) x;
  if abs(v_soma - v_total) > 0.005 then
    raise exception 'As parcelas somam R$ % e o saldo informado é R$ %', v_soma, v_total;
  end if;
  if v_total < 0 or (v_total > 0 and v_qtd = 0) then
    raise exception 'Saldo inválido';
  end if;

  select * into v_cfg from public.configuracoes where id = 1;

  for pa in select * from jsonb_array_elements(coalesce(p->'parcelas', '[]'::jsonb))
  loop
    insert into public.parcelas (id, venda_id, cliente_id, numero, total_parcelas, vencimento, valor, status, origem,
                                 multa_percentual, juros_mes_percentual)
    values ((pa->>'id')::uuid, null, v_cliente.id,
            (pa->>'numero')::integer, (pa->>'total_parcelas')::integer, (pa->>'vencimento')::date,
            round((pa->>'valor')::numeric, 2), 'aberta', 'saldo_anterior',
            case when v_cfg.aplicar_encargos then coalesce(v_cfg.multa_percentual, 0) else 0 end,
            case when v_cfg.aplicar_encargos then coalesce(v_cfg.juros_mes_percentual, 0) else 0 end);
  end loop;

  update public.clientes set saldo_conferido_em = v_data, saldo_conferido_valor = v_total where id = v_cliente.id;

  insert into public.ajustes (id, tabela, registro_id, valor_antes, valor_depois, motivo)
  values (v_id, 'clientes', v_cliente.id,
          jsonb_build_object('saldo_conferido_em', null, 'saldo_importado', v_importado),
          jsonb_build_object('saldo_conferido_em', v_data, 'saldo_conferido_valor', v_total,
                             'parcelas', coalesce(p->'parcelas', '[]'::jsonb),
                             'observacoes', nullif(p->>'observacoes', '')),
          case when v_total > 0 then 'Saldo de abertura definido'
               else 'Saldo de abertura conferido: não deve nada' end);

  return jsonb_build_object('ja_existia', false, 'avisos', '[]'::jsonb);
end;
$$;

-- refazer_saldo_anterior(cliente, motivo): desfaz uma conferência errada
-- (só se ninguém pagou nada dessas parcelas ainda).
create or replace function public.refazer_saldo_anterior(p_cliente uuid, p_motivo text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_cliente public.clientes%rowtype;
  v_parcelas jsonb;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;

  select * into v_cliente from public.clientes where id = p_cliente for update;
  if not found then
    raise exception 'Cliente não encontrada';
  end if;
  if v_cliente.saldo_conferido_em is null then
    return;
  end if;

  if exists (select 1 from public.parcelas
              where cliente_id = p_cliente and origem = 'saldo_anterior' and status <> 'cancelada'
                and (valor_pago > 0 or desconto > 0)) then
    raise exception 'Já há pagamento nessas parcelas. Desfaça o pagamento antes de refazer o saldo.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'numero', numero, 'vencimento', vencimento, 'valor', valor)), '[]'::jsonb)
    into v_parcelas
    from public.parcelas
   where cliente_id = p_cliente and origem = 'saldo_anterior' and status = 'aberta';

  update public.parcelas set status = 'cancelada'
   where cliente_id = p_cliente and origem = 'saldo_anterior' and status = 'aberta';

  update public.clientes set saldo_conferido_em = null, saldo_conferido_valor = null where id = p_cliente;

  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('clientes', p_cliente,
          jsonb_build_object('saldo_conferido_em', v_cliente.saldo_conferido_em,
                             'saldo_conferido_valor', v_cliente.saldo_conferido_valor, 'parcelas', v_parcelas),
          jsonb_build_object('saldo_conferido_em', null, 'parcelas_canceladas', jsonb_array_length(v_parcelas)),
          'Refazer saldo de abertura: ' || p_motivo);
end;
$$;

-- ---------------------------------------------------------------------
-- catalogo_publico(slug): a ÚNICA leitura sem login. Só campos seguros,
-- só peças ativas e com estoque. Links fixos: 'tudo' e 'novidades'.
-- ---------------------------------------------------------------------
create or replace function public.catalogo_publico(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cat     public.catalogos%rowtype;
  v_modo    text;
  v_preco   boolean := true;
  v_titulo  text;
  v_colecao uuid;
  v_pecas   uuid[];
  v_cfg     public.configuracoes%rowtype;
  v_itens   jsonb;
begin
  p_slug := lower(trim(coalesce(p_slug, '')));
  if p_slug in ('', 'tudo') then
    v_modo := 'estoque';
  elsif p_slug = 'novidades' then
    v_modo := 'novidades';
  else
    select * into v_cat from public.catalogos where slug = p_slug and ativo;
    if not found then
      return null;
    end if;
    v_modo := v_cat.modo;
    v_preco := v_cat.mostrar_preco;
    v_titulo := v_cat.titulo;
    v_colecao := v_cat.colecao_id;
    v_pecas := v_cat.pecas;
  end if;

  select * into v_cfg from public.configuracoes where id = 1;

  select coalesce(jsonb_agg(item order by ordem_novidade desc, codigo), '[]'::jsonb) into v_itens
  from (
    select p.codigo,
           jsonb_build_object(
             'codigo', p.codigo,
             'descricao', p.descricao,
             'categoria', c.nome,
             'novidade', p.novidade,
             'preco', case when v_preco then p.preco end,
             'preco_promocional', case when v_preco then p.preco_promocional end,
             'foto', f.caminho,
             'foto_mini', f.caminho_mini
           ) as item,
           case when v_modo = 'novidades' then p.data_entrada else null end as ordem_novidade
      from public.pecas p
      left join public.categorias c on c.id = p.categoria_id
      left join lateral (
        select fp.caminho, fp.caminho_mini from public.fotos_peca fp
         where fp.peca_id = p.id
         order by fp.principal desc, fp.ordem
         limit 1
      ) f on true
     where p.ativo
       and p.estoque > 0
       and (v_modo <> 'novidades' or p.novidade)
       and (v_modo <> 'selecao' or p.id = any (v_pecas))
       and (v_colecao is null or exists (select 1 from public.peca_colecao pc where pc.peca_id = p.id and pc.colecao_id = v_colecao))
  ) x;

  return jsonb_build_object(
    'titulo', coalesce(v_titulo,
                       case v_modo when 'novidades' then 'Novidades' when 'selecao' then 'Seleção especial' else 'Catálogo' end),
    'modo', v_modo,
    'mostrar_preco', v_preco,
    'colecao', (select nome from public.colecoes where id = v_colecao),
    'loja', jsonb_build_object(
      'nome', v_cfg.nome_loja,
      'whatsapp', regexp_replace(coalesce(v_cfg.telefone, ''), '\D', '', 'g'),
      'instagram', v_cfg.instagram,
      'condicoes', v_cfg.condicoes_pagamento
    ),
    'pecas', v_itens
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Contas a pagar
-- ---------------------------------------------------------------------
-- pagar_conta(p): p = { id, conta_id, data, valor, forma, observacoes }. Não deixa pagar mais que o saldo.
create or replace function public.pagar_conta(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id    uuid := (p->>'id')::uuid;
  v_conta public.contas_pagar%rowtype;
  v_valor numeric := round((p->>'valor')::numeric, 2);
  v_saldo numeric;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if exists (select 1 from public.pagamentos_conta where id = v_id) then
    return jsonb_build_object('ja_existia', true);
  end if;
  select * into v_conta from public.contas_pagar where id = (p->>'conta_id')::uuid for update;
  if not found then
    raise exception 'Conta não encontrada';
  end if;
  if v_conta.status <> 'aberta' then
    raise exception 'Esta conta está "%"', v_conta.status;
  end if;
  v_saldo := v_conta.valor - v_conta.valor_pago;
  if v_valor is null or v_valor <= 0 then
    raise exception 'Valor inválido';
  end if;
  if v_valor > v_saldo + 0.005 then
    raise exception 'O valor (R$ %) passa do saldo da conta (R$ %)', v_valor, v_saldo;
  end if;

  insert into public.pagamentos_conta (id, conta_id, data, valor, forma, observacoes)
  values (v_id, v_conta.id, coalesce((p->>'data')::date, (now() at time zone 'America/Sao_Paulo')::date), v_valor,
          coalesce(nullif(p->>'forma', ''), 'pix'), nullif(p->>'observacoes', ''));

  update public.contas_pagar
     set valor_pago = valor_pago + v_valor,
         status = case when valor - (valor_pago + v_valor) <= 0.005 then 'paga' else status end
   where id = v_conta.id;

  return jsonb_build_object('ja_existia', false);
end;
$$;

create or replace function public.desfazer_pagamento_conta(p_id uuid, p_motivo text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_pag public.pagamentos_conta%rowtype;
  v_conta public.contas_pagar%rowtype;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;
  select * into v_pag from public.pagamentos_conta where id = p_id for update;
  if not found then
    raise exception 'Pagamento não encontrado';
  end if;
  if not v_pag.ativo then
    return;
  end if;
  select * into v_conta from public.contas_pagar where id = v_pag.conta_id for update;

  update public.contas_pagar
     set valor_pago = greatest(valor_pago - v_pag.valor, 0),
         status = case when status = 'paga' then 'aberta' else status end
   where id = v_conta.id;
  update public.pagamentos_conta set ativo = false, desfeito_em = now(), desfeito_motivo = p_motivo where id = p_id;

  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('pagamentos_conta', p_id,
          jsonb_build_object('ativo', true, 'valor', v_pag.valor, 'conta_valor_pago', v_conta.valor_pago, 'conta_status', v_conta.status),
          jsonb_build_object('ativo', false),
          p_motivo);
end;
$$;

create or replace function public.cancelar_conta(p_id uuid, p_motivo text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conta public.contas_pagar%rowtype;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;
  select * into v_conta from public.contas_pagar where id = p_id for update;
  if not found then
    raise exception 'Conta não encontrada';
  end if;
  if v_conta.status = 'cancelada' then
    return;
  end if;
  if exists (select 1 from public.pagamentos_conta where conta_id = p_id and ativo) then
    raise exception 'Esta conta tem pagamento. Desfaça o pagamento antes de cancelar.';
  end if;
  update public.contas_pagar set status = 'cancelada' where id = p_id;
  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('contas_pagar', p_id, to_jsonb(v_conta), jsonb_build_object('status', 'cancelada'), 'Conta cancelada: ' || p_motivo);
end;
$$;

-- ---------------------------------------------------------------------
-- resumo_do_dia(): o mesmo resumo do card do app, para a notificação
-- diária (Edge Function aviso-diario). Só a chave de serviço executa.
-- A cadência da cobrança vem das Configurações.
-- ---------------------------------------------------------------------
create or replace function public.resumo_do_dia()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with hoje as (select (now() at time zone 'America/Sao_Paulo')::date as d),
  cfg as (select coalesce(max(lembrete_dias_antes), 3) as antes, coalesce(max(atraso_repetir_dias), 5) as repetir
            from public.configuracoes),
  abertas as (
    select p.id, p.cliente_id, p.vencimento, p.valor - p.valor_pago - p.desconto as saldo
      from public.parcelas p
     where p.status = 'aberta' and p.cliente_id is not null and p.valor - p.valor_pago - p.desconto > 0.004
  ),
  atraso as (
    select distinct a.cliente_id
      from abertas a, hoje, cfg
     where a.vencimento < hoje.d
       and not exists (select 1 from public.lembretes l
                        where l.cliente_id = a.cliente_id and l.tipo = 'atraso' and l.ativo
                          and (l.enviado_em at time zone 'America/Sao_Paulo')::date > hoje.d - cfg.repetir)
  ),
  lembrete as (
    select distinct a.cliente_id
      from abertas a, hoje, cfg
     where a.vencimento between hoje.d and hoje.d + cfg.antes
       and not exists (select 1 from public.lembretes l where l.tipo = 'lembrete' and l.ativo and a.id = any (l.parcelas))
  )
  select jsonb_build_object(
    'data', (select d from hoje),
    'vencem_hoje', (select jsonb_build_object('qtd', count(*), 'valor', coalesce(sum(saldo), 0))
                      from abertas, hoje where vencimento = hoje.d),
    'cobrar', jsonb_build_object(
                'qtd', (select count(*) from (select cliente_id from atraso union select cliente_id from lembrete) x),
                'atraso', (select count(*) from atraso)),
    'cartao_amanha', (select coalesce(sum(liquido), 0) from public.recebiveis_cartao, hoje
                       where ativo and conferido_em is null and data_prevista = hoje.d + 1),
    'contas_semana', (select jsonb_build_object('qtd', count(*), 'valor', coalesce(sum(valor - valor_pago), 0),
                                                'atrasadas', count(*) filter (where vencimento < hoje.d))
                        from public.contas_pagar, hoje
                       where status = 'aberta' and ativo and vencimento <= hoje.d + 6)
  );
$$;

revoke execute on function public.resumo_do_dia() from public, anon, authenticated;
grant execute on function public.resumo_do_dia() to service_role;

-- =====================================================================
-- Correções (sempre com motivo, tudo ou nada, registradas em `ajustes`)
-- =====================================================================

-- Quanto já foi recebido de uma venda: dinheiro (Pix, cartão, entrada e
-- pagamentos) e crédito da cliente.
create or replace function public.recebido_da_venda(p_venda uuid, out dinheiro numeric, out credito numeric)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v public.vendas%rowtype;
begin
  select * into v from public.vendas where id = p_venda;
  credito := coalesce(v.credito_usado, 0);
  if v.forma_pagamento = 'crediario' then
    select coalesce(sum(r.valor) filter (where r.forma <> 'credito'), 0),
           credito + coalesce(sum(r.valor) filter (where r.forma = 'credito'), 0)
      into dinheiro, credito
      from public.recebimentos r join public.parcelas pa on pa.id = r.parcela_id
     where pa.venda_id = p_venda and r.ativo;
  else
    dinheiro := greatest(v.total - credito, 0);
  end if;
end;
$$;

-- previa_cancelamento(id): o que o cancelamento vai fazer (a tela pergunta antes).
create or replace function public.previa_cancelamento(p_id uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v   public.vendas%rowtype;
  r   record;
  res jsonb;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  select * into v from public.vendas where id = p_id;
  if not found then
    raise exception 'Venda não encontrada';
  end if;
  select * into r from public.recebido_da_venda(p_id);
  select jsonb_build_object(
           'numero', v.numero,
           'status', v.status,
           'total', v.total,
           'forma_pagamento', v.forma_pagamento,
           'cliente_id', v.cliente_id,
           'recebido_dinheiro', r.dinheiro,
           'recebido_credito', r.credito,
           'credito_cliente', case when v.cliente_id is null then 0 else public.saldo_credito(v.cliente_id) end,
           'pecas', (select coalesce(sum(-m.quantidade), 0) from public.movimentos_estoque m
                      where m.venda_id = p_id and m.tipo in ('venda','cancelamento')),
           'parcelas_abertas', (select count(*) from public.parcelas where venda_id = p_id and status = 'aberta'),
           'saldo_aberto', (select coalesce(sum(valor - valor_pago - desconto), 0) from public.parcelas
                             where venda_id = p_id and status = 'aberta'),
           'renegociadas', (select count(*) from public.parcelas where venda_id = p_id and status = 'renegociada'),
           'cartao', (select jsonb_build_object('liquido', liquido, 'data_prevista', data_prevista, 'conferido', conferido_em is not null)
                        from public.recebiveis_cartao where id = p_id and ativo))
    into res;
  return res;
end;
$$;

-- cancelar_venda(id, motivo, destino): devolve o estoque, cancela parcelas
-- em aberto e o recebível do cartão. Se já houve dinheiro recebido,
-- destino = 'estornar' (devolvido à cliente) ou 'credito'.
create or replace function public.cancelar_venda(p_id uuid, p_motivo text, p_destino text default null)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v         public.vendas%rowtype;
  r         record;
  m         record;
  v_itens   jsonb;
  v_parc    jsonb;
  v_credito numeric := 0;
  v_pecas   integer := 0;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;
  select * into v from public.vendas where id = p_id for update;
  if not found then
    raise exception 'Venda não encontrada';
  end if;
  if v.status = 'cancelada' then
    return jsonb_build_object('ja_cancelada', true, 'credito', 0);
  end if;
  if exists (select 1 from public.parcelas where venda_id = p_id and status = 'renegociada') then
    raise exception 'Esta venda tem parcelas renegociadas. Desfaça a renegociação da cliente antes de cancelar.';
  end if;

  select * into r from public.recebido_da_venda(p_id);
  if r.dinheiro > 0.004 and coalesce(p_destino, '') not in ('estornar','credito') then
    raise exception 'Esta venda já tem R$ % recebidos. Escolha: estornar (devolver o dinheiro) ou manter como crédito da cliente.', r.dinheiro;
  end if;
  if (r.credito > 0.004 or (r.dinheiro > 0.004 and p_destino = 'credito')) and v.cliente_id is null then
    raise exception 'Venda sem cliente: não dá para guardar crédito. Escolha estornar.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('peca_id', peca_id, 'descricao', descricao, 'quantidade', quantidade,
                                               'preco_unitario', preco_unitario)), '[]'::jsonb)
    into v_itens from public.venda_itens where venda_id = p_id;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'numero', numero, 'vencimento', vencimento, 'valor', valor,
                                               'valor_pago', valor_pago, 'status', status)), '[]'::jsonb)
    into v_parc from public.parcelas where venda_id = p_id;

  for m in
    select peca_id, sum(quantidade)::integer as qtd
      from public.movimentos_estoque
     where venda_id = p_id and tipo in ('venda','cancelamento')
     group by peca_id
    having sum(quantidade) <> 0
  loop
    insert into public.movimentos_estoque (peca_id, tipo, quantidade, motivo, venda_id)
    values (m.peca_id, 'cancelamento', -m.qtd, format('Cancelamento da venda nº %s: %s', v.numero, p_motivo), p_id);
    v_pecas := v_pecas - m.qtd;
  end loop;

  update public.parcelas set status = 'cancelada' where venda_id = p_id and status in ('aberta','a_conferir');
  update public.vendas
     set status = 'cancelada', cancelada_em = now(), cancelada_motivo = p_motivo, cancelada_por = auth.uid()
   where id = p_id;  -- o gatilho desativa o recebível do cartão
  update public.alertas set resolvido = true where venda_id = p_id and not resolvido;

  v_credito := r.credito + case when p_destino = 'credito' then r.dinheiro else 0 end;
  if v_credito > 0.004 then
    insert into public.creditos_cliente (cliente_id, valor, tipo, venda_id, descricao)
    values (v.cliente_id, round(v_credito, 2), 'cancelamento', p_id, format('Venda nº %s cancelada: %s', v.numero, p_motivo));
  end if;

  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('vendas', p_id,
          jsonb_build_object('numero', v.numero, 'status', v.status, 'total', v.total, 'forma_pagamento', v.forma_pagamento,
                             'cliente_id', v.cliente_id, 'itens', v_itens, 'parcelas', v_parc),
          jsonb_build_object('status', 'cancelada', 'pecas_devolvidas', v_pecas,
                             'recebido', r.dinheiro, 'destino', case when r.dinheiro > 0.004 then p_destino end,
                             'credito_gerado', round(v_credito, 2)),
          'Venda cancelada: ' || p_motivo);

  return jsonb_build_object('ja_cancelada', false, 'credito', round(v_credito, 2), 'pecas', v_pecas,
                            'estornado', case when p_destino = 'estornar' then r.dinheiro else 0 end);
end;
$$;

-- refazer_venda(original, motivo, nova): "Editar venda". Cancela a original
-- (o que já foi pago vira crédito) e grava a nova, numa transação só.
create or replace function public.refazer_venda(p_original uuid, p_motivo text, p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_orig  public.vendas%rowtype;
  v_canc  jsonb;
  v_nova  jsonb;
  v_id    uuid := (p->>'id')::uuid;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;
  select * into v_orig from public.vendas where id = p_original for update;
  if not found then
    raise exception 'Venda original não encontrada';
  end if;
  if v_orig.substituida_por_id = v_id then
    return jsonb_build_object('numero', (select numero from public.vendas where id = v_id), 'ja_existia', true, 'avisos', '[]'::jsonb);
  end if;
  if v_orig.status = 'cancelada' then
    raise exception 'A venda nº % já está cancelada', v_orig.numero;
  end if;

  v_canc := public.cancelar_venda(p_original, 'Editada: ' || p_motivo, 'credito');
  v_nova := public.registrar_venda(p);

  update public.vendas set substitui_venda_id = p_original where id = v_id;
  update public.vendas set substituida_por_id = v_id where id = p_original;

  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('vendas', v_id,
          jsonb_build_object('venda_original', v_orig.numero, 'total', v_orig.total, 'forma_pagamento', v_orig.forma_pagamento),
          jsonb_build_object('venda_nova', v_nova->'numero', 'total', (p->>'total')::numeric, 'forma_pagamento', p->>'forma_pagamento',
                             'credito_gerado', v_canc->'credito', 'credito_usado', coalesce((p->>'credito_usado')::numeric, 0)),
          format('Venda nº %s editada (virou a nº %s): %s', v_orig.numero, v_nova->>'numero', p_motivo));

  return v_nova || jsonb_build_object('original', v_orig.numero, 'credito_gerado', v_canc->'credito');
end;
$$;

-- ajustar_estoque(p): uma peça ou um lote.
-- p = { id, tipo: 'perda'|'quebra'|'contagem'|'outro', motivo,
--       itens: [{ peca_id, contado } | { peca_id, quantidade }] }
create or replace function public.ajustar_estoque(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id     uuid := (p->>'id')::uuid;
  v_tipo   text := coalesce(nullif(p->>'tipo', ''), 'outro');
  v_motivo text := trim(coalesce(p->>'motivo', ''));
  v_rotulo text;
  it       jsonb;
  v_peca   record;
  v_dif    integer;
  v_chave  text;
  v_feitos integer := 0;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if v_motivo = '' and v_tipo = 'outro' then
    raise exception 'Informe o motivo';
  end if;
  if v_tipo not in ('perda','quebra','contagem','outro') then
    raise exception 'Tipo de ajuste inválido';
  end if;
  v_rotulo := initcap(v_tipo) || case when v_motivo <> '' then ': ' || v_motivo else '' end;

  for it in select * from jsonb_array_elements(coalesce(p->'itens', '[]'::jsonb))
  loop
    v_chave := format('ajuste-%s-%s', v_id, it->>'peca_id');
    continue when exists (select 1 from public.movimentos_estoque where chave_unica = v_chave);

    select id, codigo, estoque into v_peca from public.pecas where id = (it->>'peca_id')::uuid for update;
    if not found then
      raise exception 'Peça % não encontrada', it->>'peca_id';
    end if;
    if it ? 'contado' then
      if (it->>'contado')::integer < 0 then
        raise exception 'Peça %: quantidade contada não pode ser negativa', v_peca.codigo;
      end if;
      v_dif := (it->>'contado')::integer - v_peca.estoque;
    else
      v_dif := (it->>'quantidade')::integer;
    end if;
    continue when coalesce(v_dif, 0) = 0;
    if v_tipo in ('perda','quebra') and v_dif > 0 then
      raise exception 'Peça %: perda e quebra só tiram do estoque', v_peca.codigo;
    end if;

    insert into public.movimentos_estoque (peca_id, tipo, quantidade, motivo, chave_unica)
    values (v_peca.id, 'ajuste', v_dif, v_rotulo, v_chave);
    insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
    values ('pecas', v_peca.id,
            jsonb_build_object('codigo', v_peca.codigo, 'estoque', v_peca.estoque),
            jsonb_build_object('estoque', v_peca.estoque + v_dif, 'diferenca', v_dif, 'tipo', v_tipo, 'lote', v_id),
            'Estoque · ' || v_rotulo);
    v_feitos := v_feitos + 1;
  end loop;

  return jsonb_build_object('ajustadas', v_feitos);
end;
$$;

-- ajustar_parcela(id, valor, vencimento, motivo): valor e/ou vencimento de uma parcela em aberto.
create or replace function public.ajustar_parcela(p_id uuid, p_valor numeric, p_vencimento date, p_motivo text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.parcelas%rowtype;
  v_valor numeric := round(coalesce(p_valor, 0), 2);
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;
  select * into v from public.parcelas where id = p_id for update;
  if not found then
    raise exception 'Parcela não encontrada';
  end if;
  if v.status <> 'aberta' then
    raise exception 'Só dá para ajustar parcela em aberto (esta está "%")', v.status;
  end if;
  if p_valor is null then
    v_valor := v.valor;
  end if;
  if v_valor < v.valor_pago + v.desconto - 0.005 then
    raise exception 'O valor (R$ %) fica abaixo do que já foi pago (R$ %)', v_valor, v.valor_pago + v.desconto;
  end if;
  if v_valor = v.valor and coalesce(p_vencimento, v.vencimento) = v.vencimento then
    return;
  end if;

  update public.parcelas
     set valor = v_valor,
         vencimento = coalesce(p_vencimento, vencimento),
         status = case when v_valor - valor_pago - desconto <= 0.005 then 'paga' else status end
   where id = p_id;

  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('parcelas', p_id,
          jsonb_build_object('valor', v.valor, 'vencimento', v.vencimento, 'cliente_id', v.cliente_id,
                             'numero', v.numero, 'total_parcelas', v.total_parcelas),
          jsonb_build_object('valor', v_valor, 'vencimento', coalesce(p_vencimento, v.vencimento)),
          'Parcela ajustada: ' || p_motivo);
end;
$$;

-- renegociar_parcelas(p): junta parcelas em aberto da cliente num parcelamento novo.
-- p = { id, cliente_id, motivo, parcelas: [ids] (vazio = todas as abertas),
--       novas: [{ id, numero, total_parcelas, vencimento, valor }], multa_percentual, juros_mes_percentual }
create or replace function public.renegociar_parcelas(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id      uuid := (p->>'id')::uuid;
  v_cliente uuid := (p->>'cliente_id')::uuid;
  v_motivo  text := trim(coalesce(p->>'motivo', ''));
  v_ids     uuid[];
  v_antigas jsonb;
  v_saldo   numeric;
  v_novo    numeric;
  v_qtd     integer;
  pa        jsonb;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if v_motivo = '' then
    raise exception 'Informe o motivo';
  end if;
  if exists (select 1 from public.parcelas where renegociacao_id = v_id) then
    return jsonb_build_object('ja_existia', true);
  end if;

  select array_agg(x::uuid) into v_ids from jsonb_array_elements_text(coalesce(p->'parcelas', '[]'::jsonb)) x;

  perform 1 from public.parcelas
   where cliente_id = v_cliente and status = 'aberta' and (v_ids is null or id = any (v_ids))
   for update;

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'venda_id', venda_id, 'numero', numero, 'total_parcelas', total_parcelas,
                                               'vencimento', vencimento, 'valor', valor, 'valor_pago', valor_pago,
                                               'desconto', desconto) order by vencimento), '[]'::jsonb),
         coalesce(sum(valor - valor_pago - desconto), 0)
    into v_antigas, v_saldo
    from public.parcelas
   where cliente_id = v_cliente and status = 'aberta' and (v_ids is null or id = any (v_ids))
     and valor - valor_pago - desconto > 0.004;

  if jsonb_array_length(v_antigas) = 0 then
    raise exception 'Nenhuma parcela em aberto para renegociar';
  end if;
  if v_ids is not null and jsonb_array_length(v_antigas) <> array_length(v_ids, 1) then
    raise exception 'Alguma parcela escolhida não está mais em aberto. Atualize a tela.';
  end if;

  select count(*), coalesce(sum((x->>'valor')::numeric), 0) into v_qtd, v_novo
    from jsonb_array_elements(coalesce(p->'novas', '[]'::jsonb)) x;
  if v_qtd = 0 or v_novo <= 0 then
    raise exception 'Informe as parcelas novas';
  end if;

  update public.parcelas set status = 'renegociada'
   where id in (select (x->>'id')::uuid from jsonb_array_elements(v_antigas) x);

  for pa in select * from jsonb_array_elements(p->'novas')
  loop
    insert into public.parcelas (id, venda_id, cliente_id, numero, total_parcelas, vencimento, valor, status, origem,
                                 renegociacao_id, multa_percentual, juros_mes_percentual)
    values ((pa->>'id')::uuid, null, v_cliente, (pa->>'numero')::integer, (pa->>'total_parcelas')::integer,
            (pa->>'vencimento')::date, round((pa->>'valor')::numeric, 2), 'aberta', 'renegociacao', v_id,
            least(greatest(coalesce((p->>'multa_percentual')::numeric, 0), 0), 2),
            least(greatest(coalesce((p->>'juros_mes_percentual')::numeric, 0), 0), 1));
  end loop;

  insert into public.ajustes (id, tabela, registro_id, valor_antes, valor_depois, motivo)
  values (v_id, 'clientes', v_cliente,
          jsonb_build_object('parcelas', v_antigas, 'saldo', v_saldo),
          jsonb_build_object('novas', p->'novas', 'total', v_novo, 'diferenca', round(v_novo - v_saldo, 2)),
          'Renegociação: ' || v_motivo);

  return jsonb_build_object('ja_existia', false, 'saldo_antes', v_saldo, 'total_novo', v_novo);
end;
$$;

-- desfazer_renegociacao(id, motivo): só se nenhuma parcela nova recebeu pagamento.
create or replace function public.desfazer_renegociacao(p_id uuid, p_motivo text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_aj public.ajustes%rowtype;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;
  select * into v_aj from public.ajustes where id = p_id;
  if not found or not exists (select 1 from public.parcelas where renegociacao_id = p_id) then
    raise exception 'Renegociação não encontrada';
  end if;
  if not exists (select 1 from public.parcelas where renegociacao_id = p_id and status <> 'cancelada') then
    return;
  end if;
  if exists (select 1 from public.parcelas where renegociacao_id = p_id and status <> 'cancelada'
              and (valor_pago > 0 or desconto > 0)) then
    raise exception 'Já há pagamento nas parcelas da renegociação. Desfaça o pagamento antes.';
  end if;

  update public.parcelas set status = 'cancelada' where renegociacao_id = p_id and status <> 'cancelada';
  update public.parcelas set status = 'aberta'
   where status = 'renegociada'
     and id in (select (x->>'id')::uuid from jsonb_array_elements(v_aj.valor_antes->'parcelas') x);

  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('clientes', v_aj.registro_id,
          jsonb_build_object('renegociacao', p_id, 'novas', v_aj.valor_depois->'novas'),
          jsonb_build_object('parcelas_reabertas', jsonb_array_length(v_aj.valor_antes->'parcelas')),
          'Renegociação desfeita: ' || p_motivo);
end;
$$;

-- Abate um valor nas parcelas da cliente criando um pagamento.
--   'perdao':  desconto, da ÚLTIMA parcela para trás (sem dinheiro).
--   'credito': pagamento com o crédito da cliente, da MAIS ANTIGA para a frente.
-- p = { id, cliente_id, valor, motivo, parcelas: [ids] (vazio = todas as abertas) }
create or replace function public.abater_parcelas(p jsonb, p_forma text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id      uuid := (p->>'id')::uuid;
  v_cliente uuid := (p->>'cliente_id')::uuid;
  v_valor   numeric := round(coalesce((p->>'valor')::numeric, 0), 2);
  v_motivo  text := trim(coalesce(p->>'motivo', ''));
  v_ids     uuid[];
  v_resto   numeric;
  v_saldo   numeric;
  v_parte   numeric;
  v_credito numeric;
  v_par     record;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if p_forma not in ('perdao','credito') then
    raise exception 'Forma inválida';
  end if;
  if v_motivo = '' and p_forma = 'perdao' then
    raise exception 'Informe o motivo';
  end if;
  if exists (select 1 from public.pagamentos where id = v_id) then
    return jsonb_build_object('ja_existia', true);
  end if;
  if v_valor <= 0 then
    raise exception 'Valor inválido';
  end if;

  select array_agg(x::uuid) into v_ids from jsonb_array_elements_text(coalesce(p->'parcelas', '[]'::jsonb)) x;
  select coalesce(sum(valor - valor_pago - desconto), 0) into v_saldo
    from public.parcelas
   where cliente_id = v_cliente and status = 'aberta' and (v_ids is null or id = any (v_ids));
  if v_valor > v_saldo + 0.005 then
    raise exception 'O valor (R$ %) passa do saldo em aberto (R$ %)', v_valor, v_saldo;
  end if;
  if p_forma = 'credito' then
    v_credito := public.saldo_credito(v_cliente);
    if v_valor > v_credito + 0.005 then
      raise exception 'A cliente tem R$ % de crédito', v_credito;
    end if;
  end if;

  insert into public.pagamentos (id, cliente_id, data, valor, desconto, forma, observacoes, origem)
  values (v_id, v_cliente, now(),
          case when p_forma = 'credito' then v_valor else 0 end,
          case when p_forma = 'perdao' then v_valor else 0 end,
          p_forma,
          case when p_forma = 'perdao' then 'Dívida perdoada: ' || v_motivo
               else 'Pago com crédito da cliente' || case when v_motivo <> '' then ': ' || v_motivo else '' end end,
          'pc');

  v_resto := v_valor;
  for v_par in
    select * from public.parcelas
     where cliente_id = v_cliente and status = 'aberta' and (v_ids is null or id = any (v_ids))
       and valor - valor_pago - desconto > 0.004
     order by case when p_forma = 'perdao' then vencimento end desc,
              case when p_forma = 'credito' then vencimento end asc,
              case when p_forma = 'perdao' then numero end desc,
              numero
     for update
  loop
    exit when v_resto <= 0.004;
    v_parte := least(v_resto, v_par.valor - v_par.valor_pago - v_par.desconto);
    insert into public.recebimentos (parcela_id, pagamento_id, data, valor, desconto, forma, observacoes)
    values (v_par.id, v_id, (now() at time zone 'America/Sao_Paulo')::date,
            case when p_forma = 'credito' then v_parte else 0 end,
            case when p_forma = 'perdao' then v_parte else 0 end,
            p_forma, nullif(v_motivo, ''));
    update public.parcelas
       set valor_pago = valor_pago + case when p_forma = 'credito' then v_parte else 0 end,
           desconto   = desconto + case when p_forma = 'perdao' then v_parte else 0 end,
           status     = case when valor - valor_pago - desconto - v_parte <= 0.005 then 'paga' else status end
     where id = v_par.id;
    v_resto := v_resto - v_parte;
  end loop;

  if p_forma = 'credito' then
    insert into public.creditos_cliente (cliente_id, valor, tipo, pagamento_id, descricao)
    values (v_cliente, -v_valor, 'uso_parcelas', v_id, 'Usado para pagar parcelas');
  end if;

  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('pagamentos', v_id,
          jsonb_build_object('cliente_id', v_cliente, 'saldo_aberto', v_saldo),
          jsonb_build_object('forma', p_forma, 'valor', v_valor, 'saldo_aberto', round(v_saldo - v_valor, 2)),
          case when p_forma = 'perdao' then 'Dívida perdoada: ' || v_motivo
               else 'Crédito usado nas parcelas' || case when v_motivo <> '' then ': ' || v_motivo else '' end end);

  return jsonb_build_object('ja_existia', false, 'saldo_restante', round(v_saldo - v_valor, 2));
end;
$$;

create or replace function public.perdoar_divida(p jsonb)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select public.abater_parcelas(p, 'perdao'); $$;

create or replace function public.usar_credito_parcelas(p jsonb)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select public.abater_parcelas(p, 'credito'); $$;

-- devolver_credito(cliente, valor, motivo): o crédito foi devolvido em dinheiro.
create or replace function public.devolver_credito(p_cliente uuid, p_valor numeric, p_motivo text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_saldo numeric;
  v_valor numeric := round(coalesce(p_valor, 0), 2);
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    raise exception 'Informe o motivo';
  end if;
  perform 1 from public.clientes where id = p_cliente for update;
  v_saldo := public.saldo_credito(p_cliente);
  if v_valor <= 0 or v_valor > v_saldo + 0.005 then
    raise exception 'Valor inválido (crédito da cliente: R$ %)', v_saldo;
  end if;
  insert into public.creditos_cliente (cliente_id, valor, tipo, descricao)
  values (p_cliente, -v_valor, 'devolucao', 'Devolvido à cliente: ' || p_motivo);
  insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
  values ('clientes', p_cliente, jsonb_build_object('credito', v_saldo), jsonb_build_object('credito', v_saldo - v_valor),
          'Crédito devolvido: ' || p_motivo);
end;
$$;

-- =====================================================================
-- Relatórios (somam no banco para o celular não baixar milhares de linhas).
-- Vendas canceladas ficam fora.
-- =====================================================================

-- Lucro por mês: faturamento, custo da época, taxas do cartão e o que de fato entrou.
create or replace function public.relatorio_lucro(p_de date, p_ate date)
returns table (mes date, vendas bigint, bruto numeric, descontos numeric, faturamento numeric,
               custo numeric, taxas numeric, recebido numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  with
  app as (
    select date_trunc('month', (v.data at time zone 'America/Sao_Paulo'))::date as mes,
           count(*) as vendas, sum(v.subtotal) as bruto, sum(v.desconto) as descontos, sum(v.total) as faturamento,
           sum((select coalesce(sum(i.quantidade * i.custo_unitario), 0) from public.venda_itens i where i.venda_id = v.id)) as custo,
           sum(case when v.forma_pagamento in ('cartao_debito','cartao_credito','link') and v.valor_liquido is not null
                    then greatest(v.total - v.credito_usado - v.valor_liquido, 0) else 0 end) as taxas
      from public.vendas v
     where v.status <> 'cancelada'
       and (v.data at time zone 'America/Sao_Paulo')::date between p_de and p_ate
     group by 1
  ),
  -- Pix e dinheiro no dia da venda, cartão no dia previsto (já passado),
  -- crediário pelos pagamentos (entrada inclusa).
  rec as (
    select date_trunc('month', d)::date as mes, sum(valor) as recebido
      from (
        select (v.data at time zone 'America/Sao_Paulo')::date as d, v.total - v.credito_usado as valor
          from public.vendas v
         where v.status <> 'cancelada' and v.forma_pagamento in ('dinheiro','pix')
        union all
        select r.data_prevista, r.liquido
          from public.recebiveis_cartao r
         where r.ativo and r.data_prevista <= (now() at time zone 'America/Sao_Paulo')::date
        union all
        select r.data, r.valor + r.multa + r.juros
          from public.recebimentos r
         where r.ativo and r.forma not in ('credito','perdao')
      ) x
     where d between p_de and p_ate
     group by 1
  )
  select coalesce(a.mes, r.mes), coalesce(a.vendas, 0), coalesce(a.bruto, 0), coalesce(a.descontos, 0),
         coalesce(a.faturamento, 0), coalesce(a.custo, 0), coalesce(a.taxas, 0), coalesce(r.recebido, 0)
    from app a full join rec r on r.mes = a.mes
   order by 1;
$$;

-- Itens vendidos no período, com o valor já descontado proporcionalmente ao desconto da venda.
create or replace function public.itens_vendidos(p_de date, p_ate date)
returns table (data date, cliente_id uuid, peca_id uuid, codigo text, descricao text, quantidade numeric,
               valor numeric, custo numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  select (v.data at time zone 'America/Sao_Paulo')::date, v.cliente_id, i.peca_id, p.codigo,
         coalesce(p.descricao, i.descricao), i.quantidade::numeric,
         round((i.quantidade * i.preco_unitario - i.desconto) * case when v.subtotal > 0 then v.total / v.subtotal else 1 end, 2),
         i.quantidade * i.custo_unitario
    from public.venda_itens i
    join public.vendas v on v.id = i.venda_id
    left join public.pecas p on p.id = i.peca_id
   where v.status <> 'cancelada' and (v.data at time zone 'America/Sao_Paulo')::date between p_de and p_ate;
$$;

-- Mais vendidas (peças e categorias)
create or replace function public.relatorio_pecas(p_de date, p_ate date)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with it as (select * from public.itens_vendidos(p_de, p_ate)),
  por_peca as (
    select it.peca_id, min(it.codigo) as codigo, min(it.descricao) as descricao, c.nome as categoria,
           sum(it.quantidade) as quantidade, sum(it.valor) as valor, sum(it.custo) as custo,
           max(pe.estoque) as estoque, max(it.data) as ultima_venda
      from it
      left join public.pecas pe on pe.id = it.peca_id
      left join public.categorias c on c.id = pe.categoria_id
     group by it.peca_id, c.nome, case when it.peca_id is null then it.descricao end
  ),
  por_cat as (
    select coalesce(categoria, 'Sem categoria') as categoria, sum(quantidade) as quantidade, sum(valor) as valor,
           sum(custo) as custo, count(*) as pecas
      from por_peca group by 1
  )
  select jsonb_build_object(
    'pecas', coalesce((select jsonb_agg(to_jsonb(x) order by x.quantidade desc, x.valor desc)
                         from (select * from por_peca order by quantidade desc, valor desc limit 100) x), '[]'::jsonb),
    'categorias', coalesce((select jsonb_agg(to_jsonb(c) order by c.valor desc) from por_cat c), '[]'::jsonb),
    'total_pecas', (select coalesce(sum(quantidade), 0) from it),
    'total_valor', (select coalesce(sum(valor), 0) from it));
$$;

-- Peças paradas: ativas, com estoque, sem venda há p_dias (ou nunca vendidas e cadastradas há mais de p_dias).
create or replace function public.relatorio_paradas(p_dias integer default 90)
returns table (peca_id uuid, codigo text, descricao text, categoria text, estoque integer, custo numeric,
               preco numeric, data_entrada date, ultima_venda date, dias_parada integer)
language sql
stable
security invoker
set search_path = ''
as $$
  with hoje as (select (now() at time zone 'America/Sao_Paulo')::date as d),
  ult as (
    select i.peca_id, max((v.data at time zone 'America/Sao_Paulo')::date) as ultima
      from public.venda_itens i join public.vendas v on v.id = i.venda_id
     where v.status <> 'cancelada' and i.peca_id is not null
     group by 1
  )
  select p.id, p.codigo, p.descricao, c.nome, p.estoque, p.custo, coalesce(p.preco_promocional, p.preco), p.data_entrada,
         u.ultima, ((select d from hoje) - coalesce(u.ultima, p.data_entrada))::integer
    from public.pecas p
    left join ult u on u.peca_id = p.id
    left join public.categorias c on c.id = p.categoria_id
   where p.ativo and p.estoque > 0
     and coalesce(u.ultima, p.data_entrada) <= (select d from hoje) - p_dias
   order by coalesce(u.ultima, p.data_entrada), p.codigo;
$$;

-- Fluxo de caixa: próximas semanas (a semana 1 começa hoje; semana 0 = atrasado).
create or replace function public.relatorio_fluxo(p_semanas integer default 8)
returns table (semana integer, inicio date, fim date, parcelas numeric, cartao numeric, contas numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  with hoje as (select (now() at time zone 'America/Sao_Paulo')::date as d),
  sem as (
    select 0 as semana, null::date as inicio, (select d from hoje) - 1 as fim
    union all
    select g, (select d from hoje) + (g - 1) * 7, (select d from hoje) + g * 7 - 1 from generate_series(1, p_semanas) g
  ),
  mov as (
    select vencimento as d, valor - valor_pago - desconto as parcelas, 0::numeric as cartao, 0::numeric as contas
      from public.parcelas where status = 'aberta' and valor - valor_pago - desconto > 0.004
    union all
    select data_prevista, 0, liquido, 0 from public.recebiveis_cartao where ativo and conferido_em is null
    union all
    select vencimento, 0, 0, valor - valor_pago from public.contas_pagar where ativo and status = 'aberta'
  )
  select s.semana, s.inicio, s.fim,
         coalesce(sum(m.parcelas), 0), coalesce(sum(m.cartao), 0), coalesce(sum(m.contas), 0)
    from sem s
    left join mov m on m.d <= s.fim and (s.inicio is null or m.d >= s.inicio)
   group by s.semana, s.inicio, s.fim
   order by s.semana;
$$;

-- Por cliente: compras e total no período; primeira e última compra de todos os tempos.
create or replace function public.relatorio_clientes(p_de date, p_ate date)
returns table (cliente_id uuid, nome text, telefone text, compras bigint, total numeric, ticket numeric,
               primeira date, ultima date, compras_total bigint, total_geral numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  with v as (
    select cliente_id, (data at time zone 'America/Sao_Paulo')::date as d, total
      from public.vendas where status <> 'cancelada' and cliente_id is not null
  )
  select c.id, c.nome, c.telefone,
         count(*) filter (where v.d between p_de and p_ate),
         coalesce(sum(v.total) filter (where v.d between p_de and p_ate), 0),
         round(coalesce(avg(v.total) filter (where v.d between p_de and p_ate), 0), 2),
         min(v.d), max(v.d), count(*), sum(v.total)
    from v join public.clientes c on c.id = v.cliente_id
   where c.ativo
   group by c.id, c.nome, c.telefone
   order by 5 desc, 10 desc;
$$;

-- =====================================================================
-- Importação de planilhas (CSV lido no aparelho; uma chamada por lote).
-- Reimportar o mesmo arquivo não duplica: o que já existe é ignorado.
-- =====================================================================

-- p = [{ nome, apelido, telefone, cpf, endereco, numero, bairro, cidade, uf, observacoes }]
create or replace function public.importar_clientes(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  it        jsonb;
  v_nome    text;
  v_tel     text;
  v_criados integer := 0;
  v_ignor   integer := 0;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  for it in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb))
  loop
    v_nome := trim(coalesce(it->>'nome', ''));
    v_tel := nullif(regexp_replace(coalesce(it->>'telefone', ''), '\D', '', 'g'), '');
    if v_nome = '' then
      v_ignor := v_ignor + 1;
      continue;
    end if;
    if exists (select 1 from public.clientes c
                where c.ativo and (lower(c.nome) = lower(v_nome) or (v_tel is not null and c.telefone = v_tel))) then
      v_ignor := v_ignor + 1;
      continue;
    end if;
    insert into public.clientes (nome, apelido, telefone, cpf, endereco, numero, bairro, cidade, uf, observacoes)
    values (v_nome, nullif(trim(it->>'apelido'), ''), v_tel, nullif(trim(it->>'cpf'), ''),
            nullif(trim(it->>'endereco'), ''), nullif(trim(it->>'numero'), ''), nullif(trim(it->>'bairro'), ''),
            nullif(trim(it->>'cidade'), ''), nullif(upper(trim(it->>'uf')), ''), nullif(trim(it->>'observacoes'), ''));
    v_criados := v_criados + 1;
  end loop;
  if v_criados > 0 then
    insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
    values ('clientes', gen_random_uuid(), null, jsonb_build_object('criados', v_criados, 'ignorados', v_ignor),
            format('Importação de clientes (CSV): %s nova(s)', v_criados));
  end if;
  return jsonb_build_object('criados', v_criados, 'ignorados', v_ignor);
end;
$$;

-- p = [{ codigo, descricao, categoria, custo, preco, preco_promocional, estoque }]
-- A categoria é criada se não existir. O estoque entra como movimento 'importacao'.
create or replace function public.importar_pecas(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  it        jsonb;
  v_codigo  text;
  v_cat     uuid;
  v_peca    uuid;
  v_qtd     integer;
  v_criadas integer := 0;
  v_ignor   integer := 0;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  for it in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb))
  loop
    v_codigo := upper(trim(coalesce(it->>'codigo', '')));
    if v_codigo = '' or trim(coalesce(it->>'descricao', '')) = ''
       or exists (select 1 from public.pecas where lower(codigo) = lower(v_codigo)) then
      v_ignor := v_ignor + 1;
      continue;
    end if;
    v_cat := null;
    if trim(coalesce(it->>'categoria', '')) <> '' then
      select id into v_cat from public.categorias where lower(nome) = lower(trim(it->>'categoria')) and ativo limit 1;
      if v_cat is null then
        insert into public.categorias (nome) values (trim(it->>'categoria')) returning id into v_cat;
      end if;
    end if;
    insert into public.pecas (codigo, descricao, categoria_id, custo, preco, preco_promocional)
    values (v_codigo, trim(it->>'descricao'), v_cat,
            coalesce(nullif(it->>'custo', '')::numeric, 0), coalesce(nullif(it->>'preco', '')::numeric, 0),
            nullif(it->>'preco_promocional', '')::numeric)
    returning id into v_peca;
    v_qtd := coalesce(nullif(it->>'estoque', '')::integer, 0);
    if v_qtd <> 0 then
      insert into public.movimentos_estoque (peca_id, tipo, quantidade, motivo)
      values (v_peca, 'importacao', v_qtd, 'Estoque inicial (CSV)');
    end if;
    v_criadas := v_criadas + 1;
  end loop;
  if v_criadas > 0 then
    insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
    values ('pecas', gen_random_uuid(), null, jsonb_build_object('criadas', v_criadas, 'ignoradas', v_ignor),
            format('Importação de peças (CSV): %s nova(s)', v_criadas));
  end if;
  return jsonb_build_object('criadas', v_criadas, 'ignoradas', v_ignor);
end;
$$;

-- p = [{ cliente, valor, parcelas, ultimo_vencimento, observacoes }]
-- `cliente` é o telefone (só dígitos) ou o nome exato. Cliente já conferida é ignorada.
create or replace function public.importar_saldos(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  it         jsonb;
  v_chave    text;
  v_cliente  public.clientes%rowtype;
  v_ok       integer := 0;
  v_faltando jsonb := '[]'::jsonb;
  v_ignor    integer := 0;
begin
  if not public.usuario_autorizado() then
    raise exception 'Usuário sem permissão' using errcode = '42501';
  end if;
  for it in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb))
  loop
    v_chave := trim(coalesce(it->>'cliente', ''));
    select * into v_cliente from public.clientes c
     where c.ativo
       and ((regexp_replace(v_chave, '\D', '', 'g') <> '' and length(regexp_replace(v_chave, '\D', '', 'g')) >= 8
             and c.telefone = regexp_replace(v_chave, '\D', '', 'g'))
            or lower(c.nome) = lower(v_chave))
     limit 1;
    if not found then
      v_faltando := v_faltando || to_jsonb(v_chave);
      continue;
    end if;
    if v_cliente.saldo_conferido_em is not null then
      v_ignor := v_ignor + 1;
      continue;
    end if;
    insert into public.saldos_importados (cliente_id, valor, parcelas, ultimo_vencimento, observacoes)
    values (v_cliente.id, round(coalesce(nullif(it->>'valor', '')::numeric, 0), 2),
            coalesce(nullif(it->>'parcelas', '')::integer, 1), nullif(it->>'ultimo_vencimento', '')::date,
            nullif(trim(it->>'observacoes'), ''))
    on conflict (cliente_id) do update
      set valor = excluded.valor, parcelas = excluded.parcelas, ultimo_vencimento = excluded.ultimo_vencimento,
          observacoes = excluded.observacoes, importado_em = now();
    v_ok := v_ok + 1;
  end loop;
  if v_ok > 0 then
    insert into public.ajustes (tabela, registro_id, valor_antes, valor_depois, motivo)
    values ('clientes', gen_random_uuid(), null, jsonb_build_object('importados', v_ok, 'nao_encontrados', v_faltando),
            format('Importação de saldos de abertura (CSV): %s cliente(s)', v_ok));
  end if;
  return jsonb_build_object('importados', v_ok, 'ignorados', v_ignor, 'nao_encontrados', v_faltando);
end;
$$;

-- ---------------------------------------------------------------------
-- Permissões das funções: só usuários autorizados (exceto as indicadas)
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'saldo_credito(uuid)', 'nomes_usuarios()', 'registrar_venda(jsonb)', 'registrar_pagamento(jsonb)',
    'desfazer_pagamento(uuid, text)', 'definir_saldo_anterior(jsonb)', 'refazer_saldo_anterior(uuid, text)',
    'pagar_conta(jsonb)', 'desfazer_pagamento_conta(uuid, text)', 'cancelar_conta(uuid, text)',
    'recebido_da_venda(uuid)', 'previa_cancelamento(uuid)', 'cancelar_venda(uuid, text, text)',
    'refazer_venda(uuid, text, jsonb)', 'ajustar_estoque(jsonb)', 'ajustar_parcela(uuid, numeric, date, text)',
    'renegociar_parcelas(jsonb)', 'desfazer_renegociacao(uuid, text)', 'abater_parcelas(jsonb, text)',
    'perdoar_divida(jsonb)', 'usar_credito_parcelas(jsonb)', 'devolver_credito(uuid, numeric, text)',
    'relatorio_lucro(date, date)', 'itens_vendidos(date, date)', 'relatorio_pecas(date, date)',
    'relatorio_paradas(integer)', 'relatorio_fluxo(integer)', 'relatorio_clientes(date, date)',
    'importar_clientes(jsonb)', 'importar_pecas(jsonb)', 'importar_saldos(jsonb)']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- A vitrine pública é a única função liberada sem login.
revoke execute on function public.catalogo_publico(text) from public;
grant execute on function public.catalogo_publico(text) to anon, authenticated;
