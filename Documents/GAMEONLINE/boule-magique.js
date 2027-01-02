/*========================================================
BOULE MAGIQUE — abonnements + prédictions + remboursement 3 %
Installé depuis server.js (même principe que push.js).
Rien à configurer : les tables se créent toutes seules.
Pour changer un prix, une durée ou un délai : modifie seulement PLANS et MAGIC ci-dessous.
========================================================*/
const crypto = require('crypto');

/* ---------- Abonnements ---------- */
const PLANS = {
    jour:    { label: '1 jour',    jours: 1,  prix: 30000,  ms: 24 * 3600e3,      reapparaitMs: 60 * 60e3 },   /* la boule revient 1 h avant la fin */
    semaine: { label: '1 semaine', jours: 7,  prix: 150000,  ms: 7 * 24 * 3600e3,  reapparaitMs: 24 * 3600e3 }, /* la boule revient le dernier jour */
    mois:    { label: '1 mois',    jours: 30, prix: 500000, ms: 30 * 24 * 3600e3, reapparaitMs: 24 * 3600e3 }  /* la boule revient le dernier jour */
};

/* ---------- Réglages des prédictions ---------- */
const MAGIC = {
    remboursement: 0.03,            /* 3 % de la mise rendue à chaque manche perdue */
    aviatorAvantMs: 3000,           /* message 3 s avant le décollage */
    aviatorJuste: 0.7,              /* chaque manche : 70 % de chances que la boule soit juste (≈ 3,5 manches sur 5), 30 % qu'elle se trompe.
                                       Le tirage est indépendant à chaque manche : impossible de prévoir quelle manche sera fausse. */
    aviatorPlafond: 1.6,            /* la boule n'annonce jamais plus que ce multiplicateur (sinon un crash de 15x annoncé = la maison est ruinée).
                                       Suivre la boule à chaque manche rapporte ≈ +25 % pour 1,6 · +39 % pour 2,0 · +52 % pour 2,5 (70 % de manches justes, remboursement compris) */
    loterieSelection: 10,           /* la loterie montre 10 numéros à surveiller : le joueur en choisit 5 dans sa grille */
    loterieVraiesMin: 5,            /* parmi ces 10, 5 sont les vrais numéros tirés et 5 sont des leurres. */
    loterieVraiesMax: 5,            /* ⚠️ Avec 5 vrais, un joueur récupère en moyenne ~786 % de sa mise avec les gains actuels : baisse les gains de la loterie. */
    loterieTtlMs: 15 * 60e3,        /* le message loterie disparaît après 15 minutes */
    ttlMs: 5000,                    /* les messages disparaissent après 5 s */
    loterieFenetreMs: 60 * 60e3,    /* la loterie annonce dès 1 h avant le tirage... */
    loteriePasMs: 60 * 60e3,        /* ...une seule annonce par tirage (elle est rejouée aux joueurs qui arrivent pendant ses 15 minutes) */
    tournoiAvantMs: 5 * 60e3,       /* tournoi : prédiction du match 5 min avant son début */
    sportTtlMs: 15000,              /* paris sportifs : le message disparaît après 15 s (ou avec la croix) */
    sportNouveauxParHeure: 1,       /* nombre de nouveaux matchs étudiés à chaque message d'une heure */
    tz: 'Africa/Kinshasa'
};

const SALLES = ['aviator', 'loterie', 'sport', 'tournoi'];
const PORTEE = { tableau: SALLES, aviator: ['aviator'], loterie: ['loterie'] }; /* ce que reçoit chaque page */

const fmt = n => Number(n || 0).toLocaleString('fr-FR');
const virgule = x => Number(x).toFixed(2).replace('.', ',');
const pad2 = n => String(n).padStart(2, '0');

/* ---------- Petits outils de calcul ---------- */
const borne = (x, a, b) => Math.min(b, Math.max(a, x));
function poisson(k, l) { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; }

