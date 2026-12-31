<?php
declare(strict_types=1);

namespace Crosswind\WordPress;

/** Compiler input only. Opt in after checking the site's selector against full blocks. */
final class StyleInventory
{
  public const SCHEMA = 'styles-v1';

  public static function project(array $blocks): array
  {
    foreach ($blocks as $index => $block) {
      if (!is_array($block)) continue;
      $text = $block['attrs']['content'] ?? null;
      if (in_array($block['name'] ?? null, ['core/paragraph', 'core/heading', 'core/list-item'], true)
        && is_string($text) && stripos($text, 'class') === false) {
        $blocks[$index]['attrs']['content'] = '';
      }
      if (is_array($block['innerBlocks'] ?? null)) {
        $blocks[$index]['innerBlocks'] = self::project($block['innerBlocks']);
      }
      // WordPress inserts a space in bare line breaks when saving text fields.
      // Preserve attributed tags, class strings, and all non-label fields.
      if (is_array($block['data'] ?? null)) {
        $blocks[$index]['data'] = self::labels($block['data']);
      }
    }
    return $blocks;
  }

  private static function labels(array $data): array
  {
    foreach ($data as $key => $value) {
      if (is_array($value)) $data[$key] = self::labels($value);
      elseif ($key === 'label' && is_string($value)) $data[$key] = str_replace('<br/>', '<br />', $value);
    }
    return $data;
  }
}
