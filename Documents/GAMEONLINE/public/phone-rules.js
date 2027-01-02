/* Règles de numéros de téléphone par indicatif pays.
   Fichier partagé : utilisé par le navigateur (inscription / connexion)
   ET par le serveur (server.js) pour que la vérification soit identique. */
(function (root) {
  /* [indicatif, code pays ISO (pour le drapeau), nom, longueur min, longueur max du numéro SANS l'indicatif] */
  var T = [
    ['243','CD','RD Congo',9,9],['242','CG','Congo-Brazzaville',9,9],['244','AO','Angola',9,9],['250','RW','Rwanda',9,9],
    ['257','BI','Burundi',8,8],['256','UG','Ouganda',9,9],['255','TZ','Tanzanie',9,9],['254','KE','Kenya',9,9],
    ['260','ZM','Zambie',9,9],['258','MZ','Mozambique',9,9],['27','ZA','Afrique du Sud',9,9],['234','NG','Nigeria',8,10],
    ['233','GH','Ghana',9,9],['237','CM','Cameroun',9,9],['241','GA','Gabon',7,8],['236','CF','Centrafrique',8,8],
    ['235','TD','Tchad',8,8],['225','CI',"Côte d'Ivoire",8,10],['221','SN','Sénégal',9,9],['223','ML','Mali',8,8],
    ['226','BF','Burkina Faso',8,8],['228','TG','Togo',8,8],['229','BJ','Bénin',8,10],['224','GN','Guinée',9,9],
    ['212','MA','Maroc',9,9],['213','DZ','Algérie',8,9],['216','TN','Tunisie',8,8],['20','EG','Égypte',9,10],
    ['211','SS','Soudan du Sud',9,9],['218','LY','Libye',8,10],['220','GM','Gambie',7,7],['222','MR','Mauritanie',8,8],
    ['227','NE','Niger',8,8],['230','MU','Maurice',7,8],['231','LR','Libéria',7,9],['232','SL','Sierra Leone',8,8],
    ['238','CV','Cap-Vert',7,7],['239','ST','Sao Tomé-et-Príncipe',7,7],['240','GQ','Guinée équatoriale',9,9],
    ['245','GW','Guinée-Bissau',7,9],['248','SC','Seychelles',7,7],['249','SD','Soudan',9,9],['251','ET','Éthiopie',9,9],
    ['252','SO','Somalie',7,9],['253','DJ','Djibouti',8,8],['261','MG','Madagascar',9,9],['262','RE','La Réunion / Mayotte',9,9],
    ['263','ZW','Zimbabwe',9,10],['264','NA','Namibie',7,10],['265','MW','Malawi',7,9],['266','LS','Lesotho',8,8],
    ['267','BW','Botswana',7,8],['268','SZ','Eswatini',8,8],['269','KM','Comores',7,7],['291','ER','Érythrée',7,7],
    ['297','AW','Aruba',7,7],['298','FO','Îles Féroé',6,6],['299','GL','Groenland',6,6],
    ['30','GR','Grèce',10,10],['31','NL','Pays-Bas',9,9],['32','BE','Belgique',8,9],['33','FR','France',9,9],['34','ES','Espagne',9,9],
    ['350','GI','Gibraltar',8,8],['351','PT','Portugal',9,9],['352','LU','Luxembourg',6,9],['353','IE','Irlande',7,9],
    ['354','IS','Islande',7,7],['355','AL','Albanie',8,9],['356','MT','Malte',8,8],['357','CY','Chypre',8,8],
    ['358','FI','Finlande',6,10],['359','BG','Bulgarie',8,9],['36','HU','Hongrie',8,9],['370','LT','Lituanie',8,8],
    ['371','LV','Lettonie',8,8],['372','EE','Estonie',7,8],['373','MD','Moldavie',8,8],['374','AM','Arménie',8,8],
    ['375','BY','Biélorussie',9,9],['376','AD','Andorre',6,9],['377','MC','Monaco',8,9],['378','SM','Saint-Marin',6,10],
    ['380','UA','Ukraine',9,9],['381','RS','Serbie',8,9],['382','ME','Monténégro',8,8],['383','XK','Kosovo',8,9],
    ['385','HR','Croatie',8,9],['386','SI','Slovénie',8,8],['387','BA','Bosnie-Herzégovine',8,8],['389','MK','Macédoine du Nord',8,8],
    ['39','IT','Italie',9,10],['40','RO','Roumanie',9,9],['41','CH','Suisse',9,9],['420','CZ','Tchéquie',9,9],['421','SK','Slovaquie',9,9],
    ['423','LI','Liechtenstein',7,9],['43','AT','Autriche',7,13],['44','GB','Royaume-Uni',9,10],['45','DK','Danemark',8,8],
    ['46','SE','Suède',7,9],['47','NO','Norvège',8,8],['48','PL','Pologne',9,9],['49','DE','Allemagne',10,12],
    ['1','US','USA / Canada / Caraïbes',10,10],['501','BZ','Belize',7,7],['502','GT','Guatemala',8,8],['503','SV','Salvador',8,8],
    ['504','HN','Honduras',8,8],['505','NI','Nicaragua',8,8],['506','CR','Costa Rica',8,8],['507','PA','Panama',7,8],
    ['508','PM','Saint-Pierre-et-Miquelon',6,6],['509','HT','Haïti',8,8],['51','PE','Pérou',9,9],['52','MX','Mexique',10,10],
    ['53','CU','Cuba',8,8],['54','AR','Argentine',10,11],['55','BR','Brésil',10,11],['56','CL','Chili',9,9],['57','CO','Colombie',10,10],
    ['58','VE','Venezuela',10,10],['590','GP','Guadeloupe',9,9],['591','BO','Bolivie',8,8],['592','GY','Guyana',7,7],
    ['593','EC','Équateur',9,9],['594','GF','Guyane française',9,9],['595','PY','Paraguay',9,9],['596','MQ','Martinique',9,9],
    ['597','SR','Suriname',6,7],['598','UY','Uruguay',8,8],['599','CW','Curaçao',7,8],
    ['60','MY','Malaisie',9,10],['61','AU','Australie',9,9],['62','ID','Indonésie',9,12],['63','PH','Philippines',10,10],
    ['64','NZ','Nouvelle-Zélande',8,10],['65','SG','Singapour',8,8],['66','TH','Thaïlande',9,9],['7','RU','Russie / Kazakhstan',10,10],
    ['81','JP','Japon',10,10],['82','KR','Corée du Sud',9,10],['84','VN','Vietnam',9,10],['852','HK','Hong Kong',8,8],
    ['853','MO','Macao',8,8],['855','KH','Cambodge',8,9],['856','LA','Laos',8,10],['86','CN','Chine',11,11],
    ['880','BD','Bangladesh',10,10],['886','TW','Taïwan',9,9],['90','TR','Turquie',10,10],['91','IN','Inde',10,10],
    ['92','PK','Pakistan',10,10],['93','AF','Afghanistan',9,9],['94','LK','Sri Lanka',9,9],['95','MM','Myanmar',8,10],
    ['960','MV','Maldives',7,7],['961','LB','Liban',7,8],['962','JO','Jordanie',8,9],['963','SY','Syrie',8,9],
    ['964','IQ','Irak',10,10],['965','KW','Koweït',8,8],['966','SA','Arabie saoudite',9,9],['967','YE','Yémen',9,9],
    ['968','OM','Oman',8,8],['970','PS','Palestine',9,9],['971','AE','Émirats arabes unis',9,9],['972','IL','Israël',8,9],
    ['973','BH','Bahreïn',8,8],['974','QA','Qatar',8,8],['975','BT','Bhoutan',8,8],['976','MN','Mongolie',8,8],
    ['977','NP','Népal',10,10],['98','IR','Iran',10,10],['992','TJ','Tadjikistan',9,9],['993','TM','Turkménistan',8,8],
    ['994','AZ','Azerbaïdjan',9,9],['995','GE','Géorgie',9,9],['996','KG','Kirghizistan',9,9],['998','UZ','Ouzbékistan',9,9],
    ['670','TL','Timor oriental',7,8],['673','BN','Brunéi',7,7],['674','NR','Nauru',7,7],['675','PG','Papouasie-Nouvelle-Guinée',8,8],
    ['676','TO','Tonga',5,7],['677','SB','Îles Salomon',7,7],['678','VU','Vanuatu',7,7],['679','FJ','Fidji',7,7],
    ['680','PW','Palaos',7,7],['681','WF','Wallis-et-Futuna',6,6],['682','CK','Îles Cook',5,5],['683','NU','Niue',4,4],
    ['685','WS','Samoa',5,7],['686','KI','Kiribati',8,8],['687','NC','Nouvelle-Calédonie',6,6],['688','TV','Tuvalu',5,6],
    ['689','PF','Polynésie française',8,8],['691','FM','Micronésie',7,7],['692','MH','Îles Marshall',7,7]
  ];

  function drapeau(iso) {
    if (iso === 'XK') return '🇽🇰';
    return String.fromCodePoint.apply(null, iso.split('').map(function (c) { return 127397 + c.charCodeAt(0); }));
  }

  var PAYS = T.map(function (r) {
    var p = { c: r[0], i: r[1], n: r[2], f: drapeau(r[1]), min: r[3], max: r[4] };
    /* RD Congo : tous les numéros mobiles commencent par 8 ou 9 (Orange 80/84/85/89, Vodacom 81/82/83, Airtel/Africell 90/91/97/98/99) */
    if (r[0] === '243') p.re = /^[89]\d{8}$/;
    return p;
  });
  /* RD Congo en premier (pays principal du site), les autres par ordre alphabétique */
  var reste = PAYS.slice(1).sort(function (a, b) { return a.n.localeCompare(b.n, 'fr'); });
  PAYS = [PAYS[0]].concat(reste);

  var PAR_CODE = {};
  PAYS.forEach(function (p) { PAR_CODE[p.c] = p; });

  function chiffres(s) { return String(s == null ? '' : s).replace(/\D/g, ''); }
  function trouverPays(code) { return PAR_CODE[code] || null; }

  /* cherche l'indicatif au début d'une suite de chiffres (aucun indicatif n'est le début d'un autre) */
  function detecter(d) {
    for (var len = 3; len >= 1; len--) { var p = PAR_CODE[d.slice(0, len)]; if (p) return p; }
    return null;
  }

  function longueurOk(p, national) {
    if (p.re) return p.re.test(national);
    return national.length >= p.min && national.length <= p.max;
  }

  /* Nettoie la partie "nationale" saisie (enlève le 0 initial, l'indicatif répété...) */
  function nettoyerNational(p, saisie) {
    var d = chiffres(saisie);
    if (d.length > p.max && d.indexOf(p.c) === 0) d = d.slice(p.c.length);
    if (d.length > p.max && d.charAt(0) === '0') d = d.slice(1);
    return d;
  }

  /* Vérifie indicatif + numéro. Retourne { ok, phone:'+243891041916', country, error } */
  function verifier(code, saisie) {
    code = chiffres(code);
    var p = trouverPays(code);
    if (!p) return { ok: false, error: 'Indicatif pays non reconnu' };
    var national = nettoyerNational(p, saisie);
    if (!national) return { ok: false, error: 'Entrez votre numéro de téléphone' };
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
    var p = detecter(d);
    if (!p) return { ok: false, error: 'Indicatif pays non reconnu' };
    var r = verifier(p.c, d.slice(p.c.length));
    /* le numéro complet doit être identique une fois nettoyé : pas de bidouille */
    if (r.ok && r.phone !== '+' + d) return { ok: false, error: 'Numéro invalide pour ' + p.n + ' (+' + p.c + ')' };
    return r;
  }

  /* Branche la liste d'indicatifs + le champ numéro dans une page (navigateur).
     - la liste contient tous les pays ; RD Congo (+243) est choisi au départ
     - si le joueur tape +33..., 0033..., +243... le pays est reconnu et choisi automatiquement
     - une ligne d'info dit en direct quel pays est reconnu et si le numéro est valide */
  function monter(select, input, info) {
    PAYS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.c; o.textContent = p.f + ' ' + p.n + ' (+' + p.c + ')';
      if (p.c === '243') o.selected = true;
      select.appendChild(o);
    });
    function maj() {
      var v = String(input.value || '');
      var t = v.replace(/[\s\-().]/g, '');
      if (t.charAt(0) === '+' || t.slice(0, 2) === '00') {
        var d = chiffres(t.charAt(0) === '+' ? t : t.slice(2));
        var p = detecter(d);
        if (p) { select.value = p.c; input.value = d.slice(p.c.length); }
      }
      if (!info) return;
      var r = verifier(select.value, input.value);
      var pays = trouverPays(select.value);
      var brut = chiffres(input.value);
      if (!brut) { info.textContent = ''; info.style.color = ''; return; }
      if (r.ok) { info.textContent = '✅ ' + r.country + ' : ' + r.phone.replace('+' + pays.c, '+' + pays.c + ' '); info.style.color = '#00ff66'; }
      else if (brut.length > pays.max + 1) { info.textContent = '❌ ' + r.error; info.style.color = '#ff3040'; }
      else { info.textContent = pays.n + ' (+' + pays.c + ') : ' + pays.min + (pays.max !== pays.min ? ' à ' + pays.max : '') + ' chiffres attendus'; info.style.color = '#94a3b8'; }
    }
    input.addEventListener('input', maj);
    select.addEventListener('change', maj);
    maj();
  }

  var API = { PAYS: PAYS, verifier: verifier, verifierComplet: verifierComplet, monter: monter, detecter: detecter };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.PhoneRules = API;
})(typeof window !== 'undefined' ? window : this);
