# ErgCoach PWA (Chrome Web Bluetooth — Zero APK Sideloading)

A local-first Progressive Web App for Concept2 PM5 rowers. Runs directly in **Chrome on Android** (even on Microsoft Intune-managed phones that block APK sideloading!) and connects directly to your Concept2 PM5 via **Web Bluetooth**.

## Fastest Way to Put It on Your Phone (30 Seconds, Free HTTPS)
Web Bluetooth requires HTTPS. Pick either option:

### Option A: Netlify Drop (Fastest — 15 seconds, no Git needed)
1. Go to https://app.netlify.com/drop on your PC.
2. Drag and drop this entire `ErgCoach-PWA` folder onto the page.
3. Open the `https://....netlify.app` link in **Chrome** on your Samsung phone.
4. Tap Chrome's **⋮ menu → Add to Home screen → Install** — ErgCoach now launches full-screen like a native app!

### Option B: GitHub Pages (Private/Own URL)
1. Push `ErgCoach-PWA` to a GitHub repository and enable **Settings → Pages → Deploy from branch**.
2. Open `https://<your-username>.github.io/<repo>/` in Chrome on your phone and **Add to Home screen**.

## Connecting Your Concept2 PM5
1. Wake your PM5 and go to **Connect** (or **More Options → Turn Wireless ON**).
2. In ErgCoach, open **Live Erg → Connect PM5** and pick your PM5 from Chrome's Bluetooth sheet.
3. Keep your phone screen awake automatically while rowing!
