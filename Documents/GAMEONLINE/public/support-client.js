/* Service client côté joueur : bouton 🎧 (id="goSupport") → fenêtre avec messages + bouton « Appeler » */
(function () {
  var TK = function () { return localStorage.getItem('gameonline_token') || ''; };
  var btn = document.getElementById('goSupport');
  if (!btn) return;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /* ---------- fenêtre ---------- */
  var css = document.createElement('style');
  css.textContent =
    '#spModal{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.72);display:none;align-items:flex-end;justify-content:center}' +
    '#spModal.open{display:flex}' +
    '#spBox{width:100%;max-width:520px;height:86vh;background:#0b0d10;border:1px solid #17803a;border-radius:18px 18px 0 0;display:flex;flex-direction:column;color:#fff;font-family:Arial,sans-serif}' +
    '#spHead{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid #1f2a22;font-weight:700;font-size:17px}' +
    '#spHead button{background:none;border:0;color:#fff;font-size:22px}' +
    '#spCall{display:flex;gap:10px;align-items:center;padding:10px 14px;border-bottom:1px solid #1f2a22}' +
    '#spCallBtn{background:#00ff66;color:#04120a;border:0;border-radius:12px;padding:11px 16px;font-weight:800;font-size:15px}' +
    '#spCallBtn.stop{background:#ff3b3b;color:#fff}' +
    '#spCallTxt{font-size:13px;color:#9fb3a6;flex:1}' +
    '#spList{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}' +
    '.spm{max-width:82%;padding:9px 12px;border-radius:14px;font-size:14px;line-height:1.35;white-space:pre-wrap;word-break:break-word}' +
    '.spm.joueur{align-self:flex-end;background:#00c853;color:#04120a;border-bottom-right-radius:4px}' +
    '.spm.admin{align-self:flex-start;background:#1c2420;border:1px solid #2a3a30;border-bottom-left-radius:4px}' +
    '.spm small{display:block;font-size:10px;opacity:.65;margin-top:3px}' +
    '#spForm{display:flex;gap:8px;padding:10px;border-top:1px solid #1f2a22}' +
    '#spInput{flex:1;background:#000;border:1px solid #17803a;border-radius:12px;color:#fff;padding:11px;font-size:15px}' +
    '#spSend{background:#00ff66;color:#04120a;border:0;border-radius:12px;padding:0 16px;font-weight:800}' +
    '#spVide{color:#7d8f83;text-align:center;margin-top:30px;font-size:14px}' +
    '#goSupportBadge{position:absolute;top:-2px;right:-2px;min-width:17px;height:17px;border-radius:9px;background:#ff3b3b;color:#fff;font-size:11px;font-weight:700;display:none;align-items:center;justify-content:center;padding:0 4px}';
  document.head.appendChild(css);
  var modal = document.createElement('div');
  modal.id = 'spModal';
  modal.innerHTML =
    '<div id="spBox"><div id="spHead"><span>🎧 Service client</span><button type="button" id="spX" aria-label="Fermer">✕</button></div>' +
    '<div id="spCall"><button type="button" id="spCallBtn">📞 Appeler</button><span id="spCallTxt">Appelle-nous en vocal ou écris-nous ci-dessous.</span></div>' +
    '<div id="spList"><div id="spVide">Chargement…</div></div>' +
    '<form id="spForm"><input id="spInput" type="text" maxlength="1000" placeholder="Écrivez votre message…" autocomplete="off"><button id="spSend" type="submit">Envoyer</button></form></div>' +
    '<audio id="spAudio" autoplay playsinline></audio>';
  document.body.appendChild(modal);
  var $ = function (id) { return document.getElementById(id); };
  var badge = document.createElement('span'); badge.id = 'goSupportBadge'; btn.style.position = btn.style.position || 'relative'; btn.appendChild(badge);

  /* ---------- messages ---------- */
  var items = [];
  function heure(d) { return new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kinshasa' }); }
  function dessiner() {
    var l = $('spList');
    l.innerHTML = items.length ? items.map(function (m) {
      return '<div class="spm ' + (m.de === 'admin' ? 'admin' : 'joueur') + '">' + esc(m.texte) + '<small>' + (m.de === 'admin' ? 'Service client · ' : '') + esc(heure(m.createdAt)) + '</small></div>';
    }).join('') : '<div id="spVide">Aucun message pour le moment.<br>Écrivez-nous, nous te répondons ici.</div>';
    l.scrollTop = l.scrollHeight;
  }
  async function charger() {
    try { var r = await fetch('/api/support/messages?token=' + encodeURIComponent(TK()), { cache: 'no-store' }); var d = await r.json(); if (d.success) { items = d.items; dessiner(); majBadge(0); } else $('spList').innerHTML = '<div id="spVide">' + esc(d.error || 'Connectez-vous d’abord.') + '</div>'; }
    catch (e) { $('spList').innerHTML = '<div id="spVide">Connexion impossible.</div>'; }
  }
  function majBadge(n) { badge.textContent = n > 9 ? '9+' : n; badge.style.display = n > 0 ? 'flex' : 'none'; }
  async function nonLus() {
    if (!TK() || modal.classList.contains('open')) return;
    try { var r = await fetch('/api/support/unread?token=' + encodeURIComponent(TK()), { cache: 'no-store' }); var d = await r.json(); majBadge(d.count || 0); } catch (e) {}
  }
  $('spForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var t = $('spInput').value.trim(); if (!t) return;
    $('spInput').value = '';
    items.push({ de: 'joueur', texte: t, createdAt: new Date().toISOString() }); dessiner();
    try {
      var r = await fetch('/api/support/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TK(), text: t }) });
      var d = await r.json(); if (!d.success) { items.push({ de: 'admin', texte: '⚠️ ' + (d.error || 'Message non envoyé.'), createdAt: new Date().toISOString() }); dessiner(); }
    } catch (err) { items.push({ de: 'admin', texte: '⚠️ Message non envoyé, vérifiez votre connexion.', createdAt: new Date().toISOString() }); dessiner(); }
  });

  /* ---------- appel vocal ---------- */
  var sock = null, pc = null, flux = null, enAppel = false;
  function txt(t) { $('spCallTxt').textContent = t; }
  function bouton(appel) { enAppel = appel; var b = $('spCallBtn'); b.textContent = appel ? '⏹ Raccrocher' : '📞 Appeler'; b.className = appel ? 'stop' : ''; }
  function arreter() {
    if (pc) { try { pc.close(); } catch (e) {} pc = null; }
    if (flux) { flux.getTracks().forEach(function (t) { t.stop(); }); flux = null; }
    $('spAudio').srcObject = null; bouton(false);
  }
  function socket() {
    if (sock) return sock;
    if (typeof io === 'undefined') return null;
    sock = io();
    sock.on('connect', function () { sock.emit('support:hello', { token: TK() }); });
    sock.on('support:reponse', function (m) { /* nouveau message du service client */
      if (modal.classList.contains('open')) { items.push({ de: 'admin', texte: m.texte, createdAt: m.createdAt }); dessiner(); }
      else nonLus();
    });
    sock.on('support:sonne', function () { txt('📞 Ça sonne… le service client va répondre.'); });
    sock.on('support:decroche', async function () {
      txt('Connexion de la voix…');
      try {
        var ice = await (await fetch('/api/support/ice')).json();
        pc = new RTCPeerConnection({ iceServers: ice.iceServers });
        flux.getTracks().forEach(function (t) { pc.addTrack(t, flux); });
        pc.ontrack = function (ev) { $('spAudio').srcObject = ev.streams[0]; var p = $('spAudio').play(); if (p && p.catch) p.catch(function () {}); };
        pc.onicecandidate = function (ev) { if (ev.candidate) sock.emit('support:signal', { data: { candidate: ev.candidate } }); };
        pc.onconnectionstatechange = function () {
          if (!pc) return;
          if (pc.connectionState === 'connected') txt('🟢 En ligne avec le service client');
          if (pc.connectionState === 'failed') { txt('La voix n’a pas pu passer sur votre connexion. Écrivez-nous un message.'); sock.emit('support:raccrocher'); arreter(); }
        };
        var offre = await pc.createOffer(); await pc.setLocalDescription(offre);
        sock.emit('support:signal', { data: { sdp: pc.localDescription } });
      } catch (e) { txt('Erreur de connexion vocale.'); sock.emit('support:raccrocher'); arreter(); }
    });
    sock.on('support:signal', async function (m) {
      if (!pc || !m || !m.data) return;
      try {
        if (m.data.sdp) await pc.setRemoteDescription(m.data.sdp);
        if (m.data.candidate) await pc.addIceCandidate(m.data.candidate);
      } catch (e) {}
    });
    sock.on('support:fin', function (m) { arreter(); txt((m && m.raison) || 'Appel terminé.'); });
    return sock;
  }
  $('spCallBtn').addEventListener('click', async function () {
    if (enAppel) { if (sock) sock.emit('support:raccrocher'); arreter(); txt('Appel terminé.'); return; }
    if (!TK()) { txt('Connectez-vous d’abord.'); return; }
    if (!navigator.mediaDevices || !window.RTCPeerConnection) { txt('Votre navigateur ne permet pas les appels vocaux. Écrivez-nous un message.'); return; }
    var s = socket(); if (!s) { txt('Service indisponible pour le moment.'); return; }
    try { flux = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { txt('Autorise le micro pour pouvoir appeler.'); return; }
    bouton(true); txt('Appel en cours…');
    if (!s.connected) s.once('connect', function () { s.emit('support:appeler'); }); else s.emit('support:appeler');
  });

  /* ---------- ouverture / fermeture ---------- */
  btn.addEventListener('click', function () {
    modal.classList.add('open'); $('spList').innerHTML = '<div id="spVide">Chargement…</div>'; charger(); socket();
  });
  $('spX').addEventListener('click', function () { modal.classList.remove('open'); });
  modal.addEventListener('click', function (e) { if (e.target === modal) modal.classList.remove('open'); });

  /* pastille « nouveau message » même fenêtre fermée */
  function chargerSocketIo(cb) {
    if (typeof io !== 'undefined') return cb();
    var s = document.createElement('script'); s.src = '/socket.io/socket.io.js'; s.onload = cb; document.head.appendChild(s);
  }
  chargerSocketIo(function () { socket(); });
  nonLus(); setInterval(nonLus, 30000);
})();
