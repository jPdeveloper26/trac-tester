import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchPullRequestDiff, fetchTicket, parseCsv, parseTicket, pullRequestsIn } from "../src/trac.ts";

const CSV = 'id,summary,reporter,owner,description,type,status,priority,milestone,component,version,severity,resolution,keywords,cc,focuses\r\n' +
    '67245,"Posts, Post Types: Automatic excerpts drop text",alkesh7,,"Line one, with a comma.\r\n\r\nA ""quoted"" word.",defect (bug),new,normal,Awaiting Review,"Posts, Post Types",,normal,,has-patch has-unit-tests,,\r\n';

test("reads Trac's CSV export, with commas, quotes and newlines in fields", () => {
    const rows = parseCsv(CSV);
    assert.equal(rows.length, 2);
    assert.equal(rows[1]?.[1], "Posts, Post Types: Automatic excerpts drop text");
    assert.equal(rows[1]?.[4], 'Line one, with a comma.\r\n\r\nA "quoted" word.');
});

test("finds linked pull requests in the ticket feed, oldest first and once each", () => {
    const rss = "mentioned in PR https://github.com/WordPress/wordpress-develop/pull/956 ... later https://github.com/WordPress/wordpress-develop/pull/1200 and again /WordPress/wordpress-develop/pull/956";
    assert.deepEqual(pullRequestsIn(rss), [956, 1200]);
});

test("builds a ticket from the CSV and the feed", () => {
    const ticket = parseTicket(67245, CSV, "WordPress/wordpress-develop/pull/17168");
    assert.equal(ticket.summary, "Posts, Post Types: Automatic excerpts drop text");
    assert.equal(ticket.component, "Posts, Post Types");
    assert.equal(ticket.description, 'Line one, with a comma.\n\nA "quoted" word.');
    assert.deepEqual(ticket.pullRequests, [17168]);
});

test("reports a missing ticket and a missing PR clearly", async () => {
    const notFound = async () => ({ ok: false, status: 404, text: async () => "" });
    await assert.rejects(fetchTicket(1, notFound), /no ticket #1/);
    await assert.rejects(fetchPullRequestDiff(5, notFound), /no pull request #5/);
});

test("rejects a PR page that isn't a diff", async () => {
    const html = async () => ({ ok: true, status: 200, text: async () => "<html>sign in</html>" });
    await assert.rejects(fetchPullRequestDiff(5, html), /did not return a diff/);
});
