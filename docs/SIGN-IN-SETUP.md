# Set up one-click Google and GitHub sign-in

Kiln can't ship with its own Google or GitHub keys: each install uses keys from your own Google and GitHub accounts. You do this once. It's free and takes about 10 minutes.

Keep the **Client secret** private. Paste it only into Kiln (desktop) or your server's settings (web). Don't send it in chat or commit it to Git.

## Desktop app (Kiln running on this computer)

Click **Continue with GitHub** or **Continue with Google** on the Kiln sign-in screen. The first time, Kiln opens a setup form with a **Callback URL** and boxes for the Client ID and Client secret. Keep that form open while you follow the steps below.

### GitHub

1. Go to github.com and open **Settings > Developer settings > OAuth Apps > New OAuth App** (direct link: https://github.com/settings/applications/new).
2. Fill in the form:
   - **Application name:** `Kiln`
   - **Homepage URL:** the start of the callback URL, for example `http://127.0.0.1:51234`
   - **Authorization callback URL:** click **Copy callback URL** in Kiln and paste it here. It looks like `http://127.0.0.1:51234/api/auth/oauth/github/callback`.
3. Click **Register application**.
4. Copy the **Client ID**. Click **Generate a new client secret** and copy the secret. GitHub shows it only once.
5. Paste both into Kiln's form and click **Save**.
6. Click **Continue with GitHub**. Your browser opens. Click **Authorize**, then go back to Kiln. You're signed in.

### Google

1. Go to https://console.cloud.google.com, sign in, and create a project named `Kiln` with the project picker at the top.
2. Open **Google Auth Platform** (search "OAuth consent screen" if you can't find it) and click **Get started**:
   - **App name:** `Kiln`, plus your email as the support email
   - **Audience:** External
   - **Contact information:** your email
   - Agree to the terms and click **Create**.
3. Under **Audience > Test users**, add your Google address and each teammate's. While the app is in "Testing", only these people can sign in (up to 100).
4. Open **Clients > Create client**. For **Application type**, choose **Desktop app** and name it `Kiln Desktop`. Click **Create**.
5. Copy the **Client ID** and the **Client secret** right away (or click **Download JSON**). Google may not show the secret again.
6. Paste both into Kiln's Google form and click **Save**. Desktop clients don't need the callback URL.
7. Click **Continue with Google**. Your browser opens, already signed in to Google if you were. Pick your account, click **Continue**, then go back to Kiln.

### Good to know

- The sign-in opens in your normal browser, not inside Kiln. Google blocks sign-in inside app windows, and in your browser you're usually already signed in, so it's one or two clicks.
- Kiln keeps the keys in `%APPDATA%\Kiln\kiln\oauth.json` on Windows (`~/Library/Application Support/Kiln/kiln/oauth.json` on macOS). To change them, delete that file and restart Kiln.
- Kiln reuses the same port on every start. If another program takes that port, Kiln picks a new one and GitHub sign-in fails with "redirect_uri is not associated". Open the setup form again (delete `oauth.json`, restart) and update the callback URL in your GitHub OAuth App. Google doesn't need this.
- An account made with Google or GitHub skips email verification: the provider has already checked the email.
- In desktop mode, "Connect with GitHub" for repo sync stays off. Use a personal access token for sync there.

## Web / self-hosted server

Set these on the server (`.env` or your host's environment settings), then restart it. `KILN_PUBLIC_URL` is the address people open, for example `https://kiln.example.com`.

| Variable | Where it comes from |
|---|---|
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | A GitHub OAuth App (steps 1 to 4 above). Use `KILN_PUBLIC_URL` as the Homepage URL and `KILN_PUBLIC_URL/api` as the callback URL. That covers sign-in (`/api/auth/oauth/github/callback`) and repo sync (`/api/github/oauth/callback`). If GitHub refuses the shorter URL for sign-in, use the full sign-in callback instead. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | A Google client (steps 1 to 3 above), but choose **Web application** and add `KILN_PUBLIC_URL/api/auth/oauth/google/callback` under **Authorized redirect URIs**. |

The buttons switch on by themselves once the variables are set. On the web the sign-in happens in the same tab and comes back to Kiln signed in.

## Claude app version

The Claude artifact version of Kiln can't do Google or GitHub sign-in: it has no server address that Google or GitHub can send you back to. Use the desktop app or a web server for that.
