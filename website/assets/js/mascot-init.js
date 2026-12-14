import { mountMascot } from '/assets/js/mascot3d.js';

document.querySelectorAll('[data-mascot]').forEach((host) => {
  mountMascot(host, { start: Number(host.dataset.start || 0) });
  host.classList.add('ready');
});
