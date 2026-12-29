<?php
// #67245: automatic excerpts leave out text inside Cover, Details, Accordion and Tabs blocks.
$p = function ( $text ) {
	return "<!-- wp:paragraph -->\n<p>$text</p>\n<!-- /wp:paragraph -->";
};
$blocks = array(
	'Group (control)' => '<!-- wp:group --><div class="wp-block-group">' . $p( 'Group text.' ) . '</div><!-- /wp:group -->',
	'Cover'           => '<!-- wp:cover --><div class="wp-block-cover"><div class="wp-block-cover__inner-container">' . $p( 'Cover text.' ) . '</div></div><!-- /wp:cover -->',
	'Details'         => '<!-- wp:details --><details class="wp-block-details"><summary>Details question?</summary>' . $p( 'Details answer.' ) . '</details><!-- /wp:details -->',
	'Accordion'       => '<!-- wp:accordion --><div class="wp-block-accordion"><!-- wp:accordion-item --><div class="wp-block-accordion-item"><!-- wp:accordion-heading {"title":"Accordion question?"} --><h3 class="wp-block-accordion-heading"><button><span>Accordion question?</span></button></h3><!-- /wp:accordion-heading --><!-- wp:accordion-panel --><div class="wp-block-accordion-panel">' . $p( 'Accordion answer.' ) . '</div><!-- /wp:accordion-panel --></div><!-- /wp:accordion-item --></div><!-- /wp:accordion -->',
	'Tabs'            => '<!-- wp:tabs --><div class="wp-block-tabs"><!-- wp:tab-list /--><!-- wp:tab-panels --><div><!-- wp:tab-panel {"label":"Tab title"} --><section>' . $p( 'Tab text.' ) . '</section><!-- /wp:tab-panel --></div><!-- /wp:tab-panels --></div><!-- /wp:tabs -->',
);
foreach ( $blocks as $label => $content ) {
	tt_case( $label, function () use ( $content ) {
		$id = wp_insert_post( array( 'post_title' => 'Excerpt test', 'post_content' => $content, 'post_status' => 'publish' ) );
		return trim( wp_trim_excerpt( '', $id ) );
	} );
}
