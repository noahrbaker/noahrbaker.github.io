import { useEffect, useMemo, useState } from 'react';
import { GLOSSARY, GLOSSARY_BY_ID } from '../shared/glossary';
import { ReferenceList, RichText } from '../shared/Cite';
import { ThemeToggle } from '../shared/theme';

const sorted = [...GLOSSARY].sort((a, b) => a.term.localeCompare(b.term, 'en', { sensitivity: 'base' }));
const citedKeys = [...new Set(GLOSSARY.flatMap((g) => [...g.body.matchAll(/@([\w-]+)/g)].map((m) => m[1])))];

export function Glossary() {
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return sorted;
    return sorted.filter((g) => `${g.term} ${g.short} ${g.body}`.toLowerCase().includes(t));
  }, [q]);

  // The entries render after the browser resolves the URL fragment, so track it in state.
  const [target, setTarget] = useState(() => decodeURIComponent(location.hash.slice(1)));
  useEffect(() => {
    const on = () => setTarget(decodeURIComponent(location.hash.slice(1)));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    if (target) document.getElementById(target)?.scrollIntoView();
  }, [target]);

  return (
    <div className="gloss-page">
      <div className="gloss-top">
        <a href="../" className="btn home-btn">← Home</a>
        <ThemeToggle />
      </div>
      <h1>Glossary</h1>
      <label className="gloss-search">
        <span className="small">Search terms</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="For example: collider" />
      </label>
      {shown.length === 0 && <p className="muted">No terms match “{q}”.</p>}
      <dl className="gloss-list">
        {shown.map((g) => (
          <div key={g.id} id={g.id} className={`gloss-entry ${g.id === target ? 'is-target' : ''}`}>
            <dt><a href={`#${g.id}`}>{g.term}</a></dt>
            <dd>
              <p className="gloss-short">{g.short}</p>
              <p><RichText text={g.body} /></p>
              {g.see && g.see.length > 0 && (
                <p className="small muted">
                  Related:{' '}
                  {g.see.filter((s) => GLOSSARY_BY_ID[s]).map((s, i) => (
                    <span key={s}>{i > 0 && ', '}<a href={`#${s}`} onClick={() => setQ('')}>{GLOSSARY_BY_ID[s].term}</a></span>
                  ))}
                </p>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <h2 className="gloss-refs-h">References</h2>
      <ReferenceList keys={citedKeys} />
    </div>
  );
}
