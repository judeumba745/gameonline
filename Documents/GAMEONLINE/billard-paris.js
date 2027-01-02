/* Paris billard fermés : seules les parties déjà misées se terminent (calculées par le serveur) */
const crypto = require('crypto'), B = require('./public/billard-moteur');
const COTE = 3, MIN = 100, MAX = 5000, BRUIT = .012;
exports.installer = ({ app, pool, databaseReady, findPlayerByToken, ensureWallet, spendPoints, giveWinningPoints, emitWalletUpdate, gainGO }) => {
  const parties = new Map(); /* une partie par numéro */
  const pret = databaseReady.then(async () => {
    await pool.query('CREATE TABLE IF NOT EXISTS billard_parties (phone TEXT PRIMARY KEY, data JSONB NOT NULL)');
    for (const r of (await pool.query('SELECT * FROM billard_parties')).rows) parties.set(r.phone, { ...r.data, occupe: false });
  }).catch(e => console.error('billard:', e.message));
  const sauver = (tel, g) => pool.query('INSERT INTO billard_parties VALUES ($1,$2) ON CONFLICT (phone) DO UPDATE SET data=$2', [tel, JSON.stringify(g)]);
  const route = (url, fn) => app.post(url, async (req, res) => {
    try {
      await pret;
      const p = findPlayerByToken(req.body.token);
      if (!p) return res.status(401).json({ success: false, error: 'Connectez-vous d’abord.' });
      res.json({ success: true, cote: COTE, min: MIN, max: MAX, ...(await fn(p, req.body)) });
    } catch (e) { res.status(400).json({ success: false, error: e.message }); }
  });
  const soldes = async p => Number((await ensureWallet(p)).points);
  const vue = g => g && { manche: g.manche, balles: g.balles, score: g.score, mise: g.mise };
  route('/api/billard/etat', async p => ({ partie: vue(parties.get(p.phone)), points: await soldes(p) }));
  route('/api/billard/miser', async (p, q) => {
    const mise = Number(q.mise);
    if (!Number.isInteger(mise) || mise < MIN || mise > MAX) throw new Error(`Mise entre ${MIN} et ${MAX} points.`);
    if (parties.has(p.phone)) return { partie: vue(parties.get(p.phone)) };
    throw new Error('Les paris sur le billard sont fermés.');
  });
  route('/api/billard/coup', async (p, q) => {
    const g = parties.get(p.phone), a = Number(q.a), f = Number(q.f);
    if (!g || g.occupe) throw new Error('Aucun tir possible pour le moment.');
    if (!Number.isFinite(a) || !(f > 1 && f <= 16)) throw new Error('Tir invalide.');
    g.occupe = true;
    const coups = [];
    const jouer = (i, t) => {
      coups.push({ avant: g.balles, a: t.a, f: t.f });
      const r = B.tirer(g.balles, t.a, t.f);
      g.balles = r.balles; g.score[i] = Math.max(0, g.score[i] + r.empoche - (r.faute ? 1 : 0));
      return r.empoche > 0 && !r.faute;
    };
    if (g.balles.length > 1 && !jouer(0, { a, f })) while (g.balles.length > 1 && jouer(1, B.ia(g.balles, BRUIT)) && coups.length < 12);
    const partie = vue(g);
    if (g.balles.length > 1) { g.occupe = false; await sauver(p.phone, g); return { partie, coups }; }
    const [moi, lui] = g.score, resultat = moi > lui ? 'gagne' : moi < lui ? 'perdu' : 'egalite';
    const gain = resultat === 'gagne' ? Math.floor(g.mise * COTE) : resultat === 'egalite' ? g.mise : 0;
    await pool.query('DELETE FROM billard_parties WHERE phone=$1', [p.phone]);
    try { if (gain) await giveWinningPoints(p.phone, gain, 'Gain billard'); else gainGO('perdu', g.mise, 'billard:' + crypto.randomUUID()); }
    catch (e) { /* paiement raté : la partie est gardée, un nouveau tir relance le paiement */
      g.occupe = false; await sauver(p.phone, g).catch(() => {});
      throw new Error('Paiement impossible pour le moment. Touchez la table et tirez pour réessayer.');
    }
    parties.delete(p.phone);
    await emitWalletUpdate(p.phone);
    return { partie, coups, resultat, gain, points: await soldes(p) };
  });
};
