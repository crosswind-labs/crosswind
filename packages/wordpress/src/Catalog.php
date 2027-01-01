<?php

declare(strict_types=1);

namespace Crosswind\WordPress;

/**
 * Explicitly registered content inventory + save notification for a CSS worker.
 * No hooks or endpoints are installed unless register() is called on this site.
 */
class Catalog
{
  private string $workerUrl = '';
  private string $token = '';
  private ?array $postTypes = null;
  private bool $styles = false;
  private ?InventoryChanges $changes = null;
  private bool $dirty = false;
  private bool $registered = false;
  private ?int $blogId = null;
  private ?BlockInventory $inventory = null;
  private string $site = '';
  private bool $publishing = false;
  private bool $paired = false;
  /** Explicit managed pull delivery. Credentials belong in server environment settings. */
  private ?array $managed = null;
  private int $notificationTimeout = 30;
  /** @var null|callable(object): array */
  private $blocks = null;
  private const RETRY_HOOK = 'crosswind_catalog_retry';
  private string $outboxKey = 'crosswind_catalog_pending';
  private string $catalogRoute = '/catalog';
  private const PAGE_SIZE = 100;
  private const MAX_INVENTORY_BYTES = 4 * 1024 * 1024;
  private const MAX_DOCUMENTS = 100000;
  private const MAX_SEQUENCE = 9007199254740991;

  public function site(string $site): self
  {
    $this->assertConfigurable();
    if (!preg_match('/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/D', $site)) throw new \InvalidArgumentException('Invalid catalog site identifier.');
    if ($this->managed !== null && $this->site !== $site) throw new \LogicException('Set the site before configuring the managed connection.');
    $this->site = $site;
    return $this;
  }

  /** A self-hosted publication can share the sequence used by ManagedDelivery. */
  public function publishing(bool $enabled = true, bool $paired = false): self
  {
    $this->assertConfigurable();
    $this->publishing = $enabled;
    $this->paired = $paired;
    return $this;
  }

  public static function make(): static { return new static(); }

  public function workerUrl(string $url): self
  {
    $this->assertConfigurable();
    if (!filter_var($url, FILTER_VALIDATE_URL) || !in_array(parse_url($url, PHP_URL_SCHEME), ['http', 'https'], true)
      || parse_url($url, PHP_URL_USER) !== null || parse_url($url, PHP_URL_PASS) !== null
      || parse_url($url, PHP_URL_FRAGMENT) !== null) {
      throw new \InvalidArgumentException('An absolute HTTP worker URL is required.');
    }
    if ($this->managed !== null && $this->workerUrl !== $url) throw new \LogicException('A managed connection owns its notification URL.');
    $this->workerUrl = $url;
    return $this;
  }

  public function token(string $token): self { $this->assertConfigurable(); $this->token = $token; return $this; }
  public function managed(string $apiUrl, string $org, string $environment, string $contentToken, string $expectedHomeUrl, bool $allowLocalHttp = false): self
  {
    $this->assertConfigurable();
    if ($this->changes) throw new \LogicException('Choose delivery before configuring incremental inventory.');
    foreach ([$org, $environment] as $identifier) {
      if (!preg_match('/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/D', $identifier)) throw new \InvalidArgumentException('Invalid managed scope.');
    }
    if ($this->site === '' || !preg_match('/^cw_[a-f0-9]{32}\.[A-Za-z0-9_-]{43}$/D', $contentToken)) throw new \InvalidArgumentException('Set the site and a scoped content credential first.');
    foreach ([$apiUrl, $expectedHomeUrl] as $url) {
      $localHttp = $allowLocalHttp && function_exists('wp_get_environment_type') && wp_get_environment_type() === 'local'
        && parse_url($url, PHP_URL_SCHEME) === 'http' && parse_url($url, PHP_URL_HOST) === '127.0.0.1';
      if (!filter_var($url, FILTER_VALIDATE_URL) || (parse_url($url, PHP_URL_SCHEME) !== 'https' && !$localHttp)
        || parse_url($url, PHP_URL_USER) !== null || parse_url($url, PHP_URL_PASS) !== null
        || parse_url($url, PHP_URL_QUERY) !== null || parse_url($url, PHP_URL_FRAGMENT) !== null) {
        throw new \InvalidArgumentException('Managed URLs require HTTPS, or explicitly enabled local HTTP on 127.0.0.1, without credentials or query parameters.');
      }
    }
    $this->workerUrl(rtrim($apiUrl, '/') . '/v1/orgs/' . $org . '/sites/' . $this->site . '/environments/' . $environment . '/events');
    $this->managed = ['token' => $contentToken, 'home' => rtrim($expectedHomeUrl, '/')];
    $this->notificationTimeout = 5;
    return $this;
  }
  /** A queued service acknowledges quickly; legacy synchronous compilers can retain 30 seconds. */
  public function notificationTimeout(int $seconds): self
  {
    $this->assertConfigurable();
    if ($seconds < 1 || $seconds > 30) throw new \InvalidArgumentException('Notification timeout must be 1–30 seconds.');
    $this->notificationTimeout = $seconds;
    return $this;
  }
  public function postTypes(array $types): self { $this->assertConfigurable(); $this->postTypes = $types; return $this; }

