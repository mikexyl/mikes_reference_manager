import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanAbstract, findIdentifiersInText, normalizeCsl, parseArxivAtom, parseIdentifier, titleSimilarity } from '../src/main/metadata'
import { readZoteroLibrary, zoteroDateField } from '../src/main/zotero'
import { attachmentKey, parseCreator, parseDate } from '../src/shared/util'

describe('identifier parsing', () => {
  it.each([
    ['10.1109/TRO.2021.3075644', { kind: 'doi', value: '10.1109/TRO.2021.3075644' }],
    ['https://doi.org/10.1145/3292500.3330701.', { kind: 'doi', value: '10.1145/3292500.3330701' }],
    ['doi:10.1038/nature14539', { kind: 'doi', value: '10.1038/nature14539' }],
    ['1706.03762', { kind: 'arxiv', value: '1706.03762' }],
    ['arXiv:2103.00001v3', { kind: 'arxiv', value: '2103.00001' }],
    ['https://arxiv.org/abs/2103.00001v2', { kind: 'arxiv', value: '2103.00001' }],
    ['https://arxiv.org/pdf/1706.03762.pdf', { kind: 'arxiv', value: '1706.03762' }],
    ['10.48550/arXiv.1706.03762', { kind: 'arxiv', value: '1706.03762' }],
    ['hep-th/9901001', { kind: 'arxiv', value: 'hep-th/9901001' }],
    ['978-0-262-03384-8', { kind: 'isbn', value: '9780262033848' }],
    ['ISBN 0262033844', { kind: 'isbn', value: '0262033844' }],
    ['Probabilistic Robotics', { kind: 'title', value: 'Probabilistic Robotics' }]
  ])('%s', (input, expected) => {
    expect(parseIdentifier(input)).toEqual(expected)
  })

  it('finds identifiers in PDF text', () => {
    expect(findIdentifiersInText('Digital Object Identifier 10.1109/ACCESS.2020.3030190 Collaborative')).toEqual({ doi: '10.1109/ACCESS.2020.3030190' })
    expect(findIdentifiersInText('arXiv:2401.01234v2 [cs.RO] 3 Jan 2024')).toEqual({ arxiv: '2401.01234' })
  })
})

describe('metadata normalisation', () => {
  it('maps Crossref CSL to item data', () => {
    const d = normalizeCsl({
      type: 'proceedings-article',
      title: 'A &amp; B',
      author: [{ given: 'Ada', family: 'Lovelace', sequence: 'first' }, { name: 'The Consortium' }],
      'container-title': ['2021 IEEE International Conference on Robotics and Automation (ICRA)'],
      event: '2021 IEEE International Conference on Robotics and Automation (ICRA)',
      issued: { 'date-parts': [[2021, 5, 30]] },
      page: '1-7',
      DOI: '10.1109/icra48506.2021.9561010',
      abstract: '<jats:title>Abstract</jats:title><jats:p>Hello <jats:italic>world</jats:italic>.</jats:p>'
    })
    expect(d.type).toBe('paper-conference')
    expect(d.title).toBe('A & B')
    expect(d.author).toEqual([{ given: 'Ada', family: 'Lovelace' }, { literal: 'The Consortium' }])
    expect(d.issued).toEqual({ 'date-parts': [[2021, 5, 30]] })
    expect(d['event-title']).toContain('ICRA')
    expect(d.abstract).toBe('Hello world.')
  })

  it('parses arXiv Atom', () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
      <entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T17:57:34Z</published>
      <title>Attention Is All
        You Need</title><summary> The dominant sequence transduction models... </summary>
      <author><name>Ashish Vaswani</name></author><author><name>Noam Shazeer</name></author>
      <link href="https://arxiv.org/pdf/1706.03762v7" rel="related" type="application/pdf" title="pdf"/>
      <arxiv:journal_ref>NeurIPS 2017</arxiv:journal_ref></entry></feed>`
    const r = parseArxivAtom(xml, '1706.03762')
    expect(r.data.title).toBe('Attention Is All You Need')
    expect(r.data.author?.[0]).toEqual({ family: 'Vaswani', given: 'Ashish' })
    expect(r.data.arxiv).toBe('1706.03762')
    expect(r.data.DOI).toBe('10.48550/arXiv.1706.03762')
    expect(r.data.issued?.['date-parts']).toEqual([[2017, 6, 12]])
    expect(r.data.note).toBe('Published in: NeurIPS 2017')
    expect(r.pdfUrl).toBe('https://arxiv.org/pdf/1706.03762v7')
  })

  it('rejects an arXiv error feed', () => {
    expect(() => parseArxivAtom('<feed xmlns="http://www.w3.org/2005/Atom"></feed>', 'x')).toThrow(/not found/)
  })

  it('scores titles', () => {
    expect(titleSimilarity('ORB-SLAM3: An Accurate Open-Source Library', 'ORB-SLAM3: An Accurate Open-Source Library for Visual SLAM')).toBeGreaterThan(0.75)
    expect(titleSimilarity('Deep residual learning', 'A survey of cooking recipes')).toBeLessThan(0.3)
  })

  it('cleans abstracts', () => {
    expect(cleanAbstract('<p>One</p><p>Two &amp; three</p>')).toBe('One\n\nTwo & three')
  })
})

describe('shared helpers', () => {
  it('parses dates and names', () => {
    expect(parseDate('2021-03')?.['date-parts']).toEqual([[2021, 3]])
    expect(parseDate('6/2015')?.['date-parts']).toEqual([[2015, 6]])
    expect(parseDate('March 2020')?.['date-parts']).toEqual([[2020, 3]])
    expect(zoteroDateField('2015-06-00 6/2015')).toEqual({ 'date-parts': [[2015, 6]], raw: '6/2015' })
    expect(zoteroDateField('2016-00-00 2016')).toEqual({ 'date-parts': [[2016]], raw: '2016' })
    expect(parseCreator('Lovelace, Ada')).toEqual({ family: 'Lovelace', given: 'Ada' })
    expect(parseCreator('Ada King Lovelace')).toEqual({ family: 'Lovelace', given: 'Ada King' })
  })

  it('builds readable, unique file names', () => {
    const key = attachmentKey({ type: 'article', title: 'Ünïcode: a Test of Names!', author: [{ family: 'Müller' }], issued: { 'date-parts': [[2024]] } }, 'abc123', 'pdf')
    expect(key).toBe('Muller2024-Unicode-a-Test-of-Names_abc123.pdf')
  })
})

const zoteroDir = join(homedir(), 'Zotero')
describe.skipIf(!existsSync(join(zoteroDir, 'zotero.sqlite')))('Zotero import (local library)', () => {
  it('reads items, creators, collections and annotations from a copy of the database', () => {
    const lib = readZoteroLibrary(zoteroDir, { includeSnapshots: false, includeAnnotations: true, includeNotes: true })
    expect(lib.items.length).toBeGreaterThan(0)
    const withAuthors = lib.items.filter((i) => i.data.author?.length)
    expect(withAuthors.length).toBeGreaterThan(lib.items.length / 2)
    for (const c of lib.collections) if (c.parentKey) expect(lib.collections.some((p) => p.key === c.parentKey)).toBe(true)
    const anns = lib.items.flatMap((i) => i.attachments.flatMap((a) => a.annotations))
    for (const a of anns) {
      expect(a.page).toBeGreaterThanOrEqual(0)
      expect(a.rects?.length || a.paths?.length).toBeTruthy()
    }
  })
})
