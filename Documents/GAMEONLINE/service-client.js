/* ======================================================================
   SERVICE CLIENT : messages + appel vocal (WebRTC) entre un joueur et le dashboard
   - Messages : enregistrés en base (table support_messages)
   - Appel vocal : le serveur fait seulement passer les « signaux » WebRTC, la voix va directement
     entre le joueur et le dashboard.
   - Pour que la voix passe aussi sur les données mobiles (4G), ajoute sur Render un serveur TURN :
       TURN_URL=turn:ton-serveur:3478   TURN_USER=...   TURN_PASS=...
   ====================================================================== */
module.exports = function installerSupport({ app, io, pool, requireAdmin, ADMIN_KEY, findPlayerByToken, normalizePhone }) {
    const SALLE_ADMIN = 'support-admin';
    const appels = new Map();            /* phone -> { joueurSock, adminSock, nom, demarre } */
    const limites = new Map();           /* phone -> [dates des derniers messages] */

    pool.query(`CREATE TABLE IF NOT EXISTS support_messages (
        id BIGSERIAL PRIMARY KEY, phone VARCHAR(30) NOT NULL, nom VARCHAR(120),
        de VARCHAR(10) NOT NULL, texte TEXT NOT NULL,
        lu_admin BOOLEAN NOT NULL DEFAULT FALSE, lu_joueur BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`).then(() => pool.query('CREATE INDEX IF NOT EXISTS support_messages_phone_idx ON support_messages (phone, id)'))
        .catch(e => console.error('Table support_messages :', e.message));

    const nomJoueur = p => [p.firstname, p.name].filter(Boolean).join(' ').trim() || p.phone || 'Joueur';
    const joueurDe = req => {
        const token = (req.body && req.body.token) || req.query.token;
        const p = findPlayerByToken(token);
        if (!p || !p.phone) return null;
        return { phone: normalizePhone(p.phone), nom: nomJoueur(p), id: p.id };
    };
    const nettoyer = t => String(t || '').replace(/\s+\n/g, '\n').trim().slice(0, 1000);
    const trop = phone => {
        const now = Date.now(), l = (limites.get(phone) || []).filter(x => now - x < 60000);
        l.push(now); limites.set(phone, l); return l.length > 15;
    };

    /* ---------- Serveurs STUN / TURN pour la voix ---------- */
    app.get('/api/support/ice', (req, res) => {
        const iceServers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
        if (process.env.TURN_URL) iceServers.push({ urls: process.env.TURN_URL.split(','), username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });
        res.json({ success: true, iceServers });
    });

    /* ---------- Joueur : messages ---------- */
    app.post('/api/support/send', async (req, res) => {
        try {
            const j = joueurDe(req); if (!j) return res.status(401).json({ success: false, error: 'Connectez-vous d’abord.' });
            const texte = nettoyer(req.body.text); if (!texte) return res.status(400).json({ success: false, error: 'Message vide.' });
            if (trop(j.phone)) return res.status(429).json({ success: false, error: 'Trop de messages, attends une minute.' });
            const r = await pool.query(`INSERT INTO support_messages (phone, nom, de, texte, lu_joueur) VALUES ($1,$2,'joueur',$3,TRUE) RETURNING id, created_at`, [j.phone, j.nom, texte]);
            io.to(SALLE_ADMIN).emit('support:message', { phone: j.phone, nom: j.nom, texte, id: Number(r.rows[0].id), createdAt: r.rows[0].created_at });
            res.json({ success: true, id: Number(r.rows[0].id) });
        } catch (e) { console.error('support/send', e.message); res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });
    app.get('/api/support/messages', async (req, res) => {
        try {
            const j = joueurDe(req); if (!j) return res.status(401).json({ success: false, error: 'Connectez-vous d’abord.' });
            const r = await pool.query(`SELECT id, de, texte, created_at FROM support_messages WHERE phone=$1 ORDER BY id DESC LIMIT 100`, [j.phone]);
            await pool.query(`UPDATE support_messages SET lu_joueur=TRUE WHERE phone=$1 AND de='admin' AND lu_joueur=FALSE`, [j.phone]);
            res.json({ success: true, items: r.rows.reverse().map(m => ({ id: Number(m.id), de: m.de, texte: m.texte, createdAt: m.created_at })) });
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });
    app.get('/api/support/unread', async (req, res) => {
        try {
            const j = joueurDe(req); if (!j) return res.json({ success: true, count: 0 });
            const r = await pool.query(`SELECT COUNT(*)::int AS n FROM support_messages WHERE phone=$1 AND de='admin' AND lu_joueur=FALSE`, [j.phone]);
            res.json({ success: true, count: r.rows[0].n });
        } catch (e) { res.json({ success: true, count: 0 }); }
    });

    /* ---------- Dashboard : messages ---------- */
    app.get('/api/admin/support/threads', requireAdmin, async (req, res) => {
        try {
            const r = await pool.query(`
                SELECT DISTINCT ON (phone) phone, nom, de, texte, created_at,
                       (SELECT COUNT(*)::int FROM support_messages x WHERE x.phone=m.phone AND x.de='joueur' AND x.lu_admin=FALSE) AS non_lus
                FROM support_messages m ORDER BY phone, id DESC`);
            const items = r.rows.map(t => ({ phone: t.phone, nom: t.nom, dernier: t.texte, de: t.de, nonLus: t.non_lus, createdAt: t.created_at }))
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
            res.json({ success: true, items });
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });
    app.get('/api/admin/support/thread', requireAdmin, async (req, res) => {
        try {
            const phone = normalizePhone(req.query.phone); if (!phone) return res.status(400).json({ success: false, error: 'Numéro invalide' });
            const r = await pool.query(`SELECT id, nom, de, texte, created_at FROM support_messages WHERE phone=$1 ORDER BY id DESC LIMIT 200`, [phone]);
            await pool.query(`UPDATE support_messages SET lu_admin=TRUE WHERE phone=$1 AND de='joueur' AND lu_admin=FALSE`, [phone]);
            res.json({ success: true, items: r.rows.reverse().map(m => ({ id: Number(m.id), de: m.de, texte: m.texte, createdAt: m.created_at })) });
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });
    app.post('/api/admin/support/reply', requireAdmin, async (req, res) => {
        try {
            const phone = normalizePhone(req.body.phone); const texte = nettoyer(req.body.text);
            if (!phone || !texte) return res.status(400).json({ success: false, error: 'Message vide.' });
            const r = await pool.query(`INSERT INTO support_messages (phone, de, texte, lu_admin) VALUES ($1,'admin',$2,TRUE) RETURNING id, created_at`, [phone, texte]);
            io.to('sp:' + phone).emit('support:reponse', { texte, id: Number(r.rows[0].id), createdAt: r.rows[0].created_at });
            res.json({ success: true });
        } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });
    app.get('/api/admin/support/unread', requireAdmin, async (req, res) => {
        try { const r = await pool.query(`SELECT COUNT(*)::int AS n FROM support_messages WHERE de='joueur' AND lu_admin=FALSE`); res.json({ success: true, count: r.rows[0].n }); }
        catch (e) { res.json({ success: true, count: 0 }); }
    });

    /* ---------- Appel vocal : signalisation WebRTC ---------- */
    const nbAdmins = () => { const s = io.sockets.adapter.rooms.get(SALLE_ADMIN); return s ? s.size : 0; };
    const finir = (phone, qui, raison) => {
        const a = appels.get(phone); if (!a) return;
        appels.delete(phone);
        if (qui !== 'joueur' && a.joueurSock) io.to(a.joueurSock).emit('support:fin', { raison });
        if (a.adminSock && qui !== 'admin') io.to(a.adminSock).emit('support:fin', { phone, raison });
        io.to(SALLE_ADMIN).emit('support:appel-termine', { phone, raison });
    };

    io.on('connection', socket => {
        /* côté joueur */
        socket.on('support:hello', ({ token } = {}) => {
            const p = findPlayerByToken(token); if (!p || !p.phone) return;
            socket.data.supportPhone = normalizePhone(p.phone); socket.data.supportNom = nomJoueur(p);
            socket.join('sp:' + socket.data.supportPhone);
        });
        socket.on('support:appeler', () => {
            const phone = socket.data.supportPhone; if (!phone) return socket.emit('support:fin', { raison: 'Connectez-vous d’abord.' });
            if (!nbAdmins()) return socket.emit('support:fin', { raison: 'Le service client n’est pas disponible pour un appel. Laisse-nous un message.' });
            if (appels.has(phone)) finir(phone, 'serveur', 'Nouvel appel');
            appels.set(phone, { joueurSock: socket.id, adminSock: null, nom: socket.data.supportNom, demarre: Date.now() });
            io.to(SALLE_ADMIN).emit('support:entrant', { phone, nom: socket.data.supportNom });
            socket.emit('support:sonne');
            /* personne ne répond en 45 s */
            setTimeout(() => { const a = appels.get(phone); if (a && !a.adminSock && a.joueurSock === socket.id) finir(phone, 'serveur', 'Personne n’a répondu. Laisse-nous un message.'); }, 45000);
        });
        socket.on('support:signal', ({ data } = {}) => {
            const phone = socket.data.supportPhone; const a = phone && appels.get(phone);
            if (a && a.adminSock && a.joueurSock === socket.id && data) io.to(a.adminSock).emit('support:signal', { phone, data });
        });
        socket.on('support:raccrocher', () => { const phone = socket.data.supportPhone; if (phone) finir(phone, 'joueur', 'Appel terminé'); });

        /* côté dashboard */
        socket.on('support:admin-hello', ({ key } = {}) => {
            if (!key || key !== ADMIN_KEY) return socket.emit('support:admin-refuse');
            socket.data.estAdmin = true; socket.join(SALLE_ADMIN);
            appels.forEach((a, phone) => { if (!a.adminSock) socket.emit('support:entrant', { phone, nom: a.nom }); });
        });
        socket.on('support:repondre', ({ phone } = {}) => {
            if (!socket.data.estAdmin) return;
            const a = appels.get(phone); if (!a || a.adminSock) return socket.emit('support:fin', { phone, raison: 'Appel déjà pris ou terminé.' });
            a.adminSock = socket.id;
            io.to(SALLE_ADMIN).emit('support:appel-pris', { phone });
            socket.emit('support:decroche', { phone, nom: a.nom });
            io.to(a.joueurSock).emit('support:decroche');
        });
        socket.on('support:refuser', ({ phone } = {}) => { if (socket.data.estAdmin) { const a = appels.get(phone); if (a && !a.adminSock) finir(phone, 'admin', 'Le service client est occupé. Laisse-nous un message.'); } });
        socket.on('support:admin-signal', ({ phone, data } = {}) => {
            if (!socket.data.estAdmin) return; const a = appels.get(phone);
            if (a && a.adminSock === socket.id && data) io.to(a.joueurSock).emit('support:signal', { data });
        });
        socket.on('support:admin-raccrocher', ({ phone } = {}) => { if (socket.data.estAdmin) finir(phone, 'admin', 'Le service client a raccroché.'); });

        socket.on('disconnect', () => {
            appels.forEach((a, phone) => {
                if (a.joueurSock === socket.id) finir(phone, 'joueur', 'Le joueur a quitté');
                else if (a.adminSock === socket.id) finir(phone, 'admin', 'Le service client a été déconnecté.');
            });
        });
    });
};
