import { registerHooks } from "node:module";

const NATIVE = /^(?:better-sqlite3|sharp)$/u;

const refused = (specifier: string): never => {
  throw new Error(`native module loaded: ${specifier}`);
};

// Loaded with --import: a process that resolves either native module fails, naming it.
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    NATIVE.test(specifier)
      ? refused(specifier)
      : nextResolve(specifier, context),
});
