import { ref as dbRef, set as dbSet, get as dbGet, remove as dbRemove, update as dbUpdate } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-database.js";
import { rtdb } from "./firebase-config.js";
import { registerServiceWorker } from "./pwa.js";
import { ensureAnonymousAuth, closeUserSession } from "./auth.js";
import { $, esc, initials, buildUserKey, withMemberMap } from "./utils.js";

registerServiceWorker();
ensureAnonymousAuth();

async function loadAdminSession(){
  await ensureAnonymousAuth();
  const key=sessionStorage.getItem("adminSessionKey");
  const authorized=sessionStorage.getItem("adminSessionAuthorized")==="true";
  if(!key || !authorized){ window.location.replace("index.html"); return; }
  const snap=await dbGet(dbRef(rtdb,`users/${key}`));
  if(!snap.exists()){ sessionStorage.removeItem("adminSessionKey"); sessionStorage.removeItem("adminSessionAuthorized"); window.location.replace("index.html"); return; }
  const user=snap.val();
  if(Number(user.level)<1){ sessionStorage.removeItem("adminSessionKey"); sessionStorage.removeItem("adminSessionAuthorized"); window.location.replace("index.html"); return; }
  if(Number(user.level)!==1){ await dbUpdate(dbRef(rtdb,`users/${key}`),{level:1}); user.level=1; }
  $("adminEmail").textContent=`${user.firstName||""} ${user.lastName||""}`.trim() || user.uid;
  await loadDashboard();
}

$("back").onclick=()=>location.href="index.html";
$("logout").onclick=async()=>{await closeUserSession();sessionStorage.removeItem("adminSessionKey"); sessionStorage.removeItem("adminSessionAuthorized"); window.location.replace("index.html");};
$("refresh").onclick=loadDashboard;
$("userSearch").oninput=loadDashboard;

function isStrongPassword(password){
  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).{12,}$/.test(password);
}

$("changeAdminPassword").onclick=async()=>{
  const key=sessionStorage.getItem("adminSessionKey");
  if(!key) return;
  const current=prompt("Mot de passe admin actuel :");
  if(current===null) return;
  const snap=await dbGet(dbRef(rtdb,`users/${key}`));
  const user=snap.val()||{};
  if(current!==user.password) return alert("Mot de passe actuel incorrect.");
  const next=prompt("Nouveau mot de passe admin (12 caractères, majuscule, minuscule, chiffre et symbole) :");
  if(next===null) return;
  if(!isStrongPassword(next)) return alert("Le mot de passe doit contenir au moins 12 caractères, une majuscule, une minuscule, un chiffre et un symbole.");
  await dbUpdate(dbRef(rtdb,`users/${key}`),{password:next});
  alert("Mot de passe administrateur mis à jour.");
};

async function changeUserLevel(key,delta){
  const adminKey=sessionStorage.getItem("adminSessionKey");
  if(!key || key===adminKey) return alert("Le niveau de l’administrateur ne peut pas être modifié ici.");
  const snap=await dbGet(dbRef(rtdb,`users/${key}`));
  if(!snap.exists()) return alert("Utilisateur introuvable.");
  const user=snap.val()||{};
  const level=Math.max(0,Math.min(1,(Number(user.level)||0)+delta));
  await dbUpdate(dbRef(rtdb,`users/${key}`),{level});
  await loadDashboard();
}

function getUserDisplay(user){
  return `${user?.firstName||""} ${user?.lastName||""}`.trim() || user?.displayName || user?.uid || "Utilisateur";
}

function getUserKeyFromObject(value){
  return value?.uid || value?.id || value?.key || "";
}

