# Rodando com o Supabase (backend real)

A demo roda inteira no navegador. Para usar de verdade, com vários aparelhos
sincronizados, o app conversa com um projeto [Supabase](https://supabase.com)
(Postgres + Auth + Storage + Edge Functions).

## 1. Banco

```bash
npm i -g supabase            # ou use npx supabase
supabase login
supabase link --project-ref SEU_PROJECT_REF
supabase db push             # aplica supabase/migrations
psql "$DATABASE_URL" -f supabase/seed.sql   # configurações e meios de cobrança de exemplo
```

O `seed.sql` traz valores **de exemplo** (taxas fictícias, "Maquininha A",
"Link de pagamento B"). Ajuste as taxas do seu contrato direto na tabela
`taxas_cartao` e o resto na tela **Ajustes**.

## 2. App

```bash
cp .env.example .env.local   # preencha VITE_SUPABASE_URL e VITE_SUPABASE_PUBLISHABLE_KEY
npm install
npm run dev
```

## 3. Usuários

Crie o usuário em *Authentication → Users* e autorize no banco:

```sql
insert into public.usuarios_autorizados (user_id, nome, admin)
select id, 'Seu nome', true from auth.users where email = 'voce@exemplo.com';
```

Quem não está em `usuarios_autorizados` entra, mas não vê nada (RLS).

## Tela de usuários

A tela **Usuários** (criar, trocar senha, bloquear) chama a Edge Function
`admin-usuarios`, que usa a chave de serviço do lado do servidor:

```bash
supabase functions deploy admin-usuarios
```

## Aviso diário

Notificação Web Push com o resumo do dia (parcelas que vencem, cobranças,
cartão a cair, contas a pagar).

1. Gere as chaves VAPID: `npx web-push generate-vapid-keys`.
2. Coloque a pública em `VITE_VAPID_PUBLIC_KEY` (build do app).
3. Cadastre os secrets e publique a função:

   ```bash
   supabase secrets set VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... AVISO_SEGREDO=uma-senha-longa VAPID_SUBJECT=mailto:voce@exemplo.com
   supabase functions deploy aviso-diario
   ```

4. Agende (extensões `pg_cron` e `pg_net` ligadas), no SQL Editor:

   ```sql
   select cron.schedule('aviso-diario', '0 11 * * *', $$
     select net.http_post(
       url := 'https://SEU_PROJECT_REF.supabase.co/functions/v1/aviso-diario',
       headers := jsonb_build_object('Content-Type', 'application/json', 'x-aviso-segredo', 'uma-senha-longa'),
       body := '{}'::jsonb
     );
   $$);
   ```

   (`0 11 * * *` = 8h no horário de Brasília.)

## Publicar o app

Qualquer hospedagem de site estático serve (o build fica em `dist/`). Para
GitHub Pages em `/<repositório>/`, defina `VITE_BASE=/<repositório>/` no build e
copie `dist/index.html` para `dist/404.html` (rotas do SPA). O workflow em
`.github/workflows/pages.yml` faz isso para a demo.