  /** Opt in only when a post's projection is independent of other ordinary posts. */
  public function incremental(string $schema): self
  {
    $this->assertConfigurable();
    if ($this->managed === null && !$this->publishing) {
      throw new \LogicException('Configure managed delivery or self-hosted publishing first.');
    }
    $this->changes = new InventoryChanges($schema, get_current_blog_id(), $this->managed === null);
    return $this;
  }

  /** Restrict the compiler's copy to a tested style projection. */
  public function styleInventory(): self
  {
    $this->assertConfigurable();
    if (!$this->changes) throw new \LogicException('Configure incremental inventory first.');
    if ($this->inventory !== null) throw new \LogicException('Choose inventory() or styleInventory() for this selector.');
    $this->styles = true;
    return $this;
  }

  /** Receives a post and returns its blocks. The default is parse_blocks(). */
  public function blockParser(callable $parser): self
  {
    $this->assertConfigurable();
    $this->blocks = $parser;
    return $this;
  }

  /**
   * Project published posts to block names and explicit classes. Paths start at attrs.
   * @param list<string> $classFields
   * @param list<string> $variantFields
   */
  public function inventory(array $classFields = ['className'], array $variantFields = []): self
  {
    $this->assertConfigurable();
    if ($this->styles) throw new \LogicException('Choose inventory() or styleInventory() for this selector.');
    $this->inventory = new BlockInventory($this->parseBlocks(...), $classFields, $variantFields);
    return $this;
  }

  private function parseBlocks(object $post): array
  {
    return $this->blocks === null ? parse_blocks($post->post_content) : ($this->blocks)($post);
  }

  public function authorized(?string $token): bool
  {
    return $this->onRegisteredBlog() && $this->token !== '' && $token !== null && hash_equals($this->token, $token);
  }

  /** Use when a self-hosted worker already owns /catalog and its pending event. */
  public function separateManagedCatalog(): self
  {
    $this->assertConfigurable();
    if ($this->managed === null) throw new \LogicException('Configure a managed connection before separating its catalog.');
    $this->catalogRoute = '/managed-catalog';
    $this->outboxKey = 'crosswind_managed_catalog_pending';
    return $this;
  }

