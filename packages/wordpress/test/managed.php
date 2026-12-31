<?php

declare(strict_types=1);

use Crosswind\WordPress\Catalog;

require __DIR__ . '/../src/BlockInventory.php';
require __DIR__ . '/../src/Catalog.php';

// Simulate WordPress requests with per-blog storage. No outbound requests or live posts.
const OBJECT_K = 'OBJECT_K';
const HOME = 'https://cms.example.com/blog';
const API = 'https://api.example.com';
const MANAGED_OUTBOX = 'crosswind_managed_catalog_pending';
const OUTBOX = 'crosswind_catalog_pending';
const SEQUENCE = 'crosswind_managed_sequence';
const CRON = 'crosswind_catalog_retry';

function check(bool $condition, string $message): void
{
  if (!$condition) throw new RuntimeException($message);
}

function rejects(callable $run, string $type, string $detail = ''): void
{
  try {
    $run();
  } catch (Throwable $error) {
    if ($error instanceof $type && str_contains($error->getMessage(), $detail)) return;
    throw $error;
  }
  throw new RuntimeException("Expected {$type} containing {$detail}.");
}

class WP_Error
{
  public function __construct(public string $code, public string $message, public array $data = []) {}
}
class Response
{
  public array $headers = [];
  public function __construct(public array $data) {}
  public function header($name, $value): void { $this->headers[$name] = $value; }
}
function rest_ensure_response($value): Response { return new Response($value); }
function get_current_blog_id(): int { return $GLOBALS['blog']; }
function home_url(): string { return $GLOBALS['home']; }
function wp_get_environment_type(): string { return $GLOBALS['environment'] ?? 'production'; }
function maybe_serialize(array $value): string { return serialize($value); }
function maybe_unserialize(?string $raw): mixed { return $raw === null ? null : unserialize($raw, ['allowed_classes' => false]); }
function add_option($name, $value, ...$rest): bool
{
  if (isset($GLOBALS['db'][get_current_blog_id()][$name])) return false;
  return update_option($name, $value);
}
function update_option($name, $value, ...$rest): bool
{
  if (in_array($name, [OUTBOX, MANAGED_OUTBOX], true)) throw new RuntimeException('The outbox must be written atomically.');
  $GLOBALS['db'][get_current_blog_id()][$name] = $value;
  return true;
}
function get_option($name, $default = false): mixed
{
  return $GLOBALS['db'][get_current_blog_id()][$name] ?? $default;
}
function add_action($hook, $callback, ...$args): void { $GLOBALS['hooks'][$hook][] = $callback; }
function add_filter(...$args): void { add_action(...$args); }
function register_rest_route($name, $path, $handlers): void { $GLOBALS['routes'][$name . $path] = $handlers; }
function wp_is_post_revision($id): bool { return $id === 901; }
function wp_is_post_autosave($id): bool { return $id === 902; }
function wp_next_scheduled($hook): int|false { return $GLOBALS['cron'][get_current_blog_id()][$hook] ?? false; }
function wp_schedule_single_event($at, $hook): bool
{
  if ($GLOBALS['cronUnavailable'] ?? false) return false;
  $GLOBALS['cron'][get_current_blog_id()][$hook] = $at;
  return true;
}
function runCron(): void
{
  check(wp_next_scheduled(CRON) !== false, 'Retry should have been scheduled.');
  unset($GLOBALS['cron'][get_current_blog_id()][CRON]);
  $GLOBALS['hooks'][CRON][0]();
}
function get_post_types(...$args): array { return ['page', 'attachment']; }
function get_post($id): ?object { return $GLOBALS['posts'][$id] ?? null; }
function get_posts(array $query): array
{
  $GLOBALS['queries'][] = $query;
  $filtered = array_filter($GLOBALS['posts'], fn($post) =>
    in_array($post->post_status, $query['post_status'], true) &&
    in_array($post->post_type, $query['post_type'], true) &&
    (!isset($query['has_password']) || $post->post_password === ''));
  ksort($filtered);
  $page = array_slice($filtered, $query['offset'], $query['numberposts']);
  $page = array_map(fn($post) => clone $post, $page);
  if (isset($GLOBALS['duringRead'])) ($GLOBALS['duringRead'])($query['offset'], $page);
  return $page;
}
function has_blocks($content): bool { return $content !== '[]'; }
function parse_blocks($content): array { return json_decode($content, true, flags: JSON_THROW_ON_ERROR); }
function wp_upload_dir(): array { return ['basedir' => '/srv/public/uploads', 'baseurl' => HOME . '/uploads']; }
function wp_cache_get(...$args): bool { return false; }
function wp_cache_delete(...$args): void {}
function wp_json_encode($value): string|false { return json_encode($value); }
function wp_remote_post($url, $args): mixed
{
  $GLOBALS['requests'][] = [$url, $args];
  if (isset($GLOBALS['duringPost'])) ($GLOBALS['duringPost'])();
  return $GLOBALS['reply'] ?? ['code' => 202, 'body' => '{"generation":1}'];
}
function wp_remote_retrieve_response_code($response): int { return $response['code']; }
function wp_remote_retrieve_body($response): string { return $response['body']; }
function is_wp_error($response): bool { return $response instanceof WP_Error; }
define('ABSPATH', '/srv/public/wp/');

