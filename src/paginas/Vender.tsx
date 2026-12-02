import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useConfirmacao } from '../componentes/Confirmacao';
import { ResumoDia } from '../componentes/ResumoDia';
import { JUROS_MAXIMO, MULTA_MAXIMA, limitarPercentual } from '../lib/cobranca';
import { formatarMoeda, hojeISO, lerMoeda, moedaParaCampo } from '../lib/formato';
import {
  codigoCurto,
  db,
  normalizar,
  precoVenda,
  type ClienteLocal,
  type FormaPagamento,
  type ItemVenda,
  type PecaLocal,
  type VendaLocal,
} from '../lib/local';
import { salvarVendaLocal, salvarVendaRefeita } from '../lib/sincronizacao';
import { urlFoto } from '../lib/supabase';
import {
  regrasVenda,
  acharTaxa,
  arred,
  calcularParcelas,
  meiosCartao,
  somarMeses,
} from '../lib/venda';

type Forma = 'dinheiro' | 'pix' | 'cartao' | 'crediario';

interface Rascunho {
  itens: ItemVenda[];
  clienteId: string | null;
  clienteNovo: ClienteLocal | null;
  /** 'valor' = R$ digitado; 'pct' = % digitada */
  desconto: { tipo: 'nenhum' | 'avista' | 'valor' | 'pct'; texto: string };
  forma: Forma;
  meioId: string | null;
  modalidade: 'credito' | 'debito';
  bandeira: 'visa_master' | 'elo_amex';
  parcelasCartao: number;
  entradaTexto: string;
  formaEntrada: 'dinheiro' | 'pix';
  parcelasCred: number;
  primeiroVenc: string;
  observacoes: string;
  /** Multa e juros desta venda (texto digitado). null = o padrão das Configurações. */
  encargos?: { multa: string; juros: string } | null;
  /** Usar o crédito da cliente nesta venda. */
  usarCredito?: boolean;
  /** "Editar venda": esta venda substitui a original. */
  refazer?: Refazer | null;
}

export interface Refazer {
  vendaId: string;
  numero: number | null;
  motivo: string;
  clienteId: string | null;
  /** O que já tinha sido pago na original: vira crédito da cliente ao confirmar. */
  credito: number;
  /** Peças da original (voltam ao estoque ao confirmar). */
  devolver: Record<string, number>;
}

export const CHAVE_RASCUNHO = 'mostruario:rascunho-venda';

/** Rascunho com os dados de uma venda, para "Editar venda" (cancelar e refazer). */
export function rascunhoDeEdicao(v: VendaLocal, refazer: Refazer): Rascunho {
  const base = rascunhoVazio();
  const cartao = v.forma_pagamento === 'cartao_debito' || v.forma_pagamento === 'cartao_credito' || v.forma_pagamento === 'link';
  const abertas = v.parcelas.filter((p) => !p.paga);
  const hoje = hojeISO();
  const primeira = abertas[0]?.vencimento;
  const comEncargos = abertas.find((p) => (p.multa_percentual ?? 0) > 0 || (p.juros_mes_percentual ?? 0) > 0);
  return {
    ...base,
    itens: v.itens.map((i) => ({ ...i, id: crypto.randomUUID() })),
    clienteId: v.cliente?.id ?? null,
    desconto: v.desconto > 0 ? { tipo: 'valor', texto: moedaParaCampo(v.desconto) } : base.desconto,
    forma: cartao ? 'cartao' : v.forma_pagamento === 'crediario' ? 'crediario' : v.forma_pagamento === 'dinheiro' ? 'dinheiro' : 'pix',
    meioId: cartao ? v.meio_id : null,
    modalidade: v.forma_pagamento === 'cartao_debito' ? 'debito' : 'credito',
    bandeira: v.bandeira ?? 'visa_master',
    parcelasCartao: v.parcelas_cartao ?? 1,
    parcelasCred: abertas.length || base.parcelasCred,
    primeiroVenc: primeira && primeira >= hoje ? primeira : base.primeiroVenc,
    observacoes: v.observacoes,
    encargos: comEncargos
      ? {
          multa: (comEncargos.multa_percentual ?? 0).toLocaleString('pt-BR'),
          juros: (comEncargos.juros_mes_percentual ?? 0).toLocaleString('pt-BR'),
        }
      : null,
    usarCredito: true,
    refazer,
  };
}

function rascunhoVazio(): Rascunho {
  return {
    itens: [],
    clienteId: null,
    clienteNovo: null,
    desconto: { tipo: 'nenhum', texto: '' },
    forma: 'pix',
    meioId: null,
    modalidade: 'credito',
    bandeira: 'visa_master',
    parcelasCartao: 1,
    entradaTexto: '',
    formaEntrada: 'pix',
    parcelasCred: 3,
    primeiroVenc: somarMeses(hojeISO(), 1),
    observacoes: '',
    encargos: null,
    usarCredito: false,
    refazer: null,
  };
}

