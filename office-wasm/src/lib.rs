//! Federwerk Office <-> WordCraft / GridCraft / DeckCraft.
//!
//! Warum ein eigener WASM-Wrapper statt des fertigen Web-Builds:
//!
//! - `wordcraft-web` bringt 29,75 MiB mit, weil die komplette egui-Oberflaeche
//!   und der Fontbestand mitkompiliert werden. Ueber das 25-MiB-Limit je Datei
//!   bei Cloudflare Workers Static Assets.
//! - Der Web-Build exportiert nur `initSync`/`default`, also gar keine
//!   Dokument-API. Federwerks Datei-Oberflaeche kann damit nichts steuern.
//!
//! Diese Crate zieht nur die headless Crates (`doc`/`docx`, `model`/`xlsx`,
//! `model`/`pptx`) und macht eine schmale Bruecke: Bytes <-> JSON. Das JSON ist
//! der Vertrag mit Federwerk, damit das WASM nicht gegen ein internes
//! Fremdmodell gebaut wird.
//!
//! Beruehrt wird kein Dateisystem, kein Netz und kein Fenster - die
//! Upstream-Entrypoints arbeiten alle auf Byte-Slices.

use serde::Serialize;
use wasm_bindgen::prelude::*;

/// Welche Dateiart erkannt wurde. Fuer den Import, damit Federwerk nicht
/// selbst an der Endung raten muss.
///
/// Bewusst als JSON-String und nicht als `#[wasm_bindgen]`-Struct: wasm-bindgen
/// verlangt fuer die Felder einer exportierten Struct `Copy`, `String` ist es
/// nicht (E0277). Der JSON-Vertrag ist hier ohnehin der passende Weg.
#[derive(Serialize)]
struct Sniffed {
    /// "docx", "xlsx", "pptx" oder "" wenn nichts passt.
    kind: String,
    docx: bool,
    xlsx: bool,
    pptx: bool,
}

/// Fehler werden als `String` gefuehrt, nicht als `JsValue`.
///
/// Grund: `JsValue::from_str` paniked ausserhalb von wasm ("cannot be used
/// outside of wasm"), wodurch jeder native Test im Fehlerpfad abstuerzte. Mit
/// `String` bleiben die Bruecken auch nativ testbar; wasm-bindgen wandelt das
/// am Rand in einen `JsValue` um, weil `String: Into<JsValue>` gilt.
fn err(msg: impl std::fmt::Display) -> String {
    msg.to_string()
}

/// Erkennt die Dateiart anhand des ZIP-/OOXML-Inhalts, nicht der Endung.
#[wasm_bindgen(js_name = sniff)]
pub fn sniff(bytes: &[u8]) -> Result<String, String> {
    // Nicht gridcraft_xlsx::sniff: das erkennt jeden ZIP als XLSX, weil es nur
    // auf die PK-Signatur prueft. Im Browser gemessen - bei einem selbst
    // erzeugten DOCX kamen docx, xlsx und pptx alle als true zurueck.
    // Geprueft wird stattdessen auf das jeweils charakteristische OOXML-Teil.
    let is_docx = zip_has_part(bytes, "word/document.xml");
    let is_xlsx = zip_has_part(bytes, "xl/workbook.xml");
    let is_pptx = zip_has_part(bytes, "ppt/presentation.xml");

    let kind = if is_docx {
        "docx"
    } else if is_pptx {
        "pptx"
    } else if is_xlsx {
        "xlsx"
    } else {
        ""
    };
    serde_json::to_string(&Sniffed {
        kind: kind.to_string(),
        docx: is_docx,
        xlsx: is_xlsx,
        pptx: is_pptx,
    })
    .map_err(err)
}

/// Prueft, ob ein ZIP-Teileintrag existiert. Dafuer wird der zentrale
/// Verzeichniseintrag gelesen - die Dateien selbst werden nicht entpackt.
fn zip_has_part(bytes: &[u8], part: &str) -> bool {
    match zip::ZipArchive::new(std::io::Cursor::new(bytes)) {
        Ok(mut zip) => zip.by_name(part).is_ok(),
        Err(_) => false,
    }
}

