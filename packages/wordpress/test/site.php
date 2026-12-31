<?php

declare(strict_types=1);

use Crosswind\WordPress\Catalog;

// This check writes to a disposable WordPress installation. It never calls a service.
if (!defined('WP_CLI') || !WP_CLI) exit;
if (DB_NAME !== 'cwtest' || home_url() !== 'https://cms.example.test'
  || !defined('WP_HTTP_BLOCK_EXTERNAL') || !WP_HTTP_BLOCK_EXTERNAL
  || !defined('DISABLE_WP_CRON') || !DISABLE_WP_CRON) {
  WP_CLI::error('Use a disposable cwtest database at https://cms.example.test with HTTP and WP-Cron disabled.');
}

require_once __DIR__ . '/../src/Catalog.php';
require_once __DIR__ . '/../src/BlockInventory.php';

$verify = static function (bool $passed, string $message): void {
  if (!$passed) WP_CLI::error($message);
};
$deliveries = [];
$offline = false;
add_filter('pre_http_request', static function ($response, $request, $url) use (&$offline, &$deliveries) {
  if ($url !== 'https://api.example.test/v1/orgs/example/sites/example/environments/test/events') {
    return new WP_Error('unexpected_request');
  }
  $deliveries[] = json_decode($request['body'], true, flags: JSON_THROW_ON_ERROR)['sequence'];
  if ($offline) return new WP_Error('offline');
  return ['response' => ['code' => 202], 'headers' => [], 'cookies' => [], 'body' => '{"generation":1}'];
}, 1, 3);

$insert = static function (string $type, string $body): int {
  $id = wp_insert_post([
    'post_type' => $type, 'post_status' => 'publish', 'post_title' => 'Inventory check',
    'post_content' => wp_slash($body),
  ], true);
  if (is_wp_error($id)) WP_CLI::error($id->get_error_message());
  return $id;
};
if (!$args) {
  $pattern = $insert('wp_block', '<!-- wp:acme/hero {"className":"lg:py-24","layout":"wide"} -->private body<!-- /wp:acme/hero -->');
  $page = $insert('page', '<!-- wp:block {"ref":' . $pattern . '} /-->');
}
$catalog = Catalog::make()
  ->site('example')
  ->postTypes(['page'])
  ->inventory(variantFields: ['layout'])
  ->token(str_repeat('r', 48))
  ->managed('https://api.example.test', 'example', 'test', 'cw_' . str_repeat('a', 32) . '.' . str_repeat('b', 43), home_url())
  ->register();

// Use separate WP-CLI processes so each writer has its own request-local cache.
if ($args === ['state']) {
  $snapshot = $catalog->snapshot();
  WP_CLI::line(wp_json_encode([
    'sequence' => $snapshot['sourceSequence'],
    'pages' => count($snapshot['documents']),
    'pending' => (bool) get_option('crosswind_catalog_pending'),
  ]));
  return;
}
if ($args === ['write']) {
  for ($i = 0; $i < 20; $i++) {
    $insert('page', '<!-- wp:acme/hero {"className":"text-lg"} /-->');
    $catalog->notify();
  }
  return;
}
if ($args) WP_CLI::error('Choose state, write or no arguments for the save and retry checks.');

$times = [];
for ($i = 0; $i < 33; $i++) {
  $start = hrtime(true);
  $saved = wp_update_post(['ID' => $page, 'post_title' => 'Edition ' . $i], true);
  $catalog->notify();
  if ($i >= 2) $times[] = (hrtime(true) - $start) / 1e6;
  $verify($saved === $page && !get_option('crosswind_catalog_pending'), 'A save was not acknowledged.');
}
$verify(count($deliveries) === 33, 'Missing or duplicate notifications.');
for ($i = 1; $i < count($deliveries); $i++) {
  $verify($deliveries[$i] > $deliveries[$i - 1], 'The database sequence did not advance.');
}
$snapshot = $catalog->snapshot();
$documents = array_column($snapshot['documents'], null, 'id');
$doc = $documents[$page] ?? [];
$verify(($doc['blocks'] ?? []) === ['acme/hero']
  && $doc['variants']['acme/hero'] === ['wide'] && $doc['candidates'] === ['lg:py-24'], 'Incorrect pattern projection.');
$verify(!str_contains(wp_json_encode($doc), 'private body'), 'Unexpected post content.');

$offline = true;
wp_update_post(['ID' => $page, 'post_status' => 'draft']);
$catalog->notify();
$verify((bool) get_option('crosswind_catalog_pending'), 'A failed notification was lost.');
$updated = $catalog->snapshot();
$verify(!in_array((string) $page, array_column($updated['documents'], 'id'), true)
  && $updated['sourceSequence'] > $snapshot['sourceSequence'], 'An unpublished post remained in the inventory.');
$offline = false;
do_action('crosswind_catalog_retry');
do_action('crosswind_catalog_retry');
$verify(!get_option('crosswind_catalog_pending') && count($deliveries) === 35
  && $deliveries[33] === $deliveries[34], 'Retry did not replay exactly the outstanding sequence.');
$target = $updated['sourceSequence'] + 100;
$catalog->resync($target);
$verify($catalog->snapshot()['sourceSequence'] >= $target, 'Restore did not advance the sequence.');
$catalog->notify();
sort($times);
WP_CLI::success(sprintf('31 saves with a stub receiver. Median %.2f ms, p95 %.2f ms.', $times[15], $times[29]));
