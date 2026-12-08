// pdf.js setup, done once. The viewer component expects the core library on
// globalThis.pdfjsLib, so the core is loaded first and the viewer second.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'

export interface PdfjsBundle {
  pdfjsLib: typeof import('pdfjs-dist')
  viewer: typeof import('pdfjs-dist/web/pdf_viewer.mjs')
  assets: { cMapUrl: string; standardFontDataUrl: string; wasmUrl: string }
}

let loading: Promise<PdfjsBundle> | undefined

export function loadPdfjs(): Promise<PdfjsBundle> {
  loading ??= (async () => {
    const pdfjsLib = await import('pdfjs-dist')
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl
    ;(globalThis as unknown as { pdfjsLib: unknown }).pdfjsLib = pdfjsLib
    const viewer = await import('pdfjs-dist/web/pdf_viewer.mjs')
    // Copied next to the app by the pdfjsAssets plugin in electron.vite.config.mts.
    const base = new URL('pdfjs/', document.baseURI).href
    return {
      pdfjsLib,
      viewer,
      assets: { cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/` }
    }
  })()
  return loading
}
