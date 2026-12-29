# Security Policy

## Supported versions

Security fixes are provided for the latest published zTrM release. Before the
first production release, the `main` branch is the supported release-candidate
line.

## Reporting a vulnerability

Do not open a public issue for a vulnerability involving credentials, private
documents, authentication bypass, unsafe file replacement or unauthorized
remote mutation.

Use GitHub's private security advisory feature for the repository. Include:

- affected zTrM and Zotero versions;
- operating system;
- concise reproduction steps using non-sensitive test data;
- expected and observed behavior;
- impact assessment;
- relevant sanitized logs.

Do not include reMarkable tokens, Zotero profile archives, private PDFs or
personally identifying metadata.

## Credential handling

zTrM stores reMarkable tokens through Zotero's login manager. Credentials must
never be committed to the repository, placed in fixtures, included in an XPI or
posted in an issue. Local authentication material such as `tests/token.json` is
ignored by Git.

If a credential may have been exposed:

1. disconnect or unregister the affected zTrM installation;
2. revoke or rotate the reMarkable connection;
3. remove the secret from every Git commit before publishing;
4. treat the credential as compromised even if the repository was private.

## Security boundaries

- Authorization headers are restricted to allowlisted HTTPS reMarkable API
  hosts.
- Authorization is stripped before following redirects to object storage.
- Redirect counts are bounded.
- Downloaded PDFs and remote mutations require explicit postcondition checks.
- Uncertain partial mutations are recorded as recovery-required rather than
  retried blindly.

The reMarkable Cloud protocol is not a stable public API. Changes outside this
project can invalidate these assumptions; every release therefore requires
live validation with disposable data.
