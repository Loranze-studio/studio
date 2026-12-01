# Security
Please report a vulnerability privately via GitHub's "Report a vulnerability" (Security tab), not in a public issue.

Things we care about:
- The bridge listens only on 127.0.0.1 with a token made at each launch.
- The AI's tools are scoped, and its changes are checked and can be undone.
- Keys are stored in the OS keychain.