async function findUsersByNames(list){
  const names=(list||"").split(",").map(x=>x.trim()).filter(Boolean);
  const usersSnap=await dbGet(dbRef(rtdb,"users"));
  const users=usersSnap.val()||{};
  const found=[];
  for(const name of names){
    const target=String(name).trim();
    if(!target) continue;
    const match=Object.values(users).find(u => {
      const label=`${u?.firstName||""} ${u?.lastName||""}`.trim().toLowerCase();
      return label === target.toLowerCase() || `${u?.firstName||""} ${u?.lastName||""}`.toLowerCase().includes(target.toLowerCase());
    });
    if(match && !found.some(u => (u.uid||u.id) === (match.uid||match.id))) found.push(match);
  }
  return found;
}

$("resetPasswordsBtn").onclick=async()=>{
  const usersSnap=await dbGet(dbRef(rtdb,"users"));
  const users=usersSnap.val()||{};
  const newPassword=prompt("Nouveau mot de passe pour tous les comptes :","123456");
  if(newPassword===null) return;
  const clean=String(newPassword).trim();
  if(!clean){ return alert("Le mot de passe ne peut pas être vide."); }
  for(const key of Object.keys(users)){
    const user=users[key];
    if(user && typeof user === "object"){
      await dbSet(dbRef(rtdb,`users/${key}`), { ...user, password: clean });
    }
  }
  alert("Tous les mots de passe ont été réinitialisés.");
  await loadDashboard();
};

async function resetUserPassword(key){
  const userRef=dbRef(rtdb,`users/${key}`);
  const snap=await dbGet(userRef);
  if(!snap.exists()) return alert("Utilisateur introuvable.");
  const user=snap.val();
  const newPassword=prompt(`Nouveau mot de passe pour ${user.firstName||""} ${user.lastName||""}`.trim() || key);
  if(newPassword===null) return;
  const clean=String(newPassword).trim();
  if(!clean) return alert("Le mot de passe ne peut pas être vide.");
  await dbSet(userRef,{...user,password:clean});
  alert("Mot de passe mis à jour.");
  await loadDashboard();
}

async function createUserInDatabase(firstName,lastName,password){
  const trimmedFirst=String(firstName||"").trim();
  const trimmedLast=String(lastName||"").trim();
  const trimmedPass=String(password||"").trim();
  if(!trimmedFirst || !trimmedLast) throw new Error("Le prénom et le nom sont obligatoires.");
  if(!trimmedPass) throw new Error("Le mot de passe est obligatoire.");
  const key=buildUserKey(trimmedFirst,trimmedLast);
  const userRef=dbRef(rtdb,`users/${key}`);
  const snap=await dbGet(userRef);
  if(snap.exists()) throw new Error("Ce compte existe déjà.");
  const payload={
    uid:key,
    firstName:trimmedFirst,
    lastName:trimmedLast,
    displayName:`${trimmedFirst} ${trimmedLast}`,
    password:trimmedPass,
    createdAt:Date.now(),
    conversations:{},
    groups:{},
    level:0
  };
  await dbSet(userRef,payload);
  return key;
}

async function createGroupFromAdmin(){
  const name=prompt("Nom du groupe :");
  if(name===null) return;
  const cleanName=String(name).trim();
  if(!cleanName){ return alert("Le nom du groupe est obligatoire."); }
  const membersPrompt=prompt("Ajouter des membres (séparés par des virgules, ex: Jean Dupont, Claire Martin) :", "");
  const names=(membersPrompt||"").split(",").map(x=>x.trim()).filter(Boolean);
  const usersSnap=await dbGet(dbRef(rtdb,"users"));
  const users=usersSnap.val()||{};
  const allMembers=[];
  const memberNames=[];
  for(const user of Object.values(users)){
    if(!user) continue;
    const uid=user.uid || user.id;
    if(!uid) continue;
    if(uid === sessionStorage.getItem("adminSessionKey")) continue;
    const label=`${user.firstName||""} ${user.lastName||""}`.trim();
    if(names.some(n => label.toLowerCase().includes(n.toLowerCase()))) {
      allMembers.push(uid);
      memberNames.push(label);
    }
  }
  const groupId=`group_${Date.now()}`;
  const group=withMemberMap({
    id: groupId,
    type: "group",
    name: cleanName,
    members: [sessionStorage.getItem("adminSessionKey"), ...allMembers].filter(Boolean),
    memberNames: [getUserDisplay((await dbGet(dbRef(rtdb, `users/${sessionStorage.getItem("adminSessionKey")}`))).val()||{}), ...memberNames].filter(Boolean),
    ownerId: sessionStorage.getItem("adminSessionKey"),
    updatedAt: Date.now(),
    messages: {}
  });
  await dbSet(dbRef(rtdb,`groups/${groupId}`), group);
  await dbSet(dbRef(rtdb,`conversations/${groupId}`), group);
  for(const uid of group.members){

    await dbSet(dbRef(rtdb, `users/${uid}/groups/${groupId}`), { id: groupId, type: "group", name: cleanName });
    await dbSet(dbRef(rtdb, `users/${uid}/conversations/${groupId}`), { ...group, id: groupId, name: cleanName });
  }
  alert("Groupe créé.");
  await loadDashboard();
}

