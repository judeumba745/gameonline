/* Règles de numéros de téléphone par indicatif pays.
   Fichier partagé : utilisé par le navigateur (inscription / connexion)
   ET par le serveur (server.js) pour que la vérification soit identique. */
(function (root) {
  var PAYS = [
    { c: '243', n: 'RD Congo', f: '🇨🇩', re: /^(8[1-9]|9[0-9])\d{7}$/ },
    { c: '242', n: 'Congo-Brazzaville', f: '🇨🇬', min: 9, max: 9 },
    { c: '244', n: 'Angola', f: '🇦🇴', min: 9, max: 9 },
    { c: '250', n: 'Rwanda', f: '🇷🇼', min: 9, max: 9 },
    { c: '257', n: 'Burundi', f: '🇧🇮', min: 8, max: 8 },
    { c: '256', n: 'Ouganda', f: '🇺🇬', min: 9, max: 9 },
    { c: '255', n: 'Tanzanie', f: '🇹🇿', min: 9, max: 9 },
    { c: '254', n: 'Kenya', f: '🇰🇪', min: 9, max: 9 },
    { c: '260', n: 'Zambie', f: '🇿🇲', min: 9, max: 9 },
    { c: '258', n: 'Mozambique', f: '🇲🇿', min: 9, max: 9 },
    { c: '27', n: 'Afrique du Sud', f: '🇿🇦', min: 9, max: 9 },
    { c: '234', n: 'Nigeria', f: '🇳🇬', min: 10, max: 10 },
    { c: '233', n: 'Ghana', f: '🇬🇭', min: 9, max: 9 },
    { c: '237', n: 'Cameroun', f: '🇨🇲', min: 9, max: 9 },
    { c: '241', n: 'Gabon', f: '🇬🇦', min: 7, max: 8 },
    { c: '236', n: 'Centrafrique', f: '🇨🇫', min: 8, max: 8 },
    { c: '235', n: 'Tchad', f: '🇹🇩', min: 8, max: 8 },
    { c: '225', n: "Côte d'Ivoire", f: '🇨🇮', min: 10, max: 10 },
    { c: '221', n: 'Sénégal', f: '🇸🇳', min: 9, max: 9 },
    { c: '223', n: 'Mali', f: '🇲🇱', min: 8, max: 8 },
    { c: '226', n: 'Burkina Faso', f: '🇧🇫', min: 8, max: 8 },
    { c: '228', n: 'Togo', f: '🇹🇬', min: 8, max: 8 },
    { c: '229', n: 'Bénin', f: '🇧🇯', min: 8, max: 8 },
    { c: '224', n: 'Guinée', f: '🇬🇳', min: 9, max: 9 },
    { c: '212', n: 'Maroc', f: '🇲🇦', min: 9, max: 9 },
    { c: '213', n: 'Algérie', f: '🇩🇿', min: 9, max: 9 },
    { c: '216', n: 'Tunisie', f: '🇹🇳', min: 8, max: 8 },
    { c: '33', n: 'France', f: '🇫🇷', min: 9, max: 9 },
    { c: '32', n: 'Belgique', f: '🇧🇪', min: 8, max: 9 },
    { c: '41', n: 'Suisse', f: '🇨🇭', min: 9, max: 9 },
    { c: '44', n: 'Royaume-Uni', f: '🇬🇧', min: 10, max: 10 },
    { c: '49', n: 'Allemagne', f: '🇩🇪', min: 10, max: 11 },
    { c: '34', n: 'Espagne', f: '🇪🇸', min: 9, max: 9 },
    { c: '351', n: 'Portugal', f: '🇵🇹', min: 9, max: 9 },
    { c: '1', n: 'USA / Canada', f: '🇺🇸', min: 10, max: 10 },
    { c: '971', n: 'Émirats arabes unis', f: '🇦🇪', min: 9, max: 9 }
  ];

  function chiffres(s) { return String(s == null ? '' : s).replace(/\D/g, ''); }

  function trouverPays(code) {
    for (var i = 0; i < PAYS.length; i++) if (PAYS[i].c === code) return PAYS[i];
    return null;
  }

  function longueurOk(p, national) {
    if (p.re) return p.re.test(national);
    return national.length >= p.min && national.length <= p.max;
  }

  /* Nettoie la partie "nationale" saisie par le joueur (enlève 0 initial, indicatif répété...) */
  function nettoyerNational(p, saisie) {
    var d = chiffres(saisie);
    var max = p.max || 9;
    if (d.length > max && d.indexOf(p.c) === 0) d = d.slice(p.c.length);
    if (d.length > max && d.charAt(0) === '0') d = d.slice(1);
    return d;
  }

  /* Vérifie indicatif + numéro. Retourne { ok, phone:'+243891041916', error } */
  function verifier(code, saisie) {
    code = chiffres(code);
    var p = trouverPays(code);
    if (!p) return { ok: false, error: 'Indicatif pays non reconnu' };
    var national = nettoyerNational(p, saisie);
    if (!national) return { ok: false, error: 'Entre ton numéro de téléphone' };
    if (/^(\d)\1+$/.test(national) || !longueurOk(p, national)) {
      return { ok: false, error: 'Numéro invalide pour ' + p.n + ' (+' + p.c + ')' };
    }
    return { ok: true, phone: '+' + p.c + national, country: p.n };
  }

  /* Vérifie un numéro complet déjà assemblé ("+243891041916"). */
  function verifierComplet(full) {
    var s = String(full == null ? '' : full).replace(/[\s\-().]/g, '');
    if (s.charAt(0) !== '+') return { ok: false, error: "Le numéro doit commencer par l'indicatif du pays (ex : +243)" };
    var d = chiffres(s);
    for (var len = 3; len >= 1; len--) {
      var p = trouverPays(d.slice(0, len));
      if (p) {
        var r = verifier(p.c, d.slice(len));
        /* le numéro complet doit être identique une fois nettoyé : pas de bidouille */
        if (r.ok && r.phone !== '+' + d) return { ok: false, error: 'Numéro invalide pour ' + p.n + ' (+' + p.c + ')' };
        return r;
      }
    }
    return { ok: false, error: 'Indicatif pays non reconnu' };
  }

  var API = { PAYS: PAYS, verifier: verifier, verifierComplet: verifierComplet };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.PhoneRules = API;
})(typeof window !== 'undefined' ? window : this);
