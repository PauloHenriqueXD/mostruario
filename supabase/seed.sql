-- =====================================================================
-- Mostruário — valores iniciais (rodados uma vez, depois das migrações)
-- Tudo aqui é EXEMPLO: ajuste na tela Ajustes ou direto no banco.
-- As taxas são fictícias, calculadas por fórmula; use as do seu contrato.
-- =====================================================================

insert into public.configuracoes (
  id, nome_loja, politica_troca, cuidados, condicoes_pagamento,
  max_parcelas_cartao, max_parcelas_crediario, desconto_avista_percentual,
  aplicar_encargos, multa_percentual, juros_mes_percentual,
  lembrete_dias_antes, atraso_repetir_dias
) values (
  1,
  'Minha Loja',
  'Garantia de 90 dias contra defeitos de fabricação, mediante este comprovante. '
  || 'Não cobre mau uso, quedas ou contato com produtos químicos.',
  'Guarde as peças separadas, em local seco.' || chr(10)
  || 'Evite contato com água, perfume e cremes.' || chr(10)
  || 'Limpe só com flanela macia e seca.',
  'Parcelamos no cartão' || chr(10) || 'Desconto no Pix e no dinheiro' || chr(10) || 'Garantia de 90 dias',
  4, 6, 5,
  false, 1, 0.5,
  3, 5
) on conflict (id) do nothing;

with meios as (
  insert into public.meios_cobranca (nome, tipo, prazo_recebimento_dias) values
    ('Maquininha A',        'maquininha', 1),
    ('Link de pagamento B', 'link',       2),
    ('Pix',                 'pix',        0),
    ('Dinheiro',            'dinheiro',   0)
  returning id, nome
)
insert into public.taxas_cartao (meio_id, bandeira, modalidade, parcelas, taxa_percentual)
select m.id, t.bandeira, t.modalidade, t.parcelas, t.taxa
  from meios m
  join (
    -- Maquininha A: débito e crédito, com acréscimo para Elo/Amex
    select 'Maquininha A' as meio, b.bandeira, 'debito' as modalidade, 1 as parcelas,
           1.40 + case when b.bandeira = 'elo_amex' then 0.90 else 0 end as taxa
      from (values ('visa_master'), ('elo_amex')) b (bandeira)
    union all
    select 'Maquininha A', b.bandeira, 'credito', n,
           round(3.10 + 0.65 * (n - 1) + case when b.bandeira = 'elo_amex' then 0.90 else 0 end, 2)
      from (values ('visa_master'), ('elo_amex')) b (bandeira), generate_series(1, 12) n
    union all
    -- Link de pagamento B: todas as bandeiras
    select 'Link de pagamento B', 'todas', 'credito', n, round(4.30 + 0.85 * (n - 1), 2)
      from generate_series(1, 12) n
  ) t on t.meio = m.nome;
