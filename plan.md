# Home NFC Inventory Web App — Architecture

## 1. Overview
A lightweight, self-hosted Progressive Web App (PWA) for tracking household items across cabinets and optional door filters using NFC tags. It supports a fast **Move / Checkout Mode** for picking items from one cabinet and placing them in another with minimal friction, **Google Keep–style inline rapid item entry**, **item-page Locate/Verify & Relocate modes**, and **Web NFC (`NDEFReader`)** on Android.

### Goals
- **One-tap scanning and writing** on Android directly inside Chrome using the Web NFC API (`NDEFReader.scan()` and `NDEFReader.write()`).
- **Sequential cabinet-move workflow** (tap source cabinet -> pick items -> tap destination cabinet to commit move).
- **Google Keep–style rapid inventory entry** (always-ready trailing inline input, `Enter` to commit & spawn next row, multi-line paste splitting, optimistic UUIDs).
- **Item-page Locate/Verify & single-item Relocate** directly from any item view via NFC tap.
- **Host-agnostic physical tags** using a custom URI scheme (`inventory://home.shelf/?cabinet=<id>&door=<optional>`) so server rebuilds, IP changes, and reverse-proxy swaps never require re-stickering.
- **Self-hosted, online-only** app reachable over LAN or a private VPN (such as Tailscale); the PWA provides app-like installation and browser features, not offline operation.
- **Zero-loss server recycles** by separating stateless app code (GitHub) from persistent database backups stored in Google Drive (`drive.file` scope).

---

## 2. High-Level Architecture

```text
+-----------------------------------+
| Android Phone (NFC)               |
| Svelte + TypeScript PWA           |
| Web NFC (scan + write, unlocked)  |
| Optimistic UI (online only)       |
+-----------------+-----------------+
                  |
                  | HTTPS (REST + WebSocket/SSE)
                  v
+-----------------------------------+       Snapshot Sync (drive.file)
| Node.js + Fastify / TypeScript    | <----------------------------------> +-----------------------------+
| - Docker / GitHub-hosted code     |      Restore on boot if DB missing   | Google Drive (`drive.file`) |
| - /api/items  - /api/tags         |                                      | home-inventory.db backup file |
| - /api/checkout/sessions          |                                      | (tagged via appProperties)  |
+-----------------+-----------------+                                      +-----------------------------+
                  |
                  v
+-----------------------------------+
| Local SQLite (home-inventory.db)  |
| (Active disk — WAL mode enabled)  |
| cabinets | doors | nfc_tags       |
| items | checkout_sessions         |
| inventory_logs                    |
+-----------------------------------+
```

### Application Stack
- **Frontend:** Svelte and TypeScript, built with Vite. Svelte owns the interactive inventory, scanner, and move workflows.
- **Backend:** Fastify on Node.js with TypeScript, exposing the API and validating requests against schemas. SQLite remains the active database.
- **Development:** Use package-manager workspaces for the frontend and backend, with `concurrently` running the Vite and Fastify development servers together. Proxy API requests from Vite to Fastify.
- **Production:** Build the frontend with Vite and serve its static assets alongside the API from Fastify, behind HTTPS.
- **Connectivity:** Inventory operations require the server. Show failures and retain unsaved input for a user-initiated retry; do not queue operations for offline synchronization.

---

## 3. Hardware & Platform Notes
- **Android phones**: Full support for direct NDEF reading and writing in Chrome (requires HTTPS or `localhost`). All household members use Android, so iOS Shortcuts workarounds are out of scope.
- **Google Pixel Tablet**: Does **not** include built-in NFC hardware; use it as a stationary dashboard/display while scanning from an Android phone.
- **Workflow baseline**: Open-app-first scanning is expected for host-agnostic tags. Cold-launch deep linking is secondary and reserved for future native Android/iOS apps that register `inventory://`.

---

## 4. NFC Tag Payload & Provisioning Format
Write an **NDEF URI record** using the host-agnostic custom scheme:

```text
inventory://home.shelf/?cabinet=20
inventory://home.shelf/?cabinet=20&door=1
```

