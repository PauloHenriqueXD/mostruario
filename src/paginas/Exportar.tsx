import { useState } from 'react';
import { useEstadoSinc } from '../componentes/StatusSinc';

/** Exportar tudo para Excel (para abrir no PC sem depender do sistema). */
export function Exportar() {
  const sinc = useEstadoSinc();
  const [progresso, setProgresso] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [feito, setFeito] = useState<string | null>(null);

  async function exportar() {
    setErro(null);
    setFeito(null);
    setProgresso('Começando…');
    try {
      const { exportarTudo } = await import('../lib/exportar');
      const { blob, nome } = await exportarTudo(setProgresso);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = nome;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setFeito(nome);
    } catch (e) {
      setErro(`Não foi possível exportar: ${(e as Error).message}`);
    } finally {
      setProgresso(null);
    }
  }

  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>Exportar tudo</h1>
      </div>
      <div className="cartao">
        <p>
          Gera uma planilha do Excel com <strong>clientes, peças, vendas, itens das vendas, parcelas e pagamentos</strong>,
          uma aba para cada. Ela abre no Excel ou no Google Planilhas, sem precisar do sistema.
        </p>
        <p className="discreto pequeno">
          É uma cópia de segurança extra, além do backup automático diário. Vale baixar uma vez por mês e guardar no computador
          ou no Google Drive.
        </p>
        {!sinc.online && <p className="aviso-offline">Precisa de internet: os dados vêm direto do sistema.</p>}
        <div className="acoes">
          <button className="botao primario grande" disabled={!sinc.online || !!progresso} onClick={() => void exportar()}>
            {progresso ?? 'Baixar planilha (.xlsx)'}
          </button>
        </div>
        {feito && <p className="status">Pronto: {feito} foi para a pasta de downloads.</p>}
        {erro && <p className="erro">{erro}</p>}
      </div>
    </section>
  );
}
