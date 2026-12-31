<?php

declare(strict_types=1);

namespace Crosswind\WordPress;

/** Mirror verified Cloud CSS before changing a blog's per-release pointer. */
final class ManagedDelivery
{
  private const MAX_CSS_BYTES = 1048576;
  private const MAX_MANIFEST_BYTES = 4096;
  private const MAX_SAFE_INTEGER = 9007199254740991;
  private const SEQUENCE = 'crosswind_managed_sequence';
  private const FIELDS = [
    'version', 'site', 'release', 'generation', 'publication', 'publishedAt',
    'hash', 'bytes', 'cssUrl', 'contentRevision', 'gzipBytes', 'brotliBytes',
  ];

  private readonly string $assetBase;
  private readonly string $home;
  private readonly int $blogId;
  private bool $registered = false;

  public function __construct(
    private readonly string $site,
    string $assetBase,
    private readonly string $secret,
    ?string $expectedHomeUrl = null,
    private readonly bool $allowLocalHttp = false,
    ?int $expectedBlogId = null,
  ) {
    $this->home = self::base($expectedHomeUrl ?? home_url());
    $this->blogId = $expectedBlogId ?? get_current_blog_id();
    $this->assetBase = self::base($assetBase);
    $asset = $this->url($this->assetBase);
    $scope = explode('/', ltrim($asset['path'] ?? '', '/'));
    if (count($scope) !== 3 || !self::identifier($scope[0]) || !self::identifier($site)
      || $scope[1] !== $site || !self::identifier($scope[2])) {
      throw new \InvalidArgumentException('Use the exact Cloud asset base for this organization, site and environment.');
    }
    if (strlen($secret) < 32 || preg_match('/[\x00-\x20\x7f]/', $secret)) {
      throw new \InvalidArgumentException('Configure a separate delivery secret of at least 32 characters.');
    }
    if ($this->blogId < 1 || !$this->url($this->home) || !$this->bound()) {
      throw new \LogicException('Delivery requires the enrolled WordPress home URL and blog ID.');
    }
  }

  /** Optionally read a public page by route, locale and variants within the delivery request. */
  public function register(?callable $publicPage = null): void
  {
    if (!$this->bound()) throw new \LogicException('Register delivery on the enrolled WordPress blog.');
    if ($this->registered) return;
    $this->registered = true;
    add_action('rest_api_init', function () use ($publicPage): void {
      $path = '/catalog/delivery/(?P<release>[a-zA-Z0-9][a-zA-Z0-9_-]{0,95})';
      register_rest_route('crosswind', $path, [
        [
          'methods' => 'GET',
          'callback' => $this->read(...),
          'permission_callback' => $this->authorized(...),
        ],
        [
          'methods' => 'POST',
          'callback' => $this->publish(...),
          'permission_callback' => $this->authorized(...),
        ],
      ]);
      if ($publicPage !== null) {
        register_rest_route('crosswind', $path . '/page', [
          'methods' => 'POST',
          'callback' => fn($request) => $this->readPublicPage($request, $publicPage),
          'permission_callback' => $this->authorized(...),
        ]);
      }
    });
  }

  public function authorized(\WP_REST_Request $request): bool
  {
    $token = $request->get_header('X-Crosswind-Token');
    return $this->bound() && is_string($token) && hash_equals($this->secret, $token);
  }

  /**
   * Attach the site's style revision to an authorized, uncached page read.
   * The application owns access checks. A denied or missing page stays missing.
   */
  public function pageSnapshot(callable $read): array|\WP_Error|null
  {
    $before = $this->styleRevision();
    if (is_wp_error($before)) return $before;
    $page = $this->loadPage($read);
    if ($page === null || is_wp_error($page)) return $page;
    $after = $this->styleRevision();
    if (is_wp_error($after)) return $after;
    if ($before !== $after) return self::conflict();
    return $page + ['styleRevision' => $after];
  }

  private function loadPage(callable $read): array|\WP_Error|null
  {
    $page = $read();
    if ($page === null || is_wp_error($page)) return $page;
    if (!is_array($page) || !isset($page['data']) || !is_string($page['pageRevision'] ?? null)
      || trim($page['pageRevision']) === '' || array_key_exists('styleRevision', $page)
      || !in_array($page['visibility'] ?? '', ['public', 'private', 'restricted'], true)) {
      throw new \InvalidArgumentException('Return fresh page data, pageRevision and visibility.');
    }
    if ($page['visibility'] !== 'public') unset($page['cache']);
    return $page;
  }