  public function register(): self
  {
    $this->assertSite();
    if ($this->registered) return $this;
    if ($this->inventory !== null) $this->assertInventorySite();
    if ($this->changes && $this->managed === null && !$this->publishing) {
      throw new \LogicException('Self-hosted incremental inventory requires publishing.');
    }
    if ($this->publishing && $this->catalogRoute !== '/catalog') {
      throw new \LogicException('The self-hosted publisher owns the original catalog.');
    }
    if ($this->paired && (!$this->publishing || $this->inventory === null || $this->managed !== null)) {
      throw new \LogicException('Paired host publishing requires an inventory and a self-hosted worker.');
    }
    if ($this->managed !== null && strlen($this->token) < 32) {
      throw new \LogicException('Use a separate catalog read secret of at least 32 characters.');
    }
    if ($this->workerUrl === '' || $this->token === '') {
      throw new \LogicException('Configure a worker URL and token before registering the content style catalog.');
    }
    if ($this->publishing && $this->site === '') throw new \LogicException('Publishing requires a site identifier.');
    if ($this->tracksSequence()) {
      $this->initializeRevision($this->sequenceKey(), '1');
    } elseif ($this->publishing) {
      // The first publication needs a revision row to lock, even before the first edit.
      $this->initializeRevision('crosswind_content_revision', 'initial');
    }
    $this->blogId = get_current_blog_id();
    $this->registered = true;
    add_action('rest_api_init', function (): void {
      register_rest_route('crosswind', $this->catalogRoute, [
        'methods' => 'GET',
        'callback' => $this->readSnapshot(...),
        'permission_callback' => fn($request) => $this->authorized($request->get_header('X-Crosswind-Token')),
      ]);
      if ($this->publishing) {
        register_rest_route('crosswind', '/catalog/invalidate', [
          'methods' => 'POST',
          'callback' => fn($request) => $this->invalidate($request->get_json_params() ?? []),
          'permission_callback' => fn($request) => $this->authorized($request->get_header('X-Crosswind-Token')),
        ]);
        register_rest_route('crosswind', '/catalog/manifest', [
          [
            'methods' => 'GET',
            'callback' => fn($request) => $this->manifest((string) $request->get_param('release')),
            'permission_callback' => fn($request) => $this->authorized($request->get_header('X-Crosswind-Token')),
          ],
          [
            'methods' => 'POST',
            'callback' => fn($request) => $this->publish($request->get_json_params() ?? []),
            'permission_callback' => fn($request) => $this->authorized($request->get_header('X-Crosswind-Token')),
          ],
        ]);
      }
    });
    if ($this->publishing) {
      // The worker invalidates the frontend only after the new CSS and manifest
      // are available. Native on-save ISR would race the CSS build.
      add_filter('cloakwp/decoupled/revalidate_on_save', '__return_false');
    }
    add_action('wp_after_insert_post', [$this, 'changed'], 100, 4);
    add_action('deleted_post', [$this, 'changed'], 100, 2);
    // ACF and REST meta updates have completed by shutdown. Coalesce repeated saves.
    add_action('acf/save_post', [$this, 'changed'], 100, 1);
    add_action('shutdown', [$this, 'notify'], 20);
    add_action(self::RETRY_HOOK, [$this, 'retry']);
    // Recover a durable event if the request ended before scheduling, or cron failed.
    if ($this->pendingMarker() !== null) $this->scheduleRetry();
    return $this;
  }

  public function changed(mixed $postId, ?object $post = null, bool $update = false, ?object $previous = null): void
  {
    if (!$this->onRegisteredBlog() || !is_numeric($postId)) return;
    if (wp_is_post_revision((int) $postId) || wp_is_post_autosave((int) $postId)) return;
    if ($this->tracksSequence()) {
      $before = $this->changes ? $this->sequence() : null;
      $this->advanceSequence();
      // A post type conversion can affect other posts that referenced it.
      if ($this->changes && (!$previous || $previous->post_type === ($post->post_type ?? null))) {
        $this->changes->record($before, $this->sequence(), (int) $postId, $this->inventoryScope(), $post);
      }
    }
    if ($this->publishing && !$this->tracksSequence()) update_option('crosswind_content_revision', bin2hex(random_bytes(16)), false);
    $this->queueNotification();
  }

  /** Bulk database copies do not run post-save hooks. The caller queues publication. */
  public function invalidate(array $input): mixed
  {
    $this->assertSite();
    $operation = $input['operation'] ?? '';
    if (!$this->publishing || ($input['site'] ?? null) !== $this->site
      || ($input['siteId'] ?? null) !== get_current_blog_id()
      || !is_string($operation) || !preg_match('/^[a-zA-Z0-9_-]{1,128}$/D', $operation)) {
      return new \WP_Error('invalid_publication', 'Invalid content publication scope.', ['status' => 400]);
    }
    // Repeated delivery must not supersede a build started by the same operation.
    // An editor save still advances the revision and takes precedence on retry.
    if (get_option('crosswind_bulk_operation', '') !== $operation) {
      if ($this->tracksSequence()) {
        $this->advanceSequence();
      } else {
        $revision = bin2hex(random_bytes(16));
        update_option('crosswind_content_revision', $revision, false);
        if (get_option('crosswind_content_revision') !== $revision) {
          return new \WP_Error('publication_not_saved', 'The content revision could not be saved.', ['status' => 500]);
        }
      }
      update_option('crosswind_bulk_operation', $operation, false);
    }
    $response = rest_ensure_response([
      'ok' => true, 'site' => $this->site, 'siteId' => get_current_blog_id(),
      'contentRevision' => $this->publicationRevision(),
    ]);
    $response->header('Cache-Control', 'no-store');
    return $response;
  }

