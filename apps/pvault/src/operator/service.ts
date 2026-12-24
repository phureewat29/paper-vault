import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { attemptAsync, escape, invariant, retry } from "es-toolkit";

import type { Result } from "@paper-vault/core/result";
import {
  andThen,
  andThenAsync,
  err,
  genAsync,
  ok,
  unwrap,
} from "@paper-vault/core/result";

import { env } from "../../env.ts";

/** `pvault serve` for one vault, kept running by the user's login session. */
export type Service = {
  readonly home: string;
  readonly port: number;
  readonly node: string;
  readonly script: string;
};

type ServiceFailure =
  | { readonly kind: "service_unavailable"; readonly message: string }
  | { readonly kind: "service_failed"; readonly message: string };

type Done = Result<undefined, ServiceFailure>;

/** One vault has one service, so a second vault on the machine never takes the first one's place. */
export const serviceNameOf = (home: string): string =>
  home === join(homedir(), ".pvault")
    ? "paper-vault"
    : `paper-vault-${createHash("sha256").update(home).digest("hex").slice(0, 8)}`;

export const logOf = (home: string): string => join(home, "serve.log");

const wordsOf = ({ node, script, home, port }: Service): readonly string[] => [
  node,
  script,
  "serve",
  "--home",
  home,
  "--port",
  String(port),
];

const ran = (program: string, args: readonly string[]): Done => {
  const { status, error, stderr } = spawnSync(program, args, {
    encoding: "utf8",
    windowsHide: true,
  });
  return status === 0
    ? ok(undefined)
    : err({
        kind: "service_failed",
        message: error?.message ?? `${program} ${args[0]}: ${stderr.trim()}`,
      });
};

const wrote = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

export const launchdPlistOf = (
  service: Service,
): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${serviceNameOf(service.home)}</string>
  <key>ProgramArguments</key>
  <array>
${wordsOf(service)
  .map((word) => `    <string>${escape(word)}</string>`)
  .join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escape(logOf(service.home))}</string>
  <key>StandardErrorPath</key>
  <string>${escape(logOf(service.home))}</string>
