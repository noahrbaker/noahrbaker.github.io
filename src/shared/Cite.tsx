import { Fragment, type ReactNode } from 'react';
import refsJson from './references.json';

export interface Ref {
  authors: string;
  year: number;
  title: string;
  venue: string;
  details?: string;
  doi?: string;
  url?: string;
}
export const REFS = refsJson as Record<string, Ref>;

/** "van der Laan MJ" → "van der Laan": every word before the initials. */
const surname = (a: string) => {
  const w = a.trim().split(' ');
  return w.length > 1 && /^[A-Z]{1,4}$/.test(w[w.length - 1]) ? w.slice(0, -1).join(' ') : a.trim();
};

export function shortCite(key: string): string {
  const r = REFS[key];
  if (!r) return `[missing: ${key}]`;
  const authors = r.authors.split(',');
  const who = authors.length === 1 ? surname(authors[0]) : authors.length === 2
    ? `${surname(authors[0])} & ${surname(authors[1])}` : `${surname(authors[0])} et al.`;
  return `${who} ${r.year}`;
}

export function fullCite(r: Ref): string {
  return `${r.authors}. ${r.title}. ${r.venue}. ${r.year}${r.details ? `; ${r.details}` : ''}.`;
}

export const refLink = (r: Ref) => (r.doi ? `https://doi.org/${r.doi}` : r.url);

export function CiteGroup({ keys }: { keys: string[] }) {
  return (
    <span className="cite-group">
      (
      {keys.map((k, i) => {
        const r = REFS[k];
        return (
          <Fragment key={k}>
            {i > 0 && '; '}
            <a className="cite" href={r ? refLink(r) : undefined} target="_blank" rel="noreferrer" tabIndex={0}>
              {shortCite(k)}
              {r && (
                <span className="pop" role="tooltip">
                  {fullCite(r)}
                  {r.doi && <><br /><span className="mono muted">doi:{r.doi}</span></>}
                </span>
              )}
            </a>
          </Fragment>
        );
      })}
      )
    </span>
  );
}

/** Render text containing `[@key]` / `[@a; @b]` markers. */
export function RichText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /\[(@[^\]]+)\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const keys = m[1].split(';').map((s) => s.trim().replace(/^@/, ''));
    parts.push(<CiteGroup key={m.index} keys={keys} />);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

export function ReferenceList({ keys }: { keys?: string[] }) {
  const list = (keys ?? Object.keys(REFS))
    .filter((k) => REFS[k])
    .sort((a, b) => REFS[a].authors.localeCompare(REFS[b].authors) || REFS[a].year - REFS[b].year);
  return (
    <ol className="reflist">
      {list.map((k) => {
        const r = REFS[k];
        const link = refLink(r);
        return (
          <li key={k}>
            {fullCite(r)}{' '}
            {link && <a href={link} target="_blank" rel="noreferrer">{r.doi ? `doi:${r.doi}` : link}</a>}
          </li>
        );
      })}
    </ol>
  );
}