$wpdb = new class {
  public string $options = 'wp_options';
  public string $last_error = '';
  public function prepare($sql, ...$args): array { return [$sql, $args]; }
  public function get_var($query): ?string { return $GLOBALS['db'][get_current_blog_id()][$query[1][0]] ?? null; }
  public function get_results($query, $format): array
  {
    check($format === OBJECT_K && count($query[1]) === 2, 'Fetch the revision and pointer together.');
    $rows = [];
    foreach ($query[1] as $name) {
      $value = get_option($name, null);
      if ($value !== null) $rows[$name] = (object) ['option_value' => $value];
    }
    return $rows;
  }
  public function query($query): int|false
  {
    if (str_contains($query[0], 'ON DUPLICATE KEY UPDATE option_name = option_name')) {
      [$key, $initial] = $query[1];
      if (isset($GLOBALS['duringEnrollment'])) ($GLOBALS['duringEnrollment'])();
      if (get_option($key, null) !== null) return 0;
      update_option($key, $initial);
      return 1;
    }
    if (str_contains($query[0], ' AS revision')) {
      if (str_starts_with($query[0], 'INSERT')) {
        [$key, $next, $source, $value] = $query[1];
        $prior = null;
        check(str_contains($query[0], 'FOR UPDATE ON DUPLICATE KEY'), 'Protect simultaneous first publications.');
      } else {
        [$source, $next, $key, $prior, $value] = $query[1];
        check(str_contains($query[0], 'BINARY pointer.option_value') && str_contains($query[0], 'BINARY revision.option_value'),
          'Condition replacement on both the revision and prior pointer.');
      }
      if (isset($GLOBALS['duringPublish'])) ($GLOBALS['duringPublish'])();
      if (!empty($GLOBALS['storageFailure'])) return false;
      if (get_option($source) !== $value || get_option($key, null) !== $prior) return 0;
      update_option($key, $next);
      return 1;
    }
    if (in_array($query[1][0], [OUTBOX, MANAGED_OUTBOX], true)) {
      [$key, $initial, $updated] = $query[1];
      check(str_contains($query[0], 'ON DUPLICATE KEY UPDATE') && $initial === $updated,
        'A concurrent acknowledgement must not make a save disappear.');
      $GLOBALS['db'][get_current_blog_id()][$key] = $initial;
      return 1;
    }
    [$minimum, $key] = $query[1];
    $old = get_option($key, null);
    if ($old === null || !ctype_digit($old) || (int) $old >= 9007199254740991) return 0;
    update_option($key, (string) max((int) $old + 1, $minimum));
    return 1;
  }
  public function delete($table, $where, $formats): int
  {
    if (get_option($where['option_name']) !== $where['option_value']) return 0;
    unset($GLOBALS['db'][get_current_blog_id()][$where['option_name']]);
    return 1;
  }
};