// -- DOCX -------------------------------------------------------------------

/// DOCX -> JSON (Dokumentmodell von WordCraft).
#[wasm_bindgen(js_name = docxToJson)]
pub fn docx_to_json(bytes: &[u8]) -> Result<String, String> {
    let doc = wordcraft_docx::read(bytes).map_err(err)?;
    serde_json::to_string(&doc).map_err(err)
}

/// JSON -> DOCX. Der Weg laeuft ueber `serde_json::Value`, damit ein von
/// Federwerk geliefertes JSON direkt in das Dokumentmodell gespiegelt wird.
#[wasm_bindgen(js_name = jsonToDocx)]
pub fn json_to_docx(json: &str) -> Result<Vec<u8>, String> {
    let doc: wordcraft_doc::Document = serde_json::from_str(json).map_err(err)?;
    wordcraft_docx::write(&doc).map_err(err)
}

// -- XLSX -------------------------------------------------------------------

/// XLSX -> JSON. Liefert `{ "workbook": ..., "warnings": [...] }`, damit die
/// Warnungen des Readers (unbekannte Teile) nicht verloren gehen.
#[wasm_bindgen(js_name = xlsxToJson)]
pub fn xlsx_to_json(bytes: &[u8]) -> Result<String, String> {
    let (wb, report) = gridcraft_xlsx::read_xlsx(bytes).map_err(err)?;
    serde_json::to_string(&serde_json::json!({
        "workbook": wb,
        "warnings": report.warnings,
    }))
    .map_err(err)
}

/// JSON -> XLSX. Erwartet entweder das volle XlsxToJson-Ergebnis oder ein
/// bloses Workbook-Objekt.
#[wasm_bindgen(js_name = jsonToXlsx)]
pub fn json_to_xlsx(json: &str) -> Result<Vec<u8>, String> {
    let v: serde_json::Value = serde_json::from_str(json).map_err(err)?;
    let wb_value = v.get("workbook").unwrap_or(&v);
    let wb: gridcraft_model::Workbook = serde_json::from_value(wb_value.clone()).map_err(err)?;
    gridcraft_xlsx::write_xlsx(&wb).map_err(err)
}

// -- PPTX -------------------------------------------------------------------

/// PPTX -> JSON (Praesentationsmodell von DeckCraft).
#[wasm_bindgen(js_name = pptxToJson)]
pub fn pptx_to_json(bytes: &[u8]) -> Result<String, String> {
    let p = deckcraft_pptx::import(bytes).map_err(err)?;
    serde_json::to_string(&p).map_err(err)
}

