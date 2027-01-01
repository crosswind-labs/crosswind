<?php
declare(strict_types=1);
require __DIR__ . '/../src/Catalog.php';
require __DIR__ . '/../src/BlockInventory.php';
require __DIR__ . '/../src/InventoryChanges.php';
use Crosswind\WordPress\Catalog;
use Crosswind\WordPress\InventoryChanges;

// Exercise the real REST callback, including public visibility and scope checks.
define('ABSPATH', '/srv/public/wp/');
$site = 7; $options = []; $actions = []; $routes = []; $queries = []; $parsed = [];
function check(bool $ok, string $reason): void { if (!$ok) throw new RuntimeException($reason); }
function home_url() { return 'https://example.org/blog'; }
function get_current_blog_id() { return $GLOBALS['site']; }
function wp_upload_dir() { return ['basedir' => '/srv/public/uploads', 'baseurl' => 'https://example.org/uploads']; }
function wp_is_post_revision($id) { return $id === 99; }
function wp_is_post_autosave($id) { return false; }
function wp_cache_delete(...$args) {}
function wp_cache_get(...$args) { return false; }
function wp_json_encode($value) { return json_encode($value); }
function wp_next_scheduled(...$args) { return true; }
function add_filter(...$args) {}
function add_action($hook, $callback, ...$args) { $GLOBALS['actions'][$hook] = $callback; }
function register_rest_route($namespace, $path, $route) { $GLOBALS['routes'][$path] = $route; }
function add_option($name, $value, ...$rest) { $GLOBALS['options'][$name] ??= $value; }
function update_option($name, $value, $autoload) { check($autoload === false, 'Do not autoload inventory changes'); $GLOBALS['options'][$name] = $value; }
function get_option($name, $fallback = false) { return $GLOBALS['options'][$name] ?? $fallback; }
function get_post_types($q) { return ['page','post','attachment']; }
function get_post($id) { return $GLOBALS['posts'][$id] ?? null; }
function has_blocks($text) { return $text !== ''; }
function get_posts($q) {
  $GLOBALS['queries'][] = $q;
  return array_values(array_filter($GLOBALS['posts'], static fn($p) =>
    in_array($p->post_type, $q['post_type'], true) &&
    (!isset($q['post__in']) || in_array($p->ID, $q['post__in'], true))));
}
function rest_ensure_response($data) {
  return new class($data) {
    public array $headers = [];
    public function __construct(public array $data) {}
    public function header($k, $v) { $this->headers[$k] = $v; }
  };
}
class WP_Error {
  public function __construct(public string $code, $message, public array $data) {}
}
function postFixture(int $id, string $type = 'page'): object {
  return (object) ['ID'=>$id, 'post_type'=>$type, 'post_content'=>'p-2', 'post_status'=>'publish', 'post_password'=>''];
}
$posts = [1=>postFixture(1), 2=>postFixture(2), 3=>postFixture(3), 5=>postFixture(5, 'wp_block')];
$wpdb = new class {
  public string $options = 'wp_options';
  public string $last_error = '';
  public function prepare($sql, ...$args) { return $args; }
  public function get_var($args) { return $GLOBALS['options'][$args[0]] ?? null; }
  public function query($args) {
    if (in_array($args[0], ['crosswind_managed_sequence', 'crosswind_inventory_sequence'], true)) {
      $GLOBALS['options'][$args[0]] ??= $args[1];
      return 1;
    }
    if ($args[0] === 'crosswind_catalog_pending') {
      $GLOBALS['options'][$args[0]] = $args[1];
      return 1;
    }
    [$minimum, $key] = $args;
    $GLOBALS['options'][$key] = (string)max((int)get_option($key) + 1, $minimum);
    return 1;
  }
  public function get_results($args) {
    $rows = [];
    foreach (array_reverse($args) as $k) if (get_option($k)) $rows[] = (object)['option_name'=>$k,'option_value'=>get_option($k)];
    return $rows;
  }
};
function readInventory(?string $cursor = null, bool $optIn = true, bool $unpublished = false) {
  $request = new class($cursor, $optIn, $unpublished) {
    public function __construct(private ?string $cursor, private bool $optIn, private bool $unpublished) {}
    public function get_header($name) {
      return match($name) {
        'X-Crosswind-Token' => str_repeat('k', 48),
        'X-Crosswind-Inventory' => $this->optIn ? 'wordpress-v1' : null,
        'X-Crosswind-Base' => $this->cursor,
      };
    }
    public function get_param($name) { return $this->unpublished; }
  };
  $route = $GLOBALS['routes']['/catalog'];
  if (!$route['permission_callback']($request)) return new WP_Error('forbidden', 'Wrong site.', ['status' => 403]);
  return $route['callback']($request);
}
function baseOf(object $result): string { return $result->headers['X-Crosswind-Inventory']; }
$catalog = Catalog::make()->site('example')->token(str_repeat('k', 48))
  ->managed('https://cloud.example.com', 'demo', 'staging', 'cw_' . str_repeat('b',32) . '.' . str_repeat('c',43), home_url())
  ->incremental('theme-1')->blockParser(static function($p) {
    $GLOBALS['parsed'][] = $p->ID;
    if (!empty($GLOBALS['race'])) $GLOBALS['catalog']->changed(1);
    return [['attrs'=>['className'=>$p->post_content]]];
  })->register();
