import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CheckOutput, lintCheck, wrapCheck } from "./check.ts";
import { applyDiff, type PatchResult } from "./patch.ts";
import { builtVersion, ensureWordPress, normalizeVersion } from "./wordpress.ts";

export const PHP_VERSIONS = ["7.4", "8.0", "8.1", "8.2", "8.3", "8.4"];

export interface CheckRequest {
    check: string;
    diff: string;
    wp?: string;
    php?: string;
    multisite?: boolean;
}

export interface SiteRun {
    output?: CheckOutput;
    // Set when the site never got to run the check.
    error?: string;
    log?: string;
    durationMs: number;
}

export interface ComparisonResult {
    wp: string;
    php: string;
    multisite: boolean;
    patch: PatchResult;
    before: SiteRun;
    after?: SiteRun;
    problem?: string;
}

export interface RunOptions {
    timeoutMs?: number;
    log?: (message: string) => void;
}

const require = createRequire(import.meta.url);
const CLI = join(dirname(require.resolve("@wp-playground/cli/package.json")), "wp-playground.js");
const SITE_URL = "http://127.0.0.1:9400";

// Turns the fresh single site into a subdirectory network with WordPress's own installer
// functions. Playground's enableMultisite step downloads wp-cli, which needs the network.
const MULTISITE_SETUP = `<?php
define( 'WP_INSTALLING_NETWORK', true );
require '/wordpress/wp-load.php';
require_once ABSPATH . 'wp-admin/includes/upgrade.php';
require_once ABSPATH . 'wp-admin/includes/network.php';
foreach ( $wpdb->tables( 'ms_global' ) as $table => $prefixed ) {
    $wpdb->$table = $prefixed;
}
install_network();
$result = populate_network( 1, '127.0.0.1:9400', 'admin@example.com', 'Test Network', '/', false );
if ( is_wp_error( $result ) ) {
    throw new Exception( 'Multisite setup failed: ' . $result->get_error_message() );
}`;

export function siteBlueprint(check: string, multisite: boolean): Record<string, unknown> {
    const steps: Array<Record<string, unknown>> = [];
    if (multisite) {
        steps.push({ step: "runPHP", code: MULTISITE_SETUP });
        steps.push({
            step: "defineWpConfigConsts",
            consts: {
                WP_ALLOW_MULTISITE: true,
                MULTISITE: true,
                SUBDOMAIN_INSTALL: false,
                DOMAIN_CURRENT_SITE: "127.0.0.1:9400",
                PATH_CURRENT_SITE: "/",
                SITE_ID_CURRENT_SITE: 1,
                BLOG_ID_CURRENT_SITE: 1,
            },
        });
    }
    steps.push({ step: "runPHP", code: wrapCheck(check) });
    return { steps };
}

export function validateRequest(request: CheckRequest): string[] {
    const problems: string[] = [];
    if (typeof request.check !== "string" || !request.check.trim()) problems.push("The check is empty.");
    else {
        const lint = lintCheck(request.check);
        if (lint) problems.push(lint);
    }
    if (!request.diff?.trim()) problems.push("The diff is empty.");
    const php = request.php ?? "8.3";
    if (!PHP_VERSIONS.includes(php)) problems.push(`PHP must be one of ${PHP_VERSIONS.join(", ")}, got ${php}.`);
    return problems;
}

// Runs the same check on WordPress without the patch and with it.
export async function compare(request: CheckRequest, options: RunOptions = {}): Promise<ComparisonResult> {
    const wp = normalizeVersion(request.wp ?? "trunk");
    const php = request.php ?? "8.3";
    const multisite = Boolean(request.multisite);
    const empty: PatchResult = { ok: false, files: [] };

    const problems = validateRequest(request);
    if (problems.length) {
        return { wp, php, multisite, patch: empty, before: { durationMs: 0 }, problem: problems.join("\n") };
    }

    const pristine = await ensureWordPress(wp, options.log);
    const version = builtVersion(pristine);
    sweepLeftovers();
    const work = mkdtempSync(join(tmpdir(), "trac-tester-"));
    try {
        const beforeSite = join(work, "before");
        const afterSite = join(work, "after");
        cpSync(pristine, beforeSite, { recursive: true });
        cpSync(pristine, afterSite, { recursive: true });

        const patch = applyDiff(request.diff, afterSite);
        if (!patch.ok) {
            return { wp: version, php, multisite, patch, before: { durationMs: 0 }, problem: "The patch doesn't apply to this WordPress build." };
        }

        options.log?.(`Running the check on WordPress ${version} without the patch`);
        const before = await runSite(beforeSite, join(work, "before-run"), request.check, php, multisite, options);
        options.log?.(`Running the check on WordPress ${version} with the patch`);
        const after = await runSite(afterSite, join(work, "after-run"), request.check, php, multisite, options);
        return { wp: version, php, multisite, patch, before, after };
    } finally {
        cleanUp(work);
    }
}

async function runSite(site: string, work: string, check: string, php: string, multisite: boolean, options: RunOptions): Promise<SiteRun> {
    const started = Date.now();
    const outDir = join(work, "out");
    mkdirSync(outDir, { recursive: true });
    const blueprintFile = join(work, "blueprint.json");
    writeFileSync(blueprintFile, JSON.stringify(siteBlueprint(check, multisite), null, 2));
    const args = [
        CLI,
        "run-blueprint",
        `--blueprint=${blueprintFile}`,
        `--php=${php}`,
        `--site-url=${SITE_URL}`,
        "--verbosity=normal",
        "--mount-dir",
        outDir,
        "/out",
        "--mount-dir-before-install",
        site,
        "/wordpress",
        "--wordpress-install-mode=install-from-existing-files",
    ];
    const timeoutMs = options.timeoutMs ?? 240_000;
    const { code, log, timedOut } = await runCli(args, work, timeoutMs);
    const resultFile = join(outDir, "result.json");
    if (existsSync(resultFile)) {
        return { output: JSON.parse(readFileSync(resultFile, "utf8")) as CheckOutput, durationMs: Date.now() - started };
    }
    return {
        error: timedOut
            ? `Playground did not finish within ${Math.round(timeoutMs / 1000)} seconds.`
            : `Playground exited with code ${code} before the check wrote a result. The PHP probably has a syntax error, or a setup step failed.`,
        log: tail(log, 30),
        durationMs: Date.now() - started,
    };
}

function runCli(args: string[], cwd: string, timeoutMs: number): Promise<{ code: number | null; log: string; timedOut: boolean }> {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
        let log = "";
        let timedOut = false;
        const collect = (chunk: Buffer) => {
            log += chunk.toString();
            if (log.length > 200_000) log = log.slice(-100_000);
        };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
        }, timeoutMs);
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code, log, timedOut });
        });
    });
}

// Windows can hold files for a moment after Playground exits (often antivirus scanning
// the fresh WordPress copy), so cleanup retries and never fails a run.
function cleanUp(dir: string): void {
    try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
        // Left for the next run's sweep.
    }
}

function sweepLeftovers(): void {
    const cutoff = Date.now() - 5 * 60_000;
    for (const name of readdirSync(tmpdir())) {
        if (!name.startsWith("trac-tester-")) continue;
        const dir = join(tmpdir(), name);
        try {
            if (statSync(dir).mtimeMs < cutoff) cleanUp(dir);
        } catch {
            // Already gone.
        }
    }
}

function tail(text: string, lines: number): string {
    return text
        .split("\n")
        .filter((line) => line.trim() && !line.includes("default worker count"))
        .slice(-lines)
        .join("\n");
}
