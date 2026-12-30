// No IPC or external assets: only the native monitor's numeric label.
const n = new URLSearchParams(location.search).get('number') || '';
document.getElementById('number').textContent = /^\d+$/.test(n) ? n : '?';
