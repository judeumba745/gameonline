/* À lancer avant chaque git push : npm run verifier (aucune base de données nécessaire) */
const fs = require('fs'), vm = require('vm'), path = require('path');
process.chdir(path.join(__dirname, '..'));
let erreurs = 0;
const verifier = (ok, texte) => { if (!ok) { erreurs++; console.log('✗ ' + texte); } };

/* 1. aucun script cassé ni fichier manquant */
for (const dossier of ['.', 'public']) for (const nom of fs.readdirSync(dossier)) {
  if (!/\.(js|html)$/.test(nom)) continue;
  const s = fs.readFileSync(path.join(dossier, nom), 'utf8'), js = nom.endsWith('.js');
  const blocs = js ? [s] : [...s.matchAll(/<script(?![^>]*(src=|json|module))[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[2]);
  for (const b of blocs) try { new vm.Script(js && dossier === '.' ? '(function(){' + b.replace(/^#!.*/, '') + '\n})' : b); } catch (e) { verifier(false, nom + ' : ' + e.message); }
  if (!js) for (const m of s.matchAll(/<script[^>]*src="\/?([^"?:]+\.js)/g)) if (!m[1].startsWith('socket.io')) verifier(fs.existsSync('public/' + m[1]), nom + ' : script absent ' + m[1]);
}

/* 2. billard : 2000 tirs au hasard, aucune bille perdue hors du terrain */
const B = require('../public/billard-moteur');
let billes = B.neuf();
for (let i = 0; i < 2000; i++) {
  const r = B.tirer(billes, Math.random() * 7, 1.5 + Math.random() * 14.5);
  verifier(r.balles.every(([x, y]) => x >= 9 && x <= 351 && y >= 9 && y <= 631), 'bille hors du terrain au tir ' + i);
  verifier(r.balles.length + r.empoche === billes.length && r.balles[0][2] === 0, 'compte des billes faux au tir ' + i);
  billes = r.balles.length > 1 ? r.balles : B.neuf();
}

/* 3. paris billard fermés : plus de mise ; une partie déjà misée est payée une seule fois */
(async () => {
  const routes = {}; let solde = 10000, panne = true, payes = 0;
  const aleatoire = B.tirer, ia = B.ia;
  require('../billard-paris').installer({
    app: { post: (u, f) => routes[u] = f }, databaseReady: Promise.resolve(), pool: { query: async q => ({ rows: q.startsWith('SELECT * FROM billard_parties') ? [{ phone: '1', data: { manche: 1, mise: 100, balles: B.neuf(), score: [0, 0] } }] : [] }) },
    findPlayerByToken: t => t === 'ok' ? { phone: '1' } : t === 'nouveau' ? { phone: '2' } : null, ensureWallet: async () => ({ points: solde }),
    spendPoints: async (t, n) => { if (n > solde) throw new Error('Points insuffisants'); solde -= n; },
    giveWinningPoints: async (t, n) => { if (panne) { panne = false; throw new Error('panne'); } solde += n; payes++; },
    emitWalletUpdate: async () => {}, gainGO() {}
  });
  const appel = (u, corps) => new Promise(ok => { const res = { status() { return res; }, json: ok }; routes['/api/billard/' + u]({ body: { token: 'ok', ...corps } }, res); });
  B.tirer = () => ({ balles: [[180, 480, 0]], empoche: 10, faute: false });
  verifier(!(await appel('miser', { token: 'faux', mise: 100 })).success, 'un inconnu peut miser');
  verifier(!(await appel('miser', { token: 'nouveau', mise: 100 })).success && solde === 10000, 'pari billard encore ouvert');
  verifier(!(await appel('coup', { a: 0, f: 999 })).success, 'force impossible acceptée');
  verifier(!(await appel('coup', { a: 0, f: 10 })).success, 'panne de paiement non signalée');
  await Promise.all([appel('coup', { a: 0, f: 10 }), appel('coup', { a: 0, f: 10 })]);
  verifier(solde === 10300 && payes === 1, 'paiement faux : solde ' + solde + ', ' + payes + ' paiement(s)');
  B.tirer = aleatoire; B.ia = ia;
  console.log(erreurs ? erreurs + ' problème(s) trouvé(s).' : '✓ Tout est correct.');
  process.exit(erreurs ? 1 : 0);
})();
