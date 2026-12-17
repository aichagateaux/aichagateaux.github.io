import { createClient } from "./vendor/supabase.js";
import { SUPABASE_URL, SUPABASE_KEY, DOMAINE } from "./config.js";

const STATUTS=[["recue","Reçue","--s0"],["prep","En préparation","--s1"],["prete","Prête","--s2"],["livree","Livrée","--s3"],["payee","Payée","--s4"]];
const SIDX=Object.fromEntries(STATUTS.map((s,i)=>[s[0],i]));
const ROLES={gerant:"Gérant",reception:"Réceptionniste",livreur:"Livreur"};
const VIEWS={
 gerant:[["jour","Aujourd'hui"],["avenir","À venir"],["toutes","Toutes les commandes"],["clients","Clients"],["bilan","Bilan"],["catalogue","Catalogue"],["equipe","Équipe"]],
 reception:[["jour","Aujourd'hui"],["avenir","À venir"],["toutes","Toutes les commandes"],["clients","Clients"]],
 livreur:[["mes","Mes livraisons"],["faites","Déjà livrées"]]};
const $=i=>document.getElementById(i);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const pad=n=>String(n).padStart(2,"0");
const ymd=d=>d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
const parse=s=>{const[a,b,c]=String(s||"").split("-").map(Number);return new Date(a,(b||1)-1,c||1)};
const eur=n=>Math.round(Number(n)||0).toLocaleString("fr-FR",{maximumFractionDigits:0})+" FCFA";
const total=o=>(Number(o.qte)||0)*(Number(o.prix)||0)+(o.mode!=="retrait"?Number(o.frais)||0:0);
const reste=o=>o.statut==="payee"?0:Math.max(0,total(o)-(Number(o.acompte)||0));
const encaisse=o=>o.statut==="payee"?total(o):Math.min(total(o),Number(o.acompte)||0);
const longDate=s=>parse(s).toLocaleDateString("fr-FR",{weekday:"long",day:"numeric",month:"long"});
const hm=t=>{const d=new Date(t);return pad(d.getHours())+"h"+pad(d.getMinutes())};
const normId=s=>String(s||"").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9._-]/g,"");
const TODAY=ymd(new Date());

let sb=null,session=null,me=null,role=null,view="",orders=[],personnel=[],catalogue=[],editId=null,validId=null,channel=null;
const isLiv=()=>role==="livreur";
const actifs=()=>personnel.filter(p=>p.actif);
const pName=id=>personnel.find(p=>p.id===id)?.nom||"";
const pTel=id=>personnel.find(p=>p.id===id)?.tel||"";
const livreurs=()=>actifs().filter(p=>p.role==="livreur");
const isMine=o=>!!me&&o.livreur===me.id;

function toast(t){const m=$("msg");m.textContent=t;m.classList.add("on");clearTimeout(toast.t);toast.t=setTimeout(()=>m.classList.remove("on"),2600)}
function show(which){for(const k of ["login","setup","gate","app"])$(k).hidden=k!==which;$("state").textContent=""}

