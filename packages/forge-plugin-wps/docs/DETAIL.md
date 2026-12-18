# Cloud Docs

Search, browse, download and upload documents in your enterprise on-premise cloud docs service from DSH, authorized with your corporate single sign-on account.

## Features

- **Search and browse**: Simply ask in chat to search by file name or full text, open your 5 most recent documents, or browse **My Docs** and any folder. Every document list result includes each document's share link.
- **View and download**: Document cards show details (name, size, path, owner, updated time, revision and share link) and let you download to a local folder. **Open in browser** on a card opens the cloud document link directly.
- **Safe upload**: Upload a local file into a cloud docs folder. Existing files with the same name are never overwritten silently: you see the cloud version details first and choose **Overwrite** or **Keep both**. A successful upload returns the document name and its share link.

## Usage

1. After installing and enabling the plugin, open **Settings → Cloud Docs** and confirm the site and account status are shown. If it reports a missing app key, ask your administrator to provision the key on this machine as described in the deployment guide.
2. Click **Sign in to Cloud Docs** (or **Re-authorize** when the session has expired) and approve access on the corporate single sign-on page. Once the settings page shows **Connected**, you can start using the plugin. **Disconnect** only removes the locally stored authorization and does not revoke the server-side session.
3. Ask in chat (for example, "search for a document", "list my documents", "download this file" or "upload this file to a folder"). When listing documents the assistant includes each document's share link, and an upload result returns the document name and link.
