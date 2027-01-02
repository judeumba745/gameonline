/* Duels entre amis : mises, invitations, parties en temps réel. Tout est vérifié côté serveur. */
const crypto = require('crypto');
const TERRAIN = 500, PREP = 2 * 60e3, TOUR = 3 * 60e3, INVIT = 30 * 60e3;

exports.installer = ({ gainGO, app, io, pool, databaseReady, findPlayerByToken, normalizePhone, emitWalletUpdate, players, E }) => {
  const duels = new Map();
  const ready = databaseReady.then(async () => {
    await pool.query('CREATE TABLE IF NOT EXISTS duels (id TEXT PRIMARY KEY, data JSONB NOT NULL)');
    for (const { data: d } of (await pool.query("SELECT data FROM duels WHERE data->>'status' IN ('invite','prep','play')")).rows) {
      if (d.status === 'play') d.until = Date.now() + TOUR;
      duels.set(d.id, d);
    }
  });
  const save = (d, db = pool) => db.query('INSERT INTO duels VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET data=$2', [d.id, JSON.stringify(d)]);

  /* Mouvement d’argent + état du duel dans la même transaction */
  async function money(d, ops) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      for (const [p, n, motif] of ops) {
        const col = n < 0 ? 'total_spent' : 'total_won';
        const r = await c.query(`UPDATE player_wallets SET points=points+$1, ${col}=${col}+$2, updated_at=CURRENT_TIMESTAMP WHERE phone=$3 AND points+$1>=0 RETURNING points`, [n, Math.abs(n), p.phone]);
        if (!r.rowCount) throw new Error(`Points insuffisants : ${p.nom}`);
        p.points = Number(r.rows[0].points);
        await c.query('INSERT INTO point_transactions (phone,type,points,reason) VALUES ($1,$2,$3,$4)', [p.phone, n < 0 ? 'debit' : 'win', Math.abs(n), motif]);
      }
      await save(d, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    for (const [p] of ops) await emitWalletUpdate(p.phone);
  }

  /* Dames 10x10 : prise obligatoire (avant et arrière), rafles, dame volante */
  function dames(b, color, only) {
    const own = v => !v ? null : (v % 2 ? 'red' : 'blue'), caps = [], quiet = [];
    b.forEach((v, i) => {
      if (own(v) !== color || (only != null && i !== only)) return;
      for (const [dr, dc] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        let r = Math.floor(i / 10) + dr, c = i % 10 + dc, pris = null;
        for (let k = 1; r >= 0 && r < 10 && c >= 0 && c < 10; k++, r += dr, c += dc) {
          const j = r * 10 + c;
          if (b[j]) { if (own(b[j]) === color || pris !== null) break; pris = j; if (v < 3 && k > 1) break; }
          else if (pris !== null) { caps.push([i, j, pris]); if (v < 3) break; }
          else if (v >= 3) quiet.push([i, j]);
          else { if (k === 1 && dr === (color === 'red' ? -1 : 1)) quiet.push([i, j]); break; }
        }
      }
    });
    return caps.length || only != null ? caps : quiet;
  }
  /* Échecs : interdit de laisser son roi en prise ; mat et pat détectés (sans roque ni prise en passant) */
  function enEchec(b, color) {
    const roi = b.indexOf(color === 'white' ? 'K' : 'k');
    return b.some((p, i) => p && E.chessColor(p) !== color && E.chessValidMove(b, i, roi, E.chessColor(p)));
  }
  const echecs = (b, color) => E.chessAllMoves(b, color).filter(m => {
    const t = b.slice(); t[m.to] = t[m.from]; t[m.from] = ''; return !enEchec(t, color);
  }).map(m => [m.from, m.to]);

  function legal(d) {
    const s = d.state, b = s.board, col = s.currentPlayer;
    if (d.game === 'billard') return [];
    if (d.game === 'dame') return dames(b, col, d.chain);
    if (d.game === 'echecs') return echecs(b, col);
    if (d.game === 'morpion') return b.flatMap((v, i) => v ? [] : [[i]]);
    return [0, 1, 2, 3, 4, 5, 6].filter(c => !b[0][c]).map(c => [c]);
  }
  function neuf(d) {
    const m = { gameType: d.game }; E.initializeMatchState(m);
    d.state = m.state; d.chain = null; d.coup = null; d.calme = 0; d.until = Date.now() + TOUR;
  }
  const couleurs = { dame: ['red', 'blue'], morpion: ['X', 'O'], puissance4: ['red', 'yellow'], echecs: ['white', 'black'], billard: ['a', 'b'] };
  const sideOf = (d, i) => couleurs[d.game][(i + d.manche) % 2];
  const indexTurn = d => [0, 1].find(i => sideOf(d, i) === d.state.currentPlayer);

  function vue(d, id) {
    const me = d.p.findIndex(p => p.id === id), v = { id: d.id, game: d.game, mise: d.mise, status: d.status, me, noms: d.p.map(p => p.nom), ids: d.p.map(p => p.id), soldes: d.p.map(p => p.points), reste: Math.max(0, Math.round((d.until - Date.now()) / 1000)), msg: d.msg, winner: d.winner, nuls: d.manche || 0 };
    if (d.state) { v.board = d.state.board; v.side = sideOf(d, me); v.tour = indexTurn(d) === me; v.score = d.state.score; v.coup = d.coup; v.moves = d.status === 'play' && v.tour ? legal(d) : []; }
    return v;
  }
  const diffuser = d => d.p.forEach(p => io.to('u:' + p.id).emit('duel:state', vue(d, p.id)));
  const occupe = id => [...duels.values()].some(d => d.p.some(p => p.id === id));

  async function finir(d, i, raison) {
    const next = { ...d, status: 'done', winner: i, msg: raison, fin: Date.now() };
    await money(next, [[d.p[i], 2 * d.mise, 'Gain duel ' + d.game]]);
    Object.assign(d, next); diffuser(d); duels.delete(d.id);
  }
  async function jouer(d, i, move) {
    if (d.status !== 'play' || indexTurn(d) !== i) throw new Error('Ce n’est pas votre tour.');
    if (d.game === 'billard') {
      const B = require('./public/billard-moteur'), s = d.state, a = Number(move?.[0]), f = Number(move?.[1]);
      if (!Number.isFinite(a) || !(f > 1 && f <= 16)) throw new Error('Tir invalide.');
      const moiC = s.currentPlayer, r = B.tirer(s.board, a, f);
      d.coup = { avant: s.board, a, f }; s.board = r.balles;
      s.score[moiC] = Math.max(0, s.score[moiC] + r.empoche - (r.faute ? 1 : 0));
      if (r.faute || !r.empoche) s.currentPlayer = sideOf(d, 1 - i);
      d.until = Date.now() + TOUR; d.msg = '';
      if (s.board.length === 1) {
        const x = s.score[sideOf(d, i)], y = s.score[sideOf(d, 1 - i)];
        if (x !== y) return finir(d, x > y ? i : 1 - i, 'Victoire sur la table');
        d.manche++; neuf(d); d.msg = 'Match nul : nouvelle partie !';
      }
      await save(d); return diffuser(d);
    }
    const m = legal(d).find(x => x[0] === move?.[0] && x[1] === move?.[1]);
    if (!m) throw new Error('Coup illégal.');
    const s = d.state, b = s.board, col = s.currentPlayer, autre = sideOf(d, 1 - i);
    let gagne = false, nul = false, garde = false;
    if (d.game === 'morpion') { b[m[0]] = col; const w = E.checkMorpionWinner(b); gagne = w === col; nul = w === 'draw'; }
    else if (d.game === 'puissance4') {
      const r = E.p4FreeRow(b, m[0]); b[r][m[0]] = col;
      gagne = E.p4Winner(b, r, m[0], col); nul = !gagne && b[0].every(Boolean);
    } else {
      const piece = b[m[0]], dame = d.game === 'dame';
      d.calme = (m[2] != null || (dame ? piece < 3 : b[m[1]] || piece.toLowerCase() === 'p')) ? 0 : d.calme + 1;
      b[m[1]] = piece; b[m[0]] = dame ? 0 : '';
      const rang = Math.floor(m[1] / (dame ? 10 : 8));
      if (dame) {
        if (m[2] != null) { b[m[2]] = 0; garde = dames(b, col, m[1]).length > 0; }
        d.chain = garde ? m[1] : null;
        if (!garde && ((piece === 1 && rang === 0) || (piece === 2 && rang === 9))) b[m[1]] = piece + 2;
      } else if ((piece === 'P' && rang === 0) || (piece === 'p' && rang === 7)) b[m[1]] = piece === 'P' ? 'Q' : 'q';
    }
    if (!garde) s.currentPlayer = autre;
    if (!garde && (d.game === 'dame' || d.game === 'echecs') && !legal(d).length) {
      if (d.game === 'dame' || enEchec(b, autre)) gagne = true; else nul = true;
    }
    if (!gagne && (d.calme >= 60 || (d.game === 'echecs' && b.filter(Boolean).length === 2))) nul = true;
    if (gagne) return finir(d, i, 'Victoire sur le terrain');
    d.until = Date.now() + TOUR; d.msg = '';
    if (nul) { d.manche++; neuf(d); d.msg = 'Match nul : nouvelle partie !'; }
    await save(d); diffuser(d);
  }

  async function inviter(moi, q) {
    const mise = Number(q.mise), num = String(q.phone || '').replace(/\D/g, '').slice(-9);
    const net = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    if (!couleurs[q.game]) throw new Error('Choisissez un jeu.');
    if (!Number.isInteger(mise) || mise < 1) throw new Error('Mise invalide.');
    /* soit un joueur choisi dans la liste des amis (cible = son id), soit nom + prénom + numéro saisis */
    const autre = q.cible
      ? players().find(p => String(p.id) === String(q.cible) && p.phone)
      : num.length === 9 && players().find(p => normalizePhone(p.phone || '').endsWith(num));
    if (!autre || (!q.cible && (net(autre.name) !== net(q.nom) || net(autre.firstname) !== net(q.prenom)))) throw new Error(q.cible ? 'Joueur introuvable.' : 'Aucun joueur ne correspond à ce nom, prénom et numéro.');
    const fiche = p => ({ id: String(p.id), phone: normalizePhone(p.phone), nom: `${p.firstname} ${p.name}` });
    const p = [fiche(moi), fiche(autre)];
    if (p[0].phone === p[1].phone) throw new Error('Vous ne pouvez pas vous inviter vous-même.');
    if (occupe(p[0].id)) throw new Error('Vous avez déjà un duel en cours ou en attente.');
    if (occupe(p[1].id)) throw new Error(`${p[1].nom} a déjà un duel en cours.`);
    /* pas le même jeu deux fois de suite entre ces deux joueurs (un match nul, lui, recommence tout seul) */
    const dernier = (await pool.query(`SELECT data->>'game' AS game FROM duels WHERE data->>'status'='done'
      AND ((data->'p'->0->>'id'=$1 AND data->'p'->1->>'id'=$2) OR (data->'p'->0->>'id'=$2 AND data->'p'->1->>'id'=$1))
      ORDER BY COALESCE(data->>'fin', data->>'until')::bigint DESC LIMIT 1`, [p[0].id, p[1].id])).rows[0];
    if (dernier?.game === q.game) throw new Error('Vous venez de jouer à ce jeu avec ce joueur. Choisissez un autre jeu.');
    const w = await pool.query('SELECT points FROM player_wallets WHERE phone=$1', [p[0].phone]);
    if (Number(w.rows[0]?.points || 0) < mise + TERRAIN) throw new Error(`Il vous faut ${mise + TERRAIN} points (mise + 500 de terrain).`);
    const w2 = await pool.query('SELECT points FROM player_wallets WHERE phone=$1', [p[1].phone]);
    if (Number(w2.rows[0]?.points || 0) < mise) throw new Error(`${p[1].nom} n’a pas assez de points pour cette mise.`);
    const d = { id: crypto.randomUUID(), game: q.game, mise, p, status: 'invite', manche: 0, until: Date.now() + INVIT };
    duels.set(d.id, d); await save(d); diffuser(d);
  }
  async function repondre(d, i, ok) {
    if (d.status !== 'invite') throw new Error('Invitation déjà traitée.');
    if (!ok) { d.status = 'annule'; d.msg = i ? 'Invitation refusée' : 'Invitation annulée'; await save(d); diffuser(d); duels.delete(d.id); return; }
    if (i !== 1) throw new Error('Seul l’invité peut accepter.');
    if ([...duels.values()].some(x => x !== d && x.status !== 'invite' && x.p.some(p => d.p.some(q => q.id === p.id)))) throw new Error('Un des joueurs est déjà en match.');
    const next = { ...d, status: 'prep', until: Date.now() + PREP };
    await money(next, [[d.p[0], -(d.mise + TERRAIN), 'Duel : mise + terrain'], [d.p[1], -d.mise, 'Duel : mise']]);
    if (gainGO) gainGO('terrain', TERRAIN, 'terrain:' + d.id);
    Object.assign(d, next); diffuser(d);
  }

  /* Liste des amis : tous les joueurs, du plus riche en points au plus pauvre */
  app.get('/api/duel/joueurs', async (req, res) => {
    try {
      const moi = findPlayerByToken(req.query.token);
      if (!moi) return res.status(401).json({ success: false, error: 'Connectez-vous d’abord.' });
      await ready;
      const monTel = normalizePhone(moi.phone || '');
      const pts = new Map((await pool.query('SELECT phone, points FROM player_wallets')).rows.map(r => [r.phone, Number(r.points)]));
      const photos = new Set((await pool.query('SELECT phone FROM player_avatars').catch(() => ({ rows: [] }))).rows.map(r => r.phone));
      const vus = new Set(), joueurs = [];
      for (const p of players()) {
        const tel = normalizePhone(p.phone || '');
        if (!tel || tel === monTel || vus.has(tel)) continue;
        vus.add(tel);
        joueurs.push({ id: String(p.id), prenom: p.firstname || '', nom: p.name || '', points: pts.get(tel) || 0, photo: photos.has(tel) });
      }
      joueurs.sort((a, b) => b.points - a.points || a.nom.localeCompare(b.nom));
      res.set('Cache-Control', 'no-store'); res.json({ success: true, joueurs });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
  });
  app.get('/api/duel/photo/:id', async (req, res) => {
    try {
      if (!findPlayerByToken(req.query.token)) return res.status(401).end();
      const p = players().find(x => String(x.id) === String(req.params.id));
      const r = p && await pool.query('SELECT image FROM player_avatars WHERE phone=$1', [normalizePhone(p.phone || '')]);
      const m = r && r.rows[0] && /^data:(image\/[a-z+]+);base64,(.+)$/.exec(r.rows[0].image);
      if (!m) return res.status(404).end();
      res.set('Content-Type', m[1]); res.set('Cache-Control', 'private, max-age=300');
      res.send(Buffer.from(m[2], 'base64'));
    } catch (e) { res.status(404).end(); }
  });

  /* une seule action à la fois : empêche les doubles paiements */
  let file = Promise.resolve();
  const enFile = fn => (file = file.then(() => ready).then(fn));

  io.on('connection', socket => {
    let id = null;
    const action = (nom, fn) => socket.on(nom, (q = {}) => enFile(async () => {
      const moi = findPlayerByToken(q.token);
      if (!moi) return;
      id = String(moi.id);
      const d = duels.get(q.id), i = d ? d.p.findIndex(p => p.id === id) : -1;
      await fn(moi, q, d, i);
    }).catch(e => { file = Promise.resolve(); socket.emit('duel:error', e.message); }));
    const exige = (d, i) => { if (!d || i < 0) throw new Error('Duel introuvable.'); };
    action('duel:hello', () => { socket.join('u:' + id); for (const d of duels.values()) if (d.p.some(p => p.id === id)) socket.emit('duel:state', vue(d, id)); });
    action('duel:invite', (moi, q) => inviter(moi, q));
    action('duel:answer', (moi, q, d, i) => { exige(d, i); return repondre(d, i, q.ok); });
    action('duel:move', (moi, q, d, i) => { exige(d, i); return jouer(d, i, q.move); });
    action('duel:quit', (moi, q, d, i) => { exige(d, i); if (d.status !== 'play') throw new Error('Le match n’a pas commencé.'); return finir(d, 1 - i, 'Abandon'); });
  });

  setInterval(() => enFile(async () => {
    for (const d of duels.values()) {
      if (Date.now() < d.until) continue;
      if (d.status === 'invite') await repondre(d, 0, false);
      else if (d.status === 'prep') { d.status = 'play'; neuf(d); await save(d); diffuser(d); }
      else await finir(d, 1 - indexTurn(d), 'Temps de jeu écoulé');
    }
  }).catch(e => { file = Promise.resolve(); console.error('duels:', e.message); }), 1000);
};
