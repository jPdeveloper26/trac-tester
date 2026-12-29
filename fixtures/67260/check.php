<?php
// #67260: Network Admin > Sites lists every site for an IP address search with no match.
require_once ABSPATH . 'wp-admin/includes/class-wp-list-table.php';
require_once ABSPATH . 'wp-admin/includes/class-wp-ms-sites-list-table.php';
global $wpdb;
grant_super_admin( 1 );
$sub = wp_insert_site( array( 'domain' => '127.0.0.1:9400', 'path' => '/sub/', 'title' => 'Sub', 'user_id' => 1 ) );
$wpdb->query( "DELETE FROM {$wpdb->registration_log}" );
$wpdb->insert( $wpdb->registration_log, array( 'email' => 'sub@example.com', 'IP' => '198.51.100.5', 'blog_id' => $sub, 'date_registered' => current_time( 'mysql' ) ) );
set_current_screen( 'sites-network' );
foreach ( array( '203.0.113.7', '203.0.113.*', '198.51.100.5', '198.51.100.*', 'sub', '' ) as $search ) {
	tt_case( '' === $search ? 'No search (control)' : "Search $search", function () use ( $search ) {
		$_REQUEST['s'] = $search;
		$table = new WP_MS_Sites_List_Table( array( 'screen' => 'sites-network' ) );
		$table->prepare_items();
		$paths = array();
		foreach ( (array) $table->items as $site ) {
			$paths[] = is_object( $site ) ? $site->path : $site['path'];
		}
		return $paths;
	} );
}
