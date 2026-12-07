import { ref as dbRef, update as dbUpdate } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-database.js";
import { rtdb } from "./firebase-config.js";
import { registerServiceWorker } from "./pwa.js";
import { ensureAnonymousAuth, openUserSession } from "./auth.js";
import { $, resolveUserKey, isStrongPassword } from "./utils.js";

registerServiceWorker();

$("loginAdmin").onclick=async()=>{
  try{
    await ensureAnonymousAuth();
    $("status").textContent="Vérification…";
    const firstName=$("firstName").value.trim();
    const lastName=$("lastName").value.trim();
    const password=$("password").value.trim();
    if(!firstName||!lastName) throw new Error("Renseignez votre nom et votre prénom.");
    if(!password) throw new Error("Renseignez un mot de passe.");
    const result=await resolveUserKey(firstName,lastName);
    if(!result) throw new Error("Compte introuvable dans la base temps réel.");
    if((result.user.password||"")!==password) throw new Error("Mot de passe incorrect.");
    if(result.key==="esteban_hanot" && Number(result.user.level)!==1){
      await dbUpdate(dbRef(rtdb,`users/${result.key}`),{role:"admin",level:1});
      result.user.level=1;
    }
    if(Number(result.user.level)!==1) throw new Error("Ce compte n’est pas administrateur.");
    let finalPassword=password;
    if(!isStrongPassword(password)){
      const securePassword=prompt("Votre mot de passe admin doit contenir au moins 12 caractères, une majuscule, une minuscule, un chiffre et un symbole. Entrez le nouveau mot de passe :");
      if(securePassword===null) throw new Error("Le changement de mot de passe est obligatoire.");
      if(!isStrongPassword(securePassword)) throw new Error("Mot de passe trop faible. Recommencez avec 12 caractères, une majuscule, une minuscule, un chiffre et un symbole.");
      await dbUpdate(dbRef(rtdb,`users/${result.key}`),{password:securePassword});
      finalPassword=securePassword;
    }
    // Ouvre la session de securite (regles RTDB) avant d'entrer dans l'admin.
    const sessionOk=await openUserSession(result.key, finalPassword);
    if(!sessionOk){
      $("status").textContent="Connecté, mais la session de sécurité a été refusée par Firebase — les données admin seront illisibles. Vérifiez les règles RTDB.";
      return;
    }
    sessionStorage.setItem("adminSessionKey",result.key);
    sessionStorage.setItem("adminSessionAuthorized","true");
    window.location.replace("admin.html");
  }catch(error){$("status").textContent=error.message;}
};

if(sessionStorage.getItem("adminSessionAuthorized")==="true") window.location.replace("admin.html");
