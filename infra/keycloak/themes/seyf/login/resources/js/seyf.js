// Seyf sign-in: hovering the art panel makes both layers of diamonds turn faster, eased in and out.
// Same behaviour as apps/web/src/pages/SignIn.tsx. Web Animations playbackRate only; no styles are written.
(function () {
  var FAST = 4;
  var RAMP_MS = 900;
  function start() {
    var el = document.querySelector('.si-art');
    if (!el || !el.getAnimations || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    var rate = 1;
    var frame = 0;
    function rampTo(target) {
      cancelAnimationFrame(frame);
      var from = rate;
      var t0 = performance.now();
      function step(now) {
        var t = Math.min(1, (now - t0) / RAMP_MS);
        rate = from + (target - from) * (1 - Math.pow(1 - t, 3));
        el.getAnimations({ subtree: true }).forEach(function (a) {
          a.playbackRate = rate; // direct: keeps each ring's position continuous
        });
        if (t < 1) frame = requestAnimationFrame(step);
      }
      frame = requestAnimationFrame(step);
    }
    el.addEventListener('pointerenter', function () {
      rampTo(FAST);
    });
    el.addEventListener('pointerleave', function () {
      rampTo(1);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
