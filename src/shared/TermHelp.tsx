import { GLOSSARY_BY_ID } from './glossary';

/**
 * Small "?" link to a glossary entry. Hovering shows the one-line definition;
 * clicking opens the full entry in a new tab. `root` is the path from the page to the site root.
 */
export function TermHelp({ id, root }: { id: string; root: string }) {
  const g = GLOSSARY_BY_ID[id];
  if (!g) return null;
  return (
    <a className="term-help" href={`${root}glossary/#${id}`} target="_blank" rel="noreferrer" title={`${g.term}: ${g.short}`} aria-label={`Glossary: ${g.term}`}>?</a>
  );
}
