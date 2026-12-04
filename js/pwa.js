// Service worker : mise a jour automatique + mode hors-ligne.
// "reseau d'abord" : la derniere version est toujours affichee quand il y a Internet ;
// repli sur le cache hors ligne ; skipWaiting + clients.claim + rechargement automatique.
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const swHadController = !!navigator.serviceWorker.controller;
  const swReload = () => {
    if (sessionStorage.getItem("sw-reloaded")) return;
    sessionStorage.setItem("sw-reloaded", "1");
    location.reload();
  };
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").then(reg => {
      const check = () => { try { reg.update(); } catch { } };
      check();
      setInterval(check, 60 * 60 * 1000);
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
    }).catch(() => { });
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (swHadController) swReload(); else swHadController = true;
  });
}
