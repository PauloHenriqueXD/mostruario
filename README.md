# Mostruário

**Vendas, crediário, estoque e catálogo para pequenas lojas de acessórios. PWA offline-first.**
*Sales, store credit, inventory and catalogs for small accessory shops. Offline-first PWA.*

[Português](#português) · [English](#english)

> **Demonstração:** roda inteira no navegador, com dados fictícios. Nada é enviado a servidor nenhum.
> **Live demo:** runs entirely in the browser with fake data. Nothing is sent to any server.
> `https://PauloHenriqueXD.github.io/mostruario/`

| Vender | Receber |
| --- | --- |
| ![Tela de venda](docs/telas/vender.png) | ![Quem deve](docs/telas/receber.png) |
| **Relatórios** | **Vitrine pública (celular)** |
| ![Relatórios](docs/telas/relatorios.png) | <img src="docs/telas/vitrine-celular.png" width="300" alt="Vitrine no celular"> |

---

## Português

### O problema

Quem vende acessórios por conta própria costuma vender em feiras, na casa das
clientes e pelo WhatsApp, muitas vezes **sem internet** no momento da venda.
Parte das vendas é no **crediário** (a cliente paga em parcelas combinadas
direto com a vendedora), parte no cartão, com taxas diferentes por maquininha,
bandeira e número de parcelas. O controle costuma ficar espalhado entre
caderno, planilha e conversas.

O Mostruário junta tudo num app que funciona no celular e no computador,
mesmo offline, e sincroniza quando a conexão volta.

### O que faz

- **Vender** em segundos, offline: busca por código ou descrição, desconto,
  Pix, dinheiro, cartão (com a taxa de cada meio) ou crediário com entrada e
  parcelas. Comprovante em PDF e mensagem pronta para o WhatsApp.
- **Crediário**: notas promissórias em PDF, multa e juros por atraso
  (configuráveis, dentro dos limites legais), recibo de pagamento,
  pagamento parcial, crédito da cliente.
- **Cobrar hoje**: lista de quem lembrar (parcelas que vencem em breve) e de
  quem está em atraso, com a mensagem montada para o WhatsApp e a cadência
  configurável.
- **Cartão**: o líquido de cada venda pela data prevista de cair na conta,
  para conferir com o extrato.
- **Contas a pagar** a fornecedores, parceladas ou não.
- **Catálogo**: PDF gerado no aparelho (6 por página ou 1 por página) e link
  público de vitrine com botão "Quero esta" para o WhatsApp.
- **Relatórios**: lucro por mês (faturado − custo − taxas), peças mais
  vendidas e paradas, fluxo de caixa das próximas semanas, clientes sumidas.
- **Correções** com motivo e histórico: cancelar ou editar venda (com
  estorno ou crédito), renegociar parcelas, ajustar estoque.
- **Importar planilhas (CSV)**: clientes, peças e **saldos em aberto** de um
  controle anterior. O saldo importado fica "a conferir" e não é cobrado até
  ser confirmado com a cliente.
- **Exportar** tudo para Excel.
- **Aviso diário** por notificação (Web Push) com o resumo do dia.

### Regras de negócio como configuração

Nada de regra fixa no código. Em **Ajustes**: parcelas máximas no cartão e no
crediário, desconto à vista, condições de pagamento (vão para o catálogo e a
vitrine), multa e juros, dias de antecedência do lembrete, intervalo entre
avisos de atraso e os textos das mensagens. As taxas de cartão ficam na tabela
`taxas_cartao`, por meio de cobrança, bandeira, modalidade e parcelas. Os
valores de `supabase/seed.sql` são só exemplo.

### Arquitetura

```
 Celular / PC (PWA)                                  Supabase
┌───────────────────────────────┐            ┌────────────────────────────┐
│ React + Vite                  │            │ Postgres                   │
│  ├─ Dexie (IndexedDB)         │  REST/RPC  │  ├─ RLS em todas as tabelas│
│  │   cópia local + fila ──────┼──────────▶ │  ├─ funções PL/pgSQL       │
│  ├─ jsPDF (PDFs no aparelho)  │            │  │   (venda, pagamento,    │
│  └─ Service worker (Workbox)  │ ◀── push ──│  │    correções, relatórios)│
│      offline + Web Push       │            │  ├─ Storage (fotos)        │
└───────────────────────────────┘            │  └─ Edge Functions         │
                                             │     (usuários, aviso diário)│
                                             └────────────────────────────┘
```

- **Offline-first.** Peças, clientes, parcelas e configurações ficam no
  IndexedDB (Dexie). Vendas, pagamentos e conferências feitos sem internet vão
  para uma **fila de envio** (`src/lib/sincronizacao.ts`) com id gerado no
  aparelho; o reenvio é idempotente, então nada duplica se a conexão cair no
  meio.
- **Regras no banco.** Registrar venda, pagamento, cancelamento, renegociação
  e os relatórios são funções PL/pgSQL transacionais
  (`supabase/migrations/`). O app só chama RPCs; estoque, parcelas, recebíveis
  do cartão e crédito ficam sempre coerentes.
- **RLS.** Todas as tabelas exigem um usuário em `usuarios_autorizados`. A
  vitrine pública só enxerga a função `catalogo_publico()`, que devolve código,
  descrição, preço e foto.
- **PDFs no navegador** com jsPDF: comprovante, promissórias, recibo e
  catálogo, sem servidor e funcionando offline.
- **Web Push**: Edge Function agendada (pg_cron) manda o resumo do dia com
  chaves VAPID.

#### Como a demo funciona sem backend

A demo usa o **mesmo esquema e as mesmas funções PL/pgSQL** do backend real,
rodando no navegador com [PGlite](https://pglite.dev) (Postgres compilado para
WebAssembly, guardado no IndexedDB). O cliente do Supabase recebe um `fetch`
próprio (`src/demo/servidor.ts`) que atende `/rest/v1` com um pequeno tradutor
de PostgREST (`src/demo/postgrest.ts`), `/auth/v1` com um login fictício e
`/storage/v1` com as fotos no IndexedDB. O resto do app não sabe que está numa
demo. "Simular sem internet" faz o `fetch` falhar como falharia de verdade, e a
fila de envio entra em ação. Os dados são gerados por `src/demo/dados.ts`
chamando as próprias funções do banco.

Na demo, a tela de usuários e o aviso diário aparecem desativados com uma
explicação, porque dependem de Edge Functions; o código está em
`supabase/functions/`.

### Rodar

```bash
npm install
npm run dev:demo        # demo no navegador, sem configurar nada
npm run testar:sql      # carrega o esquema no PGlite (Node) e testa as funções
npm run build:demo      # build estático da demo
```

Com Supabase de verdade: veja [docs/supabase.md](docs/supabase.md).

### Stack

React 19 · TypeScript · Vite · vite-plugin-pwa (Workbox) · Dexie · Supabase
(Postgres, Auth, Storage, Edge Functions) · jsPDF · Web Push · PGlite (demo).

### Licença

[MIT](LICENSE)

---

## English

### The problem

Independent accessory sellers often sell at fairs, at customers' homes and over
WhatsApp, frequently **without internet** at the time of sale. Part of the sales
are on **store credit** (the customer pays in installments agreed directly with
the seller), part by card, with different fees per card machine, card brand and
number of installments. Records usually end up scattered across notebooks,
spreadsheets and chats.

Mostruário puts everything in one app that works on phone and desktop, even
offline, and syncs when the connection comes back. The UI is in Portuguese.

### Features

- **Sell** in seconds, offline: search by code or description, discounts, Pix,
  cash, card (with each provider's fee) or store credit with down payment and
  installments. PDF receipt and a ready-made WhatsApp message.
- **Store credit**: promissory notes as PDF, late fee and interest
  (configurable, within legal limits), payment receipts, partial payments,
  customer credit.
- **Collect today**: who to remind (installments due soon) and who is overdue,
  with the WhatsApp message prepared and a configurable cadence.
- **Card receivables** by expected payout date, to reconcile with the bank.
- **Accounts payable** to suppliers.
- **Catalogs**: PDF generated on the device and a public storefront link with a
  "I want this one" WhatsApp button.
- **Reports**: monthly profit (revenue − cost − fees), best sellers and slow
  movers, cash flow for the coming weeks, customers who stopped buying.
- **Corrections** with reason and audit trail: cancel or edit a sale (refund or
  credit), renegotiate installments, adjust stock.
- **CSV import** of customers, products and **opening balances** from a
  previous system. Imported balances stay "to be confirmed" and are not charged
  until checked with the customer.
- **Export** everything to Excel. **Daily summary** via Web Push.

### Business rules as configuration

Max installments (card and store credit), cash discount, payment terms shown in
catalogs, late fee and interest, reminder lead time, overdue reminder interval
and message templates are all settings. Card fees live in the `taxas_cartao`
table. Values in `supabase/seed.sql` are examples only.

### Architecture

- **Offline-first**: a local copy in IndexedDB (Dexie) plus a **send queue**
  (`src/lib/sincronizacao.ts`). IDs are generated on the device and re-sends
  are idempotent.
- **Rules in the database**: sales, payments, cancellations, renegotiation and
  reports are transactional PL/pgSQL functions; the app only calls RPCs.
- **Row Level Security** on every table; the public storefront only reaches a
  single `catalogo_publico()` function.
- **PDFs in the browser** with jsPDF, offline.
- **Web Push** from a scheduled Supabase Edge Function using VAPID keys.

**Backend-free demo:** the very same schema and PL/pgSQL functions run in the
browser on [PGlite](https://pglite.dev) (Postgres in WebAssembly). The Supabase
client gets a custom `fetch` that serves `/rest/v1` through a small PostgREST
translator, fakes `/auth/v1`, and stores photos in IndexedDB. "Simular sem
internet" (simulate offline) makes requests fail like a real outage so you can
watch the queue work. User management and the daily push are disabled in the
demo because they need Edge Functions; their code is in `supabase/functions/`.

### Run

```bash
npm install
npm run dev:demo        # in-browser demo, zero setup
npm run testar:sql      # loads the schema into PGlite (Node) and tests it
```

With a real Supabase project: see [docs/supabase.md](docs/supabase.md).

### Stack

React 19 · TypeScript · Vite · vite-plugin-pwa (Workbox) · Dexie · Supabase
(Postgres, Auth, Storage, Edge Functions) · jsPDF · Web Push · PGlite (demo).

### License

[MIT](LICENSE)