  private function readPublicPage(\WP_REST_Request $request, callable $read): \WP_REST_Response|\WP_Error
  {
    if (!$this->authorized($request)) return self::forbidden();
    if (!self::identifier($request->get_url_params()['release'] ?? null)) return self::invalid();
    $body = $request->get_body();
    if (!is_string($body) || strlen($body) > 8192) return self::invalid();
    $input = $request->get_json_params();
    $route = $input['route'] ?? null;
    $locale = $input['locale'] ?? null;
    $variants = $input['variants'] ?? [];
    if (!is_array($input) || array_diff(array_keys($input), ['route', 'locale', 'variants'])
      || !is_string($route) || !preg_match('~^/(?!/)[^#\\\\\x00-\x1F\x7F]*$~D', $route)
      || ($locale !== null && (!is_string($locale) || trim($locale) === ''))
      || !is_array($variants)) return self::invalid();
    foreach ($variants as $key => $value) {
      if (trim((string) $key) === '' || !is_string($value)) return self::invalid();
    }

    $before = $this->styleRevision();
    if (is_wp_error($before)) return $before;
    $page = $this->loadPage(static fn() => $read($route, $locale, $variants));
    if (is_wp_error($page)) return $page;
    // A server credential never proves visitor access. This endpoint is for
    // publicly readable pages only, including when the application caches pairs.
    if ($page === null || $page['visibility'] !== 'public') {
      return new \WP_Error('crosswind_page_missing', 'Page unavailable.', ['status' => 404]);
    }
    // read() checks scope again, gets sequence and manifest together, then
    // verifies the mirror. A save during the page read requires new access checks.
    $state = $this->read($request);
    if (is_wp_error($state)) return $state;
    $delivery = $state->get_data();
    if ($delivery['revision'] !== $before) return self::conflict();
    $response = rest_ensure_response([
      'page' => $page + ['styleRevision' => $before],
      'delivery' => $delivery,
    ]);
    $response->header('Cache-Control', 'private, no-store');
    return $response;
  }

  private function styleRevision(): string|\WP_Error
  {
    global $wpdb;
    if (!$this->bound()) return self::forbidden();
    // get_option() could return the same request-local value after another save.
    $sequence = $wpdb->get_var($wpdb->prepare(
      "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", self::SEQUENCE,
    ));
    if (!empty($wpdb->last_error) || !is_string($sequence) || !self::revision('managed-' . $sequence)) {
      return self::sequenceError();
    }
    return 'managed-' . $sequence;
  }

  public function read(\WP_REST_Request $request): \WP_REST_Response|\WP_Error
  {
    if (!$this->authorized($request)) return self::forbidden();
    $release = $request->get_url_params()['release'] ?? null;
    if (!self::identifier($release)) return self::invalid();
    $assets = $this->assetDirectory($release);
    if (!$assets) return self::storageError();
    $state = $this->state($release);
    if (is_wp_error($state)) return $state;
    $manifest = $state['manifest'];
    if ($manifest !== null && !$this->stored($assets['path'], $manifest)) return self::storageError();
    return $this->response($state, $assets['url']);
  }

