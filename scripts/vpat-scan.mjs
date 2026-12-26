#!/usr/bin/env node
/**
 * vpat-scan.mjs — the living-VPAT accessibility scan suite (P7,
 * arch-compliance-center-document-generation).
 *
 * Ratifiche utente 2026-12-26 (DECISIONS.md): the scanner is TEST CODE in the
 * existing E2E machinery — the ephemeral playwright browser, an authenticated
 * measurement actor, against the running dev fleet — NEVER a microservice,
 * never fleet infrastructure. And the coverage census is a hard truthfulness
 * mandate: the document must always declare how much surface was measured
 * and how much was not — "siamo compliant 100% su queste 3 pagine e non ne
 * hai testate 100" is the banned lie this file exists to prevent.
 *
 * What this produces (the scan JSON — input of the bedivere intake):
 *   - coverage census: the union of host filesystem routes (src/routes
 *     +page.svelte — physical truth) and module-declared routes (the
 *     /api/v1/modules discovery document — the SAME census the shell
 *     consumes, access-filtered for the measurement actor);
 *   - per-page axe results (violations/passes/incomplete counts + rule ids)
 *     measured with axe-core inside the real rendered DOM;
 *   - the WCAG 2.2 conformance derivation per success criterion, mapped
 *     through axe's own rule metadata tags (wcag<sc> — maintained by Deque,
 *     never a hand-table that drifts);
 *   - the measurement actor identity — coverage depends on what the actor
 *     can reach, so the document must say WHO measured.
 *
 * Truthfulness rules encoded here:
 *   - a page that cannot be measured is UNTESTED WITH A REASON, never dropped
 *     from the denominator;
 *   - a criterion with no machine-mappable rules is NOT EVALUATED, never
 *     implicitly conforming;
 *   - "supports" means: mapped rules passed on every tested page where they
 *     were applicable — violation anywhere wins, always.
 *
 * Usage:
 *   node scripts/vpat-scan.mjs --out <path> --base-url http://localhost:5173 \
 *     --username <measurement-actor> --password <password>
 *
 * The actor is provisioned by the harness/spec that drives this script —
 * the scanner never mints identities, it consumes the credentials it is
 * given like any measurement apparatus.
 */
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FE_ROOT = resolve(HERE, "..");

// ── args ────────────────────────────────────────────────────────────────────
const args = {};
for (let i = 2; i < process.argv.length; i += 2) {
  args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
}
const OUT = args.out;
const BASE_URL = (args["base-url"] ?? "http://localhost:5173").replace(/\/$/, "");
const USERNAME = args.username;
const PASSWORD = args.password;
// The coverage census must measure the SERVED product — in dev the FE dev
// server may run a different checkout than the one this script is committed
// in (lane topology). --routes-root points at the running tree's src/routes;
// default: the script's own repo (correct in production — one codebase).
const ROUTES_ROOT = args["routes-root"] ? resolve(args["routes-root"]) : join(FE_ROOT, "src", "routes");
if (!OUT || !USERNAME || !PASSWORD) {
  console.error("usage: node scripts/vpat-scan.mjs --out <path> --base-url <url> --username <u> --password <p>");
  process.exit(2);
}

const log = (msg) => console.error(`[vpat-scan] ${msg}`);
const NAV_TIMEOUT_MS = 45000;
const SETTLE_MS = 2500;

// ── coverage derivation: host filesystem routes ─────────────────────────────
function walkPages(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkPages(full, out);
    else if (entry === "+page.svelte") out.push(full);
  }
  return out;
}

function routeOf(pageFile) {
  const rel = pageFile.slice(ROUTES_ROOT.length).replace(/\\/g, "/");
  const segments = rel
    .replace(/\/\+page\.svelte$/, "")
    .split("/")
    .filter((s) => s.length > 0 && !s.startsWith("("));
  return "/" + segments.join("/");
}

function classifyRoute(route) {
  if (route.includes("[...")) return "wildcard";
  if (route.includes("[")) return "parameterized";
  return "static";
}

function deriveHostRoutes() {
  const files = walkPages(ROUTES_ROOT);
  return files.map((file) => {
    const route = routeOf(file);
    return { route: route === "/" ? "/" : route.replace(/\/$/, "") || "/", source: "host", kind: classifyRoute(route) };
  });
}

