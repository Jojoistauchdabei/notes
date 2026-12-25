export function preprocess(rgba, width, height, config = {}) {
  const targetHeight = config.image_height || 64;
  const maxWidth = config.max_width || 1024;
  let targetWidth = Math.max(4, Math.round(width * targetHeight / height / 4) * 4);
  targetWidth = Math.min(maxWidth, targetWidth);
  const data = new Float32Array(targetHeight * targetWidth);
  data.fill(1);
  const source = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const drawnWidth = Math.min(targetWidth, Math.max(1, Math.round(width * targetHeight / height)));
  for (let y = 0; y < targetHeight; y++) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) * height / targetHeight));
    for (let x = 0; x < drawnWidth; x++) {
      const sx = Math.min(width - 1, Math.floor((x + 0.5) * width / drawnWidth));
      const i = (sy * width + sx) * 4;
      data[y * targetWidth + x] = (0.299 * source[i] + 0.587 * source[i + 1] + 0.114 * source[i + 2]) / 255;
    }
  }
  return { data, width: targetWidth, height: targetHeight };
}

export function decode(logits, dims, alphabet, blankIndex = 0) {
  const steps = dims[dims.length - 2], classes = dims[dims.length - 1];
  let out = '', previous = -1;
  for (let t = 0; t < steps; t++) {
    let best = 0, score = -Infinity;
    const start = t * classes;
    for (let c = 0; c < classes; c++) {
      const value = logits[start + c];
      if (value > score) { score = value; best = c; }
    }
    if (best !== blankIndex && best !== previous) out += alphabet[best - (best > blankIndex ? 1 : 0)] || '';
    previous = best;
  }
  return out.trim();
}
