<?php
// #67243: www. links are cut off at parentheses and apostrophes.
$texts = array(
	'www.wikipedia.org/wiki/PHP_(language)',
	'www.example.com/file(1).pdf',
	"www.example.com/it's-here",
	'www.example.com/(a))',
	"www.example.com's site",
	'(see www.example.com/page)',
);
foreach ( $texts as $text ) {
	tt_case( $text, function () use ( $text ) {
		preg_match_all( '#href="([^"]*)"#', make_clickable( "Go $text ok" ), $m );
		return $m[1];
	} );
}
