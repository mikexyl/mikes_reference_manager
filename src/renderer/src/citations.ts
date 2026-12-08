// Copy and export citations from the UI, with a short report of what happened.
import type { CitationExportResult } from '@shared/types'
import { errorText } from './ui'

type Toast = (text: string, kind?: 'info' | 'error' | 'success') => void

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`

function report(r: CitationExportResult, toast: Toast): void {
  if (r.offline.length) {
    toast(`Crossref could not be reached for ${plural(r.offline.length, 'item')}; the details in your library were used.`, 'error')
  }
  if (r.duplicateKeys.length) {
    toast(
      `More than one item uses the citation key ${r.duplicateKeys.join(', ')}. Change it in one of them (details pane, Citation key).`,
      'error'
    )
  }
}

function summary(r: CitationExportResult): string {
  const local = r.count - r.fromCrossref
  const parts = [
    !local ? 'from Crossref' : !r.fromCrossref ? 'from your library' : `${r.fromCrossref} from Crossref, ${local} from your library`
  ]
  if (r.keysAdded) parts.push(plural(r.keysAdded, 'new citation key'))
  return parts.join(', ')
}

export async function copyCitations(ids: string[], format: 'bibtex' | 'reference', toast: Toast): Promise<void> {
  if (!ids.length) return
  if (ids.length > 10) toast(`Preparing citations for ${ids.length} items…`)
  try {
    const r = await window.api.copyCitations(ids, format)
    if (format === 'reference') {
      if (!r.count) {
        toast(
          ids.length === 1 ? 'This item has no DOI, and Crossref could not find it by title.' : 'None of these items has a DOI.',
          'error'
        )
        return
      }
      const left = r.skipped.length ? ` ${plural(r.skipped.length, 'item')} without a DOI left out.` : ''
      toast(`Copied ${plural(r.count, 'reference')}.${left}`, r.skipped.length ? 'info' : 'success')
    } else {
      toast(`Copied BibTeX for ${plural(r.count, 'item')} (${summary(r)}).`, 'success')
    }
    report(r, toast)
  } catch (e) {
    toast(errorText(e), 'error')
  }
}

export async function exportBibtex(ids: string[], fileName: string, toast: Toast): Promise<void> {
  if (!ids.length) {
    toast('There is nothing to export here.', 'error')
    return
  }
  try {
    const r = await window.api.exportBibtex(ids, fileName)
    if (!r.path) return // save dialog cancelled
    toast(`Saved ${plural(r.count, 'entry', 'entries')} to ${r.path.split(/[\\/]/).pop()} (${summary(r)}).`, 'success')
    report(r, toast)
  } catch (e) {
    toast(errorText(e), 'error')
  }
}
