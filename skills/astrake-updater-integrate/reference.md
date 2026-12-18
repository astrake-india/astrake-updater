# `@astrake/updater` Channel & Artifact Layout Reference

Expected static HTTP channel layout served at `<edgeBaseUrl>`:
```text
<edgeBaseUrl>/
├── channels/{stable,beta,hotfix}/
│   ├── desktop.json           # Tauri v2 updater JSON
│   ├── patch.json + .sig      # Server/model delta catalog + Ed25519 signature
│   └── firmware.json + .sig   # Hardware firmware catalog + Ed25519 signature
└── releases/
    ├── desktop/<version>/     # Installers + .sig + SHA256SUMS
    ├── server/<version>/      # Offline server setups
    ├── patches/<version>/     # Signed ASTRAKE_PATCH_V1 bundles
    └── firmware/<model>/<ver>/# Signed firmware .bin + .sig
```
