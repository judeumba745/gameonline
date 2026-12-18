/*========================================================
PARIS SUPPLÉMENTAIRES sur les matchs de football (mi-temps, pas de but, buteur)
Installé depuis server.js. Les cotes sont calculées ICI (jamais par le téléphone).
Si une donnée LiveScore manque, le pari n'est pas proposé ; s'il est déjà pris, il est remboursé (cote 1.00).
========================================================*/
const MARGE = 1.08;
const COTE_BEAUCOUP = { bm1: 3.00, bm2: 2.00 };          /* 2 buts ou plus dans la mi-temps */
const borne = (v, min, max) => Math.min(max, Math.max(min, Math.round(v * 100) / 100));
const cote = (p, min = 1.05, max = 20) => borne(1 / (Math.max(p, 0.001) * MARGE), min, max);
const simple = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');

/* buts attendus de chaque équipe, d'après ses 8 derniers matchs connus */
function attendus(rh, ra, home, away) {
    const moy = (rows, team, pour) => rows.length
        ? rows.reduce((t, r) => t + ((r.home === team) === pour ? r.hg : r.ag), 0) / rows.length : 1.25;
    const l = v => Math.min(3.5, Math.max(0.35, v));
    return [l((moy(rh, home, true) + moy(ra, away, false)) / 2 + 0.1), l((moy(ra, away, true) + moy(rh, home, false)) / 2 - 0.1)];
}

/* ===== Marchés calculés sur le score : a,b = buts 1re mi-temps (dom., ext.), c,d = 2e ===== */
const M = [];  /* [clé, titre, choix, test, besoinMiTemps] */
const res = (h, a) => h > a ? '1' : h < a ? '2' : 'X';
const ft = (k, t, l, f) => M.push(['x:' + k, t, l, (a, b, c, d) => f(a + c, b + d)]);
const mt = (k, t, l, f) => M.push(['x:' + k, t, l, f, true]);
const DC = { '1X': r => r !== '2', '12': r => r !== 'X', 'X2': r => r !== '1' };
const BT = { Oui: (h, a) => h > 0 && a > 0, Non: (h, a) => !(h > 0 && a > 0) };
for (const [k, f] of Object.entries(DC)) {
    ft('dc' + k, 'Double chance', k, (h, a) => f(res(h, a)));
    mt('dc1' + k, '1re mi-temps : double chance', k, (a, b) => f(res(a, b)));
}
for (const [k, f] of Object.entries(BT)) ft('bt' + k, 'Les deux équipes marquent', k, f);
for (const r of ['1', 'X', '2']) {
    mt('h1' + r, '1re mi-temps 1X2', r, (a, b) => res(a, b) === r);
    mt('h2' + r, '2e mi-temps 1X2', r, (a, b, c, d) => res(c, d) === r);
    ft('hm' + r, 'Handicap (domicile -1)', r, (h, a) => res(h - 1, a) === r);
    ft('hp' + r, 'Handicap (domicile +1)', r, (h, a) => res(h + 1, a) === r);
    for (const s of ['1', 'X', '2']) mt('mf' + r + s, 'Mi-temps / Fin de match', r + ' / ' + s, (a, b, c, d) => res(a, b) === r && res(a + c, b + d) === s);
    for (const [k, f] of Object.entries(BT)) ft('rb' + r + k, '1X2 et les deux marquent', r + ' & ' + k, (h, a) => res(h, a) === r && f(h, a));
    for (const [n, f] of [['+2.5', t => t > 2], ['-2.5', t => t < 3]]) ft('rt' + r + n, '1X2 et total', r + ' & ' + n, (h, a) => res(h, a) === r && f(h + a));
}
for (const r of ['1', '2']) ft('dn' + r, 'Remboursé si nul', r, (h, a) => h === a ? 'void' : res(h, a) === r);
for (const n of [0.5, 1.5, 2.5, 3.5, 4.5]) for (const [s, f] of [['+', t => t > n], ['-', t => t < n]]) {
    ft('t' + s + n, 'Total de buts', s + n, (h, a) => f(h + a));
    if (n < 3) {
        mt('t1' + s + n, '1re mi-temps : total', s + n, (a, b) => f(a + b));
        mt('t2' + s + n, '2e mi-temps : total', s + n, (a, b, c, d) => f(c + d));
        ft('td' + s + n, 'Total équipe domicile', s + n, h => f(h));
        ft('te' + s + n, 'Total équipe extérieur', s + n, (h, a) => f(a));
    }
}
ft('pair', 'Buts pair / impair', 'Pair', (h, a) => (h + a) % 2 === 0);
ft('impair', 'Buts pair / impair', 'Impair', (h, a) => (h + a) % 2 === 1);
mt('mp1', 'Mi-temps avec le plus de buts', '1re', (a, b, c, d) => a + b > c + d);
mt('mp2', 'Mi-temps avec le plus de buts', '2e', (a, b, c, d) => a + b < c + d);
mt('mpx', 'Mi-temps avec le plus de buts', 'Égalité', (a, b, c, d) => a + b === c + d);
for (let h = 0; h < 4; h++) for (let a = 0; a < 4; a++) ft('se' + h + a, 'Score exact', h + '-' + a, (x, y) => x === h && y === a);
ft('seA', 'Score exact', 'Autre', (h, a) => h > 3 || a > 3);

