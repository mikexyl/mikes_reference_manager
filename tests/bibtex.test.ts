import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fromCrossrefWork } from '../src/main/citations'
import { arxivId, fixCreator, latex, latexTitle, makeCitationKey, toBibtex, uniqueKey } from '../src/shared/bibtex'
import type { ItemData } from '../src/shared/types'

// Real Crossref REST records (trimmed), saved so the tests need no network.
const work = (doi: string) =>
  fromCrossrefWork(JSON.parse(readFileSync(join(__dirname, 'fixtures/crossref', `${doi.replace(/\//g, '_').toLowerCase()}.json`), 'utf8')))

describe('BibTeX from Crossref records', () => {
  it('writes a journal article that compiles as it is', () => {
    const d = work('10.1109/TRO.2021.3075644')
    expect(toBibtex(d, 'campos2021')).toBe(
      [
        '@article{campos2021,',
        // Crossref has "M. Montiel, Jose M." and "D. Tardos, Juan": the initials go back to the given names.
        '  author  = {Campos, Carlos and Elvira, Richard and Rodriguez, Juan J. Gomez and Montiel, Jose M. M. and Tardos, Juan D.},',
        '  title   = {{ORB-SLAM3}: An Accurate Open-Source Library for Visual, Visual--Inertial, and Multimap {SLAM}},',
        '  journal = {IEEE Transactions on Robotics},',
        '  volume  = {37},',
        '  number  = {6},',
        '  pages   = {1874--1890},',
        '  year    = {2021},',
        '  month   = dec,',
        '  doi     = {10.1109/tro.2021.3075644},',
        '}',
        ''
      ].join('\n')
    )
  })

  it('cites a Springer chapter in conference proceedings by its book, not its series', () => {
    const bib = toBibtex(work('10.1007/978-3-319-10602-1_48'), 'lin2014')
    expect(bib).toMatch(/^@inproceedings\{lin2014,/)
    expect(bib).toContain('booktitle = {Computer Vision -- ECCV 2014},')
    expect(bib).toContain('series    = {Lecture Notes in Computer Science},')
    expect(bib).toContain("Doll{\\'a}r, Piotr")
  })

  it('gives a conference paper its venue and location', () => {
    const bib = toBibtex(work('10.1109/IROS45743.2020.9341176'), 'shan2020')
    expect(bib).toContain('title     = {{LIO-SAM}: Tightly-coupled Lidar Inertial Odometry via Smoothing and Mapping},')
    expect(bib).toContain('booktitle = {2020 IEEE/RSJ International Conference on Intelligent Robots and Systems (IROS)},')
    expect(bib).toContain('address   = {Las Vegas, NV, USA},')
  })

  it('escapes & and protects a roman numeral', () => {
    const bib = toBibtex(work('10.1109/MRA.2006.1638022'), 'k')
    expect(bib).toContain('journal = {IEEE Robotics \\& Automation Magazine},')
    expect(bib).toContain('title   = {Simultaneous localization and mapping: part {I}},')
    expect(bib).toContain('month   = jun,') // Crossref's BibTeX says "June", which BibTeX does not know
  })

  it('writes accented names as LaTeX that BibTeX can abbreviate', () => {
    expect(toBibtex(work('10.1038/s41586-021-03819-2'), 'k')).toContain("{\\v{Z}}{\\'i}dek, Augustin")
  })

  it('uses the issue date of a journal article, not its online-first date', () => {
    const d = fromCrossrefWork({
      type: 'journal-article',
      title: ['T'],
      issued: { 'date-parts': [[2020, 3]] },
      'published-online': { 'date-parts': [[2020, 3]] },
      'published-print': { 'date-parts': [[2021, 5]] }
    })
    expect(d.issued).toEqual({ 'date-parts': [[2021, 5]] })
  })
})

describe('LaTeX text', () => {
  it('protects acronyms and mixed case, but not ordinary compounds', () => {
    expect(latexTitle('Visual-Inertial Odometry with LiDAR and iSAM2 in 3D')).toBe(
      'Visual-Inertial Odometry with {LiDAR} and {iSAM2} in {3D}'
    )
    expect(latexTitle('C-blox: A Scalable TSDF-based Approach')).toBe('{C-blox}: A Scalable {TSDF-based} Approach')
    expect(latexTitle('Simultaneous localization: Part I and Type B')).toBe('Simultaneous localization: Part {I} and Type {B}')
  })

  it('keeps formulas and turns HTML markup into LaTeX', () => {
    expect(latexTitle('$SE(3)$-Equivariant Mapping')).toBe('{$SE(3)$-Equivariant} Mapping')
    expect(latexTitle('Growth of <i>Escherichia coli</i> in H<sub>2</sub>O')).toBe(
      'Growth of \\textit{Escherichia coli} in {H\\textsubscript{2}O}'
    )
  })

  it('escapes special characters and converts typography', () => {
    expect(latex('R&D: 100% of #1_best ~ ^')).toBe('R\\&D: 100\\% of \\#1\\_best \\textasciitilde{} \\textasciicircum{}')
    expect(latex('“Quoted” – ‘single’ … efﬁcient')).toBe("``Quoted'' -- `single' \\ldots{} efficient")
    expect(latex('Ångström, Øresund, Łódź, straße')).toBe("{\\AA}ngstr{\\\"o}m, {\\O}resund, {\\L}{\\'o}d{\\'z}, stra{\\ss}e")
    expect(latex('Schr\\"odinger & co')).toBe('Schr\\"odinger \\& co') // already LaTeX: left alone
  })
})

describe('entries', () => {
  const base: ItemData = {
    type: 'article-journal',
    title: 'T',
    author: [{ family: 'Doe', given: 'Jane' }],
    issued: { 'date-parts': [[2021]] }
  }

  it('writes arXiv preprints so every style shows the arXiv number', () => {
    const bib = toBibtex({ ...base, type: 'article', arxiv: '1706.03762', DOI: '10.48550/arXiv.1706.03762', publisher: 'arXiv' }, 'k')
    expect(bib).toBe(
      '@misc{k,\n  author       = {Doe, Jane},\n  title        = {T},\n  howpublished = {arXiv preprint arXiv:1706.03762},\n  year         = {2021},\n}\n'
    )
  })

  it('recognises arXiv papers Zotero filed as journal articles or web pages', () => {
    expect(toBibtex({ ...base, 'container-title': 'arXiv:2102.10313 [cs]' }, 'k')).toContain(
      'howpublished = {arXiv preprint arXiv:2102.10313},'
    )
    const page = { ...base, type: 'webpage' as const, URL: 'https://arxiv.org/abs/2410.03592v2', 'container-title': 'arXiv.org' }
    expect(arxivId(page)).toBe('2410.03592')
    expect(toBibtex(page, 'k')).toMatch(/@misc\{k,[\s\S]*arXiv preprint arXiv:2410\.03592[\s\S]*\}/)
    expect(toBibtex(page, 'k')).not.toContain('url')
  })

  it('keeps a published paper as published even if it also has an arXiv number', () => {
    const bib = toBibtex({ ...base, 'container-title': 'IEEE RA-L', DOI: '10.1109/LRA.2022.1', arxiv: '2201.00001' }, 'k')
    expect(bib).toMatch(/^@article\{k,/)
    expect(bib).toContain('doi     = {10.1109/LRA.2022.1},')
  })

  it('cleans book fields', () => {
    const bib = toBibtex(
      { ...base, type: 'book', edition: 'Second edition', ISBN: '978-0-387-30303-1 978-0-387-40065-5', publisher: 'Springer' },
      'k'
    )
    expect(bib).toContain('edition   = {Second},')
    expect(bib).toContain('isbn      = {978-0-387-30303-1},')
  })

  it('braces organisations so BibTeX does not split them into names', () => {
    expect(toBibtex({ ...base, author: [{ literal: 'The ACME Consortium' }] }, 'k')).toContain('author = {{The ACME Consortium}},')
  })
})

describe('names', () => {
  it('moves initials a publisher put in the family name', () => {
    expect(fixCreator({ family: 'M. Montiel', given: 'Jose M.' })).toEqual({ family: 'Montiel', given: 'Jose M. M.' })
    expect(fixCreator({ family: 'Mur-Artal', given: 'Raul' })).toEqual({ family: 'Mur-Artal', given: 'Raul' })
  })

  it('stops shouting', () => {
    expect(fixCreator({ family: 'LOHMILLER', given: 'WINFRIED' })).toEqual({ family: 'Lohmiller', given: 'Winfried' })
    expect(fixCreator({ family: 'Slotine', given: 'JEAN-JACQUES E.' })).toEqual({ family: 'Slotine', given: 'Jean-Jacques E.' })
  })
})

describe('citation keys', () => {
  // Better BibTeX's default pattern, checked against keys it made for a real library.
  const key = (title: string, family: string | undefined, year?: number) =>
    makeCitationKey({
      type: 'article-journal',
      title,
      author: family ? [{ family }] : undefined,
      issued: year ? { 'date-parts': [[year]] } : undefined
    })

  it('follows Better BibTeX', () => {
    expect(key('Fast and Robust Initialization for Visual-Inertial SLAM', 'Campos', 2019)).toBe('camposFastRobustInitialization2019')
    expect(key('iSLAM: Imperative SLAM', 'Fu', 2023)).toBe('fuISLAMImperativeSLAM2023')
    expect(key('$D^2$SLAM: Decentralized and Distributed Collaborative SLAM', 'Xu', 2023)).toBe('xuSLAMDecentralizedDistributed2023')
    expect(key('Center-based 3D Object Detection and Tracking', 'Yin', 2021)).toBe('yinCenterbased3DObject2021')
    expect(key('ORB-SLAM: a Versatile and Accurate Monocular SLAM System', 'Mur-Artal', 2015)).toBe('mur-artalORBSLAMVersatileAccurate2015')
    expect(key('Łojasiewicz inequality', undefined, 2025)).toBe('LojasiewiczInequality2025')
    expect(key('Dynamic Covariance Scaling', 'Agarwal')).toBe('agarwalDynamicCovarianceScaling')
  })

  it('adds a letter when the key is taken', () => {
    expect(uniqueKey('doe2021', new Set())).toBe('doe2021')
    expect(uniqueKey('doe2021', new Set(['doe2021']))).toBe('doe2021a')
    expect(uniqueKey('doe2021', new Set(['doe2021', 'doe2021a']))).toBe('doe2021b')
  })
})