/* Forme d'une équipe sur ses derniers matchs (les plus récents comptent plus) */
function statsEquipe(rows, team, mu) {
    let w = 0, pts = 0, gf = 0, ga = 0; const forme = [];
    rows.forEach((r, i) => {
        const poids = 1 / (1 + 0.15 * i), dom = r.home === team;
        const f = dom ? r.hg : r.ag, c = dom ? r.ag : r.hg;
        w += poids; gf += f * poids; ga += c * poids; pts += (f > c ? 3 : f === c ? 1 : 0) * poids;
        if (i < 5) forme.push(f > c ? 'V' : f === c ? 'N' : 'D');
    });
    const n = rows.length;
    /* peu de matchs = on se rapproche de la moyenne (on ne s'emballe pas sur 3 résultats) */
    const rapprocher = v => (v * n + mu * 2) / (n + 2);
    return { n, ppg: w ? pts / w : 1.3, gf: rapprocher(w ? gf / w : mu), ga: rapprocher(w ? ga / w : mu), forme: forme.join('-') };
}

/* Probabilités 1 / X / 2 par la loi de Poisson (buts attendus de chaque équipe) */
function probasPoisson(lh, la) {
    let p1 = 0, pX = 0, p2 = 0;
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
        const p = poisson(i, lh) * poisson(j, la);
        if (i > j) p1 += p; else if (i === j) pX += p; else p2 += p;
    }
    const s = p1 + pX + p2;
    return { '1': p1 / s, 'X': pX / s, '2': p2 / s };
}

