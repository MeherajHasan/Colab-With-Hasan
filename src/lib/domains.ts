// Predefined AI/ML Research Domain catalog for ColabWithHasan projects.
// Used across project creation/editing, Dashboard filtering, Zod validation, and Lumi AI context.

export const RESEARCH_DOMAINS = [
  'Medical AI',
  'Computer Vision',
  'NLP',
  'LLMs',
  'VLMs',
  'Multimodal AI',
  'RAG & Agentic AI',
  'Generative & Diffusion AI',
  'Self-Supervised Learning',
  'Federated Learning',
  'Reinforcement Learning',
  'Graph ML',
  'Time Series & Signal Processing',
  'Quantum ML (QML)',
  'PINNs / Scientific ML',
  'Explainable & Trustworthy AI',
  'AI Safety & Alignment',
  'AI Security & Adversarial ML',
  'Speech & Audio AI',
  'Bioinformatics & Genomics',
  'Robotics & Embodied AI',
  'Causal & Statistical ML',
  'Tabular & AutoML',
  'Optimization & Efficient AI',
  'AI for Climate & Science',
  'Systematic Review / Survey',
] as const;

export type ResearchDomain = (typeof RESEARCH_DOMAINS)[number];

export const MAX_PROJECT_DOMAINS = 8;

export const RESEARCH_DOMAIN_SET: ReadonlySet<string> = new Set<string>(RESEARCH_DOMAINS);

export interface ResearchDomainGroup {
  label: string;
  domains: readonly ResearchDomain[];
}

export const RESEARCH_DOMAIN_GROUPS: readonly ResearchDomainGroup[] = [
  {
    label: 'Core & Language',
    domains: [
      'NLP',
      'LLMs',
      'RAG & Agentic AI',
      'Generative & Diffusion AI',
      'Self-Supervised Learning',
      'Reinforcement Learning',
      'Causal & Statistical ML',
    ],
  },
  {
    label: 'Vision, Speech & Multimodal',
    domains: [
      'Computer Vision',
      'VLMs',
      'Multimodal AI',
      'Speech & Audio AI',
      'Robotics & Embodied AI',
    ],
  },
  {
    label: 'Applied & Scientific ML',
    domains: [
      'Medical AI',
      'Bioinformatics & Genomics',
      'Time Series & Signal Processing',
      'PINNs / Scientific ML',
      'Quantum ML (QML)',
      'Graph ML',
      'Tabular & AutoML',
      'AI for Climate & Science',
    ],
  },
  {
    label: 'Trust, Systems & Surveys',
    domains: [
      'Federated Learning',
      'Explainable & Trustworthy AI',
      'AI Safety & Alignment',
      'AI Security & Adversarial ML',
      'Optimization & Efficient AI',
      'Systematic Review / Survey',
    ],
  },
];

const DOMAIN_ORDER_INDEX = new Map<string, number>(
  RESEARCH_DOMAINS.map((domain, index) => [domain, index])
);

/**
 * Validates, deduplicates, caps at MAX_PROJECT_DOMAINS, and sorts domains
 * in canonical catalog order. Safe on null/undefined/untrusted inputs.
 */
export function normalizeProjectDomains(input: unknown): ResearchDomain[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<ResearchDomain>();
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (RESEARCH_DOMAIN_SET.has(trimmed)) {
      seen.add(trimmed as ResearchDomain);
    }
  }
  return [...seen]
    .sort((a, b) => (DOMAIN_ORDER_INDEX.get(a) ?? 999) - (DOMAIN_ORDER_INDEX.get(b) ?? 999))
    .slice(0, MAX_PROJECT_DOMAINS);
}
