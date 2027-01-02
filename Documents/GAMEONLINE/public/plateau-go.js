/* Plateaux de jeu au style GameOnline (dames, échecs, morpion, puissance 4).
   Utilisé par les terrains de duel (duel-ami.js) et par les pages de tournoi (tournoi-jeu.js).
   Ce fichier ne fait QUE dessiner : toutes les règles et tous les coups sont vérifiés par le serveur. */
(function () {
  if (window.GOPlateau) return;
  var PIECES = { k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F' };
  var TAILLE = { dame: 10, echecs: 8, morpion: 3, puissance4: 7 };

  var css = '' +
  '.gp{width:min(94vw,470px,66vh);margin:10px auto;padding:9px;border-radius:20px;box-sizing:border-box;' +
    'background:linear-gradient(145deg,rgba(16,52,28,.96),rgba(3,10,6,.98) 60%);border:1.5px solid #13803a;' +
    'box-shadow:0 0 22px rgba(0,255,102,.22),inset 0 0 18px rgba(0,255,102,.07)}' +
  '.gp-g{display:grid;gap:0;border-radius:12px;overflow:hidden;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent}' +
  '.gp-c{position:relative;aspect-ratio:1;display:flex;align-items:center;justify-content:center;font-style:normal;line-height:1;cursor:pointer;box-sizing:border-box}' +
  /* bois (dames / échecs) */
  '.gp-l{background:linear-gradient(135deg,#f3dfb2,#e0c48a)}' +
  '.gp-d{background:linear-gradient(135deg,#8a5a2e,#64391a)}' +
  '.gp-sel{box-shadow:inset 0 0 0 3px #ffd21a,inset 0 0 16px rgba(255,210,26,.85)!important}' +
  '.gp-last{box-shadow:inset 0 0 0 2px rgba(45,255,122,.65)}' +
  '.gp-dest:after{content:"";position:absolute;width:30%;height:30%;border-radius:50%;background:rgba(45,255,122,.9);box-shadow:0 0 10px #2dff7a}' +
  '.gp-dest.gp-occ:after{width:86%;height:86%;background:transparent;border:3px solid #2dff7a;box-shadow:0 0 10px #2dff7a}' +
  /* pions de dames */
  '.gp-p{width:78%;height:78%;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:min(5.4vw,24px);color:#ffe27a;' +
    'box-shadow:0 3px 6px rgba(0,0,0,.65),inset 0 -4px 7px rgba(0,0,0,.35),inset 0 3px 5px rgba(255,255,255,.4);border:2px solid rgba(255,255,255,.55)}' +
  '.gp-p:before{content:"";position:absolute;width:52%;height:52%;border-radius:50%;border:2px solid rgba(255,255,255,.35)}' +
  '.gp-red{background:radial-gradient(circle at 35% 30%,#ff8f8f,#d71f2e 55%,#8c0714)}' +
  '.gp-blue{background:radial-gradient(circle at 35% 30%,#8cc2ff,#1f6be0 55%,#0b2f86)}' +
  '.gp-yel{background:radial-gradient(circle at 35% 30%,#fff3a6,#ffd21a 55%,#b88a00)}' +
  '.gp-k{position:relative;z-index:1;text-shadow:0 0 6px #000}' +
  /* pièces d'échecs */
  '.gp-e{font-size:min(8.4vw,40px);font-variant-emoji:text;text-shadow:0 0 1px #000,0 0 2px #000,0 2px 3px rgba(0,0,0,.6)}' +
  '.gp-wh{color:#fff;-webkit-text-stroke:1px #222}' +
  '.gp-bk{color:#161616;text-shadow:0 0 2px #fff,0 0 3px rgba(255,255,255,.7)}' +
  /* morpion */
  '.gp-m{background:#07140c;border:1px solid #145a2c;font-size:min(16vw,76px);font-weight:900}' +
  '.gp-m.gp-x{color:#ff4d6d;text-shadow:0 0 14px #ff4d6d}' +
  '.gp-m.gp-o{color:#ffd21a;text-shadow:0 0 14px #ffd21a}' +
  '.gp-m:active{background:#0c2214}' +
  /* puissance 4 */
  '.gp-g.gp-p4{background:linear-gradient(180deg,#1f6be0,#0b3f9c);padding:6px;gap:5px;border-radius:14px;box-shadow:inset 0 0 14px rgba(0,0,0,.45)}' +
  '.gp-h{background:radial-gradient(circle at 50% 40%,#04120a,#010603);border-radius:50%;box-shadow:inset 0 3px 6px rgba(0,0,0,.8)}' +
  '.gp-h b{width:88%;height:88%;border-radius:50%;display:block;box-shadow:inset 0 -5px 8px rgba(0,0,0,.35),inset 0 4px 6px rgba(255,255,255,.35)}' +
  '.gp-h b.gp-red{background:radial-gradient(circle at 35% 30%,#ff9a9a,#e32636 60%,#8c0714)}' +
  '.gp-h b.gp-yel{background:radial-gradient(circle at 35% 30%,#fff3a6,#ffd21a 60%,#b88a00)}' +
  '.gp-h.gp-last b{outline:3px solid #2dff7a;outline-offset:-2px}' +
  /* bandeau de tour */
  '.gp-turn{margin:8px auto 2px;max-width:470px;padding:11px 14px;border-radius:16px;text-align:center;font-weight:800;font-size:16px;' +
    'background:#0b1a11;border:1.5px solid #13803a;color:#cfe9d8}' +
  '.gp-turn.me{background:linear-gradient(180deg,#19d65d,#079a3b);color:#fff;border-color:#2dff7a;box-shadow:0 0 18px rgba(0,255,102,.55);animation:gpPulse 1.6s infinite}' +
  '@keyframes gpPulse{50%{box-shadow:0 0 30px rgba(0,255,102,.9)}}';

  function injecter() {
    if (document.getElementById('gp-css')) return;
    var s = document.createElement('style'); s.id = 'gp-css'; s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  }
  injecter();

  /* board : tableau tel que renvoyé par le serveur ; o = { sel, dest:[], last:[] } (indices de cases ; colonnes pour puissance 4) */
  function grille(game, b, o) {
    o = o || {}; injecter();
    var n = TAILLE[game], sel = o.sel, dest = o.dest || [], last = o.last || [];
    var plat = game === 'puissance4' ? [].concat.apply([], b) : b, out = '';
    plat.forEach(function (v, i) {
      var k = game === 'puissance4' ? i % 7 : i, cls = 'gp-c', inner = '';
      if (game === 'dame' || game === 'echecs') {
        cls += ((Math.floor(i / n) + i) % 2 ? ' gp-d' : ' gp-l');
        if (last.indexOf(i) > -1) cls += ' gp-last';
        if (sel === i) cls += ' gp-sel';
        if (dest.indexOf(i) > -1) { cls += ' gp-dest'; if (v) cls += ' gp-occ'; }
        if (v) {
          if (game === 'dame') inner = '<div class="gp-p ' + (v % 2 ? 'gp-red' : 'gp-blue') + '">' + (v > 2 ? '<span class="gp-k">\u265B\uFE0E</span>' : '') + '</div>';
          else inner = '<span class="gp-e ' + (v === v.toUpperCase() ? 'gp-wh' : 'gp-bk') + '">' + PIECES[v.toLowerCase()] + '\uFE0E</span>';
        }
      } else if (game === 'morpion') {
        cls += ' gp-m' + (v ? (v === 'X' ? ' gp-x' : ' gp-o') : ''); inner = v || '';
      } else {
        cls += ' gp-h' + (last.indexOf(i) > -1 ? ' gp-last' : '');
        if (v) inner = '<b class="' + (v === 'red' ? 'gp-red' : 'gp-yel') + '"></b>';
      }
      out += '<i class="' + cls + '" data-c="' + k + '">' + inner + '</i>';
    });
    return '<div class="gp"><div class="gp-g' + (game === 'puissance4' ? ' gp-p4' : '') + '" style="grid-template-columns:repeat(' + n + ',1fr)">' + out + '</div></div>';
  }

  /* cases qui ont changé entre deux états : sert à montrer le dernier coup */
  function dernier(game, avant, apres) {
    if (!avant || !apres) return [];
    var a = game === 'puissance4' ? [].concat.apply([], avant) : avant, b = game === 'puissance4' ? [].concat.apply([], apres) : apres, d = [];
    b.forEach(function (v, i) { if (a[i] !== v) d.push(i); });
    return d.length > 4 ? [] : d;
  }
  window.GOPlateau = { grille: grille, dernier: dernier, taille: TAILLE };
})();
