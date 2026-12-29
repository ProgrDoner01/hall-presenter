// This tiny, non-module entry paints before imports or native IPC subscriptions.
// The audience window must remain black while its content is being prepared.
if (new URLSearchParams(location.search).get('hall') !== '1') {
  document.documentElement.dataset.theme = 'dark';
  const boot = document.createElement('div');
  boot.className = 'boot';
  boot.setAttribute('role', 'status');
  boot.setAttribute('aria-live', 'polite');
  const text = document.createElement('p');
  text.textContent = 'Starting Hall Presenter…';
  boot.append(text);
  document.body.append(boot);
}
