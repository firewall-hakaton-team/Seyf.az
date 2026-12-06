/* Seyf mobile design: theme switch, account popover, "More" dock sheet, tabs, and the website's entrance animation. */
(function () {
  var KEY = 'seyf-theme', root = document.documentElement;
  try { root.dataset.theme = localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch (e) {}
  var reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function tween(el, from, to, delay, dur) {
    if (!el.animate) return;
    el.animate([from, to], { duration: dur * 1000, delay: delay * 1000, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'backwards' });
  }
  function intro() {
    if (reduced) return;
    var app = document.querySelector('.app');
    if (app) tween(app, { clipPath: 'inset(0% 0% 100% 0%)' }, { clipPath: 'inset(0% 0% 0% 0%)' }, 0, 0.35);
    document.querySelectorAll('.nav-crumbs, .navbar-right > *').forEach(function (el, i) { tween(el, { opacity: 0, filter: 'blur(8px)' }, { opacity: 1, filter: 'blur(0px)' }, 0.1 + i * 0.04, 0.4); });
    document.querySelectorAll('.sidenav-brand, .nav-item, .dock-more').forEach(function (el, i) { tween(el, { opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }, 0.2 + i * 0.05, 0.4); });
    var c = document.querySelector('.content');
    if (c) Array.prototype.forEach.call(c.querySelectorAll(':scope > * > *, :scope > *'), function (el, i) { if (i < 14) tween(el, { opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'translateY(0)' }, 0.15 + i * 0.05, 0.45); });
  }
  document.addEventListener('DOMContentLoaded', function () {
    var sw = document.querySelector('[role="switch"]');
    if (sw) sw.setAttribute('aria-checked', root.dataset.theme === 'dark');
    intro();
    document.addEventListener('click', function (e) {
      var t = e.target.closest('[role="switch"]');
      if (t) {
        var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        root.dataset.theme = next; t.setAttribute('aria-checked', next === 'dark');
        try { localStorage.setItem(KEY, next); } catch (err) {}
        return;
      }
      var sheet = document.querySelector('.dock-sheet'), more = e.target.closest('.dock-more');
      if (more && sheet) {
        var open = sheet.hasAttribute('data-open');
        if (open) sheet.removeAttribute('data-open'); else sheet.setAttribute('data-open', '');
        more.setAttribute('aria-expanded', String(!open)); return;
      }
      if (sheet && !e.target.closest('[data-dock]')) sheet.removeAttribute('data-open');
      var tab = e.target.closest('.tabs [role="tab"]');
      if (tab) tab.parentNode.querySelectorAll('[role="tab"]').forEach(function (b) { b.setAttribute('aria-selected', String(b === tab)); });
      var me = e.target.closest('.nt-me'), pop = document.querySelector('.nt-pop');
      if (me && pop) { pop.hidden = !pop.hidden; me.setAttribute('aria-expanded', String(!pop.hidden)); return; }
      if (pop && !e.target.closest('.nt-pop')) { pop.hidden = true; }
    });
  });
})();