const poisson = l => { const p = [Math.exp(-l)]; for (let k = 1; k < 9; k++) p.push(p[k - 1] * l / k); return p; };
/* buts attendus qui correspondent aux côtes 1X2 affichées : les marchés restent cohérents */
function depuisCotes(m) {
    const inv = [m.odd_home, m.odd_draw, m.odd_away].map(o => o ? 1 / Number(o) : 0);
    const somme = inv[0] + inv[1] + inv[2];
    if (!inv[0] || !inv[1] || !inv[2]) return null;
    let best = null;
    for (let x = 3; x <= 35; x++) for (let y = 3; y <= 35; y++) {
        const ph = poisson(x / 10), pa = poisson(y / 10); let h = 0, n = 0;
        ph.forEach((p, i) => pa.forEach((q, j) => { if (i > j) h += p * q; else if (i === j) n += p * q; }));
        const e = (h - inv[0] / somme) ** 2 + (n - inv[1] / somme) ** 2;
        if (!best || e < best[0]) best = [e, x / 10, y / 10];
    }
    return [best[1], best[2]];
}
function marchesScore(lh, la) {
    const P = [lh * 0.45, la * 0.45, lh * 0.55, la * 0.55].map(l => poisson(l).slice(0, 7));
    const cases = [];
    P[0].forEach((p, a) => P[1].forEach((q, b) => P[2].forEach((r, c) => P[3].forEach((s, d) => cases.push([p * q * r * s, a, b, c, d])))));
    const groupes = new Map();
    for (const [pick, titre, choix, test] of M) {
        let g = 0, p = 0;
        for (const [w, a, b, c, d] of cases) { const v = test(a, b, c, d); if (v === 'void') continue; p += w; if (v) g += w; }
        if (g / p * MARGE >= 0.98) continue; /* trop sûr : pas proposé */
        if (!groupes.has(titre)) groupes.set(titre, { titre, options: [] });
        groupes.get(titre).options.push({ pick, label: titre + ' : ' + choix, odd: cote(g / p, 1.02, 40) });
    }
    return [...groupes.values()];
}

/* les 11 titulaires de chaque équipe (Pos : 1 gardien, 2 défenseur, 3 milieu, 4 attaquant) */
function titulaires(data) {
    const equipes = {};
    for (const e of (data && data.Lu) || []) {
        const liste = (e.Ps || []).filter(p => [1, 2, 3, 4].includes(Number(p.Pos))).map(p => ({
            id: String(p.Aid || p.Pid || ''), pos: Number(p.Pos),
            nom: (((p.Fn || '') + ' ' + (p.Ln || '')).trim() || p.Snm || p.Pn || '').slice(0, 60)
        })).filter(p => /^\w{1,30}$/.test(p.id) && p.nom);
        if (liste.length === 11) equipes[Number(e.Tnb)] = liste;
    }
    return equipes[1] && equipes[2] ? [equipes[1], equipes[2]] : null;
}

/* tous les buts trouvés dans la fiche des événements (36 but, 37 penalty, 39 contre son camp) */
function buts(data) {
    const out = [];
    (function lire(x) {
        if (Array.isArray(x)) return x.forEach(lire);
        if (!x || typeof x !== 'object') return;
        if ([36, 37, 39].includes(Number(x.IT))) out.push({ type: Number(x.IT), min: x.Min, ex: x.MinEx, sor: x.Sor, id: String(x.Aid || x.ID || x.Pid || ''), nom: x.Pn || ((x.Fn || '') + ' ' + (x.Ln || '')).trim() });
        Object.values(x).forEach(lire);
    })(data && data.Incs);
    return out;
}

/* résultat d'un choix : 'won', 'lost', 'void' (remboursé) ou null (on attend) */
function juger(pick, label, ev, incidents) {
    const n = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
    const etat = String((ev && ev.Eps) || '');
    if (/^(canc|postp|abd)/i.test(etat)) return 'void';
    if (!['FT', 'AET', 'AP'].includes(etat)) return null;
    const prol = etat !== 'FT';
    const h = n(prol ? ev.Tr1OR : ev.Tr1), a = n(prol ? ev.Tr2OR : ev.Tr2);
    if (h === null || a === null) return null;
    const total = h + a, m1 = n(ev.Trh1), m2 = n(ev.Trh2);
    const oui = v => v ? 'won' : 'lost';
    if (pick === 'p0') return oui(total === 0);
    if (['bm1', 'bm2', 'p1', 'p2'].includes(pick)) {
        if (m1 === null || m2 === null || m1 + m2 > total) return null;
        const b1 = m1 + m2, b2 = total - b1;
        return oui(pick === 'bm1' ? b1 >= 2 : pick === 'bm2' ? b2 >= 2 : pick === 'p1' ? b1 === 0 : b2 === 0);
    }
    if (pick.startsWith('g:')) {
        if (prol) return 'void';
        const uniques = buts(incidents);
        /* la liste des buteurs doit correspondre au score, sinon on ne tranche pas */
        if (uniques.length !== total || uniques.some(b => b.type !== 39 && !b.id && !b.nom)) return null;
        const id = pick.slice(2), nom = simple(String(label || '').replace(/^Buteur : /, ''));
        return oui(uniques.some(b => b.type !== 39 && (b.id === id || (nom && simple(b.nom) === nom))));
    }
    const x = M.find(y => y[0] === pick);
    if (x) {
        if (x[4] && (m1 === null || m2 === null || m1 > h || m2 > a)) return null;
        const v = x[4] ? x[3](m1, m2, h - m1, a - m2) : x[3](h, a, 0, 0);
        return v === 'void' ? 'void' : oui(v);
    }
    return 'void';
}

