<?php
// #67242: trailing non-ASCII punctuation ends up inside links made by make_clickable().
$texts = array(
	'https://example.com/a.',
	'https://example.com/a…',
	'https://example.com/a।',
	'https://example.com/a。',
	'https://example.com/a؟',
	'https://example.com/a”',
	'https://example.com/a。」',
	'https://ja.wikipedia.org/wiki/東京（日本）',
	'https://example.com/a…b',
);
foreach ( $texts as $text ) {
	tt_case( $text, function () use ( $text ) {
		preg_match_all( '#href="([^"]*)"#', make_clickable( "Read $text ok" ), $m );
		return $m[1];
	} );
}