$("today").textContent="Commandes et livraisons · "+new Date().toLocaleDateString("fr-FR",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
$("fStat").innerHTML+=STATUTS.map(s=>`<option value="${s[0]}">${s[1]}</option>`).join("");
$("statut").innerHTML=STATUTS.map(s=>`<option value="${s[0]}">${s[1]}</option>`).join("");
$("fDate").value=TODAY;
$("bMois").value=TODAY.slice(0,7);

// ---------- Hors ligne, installation, service worker ----------
const upNet=()=>{$("offline").hidden=navigator.onLine};
addEventListener("online",()=>{upNet();if(me)reloadAll()});addEventListener("offline",upNet);upNet();
let installEvt=null;
addEventListener("beforeinstallprompt",e=>{e.preventDefault();installEvt=e;$("installBtn").hidden=false});
$("installBtn").addEventListener("click",async()=>{if(!installEvt)return;installEvt.prompt();await installEvt.userChoice.catch(()=>{});installEvt=null;$("installBtn").hidden=true});
addEventListener("appinstalled",()=>{$("installBtn").hidden=true;toast("Application installée")});
let swReg=null;
if("serviceWorker" in navigator){navigator.serviceWorker.register("sw.js").then(r=>{swReg=r}).catch(()=>{});
 navigator.serviceWorker.addEventListener("message",e=>{if(e.data?.type==="ouvrir"&&isLiv()){view="mes";render()}})}

// ---------- Démarrage ----------
(async()=>{
 if(!SUPABASE_URL||!SUPABASE_KEY){$("state").textContent="L'application n'est pas encore configurée (adresse du serveur manquante).";return}
 sb=createClient(SUPABASE_URL,SUPABASE_KEY,{auth:{persistSession:true,autoRefreshToken:true,storageKey:"aicha-auth"}});
 const {data}=await sb.auth.getSession();
 session=data.session;
 sb.auth.onAuthStateChange((ev,s)=>{session=s;if(ev==="SIGNED_OUT")leave()});
 if(session)await enter();else await askLogin();
})().catch(e=>{console.error(e);$("state").textContent="Impossible de joindre le serveur. Vérifiez votre connexion puis rechargez la page."});

async function askLogin(){
 let fait=true;
 try{const {data,error}=await sb.rpc("installation_faite");if(!error)fait=!!data}catch(e){}
 show(fait?"login":"setup");
 if(fait)$("lId").focus();
}

$("loginF").addEventListener("submit",async e=>{
 e.preventDefault();$("lErr").hidden=true;
 const id=normId($("lId").value);
 const btn=e.submitter||$("loginF").querySelector("button");btn.disabled=true;
 const {data,error}=await sb.auth.signInWithPassword({email:id+"@"+DOMAINE,password:$("lPw").value});
 btn.disabled=false;
 if(error){$("lErr").textContent=navigator.onLine?"Identifiant ou mot de passe incorrect.":"Pas de connexion internet.";$("lErr").hidden=false;return}
 session=data.session;$("lPw").value="";await enter();
});

$("setupF").addEventListener("submit",async e=>{
 e.preventDefault();const err=t=>{$("sErr").textContent=t;$("sErr").hidden=false};$("sErr").hidden=true;
 const id=normId($("sId").value),pw=$("sPw").value;
 if(id.length<2)return err("Identifiant trop court (lettres et chiffres, sans espace).");
 if(pw.length<6)return err("Le mot de passe doit contenir au moins 6 caractères.");
 if(pw!==$("sPw2").value)return err("Les deux mots de passe ne sont pas identiques.");
 const btn=e.submitter;btn.disabled=true;
 const {data,error}=await sb.functions.invoke("equipe",{body:{action:"init",code:$("sCode").value.trim(),nom:$("sNom").value.trim(),tel:$("sTel").value.trim(),identifiant:id,motdepasse:pw}});
 if(error||data?.erreur){btn.disabled=false;return err(await fnErr(error,data))}
 const r=await sb.auth.signInWithPassword({email:id+"@"+DOMAINE,password:pw});
 btn.disabled=false;
 if(r.error)return err("Compte créé, mais la connexion a échoué. Connectez-vous avec l'identifiant « "+id+" ».");
 session=r.data.session;toast("Compte gérant créé. Votre identifiant : "+id);await enter();
});

async function fnErr(error,data){
 if(data?.erreur)return data.erreur;
 try{const j=await error?.context?.json?.();if(j?.erreur)return j.erreur}catch(e){}
 return navigator.onLine?"Une erreur est survenue, réessayez.":"Pas de connexion internet.";
}

async function enter(){
 $("state").textContent="Chargement…";
 const {data,error}=await sb.from("personnel").select("*").eq("user_id",session.user.id).eq("actif",true).maybeSingle();
 if(error){$("state").textContent="Impossible de charger votre profil. Vérifiez votre connexion.";return}
 if(!data){show("gate");$("logoutBtn").hidden=false;return}
 me=data;role=me.role;
 const vs=VIEWS[role];
 const want=new URLSearchParams(location.search).get("vue");
 view=vs.some(v=>v[0]===want)?want:vs[0][0];
 $("nav").innerHTML=vs.map(v=>`<button type="button" data-v="${v[0]}" aria-current="${v[0]===view}">${v[1]}</button>`).join("");
 $("btnNew").hidden=isLiv();$("logoutBtn").hidden=false;$("who").hidden=false;
 $("who").textContent=me.nom+" · "+ROLES[role];
 $("csvBtn").hidden=role!=="gerant";
 await reloadAll();
 show("app");
 subscribe();
 setupNotifTip();
 render();
}

function leave(){
 me=null;role=null;orders=[];personnel=[];catalogue=[];
 if(channel){sb.removeChannel(channel);channel=null}
 $("nav").innerHTML="";$("btnNew").hidden=true;$("logoutBtn").hidden=true;$("who").hidden=true;$("alert").hidden=true;
 askLogin();
}
$("logoutBtn").addEventListener("click",async()=>{
 try{const s=await swReg?.pushManager?.getSubscription();if(s)await sb.from("push_abonnements").delete().eq("endpoint",s.endpoint)}catch(e){}
 await sb.auth.signOut();leave();
});

async function reloadAll(){
 const [p,c,o]=await Promise.all([
  sb.from("personnel").select("*").order("nom"),
  sb.from("catalogue").select("*").order("nom"),
  sb.from("commandes").select("*").order("date",{ascending:false}).limit(5000)]);
 if(!p.error)personnel=p.data;if(!c.error)catalogue=c.data;if(!o.error)orders=o.data;
 if(o.error)toast("Chargement des commandes impossible");
 checkAlerts();render();
}

function subscribe(){
 if(channel)sb.removeChannel(channel);
 const apply=(list,pl)=>{
  if(pl.eventType==="DELETE")return list.filter(x=>x.id!==pl.old.id);
  const i=list.findIndex(x=>x.id===pl.new.id);
  if(i>=0){const c=list.slice();c[i]=pl.new;return c}return [...list,pl.new];
 };
 channel=sb.channel("aicha")
  .on("postgres_changes",{event:"*",schema:"public",table:"commandes"},pl=>{orders=apply(orders,pl);if(isLiv())orders=orders.filter(isMine);checkAlerts();render()})
  .on("postgres_changes",{event:"*",schema:"public",table:"personnel"},pl=>{personnel=apply(personnel,pl);if(pl.new?.id===me?.id&&!pl.new.actif){sb.auth.signOut();leave()}render()})
  .on("postgres_changes",{event:"*",schema:"public",table:"catalogue"},pl=>{catalogue=apply(catalogue,pl);if(view==="catalogue")render()})
  .subscribe(st=>{if(st==="CHANNEL_ERROR"||st==="TIMED_OUT")setTimeout(subscribe,5000)});
}
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&me)reloadAll()});

// ---------- Affichage ----------
function filtered(){
 const q=$("q").value.trim().toLowerCase(),st=$("fStat").value,d=$("fDate").value||TODAY;
 let r=orders.filter(o=>(!st||o.statut===st)&&(!q||[o.client,o.tel,o.gateau,o.adresse,o.notes].join(" ").toLowerCase().includes(q)));
 if(view==="jour")r=r.filter(o=>o.date===d);
 if(view==="avenir")r=r.filter(o=>o.date>=TODAY&&o.statut!=="payee"&&o.statut!=="livree");
 if(view==="mes")r=r.filter(o=>isMine(o)&&o.mode!=="retrait"&&SIDX[o.statut]<3&&o.date>=ymd(new Date(Date.now()-864e5*7)));
 if(view==="faites")r=r.filter(o=>isMine(o)&&SIDX[o.statut]>=3);
 const k=o=>(o.date||"")+" "+(o.heure||"99:99");
 return r.sort((a,b)=>view==="toutes"||view==="faites"?k(b).localeCompare(k(a)):k(a).localeCompare(k(b)));
}

function renderStats(){
 if(isLiv()){
  const mine=orders.filter(isMine);
  const todo=mine.filter(o=>o.date===TODAY&&SIDX[o.statut]<3);
  const done=mine.filter(o=>o.livre_at&&ymd(new Date(o.livre_at))===TODAY);
  $("stats").innerHTML=[["key",todo.length,"livraisons à faire aujourd'hui"],["",done.length,"livrées aujourd'hui"],["",eur(todo.reduce((s,o)=>s+reste(o),0)),"à encaisser sur vos livraisons du jour"]]
   .map(([c,v,t])=>`<div class="stat ${c}"><b>${esc(v)}</b><span>${esc(t)}</span></div>`).join("");return;
 }
 const d=view==="jour"?($("fDate").value||TODAY):TODAY;
 const j=orders.filter(o=>o.date===d);
 const liv=j.filter(o=>o.mode!=="retrait").length,ret=j.length-liv;
 const aFaire=j.filter(o=>SIDX[o.statut]<2).length;
 const enc=orders.reduce((s,o)=>s+reste(o),0);
 const lbl=d===TODAY?"aujourd'hui":"le "+parse(d).toLocaleDateString("fr-FR",{day:"numeric",month:"short"});
 $("stats").innerHTML=[
  ["key",liv,"livraisons "+lbl],["",ret,"retraits "+lbl],["",aFaire,"encore à préparer "+lbl],
  ["",eur(j.reduce((s,o)=>s+total(o),0)),"montant des commandes "+lbl],["",eur(enc),"reste à encaisser (toutes dates)"]
 ].map(([c,v,t])=>`<div class="stat ${c}"><b>${esc(v)}</b><span>${esc(t)}</span></div>`).join("");
}

