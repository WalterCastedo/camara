/* Camara - cliente web. Reproduce el HLS y, si eres admin, controla
 * privacidad / grabacion / PTZ via la API. */
(function () {
  'use strict';
  var CAM = window.CAM || {};
  var v = document.getElementById('v');
  var cover = document.getElementById('cover');
  var hold = document.getElementById('hold');
  var hctx = hold.getContext('2d');
  var dot = document.getElementById('dot');
  var badge = document.getElementById('badge');
  if (CAM.admin) document.body.classList.add('is-admin');

  // "Sostener el ultimo cuadro": cuando el video se traba (cambio de modo /
  // reconexion interna), pintamos el ultimo fotograma en un canvas y lo
  // mostramos encima, sin texto. Al volver a reproducir, lo quitamos. Asi nadie
  // (ni los espectadores) ve el "Reconectando".
  function showHold() {
    try {
      var w = v.videoWidth, h = v.videoHeight;
      if (w && h) {
        if (hold.width !== w) hold.width = w;
        if (hold.height !== h) hold.height = h;
        hctx.drawImage(v, 0, 0, w, h);
        hold.classList.add('show');
      }
    } catch (e) {}
  }
  function hideHold() { hold.classList.remove('show'); }

  // ---- Reproduccion HLS ----
  function play() {
    if (window.Hls && window.Hls.isSupported()) {
      var hls = new window.Hls({ liveSyncDurationCount: 2, maxLiveSyncPlaybackRate: 1.5, lowLatencyMode: true, backBufferLength: 6 });
      hls.loadSource(CAM.hls);
      hls.attachMedia(v);
      hls.on(window.Hls.Events.ERROR, function (_e, data) {
        if (!data || !data.fatal) return;
        showHold(); // congela el ultimo cuadro antes de recuperar
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
        } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          setTimeout(function () { hls.loadSource(CAM.hls); hls.startLoad(); }, 800);
        }
      });
    } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = CAM.hls; // Safari / iOS
    }
    v.play().catch(function () {});
  }
  v.addEventListener('playing', function () { cover.classList.add('hide'); hideHold(); });
  v.addEventListener('canplay', function () { hideHold(); });
  // Al trabarse, sostenemos el ultimo cuadro (sin texto) en vez de mostrar "Reconectando".
  v.addEventListener('waiting', function () { showHold(); });
  v.addEventListener('stalled', function () { showHold(); });
  play();

  // ---- Estado (lo ven todos) ----
  function apiGet() {
    return fetch('api/state', { cache: 'no-store' }).then(function (r) { return r.json(); });
  }
  function render(st) {
    var frozen = st.mode === 'freeze' || st.mode === 'fill';
    // El espectador (sin clave) NUNCA debe notar que se congeló: siempre "EN VIVO".
    var showFrozen = frozen && CAM.admin;
    badge.textContent = showFrozen ? 'CONGELADO' : 'EN VIVO';
    badge.classList.toggle('paused', showFrozen);
    dot.className = 'dot ' + (showFrozen ? 'off' : 'live');
    document.getElementById('title').textContent = showFrozen ? 'Cámara (congelada)' : 'Cámara en vivo';
    if (CAM.admin) {
      var pb = document.getElementById('privacyBtn');
      pb.dataset.on = frozen ? '1' : '0';
      pb.querySelector('.lbl').textContent = frozen ? 'Quitar congelado' : 'Congelar cuadro';
      var rb = document.getElementById('recBtn');
      rb.dataset.on = st.recording ? '1' : '0';
      rb.querySelector('.lbl').textContent = st.recording ? 'Detener' : 'Grabar';
    }
  }
  function poll() { apiGet().then(render).catch(function () {}).then(function () { setTimeout(poll, 2500); }); }
  poll();

  if (!CAM.admin) return; // los espectadores solo miran

  // ---- Controles de admin ----
  function post(params) {
    var body = new URLSearchParams(params);
    return fetch('api/state?k=' + encodeURIComponent(CAM.key), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body
    }).then(function (r) { return r.json(); }).then(render);
  }

  // Captura el fotograma actual del <video> y lo manda como imagen congelada.
  function freezeNow() {
    var w = v.videoWidth, h = v.videoHeight;
    if (!w || !h) { // el video aun no carga: que el servidor capture del stream
      fetch('api/freeze?k=' + encodeURIComponent(CAM.key), { method: 'POST' })
        .then(function (r) { return r.json(); }).then(render).catch(function () {});
      return;
    }
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(v, 0, 0, w, h);
    c.toBlob(function (blob) {
      fetch('api/freeze?k=' + encodeURIComponent(CAM.key), {
        method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob
      }).then(function (r) { return r.json(); }).then(render).catch(function () {});
    }, 'image/jpeg', 0.9);
  }

  var privacyBtn = document.getElementById('privacyBtn');
  privacyBtn.addEventListener('click', function () {
    if (privacyBtn.dataset.on === '1') post({ mode: 'live' });
    else freezeNow();
  });

  var recBtn = document.getElementById('recBtn');
  recBtn.addEventListener('click', function () {
    post({ record: recBtn.dataset.on === '1' ? '0' : '1' });
  });

  // PTZ: mantener presionado mueve, soltar detiene.
  var hint = document.getElementById('hint');
  function ptz(code, action) {
    fetch('api/ptz?k=' + encodeURIComponent(CAM.key) + '&code=' + code + '&action=' + action)
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.test) hint.textContent = 'PTZ (prueba): ' + code; })
      .catch(function () {});
  }
  document.querySelectorAll('[data-ptz]').forEach(function (btn) {
    var code = btn.getAttribute('data-ptz');
    var start = function (e) { e.preventDefault(); ptz(code, 'start'); };
    var stop = function () { ptz(code, 'stop'); };
    btn.addEventListener('pointerdown', start);
    btn.addEventListener('pointerup', stop);
    btn.addEventListener('pointerleave', stop);
    btn.addEventListener('pointercancel', stop);
  });
})();
