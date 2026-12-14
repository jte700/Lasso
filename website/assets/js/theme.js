/* light or dark follows the system setting, and keeps in step if it changes */
(function () {
  var d = document.documentElement;
  var m = matchMedia('(prefers-color-scheme: light)');
  try { localStorage.removeItem('lasso.theme'); } catch (e) {}
  var apply = function () {
    var t = m.matches ? 'light' : 'dark';
    d.dataset.theme = t;
    var c = document.querySelector('meta[name=theme-color]');
    if (c) c.content = t === 'light' ? '#ffffff' : '#0b0b0a';
  };
  apply();
  m.addEventListener('change', function () {
    apply();
    document.dispatchEvent(new CustomEvent('lasso:theme'));
  });
})();
['pagereveal', 'pageswap'].forEach(function (n) {
  addEventListener(n, function (e) {
    var v = e.viewTransition;
    if (v) {
      v.ready.catch(function () {});
      v.finished.catch(function () {});
    }
  });
});
