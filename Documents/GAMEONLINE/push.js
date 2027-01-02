/*========================================================
NOTIFICATIONS PUSH (comme WhatsApp / Facebook)
Fonctionne même quand l'application est fermée ou en arrière-plan.
Aucune dépendance npm : Web Push (VAPID + chiffrement RFC 8291) via le module crypto de Node.
Les clés VAPID sont créées automatiquement et gardées dans PostgreSQL
(ou lues dans les variables VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY si tu les définis).
========================================================*/
const crypto = require('crypto');
const https = require('https');
const { URL } = require('url');

const b64u = buf => Buffer.from(buf).toString('base64url');
const fromB64u = s => Buffer.from(String(s), 'base64url');

function hkdf(salt, ikm, info, len) {
    return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
}

/* ---------- Clés VAPID ---------- */
async function chargerVapid(pool) {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
        return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    }
    const r = await pool.query(`SELECT value FROM app_settings WHERE key='vapid'`);
    if (r.rows[0]) { try { return JSON.parse(r.rows[0].value); } catch (e) { /* on régénère */ } }
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pubJwk = publicKey.export({ format: 'jwk' });
    const privJwk = privateKey.export({ format: 'jwk' });
    const pub = Buffer.concat([Buffer.from([4]), fromB64u(pubJwk.x), fromB64u(pubJwk.y)]);
    const keys = { publicKey: b64u(pub), privateKey: privJwk.d };
    await pool.query(
        `INSERT INTO app_settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(keys)]);
    const again = await pool.query(`SELECT value FROM app_settings WHERE key='vapid'`);
    return JSON.parse(again.rows[0].value);
}

function vapidJwt(vapid, audience, subject) {
    const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64u(JSON.stringify({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
    const pub = fromB64u(vapid.publicKey);
    const key = crypto.createPrivateKey({
        key: { kty: 'EC', crv: 'P-256', d: vapid.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
        format: 'jwk'
    });
    const sig = crypto.sign('sha256', Buffer.from(header + '.' + claims), { key, dsaEncoding: 'ieee-p1363' });
    return header + '.' + claims + '.' + b64u(sig);
}

/* ---------- Chiffrement du message (RFC 8291, aes128gcm) ---------- */
function chiffrer(payload, p256dh, auth) {
    const uaPublic = fromB64u(p256dh);
    const authSecret = fromB64u(auth);
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    const asPublic = ecdh.getPublicKey();
    const shared = ecdh.computeSecret(uaPublic);
    const salt = crypto.randomBytes(16);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
    const ikm = hkdf(authSecret, shared, keyInfo, 32);
    const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
    const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
    const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
    const data = Buffer.concat([Buffer.from(payload), Buffer.from([2])]); /* 0x02 = dernier bloc */
    const enc = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
    const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
    return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, enc]);
}

/* Déchiffrement (utilisé seulement pour les tests) */
function dechiffrer(body, uaPrivateECDH, uaPublic, auth) {
    const salt = body.subarray(0, 16);
    const idlen = body[20];
    const asPublic = body.subarray(21, 21 + idlen);
    const enc = body.subarray(21 + idlen);
    const shared = uaPrivateECDH.computeSecret(asPublic);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
    const ikm = hkdf(fromB64u(auth), shared, keyInfo, 32);
    const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
    const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
    const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    d.setAuthTag(enc.subarray(enc.length - 16));
    const plain = Buffer.concat([d.update(enc.subarray(0, enc.length - 16)), d.final()]);
    return plain.subarray(0, plain.lastIndexOf(2)).toString();
}

function envoyer(vapid, sub, message, opts) {
    return new Promise(resolve => {
        try {
            const u = new URL(sub.endpoint);
            const body = chiffrer(JSON.stringify(message), sub.p256dh, sub.auth);
            const jwt = vapidJwt(vapid, u.origin, (opts && opts.subject) || 'mailto:contact@gameonline.app');
            const req = https.request({
                method: 'POST', hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search,
                headers: {
                    'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
                    'Content-Length': body.length, TTL: String((opts && opts.ttl) || 86400),
                    Urgency: (opts && opts.urgency) || 'high',
                    Authorization: 'vapid t=' + jwt + ', k=' + vapid.publicKey
                },
                timeout: 10000
            }, res => {
                res.resume();
                res.on('end', () => resolve({ status: res.statusCode }));
            });
            req.on('timeout', () => { req.destroy(); resolve({ status: 0 }); });
            req.on('error', () => resolve({ status: 0 }));
            req.end(body);
        } catch (e) { resolve({ status: 0, error: e.message }); }
    });
}

/*========================================================
INSTALLATION SUR LE SERVEUR
========================================================*/
function installer({ app, pool, databaseReady, requireAdmin, findPlayerByToken, normalizePhone, adminKey }) {
    let vapid = null;
    const pret = databaseReady.then(async () => {
        await pool.query(`CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
        await pool.query(`CREATE TABLE IF NOT EXISTS push_subscriptions (
            endpoint TEXT PRIMARY KEY, role VARCHAR(10) NOT NULL DEFAULT 'player', phone VARCHAR(30),
            p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_push_phone ON push_subscriptions(phone)`);
        vapid = await chargerVapid(pool);
    }).catch(e => console.error('Push (initialisation) :', e.message));

    async function envoyerA(lignes, message, opts) {
        const cdf = s => String(s || '').replace(/\b(pts|points)\b/gi, 'CDF');
        message = { ...message, title: cdf(message.title), body: cdf(message.body) };
        if (!vapid) return 0;
        let ok = 0;
        await Promise.all(lignes.map(async s => {
            const r = await envoyer(vapid, s, message, opts);
            if (r.status >= 200 && r.status < 300) ok++;
            else if (r.status === 404 || r.status === 410) {
                pool.query(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [s.endpoint]).catch(() => {});
            }
        }));
        return ok;
    }
    async function notifierJoueur(phone, message) {
        try {
            const r = await pool.query(`SELECT * FROM push_subscriptions WHERE role='player' AND phone=$1`, [normalizePhone(phone)]);
            return await envoyerA(r.rows, message);
        } catch (e) { return 0; }
    }
    async function notifierAdmins(message) {
        try {
            const r = await pool.query(`SELECT * FROM push_subscriptions WHERE role='admin'`);
            return await envoyerA(r.rows, message, { urgency: 'high', ttl: 3600 });
        } catch (e) { return 0; }
    }

    function sousValide(s) {
        return s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.endpoint.length < 1000 &&
            s.keys && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string';
    }

    app.get('/api/push/key', async (req, res) => {
        await pret;
        if (!vapid) return res.status(503).json({ success: false, error: 'Notifications indisponibles' });
        res.json({ success: true, key: vapid.publicKey });
    });

    app.post('/api/push/subscribe', async (req, res) => {
        try {
            await pret;
            const player = findPlayerByToken(req.body.token);
            if (!player || !player.phone) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
            const s = req.body.subscription;
            if (!sousValide(s)) return res.status(400).json({ success: false, error: 'Abonnement invalide' });
            await pool.query(
                `INSERT INTO push_subscriptions (endpoint, role, phone, p256dh, auth) VALUES ($1,'player',$2,$3,$4)
                 ON CONFLICT (endpoint) DO UPDATE SET role='player', phone=EXCLUDED.phone, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth`,
                [s.endpoint, normalizePhone(player.phone), s.keys.p256dh, s.keys.auth]);
            res.json({ success: true });
            notifierJoueur(player.phone, { title: 'GameOnline', body: '🔔 Notifications activées sur cet appareil.', url: '/tableau.html', tag: 'bienvenue' });
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });

    app.post('/api/admin/push/subscribe', requireAdmin, async (req, res) => {
        try {
            await pret;
            const s = req.body.subscription;
            if (!sousValide(s)) return res.status(400).json({ success: false, error: 'Abonnement invalide' });
            await pool.query(
                `INSERT INTO push_subscriptions (endpoint, role, phone, p256dh, auth) VALUES ($1,'admin',NULL,$2,$3)
                 ON CONFLICT (endpoint) DO UPDATE SET role='admin', phone=NULL, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth`,
                [s.endpoint, s.keys.p256dh, s.keys.auth]);
            res.json({ success: true });
            notifierAdmins({ title: 'GameOnline Admin', body: '🔔 Alertes retraits activées sur cet appareil.', url: '/dashboard.html', tag: 'admin-ok' });
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });

    app.post('/api/push/unsubscribe', async (req, res) => {
        try {
            const ep = req.body && req.body.endpoint;
            if (typeof ep === 'string') await pool.query(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [ep]);
            res.json({ success: true });
        } catch (e) { res.json({ success: true }); }
    });

    /*---------- Surveillance : nouvelles transactions et nouveaux retraits ----------*/
    const fmt = n => Number(n || 0).toLocaleString('fr-FR');
    function messageTransaction(t) {
        const reason = String(t.reason || '');
        let jeu = reason.replace(/^(Mise|Gain|Partie)\s*/i, '').replace(/\s*slip_[\w-]+/i, '').trim();
        if (/pari sportif/i.test(reason)) jeu = 'pari sportif';
        const pts = fmt(t.points) + ' pts';
        if (t.type === 'win') return { title: '🏆 Vous avez gagné !', body: pts + (jeu ? ' dans ' + jeu : ''), tag: 'tx-' + t.id };
        if (t.type === 'credit' && /Remboursement/i.test(reason)) return { title: '↩️ Remboursement', body: pts + ' remboursés sur votre compte', tag: 'tx-' + t.id };
        if (t.type === 'credit') return { title: '✅ Points ajoutés', body: pts + ' viennent d\'être ajoutés à votre compte', tag: 'tx-' + t.id };
        if (t.type === 'paid') return { title: '💸 Paiement effectué', body: 'Votre gain de ' + pts + ' a été payé', tag: 'tx-' + t.id };
        return null; /* les mises (débits) ne déclenchent pas de notification */
    }

    let dernierTx = null;
    const retraits = new Map(); /* demande en attente -> { t: dernière sonnerie, n: nombre } */
    let occupe = false;
    async function surveiller() {
        if (occupe || !vapid) return;
        occupe = true;
        try {
            if (dernierTx === null) {
                const m = await pool.query(`SELECT COALESCE(MAX(id),0) AS m FROM point_transactions`);
                dernierTx = Number(m.rows[0].m);
            } else {
                const r = await pool.query(
                    `SELECT id, phone, type, points, reason FROM point_transactions WHERE id > $1 ORDER BY id ASC LIMIT 200`, [dernierTx]);
                for (const t of r.rows) {
                    dernierTx = Math.max(dernierTx, Number(t.id));
                    const msg = messageTransaction(t);
                    if (msg) notifierJoueur(t.phone, Object.assign({ url: '/tableau.html' }, msg));
                }
            }
            const w = await pool.query(
                `SELECT wr.id, wr.phone, wr.points, pw.firstname, pw.name FROM withdraw_requests wr
                 LEFT JOIN player_wallets pw ON pw.phone = wr.phone WHERE wr.status = 'pending' ORDER BY wr.created_at ASC LIMIT 100`);
            /* la sonnerie revient toutes les 60 s tant que le retrait n'est pas payé (30 fois au maximum) */
            const attente = new Set(w.rows.map(x => x.id));
            for (const id of retraits.keys()) if (!attente.has(id)) retraits.delete(id);
            for (const x of w.rows) {
                const vu = retraits.get(x.id) || { t: 0, n: 0 };
                if (vu.n >= 30 || Date.now() - vu.t < 60000) continue;
                retraits.set(x.id, { t: Date.now(), n: vu.n + 1 });
                const nom = `${x.firstname || ''} ${x.name || ''}`.trim();
                notifierAdmins({
                    title: '💸 Retrait à payer',
                    body: `${nom || x.phone} (${x.phone}) retire ${fmt(x.points)} pts`,
                    url: '/dashboard.html', tag: 'wd-' + x.id, requireInteraction: true
                });
            }
        } catch (e) { /* tables pas encore prêtes : on réessayez au prochain tour */ }
        occupe = false;
    }
    pret.then(() => setInterval(surveiller, 4000));

    return { notifierJoueur, notifierAdmins };
}

module.exports = { installer, chiffrer, dechiffrer, vapidJwt };
