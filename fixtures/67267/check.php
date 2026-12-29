<?php
// #67267: wp_update_plugins() fatals when the update-check response leaves out no_update.
require_once ABSPATH . 'wp-admin/includes/plugin.php';
$responses = array(
	'Response without no_update' => '{"plugins":[],"translations":[]}',
	'Response with non-array values' => '{"plugins":"x","translations":null,"no_update":5}',
	'Full response (control)' => '{"plugins":{"akismet/akismet.php":{"slug":"akismet","new_version":"99.0","plugin":"akismet/akismet.php"}},"translations":[],"no_update":{"hello.php":{"slug":"hello-dolly","new_version":"1.7.2","plugin":"hello.php"}}}',
);
foreach ( $responses as $label => $body ) {
	tt_case( $label, function () use ( $body ) {
		$filter = function ( $pre, $args, $url ) use ( $body ) {
			if ( false === strpos( $url, 'api.wordpress.org/plugins/update-check' ) ) {
				return $pre;
			}
			return array( 'headers' => array(), 'body' => $body, 'response' => array( 'code' => 200, 'message' => 'OK' ), 'cookies' => array(), 'filename' => null );
		};
		add_filter( 'pre_http_request', $filter, 10, 3 );
		delete_site_transient( 'update_plugins' );
		try {
			wp_update_plugins();
		} finally {
			remove_filter( 'pre_http_request', $filter, 10 );
		}
		$updates = get_site_transient( 'update_plugins' );
		return 'updates: ' . implode( ', ', array_keys( (array) $updates->response ) ) . '; no_update: ' . implode( ', ', array_keys( (array) $updates->no_update ) );
	} );
}
