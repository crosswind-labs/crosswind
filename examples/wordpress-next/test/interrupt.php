<?php
// Installed only by the release test in a disposable local WordPress copy.
defined('ABSPATH') || exit;
if (wp_get_environment_type() !== 'local' || !is_file(ABSPATH . '.field-notes')) exit;

add_filter('pre_http_request', static function ($reply, $request, $url) {
    if (is_file(ABSPATH . '.mirror-offline') && str_contains($url, '/uploads/crosswind-managed/')) {
        return new WP_Error('mirror_offline');
    }
    return $reply;
}, 10, 3);

add_action('http_api_debug', static function ($response, $context, $class, $args, $url) {
    if ($url === getenv('FIELD_REVALIDATE_URL') && wp_remote_retrieve_response_code($response) === 200) {
        file_put_contents(ABSPATH . '.revalidated', "ok");
    }
}, 10, 5);

// Interrupt a page read between ManagedDelivery's two observations of the sequence.
add_filter('get_post_metadata', static function ($result, $id, $key) {
    if ($key === '_field_access' && is_file(ABSPATH . '.edit-during-read')) {
        unlink(ABSPATH . '.edit-during-read');
        wp_update_post(['ID' => $id, 'post_title' => 'Saved while reading']);
    }
    return $result;
}, 10, 3);

// Pause a real manifest write after Catalog reads its revision and prior pointer.
// The next request must still be able to save, publish and acknowledge newer CSS.
add_filter('query', static function (string $sql): string {
    if (!is_file(ABSPATH . '.hold-write') || !str_contains($sql, 'crosswind_manifest_')
        || !preg_match('/^\s*(INSERT|UPDATE)\b/i', $sql)) return $sql;
    if (!rename(ABSPATH . '.hold-write', ABSPATH . '.write-started')) return $sql;
    $until = microtime(true) + 20;
    while (microtime(true) < $until) {
        clearstatcache();
        if (is_file(ABSPATH . '.resume-write')) break;
        usleep(12000);
    }
    return $sql;
});

// Count only the requests used to assemble one fresh page, excluding static assets.
add_filter('rest_pre_dispatch', static function ($result, $server, $request) {
    $path = $request->get_route();
    if (is_file(ABSPATH . '.page-reads')
        && (str_starts_with($path, '/crosswind/catalog/delivery/') || str_starts_with($path, '/field/v1/pages/'))) {
        file_put_contents(ABSPATH . '.page-reads', $request->get_method() . " $path\n", FILE_APPEND | LOCK_EX);
    }
    return $result;
}, 10, 3);
