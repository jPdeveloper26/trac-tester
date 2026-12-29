// Reads a ticket from WordPress core Trac and the pull request linked to it.
// Both are public: Trac's CSV and RSS exports, and GitHub's .diff URL for a PR.

export const TRAC = "https://core.trac.wordpress.org";

export interface Ticket {
    id: number;
    summary: string;
    description: string;
    component: string;
    keywords: string;
    status: string;
    // wordpress-develop pull requests linked from the ticket, oldest first.
    pullRequests: number[];
}

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

// A CSV reader for Trac's export: quoted fields may contain commas, quotes and newlines.
export function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i++;
                } else quoted = false;
            } else field += char;
        } else if (char === '"') quoted = true;
        else if (char === ",") {
            row.push(field);
            field = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[i + 1] === "\n") i++;
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
        } else field += char;
    }
    if (field || row.length) {
        row.push(field);
        rows.push(row);
    }
    return rows.filter((r) => r.some((value) => value !== ""));
}

export function pullRequestsIn(text: string): number[] {
    const found: number[] = [];
    for (const match of text.matchAll(/WordPress\/wordpress-develop\/pull\/(\d+)/gi)) {
        const number = Number(match[1]);
        if (!found.includes(number)) found.push(number);
    }
    return found;
}

export function parseTicket(id: number, csv: string, rss: string): Ticket {
    const [header, values] = parseCsv(csv);
    if (!header || !values) throw new Error(`Trac returned no data for ticket #${id}.`);
    const field = (name: string) => values[header.indexOf(name)] ?? "";
    return {
        id,
        summary: field("summary"),
        description: field("description").replace(/\r\n/g, "\n"),
        component: field("component"),
        keywords: field("keywords"),
        status: field("status"),
        pullRequests: pullRequestsIn(rss),
    };
}

export async function fetchTicket(id: number, doFetch: Fetch = fetch): Promise<Ticket> {
    const get = async (url: string) => {
        const response = await doFetch(url);
        if (response.status === 404) throw new Error(`There is no ticket #${id} on core Trac.`);
        if (!response.ok) throw new Error(`Trac returned HTTP ${response.status} for ${url}.`);
        return response.text();
    };
    const [csv, rss] = await Promise.all([get(`${TRAC}/ticket/${id}?format=csv`), get(`${TRAC}/ticket/${id}?format=rss`)]);
    return parseTicket(id, csv, rss);
}

export async function fetchPullRequestDiff(pr: number, doFetch: Fetch = fetch): Promise<string> {
    const url = `https://github.com/WordPress/wordpress-develop/pull/${pr}.diff`;
    const response = await doFetch(url);
    if (response.status === 404) throw new Error(`There is no pull request #${pr} on WordPress/wordpress-develop.`);
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${url}.`);
    const diff = await response.text();
    if (!/^diff --git /m.test(diff)) throw new Error(`${url} did not return a diff.`);
    return diff;
}
