<?php
declare(strict_types=1);

// CLI only. The web server's document root is the temporary WordPress copy.
if (PHP_SAPI !== 'cli' || getenv('FIELD_ROOT') === false) exit(1);
$root = realpath(getenv('FIELD_ROOT'));
if (!$root || !is_file("$root/.field-notes")) exit(1);
$mode = $argv[1];
$_SERVER['HTTP_HOST'] = substr(getenv('CROSSWIND_CMS_URL'), 7);
$_SERVER['REQUEST_URI'] = '/';
if ($mode === 'install') define('WP_INSTALLING', true);
require "$root/wp-load.php";
if (DB_NAME !== 'field_notes' || wp_get_environment_type() !== 'local') exit(1);

if ($mode === 'install') {
    require_once ABSPATH . 'wp-admin/includes/upgrade.php';
    add_filter('pre_wp_mail', '__return_true');
    if (is_blog_installed()) throw new RuntimeException('Use an empty database.');
    wp_install('Field Notes', 'editor', 'editor@example.test', false, '', getenv('FIELD_PASSWORD'));
    foreach (get_posts(['post_type' => 'page','post_status' => 'any','numberposts' => -1]) as $page) wp_delete_post($page->ID, true);
    update_option('permalink_structure', '/%postname%/');
    flush_rewrite_rules(false);
    exit;
}
if (!WP_Block_Type_Registry::get_instance()->is_registered('field/hero')) throw new RuntimeException('Hero was not registered.');
if ($mode === 'save') {
    $updates = json_decode(stream_get_contents(STDIN), true, flags: JSON_THROW_ON_ERROR);
    foreach ($updates as $slug => $page) {
        $existing = get_page_by_path($slug, OBJECT, 'page');
        $body = '';
        foreach ($page['blocks'] as $block) {
            $body .= get_comment_delimited_block_content($block['name'], [
                'text' => $block['text'], 'className' => $block['spacing'] ?? '',
            ], '') . "\n";
        }
        $data = wp_slash([
            'post_title' => $page['title'], 'post_name' => $slug, 'post_content' => $body,
            'post_status' => $page['status'] ?? 'publish', 'post_type' => 'page',
        ]);
        $id = $existing ? wp_update_post(['ID' => $existing->ID] + $data, true) : wp_insert_post($data, true);
        if (is_wp_error($id)) throw new RuntimeException($id->get_error_message());
    }
} elseif ($mode === 'retry') {
    do_action('crosswind_catalog_retry');
} elseif ($mode === 'status') {
    echo wp_json_encode([
        'sequence' => (int) get_option('crosswind_managed_sequence'),
        'pending' => (bool) get_option('crosswind_catalog_pending'),
    ]);
} else {
    throw new InvalidArgumentException('Unexpected WordPress operation.');
}
