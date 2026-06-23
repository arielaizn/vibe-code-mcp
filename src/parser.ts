// Extracts the Vibe Code catalog out of the site's client bundle.
//
// The site (https://vibe-code-best-practices.vercel.app) is a Vite + TanStack
// Router SPA. The whole tool catalog ships inside a hashed JS chunk
// ("routes-XXXX.js"). We resolve that chunk through the homepage -> index
// chunk -> routes chunk, then parse the embedded object literals.
//
// Data shape inside the bundle:
//   {id:`section-id`,name:`Section`,description:`...`,iconName:`...`,tools:[
//     {name:`Tool`,description:`...`,url:`https://...`,category:`...`,
//      command:`bun add x`,platform:`both`}, ...
//   ]}

import type { Catalog, Domain, Section, Tool } from "./types.js";

export const SITE_BASE = "https://vibe-code-best-practices.vercel.app";

interface RawTool extends Tool {
  index: number;
}
interface RawGroup {
  index: number;
  id: string;
  name: string;
  description: string;
  iconName: string;
  tools: RawTool[];
}

/** Read a JS string literal (backtick / single / double quoted) starting at i. */
function readString(s: string, i: number): [string, number] {
  const q = s[i];
  let out = "";
  i++;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      out += s[i + 1];
      i += 2;
      continue;
    }
    if (c === q) {
      i++;
      break;
    }
    out += c;
    i++;
  }
  return [out, i];
}

/** Parse a flat object literal of `key:"..."` pairs starting at `{` (index `start`). */
function parseFlatObject(
  s: string,
  start: number,
): Record<string, string> | null {
  let k = start + 1;
  const obj: Record<string, string> = {};
  while (k < s.length && s[k] !== "}") {
    const km = /^([a-zA-Z_][a-zA-Z0-9_]*):/.exec(s.slice(k, k + 40));
    if (!km) return null;
    const key = km[1];
    k += km[0].length;
    const ch = s[k];
    if (ch === "`" || ch === '"' || ch === "'") {
      const [v, nk] = readString(s, k);
      obj[key] = v;
      k = nk;
    } else {
      return null;
    }
    if (s[k] === ",") {
      k++;
      continue;
    }
    if (s[k] === "}") break;
    return null;
  }
  return obj;
}

/** Map a section id prefix to a top-level domain key. */
export function domainOf(id: string): string {
  if (id.startsWith("gs-")) return "getting-started";
  if (id.startsWith("web-")) return "web";
  if (id.startsWith("mob-")) return "mobile";
  if (id.startsWith("da-")) return "design";
  if (id.startsWith("skills-")) return "skills";
  if (id.startsWith("mcp-")) return "mcp";
  if (
    /^(ai-|agent-frameworks|personal-autonomous|tool-calling|memory-|chat-|voice-|generative-)/.test(
      id,
    )
  )
    return "ai-agents";
  if (/^(agent-context|ui-context|diagnostics|media-rendering|seo-|text-|codex-)/.test(id))
    return "dev-tools";
  if (
    /^(newsletters-and-ecosystem|frontend-and-css|design-engineering|design-systems|mobile-engineering|ai-search)/.test(
      id,
    )
  )
    return "learning";
  return "modern-stack";
}

export const DOMAIN_LABELS: Record<string, string> = {
  "getting-started": "Getting Started — התקנה והקמת פרויקט",
  "modern-stack": "Modern Stack — סטאק Web מודרני (Backend, DB, Auth, APIs…)",
  web: "Web — UI, קומפוננטות, אנימציות ואפקטים",
  mobile: "Mobile — React Native, Expo ו-Flutter",
  design: "Design — נכסי עיצוב, פונטים, אייקונים, צבעים, 3D",
  "ai-agents": "AI Agents — SDKs, סוכנים, RAG, Chat UI, Voice",
  skills: "Skills — Claude Code / Agent Skills",
  mcp: "MCP — שרתי MCP ורישומים",
  "dev-tools": "Tools — כלי פיתוח ודיבוג לסוכנים",
  learning: "Learning — חומרי לימוד, ניוזלטרים, מחקר",
};

const DOMAIN_ORDER = [
  "getting-started",
  "modern-stack",
  "web",
  "mobile",
  "design",
  "ai-agents",
  "skills",
  "mcp",
  "dev-tools",
  "learning",
];

