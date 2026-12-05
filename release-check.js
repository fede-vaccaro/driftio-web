// The web pack's version check (plans/release/builds/04-release-pack.md): the page's version (version.json, written
// when the module is configured) against the picked pack's assets/release.json. The same rule as the desktop game's
// (src/platform/ReleasePack.cpp): a development version (empty or ending in -dev) checks nothing; otherwise the pack
// must be the web's, of a format this page reads, and of the same version. Returns the player's message, or null.
// No DOM here, so node can run it (tools/web/release_check_test.mjs).

export const MANIFEST_FORMAT = 1;

export function isDevelopmentVersion(version) {
  return !version || version.endsWith('-dev');
}

function fetchLine(version) {
  return `Download driftio-web-assets-${version}.zip from the same release as this page and pick it.`;
}

// `manifest`: the parsed release.json, or null when the pack has none; `error`: why it couldn't be read, if so.
export function packVersionError(pageVersion, manifest, error = null) {
  if (isDevelopmentVersion(pageVersion)) return null;
  if (error) return `This page is ${pageVersion}, and the pack's release.json can't be read (${error}). ` +
                    fetchLine(pageVersion);
  if (!manifest)
    return `This page is ${pageVersion}, and the pack has no release.json: it isn't a release's pack. ` +
           fetchLine(pageVersion);
  if (manifest.kind !== 'web')
    return `This is the desktop game's pack (driftio-assets-${manifest.version}.zip), not the web page's. ` +
           fetchLine(pageVersion);
  if (typeof manifest.format !== 'number' || manifest.format > MANIFEST_FORMAT)
    return `The pack is ${manifest.version}, made for a newer page than this one (${pageVersion}). ` +
           fetchLine(pageVersion);
  if (manifest.version !== pageVersion)
    return `This page is ${pageVersion}, the pack is ${manifest.version}. ${fetchLine(pageVersion)}`;
  return null;
}
