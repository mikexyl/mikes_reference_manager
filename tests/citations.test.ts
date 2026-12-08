import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Citations, cleanReference, mergeCreators } from '../src/main/citations'
import type { Item, ItemData } from '../src/shared/types'

const fixture = (doi: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures/crossref', `${doi.replace(/\//g, '_').toLowerCase()}.json`), 'utf8'))

const item = (id: string, data: Partial<ItemData>): Item =>
  ({
    id,
    kind: 'item',
    data: { type: 'article-journal', ...data },
    tags: [],
    collections: [],
    attachments: [],
    notes: []
  }) as unknown as Item

/** Stands in for Crossref: answers from the fixtures and records every request. */
function fakeCrossref(opts: { offline?: boolean; search?: Record<string, unknown>[] } = {}) {
  const calls: string[] = []
  const http = async (url: string, init?: RequestInit) => {
    calls.push(url)
    if (opts.offline) throw new Error('offline')
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (url.startsWith('https://api.crossref.org/works?')) return json({ message: { items: opts.search ?? [] } })
    const doi = decodeURIComponent(url.replace('https://api.crossref.org/works/', ''))
    if (url.startsWith('https://doi.org/')) {
      const accept = String((init?.headers as Record<string, string>)?.Accept)
      return new Response(`[1]C. Campos et al., “ORB-SLAM3,” IEEE Transactions on Robotics, 2021. (${accept.match(/style=([\w-]+)/)?.[1]})`)
    }
    try {
      return json({ message: fixture(doi) })
    } catch {
      return json({ message: 'not found' }, 404)
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'rm-cite-'))
  return { citations: new Citations(join(dir, 'cache.json'), http, { lookup: 0, search: 0 }), calls, dir }
}

const bibtex = (c: Citations, items: Item[], taken = new Set<string>()) => {
  const saved: Record<string, string> = {}
  return c.bibtex(items, { useCrossref: true, takenKeys: taken, saveKey: (it, key) => (saved[it.id] = key) }).then((r) => ({ ...r, saved }))
}

describe('citing from Crossref', () => {
  it("uses Crossref's record but keeps the library's key, accents and DOI spelling", async () => {
    const { citations } = fakeCrossref()
    const orb = item('a', {
      title: 'ORB-SLAM3 (library copy)',
      DOI: '10.1109/TRO.2021.3075644',
      'citation-key': 'camposORBSLAM3AccurateOpenSource2021',
      author: [
        { family: 'Campos', given: 'Carlos' },
        { family: 'Elvira', given: 'Richard' },
        { family: 'Rodríguez', given: 'Juan J. Gómez' },
        { family: 'Montiel', given: 'José M. M.' },
        { family: 'Tardós', given: 'Juan D.' }
      ]
    })
    const r = await bibtex(citations, [orb])
    expect(r.fromCrossref).toBe(1)
    expect(r.keysAdded).toBe(0)
    expect(r.text).toContain('@article{camposORBSLAM3AccurateOpenSource2021,')
    expect(r.text).toContain('{ORB-SLAM3}: An Accurate Open-Source Library') // Crossref's title, not the library's
    expect(r.text).toContain("Rodr{\\'i}guez, Juan J. G{\\'o}mez and Montiel, Jos{\\'e} M. M. and Tard{\\'o}s, Juan D.")
    expect(r.text).toContain('doi     = {10.1109/TRO.2021.3075644},')
  })

  it('keeps Crossref names when the library names someone else or lists fewer people', () => {
    const remote = [
      { family: 'Smith', given: 'John' },
      { family: 'Lee', given: 'A.' }
    ]
    expect(mergeCreators(remote, [{ family: 'Smith', given: 'J.' }])).toBe(remote)
    expect(
      mergeCreators(remote, [
        { family: 'Smith', given: 'Jane' },
        { family: 'Lee', given: 'Ann' }
      ])
    ).toEqual([
      { family: 'Smith', given: 'John' }, // different initials: a different person, keep Crossref
      { family: 'Lee', given: 'Ann' } // fuller name for the same person
    ])
  })

  it("uses the library's data for DOIs Crossref doesn't have, and says when it is offline", async () => {
    const zenodo = item('z', { title: 'Dataset', DOI: '10.5281/zenodo.1', author: [{ family: 'Doe', given: 'J.' }], 'citation-key': 'z' })
    let r = await bibtex(fakeCrossref().citations, [zenodo])
    expect([r.fromCrossref, r.offline]).toEqual([0, []])
    expect(r.text).toMatch(/title\s+= \{Dataset\},/)

    const orb = item('a', { title: 'ORB-SLAM3', DOI: '10.1109/TRO.2021.3075644', 'citation-key': 'a' })
    r = await bibtex(fakeCrossref({ offline: true }).citations, [orb])
    expect(r.offline).toEqual(['ORB-SLAM3'])
    expect(r.text).toMatch(/title\s+= \{\{ORB-SLAM3\}\},/)
  })

  it('finds a paper without a DOI by its exact title, first author and year', async () => {
    const hit = {
      DOI: '10.1109/TRO.2021.3075644',
      type: 'journal-article',
      title: ['ORB-SLAM3: An Accurate Open-Source Library for Visual, Visual–Inertial, and Multimap SLAM'],
      author: [{ family: 'Campos' }],
      issued: { 'date-parts': [[2021]] }
    }
    const local = {
      title: 'ORB-SLAM3: An Accurate Open-Source Library for Visual, Visual-Inertial and Multi-Map SLAM',
      author: [{ family: 'Campos', given: 'Carlos' }],
      issued: { 'date-parts': [[2020]] },
      'citation-key': 'k'
    }
    const r = await bibtex(fakeCrossref({ search: [hit] }).citations, [item('a', local)])
    expect([r.fromCrossref, r.foundByTitle]).toEqual([1, 1])
    expect(r.text).toContain('journal = {IEEE Transactions on Robotics},')

    // Another first author, a different title or a preprint is not the same paper.
    for (const other of [
      { ...hit, author: [{ family: 'Smith' }] },
      { ...hit, title: ['ORB-SLAM3 for Robots'] },
      { ...hit, type: 'posted-content' }
    ]) {
      const miss = await bibtex(fakeCrossref({ search: [other] }).citations, [item('a', local)])
      expect(miss.foundByTitle).toBe(0)
    }
  })

  it('gives items without a key one that no other item has, and reports clashes', async () => {
    const { citations } = fakeCrossref()
    const d = { title: 'Some Paper on Mapping', author: [{ family: 'Doe', given: 'Jane' }], issued: { 'date-parts': [[2021]] } }
    const r = await bibtex(
      citations,
      [item('a', d), item('b', { ...d, 'citation-key': 'x' }), item('c', { ...d, 'citation-key': 'x' })],
      new Set(['doePaperMapping2021'])
    )
    expect(r.saved).toEqual({ a: 'doePaperMapping2021a' })
    expect(r.keysAdded).toBe(1)
    expect(r.duplicateKeys).toEqual(['x'])
    expect([...r.text.matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1])).toEqual(['doePaperMapping2021a', 'x', 'x']) // sorted by key
  })

  it('asks Crossref once per DOI and remembers the answer', async () => {
    const { citations, calls, dir } = fakeCrossref()
    const orb = item('a', { DOI: '10.1109/TRO.2021.3075644', 'citation-key': 'a' })
    await bibtex(citations, [orb])
    await bibtex(citations, [orb])
    expect(calls).toHaveLength(1)
    // A new session reads the saved cache.
    const again = new Citations(join(dir, 'cache.json'), async () => {
      throw new Error('should not be called')
    })
    expect((await again.record('10.1109/tro.2021.3075644'))?.volume).toBe('37')
  })

  it('does not look up arXiv preprints or turn citing from Crossref off for nothing', async () => {
    const { citations, calls } = fakeCrossref()
    await bibtex(citations, [
      item('p', { type: 'article', title: 'A Preprint', arxiv: '2101.00001', DOI: '10.48550/arXiv.2101.00001', 'citation-key': 'p' })
    ])
    const r = await citations.bibtex([item('a', { DOI: '10.1109/TRO.2021.3075644', title: 'Mine', 'citation-key': 'a' })], {
      useCrossref: false,
      takenKeys: new Set(),
      saveKey: () => {}
    })
    expect(calls).toEqual([])
    expect(r.text).toMatch(/title\s+= \{Mine\},/)
  })
})

describe('formatted references', () => {
  it("numbers IEEE references and drops Crossref's own [1]", async () => {
    const { citations } = fakeCrossref()
    const items = [
      item('a', { DOI: '10.1/a', title: 'A' }),
      item('b', { DOI: '10.1/b', title: 'B' }),
      item('c', { title: 'No DOI', type: 'webpage' })
    ]
    const r = await citations.references(items, 'ieee')
    expect(r.count).toBe(2)
    expect(r.skipped).toEqual(['No DOI'])
    expect(r.text.split('\n')).toEqual([
      '[1] C. Campos et al., “ORB-SLAM3,” IEEE Transactions on Robotics, 2021. (ieee)',
      '[2] C. Campos et al., “ORB-SLAM3,” IEEE Transactions on Robotics, 2021. (ieee)'
    ])
  })

  it('keeps italics, escapes everything else', () => {
    expect(cleanReference('[3] A. Vaswani <i>et al.</i>, “T,” <script>x</script> R&amp;D & more')).toBe(
      'A. Vaswani <i>et al.</i>, “T,” x R&amp;D &amp; more'
    )
  })
})
