<?php
/**
 * Plugin Name: Field Notes
 * Description: The blocks and read model for the Crosswind reference site.
 */
declare(strict_types=1);

use Crosswind\WordPress\Catalog;
use Crosswind\WordPress\ManagedDelivery;

defined('ABSPATH') || exit;

require_once getenv('FIELD_AUTOLOAD') ?: dirname(__DIR__) . '/vendor/autoload.php';

function field_setting(string $name): string
{
    $value = getenv($name);
    if ($value === false || $value === '') {
        throw new RuntimeException("Missing $name in the WordPress environment.");
    }
    return $value;
}

add_action('init', static function (): void {
    wp_register_script('field-blocks', plugins_url('editor.js', __FILE__),
        ['wp-blocks', 'wp-element', 'wp-block-editor', 'wp-components'], '1', true);
    foreach (['hero', 'note', 'aside'] as $name) {
        register_block_type("field/$name", [
            'api_version' => 3,
            'attributes' => [
                'text' => ['type' => 'string', 'default' => ''],
                'className' => ['type' => 'string', 'default' => ''],
            ],
            'editor_script' => 'field-blocks',
            'render_callback' => static fn(array $attrs): string => '<p>' . esc_html($attrs['text']) . '</p>',
        ]);
    }
});

// Revoke every retained copy of a post when its public access changes.
add_action('wp_after_insert_post', static function ($id, $post, $update, $before): void {
    if ($post->post_type !== 'page') return;
    if (!$before || $before->post_status !== $post->post_status || $before->post_password !== $post->post_password) {
        update_post_meta($id, '_field_access', wp_generate_uuid4());
    }
}, 10, 4);

function field_page(string $slug): ?array
{
    $post = get_page_by_path($slug, OBJECT, 'page');
    if (!$post || $post->post_type !== 'page' || $post->post_status !== 'publish' || $post->post_password !== '') return null;
    $blocks = [];
    foreach (parse_blocks($post->post_content) as $block) {
        if (!$block['blockName']) continue;
        $blocks[] = [
            'name' => $block['blockName'],
            'text' => (string) ($block['attrs']['text'] ?? ''),
            'spacing' => (string) ($block['attrs']['className'] ?? ''),
        ];
    }
    $data = ['title' => $post->post_title, 'slug' => $slug, 'blocks' => $blocks];
    $page = ['data' => $data, 'visibility' => 'public', 'pageRevision' => hash('sha256', wp_json_encode($data))];
    $access = get_post_meta($post->ID, '_field_access', true);
    if ($access) $page['cache'] = ['identity' => (string) $post->ID, 'accessRevision' => $access];
    return $page;
}

add_action('plugins_loaded', static function (): void {
    $source = getenv('CROSSWIND_TRANSPORT') === 'source' ||
        (wp_get_environment_type() === 'local' && is_file(ABSPATH . '.source-mode'));
    $delivery = null;
    if (!$source) {
        $site = field_setting('CROSSWIND_SITE');
        $org = field_setting('CROSSWIND_ORG');
        $environment = field_setting('CROSSWIND_ENVIRONMENT');
        $home = field_setting('CROSSWIND_CMS_URL');
        $local = wp_get_environment_type() === 'local';
        if (rtrim(home_url(), '/') !== $home) throw new LogicException('Check the enrolled WordPress URL.');
        $catalog = Catalog::make()->site($site)->postTypes(['page'])->inventory()
            ->token(field_setting('CROSSWIND_CATALOG_TOKEN'));
        if (field_setting('CROSSWIND_TRANSPORT') === 'host') {
            $catalog->workerUrl(field_setting('CROSSWIND_WORKER_URL'))->notificationTimeout(3)->publishing(paired: true);
        } elseif (field_setting('CROSSWIND_TRANSPORT') === 'cloud') {
            $catalog->managed(field_setting('CROSSWIND_API_URL'), $org, $environment,
                field_setting('CROSSWIND_CONTENT_TOKEN'), $home);
        } else {
            throw new LogicException('Choose host, cloud or source.');
        }
        $catalog->register();
        $delivery = new ManagedDelivery($site,
            field_setting('CROSSWIND_ASSET_ORIGIN') . "/$org/$site/$environment",
            field_setting('CROSSWIND_DELIVERY_TOKEN'), $home, $local, 1);
        $delivery->register(publicPage: static function (string $route, ?string $locale, array $variants): ?array {
            if ($locale !== 'en' || $variants || !preg_match('~^/([a-z0-9-]{1,96})$~D', $route, $match)) return null;
            return field_page($match[1]);
        });
    } else {
        // Ordinary on-save revalidation remains independent of the publication service.
        add_action('wp_after_insert_post', static function ($id, $post): void {
            if ($post->post_type !== 'page') return;
            $response = wp_remote_post(field_setting('FIELD_REVALIDATE_URL'), [
                'redirection' => 0, 'timeout' => 4,
                'headers' => ['Authorization' => 'Bearer ' . field_setting('FIELD_REVALIDATE_TOKEN')],
            ]);
            if (wp_remote_retrieve_response_code($response) !== 200) error_log('Field Notes revalidation failed.');
        }, 100, 2);
    }

    add_action('rest_api_init', static function () use ($delivery): void {
        register_rest_route('field/v1', '/pages/(?P<slug>[a-z0-9-]+)', [
            'methods' => 'GET',
            'permission_callback' => '__return_true',
            'callback' => static function ($request) use ($delivery) {
                $load = static fn() => field_page($request->get_url_params()['slug']);
                $page = $delivery ? $delivery->pageSnapshot($load) : $load();
                if (is_wp_error($page)) return $page;
                if ($page === null) return new WP_Error('missing', 'Page unavailable.', ['status' => 404]);
                $response = rest_ensure_response($page);
                $response->header('Cache-Control', 'private, no-store');
                return $response;
            },
        ]);
    });
});
