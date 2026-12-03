<?php
/** Opt-in Lead Capture for configured Thrive forms. */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class R72Pub_Lead_Capture {
	const OPTION   = 'r72pub_lead_capture';
	const SECRET   = 'r72pub_lead_capture_secret';
	const SCHEMA   = 'r72pub_lead_capture_schema';
	const CRON     = 'r72pub_deliver_leads';
	const PATH     = '/api/integrations/wordpress/lead-intake/v1';
	const ENDPOINT = 'https://hq.propertypredator.com' . self::PATH;
	const WEBHOOK_NAMESPACE = 'r72pub/v1';
	const WEBHOOK_ROUTE     = '/thrive-leads/';

	public static function init() {
		add_action( 'tcb_api_form_submit', array( __CLASS__, 'capture' ), 10, 1 );
		add_action( 'rest_api_init', array( __CLASS__, 'register_webhook' ) );
		add_action( 'wp_enqueue_scripts', array( __CLASS__, 'enqueue_phone_format' ) );
		add_action( self::CRON, array( __CLASS__, 'deliver' ) );
		add_filter( 'cron_schedules', array( __CLASS__, 'schedules' ) );
		add_action( 'init', array( __CLASS__, 'schedule' ) );
	}

	public static function settings() {
		return wp_parse_args( get_option( self::OPTION, array() ), array(
			'enabled' => false, 'mode' => 'api', 'form_path' => '', 'form_id' => '', 'email_path' => '',
			'name_path' => '', 'phone_path' => '', 'pilot_email' => '', 'phone_format_element' => '',
			'secondary_form_id' => '', 'secondary_pilot_email' => '',
		) );
	}

	/** The DOM element ID and flat input name identify the public Thrive field. */
	private static function valid_phone_format( $element, $field ) {
		return is_string( $element ) && 1 === preg_match( '/^[a-zA-Z][a-zA-Z0-9_-]{0,99}$/D', $element )
			&& is_string( $field ) && 1 === preg_match( '/^[a-zA-Z0-9_-]{1,120}$/D', $field );
	}

	public static function enqueue_phone_format() {
		$settings = self::settings();
		if ( 'webhook' === $settings['mode'] || ! self::valid_phone_format( $settings['phone_format_element'], $settings['phone_path'] ) ) {
			return;
		}
		$handle = 'r72pub-thrive-phone-format';
		wp_enqueue_script( $handle, plugins_url( 'assets/thrive-phone-format.js', R72PUB_FILE ), array(), R72PUB_VERSION, true );
		wp_add_inline_script( $handle, 'window.r72pubPhoneFormat = ' . wp_json_encode( array(
			'elementId' => $settings['phone_format_element'],
			'fieldName' => $settings['phone_path'],
		) ) . ';', 'before' );
	}

	private static function valid_path( $path ) {
		return is_string( $path ) && strlen( $path ) <= 120 && 1 === preg_match( '/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+){0,5}$/D', $path );
	}

	private static function mapped_value( array $post, $path ) {
		if ( ! self::valid_path( $path ) ) {
			return '';
		}
		$value = $post;
		foreach ( explode( '.', $path ) as $part ) {
			if ( is_string( $value ) && strlen( $value ) <= 16384 ) {
				$value = json_decode( $value, true, 12 );
			}
			if ( ! is_array( $value ) || ! array_key_exists( $part, $value ) ) {
				return '';
			}
			$value = $value[ $part ];
		}
		return is_string( $value ) || is_int( $value ) ? (string) $value : '';
	}

	private static function key() {
		return hash( 'sha256', wp_salt( 'auth' ) . '|r72pub-lead-capture|' . R72Pub_Settings::site_id(), true );
	}

	private static function secret() {
		if ( ! function_exists( 'sodium_crypto_secretbox_open' ) ) {
			return '';
		}
		$saved = get_option( self::SECRET, '' );
		$raw   = is_string( $saved ) ? base64_decode( $saved, true ) : false;
		if ( ! $raw || strlen( $raw ) <= SODIUM_CRYPTO_SECRETBOX_NONCEBYTES ) {
			return '';
		}
		$nonce = substr( $raw, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES );
		return (string) sodium_crypto_secretbox_open( substr( $raw, strlen( $nonce ) ), $nonce, self::key() );
	}

	public static function has_secret() {
		return '' !== self::secret();
	}

	/** Definition and queue preparation happen only on an explicit admin save. */
	public static function save( array $settings, $secret ) {
		$settings['mode'] = $settings['mode'] ?? 'api';
		$settings['secondary_form_id'] = $settings['secondary_form_id'] ?? '';
		$settings['secondary_pilot_email'] = $settings['secondary_pilot_email'] ?? '';
		$phone_format_element = $settings['phone_format_element'] ?? '';
		if ( ! in_array( $settings['mode'], array( 'api', 'webhook' ), true )
			|| ( '' !== $phone_format_element && ! self::valid_phone_format( $phone_format_element, $settings['phone_path'] ) ) ) {
			return false;
		}
		foreach ( array( 'form_id', 'secondary_form_id' ) as $key ) {
			if ( '' !== $settings[ $key ] && ! preg_match( '/^[a-zA-Z0-9_-]{1,100}$/D', $settings[ $key ] ) ) {
				return false;
			}
		}
		foreach ( array( 'pilot_email', 'secondary_pilot_email' ) as $key ) {
			if ( '' !== $settings[ $key ] && ! is_email( $settings[ $key ] ) ) {
				return false;
			}
		}
		if ( '' !== $settings['secondary_form_id'] && $settings['secondary_form_id'] === $settings['form_id'] ) {
			return false;
		}
		foreach ( array( 'form_path', 'email_path', 'name_path', 'phone_path' ) as $key ) {
			if ( '' !== $settings[ $key ] && ! self::valid_path( $settings[ $key ] ) ) {
				return false;
			}
		}
		if ( '' !== $secret && ( ! function_exists( 'sodium_crypto_secretbox' ) || ! preg_match( '/^[\x21-\x7e]{32,256}$/D', $secret ) ) ) {
			return false;
		}
		$missing_api_mapping = 'api' === $settings['mode'] && ( '' === $settings['form_path'] || '' === $settings['email_path'] );
		if ( $settings['enabled'] && ( $missing_api_mapping || '' === $settings['form_id']
			|| ( '' === $secret && ! self::has_secret() ) || ! self::install() ) ) {
			return false;
		}
		if ( '' !== $secret ) {
			$nonce = random_bytes( SODIUM_CRYPTO_SECRETBOX_NONCEBYTES );
			update_option( self::SECRET, base64_encode( $nonce . sodium_crypto_secretbox( $secret, $nonce, self::key() ) ), false );
		}
		update_option( self::OPTION, $settings, false );
		if ( $settings['enabled'] ) {
			self::schedule();
		} else {
			self::unschedule();
		}
		return true;
	}

	private static function table() {
		global $wpdb;
		return $wpdb->prefix . 'r72pub_lead_outbox';
	}

	private static function install() {
		if ( '1' === get_option( self::SCHEMA ) ) {
			return true;
		}
		global $wpdb;
		$table = self::table();
		require_once ABSPATH . 'wp-admin/includes/upgrade.php';
		dbDelta( "CREATE TABLE {$table} (
			event_id char(36) NOT NULL,
			dedupe_key char(64) NOT NULL,
			form_id varchar(100) NOT NULL,
			email_hash char(64) NOT NULL,
			body text NOT NULL,
			status varchar(12) NOT NULL,
			attempts int unsigned NOT NULL DEFAULT 0,
			available_at bigint unsigned NOT NULL,
			claim_id char(36) NOT NULL DEFAULT '',
			last_error varchar(40) NOT NULL DEFAULT '',
			PRIMARY KEY  (event_id),
			UNIQUE KEY dedupe_key (dedupe_key),
			KEY due (status,available_at)
		) {$wpdb->get_charset_collate()};" );
		if ( $table !== $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $wpdb->esc_like( $table ) ) ) ) {
			return false;
		}
		update_option( self::SCHEMA, '1', false );
		return true;
	}

	public static function schedules( $schedules ) {
		$schedules['r72pub_lead_minute'] = array( 'interval' => 60, 'display' => 'Relaunch72 lead delivery' );
		return $schedules;
	}

	public static function schedule() {
		if ( self::settings()['enabled'] && '1' === get_option( self::SCHEMA ) && ! wp_next_scheduled( self::CRON ) ) {
			wp_schedule_event( time() + 15, 'r72pub_lead_minute', self::CRON );
		}
	}

	public static function unschedule() {
		wp_clear_scheduled_hook( self::CRON );
	}

	/** Preserve user-entered formatting and bound only the stored field length. */
	private static function limit( $value, $bytes ) {
		return trim( wp_check_invalid_utf8( substr( preg_replace( '/[\x00-\x1f\x7f]/', ' ', $value ), 0, $bytes ), true ) );
	}

	public static function webhook_url( $form_id ) {
		return rest_url( self::WEBHOOK_NAMESPACE . self::WEBHOOK_ROUTE . $form_id );
	}

	/** Thrive gets a form-specific credential with no access to the Growth HQ signing key. */
	public static function webhook_key( $form_id ) {
		$secret = self::secret();
		if ( '' === $secret || '' === $form_id ) {
			return '';
		}
		return hash_hmac( 'sha256', 'r72pub:thrive-webhook:v1:' . R72Pub_Settings::site_id() . ':' . $form_id, $secret );
	}

	public static function register_webhook() {
		register_rest_route( self::WEBHOOK_NAMESPACE, self::WEBHOOK_ROUTE . '(?P<form>[A-Za-z0-9_-]{1,100})', array(
			'methods' => WP_REST_Server::CREATABLE,
			'permission_callback' => array( __CLASS__, 'authenticate_webhook' ),
			'callback' => array( __CLASS__, 'receive_webhook' ),
		) );
	}

	private static function webhook_pilot( $form_id, array $settings ) {
		if ( '' === $form_id ) {
			return null;
		}
		if ( 'webhook' === $settings['mode'] && $form_id === $settings['form_id'] ) {
			return $settings['pilot_email'];
		}
		return $form_id === $settings['secondary_form_id'] ? $settings['secondary_pilot_email'] : null;
	}

	public static function has_webhook( $form_id ) {
		return null !== self::webhook_pilot( $form_id, self::settings() );
	}

	public static function authenticate_webhook( WP_REST_Request $request ) {
		$settings = self::settings();
		$form_id = $request->get_url_params()['form'] ?? '';
		if ( ! $settings['enabled'] || null === self::webhook_pilot( $form_id, $settings ) ) {
			return new WP_Error( 'r72_lead_not_found', __( 'Lead capture is unavailable for this form.', 'relaunch72-publisher' ), array( 'status' => 404 ) );
		}
		$key = self::webhook_key( $form_id );
		if ( '' === $key || ! hash_equals( $key, (string) $request->get_header( 'x-r72-thrive-key' ) ) ) {
			return new WP_Error( 'r72_lead_unauthorised', __( 'Webhook authentication failed.', 'relaunch72-publisher' ), array( 'status' => 401 ) );
		}
		return true;
	}

	public static function receive_webhook( WP_REST_Request $request ) {
		if ( strlen( $request->get_body() ) > 8192 ) {
			return new WP_Error( 'r72_lead_too_large', __( 'The form submission is too large.', 'relaunch72-publisher' ), array( 'status' => 413 ) );
		}
		$fields = $request->get_json_params();
		$email = is_string( $fields['email'] ?? null ) ? strtolower( trim( $fields['email'] ) ) : '';
		$settings = self::settings();
		$form_id = $request->get_url_params()['form'] ?? '';
		$pilot = self::webhook_pilot( $form_id, $settings );
		if ( ! $settings['enabled'] || null === $pilot ) {
			return new WP_Error( 'r72_lead_not_found', __( 'Lead capture is unavailable for this form.', 'relaunch72-publisher' ), array( 'status' => 404 ) );
		}
		if ( ! self::accepts_email( $email, $pilot ) ) {
			return new WP_Error( 'r72_lead_email', __( 'This form needs an email address accepted by its current settings.', 'relaunch72-publisher' ), array( 'status' => 422 ) );
		}
		$name = is_string( $fields['name'] ?? null ) ? $fields['name'] : '';
		$phone = is_string( $fields['phone'] ?? null ) ? $fields['phone'] : '';
		if ( '1' !== get_option( self::SCHEMA ) || ! self::queue( $form_id, $email, $name, $phone ) ) {
			return new WP_Error( 'r72_lead_queue_unavailable', __( 'We could not save the enquiry. Please try again.', 'relaunch72-publisher' ), array( 'status' => 503 ) );
		}
		return new WP_REST_Response( array( 'status' => 'queued' ), 200, array( 'Cache-Control' => 'no-store' ) );
	}

	private static function accepts_email( $email, $pilot ) {
		return strlen( $email ) <= 320 && is_email( $email )
			&& ( '' === $pilot || $email === $pilot );
	}

	public static function capture( $post ) {
		$settings = self::settings();
		if ( ! $settings['enabled'] || 'api' !== $settings['mode'] || ! is_array( $post ) || '1' !== get_option( self::SCHEMA )
			|| self::mapped_value( $post, $settings['form_path'] ) !== $settings['form_id'] || ! self::has_secret() ) {
			return;
		}
		$email = strtolower( trim( self::mapped_value( $post, $settings['email_path'] ) ) );
		if ( ! self::accepts_email( $email, $settings['pilot_email'] ) ) {
			return;
		}
		self::queue( $settings['form_id'], $email, self::mapped_value( $post, $settings['name_path'] ), self::mapped_value( $post, $settings['phone_path'] ) );
	}

	private static function queue( $form_id, $email, $name, $phone ) {
		$lead = array( 'email' => $email, 'name' => self::limit( $name, 180 ), 'phone' => self::limit( $phone, 80 ) );
		$id   = wp_generate_uuid4();
		$at   = time();
		$site = R72Pub_Settings::site_id();
		$body = wp_json_encode( array( 'eventId' => $id, 'type' => 'wordpress.lead.submitted', 'occurredAt' => gmdate( 'Y-m-d\TH:i:s.000\Z', $at ),
			'siteId' => $site, 'formId' => $form_id, 'lead' => $lead ) );
		if ( false === $body ) {
			return false;
		}
		$dedupe = hash_hmac( 'sha256', wp_json_encode( array( $site, $form_id, $lead, intdiv( $at, 900 ) ) ), wp_salt( 'auth' ) );
		global $wpdb;
		$table = self::table();
		// The unique key serialises identical submissions in the same 15-minute window.
		$previous = $wpdb->suppress_errors( true );
		try {
			$saved = $wpdb->query( $wpdb->prepare( "INSERT INTO {$table} (event_id,dedupe_key,form_id,email_hash,body,status,available_at)
				VALUES (%s,%s,%s,%s,%s,'pending',%d) ON DUPLICATE KEY UPDATE event_id=event_id",
				$id, $dedupe, $form_id, hash( 'sha256', $email ), $body, $at ) );
		} finally {
			$wpdb->suppress_errors( $previous );
		}
		if ( false === $saved ) {
			set_transient( 'r72pub_lead_capture_save_failed', 1, DAY_IN_SECONDS );
		}
		return false !== $saved;
	}

	/** Use the same per-form pilot scope when delivering and retrying saved rows. */
	private static function queue_scope( array $settings ) {
		$condition = "(form_id=%s AND (%s='' OR email_hash=%s))";
		$pilot = '' === $settings['pilot_email'] ? '' : hash( 'sha256', $settings['pilot_email'] );
		$args = array( $settings['form_id'], $pilot, $pilot );
		if ( '' !== $settings['secondary_form_id'] ) {
			$secondary_pilot = '' === $settings['secondary_pilot_email'] ? '' : hash( 'sha256', $settings['secondary_pilot_email'] );
			$args = array_merge( $args, array( $settings['secondary_form_id'], $secondary_pilot, $secondary_pilot ) );
			$condition .= " OR {$condition}";
		}
		return array( '(' . $condition . ')', $args );
	}

	public static function deliver() {
		$settings = self::settings();
		$secret   = self::secret();
		if ( ! $settings['enabled'] || '' === $secret || '1' !== get_option( self::SCHEMA ) ) {
			return;
		}
		global $wpdb;
		$table = self::table();
		$now   = time();
		list( $scope, $scope_args ) = self::queue_scope( $settings );
		$rows  = $wpdb->get_results( $wpdb->prepare( "SELECT event_id,body,attempts FROM {$table}
			WHERE status='pending' AND available_at<=%d AND {$scope}
			ORDER BY available_at,event_id LIMIT 5", array_merge( array( $now ), $scope_args ) ), ARRAY_A );
		foreach ( $rows as $row ) {
			$claim = wp_generate_uuid4();
			$won = $wpdb->query( $wpdb->prepare( "UPDATE {$table} SET claim_id=%s,attempts=attempts+1,available_at=%d
				WHERE event_id=%s AND status='pending' AND available_at<=%d AND attempts=%d", $claim, time() + 120, $row['event_id'], time(), $row['attempts'] ) );
			if ( 1 !== $won ) {
				continue;
			}
			$error = self::send( $row, $secret );
			if ( '' === $error ) {
				$changes = array( 'status' => 'delivered', 'body' => '', 'claim_id' => '', 'last_error' => '', 'available_at' => time() );
			} else {
				$attempts = (int) $row['attempts'] + 1;
				$review   = 'receiver_needs_review' === $error || $attempts >= 8;
				$changes  = array( 'status' => $review ? 'review' : 'pending', 'claim_id' => '', 'last_error' => $error,
					'available_at' => time() + min( 3600, 30 * 2 ** min( 7, $attempts - 1 ) ) );
			}
			$wpdb->update( $table, $changes, array( 'event_id' => $row['event_id'], 'claim_id' => $claim ) );
		}
		$wpdb->query( $wpdb->prepare( "DELETE FROM {$table} WHERE status='delivered' AND available_at<%d", $now - 14 * DAY_IN_SECONDS ) );
	}

	private static function send( array $row, $secret ) {
		$timestamp = (string) time();
		$signature = hash_hmac( 'sha256', $timestamp . "\nPOST\n" . self::PATH . "\n" . $row['body'], $secret );
		$response  = wp_safe_remote_post( self::ENDPOINT, array(
			'timeout' => 8, 'redirection' => 0, 'limit_response_size' => 4096,
			'headers' => array( 'Content-Type' => 'application/json', 'X-R72-Lead-Timestamp' => $timestamp, 'X-R72-Lead-Signature' => $signature ),
			'body'    => $row['body'],
		) );
		if ( is_wp_error( $response ) ) {
			return 'transport_error';
		}
		$code = (int) wp_remote_retrieve_response_code( $response );
		if ( 200 !== $code ) {
			return 'http_' . $code;
		}
		$ack = json_decode( wp_remote_retrieve_body( $response ), true );
		if ( ! is_array( $ack ) || ( $ack['eventId'] ?? '' ) !== $row['event_id'] ) {
			return 'invalid_ack';
		}
		if ( 'accepted' === ( $ack['status'] ?? '' ) ) {
			return '';
		}
		return 'needs_review' === ( $ack['status'] ?? '' ) ? 'receiver_needs_review' : 'invalid_ack';
	}

	public static function counts() {
		if ( '1' !== get_option( self::SCHEMA ) ) {
			return array();
		}
		global $wpdb;
		$table = self::table();
		return array_column( (array) $wpdb->get_results( "SELECT status, COUNT(*) AS count FROM {$table} GROUP BY status", ARRAY_A ), 'count', 'status' );
	}

	public static function retry_review() {
		$settings = self::settings();
		if ( ! $settings['enabled'] || ! self::has_secret() || '1' !== get_option( self::SCHEMA ) ) {
			return;
		}
		global $wpdb;
		$table = self::table();
		list( $scope, $scope_args ) = self::queue_scope( $settings );
		$wpdb->query( $wpdb->prepare( "UPDATE {$table} SET status='pending',attempts=0,available_at=%d,claim_id='',last_error=''
			WHERE status='review' AND {$scope}", array_merge( array( time() ), $scope_args ) ) );
	}
}
