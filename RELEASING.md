# Releasing LanLab

Releases are built and published by `.github/workflows/release.yml` when a `v*` tag is pushed. It builds the
installers (Windows setup `.exe` and `.msi`, Ubuntu/Debian `.deb`, Arch `.pkg.tar.zst` repacked from the `.deb` by
`packaging/arch`; student updates use the `.exe` and `.deb`), signs each one (`<file>.sig`), writes `latest.json`, creates a release in this
repository, and publishes the same files to the public repository `atasanbratan/lanlab-releases`, which is what
teacher apps check for updates. It also builds the vendor-only **LanLab License Manager** as a workflow artifact
(`license-manager`, kept 90 days). That artifact is never attached to a public release.

## One-time setup

1. **Create the vendor key.** Install the License Manager. To build it locally, run `npm ci && npm run build` in `frontend`, then
   `../../frontend/node_modules/.bin/tauri build` in `crates/licensegen`. You can also use the `license-manager`
   artifact of a release run. Choose
   **Create vendor key**, and type a strong passphrase twice. This writes `vendor.key`, which holds the encrypted secret
   key, and shows the public key.
2. **Commit the public key.** Replace the contents of `keys/vendor.pub` with that public key (64 hex characters).
   The key committed now is a development key and must not be used for a release. Every release build compiles this
   file into the teacher app, which checks licenses with it, and into the student service, which checks updates with it.
3. **Store the secret key for CI.** Print the secret key as hex:

   ```sh
   cargo run -q -p labcore --example sign_release -- --export-secret path/to/vendor.key
   ```

   Type the passphrase when asked. Then add the printed hex in GitHub → Settings → Secrets and variables →
   Actions as the repository secret **`LANLAB_VENDOR_KEY`**. Clear your terminal afterwards. Without this secret,
   releases are not signed and students refuse them as updates. The workflow warns when the secret is missing.
4. **Releases token.** Create a fine-grained personal access token limited to the repository
   `atasanbratan/lanlab-releases`, with the permission **Contents: Read and write**. Store it as the Actions secret
   **`RELEASES_TOKEN`**. Without it, the public release step is skipped with a warning.
5. **Backups.** Keep `vendor.key` and `licenses.json` (the list of issued licenses, stored next to the key) as
   encrypted backups in three places: Google Drive and two USB drives. Keep the passphrase separately. If the key is
   lost, no new licenses can be issued, and no update can reach student PCs installed with the old public key.
6. Only admins can create `v*` tags. A repository ruleset enforces this.

## Every release

1. Bump the version everywhere. All of these must match:
   `crates/labcore/Cargo.toml` (students report this version, and the teacher compares it with the update package),
   `crates/teacher/Cargo.toml`, `crates/student/Cargo.toml`, `crates/studentd/Cargo.toml`,
   `crates/teacher/tauri.conf.json`, `crates/student/tauri.conf.json`, and `frontend/package.json`.
   Then run `cargo build` so that `Cargo.lock` picks up the change.
2. Commit, merge to `main`, and make sure CI is green.
3. Tag and push:

   ```sh
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

4. Watch the `release` workflow, then check that `https://github.com/atasanbratan/lanlab-releases/releases/latest/download/latest.json`
   shows the new version and that every installer has a `.sig` next to it.

To deliver the update to students, a teacher opens Settings → Updates → **Download student updates**, then uses
Tools → **Update students**.
