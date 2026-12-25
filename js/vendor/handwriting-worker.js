// Run recognition off the UI thread. Only model assets are fetched.
import {pipeline, env, RawImage} from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2/dist/transformers.min.js';
env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
let modelPromise = null, activeId = 0;
function progress(info) {
  if (!activeId || !info || !['initiate','download','progress','done'].includes(info.status)) return;
  self.postMessage({
    id: activeId, type: 'progress', status: info.status,
    file: info.file || info.name || '',
    loaded: info.loaded || 0, total: info.total || 0
  });
}
function load() {
  if (!modelPromise) {
    modelPromise = pipeline('image-to-text','Xenova/trocr-small-handwritten', {
      revision:'02bea33ca09a70e2e2d91140a7e6e1a729606a5b',
      quantized:true,
      progress_callback: progress
    }).catch(error => { modelPromise = null; throw error; });
  }
  return modelPromise;
}
self.onmessage = async ({data}) => {
  const {id} = data || {};
  if (!id) return;
  activeId = id;
  try {
    const read = await load();
    self.postMessage({id,type:'progress',status:'inference'});
    const image = new RawImage(data.pixels,data.width,data.height,4);
    const [result] = await read(image,{max_new_tokens:100});
    self.postMessage({id,text:String(result?.generated_text || '').trim()});
  } catch (error) {
    self.postMessage({id,error:String(error?.message || error)});
  } finally {
    if (activeId === id) activeId = 0;
  }
};
