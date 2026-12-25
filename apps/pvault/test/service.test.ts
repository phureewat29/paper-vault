import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  launchdPlistOf,
  serviceNameOf,
  systemdUnitOf,
  windowsCommandOf,
} from "../src/operator/service.ts";

const AWKWARD = {
  home: "/home/R&D 100%/$vault",
  port: 4790,
  node: "/usr/bin/node",
  script: '/opt/a "b"/pvault.js',
};

test("the default vault's service has the plain name, and each other vault one of its own", () => {
  assert.equal(serviceNameOf(join(homedir(), ".pvault")), "paper-vault");
  assert.match(serviceNameOf("/a"), /^paper-vault-[0-9a-f]{8}$/);
  assert.notEqual(serviceNameOf("/a"), serviceNameOf("/b"));
});

test("each system's service serves the vault by its own path, whatever characters are in it", () => {
  const plist = launchdPlistOf(AWKWARD);
  assert.match(plist, /<string>\/home\/R&amp;D 100%\/\$vault<\/string>/);
  assert.match(plist, /<string>\/opt\/a &quot;b&quot;\/pvault\.js<\/string>/);

  const unit = systemdUnitOf(AWKWARD).split("\n");
  assert.ok(
    unit.includes(
      String.raw`ExecStart="/usr/bin/node" "/opt/a \"b\"/pvault.js" "serve" "--home" "/home/R&D 100%%/$$vault" "--port" "4790"`,
    ),
  );
  assert.ok(
    unit.includes(
      `StandardError=append:${join("/home/R&D 100%%/$vault", "serve.log")}`,
    ),
  );

  assert.equal(
    windowsCommandOf({
      home: String.raw`C:\Users\Malee S\.pvault`,
      port: 4780,
      node: String.raw`C:\Program Files\nodejs\node.exe`,
      script: String.raw`C:\pvault.js`,
    }),
    String.raw`"C:\Program Files\nodejs\node.exe" "C:\pvault.js" "serve" "--home" "C:\Users\Malee S\.pvault" "--port" "4780" --detach`,
  );
});
