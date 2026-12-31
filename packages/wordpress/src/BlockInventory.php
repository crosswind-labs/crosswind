<?php

declare(strict_types=1);

namespace Crosswind\WordPress;

/** Project a published post into the renderer inputs used by the CSS selector. */
final class BlockInventory
{
  private readonly \Closure $parse;
  private readonly array $classFields;
  private readonly array $variantFields;

  /**
   * The parser receives each post, including referenced wp_block posts.
   * Both field lists contain explicit paths relative to the block's attrs array.
   *
   * @param callable(object): array $parse
   * @param list<string> $classFields
   * @param list<string> $variantFields
   */
  public function __construct(callable $parse, array $classFields = ['className'], array $variantFields = [])
  {
    $this->parse = \Closure::fromCallable($parse);
    $this->classFields = self::paths($classFields);
    $this->variantFields = self::paths($variantFields);
  }

  /** Bind incremental cursors to the exact set of projected attributes. */
  public function projection(): array
  {
    return [array_keys($this->classFields), array_keys($this->variantFields)];
  }

  private static function paths(array $fields): array
  {
    if (!array_is_list($fields)) throw new \InvalidArgumentException('Expected a list of block attribute paths.');
    $result = [];
    foreach ($fields as $path) {
      if (!is_string($path) || !preg_match('/^[a-zA-Z_][a-zA-Z0-9_-]*(?:\.[a-zA-Z_][a-zA-Z0-9_-]*)*$/D', $path)) {
        throw new \InvalidArgumentException('Use explicit block attribute paths such as className or data.layout.');
      }
      $result[$path] = explode('.', $path);
    }
    return $result;
  }

  /** @return array{id:string,type:string,blocks:list<string>,candidates:list<string>,variants?:array<string,list<string>>} */
  public function document(object $post): array
  {
    $id = $post->ID ?? null;
    $type = $post->post_type ?? null;
    if (!is_int($id) || $id < 1 || !is_string($type) || !preg_match('/^[a-zA-Z0-9_-]+$/D', $type)) {
      throw new \UnexpectedValueException('Expected a WordPress post with a positive ID and a post type.');
    }
    if (($post->post_status ?? 'publish') !== 'publish' || ($post->post_password ?? '') !== '') {
      throw new \UnexpectedValueException("WordPress post {$id} is unavailable for public inventory.");
    }

    // Reference state belongs to this document. A later read may see a new revision or another blog.
    $seen = ['blocks' => [], 'candidates' => [], 'variants' => [], 'references' => []];
    $this->visit($this->parsePost($post), $id, $seen, 0);
    $document = [
      'id' => (string) $id,
      'type' => $type,
      'blocks' => self::sortedKeys($seen['blocks']),
      'candidates' => self::sortedKeys($seen['candidates']),
    ];
    if ($seen['variants']) {
      ksort($seen['variants'], SORT_STRING);
      foreach ($seen['variants'] as $name => $keys) $document['variants'][$name] = self::sortedKeys($keys);
    }
    return $document;
  }

  private static function sortedKeys(array $set): array
  {
    // PHP casts numeric string keys to integers. Wire candidates and keys must remain strings.
    $keys = array_map('strval', array_keys($set));
    sort($keys, SORT_STRING);
    return $keys;
  }

  private function parsePost(object $post): array
  {
    try {
      $blocks = ($this->parse)($post);
    } catch (\Throwable) {
      // A custom parser's exception can include the entire post body.
      throw new \RuntimeException("Block parser failed for WordPress post {$post->ID}.");
    }
    if (!is_array($blocks)) throw new \UnexpectedValueException("Expected a block list for WordPress post {$post->ID}.");
    return $blocks;
  }