  public function publish(\WP_REST_Request $request): \WP_REST_Response|\WP_Error
  {
    if (!$this->authorized($request)) return self::forbidden();
    $release = $request->get_url_params()['release'] ?? null;
    if (!self::identifier($release)) return self::invalid();
    $body = $request->get_body();
    if (!is_string($body)) return self::invalid();
    if (strlen($body) > self::MAX_MANIFEST_BYTES) {
      return new \WP_Error('crosswind_publication_too_large', 'The CSS publication is too large.', ['status' => 413]);
    }
    $manifest = $this->manifest($request->get_json_params(), $release);
    if ($manifest === null) return self::invalid();
    $json = wp_json_encode($manifest);
    if (!is_string($json) || strlen($json) > self::MAX_MANIFEST_BYTES) return self::invalid();

    $assets = $this->assetDirectory($release);
    if (!$assets) return self::storageError();
    $state = $this->state($release);
    if (is_wp_error($state)) return $state;
    if (!$this->canApply($state, $manifest)) return self::conflict();

    $css = $this->fetchCss($manifest['cssUrl'], $manifest);
    if ($css === null) {
      return new \WP_Error('crosswind_css_unavailable', 'The upstream CSS could not be verified.', ['status' => 503]);
    }
    if (!$this->bound()) return self::forbidden();
    if ($assets !== $this->assetDirectory($release) || !$this->store($assets['path'], $manifest, $css)) {
      return self::storageError();
    }

    $publicUrl = $assets['url'] . "/{$release}/{$manifest['hash']}.css";
    if ($this->fetchCss($publicUrl, $manifest) === null) {
      return new \WP_Error('crosswind_mirror_unavailable', 'The public CSS copy could not be verified.', ['status' => 503]);
    }
    if (!$this->bound()) return self::forbidden();
    if ($assets !== $this->assetDirectory($release) || !$this->stored($assets['path'], $manifest)) {
      return self::storageError();
    }

    if ($state['manifest'] !== $manifest && !$this->commit($release, $state, $json)) {
      return self::pointerError();
    }
    // A no-op write can mean an identical replay, a simultaneous save or another publication.
    $current = $this->state($release);
    if (is_wp_error($current)) return $current;
    if ($current['manifest'] !== $manifest || $current['revision'] !== $manifest['contentRevision']) {
      return self::conflict();
    }
    return $this->response($current, $assets['url']);
  }

  private function state(string $release): array|\WP_Error
  {
    global $wpdb;
    $key = $this->manifestKey($release);
    // A single query bypasses the request-local option cache for both values.
    $rows = $wpdb->get_results($wpdb->prepare(
      "SELECT option_name, option_value FROM {$wpdb->options} WHERE option_name IN (%s, %s)",
      self::SEQUENCE,
      $key,
    ), OBJECT_K);
    if (!is_array($rows) || !empty($wpdb->last_error)) return self::pointerError();
    $sequence = $rows[self::SEQUENCE]->option_value ?? '';
    if (!is_string($sequence) || !self::revision('managed-' . $sequence)) {
      return self::sequenceError();
    }
    $raw = $rows[$key]->option_value ?? null;
    $manifest = null;
    if (array_key_exists($key, $rows)) {
      if (!is_string($raw) || strlen($raw) > self::MAX_MANIFEST_BYTES) return self::pointerError();
      // Earlier clients persisted the full Cloud response, including metadata.
      $value = json_decode($raw, true);
      if (!is_array($value)) return self::pointerError();
      $manifest = $this->manifest(array_intersect_key($value, array_flip(self::FIELDS)), $release);
      if ($manifest === null) return self::pointerError();
      if (self::revision($manifest['contentRevision']) > (int) $sequence) return self::conflict();
    }
    return ['revision' => 'managed-' . $sequence, 'sequence' => $sequence, 'manifest' => $manifest, 'raw' => $raw];
  }

  private function manifest(mixed $value, string $release): ?array
  {
    if (!is_array($value) || array_diff(array_keys($value), self::FIELDS)
      || ($value['version'] ?? null) !== 1 || ($value['site'] ?? null) !== $this->site
      || ($value['release'] ?? null) !== $release || !self::revision($value['contentRevision'] ?? null)
      || !self::safeInteger($value['generation'] ?? null, 1) || !self::safeInteger($value['publication'] ?? null, 1)
      || !self::safeInteger($value['publishedAt'] ?? null)
      || !self::safeInteger($value['bytes'] ?? null, 1) || $value['bytes'] > self::MAX_CSS_BYTES
      || !is_string($value['hash'] ?? null) || !preg_match('/^[a-f0-9]{64}$/D', $value['hash'])
      || ($value['cssUrl'] ?? null) !== "{$this->assetBase}/{$release}/{$value['hash']}.css") {
      return null;
    }
    foreach (['gzipBytes', 'brotliBytes'] as $field) {
      if (array_key_exists($field, $value) && !self::safeInteger($value[$field])) return null;
    }
    ksort($value);
    return $value;
  }

