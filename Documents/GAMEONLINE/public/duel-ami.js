/* Duel entre amis : invitations et terrain, actifs sur toutes les pages */
(function () {
  if (window.__duel || window.top !== window) return; window.__duel = 1;
  const tk = () => { try { return localStorage.getItem('gameonline_token'); } catch (e) { return null; } };
  const JEUX = { dame: 'Dames', morpion: 'Morpion', echecs: 'Échecs', puissance4: 'Puissance 4', billard: 'Billard' };
  const PIECES = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
  let cache = null, sock, d, sel = null, fin = 0, ferme, dernierCoup = [], avantPlateau = null, avantId = null, attente = false;
  const h = (t) => String(t ?? '').replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  const box = document.createElement('div');
  const css = document.createElement('style');
  css.textContent = `#duelBox{position:fixed;inset:0;z-index:100000;background:#000e;color:#fff;overflow:auto;display:none;text-align:center;padding:24px 8px;font-family:sans-serif}
#duelBox.plein{overflow-y:auto}
#duelBox.mini{inset:auto 8px 8px 8px;padding:8px;border:1px solid #0f6;border-radius:12px}
#duelBox button,#duelForm button{background:#0f6;color:#000;border:0;border-radius:10px;padding:12px 18px;margin:6px;font-weight:700}
#duelGrid{display:grid;gap:1px;width:min(96vw,460px,65vh);margin:12px auto}
#duelGrid i{aspect-ratio:1;display:flex;align-items:center;justify-content:center;font-style:normal;font-size:min(8vw,34px);line-height:1}
#duelForm{max-width:360px;margin:auto;padding:12px}
#duelForm input,#duelForm select{width:100%;box-sizing:border-box;padding:13px;margin:5px 0;border-radius:10px;border:1px solid #0f6;background:#000;color:#fff;font-size:15px}
#duelList{max-width:480px;margin:auto;padding:0 8px 90px}
.dl-row{display:flex;align-items:center;gap:10px;background:#111827;border:1px solid #1f2937;border-radius:12px;padding:9px 10px;margin:7px 0;color:#fff}
.dl-rk{width:24px;text-align:center;color:#888;font-size:12px;font-weight:700}
.dl-ph{width:46px;height:46px;border-radius:50%;object-fit:cover;background:#1e293b;flex:none;display:flex;align-items:center;justify-content:center;font-weight:700;color:#0f6;overflow:hidden}
.dl-in{flex:1;min-width:0;text-align:left}.dl-in b{display:block;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dl-in span{color:#facc15;font-size:13px;font-weight:700}
.dl-row button{background:#0f6;color:#000;border:0;border-radius:10px;padding:10px 14px;font-weight:700;flex:none}
#duelAsk{position:fixed;inset:0;z-index:99999;background:#000c;display:none;align-items:center;justify-content:center;padding:16px;font-family:sans-serif}
#duelAsk>div{background:#0b1220;border:1px solid #0f6;border-radius:16px;padding:18px;width:min(100%,340px);color:#fff;text-align:center}
#duelAsk select,#duelAsk input{width:100%;box-sizing:border-box;padding:13px;margin:6px 0;border-radius:10px;border:1px solid #0f6;background:#000;color:#fff;font-size:15px}
#duelAsk button{background:#0f6;color:#000;border:0;border-radius:10px;padding:12px 18px;margin:6px 4px 0;font-weight:700}
#duelAsk button.non{background:#374151;color:#fff}
/* ===== Style GameOnline du terrain de duel ===== */
#duelBox{background:radial-gradient(130% 55% at 50% 0%,#0a3a1c 0%,#041a0c 40%,#010503 100%);padding:12px 10px 34px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
#duelBox.mini{background:linear-gradient(135deg,rgba(16,52,28,.98),rgba(3,10,6,.99));border:1.5px solid #19e060;border-radius:18px;padding:12px;box-shadow:0 0 22px rgba(0,255,102,.35)}
#duelBox button{background:linear-gradient(180deg,#19d65d,#079a3b);color:#fff;border-radius:16px;box-shadow:0 0 14px rgba(0,255,102,.45);font-weight:800}
#duelBox button.dx-no{background:linear-gradient(180deg,#3a4350,#222a34);box-shadow:none;color:#e5e7eb}
.dx{max-width:520px;margin:auto}
.dx-top{display:flex;align-items:center;gap:10px;text-align:left;padding:4px 2px 8px}
.dx-k{width:40px;height:40px;border-radius:12px;background:linear-gradient(180deg,#ffe14d,#ffb800);color:#111;font-weight:900;font-size:25px;display:flex;align-items:center;justify-content:center;box-shadow:0 0 14px rgba(255,200,0,.6);flex:none}
.dx-brand{font-weight:900;font-size:17px;letter-spacing:.5px}.dx-brand b{color:#2dff7a}
.dx-sub{font-size:12px;font-style:italic;border-bottom:2px solid #00ff66;display:inline-block;padding-bottom:1px}
.dx-mise{margin-left:auto;padding:8px 12px;border-radius:16px;border:1.5px solid #c9a21a;background:linear-gradient(145deg,rgba(40,50,16,.95),rgba(5,12,6,.95));color:#ffd21a;font-weight:900;font-size:14px;white-space:nowrap}
.dx-vs{display:flex;align-items:center;justify-content:center;gap:8px;margin:4px 0}
.dx-pl{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 6px;border-radius:16px;background:linear-gradient(135deg,rgba(16,52,28,.96),rgba(3,10,6,.98) 60%);border:1.5px solid #13803a}
.dx-pl.actif{border-color:#2dff7a;box-shadow:0 0 16px rgba(0,255,102,.5)}
.dx-av{width:44px;height:44px;border-radius:50%;background:#0e2a18;border:2px solid #19e060;display:flex;align-items:center;justify-content:center;font-weight:900;color:#2dff7a;font-size:15px}
.dx-nom{font-weight:800;font-size:13px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dx-moi{font-size:10px;font-weight:900;background:#2dff7a;color:#04120a;border-radius:8px;padding:1px 7px}
.dx-pt{width:12px;height:12px;border-radius:50%;border:1.5px solid #fff;display:inline-block;vertical-align:middle}
.dx-x{font-weight:900;color:#ffd21a;font-size:18px}
.dx-chrono{display:inline-block;margin-left:8px;padding:2px 10px;border-radius:12px;background:#04120a;border:1px solid #1c7a3a;font-size:13px}
.dx-nul{margin:6px auto;padding:8px 12px;max-width:470px;border-radius:14px;background:#2b2308;border:1.5px solid #c9a21a;color:#ffe27a;font-weight:800;font-size:13.5px}
.dx-msg{min-height:1em;color:#ffb4b4;font-size:13px;margin:4px 0}
.dx-card{max-width:390px;margin:18px auto;padding:24px 18px;border-radius:24px;background:linear-gradient(135deg,rgba(16,52,28,.98),rgba(3,10,6,.99) 60%);border:2px solid #13803a;box-shadow:0 0 28px rgba(0,255,102,.3)}
.dx-card.gold{border-color:#ffd21a;box-shadow:0 0 34px rgba(255,210,26,.55)}.dx-card.gold h2{color:#ffd21a}
.dx-big{font-size:58px;line-height:1.1}.dx-card h2{margin:6px 0;font-size:25px}.dx-card p{color:#d9e0e9;font-size:14.5px;line-height:1.5;margin:8px 0}
.dx-sceau{display:inline-block;margin:6px 0;padding:6px 12px;border-radius:12px;background:#0b1a11;border:1px solid #1c7a3a;color:#9fe7b6;font-size:12.5px;font-weight:700}
.dx-mini b{color:#2dff7a}
#duelBox.mini{inset:8px 8px auto auto;width:max-content;max-width:min(240px,60vw);padding:8px 34px 8px 10px;font-size:12px;overflow:visible}
#duelBox.mini button{padding:5px 10px;margin:4px 0 0;font-size:12px}
#duelBox.mini button.dx-fermer{position:absolute;right:4px;top:4px;width:26px;height:26px;padding:0;margin:0;border-radius:50%;background:#374151;box-shadow:none}`;
  box.id = 'duelBox';

  const send = (ev, q) => sock.emit(ev, Object.assign({ token: tk(), id: d && d.id }, q));
  const chrono = () => { const s = Math.max(0, Math.round((fin - Date.now()) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const btn = (a, t) => `<button data-a="${a}"${a === 'non' || a === 'quit' ? ' class="dx-no"' : ''}>${t}</button>`;
  const COUL = { billard: ['a', 'b'], dame: ['red', 'blue'], morpion: ['X', 'O'], puissance4: ['red', 'yellow'], echecs: ['white', 'black'] };
  const POINT = { a: '#ffd21a', b: '#1e88e5', red: '#e32636', blue: '#1f6be0', yellow: '#ffd21a', white: '#f4f4f4', black: '#161616', X: '#ff4d6d', O: '#ffd21a' };
  const ini = nom => h(String(nom || '?').split(' ').map(x => x[0] || '').join('').slice(0, 2).toUpperCase());
  /* le dessin des plateaux vit dans /plateau-go.js (chargé à la demande) ; en attendant on garde l'ancien dessin */
  function plateauPret() {
    if (window.GOPlateau) return true;
    if (!window.__gpCharge) { window.__gpCharge = 1; const s = document.createElement('script'); s.src = '/plateau-go.js'; s.onload = () => { if (d) draw(); }; document.head.appendChild(s); }
    return false;
  }

  function cellules() {
    if (d.game === 'billard') {
      if (!window.GOBillard) { const s = document.createElement('script'); s.src = '/billard-moteur.js'; s.onload = () => { if (d) draw(); }; document.head.appendChild(s); }
      return `<div>Vous ${d.score[d.side]} – ${d.score[d.side === 'a' ? 'b' : 'a']} adversaire</div><canvas id="duelBillard" width="360" height="640"></canvas>`;
    }
    const b = d.board, dest = d.moves.filter(m => d.game === 'dame' || d.game === 'echecs' ? m[0] === sel : true);
    if (plateauPret()) return window.GOPlateau.grille(d.game, b, { sel: sel, dest: (d.game === 'dame' || d.game === 'echecs') && sel !== null ? dest.map(m => m[1]) : [], last: dernierCoup });
    const n = { dame: 10, echecs: 8, morpion: 3, puissance4: 7 }[d.game];
    let out = (d.game === 'puissance4' ? b.flat() : b).map((v, i) => {
      const k = d.game === 'puissance4' ? i % 7 : i;
      let bg = '#1e293b', txt = '', col = '#fff';
      if (d.game === 'dame' || d.game === 'echecs') {
        bg = (Math.floor(i / n) + i) % 2 ? '#8b5a2b' : '#e8d3a8';
        if (sel === i) bg = '#facc15'; else if (dest.some(m => m[1] === i)) bg = '#22c55e';
        if (v) {
          if (d.game === 'dame') { txt = v > 2 ? '♛' : '●'; col = v % 2 ? '#dc2626' : '#1d4ed8'; }
          else { txt = PIECES[v.toLowerCase()] + '\uFE0E'; col = v === v.toUpperCase() ? '#fff' : '#000'; }
        }
      } else if (v) { txt = d.game === 'morpion' ? v : '●'; col = v === 'red' || v === 'X' ? '#ef4444' : '#facc15'; }
      return `<i data-c="${k}" style="background:${bg};color:${col};text-shadow:0 0 2px #888">${txt}</i>`;
    }).join('');
    return `<div id="duelGrid" style="grid-template-columns:repeat(${n},1fr)">${out}</div>`;
  }
  function entete(moi) {
    const c = COUL[d.game], mienne = d.side, autre = c[0] === mienne ? c[1] : c[0], actif = d.status === 'play' ? (d.tour ? moi : 1 - moi) : -1;
    const carte = (i, coul) => `<div class="dx-pl${actif === i ? ' actif' : ''}"><div class="dx-av" style="position:relative;overflow:hidden">${ini(d.noms[i])}<img src="/api/duel/photo/${encodeURIComponent(d.ids[i])}?token=${encodeURIComponent(tk())}" alt="" onerror="this.remove()" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></div><div class="dx-nom">${h(d.noms[i])}</div><div style="color:#ffd21a;font-size:12px">${d.soldes[i] == null ? '' : pts(d.soldes[i]) + ' pts'}</div><div><span class="dx-pt" style="background:${POINT[coul]}"></span>${i === moi ? ' <span class="dx-moi">VOUS</span>' : ''}</div></div>`;
    return `<div class="dx-top"><span class="dx-k">K</span><div><div class="dx-brand">GAME<b>ONLINE</b></div><div class="dx-sub">Duel · ${JEUX[d.game]} · Manche ${(d.nuls || 0) + 1}</div></div><div class="dx-mise">🪙 ${pts(d.mise)} pts</div></div>`
      + `<div class="dx-vs">${carte(moi, mienne)}<span class="dx-x">VS</span>${carte(1 - moi, autre)}</div>`;
  }
  function draw() {
    /* le billard se joue sur sa propre page */
    if (d && d.game === 'billard' && d.status === 'play' && window.top === window && location.pathname !== '/billard-duel.html') { location.href = '/billard-duel.html'; return; }
    if (!d) { box.style.display = 'none'; return; }
    const moi = d.me, adv = h(d.noms[1 - moi]);
    let html = '', mini = false;
    if (d.status === 'invite') {
      mini = moi === 0;
      html = moi ? `<div class="dx"><div class="dx-top"><span class="dx-k">K</span><div><div class="dx-brand">GAME<b>ONLINE</b></div><div class="dx-sub">Invitation à un duel</div></div></div><div class="dx-card"><div class="dx-big">⚔️</div><h2>${JEUX[d.game]}</h2><p><b>${adv}</b> vous invite à un duel pour <b>${pts(d.mise)} pts</b>. Ces points seront retirés si vous validez.</p>${btn('oui', 'Valider')}${btn('non', 'Refuser')}</div></div>`
        : `<div class="dx-mini">Invitation envoyée à <b>${adv}</b>… ${btn('non', 'Annuler')}</div>`;
    } else if (d.status === 'prep') { mini = true; html = `<div class="dx-mini">${JEUX[d.game]} contre <b>${adv}</b> : début dans <b id="duelT">${chrono()}</b></div>`; }
    else if (d.status === 'play') {
      const nuls = d.nuls ? `<div class="dx-nul">🔁 Match nul rejoué automatiquement : partie n°${d.nuls + 1}</div>` : '';
      const tour = `<div class="gp-turn${d.tour ? ' me' : ''}">${d.tour ? '🟢 À vous de jouer' : '⏳ Tour de l’adversaire'}<span class="dx-chrono">⏱ <span id="duelT">${chrono()}</span></span></div>`;
      html = `<div class="dx">${entete(moi)}${nuls}${tour}${cellules()}<div class="dx-msg">${h(d.msg)}</div>${btn('quit', 'Abandonner')}<div style="color:#7fa58c;font-size:11.5px;margin-top:8px">🛡️ Chaque coup est contrôlé par le serveur · un seul coup par tour</div></div>`;
    } else {
      const gagne = d.status === 'done' && d.winner === moi;
      const grand = d.status !== 'done' ? '✉️' : gagne ? '🏆' : '🏁';
      const titre = d.status !== 'done' ? 'Duel annulé' : gagne ? `Gagné ! +${pts(2 * d.mise)} pts` : 'Perdu';
      html = `<div class="dx">${d.status === 'done' ? entete(moi) : ''}<div class="dx-card${gagne ? ' gold' : ''}"><div class="dx-big">${grand}</div><h2>${titre}</h2>${d.status === 'done' ? '<div class="dx-sceau">🔒 Résultat enregistré par le serveur</div>' : ''}<p>${h(d.msg)}</p>${btn('fermer', 'Fermer')}</div>${d.board ? cellules() : ''}</div>`;
    }
    if (mini) html += '<button data-a="cacher" class="dx-fermer" aria-label="Fermer">✕</button>';
    box.className = mini ? 'mini' : ''; box.classList.toggle('plein', d.game === 'billard' && d.status === 'play'); box.innerHTML = html; box.style.display = mini && cache === d.id + d.status ? 'none' : 'block';
    const tapis = box.querySelector('#duelBillard');
    if (tapis && window.GOBillard) {
      const cle = JSON.stringify(d.coup), neufCoup = d.coup && cle !== window.__coupVu; window.__coupVu = cle;
      window.GOBillard.monter(tapis, d.board, d.tour, (a, f) => send('duel:move', { move: [a, f] }), neufCoup ? [d.coup] : []);
    }
  }
  box.onclick = e => {
    const cel = e.target.closest && e.target.closest('[data-c]'), a = e.target.dataset.a, c = cel ? cel.dataset.c : e.target.dataset.c;
    if (a === 'cacher') { cache = d.id + d.status; box.style.display = 'none'; return; }
    if (a === 'oui' || a === 'non') send('duel:answer', { ok: a === 'oui' });
    if (a === 'quit') { if (e.target.dataset.sur) send('duel:quit'); else { e.target.dataset.sur = 1; e.target.textContent = 'Confirmer : perdre la mise'; } }
    if (a === 'fermer') { d = null; draw(); }
    if (c === undefined || !d || d.status !== 'play' || !d.tour || attente) return;
    const i = Number(c);
    const jouer = mv => { attente = true; setTimeout(() => { attente = false; }, 4000); send('duel:move', { move: mv }); };
    if (d.game === 'morpion' || d.game === 'puissance4') return jouer([i]);
    if (d.moves.some(m => m[0] === sel && m[1] === i)) { jouer([sel, i]); sel = null; }
    else { sel = d.moves.some(m => m[0] === i) ? i : null; draw(); }
  };


  /* ---- Liste des amis (onglet Amis de tableau.html) : classée du plus de points au moins ---- */
  let cible = null, rafraichir;
  const pts = n => Number(n || 0).toLocaleString('fr-FR');
  async function chargerAmis() {
    const z = document.getElementById('duelList'); if (!z) return;
    try {
      const r = await (await fetch('/api/duel/joueurs?token=' + encodeURIComponent(tk() || ''), { cache: 'no-store' })).json();
      if (!r.success) { z.textContent = r.error || 'Impossible de charger la liste.'; return; }
      amis = r.joueurs;
      z.innerHTML = amis.length ? amis.map((j, i) => {
        const ini = h((j.prenom[0] || '') + (j.nom[0] || '')).toUpperCase();
        const ph = j.photo ? `<img class="dl-ph" alt="" src="/api/duel/photo/${encodeURIComponent(j.id)}?token=${encodeURIComponent(tk())}" onerror="this.outerHTML='<div class=&quot;dl-ph&quot;>${ini}</div>'">` : `<div class="dl-ph">${ini}</div>`;
        return `<div class="dl-row"><div class="dl-rk">${i + 1}</div>${ph}<div class="dl-in"><b>${h(j.prenom)} ${h(j.nom)}</b><span>${pts(j.points)} pts</span></div><button data-demande="${h(j.id)}">Demande</button></div>`;
      }).join('') : 'Aucun autre joueur pour le moment.';
    } catch (e) { z.textContent = 'Connexion impossible, réessayez.'; }
  }
  let amis = [];
  const ask = document.createElement('div'); ask.id = 'duelAsk';
  ask.innerHTML = `<div><h3 id="duelAskNom" style="margin:0 0 4px"></h3><small id="duelAskPts" style="color:#facc15"></small>
    <select id="duelAskJeu">${Object.entries(JEUX).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
    <input id="duelAskMise" type="number" min="1" step="1" inputmode="numeric" placeholder="Points à miser">
    <p style="font-size:12px;color:#9ca3af;margin:4px 0">Terrain : 500 pts, payés par celui qui invite. Le jeu démarre 2 min après son acceptation.</p>
    <p id="duelMsg" style="color:#f87171;min-height:1em;margin:4px 0"></p>
    <button id="duelAskOk">Demande</button><button class="non" id="duelAskNon">Annuler</button></div>`;
  function ouvrirDemande(id) {
    cible = amis.find(j => j.id === id); if (!cible) return;
    document.getElementById('duelAskNom').textContent = cible.prenom + ' ' + cible.nom;
    document.getElementById('duelAskPts').textContent = pts(cible.points) + ' pts';
    document.getElementById('duelMsg').textContent = ''; ask.style.display = 'flex';
  }
  ask.onclick = e => {
    if (e.target === ask || e.target.id === 'duelAskNon') ask.style.display = 'none';
    if (e.target.id !== 'duelAskOk' || !cible) return;
    const mise = Number(document.getElementById('duelAskMise').value);
    if (!Number.isInteger(mise) || mise < 1) { document.getElementById('duelMsg').textContent = 'Entrez une mise valide.'; return; }
    d = null; send('duel:invite', { game: document.getElementById('duelAskJeu').value, mise, cible: cible.id });
  };
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-demande]'); if (b) return ouvrirDemande(b.dataset.demande);
    const n = e.target.closest && e.target.closest('.nav-item');
    if (n && /showTab\(\s*'ami'/.test(n.getAttribute('onclick') || '')) {
      chargerAmis(); clearInterval(rafraichir);
      rafraichir = setInterval(() => { const t = document.getElementById('tab-ami'); if (t && t.classList.contains('active') && ask.style.display !== 'flex') chargerAmis(); }, 20000);
    }
  });

  /* ---- Tournoi : messages avant le match + lancement automatique sur le terrain ---- */
  const toast = document.createElement('div');
  toast.style.cssText = 'position:fixed;top:8px;left:8px;right:8px;z-index:100001;background:linear-gradient(135deg,#1b0b3d,#0b1a11);color:#fff;border:1px solid #b985ff;border-radius:12px;padding:10px 12px;font:700 14px/1.4 sans-serif;text-align:center;display:none;box-shadow:0 0 18px rgba(150,90,255,.55)';
  let toastT, allerT, deja = {};
  /* Notifications en haut de l'écran : chacune reste 5 secondes, puis la suivante s'affiche (aucune n'est perdue) */
  let fileMsg = [], affiche = false, matchAffiche = null;
  function croix() {
    const x = document.createElement('button'); x.type = 'button'; x.className = 'go-x'; x.textContent = '✕'; x.setAttribute('aria-label', 'Fermer');
    x.style.cssText = 'position:absolute;right:6px;top:6px;width:26px;height:26px;border:0;border-radius:50%;background:#ffffff33;color:#fff';
    x.onclick = () => { clearTimeout(toastT); toast.style.display = 'none'; suivantMsg(); };
    toast.style.paddingRight = '38px'; toast.appendChild(x);
  }
  function suivantMsg() {
    const t = fileMsg.shift();
    if (t === undefined) { affiche = false; matchAffiche = null; toast.style.display = 'none'; return; }
    affiche = true; matchAffiche = t.matchId || null; toast.textContent = '🔮 ' + t.text; croix(); toast.style.display = 'block';
    clearTimeout(toastT); toastT = setTimeout(suivantMsg, 5000);
  }
  function messageTournoi(t, matchId) { if (fileMsg.length < 40) fileMsg.push({ text: t, matchId: matchId || null }); if (!affiche) suivantMsg(); }
  /* match terminé (abandon, temps écoulé, victoire...) : on retire les messages « votre match commence » qui le concernent */
  function matchFini(d) {
    if (!d || !d.matchId) return;
    fileMsg = fileMsg.filter(m => String(m.matchId) !== String(d.matchId));
    clearTimeout(allerT); delete deja[d.matchId]; deja[d.matchId] = Date.now() + 3600000;
    if (matchAffiche && String(matchAffiche) === String(d.matchId)) { clearTimeout(toastT); suivantMsg(); }
    else if (toast.querySelector('button:not(.go-x)')) { toast.style.display = 'none'; affiche = false; suivantMsg(); }
  }
  function auTerrain(g) {
    if (location.search.includes(g.matchId) || deja[g.matchId] > Date.now()) return;
    deja[g.matchId] = Date.now() + 15000;
    const url = g.page + '?matchId=' + encodeURIComponent(g.matchId) + '&token=' + encodeURIComponent(tk());
    toast.innerHTML = '🏆 Votre match commence ! Direction le terrain…<br><button style="margin-top:8px;background:#0f6;color:#000;border:0;border-radius:10px;padding:10px 18px;font-weight:700">Jouer maintenant</button>';
    croix(); toast.style.display = 'block'; clearTimeout(toastT); fileMsg = []; affiche = false;
    toast.querySelector('button').onclick = () => { location.href = url; };
    clearTimeout(allerT); allerT = setTimeout(() => { location.href = url; }, 4000);
  }
  function start() {
    document.body.appendChild(toast); document.head.appendChild(css); document.body.appendChild(box); document.body.appendChild(ask);
    sock = window.io();
    sock.on('connect', () => { if (tk()) { send('duel:hello'); sock.emit('tournoi:hello', { token: tk() }); } });
    sock.on('tournoi:notice', m => messageTournoi(m.text, m.matchId));
    sock.on('tournoi:clear', matchFini);
    sock.on('tournoi:go', auTerrain);
    sock.on('duel:state', v => {
      ask.style.display = 'none';
      dernierCoup = window.GOPlateau && avantId === v.id && avantPlateau && v.board ? window.GOPlateau.dernier(v.game, avantPlateau, v.board) : [];
      avantId = v.id; avantPlateau = v.board ? JSON.parse(JSON.stringify(v.board)) : null; attente = false;
      d = v; sel = null; fin = Date.now() + v.reste * 1000; draw();
    });
    sock.on('duel:error', m => { attente = false; const z = document.getElementById('duelMsg'); if (z) z.textContent = m; if (d) { d.msg = m; draw(); } });
    setInterval(() => { const t = document.getElementById('duelT'); if (t) t.textContent = chrono(); }, 1000);
    const f = document.getElementById('duelForm');
    if (f) f.onsubmit = e => {
      e.preventDefault(); document.getElementById('duelMsg').textContent = '';
      d = null; send('duel:invite', Object.fromEntries(new FormData(f)));
    };
  }
  function charger() {
    if (window.io) return start();
    const s = document.createElement('script'); s.src = '/socket.io/socket.io.js'; s.onload = start; document.head.appendChild(s);
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', charger); else charger();
})();