$actions['rest_api_init']();
$first = readInventory();
check(count($first->data['documents']) === 3, 'initial complete inventory');
check($first->headers['Cache-Control'] === 'private, no-store', 'do not cache a patch');
check(readInventory(null,true,true)->data['status'] === 400, 'never serve drafts');
$cursor = baseOf($first);
$parsed = [];
$catalog->changed(2);
$catalog->changed(2);
$catalog->changed(99);
$posts[2]->post_content = 'mt-[317px]';
$patch = readInventory($cursor);
check($parsed === [2] && end($queries)['post__in'] === [2], 'only parse the changed post once');
check($patch->data['base'] === $cursor && $patch->data['snapshot']['sourceSequence'] === 3, 'revision range');
check($patch->data['snapshot']['documents'][0]['blocks'][0]['attrs']['className'] === 'mt-[317px]', 'fresh classes');
$legacy = readInventory($cursor,false);
check($legacy->data === $catalog->snapshot() && !isset($legacy->headers['X-Crosswind-Inventory']), 'unnegotiated request stays complete');
$cursor = baseOf($patch);
$posts[1]->post_password = 'protected';
$posts[2]->post_status = 'draft';
$deleted = $posts[3]; unset($posts[3]);
$catalog->changed(2); $catalog->changed(1); $actions['deleted_post'](3, $deleted);
$removal = readInventory($cursor);
check($removal->data['removed'] === [1,2,3] && !$removal->data['snapshot']['documents'], 'visibility changes and permanent deletion');
$cursor = baseOf($removal);
$posts[2]->post_status = 'publish';
$catalog->changed(2);
$restore = readInventory($cursor);
check(array_column($restore->data['snapshot']['documents'],'id') === [2], 'republish');
$cursor = baseOf($restore);
$catalog->changed(5);
check(isset(readInventory($cursor)->data['documents']), 'reusable blocks force complete collection');
$prior = baseOf(readInventory());
$catalog->changed(2);
check(isset(readInventory(str_repeat('0',64).'.8')->data['documents']), 'foreign schema forces a fresh read');
$site = 8; $catalog->changed(2);
check(readInventory($prior)->data['status'] === 403, 'multisite switch cannot read another blog');
$site = 7;
$race = true;
check(readInventory($prior)->data['status'] === 503, 'concurrent edit invalidates collection');
$race = false;
$prior = baseOf(readInventory());
$actions['wp_after_insert_post'](2, $posts[2], true, postFixture(2, 'wp_block'));
check(isset(readInventory($prior)->data['documents']), 'type conversion invalidates shared references');
$prior = baseOf(readInventory());
$catalog->resync(234);
check(isset(readInventory($prior)->data['documents']), 'restored database requires a complete read');
$journal = new InventoryChanges('theme-1',7);
$tag = $journal->scope('example',['page'],false);
$journal->record(320,322,2,$tag,null);
check($journal->changedIds("$tag.321",$tag,322) === null, 'ambiguous overlapping writes leave a gap');
for ($i=401; $i<=465; $i++) $journal->record($i-1,$i,2,$tag,null);
check($journal->changedIds("$tag.400",$tag,465) === null, 'history is bounded');
check($journal->changedIds("$tag.401",$tag,465) === [2], '64 events can coalesce');
check($journal->changedIds("$tag.400",$tag,401) === null, 'overwritten slot is never reused');
// The normalized projection must never inherit a raw inventory cursor.
$register = static function (array $fields = ['className']) {
  $catalog = Catalog::make()->site('example')->token(str_repeat('k',48))
    ->managed('https://cloud.example.com', 'demo', 'staging', 'cw_' . str_repeat('b',32) . '.' . str_repeat('c',43), home_url())
    ->incremental('theme-1')->inventory($fields)
    ->blockParser(static fn($p) => [['blockName'=>'acme/hero','attrs'=>['className'=>$p->post_content], 'innerHTML'=>'private body']])
    ->register();
  $GLOBALS['actions']['rest_api_init']();
  return $catalog;
};
$cursor = baseOf(readInventory());
$normalized = $register();
$normalized->changed(2);
$full = readInventory($cursor);
check($full->data === $normalized->snapshot() && !isset($full->data['uploads']), 'schema change requires a normalized full snapshot');
$posts[2]->post_content = 'py-8';
$normalized->changed(2);
$delta = readInventory(baseOf($full));
check($delta->data['snapshot'] === $normalized->snapshot(), 'the sole visible post is identical in both projections');
check($delta->data['snapshot']['documents'] === [
  ['id'=>'2', 'type'=>'page', 'blocks'=>['acme/hero'], 'candidates'=>['py-8']],
], 'normalized patch contains no body, raw attributes or protected posts');
$posts[2]->post_status = 'draft';
$normalized->changed(2);
$removed = readInventory(baseOf($delta));
check($removed->data['removed'] === [2] && !$removed->data['snapshot']['documents'], 'normalized removals use numeric IDs');
$fieldsChanged = $register(['spacing']);
$fieldsChanged->changed(2);
check(isset(readInventory(baseOf($removed))->data['documents']), 'changing the allowed fields starts a new snapshot');