function post(int $id, array $blocks = [], string $status = 'publish', string $type = 'page', string $password = ''): object
{
  return (object) [
    'ID' => $id, 'post_status' => $status, 'post_type' => $type, 'post_password' => $password,
    'post_title' => 'Private title', 'post_content' => wp_json_encode($blocks),
  ];
}
function paragraph(string $classes): array
{
  return ['blockName' => 'core/paragraph', 'attrs' => ['className' => $classes], 'innerHTML' => '<p>Private markup</p>'];
}
function connection(): Catalog
{
  return Catalog::make()->site('example')->token(str_repeat('r', 48))
    ->managed(API, 'org', 'staging', $GLOBALS['contentToken'], HOME);
}
function boot(): Catalog
{
  $GLOBALS['hooks'] = [];
  return connection()->inventory()->register();
}

$contentToken = 'cw_' . str_repeat('a', 32) . '.' . str_repeat('b', 43);
$blog = 7;
$home = HOME;
$hooks = $db = $queries = $requests = $cron = [];
$posts = [1 => post(1, [paragraph('p-8')])];

foreach ([['production', 'http://127.0.0.1:4311', true], ['local', 'http://127.0.0.1:4311', false], ['local', 'http://example.com', true]] as [$environment, $url, $optIn]) {
  rejects(fn() => Catalog::make()->site('example')->managed($url, 'org', 'staging', $contentToken, HOME, $optIn), InvalidArgumentException::class);
}
$environment = 'local';
Catalog::make()->site('example')->managed('http://127.0.0.1:4311', 'org', 'staging', $contentToken, 'http://127.0.0.1:8087', true);
$environment = 'production';
rejects(fn() => connection()->workerUrl('https://different.example.com'), LogicException::class);
rejects(fn() => connection()->site('other'), LogicException::class);

// Offline inventory uses the caller's source identity. Only projected styles affect its revision.
$offline = Catalog::make()->site('example')->inventory();
rejects(fn() => $offline->snapshot(), InvalidArgumentException::class);
rejects(fn() => $offline->snapshot(sourceSequence: 9007199254740992), InvalidArgumentException::class);
$export = $offline->snapshot(sourceSequence: 17);
check($export['sourceSequence'] === 17 && $export['publishing'] && $export['siteId'] === 7, 'An offline copy identifies the published inventory.');
$posts[1]->post_title = 'Edited title';
check($offline->snapshot(sourceSequence: 18)['contentRevision'] === $export['contentRevision'], 'A title edit keeps the offline style revision.');
$posts[1] = post(1, [paragraph('p-4')]);
check($offline->snapshot(sourceSequence: 19)['contentRevision'] !== $export['contentRevision'], 'A new class changes the offline style revision.');
check(!$db && !$hooks && !$requests, 'Offline export leaves no hooks, options or deliveries.');
$posts[1] = post(1, [paragraph('p-8')]);

// Existing integrations retain their raw blocks, upload metadata and save behavior.
$legacy = connection()->register();
$first = $legacy->snapshot();
check($first['sourceSequence'] === 1 && $first['contentRevision'] === 'managed-1', 'Initial complete snapshot has a persistent sequence.');
check($first['documents'][0]['blocks'][0]['attrs']['className'] === 'p-8' && isset($first['uploads']), 'Raw block inventory is preserved.');
$legacy->changed(1);
$next = $legacy->snapshot();
check($next['sourceSequence'] === 2 && $next['contentRevision'] === 'managed-2', 'A save advances revision and sequence together.');
$legacy->notify();
[$url, $args] = $requests[0];
check($url === API . '/v1/orgs/org/sites/example/environments/staging/events', 'Managed event path is scoped.');
check($args['headers']['Authorization'] === 'Bearer ' . $contentToken && !isset($args['headers']['X-Crosswind-Token']), 'Content authority is separate from catalog reads.');
check($args['redirection'] === 0 && $args['timeout'] === 5, 'Credentials cannot follow redirects.');
check(json_decode($args['body'], true) === ['sequence' => 2], 'Event carries only the persistent sequence.');
check(!get_option(OUTBOX), 'Durable acceptance clears the matching outbox entry.');