  private function inventoryScope(): string
  {
    $scope = $this->changes->scope($this->site, $this->types(false), $this->publishing, $this->inventory?->projection());
    return $this->styles ? hash('sha256', StyleInventory::SCHEMA . $scope) : $scope;
  }

  private function readSnapshot(object $request): mixed
  {
    $includeUnpublished = filter_var($request->get_param('include_unpublished'), FILTER_VALIDATE_BOOL);
    if ($includeUnpublished && $this->tracksSequence()) {
      return new \WP_Error('crosswind_published_only', 'This catalog exports published posts only.', ['status' => 400]);
    }
    try {
      $negotiated = $this->changes && $request->get_header('X-Crosswind-Inventory') === 'wordpress-v1';
      if ($negotiated) {
        $this->assertSite();
        $scope = $this->inventoryScope();
        $base = (string) $request->get_header('X-Crosswind-Base');
        $before = $this->sequence();
        $ids = $this->changes->changedIds($base, $scope, $before);
        $snapshot = $this->collect(get_current_blog_id(), false, $before, false, $ids);
        $this->assertSite();
        if ($this->sequence() !== $before) throw new \RuntimeException('Inventory changed during collection.');
        $payload = $ids === null ? $snapshot : [
          'format' => 'crosswind-wordpress-delta-v1',
          'base' => $base,
          'snapshot' => $snapshot,
          'removed' => array_values(array_diff($ids, array_column($snapshot['documents'], 'id'))),
        ];
        $response = rest_ensure_response($payload);
        $response->header('X-Crosswind-Inventory', "$scope.$before");
        if ($this->styles) $response->header('X-Crosswind-Documents', StyleInventory::SCHEMA);
      } else {
        $response = rest_ensure_response($this->snapshot($includeUnpublished));
      }
      $response->header('Cache-Control', $this->changes ? 'private, no-store' : 'no-store');
      return $response;
    } catch (\LengthException) {
      return new \WP_Error('crosswind_inventory_too_large', 'The complete inventory exceeds the 4 MiB or 100,000 document limit.', ['status' => 413]);
    } catch (\RuntimeException | \LogicException) {
      return new \WP_Error('crosswind_inventory_unavailable', 'A complete published inventory is unavailable. Retry collection.', ['status' => 503]);
    }
  }

  /** Supply a sequence only when exporting an unregistered inventory from an offline copy. */
  public function snapshot(bool $includeUnpublished = false, ?int $sourceSequence = null): array
  {
    $this->assertSite();
    if ($this->inventory !== null) $this->assertInventorySite();
    if ($includeUnpublished && $this->tracksSequence()) throw new \LogicException('This catalog exports published content only.');
    $offline = $this->inventory !== null && !$this->registered && $this->managed === null;
    if ($offline && ($sourceSequence === null || $sourceSequence < 1 || $sourceSequence > self::MAX_SEQUENCE)) {
      throw new \InvalidArgumentException('Provide a positive, safe sourceSequence for an offline inventory.');
    }
    if (!$offline && $sourceSequence !== null) throw new \InvalidArgumentException('Only offline inventories accept a supplied sourceSequence.');

    $blogId = get_current_blog_id();
    $tracked = !$offline && $this->tracksSequence();
    for ($attempt = 0; $attempt < 2; $attempt++) {
      $before = $tracked ? $this->sequence() : $sourceSequence;
      try {
        $snapshot = $this->collect($blogId, $includeUnpublished, $before, $offline);
      } catch (\RuntimeException $error) {
        // A reference or page may have disappeared during a concurrent edit.
        $this->assertSite($blogId);
        if (!$tracked || $before === $this->sequence()) throw $error;
        continue;
      }
      $this->assertSite($blogId);
      if (!$tracked || $before === $this->sequence()) return $snapshot;
      unset($snapshot);
    }
    throw new \RuntimeException('Content changed during snapshot collection. Retry.');
  }

