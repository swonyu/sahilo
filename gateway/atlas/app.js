const panel = document.querySelector('#monitor');
panel.innerHTML = window.StreamioMonitor.markup();
window.StreamioMonitor.start();
window.addEventListener('pagehide', window.StreamioMonitor.stop);
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    panel.innerHTML = window.StreamioMonitor.markup();
    window.StreamioMonitor.start();
  }
});