// Page through active roots. A reusable block contributes to the referring page only.
$hooks = $queries = [];
$posts[1] = post(1, [[
  'blockName' => 'core/group', 'attrs' => ['className' => 'p-4', 'title' => 'Private title'],
  'innerBlocks' => [['blockName' => 'core/block', 'attrs' => ['ref' => 500]]],
]]);
for ($id = 2; $id <= 203; ++$id) $posts[$id] = post($id);
$posts[204] = post(204, [paragraph('hidden')], 'draft');
$posts[205] = post(205, [paragraph('hidden')], 'private');
$posts[206] = post(206, [paragraph('hidden')], password: 'protected');
$posts[500] = post(500, [[
  'blockName' => 'acf/hero', 'attrs' => ['data' => ['classes' => 'lg:py-24', 'layout' => 'wide', 'body' => 'Private title']],
  'innerHTML' => '<p>Private markup</p>',
]], type: 'wp_block');
$parsed = [];
$catalog = connection()->inventory(['className', 'data.classes'], ['data.layout'])
  ->blockParser(function ($post) use (&$parsed) {
    $parsed[] = $post->ID;
    return parse_blocks($post->post_content);
  })->register();
$inventory = $catalog->snapshot();
check($inventory['siteId'] === 7 && $inventory['site'] === 'example' && $inventory['publishing'] === true, 'Published inventory preserves the blog identity.');
check($inventory['sourceSequence'] === 2 && count($inventory['documents']) === 203, 'Projection keeps the managed sequence and includes classless page roots.');
check(!isset($hooks['cloakwp/decoupled/revalidate_on_save']), 'Projection alone keeps existing revalidation enabled.');
check(array_column($queries, 'offset') === [0, 100, 200] && $queries[0]['numberposts'] === 100, 'Post bodies are paged.');
check($queries[0]['cache_results'] === false && $queries[0]['post_status'] === ['publish'] && !$queries[0]['has_password'], 'Published and unprotected roots only.');
check($inventory['documents'][0] === [
  'id' => '1', 'type' => 'page', 'blocks' => ['acf/hero', 'core/group'],
  'candidates' => ['lg:py-24', 'p-4'], 'variants' => ['acf/hero' => ['wide']],
], 'A custom parser projects nested references and configured attribute paths.');
check(in_array(500, $parsed, true) && !in_array(204, $parsed, true), 'Custom parser receives referenced posts, never drafts.');
check(!preg_match('/Private|hidden|uploads|post_content|innerHTML/', wp_json_encode($inventory)), 'No arbitrary text, hidden classes, markup or storage data leaves WordPress.');
rejects(fn() => $catalog->snapshot(true), LogicException::class, 'published');
rejects(fn() => $catalog->snapshot(sourceSequence: 9), InvalidArgumentException::class);
rejects(fn() => $catalog->inventory(), LogicException::class, 'reconfigured');
$hooks['rest_api_init'][0]();
$read = $routes['crosswind/catalog']['callback'];
$request = new class {
  public bool $unpublished = false;
  public function get_param($name): bool { return $this->unpublished; }
};
check($read($request)->headers['Cache-Control'] === 'no-store', 'Snapshot responses cannot be cached.');
$request->unpublished = true;
check($read($request)->data['status'] === 400, 'REST rejects unpublished inventory requests.');
$request->unpublished = false;
unset($posts[500]);
check($read($request)->data['status'] === 503, 'Unresolved reusable blocks cannot produce a partial REST inventory.');

