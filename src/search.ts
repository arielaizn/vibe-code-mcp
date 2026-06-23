// Routing & search engine: ranks catalog tools against a free-text need.
//
// Strategy:
//  1. Tokenize the query (Hebrew + English aware).
//  2. Expand with a bilingual concept dictionary so a Hebrew need matches
//     English tool data (and vice-versa), and record which "concepts" fired.
//  3. Score every indexed tool over weighted fields, then boost tools that sit
//     in the sections/domain a fired concept points to.

import type { IndexedTool } from "./types.js";
import { getIndex, getCatalog } from "./catalog.js";

export interface RouteResult {
  rank: number;
  score: number;
  name: string;
  description?: string;
  url?: string;
  command?: string;
  platform?: string;
  category?: string;
  section: string;
  sectionId: string;
  domain: string;
  domainKey: string;
  why: string[];
}

export interface RouteOptions {
  platform?: "web" | "mobile" | "both";
  domain?: string;
  limit?: number;
}

// ---------------------------------------------------------------------------
// Tokenization
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  // English
  "the", "a", "an", "and", "or", "for", "with", "to", "of", "in", "on", "my",
  "i", "want", "need", "best", "good", "use", "using", "how", "do", "build",
  "make", "create", "app", "application", "project", "library", "tool", "tools",
  "something", "that", "can", "this", "is", "are", "what", "which", "should",
  // Hebrew
  "אני", "צריך", "צריכה", "רוצה", "איזה", "איך", "עם", "של", "את", "כדי",
  "הכי", "טוב", "טובה", "כלי", "ספרייה", "ספריה", "פרויקט", "אפליקציה",
  "להשתמש", "לבנות", "לעשות", "מה", "יש", "על", "או", "גם", "זה",
]);