  private function visit(array $nodes, int $id, array &$seen, int $depth): void
  {
    if ($depth > 128) throw new \RuntimeException("WordPress post {$id} exceeds 128 nested block levels.");
    if (!array_is_list($nodes)) throw new \UnexpectedValueException("Expected a block list for WordPress post {$id}.");
    foreach ($nodes as $node) {
      if (!is_array($node)) throw new \UnexpectedValueException("Invalid block in WordPress post {$id}.");
      $name = array_key_exists('blockName', $node) ? $node['blockName'] : ($node['name'] ?? false);
      // parse_blocks() returns null for freeform text between blocks.
      if ($name === null) continue;
      if (!is_string($name) || !preg_match('~^[a-zA-Z_][a-zA-Z0-9_.-]*(?:/[a-zA-Z0-9_.-]+)*$~D', $name)) {
        throw new \UnexpectedValueException("Invalid block name in WordPress post {$id}.");
      }
      $attrs = array_key_exists('attrs', $node) ? $node['attrs'] : [];
      $children = array_key_exists('innerBlocks', $node) ? $node['innerBlocks']
        : (array_key_exists('children', $node) ? $node['children'] : []);
      if (!is_array($attrs) || ($attrs && array_is_list($attrs)) || !is_array($children)) {
        throw new \UnexpectedValueException("Invalid attributes or children on {$name} in WordPress post {$id}.");
      }
      foreach (self::values($attrs, $this->classFields, $id) as $path => $value) {
        $tokens = preg_split('/[\s\x{FEFF}]+/u', $value, -1, PREG_SPLIT_NO_EMPTY);
        if ($tokens === false || str_contains($value, "\0") || preg_match('~</?[a-zA-Z][^<>]*>|<!--~', $value)) {
          throw new \UnexpectedValueException("Expected CSS classes in attrs.{$path} on WordPress post {$id}.");
        }
        foreach ($tokens as $token) $seen['candidates'][$token] = true;
      }
      if ($name === 'core/block') {
        $this->reference($attrs['ref'] ?? null, $id, $seen, $depth);
        continue;
      }
      $seen['blocks'][$name] = true;
      foreach (self::values($attrs, $this->variantFields, $id) as $path => $key) {
        if (strlen($key) > 64 || !preg_match('/^[a-zA-Z0-9_-]+(?:\+[a-zA-Z0-9_-]+)*$/D', $key)) {
          throw new \UnexpectedValueException("Expected a short variant key in attrs.{$path} on WordPress post {$id}.");
        }
        $seen['variants'][$name][$key] = true;
      }
      if ($children) $this->visit($children, $id, $seen, $depth + 1);
    }
  }

  /** Missing fields are optional. A malformed field must never silently remove styles. */
  private static function values(array $attrs, array $paths, int $id): \Generator
  {
    foreach ($paths as $path => $parts) {
      $value = $attrs;
      foreach ($parts as $part) {
        if (!is_array($value)) throw new \UnexpectedValueException("Invalid path attrs.{$path} on WordPress post {$id}.");
        if (!array_key_exists($part, $value)) continue 2;
        $value = $value[$part];
      }
      if (!is_string($value)) throw new \UnexpectedValueException("Expected a string in attrs.{$path} on WordPress post {$id}.");
      yield $path => $value;
    }
  }

  private function reference(mixed $ref, int $id, array &$seen, int $depth): void
  {
    if (!is_int($ref) || $ref < 1) throw new \UnexpectedValueException("Invalid reusable block reference on WordPress post {$id}.");
    if (isset($seen['references'][$ref])) {
      if ($seen['references'][$ref] === 'active') throw new \RuntimeException("Reusable block cycle through {$ref} on WordPress post {$id}.");
      return;
    }
    $post = get_post($ref);
    if (($post->ID ?? null) !== $ref || ($post->post_type ?? null) !== 'wp_block'
      || ($post->post_status ?? null) !== 'publish' || ($post->post_password ?? '') !== '') {
      throw new \RuntimeException("Unresolved reusable block {$ref} on WordPress post {$id}. Check its publication status.");
    }
    $seen['references'][$ref] = 'active';
    $this->visit($this->parsePost($post), $id, $seen, $depth + 1);
    $seen['references'][$ref] = 'done';
  }
}