- **Tag state**: Keep tags **unlocked (writable)** during rollout so IDs can be corrected or reassigned without bricking stickers. Only consider `makeReadOnly()` after long-term verification.
- **In-app reading (`NDEFReader.scan()`)**: Parses `cabinet` (required) and optional `door` query parameters, normalizes them, and resolves against the SQLite `nfc_tags` mapping (DB mapping is authoritative).
- **In-app writing (`NDEFReader.write()`)**: Provision tags directly inside the PWA from a user gesture—no external NFC Tools round-trip needed for routine setup.
- **Create-on-scan fallback**: In Provision / Link Tag mode, scanning an unrecognized tag offers an immediate "Create cabinet & bind tag" or "Link to existing cabinet" flow. Outside provisioning mode, unknown tags prompt to link/create rather than silently mutating inventory.
- **Future native compatibility**: Because `inventory://` is host-agnostic and written as a URI record, a future Android/iOS app can reuse the same physical tags without rewriting stickers (note: `https://` App Links / Universal Links are out of scope due to public `.well-known` verification requirements).

---

## 5. UX Workflows

### A. Bulk Move / Checkout Mode State Machine

```text
[IDLE] --(Scan Source Cabinet / Start Session)--> [SESSION_ACTIVE]
                                                         |
                   +-------------------------------------+----------------------+
                   | (Select Items / Filter by Door)     | (Scan Dest. Cabinet) | (Cancel)
                   v                                     v                      v
          [PICK_ITEMS / APPEND]                   [COMMIT_MOVE]             [DISCARD]
                   |                                     |                      |
                   +-------------------------------------+----------------------+
                                                         |
                                                         v
                                                      [IDLE]
```

- **Cabinets are the sole location anchor**: Moves diff `from_cabinet_id` against `to_cabinet_id`.
- **Doors are superficial filter metadata**: Adding, selecting, clearing one, or clearing all doors on a cabinet updates `items.door_id` in place and **never** writes a move entry to `inventory_logs`.
1. User taps the **source cabinet** NFC tag (optionally pre-filtering to a `door` with a one-tap "All in cabinet" toggle) to start an active session (`POST /api/checkout/sessions`).
2. User selects/marks the items being picked up.
3. User walks to the **destination cabinet** and taps its NFC tag.
4. `NDEFReader` intercepts the tag inside the active session and sends it to `POST /api/checkout/sessions/:id/commit`.
5. Backend updates `items.cabinet_id` (and resets/adjusts `door_id` as appropriate) and appends rows to `inventory_logs` in a single atomic SQLite transaction, with haptic feedback (`navigator.vibrate(50)`).

### B. Item-Page "Locate / Verify" Scan Mode
Helps a user who looked up an item (e.g., "Cabinet 20, Door 5") confirm by tapping tags door-to-door:
1. Triggered by a **Locate / Verify** button on the item detail page.
2. Stores transient `expectedLocation = { cabinet_id, door_id }` in frontend state and arms `NDEFReader.scan()`.
3. **Compare on tap (stay armed until matched or cancelled):**
   - **Exact match (`cabinet_id` and `door_id` match):** Green banner/flash + distinct haptic pattern (`navigator.vibrate([100, 50, 100])`) + optional short chime.
   - **Right cabinet, wrong door:** Amber/yellow state showing what was tapped vs. expected (e.g., `"Right cabinet (20), wrong door — tapped Door 2, need Door 5"`).
   - **Wrong cabinet:** Red state showing the mismatch (e.g., `"Wrong cabinet — tapped Cabinet 14, need Cabinet 20 / Door 5"`).
   - **Edge case (`item.door_id` is `NULL`):** Any tag matching `cabinet_id` counts as a green match, noting that the item is not assigned to a specific door.

### C. Item-Page "Update Location" (Single-Item Relocate)
For correcting a misplaced item's real location directly from the item page—distinct from bulk Move/Checkout sessions:
1. Triggered by an **Update Location** button alongside **Locate / Verify**.
2. Arms `NDEFReader.scan()` (with a manual cabinet/door picker fallback).
3. On tag tap, shows a quick confirmation bar: `"Move [Item Name] from Cabinet 20 / Door 5 → Cabinet 14 / Door 2?"` with a **Confirm** button (and optional door picker if the scanned tag only specifies `cabinet`), plus an optional **"Clear old placement note"** checkbox when relocating across cabinets.
4. Updates `items.cabinet_id` and `items.door_id` via `PATCH /api/items/:id`. Only logs a row in `inventory_logs` if `from_cabinet_id !== to_cabinet_id` (no log entry for door-only changes).

