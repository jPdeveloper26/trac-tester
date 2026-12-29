<?php
// #52376: redirect loop on a taxonomy archive whose term slug is URL-encoded.
global $wp_rewrite;
register_taxonomy( 'genre', array( 'post' ), array( 'label' => 'Genre', 'public' => true, 'rewrite' => false ) );
$wp_rewrite->set_permalink_structure( '/%postname%/' );
foreach ( array( 'ワードプレス', '🏠', 'plain-ascii' ) as $name ) {
	$term = wp_insert_term( $name, 'genre' );
	wp_set_object_terms( 1, array( $term['term_id'] ), 'genre', true );
}
$requests = array(
	'?genre=%e3%83%af%e3%83%bc%e3%83%89%e3%83%97%e3%83%ac%e3%82%b9 (lowercase)',
	'?genre=%E3%83%AF%E3%83%BC%E3%83%89%E3%83%97%E3%83%AC%E3%82%B9 (uppercase)',
	'?genre=%F0%9F%8F%A0',
	'?genre=plain-ascii',
	'?p=1',
);
foreach ( $requests as $label ) {
	tt_case( $label, function () use ( $label ) {
		$query = explode( ' ', $label )[0];
		$_SERVER['REQUEST_METHOD'] = 'GET';
		$_SERVER['REQUEST_URI']    = '/' . $query;
		$_SERVER['QUERY_STRING']   = substr( $query, 1 );
		parse_str( $_SERVER['QUERY_STRING'], $_GET );
		$GLOBALS['wp']->main();
		$requested = home_url( '/' . $query );
		$redirect  = redirect_canonical( $requested, false );
		if ( ! $redirect ) {
			return 'no redirect';
		}
		// A browser sends the redirect target back percent-encoded, so a target that only
		// differs in encoding is the same request again: a redirect loop.
		if ( strtolower( rawurldecode( $redirect ) ) === strtolower( rawurldecode( $requested ) ) ) {
			return 'redirects to the same URL (loop)';
		}
		return 'redirects to ' . str_replace( home_url(), '', $redirect );
	} );
}
