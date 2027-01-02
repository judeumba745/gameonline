'use strict';
const crypto = require('crypto');
const https = require('https');
const dns = require('dns');
const net = require('net');

const prive = ip => net.isIPv4(ip)
  ? /^(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|2[3-5]\d)\./.test(ip)
  : !/^[23]/.test(ip); // IPv6 : adresses publiques seulement
// Vérifie qu'un lien https répond bien avec une page de jeu (jamais vers une adresse interne)
function verifierLien(lien, monHote, sauts = 0) {
  return new Promise((ok, ko) => {
    let u; try { u = new URL(lien); } catch { return ko(new Error('Lien invalide.')); }
    const h = u.hostname.replace(/^\[|\]$/g, '');
    if (u.protocol !== 'https:' || u.port || u.username || net.isIP(h) || u.host === monHote) return ko(new Error('Il faut un lien https vers votre propre site de jeu.'));
    const lookup = (nom, opts, cb) => dns.lookup(nom, { all: true }, (e, a) => {
      if (e || !a.length || a.some(x => prive(x.address))) return cb(e || new Error('Adresse refusée.'));
      opts.all ? cb(null, a) : cb(null, a[0].address, a[0].family);
    });
    const req = https.get(u, { lookup, timeout: 8000 }, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && sauts < 3) {
        r.destroy(); return verifierLien(new URL(r.headers.location, u).href, monHote, sauts + 1).then(ok, ko);
      }
      if (r.statusCode !== 200 || !String(r.headers['content-type']).includes('text/html')) { r.destroy(); return ko(new Error('Ce lien n\u2019ouvre pas une page de jeu.')); }
      let page = '', fini = false;
      const juger = () => { if (fini) return; fini = true; /<(canvas|script|iframe)/i.test(page) ? ok(u.href) : ko(new Error('Aucun jeu détecté sur ce lien.')); };
      r.on('data', d => { page += d; if (page.length > 500000) { juger(); r.destroy(); } });
      r.on('end', juger);
    });
    const limite = setTimeout(() => req.destroy(new Error('Le lien répond trop lentement.')), 15000);
    req.on('close', () => clearTimeout(limite));
    req.on('timeout', () => req.destroy(new Error('Le lien ne répond pas.')));
    req.on('error', ko);
  });
}

