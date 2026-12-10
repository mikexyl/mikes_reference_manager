import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  arxivIdOf,
  arxivSearchQuery,
  cleanAbstract,
  findArxivCopy,
  findIdentifiersInText,
  lookupArxivPaper,
  normalizeCsl,
  parseArxivAtom,
  parseArxivFeed,
  parseIdentifier,
  pickPublishedVersion,
  publishedDoiOf,
  sameFirstAuthor,
  sameWork,
  titleSimilarity
} from '../src/main/metadata'
import { fakeWeb, KIMERA_ATOM, KIMERA_DOI, KIMERA_OPENALEX, KIMERA_TITLE, KIMERA_WEB } from './fixtures/web'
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
    expect(findIdentifiersInText('Digital Object Identifier 10.1109/ACCESS.2020.3030190 Collaborative')).toEqual({
      doi: '10.1109/ACCESS.2020.3030190'
    })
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

  it('reads the published DOI arXiv may list', () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom"><entry>
      <id>http://arxiv.org/abs/2007.11898v2</id><title>ORB-SLAM3</title>
      <arxiv:doi>10.1109/TRO.2021.3075644</arxiv:doi></entry></feed>`
    expect(parseArxivAtom(xml, '2007.11898').publishedDoi).toBe('10.1109/TRO.2021.3075644')
    expect(parseArxivAtom(xml.replace(/<arxiv:doi>.*<\/arxiv:doi>/, ''), '2007.11898').publishedDoi).toBeUndefined()
  })

  it('rejects an arXiv error feed', () => {
    expect(() => parseArxivAtom('<feed xmlns="http://www.w3.org/2005/Atom"></feed>', 'x')).toThrow(/not found/)
  })

  it('scores titles', () => {
    expect(
      titleSimilarity('ORB-SLAM3: An Accurate Open-Source Library', 'ORB-SLAM3: An Accurate Open-Source Library for Visual SLAM')
    ).toBeGreaterThan(0.75)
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
    const key = attachmentKey(
      { type: 'article', title: 'Ünïcode: a Test of Names!', author: [{ family: 'Müller' }], issued: { 'date-parts': [[2024]] } },
      'abc123',
      'pdf'
    )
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

describe('preprints and published versions', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads OpenAlex works', () => {
    expect(publishedDoiOf(KIMERA_OPENALEX)).toBe('10.1109/icra40945.2020.9196885')
    expect(arxivIdOf(KIMERA_OPENALEX)).toBe('1910.02490')
    // A NeurIPS paper: OpenAlex knows the venue, but its only DOI is arXiv's.
    expect(publishedDoiOf({ doi: 'https://doi.org/10.48550/arxiv.1706.03762' })).toBeUndefined()
    expect(arxivIdOf({ locations: [{ landing_page_url: 'https://example.org/arxiv.org/abs/1' }] })).toBeUndefined()
  })

  it('tells versions of one paper from different papers', () => {
    const preprint = {
      type: 'article' as const,
      title: 'ORB-SLAM3: An Accurate Open-Source Library for Visual, Visual-Inertial and Multi-Map SLAM'
    }
    const published = {
      type: 'article-journal' as const,
      title: 'ORB-SLAM3: An Accurate Open-Source Library for Visual, Visual–Inertial, and Multimap SLAM'
    }
    expect(sameWork(preprint, published)).toBe(true)
    const other = { type: 'paper-conference' as const, title: 'Kimera-Multi: a System for Distributed Multi-Robot Metric-Semantic SLAM' }
    expect(sameWork({ type: 'article', title: KIMERA_TITLE }, other)).toBe(false)
    expect(
      sameWork(
        { type: 'article', title: 'Attention Is All You Need' },
        { type: 'article', title: 'Attention Is All You Need in Speech Separation' }
      )
    ).toBe(false)
  })

  it('describes an arXiv paper as published, keeping its arXiv ID and PDF', async () => {
    fakeWeb(KIMERA_WEB)
    const r = await lookupArxivPaper('1910.02490')
    expect(r.data).toMatchObject({
      type: 'paper-conference',
      title: KIMERA_TITLE,
      'container-title': '2020 IEEE International Conference on Robotics and Automation (ICRA)',
      page: '1689-1696',
      DOI: KIMERA_DOI,
      arxiv: '1910.02490',
      abstract: 'We provide an open-source C++ library for real-time metric-semantic SLAM.'
    })
    expect(r.pdfUrl).toBe('https://arxiv.org/pdf/1910.02490v3')
  })

  it('keeps the preprint when nothing (or something else) was published', async () => {
    fakeWeb({ ...KIMERA_WEB, 'https://api.openalex.org/': () => new Response('{}', { status: 404 }) })
    expect((await lookupArxivPaper('1910.02490')).data).toMatchObject({ type: 'article', publisher: 'arXiv', arxiv: '1910.02490' })

    // OpenAlex joined the wrong paper: its title does not match, so it is not used.
    fakeWeb({
      ...KIMERA_WEB,
      'https://doi.org/': { ...KIMERA_WEB['https://doi.org/10.1109/ICRA40945.2020.9196885'], title: 'A study of cooking' }
    })
    expect((await lookupArxivPaper('1910.02490')).data.type).toBe('article')

    // Services being down only loses the venue.
    fakeWeb({ 'https://export.arxiv.org/': KIMERA_WEB['https://export.arxiv.org/api/query?id_list=1910.02490'] })
    expect((await lookupArxivPaper('1910.02490')).data.arxiv).toBe('1910.02490')
  })

  it('picks the published version out of Crossref search results', () => {
    const resnet = {
      type: 'article' as const,
      title: 'Deep Residual Learning for Image Recognition',
      author: [{ family: 'He', given: 'Kaiming' }],
      issued: { 'date-parts': [[2015, 12, 10]] }
    }
    const hit = (o: object) => ({
      DOI: '10.1109/cvpr.2016.90',
      type: 'proceedings-article',
      title: ['Deep Residual Learning for Image Recognition'],
      author: [{ family: 'He' }],
      issued: { 'date-parts': [[2016, 6]] },
      ...o
    })
    expect(pickPublishedVersion([hit({ DOI: '10.1/other', title: ['Image quality recognition'] }), hit({})], resnet)).toBe(
      '10.1109/cvpr.2016.90'
    )
    // Reposts, other authors and much later papers of the same name are not it.
    expect(pickPublishedVersion([hit({ type: 'posted-content' })], resnet)).toBeUndefined()
    expect(pickPublishedVersion([hit({ author: [{ family: 'Zhou' }] })], resnet)).toBeUndefined()
    expect(pickPublishedVersion([hit({ issued: { 'date-parts': [[2025]] } })], resnet)).toBeUndefined()
    expect(sameFirstAuthor('Rodríguez', 'Gómez Rodriguez')).toBe(true)
    expect(sameFirstAuthor('He', 'Hendrycks')).toBe(false)
  })

  it('searches Crossref when arXiv and OpenAlex know of no published version', async () => {
    const requested = fakeWeb({
      ...KIMERA_WEB,
      'https://api.openalex.org/': { doi: 'https://doi.org/10.48550/arxiv.1910.02490' },
      'https://api.crossref.org/works?': {
        message: {
          items: [
            {
              DOI: KIMERA_DOI,
              type: 'proceedings-article',
              title: [KIMERA_TITLE],
              author: [{ family: 'Rosinol' }],
              issued: { 'date-parts': [[2020, 5]] }
            }
          ]
        }
      }
    })
    expect((await lookupArxivPaper('1910.02490')).data.DOI).toBe(KIMERA_DOI)
    expect(requested.find((u) => u.includes('api.crossref.org'))).toContain('query.author=Rosinol')
  })

  it('searches arXiv by title words and first author', async () => {
    const published = {
      type: 'paper-conference' as const,
      title: KIMERA_TITLE,
      DOI: KIMERA_DOI,
      author: [{ family: 'Rosinol', given: 'Antoni' }]
    }
    expect(arxivSearchQuery(published)).toBe('au:rosinol AND ti:Kimera AND ti:Open AND ti:Source AND ti:Library AND ti:Real AND ti:Time')
    expect(arxivSearchQuery({ type: 'article', title: 'On it' })).toBeUndefined()
    expect(parseArxivFeed(KIMERA_ATOM).map((r) => r.data.arxiv)).toEqual(['1910.02490'])
    const requested = fakeWeb({
      'https://api.openalex.org/': { doi: KIMERA_OPENALEX.doi, locations: [] },
      'https://export.arxiv.org/api/query?max_results': KIMERA_ATOM
    })
    expect(await findArxivCopy(published)).toBe('1910.02490')
    expect(decodeURIComponent(requested.at(-1)!)).toContain('search_query=au:rosinol AND ti:Kimera')
  })

  it('finds the arXiv copy of a published paper', async () => {
    const requested = fakeWeb(KIMERA_WEB)
    expect(await findArxivCopy({ type: 'paper-conference', title: KIMERA_TITLE, DOI: KIMERA_DOI })).toBe('1910.02490')
    expect(requested[0]).toBe('https://api.openalex.org/works/doi:10.1109/ICRA40945.2020.9196885?select=doi,locations')
    expect(await findArxivCopy({ type: 'paper-conference', title: 'Something else entirely', DOI: KIMERA_DOI })).toBeUndefined()
    expect(await findArxivCopy({ type: 'article', title: KIMERA_TITLE, DOI: '10.48550/arXiv.1910.02490' })).toBeUndefined()
  })
})