  private function canApply(array $state, array $next): bool
  {
    if ($state['revision'] !== $next['contentRevision']) return false;
    $prior = $state['manifest'];
    if ($prior === null || $prior === $next) return true;
    if ($next['publication'] <= $prior['publication'] || $next['generation'] < $prior['generation']) return false;
    return $next['generation'] > $prior['generation'] ||
      ($next['contentRevision'] === $prior['contentRevision']
        && $next['hash'] === $prior['hash'] && $next['bytes'] === $prior['bytes']);
  }

  private function commit(string $release, array $state, string $json): bool
  {
    global $wpdb;
    $key = $this->manifestKey($release);
    // An insert may only create the first pointer. A replacement must still
    // find the exact pointer seen before the download, even after a removal.
    if ($state['raw'] === null) {
      $saved = $wpdb->query($wpdb->prepare(
        "INSERT INTO {$wpdb->options} (option_name, option_value, autoload)
         SELECT %s, %s, 'off' FROM {$wpdb->options} AS revision
         WHERE revision.option_name = %s AND BINARY revision.option_value = BINARY %s
         FOR UPDATE ON DUPLICATE KEY UPDATE option_value = {$wpdb->options}.option_value",
        $key, $json, self::SEQUENCE, $state['sequence'],
      ));
    } else {
      $saved = $wpdb->query($wpdb->prepare(
        "UPDATE {$wpdb->options} AS pointer
         JOIN {$wpdb->options} AS revision ON revision.option_name = %s
         SET pointer.option_value = %s
         WHERE pointer.option_name = %s AND BINARY pointer.option_value = BINARY %s
         AND BINARY revision.option_value = BINARY %s",
        self::SEQUENCE, $json, $key, $state['raw'], $state['sequence'],
      ));
    }
    return $saved !== false;
  }

  private function response(array $state, string $assetBase): \WP_REST_Response
  {
    $response = rest_ensure_response([
      'revision' => $state['revision'],
      'manifest' => $state['manifest'],
      'assetBase' => $assetBase,
    ]);
    $response->header('Cache-Control', 'no-store');
    return $response;
  }

  private function fetchCss(string $url, array $manifest): ?string
  {
    $response = wp_remote_get($url, [
      'timeout' => 5,
      'redirection' => 0,
      'limit_response_size' => $manifest['bytes'] + 1,
    ]);
    if (is_wp_error($response) || wp_remote_retrieve_response_code($response) !== 200) return null;
    $type = wp_remote_retrieve_header($response, 'content-type');
    $body = wp_remote_retrieve_body($response);
    if (!is_string($type) || !preg_match('/^text\/css(?:[ \t]*;[ \t]*charset=(?:[\w.-]+|"[\w.-]+"))?$/iD', trim($type, " \t"))
      || !is_string($body) || strlen($body) !== $manifest['bytes'] || hash('sha256', $body) !== $manifest['hash']) return null;
    return $body;
  }

  private function assetDirectory(string $release): ?array
  {
    $uploads = wp_get_upload_dir();
    if (!$this->bound() || !empty($uploads['error'])
      || !is_string($uploads['baseurl'] ?? null) || !is_string($uploads['basedir'] ?? null)) return null;
    $base = self::base($uploads['baseurl']);
    $public = $this->url($base);
    $home = $this->url($this->home);
    if (!$public || !$home || $public['origin'] !== $home['origin']) return null;

    $path = $public['path'];
    if ($home['path'] !== '' && str_starts_with($path, $home['path'] . '/')) $path = substr($path, strlen($home['path']));
    if (!preg_match('~^/(?:wp-content|app)/uploads(?:/sites/([1-9][0-9]*))?$~D', $path, $match)
      || (isset($match[1]) && $match[1] !== (string) $this->blogId)) return null;

    $root = self::base($uploads['basedir']);
    if (!str_starts_with($root, '/') || !str_ends_with($root, $path)
      || preg_match('~(?:^|/)\.{1,2}(?:/|$)|//|[\\\\\x00]~', $root)) return null;
    $directory = $root . '/crosswind-managed';
    $parts = [$root, $directory, $directory . '/' . $release];
    if (isset($match[1])) {
      $parts[] = dirname($root);    // sites
      $parts[] = dirname($root, 2); // uploads
    }
    foreach ($parts as $part) {
      clearstatcache(true, $part);
      if (is_link($part) || (file_exists($part) && !is_dir($part))) return null;
    }
    return ['path' => $directory . '/' . $release, 'url' => $base . '/crosswind-managed'];
  }

