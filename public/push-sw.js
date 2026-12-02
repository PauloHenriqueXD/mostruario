/* Notificação diária (Web Push). Carregado pelo service worker do app (workbox importScripts). */
self.addEventListener('push', (evento) => {
  let dados = {};
  try {
    dados = evento.data ? evento.data.json() : {};
  } catch {
    dados = { corpo: evento.data ? evento.data.text() : '' };
  }
  const titulo = dados.titulo || 'Mostruário · resumo do dia';
  evento.waitUntil(
    self.registration.showNotification(titulo, {
      body: dados.corpo || '',
      icon: new URL('icone-192.png', self.registration.scope).href,
      badge: new URL('icone-192.png', self.registration.scope).href,
      tag: 'resumo-do-dia',
      data: { url: dados.url || self.registration.scope },
    }),
  );
});

self.addEventListener('notificationclick', (evento) => {
  evento.notification.close();
  const url = new URL((evento.notification.data && evento.notification.data.url) || '.', self.registration.scope).href;
  evento.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((janelas) => {
      for (const j of janelas) {
        if ('focus' in j) {
          j.navigate(url).catch(() => undefined);
          return j.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
