> [!NOTE]
> **This app was written by AI and is maintained by AI.** A human reviewed it only by using its interface; the code itself has not been human-reviewed.

---
<br/>
<br/>

<p align="center">
  <img src="client/public/logo.svg" alt="" width="96" height="96">
</p>

<h1 align="center">Home Inventory</h1>

<p align="center">
  Know what you have and where it is.<br>
  A self-hosted, online-only app for keeping track of household items.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-315c48" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/Node.js-24-315c48" alt="Node.js 24">
  <img src="https://img.shields.io/badge/Docker-Compose-315c48" alt="Docker Compose">
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#start-the-app">Start the app</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#set-up-https-with-duckdns-optional">HTTPS</a> ·
  <a href="#back-up-and-restore-by-file">Backups</a>
</p>

![A phone showing a Pantry card after reading an NFC tag, next to NFC and QR labels on a kitchen shelf](docs/hero.jpg)

## Features

- **Organize:** group items into cabinets and doors, with quantities and placement notes. Items at zero show as out of stock.
- **Add quickly:** type items one after another, or paste a whole list.
- **Find and move:** search item names and notes, or move several items together.
- **Label:** stick a QR code or NFC tag on a cabinet or door, and scan it to jump there.
- **Control access:** people sign in with passkeys, and you approve, decline, or revoke them on the Admin page.
- **Back up:** download and upload the database, or back it up to [Google Drive](#set-up-google-drive-backups-optional).
- **Install on a phone:** add it to the home screen like an app. It still needs a connection to your server.

## Start the app

Download the app with Git, or use **Code → Download ZIP** on GitHub and unzip it:

```sh
git clone https://github.com/Gopikrishna19/home-inventory.git
cd home-inventory
```

Create the configuration file:

```sh
cp .env.example .env
```

Set a master password for the Admin page in `.env`, keeping the single quotes. There is no default password.

```dotenv
ADMIN_PASSWORD='choose-a-password'
```

Then start the app with **either** Node.js or Docker:

| | Command | Requires |
|---|---|---|
| Node.js | `./upgrade.sh` | [Node.js](https://nodejs.org/) 24 |
| Docker | `./upgrade-docker.sh` | [Docker Compose](https://docs.docker.com/get-docker/) |

With Node.js, the app runs in the foreground, so leave it running.

> [!NOTE]
> Both commands are shell scripts. Run them on macOS, Linux, or Windows with WSL.

### First-time setup

1. On the server, open [http://localhost:3000](http://localhost:3000). It shows a **Welcome** screen because there is no database yet. Sign in with your master password and choose **Start a new inventory**. If you have a backup, [restore it](#back-up-and-restore-by-file) instead.
2. Restart the app. With Node.js, press Ctrl+C and run `./upgrade.sh` again. With Docker, run `docker compose restart inventory`.
3. Open the app again. Choose **Request access**, enter a name, and create a passkey. Open **Admin**, sign in with the master password, and approve that request under **Users**. Return to the inventory and sign in with the passkey.

### Your data

With Node.js, your inventory is stored in `server/prisma/home-inventory.db`. With Docker, it is stored in the `inventory-data` volume.

> [!CAUTION]
> `docker compose down` keeps your data, but **`docker compose down -v` deletes it**.

### Upgrading

Run the same command you started the app with. With Node.js, stop the running app first with Ctrl+C. With Docker, the app is briefly unavailable.

The scripts pull the latest code only in a Git clone. A ZIP download is just rebuilt, so use Git if you want upgrades.

## Usage

> [!NOTE]
> A handheld device with a camera and NFC gives the best experience, but neither is required: you can browse, search, add, and move items by hand. Passkeys, NFC, and camera scanning need HTTPS or localhost, so other devices need [HTTPS](#set-up-https-with-duckdns-optional). NFC also needs Chrome on Android.

1. Choose **Add cabinet**, then **Add door** if you need more than one list.
2. Type an item and press Enter, or paste a list with one item per line, up to 100 at a time.
3. Click a list's title to print a QR label or write an NFC tag. The first list's label is for the cabinet; the others are for their doors.
4. Scan a label with the scan button inside the app to jump to that spot. A phone's camera app will not open it.
5. To move items, select them and choose **Move**, then pick or scan the destination.

### On a handheld device

> [!NOTE]
> **Written for Android.** NFC is not available to web apps on iOS, but if you only use QR codes, the same steps should work with Safari on iPhone and iPad. This has not been tested.

Open the app's HTTPS address in Chrome on your device and choose **Request access**. Approve the request in **Admin → Users**, then sign in with the passkey.

- **Synced passkey:** if you save it in Google Password Manager, your other devices signed in to the same account can use it without another request.
- **Device passkey:** if you save it only on the device, request and approve access on each device.

Passkeys are tied to the exact hostname: when changing from `localhost` to any other hostname, request and approve access again at the new address.

To install the app, use Chrome's **Install app**, or **Add to Home screen** and then **Install**. In Safari, use **Share → Add to Home Screen**. The app still needs a connection to your server.

## Set up HTTPS with DuckDNS (optional)

> [!TIP]
> DuckDNS is one option; any HTTPS reverse proxy and hostname can be used. The DuckDNS setup needs Docker, so with Node.js, use your own proxy: forward requests to the app on port 3000, preserve the original host, and use a certificate your devices trust.

> [!WARNING]
> Do not expose the HTTP port directly to the internet.

This option uses DuckDNS and Caddy to provide HTTPS on your home network. It requires Docker Compose 2.24.4 or newer and access to ports 80 and 443 on the Docker host. Keep the server on your own network; no router port forwarding is required for the DNS certificate challenge.

1. Sign in at [duckdns.org](https://www.duckdns.org/), create a subdomain, and note your DuckDNS token.
2. In DuckDNS, set that subdomain's IP address to the **local network IP of the machine running Docker**, such as `192.168.1.10`. Use an address that stays the same on your network.
3. Open the app's `.env` and uncomment or add these lines, replacing the example values:

   ```dotenv
   COMPOSE_FILE=compose.yaml:compose.duckdns.yaml
   DOMAIN=your-name.duckdns.org
   DUCKDNS_TOKEN=your-duckdns-token
   ```

   Keep your `ADMIN_PASSWORD` line too. Protect `.env`: it contains your password and DuckDNS token.

4. Recreate the containers:

   ```sh
   docker compose up -d
   ```

5. On a device on your home network, open `https://your-name.duckdns.org`. The first certificate can take a few minutes. If it does not come up, check `docker compose logs caddy` and confirm the hostname resolves to your server's local IP.

> [!NOTE]
> If upgrading a setup that already uses `COMPOSE_FILE=compose.yaml:compose.https.yaml`, change that line to `COMPOSE_FILE=compose.yaml:compose.duckdns.yaml` before starting Compose again.

## Back up and restore by file

In **Admin → Backup**, under **Manual backup**, you can download a copy of the database or upload a previously downloaded copy. Uploading replaces the server inventory after validation and confirmation; the server keeps a rollback copy. The upload limit defaults to 128 MiB and can be changed in **Backup settings**. Larger uploads require more server memory.

If the server's database is missing, the **Welcome** screen can restore a downloaded database or a [Google Drive backup](#set-up-google-drive-backups-optional). After recovery, restart the app.

> [!IMPORTANT]
> Keep database copies and the server's `google-credentials.json` private.

## Set up Google Drive backups (optional)

The app requests Google's `drive.file` permission to manage its own backup file, not general access to your Drive.

> [!WARNING]
> Use one inventory per Google account and OAuth client; simultaneous writers can overwrite each other's backups.

### Create a Google OAuth client

> [!NOTE]
> You create and control this Google app yourself, so you are responsible for its privacy: who can use it, what data it handles, and any privacy policy or verification Google requires.

1. Sign in to the [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Go to **APIs & Services → Library**, search for **Google Drive API**, and enable it.
3. Open **Google Auth Platform** and configure the app's branding and audience. For a personal Google account, choose **External** and add the Google account you will use as a test user while the app is in testing.
4. Under **Data Access**, add the `https://www.googleapis.com/auth/drive.file` scope if Google asks you to declare scopes.
5. Under **Clients**, create an OAuth client with application type **Web application**.
6. Add the exact address you use for the app, followed by `/api/google/callback`, under **Authorized redirect URIs**. For example:

   ```text
   http://localhost:3000/api/google/callback
   ```

   For an HTTPS deployment, use your app's address instead. For example:

   ```text
   https://inventory.example.com/api/google/callback
   ```

   Include the port if your address uses one. The scheme, host, port, and path must match exactly; do not add a trailing slash. If you use multiple addresses, add a redirect URI for each.

7. Create the client and copy its **Client ID** and **Client secret**. Keep the secret private.

> [!NOTE]
> Google OAuth apps in **Testing** can have refresh tokens expire after seven days, requiring you to reconnect. Publishing to production may require Google verification.

### Connect and back up

1. Open the app, select **Admin**, and sign in with the master password.
2. Select **Backup**. Under **Google Drive**, enter the Client ID and Client secret and choose **Save credentials**.
3. Select **Connect to Google**, sign in to the account that should hold the backup, and approve access.
4. Check that the account is shown as connected. Automatic backups are on by default and group changes for up to five minutes. Select **Back up now** to upload immediately.

The app creates a `home-inventory.db` file in My Drive and updates that file. Keep the same Google account and OAuth client to recover it. Changes are not protected in Drive until an upload succeeds.

If the Drive backup has changed or its history is unknown, uploads pause. In **Admin → Backup**, choose **Back up now** to replace the Drive copy with the server inventory, or **Restore from Drive** to replace the server inventory with the Drive copy. Read the confirmation before proceeding. If Drive cannot be checked, reconnect or retry the check first.

To recover on a server with no database, use the same Google client and account on the **Welcome** screen, then restart the app.

## License

[MIT](LICENSE)