  private function stored(string $directory, array $manifest): bool
  {
    $file = $directory . '/' . $manifest['hash'] . '.css';
    clearstatcache(true, $file);
    return !is_link($file) && is_file($file) && @filesize($file) === $manifest['bytes']
      && @hash_file('sha256', $file) === $manifest['hash'];
  }

  private function store(string $directory, array $manifest, string $css): bool
  {
    if (!wp_mkdir_p($directory) || is_link($directory)) return false;
    $file = $directory . '/' . $manifest['hash'] . '.css';
    if (is_link($file) || file_exists($file)) return $this->stored($directory, $manifest);
    $temporary = $directory . '/.crosswind-' . bin2hex(random_bytes(16));
    try {
      return @file_put_contents($temporary, $css, LOCK_EX) === strlen($css)
        && @chmod($temporary, 0644) && @rename($temporary, $file)
        && $this->stored($directory, $manifest);
    } finally {
      if (is_file($temporary)) @unlink($temporary);
    }
  }

  private function bound(): bool
  {
    return self::base(home_url()) === $this->home && get_current_blog_id() === $this->blogId;
  }

  private static function base(string $url): string
  {
    return str_ends_with($url, '/') ? substr($url, 0, -1) : $url;
  }

  private function url(string $base): ?array
  {
    $url = parse_url($base);
    if (!isset($url['scheme'], $url['host']) || !filter_var($base, FILTER_VALIDATE_URL)
      || array_intersect(['user', 'pass', 'query', 'fragment'], array_keys($url))
      || !preg_match('~^(?:/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$~D', $url['path'] ?? '')) return null;
    $local = $this->allowLocalHttp && function_exists('wp_get_environment_type')
      && wp_get_environment_type() === 'local' && $url['scheme'] === 'http' && $url['host'] === '127.0.0.1';
    if ($url['scheme'] !== 'https' && !$local) return null;
    $port = $url['port'] ?? ($url['scheme'] === 'https' ? 443 : 80);
    if ($port < 1) return null;
    return ['origin' => $url['scheme'] . '://' . strtolower($url['host']) . ':' . $port, 'path' => $url['path'] ?? ''];
  }

  private static function identifier(mixed $value): bool
  {
    return is_string($value) && preg_match('/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/D', $value) === 1;
  }

  private static function safeInteger(mixed $value, int $minimum = 0): bool
  {
    return is_int($value) && $value >= $minimum && $value <= self::MAX_SAFE_INTEGER;
  }

  private static function revision(mixed $value): ?int
  {
    if (!is_string($value) || !preg_match('/^managed-([1-9][0-9]{0,15})$/D', $value, $match)) return null;
    return self::safeInteger((int) $match[1], 1) ? (int) $match[1] : null;
  }

  private function manifestKey(string $release): string
  {
    return 'crosswind_delivery_' . hash('sha256', $release);
  }

  private static function invalid(): \WP_Error
  {
    return new \WP_Error('invalid_crosswind_publication', 'Invalid Crosswind publication.', ['status' => 400]);
  }

  private static function forbidden(): \WP_Error
  {
    return new \WP_Error('crosswind_delivery_forbidden', 'This delivery request is unauthorized.', ['status' => 403]);
  }

  private static function conflict(): \WP_Error
  {
    return new \WP_Error('crosswind_delivery_conflict', 'The CMS revision or publication changed. Read the current delivery state.', ['status' => 409]);
  }

  private static function sequenceError(): \WP_Error
  {
    return new \WP_Error('crosswind_sequence_unavailable', 'The CMS revision is unavailable.', ['status' => 503]);
  }

  private static function pointerError(): \WP_Error
  {
    return new \WP_Error('crosswind_pointer_unavailable', 'The CSS pointer is unavailable.', ['status' => 503]);
  }

  private static function storageError(): \WP_Error
  {
    return new \WP_Error('crosswind_mirror_unavailable', 'The local CSS mirror is unavailable. Check the uploads location and permissions.', ['status' => 503]);
  }
}
