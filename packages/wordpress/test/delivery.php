<?php

declare(strict_types=1);

// Standalone contract checks. WordPress, the database and HTTP stay in-process.
use Crosswind\WordPress\ManagedDelivery;

require __DIR__ . '/../src/ManagedDelivery.php';

const OBJECT_K = 'OBJECT_K';
const SEQUENCE = 'crosswind_managed_sequence';
const HOME = 'https://cms.example.org/news';
const UPSTREAM = 'https://assets.example.org/agency/shop/staging';
const TOKEN = 'test-delivery-secret-of-at-least-32-characters';
const CSS = '.hero{padding:3rem}';

function check(bool $condition, string $message): void
{
  if (!$condition) throw new RuntimeException($message);
}

final class WP_Error
{
  public function __construct(public string $code, public string $message, public array $data = []) {}
}

final class WP_REST_Request
{
  public function __construct(
    private mixed $manifest = null,
    private string $release = 'r-a',
    private ?string $token = TOKEN,
    private ?string $body = null,
  ) {}

  public function get_url_params(): array { return ['release' => $this->release]; }
  public function get_header(string $name): ?string { return $name === 'X-Crosswind-Token' ? $this->token : null; }
  public function get_body(): string { return $this->body ?? wp_json_encode($this->manifest); }
  public function get_json_params(): mixed { return $this->manifest; }
}

final class WP_REST_Response
{
  public array $headers = [];

  public function __construct(public array $data) {}
  public function get_data(): array { return $this->data; }
  public function header(string $key, string $value): void { $this->headers[$key] = $value; }
}

function rest_ensure_response(array $data): WP_REST_Response { return new WP_REST_Response($data); }
function wp_json_encode(mixed $data): string { return json_encode($data, JSON_THROW_ON_ERROR); }
function is_wp_error(mixed $value): bool { return $value instanceof WP_Error; }
function home_url(): string { return $GLOBALS['home']; }
function get_current_blog_id(): int { return $GLOBALS['blogId']; }
function wp_get_environment_type(): string { return $GLOBALS['environment']; }
function wp_get_upload_dir(): array { return $GLOBALS['uploads']; }
function add_action(string $hook, callable $callback): void { $GLOBALS['hooks'][$hook][] = $callback; }
function register_rest_route(string $namespace, string $path, array $routes): void
{
  check($namespace === 'crosswind' && str_starts_with($path, '/catalog/delivery/'), 'Unexpected REST path.');
  if (str_ends_with($path, '/page')) $GLOBALS['pageRoute'] = $routes;
  else $GLOBALS['routes'] = $routes;
}

function wp_mkdir_p(string $directory): bool
{
  return !$GLOBALS['mkdirFailure'] && (is_dir($directory) || mkdir($directory, 0755, true));
}

function wp_remote_get(string $url, array $args): array|WP_Error
{
  global $requests, $uploads, $http;
  $requests[] = $url;
  check($args['redirection'] === 0 && $args['timeout'] === 5 && !isset($args['headers']), 'Unbounded or credentialed CSS request.');
  $mirror = str_starts_with($url, $uploads['baseurl'] . '/crosswind-managed/');
  $body = $mirror
    ? file_get_contents($uploads['basedir'] . substr($url, strlen($uploads['baseurl'])))
    : ($GLOBALS['origin'][$url] ?? null);
  check(is_string($body) && $args['limit_response_size'] === strlen($body) + 1, 'Unexpected CSS URL or download limit.');
  $response = ['code' => 200, 'type' => 'text/css; charset=utf-8', 'body' => $body];
  return $http ? $http($mirror, $response) : $response;
}
function wp_remote_retrieve_response_code(array $response): int { return $response['code']; }
function wp_remote_retrieve_header(array $response, string $name): mixed { return $name === 'content-type' ? $response['type'] : null; }
function wp_remote_retrieve_body(array $response): string { return $response['body']; }

