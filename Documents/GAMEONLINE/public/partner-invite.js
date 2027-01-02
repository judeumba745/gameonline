(function(){
  try {
    var token=localStorage.getItem('gameonline_token'); if(!token) return;
    fetch('/api/partner/invitation?token='+encodeURIComponent(token),{cache:'no-store'}).then(function(r){return r.json()}).then(function(d){
      if(!d||!d.success||!d.show||document.getElementById('goPartnerInvite'))return;
      var box=document.createElement('div');box.id='goPartnerInvite';box.style.cssText='position:fixed;inset:0;background:#000d;z-index:30000;display:flex;align-items:center;justify-content:center;padding:18px;font-family:Arial';
      box.innerHTML='<div style="width:100%;max-width:390px;background:#111;border:2px solid #ffcc00;border-radius:16px;padding:20px;color:#fff;text-align:center"><div style="font-size:34px">🤝</div><h2 style="color:#ffcc00">Deviens partenaire GAMEONLINE</h2><p style="line-height:1.5;color:#ddd">Vous pouvez parrainer des tournois ou proposer vos propres jeux sur GAMEONLINE. Vous gardez votre compte joueur et tes activités habituelles.</p><p style="font-size:12px;color:#aaa">L’activation de la licence coûte 50 000 points. Vous pouvez lire le contrat avant de décider.</p><button id="goPartnerYes" style="width:100%;padding:12px;background:#ffcc00;border:0;border-radius:9px;font-weight:bold;margin:5px 0">Confirmer et lire le contrat</button><button id="goPartnerNo" style="width:100%;padding:12px;background:#333;color:#fff;border:0;border-radius:9px;margin:5px 0">Annuler</button></div>';
      document.body.appendChild(box);
      function choix(c){fetch('/api/partner/invitation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token,choice:c})}).finally(function(){if(c==='confirm')location.href='/partenaire.html?contract=1';else box.remove()})}
      document.getElementById('goPartnerYes').onclick=function(){choix('confirm')};document.getElementById('goPartnerNo').onclick=function(){choix('cancel')};
    }).catch(function(){});
  }catch(e){}
})();

/* Jeux partenaires dans les onglets IA et Tournoi, et poignée de main réservée aux partenaires */
(function(){
  var token=localStorage.getItem('gameonline_token');
  var main=document.getElementById('goPartnerBtn');
  if(main){
    main.style.setProperty('display','none','important');
    main.onclick=function(){location.href='/partenaire.html?jeu=1'};
    fetch('/api/partner/state?token='+encodeURIComponent(token||''),{cache:'no-store'}).then(function(r){return r.json()}).then(function(d){if(d.isPartner)main.style.removeProperty('display')}).catch(function(){});
  }
  function ouvrir(g){
    if(g.prix&&!confirm('Une partie de « '+g.title+' » coûte '+g.prix+' pts. Continuer ?'))return;
    fetch('/api/partner/jouer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token,id:g.id,prix:g.prix})}).then(function(r){return r.json()}).then(function(d){
      if(!d.success)return alert(d.error);
      var f=document.createElement('div');f.style.cssText='position:fixed;inset:0;z-index:31000;background:#000;display:flex;flex-direction:column';
      var x=document.createElement('button');x.textContent='✕ Fermer';x.style.cssText='padding:12px;background:#ffcc00;border:0;font-weight:bold';x.onclick=function(){f.remove()};
      var i=document.createElement('iframe');i.setAttribute('sandbox',d.externe?'allow-scripts allow-same-origin':'allow-scripts');i.src=d.url;i.style.cssText='flex:1;border:0;background:#fff';
      f.append(x,i);document.body.appendChild(f);
    }).catch(function(){alert('Connexion impossible.')});
  }
  fetch('/api/partner/catalogue',{cache:'no-store'}).then(function(r){return r.json()}).then(function(d){
    [['tab-ia',function(g){return g.sections.some(function(s){return s!=='tournoi'})}],['tab-tournoi',function(g){return g.sections.indexOf('tournoi')>=0}]].forEach(function(o){
      var zone=document.getElementById(o[0]);if(!zone)return;
      (d.games||[]).filter(o[1]).forEach(function(g){
        var b=document.createElement('button');b.textContent='🤝 '+g.title+(g.prix?' · '+g.prix+' pts':' · gratuit');b.style.cssText='display:block;width:100%;margin:8px 0;padding:16px;background:#151515;color:#fff;border:1px solid #ffcc00;border-radius:12px;font-weight:bold';
        b.onclick=function(){ouvrir(g)};zone.appendChild(b);
      });
    });
  }).catch(function(){});
})();