// ── coverage derivation: module-declared routes (the platform route census) ─
async function deriveModuleRoutes(token) {
  const res = await fetch(`${BASE_URL}/api/v1/modules?lang=it`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`modules census failed: ${res.status}`);
  const { modules } = await res.json();
  const rows = [];
  const harvestNav = (nodes, mod) => {
    for (const node of nodes ?? []) {
      if (node.href) rows.push({ route: node.href, source: `module:${mod}`, kind: classifyRoute(node.href) });
      if (node.children) harvestNav(node.children, mod);
      if (node.items) harvestNav(node.items, mod);
    }
  };
  for (const mod of modules ?? []) {
    for (const r of mod.routes ?? []) {
      if (r.route) rows.push({ route: r.route, source: `module:${mod.id}`, kind: classifyRoute(r.route) });
    }
    harvestNav(mod.nav, mod.id);
  }
  return rows;
}

// ── login through the REAL UI (the scan measures the product a user sees) ──
async function uiLogin(page) {
  await page.goto(`${BASE_URL}/login`, { timeout: NAV_TIMEOUT_MS });
  await page.getByTestId("login-username-input").waitFor({ state: "visible", timeout: NAV_TIMEOUT_MS });
  await page.getByTestId("login-username-input").fill(USERNAME);
  await page.getByTestId("login-password-input").fill(PASSWORD);
  await page.getByTestId("login-submit-button").click();
  // Authenticated when the app shell replaces the login form — the username
  // input disappearing is the truthful marker, never a fixed sleep.
  await page.getByTestId("login-username-input").waitFor({ state: "detached", timeout: NAV_TIMEOUT_MS });
  await page.waitForTimeout(SETTLE_MS);
}

