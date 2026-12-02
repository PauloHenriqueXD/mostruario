/**
 * Notificação diária no iPhone (Web Push com chave VAPID).
 *
 * Funciona no iPhone com iOS 16.4 ou mais recente e só com o app aberto pelo
 * ícone da Tela de Início. A assinatura do aparelho fica na tabela
 * `push_assinaturas`; a Edge Function `aviso-diario` manda o resumo de manhã.
 */
import { supabase } from './supabase';

const CHAVE_PUBLICA = import.meta.env.VITE_VAPID_PUBLIC_KEY;

export type EstadoNotificacao =
  | 'sem-suporte' // navegador sem Web Push
  | 'instalar' // iPhone fora da Tela de Início
  | 'sem-chave' // build sem VITE_VAPID_PUBLIC_KEY
  | 'bloqueada' // a pessoa negou a permissão
  | 'desligada'
  | 'ligada';

export function ehIOS(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function abertoPelaTelaDeInicio(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}

function base64ParaBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function registro(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

export async function estadoNotificacao(): Promise<EstadoNotificacao> {
  if (ehIOS() && !abertoPelaTelaDeInicio()) return 'instalar';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'sem-suporte';
  if (!CHAVE_PUBLICA) return 'sem-chave';
  if (Notification.permission === 'denied') return 'bloqueada';
  const reg = await registro();
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'ligada' : 'desligada';
}

async function salvarAssinatura(sub: PushSubscription) {
  const j = sub.toJSON();
  const { data } = await supabase.auth.getUser();
  const { error } = await supabase.from('push_assinaturas').upsert(
    {
      endpoint: sub.endpoint,
      p256dh: j.keys?.p256dh,
      auth: j.keys?.auth,
      user_id: data.user?.id,
      aparelho: navigator.userAgent.slice(0, 200),
      ativo: true,
    },
    { onConflict: 'endpoint' },
  );
  if (error) throw error;
}

/** Pede a permissão e assina. Tem de ser chamada direto do toque no botão (exigência do iPhone). */
export async function ativarNotificacoes(): Promise<void> {
  if (!CHAVE_PUBLICA) throw new Error('A chave VAPID pública não está no build (VITE_VAPID_PUBLIC_KEY).');
  const permissao = await Notification.requestPermission();
  if (permissao !== 'granted') throw new Error('Permissão negada. Libere em Ajustes do iPhone > Notificações > Mostruário.');
  const reg = (await registro()) ?? (await navigator.serviceWorker.ready);
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64ParaBytes(CHAVE_PUBLICA) }));
  await salvarAssinatura(sub);
}

export async function desativarNotificacoes(): Promise<void> {
  const reg = await registro();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await supabase.from('push_assinaturas').update({ ativo: false }).eq('endpoint', sub.endpoint);
  await sub.unsubscribe();
}

/** Mantém a assinatura atualizada no servidor (o iPhone pode trocar o endpoint). */
export async function renovarAssinatura(): Promise<void> {
  try {
    if (!CHAVE_PUBLICA || !('Notification' in window) || Notification.permission !== 'granted') return;
    const sub = await (await registro())?.pushManager.getSubscription();
    if (sub && navigator.onLine) await salvarAssinatura(sub);
  } catch {
    /* tenta de novo na próxima abertura */
  }
}
