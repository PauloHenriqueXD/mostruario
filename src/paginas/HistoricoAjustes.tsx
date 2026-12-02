import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useEstadoSinc } from '../componentes/StatusSinc';
import { supabase } from '../lib/supabase';

interface Ajuste {
  id: string;
  tabela: string;
  registro_id: string;
  valor_antes: Record<string, unknown> | null;
  valor_depois: Record<string, unknown> | null;
  motivo: string;
  criado_em: string;
  criado_por: string | null;
}

const GRUPOS: { valor: string; rotulo: string; tabelas: string[] | null }[] = [
  { valor: '', rotulo: 'Tudo', tabelas: null },
  { valor: 'vendas', rotulo: 'Vendas', tabelas: ['vendas'] },
  { valor: 'parcelas', rotulo: 'Parcelas', tabelas: ['parcelas', 'pagamentos', 'clientes'] },
  { valor: 'pecas', rotulo: 'Estoque', tabelas: ['pecas'] },
  { valor: 'contas', rotulo: 'Contas', tabelas: ['contas_pagar', 'pagamentos_conta', 'fornecedores'] },
];

const NOMES_TABELA: Record<string, string> = {
  vendas: 'Venda',
  parcelas: 'Parcela',
  pagamentos: 'Recebimento',
  clientes: 'Cliente',
  pecas: 'Peça',
  contas_pagar: 'Conta a pagar',
  pagamentos_conta: 'Pagamento de conta',
  fornecedores: 'Fornecedor',
};

const POR_PAGINA = 50;

function primeiroDoMes(): string {
  const d = new Date();
  d.setMonth(d.getMonth() - 2, 1);
  return d.toISOString().slice(0, 10);
}

function valorLegivel(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('/') : v;
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (Array.isArray(v)) return `${v.length} ${v.length === 1 ? 'item' : 'itens'}`;
  return JSON.stringify(v);
}

/** Campos técnicos que não ajudam a entender o ajuste. */
const ESCONDER = new Set(['id', 'cliente_id', 'venda_id', 'lote', 'parcelas', 'pagamento_id', 'renegociacao_id', 'renegociacao']);