// API login for the census fetch — the session contract is a cookie-carried
// JWT (the login response emits TWO access_token cookies: first a clearing
// one — empty value, Expires 1970 — then the real JWT; later wins, never the
// first match). Same extraction contract as the spec harness loginActor.
async function apiLogin() {
  const res = await fetch(`${BASE_URL}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`api login failed: ${res.status}`);
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const accessValues = cookies
    .filter((c) => c.startsWith("access_token="))
    .map((c) => c.slice("access_token=".length).split(";")[0])
    .filter((v) => v.length > 0);
  if (accessValues.length === 0) throw new Error("login succeeded but no non-empty access_token cookie — contract drift");
  return accessValues[accessValues.length - 1];
}

// ── wcag sc parsing from axe rule tags (wcag111 → 1.1.1, wcag2411 → 2.4.11) ─
function scOfTag(tag) {
  const m = /^wcag(\d)(\d)(\d{1,2})$/.exec(tag);
  if (!m) return null;
  return `${m[1]}.${m[2]}.${m[3]}`;
}

async function main() {
  const started = new Date();
  log(`scan start — base ${BASE_URL}, actor ${USERNAME}`);

  // 1. coverage census — host filesystem truth + module discovery document.
  const hostRows = deriveHostRoutes();
  const token = await apiLogin();
  const moduleRows = await deriveModuleRoutes(token).catch((error) => {
    log(`modules census failed (${error.message}) — module routes declared untested`);
    return [];
  });
  const censusMap = new Map();
  for (const row of [...hostRows, ...moduleRows]) {
    const key = row.route.replace(/\/+$/, "") || "/";
    if (!censusMap.has(key)) censusMap.set(key, row);
  }
  log(`coverage census: ${hostRows.length} host routes, ${moduleRows.length} module rows, ${censusMap.size} deduplicated`);

  // 2. browser — the ephemeral playwright chromium, real product rendering.
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const axeSource = readFileSync(join(FE_ROOT, "node_modules", "axe-core", "axe.min.js"), "utf8");

  // 3. UI login once — the scan measures authenticated pages, never fifteen
  //    photographs of the login wall (the exact lie of the legacy audit).
  const loginPage = await context.newPage();
  await uiLogin(loginPage);
  log("ui login done — measurement session live");

  // 4. walk — serial by design: one page at a time, honest timing, no
  //    worker-race nondeterminism in a compliance measurement.
  const pages = [];
  const harvested = new Set();
  const ruleMetadata = {};
  const queue = [...censusMap.values()].filter((r) => r.kind === "static");
  const deferred = [...censusMap.values()].filter((r) => r.kind !== "static");

  const scanOne = async (row, resolvedRoute) => {
    const target = resolvedRoute ?? row.route;
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}${target}`, { timeout: NAV_TIMEOUT_MS, waitUntil: "domcontentloaded" });
      await page.waitForTimeout(SETTLE_MS);
      // harvest same-host links — parameterized instances resolve from what
      // the product itself links, zero hardcoded entity knowledge.
      const hrefs = await page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href")).filter(Boolean)).catch(() => []);
      for (const href of hrefs) {
        if (typeof href === "string" && href.startsWith("/") && !href.startsWith("//")) harvested.add(href.split(/[?#]/)[0]);
      }
      await page.evaluate(axeSource);
      const results = await page.evaluate(async () => {
        // eslint-disable-next-line no-undef
        return await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
          resultTypes: ["violations", "incomplete"],
        });
      });
      const ruleMeta = await page.evaluate(async () => {
        // eslint-disable-next-line no-undef
        return axe.getRules().map((r) => ({ id: r.ruleId ?? r.id, tags: r.tags ?? [] }));
      });
      const violations = results.violations ?? [];
      const incomplete = results.incomplete ?? [];
      const passRules = (results.passes ?? []).map((p) => p.id);
      const metaById = new Map(ruleMeta.map((r) => [r.id, r.tags]));
      // rule metadata is a property of the axe engine version, identical on
      // every page — collect the union once and hoist it to scan-level
      // rule_metadata (never repeat it per page: on a wide census the copy
      // cost dwarfs the measurement itself — the oversize lesson of
      // 2026-12-26: 694KB scan, ~80% duplicated rule tags).
      for (const v of [...violations, ...incomplete, ...(results.passes ?? [])]) {
        if (v.id && !ruleMetadata[v.id]) ruleMetadata[v.id] = metaById.get(v.id) ?? v.tags ?? [];
      }
      pages.push({
        route: row.route,
        resolved_as: target !== row.route ? target : undefined,
        source: row.source,
        status: "tested",
        violations: violations.reduce((n, v) => n + (v.nodes?.length ?? 1), 0),
        violation_rules: [...new Set(violations.map((v) => v.id))],
        violation_details: violations.map((v) => ({
          rule: v.id,
          impact: v.impact ?? null,
          nodes: v.nodes?.length ?? 0,
          summary: (v.help ?? "").slice(0, 160),
        })),
        passes: passRules.length,
        passing_rules: passRules,
        incomplete: incomplete.reduce((n, v) => n + (v.nodes?.length ?? 1), 0),
        incomplete_rules: [...new Set(incomplete.map((v) => v.id))],
      });
      log(`tested ${target}: ${violations.length} violation rules`);
    } catch (error) {
      pages.push({
        route: row.route,
        source: row.source,
        status: "untested",
        untested_reason: `measurement failed: ${(error?.message ?? String(error)).slice(0, 200)}`,
      });
      log(`untested ${target}: ${(error?.message ?? "").slice(0, 100)}`);
    } finally {
      await page.close().catch(() => {});
    }
  };

  for (const row of queue) {
    // the login page measures pre-auth by nature — the session being
    // authenticated does not change what it renders when visited directly.
    await scanOne(row);
  }

  // 5. parameterized/wildcard resolution — three honest mechanisms in order:
  //    (a) a harvested href matching the pattern shape instantiates the route
  //        (the product's own links — zero hardcoded knowledge);
  //    (b) entity-list probe: detail pages under /…/<collection>/[param] bind
  //        an entity whose list API exposes real instances — candidates are
  //        derived from the collection segment, first 200 wins;
  //    (c) UNTESTED WITH REASON — never dropped from the denominator.
  const singularOf = (s) => (s.endsWith("ies") ? s.slice(0, -3) + "y" : s.endsWith("s") ? s.slice(0, -1) : s);
  const probeEntityInstance = async (row) => {
    const segments = row.route.split("/").filter(Boolean);
    const paramIdx = segments.findIndex((s) => s.startsWith("["));
    if (paramIdx < 1) return null;
    const collection = segments[paramIdx - 1];
    const param = segments[paramIdx].replace(/[[\]]/g, "");
    const candidates = [collection, singularOf(collection), `${singularOf(collection)}_profile`, "service_registry"];
    for (const entity of candidates) {
      try {
        const res = await fetch(`${BASE_URL}/api/v1/entities/${entity}/list?page_size=1`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) continue;
        const body = await res.json();
        const rowsList = body.rows ?? body.items ?? body.data ?? body.list ?? [];
        const first = rowsList[0];
        const value = first?.[param] ?? first?.uuid ?? first?.code;
        if (typeof value === "string" && value.length > 0) {
          return row.route.replace(/\[[^\]]+\]/, value);
        }
      } catch { /* candidate failed — try the next */ }
    }
    return null;
  };

  for (const row of deferred) {
    const pattern = row.route.replace(/\[\.{3}[^\]]+\]/g, ".+").replace(/\[[^\]]+\]/g, "[^/]+");
    const rx = new RegExp(`^${pattern}$`);
    let instance = [...harvested].find((href) => rx.test(href) && href !== row.route);
    if (!instance && row.kind === "parameterized") {
      instance = await probeEntityInstance(row).catch(() => null);
      if (instance) log(`resolved ${row.route} → ${instance} via entity probe`);
    }
    if (!instance && row.kind === "wildcard") {
      // wildcard root as the representative instance — /docs/[...path] measures
      // /docs; never the catch-all root itself (it renders the mount fallback).
      const prefix = row.route.split("/[")[0];
      if (prefix.length > 1) instance = prefix;
    }
    if (instance) {
      await scanOne(row, instance);
    } else {
      pages.push({
        route: row.route,
        source: row.source,
        status: "untested",
        untested_reason:
          row.kind === "wildcard"
            ? "wildcard route — no concrete instance harvested and no usable prefix root"
            : "parameterized route — no instance link harvested, entity probe found no rows",
      });
    }
  }

  await browser.close();

  // 6. conformance derivation — WCAG 2.2 census × measured rule evidence.
  //    The mapping comes from axe's own rule tags: maintained by Deque,
  //    never a hand-table that drifts out of truth.
  const wcagTable = JSON.parse(readFileSync(join(HERE, "wcag-22-sc-table.json"), "utf8"));
  const testedPages = pages.filter((p) => p.status === "tested");
  const ruleToScs = {};
  for (const [rule, tags] of Object.entries(ruleMetadata)) {
    if (!ruleToScs[rule]) ruleToScs[rule] = new Set();
    for (const tag of tags) {
      const sc = scOfTag(tag);
      if (sc) ruleToScs[rule].add(sc);
    }
  }
  const conformance = {};
  for (const sc of wcagTable.criteria) {
    // machine evidence: every rule axe maps to this criterion
    const mappedRules = Object.entries(ruleToScs)
      .filter(([, scs]) => scs.has(sc.num))
      .map(([rule]) => rule);
    if (mappedRules.length === 0) {
      conformance[sc.num] = {
        level: sc.level,
        title: sc.title,
        status: "not_evaluated",
        machine_rules: [],
        remarks: "No automated rule maps to this criterion — manual evaluation required",
      };
      continue;
    }
    const violating = new Set();
    const passing = new Set();
    for (const p of testedPages) {
      for (const rule of mappedRules) {
        if (p.violation_rules?.includes(rule)) violating.add(rule);
        else if (p.passing_rules?.includes(rule)) passing.add(rule);
      }
    }
    let status;
    if (violating.size > 0) status = "partially_supports";
    else if (passing.size > 0) status = "supports";
    else status = "not_evaluated";
    conformance[sc.num] = {
      level: sc.level,
      title: sc.title,
      status,
      machine_rules: mappedRules,
      violating_rules: [...violating],
      remarks:
        status === "partially_supports"
          ? `Violations measured in: ${[...violating].join(", ")}`
          : status === "supports"
            ? `Machine rules passed on every tested page where applicable: ${mappedRules.join(", ")}`
            : "Mapped rules never applicable on tested pages — manual evaluation required",
    };
  }

  const scan = {
    scan_version: 1,
    scanner: { engine: "axe-core", axe_version: JSON.parse(readFileSync(join(FE_ROOT, "node_modules", "axe-core", "package.json"), "utf8")).version, runner: "playwright-chromium" },
    measured_at: started.toISOString(),
    base_url: BASE_URL,
    actor: { username: USERNAME, profile: "admin-level measurement actor — coverage is actor-dependent by construction and this document declares who measured" },
    standards: ["WCAG 2.2 A", "WCAG 2.2 AA"],
    coverage: {
      total_pages: pages.length,
      tested_pages: testedPages.length,
      untested_pages: pages.length - testedPages.length,
      host_routes: hostRows.length,
      module_rows: moduleRows.length,
      pages,
    },
    conformance,
    rule_metadata: ruleMetadata,
    duration_ms: Date.now() - started.getTime(),
  };

  writeFileSync(OUT, JSON.stringify(scan, null, 2));
  log(`scan written to ${OUT} — ${scan.coverage.tested_pages}/${scan.coverage.total_pages} pages tested, ${scan.duration_ms}ms`);
}

main().catch((error) => {
  console.error(`[vpat-scan] FATAL: ${error?.message ?? error}`);
  process.exit(1);
});