// Clone each queried page before the concurrent save. Retrying must re-read page one.
$posts[1] = post(1, [paragraph('old')]);
$queries = [];
$duringRead = function ($offset) use (&$posts, $catalog): void {
  if ($offset !== 100) return;
  unset($GLOBALS['duringRead']);
  $posts[1] = post(1, [paragraph('new')]);
  $catalog->changed(1);
};
$retry = $catalog->snapshot();
check($retry['sourceSequence'] === 3 && $retry['documents'][0]['candidates'] === ['new'], 'A concurrent edit restarts the complete collection.');
check(count(array_keys(array_column($queries, 'offset'), 0, true)) === 2, 'Concurrent save takes one bounded retry.');
$duringRead = fn($offset) => $offset === 0 ? $catalog->changed(1) : null;
rejects(fn() => $catalog->snapshot(), RuntimeException::class, 'Content changed');
check($read($request)->data['status'] === 503, 'Continuously changing inventories are unavailable.');
$duringRead = function ($offset, &$page): void { if ($offset === 100) $page[0]->ID = 100; };
rejects(fn() => $catalog->snapshot(), RuntimeException::class, 'duplicate');
unset($duringRead);
$duringRead = function (): void { $GLOBALS['blog'] = 8; };
rejects(fn() => $catalog->snapshot(), LogicException::class, 'original blog');
$blog = 7;
unset($duringRead);
$wpdb->last_error = 'Database unavailable';
rejects(fn() => $catalog->snapshot(), RuntimeException::class, 'complete page');
$wpdb->last_error = '';
$posts[1]->post_status = 'draft';
$catalog->changed(1);
check(!in_array('1', array_column($catalog->snapshot()['documents'], 'id'), true), 'Unpublishing removes the old page from the next inventory.');

// Coalesced saves, lost cron scheduling, failed delivery, restart and duplicate retries.
$db = $requests = $cron = [];
$catalog = boot();
$catalog->changed(901);
$catalog->changed(902);
check(get_option(SEQUENCE) === '1' && !get_option(OUTBOX), 'Revisions and autosaves do not queue work.');
$cronUnavailable = true;
$hooks['wp_after_insert_post'][0](1);
$hooks['deleted_post'][0](2);
$pending = get_option(OUTBOX);
check($pending && !wp_next_scheduled(CRON), 'A failed cron scheduling attempt leaves a durable outbox.');
$cronUnavailable = false;
$catalog = boot();
check(wp_next_scheduled(CRON) !== false, 'The next request restores missing retry work.');
$log = tempnam(sys_get_temp_dir(), 'crosswind-test-log-');
$previousLog = ini_set('error_log', $log);
try {
  foreach ([new WP_Error('timeout', 'timeout'), ['code' => 503, 'body' => 'busy'], ['code' => 202, 'body' => '{"generation":0}']] as $reply) {
    runCron();
    check(get_option(OUTBOX) === $pending, 'Failed cron delivery retains the exact pending marker.');
  }
  check(!str_contains(file_get_contents($log), $contentToken), 'Failures never log the content credential.');
} finally {
  unset($reply);
  ini_set('error_log', $previousLog);
  unlink($log);
}
check(!str_contains(wp_json_encode($db), $contentToken), 'The outbox never stores the content credential.');
$other = boot();
$duringPost = fn() => $other->changed(3);
runCron();
unset($duringPost);
check(get_option(OUTBOX) && get_option(OUTBOX) !== $pending, 'An earlier acknowledgement cannot remove the later save.');
$catalog = boot();
runCron();
$catalog->retry();
check(array_map(fn($request) => json_decode($request[1]['body'], true)['sequence'], $requests) === [3, 3, 3, 3, 4], 'Retries preserve the pending sequence and duplicate callbacks do nothing after acceptance.');
check(!get_option(OUTBOX), 'The latest accepted event clears the pending marker.');
update_option(SEQUENCE, '1');
$catalog->resync(100);
check($catalog->snapshot()['sourceSequence'] === 100 && get_option(OUTBOX), 'Restore resync advances above the remote sequence.');
$catalog->notify();
check(json_decode(end($requests)[1]['body'], true) === ['sequence' => 100], 'Restore sends the advanced sequence.');
rejects(fn() => $catalog->resync(0), InvalidArgumentException::class);
update_option(SEQUENCE, 'invalid');
rejects(fn() => $catalog->snapshot(), RuntimeException::class, 'source sequence');
rejects(fn() => $catalog->changed(7), RuntimeException::class, 'could not be advanced');
unset($db[get_current_blog_id()][SEQUENCE]);
rejects(fn() => $catalog->changed(7), RuntimeException::class, 'could not be advanced');
check(!get_option(SEQUENCE) && !get_option(OUTBOX), 'An interrupted save cannot restart the counter or notify with a stale sequence.');
update_option(SEQUENCE, '100');