$wpdb = new class {
  public string $options = 'wp_7_options';
  public string $last_error = '';
  public array $rows = [SEQUENCE => '1'];
  public bool $failWrite = false;
  public ?Closure $beforeWrite = null;
  public int $writes = 0;

  public function prepare(string $sql, mixed ...$args): array
  {
    check(str_contains($sql, $this->options), 'Delivery must use the active blog table.');
    return [$sql, $args];
  }

  public function get_var(array $query): ?string
  {
    check($query[1] === [SEQUENCE], 'Page reads use the site-local sequence.');
    return $this->rows[SEQUENCE] ?? null;
  }

  public function get_results(array $query, string $format): array
  {
    check($format === OBJECT_K && count($query[1]) === 2, 'Read sequence and manifest together.');
    return array_map(
      fn ($value) => (object) ['option_value' => $value],
      array_intersect_key($this->rows, array_flip($query[1])),
    );
  }

  public function query(array $query): int|false
  {
    [$sql, $params] = $query;
    if (str_starts_with($sql, 'INSERT')) {
      [$key, $next, $source, $sequence] = $params;
      $prior = null;
      check(str_contains($sql, 'FOR UPDATE ON DUPLICATE KEY UPDATE'), 'Only create a new pointer.');
    } else {
      [$source, $next, $key, $prior, $sequence] = $params;
      check(str_contains($sql, 'BINARY pointer.option_value'), 'Replace only the verified prior pointer.');
    }
    check(str_contains($sql, 'BINARY revision.option_value') && $source === SEQUENCE, 'Match the source sequence.');
    if ($this->beforeWrite) ($this->beforeWrite)();
    if ($this->failWrite) return false;
    if ($this->rows[$source] !== $sequence) return 0;
    if (($this->rows[$key] ?? null) !== $prior) return 0;
    $this->rows[$key] = $next;
    $this->writes++;
    return 1;
  }
};

function manifest(string $css = CSS, string $release = 'r-a', int $generation = 1, int $publication = 1): array
{
  $hash = hash('sha256', $css);
  $url = UPSTREAM . "/{$release}/{$hash}.css";
  $GLOBALS['origin'][$url] = $css;
  return [
    'version' => 1, 'site' => 'shop', 'release' => $release,
    'publication' => $publication, 'generation' => $generation, 'publishedAt' => 123456,
    'hash' => $hash, 'bytes' => strlen($css), 'cssUrl' => $url,
    'contentRevision' => 'managed-' . $GLOBALS['wpdb']->rows[SEQUENCE],
  ];
}

function expectError(mixed $result, string $code, int $status): void
{
  check($result instanceof WP_Error && $result->code === $code && $result->data['status'] === $status,
    "Expected {$code} ({$status}), received " . wp_json_encode($result));
}

function expectState(mixed $result, ?array $manifest): void
{
  if ($manifest) ksort($manifest);
  check($result instanceof WP_REST_Response && $result->headers['Cache-Control'] === 'no-store'
    && $result->data['revision'] === 'managed-' . $GLOBALS['wpdb']->rows[SEQUENCE]
    && $result->data['assetBase'] === $GLOBALS['uploads']['baseurl'] . '/crosswind-managed'
    && $result->data['manifest'] === $manifest, 'Unexpected delivery state ' . wp_json_encode($result));
}

function reject(array $manifest, string $code = 'crosswind_delivery_conflict', int $status = 409): void
{
  global $delivery, $wpdb;
  $writes = $wpdb->writes;
  expectError($delivery->publish(new WP_REST_Request($manifest)), $code, $status);
  check($writes === $wpdb->writes, "Pointer changed despite {$code}.");
}

function invalidConfig(callable $create): void
{
  try { $create(); } catch (LogicException) { return; }
  throw new RuntimeException('Invalid delivery binding accepted.');
}

$root = sys_get_temp_dir() . '/crosswind-delivery-' . bin2hex(random_bytes(10));
mkdir($root, 0700);
$home = HOME;
$blogId = 7;
$environment = 'production';
$requests = $hooks = [];
$http = null;
$mkdirFailure = false;
$uploads = $standard = [
  'basedir' => $root . '/app/uploads/sites/7',
  'baseurl' => HOME . '/app/uploads/sites/7',
];

