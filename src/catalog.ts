// Catalog loader: serves a bundled offline snapshot instantly, and refreshes
// from the live site (with on-disk caching) when possible.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { Catalog, IndexedTool } from "./types.js";
import { fetchLiveCatalog } from "./parser.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
// dist/catalog.js -> ../data/catalog.snapshot.json  (also works from src/ in ts-node)
const SNAPSHOT_PATH = join(__dirname, "..", "data", "catalog.snapshot.json");
const CACHE_DIR = join(tmpdir(), "vibe-code-mcp");
const CACHE_PATH = join(CACHE_DIR, "catalog.cache.json");

const DEFAULT_TTL_MS = Number(process.env.VIBE_CODE_CACHE_TTL_MS ?? 12 * 60 * 60 * 1000);
const OFFLINE = process.env.VIBE_CODE_OFFLINE === "1";

let current: Catalog | null = null;
let indexed: IndexedTool[] | null = null;
let lastRefreshOk: string | null = null;
let lastRefreshError: string | null = null;

function readJson<T>(path: string): T | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Flatten the catalog into a ranked-search-friendly list. */
function buildIndex(cat: Catalog): IndexedTool[] {
  const out: IndexedTool[] = [];
  for (const domain of Object.values(cat.domains)) {
    for (const section of domain.sections) {
      for (const tool of section.tools) {
        out.push({
          tool,
          sectionId: section.id,
          sectionName: section.name,
          sectionDescription: section.description,
          domainKey: domain.key,
          domainLabel: domain.label,
        });
      }
    }
  }
  return out;
}

function setCatalog(cat: Catalog): Catalog {
  current = cat;
  indexed = null; // rebuilt lazily
  return cat;
}

/** Load the best catalog available synchronously (disk cache if fresh, else snapshot). */
export function loadCatalogSync(): Catalog {
  if (current) return current;

  const cached = readJson<Catalog>(CACHE_PATH);
  if (cached?.fetchedAt) {
    const age = Date.now() - Date.parse(cached.fetchedAt);
    if (age >= 0 && age < DEFAULT_TTL_MS && (cached.stats?.tools ?? 0) > 50) {
      return setCatalog(cached);
    }
  }

  const snapshot = readJson<Catalog>(SNAPSHOT_PATH);
  if (snapshot) return setCatalog(snapshot);

  if (cached) return setCatalog(cached); // stale cache beats nothing
  throw new Error(
    `No catalog available. Missing snapshot at ${SNAPSHOT_PATH}. Run \`npm run refresh-snapshot\`.`,
  );
}

export function getCatalog(): Catalog {
  return current ?? loadCatalogSync();
}

export function getIndex(): IndexedTool[] {
  if (!indexed) indexed = buildIndex(getCatalog());
  return indexed;
}

/** Fetch a fresh catalog from the live site and cache it. Falls back gracefully. */
export async function refreshCatalog(opts: { force?: boolean } = {}): Promise<{
  ok: boolean;
  source: string;
  stats: Catalog["stats"];
  error?: string;
}> {
  if (OFFLINE && !opts.force) {
    const cat = getCatalog();
    return { ok: false, source: "offline-mode", stats: cat.stats, error: "VIBE_CODE_OFFLINE=1" };
  }
  try {
    const live = await fetchLiveCatalog();
    setCatalog(live);
    lastRefreshOk = live.fetchedAt ?? new Date().toISOString();
    lastRefreshError = null;
    try {
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(CACHE_PATH, JSON.stringify(live), "utf8");
    } catch {
      /* cache write is best-effort */
    }
    return { ok: true, source: live.generatedFrom, stats: live.stats };
  } catch (err) {
    lastRefreshError = err instanceof Error ? err.message : String(err);
    const cat = getCatalog(); // keep serving snapshot/cache
    return { ok: false, source: cat.generatedFrom, stats: cat.stats, error: lastRefreshError };
  }
}

/** Best-effort background refresh on startup; never blocks or throws. */
export function backgroundRefresh(): void {
  if (OFFLINE) return;
  refreshCatalog().catch(() => {});
}

export function refreshStatus() {
  return { lastRefreshOk, lastRefreshError, offline: OFFLINE, ttlMs: DEFAULT_TTL_MS };
}

/** Regenerate the bundled snapshot file from the live site (used by the CLI flag). */
export async function writeSnapshot(): Promise<{ path: string; stats: Catalog["stats"] }> {
  const live = await fetchLiveCatalog();
  await writeFile(SNAPSHOT_PATH, JSON.stringify(live, null, 1), "utf8");
  return { path: SNAPSHOT_PATH, stats: live.stats };
}

export async function loadCatalog(): Promise<Catalog> {
  return loadCatalogSync();
}
