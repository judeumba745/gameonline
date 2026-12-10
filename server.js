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
const ADMIN_KEY = process.env.ADMIN_KEY || 'CHANGE-MOI-ADMIN';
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
    return fullGamePlayers.find( p => String(p.id) === String(token) ) || null;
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
            throw new Error( 'Tu as déjà une partie active pour ce jeu' );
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
        m.datetime = new Date(r.datetime).toISOString(); m.played = r.played; m.started = r.started; m.winner = r.winner;
        m.connectedPlayers = new Set(); m.aiReplaced = Array.isArray(m.aiReplaced) ? m.aiReplaced : [];
        return m;
    });
    if (tournament.status === 'running') {
        tournament.matches.filter(m => !m.played && m.started && aiSide(m) === m.state?.currentPlayer).forEach(scheduleAIMove);
    }
    console.log(`♻️ Tournoi restauré depuis PostgreSQL : round ${tournament.currentRound}, ${tournament.players.length} joueurs, ${tournament.matches.length} matchs.`);
}

async function persistTournament() {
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
                   
