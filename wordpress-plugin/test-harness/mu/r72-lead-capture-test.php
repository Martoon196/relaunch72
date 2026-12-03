<?php
/** Disposable WordPress harness for the optional Thrive hook and delivery queue. */
if ( ! defined( 'R72_TEST_TOKEN' ) ) {
	return;
}

add_action( 'rest_api_init', function () {
	register_rest_route( 'r72test/v1', '/lead-capture', array(
		'methods' => 'POST',
		'permission_callback' => function ( $request ) { return hash_equals( R72_TEST_TOKEN, (string) $request->get_header( 'x_test_token' ) ); },
		'callback' => function ( $request ) {
			$data = $request->get_json_params();
			$out  = array();
			if ( isset( $data['settings'] ) ) {
				$out['saved'] = R72Pub_Lead_Capture::save( $data['settings'], $data['key'] ?? '' );
			}
			foreach ( $data['submissions'] ?? array() as $submission ) {
				do_action( 'tcb_api_form_submit', $submission );
			}
			global $wpdb;
			$table = $wpdb->prefix . 'r72pub_lead_outbox';
			if ( isset( $data['delivery'] ) ) {
				$requests = array();
				$intercept = function ( $response, $args, $url ) use ( &$requests, $data ) {
					if ( R72Pub_Lead_Capture::ENDPOINT !== $url ) {
						return $response;
					}
					$requests[] = array( 'body' => $args['body'], 'headers' => $args['headers'] );
					if ( 'timeout' === $data['delivery'] ) {
						return new WP_Error( 'http_request_failed', 'Synthetic timeout' );
					}
					$event = json_decode( $args['body'], true );
					return array( 'response' => array( 'code' => 200 ), 'body' => wp_json_encode( array(
						'eventId' => $event['eventId'], 'status' => $data['delivery'],
					) ) );
				};
				add_filter( 'pre_http_request', $intercept, 1, 3 );
				$wpdb->query( "UPDATE {$table} SET available_at=0 WHERE status='pending'" );
				R72Pub_Lead_Capture::deliver();
				remove_filter( 'pre_http_request', $intercept, 1 );
				$out['requests'] = $requests;
			}
			if ( ! empty( $data['retry'] ) ) {
				R72Pub_Lead_Capture::retry_review();
			}
			$out['counts'] = R72Pub_Lead_Capture::counts();
			$out['site_id'] = R72Pub_Settings::site_id();
			$out['save_failed'] = (bool) get_transient( 'r72pub_lead_capture_save_failed' );
			if ( '1' === get_option( R72Pub_Lead_Capture::SCHEMA ) ) {
				$out['rows'] = $wpdb->get_results( "SELECT body,status,last_error FROM {$table} ORDER BY event_id", ARRAY_A );
			}
			return $out;
		},
	) );
} );
