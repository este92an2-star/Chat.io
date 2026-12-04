# ✦ Messagerie (Chat.io)

Messagerie temps réel avec **appels audio** et **messages vocaux**, 100 % statique (aucun serveur à gérer) : les pages HTML chargent leur CSS et leur JavaScript depuis des fichiers externes et dialoguent directement avec **Firebase Realtime Database**. Les messages vocaux, photos et fichiers sont stockés **dans la base de données elle-même** (data URL) : **Firebase Storage n'est pas nécessaire**.

## Fonctionnalités

- Comptes par nom / prénom + mot de passe (gérés dans Firebase Realtime Database)
- Conversations privées et groupes
- Messages texte, images et fichiers
- 🎙 **Messages vocaux** — compatibles iPhone et Android (conversion automatique en WAV si nécessaire)
- 🖼 Photos re-compressées automatiquement côté expéditeur ; fichiers jusqu'à 6 Mo — tout est stocké dans la base
- 📞 **Appels audio** en peer-to-peer (WebRTC) : sonnerie, muet, refus, « pas de réponse », détection de coupure
- 📱 Bouton **⬇ Installer** qui installe l'application (PWA) — sur iPhone, guide vers « Partager → Sur l'écran d'accueil »
- 🔄 **Mise à jour automatique** : une nouvelle version du site s'applique seule à la prochaine ouverture
- ⚙️ **Paramètres** : photo de profil, fond de discussion (image ou couleur), couleur principale, thème clair/sombre — **synchronisés en temps réel sur tous les appareils du compte**
- ⚙️ Centre d'administration (`connection.html` → `admin.html`)

## Arborescence

```
index.html            Application principale (coquille HTML)
call.html             Page d'appel audio WebRTC (coquille HTML)
admin.html            Centre d'administration (coquille HTML)
connection.html       Connexion administrateur (coquille HTML)
404.html              Redirection GitHub Pages
manifest.webmanifest  Manifeste PWA
sw.js                 Service worker (réseau d'abord, hors-ligne)
css/
  shared.css          Variables communes, resets, .btn, .card, .avatar, .toast
  index.css           Styles de la messagerie (thèmes clair/sombre)
  call.css            Styles de la page d'appel
  admin.css           Styles du centre d'administration
  connection.css      Styles de la page de connexion admin
js/
  firebase-config.js  Initialisation Firebase unique (config + RTDB + Auth anonyme)
  utils.js            Helpers partagés ($, esc, safeUrl, compressImage, WAV, …)
  auth.js             Sessions de sécurité (Anonymous Auth + index de session RTDB)
  pwa.js              Enregistrement / auto-reload du service worker
  index.js            Application de chat (conversation, messages, vocaux, appels)
  call.js             Signaling WebRTC et interface d'appel
  admin.js            Tableau de bord administrateur
  connection.js       Authentification administrateur
database.rules.json   Règles de sécurité Firebase Realtime Database
```

## Déploiement sur GitHub Pages

1. Poussez tous les fichiers à la **racine** d'un dépôt GitHub.
2. `Settings` → `Pages` → `Build and deployment` → Source : `Deploy from a branch`, branche `main`, dossier `/ (root)`.
3. Attendez ~1 minute puis ouvrez `https://<votre-pseudo>.github.io/<nom-du-repo>/`.

> ⚠️ Le micro (messages vocaux + appels) exige **HTTPS** ou `localhost`. GitHub Pages est en HTTPS : tout fonctionne directement. En local, servez le dossier (ex. `npx serve .` ou l'extension « Live Server ») — ouvrir le fichier en `file://` bloque le micro.

## Configuration Firebase

La configuration (`firebaseConfig`) est centralisée dans **`js/firebase-config.js`** — un seul endroit à modifier si le projet change.

### 1. Base de données

- Créez un projet Firebase avec une **Realtime Database** (région Europe de l'Ouest pour cette config).
- Les fichiers sont stockés en **data URL dans la base** : pas de Storage, pas de Cloud Messaging.

### 2. Règles de sécurité (recommandé)

Le fichier **`database.rules.json`** contient des règles qui :

- exigent une session **Firebase Anonymous Auth** pour tout accès ;
- vérifient qu'un message est écrit par son expéditeur (`senderId` = clé du compte) ;
- vérifient l'appartenance à une conversation via `memberMap` / `sessionIndex` ;
- réservent les actions d'administration (`level === 1`) aux comptes admin ;
- empêchent un utilisateur de modifier son propre `level`.

Pour les déployer :

1. Console Firebase → **Realtime Database** → onglet **Règles**.
2. Collez le contenu de `database.rules.json` et **Publier**.

> **Important — Anonymous Auth** : les règles exigent le provider **Anonymous**. Activez-le dans `Authentication` → `Sign-in method` → **Anonymous** → Activer. Sans cela, les pages affichent un avertissement en console et l'application continue de fonctionner si les règles sont restées ouvertes.

### 3. Domaines autorisés

Dans **Authentication** → `Settings` → `Authorized domains`, ajoutez :

- `votre-pseudo.github.io` (couvre `*.github.io` pour votre compte)
- `localhost` (déjà présent par défaut pour le dev local)

### 4. Limites connues (à lire)

L'architecture « comptes dans la base » (sans Firebase Auth) reste **moindre en sécurité** qu'une vraie authentification :

- les mots de passe sont stockés en clair dans `users/{clé}/password` et restent lisibles par tout utilisateur anonymement connecté (les règles RTDB ne permettent pas de masquer un champ enfant d'un nœud lisible) ;
- la « session » anonyme prouve la connaissance du mot de passe au moment de la connexion, mais ne remplace pas un vrai système de comptes.

**Recommandation** : pour une vraie sécurité, migrez vers **Firebase Authentication** (email/password ou providers) et des **Custom Claims** pour le rôle admin — les règles RTDB fournies constituent une défense en profondeur raisonnable mais pas un substitut.

## Service Worker

`sw.js` met en cache les pages et les assets `css/`/`js/` (réseau d'abord, cache en secours hors-ligne). Les requêtes vers Firebase (Realtime Database, Auth, CDN `gstatic`) sont **cross-origin** : elles ne sont jamais interceptées ni mises en cache, le temps réel (WebSocket / long-polling) n'est pas perturbé.

## Dépannage

- **« Anonymous Auth indisponible »** dans la console → activez le provider Anonymous (voir §2) ou vérifiez que les règles sont publiées.
- **Écritures refusées après déploiement des règles** → reconnectez-vous une fois (la session index se crée à la connexion) ; les conversations existantes sont indexées automatiquement à l'ouverture.
- **Appel qui ne démarre pas** → vérifiez que les deux utilisateurs sont membres de la conversation et connectés.
