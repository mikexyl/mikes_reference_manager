import { describe, expect, it } from 'vitest'
import { identifierFromUrl, mergePageData, readCapture, readIeee, readPage, type PageCapture } from '../src/main/webpage'
import { KIMERA_DOI, KIMERA_IEEE, KIMERA_TITLE } from './fixtures/web'

const page = (url: string, meta: [string, string][], extra: Partial<PageCapture> = {}): PageCapture => ({
  url,
  title: 'Page title',
  contentType: 'text/html',
  meta,
  jsonLd: [],
  ...extra
})

describe('reading publisher pages', () => {
  it('reads Highwire Press tags of a journal article', () => {
    const info = readPage(
      page('https://link.springer.com/article/10.1007/s10514-020-09948-3', [
        ['citation_title', 'Kimera: from SLAM to spatial perception'],
        ['citation_author', 'Rosinol, Antoni'],
        ['citation_author', 'Luca Carlone'],
        ['citation_journal_title', 'Autonomous Robots'],
        ['citation_publication_date', '2021/03/04'],
        ['citation_volume', '45'],
        ['citation_issue', '2'],
        ['citation_firstpage', '211'],
        ['citation_lastpage', '235'],
        ['citation_doi', '10.1007/s10514-020-09948-3'],
        ['citation_issn', '0929-5593'],
        ['citation_pdf_url', '/content/pdf/10.1007/s10514-020-09948-3.pdf']
      ])
    )
    expect(info.scholarly).toBe(true)
    expect(info.identifiers[0]).toEqual({ kind: 'doi', value: '10.1007/s10514-020-09948-3' })
    expect(info.pdfUrl).toBe('https://link.springer.com/content/pdf/10.1007/s10514-020-09948-3.pdf')
    expect(info.data).toMatchObject({
      type: 'article-journal',
      title: 'Kimera: from SLAM to spatial perception',
      author: [
        { family: 'Rosinol', given: 'Antoni' },
        { family: 'Carlone', given: 'Luca' }
      ],
      'container-title': 'Autonomous Robots',
      issued: { 'date-parts': [[2021, 3, 4]] },
      volume: '45',
      issue: '2',
      page: '211-235',
      DOI: '10.1007/s10514-020-09948-3',
      ISSN: '0929-5593'
    })
  })

  it('recognises an arXiv abstract page', () => {
    const info = readPage(
      page('https://arxiv.org/abs/1706.03762v7', [
        ['citation_title', 'Attention Is All You Need'],
        ['citation_author', 'Vaswani, Ashish'],
        ['citation_date', '2017/06/12'],
        ['citation_pdf_url', 'https://arxiv.org/pdf/1706.03762v7'],
        ['citation_arxiv_id', '1706.03762']
      ])
    )
    expect(info.identifiers).toEqual([{ kind: 'arxiv', value: '1706.03762' }])
    expect(info.data.type).toBe('article')
    expect(info.data.arxiv).toBe('1706.03762')
    expect(info.pdfUrl).toBe('https://arxiv.org/pdf/1706.03762v7')
  })

  it('types conference papers and reads PRISM and Dublin Core identifiers', () => {
    const conf = readPage(
      page('https://ieeexplore.ieee.org/document/9196885', [
        ['citation_title', 'A paper'],
        ['citation_conference_title', '2020 IEEE International Conference on Robotics and Automation (ICRA)'],
        ['prism.doi', '10.1109/ICRA40945.2020.9196885']
      ])
    )
    expect(conf.data.type).toBe('paper-conference')
    expect(conf.identifiers[0]).toEqual({ kind: 'doi', value: '10.1109/ICRA40945.2020.9196885' })

    const dc = readPage(page('https://example.org/item/5', [['dc.identifier', 'doi:10.1234/abc.5']]))
    expect(dc.identifiers).toEqual([{ kind: 'doi', value: '10.1234/abc.5' }])
    expect(dc.scholarly).toBe(true)
  })

  it('reads the DOI of a ScholarlyArticle in JSON-LD', () => {
    const ld = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebSite', name: 'Journal' },
        {
          '@type': 'ScholarlyArticle',
          headline: 'Graph paper',
          identifier: { '@type': 'PropertyValue', value: 'https://doi.org/10.5555/xyz' }
        }
      ]
    })
    const info = readPage(page('https://journal.example/a/1', [], { jsonLd: ['{broken', ld] }))
    expect(info.identifiers).toEqual([{ kind: 'doi', value: '10.5555/xyz' }])
    expect(info.data.title).toBe('Graph paper')
  })

  it('saves an ordinary page as a web page', () => {
    const ld = JSON.stringify({
      '@type': 'BlogPosting',
      headline: 'Notes on SLAM',
      author: { name: 'Jane Doe' },
      datePublished: '2024-05-01'
    })
    const info = readPage(
      page(
        'https://blog.example/slam?utm_source=x',
        [
          ['og:site_name', 'A Blog'],
          ['description', 'Some notes.']
        ],
        {
          jsonLd: [ld],
          canonical: 'https://blog.example/slam'
        }
      )
    )
    expect(info.scholarly).toBe(false)
    expect(info.identifiers).toEqual([])
    expect(info.data).toMatchObject({
      type: 'post-weblog',
      title: 'Notes on SLAM',
      author: [{ family: 'Doe', given: 'Jane' }],
      'container-title': 'A Blog',
      issued: { 'date-parts': [[2024, 5, 1]] },
      abstract: 'Some notes.',
      URL: 'https://blog.example/slam'
    })
    expect(info.data.accessed?.['date-parts'][0]).toHaveLength(3)
  })

  it('treats a tab showing a PDF as the PDF itself', () => {
    const info = readPage(page('https://example.org/files/report.pdf', [], { contentType: 'application/pdf' }))
    expect(info.isPdf).toBe(true)
    expect(info.pdfUrl).toBe('https://example.org/files/report.pdf')
  })
})