function lerRascunho(): Rascunho {
  try {
    const r = JSON.parse(localStorage.getItem(CHAVE_RASCUNHO) ?? 'null');
    return r ? { ...rascunhoVazio(), ...r } : rascunhoVazio();
  } catch {
    return rascunhoVazio();
  }
}

function telefoneCurto(t: string | null): string {
  const d = (t ?? '').replace(/\D/g, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  return t ?? '';
}

export function Vender() {
  const navegar = useNavigate();
  const [confirmar, dialogo] = useConfirmacao();
  const [r, setR] = useState<Rascunho>(lerRascunho);
  const [buscaPeca, setBuscaPeca] = useState('');
  const [buscaCliente, setBuscaCliente] = useState('');
  const [novaCliente, setNovaCliente] = useState<{ nome: string; telefone: string; cpf: string } | null>(null);
  const [tentouFinalizar, setTentouFinalizar] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erroEnvio, setErroEnvio] = useState<string | null>(null);
  // Unidade do desconto digitado (R$ ou %). O teclado numérico do iPhone não tem "%".
  const [unidadeDesconto, setUnidadeDesconto] = useState<'valor' | 'pct'>(r.desconto.tipo === 'pct' ? 'pct' : 'valor');
  const digitando = r.desconto.tipo === 'valor' || r.desconto.tipo === 'pct';
  const tipoDigitado: 'valor' | 'pct' = digitando ? (r.desconto.tipo as 'valor' | 'pct') : unidadeDesconto;

  const pecas = useLiveQuery(() => db.pecas.toArray(), []);
  const clientes = useLiveQuery(() => db.clientes.toArray(), []);
  const meios = useLiveQuery(() => db.meios.toArray(), []) ?? [];
  const taxas = useLiveQuery(() => db.taxas.toArray(), []) ?? [];
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const regras = regrasVenda(cfg);
  const refazer = r.refazer ?? null;

  useEffect(() => {
    localStorage.setItem(CHAVE_RASCUNHO, JSON.stringify(r));
  }, [r]);

  const mudar = (parcial: Partial<Rascunho>) => setR((atual) => ({ ...atual, ...parcial }));

  // ------------------------------------------------------------ peças
  const resultadosPecas = useMemo(() => {
    const termo = normalizar(buscaPeca.trim());
    if (!termo || !pecas) return [];
    const partes = termo.split(/\s+/);
    return pecas
      .filter((p) => partes.every((t) => p.busca.includes(t)))
      .sort(
        (a, b) =>
          Number(normalizar(b.codigo) === termo) - Number(normalizar(a.codigo) === termo) ||
          Number(b.estoque > 0) - Number(a.estoque > 0) ||
          a.codigo.localeCompare(b.codigo),
      )
      .slice(0, 25);
  }, [buscaPeca, pecas]);

  function adicionar(p: PecaLocal) {
    setR((atual) => {
      const existe = atual.itens.find((i) => i.peca_id === p.id);
      const itens = existe
        ? atual.itens.map((i) => (i.peca_id === p.id ? { ...i, quantidade: i.quantidade + 1 } : i))
        : [
            ...atual.itens,
            {
              id: crypto.randomUUID(),
              peca_id: p.id,
              codigo: p.codigo,
              descricao: p.descricao,
              quantidade: 1,
              preco_unitario: precoVenda(p),
              custo_unitario: p.custo,
              desconto: 0,
            },
          ];
      return { ...atual, itens };
    });
    setBuscaPeca('');
  }

  function mudarQuantidade(id: string, delta: number) {
    setR((atual) => ({
      ...atual,
      itens: atual.itens
        .map((i) => (i.id === id ? { ...i, quantidade: i.quantidade + delta } : i))
        .filter((i) => i.quantidade > 0),
    }));
  }

  const pecaPorId = useMemo(() => new Map((pecas ?? []).map((p) => [p.id, p])), [pecas]);

  // ------------------------------------------------------------ cliente
  const cliente: ClienteLocal | null = useMemo(() => {
    if (r.clienteNovo) return r.clienteNovo;
    if (!r.clienteId || !clientes) return null;
    return clientes.find((c) => c.id === r.clienteId) ?? null;
  }, [r.clienteId, r.clienteNovo, clientes]);

  const resultadosClientes = useMemo(() => {
    const termo = normalizar(buscaCliente.trim());
    if (!termo || !clientes) return [];
    const partes = termo.split(/\s+/);
    const digitos = termo.replace(/\D/g, '');
    return clientes
      .filter((c) => partes.every((t) => c.busca.includes(t)) || (digitos.length >= 4 && (c.telefone ?? '').includes(digitos)))
      .sort((a, b) => a.nome.localeCompare(b.nome))
      .slice(0, 20);
  }, [buscaCliente, clientes]);

  function salvarNovaCliente() {
    if (!novaCliente || !novaCliente.nome.trim()) return;
    const telefone = novaCliente.telefone.replace(/\D/g, '') || null;
    const nova: ClienteLocal = {
      id: crypto.randomUUID(),
      nome: novaCliente.nome.trim(),
      apelido: null,
      telefone,
      cpf: novaCliente.cpf.replace(/\D/g, '') || null,
      endereco: null,
      numero: null,
      bairro: null,
      cidade: null,
      uf: null,
      busca: normalizar(`${novaCliente.nome} ${telefone ?? ''}`),
      nova: true,
    };
    mudar({ clienteNovo: nova, clienteId: null });
    setNovaCliente(null);
    setBuscaCliente('');
  }

  // ------------------------------------------------------------ valores
  const subtotal = arred(r.itens.reduce((s, i) => s + i.preco_unitario * i.quantidade, 0));
  const descontoValor = (() => {
    if (r.desconto.tipo === 'avista') return arred((subtotal * regras.descontoAvista) / 100);
    if (r.desconto.tipo === 'pct') {
      const pct = lerMoeda(r.desconto.texto.replace('%', '').trim());
      return pct && pct > 0 ? arred((subtotal * pct) / 100) : 0;
    }
    if (r.desconto.tipo === 'valor') {
      const t = r.desconto.texto.trim();
      if (t.endsWith('%')) {
        const pct = lerMoeda(t.slice(0, -1));
        return pct && pct > 0 ? arred((subtotal * pct) / 100) : 0;
      }
      const v = lerMoeda(t);
      return v && v > 0 ? v : 0;
    }
    return 0;
  })();
  const total = arred(Math.max(0, subtotal - descontoValor));

  // Crédito da cliente (venda cancelada ou editada). Editando, o que já foi
  // pago na original vira crédito na mesma hora e abate desta venda.
  const creditoGuardado = useLiveQuery(
    () => (cliente && !cliente.nova ? db.creditos.get(cliente.id).then((c) => c?.saldo ?? 0) : Promise.resolve(0)),
    [cliente?.id],
  ) ?? 0;
  const creditoDisponivel = arred(
    Math.max(0, creditoGuardado) + (refazer && cliente && cliente.id === refazer.clienteId ? refazer.credito : 0),
  );
  const creditoUsado = r.usarCredito && creditoDisponivel > 0 ? Math.min(creditoDisponivel, total) : 0;
  /** O que falta pagar depois do crédito. */
  const aPagar = arred(total - creditoUsado);
  const pagoComCredito = creditoUsado > 0 && aPagar <= 0;

  const listaMeiosCartao = meiosCartao(meios);
  const meio = listaMeiosCartao.find((m) => m.id === r.meioId) ?? listaMeiosCartao[0];
  const ehMaquininha = meio?.tipo === 'maquininha';
  const modalidade = ehMaquininha ? r.modalidade : 'credito';
  const parcelasCartao = modalidade === 'debito' ? 1 : r.parcelasCartao;
  const taxa = meio ? acharTaxa(taxas, meio.id, modalidade, parcelasCartao, ehMaquininha ? r.bandeira : null) : undefined;
  const liquido = taxa ? arred(aPagar * (1 - taxa.taxa_percentual / 100)) : null;

  const entrada = (() => {
    const v = lerMoeda(r.entradaTexto);
    return v && v > 0 ? v : 0;
  })();
  const parcelas = useMemo(
    () =>
      r.forma === 'crediario' && !pagoComCredito
        ? calcularParcelas(aPagar, entrada, r.parcelasCred, r.primeiroVenc, hojeISO(), r.formaEntrada)
        : [],
    [r.forma, aPagar, pagoComCredito, entrada, r.parcelasCred, r.primeiroVenc, r.formaEntrada],
  );

  // Multa e juros em caso de atraso: padrão das Configurações, ajustável nesta venda.
  const encargosPadrao = cfg?.aplicar_encargos
    ? { multa: cfg.multa_percentual ?? 0, juros: cfg.juros_mes_percentual ?? 0 }
    : { multa: 0, juros: 0 };
  const multaTxt = r.encargos ? lerMoeda(r.encargos.multa.replace('%', '')) : null;
  const jurosTxt = r.encargos ? lerMoeda(r.encargos.juros.replace('%', '')) : null;
  const encargos = r.encargos
    ? { multa: limitarPercentual(multaTxt ?? 0, MULTA_MAXIMA), juros: limitarPercentual(jurosTxt ?? 0, JUROS_MAXIMO) }
    : encargosPadrao;

  // ------------------------------------------------------------ validação
  const problemas: string[] = [];
  if (!r.itens.length) problemas.push('Escolha pelo menos uma peça.');
  if (descontoValor > subtotal) problemas.push('O desconto é maior que o valor das peças.');
  if ((r.desconto.tipo === 'valor' || r.desconto.tipo === 'pct') && r.desconto.texto.trim()) {
    const n = lerMoeda(r.desconto.texto.replace('%', '').trim());
    if (n === null || Number.isNaN(n) || n < 0) problemas.push('Desconto inválido.');
  }
  if (refazer && !navigator.onLine) problemas.push('Editar venda precisa de internet.');
  if (r.forma === 'cartao' && !meio && !pagoComCredito) problemas.push('Nenhum meio de cartão cadastrado. Abra o app com internet uma vez.');
  if (r.forma === 'crediario' && !pagoComCredito) {
    if (!cliente) problemas.push('No crediário, escolha a cliente.');
    if (Number.isNaN(lerMoeda(r.entradaTexto))) problemas.push('Entrada inválida.');
    if (entrada >= aPagar && aPagar > 0) problemas.push('A entrada cobre o total: use Pix ou dinheiro.');
    if (r.primeiroVenc < hojeISO()) problemas.push('O 1º vencimento já passou.');
    if (r.encargos) {
      if (Number.isNaN(multaTxt) || (multaTxt ?? 0) < 0 || (multaTxt ?? 0) > MULTA_MAXIMA)
        problemas.push(`Multa entre 0 e ${MULTA_MAXIMA}% (limite legal).`);
      if (Number.isNaN(jurosTxt) || (jurosTxt ?? 0) < 0 || (jurosTxt ?? 0) > JUROS_MAXIMO)
        problemas.push(`Juros entre 0 e ${JUROS_MAXIMO}% ao mês (limite legal).`);
    }
  }

  async function limpar() {
    const pergunta = refazer ? `Desistir de editar a venda nº ${refazer.numero}? Ela continua como está.` : 'Descartar esta venda?';
    if ((r.itens.length || refazer) && !(await confirmar(pergunta, { confirmar: refazer ? 'Desistir' : 'Descartar', perigo: true }))) return;
    const voltar = refazer?.vendaId;
    setR(rascunhoVazio());
    setTentouFinalizar(false);
    setErroEnvio(null);
    if (voltar) navegar(`/vendas/${voltar}`);
  }

  async function finalizar() {
    setTentouFinalizar(true);
    if (problemas.length) return;
    setSalvando(true);
    setErroEnvio(null);
    const id = crypto.randomUUID();
    let forma: FormaPagamento;
    let meioId: string | null = null;
    let meioNome: string | null = null;
    if (pagoComCredito) {
      forma = 'dinheiro'; // tudo pago com crédito: nada entra no caixa
    } else if (r.forma === 'cartao') {
      forma = ehMaquininha ? (modalidade === 'debito' ? 'cartao_debito' : 'cartao_credito') : 'link';
      meioId = meio.id;
      meioNome = meio.nome;
    } else {
      forma = r.forma;
      const m = meios.find((x) => x.tipo === r.forma);
      meioId = m?.id ?? null;
    }
    const cartao = r.forma === 'cartao' && !pagoComCredito;
    const venda: VendaLocal = {
      id,
      codigo: codigoCurto(id),
      numero: null,
      data: new Date().toISOString(),
      cliente: cliente
        ? {
            id: cliente.id,
            nome: cliente.nome,
            telefone: cliente.telefone,
            cpf: cliente.cpf,
            endereco: cliente.endereco,
            numero: cliente.numero,
            bairro: cliente.bairro,
            cidade: cliente.cidade,
            uf: cliente.uf,
          }
        : null,
      cliente_novo: !!cliente?.nova,
      itens: r.itens,
      subtotal,
      desconto: descontoValor,
      total,
      entrada: r.forma === 'crediario' && !pagoComCredito ? entrada : 0,
      forma_pagamento: forma,
      meio_id: meioId,
      meio_nome: meioNome,
      bandeira: cartao && ehMaquininha ? r.bandeira : null,
      parcelas_cartao: cartao ? parcelasCartao : null,
      taxa_percentual: cartao ? (taxa?.taxa_percentual ?? null) : null,
      valor_liquido: cartao ? liquido : aPagar,
      parcelas: parcelas.map((p) => ({ ...p, multa_percentual: encargos.multa, juros_mes_percentual: encargos.juros })),
      observacoes: r.observacoes.trim(),
      assinatura: null,
      situacao: 'pendente',
      avisos: [],
      erro: null,
      credito_usado: creditoUsado || undefined,
    };
    try {
      if (refazer) {
        if (cliente?.nova) throw new Error('Na edição, escolha uma cliente já cadastrada (ou cadastre antes).');
        await salvarVendaRefeita(venda, { id: refazer.vendaId, numero: refazer.numero }, refazer.motivo);
      } else {
        await salvarVendaLocal(venda, cliente?.nova ? cliente : null);
      }
      localStorage.removeItem(CHAVE_RASCUNHO);
      navegar(`/vendas/${id}`, { replace: true });
    } catch (e) {
      setErroEnvio((e as Error).message);
    } finally {
      setSalvando(false);
    }
  }

  const semDados = pecas !== undefined && pecas.length === 0;

  return (
    <section className="venda">
      {dialogo}
      <div className="cabecalho-pagina">
        <h1>{refazer ? `Editar venda nº ${refazer.numero ?? ''}` : 'Nova venda'}</h1>
        {(r.itens.length > 0 || cliente || refazer) && (
          <button className="botao discreto" onClick={limpar}>
            {refazer ? 'Desistir' : 'Limpar'}
          </button>
        )}
      </div>

      {refazer && (
        <div className="cartao aviso-edicao">
          <p>
            Ao confirmar, a venda nº {refazer.numero} é <strong>cancelada</strong> (as peças voltam ao estoque e as parcelas em aberto
            somem) e esta vira a venda nova, ligada à original.
          </p>
          {refazer.credito > 0 && (
            <p>
              Já pago na original: <strong>{formatarMoeda(refazer.credito)}</strong>. Vira crédito da cliente e abate desta venda.
            </p>
          )}
          <p className="discreto pequeno">Motivo: {refazer.motivo}</p>
        </div>
      )}

      {r.itens.length === 0 && !cliente && !refazer && <ResumoDia />}

      {semDados && (
        <p className="erro">
          As peças ainda não foram baixadas para este aparelho. Abra o app com internet uma vez e aguarde a atualização.
        </p>
      )}

      {/* ------------------------------------------------ Peças */}
      <div className="bloco">
        <h2>Peças</h2>
        <input
          type="search"
          inputMode="search"
          placeholder="Código ou descrição"
          value={buscaPeca}
          onChange={(e) => setBuscaPeca(e.target.value)}
          autoComplete="off"
        />
        {resultadosPecas.length > 0 && (
          <ul className="resultados">
            {resultadosPecas.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => adicionar(p)}>
                  <Miniatura caminho={p.foto_mini} />
                  <span className="res-texto">
                    <strong>{p.codigo}</strong>
                    <span>{p.descricao}</span>
                  </span>
                  <span className="res-lado">
                    <span className="preco">{formatarMoeda(precoVenda(p))}</span>
                    <span className={`estoque${p.estoque <= 0 ? ' zerado' : ''}`}>{p.estoque} un.</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {buscaPeca.trim() && resultadosPecas.length === 0 && pecas && <p className="discreto">Nenhuma peça encontrada.</p>}

        {r.itens.length > 0 && (
          <ul className="carrinho">
            {r.itens.map((i) => {
              const p = i.peca_id ? pecaPorId.get(i.peca_id) : undefined;
              // Editando: as peças da venda original voltam ao estoque ao confirmar.
              const volta = (i.peca_id && refazer?.devolver[i.peca_id]) || 0;
              const semEstoque = p && p.estoque + volta < i.quantidade;
              return (
                <li key={i.id}>
                  <Miniatura caminho={p?.foto_mini ?? null} />
                  <span className="res-texto">
                    <strong>{i.codigo}</strong>
                    <span>{i.descricao}</span>
                    {semEstoque && <span className="alerta-estoque">Estoque no sistema: {p.estoque + volta}</span>}
                  </span>
                  <span className="res-lado">
                    <span className="preco">{formatarMoeda(i.preco_unitario * i.quantidade)}</span>
                    <span className="quantidade">
                      <button type="button" aria-label="Menos" onClick={() => mudarQuantidade(i.id, -1)}>
                        {i.quantidade === 1 ? '×' : '−'}
                      </button>
                      <span>{i.quantidade}</span>
                      <button type="button" aria-label="Mais" onClick={() => mudarQuantidade(i.id, 1)}>
                        +
                      </button>
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* ------------------------------------------------ Cliente */}
      <div className="bloco">
        <h2>Cliente</h2>
        {cliente ? (
          <div className="cliente-escolhida">
            <span>
              <strong>{cliente.nome}</strong>
              {cliente.nova && <span className="selo">nova</span>}
              <span className="discreto"> {telefoneCurto(cliente.telefone)}</span>
            </span>
            <button type="button" className="botao mini" onClick={() => mudar({ clienteId: null, clienteNovo: null })}>
              Trocar
            </button>
          </div>
        ) : novaCliente ? (
          <div className="nova-cliente">
            <input
              placeholder="Nome"
              value={novaCliente.nome}
              autoFocus
              onChange={(e) => setNovaCliente({ ...novaCliente, nome: e.target.value })}
            />
            <input
              placeholder="WhatsApp com DDD"
              inputMode="tel"
              value={novaCliente.telefone}
              onChange={(e) => setNovaCliente({ ...novaCliente, telefone: e.target.value })}
            />
            <input
              placeholder="CPF (para a promissória, opcional)"
              inputMode="numeric"
              value={novaCliente.cpf}
              onChange={(e) => setNovaCliente({ ...novaCliente, cpf: e.target.value })}
            />
            <div className="acoes">
              <button type="button" className="botao discreto" onClick={() => setNovaCliente(null)}>
                Cancelar
              </button>
              <button type="button" className="botao primario" disabled={!novaCliente.nome.trim()} onClick={salvarNovaCliente}>
                Usar esta cliente
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="linha-busca">
              <input
                type="search"
                placeholder="Nome ou telefone"
                value={buscaCliente}
                onChange={(e) => setBuscaCliente(e.target.value)}
                autoComplete="off"
              />
              <button
                type="button"
                className="botao"
                onClick={() => setNovaCliente({ nome: buscaCliente.replace(/\d/g, '').trim(), telefone: '', cpf: '' })}
              >
                + Nova
              </button>
            </div>
            {resultadosClientes.length > 0 && (
              <ul className="resultados">
                {resultadosClientes.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => {
                        mudar({ clienteId: c.id, clienteNovo: null });
                        setBuscaCliente('');
                      }}
                    >
                      <span className="res-texto">
                        <strong>{c.nome}</strong>
                        <span>{telefoneCurto(c.telefone)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {r.forma !== 'crediario' && !buscaCliente && <p className="discreto pequeno">Opcional à vista; obrigatória no crediário.</p>}
          </>
        )}
      </div>

      {/* ------------------------------------------------ Pagamento */}
      <div className="bloco">
        <h2>Pagamento</h2>
        <div className="opcoes opcoes-4">
          {(
            [
              ['pix', 'Pix'],
              ['dinheiro', 'Dinheiro'],
              ['cartao', 'Cartão'],
              ['crediario', 'Crediário'],
            ] as [Forma, string][]
          ).map(([valor, rotulo]) => (
            <button key={valor} type="button" className={r.forma === valor ? 'ativo' : ''} onClick={() => mudar({ forma: valor })}>
              {rotulo}
            </button>
          ))}
        </div>

        {creditoDisponivel > 0 && (
          <label className="interruptor credito-venda">
            <input type="checkbox" checked={!!r.usarCredito} onChange={(e) => mudar({ usarCredito: e.target.checked })} />
            <span>
              <strong>Usar crédito da cliente: {formatarMoeda(creditoDisponivel)}</strong>
              {creditoUsado > 0 && (
                <span className="discreto pequeno">
                  Abate {formatarMoeda(creditoUsado)}
                  {pagoComCredito ? ' · venda paga com o crédito' : ` · falta pagar ${formatarMoeda(aPagar)}`}
                </span>
              )}
            </span>
          </label>
        )}

        <div className="sub">
          <span className="rotulo">Desconto</span>
          <div className="opcoes">
            <button
              type="button"
              className={r.desconto.tipo === 'nenhum' ? 'ativo' : ''}
              onClick={() => mudar({ desconto: { tipo: 'nenhum', texto: '' } })}
            >
              Nenhum
            </button>
            {regras.descontoAvista > 0 && (
              <button
                type="button"
                className={r.desconto.tipo === 'avista' ? 'ativo' : ''}
                onClick={() => mudar({ desconto: { tipo: 'avista', texto: '' } })}
              >
                {String(regras.descontoAvista).replace('.', ',')}% à vista
              </button>
            )}
          </div>
          <div className="desconto-digitado">
            <div className="opcoes unidade-desconto" role="group" aria-label="Desconto em reais ou porcentagem">
              {(['valor', 'pct'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  className={tipoDigitado === t ? 'ativo' : ''}
                  onClick={() => {
                    setUnidadeDesconto(t);
                    if (digitando) mudar({ desconto: { tipo: t, texto: r.desconto.texto } });
                  }}
                >
                  {t === 'valor' ? 'R$' : '%'}
                </button>
              ))}
            </div>
            <input
              className={`campo-desconto${digitando ? ' ativo' : ''}`}
              placeholder={tipoDigitado === 'pct' ? 'Outra % (ex.: 15)' : 'Outro valor (ex.: 5,00)'}
              inputMode="decimal"
              aria-label={tipoDigitado === 'pct' ? 'Desconto em porcentagem' : 'Desconto em reais'}
              value={digitando ? r.desconto.texto : ''}
              onFocus={() => !digitando && mudar({ desconto: { tipo: tipoDigitado, texto: '' } })}
              onChange={(e) => mudar({ desconto: { tipo: tipoDigitado, texto: e.target.value } })}
            />
            {digitando && descontoValor > 0 && tipoDigitado === 'pct' && (
              <span className="discreto pequeno">= {formatarMoeda(descontoValor)}</span>
            )}
          </div>
        </div>

        {r.forma === 'cartao' && meio && !pagoComCredito && (
          <>
            <div className="sub">
              <span className="rotulo">Onde</span>
              <div className="opcoes">
                {listaMeiosCartao.map((m) => (
                  <button key={m.id} type="button" className={meio.id === m.id ? 'ativo' : ''} onClick={() => mudar({ meioId: m.id })}>
                    {m.nome}
                  </button>
                ))}
              </div>
            </div>
            {ehMaquininha && (
              <div className="sub">
                <span className="rotulo">Tipo e bandeira</span>
                <div className="opcoes">
                  <button type="button" className={modalidade === 'credito' ? 'ativo' : ''} onClick={() => mudar({ modalidade: 'credito' })}>
                    Crédito
                  </button>
                  <button type="button" className={modalidade === 'debito' ? 'ativo' : ''} onClick={() => mudar({ modalidade: 'debito' })}>
                    Débito
                  </button>
                  <span className="separador" />
                  <button type="button" className={r.bandeira === 'visa_master' ? 'ativo' : ''} onClick={() => mudar({ bandeira: 'visa_master' })}>
                    Visa/Master
                  </button>
                  <button type="button" className={r.bandeira === 'elo_amex' ? 'ativo' : ''} onClick={() => mudar({ bandeira: 'elo_amex' })}>
                    Elo/Amex
                  </button>
                </div>
              </div>
            )}
            {modalidade === 'credito' && (
              <div className="sub">
                <span className="rotulo">Parcelas</span>
                <div className="opcoes">
                  {Array.from({ length: regras.maxParcelasCartao }, (_, k) => k + 1).map((n) => (
                    <button key={n} type="button" className={parcelasCartao === n ? 'ativo' : ''} onClick={() => mudar({ parcelasCartao: n })}>
                      {n}x
                    </button>
                  ))}
                </div>
              </div>
            )}
            <p className="resumo-cartao">
              {parcelasCartao > 1 && (
                <>
                  {parcelasCartao}x de <strong>{formatarMoeda(arred(aPagar / parcelasCartao))}</strong> ·{' '}
                </>
              )}
              Você recebe <strong>{liquido != null ? formatarMoeda(liquido) : '—'}</strong>
              {taxa && (
                <span className="discreto">
                  {' '}
                  (taxa {taxa.taxa_percentual.toLocaleString('pt-BR')}%,{' '}
                  {meio.prazo_recebimento_dias === 0 ? 'na hora' : `em ${meio.prazo_recebimento_dias} dia${meio.prazo_recebimento_dias > 1 ? 's' : ''}`})
                </span>
              )}
            </p>
          </>
        )}

        {r.forma === 'crediario' && !pagoComCredito && (
          <>
            <div className="sub">
              <span className="rotulo">Entrada (opcional)</span>
              <div className="opcoes">
                <input
                  className="campo-desconto"
                  placeholder="R$ 0,00"
                  inputMode="decimal"
                  value={r.entradaTexto}
                  onChange={(e) => mudar({ entradaTexto: e.target.value })}
                />
                {entrada > 0 && (
                  <>
                    <button type="button" className={r.formaEntrada === 'pix' ? 'ativo' : ''} onClick={() => mudar({ formaEntrada: 'pix' })}>
                      Pix
                    </button>
                    <button type="button" className={r.formaEntrada === 'dinheiro' ? 'ativo' : ''} onClick={() => mudar({ formaEntrada: 'dinheiro' })}>
                      Dinheiro
                    </button>
                  </>
                )}
              </div>
            </div>
            <div className="sub">
              <span className="rotulo">Parcelas</span>
              <div className="opcoes">
                {Array.from({ length: regras.maxParcelasCrediario }, (_, k) => k + 1).map((n) => (
                  <button key={n} type="button" className={r.parcelasCred === n ? 'ativo' : ''} onClick={() => mudar({ parcelasCred: n })}>
                    {n}x
                  </button>
                ))}
              </div>
            </div>
            <div className="sub">
              <label className="rotulo" htmlFor="primeiro-venc">
                1º vencimento
              </label>
              <input
                id="primeiro-venc"
                type="date"
                className="campo-data"
                value={r.primeiroVenc}
                min={hojeISO()}
                onChange={(e) => e.target.value && mudar({ primeiroVenc: e.target.value })}
              />
            </div>
            <div className="sub">
              <span className="rotulo">Se atrasar</span>
              {r.encargos ? (
                <div className="opcoes">
                  <label className="campo-percentual">
                    Multa
                    <input
                      className="campo-desconto"
                      inputMode="decimal"
                      value={r.encargos.multa}
                      onChange={(e) => mudar({ encargos: { ...r.encargos!, multa: e.target.value } })}
                    />
                    %
                  </label>
                  <label className="campo-percentual">
                    Juros
                    <input
                      className="campo-desconto"
                      inputMode="decimal"
                      value={r.encargos.juros}
                      onChange={(e) => mudar({ encargos: { ...r.encargos!, juros: e.target.value } })}
                    />
                    % ao mês
                  </label>
                  <button type="button" className="botao mini discreto" onClick={() => mudar({ encargos: null })}>
                    Usar o padrão
                  </button>
                </div>
              ) : (
                <div className="opcoes">
                  <span>
                    {encargos.multa || encargos.juros
                      ? `Multa ${encargos.multa.toLocaleString('pt-BR')}% + juros ${encargos.juros.toLocaleString('pt-BR')}% ao mês`
                      : 'Sem multa e juros'}
                  </span>
                  <button
                    type="button"
                    className="botao mini discreto"
                    onClick={() =>
                      mudar({
                        encargos: {
                          multa: (encargos.multa || MULTA_MAXIMA).toLocaleString('pt-BR'),
                          juros: (encargos.juros || JUROS_MAXIMO).toLocaleString('pt-BR'),
                        },
                      })
                    }
                  >
                    Mudar nesta venda
                  </button>
                </div>
              )}
            </div>
            {parcelas.length > 0 && aPagar > 0 && (
              <ul className="lista-parcelas">
                {parcelas.map((p) => (
                  <li key={p.id}>
                    <span className="discreto">
                      {p.numero}/{p.total_parcelas}
                    </span>
                    <span>{p.paga ? 'Entrada (hoje)' : p.vencimento.split('-').reverse().join('/')}</span>
                    <strong>{formatarMoeda(p.valor)}</strong>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        <details className="sub">
          <summary className="rotulo">Observação</summary>
          <textarea rows={2} value={r.observacoes} onChange={(e) => mudar({ observacoes: e.target.value })} />
        </details>
      </div>

      {erroEnvio && <p className="erro">Não foi possível salvar: {erroEnvio}</p>}
      {tentouFinalizar && problemas.length > 0 && (
        <ul className="erro lista-problemas">
          {problemas.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      {/* ------------------------------------------------ Barra de total */}
      <div className="barra-total">
        <div>
          {descontoValor > 0 && (
            <span className="discreto pequeno">
              <s>{formatarMoeda(subtotal)}</s> −{formatarMoeda(descontoValor)}
            </span>
          )}
          <strong className="total">{formatarMoeda(total)}</strong>
          {creditoUsado > 0 && <span className="discreto pequeno">crédito −{formatarMoeda(creditoUsado)}</span>}
          <span className="discreto pequeno">
            {r.itens.reduce((s, i) => s + i.quantidade, 0)} peça{r.itens.reduce((s, i) => s + i.quantidade, 0) === 1 ? '' : 's'}
          </span>
        </div>
        <button className="botao primario grande" disabled={salvando || !r.itens.length} onClick={finalizar}>
          {salvando ? 'Salvando…' : refazer ? 'Confirmar edição' : 'Finalizar venda'}
        </button>
      </div>
    </section>
  );
}

function Miniatura({ caminho }: { caminho: string | null }) {
  const [falhou, setFalhou] = useState(false);
  return (
    <span className="mini-foto">
      {caminho && !falhou ? <img src={urlFoto(caminho)} alt="" loading="lazy" onError={() => setFalhou(true)} /> : null}
    </span>
  );
}