function installer({ app, pool, databaseReady, findPlayerByToken, ensureWallet, emitWalletUpdate, requireAdmin }) {
  const CONTRACT_VERSION = '1.1';
  const ACTIVATION_FEE = 50000;
  const GAME_MONTHLY_FEE = 30000;
  const GRACE_DAYS = 7;
  const SECTIONS = new Set(['challenge', 'ia', 'paris', 'tournoi']);

  const ready = Promise.resolve(databaseReady).then(async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS partners (
      user_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'active', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS partner_contract_acceptances (
      id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL, contract_version TEXT NOT NULL,
      accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(user_id, contract_version)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS partner_invitations (
      id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL, invite_day DATE NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, invite_day)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS partner_transactions (
      id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL,
      points BIGINT NOT NULL, reference TEXT NOT NULL UNIQUE, details JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS partner_games (
      id UUID PRIMARY KEY, user_id TEXT NOT NULL, title VARCHAR(120) NOT NULL,
      description TEXT NOT NULL DEFAULT '', image_url TEXT, sections TEXT[] NOT NULL,
      settings JSONB NOT NULL DEFAULT '{}'::jsonb, status TEXT NOT NULL DEFAULT 'pending_review',
      activated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), next_billing_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '1 month'),
      grace_until TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`ALTER TABLE partner_games ADD COLUMN IF NOT EXISTS game_url TEXT`);
    await pool.query(`ALTER TABLE partner_games ADD COLUMN IF NOT EXISTS game_code TEXT`);
    // Aucune clé étrangère vers users : l'admin doit pouvoir supprimer un joueur (l'historique partenaire reste).
    for (const t of ['partners','partner_contract_acceptances','partner_invitations','partner_transactions','partner_games','partner_sponsorships']) {
      await pool.query(`ALTER TABLE IF EXISTS ${t} DROP CONSTRAINT IF EXISTS ${t}_user_id_fkey`);
    }
    await pool.query(`CREATE INDEX IF NOT EXISTS partner_games_user_idx ON partner_games(user_id)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS partner_sponsorships (
      id UUID PRIMARY KEY, user_id TEXT NOT NULL, tournament_type TEXT NOT NULL,
      tournament_label TEXT NOT NULL, points BIGINT NOT NULL CHECK(points > 0), status TEXT NOT NULL DEFAULT 'confirmed',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  });

  function player(req) {
    const token = req.body?.token || req.query?.token || req.headers.authorization?.replace(/^Bearer\s+/i, '');
    const p = findPlayerByToken(token);
    if (!p || !p.phone) return null;
    return p;
  }
  const fail = (res, status, error) => res.status(status).json({ success: false, error });
  async function debit(user, points, reason, reference, kind, details = {}, commitWork = null) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const w = await client.query('SELECT points FROM player_wallets WHERE phone=$1 FOR UPDATE', [user.phone]);
      if (!w.rowCount) throw new Error('Portefeuille introuvable.');
      if (Number(w.rows[0].points) < points) throw new Error('Points insuffisants.');
      const tx = await client.query(`INSERT INTO partner_transactions(user_id,kind,points,reference,details)
        VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(reference) DO NOTHING RETURNING id`,
        [String(user.id), kind, points, reference, JSON.stringify(details)]);
      if (!tx.rowCount) throw new Error('Cette opération a déjà été enregistrée.');
      const upd = await client.query(`UPDATE player_wallets SET points=points-$1,total_spent=total_spent+$1,updated_at=NOW()
        WHERE phone=$2 AND points >= $1 RETURNING points`, [points, user.phone]);
      if (!upd.rowCount) throw new Error('Solde insuffisant.');
      await client.query(`INSERT INTO point_transactions(phone,type,points,reason) VALUES($1,'debit',$2,$3)`, [user.phone, points, reason]);
      if (commitWork) await commitWork(client);
      await client.query('COMMIT');
      if (emitWalletUpdate) await emitWalletUpdate(user.phone);
      return Number(upd.rows[0].points);
    } catch (e) { await client.query('ROLLBACK'); throw e; }
    finally { client.release(); }
  }

  async function processMonthlyBilling() {
    await ready;
    const lock = await pool.query("SELECT pg_try_advisory_lock(88442211) AS locked");
    if (!lock.rows[0]?.locked) return;
    try {
      const due = await pool.query(`SELECT g.*,u.phone FROM partner_games g JOIN users u ON u.id=g.user_id
        WHERE g.status IN ('active','past_due') AND (g.next_billing_at<=NOW() OR (g.grace_until IS NOT NULL AND g.grace_until<=NOW()))
        ORDER BY g.next_billing_at LIMIT 100`);
      for (const g of due.rows) {
        const graceExpired = !!g.grace_until && new Date(g.grace_until).getTime() <= Date.now();
        const user={id:g.user_id,phone:g.phone};
        const dueKey=new Date(g.next_billing_at).toISOString().replace(/[^0-9]/g,'');
        try {
          await debit(user,GAME_MONTHLY_FEE,`Abonnement mensuel du jeu ${g.title}`,`partner-game-monthly:${g.id}:${dueKey}`,'game_monthly',{gameId:g.id});
          await pool.query(`UPDATE partner_games SET status='active',next_billing_at=next_billing_at+INTERVAL '1 month',grace_until=NULL,updated_at=NOW() WHERE id=$1`,[g.id]);
        } catch(e) {
          if (String(e.message).includes('Points insuffisants')) {
            if (graceExpired) await pool.query(`UPDATE partner_games SET status='expired',updated_at=NOW() WHERE id=$1`,[g.id]);
            else await pool.query(`UPDATE partner_games SET status='past_due',grace_until=COALESCE(grace_until,NOW()+INTERVAL '7 days'),updated_at=NOW() WHERE id=$1`,[g.id]);
          } else { console.error('Facturation partenaire',g.id,e.message); }
        }
      }
    } finally { await pool.query('SELECT pg_advisory_unlock(88442211)'); }
  }
  const billingTimer=setInterval(()=>processMonthlyBilling().catch(e=>console.error('partner billing',e)),6*60*60*1000);
  if (billingTimer.unref) billingTimer.unref();
  ready.then(()=>processMonthlyBilling()).catch(e=>console.error('partner initial billing',e));

  app.get('/api/partner/state', async (req,res) => {
    try {
      await ready; const p=player(req); if(!p) return fail(res,401,'Session joueur invalide.');
      await ensureWallet(p);
      const [partner, wallet, games, sponsors, tx] = await Promise.all([
        pool.query('SELECT * FROM partners WHERE user_id=$1',[String(p.id)]),
        pool.query('SELECT points FROM player_wallets WHERE phone=$1',[p.phone]),
        pool.query('SELECT id,title,description,sections,status,next_billing_at FROM partner_games WHERE user_id=$1 ORDER BY created_at DESC',[String(p.id)]),
        pool.query('SELECT * FROM partner_sponsorships WHERE user_id=$1 ORDER BY created_at DESC LIMIT 30',[String(p.id)]),
        pool.query('SELECT * FROM partner_transactions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50',[String(p.id)])
      ]);
      res.json({success:true, player:{id:p.id,firstname:p.firstname,name:p.name}, isPartner:!!partner.rowCount,
        partnerStatus:partner.rows[0]?.status||null, points:Number(wallet.rows[0]?.points||0), games:games.rows,
        sponsorships:sponsors.rows, transactions:tx.rows, activationFee:ACTIVATION_FEE, monthlyFee:GAME_MONTHLY_FEE, graceDays:GRACE_DAYS});
    } catch(e){ console.error('partner state',e); fail(res,500,'Impossible de charger le compte partenaire.'); }
  });

  app.get('/api/partner/invitation', async(req,res)=>{
    try {
      await ready; const p=player(req); if(!p) return fail(res,401,'Session invalide.');
      const active=await pool.query('SELECT 1 FROM partners WHERE user_id=$1',[String(p.id)]);
      if(active.rowCount) return res.json({success:true,show:false});
      res.json({success:true,show:true});
    } catch(e){console.error(e);fail(res,500,'Invitation indisponible.');}
  });

  app.post('/api/partner/invitation', async(req,res)=>{
    try {
      await ready; const p=player(req); if(!p) return fail(res,401,'Session invalide.');
      const choice=String(req.body.choice||''); if(!['confirm','cancel','later'].includes(choice)) return fail(res,400,'Choix invalide.');
      const day=(await pool.query(`SELECT (NOW() AT TIME ZONE 'Africa/Kinshasa')::date AS d`)).rows[0].d;
      await pool.query(`INSERT INTO partner_invitations(user_id,invite_day,status) VALUES($1,$2,$3)
        ON CONFLICT(user_id,invite_day) DO UPDATE SET status=EXCLUDED.status`,[String(p.id),day,choice]);
      res.json({success:true,choice,contractRequired:choice==='confirm'});
    }catch(e){console.error(e);fail(res,500,'Enregistrement impossible.');}
  });

  app.post('/api/partner/activate', async(req,res)=>{
    try {
      await ready; const p=player(req); if(!p) return fail(res,401,'Session invalide.');
      if(req.body.accepted!==true || req.body.contractVersion!==CONTRACT_VERSION) return fail(res,400,'Le contrat doit être lu et accepté.');
      const existing=await pool.query('SELECT status FROM partners WHERE user_id=$1',[String(p.id)]);
      if(existing.rowCount) return fail(res,409,'Ce compte est déjà partenaire.');
      const balance=await debit(p,ACTIVATION_FEE,'Activation licence partenaire GAMEONLINE',`partner-activation:${p.id}`,'activation',{contractVersion:CONTRACT_VERSION},async client=>{
        await client.query('INSERT INTO partner_contract_acceptances(user_id,contract_version) VALUES($1,$2) ON CONFLICT DO NOTHING',[String(p.id),CONTRACT_VERSION]);
        await client.query(`INSERT INTO partners(user_id,status) VALUES($1,'active') ON CONFLICT(user_id) DO NOTHING`,[String(p.id)]);
      });
      res.json({success:true,points:balance,message:'Compte partenaire activé.'});
    }catch(e){console.error('partner activation',e);fail(res,400,e.message||'Activation impossible.');}
  });

  app.post('/api/partner/games', async(req,res)=>{
    try{
      await ready; const p=player(req); if(!p) return fail(res,401,'Session invalide.');
      const pr=await pool.query("SELECT status FROM partners WHERE user_id=$1",[String(p.id)]);
      if(!pr.rowCount||pr.rows[0].status!=='active') return fail(res,403,'Compte partenaire non actif.');
      const title=String(req.body.title||'').trim().slice(0,120), description=String(req.body.description||'').trim().slice(0,3000);
      const sections=Array.isArray(req.body.sections)?[...new Set(req.body.sections.map(x=>String(x).toLowerCase()))]:[];
      if(title.length<2||!sections.length||sections.some(x=>!SECTIONS.has(x))) return fail(res,400,'Nom du jeu et sections valides obligatoires.');
      const prix=Math.floor(Number(req.body.prix));
      if(!Number.isSafeInteger(prix)||prix<0||prix>100000) return fail(res,400,'Prix d\u2019une partie invalide (0 à 100 000 pts).');
      const settings={prix};
      const lien=String(req.body.gameUrl||'').trim(), code=String(req.body.gameCode||'');
      if(!lien===!code.trim()) return fail(res,400,'Donne soit le lien du jeu, soit son code.');
      if(code.length>1000000||(code&&!/<(canvas|script)/i.test(code))) return fail(res,400,'Code HTML de jeu invalide ou trop gros.');
      let url=null;
      if(lien){ try{ url=await verifierLien(lien,req.get('host')); }
        catch(e){ const why=e.code?'Le site ne répond pas.':e.message; return fail(res,400,`${why} Change le lien, ou colle plutôt le code de ton jeu. Aucun point n\u2019a été débité.`); } }
      const id=crypto.randomUUID();
      const balance=await debit(p,50000,`Activation du jeu partenaire ${title}`,`partner-game-create:${id}`,'game_activation',{gameId:id,title,sections},async client=>{
        await client.query(`INSERT INTO partner_games(id,user_id,title,description,image_url,sections,settings,status)
          VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,'active')`,[id,String(p.id),title,description,String(req.body.imageUrl||'').slice(0,1000)||null,sections,JSON.stringify(settings)]);
        await client.query('UPDATE partner_games SET game_url=$1,game_code=$2 WHERE id=$3',[url,code||null,id]);
      });
      res.json({success:true,gameId:id,points:balance,status:'active',message:'Jeu en ligne sur GAMEONLINE.'});
    }catch(e){console.error('partner game create',e);fail(res,400,e.message||'Publication impossible.');}
  });

  app.delete('/api/partner/games/:id', async(req,res)=>{
    try{await ready;const p=player(req);if(!p)return fail(res,401,'Session invalide.');
      const r=await pool.query(`UPDATE partner_games SET status='removed',updated_at=NOW() WHERE id=$1 AND user_id=$2 AND status<>'removed' RETURNING id`,[req.params.id,String(p.id)]);
      if(!r.rowCount)return fail(res,404,'Jeu introuvable.');res.json({success:true});
    }catch(e){console.error(e);fail(res,500,'Suppression impossible.');}
  });

  app.get('/api/partner/catalogue', async(req,res)=>{
    try{await ready;const r=await pool.query(`SELECT g.id,g.title,g.sections,g.settings FROM partner_games g JOIN users u ON u.id=g.user_id
      WHERE g.status IN ('active','past_due') AND (g.game_url IS NOT NULL OR g.game_code IS NOT NULL) ORDER BY g.created_at DESC`);
      res.json({success:true,games:r.rows.map(g=>({id:g.id,title:g.title,sections:g.sections,prix:Number(g.settings?.prix)||0}))});
    }catch(e){console.error(e);fail(res,500,'Catalogue indisponible.');}
  });
  // Billet de 10 minutes : le code d'un jeu ne s'ouvre qu'après le paiement
  const secret=crypto.randomBytes(32);
  const signer=(id,fin)=>crypto.createHmac('sha256',secret).update(id+':'+fin).digest('hex');
  app.post('/api/partner/jouer', async(req,res)=>{
    try{await ready; const p=player(req); if(!p) return fail(res,401,'Session invalide.');
      const g=(await pool.query(`SELECT g.id,g.title,g.settings,g.game_url,g.user_id,u.phone FROM partner_games g JOIN users u ON u.id=g.user_id
        WHERE g.id::text=$1 AND g.status IN ('active','past_due')`,[String(req.body.id)])).rows[0];
      if(!g) return fail(res,404,'Jeu indisponible.');
      const prix=Number(g.settings?.prix)||0;
      if(prix!==Number(req.body.prix)) return fail(res,409,'Le prix a changé, recharge la page.');
      if(prix>0&&String(p.id)!==g.user_id){
        await ensureWallet(p); await ensureWallet({id:g.user_id,phone:g.phone});
        const ref=`partner-play:${crypto.randomUUID()}`;
        await debit(p,prix,`Partie ${g.title}`,ref,'partie',{gameId:g.id},async c=>{
          const up=await c.query('UPDATE player_wallets SET points=points+$1,updated_at=NOW() WHERE phone=$2',[prix,g.phone]);
          if(!up.rowCount) throw new Error('Portefeuille du partenaire introuvable.');
          await c.query(`INSERT INTO point_transactions(phone,type,points,reason) VALUES($1,'credit',$2,$3)`,[g.phone,prix,`Revenu du jeu ${g.title}`]);
          await c.query(`INSERT INTO partner_transactions(user_id,kind,points,reference,details) VALUES($1,'revenu_jeu',$2,$3,'{}'::jsonb)`,[g.user_id,prix,ref+':revenu']);
        });
        if(emitWalletUpdate) await emitWalletUpdate(g.phone);
      }
      const fin=Date.now()+600000;
      res.json({success:true,externe:!!g.game_url,url:g.game_url||`/partner-play/${g.id}?fin=${fin}&sig=${signer(g.id,fin)}`});
    }catch(e){console.error(e);fail(res,400,/Points|Solde/.test(e.message)?e.message:'Impossible de lancer le jeu.');}
  });
  // Code du partenaire : toujours isolé (sandbox), il ne peut pas lire le compte du joueur
  app.get('/partner-play/:id', async(req,res)=>{
    try{await ready; if(!(Number(req.query.fin)>Date.now())||req.query.sig!==signer(req.params.id,req.query.fin)) return res.status(403).send('Lance ce jeu depuis GAMEONLINE.');
      const r=await pool.query(`SELECT game_code FROM partner_games WHERE id::text=$1 AND status IN ('active','past_due')`,[req.params.id]);
      if(!r.rows[0]?.game_code)return res.status(404).send('Jeu introuvable');
      res.set('Content-Security-Policy','sandbox allow-scripts').type('html').send(r.rows[0].game_code);
    }catch(e){console.error(e);res.status(500).send('Erreur');}
  });

  app.get('/api/admin/partners', requireAdmin, async(req,res)=>{
    try{await ready;const r=await pool.query(`SELECT p.user_id,p.status,p.created_at,u.firstname,u.name,u.phone,
      (SELECT COUNT(*) FROM partner_games g WHERE g.user_id=p.user_id AND g.status<>'removed')::int AS games_count,
      (SELECT COALESCE(SUM(points),0) FROM partner_transactions t WHERE t.user_id=p.user_id)::bigint AS spent_points
      FROM partners p JOIN users u ON u.id=p.user_id ORDER BY p.created_at DESC`);res.json({success:true,partners:r.rows});}
    catch(e){console.error(e);fail(res,500,'Erreur de lecture des partenaires.');}
  });
  app.post('/api/admin/partners/games/:id/review', requireAdmin, async(req,res)=>{
    try{await ready;const status=req.body.status;if(!['active','rejected','suspended'].includes(status))return fail(res,400,'Statut invalide.');
      const r=await pool.query(`UPDATE partner_games SET status=$1::text,next_billing_at=CASE WHEN status='pending_review' AND $1::text='active' THEN NOW()+INTERVAL '1 month' ELSE next_billing_at END,updated_at=NOW() WHERE id=$2 AND status<>'removed' RETURNING id,status`,[status,req.params.id]);if(!r.rowCount)return fail(res,404,'Jeu introuvable.');res.json({success:true,game:r.rows[0]});}
    catch(e){console.error(e);fail(res,500,'Validation impossible.');}
  });
  return { ready };
}
module.exports = { installer };
