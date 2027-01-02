/* Onglet Tournoi : championnats parrainés (liste sous GameOnline) et bouton « Parrainer un tournoi » en bas */
(function () {
  const tab = document.getElementById('tab-tournoi'), haut = document.getElementById('tnOpen');
  if (!tab || !haut) return;
  const JEUX = { dame: 'Dames', morpion: 'Morpion', echecs: 'Échecs', puissance4: 'Puissance 4' };
  const tk = () => localStorage.getItem('gameonline_token');
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; return e; };
  const n = v => Number(v).toLocaleString('fr-FR');
  const liste = el('div'); haut.after(liste);
  const bas = el('button', 'tn-btn tn-parr', 'Parrainer un tournoi'); bas.type = 'button';
  /* Onglet Tournoi : le menu du bas disparaît et seul le bouton « Parrainer un tournoi » reste, fixe (il ne défile pas) */
  bas.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:9999;margin:0;display:none;width:auto';
  document.body.appendChild(bas); tab.style.paddingBottom = '96px';
  /* même taille et même alignement que le bouton « Tournoi GameOnline » */
  const memeTaille = () => {
    const r = haut.getBoundingClientRect(); if (!r.width) return;
    [['left', r.left], ['width', r.width], ['height', r.height], ['min-height', r.height]].forEach(([k, v]) => bas.style.setProperty(k, v + 'px', 'important'));
    bas.style.setProperty('right', 'auto', 'important'); bas.style.fontSize = getComputedStyle(haut).fontSize; bas.style.boxSizing = 'border-box';
  };
  if (window.ResizeObserver) new ResizeObserver(memeTaille).observe(haut);
  addEventListener('resize', memeTaille);
  const majBarre = () => {
    const on = tab.classList.contains('active'), b = document.getElementById('barreBoutons');
    if (b) b.style.display = on ? 'none' : '';
    bas.style.display = on ? 'block' : 'none';
    if (on) requestAnimationFrame(memeTaille);
  };
  new MutationObserver(majBarre).observe(tab, { attributes: true, attributeFilter: ['class'] });
  majBarre();
  const fond = el('div'); fond.style.cssText = 'position:fixed;inset:0;z-index:20000;background:#000c;display:none;overflow:auto;padding:16px';
  document.body.appendChild(fond);


  /* ---- Photo du bouton : le parrain choisit une image, la déplace et la zoome pour qu'elle remplisse exactement le bouton ---- */
  const RATIO = 680 / 192;                        /* forme du bouton du tournoi */
  function selecteurPhoto() {
    const W = 290, H = Math.round(W / RATIO);
    const boite = el('div'); boite.style.cssText = 'margin:10px 0;text-align:left';
    const lbl = el('div', '', 'Photo du bouton (facultatif)'); lbl.style.cssText = 'font-size:13px;margin-bottom:6px';
    const cv = el('canvas'); cv.width = W; cv.height = H;
    cv.style.cssText = 'width:' + W + 'px;max-width:100%;height:auto;border-radius:12px;border:1.5px dashed #13803a;background:#020a05;touch-action:none;display:block';
    const fic = el('input'); fic.type = 'file'; fic.accept = 'image/*'; fic.style.display = 'none';
    const choisir = el('button', 'tn-x', '📷 Choisir une photo'); choisir.type = 'button'; choisir.style.cssText += ';color:#ffd21a;font-weight:700';
    const zoom = el('input'); zoom.type = 'range'; zoom.min = 1; zoom.max = 3; zoom.step = 0.01; zoom.value = 1; zoom.style.cssText = 'width:100%;display:none';
    const aide = el('div', '', 'Glisse la photo et utilise le curseur pour la cadrer.'); aide.style.cssText = 'font-size:11px;color:#9fc7ab;display:none';
    boite.append(lbl, cv, choisir, zoom, aide, fic);
    const g = cv.getContext('2d');
    let img = null, z = 1, ox = 0, oy = 0;       /* ox/oy : décalage du centre de l'image, en pixels du cadre */
    const base = (w, h) => Math.max(w / img.width, h / img.height);
    function borne(w, h) {
      const s = base(w, h) * z, mx = Math.max(0, (img.width * s - w) / 2), my = Math.max(0, (img.height * s - h) / 2);
      ox = Math.max(-mx, Math.min(mx, ox)); oy = Math.max(-my, Math.min(my, oy));
    }
    function dessiner(ctx, w, h, k) {
      ctx.fillStyle = '#020a05'; ctx.fillRect(0, 0, w, h);
      if (!img) return;
      const s = base(w, h) * z, dw = img.width * s, dh = img.height * s;
      ctx.drawImage(img, (w - dw) / 2 + ox * k, (h - dh) / 2 + oy * k, dw, dh);
    }
    const maj = () => { if (img) borne(W, H); dessiner(g, W, H, 1); };
    maj();
    choisir.onclick = () => fic.click();
    fic.onchange = () => {
      const f = fic.files[0]; if (!f) return;
      const u = URL.createObjectURL(f), i = new Image();
      i.onload = () => { img = i; z = 1; ox = oy = 0; zoom.value = 1; zoom.style.display = aide.style.display = 'block'; maj(); URL.revokeObjectURL(u); };
      i.onerror = () => { URL.revokeObjectURL(u); lbl.textContent = "Cette image n'a pas pu être lue."; };
      i.src = u;
    };
    zoom.oninput = () => { z = Number(zoom.value); maj(); };
    let dep = null;
    cv.onpointerdown = e => { if (!img) return; dep = { x: e.clientX, y: e.clientY, ox, oy }; cv.setPointerCapture(e.pointerId); };
    cv.onpointermove = e => {
      if (!dep) return; const r = cv.getBoundingClientRect(), f = W / r.width;
      ox = dep.ox + (e.clientX - dep.x) * f; oy = dep.oy + (e.clientY - dep.y) * f; maj();
    };
    cv.onpointerup = cv.onpointercancel = () => { dep = null; };
    return {
      node: boite,
      pret: () => !!img,
      donnees: () => {
        const sortie = el('canvas'); sortie.width = 680; sortie.height = 192;
        dessiner(sortie.getContext('2d'), 680, 192, 680 / W);
        let q = 0.85, d = sortie.toDataURL('image/jpeg', q);
        while (d.length > 380 * 1024 && q > 0.4) { q -= 0.1; d = sortie.toDataURL('image/jpeg', q); }
        return d;
      }
    };
  }

  function ouvrir(titre, jeux, champs, action, url, corps, avecPhoto) {
    const box = el('div', 'tn-box'); box.style.margin = 'auto';
    box.appendChild(el('h3', '', titre));
    const grille = el('div', 'tn-jeux');
    jeux.forEach(j => { const l = el('label'), i = el('input'); i.type = 'checkbox'; i.value = j; l.append(i, el('span', '', JEUX[j])); grille.appendChild(l); });
    box.appendChild(grille);
    const saisies = champs.map(([nom, label, type]) => {
      const l = el('label', '', label), i = el('input'); l.style.cssText = 'display:block;text-align:left;margin-bottom:8px';
      i.name = nom; i.type = type; i.style.cssText = 'display:block;width:100%;box-sizing:border-box;padding:10px;border-radius:10px';
      l.appendChild(i); box.appendChild(l); return i;
    });
    const photo = avecPhoto ? selecteurPhoto() : null;
    if (photo) box.appendChild(photo.node);
    const go = el('button', 'tn-go', action), msg = el('div'), x = el('button', 'tn-x', 'Fermer');
    msg.id = 'pnMsg';
    x.onclick = () => { fond.style.display = 'none'; };
    go.onclick = async () => {
      if (!tk()) { location.href = '/login.html'; return; }
      const data = { token: tk(), games: [...grille.querySelectorAll('input:checked')].map(i => i.value) };
      saisies.forEach(i => { data[i.name] = i.value; });
      if (photo && photo.pret()) data.photo = photo.donnees();
      go.disabled = true;
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
        const d = await r.json(); msg.textContent = d.message || d.error; if (r.ok) charger();
      } catch (e) { msg.textContent = 'Serveur injoignable'; }
      go.disabled = false;
    };
    box.append(...(corps ? [el('p', '', corps)] : []), go, msg, x);
    fond.replaceChildren(box); fond.style.display = 'block';
  }
  /* Bouton réservé aux comptes partenaires */
  bas.style.setProperty('display', 'none', 'important');
  fetch('/api/partner/state?token=' + encodeURIComponent(localStorage.getItem('gameonline_token') || ''), { cache: 'no-store' })
    .then(r => r.json()).then(d => { if (d.isPartner) bas.style.removeProperty('display'); }).catch(() => {});
  bas.onclick = () => ouvrir('Parrainer un tournoi', Object.keys(JEUX), [
    ['nom', 'Nom du championnat', 'text'], ['fee', "Points d'inscription par jeu", 'number'],
    ['debut', 'Début des inscriptions', 'date'], ['fin', 'Fin des inscriptions', 'date'], ['lancement', 'Lancement du tournoi', 'date']
  ], 'Lancer (50 000 pts)', '/api/parrain', '', true);

  /* Le parrain change la photo du bouton de son tournoi */
  function ouvrirPhoto(t) {
    const box = el('div', 'tn-box'); box.style.margin = 'auto';
    box.appendChild(el('h3', '', 'Photo du bouton'));
    box.appendChild(el('p', '', t.nom));
    const sel = selecteurPhoto(); box.appendChild(sel.node);
    const go = el('button', 'tn-go', 'Enregistrer la photo'), msg = el('div'), x = el('button', 'tn-x', 'Fermer');
    x.onclick = () => { fond.style.display = 'none'; };
    go.onclick = async () => {
      if (!sel.pret()) { msg.textContent = "Choisissez d'abord une photo."; return; }
      go.disabled = true;
      try {
        const r = await fetch('/api/parrain/' + t.id + '/photo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tk(), photo: sel.donnees() }) });
        const d = await r.json(); msg.textContent = d.message || d.error; if (r.ok) charger();
      } catch (e) { msg.textContent = 'Serveur injoignable'; }
      go.disabled = false;
    };
    box.append(go, msg, x);
    fond.replaceChildren(box); fond.style.display = 'block';
  }

  async function charger() {
    try {
      const d = await (await fetch('/api/parrain?token=' + encodeURIComponent(tk() || ''), { cache: 'no-store' })).json();
      liste.replaceChildren(...d.tournois.map(t => {
        const b = el('button', 'tn-btn tn-item', t.nom); b.type = 'button';
        /* photo choisie par le parrain : elle remplit tout le bouton, le nom reste lisible par-dessus */
        if (t.photo) {
          b.style.cssText = 'height:96px;color:#fff;font-weight:900;text-shadow:0 1px 4px #000,0 0 8px #000;background:linear-gradient(rgba(0,0,0,.15),rgba(0,0,0,.55)),url(/api/parrain/' + t.id + '/photo?v=' + t.photo + ') center/cover no-repeat;box-shadow:0 0 16px rgba(255,200,0,.5);align-items:flex-end';
        }
        /* tournoi déjà lancé : le bouton est désactivé */
        if (t.status === 'running') b.disabled = true, b.textContent = t.nom + ' — Tournoi en cours';
        else b.onclick = () => ouvrir(t.nom, t.games, [], "S'inscrire (" + n(t.fee) + ' pts par jeu)', '/api/parrain/' + t.id + '/join',
          'Inscriptions du ' + t.debut + ' au ' + t.fin + '. Lancement le ' + t.lancement + '. Inscrits : ' + t.inscrits +
          (t.bloques === null ? '' : '. Points bloqués : ' + n(t.bloques)));
        if (!t.moi) return b;
        const cadre = el('div'); cadre.style.position = 'relative'; cadre.style.marginTop = '12px'; b.style.marginTop = '0';
        const cam = el('button', '', '📷'); cam.type = 'button'; cam.title = 'Photo du bouton';
        cam.style.cssText = 'position:absolute;top:6px;right:6px;z-index:2;width:34px;height:34px;border-radius:50%;border:1.5px solid #ffd21a;background:#000b;color:#fff;font-size:16px';
        cam.onclick = () => ouvrirPhoto(t);
        cadre.append(b, cam); return cadre;
      }));
    } catch (e) { /* hors connexion : on garde la liste */ }
  }
  charger(); setInterval(charger, 30000);
})();
