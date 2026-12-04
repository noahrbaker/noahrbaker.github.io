import { useEffect, useState, type ReactNode } from 'react';

export const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

/** Section whose body can be collapsed from its header; the state persists per section. */
export function CollapsibleCard({ id, title, aside, className = '', children }: { id: string; title: ReactNode; aside?: ReactNode; className?: string; children: ReactNode }) {
  const key = `daggl.card.${id}`;
  const [open, setOpen] = useState(() => store.get(key) !== 'closed');
  useEffect(() => { store.set(key, open ? 'open' : 'closed'); }, [key, open]);
  return (
    <section className={`section collapsible ${open ? 'open' : 'closed'} ${className}`}>
      <button className="card-h card-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="chev" aria-hidden>▾</span>
        <h2>{title}</h2>
        {aside && <span className="card-aside">{aside}</span>}
      </button>
      {open && <div className="card-b">{children}</div>}
    </section>
  );
}