try {
  $delivery = new ManagedDelivery('shop', UPSTREAM . '/', TOKEN, HOME . '/', expectedBlogId: 7);
  $public = ['data' => ['title' => 'A public page'], 'pageRevision' => 'title-1', 'visibility' => 'public'];
  $result = $public;
  $delivery->register(publicPage: static function ($route, $locale, $variants) use (&$result) {
    check($route === '/notes' && $locale === 'en' && $variants === ['theme' => 'dark'], 'Unexpected page context.');
    if (!empty($GLOBALS['editDuringRead'])) $GLOBALS['wpdb']->rows[SEQUENCE] = '2';
    return $result;
  });
  $delivery->register();
  check(count($hooks['rest_api_init']) === 1, 'Register twice must install one handler.');
  $hooks['rest_api_init'][0]();
  check(array_column($routes, 'methods') === ['GET', 'POST'], 'Expected read and publication routes.');
  $read = new WP_REST_Request();
  $first = manifest() + ['gzipBytes' => 37, 'brotliBytes' => 31];
  $post = new WP_REST_Request($first);
  $key = 'crosswind_delivery_' . hash('sha256', 'r-a');
  $oldFile = $uploads['basedir'] . "/crosswind-managed/r-a/{$first['hash']}.css";
  expectState((new ManagedDelivery('shop', UPSTREAM, TOKEN))->read($read), null);
  foreach ([$routes[0], $routes[1]] as $route) {
    check($route['permission_callback']($read), 'Valid delivery secret denied.');
    foreach ([null, '', 'catalog-read-secret', 'Bearer ' . TOKEN] as $secret) {
      $bad = new WP_REST_Request($first, token: $secret);
      check(!$route['permission_callback']($bad), 'Unexpected delivery permission.');
      expectError($route['callback']($bad), 'crosswind_delivery_forbidden', 403);
    }
  }

  foreach (['https://other.example', HOME . '/copy'] as $home) {
    expectError($delivery->read($read), 'crosswind_delivery_forbidden', 403);
    invalidConfig(fn () => new ManagedDelivery('shop', UPSTREAM, TOKEN, HOME));
  }
  $home = HOME;
  $blogId = 9;
  invalidConfig(fn () => new ManagedDelivery('shop', UPSTREAM, TOKEN, HOME, expectedBlogId: 7));
  expectError($delivery->publish($post), 'crosswind_delivery_forbidden', 403);
  $blogId = 7;
  invalidConfig(fn () => new ManagedDelivery('shop', UPSTREAM, 'too-short'));
  foreach (['https://assets.example.org', 'https://user@assets.example.org/agency/shop/staging',
    'https://assets.example.org/agency/other/staging', 'http://assets.example.org/agency/shop/staging',
    'https://assets.example.org//agency/shop/staging', UPSTREAM . '/..', UPSTREAM . '?bad', UPSTREAM . '#bad'] as $url) {
    invalidConfig(fn () => new ManagedDelivery('shop', $url, TOKEN));
  }

  foreach (['', '../r-a', "r-a\n", str_repeat('a', 97)] as $release) {
    expectError($delivery->read(new WP_REST_Request(release: $release)), 'invalid_crosswind_publication', 400);
  }
  foreach (['', '0', '01', '-1', '1.1', '9007199254740992', "1\n"] as $sequence) {
    $wpdb->rows[SEQUENCE] = $sequence;
    expectError($delivery->read($read), 'crosswind_sequence_unavailable', 503);
  }
  $wpdb->rows[SEQUENCE] = '1';
  $page = ['data' => ['title' => 'Example'], 'pageRevision' => 'v10', 'visibility' => 'public'];
  check($delivery->pageSnapshot(fn () => $page) === $page + ['styleRevision' => 'managed-1'], 'Missing style revision.');
  check($delivery->pageSnapshot(fn () => null) === null, 'Missing page returned data.');
  $private = ['visibility' => 'private', 'cache' => ['identity' => 'x']] + $page;
  check(!isset($delivery->pageSnapshot(fn () => $private)['cache']), 'Private page advertised a cache key.');
  expectError($delivery->pageSnapshot(function () use ($wpdb, $page) {
    $wpdb->rows[SEQUENCE] = '2';
    return $page;
  }), 'crosswind_delivery_conflict', 409);
  $wpdb->rows[SEQUENCE] = '1';
  expectError($delivery->pageSnapshot(function () use ($page) {
    $GLOBALS['blogId'] = 9;
    return $page;
  }), 'crosswind_delivery_forbidden', 403);
  $blogId = 7;
  $wpdb->last_error = 'database unavailable';
  expectError($delivery->pageSnapshot(fn () => $page), 'crosswind_sequence_unavailable', 503);
  expectError($delivery->read($read), 'crosswind_pointer_unavailable', 503);
  $wpdb->last_error = '';
  expectError($delivery->publish(new WP_REST_Request($first, body: str_repeat(' ', 4097))), 'crosswind_publication_too_large', 413);
  foreach (array_keys(manifest()) as $field) {
    reject(array_diff_key($first, [$field => true]), 'invalid_crosswind_publication', 400);
  }
  foreach ([
    'version' => [2, '1'], 'site' => ['other'], 'release' => ['r-b'],
    'generation' => [0, -1, 1.2, 9007199254740992], 'publication' => [0, false, '1', 9007199254740992],
    'publishedAt' => [-1, '0', 9007199254740992], 'bytes' => [0, 1048577, '12'],
    'gzipBytes' => [-1, 1.2], 'brotliBytes' => [null, 9007199254740992],
    'hash' => [strtoupper($first['hash']), $first['hash'] . "\n", []],
    'contentRevision' => ['managed-0', 'managed-01', 'managed-9007199254740992', "managed-1\n", '1'],
    'cssUrl' => [$first['cssUrl'] . '?token=value', $first['cssUrl'] . '#bad', UPSTREAM . '/bad.css',
      str_replace('/r-a/', '/r-b/', $first['cssUrl']), str_replace('staging', 'production', $first['cssUrl'])],
    'unexpected' => [true],
  ] as $field => $values) {
    foreach ($values as $value) reject([$field => $value] + $first, 'invalid_crosswind_publication', 400);
  }
  foreach ([
    ['error' => 'storage unavailable'], ['basedir' => 's3://private/app/uploads/sites/7'],
    ['basedir' => $root . '/../app/uploads/sites/7'], ['basedir' => $root . '/app/uploads/sites/8'],
    ['baseurl' => 'https://cdn.example.org/app/uploads/sites/7'],
    ['baseurl' => 'https://cms.example.org:444/app/uploads/sites/7'],
    ['baseurl' => 'https://cms.example.org/other/app/uploads/sites/7'],
    ['baseurl' => HOME . '/app/uploads/sites/8'], ['baseurl' => HOME . '/uploads'],
    ['baseurl' => $standard['baseurl'] . '?key=value'], ['baseurl' => HOME . '/app/../app/uploads/sites/7'],
  ] as $override) {
    $uploads = $override + $standard;
    expectError($delivery->read($read), 'crosswind_mirror_unavailable', 503);
    reject($first, 'crosswind_mirror_unavailable', 503);
  }
  $uploads = $standard;
  check(!$requests, 'Invalid manifests or bindings must fail before fetching CSS.');
  $http = static function (bool $mirror, array $response): array {
    $GLOBALS['uploads']['baseurl'] = 'https://cdn.example.org/app/uploads/sites/7';
    return $response;
  };
  reject($first, 'crosswind_mirror_unavailable', 503);
  check(!file_exists($oldFile), 'The upload location changed during the download.');
  $http = null;
  $uploads = $standard;
  $mkdirFailure = true;
  reject($first, 'crosswind_mirror_unavailable', 503);
  $mkdirFailure = false;
  $requests = [];
  expectState($routes[1]['callback']($post), $first);
  check($requests === [$first['cssUrl'], $uploads['baseurl'] . "/crosswind-managed/r-a/{$first['hash']}.css"],
    'Check the upstream and the public copy before publishing.');
  check(file_get_contents($oldFile) === CSS, 'The immutable CSS must exist.');
  expectState($delivery->read($read), $first);

  $getPage = $pageRoute['callback'];
  $context = ['route' => '/notes', 'locale' => 'en', 'variants' => ['theme' => 'dark']];
  $lookup = new WP_REST_Request($context);
  check($pageRoute['methods'] === 'POST' && $pageRoute['permission_callback']($lookup), 'Page route requires a server credential.');
  $denied = new WP_REST_Request($context, token: 'wrong');
  check(!$pageRoute['permission_callback']($denied), 'Do not grant access based on a catalog token.');
  expectError($getPage($denied), 'crosswind_delivery_forbidden', 403);
  foreach ([['route' => '//foreign'], ['route' => "/a\nb"], ['route' => '/a#b'], ['route' => '/a\\b'],
    ['route' => '/' . str_repeat('a', 8192)], ['locale' => []], ['variants' => ['language' => []]], ['admin' => true]] as $bad) {
    expectError($getPage(new WP_REST_Request($bad + $context)), 'invalid_crosswind_publication', 400);
  }
  $both = $getPage($lookup);
  check($both->data['page'] === $public + ['styleRevision' => 'managed-1'] &&
    $both->data['delivery'] === $delivery->read($read)->data && $both->headers['Cache-Control'] === 'private, no-store',
    'A single page request includes the current revision and the verified delivery.');
  foreach ([null, ['visibility' => 'private'] + $public, ['visibility' => 'restricted'] + $public] as $result) {
    expectError($getPage($lookup), 'crosswind_page_missing', 404);
  }
  $result = $public;
  $editDuringRead = true;
  expectError($getPage($lookup), 'crosswind_delivery_conflict', 409);
  $editDuringRead = false;
  $stale = $getPage($lookup)->data;
  check($stale['page']['styleRevision'] === 'managed-2'
    && $stale['delivery']['manifest']['contentRevision'] === 'managed-1', 'Expose a pending publication to the loader.');
  $wpdb->rows[SEQUENCE] = '1';
  file_put_contents($oldFile, 'damaged');
  expectError($getPage($lookup), 'crosswind_mirror_unavailable', 503);
  file_put_contents($oldFile, CSS);

  // Existing option rows can contain extra Cloud fields and a different key order.
  $wpdb->rows[$key] = wp_json_encode(array_reverse($first) + ['metadata' => ['internal' => 'ignored']]);
  expectState($delivery->read($read), $first);
  expectState($delivery->publish($post), $first);
  check($wpdb->writes === 1, 'An identical replay must avoid a pointer write.');
  $legacy = $wpdb->rows[$key];
  foreach (['{', 'null', wp_json_encode(['site' => 'other'] + $first), wp_json_encode(['hash' => 'bad'] + $first)] as $raw) {
    $wpdb->rows[$key] = $raw;
    expectError($delivery->read($read), 'crosswind_pointer_unavailable', 503);
    reject($first, 'crosswind_pointer_unavailable', 503);
  }
  $wpdb->rows[$key] = $legacy;
  reject(['publishedAt' => 789] + $first);
  reject(manifest('.new{}', publication: 2));
  $reissue = ['publication' => 2, 'publishedAt' => 123457] + $first;
  expectState($delivery->publish(new WP_REST_Request($reissue)), $reissue);
  reject($first);
  reject(manifest(generation: 2, publication: 2));
  $wpdb->rows[SEQUENCE] = '2';
  expectState($delivery->read($read), $reissue);
  reject($reissue);
  reject(manifest(publication: 3));
  $titleEdit = manifest(generation: 2, publication: 3);
  expectState($delivery->publish(new WP_REST_Request($titleEdit)), $titleEdit);
  reject(manifest(generation: 1, publication: 4));
  $wpdb->rows[SEQUENCE] = '1';
  expectError($delivery->read($read), 'crosswind_delivery_conflict', 409);
  $wpdb->rows[SEQUENCE] = '2';

  $next = manifest('.hero{padding:4rem}', generation: 3, publication: 4);
  foreach ([false, true] as $mirror) {
    foreach ([new WP_Error('timeout', 'no response'), ['code' => 302], ['code' => 404],
      ['type' => 'text/html'], ['type' => 'text/css-bad'], ['type' => "text/css\n"],
      ['type' => ['text/css']], ['body' => str_repeat('x', $next['bytes'])], ['body' => CSS . '!']] as $failure) {
      $http = static function (bool $public, array $response) use ($mirror, $failure): array|WP_Error {
        if ($public !== $mirror) return $response;
        return $failure instanceof WP_Error ? $failure : $failure + $response;
      };
      reject($next, $mirror ? 'crosswind_mirror_unavailable' : 'crosswind_css_unavailable', 503);
      expectState($delivery->read($read), $titleEdit);
    }
  }
  $http = null;
  $wpdb->failWrite = true;
  reject($next, 'crosswind_pointer_unavailable', 503);
  $wpdb->failWrite = false;
  $http = static function (bool $mirror, array $response): array {
    if ($mirror) $GLOBALS['blogId'] = 9;
    return $response;
  };
  reject($next, 'crosswind_delivery_forbidden', 403);
  $blogId = 7;
  $http = static function (bool $mirror, array $response): array {
    if ($mirror) $GLOBALS['wpdb']->rows[SEQUENCE] = '3';
    return $response;
  };
  reject($next);
  $http = null;
  expectState($delivery->read($read), $titleEdit);
  $wpdb->beforeWrite = static function (): void { $GLOBALS['wpdb']->rows[SEQUENCE] = '4'; };
  reject(manifest(generation: 4, publication: 5));
  $wpdb->beforeWrite = null;
  expectState($delivery->read($read), $titleEdit);

  $restore = $wpdb->rows[$key];
  $wpdb->beforeWrite = static function () use ($key): void { unset($GLOBALS['wpdb']->rows[$key]); };
  reject(manifest(generation: 4, publication: 5));
  $wpdb->beforeWrite = null;
  expectState($delivery->read($read), null);
  $wpdb->rows[$key] = $restore;

  // A later publication can finish while this request is still verifying its mirror.
  $loser = manifest('.slow{}', generation: 5, publication: 6);
  $winner = manifest('.fast{}', generation: 6, publication: 7);
  $http = static function (bool $mirror, array $response) use ($winner, $delivery): array {
    if ($mirror) {
      $GLOBALS['http'] = null;
      expectState($delivery->publish(new WP_REST_Request($winner)), $winner);
    }
    return $response;
  };
  expectError($delivery->publish(new WP_REST_Request($loser)), 'crosswind_delivery_conflict', 409);
  expectState($delivery->read($read), $winner);
  reject($loser);
  $other = manifest('.release-b{}', 'r-b');
  expectState($delivery->publish(new WP_REST_Request($other, 'r-b')), $other);
  expectState($delivery->read($read), $winner);
  check(file_get_contents($oldFile) === CSS, 'Prior CSS must survive edits and new releases.');
  check(!glob(dirname($oldFile) . '/.crosswind-*'), 'Temporary CSS files leaked.');

  $corrupt = manifest('.corrupt{}', generation: 7, publication: 8);
  $file = dirname($oldFile) . '/' . $corrupt['hash'] . '.css';
  file_put_contents($file, 'broken');
  reject($corrupt, 'crosswind_mirror_unavailable', 503);
  check(file_get_contents($file) === 'broken', 'An existing immutable file was overwritten.');
  unlink($file);
  symlink($oldFile, $file);
  reject($corrupt, 'crosswind_mirror_unavailable', 503);
  expectState($delivery->read($read), $winner);

  $limit = manifest(str_repeat(' ', 1048576), 'r-limit') + ['gzipBytes' => 0, 'brotliBytes' => 0];
  $limit['publishedAt'] = 0;
  expectState($delivery->publish(new WP_REST_Request($limit, 'r-limit')), $limit);
  $limitFile = dirname(dirname($oldFile)) . '/r-limit/' . $limit['hash'] . '.css';
  file_put_contents($limitFile, str_repeat('x', 1048576));
  expectError($delivery->read(new WP_REST_Request(release: 'r-limit')), 'crosswind_mirror_unavailable', 503);
  expectState($delivery->read($read), $winner);

  $wpdb->rows = [SEQUENCE => '1'];
  $uploads = ['baseurl' => 'https://cms.example.org/wp-content/uploads', 'basedir' => $root . '/wp-content/uploads'];
  expectState($delivery->publish($post), $first);
  $home = 'http://127.0.0.1:8080';
  $uploads['baseurl'] = $home . '/wp-content/uploads';
  invalidConfig(fn () => new ManagedDelivery('shop', UPSTREAM, TOKEN, $home, true));
  $environment = 'local';
  invalidConfig(fn () => new ManagedDelivery('shop', UPSTREAM, TOKEN, $home));
  invalidConfig(fn () => new ManagedDelivery('shop', 'http://localhost/agency/shop/staging', TOKEN, $home, true));
  $local = new ManagedDelivery('shop', UPSTREAM, TOKEN, $home, true);
  expectState($local->read($read), $first);
  $http = static fn (bool $mirror, array $response): array => ['type' => 'Text/Css; charset="UTF-8"'] + $response;
  expectState($local->publish($post), $first);
  echo "WordPress managed delivery checks passed.\n";
} finally {
  $files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS),
    RecursiveIteratorIterator::CHILD_FIRST);
  foreach ($files as $file) {
    if ($file->isLink() || $file->isFile()) unlink($file->getPathname());
    else rmdir($file->getPathname());
  }
  rmdir($root);
}