### D. Google Keep–Style Inline Rapid Item Entry
Replaces "Add Item" buttons and modals with a continuous inline list inside Cabinet / Door views:
- **Always-present trailing phantom row:** An empty, borderless `+ List item` input sits at the end of the list, always ready for focus.
- **`Enter` = commit + spawn next row:** Pressing `Enter` commits the current line immediately, spawns a fresh empty row below it, and keeps focus inside the list without closing the Android soft keyboard (`enterkeyhint="next"` / `preventDefault()`).
- **Multi-line paste splitting:** Pasting newline-separated text splits on `\n`, trims blanks, and bulk-inserts items via `POST /api/items/bulk`.
- **Empty `Backspace` = delete & merge up:** Pressing `Backspace` on an empty row removes it and focuses the end of the previous row.
- **Inline editing & auto-save:** Tapping any existing item turns it into an editable input in place; changes debounce/save on `blur` or `Enter`.
- **Swipe / quick-delete:** Swipe to archive/delete (or a subtle `×` on the focused row) with a brief undo toast.
- **Door context inheritance:** New rows typed in a door-filtered view automatically inherit `{ cabinet_id, door_id }`; rows typed in the unfiltered cabinet view get `{ cabinet_id, door_id: null }`.
- **Optimistic UI:** Generate `id` client-side (`crypto.randomUUID()`) so creates render instantaneously and retries stay idempotent. If a create or edit fails, show the error and retain the unsaved input for an explicit retry; there is no offline queue.
- **Android keyboard stability:** Use `scroll-padding-bottom` and `interactive-widget=resizes-content` in the viewport meta tag so the soft keyboard doesn't jump or obscure the active row.

### E. Item Placement Metadata (`items.notes`)
Provides free-text placement/context hints without rigid sub-location enums (e.g., `"top shelf, back left inside clear bin"`, `"behind the blender"`):
- **Inline rapid entry:** Keep the Keep-style phantom row single-field so `Enter` stays fast. Show `notes` as a muted secondary line below existing items (expandable/editable inline on tap), saved on `blur` or `Enter`.
- **Item detail page:** Render `notes` directly under `Cabinet / Door` with inline edit support so users can see exactly where to look inside a door after **Locate / Verify** turns green.
- **Search:** Include `notes` in item lookup queries (`WHERE name LIKE ? OR notes LIKE ?`).
- **Move / Relocate behavior:** Preserve `notes` on door-only updates and same-cabinet edits. On cross-cabinet moves or relocations, keep `notes` intact by default with an optional `"Clear old placement note"` toggle on the confirmation prompt.

---

## 6. Client Event Listener (Android Web NFC)

```ts
export interface ParsedTagUri {
  raw: string;
  cabinetId: string | null;
  doorLabel: string | null;
}

export function parseInventoryTagUri(input: string): ParsedTagUri {
  try {
    const url = new URL(input.trim());
    if (url.protocol === "inventory:") {
      const cabinetId = url.searchParams.get("cabinet")?.trim() || null;
      const doorRaw = url.searchParams.get("door")?.trim().toLowerCase() || null;
      return { raw: input, cabinetId, doorLabel: doorRaw };
    }
  } catch {
    // Non-URI fallback
  }
  return { raw: input, cabinetId: null, doorLabel: null };
}

type ScanHandler = (parsed: ParsedTagUri, serialNumber?: string) => void;

export function startAndroidNfcListener(onScan: ScanHandler): () => void {
  if (!("NDEFReader" in window)) {
    console.warn("Web NFC is not supported on this device/browser.");
    return () => {};
  }

  const controller = new AbortController();
  const ndef = new (window as any).NDEFReader();

  ndef.addEventListener(
    "reading",
    ({ message, serialNumber }: any) => {
      let rawPayload: string | null = null;

      for (const record of message.records) {
        if (record.recordType === "url" || record.recordType === "text") {
          rawPayload = new TextDecoder().decode(record.data);
          break;
        }
      }

      if (rawPayload) {
        navigator.vibrate?.(50);
        onScan(parseInventoryTagUri(rawPayload), serialNumber);
      } else if (serialNumber) {
        navigator.vibrate?.(50);
        onScan({ raw: serialNumber, cabinetId: null, doorLabel: null }, serialNumber);
      }
    },
    { signal: controller.signal }
  );

  ndef.addEventListener(
    "readingerror",
    () => {
      console.error("NFC read error: could not read tag data.");
    },
    { signal: controller.signal }
  );

  ndef.scan({ signal: controller.signal }).catch((err: unknown) => {
    console.error("Failed to start NFC scan:", err);
  });

  return () => controller.abort();
}
```

---

