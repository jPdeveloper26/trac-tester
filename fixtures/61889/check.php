<?php
// #61889: dbDelta() splits queries on semicolons inside COMMENT and DEFAULT values.
global $wpdb;
$exists = function ( $table ) use ( $wpdb ) {
	return $table === $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $table ) );
};
$cases = array(
	'Semicolons in DEFAULT and COMMENT' => array(
		"CREATE TABLE tt_a ( id bigint(20) NOT NULL auto_increment, note varchar(50) NOT NULL DEFAULT 'a;b', who int(11) NOT NULL DEFAULT 0 COMMENT 'user_id:X;', PRIMARY KEY  (id) )",
		array( 'tt_a' ),
	),
	'Two tables, no semicolons inside (control)' => array(
		'CREATE TABLE tt_b ( id int(11) NOT NULL ); CREATE TABLE tt_c ( id int(11) NOT NULL )',
		array( 'tt_b', 'tt_c' ),
	),
	'Second table has an apostrophe in a double-quoted COMMENT' => array(
		'CREATE TABLE tt_d ( id int(11) NOT NULL ); CREATE TABLE tt_e ( id int(11) NOT NULL COMMENT "user\'s id" )',
		array( 'tt_d', 'tt_e' ),
	),
);
require_once ABSPATH . 'wp-admin/includes/upgrade.php';
foreach ( $cases as $label => $case ) {
	tt_case( $label, function () use ( $case, $exists, $wpdb ) {
		$wpdb->suppress_errors( true );
		dbDelta( $case[0] );
		$created = array_values( array_filter( $case[1], $exists ) );
		return 'created: ' . ( $created ? implode( ', ', $created ) : 'none' );
	} );
}
