# Contributing to Humanoit

[Avetis Zakharyan](AUTHORS) maintains Humanoit. Bug reports, documentation fixes and pull requests are welcome.

Use the [private reporting process](SECURITY.md) for security issues.

## Reproduce the problem

Include the steps, expected result, actual result, browser and operating system. Say whether you used localhost or a hosted editor, and which Companion packages the issue needs. Use a minimal example you can share. Remove personal paths, keys, pairing codes and private character data from logs and screenshots.

## Submit a change

**Open pull requests against `dev`.** Start your branch from the latest [`dev`](https://github.com/azakhary/humanoit/tree/dev). On GitHub, set **base** to `dev` and check the diff before submitting. Maintainers use `main` for releases.

1. Follow the [local setup](README.md#run-locally). Keep the change focused and add a regression test for a bug fix where practical.
2. Run `npm run test:public` for the checks that work without character packages. Tests that need optional files can skip. Run `npm test` with the local packs for the full suite. For a focused check, run a single file such as `node --test tests/app/licenses.test.mjs`.
3. Describe what changed, how you tested it and any checks you couldn't run. For visible changes, include a screenshot if you have permission to share everything in it.

## Run and test the editor

- `npm run dev` starts the browser editor. The separate `npm run dev:backend` profile gives the editor direct access to local packages and provider settings. Keep it on loopback.
- With the development server running, use `node scripts/qa/settings.mjs` to check Settings with mock credentials or `node scripts/qa/cloth-cache.mjs` to exercise Dynamic previews in an isolated Chrome profile.
- `npm run build` writes to `dist/`. To host the editor with Companion, set `HUMANOIT_EDITOR_ORIGIN` to the exact HTTPS origin, run `npm run build:web` and serve only `output/web/`. See [build and verification](docs/companion.md#build-and-verify) and the [release checklist](docs/packages.md#release-review). [Railway publishing](docs/companion.md#railway-releases) is a separate maintainer task.

## Share a preset or character

You don't need to write code to add hands, feet, lower legs, accessories or a whole character. Export it from the editor as one JSON file and propose it with a pull request. Once merged, it ships with the next release of the editor. See the [community preset guide](community/README.md).

## Code and assets

By submitting original code or documentation, you agree to license your contribution under the [MIT License](LICENSE). You keep your copyright. Submit only work you have the right to contribute.

- For third-party material, identify its source, version, license and any changes. Preserve the original notices and update [LICENSES.md](LICENSES.md). If redistribution rights are unclear, link to the source in the discussion and leave the material out of the patch.
- Keep downloaded models, converted packs, private projects, credentials and generated exports out of Git. Use synthetic fixtures for tests. Follow the [Companion package guidelines](#add-external-assets-through-companion) when a feature needs external assets.
- For guide screenshots, check that everything shown can be shared and remove any personal data. The repository lists each approved image path in `.gitignore` and checks its SHA-256 in [the package audit](scripts/package-audit.mjs).
- After changing dependencies or the project license, run `npm run licenses:generate`, review the generated notices and run `npm run licenses:check`. Run `npm run packages:audit -- --source-only` to check for known private files.

## Keep restricted assets out of the repository

For every change, check what will enter Git, the web build and the Companion installer. If redistribution is prohibited or unclear, keep the files out of all three. This applies to models, weights, rigs, textures, datasets and any restricted derivatives, including converted files, previews, test fixtures and data embedded in source. Use synthetic fixtures for tests.

## Add external assets through Companion

Commit the integration code, package metadata and required notices. Let users obtain the actual files on their own machines through **Settings → Integrations → Packages**.

1. Check the publisher’s terms for the intended use and download method. If automated downloads are allowed, fetch directly from an authorized source after the user reviews the terms and chooses **Download**. Otherwise, support local import of a copy the user is authorized to use. If neither path is clear, leave the asset out and flag the issue.
2. Follow [the package catalog](services/package-catalog.mjs). Record the publisher, terms, revision, source, expected byte count and SHA-256. The browser requests a package by ID. Companion controls the source and destination.
3. Reuse [the verified downloader](services/package-download.mjs) and [package store](services/package-store.mjs). Keep downloads, conversion work and installed files in private storage outside the checkout. When a package is missing, guide the user to setup and keep unrelated features available.
4. Update [package setup](docs/packages.md) and [license notices](LICENSES.md). Test missing, invalid and successfully installed packages.

## Before committing

Inspect the staged files and run `npm run packages:audit -- --source-only`. For packaging changes, rebuild the affected artifacts and run `npm run packages:audit` to check them too. Run `npm run licenses:check` when dependencies or notices change. The audit catches known files and patterns. Always review the rights for new inputs separately.
