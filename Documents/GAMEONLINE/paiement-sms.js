/*========================================================
ACHAT DE POINTS AUTOMATIQUE par SMS de transaction
Installé depuis server.js (même principe que boule-magique.js).

Fonctionnement :
 1. Le téléphone qui a la SIM de paiement transfère chaque SMS reçu vers  POST /api/paiement/sms
    (application "SMS Forwarder" ou équivalent, avec le code secret PAIEMENT_SECRET).
 2. AUTOMATIQUE : dès que le SMS « OrangeMoney » arrive, le serveur lit le MONTANT et le NUMÉRO de celui qui a payé,
    retrouve le compte du joueur qui a ce numéro et ajoute les points (en 1-4 secondes). Le joueur n'a rien à faire.
 3. SECOURS : si les points tardent, le joueur colle son message de transaction dans « Acheter » ; le serveur retrouve le SMS
    reçu sur ta SIM (jamais le montant écrit dans le texte collé par le joueur). Un identifiant ne marche qu'UNE seule fois.
 4. INSISTANCE : le serveur répond une erreur (le Forwarder réessayez) dès qu'un SMS n'a pas pu être enregistré,
    et un balayage toutes les 5 s retente de créditer tout paiement reçu mais pas encore attribué.

À définir sur Render (Environment) :
   PAIEMENT_SECRET = un long code secret que tu inventes (ex : 40 caractères au hasard)
   PAIEMENT_NUMERO_VODACOM = votre numéro M-Pesa (ex : 0812345678), pour qu'il ne soit jamais pris pour celui d'un client

VODACOM / M-PESA : installe le même « SMS Forwarder » sur le téléphone qui a la SIM Vodacom, avec la même adresse
   POST /api/paiement/sms et le même secret. Les SMS de M-Pesa sont lus comme ceux d'Orange Money.
========================================================*/
const crypto = require('crypto');

const REGLAGES = {
    pointsParCdf: 1,                 /* 100 CDF = 100 pts · 1000 CDF = 1000 pts · 10000 CDF = 10000 pts */
    minCdf: 100,                     /* en dessous : refusé */
    maxCdf: 5000000,                 /* au-dessus : refusé (sécurité, à valider à la main) */
    validiteMs: 3 * 24 * 3600e3,     /* un SMS reçu depuis plus de 3 jours ne peut plus être utilisé */
    numeroMarchand: '891041916',     /* votre numéro Orange Money (9 derniers chiffres) : jamais pris pour celui du client */
    numeroMarchandVodacom: String(process.env.PAIEMENT_NUMERO_VODACOM || '').replace(/\D/g, '').slice(-9), /* votre numéro M-Pesa (Vodacom), à mettre dans Render : PAIEMENT_NUMERO_VODACOM */
    expediteurs: ['orangemoney', 'mpesa', 'vodacom', 'vodacash'],   /* Orange Money + M-Pesa (Vodacom) */    /* seuls les SMS envoyés par ces expéditeurs sont acceptés (nom affiché en haut du SMS, sans espaces ni majuscules).
                                        Un joueur qui t'écrit un faux SMS depuis son numéro est donc refusé. */
    verifierNumeroClient: true,      /* le numéro qui a payé (écrit dans le SMS) doit être le numéro du compte du joueur.
                                        Mets false si tes joueurs paient souvent depuis le téléphone d'un proche. */
    attenteSmsMs: 25000,             /* si le SMS n'est pas encore arrivé, on patiente jusqu'à 25 s avant de répondre */
    balayageMs: 5000,                /* toutes les 5 s : on retente de créditer les paiements reçus mais pas encore attribués */
    essaisRatesMax: 5,               /* 5 essais ratés... */
    essaisRatesFenetreMs: 10 * 60e3  /* ...en 10 minutes = blocage temporaire */
};

/*---------- Lecture d'un SMS de transaction ----------*/
/* Orange Money RDC : « Vous avez recu 200.00 CDF de 0841482424 NOM . Nouveau solde: 605.00 CDF . Ref: PP260611.1518.B08841 » */
const TXT_ENTRANT = /^\s*vous avez re[cç]u\s+\d[\s\S]*\bref\s*:\s*PP\d{6}\.\d{4}\.[A-Z0-9]+/i;
/* M-Pesa (Vodacom RDC) : « ... Vous avez reçu 5000.00 CDF de 0812345678 NOM ... » (le format exact peut varier : on reste souple,
   mais il faut toujours un montant en CDF + un identifiant de transaction + la formule « vous avez reçu / you have received ») */
