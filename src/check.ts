// A check is PHP that runs inside WordPress and records cases:
//
//     tt_case( 'Comment URL with a raw &', function () {
//         return simplexml_load_string( $xml ) !== false;
//     } );
//
// Each case's return value is recorded. An exception thrown inside a case is recorded as
// that case's result ("TypeError: ..."), so a fatal in one case doesn't hide the others.
// The same check runs on the site without the patch and on the site with it.

export const RESULT_FILE = "/wordpress/trac-tester-result.json";

export interface CaseResult {
    label: string;
    value?: unknown;
    error?: string;
}

export interface CheckOutput {
    cases: CaseResult[];
    warnings: Array<{ level: string; message: string; file?: string; line?: number }>;
    // Set when the check stopped before it finished: a fatal error outside a case, or a parse error.
    crash?: string;
    output?: string;
    wp?: string;
    php?: string;
}

// Checks that would pass on one site and fail on the other without testing behavior.
const FORBIDDEN: Array<[RegExp, string]> = [
    [/\$wp_version|wp_version['"]|get_bloginfo\s*\(\s*['"]version['"]/i, "reads the WordPress version"],
    [/version\.php/i, "reads version.php"],
    [/\b(file_get_contents|file|fopen|readfile|md5_file|sha1_file|filesize|filemtime)\s*\([^;]*(wp-includes|wp-admin|ABSPATH|WPINC)/i, "reads WordPress core files"],
    [/\bReflection(Function|Method|Class)\b[^;]*->(getStartLine|getEndLine|getFileName)/i, "inspects core source locations"],
];

export function lintCheck(code: string): string | null {
    if (!/\btt_case\s*\(/.test(code)) return "The check never calls tt_case( 'label', function () { ... } ).";
    for (const [pattern, reason] of FORBIDDEN) {
        if (pattern.test(code)) return `The check ${reason}. Checks must test behavior, not which version or code is installed.`;
    }
    return null;
}

export function stripPhpTags(code: string): string {
    return code
        .trim()
        .replace(/^<\?php\s*/i, "")
        .replace(/\?>\s*$/, "")
        .trim();
}

export function wrapCheck(check: string): string {
    const body = stripPhpTags(check);
    return `<?php
$GLOBALS['__tt'] = array( 'cases' => array(), 'warnings' => array(), 'current' => null, 'done' => false );
ob_start();

function tt_case( $label, $callback ) {
    $GLOBALS['__tt']['current'] = (string) $label;
    try {
        $value = call_user_func( $callback );
        $GLOBALS['__tt']['cases'][] = array( 'label' => (string) $label, 'value' => __tt_plain( $value ) );
    } catch ( \\Throwable $e ) {
        $GLOBALS['__tt']['cases'][] = array( 'label' => (string) $label, 'error' => get_class( $e ) . ': ' . $e->getMessage() );
    }
    $GLOBALS['__tt']['current'] = null;
}

// Values are stored as JSON, so objects become arrays and resources become a description.
function __tt_plain( $value ) {
    if ( is_object( $value ) ) {
        return json_decode( wp_json_encode( $value ), true );
    }
    if ( is_resource( $value ) ) {
        return 'resource';
    }
    return $value;
}

function __tt_write( $extra = array() ) {
    if ( $GLOBALS['__tt']['done'] ) {
        return;
    }
    $GLOBALS['__tt']['done'] = true;
    $output = '';
    while ( ob_get_level() ) {
        $output = ob_get_clean() . $output;
    }
    $data = array_merge(
        array(
            'cases'    => $GLOBALS['__tt']['cases'],
            'warnings' => array_slice( $GLOBALS['__tt']['warnings'], 0, 20 ),
            'output'   => substr( (string) $output, 0, 2000 ),
            'wp'       => isset( $GLOBALS['wp_version'] ) ? $GLOBALS['wp_version'] : null,
            'php'      => PHP_VERSION,
        ),
        $extra
    );
    $json = json_encode( $data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PARTIAL_OUTPUT_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE );
    @file_put_contents( '${RESULT_FILE}', $json );
    if ( is_dir( '/out' ) ) {
        @file_put_contents( '/out/result.json', $json );
    }
}

set_error_handler( function ( $level, $message, $file, $line ) {
    if ( ! ( error_reporting() & $level ) ) {
        return false;
    }
    // Playground's own wp-config.php redefines a few constants; that noise is not the bug.
    if ( 0 === strpos( $message, 'Constant ' ) && 'wp-config.php' === basename( (string) $file ) ) {
        return true;
    }
    $names = array(
        E_WARNING => 'Warning', E_NOTICE => 'Notice', E_DEPRECATED => 'Deprecated',
        E_USER_WARNING => 'Warning', E_USER_NOTICE => 'Notice', E_USER_DEPRECATED => 'Deprecated',
        E_USER_ERROR => 'Error',
    );
    $GLOBALS['__tt']['warnings'][] = array(
        'level'   => isset( $names[ $level ] ) ? $names[ $level ] : (string) $level,
        'message' => $message,
        'case'    => $GLOBALS['__tt']['current'],
        'file'    => str_replace( '/wordpress/', '', (string) $file ),
        'line'    => $line,
    );
    return true;
} );

register_shutdown_function( function () {
    if ( $GLOBALS['__tt']['done'] ) {
        return;
    }
    $error = error_get_last();
    $crash = 'The check stopped before it finished.';
    if ( $error && in_array( $error['type'], array( E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR ), true ) ) {
        $crash = $error['message'] . ' (' . str_replace( '/wordpress/', '', (string) $error['file'] ) . ':' . $error['line'] . ')';
    }
    // A fatal inside a case belongs to that case.
    if ( null !== $GLOBALS['__tt']['current'] ) {
        $GLOBALS['__tt']['cases'][] = array( 'label' => $GLOBALS['__tt']['current'], 'error' => 'Fatal error: ' . $crash );
    }
    __tt_write( array( 'crash' => $crash ) );
} );

// Playground runs this script with the host example.com:443. Present the site's own
// address instead, so a multisite network finds its main site instead of redirecting.
$_SERVER['HTTP_HOST']   = '127.0.0.1:9400';
$_SERVER['SERVER_NAME'] = '127.0.0.1';
$_SERVER['SERVER_PORT'] = '9400';
$_SERVER['REQUEST_URI'] = '/';
unset( $_SERVER['HTTPS'] );

require_once '/wordpress/wp-load.php';
require_once ABSPATH . 'wp-admin/includes/admin.php';
wp_set_current_user( 1 );

try {
${body}
} catch ( \\Throwable $e ) {
    __tt_write( array( 'crash' => get_class( $e ) . ': ' . $e->getMessage() . ' (' . str_replace( '/wordpress/', '', (string) $e->getFile() ) . ':' . $e->getLine() . ')' ) );
}
__tt_write();
`;
}