// switch_to_blog can change the options table without changing the catalog object.
$blog = 8;
$catalog->changed(1);
$catalog->retry();
check(!get_option(OUTBOX) && !get_option(SEQUENCE) && !$catalog->authorized(str_repeat('r', 48)), 'Cross-blog hooks and reads cannot reuse the original connection.');
rejects(fn() => $catalog->snapshot(), LogicException::class, 'original blog');
$second = boot();
check($second->snapshot()['siteId'] === 8 && get_option(SEQUENCE) === '1', 'A separately enrolled blog has a separate sequence.');
$blog = 9;
$duringEnrollment = static function () {
  unset($GLOBALS['duringEnrollment']);
  update_option(SEQUENCE, '8');
};
check(boot()->snapshot()['sourceSequence'] === 8, 'Concurrent enrollment cannot reset an active sequence.');
$blog = 7;
$home = 'https://different.example.com/blog';
rejects(fn() => $catalog->snapshot(), LogicException::class, 'server-side binding');
rejects(fn() => $catalog->resync(101), LogicException::class, 'server-side binding');
$home = HOME;

// The self-hosted inventory uses its own sequence, revision and notification protocol.
$local = Catalog::make()->site('example')->token('local-token')->workerUrl('https://host.example/events')
  ->inventory()->publishing()->register();
$scope = ['site' => 'example', 'siteId' => 7, 'operation' => 'copy'];
$revision = $local->invalidate($scope)->data['contentRevision'];
check($revision === $local->snapshot()['contentRevision'] && $local->invalidate($scope)->data['contentRevision'] === $revision, 'Bulk invalidation is idempotent.');
$manifest = [
  'version' => 1, 'site' => 'example', 'release' => 'r1', 'cssUrl' => 'https://assets.example/app.css',
  'hash' => str_repeat('a', 64), 'bytes' => 8, 'gzipBytes' => 12, 'contentRevision' => $revision,
];
check($local->publish($manifest)->data['ok'] === true, 'A matching self-hosted inventory can publish.');
check($local->publish($manifest)->data['ok'] === true, 'An exact retry is idempotent.');
$other = [...$manifest, 'release' => 'r2'];
$winner = [...$other, 'hash' => str_repeat('b', 64)];
$duringPublish = static function () use ($local, $winner) {
  unset($GLOBALS['duringPublish']);
  check($local->publish($winner)->data['ok'], 'Publish a different manifest for the same source.');
};
check($local->publish($other)->data['status'] === 409 && $local->manifest('r2')->data === $winner, 'Losing first writer cannot replace its winner.');
check($local->manifest('r1')->data === $manifest, 'Other releases are unaffected.');
$replacement = [...$winner, 'hash' => str_repeat('c', 64)];
$duringPublish = static function () use ($local, $replacement) {
  unset($GLOBALS['duringPublish']);
  check($local->publish($replacement)->data['ok'], 'Newer publication wins on the same source.');
};
check($local->publish($other)->data['status'] === 409 && $local->manifest('r2')->data === $replacement, 'An earlier replacement cannot win after the pointer changes.');
$storageFailure = true;
check($local->publish($winner)->data['status'] === 500, 'Storage errors do not report success.');
$storageFailure = false;
$duringPublish = static function () use ($local) {
  unset($GLOBALS['duringPublish']);
  $local->changed(1);
};
check($local->publish($other)->data['status'] === 409 && $local->manifest('r2')->data === $replacement, 'A newer save alone cancels a pending write.');
check($local->publish($manifest)->data['status'] === 409, 'A stale revision cannot replace a self-hosted manifest.');
$reply = ['code' => 202, 'body' => '{"ok":true}'];
$local->notify();
check(json_decode(end($requests)[1]['body'], true) === ['version' => 1, 'siteId' => 7, 'event' => 'content-changed'], 'Local host keeps its own protocol.');
check(get_option(SEQUENCE) === '100', 'Self-hosted saves leave the managed sequence alone.');