  private function collect(int $blogId, bool $includeUnpublished, ?int $sequence, bool $offline, ?array $ids = null): array
  {
    $snapshot = [
      'version' => 1,
      'siteId' => $blogId,
      'site' => $this->site,
      'contentRevision' => $offline ? 'inventory-' . str_repeat('0', 64) : $this->revision($sequence),
      'publishing' => $this->inventory !== null || $this->publishing,
      'documents' => [],
    ];
    if ($sequence !== null) $snapshot['sourceSequence'] = $sequence;
    if ($this->inventory === null) {
      $uploads = wp_upload_dir();
      $publicRoot = rtrim(dirname(ABSPATH), '/');
      $snapshot['uploads'] = ['path' => ltrim(substr($uploads['basedir'], strlen($publicRoot)), '/'), 'url' => $uploads['baseurl']];
    }

    // Count the exact encoded envelope and each additional comma without serializing the full tree twice.
    $bounded = $this->inventory !== null || $this->styles;
    $bytes = $bounded ? strlen($this->encode($snapshot)) : 0;
    $digest = $offline ? hash_init('sha256') : null;
    foreach ($this->posts($includeUnpublished, $blogId, $ids) as $post) {
      if ($this->inventory === null) {
        if (!has_blocks($post->post_content)) continue;
        $blocks = $this->parseBlocks($post);
        $document = [
          'id' => $post->ID,
          'type' => $post->post_type,
          'blocks' => $this->styles ? StyleInventory::project($blocks) : $blocks,
        ];
      } else {
        $document = $this->inventory->document($post);
      }
      if ($bounded) {
        $json = $this->encode($document);
        $bytes += strlen($json) + ($snapshot['documents'] ? 1 : 0);
        if ($bytes > self::MAX_INVENTORY_BYTES || count($snapshot['documents']) >= self::MAX_DOCUMENTS) {
          throw new \LengthException('The complete WordPress inventory exceeds 4 MiB or 100,000 documents.');
        }
        if ($digest !== null) hash_update($digest, $json . "\n");
      }
      $snapshot['documents'][] = $document;
    }
    if ($digest !== null) $snapshot['contentRevision'] = 'inventory-' . hash_final($digest);
    return $snapshot;
  }

  private function encode(array $value): string
  {
    $bytes = wp_json_encode($value);
    if ($bytes === false) throw new \RuntimeException('A WordPress inventory document could not be encoded.');
    return $bytes;
  }

  private function types(bool $includeUnpublished): array
  {
    $types = $this->postTypes ?? array_values(get_post_types(['public' => true]));
    if ($includeUnpublished && $this->postTypes === null) $types = [...$types, 'wp_block', 'template-partial'];
    $exclude = $this->inventory === null ? ['attachment'] : ['attachment', 'wp_block', 'template-partial', 'revision'];
    return array_values(array_diff(array_unique($types), $exclude));
  }

  /** Read the next page only after projection has discarded the previous posts' bodies. */
  private function posts(bool $includeUnpublished, int $blogId, ?array $ids): \Generator
  {
    global $wpdb;
    $types = $this->types($includeUnpublished);
    if (!$types || $ids === []) return;
    $query = [
      'post_type' => $types,
      'post_status' => $includeUnpublished ? ['publish', 'draft', 'pending', 'future', 'private'] : ['publish'],
      'numberposts' => self::PAGE_SIZE, 'orderby' => 'ID', 'order' => 'ASC',
      'cache_results' => false, 'update_post_meta_cache' => false, 'update_post_term_cache' => false,
    ];
    $publicOnly = $this->inventory !== null || $this->changes !== null;
    if ($publicOnly) $query['has_password'] = false;
    if ($ids !== null) $query['post__in'] = $ids;
    $previous = 0;
    for ($offset = 0; ; $offset += self::PAGE_SIZE) {
      $this->assertSite($blogId);
      $page = get_posts([...$query, 'offset' => $offset]);
      if (!empty($wpdb->last_error) || !is_array($page) || count($page) > self::PAGE_SIZE) {
        throw new \RuntimeException('WordPress could not read a complete page of published posts.');
      }
      foreach ($page as $post) {
        if (!is_int($post->ID ?? null) || $post->ID <= $previous) {
          throw new \RuntimeException('WordPress returned a duplicate or unordered post. Retry collection.');
        }
        $previous = $post->ID;
        if ($publicOnly && (($post->post_status ?? '') !== 'publish' || ($post->post_password ?? '') !== '')) continue;
        yield $post;
      }
      if (count($page) < self::PAGE_SIZE) return;
      unset($page);
    }
  }

