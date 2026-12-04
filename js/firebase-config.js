// Configuration Firebase centralisee — Realtime Database.
// A modifier une seule fois ici si le projet Firebase change.
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-app.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

export const firebaseConfig = {
  apiKey: "AIzaSyBpKHxkops7gzivSx6zwsVolRe34NXsgUA",
  authDomain: "messagerie-cd2ba.firebaseapp.com",
  databaseURL: "https://messagerie-cd2ba-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "messagerie-cd2ba",
  storageBucket: "messagerie-cd2ba.firebasestorage.app",
  messagingSenderId: "846140280738",
  appId: "1:846140280738:web:03a0fb23ca8fa0e59bacfb",
  measurementId: "G-S8CC69WLD4"
};

const app = initializeApp(firebaseConfig);
export const rtdb = getDatabase(app);
export const auth = getAuth(app);
export { signInAnonymously };
