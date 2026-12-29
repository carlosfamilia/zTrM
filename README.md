# zTrM

Send PDFs from Zotero to reMarkable Cloud and sync supported annotations back to Zotero. The **reMarkable** collection in Zotero controls which items participate in sync.

## Install

1. Download `zTrM-1.0.0.xpi` from [GitHub Releases](https://github.com/carlosfamilia/zTrM/releases) when available.
2. In Zotero, open **Tools → Plugins**. Choose **Install Plugin From File…** from the gear menu and select the XPI.
3. In **Settings → zTrM**, select **Connect** and enter a one-time [reMarkable pairing code](https://my.remarkable.com/device/apps/connect).

You need a reMarkable Cloud account. The manifest accepts Zotero 9.0 through 11.0.x. Live testing across versions and operating systems is incomplete.

## Sync your first paper

Start with a copy of a PDF you can open locally. Back up important files before syncing.

1. Right-click the item in Zotero and choose **Send to reMarkable**. This registers the collection and queues the item.
2. Choose **Sync Now** in zTrM settings. The default destination in reMarkable is **My files → Zotero**.
3. Allow the device or desktop app to refresh. **Upload successful** confirms the cloud upload. **Everything is up to date** means the plugin found no pending changes.
4. After annotating the document, let your device sync with the cloud and run **Sync Now** again in Zotero.

Sync can replace PDFs and propagate deletions. Removing an item from the managed collection can move its remote copy to the reMarkable trash. Review conflicts before choosing which changes to keep.

## Annotation support

Highlights and ink sync separately from PDF content. Freehand highlighter strokes appear as ink in Zotero and may obscure the text beneath them. Anchored notes are excluded. Unsupported annotation types such as underlines and image annotations may stop annotation sync.

## Troubleshooting

If no PDFs are found, open the attachment locally and run **Send to reMarkable** again. For more detail, enable **Enable debug logging** in zTrM settings and filter the Zotero Error Console by `[zTrM]`. Turn logging off after testing. Remove document names, paths and identifiers before sharing logs.

See [Privacy](PRIVACY.md), [Security](SECURITY.md) and the [Changelog](CHANGELOG.md).

## Build from source

Use Node.js 20.19+ or 22.13+ with npm, Bash, zip, unzip and shasum.

```sh
npm ci
ZTRM_RELEASE=1 ./scripts/build.sh
```

The build runs static checks, tests and coverage checks. It writes the plugin and update manifest to `dist/`.

## Disclaimer

This plugin was developed with the assistance of OpenAI’s ChatGPT, including code generation, debugging and testing.

Although efforts have been made to ensure reliability and data integrity, the software may contain bugs or unexpected behavior. Users are strongly encouraged to back up their documents and annotations before use.

zTrM is an independent open-source project and is not affiliated with or endorsed by Zotero, reMarkable or OpenAI.

## License

[MIT](LICENSE). This independent project uses an unofficial cloud protocol that can change without notice.
