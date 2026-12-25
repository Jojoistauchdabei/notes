# German handwriting recognition

Federwerk uses `naeyn/de-htr-web-v2`, pinned to Hugging Face revision
`6241c1ff0fd42725e0dc46fcd3217469cac851bb`. The int8 ONNX weights are fetched
on first use and cached by the browser. Inference runs locally in a worker;
handwriting pixels are not uploaded.

The model is licensed under Apache-2.0. Its model card and training-data
attribution are available at <https://huggingface.co/naeyn/de-htr-web-v2>.
It targets modern German handwriting, works on line crops, and can struggle
with mathematical notation, faint writing, and unusual personal styles.

The runtime is `onnxruntime-web` 1.31.1 (MIT), loaded from jsDelivr.
