const express = require('express');
const path = require('path');
const fs = require('fs');
const http = require('http');
const {
    Server
} = require('socket.io');
const schedule = require('node-schedule');
const crypto = require('crypto');
const {
    Pool
} = require('pg');
const FORCE_OPEN = false;
/*========================================================CONFIGURATION DES POINTS========================================================Modifie seulement ces nombres si nécessaire.*/
const GAME_COSTS = {
    dame: 100, morpion: 100, echecs: 100, puissance4: 100
};
const TOURNAMENT_COST = 3000;
const TOURNAMENT_MAX_PLAYERS = 5000; /* inscriptions maximum par tournoi */
/* Bonus de bienvenue : points offerts à chaque nouveau compte, après ce délai (en millisecondes).
   Vous pouvez changer le montant ici ou avec la variable SIGNUP_BONUS_POINTS sur Render. */
const SIGNUP_BONUS_POINTS = Number(process.env.SIGNUP_BONUS_POINTS) || 700;
const SIGNUP_BONUS_DELAY_MS = 7000;
/* Bonus de mises du jour : pour chaque tranche de 10 000 pts misés dans la journée, le joueur gagne 1 000 pts
   (10 000 misés = +1 000 ; 20 000 misés = +2 000 ...). La journée suit l'heure de Kinshasa. */
const BONUS_MISES_PALIER = 10000;
const BONUS_MISES_GAIN = 1000;
const BONUS_MISES_ATTENTE_MS = 30000; /* une mise compte après 30 s : évite de gagner le bonus puis d'annuler la mise Aviator */
const BONUS_MISES_RAISON = 'Bonus mises du jour';
const PhoneRules = require('./public/phone-rules.js');
function calculerCommissionTournoi(nombreJoueurs) {
    let joueursCommission;
    if (nombreJoueurs > 500) {
        joueursCommission = 15;
    } else if (nombreJoueurs > 100) {
        joueursCommission = 8;
    } else if (nombreJoueurs > 30) {
        joueursCommission = 5;
    } else {
        joueursCommission = 3;
    } return joueursCommission * TOURNAMENT_COST;
}
/*Nombre maximum de points qu'un joueur peut recevoircomme gain automatiquement pour une partie.À adapter ensuite selon tes règles.*/
const GAME_WIN_REWARDS = {
    dame: 200, morpion: 200, echecs: 200, puissance4: 200
};
/*Clé administrateur.Sur Render par exemple :ADMIN_KEY=ton_mot_de_passe_adminEn local tu peux mettre une valeur temporaire.*/
const ADMIN_KEY = process.env.ADMIN_KEY || '08052004';
const pool = new Pool({
    connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL ? {
        rejectUnauthorized: false
    } : false
});
/*========================================================SECURITE DES PARTIES========================================================*/
const GAME_SECURITY = {
    dame: {
        cost: GAME_COSTS.dame, reward: GAME_WIN_REWARDS.dame
    }, morpion: {
        cost: GAME_COSTS.morpion, reward: GAME_WIN_REWARDS.morpion
    }, echecs: {
        cost: GAME_COSTS.echecs, reward: GAME_WIN_REWARDS.echecs
    }, puissance4: {
        cost: GAME_COSTS.puissance4, reward: GAME_WIN_REWARDS.puissance4
    }, voiture: {
        cost: 100, reward: 500
    }, cheval: {
        cost: 100, reward: 500
    }
};
/*--------------------------------------------------------ID UNIQUE--------------------------------------------------------*/
function generateGameId() {
    return crypto.randomUUID();
}function generateActionId() {
    return crypto.randomUUID();
}
/*--------------------------------------------------------VERIFIER LE JEU--------------------------------------------------------*/
function getSecureGameConfig(gameType) {
    const game = String(gameType || '') .toLowerCase() .trim();
    const config = GAME_SECURITY[game];
    if (!config) {
        throw new Error('Jeu non autorisé');
    } return {
        game, cost: Number(config.cost), reward: Number(config.reward)
    };
}
/*--------------------------------------------------------TROUVER JOUEUR--------------------------------------------------------*/
function findPlayerByToken(token) {
    if (!token) return null;
    const id = idDuToken(token);
    return id ? fullGamePlayers.find( p => String(p.id) === id ) || null : null;
}
/* Jeton secret : identifiant.expiration.signature (30 jours) */
const SESSION_SECRET = process.env.SESSION_SECRET || (process.env.DATABASE_URL || process.env.ADMIN_KEY
    ? require('crypto').createHash('sha256').update('session|' + process.env.DATABASE_URL + '|' + process.env.ADMIN_KEY).digest('hex')
    : require('crypto').randomBytes(32).toString('hex'));
