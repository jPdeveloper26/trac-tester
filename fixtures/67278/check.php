<?php
// #67278: an & in a comment author URL makes the WXR export invalid XML.
require_once ABSPATH . 'wp-admin/includes/export.php';
$post = wp_insert_post( array( 'post_title' => 'Export test', 'post_status' => 'publish', 'post_content' => 'x' ) );
wp_insert_comment( array( 'comment_post_ID' => $post, 'comment_author' => 'Raw', 'comment_author_url' => 'https://example.com/?a=1&b=2', 'comment_content' => 'raw', 'comment_approved' => 1 ) );
wp_insert_comment( array( 'comment_post_ID' => $post, 'comment_author' => 'Encoded', 'comment_author_url' => 'https://example.com/?c=3&amp;d=4', 'comment_content' => 'encoded', 'comment_approved' => 1 ) );
ob_start();
export_wp( array( 'content' => 'post' ) );
$xml = ob_get_clean();
// The URL exported for the comment by each author.
$url_of = function ( $author ) use ( $xml ) {
	$pattern = '#<wp:comment_author><!\[CDATA\[' . preg_quote( $author, '#' ) . '\]\]></wp:comment_author>.*?<wp:comment_author_url>(.*?)</wp:comment_author_url>#s';
	return preg_match( $pattern, $xml, $m ) ? $m[1] : null;
};

tt_case( 'Export is well-formed XML', function () use ( $xml ) {
	libxml_use_internal_errors( true );
	$ok = false !== simplexml_load_string( $xml );
	$errors = libxml_get_errors();
	libxml_clear_errors();
	return $ok ? true : trim( $errors[0]->message );
} );
tt_case( 'comment_author_url with a raw &', function () use ( $url_of ) {
	return $url_of( 'Raw' );
} );
tt_case( 'comment_author_url stored as &amp;', function () use ( $url_of ) {
	return $url_of( 'Encoded' );
} );
