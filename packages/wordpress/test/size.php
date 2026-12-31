<?php

declare(strict_types=1);

use Crosswind\WordPress\Catalog;

require_once __DIR__ . '/../src/Catalog.php';
require_once __DIR__ . '/../src/BlockInventory.php';

// Use many small records and a realistic post body. Retaining post objects
// between pages would cost over 100 MiB before encoding the inventory.
function get_current_blog_id(): int { return 7; }
function wp_json_encode(mixed $value): string { return json_encode($value, JSON_THROW_ON_ERROR); }
function get_posts(array $options): array
{
  global $total, $queries;
  $queries++;
  $limit = $options['numberposts'];
  if ($limit <= 0 || $limit > 100 || $options['post_status'] !== ['publish'] || $options['has_password'] !== false) {
    throw new RuntimeException('Expected a bounded page of public posts.');
  }
  $posts = [];
  for ($id = $options['offset'] + 1; $id <= min($options['offset'] + $limit, $total); $id++) {
    $posts[] = (object) [
      'ID' => $id, 'post_type' => 'page', 'post_status' => 'publish',
      'post_password' => '', 'post_content' => str_repeat('private body', 800),
    ];
  }
  return $posts;
}

$catalog = Catalog::make()
  ->site('example')
  ->postTypes(['page'])
  ->inventory(variantFields: ['layout'])
  ->blockParser(static fn (object $post): array => [[
    'blockName' => 'acme/hero',
    'attrs' => [
      'className' => 'grid lg:py-24 ' . implode(' ', array_map(static fn ($i) => "text-[{$i}px]", range(10, 24))),
      'layout' => 'wide',
    ],
    'innerHTML' => $post->post_content,
  ]]);

$queries = 0;
$total = 1;
$sample = $catalog->snapshot(sourceSequence: 42);
$size = strlen(wp_json_encode($sample['documents'][0])) + 1;
$total = (int) floor(4 * 1024 * 1024 / ($size + 5));
$queries = 0;
$started = hrtime(true);
$snapshot = $catalog->snapshot(sourceSequence: 42);
$bytes = strlen(wp_json_encode($snapshot));
if (count($snapshot['documents']) !== $total || $queries < 100 || $bytes < 3.8 * 1024 * 1024 || $bytes > 4 * 1024 * 1024) {
  throw new RuntimeException('Expected a complete, paged inventory just below the transport limit.');
}
printf("Collected %d documents in %d queries, %d bytes, %.1f ms, %d bytes peak PHP memory.\n",
  $total, $queries, $bytes, (hrtime(true) - $started) / 1e6, memory_get_peak_usage(true));
unset($snapshot);

$total += 500;
try {
  $catalog->snapshot(sourceSequence: 43);
  throw new RuntimeException('An oversized inventory must fail without returning a partial result.');
} catch (LengthException) {
  echo "Oversized inventory rejected.\n";
}
