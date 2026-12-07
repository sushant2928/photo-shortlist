# Wedding Shortlist

An Expo app for organisers and a browser companion for laptop imports and family voting. The free phone album uses SQLite. The paid album uses a Node service with its own SQLite database and private preview files on a durable volume.

## Run the project

Use Node 22.13+ and Python 3.9+ for the photographer kit and its test.

```sh
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run typecheck
npm run lint
npm test
```

The ONNX install flag selects the bundled CPU runtime. In PowerShell, set `$env:ONNXRUNTIME_NODE_INSTALL = 'skip'` and run `npm ci`.

### Install the Expo app on a phone

For Android, install Android Studio and its SDK. Turn on USB debugging in your phone's Developer options. Plug it into your computer with a data cable, approve the debugging request, and run `npx expo run:android --device` from this folder.

On iOS, use macOS with Xcode, configure device signing, and run `npx expo run:ios --device`. Both commands install Expo development builds with the native purchases module.

For an account-free test, create an album using **On this phone · Free**. Import a few photos, pick some, change the goal and undo a pick. Close and reopen the app while connected to the Expo development server to check that the shortlist persisted. Use a standalone preview or release build for a cold launch in airplane mode.

For shared mode, set `EXPO_PUBLIC_API_URL` in `.env.local` to the same service URL the phone's browser can open, for example `http://192.168.1.12:8787` for an Android development build. Restart Expo and sign in with the browser's organiser account. Use HTTPS for the production service.

### Laptop and guest browser

```sh
npm run build:web
ENABLE_TEST_CHECKOUT=true npm run server
```

Open `http://localhost:8787` on your computer.

To test on a phone browser, put both devices on the same Wi-Fi. On a Mac, find the IPv4 address under **System Settings → Wi-Fi → Details**. Stop any running server, substitute your IP for the example below, then open that address in both browsers.

```sh
WEB_ORIGIN=http://192.168.1.12:8787 ENABLE_TEST_CHECKOUT=true npm run server
```

1. Create a local test account and a wedding with a photo goal of 1. Click **Activate test album**. The test checkout requires no payment credentials and makes no charge.
2. Add a folder with a few JPEGs. Create a family invitation and open it in your phone browser or a separate Incognito window. Enter the four-digit PIN and select a family side.
3. Pick the same photo as organiser and guest. The organiser's count should stay at 1. Pick a second photo and check that the goal turns red.
4. Use **Review to approve**, **Lock selection**, and **Download photographer kit**. Inspect the filename list in the ZIP.

The uploader retains prepared previews in the browser between sessions. Reselect the folder to resume files it had yet to compress.

For local web UI development, run `npm run web` while the API server is running. The browser can use the same origin for both through the Vite proxy. Use the built service URL when sharing an actual invitation.

## Configure a shared pilot

- **Hosting.** Load server settings from `.env.example`, for example with `node --env-file=.env.local --import tsx server/index.ts`. Keep `DATA_DIR` on one persistent volume. Serve the public URL through HTTPS. Use one Node instance with this SQLite deployment. Use `METRICS_KEY` as a bearer token for aggregate counts at `/api/metrics` and replies to shared kit invitations at `/api/inquiries`.
- **Checkout.** Razorpay serves India web UPI/card and Stripe serves global web card. Configure the provider credentials on the server. Connect the mobile stores and RevenueCat with a consumable product and the matching server and public SDK settings. The server verifies payment before it enables preview storage. Retry confirmation after a purchase if provider verification is still pending.
- **Drive imports.** Enable Google Drive API in a Google Cloud project. Restrict any browser API key to your authorised origins and Drive API. OAuth permits private folders and requires an authorised browser origin and a consent screen for the Drive read-only scope. The browser reads the originals directly, computes their hashes and uploads JPEG previews. A public link can use the restricted browser API key when OAuth is unavailable.
- **Face grouping.** This starts after the organiser grants permission. On first use, the service downloads pinned YuNet and SFace weights from the OpenCV model repositories and verifies their SHA-256 checksums. Run `npm run setup:models` to download them ahead of time. The service groups photo previews per wedding. Model licenses are in `assets/models/`. Turning grouping off clears groups and embeddings. The expiry worker removes hosted previews and face data. Configure backup retention to match your selected hosting policy.
- **Photographer kit.** The ZIP includes the approved CSV and JSON, Lightroom Classic filename text, and launchers for Mac and Windows. The shared server keeps previews. Use the original folders or a locally downloaded Drive copy with the kit to retrieve the full-resolution files.

The pilot defaults to 3,000 unique photos and six months. Local albums stay free, work without account setup and retain picks on the phone. The native and web builds are separate entry points in this project.

## Practice album photos

- Mehendi and marigolds by Rejaul Karim. [Unsplash](https://unsplash.com/photos/brides-hands-adorned-with-henna-and-marigold-flowers-g8OXeDkkuz0)
- Wedding ceremony by Sabesh Photography LTD. [Unsplash](https://unsplash.com/photos/bride-and-groom-in-traditional-wedding-B1BuSxY9Zjk)
- Reception table by Adam Bounou. [Unsplash](https://unsplash.com/photos/wedding-table-with-flowers-and-candles-LRjV-QSetcE)
