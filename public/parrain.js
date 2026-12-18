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
  const majBarre = () => {
    const on = tab.classList.contains('active'), b = document.getElementById('barreBoutons');
    if (b) b.style.display = on ? 'none' : '';
    bas.style.display = on ? 'block' : 'none';
  };
  new MutationObserver(majBarre).observe(tab, { attributes: true, attributeFilter: ['class'] });
  majBarre();
  const fond = el('div'); fond.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#000c;display:none;overflow:auto;padding:16px';
  document.body.appendChild(fond);

  function ouvrir(titre, jeux, champs, action, url, corps) {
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
    const go = el('button', 'tn-go', action), msg = el('div'), x = el('button', 'tn-x', 'Fermer');
    msg.id = 'pnMsg';
    x.onclick = () => { fond.style.display = 'none'; };
    go.onclick = async () => {
      if (!tk()) { location.href = '/login.html'; return; }
      const data = { token: tk(), games: [...grille.querySelectorAll('input:checked')].map(i => i.value) };
      saisies.forEach(i => { data[i.name] = i.value; });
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
  bas.onclick = () => ouvrir('Parrainer un tournoi', Object.keys(JEUX), [
    ['nom', 'Nom du championnat', 'text'], ['fee', "Points d'inscription par jeu", 'number'],
    ['debut', 'Début des inscriptions', 'date'], ['fin', 'Fin des inscriptions', 'date'], ['lancement', 'Lancement du tournoi', 'date']
  ], 'Lancer (50 000 pts)', '/api/parrain');

  async function charger() {
    try {
      const d = await (await fetch('/api/parrain?token=' + encodeURIComponent(tk() || ''), { cache: 'no-store' })).json();
      liste.replaceChildren(...d.tournois.map(t => {
        const b = el('button', 'tn-btn tn-item', t.nom); b.type = 'button';
        /* tournoi déjà lancé : le bouton est désactivé */
        if (t.status === 'running') { b.disabled = true; b.textContent = t.nom + ' — Tournoi en cours'; return b; }
        b.onclick = () => ouvrir(t.nom, t.games, [], "S'inscrire (" + n(t.fee) + ' pts par jeu)', '/api/parrain/' + t.id + '/join',
          'Inscriptions du ' + t.debut + ' au ' + t.fin + '. Lancement le ' + t.lancement + '. Inscrits : ' + t.inscrits +
          (t.bloques === null ? '' : '. Points bloqués : ' + n(t.bloques)));
        return b;
      }));
    } catch (e) { /* hors connexion : on garde la liste */ }
  }
  charger(); setInterval(charger, 30000);
})();
