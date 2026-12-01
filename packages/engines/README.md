# `@prisma-lossless/engines`

⚠️ **Warning**: This package is intended for Prisma's internal use.
Its release cycle does not follow SemVer, which means we might release breaking changes (change APIs, remove functionality) without any prior warning.

This package downloads nothing. The schema engine binary comes from a platform package built from
[alexbaretta/prisma-engines](https://github.com/alexbaretta/prisma-engines) and declared as an optional dependency:

- `@prisma-lossless/schema-engine-darwin-arm64` (macOS on Apple Silicon)
- `@prisma-lossless/schema-engine-linux-x64-openssl-3.0.x` (Linux x64, glibc, OpenSSL 3)
- `@prisma-lossless/schema-engine-linux-arm64-openssl-3.0.x` (Linux arm64, glibc, OpenSSL 3)

Package managers install only the package matching the machine. On other platforms installation still succeeds, and
invoking the schema engine fails with an error unless `PRISMA_SCHEMA_ENGINE_BINARY` points at a binary.

You should probably not use this package directly, but instead use one of these:

- [`prisma` CLI](https://www.npmjs.com/package/prisma)
- [`@prisma-lossless/client`](https://www.npmjs.com/package/@prisma-lossless/client)
