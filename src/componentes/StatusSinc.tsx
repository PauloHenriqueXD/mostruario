import { useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { lerEstadoSinc, ouvirSinc, sincronizar } from '../lib/sincronizacao';

export function useEstadoSinc() {
  return useSyncExternalStore(ouvirSinc, lerEstadoSinc);
}

/** Aviso sempre visível: offline, vendas aguardando envio, erro. */
export function StatusSinc() {
  const s = useEstadoSinc();
  let texto: string;
  let classe = 'sinc';
  if (s.comErro > 0) {
    texto = `${s.comErro} envio${s.comErro > 1 ? 's' : ''} com erro`;
    classe += ' sinc-erro';
  } else if (s.pendentes > 0) {
    texto = `${s.pendentes} ${s.pendentes > 1 ? 'envios aguardando' : 'envio aguardando'}${s.online ? '' : ' · sem internet'}`;
    classe += ' sinc-pendente';
  } else if (s.erro) {
    texto = 'Erro ao atualizar';
    classe += ' sinc-erro';
  } else if (!s.online) {
    texto = 'Sem internet';
    classe += ' sinc-offline';
  } else if (s.sincronizando) {
    texto = 'Sincronizando…';
  } else {
    texto = 'Tudo enviado';
    classe += ' sinc-ok';
  }

  if (s.pendentes > 0 || s.comErro > 0)
    return (
      <Link to="/vendas" className={classe} title="Ver vendas">
        <span className="ponto" />
        {s.sincronizando ? 'Enviando…' : texto}
      </Link>
    );
  return (
    <button
      type="button"
      className={classe}
      onClick={() => void sincronizar()}
      title={s.erro ? `${s.erro} (tocar para tentar de novo)` : s.ultimaSinc ? `Última atualização: ${new Date(s.ultimaSinc).toLocaleString('pt-BR')}` : 'Atualizar agora'}
    >
      <span className="ponto" />
      {texto}
    </button>
  );
}