describe('identifiers in page addresses', () => {
  it.each([
    ['https://onlinelibrary.wiley.com/doi/full/10.1002/rob.21918?af=R', { kind: 'doi', value: '10.1002/rob.21918' }],
    ['https://dl.acm.org/doi/10.1145/3292500.3330701#sec-1', { kind: 'doi', value: '10.1145/3292500.3330701' }],
    ['https://link.springer.com/content/pdf/10.1007/s10514-020-09948-3.pdf', { kind: 'doi', value: '10.1007/s10514-020-09948-3' }],
    ['https://www.tandfonline.com/doi/epdf/10.1080/01691864.2022.2035252', { kind: 'doi', value: '10.1080/01691864.2022.2035252' }],
    ['https://arxiv.org/pdf/1706.03762v7', { kind: 'arxiv', value: '1706.03762' }],
    ['https://arxiv.org/abs/2103.00001', { kind: 'arxiv', value: '2103.00001' }],
    ['https://ieeexplore.ieee.org/document/9440682', undefined],
    ['https://example.org/9780262033848', undefined]
  ])('%s', (url, expected) => {
    expect(identifierFromUrl(url)).toEqual(expected)
  })
})

describe('captures from the extension', () => {
  it('checks and trims what the extension sends', () => {
    const c = readCapture({
      url: 'https://example.org/a',
      title: 'x'.repeat(5000),
      meta: [['Citation_Title', ' A title '], ['empty', ''], 'junk', [1, 2]],
      jsonLd: ['{}', 7],
      canonical: '/canonical'
    })
    expect(c.meta).toEqual([['citation_title', 'A title']])
    expect(c.title).toHaveLength(1000)
    expect(c.jsonLd).toEqual(['{}'])
    expect(c.canonical).toBe('https://example.org/canonical')
  })

  it('refuses pages that are not on the web', () => {
    expect(() => readCapture({ url: 'file:///etc/passwd', meta: [] })).toThrow(/web address/)
    expect(() => readCapture({ url: 'javascript:alert(1)' })).toThrow(/web address/)
    expect(() => readCapture(null)).toThrow(/web address/)
  })

  it('keeps unsafe PDF links out', () => {
    const info = readPage(
      page('https://example.org/a', [
        ['citation_title', 'T'],
        ['citation_pdf_url', 'javascript:alert(1)']
      ])
    )
    expect(info.pdfUrl).toBeUndefined()
  })
})

describe('merging page details into a lookup', () => {
  it('fills only what the lookup lacks', () => {
    const merged = mergePageData(
      { type: 'article-journal', title: 'From Crossref', DOI: '10.1/x' },
      { type: 'document', title: 'From page', abstract: 'Abstract from the page', URL: 'https://example.org' }
    )
    expect(merged).toEqual({
      type: 'article-journal',
      title: 'From Crossref',
      DOI: '10.1/x',
      abstract: 'Abstract from the page',
      URL: 'https://example.org'
    })
  })
})

