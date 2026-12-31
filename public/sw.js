// Network only. Never persist private project data or queue a write for replay.
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request).catch(() =>
    new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Swarm HQ offline</title><body><main><h1>Swarm HQ is offline</h1>
      <p>Reconnect to your workspace to see current assignments and decisions.</p>
      <a href="">Try again</a></main></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })));
});