function mapUrl(pos){if(!pos)return"";if(pos.lat!=null)return"https://www.google.com/maps?q="+pos.lat+","+pos.lng;return /^https:\/\//.test(pos.texte||"")?pos.texte:""}
function card(o){
 const i=SIDX[o.statut]??0,s=STATUTS[i];
 const liv=o.mode!=="retrait";
 const tel=o.tel?`<p>Tél. <a class="tel" href="tel:${esc(o.tel.replace(/[^\d+]/g,""))}">${esc(o.tel)}</a></p>`:"";
 const who=liv?(o.livreur?`<p class="livby">Livreur : ${esc(pName(o.livreur)||"?")}${!isLiv()&&pTel(o.livreur)?" · "+esc(pTel(o.livreur)):""}</p>`:(isLiv()?"":`<p class="livby" style="color:var(--s1)">Aucun livreur attribué</p>`)):"";
 const pos=o.position,mapU=mapUrl(pos);
 const done=o.livre_at?`<p class="livby">Livrée le ${esc(new Date(o.livre_at).toLocaleDateString("fr-FR",{day:"numeric",month:"short"}))} à ${esc(hm(o.livre_at))}${o.livre_par&&!isLiv()?" par "+esc(pName(o.livre_par)):""}</p>`+
  (pos?`<p class="addr">Position : ${mapU?`<a href="${esc(mapU)}" target="_blank" rel="noopener">${esc(pos.lat!=null?Number(pos.lat).toFixed(5)+", "+Number(pos.lng).toFixed(5):"voir sur la carte")}</a>`:esc(pos.texte)}</p>`:""):"";
 const go=liv&&o.adresse?`<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.adresse)}" target="_blank" rel="noopener">Itinéraire</a>`:"";
 let foot;
 if(isLiv()){
  foot=(go?`<div class="acts">${go}${o.tel?`<a href="tel:${esc(o.tel.replace(/[^\d+]/g,""))}">Appeler</a>`:""}</div>`:"")+
   (i<3?`<button type="button" class="big ok" data-valid="${esc(o.id)}">Valider la livraison</button>`:`<p class="livby">${esc(s[1])}</p>`);
  if(i===3)foot+=`<button type="button" class="big ok" data-paid="${esc(o.id)}">Paiement reçu</button>`;
 }else{
  foot=`<div class="steps" role="group" aria-label="Statut">${STATUTS.map((t,k)=>`<button type="button" data-id="${esc(o.id)}" data-s="${t[0]}" class="${k<=i?"done":""}" style="${k<=i?`background:var(${s[2]})`:""}" aria-pressed="${k===i}">${t[1]}</button>`).join("")}</div>
  <div class="acts"><button type="button" data-share="recu" data-oid="${esc(o.id)}">Reçu client</button>${liv?`<button type="button" data-share="fiche" data-oid="${esc(o.id)}">Fiche livreur</button>`:""}<button type="button" data-edit="${esc(o.id)}">Modifier</button></div>`;
 }
 return `<article class="card" style="border-top:5px solid var(${s[2]})">
  <div class="when"><span class="h">${esc(o.heure||"--:--")}</span><span class="d">${esc(o.date===TODAY?"Aujourd'hui":longDate(o.date))}</span></div>
  <h3>${esc(o.client)}</h3>
  <p><b>${esc(o.qte||1)} × ${esc(o.gateau)}</b></p>
  <p><span class="mode ${liv?"":"r"}">${liv?"Livraison":"Retrait en boutique"}</span></p>
  ${liv&&o.adresse?`<p class="addr">${esc(o.adresse)}</p>`:""}
  ${tel}${who}${done}
  ${o.notes?`<p class="note">${esc(o.notes)}</p>`:""}
  <div class="money"><span>${o.statut==="payee"?"Total (payé)":"Total"}</span><span>${esc(eur(total(o)))}</span></div>
  ${liv&&Number(o.frais)?`<p class="help" style="font-size:14px">dont livraison ${esc(eur(o.frais))}</p>`:""}
  ${o.statut!=="payee"&&Number(o.acompte)?`<p class="help" style="font-size:14px">Acompte versé ${esc(eur(o.acompte))}</p>`:""}
  ${o.statut!=="payee"?`<div class="money" style="border:0;padding:0;color:var(--rasp)"><span>Reste à encaisser</span><span>${esc(eur(reste(o)))}</span></div>`:""}
  ${foot}
 </article>`;
}

function render(){
 if(!role)return;
 const isTeam=view==="equipe",isCat=view==="catalogue",isCli=view==="clients",isBil=view==="bilan",side=isTeam||isCat||isCli||isBil;
 $("team").hidden=!isTeam;$("catalogue").hidden=!isCat;$("clients").hidden=!isCli;$("bilan").hidden=!isBil;$("list").hidden=side;$("bar").hidden=side;$("stats").hidden=side;
 document.querySelectorAll("#nav button").forEach(x=>x.setAttribute("aria-current",x.dataset.v===view));
 if(isCat)return renderCat();
 if(isCli)return renderCli();
 if(isBil)return renderBilan();
 if(isTeam)return renderTeam();
 renderStats();
 const r=filtered();
 $("fDate").hidden=view!=="jour";$("fStat").hidden=isLiv();$("csvBtn").hidden=role!=="gerant"||view!=="toutes";
 const T={jour:(($("fDate").value||TODAY)===TODAY?"Livraisons et retraits du jour":"Livraisons et retraits du "+longDate($("fDate").value)),avenir:"Commandes à venir",toutes:"Toutes les commandes",mes:"Mes livraisons à faire",faites:"Livraisons déjà faites"};
 $("vTitle").textContent=T[view]||"";
 $("list").innerHTML=r.length?r.map(card).join(""):`<div class="empty"><b>${isLiv()?"Aucune livraison pour vous":view==="jour"?"Rien de prévu pour ce jour":"Aucune commande ici"}</b>${isLiv()?"Les livraisons qui vous sont confiées apparaîtront ici.":"Ajoutez une commande avec le bouton « Nouvelle commande »."}</div>`;
 $("gateaux").innerHTML=[...new Set([...catalogue.map(c=>c.nom),...orders.map(o=>o.gateau)].filter(Boolean))].map(x=>`<option value="${esc(x)}">`).join("");
}

$("nav").addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;view=b.dataset.v;render();scrollTo(0,0)});
["q","fStat","fDate"].forEach(i=>$(i).addEventListener("input",render));

// ---------- Formulaire de commande ----------
function setMode(){$("livG").hidden=!$("mLiv").checked}
function upTot(){const o={qte:$("qte").value,prix:$("prix").value,frais:$("frais").value,acompte:$("acompte").value,mode:$("mRet").checked?"retrait":"livraison"};
 $("tot").textContent="Total : "+eur(total(o))+(Number(o.acompte)?" · reste "+eur(reste(o)):"")}