$("createUser").onclick=async()=>{
  const firstName=prompt("Prénom de l’utilisateur :");
  if(firstName===null) return;
  const lastName=prompt("Nom de l’utilisateur :");
  if(lastName===null) return;
  const password=prompt("Mot de passe :");
  if(password===null) return;
  try{
    const key=await createUserInDatabase(firstName,lastName,password);
    alert(`Compte créé : ${key}`);
    await loadDashboard();
  }catch(e){alert(e.message)}
};

$("createGroupBtn").onclick=createGroupFromAdmin;

$("clearAll").onclick=async()=>{
  if(!confirm("Supprimer toutes les conversations et tous les groupes ?")) return;
  try{
    await dbRemove(dbRef(rtdb,"conversations"));
    await dbRemove(dbRef(rtdb,"groups"));
    const usersSnap=await dbGet(dbRef(rtdb,"users"));
    const users=usersSnap.val()||{};
    for(const uid of Object.keys(users)){
      await dbRemove(dbRef(rtdb,`users/${uid}/conversations`));
      await dbRemove(dbRef(rtdb,`users/${uid}/groups`));
    }
    alert("Conversations et groupes supprimés.");
    await loadDashboard();
  }catch(e){alert("Erreur : "+e.message)}
};

async function deleteUserAccount(key){
  if(!key || !confirm("Supprimer définitivement cet utilisateur ?")) return;
  try{
    const userSnap=await dbGet(dbRef(rtdb,`users/${key}`));
    const user=userSnap.val();
    if(user && user.conversations){
      for(const conversationId of Object.keys(user.conversations)){
        await dbRemove(dbRef(rtdb,`users/${key}/conversations/${conversationId}`));
        const convSnap=await dbGet(dbRef(rtdb,`conversations/${conversationId}`));
        const conv=convSnap.val()||{};
        if(conv && conv.members){
          const members=(conv.members||[]).filter(uid => uid !== key);
          const updated=withMemberMap({...conv, members, updatedAt:Date.now()});
          await dbSet(dbRef(rtdb,`conversations/${conversationId}`), updated);
          for(const uid of members){
            await dbSet(dbRef(rtdb, `users/${uid}/conversations/${conversationId}`), { ...updated, id: conversationId, name: updated.name || conv.name });
          }
        }
      }
    }
    if(user && user.groups){
      for(const groupId of Object.keys(user.groups)){
        await dbRemove(dbRef(rtdb,`users/${key}/groups/${groupId}`));
      }
    }
    await dbRemove(dbRef(rtdb, `users/${key}`));
    await loadDashboard();
    alert("Utilisateur supprimé.");
  }catch(e){alert("Suppression impossible : "+e.message)}
}

