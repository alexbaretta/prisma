# @prisma-lossless/fetch-engine

Engine binary types, the engine environment-variable map (`PRISMA_SCHEMA_ENGINE_BINARY`), the
HTTP(S) proxy agent and the engine cache directory.

Prisma Lossless fork: this package no longer downloads engines. The schema engine ships in the
`@prisma-lossless/schema-engine-*` npm packages and the wasm engines in their own npm packages.

⚠️ **Warning**: This package is intended for Prisma's internal use.
Its release cycle does not follow SemVer, which means we might release breaking changes (change APIs, remove functionality) without any prior warning.

If you are using this package, it would be helpful if you could help us gain an understanding where, how and why you are using it. Your feedback will be valuable to us to define a better API. Please share this information at https://github.com/prisma/prisma/discussions/13877 - Thanks!