function Diferenca({ a }: { a: Ajuste }) {
  const antes = a.valor_antes ?? {};
  const depois = a.valor_depois ?? {};
  const chaves = [...new Set([...Object.keys(antes), ...Object.keys(depois)])].filter((k) => !ESCONDER.has(k));
  if (!chaves.length) return null;
  return (
    <table className="tabela-ajuste">
      <tbody>
        {chaves.map((k) => (
          <tr key={k}>
            <th>{k.replace(/_/g, ' ')}</th>
            <td className="riscado-leve">{k in antes ? valorLegivel(antes[k]) : ''}</td>
            <td>{k in depois ? valorLegivel(depois[k]) : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function linkDo(a: Ajuste): string | null {
  const cliente = (a.valor_antes?.cliente_id ?? a.valor_depois?.cliente_id) as string | undefined;
  switch (a.tabela) {
    case 'vendas':
      return `/vendas/${a.registro_id}`;
    case 'pecas':
      return `/pecas/${a.registro_id}`;
    case 'clientes':
      return `/clientes/${a.registro_id}`;
    case 'parcelas':
    case 'pagamentos':
      return cliente ? `/clientes/${cliente}` : null;
    case 'contas_pagar':
      return `/contas/${a.registro_id}`;
    case 'fornecedores':
      return `/fornecedores/${a.registro_id}`;
    default:
      return null;
  }
}

/** Histórico de ajustes: tudo o que foi corrigido, com o motivo e quem fez. */
export function HistoricoAjustes() {
  const sinc = useEstadoSinc();
  const [grupo, setGrupo] = useState('');
  const [de, setDe] = useState(primeiroDoMes);
  const [ate, setAte] = useState('');
  const [texto, setTexto] = useState('');
  const [itens, setItens] = useState<Ajuste[]>([]);
  const [mais, setMais] = useState(false);
  const [pagina, setPagina] = useState(0);
  const [nomes, setNomes] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  useEffect(() => {
    supabase.rpc('nomes_usuarios').then(({ data }) => {
      const m: Record<string, string> = {};
      for (const u of (data as { user_id: string; nome: string }[] | null) ?? []) m[u.user_id] = u.nome;
      setNomes(m);
    });
  }, []);

  useEffect(() => {
    setPagina(0);
  }, [grupo, de, ate, texto]);

  useEffect(() => {
    if (!sinc.online) return;
    let cancelado = false;
    const t = window.setTimeout(async () => {
      setCarregando(true);
      setErro(null);
      let q = supabase
        .from('ajustes')
        .select('id, tabela, registro_id, valor_antes, valor_depois, motivo, criado_em, criado_por')
        .order('criado_em', { ascending: false })
        .range(pagina * POR_PAGINA, pagina * POR_PAGINA + POR_PAGINA);
      const tabelas = GRUPOS.find((g) => g.valor === grupo)?.tabelas;
      if (tabelas) q = q.in('tabela', tabelas);
      if (de) q = q.gte('criado_em', `${de}T00:00:00`);
      if (ate) q = q.lte('criado_em', `${ate}T23:59:59`);
      const termo = texto.trim().replace(/[%,()]/g, ' ');
      if (termo) q = q.ilike('motivo', `%${termo}%`);
      const { data, error } = await q;
      if (cancelado) return;
      setCarregando(false);
      if (error) return setErro(error.message);
      const lista = (data as Ajuste[]) ?? [];
      setMais(lista.length > POR_PAGINA);
      const novos = lista.slice(0, POR_PAGINA);
      setItens((atual) => (pagina === 0 ? novos : [...atual, ...novos]));
    }, 300);
    return () => {
      cancelado = true;
      window.clearTimeout(t);
    };
  }, [grupo, de, ate, texto, pagina, sinc.online]);

  return (
    <section>
      <div className="cabecalho-pagina">
        <h1>Histórico de ajustes</h1>
        <Link to="/correcoes" className="botao discreto">
          Correções
        </Link>
      </div>
      {!sinc.online && <p className="aviso-offline">O histórico precisa de internet.</p>}

      <div className="filtros-historico">
        <div className="segmentos rolavel">
          {GRUPOS.map((g) => (
            <button key={g.valor} className={grupo === g.valor ? 'ativo' : ''} onClick={() => setGrupo(g.valor)}>
              {g.rotulo}
            </button>
          ))}
        </div>
        <div className="grade-campos">
          <label>
            <span className="rotulo">De</span>
            <input type="date" value={de} onChange={(e) => setDe(e.target.value)} />
          </label>
          <label>
            <span className="rotulo">Até</span>
            <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} />
          </label>
        </div>
        <input type="search" placeholder="Procurar no motivo (ex.: desistiu, quebra)" value={texto} onChange={(e) => setTexto(e.target.value)} />
      </div>

      {erro && <p className="erro">{erro}</p>}
      {!carregando && !erro && itens.length === 0 && sinc.online && <p className="discreto">Nenhum ajuste no período.</p>}
      <ul className="lista-ajustes">
        {itens.map((a) => {
          const link = linkDo(a);
          return (
            <li key={a.id} className="cartao">
              <div className="topo-ajuste">
                <span className="etiqueta">{NOMES_TABELA[a.tabela] ?? a.tabela}</span>
                <span className="discreto pequeno">
                  {new Date(a.criado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                  {a.criado_por && nomes[a.criado_por] ? ` · ${nomes[a.criado_por]}` : ''}
                </span>
              </div>
              <p className="motivo-ajuste">{a.motivo}</p>
              <details>
                <summary className="pequeno">Antes e depois</summary>
                <Diferenca a={a} />
              </details>
              {link && (
                <Link to={link} className="pequeno">
                  Abrir
                </Link>
              )}
            </li>
          );
        })}
      </ul>
      {carregando && <p className="discreto">Carregando…</p>}
      {mais && !carregando && (
        <button className="botao" onClick={() => setPagina((p) => p + 1)}>
          Ver mais
        </button>
      )}
    </section>
  );
}
