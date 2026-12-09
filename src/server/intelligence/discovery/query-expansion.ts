const SYNONYM_MAP: Record<string, string[]> = {
  aerospace: ['spaceflight', 'launch'],
  satellite: ['spacecraft', 'orbit'],
  vessel: ['ship', 'maritime'],
  port: ['harbor', 'maritime terminal'],
  airport: ['airfield', 'aviation'],
  registry: ['incorporation', 'filing'],
  facility: ['compound', 'installation'],
  conference: ['summit', 'symposium'],
};

export interface ExpandedQueryPlan {
  normalizedQuery: string;
  expandedTerms: string[];
  providerQueryString: string;
}

/**
 * Normalizes investigator query text and derives bounded synonym expansions
 * without altering the primary query intent.
 */
export function expandInvestigationQuery(rawQuery: string): ExpandedQueryPlan {
  const normalizedQuery = rawQuery.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!normalizedQuery) {
    return {
      normalizedQuery: '',
      expandedTerms: [],
      providerQueryString: '',
    };
  }

  const tokens = normalizedQuery.toLowerCase().split(/\s+/);
  const expansions = new Set<string>();
  for (const tok of tokens) {
    const clean = tok.replace(/[^a-z0-9_-]/g, '');
    if (clean && SYNONYM_MAP[clean]) {
      for (const syn of SYNONYM_MAP[clean]) {
        if (!normalizedQuery.toLowerCase().includes(syn)) {
          expansions.add(syn);
        }
      }
    }
  }

  const expandedTerms = Array.from(expansions).slice(0, 3);
  return {
    normalizedQuery,
    expandedTerms,
    providerQueryString: normalizedQuery,
  };
}