async function deleteConversationById(id){
  if(!id || !confirm("Supprimer cette conversation ou ce groupe ?")) return;
  try{
    const convSnap=await dbGet(dbRef(rtdb,`conversations/${id}`));
    const conv=convSnap.val()||{};
    if(conv && conv.members){
      for(const uid of conv.members){
        await dbRemove(dbRef(rtdb, `users/${uid}/conversations/${id}`));
        await dbRemove(dbRef(rtdb, `users/${uid}/groups/${id}`));
      }
    }
    await dbRemove(dbRef(rtdb,`conversations/${id}`));
    await dbRemove(dbRef(rtdb,`groups/${id}`));
    await loadDashboard();
    alert("Conversation / groupe supprimé.");
  }catch(e){alert("Suppression impossible : "+e.message)}
}

async function cleanMessage(conversationId, messageId){
  if(!conversationId || !messageId) return;
  if(!confirm("Supprimer ce message ?")) return;
  try{
    const msgRef=dbRef(rtdb, `conversations/${conversationId}/messages/${messageId}`);
    const snap=await dbGet(msgRef);
    const message=snap.val();

    if(message?.storagePath){
      try {
        await dbRemove(dbRef(rtdb, message.storagePath));
      } catch (e) {
        console.warn("Impossible de nettoyer le chemin storage :", e);
      }
    }

    await dbRemove(msgRef);
    const convSnap=await dbGet(dbRef(rtdb, `conversations/${conversationId}`));
    const conv=convSnap.val()||{};
    if(conv && conv.messages){
      const remaining = Object.keys(conv.messages || {}).filter(id => id !== messageId);
      const next = { ...conv, updatedAt: Date.now(), lastMessage: remaining.length ? conv.messages[remaining[remaining.length - 1]]?.text || "message" : "" };
      await dbSet(dbRef(rtdb, `conversations/${conversationId}`), next);
    }
    await loadDashboard();
    alert("Message nettoyé.");
  }catch(e){alert("Nettoyage impossible : "+e.message)}
}

async function cleanConversationMessages(conversationId){
  if(!conversationId || !confirm("Supprimer tous les messages de cette conversation ?")) return;
  try{
    const convSnap=await dbGet(dbRef(rtdb, `conversations/${conversationId}`));
    const conv=convSnap.val()||{};
    const messages=conv.messages || {};

    for(const messageId of Object.keys(messages)){
      const message=messages[messageId];
      if(message && message.storagePath){
        try { await dbRemove(dbRef(rtdb, message.storagePath)); } catch (e) { console.warn("storage déjà absent", e); }
      }
      await dbRemove(dbRef(rtdb, `conversations/${conversationId}/messages/${messageId}`));
    }

    await dbSet(dbRef(rtdb, `conversations/${conversationId}`), {
      ...conv,
      messages: {},
      lastMessage: "",
      updatedAt: Date.now()
    });

    await loadDashboard();
    alert("Messages nettoyés.");
  }catch(e){alert("Nettoyage impossible : "+e.message)}
}

async function loadDashboard(){
  try{
    const [uSnap,cSnap,gSnap]=await Promise.all([
      dbGet(dbRef(rtdb,"users")),
      dbGet(dbRef(rtdb,"conversations")),
      dbGet(dbRef(rtdb,"groups"))
    ]);

    const users=[]; const usersObj=uSnap.val()||{}; Object.values(usersObj).forEach(u=>u&&users.push({id:u.uid||u.id,...u}));
    const conversations=[]; const convObj=cSnap.val()||{}; Object.values(convObj).forEach(c=>c&&conversations.push({id:c.id||c.uid||c.name,...c}));
    const groupsObj=gSnap.val()||{}; Object.values(groupsObj).forEach(g=>g&&conversations.push({id:g.id,...g}));

    let messageTotal=0;
    for(const c of conversations){
      if(c && c.messages && typeof c.messages === "object"){
        messageTotal += Object.keys(c.messages).length;
      }
    }

    const term=String($("userSearch")?.value||"").trim().toLowerCase();
    const filteredUsers=term ? users.filter(u => `${u.firstName||""} ${u.lastName||""}`.toLowerCase().includes(term) || (u.uid||u.id||"").toLowerCase().includes(term) || (u.displayName||"").toLowerCase().includes(term)) : users;

    $("userCount").textContent=users.length;
    $("conversationCount").textContent=conversations.length;
    $("groupCount").textContent=conversations.filter(c=>c.type==="group").length;
    $("messageCount").textContent=messageTotal;

    renderUsers(filteredUsers);
    renderConversations(conversations);
  }catch(e){alert("Erreur de chargement : "+e.message)}
}