  public function manifest(string $release): mixed
  {
    $this->assertSite();
    if (!$this->validIdentifier($release)) return new \WP_Error('invalid_release', 'Invalid CSS release.', ['status' => 400]);
    global $wpdb;
    $raw = $wpdb->get_var($wpdb->prepare(
      "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", $this->manifestKey($release),
    ));
    if (!empty($wpdb->last_error)) return self::storageError();
    $manifest = maybe_unserialize($raw);
    if (!is_array($manifest)) return new \WP_Error('missing_styles', 'This frontend release has no published CSS.', ['status' => 404]);
    $response = rest_ensure_response($manifest);
    $response->header('Cache-Control', 'no-store');
    return $response;
  }

  public function publish(array $manifest): mixed
  {
    $this->assertSite();
    $release = $manifest['release'] ?? '';
    $url = $manifest['cssUrl'] ?? '';
    if (!$this->publishing || ($manifest['version'] ?? null) !== 1 || ($manifest['site'] ?? null) !== $this->site
      || !is_string($release) || !$this->validIdentifier($release)
      || !is_string($url) || !filter_var($url, FILTER_VALIDATE_URL) || !in_array(parse_url($url, PHP_URL_SCHEME), ['http', 'https'], true)
      || parse_url($url, PHP_URL_USER) !== null || parse_url($url, PHP_URL_PASS) !== null
      || parse_url($url, PHP_URL_FRAGMENT) !== null
      || !is_string($manifest['hash'] ?? null) || !preg_match('/^[a-f0-9]{64}$/D', $manifest['hash'])
      || !is_int($manifest['bytes'] ?? null) || $manifest['bytes'] < 0
      || !is_int($manifest['gzipBytes'] ?? null) || $manifest['gzipBytes'] < 0) {
      return new \WP_Error('invalid_styles', 'Invalid CSS publication.', ['status' => 400]);
    }
    $key = $this->manifestKey($release);
    $source = $this->tracksSequence() ? $this->sequenceKey() : 'crosswind_content_revision';
    $before = $this->publicationState($key, $source);
    if ($before === null) return self::storageError();
    if (($manifest['contentRevision'] ?? '') !== $before['revision']) {
      return new \WP_Error('stale_styles', 'Content changed during compilation. Fetch the inventory and retry.', ['status' => 409]);
    }
    // Keep WordPress's serialized option format so existing readers and releases still work.
    $next = maybe_serialize($manifest);
    if ($before['raw'] !== $next) {
      if (!$this->commitManifest($key, $source, $before, $next)) return self::storageError();
      wp_cache_delete($key, 'options');
      if (isset(wp_cache_get('notoptions', 'options')[$key])) wp_cache_delete('notoptions', 'options');
    }

    // A no-op can be an identical retry or a concurrent winner. Read both rows
    // together and bypass request-local caches before acknowledging this write.
    $after = $this->publicationState($key, $source);
    if ($after === null) return self::storageError();
    if ($after['revision'] !== $manifest['contentRevision'] || $after['raw'] !== $next) {
      return new \WP_Error('stale_styles', 'Content or publication changed. Fetch the current inventory and retry.', ['status' => 409]);
    }
    return rest_ensure_response(['ok' => true]);
  }

  private function publicationState(string $key, string $source): ?array
  {
    global $wpdb;
    $rows = $wpdb->get_results($wpdb->prepare(
      "SELECT option_name, option_value FROM {$wpdb->options} WHERE option_name IN (%s, %s)", $source, $key,
    ), OBJECT_K);
    if (!is_array($rows) || !empty($wpdb->last_error)) return null;
    $value = $rows[$source]->option_value ?? null;
    if (!is_string($value) || $value === '') return null;
    $revision = $value;
    if ($this->tracksSequence()) {
      if (!self::validSequence($value)) return null;
      $revision = $this->revision((int) $value);
    }
    return ['value' => $value, 'revision' => $revision, 'raw' => $rows[$key]->option_value ?? null];
  }