## 7. Backend API Design

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/tags/:tagUri` | Resolve NFC tag to cabinet (and optional door filter). |
| `GET` | `/api/items?q=<query>` | Search items across both `name` and `notes`. |
| `POST` | `/api/cabinets` | Create a cabinet; `POST /api/cabinets/:id/doors` to add door labels. |
| `DELETE` | `/api/cabinets/:id/doors` | Remove all or selected doors (sets `items.door_id = NULL`, no move log). |
| `POST` | `/api/items` | Create a new inventory item (accepts client-generated UUID `id` and optional `notes`). |
| `POST` | `/api/items/bulk` | Bulk-create items from multi-line paste in a single transaction. |
| `PATCH` | `/api/items/:id` | Update name, `notes`, quantity, status, `door_id`, or `cabinet_id` (single-item relocate logs only if `cabinet_id` changed). |
| `DELETE` | `/api/items/:id` | Delete/archive an item (paired with client undo toast). |
| `POST` | `/api/checkout/sessions` | Start a new cabinet-to-cabinet move / checkout / check-in session. |
| `POST` | `/api/checkout/sessions/:id/scan` | Append a scanned tag/item to the session. |
| `POST` | `/api/checkout/sessions/:id/commit` | Atomically apply cabinet moves and log events (ignores door-only edits). |
| `POST` | `/api/backup/sync` | Trigger an online SQLite backup snapshot and upload to Google Drive. |
| `GET` | `/api/backup/status` | Return last Drive backup timestamp and bound `fileId`. |

---

## 8. Database Schema (SQLite)

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE cabinets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  notes TEXT
);

CREATE TABLE doors (
  id TEXT PRIMARY KEY,
  cabinet_id TEXT NOT NULL REFERENCES cabinets(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  UNIQUE (cabinet_id, label)
);

CREATE TABLE nfc_tags (
  tag_uri TEXT PRIMARY KEY,
  cabinet_id TEXT NOT NULL REFERENCES cabinets(id) ON DELETE CASCADE,
  door_id TEXT REFERENCES doors(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE items (
  id TEXT PRIMARY KEY, -- accepts client-generated UUID for idempotent optimistic creates
  name TEXT NOT NULL,
  notes TEXT, -- free-text placement metadata (e.g., "top shelf, back left inside clear bin")
  quantity INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'in_stock', -- 'in_stock' | 'checked_out'
  cabinet_id TEXT NOT NULL REFERENCES cabinets(id),
  door_id TEXT REFERENCES doors(id) ON DELETE SET NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE checkout_sessions (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL, -- 'move' | 'checkout' | 'checkin'
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'committed' | 'cancelled'
  source_cabinet_id TEXT REFERENCES cabinets(id),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  committed_at TIMESTAMP
);

CREATE TABLE inventory_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT REFERENCES checkout_sessions(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  from_cabinet_id TEXT REFERENCES cabinets(id),
  to_cabinet_id TEXT REFERENCES cabinets(id),
  action TEXT NOT NULL, -- 'move' | 'checkout' | 'checkin' | 'adjust'
  delta INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

---

## 9. Persistence, Backup & Disaster Recovery (SQLite + Google Drive)

### Why This Pattern
- **App code** lives in GitHub (stateless container/server that can be wiped or rebuilt anytime).
- **Active database (`home-inventory.db`)** runs strictly on the server's **local disk** (never inside a mounted/synced Drive folder) so SQLite locking and WAL work reliably.
- **Persistent backup** lives in Google Drive using the **`drive.file` OAuth scope** (`https://www.googleapis.com/auth/drive.file`).

### Scope Choice: `drive.file` (Not `drive.appdata` or full `drive`)
- **Visible & resilient:** Unlike the hidden `appDataFolder`, the backup file is visible in your Drive UI and survives OAuth revocation or app disconnects.
- **Minimal permissions:** Grants access only to files created by this OAuth client (or explicitly picked by you), avoiding full-Drive access prompts.

### Re-Binding to the Same File After a Home Server Wipe
Re-authenticating with the **same Google Cloud OAuth Client ID** and **same Google account** restores `drive.file` permission to previously created files, but a freshly wiped container won't know the `fileId`. Implement these rules:

1. **Tag the backup file with `appProperties` on creation:**
   ```json
   {
     "name": "home-inventory.db",
     "appProperties": {
       "app": "home-nfc-inventory",
       "role": "sqlite-backup"
     }
   }
   ```
2. **Never look up by `name` alone:** Drive allows duplicate filenames. On startup, if local `home-inventory.db` is missing, query `files.list`:
   - `spaces=drive`
   - `q="appProperties has { key='app' and value='home-nfc-inventory' } and appProperties has { key='role' and value='sqlite-backup' } and trashed = false"`
   - `fields=files(id,name,modifiedTime)`
