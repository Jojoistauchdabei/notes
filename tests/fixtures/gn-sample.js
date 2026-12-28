'use strict';
// Synthetic workbook for CI. The private ex1 archive remains local.
const GoodNotes = require('../../js/goodnotes.js');

module.exports = function sample() {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=';
  return GoodNotes.exportGoodNotes({
    title: 'Importprüfung',
    pages: [{
      strokes: [
        { points: [{ x: 100, y: 200 }, { x: 150, y: 250 }, { x: 180, y: 300 }], color: '#03468f', size: 2.5 },
        { points: [{ x: 300, y: 100 }, { x: 500, y: 100 }, { x: 500, y: 300 }, { x: 300, y: 100 }],
          color: '#007355', size: 3, closed: true }
      ],
      texts: [{ x: 0.1, y: 0.4, html: '<p>Grüße aus dem Importtest</p>' }],
      images: [{ x: 0.1, y: 0.6, w: 0.2, src: png }]
    }]
  });
};
