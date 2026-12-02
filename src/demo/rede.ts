/**
 * Rede na demo: além de ficar offline de verdade (modo avião), dá para
 * "Simular sem internet" pela faixa da demo. O app inteiro lê
 * navigator.onLine e os eventos online/offline, então a simulação muda os dois.
 */
const CHAVE = 'mostruario:offline-simulado';
let simulado = sessionStorage.getItem(CHAVE) === '1';
const ouvintes = new Set<() => void>();
let instalado = false;

export function instalarRede(): void {
  if (instalado) return;
  instalado = true;
  const original = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    get: () => !simulado && (original?.get ? Boolean(original.get.call(navigator)) : true),
  });
}

export function estaOffline(): boolean {
  return !navigator.onLine;
}

export function offlineSimulado(): boolean {
  return simulado;
}

export function simularOffline(ligar: boolean): void {
  simulado = ligar;
  sessionStorage.setItem(CHAVE, ligar ? '1' : '0');
  window.dispatchEvent(new Event(ligar ? 'offline' : 'online'));
  ouvintes.forEach((f) => f());
}

export function ouvirRede(f: () => void): () => void {
  ouvintes.add(f);
  return () => ouvintes.delete(f);
}
