/* GoodNotes-Ordner-Export (ZIP) planen und Ordnerpfade im Notizbuchbaum
 * anlegen. DOM-frei und in Node testbar.
 *
 * Ein GoodNotes-Ordner-Export ist ein ZIP mit erhaltener Ordnerstruktur
 * (z. B. "Ordner A/Notizbuch A.goodnotes", "Ordner A/Unterordner/Scan.pdf").
 * Die eigentliche .goodnotes-Datei bleibt ein eigener ZIP-Container und wird
 * beim Import separat entpackt. */
(function (root) {
  'use strict';

  function normalizePath(raw) {
    var p = String(raw == null ? '' : raw).replace(/\\/g, '/');
    var parts = [];
    var segs = p.split('/');
    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      if (!seg || seg === '.') continue;
      if (seg === '..') { parts.pop(); continue; }
      parts.push(seg);
    }
    return parts.join('/');
  }

  function ignored(path) {
    var p = normalizePath(path);
    if (!p) return true;
    var segs = p.split('/');
    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      if (seg === '__MACOSX' || seg === '.DS_Store' || seg === '.Trash' || seg === 'Thumbs.db') return true;
      if (seg.indexOf('._') === 0 || seg.indexOf('.') === 0) return true;
    }
    return false;
  }

  function kindOf(path) {
    var lower = String(path || '').toLowerCase();
    if (/\.goodnotes$/.test(lower)) return 'goodnotes';
    if (/\.pdf$/.test(lower)) return 'pdf';
    if (/\.(png|jpe?g|gif|bmp|webp|avif)$/.test(lower)) return 'image';
    return null;
  }

  /* Liefert alle importierbaren Dateien mit ihren Ordnerpfaden.
   * Unsupportete Dateien werden nur gezählt, Metadaten ignoriert. */
  function planArchive(members, { maxFiles = 500 } = {}) {
    var files = [];
    var unsupported = 0;
    var keys = Object.keys(members);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (ignored(key)) continue;
      var kind = kindOf(key);
      if (!kind) { unsupported++; continue; }
      var path = normalizePath(key);
      var folderPath = path.split('/');
      var name = folderPath.pop();
      files.push({
        path: path,
        name: name,
        title: name.replace(/\.[^.]+$/, ''),
        kind: kind,
        folderPath: folderPath,
        bytes: members[key],
      });
    }
    files.sort(function (a, b) {
      return a.path.localeCompare(b.path, 'de', { numeric: true, sensitivity: 'base' });
    });
    if (files.length > maxFiles) {
      throw new Error('Ordner enthält zu viele unterstützte Dateien (max. ' + maxFiles + ')');
    }
    return { files: files, unsupported: unsupported };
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
