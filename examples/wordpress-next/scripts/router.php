<?php
declare(strict_types=1);

// Local server only. Let PHP serve normal wp-admin scripts and static uploads.
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (str_contains($path, '/.')) {
    http_response_code(404);
    exit;
}
if (is_file($_SERVER['DOCUMENT_ROOT'] . $path) || is_dir($_SERVER['DOCUMENT_ROOT'] . $path)) return false;
$_SERVER['SCRIPT_NAME'] = '/index.php';
$_SERVER['PHP_SELF'] = '/index.php';
require $_SERVER['DOCUMENT_ROOT'] . '/index.php';