function tokenize(text: string): string[] {
  return (text || "")
    .toLowerCase()
    .split(/[^a-z0-9֐-׿]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

// ---------------------------------------------------------------------------
// Concept dictionary — the curated routing knowledge.
//   triggers     : words (he/en) in the query that fire the concept
//   synonyms     : extra search terms injected so data fields match
//   sectionHints : section-id substrings to strongly boost when fired
//   domainHint   : domain key to boost when fired
// ---------------------------------------------------------------------------

interface Concept {
  id: string;
  triggers: string[];
  synonyms?: string[];
  sectionHints?: string[];
  domainHint?: string;
}

const CONCEPTS: Concept[] = [
  { id: "framework", triggers: ["framework", "ssr", "פריימוורק", "next", "nextjs", "remix", "fullstack"], synonyms: ["next.js", "tanstack", "react", "framework", "ssr"], sectionHints: ["frameworks-and-build", "react-web-starters"] },
  { id: "auth", triggers: ["auth", "authentication", "login", "signup", "signin", "oauth", "sso", "jwt", "session", "אימות", "התחברות", "הרשמה", "כניסה", "משתמשים"], synonyms: ["auth", "authentication", "login", "clerk", "session", "oauth"], sectionHints: ["auth", "full-stack-auth"] },
  { id: "payments", triggers: ["payment", "payments", "billing", "subscription", "subscriptions", "checkout", "stripe", "paddle", "תשלום", "תשלומים", "חיוב", "מנוי", "מנויים", "סליקה", "כרטיס"], synonyms: ["payments", "billing", "stripe", "subscription", "checkout"], sectionHints: ["payments", "merchant-of-record"] },
  { id: "database", triggers: ["database", "db", "sql", "postgres", "postgresql", "mysql", "sqlite", "orm", "schema", "מסד", "נתונים", "דאטהבייס", "טבלאות"], synonyms: ["database", "postgres", "drizzle", "prisma", "orm", "sql"], sectionHints: ["databases-and-orm", "data-access-layers"] },
  { id: "vector-rag", triggers: ["vector", "embedding", "embeddings", "rag", "retrieval", "semantic", "סמנטי", "וקטור", "אחזור"], synonyms: ["vector", "embeddings", "rag", "retrieval", "pinecone", "memory"], sectionHints: ["vector-databases", "memory-rag"] },
  { id: "styling", triggers: ["css", "styling", "tailwind", "style", "styles", "סטיילינג", "עיצוב"], synonyms: ["tailwind", "css", "styling", "theme"], sectionHints: ["css-styling", "themes-and-colors"] },
  { id: "components", triggers: ["component", "components", "shadcn", "ui", "primitives", "headless", "קומפוננטות", "רכיבים", "רכיב"], synonyms: ["shadcn", "components", "radix", "ui kit", "primitives"], sectionHints: ["ui-components", "web-component-libraries", "web-shadcn-blocks", "web-headless-primitives"] },
  { id: "animation", triggers: ["animation", "animations", "motion", "transition", "transitions", "gsap", "framer", "אנימציה", "אנימציות", "מושן", "תנועה"], synonyms: ["motion", "animation", "framer-motion", "gsap", "transition"], sectionHints: ["web-motion", "mob-animations", "da-motion", "web-scroll", "skills-motion"] },
  { id: "forms", triggers: ["form", "forms", "validation", "validate", "טופס", "טפסים", "ולידציה"], synonyms: ["form", "validation", "zod", "react-hook-form"], sectionHints: ["validation-and-forms", "web-forms-tables", "mob-keyboard-and-inputs"] },
  { id: "tables", triggers: ["table", "tables", "datatable", "grid", "טבלה", "טבלאות"], synonyms: ["table", "data table", "grid"], sectionHints: ["web-forms-tables"] },
  { id: "charts", triggers: ["chart", "charts", "graph", "graphs", "dataviz", "visualization", "גרף", "גרפים", "תרשים", "ויזואליזציה"], synonyms: ["chart", "charts", "data viz", "graph"], sectionHints: ["web-charts", "mob-charts"] },
  { id: "email", triggers: ["email", "mail", "transactional", "newsletter", "newsletters", "מייל", "אימייל", "ניוזלטר"], synonyms: ["email", "resend", "transactional", "newsletter"], sectionHints: ["email-and-newsletters", "newsletters"] },
  { id: "analytics", triggers: ["analytics", "tracking", "metrics", "אנליטיקס", "מדידה", "מדדים"], synonyms: ["analytics", "posthog", "tracking", "metrics"], sectionHints: ["analytics-and-monitoring"] },
  { id: "monitoring", triggers: ["monitoring", "observability", "logging", "logs", "errors", "sentry", "ניטור", "לוגים", "שגיאות"], synonyms: ["monitoring", "sentry", "observability", "logs"], sectionHints: ["observability-errors", "analytics-and-monitoring"] },
  { id: "testing", triggers: ["test", "testing", "tests", "e2e", "unit", "playwright", "vitest", "בדיקות", "טסטים"], synonyms: ["testing", "vitest", "playwright", "e2e"], sectionHints: ["testing", "browser-automation", "mob-testing", "skills-quality"] },
  { id: "i18n", triggers: ["i18n", "localization", "translation", "translations", "multilingual", "rtl", "תרגום", "לוקליזציה", "רב לשוני"], synonyms: ["i18n", "localization", "translation", "rtl"], sectionHints: ["i18n-and-translation", "skills-hebrew", "mob-flutter-localization"] },
  { id: "hebrew", triggers: ["hebrew", "עברית", "israeli", "ישראלי", "ישראל"], synonyms: ["hebrew", "israeli", "rtl"], sectionHints: ["skills-hebrew", "skills-israeli", "i18n-and-translation"] },
  { id: "deploy", triggers: ["deploy", "deployment", "hosting", "host", "vercel", "netlify", "server", "דיפלוי", "פריסה", "אחסון", "שרת"], synonyms: ["deploy", "vercel", "hosting", "server"], sectionHints: ["deployment-and-platforms", "skills-deployment"] },
  { id: "api-state", triggers: ["api", "graphql", "trpc", "rest", "state", "query", "fetching", "סטייט"], synonyms: ["api", "trpc", "react-query", "graphql", "state"], sectionHints: ["api-and-state"] },
  { id: "backend", triggers: ["backend", "realtime", "supabase", "firebase", "convex", "websocket", "בקאנד", "אמת"], synonyms: ["backend", "supabase", "convex", "realtime"], sectionHints: ["backend-platforms", "backend-stack-extensions"] },
  { id: "files", triggers: ["upload", "uploads", "file", "files", "storage", "media", "s3", "קבצים", "העלאה", "אחסון"], synonyms: ["upload", "files", "storage", "media"], sectionHints: ["files-and-media"] },
  { id: "maps", triggers: ["map", "maps", "geolocation", "location", "מפה", "מפות", "מיקום"], synonyms: ["map", "maps", "mapbox", "leaflet"], sectionHints: ["web-maps", "mob-maps"] },
  { id: "pwa", triggers: ["pwa", "offline", "serviceworker", "installable"], synonyms: ["pwa", "offline", "service worker"], sectionHints: ["pwa"] },
  { id: "notifications", triggers: ["notification", "notifications", "push", "התראות", "התראה"], synonyms: ["notifications", "push", "novu"], sectionHints: ["notification-infrastructure", "messaging"] },
  { id: "messaging", triggers: ["chat", "messaging", "message", "messages", "whatsapp", "sms", "הודעות", "צאט"], synonyms: ["chat", "messaging", "whatsapp", "sms"], sectionHints: ["messaging", "chat-and-ai-ui"] },
  { id: "seo", triggers: ["seo", "meta", "ogimage", "sitemap", "sharing"], synonyms: ["seo", "og image", "meta", "sitemap"], sectionHints: ["seo-ads-and-preview"] },
  { id: "cache-jobs", triggers: ["cache", "caching", "redis", "queue", "queues", "cron", "jobs", "background", "קאש", "תורים"], synonyms: ["cache", "redis", "queue", "cron", "jobs"], sectionHints: ["backend-infra"] },
  { id: "code-quality", triggers: ["lint", "eslint", "biome", "prettier", "format", "formatting", "linting"], synonyms: ["biome", "eslint", "lint", "format"], sectionHints: ["code-quality"] },
  { id: "performance", triggers: ["performance", "perf", "bundle", "lighthouse", "speed", "ביצועים"], synonyms: ["performance", "bundle", "lighthouse"], sectionHints: ["performance-and-bundle"] },
  { id: "dates", triggers: ["date", "dates", "time", "calendar", "תאריך", "תאריכים", "זמן", "לוח"], synonyms: ["date", "time", "calendar", "dayjs"], sectionHints: ["dates", "mob-dates"] },
  { id: "rich-text", triggers: ["editor", "wysiwyg", "richtext", "markdown", "tiptap", "עורך"], synonyms: ["editor", "rich text", "tiptap", "markdown"], sectionHints: ["web-rich-text", "mob-markdown"] },
  { id: "3d", triggers: ["3d", "webgl", "three", "threejs", "shader", "shaders", "תלת"], synonyms: ["3d", "three.js", "webgl", "shader"], sectionHints: ["da-3d", "web-shaders", "mob-graphics"] },
  { id: "icons", triggers: ["icon", "icons", "אייקון", "אייקונים"], synonyms: ["icons", "lucide", "iconify"], sectionHints: ["da-icons", "da-icon"] },
  { id: "fonts", triggers: ["font", "fonts", "typography", "פונט", "פונטים", "טיפוגרפיה"], synonyms: ["fonts", "typography", "typeface"], sectionHints: ["da-fonts", "da-font"] },
  { id: "colors", triggers: ["color", "colors", "palette", "palettes", "gradient", "צבע", "צבעים", "פלטה"], synonyms: ["colors", "palette", "gradient", "theme"], sectionHints: ["da-color", "da-themes", "da-backgrounds"] },
  { id: "design-assets", triggers: ["illustration", "illustrations", "mockup", "mockups", "avatar", "stock", "אילוסטרציה", "מוקאפ"], synonyms: ["illustrations", "mockups", "avatars", "stock"], domainHint: "design" },

  // Domain-level intents
  { id: "mobile", triggers: ["mobile", "ios", "android", "expo", "flutter", "reactnative", "native", "מובייל", "אפליקציה"], synonyms: ["react native", "expo", "flutter", "mobile"], domainHint: "mobile" },
  { id: "ai", triggers: ["ai", "llm", "agent", "agents", "chatbot", "gpt", "embedding", "סוכן", "סוכנים", "בינה"], synonyms: ["ai sdk", "agent", "llm", "openai", "anthropic"], domainHint: "ai-agents" },
  { id: "skill", triggers: ["skill", "skills", "סקיל", "סקילים"], synonyms: ["skill", "claude code", "agent skill"], domainHint: "skills" },
  { id: "mcp", triggers: ["mcp", "modelcontextprotocol"], synonyms: ["mcp", "model context protocol", "mcp server"], domainHint: "mcp" },
  { id: "getting-started", triggers: ["setup", "scaffold", "boilerplate", "starter", "init", "התקנה", "הקמה", "מתחיל"], synonyms: ["starter", "scaffold", "setup", "boilerplate"], domainHint: "getting-started" },
];

function fireConcepts(queryTokens: string[]): Concept[] {
  const qset = new Set(queryTokens);
  const joined = queryTokens.join(" ");
  return CONCEPTS.filter((c) =>
    c.triggers.some((t) => qset.has(t) || (t.length >= 4 && joined.includes(t))),
  );
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

interface WeightedToken {
  token: string;
  weight: number;
  origin: boolean; // true if from the original query, false if a synonym
}

function buildExpandedTokens(queryTokens: string[], fired: Concept[]): WeightedToken[] {
  const map = new Map<string, WeightedToken>();
  for (const t of queryTokens) map.set(t, { token: t, weight: 1, origin: true });
  for (const c of fired) {
    for (const s of c.synonyms ?? []) {
      for (const tok of tokenize(s)) {
        if (!map.has(tok)) map.set(tok, { token: tok, weight: 0.6, origin: false });
      }
    }
  }
  return [...map.values()];
}

const FIELD_WEIGHTS = [
  { key: "name", w: 6 },
  { key: "category", w: 5 },
  { key: "section", w: 4 },
  { key: "description", w: 2 },
  { key: "domain", w: 1 },
  { key: "command", w: 1 },
] as const;

function scoreItem(
  item: IndexedTool,
  expanded: WeightedToken[],
  fired: Concept[],
  normalizedQuery: string,
  opts: RouteOptions,
): { score: number; why: string[] } | null {
  const fields: Record<string, string> = {
    name: (item.tool.name || "").toLowerCase(),
    category: (item.tool.category || "").toLowerCase(),
    section: (item.sectionName || "").toLowerCase(),
    description: (item.tool.description || "").toLowerCase(),
    domain: (item.domainLabel || "").toLowerCase(),
    command: (item.tool.command || "").toLowerCase(),
  };

  let score = 0;
  const why: string[] = [];
  const matchedOriginTokens = new Set<string>();

  for (const { key, w } of FIELD_WEIGHTS) {
    const text = fields[key];
    if (!text) continue;
    let fieldHits = 0;
    for (const wt of expanded) {
      if (fieldHits >= 3) break; // diminishing returns per field
      if (text.includes(wt.token)) {
        score += w * wt.weight;
        fieldHits++;
        if (wt.origin) matchedOriginTokens.add(wt.token);
      }
    }
    if (fieldHits > 0 && (key === "name" || key === "category" || key === "section")) {
      why.push(`${key} match`);
    }
  }

  // Concept section/domain boosts.
  const conceptHits: string[] = [];
  for (const c of fired) {
    if (c.sectionHints?.some((h) => item.sectionId.includes(h))) {
      score += 9;
      conceptHits.push(c.id);
    }
    if (c.domainHint && item.domainKey === c.domainHint) {
      score += 4;
      if (!conceptHits.includes(c.id)) conceptHits.push(c.id);
    }
  }
  if (conceptHits.length) why.push(`concept: ${conceptHits.join(", ")}`);

  // Phrase bonus.
  if (normalizedQuery.length >= 4) {
    if (fields.name.includes(normalizedQuery)) {
      score += 12;
      why.push("exact name phrase");
    } else if (fields.description.includes(normalizedQuery)) {
      score += 4;
    }
  }

  if (matchedOriginTokens.size > 0) {
    why.unshift(`matched: ${[...matchedOriginTokens].join(", ")}`);
  }

  // Platform handling.
  if (opts.platform) {
    const p = item.tool.platform;
    if (p === opts.platform || p === "both" || !p) score += 2;
    else score -= 4;
  }

  if (score <= 0) return null;
  return { score, why };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function routeProject(need: string, opts: RouteOptions = {}): {
  results: RouteResult[];
  firedConcepts: string[];
  totalConsidered: number;
} {
  const queryTokens = tokenize(need);
  const fired = fireConcepts(queryTokens);
  const expanded = buildExpandedTokens(queryTokens, fired);
  const normalizedQuery = need.toLowerCase().trim();

  let pool = getIndex();
  if (opts.domain) pool = pool.filter((i) => i.domainKey === opts.domain);

  const scored: Array<{ item: IndexedTool; score: number; why: string[] }> = [];
  for (const item of pool) {
    const s = scoreItem(item, expanded, fired, normalizedQuery, opts);
    if (s) scored.push({ item, score: s.score, why: s.why });
  }
  scored.sort((a, b) => b.score - a.score);

  const limit = Math.min(Math.max(opts.limit ?? 8, 1), 50);
  const results: RouteResult[] = scored.slice(0, limit).map((s, i) => ({
    rank: i + 1,
    score: Math.round(s.score * 10) / 10,
    name: s.item.tool.name,
    description: s.item.tool.description,
    url: s.item.tool.url,
    command: s.item.tool.command,
    platform: s.item.tool.platform,
    category: s.item.tool.category,
    section: s.item.sectionName,
    sectionId: s.item.sectionId,
    domain: s.item.domainLabel,
    domainKey: s.item.domainKey,
    why: s.why,
  }));

  return { results, firedConcepts: fired.map((c) => c.id), totalConsidered: pool.length };
}

/** Plain keyword search (no concept expansion) — useful for exact lookups. */
export function searchTools(query: string, opts: RouteOptions = {}): RouteResult[] {
  return routeProject(query, opts).results;
}

// ---------------------------------------------------------------------------
// Whole-stack recommendation
// ---------------------------------------------------------------------------

interface Concern {
  label: string;
  sectionHints: string[];
}

const WEB_STACK: Concern[] = [
  { label: "Framework", sectionHints: ["frameworks-and-build", "react-web-starters"] },
  { label: "Styling", sectionHints: ["css-styling"] },
  { label: "UI Components", sectionHints: ["ui-components", "web-component-libraries"] },
  { label: "Database", sectionHints: ["databases-and-orm"] },
  { label: "Data Access / ORM", sectionHints: ["data-access-layers"] },
  { label: "Auth", sectionHints: ["auth", "full-stack-auth"] },
  { label: "API / State", sectionHints: ["api-and-state"] },
  { label: "Validation / Forms", sectionHints: ["validation-and-forms"] },
  { label: "Payments", sectionHints: ["payments"] },
  { label: "Email", sectionHints: ["email-and-newsletters"] },
  { label: "Analytics", sectionHints: ["analytics-and-monitoring"] },
  { label: "Monitoring", sectionHints: ["observability-errors"] },
  { label: "Testing", sectionHints: ["testing"] },
  { label: "Deploy", sectionHints: ["deployment-and-platforms"] },
];

const MOBILE_STACK: Concern[] = [
  { label: "UI Kit / Starter", sectionHints: ["mob-ui-kits-and-templates"] },
  { label: "Navigation", sectionHints: ["mob-navigation-and-sheets"] },
  { label: "Animation", sectionHints: ["mob-animations-effects"] },
  { label: "Lists / Layout", sectionHints: ["mob-layout-and-lists"] },
  { label: "Forms / Inputs", sectionHints: ["mob-keyboard-and-inputs", "mob-input-controls"] },
  { label: "Storage / Security", sectionHints: ["mob-storage-and-security"] },
  { label: "Backend", sectionHints: ["backend-platforms"] },
  { label: "Auth", sectionHints: ["auth", "full-stack-auth"] },
  { label: "Testing", sectionHints: ["mob-testing-and-automation"] },
  { label: "Native Frameworks", sectionHints: ["mob-general-native-frameworks"] },
];

export interface StackPick {
  concern: string;
  name?: string;
  description?: string;
  url?: string;
  command?: string;
  section?: string;
  note?: string;
}

export function recommendStack(
  need: string,
  platform: "web" | "mobile" = "web",
): { platform: string; picks: StackPick[]; firedConcepts: string[] } {
  const concerns = platform === "mobile" ? MOBILE_STACK : WEB_STACK;
  const index = getIndex();
  const queryTokens = tokenize(need);
  const fired = fireConcepts(queryTokens);

  const picks: StackPick[] = concerns.map((concern) => {
    const candidates = index.filter((i) =>
      concern.sectionHints.some((h) => i.sectionId.includes(h)),
    );
    if (candidates.length === 0) return { concern: concern.label, note: "no entries in catalog" };

    // Default pick: prefer a real library over a full starter template
    // (getting-started entries are whole-project scaffolds, not single deps).
    const nonStarter = candidates.filter((c) => c.domainKey !== "getting-started");
    let best = (nonStarter[0] ?? candidates[0]);

    // If the need biases toward something specific, let that win.
    if (queryTokens.length) {
      const ranked = candidates
        .map((item) => {
          const text = `${item.tool.name} ${item.tool.description ?? ""} ${item.tool.category ?? ""}`.toLowerCase();
          const hits = queryTokens.filter((t) => text.includes(t)).length;
          const platMatch = item.tool.platform === platform || item.tool.platform === "both";
          return { item, hits, platMatch };
        })
        .sort((a, b) => b.hits - a.hits || Number(b.platMatch) - Number(a.platMatch));
      if (ranked[0].hits > 0) best = ranked[0].item;
    }

    return {
      concern: concern.label,
      name: best.tool.name,
      description: best.tool.description,
      url: best.tool.url,
      command: best.tool.command,
      section: best.sectionName,
    };
  });

  return { platform, picks, firedConcepts: fired.map((c) => c.id) };
}

// ---------------------------------------------------------------------------
// Browse helpers
// ---------------------------------------------------------------------------

export function listDomains() {
  const cat = getCatalog();
  return Object.values(cat.domains).map((d) => ({
    key: d.key,
    label: d.label,
    sections: d.sections.length,
    tools: d.sections.reduce((a, s) => a + s.toolCount, 0),
  }));
}

export function listSections(domainKey?: string) {
  const cat = getCatalog();
  const out: Array<{ id: string; name: string; description: string; domain: string; tools: number }> = [];
  for (const d of Object.values(cat.domains)) {
    if (domainKey && d.key !== domainKey) continue;
    for (const s of d.sections) {
      out.push({ id: s.id, name: s.name, description: s.description, domain: d.key, tools: s.toolCount });
    }
  }
  return out;
}

export function getSection(idOrName: string) {
  const cat = getCatalog();
  const needle = idOrName.toLowerCase();
  for (const d of Object.values(cat.domains)) {
    for (const s of d.sections) {
      if (s.id.toLowerCase() === needle || s.name.toLowerCase() === needle) {
        return { domain: d.key, domainLabel: d.label, ...s };
      }
    }
  }
  // fuzzy fallback
  for (const d of Object.values(cat.domains)) {
    for (const s of d.sections) {
      if (s.id.toLowerCase().includes(needle) || s.name.toLowerCase().includes(needle)) {
        return { domain: d.key, domainLabel: d.label, ...s };
      }
    }
  }
  return null;
}

export function getTool(name: string) {
  const needle = name.toLowerCase();
  const exact = getIndex().find((i) => i.tool.name.toLowerCase() === needle);
  const hit = exact ?? getIndex().find((i) => i.tool.name.toLowerCase().includes(needle));
  if (!hit) return null;
  return {
    ...hit.tool,
    section: hit.sectionName,
    sectionId: hit.sectionId,
    domain: hit.domainKey,
    domainLabel: hit.domainLabel,
  };
}