/** Parse the routes chunk source into a structured catalog. */
export function parseCatalog(routesSource: string, generatedFrom: string): Catalog {
  const src = routesSource;

  // 1) Section headers (group containers).
  const groups: RawGroup[] = [];
  const gRe =
    /\{id:`([^`]*)`,name:`([^`]*)`,description:`([^`]*)`,iconName:`([^`]*)`,tools:\[/g;
  let m: RegExpExecArray | null;
  while ((m = gRe.exec(src))) {
    groups.push({
      index: m.index,
      id: m[1],
      name: m[2],
      description: m[3],
      iconName: m[4],
      tools: [],
    });
  }
  groups.sort((a, b) => a.index - b.index);

  // 2) Tool objects.
  const tools: RawTool[] = [];
  const tRe = /\{name:[`"']/g;
  while ((m = tRe.exec(src))) {
    const obj = parseFlatObject(src, m.index);
    if (obj && obj.name && (obj.url || obj.description)) {
      tools.push({ index: m.index, ...(obj as unknown as Tool) });
    }
  }

  // 3) Assign each tool to the nearest preceding section header.
  const findOwner = (idx: number): RawGroup | null => {
    let lo = 0,
      hi = groups.length - 1,
      owner: RawGroup | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (groups[mid].index < idx) {
        owner = groups[mid];
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return owner;
  };
  for (const t of tools) {
    const g = findOwner(t.index);
    if (g) g.tools.push(t);
  }

  // 4) Build domains.
  const domains: Record<string, Domain> = {};
  for (const g of groups) {
    const d = domainOf(g.id);
    if (!domains[d]) {
      domains[d] = { key: d, label: DOMAIN_LABELS[d] ?? d, sections: [] };
    }
    const cleanTools: Tool[] = g.tools.map(({ index, ...rest }) => rest);
    const section: Section = {
      id: g.id,
      name: g.name,
      description: g.description,
      iconName: g.iconName,
      toolCount: cleanTools.length,
      tools: cleanTools,
    };
    domains[d].sections.push(section);
  }

  // Order domains predictably.
  const orderedDomains: Record<string, Domain> = {};
  for (const k of DOMAIN_ORDER) if (domains[k]) orderedDomains[k] = domains[k];
  for (const k of Object.keys(domains)) if (!orderedDomains[k]) orderedDomains[k] = domains[k];

  // 5) Stats.
  const statsDomains: Record<string, { sections: number; tools: number }> = {};
  let totalTools = 0;
  for (const [k, v] of Object.entries(orderedDomains)) {
    const t = v.sections.reduce((a, s) => a + s.toolCount, 0);
    statsDomains[k] = { sections: v.sections.length, tools: t };
    totalTools += t;
  }

  return {
    source: SITE_BASE + "/",
    generatedFrom,
    domains: orderedDomains,
    stats: {
      sections: groups.length,
      tools: totalTools,
      orphanTools: tools.length - totalTools,
      domains: statsDomains,
    },
  };
}

/**
 * Fetch the live site bundle and build a fresh catalog.
 * Walks: homepage -> index chunk -> routes chunk -> parse.
 */
export async function fetchLiveCatalog(timeoutMs = 15000): Promise<Catalog> {
  const get = async (url: string): Promise<string> => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.text();
    } finally {
      clearTimeout(t);
    }
  };

  const html = await get(SITE_BASE + "/");
  const indexMatch = html.match(/\/assets\/index-[A-Za-z0-9_-]+\.js/);
  if (!indexMatch) throw new Error("could not locate index chunk in homepage HTML");
  const indexJs = await get(SITE_BASE + indexMatch[0]);

  const routesMatch = indexJs.match(/routes-[A-Za-z0-9_-]+\.js/);
  if (!routesMatch) throw new Error("could not locate routes chunk in index bundle");
  const routesJs = await get(SITE_BASE + "/assets/" + routesMatch[0]);

  const catalog = parseCatalog(routesJs, `live:${routesMatch[0]}`);
  if (catalog.stats.tools < 50) {
    throw new Error(`live parse looks wrong (only ${catalog.stats.tools} tools)`);
  }
  catalog.fetchedAt = new Date().toISOString();
  return catalog;
}
