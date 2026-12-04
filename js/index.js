import { ref as dbRef, set as dbSet, get as dbGet, onValue, push, remove as dbRemove, update as dbUpdate } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-database.js";
import { rtdb } from "./firebase-config.js";
import { registerServiceWorker } from "./pwa.js";
import { ensureAnonymousAuth, openUserSession, closeUserSession, indexConversation } from "./auth.js";
import {
  $, esc, escAttr, safeUrl, safeImageDataUrl, showToast, formatDuration,
  buildUserKey, resolveUserKey, findUserByName,
  withMemberMap, avatarHtml, blobToDataUrl, compressImageToDataUrl,
  pickRecorderMimeType, prepareVoiceBlob, FILE_MAX_MB
} from "./utils.js";

registerServiceWorker();
  let me=null, active=null, unsubChats=null, unsubMessages=null, recorder=null, chunks=[];
  let incomingCallUnsub=null;
  let callListeners = {}; // { convId: unsubscribe }
  let voiceRecordingStartedAt=0, voiceReadyBlob=null, voiceReadyMeta=null, voiceTimerInterval=null;

  // La barre d'ecriture n'apparait que lorsqu'une conversation est ouverte.
  function setComposerVisible(v){
    const c=document.querySelector(".composer");
    if(c) c.classList.toggle("hidden",!v);
  }

  function encodeEmail(email) {
    return String(email || "").trim().toLowerCase().replace(/\./g, ',');
  }

  function decodeEmail(encodedEmail) {
    return String(encodedEmail || "").replace(/,/g, '.');
  }

  function sauvegarderProfil(email, nom) {
    const encodedKey = encodeEmail(email);
    return dbSet(dbRef(rtdb, 'users/' + encodedKey), {
      nom: nom,
      email: email
    });
  }

  function updateAdminButton(){
    const adminButton=$("goAdmin");
    if(adminButton) adminButton.style.display=me && Number(me.level)===1 ? "inline-block" : "none";
  }

  async function createUserAccount(){
    await ensureAnonymousAuth();
    const firstName=($("firstName")?.value||"").trim();
    const lastName=($("lastName")?.value||"").trim();
    const password=($("password")?.value||"").trim();
    if(!firstName || !lastName){throw new Error("Renseignez votre nom et votre prénom.");}
    if(!password){throw new Error("Renseignez un mot de passe.");}
    const key=buildUserKey(firstName,lastName);
    const userRef=dbRef(rtdb,`users/${key}`);
    const snap=await dbGet(userRef);
    if(snap.exists()){
      throw new Error("Ce compte existe déjà.");
    }
    const payload={
      uid:key,
      firstName,
      lastName,
      displayName:`${firstName} ${lastName}`,
      password,
      createdAt:Date.now(),
      conversations:{},
      groups:{},
      level:0
    };
    await dbSet(userRef,payload);
    return key;
  }

  async function loginOrCreateUser(){
    await ensureAnonymousAuth();
    const firstName=($("firstName")?.value||"").trim();
    const lastName=($("lastName")?.value||"").trim();
    const password=($("password")?.value||"").trim();
    if(!firstName || !lastName){throw new Error("Renseignez votre nom et votre prénom.");}
    if(!password){throw new Error("Renseignez un mot de passe.");}
    const result=await resolveUserKey(firstName,lastName);
    if(!result){
      throw new Error("Compte introuvable. Créez-le depuis le bouton Créer un compte.");
    }
    const {key,user}=result;
    if((user.password||"")!==password){throw new Error("Mot de passe incorrect.");}
    me={uid:key,...user,displayName:user.displayName||`${user.firstName} ${user.lastName}`};
    sessionStorage.setItem("messagerieUserKey",key);
    sessionStorage.setItem("messageriePassword",password);
    const sessionOk=await openUserSession(key,password);
    if(!sessionOk){ showToast("Session de sécurité refusée par Firebase — les messages ne fonctionneront pas. Vérifiez les règles RTDB.","error"); }
    await loadUsersCache();
    settings={accent:null,theme:null,wallpaper:null,wallColor:null,photo:null,...(me.settings||{})};
    applySettings();
    listenSettings();
    updateAdminButton();
    $("login").classList.add("hidden");
    await listenChats();
    setupCallListeners();
  }

  async function hydrateSession(){
    await ensureAnonymousAuth();
    const key=sessionStorage.getItem("messagerieUserKey");
    if(!key){ $("login").classList.remove("hidden"); return; }
    const snap=await dbGet(dbRef(rtdb,`users/${key}`));
    if(!snap.exists()){ sessionStorage.removeItem("messagerieUserKey"); $("login").classList.remove("hidden"); return; }
    me={uid:key,...snap.val()};
    const sessionOk=await openUserSession(key, sessionStorage.getItem("messageriePassword")||"");
    if(!sessionOk){ showToast("Session de sécurité refusée par Firebase — les messages ne fonctionneront pas. Vérifiez les règles RTDB.","error"); }
    await loadUsersCache();
    settings={accent:null,theme:null,wallpaper:null,wallColor:null,photo:null,...(me.settings||{})};
    applySettings();
    listenSettings();
    updateAdminButton();
    $("login").classList.add("hidden");
    await listenChats();
    // start global call listeners for this user
    setupCallListeners();
  }

  function setupCallListeners(){
    if(!me) return;
    // Listen to the user's conversations list and attach per-conversation call listeners
    const convRef = dbRef(rtdb, `users/${me.uid}/conversations`);
    if(incomingCallUnsub) incomingCallUnsub();
    incomingCallUnsub = onValue(convRef, snap => {
      const convs = snap.val() || {};
      const ids = Object.keys(convs || {});
      // add listeners for new convs
      ids.forEach(id => {
        if(callListeners[id]) return;
        const unsub = onValue(dbRef(rtdb, `calls/${id}`), callsSnap => {
          const calls = callsSnap.val() || {};
          for(const [callId, d] of Object.entries(calls)){
            if(!d) continue;
            if(d.callerId && d.callerId !== me.uid && d.status === 'ringing'){
              // redirect to call page as receiver
              const existing = sessionStorage.getItem('callSession');
              if(existing) break; // already handling a session
              const callerName = d.callerName || d.callerEmail || 'un contact';
              const sess = { mode: 'incoming', activeId: id, convId: id, callId: callId, callerName: callerName, callerEmail: d.callerEmail, meId: me.uid, meName: me.displayName||`${me.firstName} ${me.lastName}` };
              sessionStorage.setItem('callSession', JSON.stringify(sess));
              if(navigator.vibrate){ try{ navigator.vibrate([300,150,300]); }catch{} }
              window.location.href = 'call.html';
              return;
            }
          }
        });
        callListeners[id] = unsub;
      });
      // remove listeners for convs that no longer exist
      Object.keys(callListeners).forEach(existingId => {
        if(!ids.includes(existingId)){
          try{ callListeners[existingId] && callListeners[existingId](); }catch{};
          delete callListeners[existingId];
        }
      });
    });
  }

  function teardownCallListeners(){
    if(incomingCallUnsub){ try{ incomingCallUnsub(); }catch{} incomingCallUnsub=null; }
    Object.keys(callListeners).forEach(id=>{ try{ callListeners[id] && callListeners[id](); }catch{} delete callListeners[id]; });
  }

  const savedTheme=localStorage.getItem("messagerie-theme")||"dark"; document.documentElement.dataset.theme=savedTheme;
  const savedAccent=localStorage.getItem("messagerie-accent")||"#6c5ce7"; document.documentElement.style.setProperty("--accent",savedAccent);

  // ===== Systeme de parametres (photo, fond, couleur, theme) =====
  let usersCache={};
  let lastChatList=null;
  let indexedConvs=new Set();
  let settings={accent:null,theme:null,wallpaper:null,wallColor:null,photo:null};
  function partnerOf(conv){
    if(!conv||conv.type==="group"||!me) return null;
    return (conv.members||[]).find(uid=>uid!==me.uid)||null;
  }
  function applySettings(){
    if(settings.accent){ document.documentElement.style.setProperty("--accent",settings.accent); const ci=$("customColor"); if(ci) ci.value=settings.accent; }
    if(settings.theme){ document.documentElement.dataset.theme=settings.theme; }
    const wallpaper=safeImageDataUrl(settings.wallpaper);
    const msgs=$("messages");
    if(msgs){
      msgs.style.backgroundImage=wallpaper?`url(${wallpaper})`:"";
      msgs.style.backgroundSize=wallpaper?"cover":"";
      msgs.style.backgroundPosition=wallpaper?"center":"";
      msgs.style.backgroundColor=settings.wallColor||"";
    }
    const wp=$("wallPreview");
    if(wp){ wp.style.backgroundImage=wallpaper?`url(${wallpaper})`:""; wp.style.backgroundColor=settings.wallColor||"var(--panel2)"; }
    const pp=$("photoPreview");
    if(pp){ pp.src=settings.photo||"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"; }
    document.querySelectorAll("#palette button").forEach(b=>b.classList.toggle("sel",b.dataset.color===settings.accent));
    if(me){
      const name=me.displayName||`${me.firstName||""} ${me.lastName||""}`;
      const av=$("meAvatar"); if(av) av.innerHTML=avatarHtml(name,settings.photo);
      const nm=$("meName"); if(nm) nm.textContent=name;
    }
    if(active){
      const p=partnerOf(active);
      const ha=$("headerAvatar");
      if(ha) ha.innerHTML=avatarHtml($("headerName").textContent, p?usersCache[p]?.settings?.photo:null);
    }
    if(lastChatList) renderChats(lastChatList);
  }
  async function saveSettings(){
    if(me){ try{ await dbSet(dbRef(rtdb,`users/${me.uid}/settings`),settings); }catch(e){ console.warn("Sauvegarde des parametres impossible",e); } }
  }
  async function loadUsersCache(){
    try{ const snap=await dbGet(dbRef(rtdb,"users")); usersCache=snap.val()||{}; }catch(e){ usersCache={}; }
  }
  function cleanSettings(o){
    const r={};
    for(const k of ["accent","theme","wallpaper","wallColor","photo"]) if(o&&o[k]!=null) r[k]=o[k];
    return r;
  }
  let settingsUnsub=null;
  // Synchronisation temps reel : si le profil est modifie depuis un autre
  // appareil du meme compte, les changements s'appliquent ici tout de suite.
  function listenSettings(){
    if(!me) return;
    if(settingsUnsub) settingsUnsub();
    settingsUnsub=onValue(dbRef(rtdb,`users/${me.uid}/settings`),snap=>{
      const remote=snap.val();
      if(!remote) return;
      if(JSON.stringify(cleanSettings(remote))===JSON.stringify(cleanSettings(settings))) return;
      settings={accent:null,theme:null,wallpaper:null,wallColor:null,photo:null,...remote};
      applySettings();
      showToast("Profil mis à jour depuis un autre appareil ⚙️","info");
    });
  }
  function setTheme(t){
    settings.theme=t; document.documentElement.dataset.theme=t; localStorage.setItem("messagerie-theme",t);
    applySettings(); saveSettings();
    showToast(t==="dark"?"Thème sombre activé":"Thème clair activé","success");
  }
  $("theme").onclick=()=>setTheme(document.documentElement.dataset.theme==="dark"?"light":"dark");
  $("reloadBtn").onclick=()=>location.reload();
  let deferredPrompt=null;
  window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredPrompt=e;});
  window.addEventListener("appinstalled",()=>{deferredPrompt=null;showToast("Application installée 🎉","success");});
  $("installApp").onclick=async()=>{
    const standalone=window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
    if(standalone){ showToast("L'application est déjà installée 🎉","info"); return; }
    if(deferredPrompt){
      try{
        deferredPrompt.prompt();
        const result=await deferredPrompt.userChoice;
        if(result && result.outcome==="accepted") showToast("Application installée 🎉","success");
      }catch{}
      deferredPrompt=null;
      return;
    }
    const ios=/iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform==="MacIntel" && navigator.maxTouchPoints>1);
    if(ios){
      showToast("Sur iPhone : bouton Partager ⬆︎ puis « Sur l'écran d'accueil ».","info");
      return;
    }
    showToast("Installation indisponible ici : ouvrez le site dans Chrome ou Safari.","error");
  };
  const colors=["#6c5ce7","#00a8ff","#00b894","#ff7675","#e84393","#fd9644","#0984e3","#6ab04c","#a55eea","#20bf6b"];
  $("palette").innerHTML=colors.map(c=>`<button style="background:${c}" data-color="${c}" title="${c}"></button>`).join("");
  document.querySelectorAll("#palette button").forEach(b=>b.onclick=()=>{$("customColor").value=b.dataset.color});
  $("customize").onclick=()=>{ $("wallColor").value=settings.wallColor||"#eef4fb"; applySettings(); $("customModal").classList.remove("hidden"); };
  $("closeCustom").onclick=()=>$("customModal").classList.add("hidden");
  $("saveColor").onclick=()=>{ const c=$("customColor").value; settings.accent=c; localStorage.setItem("messagerie-accent",c); applySettings(); saveSettings(); $("customModal").classList.add("hidden"); showToast("Couleur appliquée","success"); };
  // Photo de profil
  $("choosePhoto").onclick=()=>$("photoInput").click();
  $("photoInput").onchange=async e=>{
    const f=e.target.files[0]; if(!f) return;
    try{
      settings.photo=await compressImageToDataUrl(f,320,0.85);
      applySettings(); await saveSettings();
      showToast("Photo de profil mise à jour","success");
    }catch(err){ showToast("Image illisible","error"); }
    e.target.value="";
  };
  $("removePhoto").onclick=()=>{ settings.photo=null; applySettings(); saveSettings(); showToast("Photo retirée","info"); };
  // Fond de discussion
  $("chooseWall").onclick=()=>$("wallInput").click();
  $("wallInput").onchange=async e=>{
    const f=e.target.files[0]; if(!f) return;
    try{
      settings.wallpaper=await compressImageToDataUrl(f,1280,0.8);
      applySettings(); await saveSettings();
      showToast("Fond de discussion mis à jour","success");
    }catch(err){ showToast("Image illisible","error"); }
    e.target.value="";
  };
  $("wallColor").oninput=()=>{ settings.wallColor=$("wallColor").value; applySettings(); saveSettings(); };
  $("resetWall").onclick=()=>{ settings.wallpaper=null; settings.wallColor=null; $("wallColor").value="#eef4fb"; applySettings(); saveSettings(); showToast("Fond réinitialisé","info"); };
  // Thème depuis les paramètres
  $("themeDark").onclick=()=>setTheme("dark");
  $("themeLight").onclick=()=>setTheme("light");

  $("authBtn").onclick=async()=>{
    try{
      $("authStatus").textContent="Connexion…";
      await loginOrCreateUser();
      $("authStatus").textContent="Connexion réussie";
    }catch(e){$("authStatus").textContent=e.message}
  };

  $("createUserBtn").onclick=async()=>{
    try{
      $("authStatus").textContent="Création du compte…";
      const key=await createUserAccount();
      $("authStatus").textContent=`Compte créé : ${key}. Vous pouvez maintenant vous connecter.`;
    }catch(e){$("authStatus").textContent=e.message}
  };

  $("goAdmin").onclick=()=>{
    if(!me || Number(me.level)!==1) return;
    window.location.href="connection.html";
  };

  async function changeCurrentPassword(){
    if(!me){ return alert("Vous devez être connecté."); }
    const currentPassword=prompt("Mot de passe actuel :");
    if(currentPassword===null) return;
    const nextPassword=prompt("Nouveau mot de passe :");
    if(nextPassword===null) return;
    if((me.password||"")!==currentPassword){ return alert("Mot de passe actuel incorrect."); }
    if(!nextPassword.trim()){ return alert("Le nouveau mot de passe est vide."); }
    const updated={...me,password:String(nextPassword).trim()};
    await dbSet(dbRef(rtdb,`users/${me.uid}`), updated);
    me.password=updated.password;
    sessionStorage.setItem("messageriePassword",me.password);
    await openUserSession(me.uid,me.password);
    alert("Mot de passe modifié.");
  }

  async function deleteCurrentUserAccount(){
    if(!me){ return alert("Vous devez être connecté."); }
    const password=prompt("Confirmez votre mot de passe pour supprimer votre compte :");
    if(password===null) return;
    if((me.password||"")!==password){ return alert("Mot de passe incorrect."); }
    if(!confirm("Supprimer définitivement votre compte et toutes vos données ?")) return;
    await closeUserSession();
    await dbRemove(dbRef(rtdb,`users/${me.uid}`));
    sessionStorage.removeItem("messagerieUserKey");
    sessionStorage.removeItem("messageriePassword");
    me=null; active=null;
    if(settingsUnsub){ settingsUnsub(); settingsUnsub=null; }
    setComposerVisible(false);
    updateAdminButton();
    if(unsubChats) unsubChats();
    if(unsubMessages) unsubMessages();
    teardownCallListeners();
    $("login").classList.remove("hidden");
    $("messages").innerHTML='<div class="empty">Compte supprimé.</div>';
    alert("Compte supprimé.");
  }

  $("changePasswordBtn").onclick=changeCurrentPassword;
  $("deleteAccountBtn").onclick=deleteCurrentUserAccount;
  $("renameGroupBtn").onclick=async()=>{
    if(!active || active.type !== "group") return alert("Sélectionnez un groupe.");
    if(active.ownerId !== me.uid) return alert("Seul le créateur peut renommer le groupe.");
    const newName=prompt("Nouveau nom du groupe :", active.name || "");
    if(newName===null) return;
    const clean=String(newName).trim();
    if(!clean) return alert("Le nom du groupe ne peut pas être vide.");
    const updated=withMemberMap({...active, name:clean, updatedAt:Date.now()});
    await dbSet(dbRef(rtdb,`conversations/${active.id}`),{...(await dbGet(dbRef(rtdb,`conversations/${active.id}`))).val()||{}, ...updated});
    await dbSet(dbRef(rtdb,`groups/${active.id}`),{...(await dbGet(dbRef(rtdb,`groups/${active.id}`))).val()||{}, ...updated});
    for(const uid of updated.members || []){
      await dbSet(dbRef(rtdb,`users/${uid}/conversations/${active.id}`),{...updated, id:active.id, name:clean});
      await dbSet(dbRef(rtdb,`users/${uid}/groups/${active.id}`),{id:active.id, type:"group", name:clean});
    }
    active=updated;
    showToast("Groupe renommé");
  };

  $("leaveGroupBtn").onclick=async()=>{
    if(!active || active.type !== "group") return alert("Sélectionnez un groupe.");
    if(active.ownerId === me.uid && (active.members || []).length > 1){
      const nextMember=(active.members || []).find(uid => uid !== me.uid);
      if(nextMember){
        const nextSnap=await dbGet(dbRef(rtdb,`users/${nextMember}`));
        const nextUser=nextSnap.val()||{};
        const updated=withMemberMap({...active, ownerId:nextMember, members:(active.members||[]).filter(uid => uid !== me.uid), memberNames:(active.memberNames||[]).filter(name => name !== `${me.firstName} ${me.lastName}`), updatedAt:Date.now()});
        await dbSet(dbRef(rtdb,`conversations/${active.id}`),{...(await dbGet(dbRef(rtdb,`conversations/${active.id}`))).val()||{}, ...updated});
        await dbSet(dbRef(rtdb,`groups/${active.id}`),{...(await dbGet(dbRef(rtdb,`groups/${active.id}`))).val()||{}, ...updated});
        for(const uid of updated.members || []){
          await dbSet(dbRef(rtdb,`users/${uid}/conversations/${active.id}`),{...updated, id:active.id, name: updated.name});
        }
        await dbRemove(dbRef(rtdb,`users/${me.uid}/conversations/${active.id}`));
        await dbRemove(dbRef(rtdb,`users/${me.uid}/groups/${active.id}`));
        active=updated;
        showToast(`Vous avez quitté le groupe. ${nextUser.firstName||""} ${nextUser.lastName||""}`.trim() || "Le groupe a un nouveau propriétaire");
        return;
      }
    }
    if(active.ownerId === me.uid && (active.members || []).length <= 1){
      await dbRemove(dbRef(rtdb,`conversations/${active.id}`));
      await dbRemove(dbRef(rtdb,`groups/${active.id}`));
      await dbRemove(dbRef(rtdb,`users/${me.uid}/conversations/${active.id}`));
      await dbRemove(dbRef(rtdb,`users/${me.uid}/groups/${active.id}`));
      active=null; setComposerVisible(false); $("messages").innerHTML='<div class="empty">Groupe supprimé.</div>';
      showToast("Groupe supprimé");
      return;
    }
    const updated=withMemberMap({...active, members:(active.members||[]).filter(uid => uid !== me.uid), memberNames:(active.memberNames||[]).filter(name => name !== `${me.firstName} ${me.lastName}`), updatedAt:Date.now()});
    await dbSet(dbRef(rtdb,`conversations/${active.id}`),{...(await dbGet(dbRef(rtdb,`conversations/${active.id}`))).val()||{}, ...updated});
    await dbSet(dbRef(rtdb,`groups/${active.id}`),{...(await dbGet(dbRef(rtdb,`groups/${active.id}`))).val()||{}, ...updated});
    for(const uid of updated.members || []){
      await dbSet(dbRef(rtdb,`users/${uid}/conversations/${active.id}`),{...updated, id:active.id, name: updated.name});
    }
    await dbRemove(dbRef(rtdb,`users/${me.uid}/conversations/${active.id}`));
    await dbRemove(dbRef(rtdb,`users/${me.uid}/groups/${active.id}`));
    active=updated;
    showToast("Vous avez quitté le groupe");
  };

  $("logout").onclick=async()=>{
    await closeUserSession();
    sessionStorage.removeItem("messagerieUserKey");
    sessionStorage.removeItem("messageriePassword");
    me=null; active=null;
    if(settingsUnsub){ settingsUnsub(); settingsUnsub=null; }
    setComposerVisible(false);
    updateAdminButton();
    teardownCallListeners();
    if(unsubChats) unsubChats();
    if(unsubMessages) unsubMessages();
    $("login").classList.remove("hidden");
    $("messages").innerHTML='<div class="empty">Déconnecté.</div>';
  };

  function listenChats(){
    if(unsubChats) unsubChats();
    if(!me) return;
    const ref=dbRef(rtdb,`users/${me.uid}/conversations`);
    unsubChats=onValue(ref,snap=>{
      const list=[]; const entries=snap.val()||{}; Object.values(entries).forEach(item=>item&&list.push(item));
      list.sort((a,b)=>(b.updatedAt||b.createdAt||0)-(a.updatedAt||a.createdAt||0));
      // Indexe les conversations dans la session de securite (regles RTDB).
      list.forEach(c=>{ if(c && c.id && !indexedConvs.has(c.id)){ indexedConvs.add(c.id); indexConversation(c.id); } });
      renderChats(list);
    },e=>console.error(e));
  }

  function renderChats(list){
    lastChatList=list;
    const term=$("search").value.toLowerCase();
    $("chats").innerHTML="";
    list.filter(c=>(c.name||c.members?.join(" ")||"").toLowerCase().includes(term)).forEach(c=>{
      const label=c.type==="group"?(c.name||"Groupe"): (c.name||"Conversation privée");
      const preview=c.lastMessage?String(c.lastMessage).replace(/\s+/g," ").slice(0,42):(c.type==="group"?"Groupe":"Conversation privée");
      const partnerUid=partnerOf(c);
      const partnerPhoto=partnerUid&&usersCache[partnerUid]?.settings?.photo;
      const el=document.createElement("div");el.className="chat"+(active?.id===c.id?" active":"");
      el.innerHTML=`<div class="avatar">${avatarHtml(label,partnerPhoto)}</div><div class="chatInfo"><b>${esc(label)}</b><small>${esc(preview)}</small></div>`;
      el.onclick=()=>openChat(c);$("chats").appendChild(el);
    });
  }
  $("search").oninput=()=>{ if(lastChatList) renderChats(lastChatList); };

  async function openChat(c){
    active=c;$("headerName").textContent=c.type==="group"?c.name:(c.name||"Conversation privée");
    $("sidebar").classList.remove("mobile"); // mobile : referme la liste des discussions
    setComposerVisible(true);
    const partnerUid=partnerOf(c);const partnerPhoto=partnerUid&&usersCache[partnerUid]?.settings?.photo;
    $("headerAvatar").innerHTML=avatarHtml($("headerName").textContent,partnerPhoto);$("headerStatus").textContent=c.type==="group"?"Groupe sécurisé":"Conversation privée";
    if(unsubMessages)unsubMessages();
    // Les appels entrants sont surveillés globalement par setupCallListeners() pour toutes les conversations.
    const messagesRef=dbRef(rtdb,`conversations/${c.id}/messages`);
    unsubMessages=onValue(messagesRef,snap=>{
      const items=[]; const data=snap.val()||{}; Object.entries(data).forEach(([id,val])=>items.push({id,...val}));
      items.sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
      $("messages").innerHTML="";
      if(!items.length){$("messages").innerHTML='<div class="empty">Aucune discussion pour le moment. Écrivez le premier message 👋</div>';return}
      items.forEach(renderMessage);
      $("messages").scrollTop=$("messages").scrollHeight;
    });
    document.querySelectorAll(".chat").forEach(x=>x.classList.remove("active"));
  }

  async function getAudioDuration(blob){
    if(!blob) return 0;
    const url=URL.createObjectURL(blob);
    try{
      return await new Promise((resolve)=>{
        const audio=new Audio();
        audio.preload="metadata";
        audio.onloadedmetadata=()=>{ const seconds=Number.isFinite(audio.duration)?Math.round(audio.duration):0; URL.revokeObjectURL(url); resolve(seconds); };
        audio.onerror=()=>{ URL.revokeObjectURL(url); resolve(0); };
        audio.src=url;
      });
    }catch{return 0;}
  }

  function renderMessage(m){
    const row=document.createElement("div");row.className="msgRow "+(m.senderId===me.uid?"mine":"");
    let body="";
    const mediaUrl=safeUrl(m.data||m.url);
    if(m.kind==="image") body=`<img src="${escAttr(mediaUrl)}" alt="image">`;
    else if(m.kind==="audio") {
      const durationLabel = m.durationSeconds!==undefined ? `${formatDuration(m.durationSeconds)}` : "audio";
      body=`<div class="voiceWrap"><div class="voiceMeta"><strong>🎙</strong> Message vocal · ${durationLabel}</div><audio controls preload="metadata" src="${escAttr(mediaUrl)}"></audio></div>`;
    }
    else if(m.kind==="file") body=`<div class="file">📎 <a href="${escAttr(mediaUrl)}" download="${esc(m.fileName||"Fichier")}" target="_blank" rel="noopener">${esc(m.fileName||"Fichier")}</a></div>`;
    else body=esc(m.text||"").replace(/\n/g,"<br>");
    const time = m.createdAt && typeof m.createdAt === "number" ? new Date(m.createdAt).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}) : "…";
    const deleteButton = m.senderId===me.uid ? `<button class="msgDelete" data-msg-id="${m.id}" title="Supprimer">×</button>` : "";
    row.innerHTML=`<div class="bubble">${body}<div class="meta">${m.senderId===me.uid?"Vous":esc(m.senderEmail||"")} · ${time}</div>${deleteButton}</div>`;
    if(m.senderId===me.uid){row.title="Cliquer pour supprimer";row.onclick=()=>deleteMessage(m); const btn=row.querySelector(".msgDelete"); if(btn){ btn.onclick=async ev=>{ev.stopPropagation(); await deleteMessage(m);}; } }
    $("messages").appendChild(row);
  }

  async function sendMessage(text,kind="text",extra={}){
    if(!active||(!text&&kind==="text"))return;
    const message={text:text||"",kind,senderId:me.uid,senderEmail:me.displayName||`${me.firstName} ${me.lastName}`,createdAt:Date.now(),...extra};
    const key=push(dbRef(rtdb,`conversations/${active.id}/messages`)).key;
    await dbSet(dbRef(rtdb,`conversations/${active.id}/messages/${key}`),message);
    const kindLabels={audio:"🎙 Message vocal",image:"🖼 Photo",file:"📎 Fichier"};
    const preview=kind==="text"?(text||"Message"):(kindLabels[kind]||kind);
    await dbSet(dbRef(rtdb,`conversations/${active.id}`),{...((await dbGet(dbRef(rtdb,`conversations/${active.id}`))).val()||{}),updatedAt:Date.now(),lastMessage:preview});
    for(const uid of (active.members||[])){
      try{
        const memberSnap=await dbGet(dbRef(rtdb,`users/${uid}/conversations/${active.id}`));
        if(memberSnap.exists()){
          await dbSet(dbRef(rtdb,`users/${uid}/conversations/${active.id}`),{...memberSnap.val(),updatedAt:Date.now(),lastMessage:preview});
        }
      }catch{}
    }
  }
  $("send").onclick=()=>{const t=$("messageInput").value.trim();if(t){sendMessage(t).catch(e=>showToast("Envoi impossible : "+(e?.message||e),"error"));$("messageInput").value=""}};
  $("messageInput").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();$("send").click()}};

  $("attach").onclick=()=>$("fileInput").click();
  $("fileInput").onchange=async e=>{
    const file=e.target.files[0];if(!file||!active)return;
    try{
      let dataUrl,mimeType=file.type;
      if(file.type.startsWith("image/") && !(file.size<=300*1024)){
        // Grande photo : on recompresse cote expediteur pour rester leger dans la base.
        dataUrl=await compressImageToDataUrl(file);
        mimeType="image/jpeg";
      }else{
        if(file.size>FILE_MAX_MB*1024*1024){
          throw new Error(`Fichier trop volumineux (${(file.size/1048576).toFixed(1)} Mo). Maximum : ${FILE_MAX_MB} Mo.`);
        }
        dataUrl=await blobToDataUrl(file);
      }
      const kind=file.type.startsWith("image/")?"image":"file";
      await sendMessage("",kind,{data:dataUrl,fileName:file.name,mimeType});
    }catch(err){showToast("Envoi impossible : "+(err.message||err),"error")}
    e.target.value="";
  };

  const VOICE_MAX_SECONDS=120;
  function resetVoiceUi(){
    if($("sendVoice")) $("sendVoice").classList.remove("visible");
    if($("cancelVoice")) $("cancelVoice").classList.remove("visible");
    if($("voiceStatus")) $("voiceStatus").classList.add("hidden");
    if($("voice")) $("voice").textContent="🎙";
    if($("voice")) $("voice").classList.remove("recording");
    voiceReadyBlob=null;
    voiceReadyMeta=null;
    chunks=[];
  }

  function updateVoiceTimer(){
    const elapsed=Math.max(0, Math.floor((Date.now()-voiceRecordingStartedAt)/1000));
    const label=`${Math.floor(elapsed/60)}:${String(elapsed%60).padStart(2,'0')}`;
    const voiceStatus=$("voiceStatus");
    if(voiceStatus){ voiceStatus.textContent=label; voiceStatus.classList.remove("hidden"); }
    if($("voice")) $("voice").textContent=`■ ${label}`;
    if(elapsed>=VOICE_MAX_SECONDS && recorder && recorder.state==="recording"){
      showToast(`Durée maximale atteinte (${VOICE_MAX_SECONDS/60} min)`,"info");
      try{ recorder.stop(); }catch{}
    }
  }


  async function sendRecordedVoice(){
    if(!active || !voiceReadyBlob || !voiceReadyMeta){
      return showToast("Aucun message vocal prêt à être envoyé.","error");
    }
    const button=$("sendVoice");
    if(button) button.disabled=true;
    try{
      const prepared=await prepareVoiceBlob(voiceReadyBlob, voiceReadyMeta.mimeType, voiceReadyMeta.durationSeconds);
      const ext = /wav/i.test(prepared.mimeType) ? "wav" : /mp4|aac/i.test(prepared.mimeType) ? "m4a" : /ogg/i.test(prepared.mimeType) ? "ogg" : "webm";
      const dataUrl=await blobToDataUrl(prepared.blob);
      await sendMessage("", "audio",{data:dataUrl,fileName:`message-vocal.${ext}`,mimeType:prepared.mimeType,durationSeconds:prepared.durationSeconds});
      resetVoiceUi();
      showToast("Message vocal envoyé","success");
    }catch(error){
      console.error(error);
      showToast("Impossible d'envoyer le message vocal : "+(error?.message||error),"error");
    }finally{
      if(button) button.disabled=false;
    }
  }

  $("voice").onclick=async()=>{
    if(!active){ return showToast("Ouvrez une conversation pour envoyer un message vocal.","error"); }
    if(!window.MediaRecorder || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
      return showToast("Enregistrement vocal non supporté par ce navigateur.","error");
    }
    if(recorder){
      recorder.stop();
      return;
    }
    let stream=null;
    try{
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
    }catch(e){
      console.error(e);
      showToast("Micro indisponible. Utilisez HTTPS (ou localhost) et autorisez le microphone.","error");
      return;
    }
    let rec=null;
    try{
      const mimeType=pickRecorderMimeType();
      rec = mimeType ? new MediaRecorder(stream,{mimeType}) : new MediaRecorder(stream);
    }catch(e){
      try{ rec=new MediaRecorder(stream); }
      catch(e2){ stream.getTracks().forEach(t=>t.stop()); showToast("Enregistrement impossible sur cet appareil.","error"); return; }
    }
    recorder=rec;
    chunks=[];
    voiceRecordingStartedAt=Date.now();
    voiceReadyBlob=null;
    voiceReadyMeta=null;
    $("sendVoice").classList.remove("visible");
    $("cancelVoice").classList.remove("visible");
    $("voice").classList.add("recording");
    $("voice").textContent="■ 0:00";
    if(voiceTimerInterval) clearInterval(voiceTimerInterval);
    voiceTimerInterval=setInterval(updateVoiceTimer,250);
    if(navigator.vibrate){ try{ navigator.vibrate(60); }catch{} }
    rec.ondataavailable=e=>{ if(e.data && e.data.size) chunks.push(e.data); };
    rec.onstop=async()=>{
      stream.getTracks().forEach(t=>t.stop());
      if(voiceTimerInterval){ clearInterval(voiceTimerInterval); voiceTimerInterval=null; }
      const finalMimeType=rec.mimeType||"audio/webm";
      const blob=new Blob(chunks,{type:finalMimeType});
      const durationSeconds=Math.max(1,Math.round((Date.now()-voiceRecordingStartedAt)/1000));
      recorder=null;
      $("voice").classList.remove("recording");
      $("voice").textContent="🎙";
      if(!chunks.length){ resetVoiceUi(); return showToast("Aucun son enregistré","error"); }
      voiceReadyBlob=blob;
      voiceReadyMeta={mimeType:finalMimeType,durationSeconds};
      $("sendVoice").classList.add("visible");
      $("cancelVoice").classList.add("visible");
      const label=`${Math.floor(durationSeconds/60)}:${String(durationSeconds%60).padStart(2,'0')}`;
      $("voiceStatus").textContent=label;
      $("voiceStatus").classList.remove("hidden");
    };
    rec.start();
  };
  $("sendVoice").onclick=sendRecordedVoice;
  $("cancelVoice").onclick=()=>{
    if(!voiceReadyBlob){ resetVoiceUi(); return; }
    resetVoiceUi();
    showToast("Message vocal annulé","info");
  };

  // Les opérations d'appel sont maintenant gérées par `call.html`.
  function stopCall(){ /* géré dans call.html */ }
  function startAudioCall(){
    if(!me){ return showToast("Connectez-vous pour appeler.","error"); }
    if(!active){ return showToast("Ouvrez d'abord une conversation pour appeler.","error"); }
    if(active.type!=="private"){ return showToast("Les appels audio ne sont disponibles qu'en conversation privée.","error"); }
    const calleeId=(active.members||[]).find(uid=>uid!==me.uid)||null;
    const session = { mode: 'outgoing', activeId: active.id, convId: active.id, calleeId, meId: me.uid, meName: me.displayName||`${me.firstName} ${me.lastName}`, peerName: active.name || $("headerName").textContent || 'contact' };
    sessionStorage.setItem('callSession', JSON.stringify(session));
    window.location.href = 'call.html';
  }
  // La logique d'appel (création/acceptation) a été déplacée dans call.html.
  // Les actions d'appel dans l'interface principale redirigent maintenant vers la page d'appel dédiée.
  $("audioCall").onclick=startAudioCall;

  async function deleteMessage(m){
    if(m.senderId!==me.uid)return;
    if(!confirm("Supprimer ce message ?"))return;
    await dbRemove(dbRef(rtdb,`conversations/${active.id}/messages/${m.id}`));
  }

  async function renderUserSuggestions(){
    const input=$("modalInput");
    if(input.dataset.searchMode !== "users"){ input.dataset.searchMode = "none"; $("modalSuggestions").classList.remove("visible"); $("modalSuggestions").innerHTML=""; return; }
    const query=input.value.trim();
    const list=$("modalSuggestions");
    if(!query || query.length < 2){ list.classList.remove("visible"); list.innerHTML=""; return; }
    const snap=await dbGet(dbRef(rtdb,"users"));
    const users=Object.values(snap.val()||{}).filter(Boolean);
    const matches=users.filter(user => {
      const label=`${user.firstName||""} ${user.lastName||""}`.trim();
      return label.toLowerCase().includes(query.toLowerCase()) || (user.displayName||"").toLowerCase().includes(query.toLowerCase()) || (user.uid||"").toLowerCase().includes(query.toLowerCase());
    }).slice(0,6);
    if(!matches.length){ list.classList.remove("visible"); list.innerHTML=""; return; }
    list.innerHTML=matches.map(user => `<button class="suggestion" data-user-name="${esc(`${user.firstName||""} ${user.lastName||""}`.trim())}"><span>${esc(`${user.firstName||""} ${user.lastName||""}`.trim() || user.uid)}</span><small>${esc(user.uid || "utilisateur")}</small></button>`).join("");
    list.classList.add("visible");
    list.querySelectorAll(".suggestion").forEach(button => {
      button.onclick=()=>{
        $("modalInput").value=button.dataset.userName || "";
        list.classList.remove("visible");
      };
    });
  }

  function modal(title,help,placeholder,callback){
    $("modalTitle").textContent=title;$("modalHelp").textContent=help;$("modalInput").placeholder=placeholder;$("modalInput").value="";
    $("modalInput").dataset.searchMode = placeholder === "Nom Prénom" ? "users" : "none";
    $("modalSuggestions").innerHTML=""; $("modalSuggestions").classList.remove("visible");
    $("modal").classList.remove("hidden");
    $("modalInput").oninput=renderUserSuggestions;
    $("modalOk").onclick=async()=>{const v=$("modalInput").value.trim();if(v){await callback(v);$("modal").classList.add("hidden");$("modalSuggestions").classList.remove("visible");}};
  }
  $("closeModal").onclick=()=>$("modal").classList.add("hidden");

  $("newChat").onclick=()=>modal("Nouvelle discussion","Entrez le nom complet de la personne.","Nom Prénom",async name=>{
    const other=await findUserByName(name);
    if(!other){return alert("Utilisateur introuvable.");}
    if(other.uid===me.uid){return alert("Vous ne pouvez pas créer une conversation avec vous-même.");}
    const members=[me.uid,other.uid].sort();
    const id=members.join("_");
    const memberNames=[me.displayName||`${me.firstName} ${me.lastName}`,`${other.firstName} ${other.lastName}`];
    const conv=withMemberMap({id,type:"private",name:`${other.firstName} ${other.lastName}`,members,memberNames,createdAt:Date.now(),updatedAt:Date.now()});
    await dbSet(dbRef(rtdb,`conversations/${id}`),{...conv, messages:{} });
    await dbSet(dbRef(rtdb,`users/${me.uid}/conversations/${id}`),{...conv,name:`${other.firstName} ${other.lastName}`});
    await dbSet(dbRef(rtdb,`users/${other.uid}/conversations/${id}`),{...conv,name:`${me.firstName} ${me.lastName}`});
    await indexConversation(id);
  });

  $("newGroup").onclick=()=>modal("Créer un groupe","Entrez le nom du groupe.","Nom du groupe",async name=>{
    const list=prompt("Ajouter des membres (séparés par des virgules, ex: Jean Dupont, Claire Martin)","");
    const names=(list||"").split(",").map(x=>x.trim()).filter(Boolean);
    const members=[me.uid];
    const memberNames=[me.displayName||`${me.firstName} ${me.lastName}`];
    for(const entry of names){
      const user=await findUserByName(entry);
      if(user && !members.includes(user.uid)){ members.push(user.uid); memberNames.push(`${user.firstName} ${user.lastName}`); }
    }
    const id=`group_${Date.now()}`;
    const group=withMemberMap({id,type:"group",name,members,memberNames,ownerId:me.uid,createdAt:Date.now(),updatedAt:Date.now(),messages:{}});
    await dbSet(dbRef(rtdb,`conversations/${id}`),group);
    await dbSet(dbRef(rtdb,`groups/${id}`),group);
    for(const uid of members){
      await dbSet(dbRef(rtdb,`users/${uid}/groups/${id}`),{id,type:"group",name});
      await dbSet(dbRef(rtdb,`users/${uid}/conversations/${id}`),{...group, id, name});
    }
    await indexConversation(id);
    alert("Groupe créé.");
  });

  $("deleteConversation").onclick=async()=>{
    if(!active)return;if(!confirm("Supprimer cette conversation pour vous ?"))return;
    if(active.type==="group" && active.ownerId!==me.uid)return alert("Seul le créateur peut supprimer le groupe.");
    await dbRemove(dbRef(rtdb,`conversations/${active.id}`));
    await dbRemove(dbRef(rtdb,`users/${me.uid}/conversations/${active.id}`));
    if(active.type==="group"){
      for(const uid of active.members||[]){ if(uid!==me.uid){ await dbRemove(dbRef(rtdb,`users/${uid}/conversations/${active.id}`)); } }
    }
    active=null;setComposerVisible(false);$("messages").innerHTML='<div class="empty">Conversation supprimée.</div>';
  };

  $("mobileMenu").onclick=()=>$("sidebar").classList.toggle("mobile");
  // Mobile : ferme la sidebar quand on touche a cote d'elle.
  document.addEventListener("click",e=>{
    const sb=$("sidebar");
    if(sb.classList.contains("mobile") && !sb.contains(e.target) && e.target.id!=="mobileMenu") sb.classList.remove("mobile");
  });
  // Mobile : le bouton "..." ouvre le menu des actions de conversation.
  const headerActions=document.querySelector(".headerActions");
  $("headerMore").onclick=e=>{ e.stopPropagation(); headerActions.classList.toggle("open"); };
  document.addEventListener("click",e=>{
    if(headerActions.classList.contains("open") && !headerActions.contains(e.target) && e.target.id!=="headerMore") headerActions.classList.remove("open");
  });
  headerActions.addEventListener("click",()=>headerActions.classList.remove("open"));
  $("sidebar").addEventListener("click", e => {
    const chat = e.target.closest(".chat");
    if(chat && window.innerWidth <= 800){ $("sidebar").classList.remove("mobile"); }
  });
  $("messages").addEventListener("click", () => {
    if(window.innerWidth <= 800){ $("sidebar").classList.remove("mobile"); }
  });
  document.getElementById("addGroupMember")?.addEventListener("click",async()=>{
    if(!active || active.type!=="group"){return alert("Sélectionnez un groupe.");}
    const name=prompt("Nom complet de la personne à ajouter au groupe :","");
    if(!name) return;
    const user=await findUserByName(name);
    if(!user){return alert("Utilisateur introuvable.");}
    const snap=await dbGet(dbRef(rtdb,`groups/${active.id}`)); const current=snap.val()||{};
    const members=[...(current.members||[])];
    if(members.includes(user.uid)){return alert("Cette personne est déjà membre du groupe.");}
    members.push(user.uid);
    const memberNames=[...(current.memberNames||[]),`${user.firstName} ${user.lastName}`];
    const updated=withMemberMap({...current,members,memberNames,updatedAt:Date.now()});
    await dbSet(dbRef(rtdb,`groups/${active.id}`),updated);
    await dbSet(dbRef(rtdb,`conversations/${active.id}`),{...(await dbGet(dbRef(rtdb,`conversations/${active.id}`))).val()||{}, ...updated});
    await dbSet(dbRef(rtdb,`users/${user.uid}/groups/${active.id}`),{id:active.id,type:"group",name:current.name});
    await dbSet(dbRef(rtdb,`users/${user.uid}/conversations/${active.id}`),{...updated,id:active.id,name:current.name});
    alert("Membre ajouté au groupe.");
  });

  hydrateSession();
