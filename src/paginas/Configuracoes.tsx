import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { useEstadoSinc } from '../componentes/StatusSinc';
import {
  JUROS_MAXIMO,
  MARCADORES,
  MENSAGEM_ATRASO_PADRAO,
  MENSAGEM_LEMBRETE_PADRAO,
  MULTA_MAXIMA,
} from '../lib/cobranca';
import { lerMoeda } from '../lib/formato';
import { MENSAGEM_SUMIDA_PADRAO } from '../lib/relatorios';
import { db } from '../lib/local';
import {
  ativarNotificacoes,
  desativarNotificacoes,
  ehIOS,
  estadoNotificacao,
  type EstadoNotificacao,
} from '../lib/notificacoes';
import { sincronizar } from '../lib/sincronizacao';
import { mensagemErro, supabase } from '../lib/supabase';
import { MODO_DEMO } from '../demo/modo';

function pct(v: number | undefined): string {
  return (v ?? 0).toLocaleString('pt-BR');
}

/**
 * Ajustes: regras de venda (parcelas, desconto à vista, condições), multa e
 * juros do crediário, cadência e textos da cobrança pelo WhatsApp, e a
 * notificação diária. Salvar precisa de internet.
 */
export function Configuracoes() {
  const cfg = useLiveQuery(() => db.config.get(1), []);
  const sinc = useEstadoSinc();
  const [carregado, setCarregado] = useState(false);
  const [multa, setMulta] = useState('');
  const [juros, setJuros] = useState('');
  const [aplicar, setAplicar] = useState(false);
  const [pix, setPix] = useState('');
  const [msgLembrete, setMsgLembrete] = useState('');
  const [msgAtraso, setMsgAtraso] = useState('');
  const [msgSumida, setMsgSumida] = useState('');
  const [parcCartao, setParcCartao] = useState('');
  const [parcCred, setParcCred] = useState('');
  const [descAvista, setDescAvista] = useState('');
  const [condicoes, setCondicoes] = useState('');
  const [diasLembrete, setDiasLembrete] = useState('');
  const [diasAtraso, setDiasAtraso] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (!cfg || carregado) return;
    setMulta(pct(cfg.multa_percentual));
    setJuros(pct(cfg.juros_mes_percentual));
    setAplicar(!!cfg.aplicar_encargos);
    setPix(cfg.chave_pix ?? '');
    setMsgLembrete(cfg.mensagem_lembrete || MENSAGEM_LEMBRETE_PADRAO);
    setMsgAtraso(cfg.mensagem_atraso || MENSAGEM_ATRASO_PADRAO);
    setMsgSumida(cfg.mensagem_sumida || MENSAGEM_SUMIDA_PADRAO);
    setParcCartao(String(cfg.max_parcelas_cartao ?? 4));
    setParcCred(String(cfg.max_parcelas_crediario ?? 6));
    setDescAvista(pct(cfg.desconto_avista_percentual));
    setCondicoes(cfg.condicoes_pagamento ?? '');
    setDiasLembrete(String(cfg.lembrete_dias_antes ?? 3));
    setDiasAtraso(String(cfg.atraso_repetir_dias ?? 5));
    setCarregado(true);
  }, [cfg, carregado]);

  const multaN = lerMoeda(multa.replace('%', '')) ?? 0;
  const jurosN = lerMoeda(juros.replace('%', '')) ?? 0;
  const problemas: string[] = [];
  if (Number.isNaN(multaN) || multaN < 0 || multaN > MULTA_MAXIMA) problemas.push(`Multa entre 0 e ${MULTA_MAXIMA}% (limite legal).`);
  if (Number.isNaN(jurosN) || jurosN < 0 || jurosN > JUROS_MAXIMO) problemas.push(`Juros entre 0 e ${JUROS_MAXIMO}% ao mês (limite legal).`);
  const inteiro = (t: string) => (/^\d+$/.test(t.trim()) ? Number(t.trim()) : NaN);
  const parcCartaoN = inteiro(parcCartao);
  const parcCredN = inteiro(parcCred);
  const descN = lerMoeda(descAvista.replace('%', '')) ?? 0;
  const diasLembreteN = inteiro(diasLembrete);
  const diasAtrasoN = inteiro(diasAtraso);
  if (!(parcCartaoN >= 1 && parcCartaoN <= 12)) problemas.push('Parcelas no cartão: de 1 a 12.');
  if (!(parcCredN >= 1 && parcCredN <= 24)) problemas.push('Parcelas no crediário: de 1 a 24.');
  if (Number.isNaN(descN) || descN < 0 || descN > 50) problemas.push('Desconto à vista: de 0 a 50%.');
  if (!(diasLembreteN >= 0 && diasLembreteN <= 15)) problemas.push('Lembrete: de 0 a 15 dias antes.');
  if (!(diasAtrasoN >= 1 && diasAtrasoN <= 60)) problemas.push('Repetir o aviso de atraso: de 1 a 60 dias.');

  async function salvar() {
    if (problemas.length) return;
    setSalvando(true);
    setErro(null);
    setAviso(null);
    const { error } = await supabase
      .from('configuracoes')
      .update({
        multa_percentual: multaN,
        juros_mes_percentual: jurosN,
        aplicar_encargos: aplicar,
        max_parcelas_cartao: parcCartaoN,
        max_parcelas_crediario: parcCredN,
        desconto_avista_percentual: descN,
        condicoes_pagamento: condicoes.trim() || null,
        lembrete_dias_antes: diasLembreteN,
        atraso_repetir_dias: diasAtrasoN,
        chave_pix: pix.trim() || null,
        // Texto igual ao padrão fica vazio: quando o padrão melhorar, a versão nova vale automaticamente.
        mensagem_lembrete: msgLembrete.trim() === MENSAGEM_LEMBRETE_PADRAO ? null : msgLembrete.trim() || null,
        mensagem_atraso: msgAtraso.trim() === MENSAGEM_ATRASO_PADRAO ? null : msgAtraso.trim() || null,
        mensagem_sumida: msgSumida.trim() === MENSAGEM_SUMIDA_PADRAO ? null : msgSumida.trim() || null,
      })
      .eq('id', 1);
    setSalvando(false);
    if (error) {
      setErro(`Não foi possível salvar: ${mensagemErro(error)}`);
      return;
    }
    setAviso('Salvo.');
    await sincronizar();
  }

  if (!cfg) return <p className="discreto">Carregando…</p>;

  return (
    <section className="venda">
      <div className="cabecalho-pagina">
        <h1>Ajustes</h1>
      </div>

      <BlocoNotificacoes />

      <div className="bloco">
        <h2>Vendas</h2>
        <div className="linha-percentuais">
          <label className="campo-percentual">
            Cartão em até
            <input className="campo-desconto" inputMode="numeric" value={parcCartao} onChange={(e) => setParcCartao(e.target.value)} />x
          </label>
          <label className="campo-percentual">
            Crediário em até
            <input className="campo-desconto" inputMode="numeric" value={parcCred} onChange={(e) => setParcCred(e.target.value)} />x
          </label>
          <label className="campo-percentual">
            Desconto à vista
            <input className="campo-desconto" inputMode="decimal" value={descAvista} onChange={(e) => setDescAvista(e.target.value)} />%
          </label>
        </div>
        <p className="discreto pequeno">Com desconto à vista 0%, o botão de desconto rápido some da tela de venda.</p>
        <label>
          Condições de pagamento (uma por linha; vão no catálogo em PDF e na vitrine)
          <textarea rows={4} value={condicoes} onChange={(e) => setCondicoes(e.target.value)} />
        </label>
      </div>

      <div className="bloco">
        <h2>Multa e juros por atraso</h2>
        <label className="interruptor">
          <input type="checkbox" checked={aplicar} onChange={(e) => setAplicar(e.target.checked)} />
          <span>
            <strong>Aplicar em atrasos</strong>
            <span className="discreto pequeno">
              Ligado: as novas vendas a crediário já vêm com a multa e os juros abaixo (dá para mudar na venda). Desligado: vendas sem
              multa e juros. Vendas antigas não mudam.
            </span>
          </span>
        </label>
        <div className="linha-percentuais">
          <label className="campo-percentual">
            Multa
            <input className="campo-desconto" inputMode="decimal" value={multa} onChange={(e) => setMulta(e.target.value)} />% (até 2%)
          </label>
          <label className="campo-percentual">
            Juros
            <input className="campo-desconto" inputMode="decimal" value={juros} onChange={(e) => setJuros(e.target.value)} />% ao mês (até
            1%)
          </label>
        </div>
        <p className="discreto pequeno">
          Juros proporcionais aos dias de atraso (1% ao mês = 0,033% por dia). No Receber aparece o valor original, a multa e os juros
          separados, com a opção de dispensar.
        </p>
      </div>

      <div className="bloco">
        <h2>Cobrança pelo WhatsApp</h2>
        <label>
          Chave Pix (vai na mensagem)
          <input value={pix} onChange={(e) => setPix(e.target.value)} placeholder="CPF, celular, e-mail ou chave aleatória" />
        </label>
        <div className="linha-percentuais" style={{ marginTop: 12 }}>
          <label className="campo-percentual">
            Lembrar
            <input className="campo-desconto" inputMode="numeric" value={diasLembrete} onChange={(e) => setDiasLembrete(e.target.value)} />
            dias antes do vencimento
          </label>
          <label className="campo-percentual">
            Repetir o aviso de atraso a cada
            <input className="campo-desconto" inputMode="numeric" value={diasAtraso} onChange={(e) => setDiasAtraso(e.target.value)} />
            dias
          </label>
        </div>
        <label>
          Mensagem de lembrete
          <textarea rows={7} value={msgLembrete} onChange={(e) => setMsgLembrete(e.target.value)} />
        </label>
        <button className="botao mini discreto" onClick={() => setMsgLembrete(MENSAGEM_LEMBRETE_PADRAO)}>
          Voltar ao texto padrão
        </button>
        <label style={{ marginTop: 12 }}>
          Mensagem de atraso
          <textarea rows={7} value={msgAtraso} onChange={(e) => setMsgAtraso(e.target.value)} />
        </label>
        <button className="botao mini discreto" onClick={() => setMsgAtraso(MENSAGEM_ATRASO_PADRAO)}>
          Voltar ao texto padrão
        </button>
        <p className="discreto pequeno">
          O app troca: {MARCADORES.join(' ')} (primeiro nome, lista de parcelas, valor, vencimento, dias de atraso, linha da chave Pix e
          nome da loja). Use *texto* para negrito no WhatsApp.
        </p>
      </div>

      <div className="bloco">
        <h2>Mensagem para clientes sumidas</h2>
        <label>
          Vai no botão do WhatsApp em Relatórios › Clientes › Sumidas
          <textarea rows={5} value={msgSumida} onChange={(e) => setMsgSumida(e.target.value)} />
        </label>
        <button className="botao mini discreto" onClick={() => setMsgSumida(MENSAGEM_SUMIDA_PADRAO)}>
          Voltar ao texto padrão
        </button>
        <p className="discreto pequeno">O app troca: {'{nome}'} (primeiro nome), {'{loja}'} e {'{meses}'} (há quantos meses ela não compra).</p>
      </div>

      {problemas.length > 0 && (
        <ul className="erro lista-problemas">
          {problemas.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {erro && <p className="erro">{erro}</p>}
      {aviso && <p className="status">{aviso}</p>}
      {!sinc.online && <p className="aviso-offline">Sem internet: para salvar os ajustes, conecte-se.</p>}

      <div className="barra-total">
        <div />
        <button className="botao primario grande" disabled={!!problemas.length || salvando || !sinc.online} onClick={() => void salvar()}>
          {salvando ? 'Salvando…' : 'Salvar ajustes'}
        </button>
      </div>
    </section>
  );
}

function BlocoNotificacoes() {
  if (MODO_DEMO)
    return (
      <div className="bloco">
        <h2>Notificação diária</h2>
        <p className="aviso-offline pequeno">
          Indisponível na demonstração: o aviso diário é enviado por uma função agendada no servidor (Supabase Edge Function + Web
          Push). O código está no repositório, em supabase/functions/aviso-diario.
        </p>
      </div>
    );
  return <BlocoNotificacoesServidor />;
}

function BlocoNotificacoesServidor() {
  const [estado, setEstado] = useState<EstadoNotificacao | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [teste, setTeste] = useState<string | null>(null);

  useEffect(() => {
    void estadoNotificacao().then(setEstado);
  }, []);

  async function ativar() {
    setOcupado(true);
    setErro(null);
    try {
      await ativarNotificacoes();
    } catch (e) {
      setErro((e as Error).message);
    }
    setEstado(await estadoNotificacao());
    setOcupado(false);
  }

  async function testar() {
    setOcupado(true);
    setErro(null);
    setTeste(null);
    const { data, error } = await supabase.functions.invoke('aviso-diario', { body: {} });
    setOcupado(false);
    if (error) return setErro(`Teste não enviado: ${error.message}`);
    const r = data as { enviado: number; falhas?: string[] };
    setTeste(r.enviado ? 'Enviado. A notificação chega em alguns segundos.' : `Nenhum aparelho recebeu (${(r.falhas ?? []).join(', ') || 'sem assinatura'}).`);
  }

  async function desativar() {
    setOcupado(true);
    await desativarNotificacoes().catch(() => undefined);
    setEstado(await estadoNotificacao());
    setOcupado(false);
  }

  return (
    <div className="bloco">
      <h2>Notificação diária</h2>
      <p className="discreto pequeno" style={{ marginTop: 0 }}>
        Toda manhã (8h), um aviso com o que vence hoje, quem cobrar, o que entra do cartão amanhã e as contas da semana. Só chega se houver
        alguma coisa.
      </p>
      {estado === 'ligada' && (
        <>
          <p className="status">Ligada neste aparelho.</p>
          <div className="opcoes">
            <button className="botao mini" disabled={ocupado} onClick={() => void testar()}>
              Mandar um teste
            </button>
            <button className="botao mini discreto" disabled={ocupado} onClick={() => void desativar()}>
              Desligar
            </button>
          </div>
          {teste && <p className="discreto pequeno">{teste}</p>}
        </>
      )}
      {estado === 'desligada' && (
        <button className="botao primario" disabled={ocupado} onClick={() => void ativar()}>
          {ocupado ? 'Ativando…' : 'Ativar notificações'}
        </button>
      )}
      {estado === 'instalar' && (
        <div className="aviso-offline">
          <strong>Primeiro, abra o app pelo ícone da Tela de Início.</strong>
          <ol style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            <li>No Safari, toque em Compartilhar (quadrado com seta).</li>
            <li>Escolha "Adicionar à Tela de Início".</li>
            <li>Abra o Mostruário pelo ícone e volte aqui em Ajustes.</li>
          </ol>
          <p style={{ margin: '6px 0 0' }}>Precisa do iOS 16.4 ou mais recente (Ajustes do iPhone &gt; Geral &gt; Sobre).</p>
        </div>
      )}
      {estado === 'sem-suporte' && (
        <p className="aviso-offline">
          Este navegador não recebe notificações.{' '}
          {ehIOS() ? 'Atualize o iPhone para o iOS 16.4 ou mais recente.' : 'Use o iPhone com o app na Tela de Início.'}
        </p>
      )}
      {estado === 'bloqueada' && (
        <p className="aviso-offline">As notificações foram bloqueadas. Libere em Ajustes do iPhone &gt; Notificações &gt; Mostruário.</p>
      )}
      {estado === 'sem-chave' && <p className="aviso-offline">Notificações ainda não configuradas no sistema (falta a chave VAPID no build).</p>}
      {erro && <p className="erro">{erro}</p>}
    </div>
  );
}
