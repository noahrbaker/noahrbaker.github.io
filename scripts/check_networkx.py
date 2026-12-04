"""Cross-check DAGgl's graph engine against networkx (independent implementation).

    npx vite-node scripts/dsep_cases.ts > cases.json
    python3 scripts/check_networkx.py cases.json      # requires networkx >= 3.3
"""
import itertools
import json
import sys

import networkx as nx


def valid(g, a, y, z):
    """Adjustment criterion: Z avoids forb(A,Y) and d-separates A, Y in the proper back-door graph."""
    on_causal = (nx.descendants(g, a) & nx.ancestors(g, y)) | ({y} if nx.has_path(g, a, y) else set())
    forb = set().union(*[nx.descendants(g, v) | {v} for v in on_causal]) if on_causal else set()
    if z & forb:
        return False
    pbd = g.copy()
    pbd.remove_edges_from([(a, w) for w in list(g.successors(a)) if w in on_causal])
    return nx.is_d_separator(pbd, {a}, {y}, z)


cases = json.load(open(sys.argv[1]))
bad = 0
for c in cases:
    g = nx.DiGraph()
    g.add_nodes_from(c["nodes"])
    g.add_edges_from(c["edges"])
    a, y, z = c["a"], c["y"], set(c["adjust"])
    ok_conn = (not nx.is_d_separator(g, {a}, {y}, z)) == c["connected"]
    ok_valid = valid(g, a, y, z) == c["valid"]
    cand = [v for v in c["nodes"] if v not in (a, y)]
    vs = [set(s) for k in range(len(cand) + 1) for s in itertools.combinations(cand, k) if valid(g, a, y, set(s))]
    minimal = sorted(sorted(s) for s in vs if not any(t < s for t in vs))
    ok_min = minimal == sorted(sorted(s) for s in c["minimal"])
    if not c["pathsAgree"]:
        print("PATH LIST DISAGREES WITH EXACT VERDICT", c)
        bad += 1
    if not (ok_conn and ok_valid and ok_min):
        bad += 1
        if bad <= 5:
            print("MISMATCH", c, ok_conn, ok_valid, ok_min, minimal)
n_conn = sum(c["connected"] for c in cases)
n_valid = sum(c["valid"] for c in cases)
print(f"{len(cases)} cases ({n_conn} d-connected, {n_valid} valid adjustment sets): {bad} mismatches")
sys.exit(1 if bad else 0)
