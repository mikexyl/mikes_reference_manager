import { vi } from 'vitest'

// One paper as the services the app talks to describe it: Kimera, an ICRA 2020
// paper (DOI 10.1109/ICRA40945.2020.9196885) whose preprint is arXiv:1910.02490.

export const KIMERA_TITLE = 'Kimera: an Open-Source Library for Real-Time Metric-Semantic Localization and Mapping'
export const KIMERA_DOI = '10.1109/ICRA40945.2020.9196885'

/** What extension/background.js sends from IEEE Xplore (a subset of xplGlobal.document.metadata). */
export const KIMERA_IEEE = {
  articleNumber: '9196885',
  title: KIMERA_TITLE,
  formulaStrippedArticleTitle: KIMERA_TITLE,
  authors: [
    { firstName: 'Antoni', lastName: 'Rosinol', name: 'Antoni Rosinol' },
    { firstName: 'Marcus', lastName: 'Abate', name: 'Marcus Abate' },
    { name: 'Luca Carlone' }
  ],
  publicationTitle: '2020 IEEE International Conference on Robotics and Automation (ICRA)',
  displayPublicationTitle: '2020 IEEE International Conference on Robotics and Automation (ICRA)',
  publicationDate: 'May 2020',
  publicationYear: '2020',
  startPage: '1689',
  endPage: '1696',
  doi: KIMERA_DOI,
  isbn: [
    { format: 'Electronic ISBN', isbnType: '', value: '978-1-7281-7395-5' },
    { format: 'USB ISBN', isbnType: '', value: '978-1-7281-7394-8' }
  ],
  issn: [{ format: 'Electronic ISSN', value: '2577-087X' }],
  publisher: 'IEEE',
  abstract: 'We provide an open-source C++ library for real-time <i>metric-semantic</i> visual-inertial SLAM.',
  pdfUrl: '/stamp/stamp.jsp?tp=&arnumber=9196885',
  contentType: 'conferences',
  isConference: true,
  isJournal: false
}

/** doi.org's CSL-JSON for the published paper. */
export const KIMERA_CSL = {
  type: 'paper-conference',
  title: KIMERA_TITLE,
  author: [
    { given: 'Antoni', family: 'Rosinol', sequence: 'first' },
    { given: 'Marcus', family: 'Abate', sequence: 'additional' },
    { given: 'Yun', family: 'Chang', sequence: 'additional' },
    { given: 'Luca', family: 'Carlone', sequence: 'additional' }
  ],
  'container-title': '2020 IEEE International Conference on Robotics and Automation (ICRA)',
  event: '2020 IEEE International Conference on Robotics and Automation (ICRA)',
  issued: { 'date-parts': [[2020, 5]] },
  page: '1689-1696',
  publisher: 'IEEE',
  DOI: KIMERA_DOI,
  URL: 'http://dx.doi.org/10.1109/icra40945.2020.9196885'
}

/** export.arxiv.org's entry for the preprint. It gives no published DOI, as is common. */
export const KIMERA_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/1910.02490v3</id>
    <published>2019-10-06T18:27:31Z</published>
    <title>Kimera: an Open-Source Library for Real-Time Metric-Semantic
  Localization and Mapping</title>
    <summary>We provide an open-source C++ library for real-time metric-semantic SLAM.</summary>
    <author><name>Antoni Rosinol</name></author>
    <author><name>Marcus Abate</name></author>
    <link href="https://arxiv.org/pdf/1910.02490v3" rel="related" type="application/pdf" title="pdf"/>
  </entry>
</feed>`

/** api.openalex.org's work, which joins the preprint and the published paper. */
export const KIMERA_OPENALEX = {
  doi: 'https://doi.org/10.1109/icra40945.2020.9196885',
  locations: [
    { landing_page_url: 'https://doi.org/10.1109/icra40945.2020.9196885', pdf_url: null },
    { landing_page_url: 'http://arxiv.org/abs/1910.02490', pdf_url: 'https://arxiv.org/pdf/1910.02490' },
    { landing_page_url: 'https://hdl.handle.net/1721.1/137276', pdf_url: null }
  ]
}

export const FAKE_PDF = new Uint8Array(Buffer.from('%PDF-1.4\n% not a real document\n'))

type Reply = unknown | ((url: string) => Response)

/**
 * Replaces fetch: each request goes to the last route whose key starts its URL
 * (case-insensitively), so routes added after a spread override it. Objects are sent as JSON, strings and bytes as they are;
 * anything without a route is a 404. Returns the URLs requested.
 */
export function fakeWeb(routes: Record<string, Reply>): string[] {
  const requested: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input)
    requested.push(url)
    const key = Object.keys(routes).findLast((k) => url.toLowerCase().startsWith(k.toLowerCase()))
    if (key === undefined) return new Response('Not found', { status: 404 })
    const reply = routes[key]
    if (typeof reply === 'function') return (reply as (url: string) => Response)(url)
    if (typeof reply === 'string' || reply instanceof Uint8Array) return new Response(reply as ConstructorParameters<typeof Response>[0])
    return Response.json(reply)
  })
  return requested
}

/** The routes for Kimera, found everywhere. */
export const KIMERA_WEB = {
  'https://doi.org/10.1109/ICRA40945.2020.9196885': KIMERA_CSL,
  'https://export.arxiv.org/api/query?id_list=1910.02490': KIMERA_ATOM,
  'https://api.openalex.org/works/doi:10.48550/arXiv.1910.02490': KIMERA_OPENALEX,
  'https://api.openalex.org/works/doi:10.1109/ICRA40945.2020.9196885': KIMERA_OPENALEX,
  'https://arxiv.org/pdf/1910.02490': FAKE_PDF
}