</dict>
</plist>
`;

// systemd expands % everywhere, and $ and \ in a command line.
const literal = (text: string): string => text.replaceAll("%", "%%");
const systemdWord = (word: string): string =>
  `"${literal(word)
    .replaceAll(/["\\]/gu, String.raw`\$&`)
    .replaceAll("$", "$$$$")}"`;

export const systemdUnitOf = (service: Service): string => `[Unit]
Description=Paper Vault

[Service]
ExecStart=${wordsOf(service).map(systemdWord).join(" ")}
Restart=always
RestartSec=5
StandardOutput=append:${literal(logOf(service.home))}
StandardError=append:${literal(logOf(service.home))}

[Install]
WantedBy=default.target
`;

export const windowsCommandOf = (service: Service): string =>
  [...wordsOf(service).map((word) => `"${word}"`), "--detach"].join(" ");

type LoginSession = {
  readonly install: (service: Service) => Done;
  /** Stops the service and forgets it. Where there is none, it does nothing. */
  readonly uninstall: (home: string) => Promise<void>;
};

const plistAt = (home: string): string =>
  join(homedir(), "Library", "LaunchAgents", `${serviceNameOf(home)}.plist`);

const launchd = (): LoginSession => {
  const session = `gui/${process.getuid?.()}`;
  const targetOf = (home: string) => `${session}/${serviceNameOf(home)}`;
  return {
    install: (service) => {
      const path = plistAt(service.home);
      wrote(path, launchdPlistOf(service));
      return andThen(ran("launchctl", ["enable", targetOf(service.home)]), () =>
        ran("launchctl", ["bootstrap", session, path]),
      );
    },
    uninstall: async (home) => {
      ran("launchctl", ["bootout", targetOf(home)]);
      rmSync(plistAt(home), { force: true });
      // launchd answers before it has let the service go, and refuses the same name until then.
      await retry(
        () => {
          invariant(
            !ran("launchctl", ["print", targetOf(home)]).ok,
            "launchd still holds the service",
          );
          return Promise.resolve();
        },
        { retries: 40, delay: 250 },
      );
    },
  };
};

const unitOf = (home: string): string => `${serviceNameOf(home)}.service`;
const unitAt = (home: string): string =>
  join(env.XDG_CONFIG_HOME, "systemd", "user", unitOf(home));

const systemd: LoginSession = {
  install: (service) => {
    wrote(unitAt(service.home), systemdUnitOf(service));
    return andThen(ran("systemctl", ["--user", "daemon-reload"]), () =>
      ran("systemctl", ["--user", "enable", "--now", unitOf(service.home)]),
    );
  },
  uninstall: (home) => {
    ran("systemctl", ["--user", "disable", "--now", unitOf(home)]);
    rmSync(unitAt(home), { force: true });
    ran("systemctl", ["--user", "daemon-reload"]);
    return Promise.resolve();
  },
};

const RUN_KEY = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`;
// Microsoft's limit for a Run entry.
const LONGEST_RUN_ENTRY = 260;

const windows: LoginSession = {
  install: (service) => {
    const command = windowsCommandOf(service);
    const [node = "", ...args] = wordsOf(service);
    return command.length > LONGEST_RUN_ENTRY
      ? err({
          kind: "service_failed",
          message: `Windows starts no command longer than ${LONGEST_RUN_ENTRY} characters at sign-in, and this one has ${command.length}: ${command}`,
        })
      : andThen(
          ran("reg", [
            "add",
            RUN_KEY,
            "/v",
            serviceNameOf(service.home),
            "/d",
            command,
            "/f",
          ]),
          () => ran(node, [...args, "--detach"]),
        );
  },
  uninstall: (home) => {
    ran("reg", ["delete", RUN_KEY, "/v", serviceNameOf(home), "/f"]);
    // A process id kept in a file could by now be another program's: the command line cannot.
    ran("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('"','').Contains(' serve --home ${home.replaceAll("'", "''")} --port ') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
    ]);
    return Promise.resolve();
  },
};

const unavailable = err({
  kind: "service_unavailable",
  message:
    "This system has no login session that keeps a program running. Keep `pvault serve` running yourself.",
} as const);

const SESSIONS: Partial<
  Record<NodeJS.Platform, () => Result<LoginSession, ServiceFailure>>
> = {
  darwin: () => ok(launchd()),
  linux: () =>
    ran("systemctl", ["--user", "show-environment"]).ok
      ? ok(systemd)
      : unavailable,
  win32: () => ok(windows),
};

const loginSession = (): Result<LoginSession, ServiceFailure> =>
  SESSIONS[process.platform]?.() ?? unavailable;

const failedWith = (error: unknown): Done =>
  err({ kind: "service_failed", message: String(error) });

/** Stops the vault's service and keeps it from starting at login. The vault itself stays. */
export const uninstallService = (home: string): Promise<Done> =>
  andThenAsync(loginSession(), async (session) => {
    const [error] = await attemptAsync(() => session.uninstall(home));
    return error === null ? ok(undefined) : failedWith(error);
  });

const isListening = async (port: number): Promise<boolean> => {
  const socket = connect(port, "127.0.0.1");
  const [refused] = await attemptAsync(() => once(socket, "connect"));
  socket.destroy();
  return refused === null;
};

const started = async ({ home, port }: Service): Promise<Done> => {
  const [error] = await attemptAsync(() =>
    retry(
      async () => {
        invariant(
          await isListening(port),
          `The vault does not answer on port ${port}: see ${logOf(home)}`,
        );
      },
      { retries: 60, delay: 250 },
    ),
  );
  return error === null ? ok(undefined) : failedWith(error);
};

/** Serves the vault now and at each login, in place of the service it had: so an update, or another Node, takes effect. */
export const installService = (
  service: Service,
): Promise<
  Result<{ readonly url: string; readonly log: string }, ServiceFailure>
> =>
  genAsync(async function* () {
    const { home, port } = service;
    const session = yield* unwrap(loginSession());
    yield* unwrap(await uninstallService(home));
    yield* unwrap(
      (await isListening(port))
        ? failedWith(
            `Another program is listening on port ${port}. Stop it, or set PVAULT_PORT to another port, then try again.`,
          )
        : ok(undefined),
    );
    yield* unwrap(session.install(service));
    yield* unwrap(await started(service));
    return { url: `http://127.0.0.1:${port}`, log: logOf(home) };
  });

/** Leaves `pvault serve` running with no window, for Windows, whose sign-in keeps no program running itself. */
export const serveDetached = (service: Service): void => {
  const [node = "", ...args] = wordsOf(service);
  const log = openSync(logOf(service.home), "a");
  spawn(node, args, {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
  }).unref();
};
