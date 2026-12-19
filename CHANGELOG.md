# Changelog

Release tags use [Semantic Versioning](https://semver.org/) in the form `vMAJOR.MINOR.PATCH`. During the 0.x series, minor releases may introduce breaking changes to the [HTTP and MCP contract](shared/api-contract.md) or self-host configuration. Patch releases are for compatible fixes. From 1.0 onward, breaking changes require a major release. Each release with breaking changes should list migration steps here.

## 0.1.0

First open-source beta.

- Track fuel, expenses, mileage and maintenance from the web app, Telegram Mini App or bot.
- Share cars with family and give a buyer or mechanic a service history link.
- Connect MCP clients with scoped access. Look up BMW variants in a limited reference catalog.
- [Try a local demo](docs/demo.md) without Telegram, or run a self-hosted garage with Docker Compose on Linux AMD64 or ARM64.