  private function commitManifest(string $key, string $source, array $before, string $next): bool
  {
    global $wpdb;
    if ($before['raw'] === null) {
      // Lock the matching revision for this statement. A simultaneous first
      // publisher can create the pointer once, never replace another winner.
      $sql = $wpdb->prepare(
        "INSERT INTO {$wpdb->options} (option_name, option_value, autoload)
         SELECT %s, %s, 'off' FROM {$wpdb->options} AS revision
         WHERE revision.option_name = %s AND BINARY revision.option_value = BINARY %s
         FOR UPDATE ON DUPLICATE KEY UPDATE option_value = {$wpdb->options}.option_value",
        $key, $next, $source, $before['value'],
      );
    } else {
      // Never recreate a deleted pointer or overwrite a concurrent publication,
      // even if two workers compiled the same content revision.
      $sql = $wpdb->prepare(
        "UPDATE {$wpdb->options} AS pointer
         JOIN {$wpdb->options} AS revision ON revision.option_name = %s
         SET pointer.option_value = %s
         WHERE pointer.option_name = %s AND BINARY pointer.option_value = BINARY %s
         AND BINARY revision.option_value = BINARY %s",
        $source, $next, $key, $before['raw'], $before['value'],
      );
    }
    return $wpdb->query($sql) !== false;
  }

  private static function storageError(): \WP_Error
  {
    return new \WP_Error('style_storage_failed', 'The CSS publication could not be verified in storage.', ['status' => 500]);
  }

  private function validIdentifier(string $value): bool { return (bool) preg_match('/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/D', $value); }
  private function manifestKey(string $release): string { return 'crosswind_manifest_' . hash('sha256', $release); }
  private function assertConfigurable(): void
  {
    if ($this->registered) throw new \LogicException('A registered content style catalog cannot be reconfigured.');
  }

  private function queueNotification(): void
  {
    // update_option() chooses INSERT or UPDATE after a cached read. A concurrent
    // acknowledgement may delete that row in between. Upsert a fresh marker
    // so the acknowledgement can only clear the save it actually delivered.
    global $wpdb;
    $marker = bin2hex(random_bytes(16));
    $written = $wpdb->query($wpdb->prepare(
      "INSERT INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, %s, 'off')
       ON DUPLICATE KEY UPDATE option_value = %s",
      $this->outboxKey, $marker, $marker,
    ));
    if (!$written) throw new \RuntimeException('The catalog notification could not be saved.');
    wp_cache_delete($this->outboxKey, 'options');
    if (isset(wp_cache_get('notoptions', 'options')[$this->outboxKey])) wp_cache_delete('notoptions', 'options');
    $this->dirty = true;
    $this->scheduleRetry();
  }

  private function pendingMarker(): ?string
  {
    global $wpdb;
    return $wpdb->get_var($wpdb->prepare(
      "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", $this->outboxKey,
    ));
  }

  private function scheduleRetry(): void
  {
    if (!wp_next_scheduled(self::RETRY_HOOK)) wp_schedule_single_event(time() + 60, self::RETRY_HOOK);
  }

  public function notify(): void
  {
    if (!$this->dirty || !$this->onRegisteredBlog()) return;
    $this->assertSite();
    $this->dirty = false;
    $pending = $this->pendingMarker();
    if (!is_string($pending) || $pending === '') return;
    if ($this->managed !== null) {
      $headers = ['Content-Type' => 'application/json', 'Authorization' => 'Bearer ' . $this->managed['token']];
      $body = ['sequence' => $this->sequence()];
    } else {
      $headers = ['Content-Type' => 'application/json', 'X-Crosswind-Token' => $this->token];
      $body = ['version' => 1, 'siteId' => get_current_blog_id(), 'event' => 'content-changed'];
    }
    $response = wp_remote_post($this->workerUrl, [
      'timeout' => $this->notificationTimeout,
      'redirection' => 0,
      'headers' => $headers,
      // Fetch the inventory in a REST request, where ACF's block formatters are
      // registered. Admin and WP-CLI save contexts do not have the same parser.
      'body' => wp_json_encode($body),
    ]);
    $result = is_wp_error($response) ? null : json_decode(wp_remote_retrieve_body($response), true);
    $accepted = is_array($result)
      && in_array(wp_remote_retrieve_response_code($response), [200, 202], true)
      && ($this->managed !== null
        ? is_int($result['generation'] ?? null) && $result['generation'] > 0
        : ($result['ok'] ?? false) === true);
    if (!$accepted) {
      error_log('Content style catalog worker failed. The previous stylesheet remains active.');
      $this->scheduleRetry();
      return;
    }

    // A save in another request may have replaced the outbox during the POST.
    $this->assertSite();
    global $wpdb;
    $deleted = $wpdb->delete($wpdb->options, ['option_name' => $this->outboxKey, 'option_value' => $pending], ['%s', '%s']);
    wp_cache_delete($this->outboxKey, 'options');
    if (!$deleted && $this->pendingMarker() !== null) $this->scheduleRetry();
  }

