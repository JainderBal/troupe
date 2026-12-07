# Architecture fixture

A tiny source tree with deliberate layer violations. `test/architecture.test.ts` runs dependency-cruiser on it with the real rules and expects it to fail. It is excluded from typechecking, linting and the real architecture check.