function installer({ app, pool, databaseReady, tablesReady, lsGet, footSettleSlip }) {
    const pret = Promise.all([databaseReady, tablesReady]).then(async () => {
        await pool.query(`ALTER TABLE foot_slip_items ALTER COLUMN pick TYPE VARCHAR(40)`);
        await pool.query(`ALTER TABLE foot_slip_items ADD COLUMN IF NOT EXISTS label TEXT`);
    }).catch(e => console.error('Paris supplémentaires (tables):', e.message));

    const cache = new Map();
    async function marches(m) {
        if (!m.ls_id || !String(m.id).startsWith('ls_')) return [];
        const cle = [m.id, m.odd_home, m.odd_draw, m.odd_away].join('|');
        const c = cache.get(cle);
        if (c && Date.now() - c.t < 5 * 60 * 1000) return c.groupes;
        const derniers = async t => (await pool.query(`SELECT home, away, hg, ag FROM foot_history WHERE home=$1 OR away=$1 ORDER BY played DESC LIMIT 8`, [t])).rows;
        const [lh, la] = depuisCotes(m) || attendus(await derniers(m.home), await derniers(m.away), m.home, m.away);
        const groupes = marchesScore(lh, la);
        cache.set(cle, { t: Date.now(), groupes });
        if (cache.size > 500) cache.delete(cache.keys().next().value);
        return groupes;
    }
    async function coter(m, pick) {
        for (const g of await marches(m)) { const o = g.options.find(x => x.pick === pick); if (o) return o; }
        return null;
    }

    app.get('/api/foot/marches/:id', async (req, res) => {
        try {
            await pret;
            const m = (await pool.query(`SELECT * FROM foot_matches WHERE id=$1 AND status='open' AND kickoff > NOW()`, [String(req.params.id)])).rows[0];
            if (!m) return res.status(404).json({ success: false, error: 'Match indisponible' });
            res.json({ success: true, groupes: await marches(m) });
        } catch (e) { console.error('Paris supplémentaires:', e.message); res.status(500).json({ success: false, error: 'Erreur serveur' }); }
    });

    let enCours = false;
    async function regler() {
        if (enCours) return;
        enCours = true;
        try {
            await pret;
            const r = await pool.query(`SELECT i.slip_id, i.match_id, i.pick, i.label, f.ls_id, f.kickoff
                FROM foot_slip_items i JOIN foot_matches f ON f.id = i.match_id
                WHERE i.status='pending' AND i.pick NOT IN ('1','X','2') AND f.kickoff < NOW() - INTERVAL '100 minutes'`);
            const fiches = new Map(), tickets = new Set();
            const lire = async chemin => {
                if (!fiches.has(chemin)) fiches.set(chemin, await lsGet(chemin, 60000).catch(() => null));
                return fiches.get(chemin);
            };
            for (const it of r.rows) {
                const ev = await lire(`/scoreboard/soccer/${it.ls_id}?locale=en`);
                const inc = it.pick.startsWith('g:') ? await lire(`/incidents/soccer/${it.ls_id}?locale=en`) : null;
                let statut = juger(it.pick, it.label, ev, inc);
                if (!statut && Date.now() - new Date(it.kickoff).getTime() > 24 * 3600e3) statut = 'void';
                if (!statut) continue;
                await pool.query(`UPDATE foot_slip_items SET status=$3 WHERE slip_id=$1 AND match_id=$2 AND status='pending'`, [it.slip_id, it.match_id, statut]);
                tickets.add(it.slip_id);
            }
            for (const id of tickets) await footSettleSlip(id);
            /* reprise : un ticket dont tous les choix sont jugés mais pas encore payé */
            const restes = await pool.query(`SELECT s.id FROM foot_slips s WHERE s.status='pending'
                AND NOT EXISTS (SELECT 1 FROM foot_slip_items i WHERE i.slip_id=s.id AND i.status='pending')`);
            for (const x of restes.rows) await footSettleSlip(x.id);
        } catch (e) { console.error('Règlement paris supplémentaires:', e.message); }
        finally { enCours = false; }
    }
    pret.then(() => setInterval(regler, 3 * 60 * 1000));
    return { coter, regler };
}
module.exports = { installer, juger, titulaires, buts, attendus };