const TXT_ENTRANT_MPESA = /(vous avez re[cç]u|you have received|vous recevez|r[ée]ception de)\s+(?:de\s+)?[\s\S]{0,40}?\d/i;
const TXT_SORTANT = /vous avez envoy|you have sent|you sent|retrait|withdraw|vous avez pay|achat de cr[ée]dit|vous avez transf/i;

function lireMontant(brut) {
    let t = String(brut).trim().replace(/['\s\u00a0]/g, '');
    if (/^\d{1,3}([.,]\d{3})+([.,]\d{1,2})?$/.test(t)) {            /* 1.000 · 1,000.50 · 10.000,00 */
        const dec = t.match(/[.,]\d{1,2}$/);
        if (dec && dec[0].length <= 3) t = t.slice(0, -dec[0].length);
        t = t.replace(/[.,]/g, '');
    } else if (/^\d+[.,]\d{1,2}$/.test(t)) {                           /* 1000,00 · 150.5 */
        t = t.replace(/[.,]\d{1,2}$/, '');
    } else t = t.replace(/[.,]/g, '');
    const n = parseInt(t, 10);
    return Number.isFinite(n) ? n : null;
}

function lireSms(texte) {
    const t = String(texte || '').replace(/\r/g, '\n').slice(0, 2000);
    const res = { txId: null, montant: null, devise: null, numero: null, entrant: false, dateId: null };

    /* --- montant + devise (CDF / FC acceptés, USD reconnu pour être refusé) --- */
    const NUM = '(\\d{1,3}(?:[ .,\'\\u00a0]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)';
    const DEV = '(CDF|FC|F\\.?C\\.?|FCFA|XAF|XOF|USD|\\$|EUR)';
    const reApres = new RegExp(NUM + '\\s*' + DEV + '(?![A-Za-z])', 'gi');
    const reAvant = new RegExp('(?<![A-Za-z])' + DEV + '\\s*' + NUM, 'gi');
    const trouves = [];
    let m;
    while ((m = reApres.exec(t))) trouves.push({ i: m.index, n: m[1], d: m[2] });
    while ((m = reAvant.exec(t))) trouves.push({ i: m.index, n: m[2], d: m[1] });
    trouves.sort((a, b) => a.i - b.i);
    if (trouves.length) {
        /* le montant reçu : celui qui suit « reçu / montant / amount / dépôt », sinon le premier du message */
        let choisi = trouves[0];
        const motCle = /(re[cç]u|received|montant|amount|d[ée]p[ôo]t|deposit|cr[ée]dit)/gi;
        let k;
        while ((k = motCle.exec(t))) {
            const apres = trouves.find(x => x.i >= k.index && x.i - k.index < 60);
            if (apres) { choisi = apres; break; }
        }
        res.montant = lireMontant(choisi.n);
        const d = choisi.d.toUpperCase().replace(/\./g, '');
        res.devise = d === '$' ? 'USD' : (d === 'FC' ? 'CDF' : d);
    }

    /* --- identifiant de transaction --- */
    const etiquette = /(?:\bid\b|\btrans(?:action)?\b|\btxn?\b|\bref(?:erence|[ée]rence)?\b|\br[ée]f\b|\bn[°o]\b)\s*(?:de\s+)?(?:la\s+)?(?:transaction|trans|txn|tx|id|ref|r[ée]f[ée]rence|no|n[°o]|number)?\s*[:#=\-]?\s*([A-Za-z0-9][A-Za-z0-9._\-]{5,39})/gi;
    let candidat = null;
    while ((m = etiquette.exec(t))) {
        const v = m[1];
        if (/\d/.test(v) && !/^(0|\+?243)\d{8,12}$/.test(v)) { candidat = v; break; }
    }
    if (!candidat) {
        const seul = t.trim();
        if (/^[A-Za-z0-9][A-Za-z0-9._\-]{5,39}$/.test(seul) && /\d/.test(seul)) candidat = seul;      /* le joueur colle seulement l'identifiant */
    }
    if (!candidat) {                                                                                  /* à défaut : un code mélangeant lettres et chiffres */
        const mots = t.match(/\b[A-Za-z0-9]{8,30}\b/g) || [];
        candidat = mots.find(w => /[A-Za-z]/.test(w) && /\d/.test(w)) || null;
    }
    if (candidat) res.txId = candidat.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (res.txId && res.txId.length < 6) res.txId = null;

    /* --- numéro de celui qui a payé (si le SMS le montre) --- */
    const nums = (t.match(/(?:\+?243|0)?[\s.\-]?([89]\d{8})\b/g) || []).map(x => x.replace(/\D/g, '').slice(-9));
    res.numero = nums.find(n => n !== REGLAGES.numeroMarchand && n !== REGLAGES.numeroMarchandVodacom) || null;

    res.entrant = (TXT_ENTRANT.test(t) || (TXT_ENTRANT_MPESA.test(t) && !!res.txId && res.devise === 'CDF')) && !TXT_SORTANT.test(t);

    /* date écrite dans la référence (PP260611.1518 = 11/06/2026 à 15h18, heure de Kinshasa) */
    const dm = res.txId && String(candidat).match(/^[A-Za-z]{2}(\d{2})(\d{2})(\d{2})\.?(\d{2})(\d{2})/);
    if (dm) res.dateId = Date.UTC(2000 + +dm[1], +dm[2] - 1, +dm[3], +dm[4] - 1, +dm[5]);
    return res;
}

function installer(ctx) {
    const { app, pool, databaseReady, normalizePhone, findPlayerByToken, ensureWallet, emitWalletUpdate } = ctx;
    const express = ctx.express;
    const secret = String(process.env.PAIEMENT_SECRET || '');
    if (!secret || secret.length < 16) console.warn('⚠️ PAIEMENT_SECRET absent ou trop court : le téléphone ne pourra pas envoyer les SMS de paiement. Définis-le sur Render.');

    const pret = databaseReady.then(async () => {
        await pool.query(`CREATE TABLE IF NOT EXISTS sms_paiements (
            id BIGSERIAL PRIMARY KEY, tx_id TEXT NOT NULL UNIQUE, montant BIGINT, devise VARCHAR(10), expediteur VARCHAR(20),
            entrant BOOLEAN NOT NULL DEFAULT FALSE, texte TEXT, recu_le TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            utilise_par VARCHAR(30), utilise_le TIMESTAMPTZ, points BIGINT)`);
        await pool.query(`CREATE TABLE IF NOT EXISTS sms_non_lus (id BIGSERIAL PRIMARY KEY, texte TEXT, de VARCHAR(40), recu_le TIMESTAMPTZ DEFAULT NOW())`);
        await pool.query(`ALTER TABLE sms_non_lus ADD COLUMN IF NOT EXISTS raison TEXT`);
        /* le joueur a collé son message avant que le SMS arrive : on s'en souvient pour créditer dès qu'il arrive */
        await pool.query(`CREATE TABLE IF NOT EXISTS sms_attentes (id BIGSERIAL PRIMARY KEY, tx_id TEXT NOT NULL, phone VARCHAR(30) NOT NULL,
            cree_le TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (tx_id, phone))`);
        console.log('💬 Achat de points par SMS : tables prêtes');
    }).catch(e => console.error('Achat par SMS (tables) :', e.message));

    const egal = (a, b) => {
        const x = Buffer.from(String(a)), y = Buffer.from(String(b));
        return x.length === y.length && crypto.timingSafeEqual(x, y);
    };
    const parForm = express && express.urlencoded ? express.urlencoded({ extended: false, limit: '100kb' }) : (req, res, next) => next();

    const parTexte = express && express.text ? express.text({ type: ['text/plain', 'application/octet-stream'], limit: '100kb' }) : (req, res, next) => next();
    const CLES_TEXTE = ['message', 'text', 'body', 'content', 'sms', 'msg', 'messageBody', 'smsBody'];
    const CLES_DE = ['from', 'sender', 'address', 'number', 'originatingAddress', 'source', 'phone', 'title'];
    const premier = (o, cles) => { for (const k of cles) { const v = o && o[k]; if (typeof v === 'string' && v.trim()) return v; } return ''; };
    /* les applis de transfert n'appellent pas toujours les champs pareil : on cherche le texte et l'expéditeur un peu partout */
    function extraire(brut, secret) {
        let b = brut;
        if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = { message: b }; } }
        if (!b || typeof b !== 'object') b = {};
        let texte = premier(b, CLES_TEXTE), de = premier(b, CLES_DE);
        if (!texte || !de) {
            for (const v of Object.values(b)) {
                if (v && typeof v === 'object' && !Array.isArray(v)) {
                    texte = texte || premier(v, CLES_TEXTE);
                    de = de || premier(v, CLES_DE);
                }
            }
        }
        if (!texte) {
            const autres = Object.entries(b).filter(([k, v]) => typeof v === 'string' && !/secret|key|token/i.test(k) && v !== secret).map(x => x[1]);
            texte = autres.sort((x, y) => y.length - x.length)[0] || '';
        }
        return { texte: String(texte).slice(0, 2000), de: String(de).slice(0, 40), cles: Object.keys(b).slice(0, 20) };
    }

    /*---------- Crédit des points (utilisé par l'automatique ET par le secours) ----------*/
    const cdfValide = l => l.devise === 'CDF' && Number.isInteger(Number(l.montant)) && Number(l.montant) >= REGLAGES.minCdf && Number(l.montant) <= REGLAGES.maxCdf;
    /* verrou sur la ligne du SMS : impossible de créditer deux fois, même si l'automatique et le joueur arrivent ensemble */
    async function crediter(txId, phone, libelle) {
        const client = await pool.connect();
        const non = (code, error) => ({ ok: false, code, error });
        try {
            await client.query('BEGIN');
            const s = await client.query(`SELECT * FROM sms_paiements WHERE tx_id=$1 FOR UPDATE`, [txId]);
            if (!s.rowCount) { await client.query('ROLLBACK'); return non(404, 'Transaction introuvable'); }
            const l = s.rows[0];
            if (l.utilise_par) { await client.query('ROLLBACK'); return non(409, 'Cette transaction a déjà été utilisée.'); }
            if (!l.entrant) { await client.query('ROLLBACK'); return non(400, 'Ce message n\'est pas un paiement reçu.'); }
            if (Date.now() - new Date(l.recu_le).getTime() > REGLAGES.validiteMs) { await client.query('ROLLBACK'); return non(410, 'Cette transaction est trop ancienne. Contacte l\'administrateur.'); }
            if (l.devise !== 'CDF') { await client.query('ROLLBACK'); return non(400, 'Seuls les paiements en CDF (francs congolais) sont acceptés automatiquement.'); }
            const montant = Number(l.montant);
            if (!Number.isInteger(montant) || montant < REGLAGES.minCdf) { await client.query('ROLLBACK'); return non(400, `Montant minimum : ${REGLAGES.minCdf} CDF.`); }
            if (montant > REGLAGES.maxCdf) { await client.query('ROLLBACK'); return non(400, 'Montant trop élevé pour une validation automatique. Contacte l\'administrateur.'); }
            const points = montant * REGLAGES.pointsParCdf;
            const w = await client.query(
                `UPDATE player_wallets SET points = points + $1, total_added = total_added + $1, updated_at = CURRENT_TIMESTAMP WHERE phone=$2 RETURNING points`,
                [points, phone]);
            if (!w.rowCount) { await client.query('ROLLBACK'); return non(404, 'Portefeuille introuvable'); }
            await client.query(`UPDATE sms_paiements SET utilise_par=$2, utilise_le=NOW(), points=$3 WHERE tx_id=$1`, [txId, phone, points]);
            await client.query(`INSERT INTO point_transactions (phone, type, points, reason) VALUES ($1,'credit',$2,$3)`, [phone, points, libelle + txId]);
            await client.query('COMMIT');
            emitWalletUpdate(phone).catch(() => {});
            return { ok: true, points, montant, solde: Number(w.rows[0].points) };
        } catch (e) {
            try { await client.query('ROLLBACK'); } catch (x) {}
            throw e;
        } finally { client.release(); }
    }

    /* AUTOMATIQUE : le SMS est arrivé -> on trouve le joueur grâce au numéro écrit dans le SMS et on crédite */
    async function tenterAuto(txId) {
        const r = await pool.query(`SELECT tx_id, montant, devise, expediteur, entrant, recu_le, utilise_par FROM sms_paiements WHERE tx_id=$1`, [txId]);
        if (!r.rowCount) return null;
        const l = r.rows[0];
        if (l.utilise_par || !l.entrant || !cdfValide(l)) return null;
        if (Date.now() - new Date(l.recu_le).getTime() > REGLAGES.validiteMs) return null;
        let phone = null;
        if (l.expediteur) {
            const w = await pool.query(
                `SELECT phone FROM player_wallets WHERE RIGHT(regexp_replace(phone, '[^0-9]', '', 'g'), 9) = $1 ORDER BY updated_at DESC LIMIT 1`, [l.expediteur]);
            if (w.rowCount) phone = w.rows[0].phone;
        }
        /* paiement fait depuis le téléphone d'un proche : seulement si tu as mis verifierNumeroClient à false */
        if (!phone && !REGLAGES.verifierNumeroClient) {
            const a = await pool.query(`SELECT phone FROM sms_attentes WHERE tx_id=$1 ORDER BY id LIMIT 1`, [txId]);
            if (a.rowCount) phone = a.rows[0].phone;
        }
        if (!phone) return null;
        const res = await crediter(txId, phone, 'Achat automatique (SMS) ');
        if (res.ok) console.log(`💰 Points ajoutés automatiquement : +${res.points} pour ${phone} (${txId})`);
        return res;
    }

    /* INSISTANCE : toutes les 5 s, on retente tout paiement reçu et pas encore attribué (joueur inscrit après, panne passagère...) */
    let balayageEnCours = false;
    async function balayer() {
        if (balayageEnCours) return;
        balayageEnCours = true;
        try {
            await pret;
            const r = await pool.query(
                `SELECT tx_id FROM sms_paiements WHERE entrant AND utilise_par IS NULL AND devise='CDF' AND montant BETWEEN $1 AND $2
                 AND recu_le > NOW() - $3::double precision * INTERVAL '1 second' ORDER BY id DESC LIMIT 50`,
                [REGLAGES.minCdf, REGLAGES.maxCdf, (REGLAGES.validiteMs / 1000)]);
            for (const row of r.rows) {
                try { await tenterAuto(row.tx_id); } catch (e) { console.error('Balayage paiement :', e.message); }
            }
            await pool.query(`DELETE FROM sms_attentes WHERE cree_le < NOW() - INTERVAL '4 days'`);
        } catch (e) { console.error('Balayage paiements :', e.message); }
        balayageEnCours = false;
    }
    setInterval(balayer, REGLAGES.balayageMs);

    /*---------- 1. Le téléphone envoie chaque SMS reçu ----------*/
    app.post('/api/paiement/sms', parForm, parTexte, async (req, res) => {
        try {
            const b = req.body && typeof req.body === 'object' ? req.body : {};
            const recu = req.headers['x-secret'] || req.headers['x-paiement-secret'] || b.secret || b.key || '';
            if (!secret || secret.length < 16 || !recu || !egal(recu, secret)) {
                return res.status(403).json({ success: false, error: 'Refusé' });
            }
            await pret;
            const { texte, de, cles } = extraire(req.body, secret);
            if (!texte.trim()) {
                /* on garde ce que l'appli a vraiment envoyé : visible dans /api/admin/paiements pour corriger le réglage */
                await pool.query(`INSERT INTO sms_non_lus (texte, de, raison) VALUES ($1,$2,$3)`,
                    [JSON.stringify(req.body === undefined ? null : req.body).slice(0, 1500), '', 'aucun texte de SMS trouvé · champs reçus : ' + (cles.join(', ') || '(aucun)')]);
                return res.status(400).json({ success: false, error: 'Aucun texte de SMS trouvé dans la requête', champsRecus: cles });
            }
            const garder = async raison => { await pool.query(`INSERT INTO sms_non_lus (texte, de, raison) VALUES ($1,$2,$3)`, [texte, de, raison]); return res.json({ success: true, enregistre: false, raison }); };
            /* 1. le SMS doit venir d'Orange Money ou de M-Pesa/Vodacom (et pas d'un joueur qui écrit un faux message) */
            const nomDe = de.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (!REGLAGES.expediteurs.includes(nomDe)) return garder('expéditeur non accepté : ' + (de || '(vide)'));
            const sms = lireSms(texte);
            if (!sms.txId) return garder('pas d\'identifiant de transaction');
            /* 2. un vieux SMS renvoyé par erreur (la date est écrite dans la référence) n'est pas un nouveau paiement */
            if (sms.dateId && Math.abs(Date.now() - sms.dateId) > REGLAGES.validiteMs + 24 * 3600e3) sms.entrant = false;
            const r = await pool.query(
                `INSERT INTO sms_paiements (tx_id, montant, devise, expediteur, entrant, texte) VALUES ($1,$2,$3,$4,$5,$6)
                 ON CONFLICT (tx_id) DO NOTHING RETURNING id`,
                [sms.txId, sms.montant, sms.devise, sms.numero, sms.entrant, texte]);
            /* on tente tout de suite de créditer (doublon compris : le Forwarder a pu réessayer après un crédit raté) */
            let credite = false;
            try { const a = await tenterAuto(sms.txId); credite = !!(a && a.ok); }
            catch (e) { console.error('Crédit automatique (le balayage réessaiera) :', e.message); }
            res.json({ success: true, enregistre: r.rowCount > 0, doublon: r.rowCount === 0, credite });
        } catch (e) {
            console.error('Paiement SMS :', e.message);
            /* erreur 5xx = le SMS Forwarder doit réessayer : on insiste pour ne perdre aucun SMS */
            res.set('Retry-After', '2').status(503).json({ success: false, error: 'Erreur serveur, réessayez' });
        }
    });

    /* corps JSON invalide (guillemets, variable non remplacée...) : on le garde pour que tu voies ce que l'appli envoie */
    app.use(async (err, req, res, next) => {
        if (req.path !== '/api/paiement/sms') return next(err);
        try {
            const recu = req.headers['x-secret'] || req.headers['x-paiement-secret'] || '';
            if (secret.length >= 16 && recu && egal(recu, secret)) {
                await pret;
                await pool.query(`INSERT INTO sms_non_lus (texte, de, raison) VALUES ($1,$2,$3)`,
                    [String(req.rawBody || '').slice(0, 1500), '', 'corps illisible (JSON invalide)']);
            }
        } catch (e) {}
        res.status(400).json({ success: false, error: 'Corps de la requête illisible (JSON invalide)' });
    });

    /*---------- 2. Le joueur colle son message de transaction ----------*/
    const ratesParJoueur = new Map();   /* numéro -> dates des essais ratés */
    const enCours = new Set();          /* un seul essai à la fois par joueur */
    function bloque(phone) {
        const maintenant = Date.now();
        const l = (ratesParJoueur.get(phone) || []).filter(t => maintenant - t < REGLAGES.essaisRatesFenetreMs);
        ratesParJoueur.set(phone, l);
        return l.length >= REGLAGES.essaisRatesMax;
    }
    const rate = phone => { const l = ratesParJoueur.get(phone) || []; l.push(Date.now()); ratesParJoueur.set(phone, l); };
    const pause = ms => new Promise(r => setTimeout(r, ms));

    app.post('/api/paiement/reclamer', async (req, res) => {
        let phone = null;
        try {
            await pret;
            const player = findPlayerByToken(req.body && req.body.token);
            if (!player || !player.phone) return res.status(404).json({ success: false, error: 'Joueur introuvable. Reconnecte-toi.' });
            phone = normalizePhone(player.phone);
            if (bloque(phone)) return res.status(429).json({ success: false, error: 'Trop d\'essais. Réessayez dans quelques minutes.' });
            if (enCours.has(phone)) return res.status(429).json({ success: false, error: 'Vérification déjà en cours, patiente un instant.' });

            const colle = lireSms(String((req.body && req.body.message) || ''));
            if (!colle.txId) {
                return res.status(400).json({ success: false, error: 'Je ne trouve pas d\'identifiant de transaction dans ce message. Copiez le message complet reçu après ton paiement.' });
            }

            enCours.add(phone);
            try {
                /* le SMS du marchand peut arriver quelques secondes après : on patiente (on insiste) */
                let ligne = null;
                const fin = Date.now() + REGLAGES.attenteSmsMs;
                for (;;) {
                    const r = await pool.query(`SELECT * FROM sms_paiements WHERE tx_id=$1`, [colle.txId]);
                    if (r.rowCount) { ligne = r.rows[0]; break; }
                    if (Date.now() >= fin) break;
                    await pause(500);
                }
                const refus = (code, msg, extra) => { rate(phone); return res.status(code).json(Object.assign({ success: false, error: msg }, extra || {})); };
                const dejaAjoute = async l => {
                    const w = await pool.query(`SELECT points FROM player_wallets WHERE phone=$1`, [phone]);
                    return res.json({ success: true, dejaAjoute: true, points: Number(l.points), montant: Number(l.montant), wallet: { points: w.rowCount ? Number(w.rows[0].points) : 0 } });
                };
                if (!ligne) {
                    /* pas encore arrivé : on se souvient de la demande, les points seront ajoutés dès que le SMS arrive */
                    await pool.query(`INSERT INTO sms_attentes (tx_id, phone) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [colle.txId, phone]);
                    rate(phone);
                    return res.status(404).json({ success: false, enAttente: true, error: 'Paiement pas encore reçu. On continue de le chercher : tes points seront ajoutés automatiquement dès qu\'il arrive.' });
                }
                /* déjà crédité automatiquement à ce même joueur : c'est une bonne nouvelle, pas une erreur */
                if (ligne.utilise_par === phone) return dejaAjoute(ligne);
                if (ligne.utilise_par) return refus(409, 'Cette transaction a déjà été utilisée.');
                if (REGLAGES.verifierNumeroClient) {
                    if (!ligne.expediteur || String(phone).replace(/\D/g, '').slice(-9) !== ligne.expediteur) {
                        return refus(403, 'Ce paiement a été fait depuis un autre numéro que celui de votre compte. Contacte l\'administrateur.');
                    }
                }
                await ensureWallet(player);
                const res2 = await crediter(colle.txId, phone, 'Achat (SMS) ');
                if (!res2.ok) {
                    if (res2.code === 409) {
                        const l2 = await pool.query(`SELECT * FROM sms_paiements WHERE tx_id=$1`, [colle.txId]);
                        if (l2.rowCount && l2.rows[0].utilise_par === phone) return dejaAjoute(l2.rows[0]);
                    }
                    return refus(res2.code, res2.error);
                }
                return res.json({ success: true, points: res2.points, montant: res2.montant, wallet: { points: res2.solde } });
            } finally { enCours.delete(phone); }
        } catch (e) {
            if (phone) enCours.delete(phone);
            console.error('Réclamation paiement :', e.message);
            if (!res.headersSent) res.status(500).json({ success: false, error: 'Erreur serveur, réessayez.' });
        }
    });

    /*---------- 3. Pour toi : voir les derniers SMS reçus (clé admin) ----------*/
    app.get('/api/admin/paiements', ctx.requireAdmin, async (req, res) => {
        try {
            await pret;
            const r = await pool.query(`SELECT tx_id, montant, devise, expediteur, entrant, recu_le, utilise_par, utilise_le, points FROM sms_paiements ORDER BY id DESC LIMIT 100`);
            const nl = await pool.query(`SELECT texte, de, raison, recu_le FROM sms_non_lus ORDER BY id DESC LIMIT 20`);
            const st = await pool.query(`SELECT MAX(recu_le) AS dernier,
                COUNT(*) FILTER (WHERE entrant AND utilise_par IS NULL AND recu_le > NOW() - INTERVAL '3 days') AS en_attente FROM sms_paiements`);
            res.json({ success: true, dernierSmsRecu: st.rows[0].dernier, paiementsSansJoueur: Number(st.rows[0].en_attente), paiements: r.rows, nonLus: nl.rows });
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });

    return { lireSms, REGLAGES };
}

module.exports = { installer, lireSms, lireMontant, REGLAGES };
