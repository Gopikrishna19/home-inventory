# Home Inventory

A self-hosted, online-only app for keeping track of household items. Google Drive backups and DuckDNS HTTPS are optional.

## 1. Start the app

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
| Node.js | `./upgrade.sh` | [Node.js](https://nodejs.org/) 24 on macOS, Linux, or Windows (WSL) |
| Docker | `./upgrade-docker.sh` | [Docker Compose](https://docs.docker.com/get-docker/) |

The same command starts the app the first time and upgrades it later. On Windows, run the Docker script from Git Bash or WSL. With Node.js, the app runs in the foreground, so leave it running.

### First-time setup

1. On the server, open [http://localhost:3000](http://localhost:3000). On the **Inventory recovery** screen, sign in with your master password, choose **Start a new inventory**, and confirm. Only do this for a new inventory; if you have a backup to recover, restore it instead.
2. Restart the app. With Node.js, press Ctrl+C and run `./upgrade.sh` again. With Docker, run `docker compose restart inventory`.
3. Open the app again. Choose **Request access**, enter a name, and create a passkey. Open **Admin**, sign in with the master password, and approve that request under **Users**. Return to the inventory and sign in with the passkey.

### Your data

With Node.js, your inventory is stored in `server/prisma/home-inventory.db`. With Docker, it is stored in the `inventory-data` volume: `docker compose down` keeps it, but **`docker compose down -v` deletes it**.

### Upgrading

Run the same command again from the app directory. In a Git clone it pulls the latest code first; a ZIP download is only rebuilt, so use Git if you want upgrades.

- **Node.js:** stop the running app with Ctrl+C, then run `./upgrade.sh`.
- **Docker:** run `./upgrade-docker.sh`. The app is briefly unavailable, and your data volume is kept.

**Passkeys, NFC scanning and writing, and camera scanning require HTTPS or localhost.** To use those features on a phone, serve the app over HTTPS using your own reverse proxy or the optional DuckDNS setup. Do not expose the HTTP port directly to the internet.

## 2. Set up Google Drive backups (optional)

The app requests Google's `drive.file` permission to manage its own backup file, not general access to your Drive. Use one inventory per Google account and OAuth client; simultaneous writers can overwrite each other's backups.

### Create a Google OAuth client

1. Sign in to the [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Go to **APIs & Services → Library**, search for **Google Drive API**, and enable it.
3. Open **Google Auth Platform** and configure the app's branding and audience. For a personal Google account, choose **External** and add the Google account you will use as a test user while the app is in testing.
4. Under **Data Access**, add the `https://www.googleapis.com/auth/drive.file` scope if Google asks you to declare scopes.
5. Under **Clients**, create an OAuth client with application type **Web application**.
6. Add the exact address you use for the app, followed by `/api/google/callback`, under **Authorized redirect URIs**. For example:

   ```text
   http://localhost:3000/api/google/callback
   ```

   For an HTTPS deployment, use your app's address instead, for example `https://inventory.example.com/api/google/callback`. Include the port if your address uses one. The scheme, host, port, and path must match exactly; do not add a trailing slash. If you use multiple addresses, add a redirect URI for each.

7. Create the client and copy its **Client ID** and **Client secret**. Keep the secret private.

> Google OAuth apps in **Testing** can have refresh tokens expire after seven days, requiring you to reconnect. Publishing to production may require Google verification.

### Connect and back up

1. Open the app, select **Admin**, and sign in with the master password.
2. Select **Backup**. Under **Google Drive**, enter the Client ID and Client secret and choose **Save credentials**.
3. Select **Connect to Google**, sign in to the account that should hold the backup, and approve access.
4. Check that the account is shown as connected. Automatic backups are on by default and group changes for up to five minutes. Select **Back up now** to upload immediately.

The app creates a `home-inventory.db` file in My Drive and updates that file. Keep the same Google account and OAuth client to recover it. Changes are not protected in Drive until an upload succeeds.

If the Drive backup has changed or its history is unknown, uploads pause. In **Admin → Backup**, choose **Back up now** to replace the Drive copy with the server inventory, or **Restore from Drive** to replace the server inventory with the Drive copy. Read the confirmation before proceeding. If Drive cannot be checked, reconnect or retry the check first.

Under **Manual backup**, you can download a database copy without Google or upload a previously downloaded copy. Uploading replaces the server inventory after validation and confirmation; the server keeps a rollback copy. The upload limit defaults to 128 MiB and can be changed in **Backup settings**. Larger uploads require more server memory.

If the server's database is missing, the recovery screen can restore a downloaded database, or reconnect using the same Google client and account and restore the Drive backup. After recovery, restart the app. Keep database copies and the server's `google-credentials.json` private.

## 3. Set up HTTPS with DuckDNS (optional)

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

If upgrading a setup that already uses `COMPOSE_FILE=compose.yaml:compose.https.yaml`, change that line to `COMPOSE_FILE=compose.yaml:compose.duckdns.yaml` before starting Compose again.

### Using a phone

The DuckDNS setup above is one option; any HTTPS reverse proxy and hostname can be used. For your own proxy, forward requests to the app on port 3000 and preserve the original host. Use a certificate trusted by the phone.

Once HTTPS is working, open the app's HTTPS address in Chrome on each Android device and choose **Request access**. Approve each request in **Admin → Users**, then sign in with the device's passkey. Passkeys are tied to the exact hostname: when changing from `localhost` to any other hostname, request and approve access again at the new address.

To install the app, use Chrome's **Install app**, or **Add to Home screen** and then **Install**. The app still needs a connection to your server.
