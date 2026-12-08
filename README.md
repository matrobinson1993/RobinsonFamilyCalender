# Robinson Family Calendar

A year-at-a-glance family calendar for Mum, Dad, Remi and Marley. Mum and Dad can both add to it from their phones. The events are stored in a Google Sheet you both own. When one of you adds, edits or deletes something, the other gets a push notification.

- **App:** a web app you install to your home screen (iPhone and Android), hosted free on GitHub Pages
- **Data:** a Google Sheet that you can also open and edit directly
- **Notifications:** sent straight to the app through Firebase (free), or through the ntfy app. There's also an optional morning summary of the day's plans.

Setup takes about 15 minutes and is easiest on a computer.

---

## 1. Make the Google Sheet backend (about 5 min)

1. Go to [sheets.new](https://sheets.new) and name the sheet **Robinson Family Calendar**. Share it with your partner if you'd like you both to be able to open it.
2. In the sheet, choose **Extensions → Apps Script**.
3. Delete what's in `Code.gs`, then paste in the whole of [`apps-script/Code.gs`](apps-script/Code.gs) from this repo.
4. Edit the three settings at the top of the file:
   - `SECRET`: a long private phrase, for example `pavlova-kangaroo-sunset-4471`.
   - `PEOPLE`: already set to **Mum** and **Dad**. Change the `CHANGE-ME` part of each topic to something random. If Remi or Marley get phones later, add them here.
   - `APP_URL`: leave this blank for now. You'll fill it in at step 2.
5. Click **⚙ Project Settings** and set the **Time zone** to yours (for example Australia/Melbourne).
6. Click **Deploy → New deployment**. Choose the gear icon, then **Web app**, and set:
   - Execute as: **Me**
   - Who has access: **Anyone**
   
   Click **Deploy** and approve the permissions. Google will warn you that the app isn't verified. Choose **Advanced → Go to project**, because this is your own script.
7. Copy the **Web app URL**, which ends in `/exec`.

> **Changing the script later:** after you edit it, go to **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. Your URL stays the same.

## 2. Put the app on GitHub Pages (about 5 min)

1. Create a new repository on GitHub, for example `robinsonfamilycalender`. It must be **Public** to use free Pages. That's safe: the URL and key are kept on your phones, not in the code.
2. Upload every file in this folder, keeping the `icons/` and `apps-script/` folders. To do that, choose **Add file → Upload files** and drag them all in.
3. Go to **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**, then **main** and **/(root)**, and click Save.
4. After about a minute, your app is live at `https://YOUR-USERNAME.github.io/robinsonfamilycalender/`.
5. Optional: paste that address into `APP_URL` in the script and redeploy, so that tapping a notification opens the app.

## 3. Install on both phones

1. Open the GitHub Pages address on your phone.
2. Settings opens automatically. Enter your **name** (**Mum** or **Dad**, exactly as written in `PEOPLE`), the **Web app URL** and the **key** (your `SECRET`), then tap Save.
3. Tap **Share setup link** and send it to your partner. When they open it, the URL and key are already filled in, so they only need to type their name.
4. Add the app to your home screen:
   - **iPhone (Safari):** tap Share, then **Add to Home Screen**.
   - **Android (Chrome):** tap ⋮, then **Install app** (or **Add to Home screen**).

## 4. Notifications with Firebase (recommended, about 10 min on a computer)

Firebase sends notifications straight to the Robinson's app, so you don't need another app. It's free.

1. Go to [console.firebase.google.com](https://console.firebase.google.com), click **Create a project**, name it `Robinsons`, turn Google Analytics **off**, and create it.
2. On the project home page, click the **</>** (Web) button. Name the app `Robinson's` and click **Register app**. Copy the `firebaseConfig = { ... }` part (just the `{ ... }`) and paste it into `FIREBASE_CONFIG` in the script, in place of `null`.
3. Click **⚙ → Project settings → Cloud Messaging**. Under *Web Push certificates*, click **Generate key pair**. Copy the key into `VAPID_KEY`.
4. Still in Project settings, open **Service accounts** and click **Generate new private key**. A `.json` file downloads. Open it in Notepad or TextEdit, copy **everything**, and paste it into `SERVICE_ACCOUNT` in place of `null`. Keep this file private.
5. Click **💾 Save** in Apps Script, then go to **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**.
6. On each phone, open **Robinson's from the Home Screen** (iPhone needs iOS 16.4 or newer and must use the Home Screen app). Go to ⚙︎ → **Turn on notifications on this phone**, then tap **Allow**.
7. In Apps Script, run **testNotification**. Every phone that turned notifications on should get "Notifications are working! 🎉". The log at the bottom shows `firebase -> 200` for each phone that Firebase accepted.

After that, when someone adds or changes an event, everyone **else** gets a notification. The app also shows "Saved 🔔 Sent to …" so you know it went.

**Optional morning summary:** run `setUpDailyDigest` once in the script editor. Every day at about 7am, everyone gets a list of that day's events.

<details><summary>Using ntfy instead</summary>

If you'd rather not set up Firebase, each person can install the free **ntfy** app and subscribe to their own topic from `PEOPLE` in the script. Leave the Firebase settings as they are. Anyone who has Firebase notifications turned on won't also get ntfy notifications.
</details>

---

## Using it

- **Year** shows all 12 months. Coloured dots mark days that have something on. Striped days are only "on hold". Tap a day to see or add events.
- **Family filter:** tap Everyone, Mum, Dad, Remi or Marley to show only that person's events. Events tagged with nobody count as "Whole family" and always show.
- **Upcoming** lists the next six months.
- **Changes** shows who added, edited or deleted what. The badge counts your partner's changes since you last looked.
- **+** adds an event. For each event you can set:
  - **Who it's for:** tap one or more of Mum, Dad, Remi and Marley.
  - **Times:** untick *All day* to set a start and end time.
  - **Days or weeks:** set an end date, or tap a *Block out* button (2 days, Long weekend, 1 week, 2 weeks).
  - **On hold:** for plans that aren't confirmed yet. They show dashed and striped until you untick it.
  - **Repeats every year:** good for birthdays and anniversaries.
  - **Type** (colour) and **notes**.
- **Background photo:** go to ⚙︎ Settings, then **Choose photo…**, and pick any photo from your phone. It's saved only on that phone, so each of you can choose your own. If you'd like the same photo on both phones, upload it to the repo with the name `background.jpg` (next to `index.html`). Everyone sees it unless they've picked their own.
- To change the family names or colours, edit the `FAMILY` list near the top of `app.js`.
- If you're offline, your changes are saved and sync automatically when you're back online.
- You can also edit the **Events** tab in the Google Sheet directly. Keep dates as `YYYY-MM-DD`.

## Privacy notes

- Anyone with both the web app URL **and** the key can read and edit the calendar. Only share the setup link with each other.
- If you use ntfy, its topics are public to anyone who knows the name, so pick long, random topic names.
- The Firebase service account key in your script can send notifications to your phones, so keep the script private and never post it online.

## Files

| File | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The app |
| `manifest.webmanifest`, `sw.js`, `icons/` | Makes it installable and lets it open offline |
| `apps-script/Code.gs` | The Google Sheets backend and notifications |