  public function retry(): void
  {
    if (!$this->onRegisteredBlog()) return;
    $this->dirty = true;
    $this->notify();
  }

  private function onRegisteredBlog(): bool
  {
    return ($this->blogId === null || $this->blogId === get_current_blog_id())
      && ($this->changes === null || $this->changes->currentBlog());
  }

  private function assertSite(?int $readingBlog = null): void
  {
    if (!$this->onRegisteredBlog() || ($readingBlog !== null && $readingBlog !== get_current_blog_id())) {
      throw new \LogicException('The active WordPress site changed. Restore the original blog before reading its catalog.');
    }
    if ($this->managed !== null && rtrim(home_url(), '/') !== $this->managed['home']) {
      throw new \LogicException('Managed publishing is disabled: the CMS URL differs from its server-side binding. Check this environment after a database copy.');
    }
  }

  private function assertInventorySite(): void
  {
    if ($this->site === '' || strlen($this->site) > 96) throw new \LogicException('Inventory requires a site identifier of up to 96 characters.');
  }

  private function tracksSequence(): bool
  {
    return $this->managed !== null || $this->inventory !== null || $this->changes !== null;
  }

  private function initializeRevision(string $key, string $initial): void
  {
    if (get_option($key, null) !== null) return;
    global $wpdb;
    // WordPress add_option() can replace a row on a duplicate key. A delayed
    // first request must never reset a counter already advanced by a save.
    $result = $wpdb->query($wpdb->prepare(
      "INSERT INTO {$wpdb->options} (option_name, option_value, autoload)
       VALUES (%s, %s, 'off') ON DUPLICATE KEY UPDATE option_name = option_name",
      $key, $initial,
    ));
    if ($result === false) throw new \RuntimeException('The publication revision could not be initialized.');
    wp_cache_delete($key, 'options');
    wp_cache_delete('notoptions', 'options');
  }

  private function sequenceKey(): string
  {
    return ($this->paired || $this->managed !== null) ? 'crosswind_managed_sequence' : 'crosswind_inventory_sequence';
  }

  private function revision(?int $sequence): string
  {
    return $sequence === null
      ? (string) get_option('crosswind_content_revision', 'initial')
      : (($this->paired || $this->managed !== null) ? 'managed-' : 'inventory-') . $sequence;
  }

  private function publicationRevision(): string
  {
    return $this->revision($this->tracksSequence() ? $this->sequence() : null);
  }

  private static function validSequence(mixed $value): bool
  {
    return is_string($value) && preg_match('/^[1-9][0-9]{0,15}$/D', $value) && (int) $value <= self::MAX_SEQUENCE;
  }

  private function sequence(): int
  {
    // Read the database directly because request-local caches can miss concurrent saves.
    global $wpdb;
    $value = $wpdb->get_var($wpdb->prepare("SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", $this->sequenceKey()));
    if (!self::validSequence($value)) {
      throw new \RuntimeException('Invalid source sequence. Restore a valid counter before publishing.');
    }
    return (int) $value;
  }

  private function advanceSequence(int $minimum = 1): void
  {
    $this->assertSite();
    global $wpdb;
    $key = $this->sequenceKey();
    // Registration creates the counter. Update that single row without an
    // insert intention lock while other requests acknowledge nearby events.
    // Losing the counter must never restart an existing source at sequence 1.
    $result = $wpdb->query($wpdb->prepare(
      "UPDATE {$wpdb->options} SET option_value = GREATEST(CAST(option_value AS UNSIGNED) + 1, %d)
       WHERE option_name = %s AND option_value REGEXP '^[1-9][0-9]{0,15}$'
       AND CAST(option_value AS UNSIGNED) < 9007199254740991",
      $minimum, $key,
    ));
    wp_cache_delete($key, 'options');
    if (!$result) throw new \RuntimeException('The source sequence could not be advanced.');
  }

  /** After a database restore, choose a sequence above the last accepted sequence. */
  public function resync(int $minimumSequence): void
  {
    if (($this->managed === null && !$this->changes) || $minimumSequence < 1 || $minimumSequence >= self::MAX_SEQUENCE) throw new \InvalidArgumentException('Configure managed delivery or incremental inventory and use a valid minimum sequence.');
    $this->advanceSequence($minimumSequence);
    $this->queueNotification();
  }
}
