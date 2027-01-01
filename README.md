# Home Inventory

Home Inventory is an online-only app for keeping track of household items. Your server administrator must provide a working HTTPS address; the app does not work offline.

## Install and sign in

1. Open the app's HTTPS address in Chrome on your Android phone.
2. The first time you visit, choose **Request access**, enter your name, and create a passkey using your phone's screen lock, fingerprint, or face unlock.
3. Wait for the administrator to approve your request, then sign in with your passkey.
4. To install the app, open Chrome's menu and choose **Install app**. If that option is not shown, choose **Add to Home screen**, then **Install**.

Keep the phone connected to the server to use the app. Scanning NFC tags requires Chrome on Android and an unlocked phone.

If you see the **Inventory recovery** screen, ask the server administrator before choosing an option. **Start a new inventory** creates an empty inventory; it does not recover existing items.

## Enable Google Drive backups

Google Drive setup requires the server administrator's master password and a Google Cloud OAuth client. The app requests the `drive.file` permission to manage its own backup file, not general access to your Drive.

### Create Google credentials

1. Sign in to the [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Open **APIs & Services → Library**, search for **Google Drive API**, and enable it.
3. Open **Google Auth Platform** and configure the app's branding and audience. Choose **Internal** only for accounts in your Google Workspace organization; for personal Google accounts choose **External** and add the household's Google accounts as test users while the app is in testing.
4. In **Google Auth Platform → Data Access**, add the `https://www.googleapis.com/auth/drive.file` scope if Google asks you to declare the app's scopes.
5. In **Google Auth Platform → Clients**, create a client with application type **Web application**.
6. Add this exact URL under **Authorized redirect URIs**, replacing the example host with the address used to open the app:

   ```text
   https://your-inventory-host.example/api/google/callback
   ```

   Do not add a trailing slash. The scheme, hostname, and path must match exactly.
7. Create the client and copy its **Client ID** and **Client secret**.

> **Google testing mode:** Refresh tokens for an OAuth app left in **Testing** expire after seven days. You may need to reconnect weekly. For ongoing automatic backups, publish the OAuth app to production; Google may require verification for the requested scope.

### Connect the app

1. Open the app's `#/admin` page and sign in with the server administrator's master password. This is separate from your household passkey.
2. Select **Backup**. In the **Google Drive** section, enter the Client ID and Client secret, then select **Save credentials**.
3. Select **Connect to Google**, sign in to the Google account that should hold the backup, and approve access.
4. Return to Admin and confirm the account is shown as connected. Automatic backups are enabled by default; inventory changes are grouped for up to five minutes before upload.

The app keeps one `home-inventory.db` backup in that Google account's Drive and updates that file. Keep the same OAuth client and Google account if the server needs to restore it. Protect both your Google account and any downloaded database copy, which contains your household inventory.

### Manage and retrieve backups

- **Back up now** uploads the current server inventory immediately.
- **Restore from Drive** replaces the server inventory with the Drive backup. The app asks for confirmation and keeps a local rollback copy on the server.
- In the **Manual backup** section, **Download database** saves a consistent copy of the current server inventory to the device you're using. It works without connecting Google Drive.
- In the same section, select a previously downloaded database and choose **Upload database** to validate it. Confirm to replace the current inventory; a rollback copy is kept on the server. If Drive is connected, review the resulting backup conflict before uploading again.
- If the app detects that the Drive backup changed unexpectedly, automatic uploads pause until you choose whether to replace Drive with the current server inventory (**Back up now**) or replace the server inventory with Drive (**Restore from Drive**). Read the confirmation carefully before proceeding. If Drive cannot be checked, reconnect or retry the check before resolving the backup status.
- In **Backup settings**, use **Pause automatic backups** to turn off uploads, or **Enable automatic backups** to resume them.
- Set the database upload limit in **Backup settings**. It defaults to 128 MiB and can be set from 1 to 1,024 MiB. Uploads are buffered in server memory, so larger limits require more available memory. Restoring a database also restores its saved limit.

Restoring from Drive happens on the server, not on the phone. A download is a separate copy; it does not replace the inventory currently in use.
