<?php

declare(strict_types=1);

use Crosswind\WordPress\BlockInventory;

require __DIR__ . '/../src/BlockInventory.php';

// These fixtures mirror parse_blocks() and WP_Post. No CMS bootstrap or network required.
function get_post(int $id): ?object
{
  $GLOBALS['reads'][] = $id;
  return $GLOBALS['patterns'][$id] ?? null;
}

function check(bool $condition, string $message): void
{
  if (!$condition) throw new RuntimeException($message);
}

function rejects(callable $call, string $reason): void
{
  try {
    $call();
  } catch (RuntimeException | InvalidArgumentException $error) {
    check(str_contains($error->getMessage(), $reason), "Expected {$reason}, got {$error->getMessage()}");
    check(!str_contains($error->getMessage(), 'PRIVATE'), 'A diagnostic leaked a private value.');
    return;
  }
  throw new RuntimeException("Expected failure for {$reason}.");
}

function reference(int $id): array
{
  return ['blockName' => 'core/block', 'attrs' => ['ref' => $id], 'innerBlocks' => []];
}

function post(int $id, string $type = 'wp_block'): object
{
  return (object) [
    'ID' => $id, 'post_type' => $type, 'post_status' => 'publish', 'post_password' => '',
    'post_title' => 'PRIVATE title', 'post_content' => 'PRIVATE body', 'post_author' => 12,
  ];
}

$page = post(4, 'page');
$reads = [];
$patterns = [8 => post(8), 9 => post(9)];
$trees = [
  4 => [
    ['blockName' => null, 'innerHTML' => '<p class="PRIVATE">PRIVATE prose</p>'],
    [
      'blockName' => 'core/group',
      'attrs' => ['className' => "p-8\nflex\u{FEFF}flex", 'notes' => 'PRIVATE'],
      'innerBlocks' => [
        ['blockName' => 'core/paragraph', 'attrs' => [], 'innerHTML' => '<p class="PRIVATE">Text</p>'],
        reference(8), reference(8),
      ],
    ],
    ['blockName' => 'acf/hero', 'attrs' => [
      'className' => 'p-8 md:mt-[37px]', 'data' => ['layout' => 'wide+dark', 'bio' => 'PRIVATE'],
    ]],
  ],
  8 => [
    ['blockName' => 'acf/hero', 'attrs' => [
      'data' => ['layout' => 'compact', 'classes' => 'lg:flex 0', 'secret' => 'PRIVATE'],
    ]],
    reference(9),
  ],
  9 => [['blockName' => 'core/button', 'attrs' => ['className' => 'text-white']]],
];
$parse = static fn (object $post): array => $GLOBALS['trees'][$post->ID];
$inventory = new BlockInventory($parse);
$expected = [
  'id' => '4', 'type' => 'page',
  'blocks' => ['acf/hero', 'core/button', 'core/group', 'core/paragraph'],
  'candidates' => ['flex', 'md:mt-[37px]', 'p-8', 'text-white'],
];
check($inventory->document($page) === $expected, 'The default projection only exports renderer names and className tokens.');
check($reads === [8, 9], 'Each reachable reusable block is read once per document.');

$custom = new BlockInventory($parse, ['data.classes', 'className'], ['data.layout']);
$expected['candidates'] = ['0', 'flex', 'lg:flex', 'md:mt-[37px]', 'p-8', 'text-white'];
$expected['variants'] = ['acf/hero' => ['compact', 'wide+dark']];
check($custom->document($page) === $expected, 'Only explicitly selected field paths contribute classes and variants.');
check(!str_contains(json_encode($custom->document($page), JSON_THROW_ON_ERROR), 'PRIVATE'), 'Payload excludes markup and private fields.');
check((new BlockInventory($parse, []))->document($page)['candidates'] === [], 'An empty class allowlist collects no tokens.');

$adapted = new BlockInventory(static fn (object $post): array => $post->ID === 4
  ? [['name' => 'hero', 'attrs' => ['variant' => 'primary'], 'children' => [reference(9)]]]
  : [['name' => 'button', 'attrs' => ['utility' => 'px-3']]], ['utility'], ['variant']);
