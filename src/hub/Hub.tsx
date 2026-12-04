import type React from 'react';
import { ThemeToggle } from '../shared/theme';
import { PUBS } from './pubs';

/** Put a square headshot at public/images/photo.jpg and set this to 'images/photo.jpg'. */
const PHOTO: string | null = 'images/photo.jpg';

const LINKS = [
  { label: 'ORCID', href: 'https://orcid.org/0000-0002-6368-2083' },
  { label: 'Google Scholar', href: 'https://scholar.google.com/citations?user=rpD8KSYAAAAJ&hl=en' },
  { label: 'GitHub', href: 'https://github.com/noahrbaker' },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/noahrbaker/' },
];

const TEACHING = [
  { kind: 'Program', what: 'Mentorship Program', where: 'Paul Farmer African Initiative for Research and Quantitative Biosciences Institute, UCSF', when: '2025 to present' },
  { kind: 'Course', what: 'Modern phylogenetics', where: 'Makerere University, Uganda', when: '2025' },
  { kind: 'Workshop', what: 'Bioinformatics tools and training in resource-limited areas', where: 'National Institute of Health, Peru', when: '2024' },
  { kind: 'Training', what: 'Molecular epidemiology, sequencing and bioinformatics capacity building', where: 'Makerere University, Uganda', when: '2022' },
  { kind: 'Class', what: 'Epidemiology for high school students', where: 'UC Berkeley Splash', when: '2023, 2026' },
  { kind: 'Workshops', what: 'Research computing', where: 'Research IT, UC Berkeley', when: '2021 to present' },
];

const EDUCATION = [
  { what: 'PhD, Biological and Medical Informatics', where: 'University of California, San Francisco. Designated Emphasis in Computational Precision Health.', when: '2024 to present' },
  { what: 'MPH, Epidemiology and Biostatistics', where: 'University of California, Berkeley. Graduate Certificate in Applied Data Science.', when: '2023' },
  { what: 'BS, Biochemistry', where: 'University of Washington', when: '2020' },
];

const ME = 'Baker NR';

/** Everyone if there are 8 or fewer authors, otherwise the first three, me, and the last author. */
function Authors({ list }: { list: string[] }) {
  const i = list.indexOf(ME);
  let shown: (string | null)[] = list;
  if (list.length > 8) {
    const keep = new Set([0, 1, 2, i, list.length - 1]);
    shown = [];
    list.forEach((a, k) => {
      if (keep.has(k)) shown.push(a);
      else if (shown[shown.length - 1] !== null) shown.push(null);
    });
  }
  return (
    <>
      {shown.map((a, k) => (
        <span key={k}>
          {k > 0 && ', '}
          {a === null ? '...' : a === ME ? <b>{a}</b> : a}
        </span>
      ))}
    </>
  );
}

const NAV = [
  { id: 'software', label: 'Software' },
  { id: 'publications', label: 'Publications' },
  { id: 'teaching', label: 'Teaching and mentoring' },
  { id: 'education', label: 'Education' },
];

const SOFTWARE = [
  {
    name: 'RDMatcher', sub: null, img: 'images/rdmatcher.svg', href: 'https://github.com/m2ai-lab/RDMatcher',
    alt: 'Flowchart of RDMatcher candidate retrieval. Each case starts with its nearest eligible control. Overlap among candidate lists is checked, unresolved lists are extended until every case can stop, and the retained graph is then solved.',
    text: 'RDMatcher matches controls to cases in observational data with rare exposures or outcomes. It reduces the matching problem to a smaller candidate graph that preserves an optimal solution, then solves that graph with optimal allocation.',
    links: [{ label: 'Source on GitHub', href: 'https://github.com/m2ai-lab/RDMatcher' }],
  },
  {
    name: 'DAGgl', sub: 'DAG guided learning', img: 'images/daggl.png', href: 'tools/daggl/',
    alt: 'DAGgl showing a causal diagram with its open and blocked paths',
    text: 'DAGgl identifies open paths and sufficient adjustment sets in a drawn DAG. It then simulates data from the DAG to compare regression, g-computation, IPTW and AIPW estimates with the true effect.',
    links: [{ label: 'Open DAGgl', href: 'tools/daggl/' }, { label: 'Glossary', href: 'glossary/' }],
  },
];

/** A dated entry: the date in a left column, the entry to its right. */
function Dated({ when, children }: { when: string; children: React.ReactNode }) {
  return (
    <li className="dated">
      <span className="when">{when}</span>
      <div>{children}</div>
    </li>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section className="sec" id={id}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function Hub() {
  return (
    <div className="home">
      <aside className="panel">
        {PHOTO && <img className="photo" src={PHOTO} alt="Noah Baker" />}
        <h1>Noah Baker, MPH</h1>
        <p className="role">
          PhD Candidate<br />
          Biological and Medical Informatics<br />
          University of California, San Francisco
        </p>
        <ul className="panel-links">
          {LINKS.map((l) => <li key={l.label}><a href={l.href}>{l.label}</a></li>)}
        </ul>
        <div className="panel-foot">
          <nav className="panel-nav" aria-label="Sections">
            {NAV.map((n) => <a key={n.id} href={`#${n.id}`}>{n.label}</a>)}
          </nav>
          <ThemeToggle />
        </div>
      </aside>

      <main className="content">
        <p className="bio">
          I am a PhD candidate in Biological and Medical Informatics at UC San Francisco, advised by Madhumita
          Sushil in the Multimodal Medical AI Lab. My research develops computational methods to improve
          diagnosis of rare and underresearched diseases from longitudinal electronic health records. I combine
          deep learning, language models and biomedical ontologies for disease phenotyping and earlier clinical
          suspicion.
        </p>

        <Section id="software" title="Software">
          {SOFTWARE.map((s) => (
            <article className="feat" key={s.name}>
              <a className="fig" href={s.href}><img src={s.img} alt={s.alt} /></a>
              <div>
                <h3>{s.name}{s.sub && <span className="sub">{s.sub}</span>}</h3>
                <p>{s.text}</p>
                <p className="feat-links">{s.links.map((l) => <a key={l.label} href={l.href}>{l.label}</a>)}</p>
              </div>
            </article>
          ))}
        </Section>

        <Section id="publications" title="Publications">
          <ul className="list">
            {PUBS.map((p) => (
              <Dated key={p.doi} when={String(p.year)}>
                <a className="pub-title" href={`https://doi.org/${p.doi}`}>{p.title}</a>
                <div className="muted-2"><Authors list={p.authors} /></div>
                <div className="muted-2"><i>{p.venue}</i>, {p.detail}</div>
              </Dated>
            ))}
          </ul>
        </Section>

        <Section id="teaching" title="Teaching and mentoring">
          <p className="note">
            I mentor student researchers at UCSF. This work received the 2025 UCSF Quantitative Biosciences Consortium
            Community Engagement Award.
          </p>
          <ul className="list">
            {TEACHING.map((t) => (
              <Dated key={t.what} when={t.when}>
                <b>{t.what}</b>
                <div className="muted-2">{t.kind}, {t.where}</div>
              </Dated>
            ))}
          </ul>
        </Section>

        <Section id="education" title="Education">
          <ul className="list">
            {EDUCATION.map((r) => (
              <Dated key={r.what} when={r.when}>
                <b>{r.what}</b>
                <div className="muted-2">{r.where}</div>
              </Dated>
            ))}
          </ul>
        </Section>
      </main>
    </div>
  );
}
