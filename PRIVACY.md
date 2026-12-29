# Privacy

## Summary

zTrM runs inside Zotero and communicates directly with reMarkable Cloud to
perform synchronization requested by the user. The project does not operate an
independent server and does not intentionally collect analytics or telemetry.

## Data processed

Depending on the requested operation, zTrM processes:

- Zotero item and PDF attachment identifiers;
- document titles and filenames;
- collection names used to derive destination folders;
- PDF file content;
- supported annotation text, comments, colors and geometry;
- reMarkable document, page and scene-layer identifiers;
- synchronization fingerprints, timestamps, mappings and recovery records;
- reMarkable device and user authentication tokens.

## Where data is stored

- reMarkable credentials are stored through Zotero's login manager.
- Synchronization mappings, fingerprints, conflicts and transaction recovery
  records are stored in the local Zotero profile data directory.
- Verified PDF backups may be created next to the local attachment during a
  remote-to-local replacement.
- PDFs, metadata and supported annotations selected for synchronization are
  sent directly to reMarkable Cloud.

## Data not intentionally collected

zTrM does not intentionally:

- send telemetry to the project maintainer;
- include credentials in release artifacts;
- store authentication tokens in ordinary Zotero preferences;
- upload documents to a server controlled by the project;
- flatten synchronized annotations into PDF content.

## Logs

Logs may contain document titles, identifiers, paths, operation results and
error messages. The logger redacts known token and authorization patterns at
the final logging boundary, but users should still inspect logs before sharing
them publicly. Never attach private PDFs, credentials or full Zotero profile
data to a public issue.

## Deletion

Disconnecting or uninstalling zTrM removes its credentials from Zotero's login
manager. Removing the plugin does not automatically delete documents already
uploaded to reMarkable Cloud or restore PDFs changed by a completed
synchronization.
Local synchronization state can be reset from the plugin, but users remain
responsible for backups and for deleting remote documents they no longer want.

## Third-party services

Use of reMarkable Cloud and Zotero remains subject to their respective terms
and privacy policies. zTrM is not affiliated with either organization.

## Changes

Material privacy changes will be documented in the project changelog and in
this file.