// A Host site can opt in to the mirror's page sequence without changing transports.
$host = static fn() => Catalog::make()->site('example')->token('local-token')->workerUrl('https://host.example/events');
rejects(fn() => $host()->publishing(paired: true)->register(), LogicException::class, 'Paired host');
rejects(fn() => $host()->inventory()->publishing(false, true)->register(), LogicException::class, 'Paired host');
rejects(fn() => connection()->inventory()->publishing(paired: true)->register(), LogicException::class, 'Paired host');
$paired = $host()->inventory()->publishing(paired: true)->register();
check($paired->snapshot()['contentRevision'] === 'managed-100', 'Host can read the mirror revision.');
$paired->changed(1);
$paired->notify();
check(json_decode(end($requests)[1]['body'], true) === ['version' => 1, 'siteId' => 7, 'event' => 'content-changed'], 'The paired site still sends Host notifications.');
check($paired->snapshot()['contentRevision'] === 'managed-101', 'A paired save advances the mirror sequence.');
$manifest['contentRevision'] = 'managed-101';
check($paired->publish($manifest)->data['ok'] === true, 'A paired publication uses the same revision.');
$paired->changed(1);
check($paired->publish($manifest)->data['status'] === 409, 'Reject a late paired publication.');

$classic = $host()->publishing()->register();
$classicManifest = [...$manifest, 'release' => 'legacy', 'contentRevision' => $classic->snapshot()['contentRevision']];
check($classic->publish($classicManifest)->data['ok'] && $classic->manifest('legacy')->data === $classicManifest,
  'Legacy publishing can commit before an editor saves.');
$classic->changed(1);
check($classic->publish($classicManifest)->data['status'] === 409, 'Legacy revision protects the pointer.');

// Acknowledging either publisher must leave the other's retry intact.
$hooks = $db = $routes = $cron = $requests = [];
rejects(fn() => $host()->separateManagedCatalog(), LogicException::class);
rejects(fn() => connection()->separateManagedCatalog()->publishing()->register(), LogicException::class);
$hosted = $host()->publishing()->register();
$cloud = connection()->separateManagedCatalog()->register();
rejects(fn() => $cloud->separateManagedCatalog(), LogicException::class);
foreach ($hooks['rest_api_init'] as $register) $register();
foreach (['crosswind/catalog' => 'local-token', 'crosswind/managed-catalog' => str_repeat('r', 48)] as $route => $token) {
  $allowed = $routes[$route]['permission_callback'];
  $reader = new class {
    public string $token;
    public function get_header($key): string { return $this->token; }
  };
  foreach (['local-token', str_repeat('r', 48)] as $candidate) {
    $reader->token = $candidate;
    check($allowed($reader) === ($candidate === $token), 'Each catalog has its own read authority.');
  }
}
$cloud->changed(1);
$hosted->changed(1);
$cloud->notify(); // A host acknowledgement is not valid for Cloud.
$hosted->notify();
check(!get_option(OUTBOX) && get_option(MANAGED_OUTBOX), 'Only the hosted event was acknowledged.');
unset($reply);
foreach ($hooks[CRON] as $retry) $retry();
check(count($requests) === 3 && !get_option(MANAGED_OUTBOX), 'Only the outstanding managed delivery retried.');
$cloud->changed(1);
$hosted->changed(1);
$cloud->notify();
check(get_option(OUTBOX) && !get_option(MANAGED_OUTBOX), 'Managed acceptance preserves the hosted event.');

echo "WordPress managed adapter checks passed.\n";
