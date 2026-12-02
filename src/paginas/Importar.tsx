import { useState } from 'react';
import { Link } from 'react-router-dom';
import { dataCsv, lerCsv, numeroCsv, type LinhaCsv } from '../lib/csv';
import { baixarArquivo } from '../lib/relatorios';
import { sincronizar } from '../lib/sincronizacao';
import { mensagemErro, supabase } from '../lib/supabase';
import { useEstadoSinc } from '../componentes/StatusSinc';

type Tipo = 'clientes' | 'pecas' | 'saldos';

const TIPOS: Record<
  Tipo,
  { titulo: string; explicacao: string; colunas: string[]; modelo: string; rpc: string; montar: (l: LinhaCsv) => Record<string, string> }
> = {
  clientes: {
    titulo: 'Clientes',
    explicacao: 'Uma cliente por linha. Quem já existe (mesmo nome ou telefone) é ignorada.',
    colunas: ['nome', 'apelido', 'telefone', 'cpf', 'endereco', 'numero', 'bairro', 'cidade', 'uf', 'observacoes'],
    modelo: 'nome;apelido;telefone;cidade;uf;observacoes\nAna Exemplo;Aninha;(00) 90000-0001;Cidade Exemplo;SP;\nBeatriz Teste;;(00) 90000-0002;;;prefere Pix\n',
    rpc: 'importar_clientes',
    montar: (l) => ({
      nome: l.nome ?? '',
      apelido: l.apelido ?? '',
      telefone: l.telefone ?? l.celular ?? '',
      cpf: l.cpf ?? '',
      endereco: l.endereco ?? '',
      numero: l.numero ?? '',
      bairro: l.bairro ?? '',
      cidade: l.cidade ?? '',
      uf: l.uf ?? '',
      observacoes: l.observacoes ?? '',
    }),
  },
  pecas: {
    titulo: 'Peças',
    explicacao: 'Uma peça por linha. Código repetido é ignorado. A categoria é criada se não existir; o estoque entra como "estoque inicial".',
    colunas: ['codigo', 'descricao', 'categoria', 'custo', 'preco', 'preco_promocional', 'estoque'],
    modelo: 'codigo;descricao;categoria;custo;preco;preco_promocional;estoque\nBRI-101;Brinco argola média;Brincos;18,50;59,90;;3\nCOL-201;Colar ponto de luz;Colares;22,00;79,90;69,90;2\n',
    rpc: 'importar_pecas',
    montar: (l) => ({
      codigo: l.codigo ?? '',
      descricao: l.descricao ?? '',
      categoria: l.categoria ?? '',
      custo: numeroCsv(l.custo),
      preco: numeroCsv(l.preco),
      preco_promocional: numeroCsv(l.preco_promocional ?? l.promocao),
      estoque: numeroCsv(l.estoque),
    }),
  },
  saldos: {
    titulo: 'Saldos em aberto',
    explicacao:
      'Quanto cada cliente devia no controle anterior (caderno, planilha ou outro sistema). Entra como "saldo importado a conferir": não é cobrado até você confirmar com a cliente na ficha dela.',
    colunas: ['cliente', 'valor', 'parcelas', 'ultimo_vencimento', 'observacoes'],
    modelo: 'cliente;valor;parcelas;ultimo_vencimento;observacoes\n(00) 90000-0001;150,00;3;10/02/2026;caderno de 2025\nBeatriz Teste;80,00;1;;\n',
    rpc: 'importar_saldos',
    montar: (l) => ({
      cliente: l.cliente ?? l.telefone ?? l.nome ?? '',
      valor: numeroCsv(l.valor),
      parcelas: numeroCsv(l.parcelas),
      ultimo_vencimento: dataCsv(l.ultimo_vencimento ?? l.vencimento),
      observacoes: l.observacoes ?? '',
    }),
  },
};

/**
 * Importar planilhas (CSV): clientes, peças e saldos em aberto de quem está
 * começando a usar o sistema. As funções importar_* do banco validam tudo e
 * ignoram repetidos. Precisa de internet.
 */