describe('IEEE Xplore', () => {
  const ieeePage = (url: string, extra: Partial<PageCapture> = {}) =>
    readCapture({
      url,
      title: 'IEEE Xplore',
      contentType: 'text/html',
      meta: [['og:title', 'Kimera']],
      jsonLd: [],
      ieee: KIMERA_IEEE,
      ...extra
    })

  it('reads the record its paper pages embed', () => {
    const info = readPage(ieeePage('https://ieeexplore.ieee.org/document/9196885'))
    expect(info.scholarly).toBe(true)
    expect(info.identifiers).toEqual([{ kind: 'doi', value: KIMERA_DOI }])
    expect(info.pdfUrl).toBe('https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=9196885')
    expect(info.data).toEqual({
      type: 'paper-conference',
      title: KIMERA_TITLE,
      author: [
        { family: 'Rosinol', given: 'Antoni' },
        { family: 'Abate', given: 'Marcus' },
        { family: 'Carlone', given: 'Luca' }
      ],
      'container-title': '2020 IEEE International Conference on Robotics and Automation (ICRA)',
      issued: { 'date-parts': [[2020, 5]] },
      page: '1689-1696',
      publisher: 'IEEE',
      ISBN: '978-1-7281-7395-5',
      ISSN: '2577-087X',
      DOI: KIMERA_DOI,
      abstract: 'We provide an open-source C++ library for real-time metric-semantic visual-inertial SLAM.',
      URL: 'https://ieeexplore.ieee.org/document/9196885'
    })
  })

  it('reads the PDF view and the PDF itself from the same record', () => {
    const view = readPage(ieeePage('https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=9196885'))
    expect(view.data.title).toBe(KIMERA_TITLE)
    expect(view.isPdf).toBe(false)
    const pdfUrl = 'https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=9196885&ref='
    const pdf = readPage(ieeePage(pdfUrl, { contentType: 'application/pdf' }))
    expect(pdf.isPdf).toBe(true)
    expect(pdf.pdfUrl).toBe(pdfUrl)
    expect(pdf.identifiers).toEqual([{ kind: 'doi', value: KIMERA_DOI }])
  })

  it('types journal articles, books and standards', () => {
    const journal = readIeee(
      {
        ...KIMERA_IEEE,
        isConference: false,
        isJournal: true,
        contentType: 'periodicals',
        volume: '37',
        issue: '6',
        publicationDate: 'Dec. 2021',
        publicationYear: '2021'
      },
      ieeePage('https://ieeexplore.ieee.org/document/9440682')
    )
    expect(journal?.data).toMatchObject({ type: 'article-journal', volume: '37', issue: '6', issued: { 'date-parts': [[2021, 12]] } })
    const book = readIeee(
      { ...KIMERA_IEEE, isConference: false, isBook: true, contentType: 'books' },
      ieeePage('https://ieeexplore.ieee.org/book/1')
    )
    expect(book?.data.type).toBe('book')
    expect(book?.data['container-title']).toBeUndefined()
    const range = readIeee({ ...KIMERA_IEEE, publicationDate: '31 May-31 Aug. 2020' }, ieeePage('https://ieeexplore.ieee.org/document/1'))
    expect(range?.data.issued).toEqual({ 'date-parts': [[2020, 5]] })
    const early = readIeee(
      { ...KIMERA_IEEE, publicationDate: 'Early Access', publicationYear: '2025' },
      ieeePage('https://ieeexplore.ieee.org/document/1')
    )
    expect(early?.data.issued).toEqual({ 'date-parts': [[2025]] })
  })

  it('accepts a record only from IEEE Xplore', () => {
    expect(readCapture({ url: 'https://ieeexplore.ieee.org/document/9196885', ieee: KIMERA_IEEE }).ieee).toBeDefined()
    expect(readCapture({ url: 'https://evil.example/document/9196885', ieee: KIMERA_IEEE }).ieee).toBeUndefined()
    expect(readCapture({ url: 'https://ieeexplore.ieee.org/document/1', ieee: [1, 2] }).ieee).toBeUndefined()
    // A record without a title falls back to reading the page as usual.
    const info = readPage(
      readCapture({ url: 'https://ieeexplore.ieee.org/document/1', meta: [['og:title', 'Kimera']], ieee: { doi: KIMERA_DOI } })
    )
    expect(info.data).toMatchObject({ type: 'webpage', title: 'Kimera' })
  })
})
