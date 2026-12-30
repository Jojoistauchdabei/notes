/* Misst regelmaessig die Antwortzeit des Servers fuer die Verwaltungsansicht (/admin).
 * Geteilte Dokumente messen zusaetzlich ueber ihre eigenen Abfragen, siehe js/api.js. */
(function () {
  'use strict';
  const beat = () => {
    if (document.hidden || navigator.onLine === false || !window.FederwerkScope?.id) return;
    window.FederwerkApi.ping().catch(() => { /* offline oder aelterer Server */ });
  };
  setTimeout(beat, 5000);
  setInterval(beat, 5 * 60 * 1000);
})();
