# Skunk Document Scanner

## PWA Subpath Deployment & Migration

`public/manifest.webmanifest` omits `id` so that browsers derive the PWA install ID from `start_url` (`./`), keeping subpath deployments on the same origin (for example `/beta/` and `/stable/`) distinct.

### Upgrading existing subpath installs

Previously, `id` was set to `./`, which resolved to the origin root. Because omitting `id` changes the computed app ID for subpath deployments (for example, from `/` to `/beta/`), users who installed the PWA from a subpath before this change may need to uninstall the existing app and reinstall it from the subpath URL to pick up the updated app ID.