export function Importar() {
  const sinc = useEstadoSinc();
  const [tipo, setTipo] = useState<Tipo>('clientes');
  const [linhas, setLinhas] = useState<LinhaCsv[] | null>(null);
  const [nomeArquivo, setNomeArquivo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const t = TIPOS[tipo];

  function trocar(novo: Tipo) {
    setTipo(novo);
    setLinhas(null);
    setResultado(null);
    setErro(null);
  }

  async function abrir(arquivo: File | undefined) {
    setResultado(null);
    setErro(null);
    if (!arquivo) return;
    setNomeArquivo(arquivo.name);
    const lidas = lerCsv(await arquivo.text());
    if (!lidas.length) return setErro('Não encontrei linhas nesse arquivo.');
    setLinhas(lidas);
  }

  async function importar() {
    if (!linhas) return;
    setEnviando(true);
    setErro(null);
    const { data, error } = await supabase.rpc(t.rpc, { p: linhas.map(t.montar) });
    setEnviando(false);
    if (error) return setErro(mensagemErro(error));
    const r = data as Record<string, number | string[]>;
    const rotulo = (k: string) => k.replace(/_/g, ' ').replace('nao ', 'não ');
    setResultado(
      Object.entries(r)
        .map(([k, v]) => (Array.isArray(v) ? `${v.length} ${rotulo(k)}${v.length ? ` (${v.join(', ')})` : ''}` : `${v} ${rotulo(k)}`))
        .join(' · '),
    );
    setLinhas(null);
    await sincronizar();
  }

  const colunasArquivo = linhas ? Object.keys(linhas[0]) : [];

  return (
    <section className="venda importar-bloco">
      <Link to="/correcoes" className="voltar">
        ← Correções
      </Link>
      <div className="cabecalho-pagina" style={{ marginTop: 6 }}>
        <h1>Importar planilhas</h1>
      </div>
      <div className="segmentos" style={{ marginBottom: 14 }}>
        {(Object.keys(TIPOS) as Tipo[]).map((k) => (
          <button key={k} className={tipo === k ? 'ativo' : ''} onClick={() => trocar(k)}>
            {TIPOS[k].titulo}
          </button>
        ))}
      </div>

      <div className="bloco">
        <p style={{ marginTop: 0 }}>{t.explicacao}</p>
        <p className="discreto pequeno">
          Arquivo CSV (separado por ; ou ,) com cabeçalho. Colunas reconhecidas: {t.colunas.join(', ')}.
        </p>
        <button
          className="botao mini"
          onClick={() => baixarArquivo(new Blob(['﻿' + t.modelo], { type: 'text/csv;charset=utf-8' }), `modelo-${tipo}.csv`)}
        >
          Baixar modelo
        </button>
        <label style={{ marginTop: 12 }}>
          Arquivo
          <input type="file" accept=".csv,text/csv" onChange={(e) => void abrir(e.target.files?.[0])} />
        </label>
      </div>

      {linhas && (
        <div className="bloco">
          <h2>
            {nomeArquivo}: {linhas.length} linha{linhas.length > 1 ? 's' : ''}
          </h2>
          <div style={{ overflowX: 'auto' }}>
            <table className="tabela-previa">
              <thead>
                <tr>
                  {colunasArquivo.map((c) => (
                    <th key={c} className={t.colunas.includes(c) || c === 'celular' || c === 'promocao' || c === 'vencimento' ? '' : 'discreto'}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {linhas.slice(0, 8).map((l, k) => (
                  <tr key={k}>
                    {colunasArquivo.map((c) => (
                      <td key={c}>{l[c]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {linhas.length > 8 && <p className="discreto pequeno">… e mais {linhas.length - 8}.</p>}
          {!sinc.online && <p className="aviso-offline">Importar precisa de internet.</p>}
          <button className="botao primario" style={{ marginTop: 12 }} disabled={enviando || !sinc.online} onClick={() => void importar()}>
            {enviando ? 'Importando…' : `Importar ${linhas.length}`}
          </button>
        </div>
      )}
      {resultado && <p className="status">Pronto: {resultado}.</p>}
      {erro && <p className="erro">{erro}</p>}
    </section>
  );
}
