import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";

// WordPress builds are cached locally, unpacked, so runs don't depend on wordpress.org.
// They come from the official build mirror on GitHub (github.com/WordPress/WordPress):
// a tag for every release, and the master branch for trunk, which is what patches
// on Trac are written against.

const VERSION_PATTERN = /^\d+\.\d+(\.\d+)?$/;
const TRUNK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function cacheDir(): string {
    return process.env.TRAC_TESTER_CACHE ?? join(homedir(), ".cache", "trac-tester");
}

// WordPress tags x.y.0 releases as "x.y".
export function normalizeVersion(version: string): string {
    const clean = version.trim().toLowerCase();
    if (clean === "trunk" || clean === "nightly" || clean === "master") return "trunk";
    return clean.replace(/^(\d+\.\d+)\.0$/, "$1");
}

export function isValidVersion(version: string): boolean {
    return version === "trunk" || VERSION_PATTERN.test(version);
}

export function wordpressDir(version: string): string {
    version = normalizeVersion(version);
    if (!isValidVersion(version)) throw new Error(`Not a WordPress version: ${version}. Use "trunk" or a release such as 7.0.1.`);
    return join(cacheDir(), "wordpress", version);
}

function isCached(version: string): boolean {
    const versionFile = join(wordpressDir(version), "wp-includes", "version.php");
    if (!existsSync(versionFile)) return false;
    // Trunk moves every day; refresh it once it is a day old.
    return version !== "trunk" || Date.now() - statSync(versionFile).mtimeMs < TRUNK_MAX_AGE_MS;
}

// The version string inside a cached build, such as "7.3-alpha-61473" for trunk.
export function builtVersion(dir: string): string {
    const versionFile = readFileSync(join(dir, "wp-includes", "version.php"), "utf8");
    return /\$wp_version = '([^']+)'/.exec(versionFile)?.[1] ?? "unknown";
}

export async function ensureWordPress(version: string, log: (message: string) => void = () => {}, refresh = false): Promise<string> {
    version = normalizeVersion(version);
    const dir = wordpressDir(version);
    if (!refresh && isCached(version)) return dir;

    const ref = version === "trunk" ? "heads/master" : `tags/${version}`;
    const url = `https://github.com/WordPress/WordPress/archive/refs/${ref}.zip`;
    log(`Downloading WordPress ${version} from ${url}`);
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(
            response.status === 404
                ? `There is no WordPress ${version} release. Use "trunk" or a release such as 7.0.1.`
                : `Could not download WordPress ${version} (HTTP ${response.status}).`,
        );
    }
    const zip = new Uint8Array(await response.arrayBuffer());

    log(`Unpacking WordPress ${version}`);
    const files = unzipSync(zip);
    const staging = `${dir}.partial`;
    rmSync(staging, { recursive: true, force: true });
    for (const [name, data] of Object.entries(files)) {
        // GitHub archives put everything under one top-level folder.
        const relative = name.split("/").slice(1).join("/");
        if (!relative || name.endsWith("/")) continue;
        const target = join(staging, relative);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, data);
    }

    const found = builtVersion(staging);
    if (version !== "trunk" && found !== version) {
        rmSync(staging, { recursive: true, force: true });
        throw new Error(`There is no final WordPress ${version} release (the tag contains ${found}).`);
    }
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dirname(dir), { recursive: true });
    renameSync(staging, dir);
    return dir;
}
