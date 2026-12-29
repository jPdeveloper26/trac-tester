import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applyDiff, buildPath } from "../src/patch.ts";

const DIFF = `diff --git a/src/wp-includes/demo.php b/src/wp-includes/demo.php
index 1111111..2222222 100644
--- a/src/wp-includes/demo.php
+++ b/src/wp-includes/demo.php
@@ -2,3 +2,3 @@
 function demo() {
-	return 'old';
+	return 'new';
 }
diff --git a/tests/phpunit/tests/demo.php b/tests/phpunit/tests/demo.php
index 3333333..4444444 100644
--- a/tests/phpunit/tests/demo.php
+++ b/tests/phpunit/tests/demo.php
@@ -1,1 +1,1 @@
-old test
+new test
`;

function site(content: string): string {
    const dir = mkdtempSync(join(tmpdir(), "tt-patch-"));
    mkdirSync(join(dir, "wp-includes"));
    writeFileSync(join(dir, "wp-includes", "demo.php"), content);
    return dir;
}

test("maps wordpress-develop paths to a build", () => {
    assert.equal(buildPath("src/wp-includes/formatting.php"), "wp-includes/formatting.php");
    assert.equal(buildPath("src/wp-admin/includes/export.php"), "wp-admin/includes/export.php");
    assert.equal(buildPath("tests/phpunit/tests/x.php"), null);
    assert.equal(buildPath("src/js/_enqueues/admin/post.js"), null);
});

test("applies the source change and skips test files", () => {
    const dir = site("<?php\nfunction demo() {\n\treturn 'old';\n}\n");
    const result = applyDiff(DIFF, dir);
    assert.equal(result.ok, true);
    assert.deepEqual(result.files.map((f) => f.status), ["applied", "skipped"]);
    assert.match(readFileSync(join(dir, "wp-includes", "demo.php"), "utf8"), /return 'new'/);
});

test("applies a hunk when the file has moved on since the PR", () => {
    const dir = site("<?php\n// added later\n// and more\nfunction demo() {\n\treturn 'old';\n}\n");
    const result = applyDiff(DIFF, dir);
    assert.equal(result.ok, true);
    assert.match(readFileSync(join(dir, "wp-includes", "demo.php"), "utf8"), /added later[\s\S]*return 'new'/);
});

test("fails clearly when the code the patch changes is gone", () => {
    const dir = site("<?php\nfunction demo() {\n\treturn 'rewritten';\n}\n");
    const result = applyDiff(DIFF, dir);
    assert.equal(result.ok, false);
    assert.equal(result.files[0]?.status, "failed");
    assert.match(result.files[0]?.reason ?? "", /doesn't apply/);
});

test("a diff with only test files is not a usable patch", () => {
    const testsOnly = DIFF.slice(DIFF.indexOf("diff --git a/tests"));
    const result = applyDiff(testsOnly, site(""));
    assert.equal(result.ok, false);
});
