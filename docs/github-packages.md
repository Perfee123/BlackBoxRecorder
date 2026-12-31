# BlackBox Recorder CLI on GitHub Packages

For most users, install from public npm with `npm install -g blackboxrecorder-cli`.
The GitHub alternative is `@perfee123/blackboxrecorder-cli@0.1.0-beta`.
Both provide the same Windows x64 `bbr` command. Install only one globally at a time.

## Authenticate

Use x64 Node.js with npm on Windows. Create a [GitHub personal access token (classic)](https://github.com/settings/tokens)
with `read:packages` for installation and `write:packages` for publishing.
Publish as an account with write access to `Perfee123/BlackBoxRecorder`.
Enter your GitHub username and use the token at the password prompt. Keep it out of source files and command history.

```powershell
npm login --scope=@perfee123 --auth-type=legacy --registry=https://npm.pkg.github.com
```

This associates the `@perfee123` scope with GitHub in your npm user configuration.
Unscoped packages continue to use your default registry. GitHub's npm registry requires authentication even for public packages.

## Build and validate locally

From the repository root, use the existing `target\release\bbr.exe`. If missing,
download [BlackBoxRecorder.CLI.exe from the beta release](https://github.com/Perfee123/BlackBoxRecorder/releases/download/v0.1.0-beta/BlackBoxRecorder.CLI.exe)
and place it at that path. The SHA-256 must be
`e3c949ecd03c3619ab073280c87e8b90ca29a2fe6ee4d5f3f75121493a741418`.

```powershell
node .\npm\pack-github.cjs
if ($LASTEXITCODE -ne 0) { throw "GitHub package validation failed" }
npm publish .\target\perfee123-blackboxrecorder-cli-0.1.0-beta.tgz --registry=https://npm.pkg.github.com --tag=beta --dry-run --offline
```

The script creates a temporary manifest linked to `https://github.com/Perfee123/BlackBoxRecorder.git`.
It checks the archive contents, tests the installed CLI with a temporary store,
checks tamper rejection and uninstalls it before copying the tested archive to `target`.
The root manifest remains configured for public npm.

## Publish after approval

Check the dry run for the scoped name, version, GitHub registry and `beta` tag.
Publish the tested archive explicitly. A bare `npm publish` in the repository root targets the unscoped package.

```powershell
npm publish .\target\perfee123-blackboxrecorder-cli-0.1.0-beta.tgz --registry=https://npm.pkg.github.com --tag=beta
```

## Make the package public and verify it

GitHub defaults new personal packages to private. A public repository or npm access flag does not establish public package visibility.

1. Open [Perfee123's packages](https://github.com/Perfee123?tab=packages) and select `blackboxrecorder-cli`. Confirm the linked repository is `Perfee123/BlackBoxRecorder`. If absent, use **Connect repository** to select it.
2. Open **Package settings → Danger Zone → Change visibility**. Choose **Public**, enter the package name as prompted and confirm. Treat this as permanent.
3. In a signed-out browser, verify that the [repository](https://github.com/Perfee123/BlackBoxRecorder) links to the package and that its page displays **Public** and version `0.1.0-beta`. An authenticated install alone does not verify visibility.

## Install from GitHub after publication

After authenticating, run the following in PowerShell.

```powershell
npm view @perfee123/blackboxrecorder-cli@beta version repository.url --registry=https://npm.pkg.github.com
npm install -g @perfee123/blackboxrecorder-cli@0.1.0-beta --registry=https://npm.pkg.github.com
bbr --help
bbr --version
```

Expect `BlackBox Recorder 0.1.0` from the bundled executable. Remove it with
`npm uninstall -g @perfee123/blackboxrecorder-cli`.

See GitHub's [npm registry guide](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry)
and [package visibility settings](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).
