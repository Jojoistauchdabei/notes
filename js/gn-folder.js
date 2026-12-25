/* GoodNotes-Ordner-Export (ZIP) planen und Ordnerpfade im Notizbuchbaum
 * anlegen. DOM-frei und in Node testbar.
 *
 * Ein GoodNotes-Ordner-Export ist ein ZIP mit erhaltener Ordnerstruktur
 * (z. B. "Ordner A/Notizbuch A.goodnotes", "Ordner A/Unterordner/Scan.pdf").
 * Die eigentliche .goodnotes-Datei bleibt ein eigener ZIP-Container und wird
 * beim Import separat entpackt. */
(function (root) {
  'use strict';

  var MAX_FILES = 120;

  function normalizePath(raw) {
    var p = String(raw == null ? '' : raw).replace(/\\/g, '/');
    while (p.indexOf('./') === 0) p = p.slice(2);
    p = p.replace(/^\/+/, '');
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

  function dirSegments(path) {
    var p = normalizePath(path);
    var ix = p.lastIndexOf('/');
    if (ix < 0) return [];
    return p.slice(0, ix).split('/').filter(Boolean);
  }

  function baseName(path) {
    var p = normalizePath(path);
    var ix = p.lastIndexOf('/');
    return ix < 0 ? p : p.slice(ix + 1);
  }

  function stripExt(name) {
    return String(name || '').replace(/\.[^.]+$/, '');
  }

  /* Liefert alle importierbaren Dateien + die Ordnerpfade des Archivs.
   * Unsupportete Dateien werden ignoriert; Metadaten zaehlen nicht mit. */
  function planArchive(members, options) {
    options = options || {};
    var maxFiles = Math.max(1, Number(options.maxFiles) || MAX_FILES);
    var files = [];
    var folderSet = Object.create(null);
    var ignoredCount = 0;
    var unsupported = 0;
    var keys = members ? Object.keys(members) : [];
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (ignored(key)) { ignoredCount++; continue; }
      var kind = kindOf(key);
      if (!kind) { unsupported++; continue; }
      var path = normalizePath(key);
      var folderPath = dirSegments(path);
      var name = baseName(path);
      if (!path || !name) { ignoredCount++; continue; }
      var title = stripExt(name) || name;
      files.push({
        path: path,
        name: name,
        title: title,
        kind: kind,
        folderPath: folderPath,
        bytes: members[key],
      });
      for (var d = 0; d < folderPath.length; d++) {
        folderSet[folderPath.slice(0, d + 1).join('/')] = true;
      }
    }
    files.sort(function (a, b) {
      return a.path.localeCompare(b.path, 'de', { numeric: true, sensitivity: 'base' });
    });
    if (files.length > maxFiles) {
      throw new Error('Ordner enthält zu viele unterstützte Dateien (max. ' + maxFiles + ')');
    }
    return {
      files: files,
      folders: Object.keys(folderSet).sort(function (a, b) {
        return a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' });
      }),
      ignored: ignoredCount,
      unsupported: unsupported,
    };
  }

  /* Legt einen Ordnerpfad im bestehenden Baum an (gleiche Namen werden
   * wiederverwendet) und liefert die ID des tiefsten Ordners (oder null). */
  function ensureFolderPath(foldersApi, folders, pathSegments) {
    if (!foldersApi || typeof foldersApi.createFolder !== 'function') {
      throw new Error('Ordnerverwaltung nicht verfügbar');
    }
    var parentId = null;
    var segs = Array.isArray(pathSegments) ? pathSegments : [];
    for (var i = 0; i < segs.length; i++) {
      var folder = foldersApi.createFolder(folders, segs[i], parentId);
      if (!folder || !folder.id) throw new Error('Ordner konnte nicht angelegt werden: ' + segs[i]);
      parentId = folder.id;
    }
    return parentId;
  }

  var api = {
    MAX_FILES,
    normalizePath,
    ignored,
    kindOf,
    dirSegments,
    baseName,
    stripExt,
    planArchive,
    ensureFolderPath,
  };
  if (root) root.GNFolder = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
