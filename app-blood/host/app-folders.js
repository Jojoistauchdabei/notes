/* Huelle um Blood (src/app_folders_ui.blood): Ordnerdialoge. `act` aendert die Bibliothek. */
(function (root) {
  'use strict';
  let flow = null;
  root.FederwerkAppFolders = (act) => {
    const start = () => (flow ||= root.FederDom.start('folder-dialogs', null, {
      'folder-prompt': ({ what, id, text, given, title, max }) => root.FederwerkDialog.prompt(text, given, { title, maxLength: max }).then((name) => ({ what, id, name: name === null ? '' : String(name || '') })),
      'folder-confirm': ({ id, text, title }) => root.FederwerkDialog.confirm(text, { title, danger: true }).then((ok) => ({ id, ok: !!ok }), () => ({ id, ok: false })),
      'folder-create': ({ id, name }) => act.create(name, id || null),
      'folder-rename': ({ id, name }) => act.rename(id, name),
      'folder-delete': ({ id }) => act.remove(id),
    }));
    return {
      create: (parent) => start().send('create', parent === null ? { parent: '' } : parent ? { parent: parent.id, name: parent.name || '' } : { missing: true }),
      rename: (f) => start().send('rename', { id: f.id, name: f.name || '' }),
      remove: (f, inside) => start().send('delete', { id: f.id, name: f.name || '', inside }),
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
