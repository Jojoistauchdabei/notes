/* Huelle um Blood (src/folder.blood). Schnittstelle wie js/gn-folder.js.
 * Hier bleiben die Sortierung (localeCompare kennt nur der Browser) und der Ordnerbaum. */
(function (root) {
  'use strict';
  const P = typeof module !== 'undefined' && module.exports ? require('./import-pack.js') : globalThis.FederImport;
  const str = (v) => (v == null ? '' : String(v));
  const normalizePath = (raw) => P.text(349, str(raw));
  const ignored = (path) => P.B.callBytes(351, str(path))[0] === 1;
  const kindOf = (path) => P.text(357, String(path || '')) || null;

  function planArchive(members, { maxFiles = 500 } = {}) {
    const keys = Object.keys(members), plan = JSON.parse(P.query(350, keys));
    const files = plan.files.map((f) => ({ path: f.path, name: f.name, title: f.title, kind: f.kind, folderPath: f.folder, bytes: members[keys[f.at]] }));
    files.sort((a, b) => a.path.localeCompare(b.path, 'de', { numeric: true, sensitivity: 'base' }));
    if (files.length > maxFiles) throw new Error('Ordner enthält zu viele unterstützte Dateien (max. ' + maxFiles + ')');
    return { files, unsupported: plan.unsupported };
  }

  /* Legt einen Ordnerpfad im bestehenden Baum an (gleiche Namen werden
   * wiederverwendet) und liefert die ID des tiefsten Ordners (oder null). */
  function ensureFolderPath(foldersApi, folders, pathSegments) {
    var parentId = null;
    for (var i = 0; i < pathSegments.length; i++) {
      var folder = foldersApi.createFolder(folders, pathSegments[i], parentId);
      if (!folder || !folder.id) throw new Error('Ordner konnte nicht angelegt werden: ' + pathSegments[i]);
      parentId = folder.id;
    }
    return parentId;
  }

  var api = {
    normalizePath,
    ignored,
    kindOf,
    planArchive,
    ensureFolderPath,
  };
  if (root) root.GNFolder = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