["qte","prix","frais","acompte"].forEach(i=>$(i).addEventListener("input",upTot));
["mLiv","mRet"].forEach(i=>$(i).addEventListener("change",()=>{setMode();upTot()}));

function openForm(o){
 if(isLiv())return;
 editId=o?o.id:null;
 $("fTitle").textContent=o?"Modifier la commande":"Nouvelle commande";
 $("btnDel").hidden=!o||role!=="gerant";
 $("cliInfo").hidden=true;$("client").value=o?.client||"";$("tel").value=o?.tel||"";$("gateau").value=o?.gateau||"";
 $("qte").value=o?.qte||1;$("prix").value=o?.prix??"";$("acompte").value=o?.acompte||"";$("frais").value=o?.frais||"";
 $("date").value=o?.date||($("fDate").value||TODAY);$("heure").value=o?.heure||"";
 $("statut").value=o?.statut||"recue";
 (o?.mode==="retrait"?$("mRet"):$("mLiv")).checked=true;
 $("adresse").value=o?.adresse||"";$("notes").value=o?.notes||"";
 const L=livreurs().map(p=>p.id);if(o?.livreur&&!L.includes(o.livreur))L.push(o.livreur);
 $("livreur").innerHTML=`<option value="">À attribuer plus tard</option>`+L.map(id=>`<option value="${esc(id)}">${esc(pName(id))}</option>`).join("");
 $("livreur").value=o?.livreur||"";
 fillPick(o?.gateau||"");setMode();upTot();$("dlg").showModal();if(!o)$("tel").focus();
}
$("btnNew").addEventListener("click",()=>openForm(null));
$("btnCancel").addEventListener("click",()=>$("dlg").close());

function notifier(o,avant){
 if(!o||o.statut!=="prete"||!o.livreur||o.mode==="retrait")return;
 if(avant&&avant.statut==="prete"&&avant.livreur===o.livreur)return;
 sb.functions.invoke("notifier",{body:{commande_id:o.id}}).then(({data})=>{if(data?.envoye)toast("Livreur prévenu par notification")}).catch(()=>{});
}

$("f").addEventListener("submit",async e=>{
 e.preventDefault();
 const mode=$("mRet").checked?"retrait":"livraison";
 const old=editId&&orders.find(o=>o.id===editId);
 const data={client:$("client").value.trim(),tel:$("tel").value.trim(),gateau:$("gateau").value.trim(),
  qte:Math.max(1,Math.round(Number($("qte").value)||1)),prix:Math.round(Number($("prix").value)||0),date:$("date").value,heure:$("heure").value,
  statut:$("statut").value,mode,adresse:mode==="livraison"?$("adresse").value.trim():"",
  acompte:Math.round(Number($("acompte").value)||0),frais:mode==="livraison"?Math.round(Number($("frais").value)||0):0,
  livreur:mode==="livraison"&&$("livreur").value?$("livreur").value:null,notes:$("notes").value.trim()};
 if(SIDX[data.statut]>=3&&!old?.livre_at)data.livre_at=new Date().toISOString();
 if(!old)data.cree_par=me.id;
 $("btnSave").disabled=true;
 const q=old?sb.from("commandes").update(data).eq("id",old.id).select().single():sb.from("commandes").insert(data).select().single();
 const {data:row,error}=await q;
 $("btnSave").disabled=false;
 if(error){toast(navigator.onLine?"Échec de l'enregistrement, réessayez":"Pas de connexion internet");return}
 const i=orders.findIndex(x=>x.id===row.id);if(i>=0)orders[i]=row;else orders.push(row);
 $("dlg").close();$("f").reset();render();toast(old?"Commande modifiée":"Commande enregistrée");
 notifier(row,old);
});

async function patch(o,data,msg){
 const prev={...o};Object.assign(o,data);render();
 const {data:row,error}=await sb.from("commandes").update(data).eq("id",o.id).select().single();
 if(error){Object.assign(o,prev);render();toast(navigator.onLine?"Échec de l'enregistrement, réessayez":"Pas de connexion internet");return}
 Object.assign(o,row);render();toast(msg);notifier(row,prev);
}

let confirmCb=null;
function confirmer(titre,txt,ok,cb){$("confTitle").textContent=titre;$("confTxt").textContent=txt;$("confOk").textContent=ok;confirmCb=cb;$("conf").returnValue="";$("conf").showModal()}
$("conf").addEventListener("close",()=>{const cb=confirmCb;confirmCb=null;if($("conf").returnValue==="oui"&&cb)cb()});

$("btnDel").addEventListener("click",()=>{
 const o=orders.find(x=>x.id===editId);if(!o)return;
 confirmer("Supprimer cette commande ?",o.client+" · "+o.gateau+" · "+longDate(o.date),"Supprimer",async()=>{
  const {error}=await sb.from("commandes").delete().eq("id",o.id);
  if(error)return toast("Suppression impossible");
  orders=orders.filter(x=>x.id!==o.id);$("dlg").close();render();toast("Commande supprimée");
 });
});

$("list").addEventListener("click",e=>{
 const sh=e.target.closest("[data-share]");
 if(sh){const o=orders.find(x=>x.id===sh.dataset.oid);if(o)openShare(o,sh.dataset.share);return}
 const ed=e.target.closest("[data-edit]");
 if(ed){openForm(orders.find(o=>o.id===ed.dataset.edit));return}
 const v=e.target.closest("[data-valid]");
 if(v){const o=orders.find(x=>x.id===v.dataset.valid);if(o)openValid(o);return}
 const p=e.target.closest("[data-paid]");
 if(p){const o=orders.find(x=>x.id===p.dataset.paid);if(o)livValider(o,"payee",null);return}
 const b=e.target.closest("[data-s]");if(!b||isLiv())return;
 const o=orders.find(x=>x.id===b.dataset.id);if(!o||o.statut===b.dataset.s)return;
 const extra=SIDX[b.dataset.s]>=3&&!o.livre_at?{livre_at:new Date().toISOString(),livre_par:me.id}:{};
 patch(o,{statut:b.dataset.s,...extra},o.client+" : "+STATUTS[SIDX[b.dataset.s]][1]);
});