require __DIR__ . '/../src/StyleInventory.php';
$blocks = [[
  'name'=>'core/paragraph', 'attrs'=>['content'=>'Text', 'className'=>'m-2'],
  'innerBlocks'=>[['name'=>'core/heading','attrs'=>['content'=>'<i CLASS="p-4">Text</i>']]],
  'data'=>['stats'=>[['label'=>'A<br/>B<br class="x"/>', 'url'=>'<br/>']]],
]];
$styles = \Crosswind\WordPress\StyleInventory::project($blocks);
check($blocks[0]['attrs']['content'] === 'Text', 'the full inventory stays intact');
check($styles[0]['attrs'] === ['content'=>'', 'className'=>'m-2'], 'omit only non-style prose');
check($styles[0]['innerBlocks'] === $blocks[0]['innerBlocks'], 'keep inline classes');
check($styles[0]['data']['stats'][0] === ['label'=>'A<br />B<br class="x"/>', 'url'=>'<br/>'], 'normalize only bare label breaks');
check(\Crosswind\WordPress\StyleInventory::project($styles) === $styles, 'stable style fingerprint');

$posts[2]->post_status = 'publish';
$plainBase = baseOf(readInventory());
$catalog = Catalog::make()->site('example')->token(str_repeat('k', 48))
  ->managed('https://cloud.example.com', 'demo', 'staging', 'cw_' . str_repeat('b',32) . '.' . str_repeat('c',43), home_url())
  ->incremental('theme-1')->styleInventory()->blockParser(static fn($p) => $blocks)->register();
$actions['rest_api_init']();
$styled = readInventory($plainBase);
check(isset($styled->data['documents']) && baseOf($styled) !== $plainBase, 'projection changes invalidate the old cursor');
check($styled->headers['X-Crosswind-Documents'] === 'styles-v1', 'negotiate style documents');
check(!isset(readInventory(null, false)->headers['X-Crosswind-Documents']), 'ordinary reads stay standalone');
$catalog->changed(2);
$patch = readInventory(baseOf($styled));
check($patch->data['snapshot']['documents'][0]['blocks'] === $styles, 'delta and full block projections agree');
$connection = static fn() => Catalog::make()->site('example')->token(str_repeat('k', 48))
  ->managed('https://cloud.example.com', 'demo', 'staging', 'cw_' . str_repeat('b',32) . '.' . str_repeat('c',43), home_url())
  ->incremental('theme-1');
foreach ([fn() => $connection()->inventory()->styleInventory(), fn() => $connection()->styleInventory()->inventory()] as $configure) {
  try {
    $configure();
    throw new RuntimeException('Do not advertise styles-v1 for normalized documents.');
  } catch (LogicException $expected) {
    check(str_contains($expected->getMessage(), 'Choose'), 'Expected an explicit projection conflict.');
  }
}
// Standalone Host keeps the existing event, revision and manifest contract.
$managedSequence = get_option('crosswind_managed_sequence');
$managedSlots = array_filter($options, fn($key) => str_starts_with($key, 'crosswind_inventory_change_'), ARRAY_FILTER_USE_KEY);
$host = Catalog::make()->site('example')->token(str_repeat('k', 48))
  ->workerUrl('https://host.example.org/api/events/team/blog')->publishing()
  ->incremental('theme-1')->styleInventory()->blockParser(static fn($p) => $blocks)->register();
$actions['rest_api_init']();
$full = readInventory();
check($full->data['publishing'] && $full->data['contentRevision'] === 'inventory-1', 'Host owns this revision');
check(isset($routes['/catalog/manifest']), 'Host commits manifests through the catalog');
$host->changed(2);
$delta = readInventory(baseOf($full));
check($delta->data['snapshot']['contentRevision'] === 'inventory-2', 'Host delta advances the revision');
check(array_column($delta->data['snapshot']['documents'], 'id') === [2], 'Host reparses only the changed post');
$posts[2]->post_status = 'draft';
$host->changed(2);
$removed = readInventory(baseOf($delta));
check($removed->data['removed'] === [2], 'Host removes drafts');
check(isset(readInventory(null, false)->data['documents']), 'old workers keep full reads');
$host->resync(100);
check(isset(readInventory(baseOf($removed))->data['documents']), 'resync forces a full inventory');
check(get_option('crosswind_managed_sequence') === $managedSequence, 'Host does not advance Cloud');
check($managedSlots === array_filter($options, fn($key) => str_starts_with($key, 'crosswind_inventory_change_'), ARRAY_FILTER_USE_KEY), 'Host and Cloud journals are isolated');
echo "Incremental inventory tests passed.\n";
