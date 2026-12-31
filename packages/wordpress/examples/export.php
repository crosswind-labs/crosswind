<?php

declare(strict_types=1);

use Crosswind\WordPress\Catalog;

// Run with WP-CLI on a fixed copy of the site. This does not register any hooks.
if (!defined('WP_CLI') || !WP_CLI) exit;
if (count($args) !== 2 || !preg_match('/^[1-9][0-9]{0,15}$/D', $args[1])) {
  WP_CLI::error('Pass the site identifier and a positive source sequence.');
}
$snapshot = Catalog::make()
  ->site($args[0])
  ->inventory()
  ->snapshot(sourceSequence: (int) $args[1]);

$json = wp_json_encode($snapshot);
if ($json === false) WP_CLI::error('Could not encode the complete inventory.');
WP_CLI::line($json);