function renderUsers(list){
  $("users").innerHTML=list.length ? list.map(u => {
    const key = u.uid || u.id || "";
    const displayName = getUserDisplay(u);
    const level=Math.max(0,Math.min(1,Number(u.level)||0));
    return `<div class="row"><div class="avatar">${initials(displayName)}</div><div class="info"><b>${esc(displayName)}${level===1 ? " · Admin" : ""}</b><small>${esc(u.email || key || "utilisateur")} · Niveau ${level}/1</small></div><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-level-down="${esc(key)}" title="Baisser le niveau">−</button><button class="btn" data-level-up="${esc(key)}" title="Augmenter le niveau">＋</button><button class="btn" data-reset-key="${esc(key)}">Mdp</button><button class="btn" data-copy-key="${esc(key)}">Clé</button><button class="btn danger" data-user-key="${esc(key)}">Supprimer</button></div></div>`;
  }).join("") : '<div class="empty">Aucun utilisateur.</div>';

  document.querySelectorAll("[data-level-up]").forEach(button=>button.onclick=()=>changeUserLevel(button.dataset.levelUp,1));
  document.querySelectorAll("[data-level-down]").forEach(button=>button.onclick=()=>changeUserLevel(button.dataset.levelDown,-1));

  document.querySelectorAll("[data-reset-key]").forEach(button=>{
    button.onclick=async()=>{
      const key=button.dataset.resetKey;
      if(!key) return;
      await resetUserPassword(key);
    };
  });

  document.querySelectorAll("[data-copy-key]").forEach(button=>{
    button.onclick=async()=>{
      const key=button.dataset.copyKey;
      if(!key) return;
      try{ await navigator.clipboard.writeText(key); alert("Clé copiée : "+key); }catch{ alert("Clé : "+key); }
    };
  });

  document.querySelectorAll("[data-user-key]").forEach(button=>{
    button.onclick=async()=>{
      const key=button.dataset.userKey;
      if(!key) return;
      await deleteUserAccount(key);
    };
  });
}

function renderConversations(list){
  $("conversations").innerHTML=list.length ? list.map(c => {
    const label = c.type === "group" ? (c.name || "Groupe") : ((c.memberNames && c.memberNames.length) ? c.memberNames.join(" ↔ ") : "Conversation privée");
    const members = Array.isArray(c.members) ? c.members.length : 0;
    const preview = c.lastMessage || (c.messages ? `${Object.keys(c.messages).length} messages` : "Aucun message");
    return `<div class="row"><div class="avatar">${c.type === "group" ? "👥" : "💬"}</div><div class="info"><b>${esc(label)}</b><small>${c.type === "group" ? "Groupe" : "Privée"} · ${members} membre(s) · ${esc(preview)}</small></div><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-clean-conversation="${esc(c.id || "")}">Nettoyer</button><button class="btn danger" data-del="${esc(c.id || "")}">Supprimer</button></div></div>`;
  }).join("") : '<div class="empty">Aucune conversation.</div>';

  document.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => {
    const id = b.dataset.del;
    if(!id) return;
    await deleteConversationById(id);
  });

  document.querySelectorAll("[data-clean-conversation]").forEach(b => b.onclick = async () => {
    const id = b.dataset.cleanConversation;
    if(!id) return;
    await cleanConversationMessages(id);
  });
}

loadAdminSession();