// ---------- Validation de livraison (livreur) ----------
let gpsPos=null;
function openValid(o){
 validId=o.id;gpsPos=null;
 $("validTxt").textContent=o.client+" · "+o.qte+" × "+o.gateau+" · "+(reste(o)?"à encaisser "+eur(reste(o)):"déjà payé");
 $("vPos").value="";$("vErr").hidden=true;$("vGpsTxt").textContent="";$("vManual").open=false;
 $("valid").showModal();getGps();
}
function getGps(){
 if(!navigator.geolocation){$("vGpsTxt").textContent="La position n'est pas disponible sur ce téléphone.";$("vManual").open=true;return}
 $("vGpsTxt").textContent="Recherche de votre position…";
 navigator.geolocation.getCurrentPosition(p=>{
  gpsPos={lat:+p.coords.latitude.toFixed(6),lng:+p.coords.longitude.toFixed(6),precision:Math.round(p.coords.accuracy),texte:"GPS"};
  $("vGpsTxt").textContent="Position trouvée (précision "+gpsPos.precision+" m).";
 },err=>{
  $("vGpsTxt").textContent=err.code===1?"Position refusée. Autorisez la localisation pour ce site dans les réglages du téléphone, ou collez-la depuis Google Maps.":"Position introuvable. Réessayez dehors ou collez-la depuis Google Maps.";
  $("vManual").open=true;
 },{enableHighAccuracy:true,timeout:20000,maximumAge:60000});
}
$("vGps").addEventListener("click",getGps);
function parsePos(t){
 t=t.trim();if(!t)return null;
 const m=t.match(/(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/);
 const p={texte:t.slice(0,500)};
 if(m){const la=+m[1],ln=+m[2];if(Math.abs(la)<=90&&Math.abs(ln)<=180){p.lat=la;p.lng=ln}}
 return p;
}
$("vCancel").addEventListener("click",()=>$("valid").close());
$("vf").addEventListener("submit",e=>e.preventDefault());
$("vf").addEventListener("click",async e=>{
 const b=e.target.closest("[data-v]");if(!b)return;
 const o=orders.find(x=>x.id===validId);if(!o)return;
 const pos=gpsPos||parsePos($("vPos").value);
 if(!pos){$("vErr").textContent="Prenez votre position ou collez-la depuis Google Maps.";$("vErr").hidden=false;return}
 $("valid").close();
 livValider(o,b.dataset.v,pos);
});
async function livValider(o,statut,pos){
 const {error}=await sb.rpc("livreur_valider",{p_id:o.id,p_statut:statut,p_position:pos});
 if(error){toast(navigator.onLine?"Échec de la validation, réessayez":"Pas de connexion internet");return}
 Object.assign(o,{statut,livre_at:o.livre_at||new Date().toISOString(),livre_par:o.livre_par||me.id,position:pos||o.position});
 render();toast(statut==="payee"?"Livraison validée et payée":"Livraison validée");
}

// ---------- Reçu et fiche livreur (WhatsApp) ----------
const waNum=t=>{let d=String(t||"").trim();if(d.startsWith("+"))return d.replace(/\D/g,"");d=d.replace(/\D/g,"");return d.startsWith("00")?d.slice(2):""};
function shareText(o,kind){
 const L=[];
 if(kind==="recu"){
  L.push("AICHA GÂTEAUX ET PÂTISSERIES","Reçu de commande","");
  L.push("Client : "+o.client);if(o.tel)L.push("Téléphone : "+o.tel);
  L.push("Date : "+longDate(o.date)+(o.heure?" à "+o.heure:""),"");
  L.push(o.qte+" × "+o.gateau+" à "+eur(o.prix)+" = "+eur((Number(o.qte)||0)*(Number(o.prix)||0)));
  if(o.mode!=="retrait"){if(Number(o.frais))L.push("Livraison : "+eur(o.frais));if(o.adresse)L.push("Livré à : "+o.adresse)}else L.push("Retrait en boutique");
  L.push("","TOTAL : "+eur(total(o)));
  if(o.statut==="payee")L.push("Payé. Merci !");else{if(Number(o.acompte))L.push("Acompte versé : "+eur(o.acompte));L.push("Reste à payer : "+eur(reste(o)))}
  if(o.notes)L.push("","Note : "+o.notes);
  L.push("","Merci de votre confiance !");
 }else{
  L.push("LIVRAISON · Aicha Gâteaux","");
  L.push(longDate(o.date)+(o.heure?" à "+o.heure:""));
  L.push("Client : "+o.client);if(o.tel)L.push("Téléphone : "+o.tel);
  L.push("Adresse : "+(o.adresse||"à demander au client"));
  if(o.adresse)L.push("Carte : https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(o.adresse));
  L.push("","À livrer : "+o.qte+" × "+o.gateau);
  L.push(reste(o)?"À ENCAISSER : "+eur(reste(o)):"Déjà payé, rien à encaisser");
  if(o.notes)L.push("Note : "+o.notes);
 }
 return L.join("\n");
}
let shareCur="";
function openShare(o,kind){
 shareCur=shareText(o,kind);
 $("shareTitle").textContent=kind==="recu"?"Reçu client":"Fiche livreur";
 $("shareTxt").textContent=shareCur;
 const to=kind==="recu"?o.tel:pTel(o.livreur),num=waNum(to);
 $("shareWa").href="https://wa.me/"+num+"?text="+encodeURIComponent(shareCur);
 $("shareTo").textContent=(kind==="recu"?"Pour "+o.client:"Pour "+(pName(o.livreur)||"le livreur"))+(num?" · WhatsApp s'ouvrira sur le "+to:" · choisissez le contact dans WhatsApp (numéro sans indicatif pays)")+".";
 $("shareDlg").showModal();
}
$("shareClose").addEventListener("click",()=>$("shareDlg").close());
$("shareF").addEventListener("submit",e=>e.preventDefault());
$("shareCopy").addEventListener("click",async()=>{try{await navigator.clipboard.writeText(shareCur);toast("Texte copié")}catch(e){const r=document.createRange();r.selectNodeContents($("shareTxt"));getSelection().removeAllRanges();getSelection().addRange(r);toast("Sélectionnez puis copiez le texte")}});

// ---------- Équipe (gérant) ----------
function renderTeam(){
 const L=actifs().sort((a,b)=>(a.role==="gerant"?-1:b.role==="gerant"?1:0)||String(a.nom).localeCompare(String(b.nom),"fr"));
 if($("pList").contains(document.activeElement))return;
 $("pList").innerHTML=L.map(p=>`<div class="row" data-pid="${esc(p.id)}">
  <b>${esc(p.nom)}${p.id===me.id?" (vous)":""} <span class="mode ${p.role==="reception"?"r":""}">${ROLES[p.role]}</span>${p.tel?`<br><a class="tel" href="tel:${esc(String(p.tel).replace(/[^\d+]/g,""))}">${esc(p.tel)}</a>`:""}</b>
  <span class="help">${p.identifiant?"Identifiant : <b>"+esc(p.identifiant)+"</b>":"Pas d'accès à l'application"}</span>
  ${p.role!=="gerant"?`<select data-prole="${esc(p.id)}" aria-label="Rôle">${["reception","livreur"].map(k=>`<option value="${k}" ${k===p.role?"selected":""}>${ROLES[k]}</option>`).join("")}</select>`:""}
  <button type="button" data-pw="${esc(p.id)}">${p.identifiant?"Changer le mot de passe":"Créer un accès"}</button>
  ${p.role==="livreur"&&p.identifiant?`<button type="button" data-ptest="${esc(p.id)}">Tester la notification</button>`:""}
  ${p.id!==me.id?`<button type="button" data-prm="${esc(p.id)}">Retirer</button>`:""}
 </div>`).join("")||`<p class="help">Personne pour l'instant.</p>`;
}
$("pF").addEventListener("submit",async e=>{
 e.preventDefault();const err=t=>{$("pErr").textContent=t;$("pErr").hidden=false};$("pErr").hidden=true;
 const nom=$("pNom").value.trim(),id=normId($("pId").value),pw=$("pPw").value;
 if(!nom)return err("Le nom est obligatoire.");
 if($("pId").value.trim()&&id.length<2)return err("Identifiant trop court (lettres et chiffres, sans espace).");
 if(id&&pw.length<6)return err("Choisissez un mot de passe d'au moins 6 caractères.");
 $("pSave").disabled=true;
 const {data,error}=await sb.functions.invoke("equipe",{body:{action:"creer",nom,tel:$("pTel").value.trim(),role:$("pRole").value,identifiant:id||"",motdepasse:pw}});
 $("pSave").disabled=false;
 if(error||data?.erreur)return err(await fnErr(error,data));
 if(data.personne&&!personnel.some(p=>p.id===data.personne.id))personnel.push(data.personne);
 $("pF").reset();renderTeam();toast(nom+" ajouté"+(id?". Identifiant : "+id:""));
});
let pwFor=null;
$("pList").addEventListener("click",async e=>{
 const pw=e.target.closest("[data-pw]"),rm=e.target.closest("[data-prm]"),ts=e.target.closest("[data-ptest]");
 if(pw){
  const p=personnel.find(x=>x.id===pw.dataset.pw);if(!p)return;pwFor=p;
  $("pwFor").textContent=p.nom;$("pwIdL").hidden=!!p.identifiant;$("pwId").value="";$("pwId").required=!p.identifiant;$("pwNew").value="";$("pwErr").hidden=true;
  $("pwDlg").showModal();(p.identifiant?$("pwNew"):$("pwId")).focus();
 }
 if(rm){
  const p=personnel.find(x=>x.id===rm.dataset.prm);if(!p)return;
  confirmer("Retirer "+p.nom+" ?","Son accès à l'application sera supprimé. Ses anciennes livraisons restent dans l'historique.","Retirer",async()=>{
   const {data,error}=await sb.functions.invoke("equipe",{body:{action:"retirer",personnel_id:p.id}});
   if(error||data?.erreur)return toast(await fnErr(error,data));
   p.actif=false;renderTeam();toast(p.nom+" retiré");
  });
 }
 if(ts){
  const {data,error}=await sb.functions.invoke("notifier",{body:{test:ts.dataset.ptest}});
  if(error||data?.erreur)return toast(await fnErr(error,data));
  toast(data.envoye?"Notification envoyée sur "+data.envoye+" téléphone(s)":"Ce livreur n'a pas encore activé les notifications sur son téléphone");
 }
});
$("pList").addEventListener("change",async e=>{
 const s=e.target.closest("[data-prole]");if(!s)return;
 const {error}=await sb.from("personnel").update({role:s.value}).eq("id",s.dataset.prole);
 if(error)return toast("Modification impossible");
 const p=personnel.find(x=>x.id===s.dataset.prole);if(p)p.role=s.value;toast("Rôle modifié");
});
$("pwCancel").addEventListener("click",()=>$("pwDlg").close());
$("pwF").addEventListener("submit",async e=>{
 e.preventDefault();const err=t=>{$("pwErr").textContent=t;$("pwErr").hidden=false};
 const pw=$("pwNew").value,id=normId($("pwId").value);
 if(!pwFor.identifiant&&id.length<2)return err("Choisissez un identifiant (lettres et chiffres, sans espace).");
 if(pw.length<6)return err("Le mot de passe doit contenir au moins 6 caractères.");
 $("pwSave").disabled=true;
 const {data,error}=await sb.functions.invoke("equipe",{body:{action:"motdepasse",personnel_id:pwFor.id,identifiant:id,motdepasse:pw}});
 $("pwSave").disabled=false;
 if(error||data?.erreur)return err(await fnErr(error,data));
 $("pwDlg").close();
 if(!pwFor.identifiant){pwFor.identifiant=id;renderTeam()}
 toast("Enregistré. Identifiant : "+pwFor.identifiant);
});

// ---------- Catalogue (gérant) ----------
function renderCat(){
 const el=$("catList");if(el.contains(document.activeElement))return;
 const L=catalogue.slice().sort((a,b)=>String(a.nom).localeCompare(String(b.nom),"fr"));
 el.innerHTML=L.length?L.map(c=>`<div class="row" data-cid="${esc(c.id)}">
  <input data-f="nom" value="${esc(c.nom)}" aria-label="Nom" style="flex:2 1 200px">
  <input data-f="prix" type="number" min="0" step="1" inputmode="numeric" value="${esc(c.prix)}" aria-label="Prix en FCFA" style="flex:1 1 120px">
  <label style="display:flex;align-items:center;gap:6px;font-size:15px"><input type="checkbox" data-f="variable" ${c.variable?"checked":""} style="min-height:0"> Prix libre</label>
  <label style="display:flex;align-items:center;gap:6px;font-size:15px"><input type="checkbox" data-f="dispo" ${c.dispo===false?"":"checked"} style="min-height:0"> Disponible</label>
  <button type="button" data-cdel="${esc(c.id)}">Supprimer</button></div>`).join(""):`<p class="help">Le catalogue est vide. Ajoutez votre premier gâteau ci-dessus.</p>`;
}
$("catF").addEventListener("submit",async e=>{
 e.preventDefault();
 const nom=$("catNom").value.trim(),prix=Math.round(Number($("catPrix").value)||0);if(!nom)return;
 if(catalogue.some(c=>c.nom.toLowerCase()===nom.toLowerCase()))return toast("Ce gâteau est déjà dans le catalogue");
 const {data,error}=await sb.from("catalogue").insert({nom,prix}).select().single();
 if(error)return toast("Ajout impossible");
 if(!catalogue.some(c=>c.id===data.id))catalogue.push(data);
 $("catF").reset();renderCat();$("catNom").focus();toast(nom+" ajouté");
});
$("catList").addEventListener("change",async e=>{
 const row=e.target.closest("[data-cid]"),f=e.target.dataset.f;if(!row||!f)return;
 const v=f==="dispo"||f==="variable"?e.target.checked:f==="prix"?Math.round(Number(e.target.value)||0):e.target.value.trim();
 if(f==="nom"&&!v)return;
 const {error}=await sb.from("catalogue").update({[f]:v}).eq("id",row.dataset.cid);
 if(error)return toast("Modification impossible");
 const c=catalogue.find(x=>x.id===row.dataset.cid);if(c)c[f]=v;toast("Catalogue mis à jour");
});
$("catList").addEventListener("click",e=>{
 const b=e.target.closest("[data-cdel]");if(!b)return;
 const c=catalogue.find(x=>x.id===b.dataset.cdel);if(!c)return;
 confirmer("Supprimer "+c.nom+" ?","Il ne sera plus proposé à la prise de commande. Les commandes déjà enregistrées ne changent pas.","Supprimer",async()=>{
  const {error}=await sb.from("catalogue").delete().eq("id",c.id);
  if(error)return toast("Suppression impossible");
  catalogue=catalogue.filter(x=>x.id!==c.id);renderCat();toast("Gâteau supprimé");
 });
});
function fillPick(cur){
 const L=catalogue.filter(c=>c.dispo!==false).sort((a,b)=>String(a.nom).localeCompare(String(b.nom),"fr"));
 $("catPickL").hidden=!L.length;
 $("catPick").innerHTML=`<option value="">Autre (saisie libre)</option>`+L.map(c=>`<option value="${esc(c.id)}">${esc(c.nom)} · ${c.variable?"prix à saisir":esc(eur(c.prix))}</option>`).join("");
 const m=L.find(c=>c.nom===cur);$("catPick").value=m?m.id:"";
}
$("catPick").addEventListener("change",()=>{
 const c=catalogue.find(x=>x.id===$("catPick").value);if(!c)return;
 $("gateau").value=c.nom;if(c.variable){$("prix").value="";$("prix").focus()}else $("prix").value=c.prix;upTot();
});
$("gateau").addEventListener("change",()=>{
 const c=catalogue.find(x=>x.nom.toLowerCase()===$("gateau").value.trim().toLowerCase());
 if(c){if(!c.variable)$("prix").value=c.prix;$("catPick").value=c.dispo===false?"":c.id;upTot()}else $("catPick").value="";
});

// ---------- Clients ----------
const normTel=t=>{let d=String(t||"").replace(/\D/g,"");return d.length>9?d.slice(-9):d};
function clientsIdx(){
 const m=new Map();
 for(const o of orders){const k=normTel(o.tel);if(k.length<6)continue;
  const c=m.get(k)||{tel:o.tel,nom:"",adresse:"",n:0,total:0,last:"",du:0};
  c.n++;c.total+=total(o);c.du+=reste(o);
  const d=(o.date||"")+(o.heure||"");if(d>=c.last){c.last=d;c.nom=o.client||c.nom;c.tel=o.tel;if(o.adresse)c.adresse=o.adresse;c.date=o.date}
  else if(!c.adresse&&o.adresse)c.adresse=o.adresse;
  m.set(k,c)}
 return m;
}
function renderCli(){
 const q=$("cq").value.trim().toLowerCase(),qd=q.replace(/\D/g,"");
 const L=[...clientsIdx().values()].filter(c=>!q||c.nom.toLowerCase().includes(q)||(qd.length>=3&&String(c.tel).replace(/\D/g,"").includes(qd))).sort((a,b)=>b.last.localeCompare(a.last));
 $("cliList").innerHTML=L.length?L.map(c=>`<article class="card"><h3>${esc(c.nom)}</h3><p><a class="tel" href="tel:${esc(String(c.tel).replace(/[^\d+]/g,""))}">${esc(c.tel)}</a></p>${c.adresse?`<p class="addr">${esc(c.adresse)}</p>`:""}
  <p>${c.n} commande${c.n>1?"s":""} · dernière le ${esc(c.date?parse(c.date).toLocaleDateString("fr-FR",{day:"numeric",month:"short",year:"numeric"}):"?")}</p>
  <div class="money"><span>Total commandé</span><span>${esc(eur(c.total))}</span></div>${c.du?`<p class="livby" style="color:var(--s1)">Reste à payer : ${esc(eur(c.du))}</p>`:""}
  <div class="acts"><button type="button" data-hist="${esc(c.tel)}">Historique</button><button type="button" data-newfor="${esc(c.tel)}">Nouvelle commande</button></div></article>`).join(""):`<div class="empty"><b>Aucun client trouvé</b>Les clients apparaissent dès qu'une commande avec un téléphone est enregistrée.</div>`;
}
$("cq").addEventListener("input",renderCli);
$("cliList").addEventListener("click",e=>{
 const h=e.target.closest("[data-hist]"),n=e.target.closest("[data-newfor]");
 if(h){view="toutes";$("q").value=h.dataset.hist;$("fStat").value="";render();scrollTo(0,0)}
 if(n){openForm(null);$("tel").value=n.dataset.newfor;cliLookup(true)}
});
function cliLookup(force){
 const k=normTel($("tel").value);const c=k.length>=8?clientsIdx().get(k):null;
 if(!c){$("cliInfo").hidden=true;return}
 if(force||!$("client").value.trim())$("client").value=c.nom;
 if((force||!$("adresse").value.trim())&&c.adresse)$("adresse").value=c.adresse;
 $("cliInfo").textContent="Client connu : "+c.nom+" · "+c.n+" commande"+(c.n>1?"s":"")+" · "+eur(c.total)+" au total"+(c.du?" · reste à payer "+eur(c.du):"");
 $("cliInfo").hidden=false;
}
$("tel").addEventListener("input",()=>{if(!editId)cliLookup(false)});

// ---------- Bilan (gérant) ----------
$("bMois").addEventListener("input",()=>renderBilan());
const MOIS=["janv.","févr.","mars","avr.","mai","juin","juil.","août","sept.","oct.","nov.","déc."];
function bars(rows,wide){
 const mx=Math.max(1,...rows.map(r=>r.v));
 return rows.map(r=>`<div class="br${wide?" wide":""}"><span>${esc(r.l)}</span><span class="t" title="${esc(eur(r.v))}"><i style="width:${(r.v/mx*100).toFixed(1)}%"></i>${r.e!=null?`<u style="width:${(r.e/mx*100).toFixed(1)}%"></u>`:""}</span><b>${esc(r.txt??eur(r.v))}</b></div>`).join("");
}
function renderBilan(){
 const m=$("bMois").value||TODAY.slice(0,7);
 const [Y,M]=m.split("-").map(Number);
 const inM=orders.filter(o=>(o.date||"").slice(0,7)===m);
 const ca=inM.reduce((s,o)=>s+total(o),0),en=inM.reduce((s,o)=>s+encaisse(o),0);
 const liv=inM.filter(o=>o.mode!=="retrait").length;
 $("bTitle").textContent="Bilan de "+new Date(Y,M-1,1).toLocaleDateString("fr-FR",{month:"long",year:"numeric"});
 $("bStats").innerHTML=[["key",eur(ca),"ventes du mois"],["",eur(en),"encaissé"],["",eur(ca-en),"reste à encaisser"],["",inM.length,"commandes"],["",liv,"livraisons"],["",eur(inM.length?ca/inM.length:0),"panier moyen"]]
  .map(([c,v,t])=>`<div class="stat ${c}"><b>${esc(v)}</b><span>${esc(t)}</span></div>`).join("");
 const nd=new Date(Y,M,0).getDate(),days=[];
 for(let d=1;d<=nd;d++){const k=m+"-"+pad(d),L=inM.filter(o=>o.date===k);if(L.length)days.push({l:d+" "+MOIS[M-1],v:L.reduce((s,o)=>s+total(o),0),e:L.reduce((s,o)=>s+encaisse(o),0)})}
 $("bJours").innerHTML=days.length?`<p class="help" style="margin:0 0 4px">Barre framboise : ventes. Barre verte : encaissé.</p>`+bars(days):`<p class="help">Aucune vente ce mois-ci.</p>`;
 const ms=[];for(let i=11;i>=0;i--){const d=new Date(Y,M-1-i,1),k=d.getFullYear()+"-"+pad(d.getMonth()+1),L=orders.filter(o=>(o.date||"").slice(0,7)===k);ms.push({l:MOIS[d.getMonth()]+" "+String(d.getFullYear()).slice(2),v:L.reduce((s,o)=>s+total(o),0),e:L.reduce((s,o)=>s+encaisse(o),0)})}
 $("bMoisL").innerHTML=bars(ms);
 const top=new Map();inM.forEach(o=>{const k=o.gateau||"?",c=top.get(k)||{q:0,v:0};c.q+=Number(o.qte)||0;c.v+=(Number(o.qte)||0)*(Number(o.prix)||0);top.set(k,c)});
 const T=[...top.entries()].sort((a,b)=>b[1].v-a[1].v).slice(0,8);
 $("bTop").innerHTML=T.length?bars(T.map(([k,c])=>({l:k,v:c.v,txt:c.q+" · "+eur(c.v)})),true):`<p class="help">Aucune vente ce mois-ci.</p>`;
}

// ---------- Export Excel (CSV) ----------
$("csvBtn").addEventListener("click",()=>{
 const cols=["Date","Heure","Client","Téléphone","Gâteau","Quantité","Prix unitaire","Acompte","Frais de livraison","Total","Reste à encaisser","Mode","Adresse","Livreur","Statut","Notes"];
 const rows=filtered().map(o=>[o.date,o.heure,o.client,o.tel,o.gateau,o.qte,o.prix,o.acompte,o.frais,total(o),reste(o),o.mode,o.adresse,pName(o.livreur),STATUTS[SIDX[o.statut]??0][1],o.notes]);
 const cell=v=>{const s=String(v??"");return /[;"\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s};
 const csv="\ufeff"+[cols,...rows].map(r=>r.map(cell).join(";")).join("\r\n");
 const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));a.download="commandes-"+TODAY+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
});

// ---------- Alertes livreur (application ouverte) ----------
let actx=null,seen=null;
function beep(){
 try{actx=actx||new (window.AudioContext||window.webkitAudioContext)();if(actx.state!=="running")actx.resume();
 const t=actx.currentTime;[0,.25,.5].forEach((d,i)=>{const o=actx.createOscillator(),g=actx.createGain();o.frequency.value=[880,1175,1568][i];g.gain.setValueAtTime(.0001,t+d);g.gain.exponentialRampToValueAtTime(.4,t+d+.02);g.gain.exponentialRampToValueAtTime(.0001,t+d+.22);o.connect(g).connect(actx.destination);o.start(t+d);o.stop(t+d+.25)})}catch(e){}
}
const KEY="aicha-alertes";
function checkAlerts(){
 if(!isLiv())return;
 const ready=orders.filter(o=>isMine(o)&&o.mode!=="retrait"&&o.statut==="prete");
 if(!seen){try{seen=new Set(JSON.parse(localStorage.getItem(KEY)||"[]"))}catch(e){seen=new Set()}}
 const fresh=ready.filter(o=>!seen.has(o.id));
 if(!fresh.length)return;
 fresh.forEach(o=>seen.add(o.id));
 try{localStorage.setItem(KEY,JSON.stringify([...seen].slice(-300)))}catch(e){}
 const a=$("alert");
 $("alertTxt").textContent=(fresh.length>1?fresh.length+" nouvelles livraisons prêtes : ":"Nouvelle livraison prête : ")+fresh.map(o=>o.client+" ("+(o.heure||"sans heure")+", "+(o.date===TODAY?"aujourd'hui":longDate(o.date))+")").join(", ");
 a.hidden=false;a.classList.remove("new");void a.offsetWidth;a.classList.add("new");
 beep();try{navigator.vibrate?.([300,150,300,150,300])}catch(e){}
 view="mes";render();
}
$("alertOk").addEventListener("click",()=>{$("alert").hidden=true});

// ---------- Notifications push (livreurs) ----------
const pushOk=()=>"serviceWorker" in navigator&&"PushManager" in window&&"Notification" in window;
async function setupNotifTip(){
 if(!isLiv()){$("notifTip").hidden=true;return}
 if(!pushOk()){$("notifTxt").textContent="Ce navigateur ne reçoit pas les notifications. Utilisez Chrome sur Android et installez l'application.";$("notifBtn").hidden=true;$("notifTip").hidden=false;return}
 const reg=await navigator.serviceWorker.ready;
 const sub=await reg.pushManager.getSubscription();
 if(Notification.permission==="granted"&&sub){await saveSub(sub);$("notifTip").hidden=true;return}
 if(Notification.permission==="denied"){$("notifTxt").textContent="Les notifications sont bloquées. Autorisez-les pour ce site dans les réglages de Chrome (icône à gauche de l'adresse, puis Autorisations).";$("notifBtn").hidden=true}
 $("notifTip").hidden=false;
}
const b64=s=>{const p="=".repeat((4-s.length%4)%4),r=atob((s+p).replace(/-/g,"+").replace(/_/g,"/"));return Uint8Array.from([...r].map(c=>c.charCodeAt(0)))};
async function saveSub(sub){
 const j=sub.toJSON();
 await sb.from("push_abonnements").upsert({endpoint:j.endpoint,user_id:session.user.id,p256dh:j.keys.p256dh,auth:j.keys.auth});
}
$("notifBtn").addEventListener("click",async()=>{
 try{
  const perm=await Notification.requestPermission();
  if(perm!=="granted"){toast("Notifications refusées");return setupNotifTip()}
  const {data}=await sb.from("config_publique").select("valeur").eq("cle","vapid_public").maybeSingle();
  if(!data)return toast("Notifications pas encore configurées sur le serveur");
  const reg=await navigator.serviceWorker.ready;
  const sub=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64(data.valeur)});
  await saveSub(sub);$("notifTip").hidden=true;toast("Notifications activées");beep();
 }catch(e){console.error(e);toast("Activation impossible sur ce téléphone")}
});
