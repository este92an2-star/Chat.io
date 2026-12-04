// Fonctions utilitaires partagees par toutes les pages.
import { ref as dbRef, get as dbGet } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-database.js";
import { rtdb } from "./firebase-config.js";

export const $ = id => document.getElementById(id);

export const esc = s => String(s ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[m]));

// Echappe une valeur destinee a un attribut HTML (src, href, data-*, style url()).
export const escAttr = s => esc(s);

// N'autorise que les URLs sûres dans les attributs (data: image/audio/video/application, blob:, https:) — bloque javascript: et data:text/html.
export function safeUrl(url) {
  const u = String(url || "").trim();
  if (/^(data:(image|audio|video|application)\/|blob:|https:\/\/)/i.test(u)) return u;
  return "";
}

// N'autorise qu'une image data URL dans les styles (fond, avatar).
export function safeImageDataUrl(url) {
  const u = String(url || "").trim();
  return /^data:image\//i.test(u) ? u : "";
}

export function showToast(message, type = "info") {
  const toast = $("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.className = `toast show ${type}`;
  clearTimeout(showToast.timeoutId);
  showToast.timeoutId = setTimeout(() => toast.classList.remove("show"), 2600);
}

export const formatDuration = (seconds) => {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60); const secs = total % 60;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
};

export const initials = s => String(s || "?").split(/[ @]/).filter(Boolean).slice(0, 2).map(x => x[0]).join("").toUpperCase();

export const normalizeName = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

export const buildUserKey = (first, last) => {
  const a = normalizeName(first).replace(/\s+/g, "_");
  const b = normalizeName(last).replace(/\s+/g, "_");
  return [a, b].filter(Boolean).join("_").replace(/_+/g, "_").replace(/^_|_$/g, "");
};

export function legacyUserKey(first, last) {
  return buildUserKey(first, last).replace(/_/g, ".");
}

export function isStrongPassword(password) {
  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).{12,}$/.test(password);
}

export async function resolveUserKey(firstName, lastName) {
  const primary = buildUserKey(firstName, lastName);
  const legacy = legacyUserKey(firstName, lastName);
  for (const key of [primary, legacy]) {
    const snap = await dbGet(dbRef(rtdb, `users/${key}`));
    if (snap.exists()) return { key, user: snap.val() };
  }
  return null;
}

export async function findUserByName(name) {
  const fullName = String(name || "").trim();
  if (!fullName) return null;
  const snap = await dbGet(dbRef(rtdb, "users"));
  const users = snap.val() || {};
  const target = normalizeName(fullName);
  return Object.values(users).find(u => normalizeName(`${u.firstName || ""} ${u.lastName || ""}`) === target || normalizeName(u.displayName || "") === target) || null;
}

// Construit l'objet miroir memberMap/{uid}: true utilise par les regles de securite.
export function withMemberMap(conv) {
  const members = Array.isArray(conv?.members) ? conv.members : [];
  const memberMap = {};
  members.forEach(uid => { memberMap[uid] = true; });
  return { ...conv, memberMap };
}

export function avatarHtml(label, photo) {
  const safe = safeImageDataUrl(photo);
  if (safe) return `<img src="${escAttr(safe)}" alt="">`;
  return esc(initials(label));
}

/* ---------- Fichiers / medias (stockes en data URL dans la base) ---------- */

export const FILE_MAX_MB = 6;

export function blobToArrayBuffer(blob) {
  return new Promise((resolve, reject) => {
    if (blob.arrayBuffer && typeof blob.arrayBuffer === "function") { blob.arrayBuffer().then(resolve, reject); return; }
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Recompresse les grandes photos (cote expediteur) pour rester leger dans la base.
export function compressImageToDataUrl(file, maxDim = 1600, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      } catch (err) { reject(err); }
    };
    img.onerror = () => reject(new Error("Image illisible"));
    img.src = URL.createObjectURL(file);
  });
}

export function pickRecorderMimeType() {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/aac", "audio/ogg;codecs=opus"];
  for (const type of candidates) {
    try { if (MediaRecorder.isTypeSupported(type)) return type; } catch { }
  }
  return "";
}

export function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  writeString(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); writeString(8, "WAVE");
  writeString(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeString(36, "data"); view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

// Convertit un enregistrement en WAV 16 kHz mono, lisible sur tous les téléphones (y compris iPhone).
export async function convertToWav(blob) {
  try {
    const arrayBuffer = await blobToArrayBuffer(blob);
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    const audioCtx = new AudioCtx();
    const decoded = await new Promise((resolve, reject) => {
      try {
        const promise = audioCtx.decodeAudioData(arrayBuffer, resolve, reject);
        if (promise && promise.then) promise.then(resolve, reject);
      } catch (e) { reject(e); }
    });
    try { audioCtx.close(); } catch { }
    if (!decoded || !decoded.duration || !isFinite(decoded.duration)) return null;
    const sampleRate = 16000;
    const frames = Math.max(1, Math.floor(decoded.duration * sampleRate));
    const offline = new OfflineAudioContext(1, frames, sampleRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    const wavBlob = encodeWav(rendered.getChannelData(0), sampleRate);
    return { blob: wavBlob, mimeType: "audio/wav", durationSeconds: Math.max(1, Math.round(decoded.duration)) };
  } catch (e) {
    console.warn("Conversion WAV impossible, envoi du format d'origine", e);
    return null;
  }
}

// Les formats mp4/aac/wav passent partout ; le webm/ogg est converti en WAV pour les iPhone.
export async function prepareVoiceBlob(blob, mimeType, durationSeconds) {
  const type = String(mimeType || "");
  if (/mp4|aac|m4a|wav/i.test(type)) {
    return { blob, mimeType: type || "audio/mp4", durationSeconds };
  }
  const converted = await convertToWav(blob);
  return converted || { blob, mimeType: type || "audio/webm", durationSeconds };
}
