# trac-tester

[![Tests](https://github.com/jPdeveloper26/trac-tester/actions/workflows/tests.yml/badge.svg)](https://github.com/jPdeveloper26/trac-tester/actions/workflows/tests.yml)

Tests a WordPress core patch from a Trac ticket in [WordPress Playground](https://wordpress.org/playground/), on WordPress without the patch and with it, and drafts the test report for the ticket.

Testing a patch by hand means setting up a site, reproducing the bug, applying the PR, running the same steps again and writing it all up in Trac's format. trac-tester does the setup and the write-up. You (or a model) write a short check, and every value in the report comes from what that check recorded on the two sites.

```
$ npx trac-tester 67278 --check export-check.php
Reading ticket #67278 from core Trac
Downloading PR #17243
Running the check on WordPress 7.3-alpha-66158 without the patch
Running the check on WordPress 7.3-alpha-66158 with the patch
Patch:
  applied src/wp-admin/includes/export.php
  skipped tests/phpunit/tests/admin/exportWp.php (test file)
- Export is well-formed XML
    without patch: EntityRef: expecting ';'
    with patch:    true
- comment_author_url with a raw &
    without patch: https://example.com/?a=1&b=2
    with patch:    <![CDATA[https://example.com/?a=1&b=2]]>

Report draft: reports/67278/report.txt
```

Nothing is posted anywhere. You read the draft, add your conclusions, and post it yourself.

## Why I built it

I'm a WordPress support developer. In December 2026 I started testing core patches on Trac, and found that the useful part of a test report is not "works for me". It's the case the patch misses. Of the first nine patches I tested, three had one: a Site Health fix that covered only one of two shared-hosting setups ([#65395](https://core.trac.wordpress.org/ticket/65395)), a `dbDelta()` fix that stopped splitting statements when a later one had an apostrophe in a comment ([#61889](https://core.trac.wordpress.org/ticket/61889)), and an excerpt fix that kept the answers in an FAQ but dropped the questions ([#67245](https://core.trac.wordpress.org/ticket/67245)).

Each test took the same setup steps. This tool does those steps, so the time goes into choosing the cases.

## How it works

1. Reads the ticket from Trac's CSV and RSS exports and finds the linked pull request on `WordPress/wordpress-develop`.
2. Downloads the PR's diff and a WordPress build (trunk by default, from the official build mirror on GitHub) and caches it.
3. Makes two copies of the build and applies the PR to one. PR paths are `src/...` in wordpress-develop and have no prefix in a build; test files and JavaScript sources are skipped and listed as skipped. Hunks are matched near their line numbers, so PRs written against an older trunk still apply.
4. Runs the same check in a fresh Playground site on each copy, optionally on a subdirectory multisite network.
5. Pairs the results by case and writes the report: environment, a table of each case without and with the patch, and the verdicts.

## Writing a check

A check is PHP that runs after WordPress loads, as the admin user, and records cases:

```php
<?php
foreach ( array( 'www.example.com/file(1).pdf', "www.example.com's site" ) as $text ) {
	tt_case( $text, function () use ( $text ) {
		preg_match_all( '#href="([^"]*)"#', make_clickable( "Go $text ok" ), $m );
		return $m[1];
	} );
}
```

- The return value of each case is recorded. An exception inside a case is recorded as that case's result, so a `TypeError` without the patch shows up in the table instead of stopping the check.
- Include a control case that shouldn't change, and edge cases near the changed code.
- There's no network in the sandbox: simulate HTTP responses with `pre_http_request` (see `fixtures/67267/check.php`).
- A check can't read the WordPress version or core files; it has to test behavior.

The eight checks in `fixtures/` are working examples: redirects, exports, the plugin update check, excerpts, multisite searches, `dbDelta()` and `make_clickable()`.

## Agent mode

Without `--check`, a model writes the check. It gets the ticket and the diff, can read and search the core code, runs checks (up to 8), and submits a verdict for each case: `fixed`, `unchanged`, `still_broken` or `regression`.

Verdicts must agree with the recorded results: a case can't be "fixed" if nothing changed, or "unchanged" if it did. The report table is always built from the recorded values, so a model can't put a result in the report that the check didn't produce.

```
npx trac-tester 67245                                      # local model through Ollama (default qwen3:8b)
npx trac-tester 67245 --model ollama:qwen3:14b --think
ANTHROPIC_API_KEY=... npx trac-tester 67245 --model claude:claude-sonnet-4-5
```

The report says the check was written with trac-tester and the model's name. Reread it before posting.

## Install

Node.js 22.18 or later.

```
git clone https://github.com/jPdeveloper26/trac-tester
cd trac-tester
npm install
```

The first run downloads WordPress trunk (about 30 MB) into `~/.cache/trac-tester` and refreshes it once a day. Each check takes about 10 to 30 seconds per site.

```
trac-tester <ticket> [options]
  --check <file>      your check (otherwise a model writes one)
  --pr <number>       which PR, if the ticket has several (default: the latest)
  --diff <file>       a local diff instead of the PR
  --wp <version>      trunk (default) or a release such as 7.0.1
  --php <version>     7.4 to 8.4 (default 8.3)
  --multisite         run on a subdirectory network
  --model <name>      ollama:<model> or claude:<model>
  --out <dir>         default reports/<ticket>
trac-tester --fixture fixtures/67243 [--check fixtures/67243/check.php]   offline
```

## Reference set and tests

`fixtures/` has eight tickets whose patches I tested by hand, each with the PR's diff, a check and the expected results. `npm run check` runs them all on trunk without and with the patch and compares every case; the results match the hand-tested ones.

```
PASS  #52376 (PR 956): 5 cases, 3 changed by the patch
PASS  #61889 (PR 7410): 3 cases, 2 changed by the patch
PASS  #67242 (PR 17164): 9 cases, 6 changed by the patch
PASS  #67243 (PR 17165): 6 cases, 4 changed by the patch
PASS  #67245 (PR 17168): 5 cases, 4 changed by the patch
PASS  #67260 (PR 17208): 6 cases, 2 changed by the patch
PASS  #67267 (PR 17225): 3 cases, 2 changed by the patch
PASS  #67278 (PR 17243): 3 cases, 3 changed by the patch
8/8 passed (about 2.5 minutes)
```

The two known gaps show up in the recorded results: with the #61889 patch, two tables with an apostrophe in the second one's comment are no longer created; with the #67245 patch, the Accordion and Details excerpts contain the answers but not the questions.

`npm run eval -- --model ollama:qwen3:8b` runs agent mode on the same tickets (without the reference checks) and scores whether the model completed, reproduced each bug, and found the two known gaps. Each ticket stops after 20 minutes by default (`--max-minutes`), since a local model on CPU can take minutes per step. Results are saved after every ticket, so a stopped run can continue with `--resume`. To run only some tickets, list them: `npm run eval -- --model ollama:qwen3:8b 61889 67245`. `npm test` runs the unit tests; `TT_INTEGRATION=1 npm test` also runs the agent loop on the real harness with a scripted model.

## Limits

- Playground runs PHP compiled to WebAssembly with SQLite instead of MySQL. Bugs that depend on MySQL, the web server, or PHP settings such as `disable_functions` can't be reproduced here. That's why #65395 is not in the reference set.
- Patches to JavaScript or CSS sources only apply in wordpress-develop and are skipped, so editor and front-end JavaScript bugs are out of scope.
- A check sees one PHP request. Bugs that need a browser, several requests, or cron are out of scope unless they can be called directly, as the redirect check does with `redirect_canonical()`.

## Credits

I chose the project and the tickets in the reference set, tested those patches by hand first, and reviewed and ran this tool. The code was written with Claude (Anthropic). The Playground harness and model providers come from my earlier project [repro-agent](https://github.com/jPdeveloper26/repro-agent).

MIT License.
