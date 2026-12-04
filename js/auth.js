// Session Firebase Anonymous Auth + index de session.
// Objectif : permettre aux regles RTDB (database.rules.json) de verifier
// qu'une ecriture provient bien d'un utilisateur connecte, sans Firebase Auth
// "classique" (les comptes restent geres par la base, compatibilite conservee).
//
// Fonctionnement :
//  1. signInAnonymously() -> auth.uid (une fois par onglet).
//  2. A la connexion, on ecrit users/{cle}/sessions/{authUid} = { password } :
//     la regle n'accepte ce noeud que si le mot de passe correspond a celui
//     stocke dans users/{cle}/password (preuve d'identite cote regles).
//  3. On ecrit sessionIndex/{authUid} = { userKey, conversations/{id}: true }
//     pour que les regles sachent a quelles conversations l'utilisateur a acces.
//  4. A la deconnexion, on supprime la session -> acces revoque immediatement.
import { getDatabase, ref as dbRef, set as dbSet, get as dbGet, remove as dbRemove, update as dbUpdate } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-database.js";
import { auth, rtdb, signInAnonymously } from "./firebase-config.js";

let anonymousUidPromise = null;

// Retourne l'uid anonyme courant, ou null si le provider Anonymous n'est pas active.
export function ensureAnonymousAuth() {
  if (!anonymousUidPromise) {
    anonymousUidPromise = (async () => {
      try {
        if (auth.currentUser) return auth.currentUser.uid;
        const cred = await signInAnonymously(auth);
        return cred.user.uid;
      } catch (e) {
        console.warn("Anonymous Auth indisponible (provider desactive dans la console Firebase ?) — les regles de securite ne seront pas appliquees.", e);
        anonymousUidPromise = null;
        return null;
      }
    })();
  }
  return anonymousUidPromise;
}

// Ouvre une session pour l'utilisateur `userKey` (cle users/{key}).
// `password` = mot de passe du compte (verifie par les regles RTDB).
// Retourne true si la session a ete ouverte, false sinon (rules non deployees / provider off).
export async function openUserSession(userKey, password) {
  const uid = await ensureAnonymousAuth();
  if (!uid || !userKey) return false;
  try {
    // Preuve d'identite : les regles n'acceptent ce noeud que si le mot de passe correspond.
    await dbSet(dbRef(rtdb, `users/${userKey}/sessions/${uid}`), { password: String(password || ""), createdAt: Date.now() });
    // Index de session : liaisons authUid -> userKey + conversations accessibles.
    const convSnap = await dbGet(dbRef(rtdb, `users/${userKey}/conversations`));
    const convs = convSnap.val() || {};
    const index = { conversations: {} };
    Object.keys(convs).forEach(cid => { index.conversations[cid] = true; });
    // userKey d'abord : les regles RTDB l'exigent pour valider la suite.
    await dbSet(dbRef(rtdb, `sessionIndex/${uid}/userKey`), userKey);
    await dbSet(dbRef(rtdb, `sessionIndex/${uid}/conversations`), index.conversations);
    return true;
  } catch (e) {
    console.warn("Impossible d'ouvrir la session de securite (regles RTDB non deployees ?).", e);
    return false;
  }
}

// Ajoute une conversation a l'index de session (apres creation d'une discussion/groupe).
export async function indexConversation(convId) {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid || !convId) return;
  try { await dbUpdate(dbRef(rtdb, `sessionIndex/${uid}/conversations`), { [convId]: true }); }
  catch (e) { console.warn("indexConversation", e); }
}

// Ferme la session : les regles RTDB revoquent l'acces des que le noeud session disparait.
export async function closeUserSession() {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid) return;
  try {
    const idxSnap = await dbGet(dbRef(rtdb, `sessionIndex/${uid}/userKey`));
    const userKey = idxSnap.val();
    if (userKey) await dbRemove(dbRef(rtdb, `users/${userKey}/sessions/${uid}`));
    await dbRemove(dbRef(rtdb, `sessionIndex/${uid}`));
  } catch (e) { console.warn("closeUserSession", e); }
}
