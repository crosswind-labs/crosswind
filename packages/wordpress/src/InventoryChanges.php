<?php
declare(strict_types=1);

namespace Crosswind\WordPress;

/**
 * A bounded journal for one WordPress catalog. Each slot names a post,
 * never a post body. A missing or overwritten slot requires a complete read.
 */
final class InventoryChanges
{
  private const WINDOW = 64;
  private const PREFIX = 'crosswind_inventory_change_';

  public function __construct(private string $schema, private int $blog, private bool $selfHosted = false) {
    if (!preg_match('/^[A-Za-z0-9_-]{1,96}$/D', $schema)) {
      throw new \InvalidArgumentException('Provide a stable inventory schema identifier.');
    }
  }

  public function currentBlog(): bool
  {
    return get_current_blog_id() === $this->blog;
  }

  public function assertBlog(): void
  {
    if (!$this->currentBlog()) {
      throw new \LogicException('The inventory belongs to another WordPress blog.');
    }
  }

  public function scope(string $site, array $types, bool $publishing, ?array $projection = null): string
  {
    $this->assertBlog();
    sort($types, SORT_STRING);
    $inputs = [$site, $this->blog, home_url(), $types, $publishing, $this->schema];
    if ($this->selfHosted) $inputs[] = 'self-hosted';
    if ($projection !== null) $inputs[] = $projection;
    return hash('sha256', json_encode($inputs, JSON_THROW_ON_ERROR));
  }

  private function slot(int $sequence): string
  {
    // The two catalogs can be registered together and advance independently.
    return ($this->selfHosted ? 'crosswind_host_change_' : self::PREFIX) . ($sequence % self::WINDOW);
  }

  public function record(int $before, int $after, int $postId, string $scope, ?object $post): void
  {
    $this->assertBlog();
    // An overlapping writer can move the counter between the two reads.
    // Never assign this post to a sequence that could belong to another save.
    if ($after !== $before + 1 || $postId < 1) return;
    $post ??= get_post($postId);
    $type = $post->post_type ?? '';
    // A referenced item can change the projection of any number of other posts.
    // Unknown deletions and shared content deliberately leave a gap.
    if (($post->ID ?? null) !== $postId || !is_string($type) || $type === ''
      || in_array($type, ['wp_block', 'wp_template', 'wp_template_part', 'template-partial', 'attachment', 'wp_navigation'], true)) return;
    update_option($this->slot($after), "$scope.$after.$postId", false);
  }

  /** @return list<int>|null */
  public function changedIds(string $base, string $scope, int $current): ?array
  {
    $this->assertBlog();
    if (!preg_match('/^([a-f0-9]{64})\.([1-9][0-9]{0,15})$/D', $base, $match)
      || $match[1] !== $scope) return null;
    $from = (int) $match[2];
    if ($from >= $current || $current - $from > self::WINDOW) return null;
    global $wpdb;
    $slots = [];
    for ($i = $from + 1; $i <= $current; ++$i) $slots[$this->slot($i)] = $i;
    // Read the whole range together, bypassing the request's option cache.
    $params = implode(',', array_fill(0, count($slots), '%s'));
    $rows = $wpdb->get_results($wpdb->prepare(
      "SELECT option_name, option_value FROM {$wpdb->options} WHERE option_name IN ($params)",
      ...array_keys($slots)
    ));
    if (!is_array($rows) || !empty($wpdb->last_error) || count($rows) !== count($slots)) return null;
    $ids = [];
    foreach ($rows as $row) {
      $key = $row->option_name;
      if (!isset($slots[$key])) return null;
      $prefix = $scope . '.' . $slots[$key] . '.';
      $value = $row->option_value;
      if (!is_string($value) || !str_starts_with($value, $prefix)) return null;
      $id = substr($value, strlen($prefix));
      if (!preg_match('/^[1-9][0-9]{0,15}$/D', $id) || (int) $id > 9007199254740991) return null;
      $ids[(int) $id] = true;
      unset($slots[$key]);
    }
    $ids = array_keys($ids);
    sort($ids, SORT_NUMERIC);
    return $ids;
  }
}