const signer = t => require('crypto').createHmac('sha256', SESSION_SECRET).update(t).digest('base64url');
function creerToken(id) { const t = id + '.' + (Date.now() + 30 * 864e5); return t + '.' + signer(t); }
function idDuToken(token, memeExpire) {
    const parts = String(token || '').split('.');
    if (parts.length < 3) return '';
    const sig = parts.pop(), t = parts.join('.'), attendu = signer(t);
    if (sig.length !== attendu.length || !require('crypto').timingSafeEqual(Buffer.from(sig), Buffer.from(attendu))) return '';
    if (!(Number(parts.pop()) > Date.now()) && !memeExpire) return '';
    return parts.join('.');
}
/*--------------------------------------------------------VERIFICATION JOUEUR--------------------------------------------------------*/
async function getAuthenticatedPlayer(token) {
    const player = findPlayerByToken(token);
    if (!player) {
        throw new Error('Utilisateur non reconnu');
    } if (!player.phone) {
        throw new Error( 'Numéro de téléphone manquant' );
    } const phone = normalizePhone(player.phone);
    if (!validatePhone(phone)) {
        throw new Error( 'Numéro de téléphone invalide' );
    } await ensureWallet(player);
    return {
        player, phone
    };
}
/*--------------------------------------------------------CREER UNE PARTIE UNIQUE--------------------------------------------------------*/
async function createSecureGame({
    token, gameType, mode = 'player'
}) {
    const {
        player, phone
    } = await getAuthenticatedPlayer(token);
    const config = getSecureGameConfig(gameType);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        /* Verrouille le portefeuille pendant la création de la partie. */
        const walletResult = await client.query( ` SELECT * FROM player_wallets WHERE phone = $1 FOR UPDATE `, [phone] );
        if (!walletResult.rowCount) {
            throw new Error( 'Portefeuille introuvable' );
        } const wallet = walletResult.rows[0];
        /* EMPÊCHE LE JOUEUR DE CREER UNE DEUXIEME PARTIE ACTIVE */
        const activeResult = await client.query( ` SELECT id FROM game_sessions WHERE player_id = $1 AND game_type = $2 AND status = 'active' LIMIT 1 `, [ String(player.id), config.game ] );
        if (activeResult.rowCount > 0) {
            throw new Error( 'Vous avez déjà une partie active pour ce jeu' );
        }
        /* Vérification du solde */
        if ( Number(wallet.points) < config.cost ) {
            throw new Error( 'Points insuffisants' );
        }
        /* ID UNIQUE DE PARTIE */
        const gameId = generateGameId();
        /* RETRAIT DE LA MISE */
        const updateWallet = await client.query( ` UPDATE player_wallets SET points = points - $1, total_spent = total_spent + $1, updated_at = CURRENT_TIMESTAMP WHERE phone = $2 AND points >= $1 RETURNING * `, [ config.cost, phone ] );
        if ( updateWallet.rowCount !== 1 ) {
            throw new Error( 'Impossible de retirer la mise' );
        }
        /* HISTORIQUE */
        await client.query( ` INSERT INTO point_transactions ( phone, type, points, reason ) VALUES ( $1, 'debit', $2, $3 ) `, [ phone, config.cost, `Mise ${config.game}` ] );
        /* CREATION PARTIE */
        await client.query( ` INSERT INTO game_sessions ( id, player_id, phone, game_type, mode, stake, reward, status ) VALUES ( $1, $2, $3, $4, $5, $6, $7, 'active' ) `, [ gameId, String(player.id), phone, config.game, mode, config.cost, config.reward ] );
        await client.query('COMMIT');
        await emitWalletUpdate(phone);
        return {
            gameId, gameType: config.game, stake: config.cost, reward: config.reward, playerId: String(player.id), remainingPoints: Number( updateWallet.rows[0].points )
        };
    } catch (err) {
        await client.query( 'ROLLBACK' );
        throw err;
    } finally {
        client.release();
    }
}
/*--------------------------------------------------------RECUPERER UNE PARTIE--------------------------------------------------------*/
async function getSecureGame(gameId) {
    const result = await pool.query( ` SELECT * FROM game_sessions WHERE id = $1 `, [gameId] );
    return result.rows[0] || null;
}
/*--------------------------------------------------------VERIFIER QUE LA PARTIE APPARTIENT AU JOUEUR--------------------------------------------------------*/
async function authorizeGamePlayer( gameId, token) {
    const player = findPlayerByToken(token);
    if (!player) {
        throw new Error( 'Utilisateur non reconnu' );
    } const game = await getSecureGame(gameId);
    if (!game) {
        throw new Error( 'Partie introuvable' );
    } if ( String(game.player_id) !== String(player.id) ) {
        /* Le joueur ne peut jamais utiliser la partie d'un autre. */
        throw new Error( 'Accès à cette partie refusé' );
    } if ( game.status !== 'active' ) {
        throw new Error( 'Cette partie est déjà terminée' );
    } return {
        game, player
    };
}
/*--------------------------------------------------------FERMER UNE PARTIE SANS GAIN--------------------------------------------------------*/
async function cancelSecureGame( gameId, token) {
    const {
        game
    } = await authorizeGamePlayer( gameId, token );
    const result = await pool.query( ` UPDATE game_sessions SET status = 'cancelled', finished_at = CURRENT_TIMESTAMP WHERE id = $1 AND status = 'active' RETURNING * `, [game.id] );
    return result.rows[0] || null;
}
/*--------------------------------------------------------PAYER UN GAGNANT UNE SEULE FOIS--------------------------------------------------------*/
async function finishSecureGame({
    gameId, winnerPlayerId, result = 'win'
}) {
    const client = await pool.connect();
    try {
        await client.query( 'BEGIN' );
        /* VERROUILLAGE DE LA PARTIE Cela empêche deux requêtes simultanées de payer deux fois. */
        const gameResult = await client.query( ` SELECT * FROM game_sessions WHERE id = $1 FOR UPDATE `, [gameId] );
        if ( gameResult.rowCount === 0 ) {
            throw new Error( 'Partie introuvable' );
        } const game = gameResult.rows[0];
        /* Partie déjà terminée */
        if ( game.status !== 'active' ) {
            await client.query( 'ROLLBACK' );
            return {
                alreadyFinished: true, game
            };
        }
        /* Vérification gagnant */
        if ( result === 'win' && String( winnerPlayerId ) !== String( game.player_id ) ) {
            /* Le serveur ne paie jamais un joueur qui n'est pas autorisé à recevoir ce gain. */
            throw new Error( 'Gagnant non autorisé' );
        }
        /* MATCH NUL */
        if (result === 'draw') {
            await client.query( ` UPDATE game_sessions SET status = 'finished', result = 'draw', finished_at = CURRENT_TIMESTAMP WHERE id = $1 `, [gameId] );
            await client.query( 'COMMIT' );
            return {
                alreadyFinished: false, result: 'draw', reward: 0
            };
        }
        /* GAIN */
        const reward = Number(game.reward);
        if ( !Number.isInteger(reward) || reward <= 0 ) {
            await client.query( ` UPDATE game_sessions SET status = 'finished', result = 'win', winner_player_id = $2, finished_at = CURRENT_TIMESTAMP WHERE id = $1 `, [ gameId, String(winnerPlayerId) ] );
            await client.query( 'COMMIT' );
            return {
                alreadyFinished: false, result: 'win', reward: 0
            };
        }
        /* PAIEMENT ATOMIQUE */
        const walletResult = await client.query( ` UPDATE player_wallets SET points = points + $1, total_won = total_won + $1, updated_at = CURRENT_TIMESTAMP WHERE phone = $2 RETURNING * `, [ reward, game.phone ] );
        if ( walletResult.rowCount !== 1 ) {
            throw new Error( 'Portefeuille introuvable' );
        }
        /* HISTORIQUE DU GAIN */
        await client.query( ` INSERT INTO point_transactions ( phone, type, points, reason ) VALUES ( $1, 'win', $2, $3 ) `, [ game.phone, reward, `Gain ${game.game_type}` ] );
        /* MARQUER LA PARTIE COMME TERMINEE ET PAYEE */
        await client.query( ` UPDATE game_sessions SET status = 'finished', result = 'win', winner_player_id = $2, payout_done = TRUE, finished_at = CURRENT_TIMESTAMP WHERE id = $1 `, [ gameId, String(winnerPlayerId) ] );
        await client.query( 'COMMIT' );
        await emitWalletUpdate( game.phone );
        return {
            alreadyFinished: false, result: 'win', reward, wallet: walletResult.rows[0]
        };
    } catch (err) {
        await client.query( 'ROLLBACK' );
        throw err;
    } finally {
        client.release();
    }
} pool.connect() .then(() => console.log('✅ Connecté à Postgres')) .catch(err => console.error('❌ Erreur Postgres:', err));
const app = express();
app.set('trust proxy', 1); /* Render : le vrai IP du joueur (limite d'essais de connexion) */
/* protections du navigateur */
app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
    next();
});
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*'
    }
});
let liveMatches = {
};
let fullGamePlayers = [];
const accounts = new Map();
const onlineUsers = new Map();
let magic = null; /* boule magique : installée en bas du fichier */
/*========================================================INITIALISATION DATABASE========================================================*/
async function initializeDatabase() {
    try {
        await pool.query(`CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email VARCHAR(255) UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            firstname VARCHAR(100) NOT NULL,
            name VARCHAR(100) NOT NULL,
            phone VARCHAR(30),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_enc TEXT`);
        /* Parrainage des joueurs : code unique par joueur + qui l'a parrainé */
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ref_code TEXT`);
        await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS referrer_id TEXT`);
        await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_ref_code_idx ON users(ref_code) WHERE ref_code IS NOT NULL`);
        await pool.query(`CREATE INDEX IF NOT EXISTS users_referrer_idx ON users(referrer_id) WHERE referrer_id IS NOT NULL`);
        await pool.query(`CREATE TABLE IF NOT EXISTS player_wallets (
            phone VARCHAR(30) PRIMARY KEY, player_id TEXT, firstname VARCHAR(100), name VARCHAR(100),
            points BIGINT NOT NULL DEFAULT 0, total_added BIGINT NOT NULL DEFAULT 0,
            total_spent BIGINT NOT NULL DEFAULT 0, total_won BIGINT NOT NULL DEFAULT 0,
            total_paid BIGINT NOT NULL DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
        await pool.query(`CREATE TABLE IF NOT EXISTS point_transactions (
            id BIGSERIAL PRIMARY KEY, phone VARCHAR(30) NOT NULL, type VARCHAR(30) NOT NULL,
            points BIGINT NOT NULL, reason TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
        await pool.query(`CREATE TABLE IF NOT EXISTS game_sessions (
            id UUID PRIMARY KEY, player_id TEXT NOT NULL, phone VARCHAR(30) NOT NULL,
            game_type VARCHAR(30) NOT NULL, mode VARCHAR(30) NOT NULL DEFAULT 'player',
            stake BIGINT NOT NULL, reward BIGINT NOT NULL DEFAULT 0, status VARCHAR(30) NOT NULL DEFAULT 'active',
            winner_player_id TEXT, result VARCHAR(30), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, finished_at TIMESTAMP,
            payout_done BOOLEAN NOT NULL DEFAULT FALSE, last_action_id UUID,
            action_count INTEGER NOT NULL DEFAULT 0
        )`);
        await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS unique_active_game_per_player
            ON game_sessions(player_id, game_type) WHERE status = 'active'`);

        // Les tournois et leurs matchs sont persistés en JSONB afin de conserver
        // exactement l'état du jeu sans casser les quatre moteurs existants.
        await pool.query(`CREATE TABLE IF NOT EXISTS tournaments (
            id UUID PRIMARY KEY, status VARCHAR(30) NOT NULL, current_round INTEGER NOT NULL DEFAULT 0,
            started_at TIMESTAMP, round_scheduled_at TIMESTAMP, final_scheduled_at TIMESTAMP,
            winner_player_id TEXT, total_players INTEGER NOT NULL DEFAULT 0,
            prize BIGINT NOT NULL DEFAULT 0, commission BIGINT NOT NULL DEFAULT 0,
            data JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
        await pool.query(`CREATE TABLE IF NOT EXISTS tournament_players (
            tournament_id UUID NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
            player_id TEXT NOT NULL, data JSONB NOT NULL, PRIMARY KEY(tournament_id, player_id)
        )`);
        await pool.query(`CREATE TABLE IF NOT EXISTS tournament_matches (
            id UUID PRIMARY KEY, tournament_id UUID NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
            round INTEGER NOT NULL, game_type VARCHAR(30) NOT NULL, datetime TIMESTAMP NOT NULL,
            played BOOLEAN NOT NULL DEFAULT FALSE, started BOOLEAN NOT NULL DEFAULT FALSE,
            winner TEXT, data JSONB NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_tournament_matches_round
            ON tournament_matches(tournament_id, round)`);
        await pool.query(`ALTER TABLE tournaments ALTER COLUMN started_at TYPE TIMESTAMPTZ USING started_at AT TIME ZONE 'UTC'`).catch(()=>{});
        await pool.query(`ALTER TABLE tournaments ALTER COLUMN round_scheduled_at TYPE TIMESTAMPTZ USING round_scheduled_at AT TIME ZONE 'UTC'`).catch(()=>{});
        await pool.query(`ALTER TABLE tournaments ALTER COLUMN final_scheduled_at TYPE TIMESTAMPTZ USING final_scheduled_at AT TIME ZONE 'UTC'`).catch(()=>{});
        await pool.query(`ALTER TABLE tournament_matches ALTER COLUMN datetime TYPE TIMESTAMPTZ USING datetime AT TIME ZONE 'UTC'`).catch(()=>{});

        console.log('✅ PostgreSQL : tables prêtes');
    } catch (err) {
        console.error('❌ PostgreSQL : impossible de créer les tables :', err.message);
        throw err;
    }
}
const databaseReady = initializeDatabase();
/*========================================================POINTS GAGNÉS PAR GAMEONLINE========================================================
  Une ligne par gain (abonnement boule magique, 500 pts de terrain, commission de tournoi, mise perdue, parrainage de tournoi).
  "ref" est unique : un même gain ne peut jamais être compté deux fois. Le compteur du dashboard repart à 0 le 1er de chaque mois. */
const gainsPret = databaseReady.then(() => pool.query(`CREATE TABLE IF NOT EXISTS gameonline_gains (
    id SERIAL PRIMARY KEY, categorie TEXT NOT NULL, points BIGINT NOT NULL, ref TEXT UNIQUE NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)`)).catch(e => console.error('Table gains GameOnline :', e.message));
async function gainGO(categorie, points, ref) {
    try {
        points = Math.round(Number(points));
        if (!points || !ref) return;
        await gainsPret;
        await pool.query('INSERT INTO gameonline_gains (categorie, points, ref) VALUES ($1,$2,$3) ON CONFLICT (ref) DO NOTHING', [categorie, points, String(ref)]);
    } catch (e) { console.error('Gain GameOnline :', e.message); }
}

async function waitForDatabase() {
    await databaseReady;
    await loadPersistentState();
}

async function loadPersistentState() {
    // Restaurer les comptes utilisateurs après un redémarrage de Render.
    const users = await pool.query(`SELECT id,email,password_hash,firstname,name,phone FROM users ORDER BY created_at ASC`);
    fullGamePlayers = users.rows.map(u => ({
        id: u.id, email: u.email, firstname: u.firstname, name: u.name,
        phone: normalizePhone(u.phone || ''), games: ['dame','morpion','puissance4','echecs'],
        gameType: 'dame', wins: 0, losses: 0, eliminated: false,
        joinedAt: Date.now(), status: 'active', points: 0
    }));
    accounts.clear();
    users.rows.forEach(u => accounts.set(u.email, { passwordHash: u.password_hash, playerId: u.id }));

    const tr = await pool.query(`SELECT * FROM tournaments ORDER BY created_at DESC LIMIT 1`);
    if (!tr.rowCount) return;
    const row = tr.rows[0];
    const data = row.data || {};
    tournament = {
        players: Array.isArray(data.players) ? data.players : [],
        matches: [], status: row.status, currentRound: row.current_round,
        winner: data.winner || null,
        startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
        roundScheduledAt: row.round_scheduled_at ? new Date(row.round_scheduled_at).toISOString() : (data.roundScheduledAt || null),
        finalScheduledAt: row.final_scheduled_at ? new Date(row.final_scheduled_at).toISOString() : (data.finalScheduledAt || null),
        nextRoundAt: data.nextRoundAt || null, tournamentId: row.id
    };
    const mr = await pool.query(`SELECT * FROM tournament_matches WHERE tournament_id=$1 ORDER BY round,id`, [row.id]);
    tournament.matches = mr.rows.map(r => {
        const m = r.data || {};
        m.id = r.id; m.round = r.round; m.gameType = r.game_type;
        m.datetime = new Date(r.datetime).toISOString(); m.played = r.played; m.started = r.started; m.winner = r.winner; if (r.played) m.verrou = true; /* résultat définitif : personne ne peut le modifier */
        m.connectedPlayers = new Set(); m.aiReplaced = Array.isArray(m.aiReplaced) ? m.aiReplaced : [];
        m.drawPending = false; /* un nul en cours au moment du redémarrage : la partie est rejouée */
        if (!m.played && !m.started) m.graceUntil = Date.now() + 3 * 60 * 1000; /* après redémarrage, on laisse 3 min aux joueurs */
        return m;
    });
    if (tournament.status === 'running') {
        tournament.matches.filter(m => !m.played && m.started && aiSide(m) === m.state?.currentPlayer).forEach(scheduleAIMove);
        tournament.matches.filter(m => !m.played && m.started && m.drawCount && !m.state).forEach(m => initializeMatchState(m));
    }
    console.log(`♻️ Tournoi restauré depuis PostgreSQL : round ${tournament.currentRound}, ${tournament.players.length} joueurs, ${tournament.matches.length} matchs.`);
}

async function persistTournamentNow() {
    try {
        await databaseReady;
        if (!tournament.tournamentId) tournament.tournamentId = crypto.randomUUID();
        const safePlayers = Array.isArray(tournament.players) ? tournament.players : [];
        const safeMatches = tournament.matches.map(m => ({
            ...m, connectedPlayers: undefined
        }));
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`INSERT INTO tournaments
                (id,status,current_round,started_at,round_scheduled_at,final_scheduled_at,winner_player_id,total_players,prize,commission,data)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status,current_round=EXCLUDED.current_round,
                started_at=EXCLUDED.started_at,round_scheduled_at=EXCLUDED.round_scheduled_at,
                final_scheduled_at=EXCLUDED.final_scheduled_at,winner_player_id=EXCLUDED.winner_player_id,
                total_players=EXCLUDED.total_players,prize=EXCLUDED.prize,commission=EXCLUDED.commission,
                data=EXCLUDED.data,updated_at=CURRENT_TIMESTAMP`, [
                    tournament.tournamentId, tournament.status, tournament.currentRound,
                    tournament.startedAt ? new Date(tournament.startedAt) : null,
                    tournament.roundScheduledAt ? new Date(tournament.roundScheduledAt) : null,
                    tournament.finalScheduledAt ? new Date(tournament.finalScheduledAt) : null,
                    tournament.winner && !tournament.winner.isAI ? String(tournament.winner.id) : null,
                    safePlayers.filter(p => !p.isAI).length, Number(tournament.prize || 0), Number(tournament.commission || 0),
                    JSON.stringify({ players: safePlayers, winner: tournament.winner, roundScheduledAt: tournament.roundScheduledAt || null,
                        finalScheduledAt: tournament.finalScheduledAt || null, nextRoundAt: tournament.nextRoundAt || null })
                ]);
            await client.query(`DELETE FROM tournament_players WHERE tournament_id=$1`, [tournament.tournamentId]);
            const LOT = 500; /* insertions groupées : 5 000 joueurs et 2 500 matchs sans milliers de requêtes */
            for (let i = 0; i < safePlayers.length; i += LOT) {
                const l = safePlayers.slice(i, i + LOT);
                await client.query(`INSERT INTO tournament_players(tournament_id,player_id,data) SELECT $1::uuid, x.id, x.d::jsonb FROM unnest($2::text[],$3::text[]) AS x(id,d)`,
                    [tournament.tournamentId, l.map(p => String(p.id)), l.map(p => JSON.stringify(p))]);
            }
            await client.query(`DELETE FROM tournament_matches WHERE tournament_id=$1`, [tournament.tournamentId]);
            for (let i = 0; i < safeMatches.length; i += LOT) {
                const l = safeMatches.slice(i, i + LOT);
                await client.query(`INSERT INTO tournament_matches(id,tournament_id,round,game_type,datetime,played,started,winner,data)
                    SELECT x.id::uuid, $1::uuid, x.r, x.g, x.t::timestamptz, x.p, x.s, x.w, x.d::jsonb
                    FROM unnest($2::text[],$3::int[],$4::text[],$5::text[],$6::boolean[],$7::boolean[],$8::text[],$9::text[]) AS x(id,r,g,t,p,s,w,d)`,
                    [tournament.tournamentId, l.map(m => m.id), l.map(m => m.round), l.map(m => m.gameType), l.map(m => new Date(m.datetime).toISOString()),
                     l.map(m => !!m.played), l.map(m => !!m.started), l.map(m => m.winner ? String(m.winner) : null), l.map(m => JSON.stringify(m))]);
            }
            await client.query('COMMIT');
        } catch (e) { await client.query('ROLLBACK'); throw e; }
        finally { client.release(); }
    } catch (err) { console.error('❌ Sauvegarde tournoi:', err.message); }
}
/* Les sauvegardes demandées à la suite sont regroupées en une seule (évite de tout réécrire à chaque coup ou inscription) */
let persistTimer = null, persistEnCours = Promise.resolve(), persistAttente = [];
function persistTournament() {
    if(tournament.parrain) return sauverParrain(tournament);
    return new Promise(resolve => {
        persistAttente.push(resolve);
        if (persistTimer) return;
        persistTimer = setTimeout(async () => {
            persistTimer = null;
            const attente = persistAttente; persistAttente = [];
            persistEnCours = persistEnCours.then(() => persistTournamentNow());
            await persistEnCours; attente.forEach(r => r());
        }, 800);
    });
}

/*========================================================EXPRESS========================================================*/
/* Webhook SMS : on lit le corps tel quel, même si l'application l'a mal écrit (retour à la ligne, guillemet dans le SMS). */
function lireCorpsSms(brut) {
    const t = String(brut || '').trim();
    try { const o = JSON.parse(t); if (o && typeof o === 'object') return o; } catch (e) {}
    const o = {};
    const champ = nom => { const m = t.match(new RegExp('["\u201c\u201d]' + nom + '["\u201c\u201d]\\s*:\\s*["\u201c\u201d]([\\s\\S]*?)["\u201c\u201d]\\s*(?=,\\s*["\u201c\u201d](?:secret|from|message)["\u201c\u201d]\\s*:|\\}\\s*$)')); if (m) o[nom] = m[1]; };
    champ('secret'); champ('from'); champ('message');
    if (Object.keys(o).length) return o;
    if (/^(secret|from|message)=/.test(t)) return Object.fromEntries(new URLSearchParams(t));
    return { message: t };
}
app.use('/api/paiement/sms', express.text({ type: () => true, limit: '100kb' }), (req, res, next) => {
    if (req.method === 'POST') {
        req.body = lireCorpsSms(req.body);
        res.on('finish', () => console.log('SMS webhook : réponse ' + res.statusCode + ' · champs reçus : ' + Object.keys(req.body).join(', ')));
    }
    next();
});
app.use(express.json({ limit: '4mb', verify: (req, res, buf) => { if (req.url && req.url.indexOf('/api/paiement/sms') === 0) req.rawBody = buf.toString('utf8').slice(0, 4000); } }));
/* Sécurité : ne jamais servir le code du serveur ni ses fichiers de configuration */
app.use((req, res, next) => {
    let chemin = '';
    try { chemin = decodeURIComponent(req.path).toLowerCase(); } catch (e) { return res.status(400).send('Requête invalide'); }
    if (/(^|\/)\./.test(chemin) || /(^|\/)(server\.js|push\.js|boule-magique\.js|paiement-sms\.js|partner\.js|package(-lock)?\.json|node_modules)(\/|$)/.test(chemin)) {
        return res.status(404).send('Not found');
    }
    next();
});
/* Manifeste de l'application du dashboard (installable, en paysage). Servi par le serveur : il ne dépend d'aucun fichier à copier. */
app.get('/dashboard.webmanifest', (req, res) => {
    res.set('Content-Type', 'application/manifest+json; charset=utf-8');
    res.set('Cache-Control', 'no-cache');
    res.send(JSON.stringify({
        id: '/dashboard.html', name: 'GameOnline Dashboard', short_name: 'Dashboard',
        description: 'Administration GameOnline : joueurs, points et paiements', lang: 'fr',
        start_url: '/dashboard.html', scope: '/dashboard.html', display: 'standalone', orientation: 'landscape',
        prefer_related_applications: false, background_color: '#080d16', theme_color: '#101827',
        icons: [
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
        ]
    }));
});
app.use(express.static('public', {
    maxAge: '1'
}));
app.use(express.static(__dirname, {
    maxAge: '1'
}));
/* Pages HTML : la majuscule/minuscule n'a plus d'importance (Chevaux.html = chevaux.html)
   et l'ancienne adresse lotterie.html mène à loterie.html. */
const ALIAS_PAGES = { 'lotterie.html': 'loterie.html' };
app.use((req, res, next) => {
    if (req.method !== 'GET' || !/\.html$/i.test(req.path)) return next();
    let voulu = '';
    try { voulu = decodeURIComponent(req.path).replace(/^\/+/, '').toLowerCase(); } catch (e) { return next(); }
    if (!voulu || voulu.includes('/') || voulu.includes('\\') || voulu.includes('..')) return next();
    voulu = ALIAS_PAGES[voulu] || voulu;
    for (const dossier of [path.join(__dirname, 'public'), __dirname]) {
        try {
            const trouve = fs.readdirSync(dossier).find(nom => nom.toLowerCase() === voulu);
            if (trouve) return res.sendFile(path.join(dossier, trouve));
        } catch (e) { /* dossier absent : on continue */ }
    }
    next();
});
/*========================================================UTILITAIRES POINTS========================================================*/
function normalizePhone(phone) {
    if (!phone) return '';
    return String(phone) .replace(/\s+/g, '') .replace(/-/g, '');
}function validatePhone(phone) {
    const cleaned = normalizePhone(phone);
    return /^\+?[0-9]{8,15}$/.test(cleaned);
}function getGameCost(gameType) {
    return GAME_COSTS[String(gameType || '').toLowerCase()] || 0;
}function getGameReward(gameType) {
    return GAME_WIN_REWARDS[String(gameType || '').toLowerCase()] || 0;
}function requireAdmin(req, res, next) {
    const key = req.headers['x-admin-key'] || (req.body && req.body.adminKey) || req.query.adminKey;
    if (!key || key !== ADMIN_KEY) {
        if (key && tropEssais('admin:' + req.ip, 10, 600000)) return res.status(429).json({ success: false, error: 'Trop d’essais. Réessayez plus tard.' });
        return res.status(403).json({
            success: false, error: 'Accès administrateur refusé'
        });
    } next();
}
/*========================================================WALLET========================================================*/
async function ensureWallet(player) {
    const phone = normalizePhone(player.phone);
    if (!phone) {
        throw new Error('Numéro de téléphone manquant');
    } await pool.query(` INSERT INTO player_wallets ( phone, player_id, firstname, name ) VALUES ($1,$2,$3,$4) ON CONFLICT (phone) DO UPDATE SET player_id = COALESCE(EXCLUDED.player_id, player_wallets.player_id), firstname = COALESCE(EXCLUDED.firstname, player_wallets.firstname), name = COALESCE(EXCLUDED.name, player_wallets.name), updated_at = CURRENT_TIMESTAMP `, [ phone, String(player.id || ''), player.firstname || '', player.name || '' ]);
    return phone;
}async function getWallet(phone) {
    const cleaned = normalizePhone(phone);
    if (!cleaned) {
        return null;
    } const result = await pool.query(` SELECT phone, player_id, firstname, name, points, total_added, total_spent, total_won, total_paid, created_at, updated_at FROM player_wallets WHERE phone = $1 `, [cleaned]);
    return result.rows[0] || null;
}async function addPoints(phone, amount, reason = 'Crédit de points') {
    const cleaned = normalizePhone(phone);
    const points = Number(amount);
    if (!cleaned) {
        throw new Error('Numéro de téléphone invalide');
    } if (!Number.isInteger(points) || points <= 0) {
        throw new Error('Nombre de points invalide');
    } const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(` UPDATE player_wallets SET points = points + $1, total_added = total_added + $1, updated_at = CURRENT_TIMESTAMP WHERE phone = $2 RETURNING * `, [points, cleaned]);
        if (result.rowCount === 0) {
            throw new Error('Joueur introuvable');
        } await client.query(` INSERT INTO point_transactions ( phone, type, points, reason ) VALUES ($1,$2,$3,$4) `, [ cleaned, 'credit', points, reason ]);
        await client.query('COMMIT');
        return result.rows[0];
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}async function spendPoints(phone, amount, reason = 'Partie') {
    const cleaned = normalizePhone(phone);
    const points = Number(amount);
    if (!cleaned) {
        throw new Error('Numéro de téléphone invalide');
    } if (!Number.isInteger(points) || points <= 0) {
        throw new Error('Nombre de points invalide');
    } const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(` UPDATE player_wallets SET points = points - $1, total_spent = total_spent + $1, updated_at = CURRENT_TIMESTAMP WHERE phone = $2 AND points >= $1 RETURNING * `, [ points, cleaned ]);
        if (result.rowCount === 0) {
            throw new Error('Solde de points insuffisant');
        } await client.query(` INSERT INTO point_transactions ( phone, type, points, reason ) VALUES ($1,$2,$3,$4) `, [ cleaned, 'debit', points, reason ]);
        await client.query('COMMIT');
        if (/^(Mise (?!dame|morpion|echecs|puissance4)|Pari sportif|Participation course)/.test(String(reason))) planifierBonusMises(cleaned);
        return result.rows[0];
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}async function giveWinningPoints( phone, amount, reason = 'Gain de partie') {
    const cleaned = normalizePhone(phone);
    const points = Number(amount);
    if (!cleaned) {
        throw new Error('Numéro invalide');
    } if (!Number.isInteger(points) || points <= 0) {
        return null;
    } const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(` UPDATE player_wallets SET points = points + $1, total_won = total_won + $1, updated_at = CURRENT_TIMESTAMP WHERE phone = $2 RETURNING * `, [ points, cleaned ]);
        if (result.rowCount === 0) {
            throw new Error('Joueur introuvable');
        } await client.query(` INSERT INTO point_transactions ( phone, type, points, reason ) VALUES ($1,$2,$3,$4) `, [ cleaned, 'win', points, reason ]);
        await client.query('COMMIT');
        return result.rows[0];
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}async function markPointsPaid( phone, amount, reason = 'Gain payé') {
    const cleaned = normalizePhone(phone);
    const points = Number(amount);
    if (!cleaned) {
        throw new Error('Numéro invalide');
    } if (!Number.isInteger(points) || points <= 0) {
        throw new Error('Nombre de points invalide');
    } const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await client.query(` UPDATE player_wallets SET total_paid = total_paid + $1, total_won = GREATEST(total_won - $1, 0), updated_at = CURRENT_TIMESTAMP WHERE phone = $2 AND total_won >= $1 RETURNING * `, [ points, cleaned ]);
        if (result.rowCount === 0) {
            throw new Error( 'Le joueur ne possède pas assez de gains à payer' );
        } await client.query(` INSERT INTO point_transactions ( phone, type, points, reason ) VALUES ($1,$2,$3,$4) `, [ cleaned, 'paid', points, reason ]);
        await client.query('COMMIT');
        return result.rows[0];
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}async function emitWalletUpdate(phone) {
    const wallet = await getWallet(phone);
    if (!wallet) return;
    io.emit('walletUpdate', {
        phone: wallet.phone, points: Number(wallet.points), totalAdded: Number(wallet.total_added), totalSpent: Number(wallet.total_spent), totalWon: Number(wallet.total_won), totalPaid: Number(wallet.total_paid)
    });
    io.emit('dashboardUpdate');
}
/*========================================================BONUS DE BIENVENUE========================================================*/
function programmerBonusInscription(phone) {
    setTimeout(async () => {
        try {
            /* un seul bonus par numéro, même si quelqu'un crée plusieurs comptes */
            const deja = await pool.query(`SELECT 1 FROM point_transactions WHERE phone = $1 AND reason = $2 LIMIT 1`, [phone, 'Bonus de bienvenue']);
            if (deja.rowCount) return;
            await addPoints(phone, SIGNUP_BONUS_POINTS, 'Bonus de bienvenue');
            await emitWalletUpdate(phone);
        } catch (err) {
            console.error('Bonus inscription:', err.message);
        }
    }, SIGNUP_BONUS_DELAY_MS);
}
/*========================================================BONUS DE MISES DU JOUR========================================================*/
function planifierBonusMises() {} /* plus de bonus du jour : voir le bonus du mois */

/* Bonus du mois : 10 CDF mis de côté par mise (quel que soit son montant), rendus une fois le mois terminé */
const BONUS_PAR_MISE = 10, BONUS_PREMIER_MOIS = '2027-01';
async function verserBonusMensuel() {
    const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Kinshasa' }));
    d.setDate(1); d.setMonth(d.getMonth() - 1);
    const mois = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    if (mois < BONUS_PREMIER_MOIS) return;
    const client = await pool.connect();
    let payes = [];
    try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('bonusmensuel'))`);
        const r = await client.query(`
            WITH m AS (
                SELECT phone, (SUM(CASE WHEN type = 'debit' THEN 1 ELSE -1 END) * $3::int)::int AS total
                FROM point_transactions
                WHERE to_char((created_at AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'Africa/Kinshasa', 'YYYY-MM') = $1
                  AND ((type = 'debit' AND (reason LIKE 'Mise %' OR reason = 'Pari sportif' OR reason LIKE 'Participation course%'))
                    OR (type = 'credit' AND reason IN ('Remboursement mise aviator','Remboursement pari sportif')))
                GROUP BY phone
            ), u AS (
                UPDATE player_wallets w SET points = w.points + m.total, total_added = w.total_added + m.total, updated_at = CURRENT_TIMESTAMP
                FROM m WHERE w.phone = m.phone AND m.total > 0
                  AND NOT EXISTS (SELECT 1 FROM point_transactions p WHERE p.phone = m.phone AND p.reason = $2::text)
                RETURNING w.phone, m.total
            )
            INSERT INTO point_transactions (phone, type, points, reason)
            SELECT phone, 'credit', total, $2::text FROM u RETURNING phone`, [mois, 'Bonus du mois ' + mois, BONUS_PAR_MISE]);
        payes = r.rows;
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
    for (const p of payes) await emitWalletUpdate(p.phone);
}
const lancerBonusMensuel = () => verserBonusMensuel().catch(err => console.error('Bonus du mois:', err.message));
setTimeout(lancerBonusMensuel, 60000);
setInterval(lancerBonusMensuel, 3600000);
app.get('/health', (req, res) => {
    res.status(200).send('OK');
});
/*========================================================PAGES========================================================*/
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/mode.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'mode.html')));
app.get('/jeu.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'jeu.html')));
app.get('/programme.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'programme.html')));
app.get('/inscription.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'inscription.html')));
app.get('/tournoi.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'tournoi.html')));
app.get('/Dametournoi.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'Dametournoi.html')));
app.get('/Morpiontournoi.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'Morpiontournoi.html')));
app.get('/Échectournoi.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'Échectournoi.html')));
app.get('/Echectournoi.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'Échectournoi.html')));
app.get('/Puissance4tournoi.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'Puissance4tournoi.html')));
app.get('/dashboard.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));
app.get('/login.html', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
/*========================================================TOURNOI========================================================*/
let tournament = {
    players: [],
    matches: [],
    status: 'closed',
    currentRound: 0,
    winner: null,
    startedAt: null,
    finalScheduledAt: null
};

const TOURNAMENT_TIMEZONE = 'Africa/Kinshasa';
const TOURNAMENT_FIRST_ROUND_HOUR = 9;
const TOURNAMENT_FIRST_ROUND_MINUTE = 0;
const TOURNAMENT_FINAL_HOUR = 20; /* finale : dimanche 20h00 (heure de Kinshasa) */
const TOURNAMENT_FINAL_MINUTE = 0;
const MANY_PLAYERS_THRESHOLD = 16;
const MANY_PLAYERS_INTERVAL_MS = 5 * 60 * 60 * 1000;
const FEW_PLAYERS_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MATCH_START_GRACE_MS = 3 * 60 * 1000; /* 3 minutes : si l'adversaire ne se connecte pas, victoire par forfait pour celui qui est en ligne */
const TOURNAMENT_REMINDER_MS = 15 * 60 * 1000; /* rappel envoyé 15 min avant le match */

function generateAccessCode(phone) {
    const cleaned = phone.replace(/\D/g, '');
    return cleaned.slice(-4) + Math.floor(Math.random() * 10);
}
function melanger(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}
function isPlayerInMatch(match, playerId) {
    return String(match.originalP1?.id || match.p1?.id) === String(playerId) ||
           String(match.originalP2?.id || match.p2?.id) === String(playerId);
}
function timeAgo(timestamp) {
    const diff = Date.now() - timestamp;
    const min = Math.floor(diff / 60000);
    if (min < 1) return "À l'instant";
    if (min < 60) return `Il y a ${min} min`;
    const h = Math.floor(min / 60);
    if (h < 24) return `Il y a ${h}h`;
    return `Il y a ${Math.floor(h / 24)}j`;
}
function inscriptionOuverte() {
    if (FORCE_OPEN) return true;
    const day = new Intl.DateTimeFormat('fr-FR', {
        timeZone: TOURNAMENT_TIMEZONE,
        weekday: 'long'
    }).format(new Date()).toLowerCase();
    return day === 'samedi' || day === 'dimanche';
}
function kinshasaParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: TOURNAMENT_TIMEZONE,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).formatToParts(date).reduce((a,p) => (a[p.type] = p.value, a), {});
    return parts;
}
function zonedDateTime(year, month, day, hour, minute = 0, second = 0) {
    // Africa/Kinshasa is UTC+1. This project is configured for Kinshasa.
    return new Date(Date.UTC(year, month - 1, day, hour - 1, minute, second));
}
function nextMondayAtFirstRound() {
    const now = new Date();
    const p = kinshasaParts(now);
    const current = new Date(Date.UTC(Number(p.year), Number(p.month)-1, Number(p.day), 0, 0, 0));
    const weekday = new Date(current).getUTCDay();
    let days = (1 - weekday + 7) % 7;
    if (days === 0) {
        const todayRound = zonedDateTime(Number(p.year), Number(p.month), Number(p.day), TOURNAMENT_FIRST_ROUND_HOUR, TOURNAMENT_FIRST_ROUND_MINUTE);
        if (todayRound.getTime() <= Date.now()) days = 7;
    }
    current.setUTCDate(current.getUTCDate() + days);
    const y = current.getUTCFullYear(), m = current.getUTCMonth()+1, d = current.getUTCDate();
    return zonedDateTime(y,m,d,TOURNAMENT_FIRST_ROUND_HOUR,TOURNAMENT_FIRST_ROUND_MINUTE);
}
function fridayFinalOfWeek(fromDate) { /* nom conservé : renvoie maintenant le DIMANCHE 20h00 de la semaine du lundi de départ */
    const p = kinshasaParts(fromDate);
    const current = new Date(Date.UTC(Number(p.year), Number(p.month)-1, Number(p.day), 0, 0, 0));
    const weekday = current.getUTCDay();
    const daysToSunday = (7 - weekday) % 7;
    current.setUTCDate(current.getUTCDate() + daysToSunday);
    return zonedDateTime(current.getUTCFullYear(), current.getUTCMonth()+1, current.getUTCDate(), TOURNAMENT_FINAL_HOUR, TOURNAMENT_FINAL_MINUTE);
}
function countRoundsForPlayers(n) {
    return Math.max(1, Math.ceil(Math.log2(Math.max(2, n))));
}
function chooseRoundInterval(playerCount) {
    return playerCount > MANY_PLAYERS_THRESHOLD ? MANY_PLAYERS_INTERVAL_MS : FEW_PLAYERS_INTERVAL_MS;
}
function calculateNextRoundStart(previousStart, remainingPlayers, roundNumber, totalRounds, finalAt) {
    if (roundNumber >= totalRounds) return finalAt;
    /* temps restant partagé entre les manches restantes */
    const ecart = (finalAt.getTime() - previousStart.getTime()) / (totalRounds - roundNumber + 1);
    let candidate = new Date(Math.max(Date.now() + 10*60000, previousStart.getTime() + ecart));
    const h = kinshasaParts(candidate);
    const hh = Number(h.hour) % 24;
    if (hh >= 22 || hh < 8) {
        const jour = Number(h.day) + (hh >= 22 ? 1 : 0);
        const j = new Date(Date.UTC(Number(h.year), Number(h.month)-1, jour));
        candidate = zonedDateTime(j.getUTCFullYear(), j.getUTCMonth()+1, j.getUTCDate(), 9, 0);
    }
    const latestAllowed = new Date(finalAt.getTime() - Math.max(1, totalRounds - roundNumber) * 60 * 60 * 1000);
    return candidate.getTime() > latestAllowed.getTime() ? latestAllowed : candidate;
}
function gamePageFor(gameType) {
    return {
        dame: '/Dametournoi.html',
        morpion: '/Morpiontournoi.html',
        echecs: '/Échectournoi.html',
        puissance4: '/Puissance4tournoi.html',
        billard: '/billardtournoi.html'
    }[gameType] || '/Dametournoi.html';
}
function chooseGameForPlayers(a, b) {
    const ag = Array.isArray(a.games) && a.games.length ? a.games : ['dame'];
    const bg = Array.isArray(b.games) && b.games.length ? b.games : ['dame'];
    const common = ag.filter(g => bg.includes(g));
    const list = common.length ? common : ag;
    return list[Math.floor(Math.random() * list.length)] || 'dame';
}
function createTournamentAI(label = 'IA') {
    return {
        id: 'AI_' + crypto.randomUUID(),
        firstname: label,
        name: 'Tournoi',
        isAI: true,
        accessCode: 'AI',
        games: ['dame','echecs','morpion','puissance4'],
        gameType: 'dame',
        phone: null,
        eliminated: false,
        status: 'ai'
    };
}

/*============================== ÉTATS DES 4 JEUX ==============================*/
function createInitialDameBoard() {
    const board = Array(100).fill(0);
    for (let i=0;i<100;i++) {
        if (i < 40 && Math.floor(i/10)%2 !== i%2) board[i] = 2;
        else if (i >= 60 && Math.floor(i/10)%2 !== i%2) board[i] = 1;
    }
    return board;
}
function initializeMatchState(match) {
    if (match.gameType === 'billard') {
        match.state = { board: require('./public/billard-moteur').neuf(), currentPlayer: 'a', score: { a: 0, b: 0 } };
    } else if (match.gameType === 'dame') {
        match.state = { board: createInitialDameBoard(), currentPlayer: 'red' };
    } else if (match.gameType === 'morpion') {
        match.state = { board: Array(9).fill(null), currentPlayer: 'X' };
    } else if (match.gameType === 'puissance4') {
        match.state = { board: Array.from({length:6}, () => Array(7).fill(null)), currentPlayer: 'red' };
    } else if (match.gameType === 'echecs') {
        match.state = {
            board: ['R','N','B','Q','K','B','N','R','P','P','P','P','P','P','P','P',
                '','','','','','','','', '','','','','','','','', '','','','','','','','',
                '','','','','','','','', 'p','p','p','p','p','p','p','p','r','n','b','q','k','b','n','r'],
            currentPlayer: 'white'
        };
    }
}
function checkMorpionWinner(board) {
    const wins = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
    for (const [a,b,c] of wins) if (board[a] && board[a]===board[b] && board[a]===board[c]) return board[a];
    return board.every(Boolean) ? 'draw' : null;
}
function morpionAIMove(board, aiSymbol) {
    const human = aiSymbol === 'X' ? 'O' : 'X';
    function minimax(b, player, depth) {
        const w = checkMorpionWinner(b);
        if (w === aiSymbol) return {score: 10-depth};
        if (w === human) return {score: depth-10};
        if (w === 'draw') return {score: 0};
        const moves=[];
        for(let i=0;i<9;i++) if(!b[i]) {
            b[i]=player;
            const r=minimax(b, player===aiSymbol?human:aiSymbol, depth+1);
            moves.push({index:i,score:r.score});
            b[i]=null;
        }
        return moves.reduce((best,m)=> player===aiSymbol ? (m.score>best.score?m:best) : (m.score<best.score?m:best), {index:moves[0]?.index,score:player===aiSymbol?-Infinity:Infinity});
    }
    return minimax(board, aiSymbol, 0).index;
}
function p4Winner(board, r, c, player) {
    const dirs=[[0,1],[1,0],[1,1],[1,-1]];
    for(const [dr,dc] of dirs){
        let count=1;
        for(let k=1;k<4;k++) if(board[r+dr*k]?.[c+dc*k]===player) count++; else break;
        for(let k=1;k<4;k++) if(board[r-dr*k]?.[c-dc*k]===player) count++; else break;
        if(count>=4) return true;
    }
    return false;
}
function p4FreeRow(board,c){ for(let r=5;r>=0;r--) if(!board[r][c]) return r; return -1; }
function p4AIMove(board, ai) {
    for(let c=0;c<7;c++){ const r=p4FreeRow(board,c); if(r<0)continue; board[r][c]=ai; const w=p4Winner(board,r,c,ai); board[r][c]=null; if(w)return c; }
    const human=ai==='red'?'yellow':'red';
    for(let c=0;c<7;c++){ const r=p4FreeRow(board,c); if(r<0)continue; board[r][c]=human; const w=p4Winner(board,r,c,human); board[r][c]=null; if(w)return c; }
    for(const c of [3,2,4,1,5,0,6]) if(p4FreeRow(board,c)>=0) return c;
    return -1;
}
function dameCoords(index){ return {r:Math.floor(index/10), c:index%10}; }
function dameIndex(r,c){ return r*10+c; }
function damePieceColor(v){ return (v===1||v===3)?'red':(v===2||v===4)?'blue':null; }
function dameIsKing(v){ return v===3||v===4; }
function dameMoves(board, color) {
    const moves=[];
    for(let i=0;i<100;i++){
        const piece=board[i]; if(damePieceColor(piece)!==color) continue;
        const {r,c}=dameCoords(i);
        const dirs=[[1,1],[1,-1],[-1,1],[-1,-1]];
        for(const [dr,dc] of dirs){
            if(!dameIsKing(piece) && ((color==='red'&&dr>0)||(color==='blue'&&dr<0))) continue;
            const r1=r+dr,c1=c+dc,r2=r+2*dr,c2=c+2*dc;
            if(r1>=0&&r1<10&&c1>=0&&c1<10&&r1%2!==c1%2&&board[dameIndex(r1,c1)]===0){
                moves.push({from:i,to:dameIndex(r1,c1)});
            }
            if(r2>=0&&r2<10&&c2>=0&&c2<10&&r2%2!==c2%2&&board[dameIndex(r2,c2)]===0){
                const mid=board[dameIndex(r1,c1)];
                if(mid && damePieceColor(mid)!==color) moves.push({from:i,to:dameIndex(r2,c2),capture:dameIndex(r1,c1)});
            }
            if(dameIsKing(piece)){
                // Kings can slide until blocked; add quiet squares and first capture.
                let rr=r+dr,cc=c+dc;
                while(rr>=0&&rr<10&&cc>=0&&cc<10&&rr%2!==cc%2){
                    const idx=dameIndex(rr,cc);
                    if(board[idx]===0) moves.push({from:i,to:idx});
                    else { if(damePieceColor(board[idx])!==color) moves.push({from:i,to:idx,capture:idx}); break; }
                    rr+=dr; cc+=dc;
                }
            }
        }
    }
    const captures=moves.filter(m=>m.capture!==undefined);
    return captures.length?captures:moves;
}
function applyDameMove(match, move, color){
    const b=match.state.board;
    const piece=b[move.from];
    if(!piece || damePieceColor(piece)!==color || b[move.to]!==0) return false;
    const valid=dameMoves(b,color).find(m=>m.from===move.from&&m.to===move.to);
    if(!valid) return false;
    b[move.to]=piece; b[move.from]=0; if(valid.capture!==undefined)b[valid.capture]=0;
    if(piece===1 && Math.floor(move.to/10)===0)b[move.to]=3;
    if(piece===2 && Math.floor(move.to/10)===9)b[move.to]=4;
    match.state.currentPlayer=color==='red'?'blue':'red';
    return true;
}
function chessColor(piece){ if(!piece)return null; return piece===piece.toUpperCase()?'white':'black'; }
function chessPathClear(board,from,to,dx,dy){
    const stepX=Math.sign(dx), stepY=Math.sign(dy); let x=from%8+stepX,y=Math.floor(from/8)+stepY;
    const tx=to%8,ty=Math.floor(to/8);
    while(x!==tx||y!==ty){ if(board[y*8+x])return false; x+=stepX;y+=stepY; } return true;
}
function chessValidMove(board,from,to,color){
    if(from===to||!board[from])return false;
    const p=board[from], pc=chessColor(p); if(pc!==color)return false;
    if(board[to]&&chessColor(board[to])===color)return false;
    const type=p.toLowerCase(), fx=from%8,fy=Math.floor(from/8),tx=to%8,ty=Math.floor(to/8),dx=tx-fx,dy=ty-fy;
    if(type==='p'){
        const dir=color==='white'?-1:1;
        if(dx===0&&dy===dir&&!board[to])return true;
        if(dx===0&&dy===2*dir&&!board[to]&&!board[from+dir*8]) return (color==='white'?fy===6:fy===1);
        return Math.abs(dx)===1&&dy===dir&&!!board[to]&&chessColor(board[to])!==color;
    }
    if(type==='n')return (Math.abs(dx)===2&&Math.abs(dy)===1)||(Math.abs(dx)===1&&Math.abs(dy)===2);
    if(type==='k')return Math.max(Math.abs(dx),Math.abs(dy))===1;
    if(type==='b')return Math.abs(dx)===Math.abs(dy)&&chessPathClear(board,from,to,dx,dy);
    if(type==='r')return (dx===0||dy===0)&&chessPathClear(board,from,to,dx,dy);
    if(type==='q')return (dx===0||dy===0||Math.abs(dx)===Math.abs(dy))&&chessPathClear(board,from,to,dx,dy);
    return false;
}
function chessAllMoves(board,color){
    const out=[]; for(let i=0;i<64;i++)if(board[i]&&chessColor(board[i])===color)for(let j=0;j<64;j++)if(chessValidMove(board,i,j,color))out.push({from:i,to:j}); return out;
}
function chessAIMove(board,color){
    const moves=chessAllMoves(board,color); if(!moves.length)return null;
    const captures=moves.filter(m=>board[m.to]); return (captures.length?captures:moves)[Math.floor(Math.random()*(captures.length?captures.length:moves.length))];
}
function applyChessMove(match,move,color){
    const b=match.state.board; if(!chessValidMove(b,move.from,move.to,color))return false;
    b[move.to]=b[move.from]; b[move.from]='';
    const p=b[move.to]; if(p==='P'&&Math.floor(move.to/8)===0)b[move.to]='Q'; if(p==='p'&&Math.floor(move.to/8)===7)b[move.to]='q';
    match.state.currentPlayer=color==='white'?'black':'white'; return true;
}
function coupBillard(match,a,f){
    if(!Number.isFinite(a)||!(f>1&&f<=16))return false;
    const s=match.state, side=s.currentPlayer, r=require('./public/billard-moteur').tirer(s.board,a,f);
    s.coup={avant:s.board,a,f}; s.board=r.balles; s.score[side]=Math.max(0,s.score[side]+r.empoche-(r.faute?1:0));
    if(r.faute||!r.empoche)s.currentPlayer=side==='a'?'b':'a';
    return true;
}
function gameWinner(match){
    if(match.gameType==='billard'){const s=match.state;return s.board.length>1?null:s.score.a>s.score.b?'a':s.score.b>s.score.a?'b':'draw';}
    if(match.gameType==='morpion') return checkMorpionWinner(match.state.board);
    if(match.gameType==='puissance4') return null;
    if(match.gameType==='echecs'){
        if(!match.state.board.includes('K'))return 'black'; if(!match.state.board.includes('k'))return 'white';
        return null;
    }
    if(match.gameType==='dame'){
        const red=match.state.board.some(v=>damePieceColor(v)==='red'); const blue=match.state.board.some(v=>damePieceColor(v)==='blue');
        if(!red)return 'blue'; if(!blue)return 'red';
        if(!dameMoves(match.state.board,match.state.currentPlayer).length)return match.state.currentPlayer==='red'?'blue':'red';
    }
    return null;
}
function colorForSide(match, playerId){
    if(match.gameType==='billard') return String(match.p1.id)===String(playerId)?'a':'b';
    if(match.gameType==='dame') return String(match.p1.id)===String(playerId)?'red':'blue';
    if(match.gameType==='morpion') return String(match.p1.id)===String(playerId)?'X':'O';
    if(match.gameType==='puissance4') return String(match.p1.id)===String(playerId)?'red':'yellow';
    return String(match.p1.id)===String(playerId)?'white':'black';
}
function aiSide(match){
    if(match.p1?.isAI)return colorForSide(match,match.p1.id);
    if(match.p2?.isAI)return colorForSide(match,match.p2.id);
    return null;
}
function aiMoveOnce(match){
    const side=aiSide(match); if(!side||match.played)return false;
    if(match.state.currentPlayer!==side)return false;
    let move=null;
    if(match.gameType==='morpion'){
        const i=morpionAIMove(match.state.board,side); if(i!==undefined)move={index:i};
        if(move){match.state.board[move.index]=side; match.state.currentPlayer=side==='X'?'O':'X';}
    } else if(match.gameType==='puissance4'){
        const c=p4AIMove(match.state.board,side); const r=p4FreeRow(match.state.board,c); if(c>=0&&r>=0){match.state.board[r][c]=side; match.state.currentPlayer=side==='red'?'yellow':'red';}
    } else if(match.gameType==='dame'){
        const moves=dameMoves(match.state.board,side); if(moves.length){move=moves[Math.floor(Math.random()*moves.length)];applyDameMove(match,move,side);}
    } else if(match.gameType==='billard'){
        const t=require('./public/billard-moteur').ia(match.state.board,.05); coupBillard(match,t.a,t.f);
    } else if(match.gameType==='echecs'){
        move=chessAIMove(match.state.board,side); if(move)applyChessMove(match,move,side);
    }
    const winner=gameWinner(match);
    if(winner){ io.to(`match-${match.id}`).emit('state', {state:match.state, gameType:match.gameType}); finishTournamentMatch(match,winner==='draw'?'draw':winner); return true; }
    if(match.gameType==='puissance4' && match.state.board.every(row=>row.every(Boolean))){ io.to(`match-${match.id}`).emit('state', {state:match.state, gameType:match.gameType}); finishTournamentMatch(match,'draw'); return true; }
    persistTournament();
    io.to(`match-${match.id}`).emit('state', {state:match.state, gameType:match.gameType});
    return true;
}
function scheduleAIMove(match){ setTimeout(()=>{ if(!match.played && match.started && !match.drawPending) { if(aiMoveOnce(match) && aiSide(match)===match.state.currentPlayer) scheduleAIMove(match); } },700); }

/*============================== PROGRAMMATION DES ROUNDS ==============================*/
function createRoundMatches(players, round, datetime) {
    /* Classement : plus de victoires d'abord, moins de défaites ensuite, tirage au sort en cas d'égalité. */
    let list=melanger(players.filter(p=>!p.eliminated)).sort((a,b)=>(b.wins||0)-(a.wins||0)||(a.losses||0)-(b.losses||0));
    const originalCount=list.length;
    const matches=[];
    /* Nombre impair : un joueur est QUALIFIÉ D'OFFICE (bye) — celui qui en a eu le moins, tiré au sort. */
    if(list.length%2===1){
        const minByes=Math.min(...list.map(p=>p.byes||0));
        const candidats=list.filter(p=>(p.byes||0)===minByes);
        const bye=candidats[Math.floor(Math.random()*candidats.length)];
        list=list.filter(p=>p!==bye);
        bye.byes=(bye.byes||0)+1; bye.wins=(bye.wins||0)+1; bye.status='active';
        matches.push({
            id: crypto.randomUUID(), round, gameType:(bye.games&&bye.games[0])||'dame',
            p1:bye, p2:{id:'BYE_'+crypto.randomUUID(),firstname:'Exempt',name:'(qualifié d’office)',isAI:true,isBye:true},
            originalP1:bye, originalP2:null, winner:bye.id, winnerSide:null, played:true, started:true, bye:true,
            datetime:new Date(datetime).toISOString(), finishedAt:new Date().toISOString(), createdAt:Date.now(),
            connectedPlayers:new Set(), aiReplaced:[]
        });
    }
    /* Un même joueur ne doit jamais avoir deux matchs dans la même heure, quel que soit le championnat
       (tournoi principal ou tournoi de parrainage) : on décale le match jusqu'au premier créneau libre pour ses DEUX joueurs,
       afin qu'il puisse jouer toutes ses manches. */
    const ECART_MATCH_MS=60*60000;
    const occupe=new Map();
    const noter=(p,t)=>{ if(!p||p.isAI)return; const k=String(p.id); if(!occupe.has(k))occupe.set(k,[]); occupe.get(k).push(t); };
    tousMatchs().filter(m=>!m.played&&!m.bye).forEach(m=>{ const t=new Date(m.datetime).getTime(); noter(m.originalP1,t); noter(m.originalP2,t); });
    const heureLibre=(a,b)=>{
        const prises=[...(occupe.get(String(a.id))||[]),...(occupe.get(String(b.id))||[])];
        let t=new Date(datetime).getTime();
        while(prises.some(x=>Math.abs(x-t)<ECART_MATCH_MS)) t+=30*60000;
        noter(a,t); noter(b,t);
        return new Date(t).toISOString();
    };
    /* On apparie les joueurs voisins dans le classement (niveaux proches). */
    for(let i=0;i<list.length;i+=2){
        const p1=list[i],p2=list[i+1];
        const gameType=chooseGameForPlayers(p1,p2);
        const match={
            id: crypto.randomUUID(), round, gameType,
            p1, p2, originalP1:p1, originalP2:p2,
            winner:null, winnerSide:null, played:false, started:false,
            datetime:heureLibre(p1,p2),
            createdAt:Date.now(),
            connectedPlayers:new Set(),
            aiReplaced:[], drawCount:0
        };
        initializeMatchState(match); matches.push(match);
    }
    tournament.matches.push(...matches);
    persistTournament();
    matches.filter(m=>!m.bye).forEach(m=>tournoiVersProgramme(m).catch(e=>console.error('Programme tournoi:',e.message)));
    return {matches, originalCount};
}

/*============================== PROGRAMME + COTES (paris sur les matchs de tournoi) ==============================
  Chaque match de tournoi est ajouté au programme (table foot_matches) avec des cotes 1 / 2 calculées par le serveur
  d'après les derniers résultats de chaque joueur. Pas de nul : un nul est rejoué. Le résultat règle les paris tout seul. */
databaseReady.then(()=>pool.query(`CREATE TABLE IF NOT EXISTS player_form (player_id TEXT PRIMARY KEY, results TEXT NOT NULL DEFAULT '', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`))
    .catch(e=>console.error('player_form:',e.message));
async function formeJoueur(id){
    try{ const r=await pool.query('SELECT results FROM player_form WHERE player_id=$1',[String(id)]); return r.rowCount?r.rows[0].results:''; }
    catch(e){ return ''; }
}
async function enregistrerForme(id,res){ /* res = 'W' ou 'L' ; on garde les 10 derniers */
    try{
        await pool.query(`INSERT INTO player_form(player_id,results) VALUES($1,$2)
            ON CONFLICT(player_id) DO UPDATE SET results=RIGHT(player_form.results||$2,10),updated_at=CURRENT_TIMESTAMP`,[String(id),res]);
    }catch(e){ console.error('Forme joueur:',e.message); }
}
function forceDepuisForme(f){
    const r=String(f||'').split('');
    const n=r.length, w=r.filter(x=>x==='W').length;
    const global=(w+1)/(n+2);
    const recents=r.slice(-5); let pw=0,sp=0;
    recents.forEach((x,i)=>{ const poids=i+1; pw+=poids; if(x==='W') sp+=poids; });
    const recent=(sp+1.5)/(pw+3);
    return 0.5*global+0.5*recent;
}
function cotesTournoi(formeA,formeB){
    const a=forceDepuisForme(formeA), b=forceDepuisForme(formeB);
    const pA=Math.min(0.88,Math.max(0.12,a/(a+b)));
    const MARGE=0.92; /* marge de la maison */
    const cote=p=>Math.max(1.05,Math.round((MARGE/p)*100)/100);
    return {home:cote(pA),away:cote(1-pA)};
}
const NOM_JEU={dame:'Dame',echecs:'Échecs',morpion:'Morpion',puissance4:'Puissance 4',billard:'Billard'};
function nomAffiche(p){ return `${p.firstname||''} ${p.name||''}`.trim()||'Joueur'; }
async function tournoiVersProgramme(match){
    if(match.bye||!match.originalP1||!match.originalP2) return;
    await databaseReady;
    const [fa,fb]=await Promise.all([formeJoueur(match.originalP1.id),formeJoueur(match.originalP2.id)]);
    const c=cotesTournoi(fa,fb);
    await pool.query(`INSERT INTO foot_matches (id,league,home,away,kickoff,odd_home,odd_draw,odd_away)
        VALUES ($1,$2,$3,$4,$5,$6,NULL,$7) ON CONFLICT (id) DO NOTHING`,
        ['tn_'+match.id,`🏆 Tournoi ${NOM_JEU[match.gameType]||match.gameType} — Round ${match.round}`,nomAffiche(match.originalP1),nomAffiche(match.originalP2),new Date(match.datetime),c.home,c.away]);
}
async function tournoiRegler(match,resultat,score){
    try{
        if(resultat==='void') await footVoidMatch('tn_'+match.id);
        else await footSettleMatch('tn_'+match.id,resultat,score||null);
    }catch(e){ console.error('Règlement paris tournoi:',e.message); }
}
function publicPlayer(p){ return p?{firstname:p.firstname,name:p.name,isAI:!!p.isAI}:null; }
function sideNumber(match,playerId){ return String(match.originalP1?.id)===String(playerId)?1:(String(match.originalP2?.id)===String(playerId)?2:0); }

function launchRound(players, round, startAt, totalRounds, finalAt) {
    const active=players.filter(p=>!p.eliminated);
    if(active.length===0){ tournament.status='finished'; return; }
    tournament.currentRound=round;
    tournament.roundScheduledAt=new Date(startAt).toISOString();
    const result=createRoundMatches(active,round,startAt);
    tournament.status='running';
    tournament.finalScheduledAt=new Date(finalAt).toISOString();
    /* Chaque joueur est prévenu de l'heure de son match (ex. : « Vous avez un match aujourd'hui à 16h30 : Dame ») */
    result.matches.forEach(m=>{
        if(m.bye){ envoyerJoueur(m.originalP1,`🏆 Round ${round} : vous êtes qualifié d'office, aucun match à jouer.`,null,{tag:'bye'+round}); return; }
        if(new Date(m.datetime).getTime()-Date.now()<=TOURNAMENT_REMINDER_MS) m.rappel=true;
        annoncerMatch(m,'creation');
    });
    if(tournament.parrain){
        const reels=result.matches.filter(m=>!m.bye), byes=result.matches.length-reels.length;
        avertirParrain(`📅 Round ${round}${round>=totalRounds?' (finale)':''} programmé : ${reels.length} match${reels.length>1?'s':''}${byes?`, ${byes} qualifié${byes>1?'s':''} d'office`:''}, ${active.length} joueur${active.length>1?'s':''} en lice.`,'round-'+round);
        reels.slice(0,10).forEach(m=>avertirParrain(`📅 Round ${round} · ${NOM_JEU[m.gameType]||m.gameType} : ${nomAffiche(m.originalP1)} vs ${nomAffiche(m.originalP2)} — ${libelleMatch(m)}`,'prog-'+m.id));
        if(reels.length>10) avertirParrain(`📅 Round ${round} : et ${reels.length-10} autres matchs au programme.`,'prog-suite-'+round);
    }
    persistTournament();
    io.emit('dashboardUpdate');
    console.log(`🏆 Round ${round} programmé le ${new Date(startAt).toISOString()} (${result.matches.length} matchs, ${active.length} joueurs)`);
    /* Cas limite : si le round ne contient que des exemptions, on enchaîne directement */
    maybeAdvanceTournament();
}
function allCurrentRoundPlayed(){
    const current=tournament.matches.filter(m=>m.round===tournament.currentRound);
    return current.length>0 && current.every(m=>m.played);
}
function getHumanWinner(match){
    if(!match.winner || match.winner==='draw' || match.winner==='none')return null;
    const winner=String(match.winner)===String(match.p1.id)?match.p1:String(match.winner)===String(match.p2.id)?match.p2:null;
    return winner && !winner.isAI ? winner : null;
}
function finishTournamentMatch(match,winner){ return avec(tournoiDuMatch(match),()=>finirMatch(match,winner)); }

/*============================== ABANDON + LIMITE DE 1 MINUTE PAR TOUR ==============================
   - Celui qui clique « Abandonner » perd le match (et est éliminé).
   - Celui qui ne joue pas à son tour pendant 1 minute perd aussi.
   Tout est décidé par le serveur : le navigateur ne fait qu'envoyer la demande. */
const TURN_LIMIT_MS = 60 * 1000;
const veilleTour = new Map(); /* matchId -> { sig, depuis } (en mémoire : un redémarrage du serveur ne punit personne) */
function joueurAuTrait(match){
    const cur=match.state&&match.state.currentPlayer;
    return [match.p1,match.p2].find(p=>p&&colorForSide(match,p.id)===cur)||null;
}
function forfaitMatch(match,perdantId,raison){
    if(!match||match.played||match.verrou||match.drawPending||match.bye)return false;
    const origines=[match.originalP1,match.originalP2];
    const perdant=origines.find(p=>p&&!p.isAI&&String(p.id)===String(perdantId));
    const gagnant=origines.find(p=>p&&String(p.id)!==String(perdantId));
    if(!perdant||!gagnant)return false;
    match.started=true; match.startedAt=match.startedAt||new Date().toISOString();
    match.forfeit=String(perdant.id); match.forfeitReason=raison;
    veilleTour.delete(String(match.id));
    const txtG=raison==='abandon'?'🏆 Victoire : votre adversaire a abandonné.':'🏆 Victoire : votre adversaire n\'a pas joué pendant 1 minute.';
    const txtP=raison==='abandon'?'❌ Vous avez abandonné : match perdu, vous êtes éliminé.':'❌ Temps écoulé (1 minute sans jouer) : match perdu, vous êtes éliminé.';
    envoyerJoueur(gagnant,txtG,match,{tag:'forfait'});
    envoyerJoueur(perdant,txtP,match,{tag:'forfait'});
    finishTournamentMatch(match,gagnant.id);
    return true;
}
function controleTour(m){
    if(m.played||m.bye||!m.started||m.drawPending||m.verrou||!m.state){ veilleTour.delete(String(m.id)); return; }
    const sig=String(m.state.currentPlayer)+'|'+JSON.stringify(m.state.board);
    const v=veilleTour.get(String(m.id));
    if(!v||v.sig!==sig){ veilleTour.set(String(m.id),{sig,depuis:Date.now()}); return; }
    const p=joueurAuTrait(m);
    if(!p||p.isAI){ v.depuis=Date.now(); return; }
    if(Date.now()-v.depuis>=TURN_LIMIT_MS) forfaitMatch(m,p.id,'temps');
}
setInterval(()=>{ try{ [tournament,...(parrains||[])].forEach(t=>{ if(t&&t.status==='running') avec(t,()=>t.matches.forEach(controleTour)); }); }catch(e){ console.error('Chrono tour:',e.message); } },2000).unref?.();
function finirMatch(match,winner){
    if(match.played||match.drawPending||match.verrou)return; /* un match terminé ne se rouvre jamais */
    if(winner==='draw'){
        match.drawCount=(match.drawCount||0)+1;
        if(match.drawCount<3){
            /* Nul : MÊME match, même salle, on rejoue après 3 s (les joueurs restent connectés) */
            match.drawPending=true;
            io.to(`match-${match.id}`).emit('gameOver',{winner:'draw',message:'Match nul : rematch automatique.'});
            setTimeout(()=>rematchDraw(match),3000);
            return;
        }
        /* 3 nuls de suite : tirage au sort pour ne pas bloquer le tournoi */
        const humains=[match.p1,match.p2].filter(p=>p&&!p.isAI);
        winner=(humains[Math.floor(Math.random()*humains.length)]||match.p1).id;
    }
    match.played=true;
    match.winner=winner;
    match.verrou=true; /* le gagnant est définitif : aucun coup, aucune requête ne peut le changer */
    match.finishedAt=new Date().toISOString();
    const gagnantEstP1=String(winner)===String(match.p1.id);
    const winnerPlayer=gagnantEstP1?match.p1:String(winner)===String(match.p2.id)?match.p2:null;
    const origGagnant=gagnantEstP1?match.originalP1:match.originalP2;
    const origPerdant=gagnantEstP1?match.originalP2:match.originalP1;
    const forfaitDouble=!!match.noShow;
    if(winnerPlayer && !winnerPlayer.isAI){ winnerPlayer.wins=(winnerPlayer.wins||0)+1; winnerPlayer.status='active'; }
    /* Le perdant est éliminé. Si c'est l'IA remplaçante qui gagne, le joueur ABSENT est éliminé aussi. */
    [origPerdant,(winnerPlayer&&winnerPlayer.isAI)?origGagnant:null].forEach(l=>{
        if(l && !l.isAI){ l.losses=(l.losses||0)+1; l.eliminated=true; l.status='eliminated'; }
    });
    if(!forfaitDouble){
        if(origGagnant&&!origGagnant.isAI&&!(winnerPlayer&&winnerPlayer.isAI)) enregistrerForme(origGagnant.id,'W');
        if(origPerdant&&!origPerdant.isAI) enregistrerForme(origPerdant.id,'L');
        if(winnerPlayer&&winnerPlayer.isAI&&origGagnant&&!origGagnant.isAI) enregistrerForme(origGagnant.id,'L');
    }
    /* Règlement des paris du programme */
    if(forfaitDouble) tournoiRegler(match,'void');
    else tournoiRegler(match,gagnantEstP1?'1':'2',gagnantEstP1?`${nomAffiche(match.originalP1)} gagne`:`${nomAffiche(match.originalP2)} gagne`);
    const side=gagnantEstP1?1:2;
    /* Le gagnant est déclaré champion du match et attend que le serveur programme son prochain match */
    if(winnerPlayer&&!winnerPlayer.isAI&&!match.noShow&&!match.forfeit) envoyerJoueur(winnerPlayer,'🏆 Vous êtes déclaré champion de ce match ! Le serveur programme la suite et te prévient.',match,{tag:'champion'});
    if(tournament.parrain){
        const g=origGagnant?nomAffiche(origGagnant):'?', l=origPerdant?nomAffiche(origPerdant):'?', jeu=NOM_JEU[match.gameType]||match.gameType;
        avertirParrain(forfaitDouble
            ?`⚠️ Round ${match.round} · ${jeu} : personne ne s'est présenté (${g} / ${l}), vainqueur tiré au sort : ${g}.`
            :`✅ Round ${match.round} · ${jeu} : ${g} bat ${l}${match.forfeit?' par forfait':''}.`,'res-'+match.id);
    }
    io.to(`match-${match.id}`).emit('gameOver',{winner, winnerSide:side, champion:true, reason:match.forfeitReason||'', matchId:match.id, winnerName:winnerPlayer?(winnerPlayer.isAI?'IA':nomAffiche(winnerPlayer)):''});
    /* le match est fini : on retire tout message « votre match commence » encore affiché chez les joueurs */
    [match.originalP1,match.originalP2].forEach(p=>{ if(p&&!p.isAI) io.to('u:'+String(p.id)).emit('tournoi:clear',{matchId:match.id}); });
    veilleTour.delete(String(match.id));
    persistTournament();
    io.emit('dashboardUpdate');
    maybeAdvanceTournament();
}
function rematchDraw(match){ return avec(tournoiDuMatch(match),()=>rejouer(match)); }
function rejouer(match){
    if(match.played) return;
    initializeMatchState(match);
    match.drawPending=false;
    persistTournament();
    io.to(`match-${match.id}`).emit('matchStarted',{matchId:match.id,state:match.state,gameType:match.gameType,p1:publicPlayer(match.p1),p2:publicPlayer(match.p2),datetime:match.datetime,rematch:true});
    io.emit('dashboardUpdate');
    if(aiSide(match)===match.state.currentPlayer) scheduleAIMove(match);
}
function maybeAdvanceTournament(){
    if(tournament.status!=='running'||!allCurrentRoundPlayed())return;
    const current=tournament.matches.filter(m=>m.round===tournament.currentRound);
    const winners=current.map(getHumanWinner).filter(Boolean);
    if(winners.length===1){
        tournament.status='finished'; tournament.winner=winners[0]; tournament.winner.finishedAt=Date.now();
        const nombreJoueurs=tournament.players.length;
        const totalPaye=tournament.players.reduce((t,p)=>t+Number(p.paid||TOURNAMENT_COST),0);
        /* même barème que GameOnline, appliqué au prix d'inscription de ce tournoi */
        const fee=tournament.fee||TOURNAMENT_COST;
        const commission=Math.min(totalPaye,calculerCommissionTournoi(nombreJoueurs)/TOURNAMENT_COST*fee);
        const prime=totalPaye-commission;
        const verser=(phone,pts,motif)=>{ if(phone&&pts>0) giveWinningPoints(phone,pts,motif).then(()=>emitWalletUpdate(phone)).catch(console.error); };
        verser(tournament.winner.phone,prime,`Prix du tournoi ${tournament.nom||'GameOnline'} (${nombreJoueurs} joueurs)`);
        if(tournament.parrain) verser(tournament.organisateur.phone,commission,`Commission du tournoi ${tournament.nom}`);
        tournament.prize=prime; tournament.commission=commission;
        if(!tournament.parrain) gainGO('commission',commission,'commission:'+tournament.tournamentId);
        persistTournament();
        avertirParrain(`🏆 Tournoi terminé : ${nomAffiche(tournament.winner)} gagne ${Number(prime).toLocaleString('fr-FR')} pts. Ta commission : ${Number(commission).toLocaleString('fr-FR')} pts.`,'fin');
        io.emit('tournamentFinished',{winner:{id:tournament.winner.id,firstname:tournament.winner.firstname,name:tournament.winner.name},prime,commission,totalPlayers:nombreJoueurs});
        io.emit('dashboardUpdate'); return;
    }
    if(winners.length===0){ tournament.status='finished'; tournament.winner=null; persistTournament(); io.emit('dashboardUpdate'); return; }
    /* Tous les matchs du round sont finis : le serveur classe les joueurs restants et CRÉE tout de suite
       le round suivant (matchs visibles dans le programme, avec cotes). Il commencera à l'heure prévue. */
    const nextRound=tournament.currentRound+1;
    const totalRounds=countRoundsForPlayers(tournament.players.length);
    const finalAt=new Date(tournament.finalScheduledAt || fridayFinalOfWeek(new Date()));
    const previousStart=new Date(tournament.roundScheduledAt || Date.now());
    let nextStart=calculateNextRoundStart(previousStart,winners.length,nextRound,totalRounds,finalAt);
    const minimum=Date.now()+5*60*1000; /* au moins 5 min pour parier et se préparer */
    if(nextStart.getTime()<minimum) nextStart=new Date(minimum);
    launchRound(winners,nextRound,nextStart,totalRounds,finalAt);
}
function startDueTournamentMatch(match){ return avec(tournoiDuMatch(match),()=>demarrerMatch(match)); }
function demarrerMatch(match){
    if(match.played||match.started||match.drawPending)return;
    const t=new Date(match.datetime).getTime();
    if(Date.now()<t)return;
    const room=liveMatches[match.id];
    const present=id=>!!(room?.playerIds && room.playerIds.has(String(id)));
    const origines=[match.originalP1,match.originalP2];
    const absents=origines.filter(p=>p&&!p.isAI&&!present(p.id));
    /* On attend les deux joueurs pendant le délai de grâce ; passé ce délai, l'absent est remplacé par l'IA. */
    if(absents.length>0 && Date.now()<Math.max(t+MATCH_START_GRACE_MS,match.graceUntil||0)) return;
    if(absents.length===2){
        /* Personne n'est venu : forfait double, vainqueur tiré au sort, paris remboursés */
        match.started=true; match.noShow=true; match.startedAt=new Date().toISOString();
        const gagnant=origines[Math.floor(Math.random()*2)];
        finishTournamentMatch(match,gagnant.id);
        return;
    }
    if(absents.length===1){
        /* 3 minutes écoulées : l'absent perd par forfait, celui qui est en ligne gagne (plus de remplacement par l'IA) */
        const absent=absents[0];
        const gagnant=origines.find(p=>p&&!p.isAI&&String(p.id)!==String(absent.id));
        match.started=true; match.forfeit=String(absent.id); match.startedAt=new Date().toISOString();
        annoncerForfait(match,gagnant,absent);
        finishTournamentMatch(match,gagnant.id);
        return;
    }
    match.started=true; match.startedAt=new Date().toISOString();
    persistTournament();
    io.to(`match-${match.id}`).emit('matchStarted',{matchId:match.id,state:match.state,gameType:match.gameType,p1:publicPlayer(match.p1),p2:publicPlayer(match.p2),datetime:match.datetime});
    io.emit('dashboardUpdate');
    if(match.p1.isAI||match.p2.isAI) scheduleAIMove(match);
}
/*============================== MESSAGES AUX JOUEURS + LANCEMENT AUTOMATIQUE ==============================*/
let notifierPush=null; /* branché au démarrage (push.js) */
const fileNotif=[]; setInterval(()=>{ const f=fileNotif.shift(); if(f) f(); },50); /* étale les notifications (jusqu'à 5 000 joueurs) */
function libelleMatch(match){
    const d=new Date(match.datetime), p=kinshasaParts(d), cle=x=>`${x.year}-${x.month}-${x.day}`;
    let jour;
    if(cle(p)===cle(kinshasaParts(new Date())))jour="aujourd'hui";
    else if(cle(p)===cle(kinshasaParts(new Date(Date.now()+864e5))))jour='demain';
    else jour=new Intl.DateTimeFormat('fr-FR',{timeZone:TOURNAMENT_TIMEZONE,weekday:'long',day:'numeric',month:'long'}).format(d);
    return `${jour} à ${Number(p.hour)%24}h${p.minute}`;
}
function messageMatch(match,type,p){
    const adv=p&&(String(match.originalP1?.id)===String(p.id)?match.originalP2:match.originalP1);
    const contre=adv?` contre ${nomAffiche(adv)}`:'';
    const jeu=NOM_JEU[match.gameType]||match.gameType, quand=libelleMatch(match);
    if(type==='go')return `🏆 Votre match de ${jeu}${contre} commence maintenant ! Entrez dans le jeu (forfait dans 3 min).`;
    if(type==='rappel')return `⏰ Votre manche de ${jeu}${contre} commence bientôt : ${quand}. Soyez prêt !`;
    return `🏆 Vous avez une manche ${quand}${contre} : ${jeu} (round ${match.round}). Soyez prêt !`;
}
function envoyerJoueur(p,texte,match,extra={}){
    if(!p||p.isAI)return;
    io.to('u:'+String(p.id)).emit('tournoi:notice',{text:texte,matchId:match&&match.id,page:match&&gamePageFor(match.gameType),datetime:match&&match.datetime,...extra});
    if(notifierPush&&p.phone) fileNotif.push(()=>notifierPush.notifierJoueur(p.phone,{title:'🏆 Tournoi GameOnline',body:texte,url:'/tournoi.html',tag:'tn-'+(match?match.id:'x')+(extra.tag||'')}).catch(()=>{}));
}
/* Le parrain voit tous les mouvements de son tournoi (inscriptions, programme des rounds, débuts et résultats de matchs, forfaits, finale) */
let parrainSeq=0;
function avertirParrain(texte,tag){
    try{
        if(!tournament||!tournament.parrain||!tournament.organisateur)return;
        const o=tournament.organisateur;
        io.to('u:'+String(o.id)).emit('tournoi:notice',{text:texte,tag:tag||'parrain'});
        if(notifierPush&&o.phone) fileNotif.push(()=>notifierPush.notifierJoueur(o.phone,{title:'🏆 '+(tournament.nom||'Tournoi'),body:texte,url:'/tableau.html',tag:'parrain-'+(++parrainSeq)}).catch(()=>{}));
    }catch(e){ console.error('Notif parrain:',e.message); }
}
function annoncerMatch(match,type){
    [match.originalP1,match.originalP2].forEach(p=>envoyerJoueur(p,messageMatch(match,type,p),match,{tag:type}));
}
function annoncerForfait(match,gagnant,absent){
    envoyerJoueur(gagnant,'🏆 Victoire par forfait : votre adversaire ne s\'est pas connecté en 3 minutes.',match,{tag:'forfait'});
    envoyerJoueur(absent,'❌ Forfait : vous ne vous êtes pas connecté dans les 3 minutes, vous êtes éliminé.',match,{tag:'forfait'});
}
function prochainMatchDe(id){
    return tousMatchs().filter(m=>!m.played&&!m.bye&&isPlayerInMatch(m,id)).sort((a,b)=>new Date(a.datetime)-new Date(b.datetime))[0]||null;
}
/* À l'heure du match : on envoie les joueurs qui ne sont pas encore dans la salle directement sur le terrain */
function envoyerAuTerrain(match){
    if(Date.now()-(match.lastGo||0)<8000)return; match.lastGo=Date.now();
    const room=liveMatches[match.id], limite=new Date(match.datetime).getTime()+MATCH_START_GRACE_MS;
    match.pushGo=match.pushGo||{};
    [match.originalP1,match.originalP2].forEach(p=>{
        if(!p||p.isAI||(room&&room.playerIds&&room.playerIds.has(String(p.id))))return;
        io.to('u:'+String(p.id)).emit('tournoi:go',{matchId:match.id,page:gamePageFor(match.gameType),game:match.gameType,limite});
        if(!match.pushGo[p.id]){ match.pushGo[p.id]=1; envoyerJoueur(p,messageMatch(match,'go',p),match,{tag:'go'}); }
    });
}
function tournamentTick(){ [tournament,...parrains].forEach(t=>avec(t,tickTournoi)); }
function tickTournoi(){
    if(tournament.status!=='running')return;
    const now=Date.now();
    tournament.matches.forEach(m=>{
        if(m.played||m.started||m.bye)return;
        const t=new Date(m.datetime).getTime();
        if(!m.rappel&&t>now&&t-now<=TOURNAMENT_REMINDER_MS){ m.rappel=true; annoncerMatch(m,'rappel'); }
        if(tournament.parrain&&!m.rappelParrain&&t>now&&t-now<=TOURNAMENT_REMINDER_MS){ m.rappelParrain=true; avertirParrain(`⏰ Bientôt : ${NOM_JEU[m.gameType]||m.gameType} · ${nomAffiche(m.originalP1)} vs ${nomAffiche(m.originalP2)} (round ${m.round}) ${libelleMatch(m)}.`,'bientot-'+m.id); }
        if(tournament.parrain&&!m.goParrain&&now>=t&&!m.drawPending){ m.goParrain=true; avertirParrain(`▶️ Début : ${NOM_JEU[m.gameType]||m.gameType} · ${nomAffiche(m.originalP1)} vs ${nomAffiche(m.originalP2)} (round ${m.round}).`,'go-'+m.id); }
        if(now>=t&&!m.drawPending) envoyerAuTerrain(m);
    });
    tournament.matches.filter(m=>!m.played).forEach(startDueTournamentMatch);
}
function genererProgramme(){
    const start=new Date(tournament.roundScheduledAt || nextMondayAtFirstRound());
    const finalAt=fridayFinalOfWeek(start);
    const totalRounds=countRoundsForPlayers(tournament.players.length);
    tournament.finalScheduledAt=finalAt.toISOString();
    launchRound(tournament.players,1,start,totalRounds,finalAt);
}
function startTournamentNow(){
    if(tournament.players.length<2){tournament.status='closed';io.emit('dashboardUpdate');return;}
    tournament.startedAt=new Date().toISOString(); tournament.currentRound=0; tournament.matches=[];
    genererProgramme(); tournament.status='running'; io.emit('dashboardUpdate');
}
setInterval(tournamentTick,5000);

/*========================================================SOCKET.IO========================================================*/
io.on('connection', socket => {
    socket.on('tournoi:hello', ({token}={}) => {
        const p=findPlayerByToken(token); if(!p)return;
        socket.join('u:'+String(p.id));
        const m=prochainMatchDe(p.id); if(!m)return;
        const du=Date.now()>=new Date(m.datetime).getTime();
        if(du&&m.started) return; /* match déjà en cours : plus de message « commence maintenant » */
        socket.emit('tournoi:notice',{text:messageMatch(m,du?'go':'creation'),matchId:m.id,page:gamePageFor(m.gameType),datetime:m.datetime});
        if(du&&!m.started) m.lastGo=0;
    });
    socket.on( 'userOnline', ({
        playerId, firstname, name, currentGame, phone
    }) => {
        onlineUsers.set( socket.id, {
            id: playerId, firstname, name, phone: normalizePhone(phone), currentGame: currentGame || null, lastActivity: Date.now()
        } );
        io.emit( 'dashboardUpdate' );
    } );
    socket.on( 'updateGame', ({
        currentGame
    }) => {
        if ( onlineUsers.has(socket.id) ) {
            const user = onlineUsers.get( socket.id );
            user.currentGame = currentGame;
            user.lastActivity = Date.now();
        }
    } );
    /* ====================================================== SOLDE JOUEUR EN TEMPS RÉEL ====================================================== */
    socket.on( 'requestWallet', async ({
        phone
    }) => {
        try {
            const wallet = await getWallet(phone);
            socket.emit( 'walletUpdate', wallet ? {
                phone: wallet.phone, points: Number(wallet.points), totalAdded: Number( wallet.total_added ), totalSpent: Number( wallet.total_spent ), totalWon: Number( wallet.total_won ), totalPaid: Number( wallet.total_paid )
            } : {
                phone: normalizePhone(phone), points: 0, totalAdded: 0, totalSpent: 0, totalWon: 0, totalPaid: 0
            } );
        } catch (err) {
            socket.emit( 'walletError', err.message );
        }
    } );
    /* ====================================================== MATCH ====================================================== */
    /* ====================================================== TOURNOI — CONNEXION AU MATCH ====================================================== */
    socket.on('joinTournamentMatch', ({matchId, token}) => {
        const match = tousMatchs().find(m => String(m.id) === String(matchId));
        if(!match || match.played) return socket.emit('tournamentError','Match introuvable ou terminé.');
        const player=(tournoiDuMatch(match).players||[]).find(p=>String(p.id)===idDuToken(token));
        if(!player) return socket.emit('tournamentError','Joueur non reconnu.');
        if(!isPlayerInMatch(match,player.id)) return socket.emit('tournamentError','Vous ne participez pas à ce match.');
        const startAt=new Date(match.datetime).getTime();
        if(Date.now()<startAt) return socket.emit('tournamentError',`Accès refusé : le match commence à ${new Date(match.datetime).toLocaleString('fr-FR',{timeZone:TOURNAMENT_TIMEZONE})}.`);
        if(match.started && (String(match.p1.id)!==String(player.id) && String(match.p2.id)!==String(player.id)))
            return socket.emit('tournamentError','L’IA vous a remplacé car vous étiez absent au lancement.');
        socket.join(`match-${match.id}`);
        socket.matchId=String(match.id); socket.playerId=player.id; socket.tournamentMatch=true;
        if(!liveMatches[match.id]) liveMatches[match.id]={players:new Set(),playerIds:new Set()};
        liveMatches[match.id].players.add(socket.id); liveMatches[match.id].playerIds.add(String(player.id));
        socket.emit('tournamentState',{matchId:match.id,gameType:match.gameType,state:match.state,p1:publicPlayer(match.p1),p2:publicPlayer(match.p2),side:sideNumber(match,player.id),datetime:match.datetime,started:match.started});
        // Starting here is deliberate: before the scheduled time nobody can enter.
        startDueTournamentMatch(match);
    });

    socket.on('tournamentMove', ({matchId, token, move}) => {
        const match=tousMatchs().find(m=>String(m.id)===String(matchId));
        if(!match||match.played||match.verrou||!match.started||match.drawPending)return socket.emit('tournamentError','Match non disponible.');
        const player=(tournoiDuMatch(match).players||[]).find(p=>String(p.id)===idDuToken(token));
        if(!player||!isPlayerInMatch(match,player.id))return socket.emit('tournamentError','Joueur non autorisé.');
        if((match.p1.isAI&&String(player.id)===String(match.originalP1.id)&&String(match.p1.id)!==String(player.id)) ||
           (match.p2.isAI&&String(player.id)===String(match.originalP2.id)&&String(match.p2.id)!==String(player.id)))
            return socket.emit('tournamentError','Vous étiez absent : l’IA joue à votre place.');
        const side=colorForSide(match,player.id);
        if(match.state.currentPlayer!==side)return socket.emit('tournamentError','Ce n’est pas votre tour.');
        let ok=false;
        if(match.gameType==='morpion'){
            const i=Number(move?.index); if(Number.isInteger(i)&&i>=0&&i<9&&!match.state.board[i]){match.state.board[i]=side;match.state.currentPlayer=side==='X'?'O':'X';ok=true;}
        }else if(match.gameType==='puissance4'){
            const c=Number(move?.col); const r=Number.isInteger(c)&&c>=0&&c<7?p4FreeRow(match.state.board,c):-1;
            if(r>=0){match.state.board[r][c]=side;match.state.currentPlayer=side==='red'?'yellow':'red';ok=true;if(p4Winner(match.state.board,r,c,side)){io.to(`match-${match.id}`).emit('state',{state:match.state,gameType:match.gameType});return finishTournamentMatch(match,side);}}
        }else if(match.gameType==='dame'){
            ok=applyDameMove(match,{from:Number(move?.from),to:Number(move?.to)},side);
        }else if(match.gameType==='billard'){
            ok=coupBillard(match,Number(move?.a),Number(move?.f));
        }else if(match.gameType==='echecs'){
            ok=applyChessMove(match,{from:Number(move?.from),to:Number(move?.to)},side);
        }
        if(!ok)return socket.emit('tournamentError','Coup illégal.');
        const winner=gameWinner(match);
        if(winner){io.to(`match-${match.id}`).emit('state',{state:match.state,gameType:match.gameType});finishTournamentMatch(match,winner);return;}
        if((match.gameType==='morpion'&&match.state.board.every(Boolean))||(match.gameType==='puissance4'&&match.state.board.every(r=>r.every(Boolean)))){io.to(`match-${match.id}`).emit('state',{state:match.state,gameType:match.gameType});finishTournamentMatch(match,'draw');return;}
        io.to(`match-${match.id}`).emit('state',{state:match.state,gameType:match.gameType});
        if(aiSide(match)===match.state.currentPlayer)scheduleAIMove(match);
    });

    socket.on('tournamentResign', ({matchId, token}={}) => {
        const match=tousMatchs().find(m=>String(m.id)===String(matchId));
        if(!match||match.played||match.verrou)return socket.emit('tournamentError','Match déjà terminé.');
        const player=(tournoiDuMatch(match).players||[]).find(p=>String(p.id)===idDuToken(token));
        if(!player||!isPlayerInMatch(match,player.id))return socket.emit('tournamentError','Joueur non autorisé.');
        if(Date.now()<new Date(match.datetime).getTime())return socket.emit('tournamentError','Le match n\'a pas encore commencé.');
        forfaitMatch(match,player.id,'abandon');
    });

    socket.on('disconnect',()=>{
        onlineUsers.delete(socket.id);
        if(socket.matchId&&liveMatches[socket.matchId]){
            liveMatches[socket.matchId].players.delete(socket.id);
            io.to(`match-${socket.matchId}`).emit('opponentLeft',{msg:'Adversaire déconnecté. Le serveur maintient la partie.'});
        }
        io.emit('dashboardUpdate');
    });
});
/*========================================================INSCRIPTION JOUEUR========================================================*/
app.post( '/api/player/register', async (req, res) => {
    const {
        firstname, name, phone
    } = req.body;
    if ( !firstname || !name || !phone ) {
        return res.status(400).json({
            error: 'Remplis tout'
        });
    } const cleaned = normalizePhone(phone);
    if ( !validatePhone(cleaned) ) {
        return res.status(400).json({
            error: 'Numéro de téléphone invalide'
        });
    } if ( fullGamePlayers.find( p => normalizePhone( p.phone ) === cleaned ) ) {
        return res.status(400).json({
            error: 'Déjà inscrit'
        });
    } const player = {
        id: Date.now() + Math.random(), firstname, name, phone: cleaned, joinedAt: Date.now(), points: 0
    };
    fullGamePlayers.push( player );
    try {
        await ensureWallet( player );
    } catch (err) {
        console.error( 'Wallet:', err );
    } io.emit( 'dashboardUpdate' );
    res.json({
        success: true, player
    });
});
/*========================================================AUTHENTIFICATION (inscription / connexion / mot de passe oublié)========================================================
   - Inscription : nom, prénom, Gmail valable, numéro, mot de passe (6 caractères minimum avec une lettre, un chiffre et un symbole, ex : @1a)
   - Connexion : numéro + mot de passe. Le serveur vérifie les deux et renvoie le compte qui correspond à ce numéro.
   - Un numéro déjà utilisé ne peut pas être réutilisé.
   - Mot de passe oublié : le serveur envoie un code à usage unique sur le Gmail du compte, puis le joueur choisit un nouveau mot de passe.
   Variables Render pour l'envoi des emails : SMTP_USER (votre Gmail), SMTP_PASS (mot de passe d'application Google), optionnel SMTP_FROM. */
const RESET_CODE_MINUTES = 15;
const RESET_MAX_TRIES = 5;

/* Copie CHIFFRÉE (AES-256-GCM) du mot de passe, uniquement pour que l'admin puisse le voir dans le dashboard.
   Clé : variable PASSWORD_KEY sur Render (sinon on utilise ADMIN_KEY). Ne perds pas cette clé, sinon les mots de passe ne s'affichent plus. */
const PWD_ENC_KEY = crypto.createHash('sha256').update('pwd-view|' + (process.env.PASSWORD_KEY || ADMIN_KEY)).digest();
function encryptPwd(password) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', PWD_ENC_KEY, iv);
    const enc = Buffer.concat([c.update(String(password), 'utf8'), c.final()]);
    return 'v1$' + iv.toString('hex') + '$' + c.getAuthTag().toString('hex') + '$' + enc.toString('hex');
}
function decryptPwd(stored) {
    try {
        const [v, ivH, tagH, encH] = String(stored || '').split('$');
        if (v !== 'v1') return '';
        const d = crypto.createDecipheriv('aes-256-gcm', PWD_ENC_KEY, Buffer.from(ivH, 'hex'));
        d.setAuthTag(Buffer.from(tagH, 'hex'));
        return Buffer.concat([d.update(Buffer.from(encH, 'hex')), d.final()]).toString('utf8');
    } catch (e) { return ''; }
}
async function sauverMdpVisible(userId, password) {
    if (process.env.STOCKER_MDP !== '1') return;
    try { await pool.query('UPDATE users SET password_enc=$1 WHERE id=$2', [encryptPwd(password), String(userId)]); } catch (e) { console.error('password_enc:', e.message); }
}
/* le compte reste dans le téléphone : cookie d'un an (en plus du stockage de la page) */
function garderConnecte(req, res, token) {
    try { res.cookie('go_token', String(token), { maxAge: 365 * 24 * 3600 * 1000, path: '/', sameSite: 'lax', httpOnly: false, secure: !!(req.secure || req.headers['x-forwarded-proto'] === 'https') }); } catch (e) {}
}

/* mot de passe stocké avec sel (scrypt). Les anciens comptes (sha256) restent valables et sont convertis à leur prochaine connexion. */
function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(String(password), salt, 64);
    return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}
function verifyPassword(password, stored) {
    stored = String(stored || '');
    try {
        if (stored.startsWith('scrypt$')) {
            const [, saltHex, hashHex] = stored.split('$');
            const expected = Buffer.from(hashHex, 'hex');
            const got = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
            return expected.length === got.length && crypto.timingSafeEqual(expected, got);
        }
        const legacy = Buffer.from(crypto.createHash('sha256').update(String(password)).digest('hex'));
        const ref = Buffer.from(stored);
        return legacy.length === ref.length && crypto.timingSafeEqual(legacy, ref);
    } catch (e) { return false; }
}
function isLegacyHash(stored) { return !String(stored || '').startsWith('scrypt$'); }

/* 6 caractères minimum, avec au moins une lettre, un chiffre et un caractère spécial (@, #, !, $...) */
function checkPassword(password) {
    const p = String(password || '');
    if (p.length < 6) return 'Le mot de passe doit contenir au moins 6 caractères';
    if (p.length > 100) return 'Mot de passe trop long';
    if (!/[A-Za-z]/.test(p)) return 'Le mot de passe doit contenir au moins une lettre (ex : a)';
    if (!/[0-9]/.test(p)) return 'Le mot de passe doit contenir au moins un chiffre (ex : 1)';
    if (!/[^A-Za-z0-9]/.test(p)) return 'Le mot de passe doit contenir au moins un caractère spécial (ex : @ # ! $)';
    return null;
}
/* Gmail valable : forme d'une vraie adresse Gmail (6 à 30 lettres/chiffres/points, sans point au début, à la fin ou doublé) */
function checkGmail(email) {
    const e = String(email || '').trim().toLowerCase();
    const m = /^([a-z0-9](?:[a-z0-9]|\.(?!\.)){4,28}[a-z0-9])@gmail\.com$/.exec(e);
    return m ? e : null;
}
function checkPersonName(v) {
    const s = String(v || '').trim().replace(/\s+/g, ' ');
    return /^[\p{L}][\p{L}' ’-]{1,49}$/u.test(s) ? s : null;
}

/* anti-force-brute : N essais maximum par fenêtre de temps */
const essais = new Map();
function tropEssais(cle, max, fenetreMs) {
    const now = Date.now();
    const e = essais.get(cle);
    if (!e || now - e.debut > fenetreMs) { essais.set(cle, { debut: now, n: 1 }); return false; }
    e.n++;
    return e.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of essais) if (now - v.debut > 3600000) essais.delete(k); }, 600000).unref();

/* toutes les écritures possibles d'un même numéro (+243891041916 / 243891041916 / 0891041916 / 00243891041916) */
function phoneVariants(cleanedPhone) {
    const nationalNum = cleanedPhone.slice(1 + (PhoneRules.detecter(cleanedPhone.slice(1)) || { c: '' }).c.length);
    const codeNum = cleanedPhone.slice(1, cleanedPhone.length - nationalNum.length);
    return [codeNum + nationalNum, nationalNum, '0' + nationalNum, '00' + codeNum + nationalNum];
}
async function findUserByPhone(cleanedPhone) {
    const r = await pool.query(`SELECT id,email,password_hash,firstname,name,phone FROM users WHERE regexp_replace(COALESCE(phone,''), '\\D', '', 'g') = ANY($1::text[]) LIMIT 1`, [phoneVariants(cleanedPhone)]);
    return r.rows[0] || null;
}
function playerFromUserRow(u) {
    return { id: u.id, email: u.email, firstname: u.firstname, name: u.name, phone: normalizePhone(u.phone || ''), games: ['dame', 'morpion', 'puissance4', 'echecs'], gameType: 'dame', wins: 0, losses: 0, eliminated: false, joinedAt: Date.now(), status: 'active', points: 0 };
}

const passwordResetsReady = databaseReady.then(async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS password_resets (email VARCHAR(255) PRIMARY KEY, code_hash TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, attempts INT NOT NULL DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    /* un numéro = un seul compte, garanti aussi par la base (ignoré si d'anciens doublons existent déjà) */
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_phone_digits_unique ON users ((regexp_replace(COALESCE(phone,''), '\\D', '', 'g'))) WHERE phone IS NOT NULL AND phone <> ''`).catch(e => console.warn('Index numéro unique non créé (doublons existants ?) :', e.message));
}).catch(e => console.error('password_resets:', e.message));

let mailTransport = null;
async function sendMail(to, subject, text, html) {
    const user = process.env.SMTP_USER, pass = process.env.SMTP_PASS;
    if (!user || !pass) { const err = new Error('SMTP non configuré'); err.code = 'NO_SMTP'; throw err; }
    if (!mailTransport) {
        const nodemailer = require('nodemailer');
        mailTransport = process.env.SMTP_HOST
            ? nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587, secure: Number(process.env.SMTP_PORT) === 465, auth: { user, pass } })
            : nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
    }
    await mailTransport.sendMail({ from: process.env.SMTP_FROM || `GameOnline <${user}>`, to, subject, text, html });
}

/*============================== PARRAINAGE DES JOUEURS ==============================
  Chaque joueur a un lien unique (/inscription.html?ref=CODE). Quand un nouveau joueur s'inscrit avec ce lien,
  il devient son filleul et le parrain reçoit REFERRAL_BONUS points. Maximum REFERRAL_MAX filleuls par parrain.
  Le code est aléatoire : il ne révèle jamais l'identifiant (token) du joueur. */
const REFERRAL_BONUS = 500;
const REFERRAL_MAX = 100;
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function nouveauCodeParrainage() { let c = ''; for (let i = 0; i < 8; i++) c += REF_ALPHABET[crypto.randomInt(REF_ALPHABET.length)]; return c; }
async function codeParrainage(userId) {
    const lire = async () => { const r = await pool.query('SELECT ref_code FROM users WHERE id=$1', [String(userId)]); return r.rows[0] ? r.rows[0].ref_code : undefined; };
    const actuel = await lire();
    if (actuel === undefined) return null;
    if (actuel) return actuel;
    for (let i = 0; i < 8; i++) {
        try {
            const u = await pool.query('UPDATE users SET ref_code=$1 WHERE id=$2 AND ref_code IS NULL RETURNING ref_code', [nouveauCodeParrainage(), String(userId)]);
            if (u.rowCount) return u.rows[0].ref_code;
            return (await lire()) || null;
        } catch (e) { if (e.code !== '23505') throw e; }
    }
    return null;
}
async function rattacherFilleul(filleulId, refBrut, prenom) {
    const code = String(refBrut || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6,12}$/.test(code)) return;
    const client = await pool.connect();
    let parrain = null;
    try {
        await client.query('BEGIN');
        const p = (await client.query('SELECT id, phone FROM users WHERE ref_code=$1', [code])).rows[0];
        if (p && String(p.id) !== String(filleulId)) {
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['ref:' + p.id]);
            const n = (await client.query('SELECT COUNT(*)::int AS n FROM player_wallets WHERE referrer_id=$1', [p.id])).rows[0].n;
            if (n < REFERRAL_MAX) {
                const u = await client.query('UPDATE users SET referrer_id=$1 WHERE id=$2 AND referrer_id IS NULL', [p.id, String(filleulId)]);
                if (u.rowCount) parrain = p;
            }
        }
        await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
    if (parrain && parrain.phone) {
        await addPoints(parrain.phone, REFERRAL_BONUS, `Parrainage : ${prenom} s'est inscrit avec votre lien`);
        await emitWalletUpdate(parrain.phone);
    }
}

app.post('/api/auth/register', async (req, res) => {
    try {
        const { password, phone } = req.body;
        const firstname = checkPersonName(req.body.firstname);
        const name = checkPersonName(req.body.name);
        if (!req.body.email || !password || !req.body.firstname || !req.body.name || !phone) return res.status(400).json({ error: 'Remplis tout' });
        if (!name) return res.status(400).json({ error: 'Nom invalide (lettres uniquement)' });
        if (!firstname) return res.status(400).json({ error: 'Prénom invalide (lettres uniquement)' });
        const normalizedEmail = checkGmail(req.body.email);
        if (!normalizedEmail) return res.status(400).json({ error: 'Entrez un Gmail valable (exemple : nom@gmail.com)' });
        const pwdError = checkPassword(password);
        if (pwdError) return res.status(400).json({ error: pwdError });
        const checkPhone = PhoneRules.verifierComplet(phone);
        if (!checkPhone.ok) return res.status(400).json({ error: checkPhone.error });
        const cleanedPhone = checkPhone.phone;
        /* pour le moment : Orange, Vodacom et Airtel RD Congo (achats et retraits : Orange Money seulement) */
        if (!/^\+?243(?:8[0-5]|89|9[789])\d{7}$/.test(cleanedPhone)) return res.status(400).json({ error: 'Il faut un numéro Orange, Vodacom ou Airtel RD Congo.' });
        if (tropEssais('reg:' + req.ip, 20, 3600000)) return res.status(429).json({ error: 'Trop de tentatives, réessayez plus tard' });
        await databaseReady;
        const exists = await pool.query('SELECT id FROM users WHERE email=$1 LIMIT 1', [normalizedEmail]);
        if (exists.rowCount) return res.status(400).json({ error: 'Ce Gmail est déjà utilisé' });
        /* Un numéro = un seul compte : les points, la photo, les paris et l'historique sont liés au numéro. */
        if (await findUserByPhone(cleanedPhone)) return res.status(400).json({ error: 'Ce numéro est déjà utilisé par un autre compte. Chaque joueur doit avoir son propre numéro.' });
        const playerId = String(Date.now()) + '-' + crypto.randomBytes(6).toString('hex');
        const passwordHash = hashPassword(password);
        try {
            await pool.query(`INSERT INTO users(id,email,password_hash,firstname,name,phone) VALUES($1,$2,$3,$4,$5,$6)`, [playerId, normalizedEmail, passwordHash, firstname, name, cleanedPhone]);
        } catch (e) {
            if (e.code === '23505') return res.status(400).json({ error: 'Ce numéro ou ce Gmail est déjà utilisé' });
            throw e;
        }
        const player = { id: playerId, email: normalizedEmail, firstname, name, phone: cleanedPhone, games: ['dame', 'morpion', 'puissance4', 'echecs'], gameType: 'dame', wins: 0, losses: 0, eliminated: false, joinedAt: Date.now(), status: 'active', points: 0 };
        fullGamePlayers.push(player); accounts.set(normalizedEmail, { passwordHash, playerId });
        await sauverMdpVisible(playerId, password);
        
        await ensureWallet(player);
        /* inscription par lien de parrainage : le parrain reçoit ses points (une erreur ici ne bloque jamais l'inscription) */
        try { await rattacherFilleul(playerId, req.body.ref, firstname); } catch (e) { console.error('Parrainage:', e.message); }
        io.emit('dashboardUpdate');
        programmerBonusInscription(cleanedPhone);
        garderConnecte(req, res, creerToken(playerId));
        res.json({ success: true, player, token: creerToken(playerId), bonus: { points: SIGNUP_BONUS_POINTS, delayMs: SIGNUP_BONUS_DELAY_MS } });
    } catch (err) { console.error('Auth register:', err); res.status(500).json({ success: false, error: 'Impossible de créer le compte' }); }
});

/* Connexion : numéro + mot de passe. Les deux sont vérifiés ensemble et le joueur arrive sur SON compte. */
app.post('/api/auth/login', async (req, res) => {
    try {
        const password = String(req.body.password || '');
        if (!password || !req.body.phone) return res.status(400).json({ error: 'Entrez votre numéro et votre mot de passe' });
        const checkPhone = PhoneRules.verifierComplet(req.body.phone);
        if (!checkPhone.ok) return res.status(400).json({ error: checkPhone.error });
        if (tropEssais('login:' + req.ip, 30, 600000) || tropEssais('login:' + checkPhone.phone, 8, 600000))
            return res.status(429).json({ error: 'Trop d’essais. Réessayez dans quelques minutes.' });
        await databaseReady;
        const u = await findUserByPhone(checkPhone.phone);
        /* même message si le numéro n'existe pas ou si le mot de passe est faux : on ne révèle pas quels numéros ont un compte */
        if (!u || !verifyPassword(password, u.password_hash)) return res.status(401).json({ error: 'Numéro ou mot de passe incorrect' });
        if (isLegacyHash(u.password_hash)) {
            const nouveau = hashPassword(password);
            await pool.query('UPDATE users SET password_hash=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2', [nouveau, u.id]);
            accounts.set(u.email, { passwordHash: nouveau, playerId: u.id });
        }
        let player = fullGamePlayers.find(p => String(p.id) === String(u.id));
        if (!player) { player = playerFromUserRow(u); fullGamePlayers.push(player); }
        const wallet = player.phone ? await getWallet(player.phone) : null;
        await sauverMdpVisible(u.id, password);
        const jeton = creerToken(player.id);
        garderConnecte(req, res, jeton);
        res.json({ success: true, player: { ...player, points: wallet ? Number(wallet.points) : 0 }, token: jeton });
    } catch (err) { console.error('Auth login:', err); res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});

/* Déverrouillage : le joueur déjà connecté ne ressaisit que son mot de passe */
app.post('/api/auth/verrou', async (req, res) => {
    try {
        const id = idDuToken(req.body.token, true);
        if (!id) return res.status(401).json({ success: false, expire: true });
        if (tropEssais('verrou:' + id, 8, 600000)) return res.status(429).json({ success: false, error: 'Trop d’essais. Réessayez dans quelques minutes.' });
        await databaseReady;
        const u = (await pool.query('SELECT password_hash FROM users WHERE id=$1', [id])).rows[0];
        if (!u || !verifyPassword(String(req.body.password || ''), u.password_hash)) return res.status(401).json({ success: false, error: 'Mot de passe incorrect' });
        res.json({ success: true, token: creerToken(id) });
    } catch (err) { console.error('Auth verrou:', err); res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});

/* Mot de passe oublié, étape 1 : le joueur donne son Gmail, le serveur envoie un code de réinitialisation */
app.post('/api/auth/forgot-password', async (req, res) => {
    try {
        const email = checkGmail(req.body.email);
        if (!email) return res.status(400).json({ success: false, error: 'Entrez un Gmail valable (exemple : nom@gmail.com)' });
        if (tropEssais('forgot-ip:' + req.ip, 10, 900000) || tropEssais('forgot:' + email, 3, 900000))
            return res.status(429).json({ success: false, error: 'Trop de demandes. Réessayez dans 15 minutes.' });
        await databaseReady; await passwordResetsReady;
        const reponse = { success: true, message: 'Si ce Gmail correspond à un compte, un code de réinitialisation vient d’être envoyé. Pense à vérifier les spams.' };
        const u = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
        if (!u.rowCount) return res.json(reponse);
        const code = String(crypto.randomInt(100000, 1000000));
        const codeHash = crypto.createHash('sha256').update(email + ':' + code).digest('hex');
        await pool.query(`INSERT INTO password_resets(email,code_hash,expires_at,attempts) VALUES($1,$2,now() + ($3::int * interval '1 minute'),0)
            ON CONFLICT (email) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at, attempts=0, created_at=CURRENT_TIMESTAMP`, [email, codeHash, RESET_CODE_MINUTES]);
        try {
            await sendMail(email, 'GameOnline : réinitialisation du mot de passe',
                `Votre code de réinitialisation GameOnline : ${code}\n\nIl est valable ${RESET_CODE_MINUTES} minutes. Si tu n'avez rien demandé, ignorez ce message : votre mot de passe reste inchangé.`,
                `<div style="font-family:Arial,sans-serif"><h2>GameOnline</h2><p>Votre code de réinitialisation :</p><p style="font-size:30px;font-weight:bold;letter-spacing:6px">${code}</p><p>Il est valable ${RESET_CODE_MINUTES} minutes.<br>Si vous n'avez rien demandé, ignorez ce message : votre mot de passe reste inchangé.</p></div>`);
        } catch (err) {
            if (err.code === 'NO_SMTP') {
                console.error('Mot de passe oublié : SMTP_USER / SMTP_PASS non configurés, aucun email envoyé.');
                return res.status(503).json({ success: false, error: 'L’envoi d’email n’est pas encore activé sur le serveur. Contacte l’administrateur.' });
            }
            console.error('Envoi email reset:', err.message);
        }
        res.json(reponse);
    } catch (err) { console.error('Forgot password:', err); res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});

/* Mot de passe oublié, étape 2 : code reçu par email + nouveau mot de passe */
app.post('/api/auth/reset-password', async (req, res) => {
    try {
        const email = checkGmail(req.body.email);
        const code = String(req.body.code || '').trim();
        const newPassword = String(req.body.newPassword || '');
        if (!email || !/^\d{6}$/.test(code)) return res.status(400).json({ success: false, error: 'Code invalide' });
        const pwdError = checkPassword(newPassword);
        if (pwdError) return res.status(400).json({ success: false, error: pwdError });
        if (tropEssais('reset-ip:' + req.ip, 30, 900000)) return res.status(429).json({ success: false, error: 'Trop d’essais. Réessayez plus tard.' });
        await databaseReady; await passwordResetsReady;
        const r = await pool.query('UPDATE password_resets SET attempts = attempts + 1 WHERE email=$1 RETURNING code_hash, attempts, expires_at', [email]);
        const row = r.rows[0];
        if (!row || new Date(row.expires_at) < new Date()) return res.status(400).json({ success: false, error: 'Code expiré. Demande un nouveau code.' });
        if (row.attempts > RESET_MAX_TRIES) { await pool.query('DELETE FROM password_resets WHERE email=$1', [email]); return res.status(400).json({ success: false, error: 'Trop d’essais. Demande un nouveau code.' }); }
        const attendu = Buffer.from(row.code_hash), recu = Buffer.from(crypto.createHash('sha256').update(email + ':' + code).digest('hex'));
        if (attendu.length !== recu.length || !crypto.timingSafeEqual(attendu, recu)) return res.status(400).json({ success: false, error: 'Code incorrect' });
        const passwordHash = hashPassword(newPassword);
        const upd = await pool.query('UPDATE users SET password_hash=$1, updated_at=CURRENT_TIMESTAMP WHERE email=$2 RETURNING id', [passwordHash, email]);
        await pool.query('DELETE FROM password_resets WHERE email=$1', [email]);
        if (upd.rows[0]) await sauverMdpVisible(upd.rows[0].id, newPassword);
        if (!upd.rowCount) return res.status(404).json({ success: false, error: 'Compte introuvable' });
        accounts.set(email, { passwordHash, playerId: upd.rows[0].id });
        res.json({ success: true, message: 'Mot de passe modifié.' });
    } catch (err) { console.error('Reset password:', err); res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});

/*========================================================API SOLDE JOUEUR========================================================*/
app.get( '/api/player/balance', async (req, res) => {
    const {
        token, phone
    } = req.query;
    let player = null;
    if (token) {
        player = findPlayerByToken(token);
    } const playerPhone = phone || player?.phone;
    if (!playerPhone) {
        return res.status(400).json({
            success: false, error: 'Numéro de téléphone manquant'
        });
    } const wallet = await getWallet( playerPhone );
    if (!wallet) {
        return res.json({
            success: true, phone: normalizePhone( playerPhone ), points: 0, totalWon: 0, totalPaid: 0
        });
    } res.json({
        success: true, phone: wallet.phone, points: Number(wallet.points), totalAdded: Number(wallet.total_added), totalSpent: Number(wallet.total_spent), totalWon: Number(wallet.total_won), totalPaid: Number(wallet.total_paid)
    });
});
/*========================================================DONNER DES POINTS À UN JOUEURADMIN========================================================*/
/* Service client : messages + appel vocal entre les joueurs et le dashboard */
require('./service-client')({ app, io, pool, requireAdmin, ADMIN_KEY, findPlayerByToken, normalizePhone });
app.post( '/api/admin/points/add', requireAdmin, async (req, res) => {
    try {
        const {
            phone, points, reason
        } = req.body;
        const cleaned = normalizePhone(phone);
        if ( !validatePhone(cleaned) ) {
            return res.status(400).json({
                success: false, error: 'Numéro invalide'
            });
        } const player = fullGamePlayers.find( p => normalizePhone( p.phone ) === cleaned );
        if (!player) {
            return res.status(404).json({
                success: false, error: 'Joueur introuvable. Le joueur doit d’abord être enregistré.'
            });
        } await ensureWallet( player );
        const wallet = await addPoints( cleaned, points, reason || 'Paiement reçu - Orange Money' );
        await emitWalletUpdate( cleaned );
        res.json({
            success: true, message: 'Points ajoutés', player: {
                id: player.id, firstname: player.firstname, name: player.name, phone: cleaned
            }, wallet: {
                points: Number(wallet.points), totalAdded: Number(wallet.total_added), totalSpent: Number(wallet.total_spent), totalWon: Number(wallet.total_won), totalPaid: Number(wallet.total_paid)
            }
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({
            success: false, error: err.message
        });
    }
});
/*========================================================RECHERCHER JOUEUR PAR NUMEROADMIN========================================================*/
app.get( '/api/admin/player', requireAdmin, async (req, res) => {
    try {
        const phone = normalizePhone( req.query.phone );
        if (!phone) {
            return res.status(400).json({
                success: false, error: 'Numéro manquant'
            });
        } const wallet = await getWallet( phone );
        const player = fullGamePlayers.find( p => normalizePhone( p.phone ) === phone );
        if (!wallet && !player) {
            return res.status(404).json({
                success: false, error: 'Joueur introuvable'
            });
        } res.json({
            success: true, player: {
                id: player?.id || wallet?.player_id || null, firstname: player?.firstname || wallet?.firstname || '', name: player?.name || wallet?.name || '', phone
            }, wallet: {
                points: Number( wallet?.points || 0 ), totalAdded: Number( wallet?.total_added || 0 ), totalSpent: Number( wallet?.total_spent || 0 ), totalWon: Number( wallet?.total_won || 0 ), totalPaid: Number( wallet?.total_paid || 0 )
            }
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({
            success: false, error: 'Erreur serveur'
        });
    }
});
/*========================================================MARQUER LES GAINS COMME PAYÉSADMIN========================================================*/
app.post( '/api/admin/player/pay', requireAdmin, async (req, res) => {
    try {
        const {
            phone, points, reason
        } = req.body;
        const cleaned = normalizePhone(phone);
        const wallet = await markPointsPaid( cleaned, points, reason || 'Paiement du gain au joueur' );
        await emitWalletUpdate( cleaned );
        res.json({
            success: true, message: 'Gain marqué comme payé', wallet: {
                points: Number( wallet.points ), totalAdded: Number( wallet.total_added ), totalSpent: Number( wallet.total_spent ), totalWon: Number( wallet.total_won ), totalPaid: Number( wallet.total_paid )
            }
        });
    } catch (err) {
        console.error(err);
        res.status(400).json({
            success: false, error: err.message
        });
    }
});
/*========================================================LISTE FINANCIÈRE DASHBOARD ADMIN========================================================*/
app.get( '/api/admin/points', requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(` SELECT phone, player_id, firstname, name, points, total_added, total_spent, total_won, total_paid, created_at, updated_at FROM player_wallets ORDER BY updated_at DESC `);
        const total = result.rows.reduce( (acc, row) => {
            acc.points += Number(row.points);
            acc.totalAdded += Number( row.total_added );
            acc.totalSpent += Number( row.total_spent );
            acc.totalWon += Number( row.total_won );
            acc.totalPaid += Number( row.total_paid );
            return acc;
        }, {
            points: 0, totalAdded: 0, totalSpent: 0, totalWon: 0, totalPaid: 0
        } );
        res.json({
            success: true, total, players: result.rows.map( row => ({
                id: row.player_id, firstname: row.firstname, name: row.name, phone: row.phone, points: Number( row.points ), totalAdded: Number( row.total_added ), totalSpent: Number( row.total_spent ), totalWon: Number( row.total_won ), totalPaid: Number( row.total_paid )
            }) )
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({
            success: false, error: 'Erreur dashboard points'
        });
    }
});
/*========================================================TRANSACTIONSADMIN========================================================*/
app.get( '/api/admin/points/history', requireAdmin, async (req, res) => {
    try {
        const phone = normalizePhone( req.query.phone || '' );
        let result;
        if (phone) {
            result = await pool.query(` SELECT * FROM point_transactions WHERE phone = $1 AND reason <> 'Bonus mises du jour' ORDER BY created_at DESC LIMIT 100 `, [phone]);
        } else {
            result = await pool.query(` SELECT * FROM point_transactions ORDER BY created_at DESC LIMIT 100 `);
        } res.json({
            success: true, transactions: result.rows
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({
            success: false, error: 'Erreur historique'
        });
    }
});
/*========================================================ACCÈS À UN JEU========================================================Le frontend doit appeler cette route avant de lancerune partie payante.Exemple :POST /api/game/access{ "token": "...", "gameType": "dame"}========================================================*/
app.post( '/api/game/access', async (req, res) => {
    try {
        const {
            token, phone, gameType, againstAI
        } = req.body;
        let player = null;
        if (token) {
            player = findPlayerByToken(token);
        } const playerPhone = phone || player?.phone;
        if (!playerPhone) {
            return res.status(400).json({
                success: false, error: 'Numéro de téléphone requis'
            });
        } const game = String( gameType || '' ).toLowerCase();
        const cost = getGameCost(game);
        if (!cost) {
            return res.status(400).json({
                success: false, error: 'Jeu non reconnu'
            });
        } const wallet = await getWallet( playerPhone );
        if (!wallet) {
            return res.status(404).json({
                success: false, error: 'Portefeuille joueur introuvable'
            });
        } if ( Number(wallet.points) < cost ) {
            return res.status(402).json({
                success: false, error: 'Points insuffisants', required: cost, points: Number( wallet.points )
            });
        } const updated = await spendPoints( playerPhone, cost, againstAI ? `Partie ${game} contre IA` : `Partie ${game}` );
        await emitWalletUpdate( playerPhone );
        res.json({
            success: true, authorized: true, gameType: game, againstAI: !!againstAI, cost, remainingPoints: Number( updated.points )
        });
    } catch (err) {
        console.error(err);
        res.status(400).json({
            success: false, error: err.message
        });
    }
});
/*========================================================TOURNOI INSCRIPTION========================================================*/
const joinEnCours=new Set();
app.post('/api/tournament/join', async (req,res)=>{
    try{
        if(!inscriptionOuverte()) return res.status(403).json({error:'Les inscriptions sont ouvertes uniquement du samedi au dimanche.'});
        const {token,games}=req.body;
        const player=fullGamePlayers.find(p=>String(p.id)===String(token));
        if(!player)return res.status(401).json({error:'Utilisateur non reconnu'});
        if(!player.phone)return res.status(400).json({error:'Votre compte doit avoir un numéro de téléphone.'});
        const selected0=Array.isArray(games)?[...new Set(games.filter(g=>['dame','echecs','morpion','puissance4','billard'].includes(g)))]:['dame'];
        if(!selected0.length)return res.status(400).json({error:'Sélectionne au moins un jeu.'});
        const deja=tournament.players.find(p=>String(p.id)===String(player.id));
        const nouveaux=deja?selected0.filter(g=>!(deja.games||[]).includes(g)):selected0;
        if(!nouveaux.length)return res.status(400).json({error:'Déjà inscrit'});
        /* plafond : 5 000 inscrits par tournoi (les inscriptions en cours de paiement comptent déjà) */
        if(!deja && tournament.players.length+joinEnCours.size>=TOURNAMENT_MAX_PLAYERS)return res.status(409).json({error:`Tournoi complet : ${TOURNAMENT_MAX_PLAYERS.toLocaleString('fr-FR')} inscriptions atteintes.`});
        const coutTotal=TOURNAMENT_COST*nouveaux.length; /* 3 000 pts PAR jeu choisi */
        const wallet=await getWallet(player.phone);
        if(!wallet||Number(wallet.points)<coutTotal)return res.status(402).json({error:`Points insuffisants : ${coutTotal.toLocaleString('fr-FR')} pts requis pour ${nouveaux.length} jeu(x).`,required:coutTotal,points:Number(wallet?.points||0)});
        /* anti double-clic : une seule inscription à la fois par joueur */
        if(joinEnCours.has(String(player.id)))return res.status(429).json({error:'Inscription déjà en cours.'});
        joinEnCours.add(String(player.id));
        try{
            await spendPoints(player.phone,coutTotal,`Inscription au tournoi (${nouveaux.length} jeu(x) × ${TOURNAMENT_COST} pts)`);
            if(deja){ deja.games=[...(deja.games||[]),...nouveaux]; deja.paid=Number(deja.paid||0)+coutTotal; }
            else tournament.players.push({id:player.id,name:player.name,firstname:player.firstname,phone:player.phone,accessCode:generateAccessCode(player.phone),games:nouveaux,gameType:nouveaux[0],paid:coutTotal,wins:0,losses:0,byes:0,eliminated:false,joinedAt:Date.now(),status:'active'});
        }finally{ joinEnCours.delete(String(player.id)); }
        persistTournament();
        await emitWalletUpdate(player.phone); io.emit('dashboardUpdate');
        res.json({success:true,message:`Inscription réussie (${coutTotal.toLocaleString('fr-FR')} pts). Les matchs seront programmés automatiquement lundi.`,cost:coutTotal,inscrits:tournament.players.length,max:TOURNAMENT_MAX_PLAYERS,remainingPoints:Number((await getWallet(player.phone)).points)});
    }catch(err){console.error('Tournoi inscription:',err);res.status(400).json({success:false,error:err.message});}
});
/* Suivi du tournoi par le serveur : nombre d'inscrits, classement et déroulement jusqu'à la finale du dimanche 20h */
app.get('/api/tournament/info',(req,res)=>{
    const joueurs=tournament.players;
    const restants=joueurs.filter(p=>!p.eliminated).length;
    const limite=Math.min(200,Math.max(1,Number(req.query.top)||20));
    const classement=[...joueurs].sort((a,b)=>(b.wins||0)-(a.wins||0)||(a.losses||0)-(b.losses||0)).slice(0,limite)
        .map((p,i)=>({rank:i+1,firstname:p.firstname,name:p.name,wins:p.wins||0,losses:p.losses||0,eliminated:!!p.eliminated}));
    res.json({success:true,status:tournament.status,inscrits:joueurs.length,max:TOURNAMENT_MAX_PLAYERS,places:Math.max(0,TOURNAMENT_MAX_PLAYERS-joueurs.length),
        inscriptionsOuvertes:inscriptionOuverte(),round:tournament.currentRound,totalRounds:countRoundsForPlayers(joueurs.length),restants,
        prochainRound:tournament.roundScheduledAt||null,finale:tournament.finalScheduledAt||null,classement});
});
app.get('/api/programme',(req,res)=>{
    const token=String(req.query.token||'');
    const matches=tousMatchs().map(m=>({
        id:m.id,round:m.round,gameType:m.gameType,played:m.played,started:m.started,bye:!!m.bye,
        p1:publicPlayer(m.p1),p2:publicPlayer(m.p2),
        canEnter: token ? isPlayerInMatch(m,idDuToken(token)) && !m.played && Date.now()>=new Date(m.datetime).getTime() : false,
        page:gamePageFor(m.gameType),
        datetime:m.datetime
    }));
    res.json({round:tournament.currentRound,status:tournament.status,roundScheduledAt:tournament.roundScheduledAt||null,finalScheduledAt:tournament.finalScheduledAt||null,matches});
});
/* Numéro d'édition : 1 + nombre de tournois déjà lancés (un tournoi annulé ne compte pas) */
app.get('/api/tournament/numero',async (req,res)=>{
    try{
        await databaseReady;
        const r=await pool.query('SELECT COUNT(*)::int AS n FROM tournaments WHERE started_at IS NOT NULL AND id::text<>$1',[String(tournament.tournamentId||'')]);
        res.json({success:true,numero:r.rows[0].n+1});
    }catch(e){ console.error('Numéro tournoi:',e.message); res.status(500).json({success:false}); }
});
app.get('/api/tournament/cost',(req,res)=>res.json({success:true,costPerGame:TOURNAMENT_COST}));
app.get('/api/tournament/ranking',(req,res)=>{
    const ranking=[...tournament.players].sort((a,b)=>(b.wins||0)-(a.wins||0)||(a.losses||0)-(b.losses||0)).map((p,index)=>({rank:index+1,firstname:p.firstname,name:p.name,wins:p.wins||0,losses:p.losses||0,eliminated:!!p.eliminated,status:p.eliminated?'Éliminé':(p.status||'En lice')}));
    res.json({success:true,ranking});
});
app.post('/api/tournament/enter-match',(req,res)=>{
    const {token}=req.body; const player=fullGamePlayers.find(p=>String(p.id)===String(token));
    if(!player)return res.status(401).json({success:false,error:'Joueur non reconnu'});
    const match=tousMatchs().find(m=>isPlayerInMatch(m,player.id)&&!m.played);
    if(!match)return res.json({success:false,error:'Aucun match pour vous'});
    const startAt=new Date(match.datetime).getTime();
    if(Date.now()<startAt)return res.json({success:false,error:`Votre match commence le ${new Date(match.datetime).toLocaleString('fr-FR',{timeZone:TOURNAMENT_TIMEZONE})}.` ,datetime:match.datetime});
    if(match.started && ((match.p1.isAI&&String(match.originalP1.id)===String(player.id))||(match.p2.isAI&&String(match.originalP2.id)===String(player.id)))) return res.json({success:false,error:'Vous étiez absent au lancement : l’IA vous remplace pour ce match.'});
    res.json({success:true,matchId:match.id,gameType:match.gameType,page:gamePageFor(match.gameType),datetime:match.datetime});
});
app.post('/api/tournament/match/access', (req,res)=>{
    const {token,matchId}=req.body; const match=tousMatchs().find(m=>String(m.id)===String(matchId));
    if(!match)return res.status(404).json({success:false,error:'Match introuvable'});
    const player=(tournoiDuMatch(match).players||[]).find(p=>String(p.id)===idDuToken(token));
    if(!player||!isPlayerInMatch(match,player.id))return res.status(403).json({success:false,error:'Accès refusé'});
    if(Date.now()<new Date(match.datetime).getTime())return res.status(403).json({success:false,error:'Le match n’est pas encore ouvert.',datetime:match.datetime});
    if(match.started&&((match.p1.isAI&&String(match.originalP1.id)===String(player.id))||(match.p2.isAI&&String(match.originalP2.id)===String(player.id))))return res.status(403).json({success:false,error:'IA active : joueur absent au lancement.'});
    res.json({success:true,matchId:match.id,gameType:match.gameType,page:gamePageFor(match.gameType),state:match.state,p1:publicPlayer(match.p1),p2:publicPlayer(match.p2),side:sideNumber(match,player.id),datetime:match.datetime});
});
/*========================================================DASHBOARD GÉNÉRAL========================================================*/
app.get( '/api/dashboard', async (req, res) => {
    try {
        const actifs = tournament.players .filter( p => !p.eliminated ) .length;
        const nouveaux = tournament.players .filter( p => p.joinedAt > Date.now() - 86400000 ) .length;
        const byGame = {
            dame: 0, echecs: 0, morpion: 0, puissance4: 0, billard: 0
        };
        tournament.players .forEach(p => {
            if ( p.games ) {
                p.games .forEach(g => {
                    if ( byGame[g] !== undefined ) {
                        byGame[g]++;
                    }
                });
            } else if ( p.gameType && byGame[ p.gameType ] !== undefined ) {
                byGame[ p.gameType ]++;
            }
        });
        const online = Array.from( onlineUsers.values() ).map(u => ({
            firstname: u.firstname, name: u.name, phone: u.phone, online: true, currentGame: u.currentGame || '-', lastActivity: timeAgo( u.lastActivity )
        }));
        const activity = [ ...fullGamePlayers, ...tournament.players ] .sort( (a,b) => b.joinedAt - a.joinedAt ) .slice(0,5) .map(p => ({
            player: `${p.firstname} ${p.name}`, action: 'Inscription', time: timeAgo( p.joinedAt )
        }));
        let financial = {
            players: [], total: {
                points: 0, totalAdded: 0, totalSpent: 0, totalWon: 0, totalPaid: 0
            }
        };
        try {
            const result = await pool.query(` SELECT phone, player_id, firstname, name, points, total_added, total_spent, total_won, total_paid FROM player_wallets ORDER BY updated_at DESC `);
            financial.players = result.rows.map( row => ({
                id: row.player_id, firstname: row.firstname, name: row.name, phone: row.phone, points: Number( row.points ), totalAdded: Number( row.total_added ), totalSpent: Number( row.total_spent ), totalWon: Number( row.total_won ), totalPaid: Number( row.total_paid )
            }) );
            financial.total = financial.players .reduce( (acc, p) => {
                acc.points += p.points;
                acc.totalAdded += p.totalAdded;
                acc.totalSpent += p.totalSpent;
                acc.totalWon += p.totalWon;
                acc.totalPaid += p.totalPaid;
                return acc;
            }, {
                points: 0, totalAdded: 0, totalSpent: 0, totalWon: 0, totalPaid: 0
            } );
        } catch (err) {
            console.error( 'Dashboard financier:', err );
        } res.json({
            site: {
                inscrits: fullGamePlayers.length + tournament.players.length, actifs: fullGamePlayers.length + actifs, nouveaux: fullGamePlayers .filter( p => p.joinedAt > Date.now() - 86400000 ) .length + nouveaux, activity
            },
            /* NOUVELLE PARTIE POINTS */
            points: {
                totalEnCirculation: financial.total.points, totalAjoute: financial.total.totalAdded, totalDepense: financial.total.totalSpent, totalGagne: financial.total.totalWon, totalPaye: financial.total.totalPaid, joueurs: financial.players
            }, tournament: {
                inscrits: tournament.players.length, actifs, nouveaux, status: tournament.status, currentRound: tournament.currentRound, matches: tournament.matches, players: tournament.players, byGame
            }, online, gameComplete: {
                inscrits: fullGamePlayers.length, actifs: fullGamePlayers.length, nouveaux: fullGamePlayers .filter( p => p.joinedAt > Date.now() - 86400000 ) .length, retention: '0%'
            }
        });
    } catch (err) {
        console.error( 'Dashboard:', err );
        res.status(500).json({
            error: 'Erreur dashboard'
        });
    }
});
/*========================================================RESET========================================================*/
app.post('/api/tournament/reset', requireAdmin, async (req,res) => {
    tournament={players:[],matches:[],status:'closed',currentRound:0,winner:null,startedAt:null,roundScheduledAt:null,finalScheduledAt:null,nextRoundAt:null,tournamentId:crypto.randomUUID()};
    await persistTournament();
    io.emit('dashboardUpdate');
    res.json({success:true});
});
/*========================================================INSCRIPTIONS SAMEDI========================================================*/
schedule.scheduleJob({hour:0,minute:0,dayOfWeek:6,tz:TOURNAMENT_TIMEZONE},()=>{
    tournament={players:[],matches:[],status:'registration',currentRound:0,winner:null,startedAt:null,roundScheduledAt:null,finalScheduledAt:null,nextRoundAt:null,tournamentId:crypto.randomUUID()};
    persistTournament();
    io.emit('dashboardUpdate'); console.log('🏆 Inscriptions tournoi ouvertes.');
});
/*============================== TOURNOIS PARRAINÉS ==============================
  Même moteur que GameOnline. Les inscriptions restent bloquées dans le tournoi jusqu'à la fin,
  puis le gagnant reçoit son prix et l'organisateur sa commission. */
const PARRAIN_COUT=50000;
var parrains=[]; /* var : lu par le tick dès le démarrage */
var tournoiPrincipal=null; /* tournoi principal, gardé de côté pendant qu'on travaille sur un tournoi de parrainage */
function avec(t,fn){
    const avant=tournament, ancienPrincipal=tournoiPrincipal;
    if(!(parrains||[]).includes(avant)) tournoiPrincipal=avant;
    tournament=t;
    try{ return fn(); } finally{ tournament=avant; tournoiPrincipal=ancienPrincipal; }
}
function tousMatchs(){
    const ts=new Set([tournament,...(parrains||[])]);
    if(tournoiPrincipal) ts.add(tournoiPrincipal);
    return [...ts].flatMap(t=>t.matches||[]);
}
function tournoiDuMatch(m){ return (parrains||[]).find(t=>t.matches.includes(m))||tournament; }
function sauverParrain(t){
    t._q=(t._q||Promise.resolve()).then(()=>pool.query(
        'INSERT INTO parrain_tournaments(id,data) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data',
        [t.tournamentId,JSON.stringify(t,(k,v)=>(k==='_q'||k==='connectedPlayers')?undefined:v)]
    )).catch(e=>console.error('Sauvegarde parrainage:',e.message));
    return t._q;
}
(async()=>{
    await databaseReady;
    await pool.query('CREATE TABLE IF NOT EXISTS parrain_tournaments(id TEXT PRIMARY KEY, data JSONB NOT NULL)');
    const r=await pool.query("SELECT data FROM parrain_tournaments WHERE data->>'status' IN ('registration','running')");
    parrains=r.rows.map(({data:t})=>{
        const joueur=p=>p&&(t.players.find(x=>String(x.id)===String(p.id))||p);
        t.matches.forEach(m=>{ ['p1','p2','originalP1','originalP2'].forEach(k=>m[k]=joueur(m[k])); m.connectedPlayers=new Set(); });
        return t;
    });
})().catch(e=>console.error('Chargement parrainages:',e.message));
const minuit=(jour,h=0,min=0)=>{ const [y,m,d]=String(jour).split('-').map(Number); return zonedDateTime(y,m,d,h,min); };
const joueurDe=token=>fullGamePlayers.find(p=>String(p.id)===idDuToken(token)&&p.phone);
/* Photo du bouton d'un tournoi parrainé (envoyée par le parrain, déjà recadrée à la taille du bouton par son téléphone) */
const parrainPhotos=new Map(); /* id du tournoi -> { mime, buf, maj } */
const PHOTO_MAX=400*1024;
function lirePhoto(dataUrl){
    const m=/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+\/=]+)$/.exec(String(dataUrl||''));
    if(!m)return null;
    const buf=Buffer.from(m[2],'base64');
    if(!buf.length||buf.length>PHOTO_MAX)return null;
    const jpeg=buf[0]===0xFF&&buf[1]===0xD8&&buf[2]===0xFF, png=buf.slice(0,4).equals(Buffer.from([0x89,0x50,0x4E,0x47])),
          webp=buf.slice(0,4).toString()==='RIFF'&&buf.slice(8,12).toString()==='WEBP';
    const mime=jpeg?'image/jpeg':png?'image/png':webp?'image/webp':null;
    return mime?{mime,buf}:null;
}
async function sauverPhotoParrain(id,p){
    const maj=Date.now();
    await pool.query('INSERT INTO parrain_photos(id,mime,data,maj) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET mime=EXCLUDED.mime,data=EXCLUDED.data,maj=EXCLUDED.maj',[id,p.mime,p.buf.toString('base64'),maj]);
    parrainPhotos.set(id,{mime:p.mime,buf:p.buf,maj});
}
(async()=>{
    await databaseReady;
    await pool.query('CREATE TABLE IF NOT EXISTS parrain_photos(id TEXT PRIMARY KEY, mime TEXT NOT NULL, data TEXT NOT NULL, maj BIGINT NOT NULL)');
    const r=await pool.query('SELECT id,mime,data,maj FROM parrain_photos');
    r.rows.forEach(x=>parrainPhotos.set(x.id,{mime:x.mime,buf:Buffer.from(x.data,'base64'),maj:Number(x.maj)}));
})().catch(e=>console.error('Photos parrainage:',e.message));
app.get('/api/parrain/:id/photo',(req,res)=>{
    const p=parrainPhotos.get(req.params.id);
    if(!p)return res.status(404).end();
    res.set({'Content-Type':p.mime,'Cache-Control':'public, max-age=3600','ETag':'"'+p.maj+'"','X-Content-Type-Options':'nosniff'});
    if(req.headers['if-none-match']==='"'+p.maj+'"')return res.status(304).end();
    res.end(p.buf);
});
app.post('/api/parrain/:id/photo',async (req,res)=>{
    const o=joueurDe(req.body.token), t=parrains.find(x=>x.tournamentId===req.params.id);
    if(!o)return res.status(401).json({error:'Utilisateur non reconnu'});
    if(!t||String(t.organisateur.id)!==String(o.id))return res.status(403).json({error:'Seul le parrain du tournoi peut changer la photo.'});
    const p=lirePhoto(req.body.photo);
    if(!p)return res.status(400).json({error:'Photo invalide ou trop lourde (400 Ko maximum).'});
    try{ await sauverPhotoParrain(t.tournamentId,p); res.json({success:true,message:'Photo enregistrée.',photo:parrainPhotos.get(t.tournamentId).maj}); }
    catch(e){ console.error('Photo parrainage:',e.message); res.status(500).json({error:'Erreur serveur'}); }
});
app.get('/api/parrain',(req,res)=>{
    res.json({success:true,cout:PARRAIN_COUT,tournois:parrains.filter(t=>t.status==='registration'||t.status==='running').map(t=>({
        id:t.tournamentId,nom:t.nom,fee:t.fee,games:t.games,debut:t.debut,fin:t.fin,lancement:t.lancement,status:t.status,inscrits:t.players.length,
        bloques:String(t.organisateur.id)===idDuToken(req.query.token)?t.players.reduce((n,p)=>n+p.paid,0):null,
        moi:String(t.organisateur.id)===idDuToken(req.query.token),
        photo:(parrainPhotos.get(t.tournamentId)||{}).maj||0
    }))});
});
app.post('/api/parrain',async (req,res)=>{
    const {token,debut,fin,lancement}=req.body, nom=String(req.body.nom||'').trim().slice(0,40), fee=Number(req.body.fee);
    const games=[].concat(req.body.games||[]).filter(g=>['dame','echecs','morpion','puissance4','billard'].includes(g));
    const o=joueurDe(token);
    if(!o)return res.status(401).json({error:'Utilisateur non reconnu'});
    const part=await pool.query("SELECT 1 FROM partners WHERE user_id=$1 AND status='active'",[String(o.id)]).catch(()=>null);
    if(!part||!part.rowCount)return res.status(403).json({error:'Seul un compte partenaire peut parrainer un tournoi.'});
    if(!nom||!games.length||!Number.isInteger(fee)||fee<1)return res.status(400).json({error:'Nom, jeux et montant obligatoires.'});
    if(![debut,fin,lancement].every(d=>/^\d{4}-\d{2}-\d{2}$/.test(d))||fin<debut||lancement<=fin||minuit(lancement)<=new Date())
        return res.status(400).json({error:'Dates invalides : le lancement doit suivre la fin des inscriptions.'});
    let photo=null;
    if(req.body.photo){ photo=lirePhoto(req.body.photo); if(!photo)return res.status(400).json({error:'Photo invalide ou trop lourde (400 Ko maximum).'}); }
    if(joinEnCours.has(String(o.id)))return res.status(429).json({error:'Opération en cours.'});
    joinEnCours.add(String(o.id));
    try{
        const w=await getWallet(o.phone);
        if(!w||Number(w.points)<60000)return res.status(402).json({error:'Il faut au moins 60 000 pts pour lancer un tournoi (50 000 sont retirés).'});
        await spendPoints(o.phone,PARRAIN_COUT,`Organisation du tournoi ${nom}`);
        const t={parrain:true,tournamentId:crypto.randomUUID(),nom,fee,games,debut,fin,lancement,organisateur:{id:o.id,phone:o.phone},
            players:[],matches:[],status:'registration',currentRound:0,winner:null};
        parrains.push(t); await sauverParrain(t); if(photo){ try{ await sauverPhotoParrain(t.tournamentId,photo); }catch(e){ console.error('Photo parrainage:',e.message); } } await emitWalletUpdate(o.phone);
        gainGO('parrainage',PARRAIN_COUT,'parrain:'+t.tournamentId);
        res.json({success:true,message:`Tournoi « ${nom} » lancé.`});
    }catch(e){ res.status(400).json({error:e.message}); }finally{ joinEnCours.delete(String(o.id)); }
});
app.post('/api/parrain/:id/join',async (req,res)=>{
    const p=joueurDe(req.body.token), t=parrains.find(x=>x.tournamentId===req.params.id);
    if(!p)return res.status(401).json({error:'Utilisateur non reconnu'});
    if(!t||t.status!=='registration'||Date.now()<minuit(t.debut)||Date.now()>minuit(t.fin,23,59))return res.status(403).json({error:'Inscriptions fermées.'});
    const games=[].concat(req.body.games||[]).filter(g=>t.games.includes(g));
    const deja=t.players.find(x=>String(x.id)===String(p.id));
    const nouveaux=games.filter(g=>!(deja?.games||[]).includes(g));
    if(!nouveaux.length)return res.status(400).json({error:deja?'Déjà inscrit':'Choisissez un jeu.'});
    if(!deja&&t.players.length>=TOURNAMENT_MAX_PLAYERS)return res.status(409).json({error:'Tournoi complet.'});
    if(joinEnCours.has(String(p.id)))return res.status(429).json({error:'Inscription déjà en cours.'});
    joinEnCours.add(String(p.id));
    try{
        const cout=t.fee*nouveaux.length, w=await getWallet(p.phone);
        if(!w||Number(w.points)<cout)return res.status(402).json({error:'Points insuffisants.'});
        await spendPoints(p.phone,cout,`Inscription au tournoi ${t.nom}`);
        if(deja){ deja.games.push(...nouveaux); deja.paid+=cout; }
        else t.players.push({id:p.id,name:p.name,firstname:p.firstname,phone:p.phone,accessCode:generateAccessCode(p.phone),games:nouveaux,paid:cout,wins:0,losses:0,byes:0,eliminated:false,status:'registered'});
        await sauverParrain(t); await emitWalletUpdate(p.phone);
        /* le parrain est prévenu à chaque nouvelle inscription */
        try{
            const org=fullGamePlayers.find(x=>String(x.id)===String(t.organisateur.id));
            const qui=`${p.firstname||''} ${p.name||''}`.trim()||'Un joueur';
            const texte=deja
                ?`🔔 ${qui} a ajouté un jeu au tournoi « ${t.nom} ». ${t.players.length} inscrit${t.players.length>1?'s':''} déjà.`
                :`🔔 Nouvelle inscription : ${qui} (${t.nom}). ${t.players.length} inscrit${t.players.length>1?'s':''} déjà.`;
            io.to('u:'+String(t.organisateur.id)).emit('tournoi:notice',{text:texte,tag:'inscription'});
            if(notifierPush&&t.organisateur.phone) fileNotif.push(()=>notifierPush.notifierJoueur(t.organisateur.phone,{title:'🏆 '+t.nom,body:texte,url:'/tableau.html',tag:'inscr-'+t.tournamentId+'-'+t.players.length}).catch(()=>{}));
        }catch(e){ console.error('Notif parrain:',e.message); }
        res.json({success:true,message:'Inscription réussie.'});
    }catch(e){ res.status(400).json({error:e.message}); }finally{ joinEnCours.delete(String(p.id)); }
});
/* Lancement à la date choisie (00h) */
setInterval(()=>parrains.forEach(t=>{
    if(t.status!=='registration'||Date.now()<minuit(t.lancement))return;
    avec(t,()=>{
        if(t.players.length<2){ t.players.forEach(p=>addPoints(p.phone,p.paid,`Remboursement : tournoi ${t.nom} annulé`).catch(console.error)); t.status='closed'; avertirParrain(`❌ Tournoi « ${t.nom} » annulé : moins de 2 inscrits, les joueurs sont remboursés.`,'annule'); }
        else{ avertirParrain(`🚀 Tournoi « ${t.nom} » lancé avec ${t.players.length} inscrits.`,'lance'); t.roundScheduledAt=new Date(Math.max(Date.now()+5*60000,minuit(t.lancement,TOURNAMENT_FIRST_ROUND_HOUR,TOURNAMENT_FIRST_ROUND_MINUTE))).toISOString(); startTournamentNow(); }
    });
    sauverParrain(t);
}),10000);

/*========================================================LANCEMENT TOURNOI LUNDI========================================================*/
schedule.scheduleJob({hour:0,minute:0,dayOfWeek:1,tz:TOURNAMENT_TIMEZONE},()=>{
    if(tournament.players.length<2){
        /* Annulé : on rembourse les inscrits (un seul joueur ne peut pas jouer seul) */
        tournament.players.forEach(p=>{ if(p.phone&&!p.refunded){ p.refunded=true; addPoints(p.phone,Number(p.paid||TOURNAMENT_COST),'Remboursement : tournoi annulé (moins de 2 joueurs)').then(()=>emitWalletUpdate(p.phone)).catch(console.error); } });
        tournament.status='closed';persistTournament();io.emit('dashboardUpdate');console.log('Tournoi annulé : moins de 2 joueurs (remboursés)');return;}
    startTournamentNow(); console.log('🏆 Tournoi lancé automatiquement le lundi.');
});
/*========================================================PARIS========================================================*/
app.post( '/api/player/paris', (req, res) => {
    const {
        token
    } = req.body;
    if (!token) {
        return res.status(400).json({
            success: false, error: 'Token joueur manquant'
        });
    } const player = findPlayerByToken(token);
    if (!player) {
        return res.status(404).json({
            success: false, error: 'Joueur introuvable'
        });
    } res.json({
        success: true, player: {
            id: player.id, firstname: player.firstname, name: player.name, phone: player.phone
        }
    });
});
/*========================================================CONNEXION DEPUIS L'ANCIEN JEU (PARIS)========================================================*/
app.post( '/api/player/from-old-game', (req, res) => {
    const {
        token
    } = req.body;
    if (!token) {
        return res.status(400).json({
            success: false, error: 'Token joueur manquant'
        });
    } const player = findPlayerByToken(token);
    if (!player) {
        return res.status(404).json({
            success: false, error: 'Joueur introuvable'
        });
    } res.json({
        success: true, player: {
            id: token, firstname: player.firstname, name: player.name, phone: player.phone
        }
    });
});
app.get('/api/paris/player/search', requireAdmin, async (req, res) => {
    try {
        const wanted = normalizePhoneAdmin(req.query.phone);
        if (!wanted) {
            return res.status(400).json({
                success: false, error: 'Numéro manquant'
            });
        }
        let wallet = await getWallet(wanted);
        let player = fullGamePlayers.find( p => normalizePhone(p.phone) === wanted );
        /* numéro tapé sans indicatif (0891041916) ou autrement écrit : on compare les chiffres de fin de numéro */
        if (!wallet && !player) {
            const nat = wanted.replace(/\D/g, '').replace(/^0+/, '');
            if (nat.length >= 8) {
                const r = await pool.query(`SELECT phone FROM player_wallets WHERE regexp_replace(phone, '\\D', '', 'g') LIKE '%' || $1`, [nat]);
                const phones = new Set(r.rows.map(x => x.phone));
                fullGamePlayers.forEach(p => { if (String(p.phone || '').replace(/\D/g, '').endsWith(nat)) phones.add(normalizePhone(p.phone)); });
                if (phones.size > 1) return res.status(409).json({ success: false, error: 'Plusieurs joueurs ont ce numéro : ajoute l’indicatif (ex : +243...)' });
                if (phones.size === 1) {
                    const found = Array.from(phones)[0];
                    wallet = await getWallet(found);
                    player = fullGamePlayers.find( p => normalizePhone(p.phone) === found );
                }
            }
        }
        if (!wallet && !player) {
            return res.status(404).json({
                success: false, error: 'Joueur introuvable'
            });
        }
        const phone = wallet?.phone || normalizePhone(player?.phone) || wanted;
        res.json({
            success: true, player: {
                id: player?.id || wallet?.player_id || null, firstname: player?.firstname || wallet?.firstname || '', name: player?.name || wallet?.name || '', phone, points: Number(wallet?.points || 0), totalWins: Number(wallet?.total_won || 0), totalPaid: Number(wallet?.total_paid || 0), games: player?.games?.length || 0
            }
        });
    } catch (err) {
        console.error('Recherche PARIS:', err);
        res.status(500).json({
            success: false, error: 'Erreur serveur'
        });
    }
});
/* Photo de profil d'un joueur pour le tableau du dashboard (admin seulement) */
app.get('/api/paris/avatar', requireAdmin, async (req, res) => {
    try {
        const r = await pool.query(`SELECT image FROM player_avatars WHERE phone=$1`, [normalizePhone(req.query.phone)]);
        const mm = r.rows[0] && /^data:(image\/[a-z]+);base64,(.+)$/.exec(r.rows[0].image);
        if (!mm) return res.status(404).end();
        res.set('Content-Type', mm[1]); res.set('Cache-Control', 'private, max-age=300');
        res.send(Buffer.from(mm[2], 'base64'));
    } catch (e) { res.status(404).end(); }
});
/*========================================================CLASSEMENT DES JOUEURS PAR INDICATIF PAYS========================================================
   Les joueurs sont regroupés par pays (+243, +242...). Les pays qui ont le plus de joueurs passent en premier
   (à égalité : RD Congo d'abord, puis par indicatif), et dans chaque pays les numéros sont triés. */
function classerParIndicatif(players) {
    const groupes = new Map();
    players.forEach(p => {
        const d = String(p.phone || '').replace(/\D/g, '');
        const pays = d ? PhoneRules.detecter(d) : null;
        const code = pays ? pays.c : '';
        p.countryCode = code ? '+' + code : '';
        p.country = pays ? pays.n : 'Indicatif inconnu';
        p.flag = pays ? pays.f : '🌐';
        p._national = code ? d.slice(code.length) : d;
        if (!groupes.has(code)) groupes.set(code, []);
        groupes.get(code).push(p);
    });
    const ordre = Array.from(groupes.keys()).sort((a, b) => {
        if (!a !== !b) return a ? -1 : 1; /* "inconnu" toujours à la fin */
        const diff = groupes.get(b).length - groupes.get(a).length;
        if (diff) return diff;
        if (a === '243' || b === '243') return a === '243' ? -1 : 1;
        return Number(a) - Number(b);
    });
    const out = [];
    ordre.forEach(code => {
        groupes.get(code).sort((x, y) => x._national.localeCompare(y._national, 'en', { numeric: true })).forEach(p => { delete p._national; out.push(p); });
    });
    return out;
}
/* Numéro saisi par l'admin : accepte +243891041916, 243891041916, 00243891041916 (ajoute le + quand l'indicatif est reconnu) */
function normalizePhoneAdmin(input) {
    let n = normalizePhone(input);
    if (!n) return '';
    if (n.startsWith('00')) n = '+' + n.slice(2);
    if (!n.startsWith('+') && /^\d+$/.test(n) && PhoneRules.verifierComplet('+' + n).ok) n = '+' + n;
    return n;
}
/*========================================================ADMIN : RETIRER UN JOUEUR DU SITE========================================================
   Dashboard : écrire  x-  devant le numéro (ex : x-+243891041916) puis rechercher.
   Le compte est supprimé (il ne peut plus se connecter), le joueur disparaît du tableau et son numéro redevient libre.
   Une ligne de trace (nom, numéro, points au moment du retrait) est gardée dans removed_players. */
const removedPlayersReady = databaseReady.then(() => pool.query(`CREATE TABLE IF NOT EXISTS removed_players (
    id BIGSERIAL PRIMARY KEY, phone VARCHAR(30), player_id TEXT, email VARCHAR(255), firstname VARCHAR(100), name VARCHAR(100),
    points BIGINT, total_won BIGINT, total_paid BIGINT, removed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`)).catch(e => console.error('removed_players:', e.message));
app.post('/api/admin/player/delete', requireAdmin, async (req, res) => {
    const client = await pool.connect();
    try {
        await databaseReady; await removedPlayersReady;
        const phone = normalizePhoneAdmin(req.body.phone);
        const d = phone.replace(/\D/g, '');
        if (d.length < 8) return res.status(400).json({ success: false, error: 'Numéro invalide' });
        const check = PhoneRules.verifierComplet(phone.startsWith('+') ? phone : '+' + d);
        const set = new Set([d, d.replace(/^0+/, ''), '0' + d.replace(/^0+/, '')]);
        if (check.ok) phoneVariants(check.phone).forEach(v => set.add(v));
        check.phone = check.ok ? check.phone : phone;
        const variantes = Array.from(set);
        await client.query('BEGIN');
        const users = (await client.query(`SELECT id,email,firstname,name FROM users WHERE regexp_replace(COALESCE(phone,''), '\\D', '', 'g') = ANY($1::text[]) FOR UPDATE`, [variantes])).rows;
        const wallets = (await client.query(`SELECT * FROM player_wallets WHERE regexp_replace(COALESCE(phone,''), '\\D', '', 'g') = ANY($1::text[]) FOR UPDATE`, [variantes])).rows;
        if (!users.length && !wallets.length) { await client.query('ROLLBACK'); return res.status(404).json({ success: false, error: 'Joueur introuvable' }); }
        const w = wallets[0] || {}, u = users[0] || {};
        await client.query(`INSERT INTO removed_players (phone,player_id,email,firstname,name,points,total_won,total_paid) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [check.phone, u.id || w.player_id || null, u.email || null, u.firstname || w.firstname || '', u.name || w.name || '', Number(w.points || 0), Number(w.total_won || 0), Number(w.total_paid || 0)]);
        if (users.length) await client.query('DELETE FROM users WHERE id = ANY($1::text[])', [users.map(x => x.id)]);
        if (wallets.length) await client.query('DELETE FROM player_wallets WHERE phone = ANY($1::text[])', [wallets.map(x => x.phone)]);
        await client.query('COMMIT');
        await pool.query('DELETE FROM player_avatars WHERE phone = ANY($1::text[])', [wallets.map(x => x.phone).concat([check.phone])]).catch(() => {});
        /* mémoire du serveur : le joueur ne peut plus rien faire avec son ancien jeton */
        const ids = new Set(users.map(x => String(x.id)).concat(wallets.map(x => String(x.player_id || ''))));
        fullGamePlayers = fullGamePlayers.filter(p => !ids.has(String(p.id)) && !variantes.includes(String(p.phone || '').replace(/\D/g, '')));
        users.forEach(x => accounts.delete(x.email));
        for (const [sid, on] of onlineUsers) { if (ids.has(String(on.id))) onlineUsers.delete(sid); }
        io.emit('dashboardUpdate');
        res.json({ success: true, removed: { phone: check.phone, firstname: u.firstname || w.firstname || '', name: u.name || w.name || '' } });
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Suppression joueur:', e);
        res.status(500).json({ success: false, error: 'Suppression impossible' });
    } finally { client.release(); }
});
/* Mot de passe : choisi par le joueur lui-même, valable à chaque connexion. L'admin peut le VOIR dans le dashboard
   mais ne peut PAS le modifier (le joueur le change seul avec « Mot de passe oublié »). */
app.get('/api/admin/gameonline-gains', requireAdmin, async (req, res) => {
    try {
        await gainsPret;
        const moisDe = d => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TOURNAMENT_TIMEZONE, year: 'numeric', month: '2-digit' }).formatToParts(d).map(x => [x.type, x.value])); return `${p.year}-${p.month}`; };
        const courant = moisDe(new Date());
        const mois = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.mois || '')) ? String(req.query.mois) : courant;
        const MOIS = `to_char(created_at AT TIME ZONE '${TOURNAMENT_TIMEZONE}', 'YYYY-MM')`;
        const cat = await pool.query(`SELECT categorie, COALESCE(SUM(points),0) AS total FROM gameonline_gains WHERE ${MOIS} = $1 GROUP BY categorie`, [mois]);
        const categories = { abonnement: 0, terrain: 0, commission: 0, perdu: 0, parrainage: 0 };
        cat.rows.forEach(r => { if (r.categorie in categories) categories[r.categorie] = Number(r.total); });
        const total = Object.values(categories).reduce((a, b) => a + b, 0);
        const liste = await pool.query(`SELECT categorie, points, created_at FROM gameonline_gains WHERE ${MOIS} = $1 ORDER BY id DESC LIMIT 40`, [mois]);
        const passes = await pool.query(`SELECT ${MOIS} AS mois, SUM(points) AS total FROM gameonline_gains GROUP BY 1 ORDER BY 1 DESC LIMIT 7`);
        res.json({ success: true, mois, courant, categories, total,
            liste: liste.rows.map(r => ({ categorie: r.categorie, points: Number(r.points), at: r.created_at })),
            historique: passes.rows.filter(r => r.mois !== courant).slice(0, 6).map(r => ({ mois: r.mois, total: Number(r.total) })) });
    } catch (err) {
        console.error('Gains GameOnline :', err.message);
        res.status(500).json({ success: false, error: 'Erreur gains GameOnline' });
    }
});
app.get('/api/paris/dashboard', requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(` SELECT phone, player_id, firstname, name, points, total_added, total_spent, total_won, total_paid FROM player_wallets ORDER BY updated_at DESC `);
        const avatars = new Map();
        try { (await pool.query('SELECT phone, updated_at FROM player_avatars')).rows.forEach(a => avatars.set(a.phone, new Date(a.updated_at).getTime() || 1)); } catch (e) { /* table pas encore prête */ }
        const mdpDates = new Map();
        try { (await pool.query('SELECT id, COALESCE(updated_at, created_at) AS t FROM users')).rows.forEach(u => mdpDates.set(String(u.id), new Date(u.t).getTime() || 0)); } catch (e) { /* colonne absente : pas de date */ }
        const mdpVisibles = new Map();
        try { (await pool.query('SELECT id, password_enc FROM users WHERE password_enc IS NOT NULL')).rows.forEach(u => mdpVisibles.set(String(u.id), decryptPwd(u.password_enc))); } catch (e) { /* colonne pas encore prête */ }
        const players = classerParIndicatif(result.rows.map(row => {
            const player = fullGamePlayers.find( p => String(p.id) === String(row.player_id) );
            return {
                password: mdpVisibles.get(String(row.player_id)) || '',
                passwordSet: mdpDates.has(String(row.player_id)), passwordAt: mdpDates.get(String(row.player_id)) || 0,
                id: row.player_id, firstname: row.firstname, name: row.name, phone: row.phone, points: Number(row.points), totalCredits: Number(row.total_added), totalWins: Number(row.total_won), totalPaid: Number(row.total_paid), unpaidWins: Number(row.total_won), games: player?.games?.length || 0, avatarAt: avatars.get(row.phone) || 0
            };
        }));
        const stats = players.reduce( (acc, player) => {
            acc.players++;
            acc.totalCredits += player.totalCredits;
            acc.playersBalance += player.points;
            acc.totalWins += player.totalWins;
            acc.totalPaid += player.totalPaid;
            return acc;
        }, {
            players: 0, totalCredits: 0, playersBalance: 0, totalWins: 0, totalPaid: 0
        } );
        const historyResult = await pool.query(` SELECT pt.phone, pt.type, pt.points, pt.reason, pt.created_at, pw.firstname, pw.name FROM point_transactions pt LEFT JOIN player_wallets pw ON pw.phone = pt.phone ORDER BY pt.created_at DESC LIMIT 20 `);
        const history = historyResult.rows.map(row => ({
            player: `${row.firstname || ''} ${row.name || ''}`.trim(), action: row.reason || row.type, amount: Number(row.points), time: timeAgo(new Date(row.created_at).getTime())
        }));
        let withdrawals = [];
        try {
            const w = await pool.query(`SELECT wr.id, wr.phone, wr.points, wr.created_at, pw.firstname, pw.name
                FROM withdraw_requests wr LEFT JOIN player_wallets pw ON pw.phone = wr.phone
                WHERE wr.status = 'pending' ORDER BY wr.created_at ASC`);
            withdrawals = w.rows.map(r => ({ id: r.id, phone: r.phone, points: Number(r.points), player: `${r.firstname || ''} ${r.name || ''}`.trim(), createdAt: r.created_at }));
        } catch (e) { /* table pas encore prête */ }
        res.json({ success: true, stats, players, history, withdrawals });
    } catch (err) {
        console.error('Dashboard PARIS:', err);
        res.status(500).json({
            success: false, error: 'Erreur dashboard'
        });
    }
});
app.post('/api/paris/points/add', requireAdmin, async (req, res) => {
    try {
        const {
            playerId, phone, points
        } = req.body;
        const cleaned = normalizePhone(phone);
        if (!cleaned) {
            return res.status(400).json({
                success: false, error: 'Numéro invalide'
            });
        } const player = fullGamePlayers.find( p => String(p.id) === String(playerId) || normalizePhone(p.phone) === cleaned );
        if (!player) {
            return res.status(404).json({
                success: false, error: 'Joueur introuvable'
            });
        } await ensureWallet(player);
        const wallet = await addPoints( cleaned, points, 'Paiement reçu - Orange Money' );
        await emitWalletUpdate(cleaned);
        res.json({
            success: true, player: {
                id: player.id, firstname: player.firstname, name: player.name, phone: cleaned, points: Number(wallet.points), totalWins: Number(wallet.total_won), totalPaid: Number(wallet.total_paid)
            }
        });
    } catch (err) {
        console.error('Ajout points PARIS:', err);
        res.status(400).json({
            success: false, error: err.message
        });
    }
});
app.post('/api/paris/pay', requireAdmin, async (req, res) => {
    try {
        const {
            playerId
        } = req.body;
        const player = fullGamePlayers.find( p => String(p.id) === String(playerId) );
        if (!player || !player.phone) {
            return res.status(404).json({
                success: false, error: 'Joueur introuvable'
            });
        } const wallet = await getWallet(player.phone);
        if (!wallet) {
            return res.status(404).json({
                success: false, error: 'Portefeuille introuvable'
            });
        } const unpaid = Number(wallet.total_won);
        if (unpaid <= 0) {
            return res.status(400).json({
                success: false, error: 'Aucun gain à payer'
            });
        } const updated = await markPointsPaid( player.phone, unpaid, 'Paiement du gain au joueur' );
        await emitWalletUpdate(player.phone);
        res.json({
            success: true, message: 'Gain marqué comme payé', player: {
                id: player.id, firstname: player.firstname, name: player.name, phone: player.phone
            }, wallet: {
                points: Number(updated.points), totalWon: Number(updated.total_won), totalPaid: Number(updated.total_paid)
            }
        });
    } catch (err) {
        console.error('Paiement PARIS:', err);
        res.status(400).json({
            success: false, error: err.message
        });
    }
});
/*========================================================MISES DES JEUX PARIS (course, dames, echecs, morpion, puissance4, aviator, loterie)========================================================*/
const activeBets = new Map();
const betsPrets = databaseReady.then(async () => {
    await pool.query('CREATE TABLE IF NOT EXISTS paris_en_cours (id TEXT PRIMARY KEY, data JSONB NOT NULL)');
    for (const r of (await pool.query('SELECT id, data FROM paris_en_cours')).rows) activeBets.set(r.id, r.data);
}).catch(e => console.error('paris_en_cours:', e.message));
function genererBetId() {
    return 'bet_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}
/*========================================================
RÈGLES DES PARIS — décidées UNIQUEMENT par le serveur.
Le navigateur ne peut plus choisir le résultat ni le multiplicateur.
Pour changer une règle, modifie seulement cette section.
========================================================*/
const PARI_JEUX = ['loterie', 'cheval', 'voiture'];
const PARI_REGLES = {
    cheval: { choix: ['cheval1', 'cheval2', 'cheval3', 'cheval4'], multiplicateur: 3.6 },
    voiture: { choix: ['voiture1', 'voiture2', 'voiture3', 'voiture4'], multiplicateur: 3.6 },
    /* Multiplicateur selon le NOMBRE DE BOULES JOUÉES puis le nombre de boules trouvées (rendement joueur ~85-89 % pour chaque choix) */
    loterie: { multiplicateurs: {
        1: { 1: 7 },
        2: { 1: 1, 2: 51 },
        3: { 1: 1, 2: 8, 3: 300 },
        4: { 1: 1, 2: 5, 3: 40, 4: 600 },
        5: { 1: 1, 2: 3, 3: 14, 4: 120, 5: 1000 }
    } },
};
const LOTERIE_BOULES = 40; /* la loterie se joue de 1 à 40 */
function tirerLoterie() {
    const numeros = [];
    while (numeros.length < 5) {
        const n = crypto.randomInt(1, LOTERIE_BOULES + 1);
        if (!numeros.includes(n)) numeros.push(n);
    }
    return numeros.sort((a, b) => a - b);
}
/* Nettoyage des mises jamais réglées (page fermée) : après 2 heures */
setInterval(() => {
    const limite = Date.now() - 2 * 60 * 60 * 1000;
    for (const [id, bet] of activeBets) {
        if (bet.createdAt < limite) { activeBets.delete(id); pool.query('DELETE FROM paris_en_cours WHERE id=$1', [id]).catch(() => {}); }
    }
}, 10 * 60 * 1000);
app.post('/api/paris/mise', async (req, res) => {
    try {
        const { token, jeu, mise, choix, boules } = req.body;
        const player = findPlayerByToken(token);
        if (!player) {
            return res.status(404).json({
                success: false, error: 'Joueur introuvable'
            });
        }
        const jeuNom = String(jeu || '').toLowerCase();
        if (!PARI_JEUX.includes(jeuNom)) {
            return res.status(400).json({
                success: false, error: 'Jeu de pari non reconnu'
            });
        }
        const montant = Math.floor(Number(mise));
        if (!Number.isFinite(montant) || montant <= 0) {
            return res.status(400).json({
                success: false, error: 'Mise invalide'
            });
        }
        /* Préparer le pari AVANT de retirer les points */
        const bet = {
            phone: player.phone, jeu: jeuNom, mise: montant, resolved: false, createdAt: Date.now()
        };
        const extra = {};
        if (jeuNom === 'cheval' || jeuNom === 'voiture') {
            const regle = PARI_REGLES[jeuNom];
            if (!regle.choix.includes(String(choix))) {
                return res.status(400).json({
                    success: false, error: 'Choix invalide'
                });
            }
            bet.choix = String(choix);
            bet.gagnant = regle.choix[crypto.randomInt(0, regle.choix.length)];
            extra.gagnant = bet.gagnant;
        } else if (jeuNom === 'loterie') {
            const choisies = Array.isArray(boules) ? boules.map(Number) : [];
            const valides = choisies.length >= 1 && choisies.length <= 5
                && choisies.every(n => Number.isInteger(n) && n >= 1 && n <= LOTERIE_BOULES)
                && new Set(choisies).size === choisies.length;
            if (!valides) {
                return res.status(400).json({
                    success: false, error: `Choisissez entre 1 et 5 boules différentes (1 à ${LOTERIE_BOULES})`
                });
            }
            bet.boules = choisies;
            bet.tirage = tirerLoterie();
            extra.tirage = bet.tirage;
        }
        await ensureWallet(player);
        const wallet = await spendPoints( player.phone, montant, `Mise ${jeuNom}` );
        const betId = genererBetId();
        activeBets.set(betId, bet);
        await pool.query('INSERT INTO paris_en_cours VALUES ($1,$2)', [betId, JSON.stringify(bet)]);
        await emitWalletUpdate(player.phone);
        res.json({
            success: true, betId, ...extra, wallet: {
                points: Number(wallet.points)
            }
        });
    } catch (err) {
        res.status(400).json({
            success: false, error: err.message
        });
    }
});
app.post('/api/paris/resoudre', async (req, res) => {
    try {
        const { token, betId, gagne, multiplicateur } = req.body;
        const player = findPlayerByToken(token);
        if (!player) {
            return res.status(404).json({
                success: false, error: 'Joueur introuvable'
            });
        }
        const bet = activeBets.get(betId);
        if (!bet || bet.phone !== player.phone) {
            return res.status(404).json({
                success: false, error: 'Mise introuvable'
            });
        }
        if (bet.resolved) {
            return res.status(409).json({
                success: false, error: 'Cette mise a déjà été réglée'
            });
        }
        /* Le SERVEUR calcule le gain. gagne / multiplicateur du navigateur ne servent plus
           (sauf le retrait Aviator, qui est vérifié ci-dessous). */
        let gain = 0;
        let resultat = {};
        if (bet.jeu === 'cheval' || bet.jeu === 'voiture') {
            const gagneServeur = bet.choix === bet.gagnant;
            if (gagneServeur) gain = Math.floor(bet.mise * PARI_REGLES[bet.jeu].multiplicateur);
            resultat = { gagne: gagneServeur, gagnant: bet.gagnant };
        } else if (bet.jeu === 'loterie') {
            const trouvees = bet.boules.filter(n => bet.tirage.includes(n)).length;
            const mult = (PARI_REGLES.loterie.multiplicateurs[bet.boules.length] || {})[trouvees] || 0;
            gain = Math.floor(bet.mise * mult);
            resultat = { gagne: trouvees >= 1, matches: trouvees, tirage: bet.tirage };
        }
        bet.resolved = true;
        if (!(gain > 0)) gainGO('perdu', bet.mise, 'resoudre:' + betId);
        let wallet = await getWallet(player.phone);
        if (gain > 0) {
            wallet = await giveWinningPoints( player.phone, gain, `Gain ${bet.jeu}` );
        }
        await emitWalletUpdate(player.phone);
        activeBets.delete(betId);
        await pool.query('DELETE FROM paris_en_cours WHERE id=$1', [betId]);
        res.json({
            success: true, gain, ...resultat, wallet: {
                points: Number(wallet.points)
            }
        });
    } catch (err) {
        res.status(400).json({
            success: false, error: err.message
        });
    }
});
/*========================================================COURSES PARIS========================================================*/
const races = new Map();
const RACE_CONFIG = {
    voiture: {
        cost: 100, reward: 500, duration: 15000
    }, cheval: {
        cost: 100, reward: 500, duration: 15000
    }
};
function generateRaceId(type) {
    return `${type}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
}function createRace(type) {
    const config = RACE_CONFIG[type];
    if (!config) {
        throw new Error('Type de course invalide');
    } const race = {
        id: generateRaceId(type), type, status: 'waiting', players: [], winner: null, createdAt: Date.now(), startedAt: null, finishedAt: null
    };
    races.set(race.id, race);
    return race;
}function getRace(raceId) {
    return races.get(String(raceId)) || null;
}function addRacePlayer(race, player) {
    if (!race) {
        throw new Error('Course introuvable');
    } if (race.status !== 'waiting') {
        throw new Error('La course a déjà commencé');
    } const alreadyJoined = race.players.find( p => String(p.id) === String(player.id) );
    if (alreadyJoined) {
        return alreadyJoined;
    } const racePlayer = {
        id: player.id, firstname: player.firstname, name: player.name, phone: player.phone, position: 0, joinedAt: Date.now()
    };
    race.players.push(racePlayer);
    return racePlayer;
}function startRace(race) {
    if (!race) {
        throw new Error('Course introuvable');
    } if (race.status !== 'waiting') {
        return;
    } if (race.players.length < 2) {
        throw new Error( 'Il faut au moins 2 joueurs pour commencer la course' );
    } race.status = 'running';
    race.startedAt = Date.now();
    io.emit('raceStarted', {
        raceId: race.id, type: race.type, players: race.players
    });
    setTimeout(() => {
        finishRace(race.id);
    }, RACE_CONFIG[race.type].duration);
}async function finishRace(raceId) {
    const race = getRace(raceId);
    if (!race || race.status !== 'running') {
        return;
    } if (!race.players.length) {
        return;
    } const randomIndex = Math.floor( Math.random() * race.players.length );
    const winner = race.players[randomIndex];
    race.winner = winner.id;
    race.status = 'finished';
    race.finishedAt = Date.now();
    const reward = RACE_CONFIG[race.type].reward;
    try {
        if (winner.phone && !String(winner.id).startsWith('AI_')) {
            await giveWinningPoints( winner.phone, reward, `Gain course ${race.type}` );
            await emitWalletUpdate(winner.phone);
        } io.emit('raceFinished', {
            raceId: race.id, type: race.type, winner: {
                id: winner.id, firstname: winner.firstname, name: winner.name
            }, reward
        });
        io.emit('dashboardUpdate');
    } catch (err) {
        console.error( 'Erreur paiement course:', err );
    }
}
/*========================================================API COURSES========================================================*/
app.post('/api/paris/race/create', async (req, res) => {
    try {
        const {
            type
        } = req.body;
        if (!RACE_CONFIG[type]) {
            return res.status(400).json({
                success: false, error: 'Type de course invalide'
            });
        } const race = createRace(type);
        res.json({
            success: true, race
        });
    } catch (err) {
        console.error('Création course:', err);
        res.status(500).json({
            success: false, error: err.message
        });
    }
});
app.post('/api/paris/race/join', async (req, res) => {
    try {
        const {
            raceId, token
        } = req.body;
        const race = getRace(raceId);
        if (!race) {
            return res.status(404).json({
                success: false, error: 'Course introuvable'
            });
        } const player = findPlayerByToken(token);
        if (!player) {
            return res.status(401).json({
                success: false, error: 'Joueur non reconnu'
            });
        } if (!player.phone) {
            return res.status(400).json({
                success: false, error: 'Numéro de téléphone manquant'
            });
        } const existingPlayer = race.players.find( p => String(p.id) === String(player.id) );
        if (existingPlayer) {
            return res.json({
                success: true, message: 'Déjà inscrit à cette course', race
            });
        } const cost = RACE_CONFIG[race.type].cost;
        const wallet = await getWallet(player.phone);
        if ( !wallet || Number(wallet.points) < cost ) {
            return res.status(402).json({
                success: false, error: 'Points insuffisants', required: cost, points: Number( wallet?.points || 0 )
            });
        } await spendPoints( player.phone, cost, `Participation course ${race.type}` );
        const racePlayer = addRacePlayer( race, player );
        await emitWalletUpdate( player.phone );
        io.emit('racePlayerJoined', {
            raceId: race.id, player: racePlayer, players: race.players
        });
        res.json({
            success: true, race, remainingPoints: Number( (await getWallet( player.phone )).points )
        });
    } catch (err) {
        console.error( 'Inscription course:', err );
        res.status(400).json({
            success: false, error: err.message
        });
    }
});
app.get('/api/paris/race/:raceId', (req, res) => {
    const race = getRace(req.params.raceId);
    if (!race) {
        return res.status(404).json({
            success: false, error: 'Course introuvable'
        });
    } res.json({
        success: true, race
    });
});
app.post( '/api/paris/race/:raceId/start', requireAdmin, (req, res) => {
    try {
        const race = getRace(req.params.raceId);
        if (!race) {
            return res.status(404).json({
                success: false, error: 'Course introuvable'
            });
        } startRace(race);
        res.json({
            success: true, race
        });
    } catch (err) {
        console.error( 'Démarrage course:', err );
        res.status(400).json({
            success: false, error: err.message
        });
    }
});
/*========================================================
PARIS SPORTIFS (Programme du jour) — cotes 1 / X / 2 façon winner.bet
- Les matchs du jour + cotes viennent d'un flux JSON (variable WINNER_BET_FEED_URL)
  ou sont ajoutés par l'admin (POST /api/foot/admin/matches).
- Le joueur peut faire un ticket avec PLUSIEURS matchs (cotes multipliées).
- Le SERVEUR garde les cotes, vérifie l'heure du match, débite la mise
  et paie automatiquement quand tous les matchs du ticket sont gagnés.
========================================================*/
const FOOT_TZ = 'Africa/Kinshasa';
const FOOT_MAX_SELECTIONS = 20;
const FOOT_MIN_STAKE = 300;
const FOOT_MAX_STAKE = 100000;
const FOOT_FEED_URL = process.env.WINNER_BET_FEED_URL || '';

const footTablesReady = databaseReady.then(async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS foot_matches (
        id TEXT PRIMARY KEY, league TEXT, home TEXT NOT NULL, away TEXT NOT NULL,
        kickoff TIMESTAMPTZ NOT NULL, odd_home NUMERIC(8,2) NOT NULL, odd_draw NUMERIC(8,2),
        odd_away NUMERIC(8,2) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'open',
        result VARCHAR(2), score TEXT, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query(`ALTER TABLE foot_matches ADD COLUMN IF NOT EXISTS ls_id TEXT`);
    await pool.query(`CREATE TABLE IF NOT EXISTS foot_slips (
        id TEXT PRIMARY KEY, phone VARCHAR(30) NOT NULL, player_id TEXT, stake BIGINT NOT NULL,
        total_odds NUMERIC(12,2) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending',
        payout BIGINT NOT NULL DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, settled_at TIMESTAMP)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS foot_slip_items (
        slip_id TEXT NOT NULL REFERENCES foot_slips(id) ON DELETE CASCADE, match_id TEXT NOT NULL,
        pick VARCHAR(2) NOT NULL, odd NUMERIC(8,2) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending',
        PRIMARY KEY (slip_id, match_id))`);
    console.log('✅ Paris sportifs : tables prêtes');
}).catch(e => console.error('Paris sportifs (tables):', e.message));

function footDayBounds(dayStr) {
    const jour = dayStr || new Date().toLocaleDateString('en-CA', { timeZone: FOOT_TZ });
    const debut = new Date(jour + 'T00:00:00+01:00'); /* Kinshasa = UTC+1, sans heure d'été */
    return { jour, debut, fin: new Date(debut.getTime() + 24 * 3600 * 1000) };
}
function footMatchPublic(r) {
    return {
        id: r.id, league: r.league, home: r.home, away: r.away, kickoff: r.kickoff,
        odds: { '1': Number(r.odd_home), 'X': r.odd_draw == null ? null : Number(r.odd_draw), '2': Number(r.odd_away) },
        status: r.status, result: r.result, score: r.score,
        started: new Date(r.kickoff).getTime() <= Date.now()
    };
}

/* ---------- Enregistrer / mettre à jour des matchs ---------- */
async function footUpsertMatches(list) {
    let n = 0;
    for (const m of list) {
        const id = String(m.id || '').trim();
        const o = m.odds || {};
        const h = Number(o['1'] ?? m.odd_home), d = o['X'] ?? m.odd_draw, a = Number(o['2'] ?? m.odd_away);
        const ko = new Date(m.kickoff);
        if (!id || !m.home || !m.away || isNaN(ko) || !(h > 1) || !(a > 1)) continue;
        const nd = d == null || d === '' ? null : Number(d);
        /* Les cotes d'un match déjà commencé ou terminé ne changent plus */
        await pool.query(`INSERT INTO foot_matches (id,league,home,away,kickoff,odd_home,odd_draw,odd_away,ls_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
            ON CONFLICT (id) DO UPDATE SET league=EXCLUDED.league, kickoff=EXCLUDED.kickoff, ls_id=COALESCE(EXCLUDED.ls_id, foot_matches.ls_id),
              odd_home=EXCLUDED.odd_home, odd_draw=EXCLUDED.odd_draw, odd_away=EXCLUDED.odd_away, updated_at=CURRENT_TIMESTAMP
            WHERE foot_matches.status='open' AND foot_matches.kickoff > NOW()`,
            [id, m.league || '', String(m.home), String(m.away), ko, h, nd, a, m.livescoreId ? String(m.livescoreId) : null]);
        n++;
        if (m.result && ['1', 'X', '2'].includes(String(m.result))) {
            await footSettleMatch(id, String(m.result), m.score || null).catch(e => console.error('Règlement flux:', e.message));
        }
    }
    return n;
}

/* ---------- Règlement d'un match puis des tickets concernés ---------- */
async function footSettleMatch(matchId, result, score) {
    const upd = await pool.query(`UPDATE foot_matches SET status='finished', result=$2, score=COALESCE($3,score), updated_at=CURRENT_TIMESTAMP
        WHERE id=$1 AND status<>'finished' RETURNING id`, [matchId, result, score || null]);
    if (!upd.rowCount) return false;
    await pool.query(`UPDATE foot_slip_items SET status = CASE WHEN pick=$2 THEN 'won' ELSE 'lost' END
        WHERE match_id=$1 AND status='pending' AND pick IN ('1','X','2')`, [matchId, result]); /* les autres choix : foot-marches.js */
    const slips = await pool.query(`SELECT DISTINCT slip_id FROM foot_slip_items WHERE match_id=$1`, [matchId]);
    for (const s of slips.rows) await footSettleSlip(s.slip_id);
    return true;
}
async function footVoidMatch(matchId) { /* match annulé : la sélection compte comme cote 1.00 */
    const upd = await pool.query(`UPDATE foot_matches SET status='finished', result='V', updated_at=CURRENT_TIMESTAMP
        WHERE id=$1 AND status<>'finished' RETURNING id`, [matchId]);
    if (!upd.rowCount) return false;
    await pool.query(`UPDATE foot_slip_items SET status='void' WHERE match_id=$1 AND status='pending'`, [matchId]);
    const slips = await pool.query(`SELECT DISTINCT slip_id FROM foot_slip_items WHERE match_id=$1`, [matchId]);
    for (const s of slips.rows) await footSettleSlip(s.slip_id);
    return true;
}
async function footSettleSlip(slipId) {
    const items = (await pool.query(`SELECT odd, status FROM foot_slip_items WHERE slip_id=$1`, [slipId])).rows;
    if (!items.length) return;
    let nouveau = null, payout = 0;
    if (items.some(i => i.status === 'lost')) nouveau = 'lost';
    else if (items.every(i => i.status !== 'pending')) nouveau = 'won';
    if (!nouveau) return;
    /* Le UPDATE ... WHERE status='pending' empêche tout double paiement */
    const slip = (await pool.query(`UPDATE foot_slips SET status=$2, settled_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='pending' RETURNING *`, [slipId, nouveau])).rows[0];
    if (!slip) return;
    if (nouveau === 'lost') gainGO('perdu', slip.stake, 'sport:' + slipId);
    if (nouveau === 'lost' && magic) { /* boule magique : 3 % rendus sur un pari perdu */
        magic.rembourser({ phone: slip.phone, mise: slip.stake, ref: 'sport:' + slipId, jeu: 'Pari sportif', at: slip.created_at }).catch(e => console.error('Boule magique pari :', e.message));
    }
    if (nouveau === 'won') {
        const cote = items.reduce((t, i) => t * (i.status === 'void' ? 1 : Number(i.odd)), 1);
        payout = Math.floor(Number(slip.stake) * cote);
        await pool.query(`UPDATE foot_slips SET payout=$2, total_odds=$3 WHERE id=$1`, [slipId, payout, Math.round(cote * 100) / 100]);
        if (payout > 0) await giveWinningPoints(slip.phone, payout, `Gain pari sportif ${slipId}`);
    }
    await emitWalletUpdate(slip.phone);
}

/* ---------- Flux de cotes (winner.bet ou autre source JSON) ---------- */
async function footRefreshFeed() {
    if (!FOOT_FEED_URL || typeof fetch !== 'function') return;
    try {
        const r = await fetch(FOOT_FEED_URL, { headers: { 'Accept': 'application/json' } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const data = await r.json();
        const list = Array.isArray(data) ? data : (data.matches || []);
        const n = await footUpsertMatches(list);
        console.log(`⚽ Flux cotes : ${n} matchs mis à jour`);
    } catch (e) { console.error('⚽ Flux cotes indisponible :', e.message); }
}
databaseReady.then(() => { footRefreshFeed(); setInterval(footRefreshFeed, 10 * 60 * 1000); });

/* ---------- API publique ---------- */
app.get('/api/foot/matches', async (req, res) => {
    try {
        const { jour, debut, fin } = footDayBounds(/^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') ? req.query.day : null);
        const r = await pool.query(`SELECT * FROM foot_matches WHERE kickoff >= $1 AND kickoff < $2 AND status='open' ORDER BY kickoff ASC, league ASC`, [debut, req.query.day ? fin : new Date(fin.getTime() + 24 * 3600 * 1000)]);
        res.json({ success: true, day: jour, matches: r.rows.map(footMatchPublic) });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});
app.post('/api/foot/bet', async (req, res) => {
    let debite = null;
    try {
        const { token, stake, selections } = req.body;
        const player = findPlayerByToken(token);
        if (!player) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const mise = Math.floor(Number(stake));
        if (!Number.isFinite(mise) || mise < FOOT_MIN_STAKE || mise > FOOT_MAX_STAKE)
            return res.status(400).json({ success: false, error: `La mise doit être entre ${FOOT_MIN_STAKE.toLocaleString('fr-FR')} et ${FOOT_MAX_STAKE.toLocaleString('fr-FR')} pts` });
        if (!Array.isArray(selections) || !selections.length || selections.length > FOOT_MAX_SELECTIONS)
            return res.status(400).json({ success: false, error: `Choisissez entre 1 et ${FOOT_MAX_SELECTIONS} matchs` });
        const vus = new Set(), items = [];
        let cote = 1;
        for (const s of selections) {
            const id = String(s.matchId || ''), pick = String(s.pick || '');
            if (vus.has(id)) return res.status(400).json({ success: false, error: 'Un seul choix par match' });
            vus.add(id);
            const m = (await pool.query(`SELECT * FROM foot_matches WHERE id=$1`, [id])).rows[0];
            if (!m || m.status !== 'open') return res.status(400).json({ success: false, error: 'Match indisponible' });
            if (id.startsWith('tn_')) {
                const tm = tousMatchs().find(x => 'tn_' + x.id === id);
                if (tm && isPlayerInMatch(tm, player.id)) return res.status(403).json({ success: false, error: 'Vous ne pouvez pas parier sur votre propre match de tournoi.' });
            }
            if (new Date(m.kickoff).getTime() <= Date.now()) return res.status(400).json({ success: false, error: `${m.home} - ${m.away} a déjà commencé` });
            const extra = ['1', 'X', '2'].includes(pick) ? null : await footMarches.coter(m, pick);
            const odd = pick === '1' ? m.odd_home : pick === '2' ? m.odd_away : pick === 'X' ? m.odd_draw : extra && extra.odd;
            if (odd == null) return res.status(400).json({ success: false, error: 'Choix invalide' });
            items.push({ matchId: id, pick, odd: Number(odd), label: extra ? extra.label : null });
            cote *= Number(odd);
        }
        cote = Math.round(cote * 100) / 100;
        await ensureWallet(player);
        const wallet = await spendPoints(player.phone, mise, 'Pari sportif');
        debite = player.phone;
        const slipId = 'slip_' + crypto.randomUUID();
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`INSERT INTO foot_slips (id,phone,player_id,stake,total_odds) VALUES ($1,$2,$3,$4,$5)`,
                [slipId, normalizePhone(player.phone), String(player.id), mise, cote]);
            for (const it of items)
                await client.query(`INSERT INTO foot_slip_items (slip_id,match_id,pick,odd,label) VALUES ($1,$2,$3,$4,$5)`, [slipId, it.matchId, it.pick, it.odd, it.label]);
            await client.query('COMMIT');
        } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
        debite = null;
        await emitWalletUpdate(player.phone);
        res.json({ success: true, slipId, totalOdds: cote, potentialWin: Math.floor(mise * cote), wallet: { points: Number(wallet.points) } });
    } catch (e) {
        if (debite) { try { await addPoints(debite, Math.floor(Number(req.body.stake)), 'Remboursement pari sportif'); } catch (_) {} }
        res.status(400).json({ success: false, error: e.message });
    }
});
app.get('/api/foot/my', async (req, res) => {
    try {
        const player = findPlayerByToken(req.query.token);
        if (!player) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const slips = (await pool.query(`SELECT * FROM foot_slips WHERE player_id=$1 ORDER BY created_at DESC LIMIT 30`, [String(player.id)])).rows;
        const out = [];
        for (const s of slips) {
            const it = (await pool.query(`SELECT i.pick,i.label,i.odd,i.status,m.home,m.away,m.kickoff,m.result,m.score
                FROM foot_slip_items i JOIN foot_matches m ON m.id=i.match_id WHERE i.slip_id=$1 ORDER BY m.kickoff`, [s.id])).rows;
            out.push({ id: s.id, stake: Number(s.stake), totalOdds: Number(s.total_odds), status: s.status, payout: Number(s.payout),
                potentialWin: Math.floor(Number(s.stake) * Number(s.total_odds)), createdAt: s.created_at,
                items: it.map(x => ({ pick: x.pick, label: x.label, odd: Number(x.odd), status: x.status, home: x.home, away: x.away, kickoff: x.kickoff, result: x.result, score: x.score })) });
        }
        res.json({ success: true, slips: out });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});

/* Paris supplémentaires : mi-temps, pas de but, buteur */
const footMarches = require('./foot-marches').installer({ app, pool, databaseReady, tablesReady: footTablesReady, lsGet: (p, t) => lsGet(p, t), footSettleSlip });

/* ---------- API admin ---------- */
app.post('/api/foot/admin/matches', requireAdmin, async (req, res) => {
    try {
        const list = Array.isArray(req.body.matches) ? req.body.matches : [];
        res.json({ success: true, saved: await footUpsertMatches(list) });
    } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});
app.post('/api/foot/admin/result', requireAdmin, async (req, res) => {
    try {
        const { matchId, result, score } = req.body;
        const ok = result === 'void' ? await footVoidMatch(String(matchId))
            : ['1', 'X', '2'].includes(String(result)) ? await footSettleMatch(String(matchId), String(result), score)
            : null;
        if (ok === null) return res.status(400).json({ success: false, error: "Résultat attendu : 1, X, 2 ou void" });
        res.json({ success: true, settled: ok });
    } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});


/*========================================================
RETRAIT DE POINTS (appelé par le modal « Retirer des points » de Paris.html)
Les points sont débités tout de suite et la demande est enregistrée
pour que l'admin paie le joueur sur son numéro.
========================================================*/
databaseReady.then(() => pool.query(`CREATE TABLE IF NOT EXISTS withdraw_requests (
    id TEXT PRIMARY KEY, phone VARCHAR(30) NOT NULL, points BIGINT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, paid_at TIMESTAMP)`)
).catch(e => console.error('withdraw_requests:', e.message));
app.post('/api/player/withdraw', async (req, res) => {
    try {
        const player = findPlayerByToken(req.body.token);
        if (!player) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const pts = Math.floor(Number(req.body.points));
        if (!Number.isFinite(pts) || pts <= 0) return res.status(400).json({ success: false, error: 'Nombre de points invalide' });
        await ensureWallet(player);
        if (!/^\+?243(80|84|85|89)\d{7}$/.test(normalizePhone(player.phone))) return res.status(400).json({ success: false, error: 'Les retraits sont disponibles pour le moment seulement avec Orange Money.' });
        const wallet = await spendPoints(player.phone, pts, 'Retrait de points');
        await pool.query(`INSERT INTO withdraw_requests (id, phone, points) VALUES ($1,$2,$3)`,
            ['wd_' + crypto.randomUUID(), normalizePhone(player.phone), pts]);
        await emitWalletUpdate(player.phone);
        res.json({ success: true, withdrawn: pts, points: Number(wallet.points) });
    } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});
/* le joueur suit ses propres demandes de retrait (en attente / payé) */
app.get('/api/player/withdraw/status', async (req, res) => {
    try {
        const player = findPlayerByToken(req.query.token);
        if (!player) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const r = await pool.query(`SELECT id, points, status FROM withdraw_requests WHERE phone=$1 ORDER BY created_at DESC LIMIT 10`, [normalizePhone(player.phone)]);
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, withdrawals: r.rows.map(x => ({ id: x.id, points: Number(x.points), status: x.status })) });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});
app.get('/api/admin/withdrawals', requireAdmin, async (req, res) => {
    try {
        const r = await pool.query(`SELECT * FROM withdraw_requests ORDER BY created_at DESC LIMIT 200`);
        res.json({ success: true, withdrawals: r.rows });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});
app.post('/api/admin/withdrawals/paid', requireAdmin, async (req, res) => {
    try {
        await pool.query(`UPDATE withdraw_requests SET status='paid', paid_at=CURRENT_TIMESTAMP WHERE id=$1`, [String(req.body.id)]);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});


/*========================================================
LIVESCORE — scores en direct (onglet Live) + règlement automatique des paris
Source : API publique non officielle de livescore.com (peut changer sans prévenir).
Pour qu'un match soit réglé automatiquement, donnez-lui "livescoreId" (Eid LiveScore)
quand vous l'ajoutez ; sinon réglez-le à la main avec /api/foot/admin/result.
========================================================*/
const LS_BASE = 'https://prod-public-api.livescore.com/v1/api/app';
const lsCache = {};
async function lsGet(path, ttlMs) {
    const c = lsCache[path];
    if (c && Date.now() - c.t < ttlMs) return c.data;
    if (typeof fetch !== 'function') throw new Error('fetch indisponible (Node 18+ requis)');
    const r = await fetch(LS_BASE + path, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Origin': 'https://www.livescore.com' } });
    if (!r.ok) throw new Error('LiveScore HTTP ' + r.status);
    const data = await r.json();
    if (ttlMs > 0) lsCache[path] = { t: Date.now(), data };
    return data;
}
function lsScore(v) { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n; }
function lsParse(data) {
    const out = [];
    for (const st of (data && data.Stages) || []) {
        for (const ev of st.Events || []) {
            out.push({
                id: String(ev.Eid), competition: st.Snm || '', country: st.Cnm || '',
                home: (ev.T1 && ev.T1[0] && ev.T1[0].Nm) || '', away: (ev.T2 && ev.T2[0] && ev.T2[0].Nm) || '',
                homeScore: lsScore(ev.Tr1), awayScore: lsScore(ev.Tr2), status: String(ev.Eps || ''), start: String(ev.Esd || '')
            });
        }
    }
    return out;
}
function lsDay(offsetJours) { /* AAAAMMJJ en UTC */
    return new Date(Date.now() + offsetJours * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
}

/*========================================================
PROFIL JOUEUR, NOTIFICATIONS (TRANSACTIONS) ET DIAPORAMA
========================================================*/
databaseReady.then(async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS player_avatars (phone VARCHAR(30) PRIMARY KEY, image TEXT NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS banner_photos (id BIGSERIAL PRIMARY KEY, image TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
}).catch(e => console.error('profil/diaporama:', e.message));
const BANNER_MAX = 5;
function imageValide(img, maxLen) {
    return typeof img === 'string' && img.length <= maxLen && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(img);
}
app.get('/api/player/profile', async (req, res) => {
    try {
        const player = findPlayerByToken(req.query.token);
        if (!player) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const phone = normalizePhone(player.phone);
        const wallet = phone ? await getWallet(phone) : null;
        let avatar = null;
        if (phone) { const a = await pool.query(`SELECT image FROM player_avatars WHERE phone=$1`, [phone]); avatar = a.rows[0] ? a.rows[0].image : null; }
        let refCode = null, filleuls = 0;
        try {
            refCode = await codeParrainage(player.id);
            filleuls = (await pool.query('SELECT COUNT(*)::int AS n FROM player_wallets WHERE referrer_id=$1', [String(player.id)])).rows[0].n;
        } catch (e) { console.error('Profil parrainage:', e.message); }
        res.json({ success: true, firstname: player.firstname || '', name: player.name || '', phone, points: wallet ? Number(wallet.points) : 0, avatar, refCode, filleuls, filleulsMax: REFERRAL_MAX, refBonus: REFERRAL_BONUS });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});
app.post('/api/player/avatar', async (req, res) => {
    try {
        const player = findPlayerByToken(req.body.token);
        if (!player) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const phone = normalizePhone(player.phone);
        if (!phone) return res.status(400).json({ success: false, error: 'Numéro manquant' });
        if (!imageValide(req.body.image, 700000)) return res.status(400).json({ success: false, error: 'Image invalide ou trop lourde' });
        await pool.query(`INSERT INTO player_avatars (phone, image) VALUES ($1,$2) ON CONFLICT (phone) DO UPDATE SET image=EXCLUDED.image, updated_at=CURRENT_TIMESTAMP`, [phone, req.body.image]);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});
app.get('/api/player/transactions', async (req, res) => {
    try {
        const player = findPlayerByToken(req.query.token);
        if (!player) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const phone = normalizePhone(player.phone);
        const r = await pool.query(`SELECT id, type, points, reason, created_at FROM point_transactions WHERE phone=$1 AND reason <> 'Bonus mises du jour' ORDER BY id DESC LIMIT 60`, [phone]);
        const items = r.rows.map(t => {
            const reason = String(t.reason || '');
            let jeu = reason.replace(/^(Mise|Gain|Partie)\s*/i, '').replace(/\s*slip_[\w-]+/i, '').trim();
            if (/pari sportif/i.test(reason)) jeu = 'pari sportif';
            let kind = 'autre';
            if (t.type === 'paid') kind = 'paye';
            else if (/^Retrait/i.test(reason)) kind = 'retrait';
            else if (t.type === 'win') kind = 'gain';
            else if (t.type === 'credit' && /Remboursement/i.test(reason)) kind = 'remboursement';
            else if (t.type === 'credit') kind = 'credit';
            else if (t.type === 'debit') kind = 'mise';
            else if (t.type === 'paid') kind = 'paye';
            return { id: Number(t.id), kind, points: Number(t.points), jeu, reason, createdAt: t.created_at };
        }).filter(t => t.kind !== 'paye');
        res.json({ success: true, items });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});
app.get('/api/banner', async (req, res) => {
    try {
        const r = await pool.query(`SELECT id, image FROM banner_photos ORDER BY id ASC LIMIT ${BANNER_MAX}`);
        res.json({ success: true, photos: r.rows.map(x => ({ id: Number(x.id), image: x.image })) });
    } catch (e) { res.json({ success: true, photos: [] }); }
});
app.post('/api/admin/banner/add', requireAdmin, async (req, res) => {
    try {
        if (!imageValide(req.body.image, 2500000)) return res.status(400).json({ success: false, error: 'Image invalide ou trop lourde' });
        const n = Number((await pool.query(`SELECT COUNT(*) AS n FROM banner_photos`)).rows[0].n);
        if (n >= BANNER_MAX) return res.status(400).json({ success: false, error: `Maximum ${BANNER_MAX} photos : supprime-en une d'abord` });
        await pool.query(`INSERT INTO banner_photos (image) VALUES ($1)`, [req.body.image]);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});
app.post('/api/admin/banner/delete', requireAdmin, async (req, res) => {
    try {
        await pool.query(`DELETE FROM banner_photos WHERE id=$1`, [Number(req.body.id)]);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});

/*========================================================AFFICHE DE LANCEMENT (pop-up à l'ouverture du site)========================================================
   L'admin envoie une affiche depuis le dashboard : tous les joueurs la voient en premier, avec une croix pour la fermer.
   Plusieurs affiches actives, montrées à tour de rôle ; « Retirer » en supprime une. */
databaseReady.then(()=>pool.query(`CREATE TABLE IF NOT EXISTS affiche_popup (id BIGSERIAL PRIMARY KEY, image TEXT NOT NULL, actif BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`))
    .catch(e=>console.error('affiche_popup:',e.message));
app.get('/api/public/stats', async (req, res) => {
    try {
        const r = await pool.query(`SELECT COUNT(*)::int AS n FROM player_wallets`);
        res.json({ success: true, inscrits: r.rows[0].n });
    } catch (e) { res.json({ success: false }); }
});
app.get('/api/affiche', async (req, res) => {
    res.set('Cache-Control','no-store');
    try {
        const r = await pool.query(`SELECT id FROM affiche_popup WHERE actif=TRUE ORDER BY id`);
        res.json({ success: true, ids: r.rows.map(x => Number(x.id)) });
    } catch (e) { res.json({ success: true, ids: [] }); }
});
app.get('/api/affiche/:id', async (req, res) => {
    try {
        const r = await pool.query(`SELECT image FROM affiche_popup WHERE actif=TRUE AND id=$1`, [parseInt(req.params.id, 10) || 0]);
        res.json({ success: !!r.rows[0], image: r.rows[0] ? r.rows[0].image : null });
    } catch (e) { res.json({ success: false, image: null }); }
});
app.post('/api/admin/affiche/set', requireAdmin, async (req, res) => {
    try {
        if (!imageValide(req.body.image, 3500000)) return res.status(400).json({ success: false, error: 'Image invalide ou trop lourde' });
        await pool.query(`INSERT INTO affiche_popup (image) VALUES ($1)`, [req.body.image]);
        io.emit('affiche:maj');
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});
app.post('/api/admin/affiche/stop', requireAdmin, async (req, res) => {
    try {
        await pool.query(`UPDATE affiche_popup SET actif=FALSE WHERE id=$1`, [parseInt(req.body.id, 10) || 0]);
        io.emit('affiche:maj');
        res.json({ success: true });
    } catch (e) { res.status(500).json({ success: false, error: 'Erreur serveur' }); }
});

/* "Aujourd'hui" = le jour local de Kinshasa (UTC+1) */
const LS_DECALAGE_H = 1;
function lsJourLocal(ms) { return new Date(ms + LS_DECALAGE_H * 3600e3).toISOString().slice(0, 10).replace(/-/g, ''); }
function lsEsdVersMs(esd) { /* "20261214190000" (UTC) -> millisecondes */
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?$/.exec(String(esd || ''));
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : NaN;
}
/* Onglet Live : matchs en cours + matchs PAS ENCORE COMMENCÉS du même jour (le client les classe par championnat) */
app.get('/api/foot/live', async (req, res) => {
    try {
        const direct = lsParse(await lsGet('/live/soccer/0?countryCode=GB&locale=en', 20000)).map(m => Object.assign(m, { live: true }));
        let avenir = [];
        try {
            const aujourdhui = lsJourLocal(Date.now());
            const dejaLa = new Set(direct.map(m => m.id));
            avenir = lsParse(await lsGet(`/date/soccer/${aujourdhui}/0?countryCode=GB&locale=en`, 60000))
                .filter(m => m.status === 'NS' && !dejaLa.has(m.id) && lsJourLocal(lsEsdVersMs(m.start)) === aujourdhui)
                .map(m => Object.assign(m, { live: false }));
        } catch (e) { console.error('LiveScore à venir:', e.message); /* le direct reste affiché */ }
        res.json({ success: true, matches: direct.concat(avenir) });
    } catch (e) {
        console.error('LiveScore live:', e.message);
        res.status(502).json({ success: false, error: 'Scores en direct indisponibles' });
    }
});

/* ---------- Détail d'un match : buteurs, corners, possession, penalties, cartons ---------- */
function lsMinute(x) { const m = x.Min; if (m === undefined || m === null || m === '') return ''; return String(m) + (x.MinEx ? '+' + x.MinEx : '') + "'"; }
function lsNomJoueur(x) {
    const direct = x.Pn || ((x.Fn || '') + ' ' + (x.Ln || '')).trim() || x.Snm || x.Nm_p;
    if (direct && typeof direct === 'string') return direct.slice(0, 60);
    let trouve = '';
    (function chercher(n) {
        if (trouve) return;
        if (Array.isArray(n)) return n.forEach(chercher);
        if (!n || typeof n !== 'object') return;
        const v = n.Pn || ((n.Fn || '') + ' ' + (n.Ln || '')).trim() || n.Snm;
        if (v && typeof v === 'string') { trouve = v.slice(0, 60); return; }
        Object.values(n).forEach(chercher);
    })(x.Incs);
    return trouve;
}
const LS_IT = { but: [36], penalty: [37], raté: [38], csc: [39], jaune: [43], rouge: [44, 45] };
function lsIncidents(data) {
    const out = { buts: [], penalties: [], jaunes: [], rouges: [], codes: {} };
    const vus = new Set();
    (function lire(x) {
        if (Array.isArray(x)) return x.forEach(lire);
        if (!x || typeof x !== 'object') return;
        const it = Number(x.IT);
        const genre = Number.isFinite(it) ? Object.keys(LS_IT).find(k => LS_IT[k].includes(it)) : null;
        if (Number.isFinite(it)) out.codes[it] = (out.codes[it] || 0) + 1;
        if (genre) {
            const equipe = [1, 2].includes(Number(x.Nm)) ? Number(x.Nm) : ([1, 2].includes(Number(x.Tnb)) ? Number(x.Tnb) : 0);
            const ev = { equipe, min: lsMinute(x), joueur: lsNomJoueur(x) };
            const cle = genre + '|' + ev.equipe + '|' + ev.min + '|' + ev.joueur;
            if (!vus.has(cle)) {
                vus.add(cle);
                if (genre === 'but') out.buts.push(Object.assign(ev, { genre: 'but' }));
                else if (genre === 'csc') out.buts.push(Object.assign(ev, { genre: 'csc' }));
                else if (genre === 'penalty') { out.buts.push(Object.assign({}, ev, { genre: 'penalty' })); out.penalties.push(Object.assign(ev, { marque: true })); }
                else if (genre === 'raté') out.penalties.push(Object.assign(ev, { marque: false }));
                else if (genre === 'jaune') out.jaunes.push(ev);
                else if (genre === 'rouge') out.rouges.push(ev);
            }
            return; /* on ne descend pas dans un incident déjà lu (évite les doublons) */
        }
        Object.values(x).forEach(lire);
    })(data && data.Incs);
    return out;
}
function lsStat(data, cles) { /* renvoie [domicile, extérieur] ou null — accepte les 2 formes connues de la réponse */
    const num = v => { const n = Number(String(v).replace('%', '')); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n; };
    const st = data && data.Stat;
    if (!st) return null;
    const liste = Array.isArray(st) ? st : [st];
    for (const c of cles) {
        for (const bloc of liste) {
            if (bloc && Array.isArray(bloc[c]) && bloc[c].length >= 2) { const a = num(bloc[c][0]), b = num(bloc[c][1]); if (a !== null && b !== null) return [a, b]; }
        }
        const parEquipe = liste.filter(b => b && [1, 2].includes(Number(b.Tnb)));
        if (parEquipe.length === 2) {
            const a = num(parEquipe.find(b => Number(b.Tnb) === 1)[c]), b = num(parEquipe.find(b2 => Number(b2.Tnb) === 2)[c]);
            if (a !== null && b !== null) return [a, b];
        }
    }
    return null;
}
function lsDetail(sb, inc, st) {
    const n = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v))) ? null : Number(v);
    const i = lsIncidents(inc);
    let poss = lsStat(st, ['Pss', 'Pos', 'Poss']);
    if (poss && poss[0] + poss[1] > 0 && poss[0] + poss[1] !== 100) { const t = poss[0] + poss[1]; poss = [Math.round(poss[0] * 100 / t), 100 - Math.round(poss[0] * 100 / t)]; }
    return {
        status: String((sb && sb.Eps) || ''), score: sb ? [n(sb.Tr1), n(sb.Tr2)] : null,
        buts: i.buts, penalties: i.penalties, jaunes: i.jaunes, rouges: i.rouges,
        corners: lsStat(st, ['Cos', 'Cor', 'Cks']), possession: poss,
        tirs: lsStat(st, ['Shon', 'Sht']), incidentsDispo: !!inc, statsDispo: !!st
    };
}
app.get('/api/foot/match/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^\w{1,30}$/.test(id)) return res.status(400).json({ success: false, error: 'Match invalide' });
    try {
        const [sb, inc, st] = await Promise.all([
            lsGet(`/scoreboard/soccer/${id}?locale=en`, 15000).catch(() => null),
            lsGet(`/incidents/soccer/${id}?locale=en`, 15000).catch(() => null),
            lsGet(`/statistics/soccer/${id}?locale=en`, 15000).catch(() => null)
        ]);
        if (!sb && !inc && !st) return res.status(502).json({ success: false, error: 'Détails indisponibles' });
        res.json({ success: true, detail: lsDetail(sb, inc, st) });
    } catch (e) { console.error('LiveScore détail:', e.message); res.status(502).json({ success: false, error: 'Détails indisponibles' }); }
});
/* Admin : réponse brute de LiveScore pour un match (sert à vérifier les codes des événements) */
app.get('/api/foot/admin/match-brut/:id', requireAdmin, async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^\w{1,30}$/.test(id)) return res.status(400).json({ success: false });
    try {
        const [sb, inc, st] = await Promise.all([
            lsGet(`/scoreboard/soccer/${id}?locale=en`, 0).catch(e => ({ erreur: e.message })),
            lsGet(`/incidents/soccer/${id}?locale=en`, 0).catch(e => ({ erreur: e.message })),
            lsGet(`/statistics/soccer/${id}?locale=en`, 0).catch(e => ({ erreur: e.message }))
        ]);
        res.json({ success: true, lu: lsDetail(sb, inc, st), codesIT: lsIncidents(inc).codes, scoreboard: sb, incidents: inc, statistics: st });
    } catch (e) { res.status(502).json({ success: false, error: e.message }); }
});
/* Admin : voir les matchs LiveScore d'un jour pour récupérer leur "id" (livescoreId) */
app.get('/api/foot/admin/livescore', requireAdmin, async (req, res) => {
    try {
        const jour = /^\d{8}$/.test(req.query.day || '') ? req.query.day : lsDay(0);
        res.json({ success: true, matches: lsParse(await lsGet(`/date/soccer/${jour}/0?countryCode=GB&locale=en`, 60000)) });
    } catch (e) { res.status(502).json({ success: false, error: e.message }); }
});
/* Règlement automatique : match terminé (FT) sur LiveScore -> 1 / X / 2 */
async function footAutoSettle() {
    try {
        const ouverts = (await pool.query(`SELECT id, ls_id FROM foot_matches
            WHERE status='open' AND ls_id IS NOT NULL AND kickoff < NOW() - INTERVAL '100 minutes'`)).rows;
        if (!ouverts.length) return;
        const map = {};
        for (const j of [0, -1]) {
            for (const ev of lsParse(await lsGet(`/date/soccer/${lsDay(j)}/0?countryCode=GB&locale=en`, 60000))) map[ev.id] = ev;
        }
        for (const m of ouverts) {
            const ev = map[m.ls_id];
            /* Seulement FT (90 min). Prolongations / tirs au but / reports : à régler à la main. */
            if (!ev || ev.status !== 'FT' || ev.homeScore === null || ev.awayScore === null) continue;
            const res = ev.homeScore > ev.awayScore ? '1' : ev.homeScore < ev.awayScore ? '2' : 'X';
            await footSettleMatch(m.id, res, `${ev.homeScore}-${ev.awayScore}`);
            console.log(`⚽ Réglé automatiquement : ${ev.home} ${ev.homeScore}-${ev.awayScore} ${ev.away}`);
        }
    } catch (e) { console.error('Règlement auto LiveScore:', e.message); }
}
databaseReady.then(() => setInterval(footAutoSettle, 3 * 60 * 1000));


/* Admin : marquer un retrait comme PAYÉ. Le montant est retiré des "gains à payer" (total_won)
   et ajouté aux "gains payés" (total_paid). */
app.post('/api/paris/withdrawals/pay', requireAdmin, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const wr = (await client.query(`UPDATE withdraw_requests SET status='paid', paid_at=CURRENT_TIMESTAMP
            WHERE id=$1 AND status='pending' RETURNING *`, [String(req.body.id)])).rows[0];
        if (!wr) throw new Error('Retrait déjà payé ou introuvable');
        await client.query(`UPDATE player_wallets SET total_paid = total_paid + $1,
            total_won = GREATEST(total_won - $1, 0), updated_at = CURRENT_TIMESTAMP WHERE phone = $2`, [wr.points, wr.phone]);
        await client.query(`INSERT INTO point_transactions (phone, type, points, reason) VALUES ($1,'paid',$2,'Retrait payé au joueur')`, [wr.phone, wr.points]);
        await client.query('COMMIT');
        await emitWalletUpdate(wr.phone);
        res.json({ success: true });
    } catch (e) {
        await client.query('ROLLBACK');
        res.status(400).json({ success: false, error: e.message });
    } finally { client.release(); }
});
/* Admin : retirer des points à un joueur (remise en main propre). Compté directement comme payé. */
app.post('/api/paris/points/withdraw', requireAdmin, async (req, res) => {
    try {
        const cleaned = normalizePhone(req.body.phone);
        const pts = Math.floor(Number(req.body.points));
        if (!cleaned || !(pts > 0)) return res.status(400).json({ success: false, error: 'Numéro ou points invalides' });
        const player = fullGamePlayers.find(p => String(p.id) === String(req.body.playerId) || normalizePhone(p.phone) === cleaned);
        if (!player) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        await ensureWallet(player);
        await spendPoints(cleaned, pts, 'Retrait de points (admin)');
        const w = (await pool.query(`UPDATE player_wallets SET total_paid = total_paid + $1,
            total_won = GREATEST(total_won - $1, 0), updated_at = CURRENT_TIMESTAMP WHERE phone = $2 RETURNING *`, [pts, cleaned])).rows[0];
        await pool.query(`INSERT INTO withdraw_requests (id, phone, points, status, paid_at) VALUES ($1,$2,$3,'paid',CURRENT_TIMESTAMP)`,
            ['wd_' + crypto.randomUUID(), cleaned, pts]);
        await emitWalletUpdate(cleaned);
        res.json({ success: true, player: { id: player.id, firstname: player.firstname, name: player.name, phone: cleaned,
            points: Number(w.points), totalWins: Number(w.total_won), totalPaid: Number(w.total_paid) } });
    } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});


/*========================================================
PROGRAMME AUTOMATIQUE : matchs LiveScore + cotes calculées par le serveur
- Toutes les 30 min le serveur lit les matchs d'aujourd'hui et de demain sur LiveScore.
- Il garde l'historique des matchs terminés (60 jours) et calcule les cotes 1 / X / 2
  d'après les 3 derniers résultats de chaque équipe (points + différence de buts).
- Un match n'est proposé que si les DEUX équipes ont au moins 3 matchs dans l'historique.
- Quand LiveScore indique FT, le match est réglé automatiquement et disparaît du Programme.
========================================================*/
const FOOT_HISTORY_DAYS = 60;
const FOOT_MARGIN = 1.08; /* marge de la maison sur les cotes */
let footSyncing = false;

databaseReady.then(async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS foot_history (
        ls_id TEXT PRIMARY KEY, played TIMESTAMPTZ NOT NULL, home TEXT NOT NULL, away TEXT NOT NULL,
        hg INT NOT NULL, ag INT NOT NULL)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS foot_history_home_idx ON foot_history(home, played DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS foot_history_away_idx ON foot_history(away, played DESC)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS foot_history_days (day TEXT PRIMARY KEY)`);
}).catch(e => console.error('foot_history (tables):', e.message));

function lsKickoff(esd) { /* "20261210190000" (UTC) -> Date */
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?/.exec(String(esd || ''));
    if (!m) return null;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
    return isNaN(d) ? null : d;
}
function footForm(rows, team) {
    let pts = 0, gd = 0;
    for (const r of rows) {
        const gf = r.home === team ? r.hg : r.ag, ga = r.home === team ? r.ag : r.hg;
        gd += gf - ga; pts += gf > ga ? 3 : gf === ga ? 1 : 0;
    }
    return { n: rows.length, ppg: pts / rows.length, gd: gd / rows.length };
}
function footComputeOdds(fh, fa) {
    const force = f => f.ppg + 0.3 * f.gd;
    const d = (force(fh) + 0.25) - force(fa); /* +0.25 = avantage du terrain */
    const pDraw = Math.min(0.32, Math.max(0.16, 0.30 - 0.05 * Math.abs(d)));
    const ph = 1 / (1 + Math.exp(-0.8 * d));
    const pH = (1 - pDraw) * ph, pA = (1 - pDraw) * (1 - ph);
    const cote = p => Math.min(15, Math.max(1.05, Math.round(100 / (p * FOOT_MARGIN)) / 100));
    return { '1': cote(pH), 'X': cote(pDraw), '2': cote(pA) };
}

async function footSyncHistory() {
    for (let off = 0; off >= -FOOT_HISTORY_DAYS; off--) {
        const jour = lsDay(off);
        if (off <= -2) {
            const dejaFait = await pool.query(`SELECT 1 FROM foot_history_days WHERE day=$1`, [jour]);
            if (dejaFait.rowCount) continue;
        }
        try {
            const events = lsParse(await lsGet(`/date/soccer/${jour}/0?countryCode=GB&locale=en`, 0));
            for (const ev of events) {
                const k = lsKickoff(ev.start);
                if (ev.status !== 'FT' || ev.homeScore === null || ev.awayScore === null || !k || !ev.home || !ev.away) continue;
                await pool.query(`INSERT INTO foot_history (ls_id, played, home, away, hg, ag) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (ls_id) DO NOTHING`,
                    [ev.id, k, ev.home, ev.away, ev.homeScore, ev.awayScore]);
            }
            if (off <= -2) await pool.query(`INSERT INTO foot_history_days (day) VALUES ($1) ON CONFLICT DO NOTHING`, [jour]);
        } catch (e) { console.error('Historique foot', jour, e.message); }
        await new Promise(r => setTimeout(r, 300));
    }
    await pool.query(`DELETE FROM foot_history WHERE played < NOW() - INTERVAL '${FOOT_HISTORY_DAYS + 5} days'`);
}

async function footImportUpcoming() {
    const cacheForme = new Map();
    const forme = async team => {
        if (!cacheForme.has(team)) {
            const r = await pool.query(`SELECT home, away, hg, ag FROM foot_history WHERE home=$1 OR away=$1 ORDER BY played DESC LIMIT 8`, [team]);
            cacheForme.set(team, r.rows);
        }
        return cacheForme.get(team);
    };
    const liste = [];
    for (const off of [0, 1]) {
        let events = [];
        try { events = lsParse(await lsGet(`/date/soccer/${lsDay(off)}/0?countryCode=GB&locale=en`, 0)); }
        catch (e) { console.error('Import matchs', e.message); continue; }
        for (const ev of events) {
            const k = lsKickoff(ev.start);
            if (!k || !ev.home || !ev.away) continue;
            const st = ev.status.toLowerCase();
            if (st.startsWith('postp') || st.startsWith('canc')) { /* reporté / annulé : on rembourse (cote 1.00) */
                const ex = await pool.query(`SELECT id FROM foot_matches WHERE id=$1 AND status='open'`, ['ls_' + ev.id]);
                if (ex.rowCount) await footVoidMatch('ls_' + ev.id).catch(() => {});
                continue;
            }
            if (['ft', 'aet', 'ap', 'abd.', 'abd'].includes(st)) continue; /* terminé : le règlement s'en occupe */
            if (k.getTime() > Date.now() + 48 * 3600 * 1000) continue;
            const rh = await forme(ev.home), ra = await forme(ev.away);
            if (rh.length < 3 || ra.length < 3) continue;
            liste.push({
                id: 'ls_' + ev.id, livescoreId: ev.id, league: (ev.country ? ev.country + ' - ' : '') + ev.competition,
                home: ev.home, away: ev.away, kickoff: k.toISOString(),
                odds: footComputeOdds(footForm(rh, ev.home), footForm(ra, ev.away))
            });
        }
    }
    const n = await footUpsertMatches(liste);
    console.log(`⚽ Programme : ${n} matchs importés / mis à jour`);
}

async function footSync() {
    if (footSyncing) return;
    footSyncing = true;
    try { await footSyncHistory(); await footImportUpcoming(); }
    catch (e) { console.error('Synchro programme foot:', e.message); }
    finally { footSyncing = false; }
}
databaseReady.then(() => { setTimeout(footSync, 8000); setInterval(footSync, 30 * 60 * 1000); });

/*========================================================PROGRAMME PUBLIC DU TOURNOI (sans données privées)========================================================
Utilisé par tableau.html (onglet Programme) et tournoi.html.
Ne renvoie JAMAIS d'identifiant, de téléphone ni de code d'accès : seulement les noms affichés.
========================================================*/
app.get('/api/programme/tournoi', async (req, res) => {
    const token = String(req.query.token || '');
    const nom = p => !p ? '—' : (p.isBye ? 'Exempt' : (p.isAI ? 'IA' : `${p.firstname || ''} ${p.name || ''}`.trim() || '—'));
    const matches = tousMatchs()
        .map(m => {
            let vainqueur = null;
            if (m.played && m.winner) {
                vainqueur = String(m.winner) === String(m.p1.id) ? 'p1' : (String(m.winner) === String(m.p2.id) ? 'p2' : null);
            }
            return {
                id: m.id, round: m.round, gameType: m.gameType, datetime: m.datetime,
                played: !!m.played, started: !!m.started, bye: !!m.bye,
                mine: token ? isPlayerInMatch(m, idDuToken(token)) : false,
                p1: nom(m.p1), p2: nom(m.p2), winner: vainqueur
            };
        });
    /* Cotes des matchs ouverts aux paris (mêmes cotes que celles vérifiées par /api/foot/bet) */
    try {
        const ids = matches.filter(m => !m.bye && !m.started && !m.played).map(m => 'tn_' + m.id);
        if (ids.length) {
            const r = await pool.query(`SELECT id, odd_home, odd_away FROM foot_matches WHERE id = ANY($1::text[]) AND status='open'`, [ids]);
            const cotes = new Map(r.rows.map(x => [x.id, { '1': Number(x.odd_home), 'X': null, '2': Number(x.odd_away) }]));
            matches.forEach(m => { const c = cotes.get('tn_' + m.id); if (c) { m.betId = 'tn_' + m.id; m.odds = c; } });
        }
    } catch (e) { console.error('Cotes programme tournoi:', e.message); }
    res.json({
        success: true, status: tournament.status, round: tournament.currentRound,
        roundScheduledAt: tournament.roundScheduledAt || null, matches
    });
});

/*========================================================LOTERIE (tirages serveur : 06h, 12h, 18h, 00h — heure de Kinshasa)========================================================
Le tirage est fait par le serveur, identique pour tous. Les gains sont crédités automatiquement.
Les multiplicateurs viennent de PARI_REGLES.loterie (section « RÈGLES DES PARIS » plus haut).
========================================================*/
const LOTERIE_MISE_MIN = 500;
const LOTERIE_MISE_MAX = 50000;
const LOTERIE_CRENEAU_MS = 6 * 60 * 60 * 1000;
const LOTERIE_DECALAGE_MS = 60 * 60 * 1000; /* Kinshasa = UTC+1 */
function loterieProchainTirage(depuis = Date.now()) {
    const local = depuis + LOTERIE_DECALAGE_MS;
    return new Date((Math.floor(local / LOTERIE_CRENEAU_MS) + 1) * LOTERIE_CRENEAU_MS - LOTERIE_DECALAGE_MS);
}
function loterieDernierTirage(depuis = Date.now()) {
    const local = depuis + LOTERIE_DECALAGE_MS;
    return new Date(Math.floor(local / LOTERIE_CRENEAU_MS) * LOTERIE_CRENEAU_MS - LOTERIE_DECALAGE_MS);
}
function loterieHeureKinshasa(date) { return (date.getUTCHours() + 1) % 24; }

const loterieReady = databaseReady.then(async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS loterie_draws (
        tirage TIMESTAMPTZ PRIMARY KEY, numeros INTEGER[] NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS loterie_tickets (
        id BIGSERIAL PRIMARY KEY, phone VARCHAR(30) NOT NULL, tirage TIMESTAMPTZ NOT NULL,
        boules INTEGER[] NOT NULL, mise BIGINT NOT NULL, statut VARCHAR(20) NOT NULL DEFAULT 'en_attente',
        correspondances INTEGER NOT NULL DEFAULT 0, gain BIGINT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    /* Anciennes bases : la table existait déjà avec une colonne player_id NOT NULL que le code actuel ne remplit pas.
       CREATE TABLE IF NOT EXISTS ne la modifie pas, donc on lève la contrainte ici (sans effet si la colonne n'existe pas). */
    await pool.query(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'loterie_tickets' AND column_name = 'player_id') THEN
            ALTER TABLE loterie_tickets ALTER COLUMN player_id DROP NOT NULL;
        END IF;
    END $$;`);
    /* Anciennes bases : la table existait déjà avec une colonne player_id NOT NULL que le code actuel ne remplit pas.
       CREATE TABLE IF NOT EXISTS ne la modifie pas, donc on lève la contrainte ici (sans effet si la colonne n'existe pas). */
    await pool.query(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'loterie_tickets' AND column_name = 'player_id') THEN
            ALTER TABLE loterie_tickets ALTER COLUMN player_id DROP NOT NULL;
        END IF;
    END $$;`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_loterie_tickets_phone ON loterie_tickets(phone, tirage)`);
}).catch(e => { console.error('Loterie (tables) :', e.message); throw e; });

let loterieEnCours = false;
async function loterieRegler() {
    if (loterieEnCours) return;
    loterieEnCours = true;
    try {
        await loterieReady;
        const maintenant = new Date();
        const dus = await pool.query(`SELECT DISTINCT tirage FROM loterie_tickets WHERE statut = 'en_attente' AND tirage <= $1`, [maintenant]);
        const creneaux = new Set([loterieDernierTirage(maintenant.getTime()).getTime()]);
        dus.rows.forEach(r => creneaux.add(new Date(r.tirage).getTime()));
        for (const ms of [...creneaux].sort((a, b) => a - b)) {
            const tirage = new Date(ms);
            let numeros;
            const existant = await pool.query(`SELECT numeros FROM loterie_draws WHERE tirage = $1`, [tirage]);
            if (existant.rowCount) {
                numeros = existant.rows[0].numeros;
            } else {
                const ins = await pool.query(
                    `INSERT INTO loterie_draws (tirage, numeros) VALUES ($1, $2) ON CONFLICT (tirage) DO NOTHING RETURNING numeros`,
                    [tirage, magic ? await magic.numerosLoterie(tirage) : tirerLoterie()]
                );
                numeros = ins.rowCount ? ins.rows[0].numeros
                    : (await pool.query(`SELECT numeros FROM loterie_draws WHERE tirage = $1`, [tirage])).rows[0].numeros;
            }
            const tickets = await pool.query(`SELECT id, phone, boules, mise, created_at FROM loterie_tickets WHERE tirage = $1 AND statut = 'en_attente'`, [tirage]);
            for (const t of tickets.rows) {
                const trouvees = t.boules.filter(n => numeros.includes(n)).length;
                const mult = (PARI_REGLES.loterie.multiplicateurs[t.boules.length] || {})[trouvees] || 0;
                const gain = Math.floor(Number(t.mise) * mult);
                /* Le ticket est marqué AVANT de créditer : impossible de payer deux fois */
                const maj = await pool.query(
                    `UPDATE loterie_tickets SET statut = $1, correspondances = $2, gain = $3 WHERE id = $4 AND statut = 'en_attente' RETURNING id`,
                    [gain > 0 ? 'gagne' : 'perdu', trouvees, gain, t.id]
                );
                if (maj.rowCount && gain > 0) {
                    await giveWinningPoints(t.phone, gain, 'Gain loterie');
                    await emitWalletUpdate(t.phone);
                }
                if (maj.rowCount && gain <= 0) gainGO('perdu', t.mise, 'loterie:' + t.id);
                if (maj.rowCount && gain <= 0 && magic) { /* boule magique : 3 % rendus sur un ticket perdu */
                    magic.rembourser({ phone: t.phone, mise: t.mise, ref: 'loterie:' + t.id, jeu: 'Loterie', at: t.created_at }).catch(e => console.error('Boule magique loterie :', e.message));
                }
            }
        }
    } catch (e) {
        console.error('Loterie (tirage) :', e.message);
    } finally {
        loterieEnCours = false;
    }
}
loterieReady.then(() => { loterieRegler(); setInterval(loterieRegler, 3000); }).catch(() => {});

app.get('/api/loterie/etat', async (req, res) => {
    try {
        const player = findPlayerByToken(req.query.token);
        if (!player || !player.phone) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        await loterieReady;
        await loterieRegler();
        const phone = normalizePhone(player.phone);
        const maintenant = new Date();
        const prochain = loterieProchainTirage(maintenant.getTime());
        const tickets = await pool.query(
            `SELECT id, tirage, boules, mise, statut, correspondances, gain FROM loterie_tickets WHERE phone = $1 ORDER BY tirage DESC, id DESC LIMIT 60`, [phone]);
        const tirages = await pool.query(`SELECT tirage, numeros FROM loterie_draws ORDER BY tirage DESC LIMIT 10`);
        res.json({
            success: true,
            now: maintenant.toISOString(),
            prochainTirage: prochain.toISOString(),
            prochaineHeure: loterieHeureKinshasa(prochain),
            mesTickets: tickets.rows.map(t => ({
                id: Number(t.id), tirage: new Date(t.tirage).toISOString(), boules: t.boules, mise: Number(t.mise),
                statut: t.statut, correspondances: t.correspondances, gain: Number(t.gain)
            })),
            derniersTirages: tirages.rows.map(d => ({ tirage: new Date(d.tirage).toISOString(), numeros: d.numeros }))
        });
    } catch (err) {
        console.error('Loterie état :', err.message);
        res.status(500).json({ success: false, error: 'Erreur serveur loterie' });
    }
});

app.post('/api/loterie/miser', async (req, res) => {
    try {
        const { token, boules, mise } = req.body;
        const player = findPlayerByToken(token);
        if (!player || !player.phone) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const montant = Math.floor(Number(mise));
        if (!Number.isFinite(montant) || montant < LOTERIE_MISE_MIN || montant > LOTERIE_MISE_MAX) {
            return res.status(400).json({ success: false, error: `La mise doit être entre ${LOTERIE_MISE_MIN.toLocaleString('fr-FR')} et ${LOTERIE_MISE_MAX.toLocaleString('fr-FR')} points.` });
        }
        const choisies = Array.isArray(boules) ? boules.map(Number) : [];
        const valides = choisies.length >= 1 && choisies.length <= 5
            && choisies.every(n => Number.isInteger(n) && n >= 1 && n <= LOTERIE_BOULES)
            && new Set(choisies).size === choisies.length;
        if (!valides) return res.status(400).json({ success: false, error: `Choisissez entre 1 et 5 boules différentes (1 à ${LOTERIE_BOULES}).` });
        await loterieReady;
        const phone = await ensureWallet(player);
        const tirage = loterieProchainTirage();
        if (tirage.getTime() - Date.now() < 3000) {
            return res.status(400).json({ success: false, error: 'Le tirage est imminent, réessayez dans quelques secondes.' });
        }
        /* Mise débitée et ticket créé dans la MÊME transaction : pas de point perdu si une étape échoue */
        const client = await pool.connect();
        let ticket, points;
        try {
            await client.query('BEGIN');
            const w = await client.query(
                `UPDATE player_wallets SET points = points - $1, total_spent = total_spent + $1, updated_at = CURRENT_TIMESTAMP WHERE phone = $2 AND points >= $1 RETURNING points`,
                [montant, phone]);
            if (!w.rowCount) throw new Error('Solde de points insuffisant');
            points = Number(w.rows[0].points);
            await client.query(`INSERT INTO point_transactions (phone, type, points, reason) VALUES ($1, 'debit', $2, 'Mise loterie')`, [phone, montant]);
            const t = await client.query(
                `INSERT INTO loterie_tickets (phone, tirage, boules, mise) VALUES ($1, $2, $3, $4) RETURNING id, tirage`,
                [phone, tirage, choisies.slice().sort((a, b) => a - b), montant]);
            ticket = t.rows[0];
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
        planifierBonusMises(phone);
        await emitWalletUpdate(phone);
        res.json({
            success: true,
            ticket: { id: Number(ticket.id), tirage: new Date(ticket.tirage).toISOString(), boules: choisies, mise: montant },
            wallet: { points }
        });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

/*========================================================AVIATOR (manches communes à tous les joueurs)========================================================
Le point de crash est tiré par le serveur au début de chaque manche et n'est JAMAIS envoyé avant l'explosion.
Réglages : modifie seulement l'objet AVIATOR ci-dessous.
  edge = avantage de la maison (0.04 = les joueurs récupèrent en moyenne 96 % de leurs mises à long terme)
========================================================*/
const AVIATOR = {
    croissance: 0.1,          /* le multiplicateur suit exp(croissance × secondes) : 1000x au bout d'environ 69 s */
    miseMin: 50,
    miseMax: 100000,
    delaiMisesMs: 12000,      /* durée de la phase avant décollage (8 s pour miser + 4 s de mises fermées) */
    fermetureMisesMs: 4000,   /* les mises ferment 4 s avant le décollage, pour tout le monde */
    pauseApresCrashMs: 4000,  /* pause avant la manche suivante */
    crashMax: 1000,
    edge: 0.04
};
let aviatorManche = { phase: 'betting', crashPoint: 1, startedAt: 0, endsAt: 0, mises: new Map(), num: 0 };
let aviatorNumero = 0;
const aviatorPidVersPhone = new Map(); /* identifiant public (affiché) -> numéro, pour servir la photo de profil */

function aviatorPid(phone) {
    const h = crypto.createHash('sha256').update('pid:' + String(phone)).digest();
    return String(10000 + (h.readUInt32BE(0) % 90000));
}
function aviatorTotalMises(m) {
    let t = 0; m.mises.forEach(x => { if (!x.attente) t += x.mise; });
    return t;
}
function aviatorClassement(m, final) {
    const mult = m.phase === 'flying' ? aviatorMultiplicateur(m) : 0;
    const lignes = [];
    m.mises.forEach(x => {
        if (x.attente) return;
        let net;
        if (x.retire) net = x.gain - x.mise;
        else if (m.phase === 'flying' && !final) net = Math.floor(x.mise * mult) - x.mise;
        else return; /* perdant : pas dans le classement */
        if (net > 0) lignes.push({ pid: x.pid, prenom: x.prenom, gain: net, encaisse: !!x.retire });
    });
    lignes.sort((a, b) => b.gain - a.gain);
    return lignes.slice(0, 5).map((l, i) => Object.assign({ rang: i + 1 }, l));
}
function aviatorEmettreMises() {
    const m = aviatorManche;
    io.emit('aviator:mises', { total: aviatorTotalMises(m), joueurs: Array.from(m.mises.values()).filter(x => !x.attente).length });
}
const aviatorHistorique = [];
function aviatorTirerCrash() {
    const r = crypto.randomInt(0, 1000000000) / 1000000000; /* dans [0, 1) */
    const brut = (1 - AVIATOR.edge) / (1 - r);
    return Math.min(AVIATOR.crashMax, Math.max(1, Math.floor(brut * 100) / 100));
}
function aviatorMultiplicateur(m, maintenant = Date.now()) {
    return Math.floor(Math.exp(AVIATOR.croissance * (maintenant - m.startedAt) / 1000) * 100) / 100;
}
function aviatorEtatPublic() {
    const m = aviatorManche;
    return {
        phase: m.phase, serverNow: Date.now(), croissance: AVIATOR.croissance,
        endsAt: m.endsAt, startedAt: m.startedAt, history: aviatorHistorique.slice(0, 12),
        crashPoint: m.phase === 'crashed' ? m.crashPoint : undefined,
        manche: m.num, total: aviatorTotalMises(m),
        classement: m.phase === 'betting' ? [] : aviatorClassement(m, m.phase === 'crashed')
    };
}
function aviatorNouvelleManche() {
    aviatorNumero++;
    aviatorManche = { phase: 'betting', crashPoint: aviatorTirerCrash(), startedAt: 0, endsAt: Date.now() + AVIATOR.delaiMisesMs, mises: new Map(), num: aviatorNumero, uid: crypto.randomUUID() };
    io.emit('aviator:betting', aviatorEtatPublic());
    if (magic) magic.aviatorNouvelleManche(aviatorManche); /* boule magique : annonce 3 s avant le décollage */
    setTimeout(aviatorDecoller, AVIATOR.delaiMisesMs);
}
function aviatorDecoller() {
    const m = aviatorManche;
    m.phase = 'flying';
    m.startedAt = Date.now();
    io.emit('aviator:flight', aviatorEtatPublic());
    const boucle = setInterval(() => {
        if (aviatorManche !== m || m.phase !== 'flying') { clearInterval(boucle); return; }
        io.emit('aviator:board', { classement: aviatorClassement(m, false), total: aviatorTotalMises(m) });
    }, 700);
    const dureeMs = Math.max(400, Math.ceil(Math.log(Math.max(m.crashPoint, 1)) / AVIATOR.croissance * 1000));
    setTimeout(() => aviatorCrash(m), dureeMs);
}
function aviatorCrash(m) {
    if (aviatorManche !== m || m.phase !== 'flying') return;
    m.phase = 'crashed';
    m.mises.forEach((x, phone) => { if (!x.attente && !x.retire) gainGO('perdu', x.mise, `aviator:${m.uid}:${phone}`); }); /* mises perdues sur ce crash */
    if (magic) magic.aviatorCrash(m); /* boule magique : 3 % rendus aux abonnés qui perdent */
    aviatorHistorique.unshift(m.crashPoint);
    if (aviatorHistorique.length > 30) aviatorHistorique.length = 30;
    io.emit('aviator:crash', { serverNow: Date.now(), history: aviatorHistorique.slice(0, 12), crashPoint: m.crashPoint, classement: aviatorClassement(m, true), total: aviatorTotalMises(m), manche: m.num });
    setTimeout(aviatorNouvelleManche, AVIATOR.pauseApresCrashMs);
}
io.on('connection', socket => { socket.emit('aviator:state', aviatorEtatPublic()); });
databaseReady.then(() => aviatorNouvelleManche()).catch(() => {});

app.post('/api/aviator/miser', async (req, res) => {
    try {
        const player = findPlayerByToken(req.body.token);
        if (!player || !player.phone) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const m = aviatorManche;
        if (m.phase !== 'betting' || Date.now() >= m.endsAt - AVIATOR.fermetureMisesMs) {
            return res.status(400).json({ success: false, error: 'Les mises sont fermées (4 s avant le décollage). Attendez la prochaine manche.' });
        }
        const montant = Math.floor(Number(req.body.mise));
        if (!Number.isFinite(montant) || montant < AVIATOR.miseMin || montant > AVIATOR.miseMax) {
            return res.status(400).json({ success: false, error: `La mise doit être entre ${AVIATOR.miseMin.toLocaleString('fr-FR')} et ${AVIATOR.miseMax.toLocaleString('fr-FR')} points.` });
        }
        const phone = await ensureWallet(player);
        if (m.mises.has(phone)) return res.status(400).json({ success: false, error: 'Vous avez déjà misé sur cette manche.' });
        const pid = aviatorPid(phone); aviatorPidVersPhone.set(pid, phone);
        m.mises.set(phone, { mise: montant, retire: false, gain: 0, attente: true, pid, prenom: String(player.firstname || 'Joueur').slice(0, 20) }); /* réservé avant le débit : pas de double mise */
        let wallet;
        try {
            wallet = await spendPoints(phone, montant, 'Mise aviator');
        } catch (err) {
            m.mises.delete(phone);
            throw err;
        }
        m.mises.get(phone).attente = false;
        aviatorEmettreMises();
        await emitWalletUpdate(phone);
        res.json({ success: true, wallet: { points: Number(wallet.points) } });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});

app.post('/api/aviator/retirer', async (req, res) => {
    let mise = null;
    try {
        const player = findPlayerByToken(req.body.token);
        if (!player || !player.phone) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const phone = normalizePhone(player.phone);
        const m = aviatorManche;
        mise = m.mises.get(phone);
        if (!mise || mise.attente) return res.status(400).json({ success: false, error: 'Aucune mise active sur cette manche.' });
        if (mise.retire) return res.status(409).json({ success: false, error: 'Vous avez déjà retiré votre gain.' });
        const mult = aviatorMultiplicateur(m);
        if (m.phase !== 'flying') {
            return res.status(400).json({ success: false, error: 'Le retrait est possible seulement pendant le vol.' });
        }
        if (!(mult < m.crashPoint)) {
            return res.status(400).json({ success: false, error: "Trop tard : l'avion a déjà explosé." });
        }
        mise.retire = true; /* marqué avant le crédit : impossible de retirer deux fois */
        const gain = Math.floor(mise.mise * mult);
        mise.gain = gain;
        const wallet = await giveWinningPoints(phone, gain, 'Gain aviator');
        io.emit('aviator:board', { classement: aviatorClassement(m, false), total: aviatorTotalMises(m) });
        await emitWalletUpdate(phone);
        res.json({ success: true, gain, multiplicateur: mult, wallet: { points: Number(wallet.points) } });
    } catch (err) {
        if (mise) mise.retire = false;
        res.status(400).json({ success: false, error: err.message });
    }
});


app.post('/api/aviator/annuler', async (req, res) => {
    /* L'annulation d'une mise n'existe plus : une mise est définitive. */
    return res.status(400).json({ success: false, error: "Une mise ne peut pas être annulée." });
    let mise = null;
    try {
        const player = findPlayerByToken(req.body.token);
        if (!player || !player.phone) return res.status(404).json({ success: false, error: 'Joueur introuvable' });
        const phone = normalizePhone(player.phone);
        const m = aviatorManche;
        mise = m.mises.get(phone);
        if (!mise || mise.attente) return res.status(400).json({ success: false, error: 'Aucune mise à annuler.' });
        if (m.phase !== 'betting' || m.endsAt - Date.now() <= AVIATOR_ANNULATION_MS) {
            return res.status(400).json({ success: false, error: "Trop tard : on ne peut plus annuler dans les 2 secondes avant le lancement." });
        }
        m.mises.delete(phone); /* retirée avant le remboursement : impossible d'annuler deux fois */
        const client = await pool.connect();
        let points;
        try {
            await client.query('BEGIN');
            const w = await client.query(
                `UPDATE player_wallets SET points = points + $1, total_spent = GREATEST(0, total_spent - $1), updated_at = CURRENT_TIMESTAMP WHERE phone = $2 RETURNING points`,
                [mise.mise, phone]);
            if (!w.rowCount) throw new Error('Joueur introuvable');
            points = Number(w.rows[0].points);
            await client.query(`INSERT INTO point_transactions (phone, type, points, reason) VALUES ($1, 'credit', $2, 'Remboursement mise aviator')`, [phone, mise.mise]);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            m.mises.set(phone, mise); /* échec : la mise reste valable */
            throw err;
        } finally {
            client.release();
        }
        aviatorEmettreMises();
        await emitWalletUpdate(phone);
        res.json({ success: true, rembourse: mise.mise, wallet: { points } });
    } catch (err) {
        res.status(400).json({ success: false, error: err.message });
    }
});
app.get('/api/avatar/:pid', async (req, res) => {
    try {
        const phone = aviatorPidVersPhone.get(String(req.params.pid));
        if (!phone) return res.status(404).end();
        const r = await pool.query(`SELECT image FROM player_avatars WHERE phone=$1`, [phone]);
        if (!r.rows[0]) return res.status(404).end();
        const mm = /^data:(image\/[a-z]+);base64,(.+)$/.exec(r.rows[0].image);
        if (!mm) return res.status(404).end();
        res.set('Content-Type', mm[1]); res.set('Cache-Control', 'public, max-age=300');
        res.send(Buffer.from(mm[2], 'base64'));
    } catch (e) { res.status(404).end(); }
});

/*========================================================NOTIFICATIONS PUSH (joueurs + admin)========================================================*/
try {
    require('./billard-paris').installer({ app, pool, databaseReady, findPlayerByToken, ensureWallet, spendPoints, giveWinningPoints, emitWalletUpdate, gainGO });
    require('./duels').installer({ gainGO, app, io, pool, databaseReady, findPlayerByToken, normalizePhone, emitWalletUpdate, players: () => fullGamePlayers, E: { initializeMatchState, checkMorpionWinner, p4Winner, p4FreeRow, chessValidMove, chessAllMoves, chessColor } });
    notifierPush = require('./push').installer({ app, pool, databaseReady, requireAdmin, findPlayerByToken, normalizePhone, adminKey: ADMIN_KEY });
} catch (e) { console.error('Push désactivé :', e.message); }

/*========================================================BOULE MAGIQUE (abonnements + prédictions)========================================================*/
try {
    magic = require('./boule-magique').installer({
        gainGO, app, io, pool, databaseReady, normalizePhone, findPlayerByToken, ensureWallet, emitWalletUpdate,
        tirerLoterie, LOTERIE_BOULES, loterieProchainTirage, footDayBounds, isPlayerInMatch, formeJoueur, forceDepuisForme, nomAffiche, NOM_JEU,
        getTournament: () => tournament,
        getAviatorManche: () => aviatorManche,
        aviatorHistorique
    });
} catch (e) { console.error('Boule magique désactivée :', e.message); }

/*========================================================COMPTES PARTENAIRES (module isolé, migrations additives)========================================================*/
try {
    require('./partner').installer({ app, pool, databaseReady, findPlayerByToken, ensureWallet, emitWalletUpdate, requireAdmin });
} catch (e) { console.error('Module partenaires désactivé :', e.message); }

/*========================================================ACHAT DE POINTS PAR SMS DE TRANSACTION========================================================*/
try {
    require('./paiement-sms').installer({ app, express, pool, databaseReady, requireAdmin, normalizePhone, findPlayerByToken, ensureWallet, emitWalletUpdate });
} catch (e) { console.error('Achat par SMS désactivé :', e.message); }

/*========================================================PORT========================================================*/
const PORT = process.env.PORT || 3001;
(async()=>{
    try {
        await waitForDatabase();
        server.listen(PORT,()=>{
            console.log(`✅ Serveur sur http://localhost:${PORT}`);
            if (ADMIN_KEY === 'CHANGE-MOI-ADMIN') console.warn('⚠️ ADMIN_KEY par défaut : définis la variable ADMIN_KEY sur Render !');
            console.log('✅ PostgreSQL prêt et état restauré');
            console.log('Heure serveur Kinshasa:',new Date().toLocaleString('fr-FR',{timeZone:'Africa/Kinshasa'}));
        });
    } catch(err) {
        console.error('❌ Démarrage annulé : PostgreSQL indisponible.',err.message);
        process.exit(1);
    }
})();


