# WA Number Checker (Chrome extension)

by Aamir

Finds phone numbers on any page (Google Maps, websites, Google search) and puts a small badge next to each one:

`[📱 Mobile / ☎ Landline]  [chat]  [copy]  [🔍 Check WA]`

- **Mobile / Landline** (green / grey label): worked out from the number itself (Brunei: 7/8 = mobile, 2–5 = landline).
- **Green chat button**: opens `wa.me/<number>` in a new tab.
- **Blue copy button**: copies the number in international format (`+673 334 0106`).
- **Check WA**: asks your open WhatsApp Web tab whether the number is on WhatsApp. It runs **only when you click**. The button turns into green **On WhatsApp** / **WA Business** or red **Not on WA**; hover it for details, and click it again to recheck. No message is sent, and the number is not saved to your contacts.

Results are saved together with the **business name** (taken from the Google Maps listing, or the website's name on other sites), so a number is never looked up twice unless you click the result again.

**Auto check (red switch, off by default):** when on, every **mobile** number, and every **Mob/Land** number (US/Canada, where mobile and landline can't be told apart), is checked by itself (landlines are skipped; you can still check them by clicking), one after another with a 1-second pause; numbers already checked are skipped. It stops for that page at the first problem (daily limit reached, WhatsApp tab closed) and shows why. ⚠ This is fast but carries a real risk of getting your WhatsApp number banned. When off, numbers are checked only when you click **Check WA**.

**On/Off switch:** use the switch at the top of the popup. When it is off, no buttons appear on any page and the toolbar icon shows **OFF**.

## Download

Get the latest zip from the [**Releases**](../../releases/latest) page and unzip it into a folder you'll keep (Chrome loads the extension from that folder).

> ⚠ Use a **spare WhatsApp number**. Checking numbers through WhatsApp Web is against WhatsApp's terms, and checking many numbers (especially with Auto check) can get the number banned. Not affiliated with WhatsApp or Meta.

## Install (2 minutes)

1. Open Chrome and go to `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder (the one containing `manifest.json`).
4. Pin the extension (puzzle icon → pin) so its popup is easy to open.

## First test

1. Open **https://web.whatsapp.com** in a tab and log in with your **spare number**. If that tab was already open before you installed the extension, **reload it once**.
2. Wait until your chats appear.
3. Click the extension icon. The light should be green: **WhatsApp connected** (amber = connecting, red = not connected). If it stays on connecting for more than 10 seconds it turns red, **WhatsApp connection failed**, with a **Reload WhatsApp** button.
4. Open Google Maps, click a business, and click **Check WA** next to its phone number.
5. To confirm the result is correct, check one number you **know** is on WhatsApp (for example your own main number) and one you know is not.

## Settings (extension popup)

| Setting | Default | What it does |
|---|---|---|
| Search country | – | Type a name or dial code (e.g. `Malaysia`, `60`, `+44`) to pick from all 245 countries |
| Select country | Brunei | Used for local numbers written without `+country code` |
| Auto-detect country from the website | On | Sites ending in `.bn`, `.com.my`, `.co.uk`… (and Google pages with `gl=`) use that country; other sites use the default |
| Max checks per day | 100 | Daily cap; resets at midnight. **Reset** sets today's count back to 0 if you need more checks today |

Numbers written with `+country code` are found for every country no matter what is selected.

The popup also lists every checked number with its business name, and **Export CSV** includes a Business name column.

## Safety

- Use a **spare WhatsApp number**, never your main business number.
- Keep the daily limit at 100 or below. Checking lots of strangers' numbers is what WhatsApp's spam detection looks for.
- This uses WhatsApp Web's internal code through the open-source [wa-js](https://github.com/wppconnect-team/wa-js) library. It is unofficial and against WhatsApp's terms, so an account can be banned.

## If it stops working

WhatsApp updates WhatsApp Web often, and an update can break the checker. Then:

1. Download the newest `@wppconnect/wa-js` (`npm pack @wppconnect/wa-js`), and copy its `dist/wppconnect-wa.js` over `vendor/wppconnect-wa.js`.
2. Click the reload ↻ icon on the extension in `chrome://extensions`, then reload the WhatsApp Web tab.

## Files

| File | Role |
|---|---|
| `content.js` / `content.css` | Finds numbers on pages and draws the badges |
| `background.js` | One-at-a-time queue, daily cap, saved results |
| `wa-bridge.js` | Passes messages between the extension and WhatsApp Web |
| `wa-main.js` | Runs inside WhatsApp Web and calls `WPP.contact.queryWidExists` |
| `popup.html` / `popup.js` | Status, settings, history, CSV export |
| `vendor/` | wa-js 4.8.6 and libphonenumber-js 1.13.18 (with licenses) |
| `test/test-page.html` | Offline page for testing number detection (open it through a local web server) |
