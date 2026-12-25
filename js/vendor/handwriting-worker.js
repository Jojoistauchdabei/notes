// German handwriting recognition stays in this worker; page pixels never leave the device.
import { preprocess, decode } from './handwriting-ctc.mjs';
const ORT_VERSION = '1.31.1';
const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VERSION + '/dist/ort.bundle.min.mjs';
const ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VERSION + '/dist/';
const MODEL_REVISION = '6241c1ff0fd42725e0dc46fcd3217469cac851bb';
const MODEL_URL = 'https://huggingface.co/naeyn/de-htr-web-v2/resolve/' + MODEL_REVISION + '/model.onnx';
let runtimePromise = null, modelPromise = null, activeId = 0;

function progress(status, file, loaded, total) {
  if (!activeId) return;
  self.postMessage({ id: activeId, type: 'progress', status, file, loaded: loaded || 0, total: total || 0 });
}

async function getRuntime() {
  if (!runtimePromise) {
    runtimePromise = import(ORT_URL).then(ort => {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = ORT_WASM;
      return ort;
    }).catch(error => { runtimePromise = null; throw error; });
  }
  return runtimePromise;
}

async function modelBytes() {
  const cacheName = 'federwerk-german-htr-' + MODEL_REVISION;
  let cache = null;
  try { if (typeof caches !== 'undefined') cache = await caches.open(cacheName); } catch { /* private mode / unsupported */ }
  if (cache) {
    try {
      const hit = await cache.match(MODEL_URL);
      if (hit) {
        const bytes = await hit.arrayBuffer();
        progress('done', 'model.onnx', bytes.byteLength, bytes.byteLength);
        return bytes;
      }
    } catch { /* cache is an optimization */ }
  }
  progress('initiate', 'model.onnx');
  const response = await fetch(MODEL_URL, { mode: 'cors', credentials: 'omit', cache: 'force-cache' });
  if (!response.ok) throw new Error('Deutsches OCR-Modell konnte nicht geladen werden (HTTP ' + response.status + ').');
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body || !response.body.getReader) {
    const bytes = await response.arrayBuffer();
    if (cache) cache.put(MODEL_URL, new Response(bytes.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {});
    progress('done', 'model.onnx', bytes.byteLength, total || bytes.byteLength);
    return bytes;
  }
  const reader = response.body.getReader(), chunks = [];
  let loaded = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    chunks.push(part.value);
    loaded += part.value.byteLength;
    progress('progress', 'model.onnx', loaded, total);
  }
  const joined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  if (cache) cache.put(MODEL_URL, new Response(joined.slice().buffer, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {});
  progress('done', 'model.onnx', loaded, total || loaded);
  return joined.buffer;
}

async function loadModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      const ort = await getRuntime();
      progress('initiate', 'onnxruntime-web');
      const bytes = await modelBytes();
      progress('inference', 'model-initialisierung');
      const session = await ort.InferenceSession.create(new Uint8Array(bytes), {
        executionProviders: ['wasm'], graphOptimizationLevel: 'all',
      });
      const cfgResponse = await fetch('https://huggingface.co/naeyn/de-htr-web-v2/resolve/' + MODEL_REVISION + '/config.json', { mode: 'cors', credentials: 'omit' });
      if (!cfgResponse.ok) throw new Error('OCR-Konfiguration konnte nicht geladen werden.');
      const config = await cfgResponse.json();
      if (config.format_version !== 2 || !Array.isArray(config.alphabet) && typeof config.alphabet !== 'string') {
        throw new Error('Unbekanntes Format des deutschen OCR-Modells.');
      }
      return { ort, session, alphabet: Array.from(config.alphabet), config };
    })().catch(error => { modelPromise = null; throw error; });
  }
  return modelPromise;
}

self.onmessage = async ({ data }) => {
  const { id, pixels, width, height } = data || {};
  if (!id || !pixels || !(width > 0) || !(height > 0)) return;
  activeId = id;
  try {
    const model = await loadModel();
    const image = preprocess(pixels, width, height, model.config);
    const tensor = new model.ort.Tensor('float32', image.data, [1, 1, image.height, image.width]);
    progress('inference', 'handschrift');
    const result = await model.session.run({ [model.config.input_name || 'image']: tensor });
    const output = result[model.config.output_name || 'logits'];
    if (!output || !output.data || !output.dims) throw new Error('OCR-Modell hat kein gültiges Ergebnis geliefert.');
    self.postMessage({ id, text: decode(output.data, output.dims, model.alphabet, model.config.blank_index || 0) });
  } catch (error) {
    self.postMessage({ id, error: String(error && error.message || error) });
  } finally {
    if (activeId === id) activeId = 0;
  }
};
