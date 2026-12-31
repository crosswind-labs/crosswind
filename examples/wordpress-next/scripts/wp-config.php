<?php
declare(strict_types=1);

define('DB_NAME', 'field_notes');
define('DB_HOST', getenv('FIELD_DATABASE'));
define('DB_USER', 'field_notes');
define('DB_PASSWORD', getenv('FIELD_DB_PASSWORD'));
define('DB_CHARSET', 'utf8mb4');
define('DB_COLLATE', '');
$table_prefix = 'wp_';
define('WP_ENVIRONMENT_TYPE', 'local');
define('WP_HOME', getenv('CROSSWIND_CMS_URL'));
define('WP_SITEURL', WP_HOME);
define('DISABLE_WP_CRON', true);
define('DISALLOW_FILE_MODS', true);
define('WP_HTTP_BLOCK_EXTERNAL', true);
define('WP_ACCESSIBLE_HOSTS', '127.0.0.1');
foreach (['AUTH', 'SECURE_AUTH', 'LOGGED_IN', 'NONCE'] as $type) {
    foreach (['_KEY','_SALT'] as $suffix) {
        define($type . $suffix, hash_hmac('sha256', $type . $suffix, getenv('FIELD_SALT')));
    }
}
if (!defined('ABSPATH')) define('ABSPATH', __DIR__ . '/');
require_once ABSPATH . 'wp-settings.php';
