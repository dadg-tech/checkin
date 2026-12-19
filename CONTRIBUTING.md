# Contributing

Open an issue before starting a large feature. For a bug, include the version, expected behavior and reproduction steps. Report vulnerabilities through the [private security channel](SECURITY.md).

Use Go as specified in `server/go.mod` and Node.js 24. Before opening a pull request, run:

```sh
(cd server && go vet ./... && go test ./...)
(cd web && npm ci && npm run typecheck && npm test && npm run build)
node --test scripts/api-contract.test.mjs
```

Update [the HTTP contract](shared/api-contract.md) and [shared types](shared/types.ts) together when changing routes or payloads.

GitHub Issues provide community support for self-host installations. Self-host operators manage their own deployments. Paid Managed Cloud customers use their service support channel.
