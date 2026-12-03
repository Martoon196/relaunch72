<?php
/** Opt-in Lead Capture for the selected Thrive API form. */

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

	public static function init() {
		add_action( 'tcb_api_form_submit', array( __CLASS__, 'capture' ), 10, 1 );
		add_action( 'wp_enqueue_scripts', array( __CLASS__, 'enqueue_phone_format' ) );
		add_action( self::CRON, array( __CLASS__, 'deliver' ) );
		add_filter( 'cron_schedules', array( __CLASS__, 'schedules' ) );
		add_action( 'init', array( __CLASS__, 'schedule' ) );
	}

	public static function settings() {
		return wp_parse_args( get_option( self::OPTION, array() ), array(
			'enabled' => false, 'form_path' => '', 'form_id' => '', 'email_path' => '',
			'name_path' => '', 'phone_path' => '', 'pilot_email' => '', 'phone_format_element' => '',
		) );
	}

	/** The DOM element ID and flat input name identify the public Thrive field. */
	private static function valid_phone_format( $element, $field ) {
		return is_string( $element ) && 1 === preg_match( '/^[a-zA-Z][a-zA-Z0-9_-]{0,99}$/D', $element )
			&& is_string( $field ) && 1 === preg_match( '/^[a-zA-Z0-9_-]{1,120}$/D', $field );
	}

	public static function enqueue_phone_format() {
		$settings = self::settings();
		if ( ! self::valid_phone_format( $settings['phone_format_element'], $settings['phone_path'] ) ) {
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
		$phone_format_element = $settings['phone_format_element'] ?? '';
		if ( ( '' !== $settings['form_id'] && ! preg_match( '/^[a-zA-Z0-9_-]{1,100}$/D', $settings['form_id'] ) )
			|| ( '' !== $settings['pilot_email'] && ! is_email( $settings['pilot_email'] ) )
			|| ( '' !== $phone_format_element && ! self::valid_phone_format( $phone_format_element, $settings['phone_path'] ) ) ) {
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
		if ( $settings['enabled'] && ( '' === $settings['form_path'] || '' === $settings['form_id'] || '' === $settings['email_path']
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

	public static function capture( $post ) {
		$settings = self::settings();
		if ( ! $settings['enabled'] || ! is_array( $post ) || '1' !== get_option( self::SCHEMA )
			|| self::mapped_value( $post, $settings['form_path'] ) !== $settings['form_id'] || ! self::has_secret() ) {
			return;
		}
		$email = strtolower( trim( self::mapped_value( $post, $settings['email_path'] ) ) );
		if ( strlen( $email ) > 320 || ! is_email( $email ) || ( '' !== $settings['pilot_email'] && $email !== $settings['pilot_email'] ) ) {
			return;
		}
		$lead = array( 'email' => $email, 'name' => self::limit( self::mapped_value( $post, $settings['name_path'] ), 180 ),
			'phone' => self::limit( self::mapped_value( $post, $settings['phone_path'] ), 80 ) );
		$id   = wp_generate_uuid4();
		$at   = time();
		$site = R72Pub_Settings::site_id();
		$body = wp_json_encode( array( 'eventId' => $id, 'type' => 'wordpress.lead.submitted', 'occurredAt' => gmdate( 'Y-m-d\TH:i:s.000\Z', $at ),
			'siteId' => $site, 'formId' => $settings['form_id'], 'lead' => $lead ) );
		if ( false === $body ) {
			return;
		}
		$dedupe = hash_hmac( 'sha256', wp_json_encode( array( $site, $settings['form_id'], $lead, intdiv( $at, 900 ) ) ), wp_salt( 'auth' ) );
		global $wpdb;
		$table = self::table();
		// The unique key serialises identical submissions in the same 15-minute window.
		$previous = $wpdb->suppress_errors( true );
		try {
			$saved = $wpdb->query( $wpdb->prepare( "INSERT INTO {$table} (event_id,dedupe_key,form_id,email_hash,body,status,available_at)
				VALUES (%s,%s,%s,%s,%s,'pending',%d) ON DUPLICATE KEY UPDATE event_id=event_id",
				$id, $dedupe, $settings['form_id'], hash( 'sha256', $email ), $body, $at ) );
		} finally {
			$wpdb->suppress_errors( $previous );
		}
		if ( false === $saved ) {
			set_transient( 'r72pub_lead_capture_save_failed', 1, DAY_IN_SECONDS );
		}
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
		$pilot = '' === $settings['pilot_email'] ? '' : hash( 'sha256', $settings['pilot_email'] );
		$rows  = $wpdb->get_results( $wpdb->prepare( "SELECT event_id,body,attempts FROM {$table}
			WHERE status='pending' AND available_at<=%d AND form_id=%s AND (%s='' OR email_hash=%s)
			ORDER BY available_at,event_id LIMIT 5", $now, $settings['form_id'], $pilot, $pilot ), ARRAY_A );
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
		$pilot = '' === $settings['pilot_email'] ? '' : hash( 'sha256', $settings['pilot_email'] );
		$wpdb->query( $wpdb->prepare( "UPDATE {$table} SET status='pending',attempts=0,available_at=%d,claim_id='',last_error=''
			WHERE status='review' AND form_id=%s AND (%s='' OR email_hash=%s)", time(), $settings['form_id'], $pilot, $pilot ) );
	}
}
