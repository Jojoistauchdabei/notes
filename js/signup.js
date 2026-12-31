/* Letzter Schritt fuer neue Konten: Der Server haelt die bestaetigte Anmeldung kurz fest und
 * schickt mit #konto-neu hierher. Erst die Zustimmung legt das Konto an.
 * Die Nutzungsstatistik ist davon getrennt: freiwillig, aus, und nie Bedingung fuer das Konto. */
(function () {
  'use strict';
  if (location.hash !== '#konto-neu') return;
  history.replaceState(null, '', location.pathname + location.search);
  const overlay = document.getElementById('awOverlay'), button = document.getElementById('consentAccept');
  const hint = document.getElementById('consentHint'), analytics = document.getElementById('consentAnalytics');
  analytics.checked = false; // auch wenn der Browser beim Neuladen einen alten Haken wiederherstellt
  button.addEventListener('click', async () => {
    button.disabled = true;
    hint.textContent = '';
    try {
      const response = await fetch('/api/auth/workos/confirm', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{"consent":true}',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      // Das Konto steht jetzt. Ein Werbeblocker, der analytics.js sperrt, darf es nicht als Fehler zeigen.
      window.FederwerkAnalytics?.decide(analytics.checked);
      window.FederwerkScope.change(false, data.user.id); // laedt neu, jetzt angemeldet
    } catch (error) {
      hint.textContent = (error && error.message) || 'Das hat nicht geklappt. Bitte erneut anmelden.';
      overlay.classList.remove('fw-consenting');
      button.disabled = false;
      document.querySelector('.aw-workos-login')?.focus(); // der Knopf ist jetzt ausgeblendet
    }
  });
  addEventListener('load', () => {
    window.FederwerkFilesUI.openSettings();
    overlay.classList.add('fw-consenting');
    analytics.focus(); // erst die Wahl, dann der Knopf
  });
})();
