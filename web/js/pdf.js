/**
 * WYSIWYG-PDF-Export (ohne Druckdialog): Die App zeigt ihre Seiten als
 * SVGs im Seitenverhältnis des Zielformats (Breite 1100 Einheiten; A4 oder
 * A3, hoch oder quer je nach Harfen-Profile). Der Export nimmt genau diese
 * SVG-Strings (identische Erzeugung wie die Anzeige), rendert sie
 * pixelgetreu auf eine Leinwand (inkl. aller Sonderzeichen ♯ ♭ ʼ) und
 * bettet sie als 300-dpi-Bilder in das PDF (jsPDF aus
 * web/js/vendor/jspdf.umd.min.js, klassisches <script> → window.jspdf).
 *
 * Seitenzahl und Layout bestimmt die App (Seitenauswahl im UI) –
 * der Export ist 1:1 das, was angezeigt wird.
 */

/** SVG-String → { dataUrl, wMm, hMm }: Rasterisierung über <img>+canvas. */
export function rasterizeSvg(svg, widthMm) {
  return new Promise((resolve, reject) => {
    const vb = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
    if (!vb) { reject(new Error('SVG ohne viewBox')); return; }
    const wUnits = +vb[1];
    const hMm = widthMm * (+vb[2] / wUnits); // Seitenverhältnis erhalten
    const cw = Math.max(1, Math.round(widthMm * (300 / 25.4))); // 300 dpi
    const ch = Math.max(1, Math.round(hMm * (300 / 25.4)));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(img, 0, 0, cw, ch);
      resolve({ dataUrl: canvas.toDataURL('image/png'), wMm: widthMm, hMm });
    };
    img.onerror = () => reject(new Error('SVG-Rasterisierung fehlgeschlagen'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
}

/**
 * PDF aus den angezeigten SVG-Seiten (DIN A4 oder A3; Hoch- oder Querformat
 * je nach Harfen-Profile – die SVG-Seiten haben das entsprechende
 * Seitenverhältnis).
 * svgs: Array von SVG-Strings (genau die Seiten der App-Anzeige).
 * raster: injizierbar für Tests (Browser-Default: rasterizeSvg).
 * opts: { orientation: 'portrait' | 'landscape', pageSize: 'a4' | 'a3' }
 *       (Defaults: portrait/a4).
 * Gibt das jsPDF-Dokument zurück (doc.save() bzw. doc.output()).
 */
export async function buildScreenPdf(svgs, raster = rasterizeSvg, opts = {}) {
  const lib = globalThis.jspdf;
  if (!lib || !lib.jsPDF) throw new Error('jsPDF nicht geladen (web/js/vendor/jspdf.umd.min.js)');
  const pageSize = opts.pageSize || 'a4';
  const landscape = opts.orientation === 'landscape';
  // [kurz, lang] in mm; Querformat vertauscht Breite/Höhe
  const dims = { a4: [210, 297], a3: [297, 420] }[pageSize] || [210, 297];
  const widthMm = landscape ? dims[1] : dims[0]; // SVG-Breite 1100 E ↔ kurze/lang Kante
  const maxHMm = landscape ? dims[0] : dims[1];
  const doc = new lib.jsPDF({
    orientation: landscape ? 'landscape' : 'portrait', unit: 'mm', format: pageSize,
  });
  for (let i = 0; i < svgs.length; i++) {
    if (i > 0) doc.addPage();
    const img = await raster(svgs[i], widthMm);
    doc.addImage(img.dataUrl, 'PNG', 0, 0, img.wMm, Math.min(img.hMm, maxHMm),
      undefined, 'FAST'); // 'FAST': sonst bettet jsPDF PNGs fast unkomprimiert ein
  }
  return doc;
}