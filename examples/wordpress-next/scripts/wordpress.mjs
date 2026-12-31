import { randomBytes, createHmac } from "node:crypto";
import { cp, copyFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { run, serve, until } from "./process.mjs";

const secret = () => randomBytes(32).toString("hex");
const database = "mariadb@sha256:0d0945c57f75b3a3b9ebe71aedaaad005fa5305054e8fca3d2e42a8c92b43b5e";

export async function wordpress(dir, config, cleanup) {
  const password = secret();
  const id = await run(
    "docker",
    [
      "run",
      "--rm",
      "--detach",
      "--publish",
      "127.0.0.1::3306",
      "--env",
      "MARIADB_RANDOM_ROOT_PASSWORD=1",
      "--env",
      "MARIADB_DATABASE=field_notes",
      "--env",
      "MARIADB_USER=field_notes",
      "--env",
      "MARIADB_PASSWORD",
      database,
    ],
    { MARIADB_PASSWORD: password },
  );
  cleanup.push(() => run("docker", ["stop", "--timeout", "5", id]));
  const address = await run("docker", ["port", id, "3306/tcp"]);
  if (!/^127\.0\.0\.1:\d+$/.test(address)) throw Error("Expected a loopback database.");
  await until(
    () =>
      run("docker", [
        "exec",
        id,
        "sh",
        "-c",
        "healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1",
      ]).then(
        () => true,
        () => false,
      ),
    "MariaDB",
    60_000,
  );
  const root = resolve(dir, "wordpress");
  await cp("vendor/johnpbloch/wordpress-core", root, { recursive: true });
  await copyFile("scripts/wp-config.php", root + "/wp-config.php");
  await writeFile(root + "/.field-notes", "");
  const env = {
    ...config,
    FIELD_ROOT: root,
    FIELD_DATABASE: address,
    FIELD_DB_PASSWORD: password,
    FIELD_SALT: secret(),
    FIELD_AUTOLOAD: resolve("vendor/autoload.php"),
    FIELD_PASSWORD: secret(),
    PHP_CLI_SERVER_WORKERS: "4",
    CROSSWIND_DELIVERY_TOKEN: createHmac("sha256", config.CROSSWIND_NOTIFICATION_SECRET)
      .update("crosswind-wordpress-delivery-v1")
      .digest("hex"),
  };
  const wp = (action, data) =>
    run("php", ["scripts/wordpress.php", action], env, JSON.stringify(data));
  await wp("install");
  await writeFile(dir + "/editor-password", env.FIELD_PASSWORD + "\n", { mode: 0o600 });
  delete env.FIELD_PASSWORD;
  delete env.CROSSWIND_NOTIFICATION_SECRET;
  await mkdir(root + "/wp-content/mu-plugins", { recursive: true });
  await cp("wordpress", root + "/wp-content/mu-plugins", { recursive: true });
  const origin = env.CROSSWIND_CMS_URL;
  cleanup.push(
    await serve(
      "php",
      ["-S", new URL(origin).host, "-t", root, resolve("scripts/router.php")],
      env,
      origin + "/wp-json/",
      { quiet: true },
    ),
  );
  return { root, wp };
}