/// JSON -> PPTX.
#[wasm_bindgen(js_name = jsonToPptx)]
pub fn json_to_pptx(json: &str) -> Result<Vec<u8>, String> {
    let p: deckcraft_model::Presentation = serde_json::from_str(json).map_err(err)?;
    deckcraft_pptx::export(&p).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demo_docx() -> Vec<u8> {
        let doc = wordcraft_doc::Document::default();
        wordcraft_docx::write(&doc).expect("demo-docx schreiben")
    }

    fn sniffed(json: &str) -> serde_json::Value {
        serde_json::from_str(json).expect("sniff liefert JSON")
    }

    #[test]
    fn docx_roundtrip() {
        let bytes = demo_docx();
        assert!(
            zip_has_part(&bytes, "word/document.xml"),
            "erzeugtes DOCX ist ein OOXML-Paket"
        );
        let json = docx_to_json(&bytes).expect("lesen");
        let out = json_to_docx(&json).expect("schreiben");
        assert!(
            zip_has_part(&out, "word/document.xml"),
            "zurueckgeschriebenes DOCX ist wieder ein Paket"
        );
    }

    #[test]
    fn sniff_findet_eigenes_docx() {
        let s = sniffed(&sniff(&demo_docx()).expect("sniff"));
        assert_eq!(s["docx"], serde_json::json!(true));
        assert_eq!(s["kind"], "docx");
        // Regression: gridcraft_xlsx::sniff erkennt jeden ZIP als XLSX, ein
        // DOCX kam darum als docx *und* xlsx zurueck.
        assert_eq!(s["xlsx"], serde_json::json!(false), "DOCX darf nicht als XLSX gelten");
        assert_eq!(s["pptx"], serde_json::json!(false), "DOCX darf nicht als PPTX gelten");
    }

    #[test]
    fn sniff_unterscheidet_ein_plaines_zip_von_xlsx() {
        // ZIP ohne OOXML-Teile: keine der drei Arten.
        let mut zip = Vec::new();
        zip.extend_from_slice(b"PK\x03\x04");
        zip.extend_from_slice(&[0u8; 64]);
        let s = sniffed(&sniff(&zip).expect("sniff"));
        assert_eq!(s["kind"], "");
        assert_eq!(s["xlsx"], serde_json::json!(false));
    }

    #[test]
    fn sniff_schweigt_bei_muell() {
        let s = sniffed(&sniff(b"kein zip, nur text").expect("sniff darf nicht paniken"));
        assert_eq!(s["kind"], "");
        assert_eq!(s["docx"], serde_json::json!(false));
        assert_eq!(s["xlsx"], serde_json::json!(false));
        assert_eq!(s["pptx"], serde_json::json!(false));
    }

    #[test]
    fn leerer_schnipsel_liefert_fehler_statt_panic() {
        assert!(docx_to_json(b"nonsense").is_err());
        assert!(xlsx_to_json(b"nonsense").is_err());
        assert!(pptx_to_json(b"nonsense").is_err());
    }

    #[test]
    fn kaputtes_json_wird_abgelehnt() {
        assert!(json_to_docx("{kein json").is_err());
        assert!(json_to_xlsx("[]").is_err());
        assert!(json_to_pptx("null").is_err());
    }

    /// Das JSON, das js/office-bridge.js fuer Tabelle und Praesentation
    /// schreibt, muss hier deserialisieren - es hat kein serde(default), also
    /// bricht der Export bei jedem fehlenden Feld sofort. Gespeist wird von
    /// den Fixtures, die derselbe Test in JS gegen echte Engine-Ausgabe
    /// prueft: ein Feld weg aus dem einen, und beide Seiten melden es.
    #[test]
    fn federwerk_xlsx_json_laesst_sich_schreiben() {
        let json = include_str!("../../tests/fixtures/gridcraft-export.json");
        let bytes = json_to_xlsx(json).expect("Federwerk-JSON wird zu XLSX");
        assert!(zip_has_part(&bytes, "xl/workbook.xml"), "das Ergebnis ist ein XLSX");
        let (zurueck, _) = gridcraft_xlsx::read_xlsx(&bytes).expect("und laesst sich lesen");
        assert_eq!(zurueck.sheets.len(), 1);
        assert_eq!(zurueck.sheets[0].name, "Tabelle1");
        assert_eq!(zurueck.sheets[0].cells.len(), 3);
    }

    #[test]
    fn federwerk_pptx_json_laesst_sich_schreiben() {
        let json = include_str!("../../tests/fixtures/deckcraft-export.json");
        let p: deckcraft_model::Presentation = serde_json::from_str(json).expect("Praesentation deserialisiert");
        assert!(p.validate().is_empty(), "Folien muessen ihr Layout finden: {:?}", p.validate());
        let bytes = deckcraft_pptx::export(&p).expect("Praesentation exportieren");
        assert!(zip_has_part(&bytes, "ppt/presentation.xml"), "das Ergebnis ist ein PPTX");
        let zurueck = deckcraft_pptx::import(&bytes).expect("und laesst sich lesen");
        assert_eq!(zurueck.slides.len(), 1);
        // Federwerk schreibt freie Textfelder, keine Titel-Platzhalter -
        // deshalb wird der Text der ersten Shape geprueft, nicht title().
        assert_eq!(zurueck.slides[0].shapes.len(), 1);
        assert_eq!(
            zurueck.slides[0].shapes[0].text.as_ref().map(|t| t.text()).as_deref(),
            Some("Hallo")
        );
    }
}