3. **Optional pinned `DRIVE_FILE_ID`:** Allow passing `DRIVE_FILE_ID` via environment variable/secrets to bypass discovery and download/update that exact file ID directly.
4. **Preserve the OAuth Client ID:** Never delete/recreate the Google Cloud OAuth Client ID when recycling the server; otherwise `drive.file` loses access to the existing backup file. (As a fallback, Google Picker API can re-grant access to an existing file.)

### Safe Snapshot Backup & Restore Flow
- **Backup (on schedule / post-commit / graceful shutdown):**
  1. Create a consistent snapshot using SQLite's online backup API (or `sqlite3 home-inventory.db ".backup '/tmp/inventory-backup.db'"`).
  2. Upload `/tmp/inventory-backup.db` via `files.update` to the bound `fileId` (or `files.create` with `appProperties` on first run).
- **Restore (on container/server boot):**
  1. Check if local `home-inventory.db` exists.
  2. If missing, authenticate to Drive (`drive.file`), resolve the backup `fileId` via `appProperties` (or `DRIVE_FILE_ID`), and download it to the local data path before opening the DB connection.

---

## 10. Security & Deployment Considerations
- **HTTPS Requirement**: Chrome requires a secure context (HTTPS or `localhost`) for `NDEFReader`. Use a local reverse proxy (Caddy/Nginx) with a local CA or Tailscale HTTPS certs.
- **Network Scope**: Keep the server on a private LAN/VPN.
- **Tag Write-Locking**: Tags remain unlocked during active iteration; only lock with `makeReadOnly()` once the URI schema and cabinet mappings are settled.

---

## Appendix: Delta Overrides & Additions (v2)

> Append-only deltas. Where a rule below conflicts with the primary sections above, this appendix takes precedence.

### 1. Canonical URI Scheme (Single Format)
- Standardize **both** NFC NDEF URI records and QR codes on `inventory://home.shelf/?cabinet=<id>&door=<optional>` (unlocked tags, URI records).
- Remove dual-scheme branching and `https://<host>/scan` sticker URLs. `handleLocationScan(rawUri)` parses only `inventory://home.shelf/`.

### 2. Dual-Input Scanner & NFC-Less Self-Host Fallback
- Wrap every location-read trigger behind a shared scanner bar/modal exposing **Scan QR** (`getUserMedia` + `jsQR`/decoder) and **Scan NFC** (`NDEFReader` when `'NDEFReader' in window && isSecureContext` and enabled).
- Both inputs route into `handleLocationScan(rawUri)` for browse/filter, bulk move, provisioning, **Locate / Verify**, and **Update Location (Relocate)**.
- Suppress NFC controls/prompts when unavailable or disabled so QR-only self-hosted installs work without tag hardware or iOS workarounds.
- Printable QR sheets are deterministic, idempotent projections of `inventory://home.shelf/?cabinet=<id>&door=<optional>` (no `PUBLIC_BASE_URL` or DB writes on render).

### 3. Cabinet-Primary Data Model & Door Semantics
- `cabinets` (`id`, `name`, `notes`) is the sole location anchor.
- `doors` (`id`, `cabinet_id`, `label`) is a filter/grouping label only; adding, clearing, or deleting doors sets `items.door_id = NULL` and **never** emits `inventory_logs` move entries.
- `items` requires `cabinet_id`, allows nullable `door_id`, and adds `notes TEXT NULL` for free-text placement hints.
- `inventory_logs` records moves only when `from_cabinet_id !== to_cabinet_id`.

### 4. Rapid Entry & Item-Page Actions
- **Keep-style inline entry:** Always-present trailing row, `Enter` commits + focuses next row (`enterkeyhint="next"`), `\n` paste splits into bulk inserts, empty `Backspace` merges up, and optimistic client UUIDs (`crypto.randomUUID()`). Failed saves remain visible for explicit retry; no offline queue.
- **Locate / Verify:** Arms scanner from the item page against `{ cabinet_id, door_id }`; stays armed across mismatches with visual/haptic states for exact match, same-cabinet/wrong-door, and wrong-cabinet (plus cabinet-only `door_id = NULL` match).
- **Update Location (Relocate):** Single-item location correction from the item page, separate from bulk checkout/move; preserves `items.notes` by default with an optional clear-note toggle on cross-cabinet changes.
- **Search & Metadata:** Query `items.name` and `items.notes`; render `notes` under `Cabinet / Door` with inline edit on tap.