function installer(ctx) {
    const { app, io, pool, databaseReady } = ctx;
    const normalizePhone = ctx.normalizePhone;
    const actifs = new Map();            /* numéro -> fin d'abonnement (ms) pour les joueurs connectés */
    const tournoiAnnonces = new Set();
    let loterieDernier = { cle: 0, creneau: -1 };
    let loterieMsg = null;           /* dernière annonce loterie : { msg, jusqua } */
    let sportHeure = null;

    /*---------- Tables ----------*/
    const pret = databaseReady.then(async () => {
        await pool.query(`CREATE TABLE IF NOT EXISTS magic_subscriptions (
            id BIGSERIAL PRIMARY KEY, phone VARCHAR(30) NOT NULL, plan VARCHAR(20) NOT NULL, price BIGINT NOT NULL,
            started_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_magic_sub_phone ON magic_subscriptions(phone, expires_at)`);
        await pool.query(`CREATE TABLE IF NOT EXISTS magic_refunds (
            ref TEXT PRIMARY KEY, phone VARCHAR(30) NOT NULL, points BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`CREATE TABLE IF NOT EXISTS magic_loterie_plan (tirage TIMESTAMPTZ PRIMARY KEY, numeros INTEGER[] NOT NULL)`);
        await pool.query(`CREATE TABLE IF NOT EXISTS magic_sport (
            match_id TEXT PRIMARY KEY, day TEXT NOT NULL, pick VARCHAR(2) NOT NULL, confiance INT NOT NULL,
            detail TEXT, studied_at TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`CREATE TABLE IF NOT EXISTS magic_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
        console.log('🔮 Boule magique : tables prêtes');
    }).catch(e => console.error('Boule magique (tables) :', e.message));

    /*---------- Abonnement d'un joueur ----------*/
    async function statut(phone) {
        const plans = Object.keys(PLANS).map(id => ({ id, label: PLANS[id].label, jours: PLANS[id].jours, prix: PLANS[id].prix }));
        const r = await pool.query(`SELECT plan, expires_at FROM magic_subscriptions WHERE phone=$1 ORDER BY expires_at DESC LIMIT 1`, [phone]);
        if (!r.rowCount) return { success: true, actif: false, afficherBoule: true, plans };
        const exp = new Date(r.rows[0].expires_at).getTime();
        const plan = PLANS[r.rows[0].plan] || PLANS.jour;
        const restantMs = exp - Date.now();
        const actif = restantMs > 0;
        return {
            success: true, actif, plan: r.rows[0].plan, expiresAt: new Date(exp).toISOString(), restantMs: Math.max(0, restantMs),
            afficherBoule: !actif || restantMs <= plan.reapparaitMs, plans
        };
    }
    function joueurDuToken(token) {
        const p = ctx.findPlayerByToken(token);
        return p && p.phone ? { player: p, phone: normalizePhone(p.phone) } : null;
    }

    app.get('/api/magic/status', async (req, res) => {
        try {
            await pret;
            const j = joueurDuToken(req.query.token);
            if (!j) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
            const s = await statut(j.phone);
            if (s.actif) actifs.set(j.phone, new Date(s.expiresAt).getTime());
            res.json(s);
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });

    /* Matchs déjà étudiés par la boule (paris sportifs), réservés aux abonnés actifs */
    app.get('/api/magic/sport', async (req, res) => {
        try {
            await pret;
            const j = joueurDuToken(req.query.token);
            if (!j) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
            const s = await statut(j.phone);
            if (!s.actif) return res.json({ success: true, actif: false, predictions: [] });
            const r = await pool.query(
                `SELECT s.match_id, s.pick, s.confiance, m.home, m.away, m.league, m.kickoff
                   FROM magic_sport s JOIN foot_matches m ON m.id = s.match_id
                  WHERE m.status='open' AND m.kickoff > NOW() AND LEFT(m.id,3) <> 'tn_'
                  ORDER BY m.kickoff ASC LIMIT 100`);
            res.json({ success: true, actif: true, predictions: r.rows.map(x => ({
                matchId: x.match_id, pick: x.pick, confiance: x.confiance, home: x.home, away: x.away, league: x.league, kickoff: x.kickoff
            })) });
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });

    app.post('/api/magic/subscribe', async (req, res) => {
        const client = await pool.connect();
        try {
            await pret;
            const j = joueurDuToken(req.body.token);
            if (!j) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
            const plan = PLANS[String(req.body.plan || '')];
            if (!plan) return res.status(400).json({ success: false, error: 'Abonnement inconnu' });
            await ctx.ensureWallet(j.player);
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['magic:' + j.phone]); /* pas de double clic */
            const cur = (await client.query(`SELECT plan, expires_at FROM magic_subscriptions WHERE phone=$1 ORDER BY expires_at DESC LIMIT 1`, [j.phone])).rows[0];
            const maintenant = Date.now();
            const finActuelle = cur ? new Date(cur.expires_at).getTime() : 0;
            if (finActuelle > maintenant && finActuelle - maintenant > (PLANS[cur.plan] || PLANS.jour).reapparaitMs) {
                throw new Error('Votre abonnement est déjà actif. Vous pourrez le renouveler le jour de son expiration.');
            }
            const w = await client.query(
                `UPDATE player_wallets SET points = points - $1, total_spent = total_spent + $1, updated_at = CURRENT_TIMESTAMP
                 WHERE phone = $2 AND points >= $1 RETURNING points`, [plan.prix, j.phone]);
            if (!w.rowCount) throw new Error(`Points insuffisants : ${fmt(plan.prix)} pts requis.`);
            await client.query(`INSERT INTO point_transactions (phone, type, points, reason) VALUES ($1,'debit',$2,$3)`,
                [j.phone, plan.prix, `Abonnement boule magique (${plan.label})`]);
            /* un renouvellement s'ajoute à la suite : aucun temps perdu */
            const debut = new Date(Math.max(maintenant, finActuelle));
            const fin = new Date(debut.getTime() + plan.ms);
            await client.query(`INSERT INTO magic_subscriptions (phone, plan, price, started_at, expires_at) VALUES ($1,$2,$3,$4,$5)`,
                [j.phone, req.body.plan, plan.prix, debut, fin]);
            await client.query('COMMIT');
            if (ctx.gainGO) ctx.gainGO('abonnement', plan.prix, 'abo:' + j.phone + ':' + debut.getTime());
            actifs.set(j.phone, fin.getTime());
            await ctx.emitWalletUpdate(j.phone);
            const s = await statut(j.phone);
            io.in('magicphone:' + j.phone).emit('magic:status', s);
            res.json({ success: true, plan: req.body.plan, label: plan.label, expiresAt: fin.toISOString(), wallet: { points: Number(w.rows[0].points) } });
        } catch (e) {
            await client.query('ROLLBACK').catch(() => {});
            res.status(400).json({ success: false, error: e.message });
        } finally { client.release(); }
    });

    /*---------- Connexion temps réel : seuls les abonnés reçoivent les prédictions ----------*/
    io.on('connection', socket => {
        socket.on('magic:join', async (data, ack) => {
            const repondre = typeof ack === 'function' ? ack : () => {};
            try {
                await pret;
                const j = joueurDuToken(data && data.token);
                if (!j) return repondre({ ok: false });
                const s = await statut(j.phone);
                socket.data.magicPhone = j.phone;
                socket.data.magicPlayerId = String(j.player.id);
                socket.join('magicphone:' + j.phone); /* pour recevoir remboursement et changement d'abonnement */
                const salles = PORTEE[data && data.scope] || [];
                if (!s.actif) { SALLES.forEach(x => socket.leave('magic:' + x)); return repondre({ ok: false, actif: false }); }
                actifs.set(j.phone, new Date(s.expiresAt).getTime());
                salles.forEach(x => socket.join('magic:' + x));
                /* annonce loterie encore valable (15 min) : on la montre aussi à celui qui arrive maintenant */
                if (salles.includes('loterie') && loterieMsg && loterieMsg.jusqua > Date.now()) {
                    socket.emit('magic:prediction', Object.assign({}, loterieMsg.msg, { ttl: loterieMsg.jusqua - Date.now() }));
                }
                repondre({ ok: true, actif: true });
            } catch (e) { repondre({ ok: false }); }
        });
    });

    /* Envoie un message à tous les abonnés d'une salle (jamais à un abonnement expiré) */
    async function diffuser(jeu, message, filtre) {
        const socks = await io.in('magic:' + jeu).fetchSockets();
        const maintenant = Date.now();
        const m = Object.assign({ jeu, id: jeu + ':' + maintenant, ttl: MAGIC.ttlMs, closable: false }, message);
        for (const s of socks) {
            if (!((actifs.get(s.data.magicPhone) || 0) > maintenant)) continue;
            if (filtre && !filtre(s.data)) continue;
            s.emit('magic:prediction', m);
        }
    }

    /* Abonnement terminé : on retire le joueur des salles et la boule réapparaît chez lui */
    setInterval(async () => {
        const maintenant = Date.now();
        for (const [phone, fin] of actifs) {
            if (fin > maintenant) continue;
            actifs.delete(phone);
            try {
                io.in('magicphone:' + phone).socketsLeave(SALLES.map(x => 'magic:' + x));
                io.in('magicphone:' + phone).emit('magic:status', await statut(phone));
            } catch (e) { /* on réessaiera à la prochaine connexion */ }
        }
    }, 30000).unref();

    /*========================================================
    REMBOURSEMENT : 3 % de la mise à chaque manche perdue (abonné au moment du pari)
    "ref" est unique par manche : impossible de rembourser deux fois.
    ========================================================*/
    async function rembourser({ phone, mise, ref, jeu, at }) {
        await pret;
        phone = normalizePhone(phone);
        const montant = Math.floor(Number(mise) * MAGIC.remboursement);
        if (!phone || !(montant > 0)) return 0;
        const quand = at ? new Date(at) : new Date();
        const abo = await pool.query(`SELECT 1 FROM magic_subscriptions WHERE phone=$1 AND started_at <= $2 AND expires_at > $2 LIMIT 1`, [phone, quand]);
        if (!abo.rowCount) return 0;
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const ins = await client.query(`INSERT INTO magic_refunds (ref, phone, points) VALUES ($1,$2,$3) ON CONFLICT (ref) DO NOTHING RETURNING ref`, [ref, phone, montant]);
            if (!ins.rowCount) { await client.query('ROLLBACK'); return 0; }
            /* ce n'est pas un achat de points : on ne touche pas à total_added */
            const w = await client.query(`UPDATE player_wallets SET points = points + $1, updated_at = CURRENT_TIMESTAMP WHERE phone = $2 RETURNING points`, [montant, phone]);
            if (!w.rowCount) { await client.query('ROLLBACK'); return 0; }
            await client.query(`INSERT INTO point_transactions (phone, type, points, reason) VALUES ($1,'credit',$2,$3)`,
                [phone, montant, `Remboursement boule magique ${jeu} (3 %)`]);
            await client.query('COMMIT');
        } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
        finally { client.release(); }
        if (ctx.gainGO) ctx.gainGO('perdu', -montant, 'rembours:' + ref); /* les points rendus aux abonnés réduisent le gain de GameOnline */
        await ctx.emitWalletUpdate(phone);
        io.in('magicphone:' + phone).emit('magic:cashback', { jeu, points: montant });
        return montant;
    }

    /*========================================================
    AVIATOR : à 3 s du décollage, la boule annonce le point de crash de la manche
    ========================================================*/
    function analyseAviator(hist) {
        const h = hist.slice(0, 10);
        if (h.length < 3) return 'La boule étudie les premières manches...';
        const bas = h.filter(x => x < 2).length;
        const moy = h.reduce((a, b) => a + b, 0) / h.length;
        return `${bas}/${h.length} dernières manches sous 2x · moyenne ${virgule(moy)}x`;
    }
    function aviatorNouvelleManche(m) {
        const delai = Math.max(0, m.endsAt - Date.now() - MAGIC.aviatorAvantMs);
        setTimeout(() => {
            if (ctx.getAviatorManche() !== m || m.phase !== 'betting') return;
            /* Une manche sur ~3 : la boule se trompe. Chaque manche est tirée à part, donc rien ne permet de deviner laquelle. */
            const hasard = (min, max) => min + crypto.randomInt(0, 10001) / 10000 * (max - min);
            const plafond = MAGIC.aviatorPlafond;
            const juste = crypto.randomInt(0, 1000) < MAGIC.aviatorJuste * 1000;
            let prevu;
            if (juste) {
                prevu = m.crashPoint * hasard(0.88, 0.99);                 /* un peu sous le vrai crash */
            } else {
                prevu = m.crashPoint * hasard(1.15, 1.8);                  /* au-dessus du vrai crash : le joueur qui retire là perd */
                if (prevu > plafond || prevu <= m.crashPoint) prevu = hasard(1.2, plafond * 0.9);
            }
            prevu = Math.max(1, Math.min(plafond, Math.floor(prevu * 100) / 100));
            diffuser('aviator', {
                titre: 'Aviator',
                texte: `Manche n°${m.num} : crash prévu à ${virgule(prevu)}x`,
                analyse: `La boule peut se tromper (environ 1 à 2 fois sur 5) · ${analyseAviator(ctx.aviatorHistorique)}`
            }).catch(() => {});
        }, delai);
    }
    function aviatorCrash(m) {
        m.mises.forEach((x, phone) => {
            if (x.attente || x.retire) return;
            rembourser({ phone, mise: x.mise, ref: `aviator:${m.uid}:${phone}`, jeu: 'Aviator' })
                .catch(e => console.error('Boule magique remboursement aviator :', e.message));
        });
    }

    /*========================================================
    LOTERIE : la boule montre une sélection de numéros (une partie seulement est vraie), 1 h avant puis toutes les 5 min
    ========================================================*/
    async function numerosLoterie(tirage) {
        await pret;
        const t = new Date(tirage);
        const lu = await pool.query(`SELECT numeros FROM magic_loterie_plan WHERE tirage=$1`, [t]);
        const max = ctx.LOTERIE_BOULES || 40;
        if (lu.rowCount && lu.rows[0].numeros.every(n => n >= 1 && n <= max)) return lu.rows[0].numeros;
        if (lu.rowCount) { /* ancien plan fait pour 90 boules : on le refait pour 1 à 40 */
            await pool.query(`UPDATE magic_loterie_plan SET numeros=$2 WHERE tirage=$1`, [t, ctx.tirerLoterie()]);
            return (await pool.query(`SELECT numeros FROM magic_loterie_plan WHERE tirage=$1`, [t])).rows[0].numeros;
        }
        await pool.query(`INSERT INTO magic_loterie_plan (tirage, numeros) VALUES ($1,$2) ON CONFLICT (tirage) DO NOTHING`, [t, ctx.tirerLoterie()]);
        return (await pool.query(`SELECT numeros FROM magic_loterie_plan WHERE tirage=$1`, [t])).rows[0].numeros;
    }
    /* Sélection à surveiller : quelques vrais numéros + des leurres. Toujours la même pour un tirage donné. */
    function selectionLoterie(tirage, numeros) {
        const max = ctx.LOTERIE_BOULES || 40;
        const rang = (n, sel) => crypto.createHash('sha256').update('magic-loterie:' + sel + ':' + tirage.getTime() + ':' + numeros.join(',') + ':' + n).digest().readUInt32BE(0);
        const nbVraies = MAGIC.loterieVraiesMin + (rang(0, 'n') % (MAGIC.loterieVraiesMax - MAGIC.loterieVraiesMin + 1));
        const vraies = numeros.slice().sort((a, b) => rang(a, 'v') - rang(b, 'v')).slice(0, nbVraies);
        const autres = [];
        for (let n = 1; n <= max; n++) if (!numeros.includes(n)) autres.push(n);
        const leurres = autres.sort((a, b) => rang(a, 'l') - rang(b, 'l')).slice(0, MAGIC.loterieSelection - vraies.length);
        return vraies.concat(leurres).sort((a, b) => a - b);
    }
    async function annoncerLoterie() {
        const prochain = ctx.loterieProchainTirage();
        const reste = prochain.getTime() - Date.now();
        if (reste > MAGIC.loterieFenetreMs || reste <= 0) return;
        const creneau = Math.floor((MAGIC.loterieFenetreMs - reste) / MAGIC.loteriePasMs);
        if (loterieDernier.cle === prochain.getTime() && loterieDernier.creneau >= creneau) return;
        loterieDernier = { cle: prochain.getTime(), creneau };
        const numeros = await numerosLoterie(prochain);
        const derniers = await pool.query(`SELECT numeros FROM loterie_draws ORDER BY tirage DESC LIMIT 10`);
        const freq = {};
        derniers.rows.forEach(r => r.numeros.forEach(n => { freq[n] = (freq[n] || 0) + 1; }));
        const chauds = Object.keys(freq).sort((a, b) => freq[b] - freq[a] || a - b).slice(0, 3).map(Number);
        const heure = (prochain.getUTCHours() + 1) % 24;
        const msg = {
            titre: 'Loterie',
            texte: `Tirage de ${pad2(heure)}h : ${selectionLoterie(prochain, numeros).map(pad2).join(' · ')}`,
            analyse: `${MAGIC.loterieVraiesMin === MAGIC.loterieVraiesMax ? MAGIC.loterieVraiesMin : 'Au moins ' + MAGIC.loterieVraiesMin} de ces ${MAGIC.loterieSelection} numéros seront tirés · choisissez tes 5 boules dans ta grille` + (derniers.rowCount >= 3 ? ` · les plus sorties récemment : ${chauds.map(pad2).join(', ')}` : ''),
            ttl: MAGIC.loterieTtlMs, closable: true
        };
        loterieMsg = { msg: Object.assign({ jeu: 'loterie', id: 'loterie:' + prochain.getTime() }, msg), jusqua: Date.now() + MAGIC.loterieTtlMs };
        await diffuser('loterie', msg);
    }

    /*========================================================
    TOURNOI : avant chaque match, la boule désigne le favori
    Force d'un joueur = ses résultats en tournoi (70 %) + son entraînement contre l'IA sur ce jeu, 30 jours (30 %)
    ========================================================*/
    async function forceJoueur(p, jeu) {
        const base = ctx.forceDepuisForme(await ctx.formeJoueur(p.id));
        let n = 0;
        if (p.phone) {
            const r = await pool.query(`SELECT COUNT(*) AS n FROM point_transactions WHERE phone=$1 AND type='debit' AND reason=$2 AND created_at > NOW() - INTERVAL '30 days'`,
                [normalizePhone(p.phone), `Partie ${jeu} contre IA`]);
            n = Number(r.rows[0].n);
        }
        return { force: 0.7 * base + 0.3 * (0.25 + 0.75 * Math.min(1, n / 30)), parties: n };
    }
    async function annoncerTournoi() {
        const t = ctx.getTournament();
        if (!t || t.status !== 'running') return;
        const maintenant = Date.now();
        for (const m of t.matches) {
            if (m.played || m.started || m.bye || !m.originalP1 || !m.originalP2 || m.originalP1.isAI || m.originalP2.isAI) continue;
            const reste = new Date(m.datetime).getTime() - maintenant;
            if (reste > MAGIC.tournoiAvantMs || reste < -60000 || tournoiAnnonces.has(m.id)) continue;
            tournoiAnnonces.add(m.id);
            const [a, b] = await Promise.all([forceJoueur(m.originalP1, m.gameType), forceJoueur(m.originalP2, m.gameType)]);
            const pA = a.force / (a.force + b.force);
            const favoriEstA = pA >= 0.5;
            const conf = Math.round(borne(Math.max(pA, 1 - pA), 0.5, 0.92) * 100);
            const fav = ctx.nomAffiche(favoriEstA ? m.originalP1 : m.originalP2);
            await diffuser('tournoi', {
                titre: `Tournoi · ${ctx.NOM_JEU[m.gameType] || m.gameType} · Round ${m.round}`,
                texte: `${ctx.nomAffiche(m.originalP1)} vs ${ctx.nomAffiche(m.originalP2)} : ${fav} gagnera (${conf} %)`,
                analyse: `Forme en tournoi + entraînement contre l'IA (${a.parties} / ${b.parties} parties en 30 jours)`
            }, d => !ctx.isPlayerInMatch(m, d.magicPlayerId)); /* les deux joueurs du match ne reçoivent pas ce message */
        }
        if (tournoiAnnonces.size > 500) tournoiAnnonces.clear();
    }

    /*========================================================
    PARIS SPORTIFS : un nouveau match étudié chaque heure, la liste du jour s'allonge à chaque message
    Réflexion : forme récente pondérée + buts marqués/encaissés (loi de Poisson) + confrontations directes + cotes du marché
    ========================================================*/
    async function etudierMatch(m, mu) {
        const rows = async team => (await pool.query(`SELECT home, away, hg, ag FROM foot_history WHERE home=$1 OR away=$1 ORDER BY played DESC LIMIT 8`, [team])).rows;
        const [rh, ra] = await Promise.all([rows(m.home), rows(m.away)]);
        const H = statsEquipe(rh, m.home, mu), A = statsEquipe(ra, m.away, mu);
        const lh = borne(H.gf * A.ga / mu * 1.10, 0.25, 4), la = borne(A.gf * H.ga / mu * 0.92, 0.2, 4); /* avantage du terrain pour l'équipe à domicile */
        let p = probasPoisson(lh, la);
        /* confrontations directes */
        const duel = (await pool.query(`SELECT home, hg, ag FROM foot_history WHERE (home=$1 AND away=$2) OR (home=$2 AND away=$1) ORDER BY played DESC LIMIT 5`, [m.home, m.away])).rows;
        if (duel.length >= 2) {
            let ph = 0, pa = 0;
            duel.forEach(d => { const gh = d.home === m.home ? d.hg : d.ag, ga = d.home === m.home ? d.ag : d.hg; ph += gh > ga ? 3 : gh === ga ? 1 : 0; pa += ga > gh ? 3 : gh === ga ? 1 : 0; });
            const nud = borne((ph - pa) / duel.length * 0.02, -0.05, 0.05);
            p = { '1': Math.max(0.01, p['1'] + nud), 'X': p['X'], '2': Math.max(0.01, p['2'] - nud) };
        }
        /* cotes du marché (flux externe si configuré, sinon cotes du serveur) */
        const oh = Number(m.odd_home), od = m.odd_draw == null ? null : Number(m.odd_draw), oa = Number(m.odd_away);
        if (oh > 1 && oa > 1 && od > 1) {
            const inv = { '1': 1 / oh, 'X': 1 / od, '2': 1 / oa }, s = inv['1'] + inv['X'] + inv['2'];
            p = { '1': 0.55 * p['1'] + 0.45 * inv['1'] / s, 'X': 0.55 * p['X'] + 0.45 * inv['X'] / s, '2': 0.55 * p['2'] + 0.45 * inv['2'] / s };
        }
        const t = p['1'] + p['X'] + p['2']; p = { '1': p['1'] / t, 'X': p['X'] / t, '2': p['2'] / t };
        let pick = p['1'] >= p['2'] ? '1' : '2';
        if (p['X'] >= 0.26 && p[pick] - p['X'] < 0.05) pick = 'X'; /* écart trop mince : la boule voit un nul */
        return { pick, confiance: Math.round(p[pick] * 100), detail: `${m.home} (${H.forme || '—'}) · ${m.away} (${A.forme || '—'})` };
    }
    async function annoncerSport() {
        const cle = new Date().toLocaleString('sv-SE', { timeZone: MAGIC.tz }).slice(0, 13); /* "2026-12-12 15" */
        if (sportHeure === null) {
            const r = await pool.query(`SELECT value FROM magic_state WHERE key='sport_heure'`);
            sportHeure = r.rowCount ? r.rows[0].value : '';
        }
        if (sportHeure === cle) return;
        const jour = cle.slice(0, 10);
        const { debut, fin } = ctx.footDayBounds(jour);
        const moy = await pool.query(`SELECT AVG(hg) AS h, AVG(ag) AS a FROM foot_history`);
        const mu = borne((Number(moy.rows[0].h || 1.4) + Number(moy.rows[0].a || 1.2)) / 2, 0.9, 1.8);
        const nouveaux = await pool.query(
            `SELECT m.* FROM foot_matches m
             WHERE m.status='open' AND m.kickoff > NOW() AND m.kickoff >= $1 AND m.kickoff < $2 AND LEFT(m.id,3) <> 'tn_'
               AND NOT EXISTS (SELECT 1 FROM magic_sport s WHERE s.match_id = m.id)
             ORDER BY m.kickoff ASC LIMIT $3`, [debut, fin, MAGIC.sportNouveauxParHeure]);
        for (const m of nouveaux.rows) {
            const e = await etudierMatch(m, mu);
            await pool.query(`INSERT INTO magic_sport (match_id, day, pick, confiance, detail) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (match_id) DO NOTHING`,
                [m.id, jour, e.pick, e.confiance, e.detail]);
        }
        const liste = await pool.query(
            `SELECT s.pick, s.confiance, s.detail, m.home, m.away FROM magic_sport s JOIN foot_matches m ON m.id = s.match_id
             WHERE s.day=$1 AND m.status='open' AND m.kickoff > NOW() ORDER BY s.studied_at ASC, m.kickoff ASC`, [jour]);
        if (!liste.rowCount) return; /* rien d'étudié pour l'instant : on réessayez au prochain tour */
        sportHeure = cle;
        await pool.query(`INSERT INTO magic_state (key, value) VALUES ('sport_heure',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [cle]);
        await diffuser('sport', {
            titre: 'Paris sportifs',
            lignes: liste.rows.map(r => `${r.home} vs ${r.away} : ${r.pick === 'X' ? 'Nul' : r.pick} (${r.confiance} %)`),
            analyse: '1 = victoire à domicile · 2 = victoire à l\'extérieur',
            ttl: MAGIC.sportTtlMs, closable: true
        });
    }

    /*---------- Horloge des annonces ----------*/
    let occupe = { loterie: false, tournoi: false, sport: false };
    function tour(nom, fn) {
        if (occupe[nom]) return;
        occupe[nom] = true;
        fn().catch(e => console.error('Boule magique (' + nom + ') :', e.message)).finally(() => { occupe[nom] = false; });
    }
    pret.then(() => setInterval(() => {
        tour('loterie', annoncerLoterie);
        tour('tournoi', annoncerTournoi);
        tour('sport', annoncerSport);
    }, 15000));

    return { aviatorNouvelleManche, aviatorCrash, rembourser, numerosLoterie };
}

module.exports = { installer, PLANS, MAGIC };
