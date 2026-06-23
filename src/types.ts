// Shared types for the Vibe Code catalog.

export type Platform = "web" | "mobile" | "both" | string;

/** A single tool / library / skill / resource entry from the site. */
export interface Tool {
  name: string;
  description?: string;
  url?: string;
  /** Hebrew sub-category label attached to the entry on the site. */
  category?: string;
  /** Ready-to-run install command, when the site provides one. */
  command?: string;
  platform?: Platform;
}

/** A section groups tools under a heading (e.g. "Auth", "Payments & Billing"). */
export interface Section {
  id: string;
  name: string;
  description: string;
  iconName?: string;
  toolCount: number;
  tools: Tool[];
}

/** A domain is a top-level area of the site (Web, Mobile, AI Agents, Skills, MCP...). */
export interface Domain {
  key: string;
  label: string;
  sections: Section[];
}

export interface CatalogStats {
  sections: number;
  tools: number;
  orphanTools?: number;
  domains: Record<string, { sections: number; tools: number }>;
}

export interface Catalog {
  source: string;
  generatedFrom: string;
  /** ISO timestamp added when the catalog is (re)built at runtime. */
  fetchedAt?: string;
  domains: Record<string, Domain>;
  stats: CatalogStats;
}

/** A tool flattened together with its section + domain context — the unit the router ranks. */
export interface IndexedTool {
  tool: Tool;
  sectionId: string;
  sectionName: string;
  sectionDescription: string;
  domainKey: string;
  domainLabel: string;
}
