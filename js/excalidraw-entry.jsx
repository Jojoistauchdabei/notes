import React from "react";
import { createRoot } from "react-dom/client";
import { Excalidraw, serializeAsJSON, loadFromBlob } from "@excalidraw/excalidraw";

window.openDrawingEditor = async function(book, file, save, closed) {
  const initialData = file ? await loadFromBlob(file) : book.drawing ? JSON.parse(book.drawing) : {elements: []};
  const dialog = document.createElement("dialog");
  dialog.className = "drawing-window";
  document.body.append(dialog);
  dialog.showModal();
  const root = createRoot(dialog);
  const apiRef = { current: null };
  const title = book.title;
  let timer, statusTimer, last = book.drawing;
  const status = message => {
    const node = dialog.querySelector("output");
    if (!node) return;
    node.textContent = message;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => node.textContent = "", 3000);
  };
  function flush() {
    clearTimeout(timer);
    if (!apiRef.current) return;
    const scene = sceneData();
    if (scene !== last) {
      save(scene, false);
      last = scene;
    }
  }
  dialog.onclose = () => {
    flush();
    window.removeEventListener("pagehide", flush);
    root.unmount();
    dialog.remove();
    closed();
  };
  window.addEventListener("pagehide", flush);
  if (!book.drawing) save(serializeAsJSON(initialData.elements, initialData.appState || {}, initialData.files || {}, "local"), true);
function safeFilename(value) {
  return String(value || "Unbenannt").replace(/\.excalidraw$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").trim().slice(0, 100) || "Unbenannt";
}

function sceneData() {
  const api = apiRef.current;
  if (!api) throw new Error("Der Editor wird noch geladen.");
  return serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), "local");
}

function blobForScene() {
  return new Blob([sceneData()], { type: "application/vnd.excalidraw+json" });
}

function saveFile() {
  const blob = blobForScene();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeFilename(title) + ".excalidraw";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status("Excalidraw-Datei gespeichert.");
}

async function shareFile() {
  const file = new File([blobForScene()], safeFilename(title) + ".excalidraw", { type: "application/vnd.excalidraw+json" });
  if (navigator.canShare?.({ files: [file] }) && navigator.share) {
    try { await navigator.share({ title: safeFilename(title), files: [file] }); }
    catch (error) { if (error?.name !== "AbortError") status("Teilen nicht möglich. Du kannst die Datei speichern."); }
    return;
  }
  saveFile();
  status("Datei gespeichert. Du kannst sie jetzt als Anhang teilen.");
}


  root.render(<>
    <div className="exc-toolbar">
      <button onClick={() => dialog.close()}>← Zurück</button>
      <strong>{title}</strong>
      <div className="exc-actions">
        <button onClick={() => dialog.querySelector("input").click()}>Öffnen</button>
        <input hidden type="file" accept=".excalidraw" onChange={event => {
          const next = event.target.files[0];
          if (next) { dialog.close(); window.createDrawing(next); }
        }}/>
        <button onClick={saveFile}>Datei speichern</button>
        <button className="exc-primary" onClick={shareFile}>Teilen</button>
      </div>
    </div>
    <div id="excalidrawRoot">
      <Excalidraw langCode="de-DE" initialData={{...initialData, scrollToContent:true}}
        excalidrawAPI={api => apiRef.current = api}
        onChange={() => {clearTimeout(timer); timer = setTimeout(flush, 450);}}
        UIOptions={{canvasActions:{loadScene:false,saveToActiveFile:false,export:false}}}/>
    </div>
    <output className="exc-status visible"/>
  </>);
  return new Promise(resolve => dialog.addEventListener("close", resolve, {once:true}));
};
