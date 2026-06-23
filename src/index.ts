#!/usr/bin/env node
// Vibe Code MCP server.
// Exposes the vibe-code-best-practices.vercel.app catalog to an MCP client
// (Claude Code) and, most importantly, routes the right tool/skill for a need.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import {
  loadCatalogSync,
  getCatalog,
  refreshCatalog,
  backgroundRefresh,
  refreshStatus,
  writeSnapshot,
} from "./catalog.js";
import {
  routeProject,
  recommendStack,
  searchTools,
  listDomains,
  listSections,
  getSection,
  getTool,
} from "./search.js";

const VERSION = "1.0.0";

function jsonContent(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

// --- CLI side-modes (not MCP) -------------------------------------------------

async function runCli(argv: string[]): Promise<boolean> {
  if (argv.includes("--refresh-snapshot")) {
    const { path, stats } = await writeSnapshot();
    console.error(`[vibe-code-mcp] snapshot written to ${path}`);
    console.error(`[vibe-code-mcp] ${stats.tools} tools across ${stats.sections} sections`);
    return true;
  }
  if (argv.includes("--selftest")) {
    loadCatalogSync();
    const cat = getCatalog();
    console.error(`[vibe-code-mcp] catalog: ${cat.stats.tools} tools / ${cat.stats.sections} sections (${cat.generatedFrom})`);
    for (const need of [
      "אני בונה אפליקציית מובייל ב-React Native וצריך אנימציות",
      "I need authentication and payments for a Next.js SaaS",
      "טבלאות נתונים עם חיפוש וסינון לאתר",
    ]) {
      const r = routeProject(need, { limit: 3 });
      console.error(`\nNEED: ${need}`);
      console.error(`  concepts: ${r.firedConcepts.join(", ") || "(none)"}`);
      for (const x of r.results) console.error(`  #${x.rank} ${x.name} — ${x.section} [${x.domainKey}] score=${x.score}`);
    }
    return true;
  }
  return false;
}

// --- MCP server ---------------------------------------------------------------

function buildServer(): McpServer {
  const server = new McpServer({ name: "vibe-code-mcp", version: VERSION });

  // 1) route_project — the headline router.
  server.registerTool(
    "route_project",
    {
      title: "Route the right tool for a need",
      description:
        "Given a free-text description of what you're building or the problem you need to solve " +
        "(Hebrew or English), returns the best-matching tools/libraries/skills from the Vibe Code " +
        "catalog (vibe-code-best-practices.vercel.app), ranked with reasons, install command and docs URL. " +
        "Use this whenever the user asks 'which tool/library should I use for X'.",
      inputSchema: {
        need: z.string().describe("What you want to build or the problem to solve. Hebrew or English."),
        platform: z.enum(["web", "mobile", "both"]).optional().describe("Filter/boost by platform."),
        domain: z
          .string()
          .optional()
          .describe("Restrict to one domain key: getting-started, modern-stack, web, mobile, design, ai-agents, skills, mcp, dev-tools, learning."),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 8)."),
      },
    },
    async ({ need, platform, domain, limit }) => {
      const r = routeProject(need, { platform, domain, limit });
      return jsonContent({
        need,
        firedConcepts: r.firedConcepts,
        considered: r.totalConsidered,
        recommendations: r.results,
        catalogSource: getCatalog().source,
      });
    },
  );

  // 2) recommend_stack — a whole coherent stack.
  server.registerTool(
    "recommend_stack",
    {
      title: "Recommend a full project stack",
      description:
        "Returns a coherent end-to-end stack (one curated pick per concern: framework, styling, " +
        "components, database, auth, payments, testing, deploy, etc.) from the Vibe Code catalog, " +
        "biased toward an optional free-text need. Pick platform web or mobile.",
      inputSchema: {
        need: z.string().optional().describe("Optional context to bias picks (e.g. 'realtime chat SaaS')."),
        platform: z.enum(["web", "mobile"]).optional().describe("Target platform (default web)."),
      },
    },
    async ({ need, platform }) => jsonContent(recommendStack(need ?? "", platform ?? "web")),
  );

  // 3) search_tools — keyword search.
  server.registerTool(
    "search_tools",
    {
      title: "Search the catalog",
      description:
        "Keyword search across all 800+ catalog entries (name, category, section, description). " +
        "Returns ranked matches with docs URL and install command.",
      inputSchema: {
        query: z.string().describe("Search terms (Hebrew or English)."),
        platform: z.enum(["web", "mobile", "both"]).optional(),
        domain: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ query, platform, domain, limit }) =>
      jsonContent({ query, results: searchTools(query, { platform, domain, limit }) }),
  );

  // 4) list_domains.
  server.registerTool(
    "list_domains",
    {
      title: "List catalog domains",
      description: "List the top-level domains (Web, Mobile, AI Agents, Skills, MCP, Design...) with section/tool counts.",
      inputSchema: {},
    },
    async () => jsonContent({ domains: listDomains() }),
  );

  // 5) list_sections.
  server.registerTool(
    "list_sections",
    {
      title: "List sections",
      description: "List all sections, optionally filtered to one domain. Use to discover section ids for route_project's domain filter or get_section.",
      inputSchema: {
        domain: z.string().optional().describe("Domain key to filter by."),
      },
    },
    async ({ domain }) => jsonContent({ sections: listSections(domain) }),
  );

  // 6) get_section.
  server.registerTool(
    "get_section",
    {
      title: "Get a section and its tools",
      description: "Return every tool inside a section, by section id or name.",
      inputSchema: {
        section: z.string().describe("Section id (e.g. 'auth') or name (e.g. 'Payments & Billing')."),
      },
    },
    async ({ section }) => {
      const s = getSection(section);
      return s ? jsonContent(s) : jsonContent({ error: `section not found: ${section}` });
    },
  );

  // 7) get_tool.
  server.registerTool(
    "get_tool",
    {
      title: "Get a single tool",
      description: "Return details for one tool by name (exact or partial), including its section and domain.",
      inputSchema: {
        name: z.string().describe("Tool name, exact or partial."),
      },
    },
    async ({ name }) => {
      const t = getTool(name);
      return t ? jsonContent(t) : jsonContent({ error: `tool not found: ${name}` });
    },
  );

  // 8) refresh_catalog.
  server.registerTool(
    "refresh_catalog",
    {
      title: "Refresh catalog from the live site",
      description: "Re-fetch the catalog from vibe-code-best-practices.vercel.app (falls back to the bundled snapshot on failure). Use if the site was recently updated.",
      inputSchema: {
        force: z.boolean().optional().describe("Force refresh even in offline mode."),
      },
    },
    async ({ force }) => jsonContent(await refreshCatalog({ force })),
  );

  // 9) catalog_status.
  server.registerTool(
    "catalog_status",
    {
      title: "Catalog status & stats",
      description: "Report catalog source, counts per domain, and last refresh status.",
      inputSchema: {},
    },
    async () => {
      const cat = getCatalog();
      return jsonContent({
        source: cat.source,
        generatedFrom: cat.generatedFrom,
        fetchedAt: cat.fetchedAt ?? "(bundled snapshot)",
        stats: cat.stats,
        refresh: refreshStatus(),
        version: VERSION,
      });
    },
  );

  // --- Resources --------------------------------------------------------------
  server.registerResource(
    "catalog",
    "vibe-code://catalog",
    { title: "Full Vibe Code catalog (JSON)", description: "The entire catalog: domains -> sections -> tools.", mimeType: "application/json" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(getCatalog()) }] }),
  );
  server.registerResource(
    "domains",
    "vibe-code://domains",
    { title: "Domains overview", description: "Top-level domains with counts.", mimeType: "application/json" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(listDomains(), null, 2) }] }),
  );
  server.registerResource(
    "stats",
    "vibe-code://stats",
    { title: "Catalog stats", description: "Tool/section counts.", mimeType: "application/json" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(getCatalog().stats, null, 2) }] }),
  );

  return server;
}

async function main() {
  if (await runCli(process.argv.slice(2))) return;

  loadCatalogSync(); // ensure a catalog is ready before serving
  backgroundRefresh(); // best-effort live update; never blocks

  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[vibe-code-mcp] v${VERSION} ready on stdio — catalog: ${getCatalog().stats.tools} tools`);
}

main().catch((err) => {
  console.error("[vibe-code-mcp] fatal:", err);
  process.exit(1);
});