check($adapted->document($page) === [
  'id' => '4', 'type' => 'page', 'blocks' => ['button', 'hero'], 'candidates' => ['px-3'],
  'variants' => ['hero' => ['primary']],
], 'Custom parsers also handle nested synced patterns.');

$trees[9] = [reference(8)];
rejects(fn () => $inventory->document($page), 'cycle through 8');
$trees[9] = [reference(9)];
rejects(fn () => $inventory->document($page), 'cycle through 9');
$trees[9] = [['blockName' => 'core/button', 'attrs' => ['className' => 'text-blue-600']]];
check(in_array('text-blue-600', $inventory->document($page)['candidates'], true), 'Failed reads and older revisions do not leave cached inputs.');

foreach (['draft', 'private', 'pending', 'trash', 'future'] as $status) {
  $patterns[9]->post_status = $status;
  rejects(fn () => $inventory->document($page), 'Unresolved reusable block 9');
}
$patterns[9] = post(9);
$patterns[9]->post_password = 'PRIVATE password';
rejects(fn () => $inventory->document($page), 'Unresolved reusable block 9');
$patterns[9] = post(9, 'page');
rejects(fn () => $inventory->document($page), 'Unresolved reusable block 9');
unset($patterns[9]);
rejects(fn () => $inventory->document($page), 'Unresolved reusable block 9');
$draft = clone $page;
$draft->post_status = 'draft';
rejects(fn () => $inventory->document($draft), 'unavailable');

foreach (['*', 'data.*', '.class', 'data..class', '', 4] as $path) {
  rejects(fn () => new BlockInventory($parse, [$path]), 'explicit block attribute paths');
}
rejects(fn () => new BlockInventory($parse, [], ['variant' => 'layout']), 'list of block attribute paths');
foreach (['', 'PRIVATE prose', '<b>PRIVATE</b>', str_repeat('a', 65), 'dark++wide', 'wide+'] as $key) {
  $trees[4] = [['blockName' => 'acf/hero', 'attrs' => ['data' => ['layout' => $key]]]];
  rejects(fn () => $custom->document($page), 'short variant key in attrs.data.layout');
}
foreach ([null, 7, ['PRIVATE']] as $value) {
  $trees[4] = [['blockName' => 'acf/hero', 'attrs' => ['className' => $value]]];
  rejects(fn () => $inventory->document($page), 'string in attrs.className');
}
$trees[4] = [['blockName' => 'acf/hero', 'attrs' => ['className' => '<p>PRIVATE</p>']]];
rejects(fn () => $inventory->document($page), 'CSS classes');
$trees[4] = [['blockName' => 'acf/hero', 'attrs' => ['data' => 'PRIVATE']]];
rejects(fn () => $custom->document($page), 'Invalid path');
$trees[4] = [['blockName' => 'core/block', 'attrs' => []]];
rejects(fn () => $inventory->document($page), 'Invalid reusable block reference');
$trees[4] = [['attrs' => ['className' => 'flex']]];
rejects(fn () => $inventory->document($page), 'Invalid block name');
foreach ([['innerBlocks' => 'PRIVATE'], ['attrs' => null], ['innerBlocks' => null]] as $invalid) {
  $trees[4] = [['blockName' => 'core/group'] + $invalid];
  rejects(fn () => $inventory->document($page), 'Invalid attributes or children');
}
$nested = [['blockName' => 'core/paragraph']];
for ($i = 0; $i < 129; $i++) $nested = [['blockName' => 'core/group', 'innerBlocks' => $nested]];
$trees[4] = $nested;
rejects(fn () => $inventory->document($page), '128 nested block levels');
$bad = new BlockInventory(static fn () => throw new RuntimeException('PRIVATE body'));
rejects(fn () => $bad->document($page), 'Block parser failed for WordPress post 4');

echo "WordPress block inventory checks passed.\n";
