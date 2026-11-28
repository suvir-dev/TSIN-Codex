# Two-phone demo script

Use two phones with Chirp open in their browsers. The sound agreement itself is exchanged locally between the phones; the optional describe-the-deal feature needs an internet connection.

## Before you start

**Before the demo: silent mode off, volume up, iOS 18+, Settings → Sounds & Haptics → System Haptics on.** (On Android, media volume up.)

1. Open https://tsin-codex.vercel.app (the HTTPS deployment of `main`), or the `npm run dev:https` address from the README, on both phones. Keep each phone in its normal browser tab while the demo runs.
2. Open **Sound test** on both phones and select the same band. Start with the default audible band.
3. Turn both media volumes up. Set the phones about 30–50 cm apart, with their speakers and microphones facing each other. Quiet the room if possible.
4. Return to the agreement screen on both phones. Use the phones' normal language setting; the agreement content is shown in Thai and English.

## Agree on a loan

The first time each phone opens Chirp, it asks for **ภาษาไทย** or **English**. To change it later, use the switch at the top of the home screen. The two phones may use different languages.

1. On the lender's phone, tap the green **Lend money** card. Enter the names, the amount, the interest rate (per month or per year), how long to repay, and how often to pay (tap a chip). The summary card shows the payments, the total, the interest in baht and the real yearly cost. For the pitch, use **Try an example** if you want to move quickly.
2. To demonstrate AI entry, describe the loan in Thai or English in the lender's describe-the-deal panel, by typing or recording. Review and correct every filled field before sending. This step needs the deployed app's AI endpoint and a configured API key.
3. On the borrower's phone, tap the blue **Receive an agreement** card, then **Start listening** and allow microphone access when the browser asks.
4. On the lender's phone, hold **Send to borrower** until it completes. Keep the phones still while the terms chirp across.
5. The borrower checks every term, any warning, and the six-digit match code. Compare the code on both screens. If the codes differ or either person disagrees with a term, do not sign; go back and start again with corrected terms.
6. If everything is understood and accepted, the borrower holds **Sign** until it completes. The lender checks the borrower's signature and chirps its own signature back. Keep the phones close and wait for both screens to show **Agreed**.
7. Each phone plays a chime and shows a full-screen green **ตกลงกันแล้ว / Agreed** panel once it has finished chirping. Point out that both phones now have the two signatures and can verify the same agreement. The agreement is also saved under **My agreements** on each phone.

## Export and check the signed record

1. On either phone's **Agreed** screen, show the QR code. Tap **Download record** to save a readable JSON file containing the loan details and signed `CHIRP1:` record. **Copy record** copies the signed string.
2. Open **Check a record** on either phone. Choose the downloaded JSON file, or paste the copied `CHIRP1:` string, and tap **Check record**.
3. Show **Both signatures valid** and the rendered Thai and English agreement. Point out the match code, dates, totals and any red flags.
4. For a tamper demo, make a copy of the exported JSON file, change one character in its `record` value, and check the edited copy. Chirp should show a bilingual verification reason instead of a valid agreement. Keep the original file unchanged.

## One-phone fallback

If a second phone or a quiet room is unavailable, return to the home screen on one phone and tap **Simulate agreement**. Run the simulated two-phone handshake to show the terms, matching code, signatures and final agreement without using the speaker or microphone.

## If the phones do not hear each other

- Confirm both phones use the same band and have media volume up.
- Move them closer, around 30 cm apart, and keep them facing each other.
- Keep the agreement screen open while listening. If the browser asks for a tap to resume listening or sending, tap the displayed control.
- On iPhone, the speaker may become quieter while the microphone is open. Move the phones closer and raise the volume.
- If the real-phone sound path is unreliable, use the one-phone simulation for the pitch and record the phone models and browser versions for follow-up testing.
